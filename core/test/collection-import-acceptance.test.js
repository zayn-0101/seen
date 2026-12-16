/**
 * Track B E5.3 独立验收补测：隐私零泄漏、不读正文与边界矩阵。
 *
 * 本文件只新增验收测试，不改生产代码与既有测试。
 * 协议 §7 覆盖对照（1–10）：
 *   7.1  B 站多 P 原序/身份/标题 —— collection-import.test.js buildBilibiliCollection 组 + engine B 站预览组。
 *   7.2  YouTube playlist 校验、条目顺序、unavailable/duplicate、数量边界 —— collection-import.test.js + engine YouTube 组。
 *   7.3  分页/TTL/20 个预览缓存且不写 state —— collection-import.test.js 的 collectionPageInfo/createCollectionPreviewStore 组 + engine 分页/过期组。
 *   7.4  状态现算 new/collected/removed/queued/failed/incomplete/duplicate —— engine 状态规则组。
 *   7.5  入队守卫、整批预检、升序、并发 —— engine invalid-index/precheck/concurrent 组。
 *   7.6  队满、remainingIndexes 与无自动重试 —— engine 队满组 + 本文件「无后台自动重试」两组（补等待窗口与状态不变）。
 *   7.7  accepted taskId 可取 GET /api/tasks/:id、无 batch 记录 —— collection-import-http.test.js 成功形状组。
 *   7.8  readOnly 与 HTTP 错误矩阵 —— collection-import-http.test.js §5 组 + 本文件 HTTP 剩余边界三组（URL 超长/控制字符、indexes>20、恶意 previewId）。
 *   7.9  安全隐私、preview 不读文件、state 不变 —— 本文件「隐私零泄漏」与「读取探针」组（补真实 apply + canary + 日志/usage）。
 *   7.10 回归 —— npm run check && npm test；基线 861 加本文件新测。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { fork } from 'node:child_process'
import { request as httpRequest } from 'node:http'
import { once } from 'node:events'
import { apply } from '../lib/index.js'
import { defaultState } from '../lib/state.js'
import { createUsageStore } from '../../server/llm.js'

const COLLECTION_DEPS = Symbol.for('seen.collection.testDeps')
const serverEntry = resolve(dirname(fileURLToPath(import.meta.url)), '../../server/index.js')
const ROOT = '视频笔记'
const SUBJECT = '学习'

function makeCtx(counter = { stream: 0 }) {
  return {
    get: () => undefined,
    effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    tools: { register: () => () => {} },
    llm: {
      listProviders: () => [{ id: 'fake', models: [{ id: 'fake-model' }] }],
      stream: async function* () { counter.stream += 1; yield { type: 'text-delta', text: '{}' } },
    },
  }
}

function makeYtPayload(ids, title = 'E5.3 验收合集') {
  return { title, entries: ids.map((id, i) => ({ videoId: id, title: '视频' + (i + 1), durationSec: 100 + i })) }
}

async function makeEngine(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'seen-e5-acc-'))
  const vaultPath = join(dir, 'vault')
  const stateDir = join(dir, 'state')
  await mkdir(vaultPath, { recursive: true })
  await mkdir(stateDir, { recursive: true })
  if (options.state) await writeFile(join(stateDir, 'state.json'), JSON.stringify(options.state))
  if (options.lock) await writeFile(join(stateDir, 'instance.lock'), String(process.ppid))
  const counter = options.counter || { stream: 0 }
  const api = apply(makeCtx(counter), {
    vaultPath, stateDir, noteRoot: ROOT, autoStart: false, exposeController: true,
    provider: 'fake', model: 'fake-model', enableMnemon: false, openInObsidian: false,
    [COLLECTION_DEPS]: options.deps || {},
  })
  await api.ready
  t.after(async () => { try { api.stop() } catch {} ; await rm(dir, { recursive: true, force: true }) })
  return { api, dir, vaultPath, stateDir, counter }
}

async function listFilesDeep(root) {
  const out = []
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile()) out.push(path)
    }
  }
  await walk(root)
  return out
}

function assertNoSentinel(text, label, sentinels) {
  for (const sentinel of sentinels) assert.equal(String(text).includes(sentinel), false, label + ' 泄漏 canary: ' + sentinel)
}

function assertFourOnly(result, status, code, message) {
  assert.equal(result.status, status, result.text)
  assert.equal(result.data?.ok, false)
  assert.equal(result.data?.code, code)
  if (message !== undefined) assert.equal(result.data?.message, message)
  assert.equal(typeof result.data?.message, 'string')
  assert.ok(result.data.message.length > 0)
  assert.equal(result.data.error, result.data.message)
  assert.deepEqual(Object.keys(result.data).sort(), ['code', 'error', 'message', 'ok'])
  assert.equal(Object.hasOwn(result.data, 'stack'), false)
  assert.doesNotMatch(result.text, /(?:^|\n)\s+at\s+|stack/i)
}

const BODY_CANARY = 'E5.3_ACCEPTANCE_BODY_CANARY_8d2f0c1a'
const MANUAL_CANARY = 'E5.3_ACCEPTANCE_MANUAL_CANARY_6b4e2a9d'
const REVIEW_CANARY = 'E5.3_ACCEPTANCE_REVIEW_CANARY_c70f5a62'
const API_KEY_SENTINEL = 'E5.3_ACCEPTANCE_API_KEY_SENTINEL_2a19c4d7'
const COOKIE_SENTINEL = 'E5.3_ACCEPTANCE_COOKIE_SENTINEL_SESSDATA_97e1'
const ALL_SENTINELS = [BODY_CANARY, MANUAL_CANARY, REVIEW_CANARY, API_KEY_SENTINEL, COOKIE_SENTINEL]

test('E5.3 §6/§7.9 隐私零泄漏：真实 apply 有已收录行时 preview/page/enqueue 不读笔记、不调模型，state/log/usage 无 canary', async (t) => {
  const state = defaultState()
  state.seen = { 'e5-acceptance-seen': { at: 1700000000000, title: '既有已看记录' } }
  state.subjects[SUBJECT] = {
    videos: [{
      title: '已收录的合集第一集', subject: SUBJECT, source: 'youtube', videoId: 'collected01',
      url: 'https://www.youtube.com/watch?v=collected01',
      notePath: ROOT + '/笔记/' + SUBJECT + '/已收录的合集第一集.md', status: 'complete', quality: 5, createdAt: 1000,
    }],
  }
  state.removed = {
    [ROOT + '/笔记/' + SUBJECT + '/已移出合集篇.md']: {
      source: 'youtube', videoId: 'removedvid1', title: '已移出合集篇',
      notePath: ROOT + '/笔记/' + SUBJECT + '/已移出合集篇.md',
    },
  }
  state.learning = {
    notes: { 'learn-note-1': { seen: 2, lastAt: 7 } },
    cards: { 'learn-card-1': { seen: 1, interval: 3 } },
    sessions: [{ at: 7, correct: 1 }],
  }

  const ids = ['collected01', 'freshvid001', 'removedvid1', 'freshvid002', 'freshvid003']
  const deps = { fetchYoutubePlaylist: async () => makeYtPayload(ids) }
  const fx = await makeEngine(t, { deps, state })
  const statePath = join(fx.stateDir, 'state.json')
  const notePath = join(fx.vaultPath, ROOT, '笔记', SUBJECT, '已收录的合集第一集.md')
  const reviewPath = join(fx.vaultPath, ROOT, '资料', '回顾', '2026-W50.md')
  await mkdir(dirname(notePath), { recursive: true })
  await mkdir(dirname(reviewPath), { recursive: true })
  await writeFile(notePath, ['# 已收录的合集第一集', '', '正文 ' + BODY_CANARY, '', '## 我的补充', '', MANUAL_CANARY].join('\n'))
  await writeFile(reviewPath, '# 每周回顾\n\n' + REVIEW_CANARY + '\n')
  await chmod(notePath, 0o000)
  await writeFile(join(fx.stateDir, 'llm.json'), JSON.stringify({
    provider: 'fixture', baseURL: 'http://127.0.0.1:9/v1', model: 'fake-model',
    apiKey: API_KEY_SENTINEL, cookie: COOKIE_SENTINEL,
  }))
  await writeFile(join(fx.stateDir, 'poll.log.1'), 'rotated-log-before-E5.3-acceptance\n')
  const usageStore = createUsageStore(join(fx.stateDir, 'usage.json'))
  await usageStore.record({ at: Date.now(), stage: 'collection-acceptance', provider: 'fixture', model: 'fake-model', outcome: 'ok', attempts: 1, elapsedMs: 1, usageAvailable: false })
  await usageStore.summary()
  fx.api.setEditorPass(true)
  fx.api.setEditorPass(false)

  const beforeStateText = await readFile(statePath, 'utf8')
  const beforeState = JSON.parse(beforeStateText)
  assert.ok(Object.keys(beforeState.seen).length > 0)
  assert.ok(Object.keys(beforeState.removed).length > 0)
  assert.ok(Object.keys(beforeState.learning.notes).length > 0)
  assert.ok(Object.keys(beforeState.learning.cards).length > 0)
  assert.ok(beforeState.learning.sessions.length > 0)
  assert.ok(beforeStateText.includes(ROOT + '/笔记/' + SUBJECT + '/已收录的合集第一集.md'))

  const nodeRequire = createRequire(import.meta.url)
  const fsp = nodeRequire('node:fs/promises')
  const nodeModule = nodeRequire('node:module')
  const originalReadFile = fsp.readFile
  const readPaths = []
  fsp.readFile = async function patchedReadFile(file, ...args) {
    readPaths.push(String(file))
    return originalReadFile.call(this, file, ...args)
  }
  nodeModule.syncBuiltinESMExports()

  let preview, page, enqueue
  try {
    preview = await fx.api.collectionPreview({ url: 'https://www.youtube.com/playlist?list=PLacceptprivacy' })
    assert.equal(preview.ok, true, JSON.stringify(preview))
    assert.match(preview.previewId, /^[0-9a-f]{32}$/)
    assert.deepEqual(preview.items.map((item) => item.status), ['collected', 'new', 'removed', 'new', 'new'])
    assert.equal(preview.total, 5)

    page = await fx.api.collectionPreviewPage({ previewId: preview.previewId, page: 1, pageSize: 2 })
    assert.equal(page.ok, true)
    assert.deepEqual(page.items.map((item) => item.status), ['collected', 'new'])

    const enqueueCalls = []
    fx.api.enqueueTask = (input) => {
      enqueueCalls.push(input)
      return { ok: true, accepted: true, taskId: 'e5-acceptance-task-1', state: 'queued' }
    }
    enqueue = await fx.api.collectionEnqueue({ previewId: preview.previewId, indexes: [4] })
    assert.equal(enqueue.ok, true, JSON.stringify(enqueue))
    assert.equal(enqueue.acceptedCount, 1)
    assert.equal(enqueue.accepted[0].index, 4)
    assert.equal(enqueue.accepted[0].taskId, 'e5-acceptance-task-1')
    assert.deepEqual(enqueue.remainingIndexes, [])
    assert.equal(enqueue.stopped, null)
    assert.equal(enqueueCalls.length, 1)

    assert.equal(readPaths.filter((path) => path.includes(fx.vaultPath)).length, 0, 'preview/page/enqueue 读取了 vault 内文件: ' + readPaths.join(', '))
    assert.equal(readPaths.some((path) => path.includes('.md')), false)
    assert.equal(fx.counter.stream, 0, 'collection 操作不得调用模型')

    const afterStateText = await readFile(statePath, 'utf8')
    assert.equal(readPaths.some((path) => path.includes('state.json')), true, 'readFile 探针未生效')
    const afterState = JSON.parse(afterStateText)
    assert.equal(afterStateText, beforeStateText, 'collection 操作不得改写 state.json')
    assert.deepEqual(afterState.seen, beforeState.seen)
    assert.deepEqual(afterState.removed, beforeState.removed)
    assert.deepEqual(afterState.learning, beforeState.learning)
    assert.equal(fx.api.listTasks().length, 0)
  } finally {
    fsp.readFile = originalReadFile
    nodeModule.syncBuiltinESMExports()
  }

  const responseText = [preview, page, enqueue].map((value) => JSON.stringify(value)).join('\n')
  assertNoSentinel(responseText, 'collection 响应', ALL_SENTINELS)

  const allFiles = await listFilesDeep(fx.stateDir)
  const relative = allFiles.map((path) => path.slice(fx.stateDir.length + 1).replaceAll('\\', '/'))
  assert.ok(relative.includes('poll.log'), '应有真实 poll.log: ' + relative.join(', '))
  assert.ok(relative.includes('poll.log.1'), '应有轮转日志 poll.log.1')
  assert.ok(relative.includes('usage.json'))
  assert.ok(relative.includes('state.json'))
  for (const file of allFiles) {
    if (file.endsWith('/llm.json')) continue
    const text = await readFile(file, 'utf8')
    assertNoSentinel(text, 'stateDir/' + file.slice(fx.stateDir.length + 1), ALL_SENTINELS)
  }
  const pollText = await readFile(join(fx.stateDir, 'poll.log'), 'utf8')
  assert.ok(pollText.length > 0)
  assert.ok(pollText.includes('editor.pass='), 'poll.log 应来自真实 logger')
  const usageText = await readFile(join(fx.stateDir, 'usage.json'), 'utf8')
  assert.ok(usageText.includes('"months"'))
})

test('E5.3 §6 读取探针：不可读笔记存在时 preview/page 仍成功，vault 内 readFile 为 0', async (t) => {
  const state = defaultState()
  state.subjects[SUBJECT] = {
    videos: [{ title: '已收录', subject: SUBJECT, source: 'youtube', videoId: 'collected01', notePath: ROOT + '/笔记/' + SUBJECT + '/已收录.md', status: 'complete' }],
  }
  const fx = await makeEngine(t, { deps: { fetchYoutubePlaylist: async () => makeYtPayload(['collected01', 'freshvid001']) }, state })
  const notePath = join(fx.vaultPath, ROOT, '笔记', SUBJECT, '已收录.md')
  await mkdir(dirname(notePath), { recursive: true })
  await writeFile(notePath, BODY_CANARY)
  await chmod(notePath, 0o000)

  let unreadable = false
  try { await readFile(notePath, 'utf8') } catch (error) { unreadable = error.code === 'EACCES' || error.code === 'EPERM' }
  assert.equal(unreadable, true, 'chmod 000 的笔记应不可读，才能证明 preview 没读它')

  const nodeRequire = createRequire(import.meta.url)
  const fsp = nodeRequire('node:fs/promises')
  const nodeModule = nodeRequire('node:module')
  const originalReadFile = fsp.readFile
  const readPaths = []
  fsp.readFile = async function patchedReadFile(file, ...args) {
    readPaths.push(String(file))
    return originalReadFile.call(this, file, ...args)
  }
  nodeModule.syncBuiltinESMExports()
  try {
    const preview = await fx.api.collectionPreview({ url: 'https://www.youtube.com/playlist?list=PLreadprobe' })
    assert.equal(preview.ok, true)
    assert.deepEqual(preview.items.map((item) => item.status), ['collected', 'new'])
    const page = await fx.api.collectionPreviewPage({ previewId: preview.previewId })
    assert.equal(page.ok, true)
    assert.equal(readPaths.filter((p) => p.includes(fx.vaultPath)).length, 0)
    assert.equal(readPaths.some((p) => p.includes('.md')), false)
  } finally {
    fsp.readFile = originalReadFile
    nodeModule.syncBuiltinESMExports()
  }
})

test('E5.3 §7.6 无后台自动重试：成功 enqueue 后等待窗口内 enqueue 调用与任务集合不自行变化', async (t) => {
  const ids = ['waitvid0001', 'waitvid0002', 'waitvid0003']
  const fx = await makeEngine(t, { deps: { fetchYoutubePlaylist: async () => makeYtPayload(ids) } })
  const preview = await fx.api.collectionPreview({ url: 'https://www.youtube.com/playlist?list=PLwaitretry' })
  assert.equal(preview.ok, true)

  const calls = []
  fx.api.enqueueTask = (input) => {
    calls.push(input)
    return { ok: true, accepted: true, taskId: 'wait-task-' + calls.length, state: 'queued' }
  }
  const result = await fx.api.collectionEnqueue({ previewId: preview.previewId, indexes: [1, 2] })
  assert.equal(result.ok, true)
  assert.equal(result.acceptedCount, 2)
  assert.deepEqual(result.accepted.map((entry) => entry.taskId), ['wait-task-1', 'wait-task-2'])
  assert.deepEqual(result.remainingIndexes, [])
  assert.equal(result.stopped, null)
  const snapshot = JSON.stringify({ count: calls.length, taskIds: result.accepted.map((entry) => entry.taskId) })
  const taskCount = fx.api.listTasks().length

  await new Promise((resolve) => setTimeout(resolve, 150))

  assert.equal(JSON.stringify({ count: calls.length, taskIds: result.accepted.map((entry) => entry.taskId) }), snapshot)
  assert.equal(calls.length, 2)
  assert.equal(fx.api.listTasks().length, taskCount)
})

test('E5.3 §7.6 无后台自动重试：queue-full 返回后等待窗口不补队，accepted/remainingIndexes 与调用数不变', async (t) => {
  const ids = ['fullvid0001', 'fullvid0002', 'fullvid0003', 'fullvid0004']
  const fx = await makeEngine(t, { deps: { fetchYoutubePlaylist: async () => makeYtPayload(ids) } })
  const preview = await fx.api.collectionPreview({ url: 'https://www.youtube.com/playlist?list=PLqueuefull' })
  assert.equal(preview.ok, true)

  const calls = []
  fx.api.enqueueTask = (input) => {
    calls.push(input)
    if (calls.length <= 2) return { ok: true, accepted: true, taskId: 'full-task-' + calls.length, state: 'queued' }
    return { ok: false, code: 'queue-full', message: '等待整理的视频已满，请稍后再试' }
  }
  const result = await fx.api.collectionEnqueue({ previewId: preview.previewId, indexes: [4, 2, 1, 3] })
  assert.equal(result.ok, true)
  assert.equal(result.acceptedCount, 2)
  assert.deepEqual(result.accepted.map((entry) => entry.index), [1, 2])
  assert.deepEqual(result.remainingIndexes, [3, 4])
  assert.equal(result.stopped, 'queue-full')
  assert.equal(calls.length, 3)

  const snapshot = JSON.stringify({ accepted: result.accepted, remainingIndexes: result.remainingIndexes, stopped: result.stopped, calls: calls.length })
  const taskCount = fx.api.listTasks().length
  await new Promise((resolve) => setTimeout(resolve, 150))

  assert.equal(JSON.stringify({ accepted: result.accepted, remainingIndexes: result.remainingIndexes, stopped: result.stopped, calls: calls.length }), snapshot)
  assert.equal(calls.length, 3)
  assert.equal(fx.api.listTasks().length, taskCount)
  const after = await fx.api.collectionPreviewPage({ previewId: preview.previewId, page: 1, pageSize: 20 })
  assert.equal(after.ok, true)
  const remainingStatuses = after.items.filter((item) => result.remainingIndexes.includes(item.index)).map((item) => item.status)
  assert.ok(remainingStatuses.every((status) => status === 'new' || status === 'queued'))
})

const PREVIEW_URL = 'https://www.bilibili.com/video/BVCOLL000001'

function buildPreloadAcceptance() {
  return [
    "const os = require('node:os')",
    'os.homedir = () => process.env.SEEN_TEST_ROOT',
    "const cp = require('node:child_process')",
    'const originalExecFile = cp.execFile',
    'cp.execFile = (bin, args, options, done) => {',
    "  if (bin === 'open') return done(null, '', '')",
    '  return originalExecFile(bin, args, options, done)',
    '}',
    "const http = require('node:http')",
    'const originalCreateServer = http.createServer',
    'http.createServer = function (...args) {',
    '  const server = originalCreateServer.apply(this, args)',
    "  server.once('listening', () => process.send?.({ port: server.address().port }))",
    '  return server',
    '}',
    'function jsonResponse(value) {',
    "  return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })",
    '}',
    'function makeView(bvid, count) {',
    '  return {',
    '    bvid, aid: 10001, cid: 10001, page: 1, part: "第 1 段",',
    "    title: '合集导入测试合集 ' + count + ' 篇', desc: '', duration: count * 60,",
    '    publishedAt: 1760000000, owner: { name: "UP主" }, category: "知识", categoryId: 1, stat: {},',
    '    pages: Array.from({ length: count }, (_, i) => ({ cid: 10001 + i, page: i + 1, part: "第 " + (i + 1) + " 段", duration: 60 + i })),',
    '    subtitle: [],',
    '  }',
    '}',
    'globalThis.fetch = async (input, init) => {',
    "  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input && input.url ? input.url : String(input)",
    '  let url',
    '  try { url = new URL(raw) } catch { return originalFetch(input, init) }',
    "  if (url.pathname.endsWith('/x/frontend/finger/spi')) return jsonResponse({ data: { b_3: 'test-buvid' } })",
    "  if (url.pathname.endsWith('/x/web-interface/view')) {",
    "    const bvid = url.searchParams.get('bvid') || ''",
    "    if (bvid === 'BVCOLL000001') return jsonResponse({ code: 0, data: makeView(bvid, 25) })",
    '    return jsonResponse({ code: -400, data: null })',
    '  }',
    "  if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return originalFetch(input, init)",
    "  return new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } })",
    '}',
    "require('node:module').syncBuiltinESMExports()",
  ].join('\n')
}

async function startAcceptanceHttpFixture() {
  const root = await mkdtemp(join(tmpdir(), 'seen-e5-acc-http-'))
  const vault = join(root, 'vault')
  const stateDir = join(root, 'state')
  await mkdir(vault, { recursive: true })
  await mkdir(stateDir, { recursive: true })
  await writeFile(join(stateDir, 'state.json'), JSON.stringify(defaultState()))
  await writeFile(join(stateDir, 'llm.json'), JSON.stringify({
    provider: 'fixture', baseURL: 'http://127.0.0.1:9/v1', model: 'collection-http-model', apiKey: 'fixture-key',
  }))
  const preloadPath = join(root, 'isolate-acceptance.cjs')
  await writeFile(preloadPath, buildPreloadAcceptance())
  const child = fork(serverEntry, ['--no-open'], {
    execArgv: ['--require', preloadPath],
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('SEEN_'))),
      HOME: root,
      SEEN_TEST_ROOT: root,
      SEEN_PORT: '0', SEEN_HOST: '127.0.0.1', SEEN_NO_OPEN: '1',
      SEEN_STATE_DIR: stateDir, SEEN_VAULT: vault, SEEN_NOTE_ROOT: ROOT,
      SEEN_DISABLE_UPDATE_CHECK: '1', SEEN_DISABLE_NOTIFY: '1', SEEN_DISABLE_MNEMON: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  let diagnostics = ''
  child.stdout.on('data', (chunk) => { diagnostics += String(chunk) })
  child.stderr.on('data', (chunk) => { diagnostics += String(chunk) })
  let timer
  const port = await Promise.race([
    new Promise((resolvePort, reject) => {
      child.on('message', (message) => { if (message?.port) resolvePort(message.port) })
      child.once('exit', (code) => reject(new Error('测试服务提前退出：' + code + '\n' + diagnostics)))
    }),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('测试服务启动超时\n' + diagnostics)), 12000) }),
  ]).finally(() => clearTimeout(timer))
  return {
    root, vault, stateDir, base: 'http://127.0.0.1:' + port, child,
    diagnostics: () => diagnostics,
    async stop() {
      try {
        if (child.exitCode === null) { child.kill('SIGTERM'); await once(child, 'exit') }
      } finally { await rm(root, { recursive: true, force: true }) }
    },
  }
}

function responseResultAcceptance(response, text) {
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { /* diagnostics keep text */ }
  return { status: response.status ?? response.statusCode ?? 0, data, text }
}

