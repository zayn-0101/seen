import test from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { request as httpRequest } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultState } from '../lib/state.js'

const serverEntry = resolve(dirname(fileURLToPath(import.meta.url)), '../../server/index.js')
const ROOT = '视频笔记'
const SUBJECT = '学习'
const PREVIEW_URL = 'https://www.bilibili.com/video/BVCOLL000001'

function buildPreload() {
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
    "const fs = require('node:fs')",
    'const originalFetch = globalThis.fetch',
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
    "    if (bvid === 'BVCOLL000001') {",
    "      if (fs.existsSync(process.env.SEEN_TEST_ROOT + '/hold-views')) return new Promise(() => {})",
    '      return jsonResponse({ code: 0, data: makeView(bvid, 25) })',
    '    }',
    "    if (bvid === 'BVCOLL000002') return jsonResponse({ code: 0, data: makeView(bvid, 1) })",
    "    if (bvid === 'BVCOLL000003') return jsonResponse({ code: 0, data: makeView(bvid, 201) })",
    "    if (bvid === 'BVFAIL000001') return jsonResponse({ code: -404, data: null })",
    '    return jsonResponse({ code: -400, data: null })',
    '  }',
    "  if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return originalFetch(input, init)",
    "  return new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } })",
    '}',
    'const originalSlice = Array.prototype.slice',
    'Array.prototype.slice = function (...args) {',
    "  if (fs.existsSync(process.env.SEEN_TEST_ROOT + '/boom-slice') && this.length === 25 && this[0] && this[0].identity === 'bilibili:BVCOLL000001:p1') throw new Error('collection boom')",
    '  return originalSlice.apply(this, args)',
    '}',
    "require('node:module').syncBuiltinESMExports()",
  ].join('\n')
}

async function startCollectionFixture({ locked = false, seedCollected = false, boomStatus = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'seen-collection-http-'))
  const vault = join(root, 'vault')
  const stateDir = join(root, 'state')
  await mkdir(vault, { recursive: true })
  await mkdir(stateDir, { recursive: true })

  const state = defaultState()
  if (seedCollected) {
    state.subjects[SUBJECT] = {
      videos: [{
        title: '已经收录的第一集', subject: SUBJECT, source: 'bilibili', bvid: 'BVCOLL000001', page: 1,
        url: 'https://www.bilibili.com/video/BVCOLL000001?p=1',
        notePath: ROOT + '/笔记/' + SUBJECT + '/已经收录的第一集.md', status: 'complete', quality: 5,
      }],
    }
  }
  if (boomStatus) await writeFile(join(root, 'boom-slice'), '1')
  await writeFile(join(stateDir, 'state.json'), JSON.stringify(state))
  if (locked) await writeFile(join(stateDir, 'instance.lock'), String(process.pid))
  await writeFile(join(stateDir, 'llm.json'), JSON.stringify({
    provider: 'fixture', baseURL: 'http://127.0.0.1:9/v1', model: 'collection-http-model', apiKey: 'fixture-key',
  }))

  const preloadPath = join(root, 'isolate.cjs')
  await writeFile(preloadPath, buildPreload())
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
  child.stdout.on('data', chunk => { diagnostics += String(chunk) })
  child.stderr.on('data', chunk => { diagnostics += String(chunk) })
  let timer
  const port = await Promise.race([
    new Promise((resolvePort, reject) => {
      child.on('message', message => { if (message?.port) resolvePort(message.port) })
      child.once('exit', code => reject(new Error('测试服务提前退出：' + code + '\n' + diagnostics)))
    }),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('测试服务启动超时\n' + diagnostics)), 12000) }),
  ]).finally(() => clearTimeout(timer))
  const base = 'http://127.0.0.1:' + port

  return {
    root, vault, stateDir, base, child,
    diagnostics: () => diagnostics,
    async stop() {
      try {
        if (child.exitCode === null) {
          child.kill('SIGTERM')
          await once(child, 'exit')
        }
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    },
  }
}

function responseResult(response, text) {
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { /* leave null for diagnostics */ }
  return { status: response.status ?? response.statusCode ?? 0, data, text }
}

async function readResponse(response) {
  const text = await response.text()
  return responseResult(response, text)
}

async function postJson(base, path, body, extraHeaders = {}) {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify(body),
  })
  return readResponse(response)
}

