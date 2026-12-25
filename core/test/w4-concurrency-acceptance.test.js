import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { apply } from '../lib/index.js'

function fakeCtx() {
  return {
    get: () => undefined,
    effect: (fn) => fn(),
    tools: { register: () => () => {} },
    llm: {
      listProviders: () => [{ id: 'fake', models: [{ id: 'fake-model' }] }],
      stream: async function* () { yield { type: 'text-delta', text: '{}' } },
    },
  }
}

function tempRoot(t, label) {
  const root = mkdtempSync(join(tmpdir(), `seen-w41-${label}-`))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function harness(ctx, root) {
  return apply(ctx, {
    vaultPath: join(root, 'vault'),
    stateDir: join(root, 'state'),
    autoStart: false,
    exposeController: true,
    provider: 'fake',
    model: 'fake-model',
    enableMnemon: false,
    fetchContent: false,
    fetchTranscript: false,
    openInObsidian: false,
  })
}

function reply(value) {
  return { type: 'text-delta', text: JSON.stringify(value) }
}

function withTimeout(promise, ms, label) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`等待超时：${label}`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function waitForAbort(signal, onAbort) {
  return new Promise((resolve, reject) => {
    const abort = () => {
      onAbort?.()
      reject(signal.reason || Object.assign(new Error('已取消'), { name: 'AbortError', code: 'ABORT_ERR' }))
    }
    if (signal?.aborted) return abort()
    signal?.addEventListener('abort', abort, { once: true })
  })
}

function snapshotFiles(dir, base = dir, result = []) {
  if (!existsSync(dir)) return result
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) snapshotFiles(full, base, result)
    else result.push({ path: relative(base, full), text: readFileSync(full, 'utf8') })
  }
  return result.sort((a, b) => a.path.localeCompare(b.path))
}

function summaryReply(summary) {
  return {
    summary,
    keyPoints: [{ title: '要点', points: ['内容'] }],
    reviewCards: [{ question: '问?', answer: '答' }],
  }
}

test('仅手动模式仍保护手动整理和等待队列，暂停轮询不取消手动任务', async t => {
  const root = tempRoot(t, 'manual-storage')
  const ctx = fakeCtx()
  const reached = Promise.withResolvers(), release = Promise.withResolvers()
  ctx.llm.stream = async function* ({ system }) {
    if (system.includes('分类助手')) {
      reached.resolve()
      await release.promise
      yield reply({ isCourse: true, subject: '测试学科' })
    } else yield reply(summaryReply('摘要'))
  }
  const api = harness(ctx, root)
  await api.ready
  api.setPollInterval(600000)
  api.start()
  const jobs = Promise.all([1, 2].map(n => api.scan({ title: '手动整理' + n, url: 'https://youtu.be/ManualTest' + n,
    transcript: '正在整理的材料。'.repeat(50) })))
  try {
    await withTimeout(reached.promise, 4000, '手动整理')
    await api.study.write('preferences', { mode: 'manual' })
    const report = await api.storage.missingNotes()
    assert.equal(report.reason, 'busy')
    assert.doesNotMatch(report.message, /暂停/)
    assert.match(report.message, /整理/)
    api.stop()
    assert.equal((await api.getStatus({ compact: true })).queue, 2)
    await assert.rejects(api.storage.prepare('enable'), { code: 'storage-busy' })
  } finally { api.stop(); release.resolve(); await jobs }
  for (const result of await jobs) assert.equal(result.outcome, 'committed')
  assert.ok((await api.storage.prepare('enable')).token)
})