async function readResponseAcceptance(response) {
  return responseResultAcceptance(response, await response.text())
}

async function postJsonAcceptance(base, path, body) {
  const response = await fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  return readResponseAcceptance(response)
}

async function getJsonAcceptance(base, path) {
  return readResponseAcceptance(await fetch(base + path))
}

function rawRequestAcceptance(base, path) {
  const target = new URL(base)
  return new Promise((resolvePromise, reject) => {
    const request = httpRequest({ hostname: target.hostname, port: target.port, path, method: 'GET' }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => resolvePromise(responseResultAcceptance(response, Buffer.concat(chunks).toString('utf8'))))
    })
    request.on('error', reject)
    request.end()
  })
}

async function previewAcceptance(fx) {
  const result = await postJsonAcceptance(fx.base, '/api/collection/preview', { url: PREVIEW_URL })
  assert.equal(result.status, 200, result.text)
  assert.equal(result.data?.ok, true)
  return result.data
}

test('E5.3 §7.8 HTTP 剩余边界：URL 超 2048/控制字符 400 invalid-input，indexes>20 400 invalid-index 均四字段', async (t) => {
  const fx = await startAcceptanceHttpFixture()
  t.after(() => fx.stop())

  const tooLong = PREVIEW_URL + '?x=' + 'b'.repeat(2100)
  assert.ok(tooLong.length > 2048)
  const tooLongResult = await postJsonAcceptance(fx.base, '/api/collection/preview', { url: tooLong })
  assertFourOnly(tooLongResult, 400, 'invalid-input', '请输入要预览的合集链接')

  const nulResult = await postJsonAcceptance(fx.base, '/api/collection/preview', { url: PREVIEW_URL + '?x=' + String.fromCharCode(0) })
  assertFourOnly(nulResult, 400, 'invalid-input', '请输入要预览的合集链接')
  const newlineResult = await postJsonAcceptance(fx.base, '/api/collection/preview', { url: PREVIEW_URL + '?x=a' + String.fromCharCode(10) + 'b' })
  assertFourOnly(newlineResult, 400, 'invalid-input', '请输入要预览的合集链接')

  const data = await previewAcceptance(fx)
  assert.equal(data.total, 25)
  const tooManyIndexes = Array.from({ length: 21 }, (_, index) => index + 1)
  const indexesResult = await postJsonAcceptance(fx.base, '/api/collection/enqueue', { previewId: data.previewId, indexes: tooManyIndexes })
  assertFourOnly(indexesResult, 400, 'invalid-index', '所选条目无效，请重新选择')

  const stillThere = await getJsonAcceptance(fx.base, '/api/collection/preview/' + data.previewId)
  assert.equal(stillThere.status, 200, stillThere.text)
  assert.equal(stillThere.data.ok, true)
  assert.equal(fx.child.exitCode, null)
  assert.equal(fx.diagnostics().includes('collection request failed'), false, fx.diagnostics())
})