async function getJson(base, path) {
  return readResponse(await fetch(base + path))
}

function assertFour(result, status, code, message) {
  assert.equal(result.status, status, result.text)
  assert.equal(result.data?.ok, false)
  assert.equal(result.data?.code, code)
  assert.equal(typeof result.data?.message, 'string')
  assert.ok(result.data.message.length > 0)
  if (message !== undefined) assert.equal(result.data.message, message)
  assert.equal(result.data.error, result.data.message)
}

function rawRequest(base, { method = 'GET', path = '/', headers = {}, body = undefined } = {}) {
  const target = new URL(base)
  return new Promise((resolvePromise, reject) => {
    const request = httpRequest({ hostname: target.hostname, port: target.port, path, method, headers }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolvePromise(responseResult(response, Buffer.concat(chunks).toString('utf8'))))
    })
    request.on('error', reject)
    if (body !== undefined) request.write(body)
    request.end()
  })
}

async function preview(fx) {
  const result = await postJson(fx.base, '/api/collection/preview', { url: PREVIEW_URL })
  assert.equal(result.status, 200, result.text)
  assert.equal(result.data?.ok, true)
  return result.data
}

test('E5.2：三条 /api/collection 路由成功形状、分页与入队', async t => {
  const fx = await startCollectionFixture()
  t.after(() => fx.stop())

  const result = await postJson(fx.base, '/api/collection/preview', { url: PREVIEW_URL + '?p=9&spm=test' })
  assert.equal(result.status, 200, result.text)
  const data = result.data
  assert.equal(data.ok, true)
  assert.match(data.previewId, /^[0-9a-f]{32}$/)
  assert.equal(data.source, 'bilibili')
  assert.match(data.title, /合集导入测试合集 25 篇/)
  assert.equal(data.sourceUrl, PREVIEW_URL)
  assert.equal(data.total, 25)
  assert.equal(data.page, 1)
  assert.equal(data.pageSize, 20)
  assert.equal(data.totalPages, 2)
  assert.equal(data.hasMore, true)
  assert.equal(typeof data.expiresAt, 'number')
  assert.ok(data.expiresAt > Date.now())
  assert.equal(data.items.length, 20)
  assert.deepEqual(data.items.map(item => item.index), Array.from({ length: 20 }, (_, i) => i + 1))
  assert.equal(data.items[0].identity, 'bilibili:BVCOLL000001:p1')
  assert.equal(data.items[0].source, 'bilibili')
  assert.equal(data.items[0].status, 'new')
  assert.equal(typeof data.items[0].title, 'string')
  assert.equal(data.items[0].durationSec, 60)
  assert.equal(data.items[0].page, 1)
  assert.equal(data.items[0].part, '第 1 段')
  assert.equal(data.items[0].url, 'https://www.bilibili.com/video/BVCOLL000001?p=1')

  const page2 = await getJson(fx.base, '/api/collection/preview/' + data.previewId + '?page=2&pageSize=20')
  assert.equal(page2.status, 200, page2.text)
  assert.equal(page2.data.page, 2)
  assert.equal(page2.data.pageSize, 20)
  assert.equal(page2.data.totalPages, 2)
  assert.equal(page2.data.hasMore, false)
  assert.equal(page2.data.items.length, 5)
  assert.deepEqual(page2.data.items.map(item => item.index), [21, 22, 23, 24, 25])
  assert.equal(page2.data.items[4].identity, 'bilibili:BVCOLL000001:p25')

  const enqueue = await postJson(fx.base, '/api/collection/enqueue', { previewId: data.previewId, indexes: [4, 2] })
  assert.equal(enqueue.status, 202, enqueue.text)
  assert.equal(enqueue.data.ok, true)
  assert.equal(enqueue.data.acceptedCount, 2)
  assert.deepEqual(enqueue.data.accepted.map(item => item.index), [2, 4])
  assert.equal(enqueue.data.accepted[0].identity, data.items[1].identity)
  assert.equal(enqueue.data.accepted[0].title, data.items[1].title)
  assert.equal(typeof enqueue.data.accepted[0].taskId, 'string')
  assert.ok(enqueue.data.accepted[0].taskId.length > 0)
  assert.deepEqual(enqueue.data.remainingIndexes, [])
  assert.equal(enqueue.data.stopped, null)

  const task = await getJson(fx.base, '/api/tasks/' + encodeURIComponent(enqueue.data.accepted[0].taskId))
  assert.equal(task.status, 200, task.text)
  assert.equal(task.data.ok, true)
  assert.ok(task.data.task)
  assert.equal(typeof task.data.task.state, 'string')
})

