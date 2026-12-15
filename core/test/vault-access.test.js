import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { drainVaultQueue, runVaultTask, setVaultGuard, setVaultTimeout } from '../lib/obsidian.js'
import {
  VAULT_HINT,
  VaultBlockedError,
  VaultQueueTimeoutError,
  createVaultGuard,
  createVaultQueue,
  probeVaultAccess,
  withVaultTimeout,
} from '../lib/vault-access.js'
import { safeRename } from '../lib/vault-path.js'

test('probeVaultAccess reports ok for an existing directory', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-probe-'))
  try {
    const result = await probeVaultAccess(dir)
    assert.equal(result.ok, true)
    assert.equal(result.code, 'ok')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('probeVaultAccess reports missing for a nonexistent path', async () => {
  const result = await probeVaultAccess('/tmp/seen-definitely-not-here-' + Date.now())
  assert.equal(result.ok, false)
  assert.equal(result.code, 'missing')
})

test('guard blocks access and exposes the hint', () => {
  const guard = createVaultGuard({ initial: { ok: false, code: 'denied' } })
  const status = guard.status()
  assert.equal(status.ok, false)
  assert.equal(status.blocked, true)
  assert.equal(status.hint, VAULT_HINT)
  assert.throws(() => guard.ensure(), (error) => error instanceof VaultBlockedError && error.code === 'denied')
  guard.apply({ ok: true })
  assert.equal(guard.isBlocked(), false)
  assert.doesNotThrow(() => guard.ensure())
})

test('guard notifies subscribers on state changes', () => {
  const guard = createVaultGuard()
  const seen = []
  const off = guard.onChange((status) => seen.push(status.code))
  guard.noteBlocked('timeout', '太慢了')
  assert.deepEqual(seen, ['timeout'])
  guard.noteOk()
  assert.deepEqual(seen, ['timeout', 'ok'])
  off()
  guard.noteBlocked('error', '')
  assert.equal(seen.length, 2)
})

test('withVaultTimeout trips the breaker when the task hangs', async () => {
  const guard = createVaultGuard()
  const pending = new Promise(() => {})
  await assert.rejects(
    withVaultTimeout(pending, 30, guard),
    (error) => error instanceof VaultBlockedError && error.code === 'timeout',
  )
  assert.equal(guard.status().code, 'timeout')
})

test('createVaultQueue runs tasks one at a time', async () => {
  const queue = createVaultQueue()
  const order = []
  const first = queue.run(async () => {
    order.push('first-start')
    await new Promise((resolve) => setTimeout(resolve, 20))
    order.push('first-end')
    return 1
  })
  const second = queue.run(async () => {
    order.push('second-start')
    return 2
  })
  assert.equal(await first, 1)
  assert.equal(await second, 2)
  assert.deepEqual(order, ['first-start', 'first-end', 'second-start'])
})

test('超时不会让旧写入晚到覆盖新数据', async () => {
  const queue = createVaultQueue()
  const guard = createVaultGuard()
  let content = 'initial'
  const first = queue.run(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60))
    content = 'stale'
  })
  const timed = withVaultTimeout(first, 20, guard)
  const second = queue.run(async () => {
    content = 'fresh'
    return 'second'
  })
  await assert.rejects(timed, (error) => error instanceof VaultBlockedError && error.code === 'timeout')
  assert.equal(content, 'initial')
  assert.equal(await second, 'second')
  assert.equal(content, 'fresh')
})

test('drain 等队列真正排空，超时后任务仍占用队列', async () => {
  const queue = createVaultQueue()
  let release
  const task = queue.run(() => new Promise((resolve) => { release = resolve }))
  const early = await queue.drain({ timeoutMs: 20 })
  assert.deepEqual(early, { ok: false, timedOut: true })
  release('done')
  assert.equal(await task, 'done')
  const late = await queue.drain({ timeoutMs: 200 })
  assert.deepEqual(late, { ok: true, timedOut: false })
})