test('W4.1 并发验收：慢整理阻塞期间完成评分，提交后保留最新评分与手写区', async t => {
  const root = tempRoot(t, 'slow-grade')
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  let blocked = false
  let reachedResolve
  const reached = new Promise(resolve => { reachedResolve = resolve })
  let releaseResolve
  const gate = new Promise(resolve => { releaseResolve = resolve })
  const ctx = fakeCtx()
  ctx.llm.stream = async function* ({ system }) {
    if (system.includes('分类助手')) {
      yield reply({ isCourse: true, subject: '测试学科', title: 'W4.1 慢整理并发验收' })
      return
    }
    if (system.includes('学习笔记整理专家')) {
      if (blocked) { reachedResolve(); await gate }
      yield reply(summaryReply('摘要'))
      return
    }
    yield reply({})
  }
  const api = harness(ctx, root)
  await api.ready
  const first = await api.scan({
    title: 'W4.1 慢整理并发验收',
    url: 'https://youtu.be/W41Slow0001',
    transcript: '这是一段用于并发验收的本地字幕文本，包含足够多文字。'.repeat(20),
  })
  assert.equal(first.ok, true, first.message)
  assert.equal(first.outcome, 'committed')
  const offer = await api.storage.prepare('enable')
  const confirmed = await api.storage.confirm(offer.token)
  assert.equal(confirmed.mode, 'writer')
  const initial = await api.study.read('cards', { all: '1' })
  assert.equal(initial.total, 1)
  assert.equal(initial.done, 0)
  const cardId = initial.cards[0].cardId
  blocked = true
  const slow = api.resummarizeNote({ notePath: first.notePath })
  await withTimeout(reached, 4000, '总结阶段进入阻塞门')

  const cards = await api.study.read('cards')
  assert.equal(cards.total, 1)
  assert.equal(cards.cards.length, 1)
  await api.study.write('grade', { ...cards.cards[0], rating: 'hard' })
  const reflectionText = 'W4.1 慢整理期间的评分后手写补充'
  const reflected = await api.study.write('reflection', { notePath: first.notePath, text: reflectionText })
  assert.equal(reflected.ok, true, reflected.message)
  const during = await api.study.read('cards', { all: '1' })
  const duringCard = during.cards.find(card => card.cardId === cardId)
  assert.ok(duringCard, '评分后的卡片仍应可读')
  assert.equal(duringCard.rating, 'hard')
  assert.equal(duringCard.attempts, 1)
  assert.equal(during.done, 1)
  const duringNote = readFileSync(join(vaultPath, first.notePath), 'utf8')
  assert.ok(duringNote.includes(reflectionText))

  releaseResolve()
  const result = await slow
  assert.equal(result.ok, true, result.message)
  assert.equal(result.outcome, 'committed')
  assert.equal(result.persisted, true)
  const after = await api.study.read('cards', { all: '1' })
  const afterCard = after.cards.find(card => card.cardId === cardId)
  assert.ok(afterCard, '整理提交后卡片身份应保持')
  assert.equal(afterCard.rating, 'hard')
  assert.equal(afterCard.attempts, 1)
  assert.equal(after.done, 1)
  const finalNote = readFileSync(join(vaultPath, first.notePath), 'utf8')
  assert.ok(finalNote.includes(reflectionText))
  assert.equal(finalNote.split(reflectionText).length - 1, 1)
  assert.ok(readFileSync(join(stateDir, 'state.json'), 'utf8').includes('"hard"'))
})