test('E5.2：§5 输入、分页、状态与抓取错误均为四字段', async t => {
  const fx = await startCollectionFixture()
  t.after(() => fx.stop())

  let result = await postJson(fx.base, '/api/collection/preview', {})
  assertFour(result, 400, 'invalid-input', '请输入要预览的合集链接')
  result = await postJson(fx.base, '/api/collection/preview', { url: 42 })
  assertFour(result, 400, 'invalid-input', '请输入要预览的合集链接')

  const data = await preview(fx)
  result = await getJson(fx.base, '/api/collection/preview/' + data.previewId + '?page=0')
  assertFour(result, 400, 'invalid-page', '分页参数无效')
  result = await getJson(fx.base, '/api/collection/preview/' + data.previewId + '?pageSize=51')
  assertFour(result, 400, 'invalid-page', '分页参数无效')
  result = await getJson(fx.base, '/api/collection/preview/' + data.previewId + '?page=99')
  assertFour(result, 400, 'invalid-page', '分页参数无效')

  result = await postJson(fx.base, '/api/collection/enqueue', { previewId: data.previewId, indexes: [] })
  assertFour(result, 400, 'invalid-index', '所选条目无效，请重新选择')
  result = await postJson(fx.base, '/api/collection/enqueue', { previewId: data.previewId, indexes: [0] })
  assertFour(result, 400, 'invalid-index', '所选条目无效，请重新选择')
  result = await postJson(fx.base, '/api/collection/enqueue', { previewId: data.previewId, indexes: [1, 1] })
  assertFour(result, 400, 'invalid-index', '所选条目无效，请重新选择')

  result = await postJson(fx.base, '/api/collection/preview', { url: 'https://www.bilibili.com/video/BVCOLL000002' })
  assertFour(result, 409, 'not-a-collection', '这不是可以分批导入的合集')
  result = await postJson(fx.base, '/api/collection/preview', { url: 'https://www.bilibili.com/video/BVCOLL000003' })
  assertFour(result, 409, 'collection-too-large', '合集条目超过 200 条，暂不支持分批导入')
  result = await getJson(fx.base, '/api/collection/preview/' + 'a'.repeat(32))
  assertFour(result, 409, 'collection-preview-expired', '预览已过期，请重新获取合集信息')
  result = await postJson(fx.base, '/api/collection/preview', { url: 'https://www.bilibili.com/video/BVFAIL000001' })
  assertFour(result, 502, 'collection-fetch-failed', '暂时无法读取合集信息，请稍后重试')

  const collectedFx = await startCollectionFixture({ seedCollected: true })
  t.after(() => collectedFx.stop())
  const collectedPreview = await preview(collectedFx)
  assert.equal(collectedPreview.items[0].status, 'collected')
  assert.equal(collectedPreview.items[1].status, 'new')
  result = await postJson(collectedFx.base, '/api/collection/enqueue', { previewId: collectedPreview.previewId, indexes: [1] })
  assertFour(result, 409, 'collection-entry-unavailable', '所选条目已收录、已移出或在队列中，请重新预览后再选')
  assert.deepEqual(result.data.blocked, [{ index: 1, status: 'collected' }])
})

