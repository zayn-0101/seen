/**
 * seen-core · 串行处理队列
 *
 * 前台轮询不能因为一条视频正在转写就停摆：识别到第二条视频时先排队，
 * 等前一条处理完再按顺序处理。队列只保留待处理项，运行中的任务不重复入队。
 */

/**
 * @param {object} options
 * @param {(item: any) => Promise<any>} options.run 实际处理函数
 * @param {(item: any) => string} [options.keyOf] 去重键；空字符串表示不去重
 * @param {(error: any, item: any) => void} [options.onError] 单个任务失败时的回调
 * @param {number} [options.maxPending] 最多等待多少条，避免异常页面把内存堆满
 */
export function createProcessQueue({ run, keyOf = () => '', onError = () => {}, maxPending = 8 } = {}) {
  if (typeof run !== 'function') throw new Error('process queue 需要 run 函数')
  const limit = Math.max(1, Math.floor(Number(maxPending) || 8))
  const pending = []
  const idleWaiters = []
  let active = null
  let draining = false

  function keyFor(item) {
    try {
      return String(keyOf(item) || '')
    } catch {
      return ''
    }
  }

  function push(item) {
    const key = keyFor(item)
    if (key && (active?.key === key || pending.some(entry => entry.key === key))) {
      return { ok: false, duplicate: true, key, size: size() }
    }
    if (pending.length >= limit) return { ok: false, full: true, key, size: size() }
    pending.push({ item, key })
    void drain()
    return { ok: true, key, size: size() }
  }

  function submit(item) {
    if (pending.length >= limit) {
      return Promise.resolve({ ok: false, code: 'queue-full', message: '等待整理的视频已满，请稍后再试' })
    }
    return new Promise((resolve, reject) => {
      pending.push({ item, key: keyFor(item), resolve, reject })
      void drain()
    })
  }

  async function drain() {
    if (draining) return
    draining = true
    try {
      while (pending.length) {
        active = pending.shift()
        // 先让调用方收到入队结果并发布发现事件，再开始处理。
        await Promise.resolve()
        try {
          const result = await run(active.item)
          active.resolve?.(result)
        } catch (error) {
          active.reject?.(error)
          try { onError(error, active.item) } catch { /* 日志回调失败时继续处理 */ }
        } finally {
          active = null
        }
      }
    } finally {
      draining = false
      for (const resolve of idleWaiters.splice(0)) resolve()
    }
  }

  function clear({ automaticOnly = false } = {}) {
    let cleared = 0
    for (let i = pending.length - 1; i >= 0; i--) {
      const entry = pending[i]
      if (automaticOnly && entry.resolve) continue
      pending.splice(i, 1)
      entry.resolve?.({ ok: false, code: 'cancelled', message: '整理任务已取消' })
      cleared++
    }
    return cleared
  }

  function size() {
    return pending.length + (active ? 1 : 0)
  }

  function whenIdle() {
    return draining ? new Promise(resolve => idleWaiters.push(resolve)) : Promise.resolve()
  }

  /** 是否有正在运行或等待中的任务满足条件；用于「同篇正在整理时不要改类型」。 */
  function busy(predicate = () => true) {
    if (active && predicate(active.item)) return true
    return pending.some((entry) => predicate(entry.item))
  }

  return { push, submit, clear, size, whenIdle, busy }
}

/**
 * 带生命周期状态的任务队列（W2.6/F03）。
 * 与旧 createProcessQueue 的串行 run 语义兼容；额外提供 taskId、取消与逐任务状态快照。
 * 真正的准备/提交语义由调用方的 run(item, control) 决定，本队列只负责排队、状态事件和 AbortSignal。
 */