test('W4.1 外部编辑验收：总结期间改动受管正文后拒绝覆盖，返回 note-changed 与 recovery-required', async t => {
  const root = tempRoot(t, 'external-edit')
  const vaultPath = join(root, 'vault')
  let blocked = false
  let reachedResolve
  const reached = new Promise(resolve => { reachedResolve = resolve })
  let releaseResolve
  const gate = new Promise(resolve => { releaseResolve = resolve })
  const ctx = fakeCtx()
  ctx.llm.stream = async function* ({ system }) {
    if (system.includes('分类助手')) {
      yield reply({ isCourse: true, subject: '测试学科', title: 'W4.1 外部编辑验收' })
      return
    }
    if (system.includes('学习笔记整理专家')) {
      if (blocked) {
        reachedResolve()
        await gate
        yield reply(summaryReply('重新整理后的受管摘要'))
      } else {
        yield reply(summaryReply('初始受管摘要'))
      }
      return
    }
    yield reply({})
  }
  const api = harness(ctx, root)
  await api.ready
  const first = await api.scan({
    title: 'W4.1 外部编辑验收',
    url: 'https://youtu.be/W41Edit00001',
    transcript: '这是一段用于外部编辑验收的本地字幕文本，包含足够多文字。'.repeat(20),
  })
  assert.equal(first.ok, true, first.message)
  assert.equal(first.outcome, 'committed')
  const noteFile = join(vaultPath, first.notePath)
  const initialNote = readFileSync(noteFile, 'utf8')
  assert.ok(initialNote.includes('初始受管摘要'))
  assert.ok(initialNote.includes('<!-- MANUAL:START -->'))
  const historyBefore = structuredClone(api.getHistory())
  const savedBefore = api.getEvents().filter(event => event.type === 'saved').length
  blocked = true
  const pending = api.resummarizeNote({ notePath: first.notePath })
  await withTimeout(reached, 4000, '重整理总结阶段进入阻塞门')

  const externalManagedText = '外部编辑写入的受管正文，整理不得覆盖。'
  const externalManualText = '外部编辑同时保留的手写区。'
  let externalNote = initialNote.replace('初始受管摘要', externalManagedText)
  externalNote = externalNote.replace('<!-- MANUAL:START -->', `<!-- MANUAL:START -->\n\n${externalManualText}`)
  assert.notEqual(externalNote, initialNote)
  assert.ok(externalNote.includes(externalManagedText))
  assert.ok(externalNote.includes(externalManualText))
  writeFileSync(noteFile, externalNote, 'utf8')

  releaseResolve()
  const result = await pending
  await delay(120)
  assert.equal(result.ok, false)
  assert.equal(result.outcome, 'recovery-required')
  assert.equal(result.code, 'note-changed')
  assert.equal(result.notePath, first.notePath)
  assert.match(result.message, /笔记正文在整理期间已改变/)
  assert.ok(result.warnings.some(item => item.includes('已停止覆盖')))
  assert.equal(readFileSync(noteFile, 'utf8'), externalNote)
  const disk = readFileSync(noteFile, 'utf8')
  assert.ok(disk.includes(externalManagedText))
  assert.ok(disk.includes(externalManualText))
  assert.equal(disk.includes('重新整理后的受管摘要'), false)
  assert.deepEqual(api.getHistory(), historyBefore)
  assert.equal(api.getEvents().filter(event => event.type === 'saved').length, savedBefore)
})

test('W4.1 取消验收：准备阶段取消穿透到 LLM AbortSignal，不重试、不写笔记、不调用备用模型', async t => {
  const root = tempRoot(t, 'cancel-prepare')
  const vaultPath = join(root, 'vault')
  const stateFile = join(root, 'state', 'state.json')
  let classifyCalls = 0
  let summaryCalls = 0
  let backupCalls = 0
  const models = []
  let sawAbort = false
  let startedResolve
  const started = new Promise(resolve => { startedResolve = resolve })
  let abortedResolve
  const aborted = new Promise(resolve => { abortedResolve = resolve })
  let firstFinishedResolve
  const firstFinished = new Promise(resolve => { firstFinishedResolve = resolve })
  const ctx = fakeCtx()
  ctx.llm.stream = async function* ({ system, signal, model }) {
    models.push(model)
    if (model === 'backup-model') backupCalls += 1
    if (system.includes('分类助手')) {
      classifyCalls += 1
      if (classifyCalls === 1) {
        startedResolve()
        try {
          await waitForAbort(signal, () => { sawAbort = true; abortedResolve() })
        } finally {
          firstFinishedResolve()
        }
        return
      }
      await delay(10)
      yield reply({ isCourse: true, subject: '测试学科', title: '准备阶段不应迟到写入' })
      return
    }
    if (system.includes('学习笔记整理专家')) {
      summaryCalls += 1
      await delay(10)
      yield reply(summaryReply('准备阶段取消后不应写入的摘要'))
      return
    }
    yield reply({})
  }
  const api = harness(ctx, root)
  await api.ready
  api.setModel({ provider: 'fake', model: 'fake-model', fallbackModel: 'backup-model' })
  const vaultBefore = snapshotFiles(vaultPath)
  const stateBefore = existsSync(stateFile) ? readFileSync(stateFile, 'utf8') : null
  const queued = api.enqueueTask({
    title: 'W4.1 准备阶段取消验收',
    url: 'https://youtu.be/W41CancelPrep',
    transcript: '足够长的本地字幕文本，用于准备阶段取消验收。',
  })
  assert.equal(queued.ok, true, queued.message)
  await withTimeout(started, 4000, '分类阶段开始')
  assert.equal(api.getTask(queued.taskId).state, 'preparing')
  const cancelled = api.cancelTask(queued.taskId)
  assert.equal(cancelled.ok, true, cancelled.message)
  assert.equal(cancelled.state, 'cancelled')
  assert.equal(api.getTask(queued.taskId).state, 'cancelled')
  await withTimeout(aborted, 4000, '分类请求收到 AbortSignal')
  await withTimeout(firstFinished, 4000, '取消后的分类流退出')
  await delay(180)
  assert.equal(sawAbort, true)
  assert.equal(classifyCalls, 1)
  assert.equal(summaryCalls, 0)
  assert.equal(backupCalls, 0)
  assert.deepEqual(models, ['fake-model'])
  assert.equal(api.getHistory().length, 0)
  assert.equal(api.getEvents().filter(event => event.type === 'saved').length, 0)
  assert.deepEqual(snapshotFiles(vaultPath), vaultBefore)
  const stateAfter = existsSync(stateFile) ? readFileSync(stateFile, 'utf8') : null
  assert.equal(stateAfter, stateBefore)
})