test('E5.2：§5 前置校验、请求体、未知路由四字段与旧路由不回归', async t => {
  const fx = await startCollectionFixture()
  t.after(() => fx.stop())

  let result = await rawRequest(fx.base, {
    method: 'POST', path: '/api/collection/preview',
    headers: { Host: 'bad host', 'Content-Type': 'application/json' }, body: JSON.stringify({ url: PREVIEW_URL }),
  })
  assertFour(result, 403, 'invalid-request-host', '无效的请求地址')

  result = await rawRequest(fx.base, {
    method: 'POST', path: '/api/collection/preview',
    headers: { Host: 'evil.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ url: PREVIEW_URL }),
  })
  assertFour(result, 403, 'untrusted-request-host', '请求地址不受信任')

  result = await postJson(fx.base, '/api/collection/preview', { url: PREVIEW_URL }, { Origin: 'https://evil.example' })
  assertFour(result, 403, 'cross-site-request', '不允许跨站访问')

  const unsupported = await fetch(fx.base + '/api/collection/preview', {
    method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ url: PREVIEW_URL }),
  })
  assertFour(await readResponse(unsupported), 415, 'unsupported-media-type', '请求必须使用 application/json')

  const invalidJson = await fetch(fx.base + '/api/collection/preview', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{',
  })
  assertFour(await readResponse(invalidJson), 400, 'invalid-json', '请求内容不是有效的 JSON')

  const notObject = await fetch(fx.base + '/api/collection/preview', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[]',
  })
  assertFour(await readResponse(notObject), 400, 'invalid-json-object', '请求内容必须是 JSON 对象')

  result = await postJson(fx.base, '/api/collection/preview', { url: PREVIEW_URL, pad: 'x'.repeat(1024 * 1024) })
  assertFour(result, 413, 'request-too-large', '请求体过大')

  result = await getJson(fx.base, '/api/collection/does-not-exist')
  assertFour(result, 404, 'collection-not-found', '没有这个合集接口')
  result = await postJson(fx.base, '/api/collection/does-not-exist', {})
  assertFour(result, 404, 'collection-not-found', '没有这个合集接口')
  result = await getJson(fx.base, '/api/collection')
  assertFour(result, 404, 'collection-not-found', '没有这个合集接口')
  result = await getJson(fx.base, '/api/collection/preview')
  assertFour(result, 404, 'collection-not-found', '没有这个合集接口')
  result = await getJson(fx.base, '/api/collection/enqueue')
  assertFour(result, 404, 'collection-not-found', '没有这个合集接口')
  result = await postJson(fx.base, '/api/collection/preview/abc', {})
  assertFour(result, 404, 'collection-not-found', '没有这个合集接口')

  const legacy = await getJson(fx.base, '/api/not-a-collection-route')
  assert.equal(legacy.status, 404)
  assert.deepEqual(legacy.data, { error: 'not found' })
})

test('E5.2：只读时 preview/page 可用，enqueue 返回完整四字段 read-only', async t => {
  const fx = await startCollectionFixture({ locked: true })
  t.after(() => fx.stop())

  const data = await preview(fx)
  const page = await getJson(fx.base, '/api/collection/preview/' + data.previewId + '?page=2')
  assert.equal(page.status, 200, page.text)
  assert.equal(page.data.ok, true)
  assert.equal(page.data.page, 2)

  const result = await postJson(fx.base, '/api/collection/enqueue', { previewId: data.previewId, indexes: [1] })
  assertFour(result, 409, 'read-only')
  assert.match(result.data.message, /只读/)
  assert.equal(result.data.error, result.data.message)

  const unknown = await getJson(fx.base, '/api/collection/no-such-route')
  assertFour(unknown, 404, 'collection-not-found', '没有这个合集接口')
})

test('E5.2：队列满时停止后续、保留 remainingIndexes 且不丢已接受项', async t => {
  const fx = await startCollectionFixture()
  t.after(() => fx.stop())
  const data = await preview(fx)
  await writeFile(join(fx.root, 'hold-views'), '1')

  const indexes = data.items.map(item => item.index)
  const result = await postJson(fx.base, '/api/collection/enqueue', { previewId: data.previewId, indexes })
  assert.equal(result.status, 202, result.text)
  assert.equal(result.data.ok, true)
  assert.equal(result.data.stopped, 'queue-full')
  assert.equal(result.data.acceptedCount, 9)
  assert.deepEqual(result.data.accepted.map(item => item.index), [1, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.deepEqual(result.data.remainingIndexes, [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20])
  assert.equal(new Set(result.data.accepted.map(item => item.taskId)).size, 9)
})

test('E5.2：collection-internal 异常路径返回 500 四字段', async t => {
  const fx = await startCollectionFixture({ boomStatus: true })
  t.after(() => fx.stop())
  const result = await postJson(fx.base, '/api/collection/preview', { url: PREVIEW_URL })
  assertFour(result, 500, 'collection-internal', '合集导入暂时不可用，请稍后重试')
})