export function createTaskQueue({ run, keyOf = () => '', onError = () => {}, onState = () => {}, maxPending = 8, maxPreparing = 1, rejectOnError = false } = {}) {
  if (typeof run !== 'function') throw new Error('task queue 需要 run 函数')
  const limit = Math.max(1, Math.floor(Number(maxPending) || 8))
  const prepareLimit = Math.max(1, Math.floor(Number(maxPreparing) || 1))
  const pending = []
  const tasks = new Map()
  const idleWaiters = []
  let seq = 0
  let live = 0
  let preparing = 0
  const terminal = new Set(['committed', 'unchanged', 'partial', 'cancelled', 'failed', 'recovery-required'])

  const now = () => Date.now()
  function keyFor(item) { try { return String(keyOf(item) || '') } catch { return '' } }
  function isLive(task) { return Boolean(task) && !task.settled && !terminal.has(task.state) }
  function snapshot(task) {
    return {
      taskId: task.id, state: task.state, createdAt: task.createdAt, updatedAt: task.updatedAt,
      key: task.key, automatic: Boolean(task.automatic), title: task.title, source: task.source,
      outcome: task.result?.outcome || '', notePath: task.result?.notePath || null,
      warnings: Array.isArray(task.result?.warnings) ? task.result.warnings.slice() : [],
      message: task.result?.message || task.error?.message || '', stats: (task.stats || []).slice(),
    }
  }
  function emitState(task, patch = {}) {
    try { onState(snapshot(task), patch) } catch { /* 状态监听不得影响主流程 */ }
  }
  function setState(task, next) {
    if (!task || task.settled || terminal.has(task.state)) return false
    if (task.state === next) return true
    task.state = next
    task.updatedAt = now()
    emitState(task)
    return true
  }
  function settle(task, result, state, error = null) {
    if (task.settled) return
    task.settled = true
    if (state && !terminal.has(task.state)) { task.state = state }
    if (result !== undefined) task.result = result
    task.updatedAt = now()
    live = Math.max(0, live - 1)
    emitState(task)
    if (error && task.reject) task.reject(error)
    else task.resolve?.(result)
    if (live === 0) for (const resolve of idleWaiters.splice(0)) resolve()
  }
  function outcomeState(result) {
    const o = result && typeof result === 'object' ? result.outcome : ''
    if (o === 'committed' || o === 'partial' || o === 'unchanged' || o === 'recovery-required' || o === 'cancelled' || o === 'failed') return o
    if (result?.skipped || result?.pending) return 'unchanged'
    if (result?.ok === true && (result?.notePath || result?.status === 'complete' || result?.status === 'incomplete')) return 'committed'
    if (result?.ok === true) return 'unchanged'
    return 'failed'
  }
  function newTask(item, options = {}) {
    seq += 1
    const id = options.taskId || ('task-' + now().toString(36) + '-' + seq.toString(36) + '-' + Math.random().toString(36).slice(2, 8))
    const controller = new AbortController()
    const title = (() => { try { return String(item?.title || '') } catch { return '' } })()
    const source = (() => { try { return String(item?.source || '') } catch { return '' } })()
    const task = {
      id, item, key: keyFor(item), createdAt: now(), updatedAt: now(), state: 'queued', settled: false,
      manual: options.manual !== false, automatic: Boolean(item?.automatic), title, source,
      controller, signal: controller.signal, stats: [], result: null, error: null,
    }
    task.resolve = null
    tasks.set(id, task)
    const ctx = {
      taskId: id,
      signal: controller.signal,
      get state() { return task.state },
      setState(next) { return setState(task, next) },
      recordStats(record) {
        if (!record || typeof record !== 'object') return
        task.stats.push({ ...record })
        task.updatedAt = now()
        emitState(task, { stats: record })
      },
      isCancelled() { return controller.signal.aborted || task.settled && task.state === 'cancelled' },
    }
    task.ctx = ctx
    live += 1
    return task
  }
  function full() { return pending.length >= limit }
  function duplicate(key) { if (!key) return null; for (const task of tasks.values()) if (isLive(task) && task.key === key) return task; return null }
  function push(item) {
    const key = keyFor(item)
    if (duplicate(key)) return { ok: false, duplicate: true, key, size: size() }
    if (full()) return { ok: false, full: true, key, size: size() }
    const task = newTask(item, { manual: false })
    pending.push(task); pump()
    return { ok: true, key, taskId: task.id, size: size() }
  }
  function submit(item) {
    if (full()) return Promise.resolve({ ok: false, code: 'queue-full', message: '等待整理的视频已满，请稍后再试' })
    const task = newTask(item, { manual: true })
    const promise = new Promise((resolve, reject) => { task.resolve = resolve; task.reject = reject })
    pending.push(task); pump()
    return promise
  }
  function enqueue(item) {
    if (full()) return { ok: false, code: 'queue-full', message: '等待整理的视频已满，请稍后再试' }
    const task = newTask(item, { manual: true })
    task.resolve = () => {}
    pending.push(task); pump()
    return { ok: true, accepted: true, taskId: task.id, state: 'queued' }
  }
  function pump() {
    if (live === 0) return
    while (preparing < prepareLimit && pending.length) {
      const task = pending.shift()
      if (!task || task.settled || task.state !== 'queued') continue
      preparing += 1
      setState(task, 'preparing')
      Promise.resolve().then(() => run(task.item, task.ctx)).then(result => {
        const final = result === undefined ? { ok: false, message: '任务没有返回结果' } : result
        task.result = final
        if (!task.settled) settle(task, final, outcomeState(final))
        preparing -= 1
        if (live > 0) pump()
      }).catch(error => {
        preparing -= 1
        task.error = error
        try { onError(error, task.item) } catch { /* 日志失败继续 */ }
        if (!task.settled) settle(task, { ok: false, code: error?.code || 'task-error', message: String(error?.message || error), outcome: error?.code === 'cancelled' ? 'cancelled' : 'failed' }, error?.code === 'cancelled' ? 'cancelled' : 'failed', rejectOnError ? error : null)
        if (live > 0) pump()
      })
    }
    if (live === 0) for (const resolve of idleWaiters.splice(0)) resolve()
  }
  function cancel(taskId) {
    const task = tasks.get(String(taskId || ''))
    if (!task) return { ok: false, code: 'task-not-found', message: '没有这个整理任务' }
    if (task.settled || terminal.has(task.state)) return { ok: false, code: 'task-finished', taskId: task.id, state: task.state, message: '任务已结束' }
    if (task.state === 'committing') return { ok: false, code: 'committing', taskId: task.id, state: task.state, message: '任务已进入提交阶段，不能取消' }
    const at = pending.indexOf(task)
    if (at >= 0) pending.splice(at, 1)
    const error = new Error('整理任务已取消'); error.name = 'AbortError'; error.code = 'cancelled'
    try { task.controller.abort(error) } catch {}
    settle(task, { ok: false, code: 'cancelled', outcome: 'cancelled', message: '整理任务已取消' }, 'cancelled')
    return { ok: true, taskId: task.id, state: 'cancelled', message: '整理任务已取消' }
  }
  function clear({ automaticOnly = false } = {}) {
    let cleared = 0
    for (let i = pending.length - 1; i >= 0; i--) {
      const task = pending[i]
      if (automaticOnly && task.manual) continue
      pending.splice(i, 1)
      try { task.controller.abort(Object.assign(new Error('整理任务已取消'), { name: 'AbortError', code: 'cancelled' })) } catch {}
      settle(task, { ok: false, code: 'cancelled', outcome: 'cancelled', message: '整理任务已取消' }, 'cancelled')
      cleared += 1
    }
    return cleared
  }
  function size() { let n = 0; for (const task of tasks.values()) if (isLive(task)) n += 1; return n }
  function whenIdle() { return live === 0 ? Promise.resolve() : new Promise(resolve => idleWaiters.push(resolve)) }
  function busy(predicate = () => true) { for (const task of tasks.values()) if (isLive(task) && predicate(task.item)) return true; return false }
  function getTask(taskId) { const task = tasks.get(String(taskId || '')); return task ? snapshot(task) : null }
  function listTasks() { return [...tasks.values()].map(snapshot) }
  return { push, submit, enqueue, clear, cancel, size, whenIdle, busy, getTask, listTasks }
}