test('E5.3 §7.8 HTTP 剩余边界：恶意/畸形 previewId 与未知 id 不 500、不泄堆栈、按协议四字段', async (t) => {
  const fx = await startAcceptanceHttpFixture()
  t.after(() => fx.stop())
  const data = await previewAcceptance(fx)

  const cases = [
    ['/api/collection/preview/' + 'a'.repeat(32), 409, 'collection-preview-expired'],
    ['/api/collection/preview/' + 'a'.repeat(2000), 409, 'collection-preview-expired'],
    ['/api/collection/preview/%00', 409, 'collection-preview-expired'],
    ['/api/collection/preview/' + encodeURIComponent('../../etc/passwd'), 409, 'collection-preview-expired'],
    ['/api/collection/preview/' + encodeURIComponent('<script>alert(1)</script>'), 409, 'collection-preview-expired'],
    ['/api/collection/preview/a/b', 404, 'collection-not-found'],
    ['/api/collection/preview/', 404, 'collection-not-found'],
    ['/api/collection/no-such-route', 404, 'collection-not-found'],
  ]
  for (const [path, status, code] of cases) {
    const result = await rawRequestAcceptance(fx.base, path)
    assertFourOnly(result, status, code)
    assert.equal(Object.hasOwn(result.data, 'stack'), false)
    assert.doesNotMatch(result.text, /(?:^|\n)\s+at\s+|stack/i)
  }

  const malformedEnqueue = await postJsonAcceptance(fx.base, '/api/collection/enqueue', { previewId: '<script>alert(1)</script>', indexes: [1] })
  assertFourOnly(malformedEnqueue, 409, 'collection-preview-expired', '预览已过期，请重新获取合集信息')

  const stillThere = await rawRequestAcceptance(fx.base, '/api/collection/preview/' + data.previewId)
  assert.equal(stillThere.status, 200, stillThere.text)
  assert.equal(stillThere.data.ok, true)
  assert.equal(fx.child.exitCode, null)
  assert.equal(fx.diagnostics().includes('collection request failed'), false, fx.diagnostics())
})