test('vault 熔断后已经排队的操作不会继续执行', async () => {
  const guard = createVaultGuard()
  setVaultGuard(guard)
  setVaultTimeout(20)
  let secondStarted = false
  try {
    const first = runVaultTask(() => new Promise(resolve => setTimeout(resolve, 60)))
    const second = runVaultTask(() => { secondStarted = true })
    const results = await Promise.allSettled([first, second])
    assert.equal(results[0].status, 'rejected')
    assert.equal(results[1].status, 'rejected')
    assert.equal(secondStarted, false)
    assert.equal(guard.status().code, 'timeout')
  } finally {
    await new Promise(resolve => setTimeout(resolve, 65))
    setVaultGuard(null)
    setVaultTimeout(10000)
  }
})

test('真实 vault 任务超时后 drain 不会提前放行，旧写入不会覆盖新写入', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-timeout-'))
  setVaultTimeout(20)
  try {
    const first = runVaultTask(async () => {
      await new Promise(resolve => setTimeout(resolve, 100))
      await writeFile(join(dir, 'note.txt'), 'stale')
    }).catch(error => error)
    await new Promise(resolve => setTimeout(resolve, 35))
    const early = await drainVaultQueue({ timeoutMs: 40 })
    assert.equal(early.ok, false)
    assert.equal(early.timedOut, true)
    setVaultTimeout(10000)
    const second = runVaultTask(() => writeFile(join(dir, 'note.txt'), 'fresh'))
    await Promise.allSettled([first, second])
    await drainVaultQueue({ timeoutMs: 500 })
    assert.equal(await readFile(join(dir, 'note.txt'), 'utf8'), 'fresh')
  } finally {
    setVaultTimeout(10000)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('5 个排队任务各自从开始执行时计时，不误触 TCC 熔断', async () => {
  const guard = createVaultGuard()
  setVaultGuard(guard)
  setVaultTimeout(30)
  const order = []
  try {
    const tasks = Array.from({ length: 5 }, (_, index) => runVaultTask(async () => {
      order.push('start-' + index)
      await new Promise((resolve) => setTimeout(resolve, 15))
      order.push('end-' + index)
      return index
    }))
    const results = await Promise.allSettled(tasks)
    assert.deepEqual(results.map((item) => item.status), ['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled', 'fulfilled'])
    assert.deepEqual(results.map((item) => item.value), [0, 1, 2, 3, 4])
    assert.deepEqual(order, ['start-0', 'end-0', 'start-1', 'end-1', 'start-2', 'end-2', 'start-3', 'end-3', 'start-4', 'end-4'])
    assert.equal(guard.isBlocked(), false)
    assert.equal(guard.status().code, 'ok')
  } finally {
    await drainVaultQueue({ timeoutMs: 500 })
    setVaultGuard(null)
    setVaultTimeout(10000)
  }
})

test('单任务底层挂死仍触发熔断，迟到成功不解熔断且不覆盖新写入', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-vault-late-'))
  const guard = createVaultGuard()
  setVaultGuard(guard)
  setVaultTimeout(30)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  try {
    const first = runVaultTask(async () => {
      await gate
      await writeFile(join(dir, 'note.txt'), 'stale')
    }).catch((error) => error)
    const firstError = await first
    assert.equal(firstError instanceof VaultBlockedError, true)
    assert.equal(firstError.code, 'timeout')
    assert.equal(guard.isBlocked(), true)
    assert.equal(guard.status().code, 'timeout')

    // 模拟重新探测后允许新写入：旧任务还挂着，但队列 tail 必须等它真正 settle。
    setVaultGuard(null)
    const second = runVaultTask(() => writeFile(join(dir, 'note.txt'), 'fresh'))
    release()
    await Promise.allSettled([first, second])
    await drainVaultQueue({ timeoutMs: 500 })
    assert.equal(await readFile(join(dir, 'note.txt'), 'utf8'), 'fresh')
    // 迟到的成功不能 noteOk 解掉刚才的 timeout 熔断。
    assert.equal(guard.isBlocked(), true)
  } finally {
    release()
    setVaultGuard(null)
    setVaultTimeout(10000)
    await drainVaultQueue({ timeoutMs: 500 })
    rmSync(dir, { recursive: true, force: true })
  }
})

test('drain() 阻塞至底层 settle：调用方已超时也不能提前放行', async () => {
  const queue = createVaultQueue()
  const guard = createVaultGuard()
  let release
  let finished = false
  const caller = queue.run(async () => {
    await new Promise((resolve) => { release = resolve })
    finished = true
    return 'done'
  }, { timeoutMs: 20, waitTimeoutMs: 1000, guard })
  await assert.rejects(caller, (error) => error instanceof VaultBlockedError && error.code === 'timeout')
  assert.equal(guard.status().code, 'timeout')
  const early = await queue.drain({ timeoutMs: 20 })
  assert.deepEqual(early, { ok: false, timedOut: true })
  assert.equal(finished, false)
  release()
  assert.deepEqual(await queue.drain({ timeoutMs: 500 }), { ok: true, timedOut: false })
  assert.equal(finished, true)
})

test('排队等待超时与底层 I/O 挂死超时分开：排队超时不熔断守卫', async () => {
  const queue = createVaultQueue()
  const guard = createVaultGuard()
  const blocker = queue.run(() => new Promise((resolve) => setTimeout(resolve, 120)), { timeoutMs: 30, guard })
  const waiter = queue.run(() => { throw new Error('等待超时的任务不应开始执行') }, { timeoutMs: 30, waitTimeoutMs: 15, guard })
  await assert.rejects(waiter, (error) => error instanceof VaultQueueTimeoutError && error.code === 'vault-queue-timeout' && error.vaultBlocked === false)
  assert.equal(guard.isBlocked(), false)
  const blockedError = await blocker.then(() => null, (error) => error)
  assert.equal(blockedError instanceof VaultBlockedError, true)
  assert.equal(blockedError.code, 'timeout')
  assert.equal(guard.status().code, 'timeout')
  assert.deepEqual(await queue.drain({ timeoutMs: 300 }), { ok: true, timedOut: false })
})

test('safeRename exclusive 用 link()+unlink() 原子独占发布，目标存在时不覆盖', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-exclusive-'))
  try {
    writeFileSync(join(dir, 'source.md'), '新')
    writeFileSync(join(dir, 'target.md'), '旧')
    await assert.rejects(
      () => safeRename({ vaultPath: dir, fromRelPath: 'source.md', toRelPath: 'target.md', exclusive: true }),
      (error) => error.code === 'EEXIST',
    )
    assert.equal(readFileSync(join(dir, 'target.md'), 'utf8'), '旧')
    assert.equal(existsSync(join(dir, 'source.md')), true)

    const target = await safeRename({ vaultPath: dir, fromRelPath: 'source.md', toRelPath: 'published.md', exclusive: true })
    assert.equal(readFileSync(target, 'utf8'), '新')
    assert.equal(existsSync(join(dir, 'source.md')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('safeRename exclusive 对 EXDEV 与不支持硬链接的文件系统给明确错误，绝不回退非原子写', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-exclusive-err-'))
  try {
    writeFileSync(join(dir, 'source.md'), '新')
    const exdev = Object.assign(new Error('cross-device link not permitted'), { code: 'EXDEV' })
    await assert.rejects(
      () => safeRename({ vaultPath: dir, fromRelPath: 'source.md', toRelPath: 'out1.md', exclusive: true, linkImpl: async () => { throw exdev } }),
      (error) => error.code === 'vault-path-exdev' && /跨盘/.test(error.message),
    )
    assert.equal(existsSync(join(dir, 'out1.md')), false)

    let statCalls = 0
    await assert.rejects(
      () => safeRename({ vaultPath: dir, fromRelPath: 'source.md', toRelPath: 'out2.md', exclusive: true, statImpl: async () => ({ dev: statCalls++ ? 2 : 1 }) }),
      (error) => error.code === 'vault-path-exdev' && /跨盘/.test(error.message),
    )

    const unsupported = Object.assign(new Error('operation not supported'), { code: 'EOPNOTSUPP', syscall: 'link' })
    await assert.rejects(
      () => safeRename({ vaultPath: dir, fromRelPath: 'source.md', toRelPath: 'out3.md', exclusive: true, linkImpl: async () => { throw unsupported } }),
      (error) => error.code === 'vault-path-hardlink-unsupported' && /硬链接/.test(error.message),
    )
    assert.equal(existsSync(join(dir, 'out3.md')), false)
    assert.equal(existsSync(join(dir, 'source.md')), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