test('W4.1 取消验收：总结阶段取消后备用模型调用为 0，且无迟到笔记、历史或 saved 事件', async t => {
  const root = tempRoot(t, 'cancel-summary')
  const vaultPath = join(root, 'vault')
  const stateFile = join(root, 'state', 'state.json')
  let classifyCalls = 0
  let summaryCalls = 0
  let backupCalls = 0
  const models = []
  let sawAbort = false
  let summaryStartedResolve
  const summaryStarted = new Promise(resolve => { summaryStartedResolve = resolve })
  let abortedResolve
  const aborted = new Promise(resolve => { abortedResolve = resolve })
  let firstSummaryFinishedResolve
  const firstSummaryFinished = new Promise(resolve => { firstSummaryFinishedResolve = resolve })
  const ctx = fakeCtx()
  ctx.llm.stream = async function* ({ system, signal, model }) {
    models.push(model)
    if (model === 'backup-model') backupCalls += 1
    if (system.includes('分类助手')) {
      classifyCalls += 1
      yield reply({ isCourse: true, subject: '测试学科', title: 'W4.1 总结阶段取消验收' })
      return
    }
    if (system.includes('学习笔记整理专家')) {
      summaryCalls += 1
      if (summaryCalls === 1) {
        summaryStartedResolve()
        try {
          await waitForAbort(signal, () => { sawAbort = true; abortedResolve() })
        } finally {
          firstSummaryFinishedResolve()
        }
        return
      }
      await delay(10)
      yield reply(summaryReply('总结阶段取消后不应迟到写入的摘要'))
      return
    }
    yield reply({})
  }
  const api = harness(ctx, root)
  await api.ready
  api.setModel({ provider: 'fake', model: 'fake-model', fallbackModel: 'backup-model' })
  const vaultBefore = snapshotFiles(vaultPath)
  const stateBefore = existsSync(stateFile) ? readFileSync(stateFile, 'utf8') : null
  const queued = api.enqueueTask({
    title: 'W4.1 总结阶段取消验收',
    url: 'https://youtu.be/W41CancelSummary',
    transcript: '足够长的本地字幕文本，用于总结阶段取消与备用模型验收。',
  })
  assert.equal(queued.ok, true, queued.message)
  await withTimeout(summaryStarted, 4000, '总结阶段开始')
  assert.equal(api.getTask(queued.taskId).state, 'preparing')
  const cancelled = api.cancelTask(queued.taskId)
  assert.equal(cancelled.ok, true, cancelled.message)
  assert.equal(cancelled.state, 'cancelled')
  assert.equal(api.getTask(queued.taskId).state, 'cancelled')
  await withTimeout(aborted, 4000, '总结请求收到 AbortSignal')
  await withTimeout(firstSummaryFinished, 4000, '取消后的总结流退出')
  await delay(180)
  assert.equal(sawAbort, true)
  assert.equal(classifyCalls, 1)
  assert.equal(summaryCalls, 1)
  assert.equal(backupCalls, 0)
  assert.deepEqual(models, ['fake-model', 'fake-model'])
  assert.equal(api.getTask(queued.taskId).state, 'cancelled')
  assert.equal(api.getHistory().length, 0)
  assert.equal(api.getEvents().filter(event => event.type === 'saved').length, 0)
  assert.deepEqual(snapshotFiles(vaultPath), vaultBefore)
  const stateAfter = existsSync(stateFile) ? readFileSync(stateFile, 'utf8') : null
  assert.equal(stateAfter, stateBefore)
})
