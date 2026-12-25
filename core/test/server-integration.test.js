import test from 'node:test'
import assert from 'node:assert/strict'
import { fork, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { createServer, get as httpGet } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { renderVideoNoteV5 } from '../lib/render.js'
import { renderTranscriptNote } from '../lib/transcript-note.js'
import { feedback, grade } from '../lib/learning.js'
import { noteKey, readCards } from '../lib/note-versions.js'
import { buildBaseline } from '../lib/learning-archive.js'

const serverEntry = resolve(dirname(fileURLToPath(import.meta.url)), '../../server/index.js')
const fixtureKey = 'fixture-key-do-not-use'

async function startFixture({ video = true, videoCount = 1, locked = false, release, envModel = false, orphan = false, damaged = false, releasePage, mnemon = null, pendingCandidates = null, ui = null, modelsStatus = 200, seen = null, blockExec = false, holdBili = false, fakeBili = false, autoModel = false, faultStage = null, faultDelayMs = 0, failStateSave = false, faultSkip = 0, archiveSeed = null, stateSaveNoop = false, modelUsage = null, usagePathIsDir = false, usageSeed = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'seen-server-test-'))
  const vault = join(root, 'vault')
  const stateDir = join(root, 'state')
  await Promise.all([mkdir(vault), mkdir(stateDir), mkdir(join(root, '.seen'))])
  if (usagePathIsDir) await mkdir(join(stateDir, 'usage.json'), { recursive: true })
  if (usageSeed) await writeFile(join(stateDir, 'usage.json'), JSON.stringify(usageSeed))
  if (ui) await writeFile(join(stateDir, 'ui.json'), JSON.stringify(ui))

  const bin = join(root, 'bin')
  if (mnemon) {
    await mkdir(bin)
    await writeFile(join(bin, 'mnemon'), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    if (mnemon.enabled !== undefined) {
      await writeFile(join(stateDir, 'ui.json'), JSON.stringify({ mnemonEnabled: mnemon.enabled }))
    }
  }

  const modelRequests = []
  const modelServer = createServer(async (req, res) => {
    if (req.url === '/release-page') {
      if (releasePage) return releasePage(req, res)
      res.writeHead(503)
      return res.end()
    }
    if (req.url === '/releases/latest' && release) return release(req, res)
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}
    modelRequests.push({ path: req.url, authorization: req.headers.authorization || '', model: body.model, stream: body.stream })
    if (req.url.endsWith('/models') && modelsStatus !== 200) {
      res.writeHead(modelsStatus, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: 'models endpoint unavailable' } }))
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    let content = 'ok'
    if (autoModel && !req.url.endsWith('/models')) {
      const prompt = Array.isArray(body.messages) ? body.messages.map(item => String(item?.content || '')).join('\n') : ''
      if (prompt.includes('分类助手') || prompt.includes('是否值得整理为知识笔记')) {
        content = JSON.stringify({ isCourse: true, subject: '计算机', title: 'W2.7 测试视频', keywords: ['测试', '知识'], confidence: 0.9 })
      } else {
        content = JSON.stringify({ summary: '这是一段用于验证提交的测试总结。', keyPoints: [{ title: '测试要点', points: [{ text: '测试知识点' }] }] })
      }
    }
    const responseBody = { data: [{ id: 'fixture-model' }], choices: [{ message: { content } }] }
    if (modelUsage && !req.url.endsWith('/models')) {
      responseBody.usage = typeof modelUsage === 'function' ? modelUsage({ request: modelRequests.length, body }) : modelUsage
    }
    res.end(JSON.stringify(responseBody))
  })
  modelServer.listen(0, '127.0.0.1')
  await once(modelServer, 'listening')
  const modelBase = 'http://127.0.0.1:' + modelServer.address().port
  if (!envModel) await writeFile(join(stateDir, 'llm.json'), JSON.stringify({
    provider: 'fixture', baseURL: modelBase + '/v1', model: 'fixture-model', apiKey: fixtureKey,
  }))
  const initialState = {}
  if (video) {
    const videos = Array.from({ length: videoCount }, (_, index) => {
      const title = index ? '示例视频' + index : '示例视频'
      return { title, subject: '示例', source: 'bilibili', notePath: '视频笔记/笔记/示例/' + title + '.md', createdAt: Date.now() }
    })
    initialState.subjects = { 示例: { videos } }
  }
  if (pendingCandidates) initialState.pendingCandidates = pendingCandidates
  if (seen) initialState.seen = seen
  if (Object.keys(initialState).length) await writeFile(join(stateDir, 'state.json'), JSON.stringify(initialState))
  if (archiveSeed) {
    await writeFile(join(stateDir, 'state.json'), JSON.stringify(archiveSeed.state))
    for (const [file, text] of archiveSeed.files) {
      const target = join(vault, file)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, text)
    }
  }
  if (orphan) {
    await mkdir(join(vault, '视频笔记'), { recursive: true })
    await writeFile(join(vault, '视频笔记/视频索引.md'), '原索引必须保留')
    await writeFile(join(stateDir, 'ui.json'), JSON.stringify({ started: true }))
  }
  if (damaged) {
    await writeFile(join(stateDir, 'state.json'), '{"subjects":')
    await mkdir(join(vault, '视频笔记'), { recursive: true })
    await writeFile(join(vault, '视频笔记/视频索引.md'), '已有索引示例')
  }
  if (locked) await writeFile(join(stateDir, 'instance.lock'), String(process.pid))

  // 子进程的 home 指向临时测试目录，避免读取或改写用户配置。
  const preload = join(root, 'isolate.cjs')
  await writeFile(preload, `
const os = require('node:os')
const http = require('node:http')
const { syncBuiltinESMExports } = require('node:module')
os.homedir = () => process.env.SEEN_TEST_ROOT
// 拦截系统打开请求，自动化测试不能操作用户正在使用的 Obsidian。
const cp = require('node:child_process')
const execFile = cp.execFile
cp.execFile = (bin, args, options, done) => {
  if (bin === 'open') {
    require('node:fs').appendFileSync(process.env.SEEN_TEST_ROOT + '/open.jsonl', JSON.stringify(args) + '\\n')
    return done(null, '', '')
  }
  if (process.env.SEEN_TEST_BLOCK_EXEC === '1') {
    const error = new Error('test blocked exec')
    if (typeof options === 'function') return options(error)
    return done(error, '', '')
  }
  return execFile(bin, args, options, done)
}

if (process.env.SEEN_TEST_RELEASE) {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (input, options) => {
    if (String(input) === 'https://api.github.com/repos/zayn-0101/seen/releases/latest') input = process.env.SEEN_TEST_RELEASE
    if (String(input) === 'https://github.com/zayn-0101/seen/releases/latest') input = new URL('/release-page', process.env.SEEN_TEST_RELEASE)
    return originalFetch(input, options)
  }
}
if (process.env.SEEN_TEST_HOLD_BILI === '1') {
  const baseFetch = globalThis.fetch
  globalThis.fetch = (input, options) => {
    if (/bilibili\.com|b23\.tv|hdslb\.com/.test(String(input))) return new Promise(() => {})
    return baseFetch(input, options)
  }
}
if (process.env.SEEN_TEST_FAKE_BILI === '1') {
  const baseFetch = globalThis.fetch
  const asJson = (value) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })
  globalThis.fetch = (input, options) => {
    const url = String(input)
    if (url.includes('api.bilibili.com/x/frontend/finger/spi')) return Promise.resolve(asJson({ code: 0, data: { b_3: 'test-buvid' } }))
    if (url.includes('api.bilibili.com/x/web-interface/view')) return Promise.resolve(asJson({ code: 0, data: { bvid: 'BV1xx411c7mD', aid: 12345, cid: 23456, pages: [{ cid: 23456, page: 1, part: '', duration: 300 }], title: 'W2.7 测试视频', desc: '一段用于测试的科普描述', duration: 300, pubdate: 1700000000, tname: '知识', tid: 36, owner: { name: '测试UP' }, stat: { danmaku: 1, reply: 0 }, subtitle: { list: [{ lan: 'zh-CN', lan_doc: '中文', subtitle_url: 'https://i0.hdslb.com/sub.json' }] } } }))
    if (url.includes('api.bilibili.com/x/tag/archive/tags')) return Promise.resolve(asJson({ code: 0, data: [{ tag_name: '测试' }] }))
    if (url.includes('api.bilibili.com/x/player/')) return Promise.resolve(asJson({ code: 0, data: { need_login_subtitle: false, subtitle: { subtitles: [] }, view_points: [] } }))
    if (url.includes('comment.bilibili.com')) return Promise.resolve(new Response('<i><d>测试弹幕</d></i>', { status: 200, headers: { 'content-type': 'text/xml' } }))
    if (url.includes('api.bilibili.com/x/v2/reply')) return Promise.resolve(asJson({ code: 0, data: { replies: [], page: { count: 0 } } }))
    if (url.includes('i0.hdslb.com/sub.json')) return Promise.resolve(asJson({ body: [{ from: 0, to: 1, content: '这是一段测试字幕内容' }, { from: 1, to: 2, content: '用于验证完整提交流程' }] }))
    if (url.includes('bilibili.com') || url.includes('hdslb.com')) return Promise.resolve(asJson({ code: 0, data: {} }))
    return baseFetch(input, options)
  }
}
if (process.env.SEEN_TEST_FAULT_STAGE) {
  const faultStage = process.env.SEEN_TEST_FAULT_STAGE
  const faultDelay = Number(process.env.SEEN_TEST_FAULT_DELAY_MS || 0)
  const faultSkip = Number(process.env.SEEN_TEST_FAULT_SKIP || 0)
  let faultCalls = 0
  Object.defineProperty(Object.prototype, Symbol.for('seen.test.fault'), {
    configurable: true,
    value: async (stage) => {
      if (stage !== faultStage) return
      faultCalls += 1
      if (faultCalls <= faultSkip) return
      if (faultDelay > 0) await new Promise(resolve => setTimeout(resolve, faultDelay))
      throw new Error('测试注入故障：' + stage)
    },
  })
}
if (process.env.SEEN_TEST_FAIL_STATE_SAVE === '1') {
  const fs = require('node:fs')
  const originalRenameSync = fs.renameSync
  let tripped = false
  fs.renameSync = (from, to) => {
    if (!tripped && String(to).endsWith('state.json') && String(from).includes('.tmp.')) {
      const content = fs.readFileSync(from, 'utf8')
      if (content.includes('W2.7 测试视频.md') && content.includes('"processed": 1')) {
        tripped = true
        throw new Error('test injected state save failure')
      }
    }
    return originalRenameSync(from, to)
  }
}
if (process.env.SEEN_TEST_STATE_SAVE_NOOP) {
  const fs = require('node:fs')
  const originalRenameSync = fs.renameSync
  fs.renameSync = (from, to) => {
    if (String(to).includes('state.json') && fs.existsSync(process.env.SEEN_TEST_STATE_SAVE_NOOP)) return
    return originalRenameSync(from, to)
  }
}
const createServer = http.createServer
http.createServer = function (...args) {
  const server = createServer.apply(this, args)
  server.once('listening', () => process.send?.({ port: server.address().port }))
  return server
}
const activeIntervals = new Set()
const originalSetInterval = globalThis.setInterval
const originalClearInterval = globalThis.clearInterval
globalThis.setInterval = (...args) => { const timer = originalSetInterval(...args); activeIntervals.add(timer); return timer }
globalThis.clearInterval = (timer) => { activeIntervals.delete(timer); return originalClearInterval(timer) }
process.on('message', message => { if (message?.type === 'test-active-intervals') process.send?.({ type: 'test-active-intervals', id: message.id, count: activeIntervals.size }) })
syncBuiltinESMExports()
`)
  const child = fork(serverEntry, ['--no-open'], {
    execArgv: ['--require', preload],
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('SEEN_'))),
      SEEN_TEST_ROOT: root,
      SEEN_PORT: '0', SEEN_HOST: '127.0.0.1', SEEN_NO_OPEN: '1',
      SEEN_STATE_DIR: stateDir, SEEN_VAULT: vault,
      ...(envModel ? { SEEN_LLM_BASE_URL: modelBase + '/v1', SEEN_LLM_MODEL: 'fixture-model', SEEN_LLM_API_KEY: fixtureKey } : {}),
      ...(release ? { SEEN_TEST_RELEASE: modelBase + '/releases/latest' } : { SEEN_DISABLE_UPDATE_CHECK: '1' }),
      SEEN_DISABLE_NOTIFY: '1', SEEN_DISABLE_MNEMON: !mnemon || mnemon.disabled ? '1' : '0',
      ...(mnemon ? { PATH: bin + ':' + process.env.PATH } : {}),
      ...(blockExec ? { SEEN_TEST_BLOCK_EXEC: '1' } : {}),
      ...(holdBili ? { SEEN_TEST_HOLD_BILI: '1' } : {}),
      ...(fakeBili ? { SEEN_TEST_FAKE_BILI: '1' } : {}),
      ...(faultStage ? { SEEN_TEST_FAULT_STAGE: faultStage, SEEN_TEST_FAULT_DELAY_MS: String(faultDelayMs), SEEN_TEST_FAULT_SKIP: String(faultSkip) } : {}),
      ...(failStateSave ? { SEEN_TEST_FAIL_STATE_SAVE: '1' } : {}),
      ...(stateSaveNoop ? { SEEN_TEST_STATE_SAVE_NOOP: join(root, 'state-save-noop.flag') } : {}),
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
    root, stateDir, vault, modelBase, modelRequests, child, base,
    async activeIntervals() {
      return await new Promise((resolve, reject) => {
        const id = Math.random().toString(36).slice(2)
        const timeout = setTimeout(() => { child.off('message', onMessage); reject(new Error('读取活动计时器超时')) }, 2000)
        function onMessage(message) {
          if (message?.type === 'test-active-intervals' && message.id === id) {
            clearTimeout(timeout); child.off('message', onMessage); resolve(message.count)
          }
        }
        child.on('message', onMessage)
        child.send({ type: 'test-active-intervals', id })
      })
    },
    async stop() {
      if (child.exitCode === null) {
        child.kill('SIGTERM')
        await once(child, 'exit')
      }
      await new Promise(resolveClose => modelServer.close(resolveClose))
      await rm(root, { recursive: true, force: true })
    },
  }
}

function post(base, path, body = {}, headers = {}) {
  return fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
}

async function openEventStream(url) {
  const response = await fetch(url)
  assert.equal(response.status, 200)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const events = []
  let buffer = ''
  let ended = false
  let readError = null
  const pump = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let boundary
        while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
          const block = buffer.slice(0, boundary.index)
          buffer = buffer.slice(boundary.index + boundary[0].length)
          const payload = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n')
          if (payload) { try { events.push(JSON.parse(payload)) } catch { /* ignore malformed diagnostic frames */ } }
        }
      }
    } catch (error) { readError = error } finally { ended = true }
  })()
  return {
    response, events,
    async waitFor(predicate, timeoutMs = 5000) {
      const start = Date.now()
      while (Date.now() - start < timeoutMs) {
        const hit = events.find(predicate)
        if (hit) return hit
        if (ended) throw readError || new Error('SSE 已结束：' + events.map(item => item.type).join(','))
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      throw new Error('等待 SSE 事件超时：' + events.map(item => item.type).join(','))
    },
    async close() {
      try { await reader.cancel() } catch { /* already closed */ }
      await Promise.race([pump, new Promise(resolve => setTimeout(resolve, 500))])
    },
  }
}


function archiveSeedState({ timedTranscript = '' } = {}) {
  const noteRoot = '视频笔记'
  const notePath = noteRoot + '/笔记/地理/经度.md'
  const date = Date.parse('2025-12-31T11:00:00+08:00')
  const later = date + 86400000 * 2
  const row = {
    subject: '地理', notePath, title: '经度', source: 'youtube', videoId: 'Journey0000',
    url: 'https://www.youtube.com/watch?v=Journey0000', createdAt: date - 86400000, quality: 5,
    transcriptPath: noteRoot + '/资料/字幕/经度.md', contentQuality: 'full', summary: '从地方时推算经度。',
    review: { due: '2026-01-07', interval: 7, ease: 2.5, reps: 2, lastAt: date },
    contentTypeLocked: true,
  }
  const copy = { ...row, notePath: notePath.replace('经度.md', '经度二.md'), transcriptPath: '', quality: 1 }
  const text = renderVideoNoteV5({ ...row, noteRoot, reviewCards: [
    { question: '一小时是多少度？', answer: '十五度' }, { question: '使用什么工具？', answer: '航海钟' },
  ] }).replace('<!-- MANUAL:START -->', '<!-- MANUAL:START -->\n私密手写内容')
  const documents = new Map([[notePath, text], [copy.notePath, renderVideoNoteV5({ ...copy, noteRoot, contentQuality: 'metadata-only' })],
    [row.transcriptPath, renderTranscriptNote({ ...row, transcript: '字幕原文', timedTranscript })], [noteRoot + '/资料/回顾/一月.md', '当时的想法']])
  const learning = {}
  const [one, two] = readCards(text, row).map(card => ({ ...card, notePath }))
  grade(one, learning, { rating: 'again', revision: 0 }, date)
  grade(one, learning, { rating: 'easy', revision: 1 }, later)
  grade(one, learning, { rating: 'pin', revision: 2 }, later)
  grade(two, learning, { rating: 'skip', revision: 0 }, date)
  grade(two, learning, { rating: 'pause', revision: 1 }, later)
  feedback([row], learning, { notePath, action: 'open' }, later)
  feedback([row], learning, { notePath, action: 'star' }, later)
  const state = {
    subjects: { 地理: { videos: [row, copy] } }, learning, removed: { [copy.notePath]: { ...copy, removedAt: later } },
    subjectAliases: { 地学: '地理' }, subjectMerge: { from: '地学', to: '地理', at: date, ids: [noteKey(row)] },
    pendingCandidates: {}, version: 2,
  }
  const key = noteKey(row)
  const makeState = (count) => {
    const next = JSON.parse(JSON.stringify(state))
    next.learning.notes[key] = { ...(next.learning.notes[key] || {}), readDays: Array.from({ length: count }, () => '2026-01-01') }
    return next
  }
  let base
  try { buildBaseline({ state: makeState(30000), documents, noteRoot }) } catch (error) { base = error.requiredBytes - 30000 * 13 }
  if (typeof base !== 'number') throw new Error('无法计算 archive 边界')
  const count = Math.floor((262144 - base) / 13)
  assert.doesNotThrow(() => buildBaseline({ state: makeState(count), documents, noteRoot }))
  assert.throws(() => buildBaseline({ state: makeState(count + 1), documents, noteRoot }), error => error.code === 'archive-record-too-large' && error.phase === 'baseline')
  return { state: makeState(count), files: [...documents], notePath, count, cards: [one, two] }
}

test('阅读器重读 Obsidian 原文件，打开请求仅接受已登记且身份相符的笔记', async t => {
  const f = await startFixture()
  t.after(() => f.stop())
  const notePath = '视频笔记/笔记/示例/示例视频.md'
  const file = join(f.vault, notePath)
  const path = '/api/notes/open'
  const read = async () => (await fetch(f.base + '/api/explore?' + new URLSearchParams({ notePath }))).json()
  await mkdir(dirname(file), { recursive: true })
  const note = renderVideoNoteV5({ title: '示例视频', subject: '示例', summary: '第一版', contentQuality: 'full' })
  await writeFile(file, note)
  const first = await read()
  assert.equal(first.readingTitle, '示例视频')
  assert.match(first.text, /第一版/)
  const edited = note.replace('第一版', '编辑后的正文').replace('<!-- MANUAL:START -->', '<!-- MANUAL:START -->\n- 手写 **想法**')
  await writeFile(file, edited)
  const next = await read()
  assert.match(next.text, /编辑后的正文/)
  assert.doesNotMatch(next.text, /手写|seen-meta/)
  assert.match(next.manual, /手写/)
  assert.notEqual(first.hash, next.hash)
  assert.equal((await post(f.base, path, { notePath }, { Origin: 'https://other.example' })).status, 403)
  for (const wrong of ['../不可读.md', '另一篇.md', 'https://example.org', '']) {
    assert.equal((await post(f.base, path, { notePath: wrong })).status, 409)
  }
  const opened = await post(f.base, path, { notePath, vaultPath: '/tmp', url: 'https://other.example' })
  assert.equal(opened.status, 200)
  assert.equal(await readFile(file, 'utf8'), edited)
  await writeFile(file, '普通私人笔记')
  assert.equal((await post(f.base, path, { notePath })).status, 409)
  const calls = (await readFile(join(f.root, 'open.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(calls, [['-b', 'md.obsidian', 'obsidian://open?path=' + encodeURIComponent(file)]])
  assert.deepEqual(f.modelRequests.map(r => r.path), ['/v1/models'])
})

test('服务使用隔离数据：阻止跨站请求，模型密钥只发往匹配的服务', async t => {
  const f = await startFixture()
  t.after(() => f.stop())
  assert.equal((await fetch(f.base + '/api/status')).status, 200)
  assert.equal((await post(f.base, '/api/config', { started: true }, { Origin: 'https://external.example' })).status, 403)
  assert.equal((await fetch(f.base + '/api/status', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403)
  assert.equal((await fetch(f.base + '/api/config', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"started":true}' })).status, 415)
  const malformed = await fetch(f.base + '/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"apiKey":"fixture-secret' })
  assert.equal(malformed.status, 400)
  assert.doesNotMatch(await malformed.text(), /fixture-secret/)

  f.modelRequests.length = 0
  const other = await post(f.base, '/api/llm/models', { provider: 'custom', baseURL: f.modelBase + '/other', apiKey: '' })
  assert.equal(other.status, 200)
  assert.equal(f.modelRequests.find(row => row.path === '/other/models')?.authorization, '')
  const same = await post(f.base, '/api/llm/models', { provider: 'fixture', baseURL: f.modelBase + '/v1', apiKey: '' })
  assert.equal(same.status, 200)
  assert.equal(f.modelRequests.find(row => row.path === '/v1/models')?.authorization, 'Bearer ' + fixtureKey)
  const tested = await post(f.base, '/api/llm/test', { baseURL: f.modelBase + '/v1', model: 'fixture-model', apiKey: '' })
  assert.equal((await tested.json()).ok, true)
  assert.equal(f.modelRequests.find(row => row.path === '/v1/chat/completions')?.authorization, 'Bearer ' + fixtureKey)
  await post(f.base, '/api/llm', { provider: 'custom', baseURL: f.modelBase + '/other', model: 'fixture-model', apiKey: '' })
  assert.ok(f.modelRequests.filter(row => row.path.startsWith('/other/')).every(row => row.authorization === ''))
})

test('手动周回顾等待写盘，重复请求保留已有内容', async t => {
  const f = await startFixture()
  t.after(() => f.stop())
  const first = await (await post(f.base, '/api/review')).json()
  assert.equal(first.count, 1)
  assert.equal(first.skipped, false)
  assert.match(first.relPath, /^视频笔记\/资料\/回顾\/.+\.md$/)
  const original = await readFile(first.absPath, 'utf8')
  assert.match(original, /示例视频/)
  const second = await (await post(f.base, '/api/review')).json()
  assert.equal(second.skipped, true)
  assert.equal(await readFile(first.absPath, 'utf8'), original)
})

test('空周不提前创建回顾文件，只读实例不写入笔记', async t => {
  const empty = await startFixture({ video: false })
  t.after(() => empty.stop())
  const result = await (await post(empty.base, '/api/review')).json()
  assert.equal(result.count, 0)
  assert.equal(result.skipped, true)
  assert.equal(result.relPath, undefined)

  const readonly = await startFixture({ locked: true })
  t.after(() => readonly.stop())
  const status = await (await fetch(readonly.base + '/api/status')).json()
  assert.equal(status.status.readOnly, true)
  assert.equal((await post(readonly.base, '/api/review')).status, 409)
  assert.equal((await post(readonly.base, '/api/reviews', { notePath: '视频笔记/笔记/示例/示例视频.md', rating: 'easy' })).status, 409)
  assert.equal((await post(readonly.base, '/api/reprocess')).status, 409)
  assert.equal((await post(readonly.base, '/api/config', { pollIntervalMs: 2000 })).status, 409)
  assert.equal((await post(readonly.base, '/api/appearance', { theme: 'walnut', mode: 'dark' })).status, 409)
  // 模型列表只读外部服务，不写本地状态，只读实例也必须可用。
  assert.equal((await post(readonly.base, '/api/llm/models', { provider: 'fixture', baseURL: readonly.modelBase + '/v1', apiKey: '' })).status, 200)
  await assert.rejects(readFile(join(readonly.vault, '视频笔记', '视频索引.md')))
})

test('更新检查接口返回当前版本，关闭时明确标记', async t => {
  const f = await startFixture()
  t.after(() => f.stop())
  const data = await (await fetch(f.base + '/api/update?force=1')).json()
  assert.equal(data.ok, true)
  const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
  assert.equal(data.current, pkg.version)
  const status = await (await fetch(f.base + '/api/status')).json()
  assert.equal(status.appVersion, pkg.version)
  assert.match(data.current, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/)
  assert.equal(data.disabled, true)
  assert.equal(data.available, false)
  assert.equal(data.latest, '')
})

test('保存模型后，状态与下一次真实问答使用同一模型，同端点环境配置可以留空保存', async t => {
  const f = await startFixture({ envModel: true })
  t.after(() => f.stop())
  const dir = join(f.vault, '视频笔记/笔记/示例')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, '示例视频.md'), renderVideoNoteV5({
    title: '示例视频', subject: '示例', source: 'bilibili', summary: '示例正文。', contentQuality: 'full',
  }))
  await writeFile(join(dir, '示例视频的个人随笔.md'), '这篇随笔没有登记为视频笔记。')
  const before = await (await fetch(f.base + '/api/llm')).json()
  assert.equal(before.source, 'env')
  const saved = await post(f.base, '/api/llm', { provider: 'custom', baseURL: f.modelBase + '/v1', model: 'second-model', apiKey: '' })
  assert.equal((await saved.json()).ok, true)
  const persisted = join(f.stateDir, 'llm.json')
  assert.equal((await stat(persisted)).mode & 0o777, 0o600)
  assert.equal(JSON.parse(await readFile(persisted, 'utf8')).model, 'second-model')
  const ask = await post(f.base, '/api/ask', { question: '示例视频' })
  const result = await ask.json()
  assert.equal(result.ok, true)
  assert.deepEqual(result.sources.map(item => item.notePath), ['视频笔记/笔记/示例/示例视频.md'])
  const outgoing = f.modelRequests.find(row => row.stream === true)
  assert.equal(outgoing?.model, 'second-model')
  assert.equal(outgoing.authorization, 'Bearer ' + fixtureKey)
  const status = await (await fetch(f.base + '/api/status')).json()
  assert.equal(status.config.model, status.llm.model)
  assert.equal(status.config.provider, 'custom')
})

test('外观独立保存，首屏和菜单栏复用本机设置，不改轮询及其他偏好', async t => {
  const f = await startFixture({ ui: { pollIntervalMs: 20000, appearance: { theme: 'unknown', mode: 'dark' } } })
  t.after(() => f.stop())
  const get = async path => (await fetch(f.base + path)).json()
  const readUi = async () => JSON.parse(await readFile(join(f.stateDir, 'ui.json'), 'utf8'))
  assert.deepEqual((await get('/api/status')).appearance, { theme: 'grove', mode: 'system' })
  const choice = { theme: 'indigo', mode: 'dark' }
  const result = await post(f.base, '/api/appearance', { ...choice, pollIntervalMs: 100, started: true })
  assert.equal(result.status, 200)
  const response = await result.json()
  assert.deepEqual(response.appearance, choice)
  assert.ok(response.revision > 0)
  const saved = await readUi()
  assert.deepEqual(saved.appearance, choice)
  assert.equal(saved.pollIntervalMs, 20000)
  assert.equal(saved.started, false)
  const status = await get('/api/status')
  assert.deepEqual(status.appearance, choice)
  assert.equal(status.appearanceRevision, response.revision)
  const compact = (await get('/api/status?view=menubar')).appearance
  assert.equal(compact.theme, choice.theme)
  assert.equal(compact.mode, choice.mode)
  for (const path of ['/', '/index.html']) {
    const html = await (await fetch(f.base + path)).text()
    assert.match(html, /data-theme="indigo" data-mode="dark"/)
    assert.ok(html.includes('--bg:' + compact.dark.bg))
    assert.ok(!html.includes('prefers-color-scheme: dark'))
  }
  const svg = await (await fetch(f.base + '/woodland.svg?theme=indigo&mode=dark')).text()
  assert.match(svg, /--sun:#[a-f0-9]{6}/)
  assert.equal((await post(f.base, '/api/appearance', { theme: 'bad', mode: 'dark' })).status, 400)
  assert.deepEqual(await readUi(), saved)
  const next = await startFixture({ ui: saved })
  t.after(() => next.stop())
  assert.deepEqual((await (await fetch(next.base + '/api/status')).json()).appearance, choice)
})

test('菜单栏状态请求省略笔记和事件，默认接口仍提供完整历史', async t => {
  const f = await startFixture({ videoCount: 250 })
  t.after(() => f.stop())
  const full = await (await fetch(f.base + '/api/status')).json()
  const compact = await (await fetch(f.base + '/api/status?view=menubar')).json()
  assert.equal(full.history.length, 250)
  const fullBytes = Buffer.byteLength(JSON.stringify(full))
  const compactBytes = Buffer.byteLength(JSON.stringify(compact))
  assert.ok(compactBytes < fullBytes / 20)
  t.diagnostic('250 篇示例笔记，完整响应 ' + fullBytes + ' 字节，菜单栏响应 ' + compactBytes + ' 字节')
  for (const key of ['history', 'reviews', 'events']) assert.equal(key in compact, false)
  assert.deepEqual(compact.status.subjects, full.status.subjects)
  assert.equal(compact.llm.configured, full.llm.configured)
})

test('优先读取官方发布页，拒绝外站和其他仓库，API 限流时仍能手动检查', async t => {
  let location = 'https://github.com/zayn-0101/seen/releases/tag/v12.0.1'
  let limited = false
  let apiCalls = 0
  const methods = []
  const f = await startFixture({
    releasePage(req, res) {
      methods.push(req.method)
      res.writeHead(302, { Location: location })
      res.end()
    },
    release(_req, res) {
      apiCalls++
      if (limited) {
        res.writeHead(403, { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(Math.ceil(Date.now() / 1000) + 120) })
        return res.end()
      }
      res.end(JSON.stringify({ tag_name: 'v12.0.2', html_url: 'https://example.org/other' }))
    },
  })
  t.after(() => f.stop())
  const query = (force = true) => fetch(f.base + '/api/update' + (force ? '?force=1' : ''))
  const first = await (await query(false)).json()
  assert.equal(first.latest, '12.0.1')
  assert.equal(first.url, location)
  assert.equal(first.available, true)
  assert.deepEqual(methods, ['HEAD'])
  assert.equal(apiCalls, 0)

  for (location of ['https://example.org/zayn-0101/seen/releases/tag/v99.0.0',
    '/someone/seen/releases/tag/v99.0.0', '/zayn-0101/seen/releases/tag/not-a-version']) {
    const result = await (await query()).json()
    assert.equal(result.latest, '12.0.2')
    assert.equal(result.url, 'https://github.com/zayn-0101/seen/releases/tag/v12.0.2')
  }
  limited = true
  assert.equal((await query()).status, 502)
  assert.equal((await query()).status, 502)
  assert.equal(apiCalls, 4)
  assert.equal((await (await query(false)).json()).latest, '12.0.2')
  location = '/zayn-0101/seen/releases/tag/v12.0.3'
  assert.equal((await (await query()).json()).latest, '12.0.3')
  assert.equal(apiCalls, 4)
})

test('发布页不可用时按 Retry-After 恢复 API 检查，不跟随 API 跳转', async t => {
  let calls = 0
  const f = await startFixture({
    release(_req, res) {
      calls++
      if (calls === 1) {
        res.writeHead(429, { 'Retry-After': '1' })
        return res.end()
      }
      if (calls === 2) {
        res.writeHead(302, { Location: '/releases/latest' })
        return res.end()
      }
      res.end(JSON.stringify({ tag_name: 'v12.0.4' }))
    },
  })
  t.after(() => f.stop())
  const query = () => fetch(f.base + '/api/update?force=1')
  assert.equal((await query()).status, 502)
  assert.equal((await query()).status, 502)
  assert.equal(calls, 1)
  await new Promise(resolve => setTimeout(resolve, 1100))
  assert.equal((await query()).status, 502)
  assert.equal(calls, 2)
  assert.equal((await (await query()).json()).latest, '12.0.4')
  assert.equal(calls, 3)
})

test('更新检查失败可以立即重试，并发检查共享结果，只缓存成功响应', async t => {
  let calls = 0
  let reply = () => ({ status: 503, data: {} })
  const f = await startFixture({ release: async (_req, res) => {
    calls++
    const { status, data } = await reply()
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(data))
  } })
  t.after(() => f.stop())
  const query = (force = false) => fetch(f.base + '/api/update' + (force ? '?force=1' : ''))
  assert.equal((await query()).status, 502)
  reply = () => ({ status: 200, data: { tag_name: 'not-a-version' } })
  assert.equal((await query()).status, 502)
  let releaseResponse
  const wait = new Promise(resolve => { releaseResponse = resolve })
  reply = async () => { await wait; return { status: 200, data: { tag_name: 'v12.0.1' } } }
  const before = calls
  const requests = Promise.all([query(), query(), query()])
  t.after(() => releaseResponse())
  setTimeout(releaseResponse, 100)
  for (const res of await requests) {
    assert.equal(res.status, 200)
    assert.equal((await res.json()).latest, '12.0.1')
  }
  assert.equal(calls, before + 1)
  await query()
  assert.equal(calls, before + 1)
  reply = () => ({ status: 429, data: {} })
  assert.equal((await query(true)).status, 502)
  assert.equal((await query(true)).status, 502)
  assert.equal(calls, before + 2)
  assert.equal((await (await query()).json()).latest, '12.0.1')
})

test('状态 JSON 损坏时服务进入只读，保留原文件和已有索引', async t => {
  const f = await startFixture({ damaged: true })
  t.after(() => f.stop())
  const status = await (await fetch(f.base + '/api/status')).json()
  assert.equal(status.status.readOnlyReason, 'state-unreadable')
  assert.equal(status.status.readOnly, true)
  const scan = await post(f.base, '/api/scan', { url: 'https://youtu.be/ExampleId01' })
  assert.equal(scan.status, 409)
  assert.match((await scan.json()).error, /state\.json/)
  assert.equal(await readFile(join(f.root, 'state/state.json'), 'utf8'), '{"subjects":')
  assert.equal(await readFile(join(f.vault, '视频笔记/视频索引.md'), 'utf8'), '已有索引示例')
})

test('服务运行时写入型维护遇到同一锁会退出，预演可用', async t => {
  const fixture = await startFixture()
  t.after(() => fixture.stop())
  const stateFile = join(fixture.stateDir, 'state.json')
  const before = await readFile(stateFile, 'utf8')
  const run = (script, ...args) => spawnSync(process.execPath, [
    resolve(dirname(serverEntry), '../scripts', script + '.mjs'), ...args,
  ], {
    encoding: 'utf8', timeout: 5000,
    env: { ...process.env, SEEN_STATE_DIR: fixture.stateDir, SEEN_VAULT: fixture.vault, SEEN_NOTE_ROOT: '视频笔记' },
  })
  for (const [script, ...args] of [
    ['maintain-vault'],
    ['migrate-vault', '--apply'],
    ['migrate-vault', '--state-only', '--apply'],
    ['strip-cover', '--apply'],
    ['retag-notes', '--apply'],
    ['restore-state', '--apply'],
  ]) {
    const result = run(script, ...args)
    assert.equal(result.status, 1, script + ': ' + result.stderr)
    assert.match(result.stderr, /Seen 服务或其他维护命令正在使用/)
  }
  assert.equal(run('maintain-vault', '--dry-run').status, 0)
  assert.equal(run('restore-state').status, 0)
  assert.equal(await readFile(stateFile, 'utf8'), before)

  const stopped = once(fixture.child, 'exit')
  fixture.child.kill('SIGTERM')
  await stopped
  assert.equal(run('maintain-vault').status, 0)
  await writeFile(stateFile, '损坏内容')
  assert.equal(run('restore-state', '--apply').status, 0)
  assert.deepEqual(JSON.parse(await readFile(stateFile, 'utf8')).subjects, JSON.parse(before).subjects)
})

test('mnemon 默认关闭，明确开启即生效，环境变量有优先权', async t => {
  const fresh = await startFixture({ mnemon: {} })
  t.after(() => fresh.stop())
  const settings = async f => (await (await fetch(f.base + '/api/llm')).json())
  assert.equal((await settings(fresh)).mnemonAvailable, true)
  assert.equal((await settings(fresh)).enableMnemon, false)
  const saved = await post(fresh.base, '/api/llm', {
    provider: 'custom', baseURL: fresh.modelBase + '/v1', model: 'fixture-model', enableMnemon: true,
  })
  assert.equal((await saved.json()).ok, true)
  assert.equal((await settings(fresh)).enableMnemon, true)
  assert.equal((await (await fetch(fresh.base + '/api/status')).json()).llm.enableMnemon, true)
  assert.equal(JSON.parse(await readFile(join(fresh.stateDir, 'ui.json'), 'utf8')).mnemonEnabled, true)

  const enabled = await startFixture({ mnemon: { enabled: true } })
  t.after(() => enabled.stop())
  assert.equal((await settings(enabled)).enableMnemon, true)
  const blocked = await startFixture({ mnemon: { enabled: true, disabled: true } })
  t.after(() => blocked.stop())
  const blockedSettings = await settings(blocked)
  assert.equal(blockedSettings.mnemonDisabled, true)
  assert.equal(blockedSettings.enableMnemon, false)
})

test('批量链接接口返回每条失败原因，兼容原有单条扫描', async t => {
  const fixture = await startFixture()
  t.after(() => fixture.stop())
  const batch = await post(fixture.base, '/api/scan', { urls: ['示例一', '示例二'] })
  assert.equal(batch.status, 200)
  const data = await batch.json()
  assert.equal(data.result.total, 2)
  assert.equal(data.result.failed, 2)
  assert.deepEqual(data.result.failures.map(item => item.code), ['unsupported-source', 'unsupported-source'])
  assert.deepEqual(data.result.failures.map(item => item.title), ['示例一', '示例二'])
  assert.equal((await post(fixture.base, '/api/scan', { url: '示例' })).status, 400)
  const shorts = await post(fixture.base, '/api/scan', { url: 'https://www.youtube.com/shorts/abc123XYZ_-' })
  assert.equal(shorts.status, 400)
  assert.equal((await shorts.json()).result.code, 'youtube-shorts')
  assert.equal((await post(fixture.base, '/api/scan', { urls: [] })).status, 400)
})

test('待确认接口列出候选并处理忽略与错误码', async t => {
  const key = 'youtube:ServerPending1'
  const fixture = await startFixture({
    video: false,
    pendingCandidates: {
      [key]: { key, title: '待确认测试', url: 'https://youtu.be/ServerPend1', source: 'youtube', videoId: 'ServerPend1', createdAt: 1 },
    },
  })
  t.after(() => fixture.stop())
  const listed = await fetch(fixture.base + '/api/pending')
  assert.equal(listed.status, 200)
  const list = await listed.json()
  assert.equal(list.count, 1)
  assert.equal(list.items[0].title, '待确认测试')
  assert.equal((await post(fixture.base, '/api/pending/confirm', {})).status, 400)
  assert.equal((await post(fixture.base, '/api/pending/confirm', { key: 'missing' })).status, 404)
  assert.equal((await post(fixture.base, '/api/pending/ignore', {})).status, 400)
  assert.equal((await post(fixture.base, '/api/pending/ignore', { key: 'missing' })).status, 404)
  const ignored = await post(fixture.base, '/api/pending/ignore', { key })
  assert.equal(ignored.status, 200)
  assert.equal((await ignored.json()).result.ignored, true)
  const after = await (await fetch(fixture.base + '/api/pending')).json()
  assert.equal(after.count, 0)
})

test('仅手动切换经 HTTP 同步采样偏好，数据与恢复随实际采样状态放行', async t => {
  const f = await startFixture({ archiveSeed: archiveSeedState(), ui: { started: true, pollIntervalMs: 600000 } })
  t.after(() => f.stop())
  const stream = await openEventStream(f.base + '/api/events')
  t.after(() => stream.close())
  await stream.waitFor(e => e.type === 'snapshot')
  const prepare = () => post(f.base, '/api/storage/prepare', { action: 'enable' }, { Origin: f.base })
  const missing = async () => (await fetch(f.base + '/api/storage/missing-notes')).json()
  assert.equal((await missing()).reason, 'busy')
  assert.equal((await prepare()).status, 409)
  assert.equal((await post(f.base, '/api/preferences', { mode: 'manual', authors: ['私人作者'] })).status, 200)
  const status = (await (await fetch(f.base + '/api/status?view=menubar')).json()).status
  assert.equal(status.polling, true)
  assert.equal(status.today.capture, false)
  assert.equal(status.queue, 0)
  assert.equal((await missing()).reason, 'none')
  assert.equal((await prepare()).status, 200)
  assert.deepEqual((await stream.waitFor(e => e.type === 'preferences')).data, { capture: false })
  assert.equal((await post(f.base, '/api/preferences', { mode: 'smart' })).status, 200)
  assert.equal((await prepare()).status, 409)
  assert.match((await missing()).message, /暂停轮询/)
})

test('个人学习接口使用本地权限和版本检查，读取不触发模型', async t => {
  const f = await startFixture()
  t.after(() => f.stop())
  for (const path of ['/api/today','/api/reviews?scope=card','/api/preferences','/api/recaps?period=month','/api/explore','/api/maintenance/issues']) {
    const response = await fetch(f.base + path)
    assert.equal(response.status, 200, path)
    assert.equal((await response.json()).ok, true)
  }
  const preferences = {mode:'manual',authors:[],muted:['saved']}
  assert.equal((await post(f.base, '/api/preferences', preferences, {Origin:'https://external.example'})).status,403)
  assert.equal((await post(f.base, '/api/preferences', {...preferences, mode:'authors'})).status,409)
  assert.equal((await post(f.base, '/api/preferences', preferences)).status,200)
  const compact = await (await fetch(f.base + '/api/status?view=menubar')).json()
  assert.equal(compact.status.today.capture,false)
  assert.ok(compact.status.captureApps.includes('safari'))
  assert.equal((await post(f.base,'/api/notes/reflection',{notePath:'未登记.md',text:'补充'})).status,409)
  assert.equal((await post(f.base,'/api/reviews',{notePath:'未登记.md',cardId:'无效',rating:'easy'})).status,409)
  // 服务启动时会查询一次可用模型清单，不应有内容生成请求。
  assert.deepEqual(f.modelRequests.map(r=>r.path),['/v1/models'])

  const readonly = await startFixture({locked:true})
  t.after(() => readonly.stop())
  for(const path of ['/api/notes/remove','/api/reviews','/api/notes/subject-merge','/api/preferences','/api/recaps','/api/maintenance/repair']) {
    assert.equal((await post(readonly.base,path,{})).status,409,path)
  }
  assert.deepEqual(readonly.modelRequests.map(r=>r.path),['/v1/models'])
})

test('空状态接入已有库只读启动，暂停联网、自动收录与索引重建', async t => {
  const f = await startFixture({ video: false, orphan: true })
  t.after(() => f.stop())
  const { status } = await (await fetch(f.base + '/api/status')).json()
  assert.equal(status.readOnlyReason, 'storage-unregistered')
  assert.match(status.readOnlyMessage, /没有匹配/)
  const response = await fetch(f.base + '/api/storage/preview')
  assert.equal(response.status, 200)
  const report = await response.json()
  assert.equal(report.mode, 'content-only')
  assert.equal(report.rehearsal.ok, false)
  assert.equal(report.issues[0].code, 'unregistered')
  assert.doesNotMatch(JSON.stringify(report), /原索引|视频索引|vault|state.json/)
  assert.equal((await fetch(f.base + '/api/storage/preview?apply=1')).status, 400)
  assert.equal(status.polling, false)
  assert.equal((await post(f.base, '/api/review')).status, 409)
  assert.equal(await readFile(join(f.vault, '视频笔记/视频索引.md'), 'utf8'), '原索引必须保留')
  assert.deepEqual(f.modelRequests, [])
})

test('LLM 地址接口只接受 http: 与 https: 协议', async t => {
  const f = await startFixture()
  t.after(() => f.stop())
  const before = f.modelRequests.length
  for (const value of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.org/v1', 'data:text/plain,x', 'mailto:x@example.org', 'http://', 'not a url']) {
    for (const path of ['/api/llm/models', '/api/llm/test']) {
      const response = await post(f.base, path, { provider: 'custom', baseURL: value, model: 'm', apiKey: 'k' })
      assert.equal(response.status, 400, path + ' ' + value)
      const body = await response.json()
      assert.equal(body.ok, false)
      assert.equal(body.error, '服务地址只支持 http:// 或 https://')
    }
  }
  assert.equal(f.modelRequests.length, before)
})

test('/models 404 但 chat 200 时判 modelUsable 可用并广播 llm 健康事件', async t => {
  const f = await startFixture({ modelsStatus: 404 })
  t.after(() => f.stop())
  const initial = await (await fetch(f.base + '/api/llm')).json()
  assert.equal(initial.health.modelsEndpointAvailable, false)
  assert.equal(initial.health.modelUsable, false)
  const stream = await openEventStream(f.base + '/api/events')
  t.after(() => stream.close())
  await stream.waitFor(event => event.type === 'snapshot')
  const saved = await post(f.base, '/api/llm', { provider: 'custom', baseURL: f.modelBase + '/v1', model: 'router-model', apiKey: '' })
  assert.equal(saved.status, 200)
  const body = await saved.json()
  assert.equal(body.ok, true)
  assert.equal(body.health.ok, true)
  assert.equal(body.health.configured, true)
  assert.equal(body.health.reachable, true)
  assert.equal(body.health.modelUsable, true)
  assert.equal(body.health.modelsEndpointAvailable, false)
  assert.equal(typeof body.health.checkedAt, 'number')
  const event = await stream.waitFor(item => item.type === 'llm')
  assert.deepEqual(Object.keys(event.data).sort(), ['checkedAt', 'configured', 'detail', 'modelUsable', 'modelsEndpointAvailable', 'ok', 'reachable'])
  assert.equal(event.data.ok, true)
  assert.equal(event.data.modelUsable, true)
  assert.equal(event.data.modelsEndpointAvailable, false)
  assert.equal(event.data.configured, true)
  assert.equal('baseURL' in event.data, false)
  assert.equal('apiKey' in event.data, false)
  assert.equal(typeof event.at, 'number')
  const after = await (await fetch(f.base + '/api/llm')).json()
  assert.equal(after.health.modelUsable, true)
  assert.equal(f.modelRequests.some(row => row.path === '/v1/chat/completions'), true)
  assert.equal(f.modelRequests.findLast(row => row.path === '/v1/chat/completions')?.authorization, 'Bearer ' + fixtureKey)
  assert.equal(f.modelRequests.some(row => row.path === '/v1/models'), true)
})

test('/api/config 先全量校验字段，saveUi 失败时回滚已应用的内存状态', async t => {
  const f = await startFixture()
  t.after(() => f.stop())
  const readConfig = async () => (await (await fetch(f.base + '/api/status')).json()).config
  const before = await readConfig()
  assert.equal(before.pollIntervalMs, 15000)
  assert.equal(before.noteLayout, 'structured')
  assert.equal(before.editorPass, false)

  const invalid = await post(f.base, '/api/config', { pollIntervalMs: 100, noteLayout: 'flat', editorPass: true })
  assert.equal(invalid.status, 400)
  assert.equal((await invalid.json()).error, '轮询间隔需在 2 秒到 10 分钟之间')
  const unchanged = await readConfig()
  assert.equal(unchanged.pollIntervalMs, before.pollIntervalMs)
  assert.equal(unchanged.noteLayout, before.noteLayout)
  assert.equal(unchanged.editorPass, before.editorPass)

  const uiPath = join(f.stateDir, 'ui.json')
  await rm(uiPath, { recursive: true, force: true })
  await mkdir(uiPath, { recursive: true })
  const failed = await post(f.base, '/api/config', { pollIntervalMs: 2500, noteLayout: 'flat', editorPass: true })
  assert.equal(failed.status, 500)
  const after = await readConfig()
  assert.equal(after.pollIntervalMs, before.pollIntervalMs)
  assert.equal(after.noteLayout, before.noteLayout)
  assert.equal(after.editorPass, before.editorPass)
  assert.equal(after.polling, before.polling)

  await rm(uiPath, { recursive: true, force: true })
  const accepted = await post(f.base, '/api/config', { pollIntervalMs: 2500, noteLayout: 'flat', editorPass: true })
  assert.equal(accepted.status, 200)
  assert.equal((await accepted.json()).ok, true)
  const next = await readConfig()
  assert.equal(next.pollIntervalMs, 2500)
  assert.equal(next.noteLayout, 'flat')
  assert.equal(next.editorPass, true)
  const saved = JSON.parse(await readFile(uiPath, 'utf8'))
  assert.equal(saved.pollIntervalMs, 2500)
  assert.equal(saved.noteLayout, 'flat')
  assert.equal(saved.editorPass, true)
})

test('SSE 提前断开不会泄漏订阅或 keepAlive 计时器', async t => {
  const f = await startFixture({ videoCount: 250 })
  t.after(() => f.stop())
  const baseline = await f.activeIntervals()
  const abortOne = () => new Promise(resolve => {
    let settled = false
    const finish = () => { if (!settled) { settled = true; resolve() } }
    const request = httpGet(f.base + '/api/events', response => {
      response.resume()
      response.destroy()
      request.destroy()
      finish()
    })
    request.on('error', finish)
  })
  for (let index = 0; index < 20; index++) await abortOne()
  const waitForCount = async expected => {
    const start = Date.now()
    let current = await f.activeIntervals()
    while (current !== expected && Date.now() - start < 3000) {
      await new Promise(resolve => setTimeout(resolve, 20))
      current = await f.activeIntervals()
    }
    return current
  }
  assert.equal(await waitForCount(baseline), baseline)

  const stream = await openEventStream(f.base + '/api/events?view=menubar')
  t.after(() => stream.close())
  await stream.waitFor(event => event.type === 'snapshot')
  assert.equal(await f.activeIntervals(), baseline + 1)
  await stream.close()
  assert.equal(await waitForCount(baseline), baseline)
})

test('GET /api/events?view=menubar 只推精简快照首包', async t => {
  const f = await startFixture({ videoCount: 250 })
  t.after(() => f.stop())
  const full = await openEventStream(f.base + '/api/events')
  t.after(() => full.close())
  const fullEvent = await full.waitFor(event => event.type === 'snapshot')
  assert.equal(fullEvent.data.history.length, 250)
  const compact = await openEventStream(f.base + '/api/events?view=menubar')
  t.after(() => compact.close())
  const compactEvent = await compact.waitFor(event => event.type === 'snapshot')
  const data = compactEvent.data
  assert.deepEqual(Object.keys(data).sort(), ['appearance', 'llm', 'status'])
  for (const key of ['history', 'reviews', 'events']) assert.equal(key in data, false)
  assert.deepEqual(data.status.subjects, fullEvent.data.status.subjects)
  assert.equal(data.llm.configured, true)
  assert.equal(typeof data.llm.modelUsable, 'boolean')
  assert.equal(typeof data.llm.checkedAt, 'number')
  assert.ok(data.appearance && data.appearance.theme)
  const fullBytes = Buffer.byteLength(JSON.stringify(fullEvent))
  const compactBytes = Buffer.byteLength(JSON.stringify(compactEvent))
  assert.ok(compactBytes < fullBytes / 20)
  t.diagnostic('SSE 完整首包 ' + fullBytes + ' 字节，menubar 首包 ' + compactBytes + ' 字节')
  await compact.close()
  await full.close()
})


test('W2.7：异步受理立即 202，并推送完整 task 终态', async t => {
  const f = await startFixture()
  t.after(() => f.stop())
  const stream = await openEventStream(f.base + '/api/events')
  t.after(() => stream.close())
  await stream.waitFor(event => event.type === 'snapshot')

  const missing = await post(f.base, '/api/queue/accept', {})
  assert.equal(missing.status, 400)
  const missingBody = await missing.json()
  assert.equal(missingBody.ok, false)
  assert.equal(missingBody.code, 'invalid-input')

  const badType = await post(f.base, '/api/queue/accept', { url: 42 })
  assert.equal(badType.status, 400)
  assert.equal((await badType.json()).code, 'invalid-input')

  const acceptedResponse = await post(f.base, '/api/queue/accept', { url: 'https://example.com/not-a-video', title: '未知来源测试' })
  assert.equal(acceptedResponse.status, 202)
  const accepted = await acceptedResponse.json()
  assert.deepEqual(Object.keys(accepted).sort(), ['accepted', 'ok', 'state', 'taskId'])
  assert.equal(accepted.ok, true)
  assert.equal(accepted.accepted, true)
  assert.equal(accepted.state, 'queued')
  assert.match(accepted.taskId, /^task-/)

  const terminal = await stream.waitFor(event => event.type === 'task' && event.data?.taskId === accepted.taskId && event.data.state === 'failed')
  assert.equal(terminal.data.state, 'failed')
  assert.equal(terminal.data.outcome, 'failed')
  assert.equal(terminal.data.notePath, null)
  assert.equal(Array.isArray(terminal.data.warnings), true)
  assert.match(terminal.data.message, /无法识别视频来源/)
  assert.equal(typeof terminal.data.createdAt, 'number')
  assert.equal(typeof terminal.data.updatedAt, 'number')
  assert.equal(typeof terminal.at, 'number')
  assert.deepEqual(Object.keys(terminal.data).sort(), [
    'automatic', 'createdAt', 'key', 'message', 'notePath', 'outcome', 'source', 'state', 'stats', 'taskId', 'title', 'updatedAt', 'warnings',
  ])

  const detail = await (await fetch(f.base + '/api/tasks/' + accepted.taskId)).json()
  assert.equal(detail.ok, true)
  assert.equal(detail.task.taskId, accepted.taskId)
  assert.equal(detail.task.state, 'failed')
  assert.equal(detail.task.recovery, undefined)
  const list = await (await fetch(f.base + '/api/tasks')).json()
  assert.equal(list.ok, true)
  assert.equal(list.activeCount, 0)
  assert.ok(list.tasks.some(task => task.taskId === accepted.taskId && task.state === 'failed'))
})

test('W2.7：queued 与 preparing 可取消，取消后无 saved 事件、无历史，menubar 快照带活跃任务', async t => {
  const f = await startFixture({ blockExec: true, holdBili: true })
  t.after(() => f.stop())
  const initial = await (await fetch(f.base + '/api/status')).json()
  const initialHistory = initial.history.length
  const stream = await openEventStream(f.base + '/api/events')
  t.after(() => stream.close())
  await stream.waitFor(event => event.type === 'snapshot')

  const invalid = await post(f.base, '/api/queue/cancel', {})
  assert.equal(invalid.status, 400)
  assert.equal((await invalid.json()).code, 'invalid-task-id')
  const absent = await post(f.base, '/api/queue/cancel', { taskId: 'task-does-not-exist' })
  assert.equal(absent.status, 404)
  assert.equal((await absent.json()).code, 'task-not-found')

  const firstResponse = await post(f.base, '/api/queue/accept', { url: 'https://www.bilibili.com/video/BV1xx411c7mD', title: '准备中取消' })
  assert.equal(firstResponse.status, 202)
  const first = await firstResponse.json()
  await stream.waitFor(event => event.type === 'task' && event.data?.taskId === first.taskId && event.data.state === 'preparing')

  const secondResponse = await post(f.base, '/api/queue/accept', { url: 'https://www.bilibili.com/video/BV1xx411c7mE', title: '排队中取消' })
  assert.equal(secondResponse.status, 202)
  const second = await secondResponse.json()
  const secondDetail = await (await fetch(f.base + '/api/tasks/' + second.taskId)).json()
  assert.equal(secondDetail.task.state, 'queued')

  const menubar = await (await fetch(f.base + '/api/status?view=menubar')).json()
  assert.equal(menubar.status.tasks.length, 2)
  assert.equal(menubar.status.tasks.find(task => task.taskId === first.taskId).state, 'preparing')
  assert.equal(menubar.status.tasks.find(task => task.taskId === second.taskId).state, 'queued')

  const cancelSecond = await post(f.base, '/api/queue/cancel', { taskId: second.taskId })
  assert.equal(cancelSecond.status, 200)
  const cancelSecondBody = await cancelSecond.json()
  assert.equal(cancelSecondBody.ok, true)
  assert.equal(cancelSecondBody.state, 'cancelled')
  await stream.waitFor(event => event.type === 'task' && event.data?.taskId === second.taskId && event.data.state === 'cancelled')

  const cancelFirst = await post(f.base, '/api/queue/cancel', { taskId: first.taskId })
  assert.equal(cancelFirst.status, 200)
  assert.equal((await cancelFirst.json()).state, 'cancelled')
  await stream.waitFor(event => event.type === 'task' && event.data?.taskId === first.taskId && event.data.state === 'cancelled')

  const again = await post(f.base, '/api/queue/cancel', { taskId: first.taskId })
  assert.equal(again.status, 409)
  const againBody = await again.json()
  assert.equal(againBody.code, 'task-finished')
  assert.equal(againBody.state, 'cancelled')

  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(stream.events.filter(event => event.type === 'saved').length, 0)
  const after = await (await fetch(f.base + '/api/status')).json()
  assert.equal(after.history.length, initialHistory)
  const finished = await (await fetch(f.base + '/api/tasks/' + first.taskId)).json()
  assert.equal(finished.task.state, 'cancelled')
  assert.equal(finished.task.outcome, 'cancelled')
  assert.equal(finished.task.message, '整理任务已取消')
  const all = await (await fetch(f.base + '/api/tasks')).json()
  assert.equal(all.activeCount, 0)
  assert.equal(all.tasks.filter(task => task.state === 'cancelled').length, 2)
})


test('W2.7：异步受理命中已有笔记时推 unchanged 终态，不产生 saved 或历史', async t => {
  const seen = { 'bvid:BV1xx411c7mD': { notePath: '视频笔记/笔记/示例/已有视频.md', title: '已有视频', at: Date.now(), isCourse: true } }
  const f = await startFixture({ seen })
  t.after(() => f.stop())
  const initial = await (await fetch(f.base + '/api/status')).json()
  const stream = await openEventStream(f.base + '/api/events')
  t.after(() => stream.close())
  await stream.waitFor(event => event.type === 'snapshot')
  const response = await post(f.base, '/api/queue/accept', { url: 'https://www.bilibili.com/video/BV1xx411c7mD' })
  assert.equal(response.status, 202)
  const { taskId } = await response.json()
  const terminal = await stream.waitFor(event => event.type === 'task' && event.data?.taskId === taskId && event.data.state === 'unchanged')
  assert.equal(terminal.data.outcome, 'unchanged')
  assert.equal(terminal.data.notePath, '视频笔记/笔记/示例/已有视频.md')
  assert.match(terminal.data.message, /已经有笔记/)
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.equal(stream.events.filter(event => event.type === 'saved').length, 0)
  const after = await (await fetch(f.base + '/api/status')).json()
  assert.equal(after.history.length, initial.history.length)
})

test('W2.7：完整提交经异步受理推 committed 终态并发出 saved', async t => {
  const f = await startFixture({ fakeBili: true, autoModel: true, blockExec: true })
  t.after(() => f.stop())
  const initial = await (await fetch(f.base + '/api/status')).json()
  const stream = await openEventStream(f.base + '/api/events')
  t.after(() => stream.close())
  await stream.waitFor(event => event.type === 'snapshot')
  const response = await post(f.base, '/api/queue/accept', { url: 'https://www.bilibili.com/video/BV1xx411c7mD' })
  assert.equal(response.status, 202)
  const { taskId } = await response.json()
  const terminal = await stream.waitFor(event => event.type === 'task' && event.data?.taskId === taskId && ['committed', 'failed', 'partial', 'recovery-required'].includes(event.data.state), 10000)
  assert.equal(terminal.data.state, 'committed', JSON.stringify({ message: terminal.data.message, warnings: terminal.data.warnings }))
  assert.equal(terminal.data.outcome, 'committed')
  assert.match(terminal.data.notePath, /W2\.7 测试视频\.md$/)
  assert.deepEqual(terminal.data.warnings, [])
  const saved = await stream.waitFor(event => event.type === 'saved' && event.data?.notePath === terminal.data.notePath, 5000)
  assert.equal(saved.data.title, 'W2.7 测试视频')
  const detail = await (await fetch(f.base + '/api/tasks/' + taskId)).json()
  assert.equal(detail.task.state, 'committed')
  const after = await (await fetch(f.base + '/api/status')).json()
  assert.equal(after.history.length, initial.history.length + 1)
  const note = await readFile(join(f.vault, terminal.data.notePath), 'utf8')
  assert.match(note, /这是一段用于验证提交的测试总结/)
})


test('W2.7：committing 时取消返回 409，提交后故障推 recovery-required 与恢复指引', async t => {
  const f = await startFixture({ video: false, fakeBili: true, autoModel: true, blockExec: true, faultStage: 'after-manifest', faultDelayMs: 800, faultSkip: 1 })
  t.after(() => f.stop())
  const stream = await openEventStream(f.base + '/api/events')
  t.after(() => stream.close())
  await stream.waitFor(event => event.type === 'snapshot')
  // 先在 legacy 模式完成一篇合法笔记，再通过正式预览/确认启用学习档案（writer 模式）。
  const warmResponse = await post(f.base, '/api/queue/accept', { url: 'https://www.bilibili.com/video/BV1xx411c7mD' })
  assert.equal(warmResponse.status, 202)
  const warmId = (await warmResponse.json()).taskId
  const warmTerminal = await stream.waitFor(event => event.type === 'task' && event.data?.taskId === warmId && ['committed', 'failed', 'partial', 'recovery-required'].includes(event.data.state), 10000)
  assert.equal(warmTerminal.data.state, 'committed', JSON.stringify(warmTerminal.data).slice(0, 1000))
  const preview = await (await fetch(f.base + '/api/storage/preview')).json()
  assert.equal(preview.rehearsal?.ok, true, 'preview ' + JSON.stringify(preview).slice(0, 1000))
  const prepared = await (await post(f.base, '/api/storage/prepare', { action: 'enable' }, { Origin: f.base })).json()
  const confirmed = await post(f.base, '/api/storage/confirm', { token: prepared.token, confirmed: true }, { Origin: f.base })
  assert.equal(confirmed.status, 200, JSON.stringify(await confirmed.clone().text().catch(() => '')).slice(0, 500))
  const savedBefore = stream.events.filter(event => event.type === 'saved').length
  const response = await post(f.base, '/api/queue/accept', { url: 'https://www.bilibili.com/video/BV1xx411c7mD', force: true })
  assert.equal(response.status, 202)
  const { taskId } = await response.json()
  await stream.waitFor(event => event.type === 'task' && event.data?.taskId === taskId && event.data.state === 'committing', 10000)
  const blocked = await post(f.base, '/api/queue/cancel', { taskId })
  assert.equal(blocked.status, 409)
  const blockedBody = await blocked.json()
  assert.equal(blockedBody.ok, false)
  assert.equal(blockedBody.code, 'committing')
  assert.match(blockedBody.message, /不能取消/)
  const terminal = await stream.waitFor(event => event.type === 'task' && event.data?.taskId === taskId && event.data.state === 'recovery-required', 10000)
  assert.equal(terminal.data.outcome, 'recovery-required')
  assert.match(terminal.data.message, /学习档案提交失败/)
  assert.ok(terminal.data.warnings.some(item => String(item).includes('学习档案提交失败')))
  const detail = await (await fetch(f.base + '/api/tasks/' + taskId)).json()
  assert.equal(detail.task.state, 'recovery-required')
  assert.equal(detail.task.recovery.required, true)
  assert.equal(detail.task.recovery.retryable, false)
  assert.match(detail.task.recovery.guidance, /恢复/)
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(stream.events.filter(event => event.type === 'saved').length, savedBefore)
  const allTasks = await (await fetch(f.base + '/api/tasks')).json()
  assert.equal(allTasks.tasks.filter(task => task.taskId === taskId).length, 1)
  assert.equal(allTasks.tasks.find(task => task.taskId === taskId).recovery.retryable, false)
})


test('W2.7：状态保存失败时推 partial 终态与恢复指引，不自动重试', async t => {
  const f = await startFixture({ video: false, fakeBili: true, autoModel: true, blockExec: true, failStateSave: true })
  t.after(() => f.stop())
  const stream = await openEventStream(f.base + '/api/events')
  t.after(() => stream.close())
  await stream.waitFor(event => event.type === 'snapshot')
  const response = await post(f.base, '/api/queue/accept', { url: 'https://www.bilibili.com/video/BV1xx411c7mD' })
  assert.equal(response.status, 202)
  const { taskId } = await response.json()
  const terminal = await stream.waitFor(event => event.type === 'task' && event.data?.taskId === taskId && ['committed', 'unchanged', 'partial', 'cancelled', 'failed', 'recovery-required'].includes(event.data.state), 15000)
  assert.equal(terminal.data.state, 'partial')
  assert.equal(terminal.data.outcome, 'partial')
  assert.match(String(terminal.data.notePath), /W2\.7 测试视频\.md$/)
  assert.ok(terminal.data.warnings.some(item => String(item).includes('状态保存失败')))
  const detailResponse = await fetch(f.base + '/api/tasks/' + taskId)
  assert.equal(detailResponse.status, 200)
  const detail = await detailResponse.json()
  assert.equal(detail.task.state, 'partial')
  assert.equal(detail.task.recovery.required, false)
  assert.equal(detail.task.recovery.retryable, false)
  assert.match(detail.task.recovery.guidance, /部分/)
  assert.match(detail.task.recovery.guidance, /不会自动重试/)
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(stream.events.filter(event => event.type === 'saved').length, 0)
  const allTasks = await (await fetch(f.base + '/api/tasks')).json()
  assert.equal(allTasks.tasks.filter(task => task.taskId === taskId).length, 1)
  assert.equal(allTasks.activeCount, 0)
  await new Promise(resolve => setTimeout(resolve, 200))
  const after = await (await fetch(f.base + '/api/tasks')).json()
  assert.equal(after.tasks.length, allTasks.tasks.length)
  assert.equal(after.tasks.find(task => task.taskId === taskId).state, 'partial')
  const appSource = await readFile(resolve(dirname(fileURLToPath(import.meta.url)), '../../web/app.js'), 'utf8')
  assert.match(appSource, /不得当普通失败自动重试|不会自动重试/)
})

test('W2.2：storage confirm baseline 超限返回 HTTP 409 冻结 JSON', async t => {
  const seed = archiveSeedState()
  const f = await startFixture({ video: false, archiveSeed: seed, stateSaveNoop: true })
  t.after(() => f.stop())
  let preview = {}
  for (let attempt = 0; attempt < 30; attempt++) {
    preview = await (await fetch(f.base + '/api/storage/preview')).json()
    if (preview.rehearsal?.ok) break
    await new Promise(resolveWait => setTimeout(resolveWait, 100))
  }
  assert.equal(preview.rehearsal?.ok, true, JSON.stringify(preview).slice(0, 1000))
  const preparedResponse = await post(f.base, '/api/storage/prepare', { action: 'enable' }, { Origin: f.base })
  const preparedText = await preparedResponse.text()
  assert.equal(preparedResponse.status, 200, preparedText.slice(0, 500))
  const prepared = JSON.parse(preparedText)
  assert.equal(typeof prepared.token, 'string')
  // 让内存 state 在 prepare 之后越过 256 KiB，但磁盘 state.json 与指纹保持不变。
  await writeFile(join(f.root, 'state-save-noop.flag'), '1')
  const feedbackResponse = await post(f.base, '/api/today/feedback', { notePath: seed.notePath, action: 'open' })
  const feedbackText = await feedbackResponse.text()
  assert.equal(feedbackResponse.status, 200, feedbackText.slice(0, 500))
  const response = await post(f.base, '/api/storage/confirm', { token: prepared.token, confirmed: true }, { Origin: f.base })
  const text = await response.text()
  assert.equal(response.status, 409, text.slice(0, 500))
  const body = JSON.parse(text)
  assert.deepEqual(Object.keys(body).sort(), ['code', 'limitBytes', 'message', 'ok', 'phase', 'recordType', 'requiredBytes', 'retryable'])
  assert.equal(body.ok, false)
  assert.equal(body.code, 'archive-record-too-large')
  assert.equal(body.recordType, 'note')
  assert.equal(body.phase, 'baseline')
  assert.equal(body.limitBytes, 262144)
  assert.equal(Number.isInteger(body.requiredBytes), true)
  assert.ok(body.requiredBytes > 262144)
  assert.equal(body.retryable, false)
  assert.equal(body.message, '单条学习记录超过档案容量限制，本次变更未提交。')
})


test('W3.5：带 usage 的任务完成后 usage.json 持久化，/api/usage 返回月度汇总', async t => {
  const f = await startFixture({ video: false, fakeBili: true, autoModel: true, blockExec: true, modelUsage: { prompt_tokens: 17, completion_tokens: 5, total_tokens: 22 } })
  t.after(() => f.stop())
  const stream = await openEventStream(f.base + '/api/events')
  t.after(() => stream.close())
  await stream.waitFor(event => event.type === 'snapshot')
  const response = await post(f.base, '/api/queue/accept', { url: 'https://www.bilibili.com/video/BV1xx411c7mD' })
  assert.equal(response.status, 202)
  const { taskId } = await response.json()
  const terminal = await stream.waitFor(event => event.type === 'task' && event.data?.taskId === taskId && ['committed', 'failed', 'partial', 'recovery-required'].includes(event.data.state), 15000)
  assert.equal(terminal.data.state, 'committed', JSON.stringify(terminal.data).slice(0, 1000))
  const raw = JSON.parse(await readFile(join(f.stateDir, 'usage.json'), 'utf8'))
  assert.equal(raw.version, 1)
  const month = Object.keys(raw.months)[0]
  assert.match(month, /^\d{4}-\d{2}$/)
  const bucket = raw.months[month]
  assert.ok(bucket.businessCalls >= 1)
  assert.ok(bucket.requests >= bucket.businessCalls)
  assert.ok(bucket.usageAvailableCalls >= 1)
  assert.equal(bucket.inputTokens, bucket.usageAvailableCalls * 17)
  assert.equal(bucket.outputTokens, bucket.usageAvailableCalls * 5)
  assert.equal(bucket.totalTokens, bucket.usageAvailableCalls * 22)
  const usageResponse = await fetch(f.base + '/api/usage')
  assert.equal(usageResponse.status, 200)
  const usage = await usageResponse.json()
  assert.equal(usage.ok, true)
  assert.equal(usage.lastError, '')
  assert.equal(usage.summary.businessCalls, bucket.businessCalls)
  assert.equal(usage.summary.actualRequests, bucket.requests)
  assert.equal(usage.summary.inputTokens, bucket.inputTokens)
  assert.equal(usage.summary.usageAvailableCalls, bucket.usageAvailableCalls)
  assert.ok(usage.months.some(item => item.month === month))
  const filtered = await (await fetch(f.base + '/api/usage?month=1999-01')).json()
  assert.equal(filtered.month, '1999-01')
  assert.equal(filtered.summary.businessCalls, 0)
  assert.equal(filtered.summary.inputTokens, null)
})

test('W3.5：没有 usage 返回时 usageAvailable:false，月汇总不伪造 token', async t => {
  const f = await startFixture({ video: false, fakeBili: true, autoModel: true, blockExec: true })
  t.after(() => f.stop())
  const stream = await openEventStream(f.base + '/api/events')
  t.after(() => stream.close())
  await stream.waitFor(event => event.type === 'snapshot')
  const response = await post(f.base, '/api/queue/accept', { url: 'https://www.bilibili.com/video/BV1xx411c7mD' })
  assert.equal(response.status, 202)
  const { taskId } = await response.json()
  const terminal = await stream.waitFor(event => event.type === 'task' && event.data?.taskId === taskId && ['committed', 'failed', 'partial', 'recovery-required'].includes(event.data.state), 15000)
  assert.equal(terminal.data.state, 'committed', JSON.stringify(terminal.data).slice(0, 1000))
  const usage = await (await fetch(f.base + '/api/usage')).json()
  assert.equal(usage.ok, true)
  assert.equal(usage.summary.usageAvailableCalls, 0)
  assert.ok(usage.summary.usageUnknownCalls >= 1)
  assert.equal(usage.summary.inputTokens, null)
  assert.equal(usage.summary.outputTokens, null)
  assert.equal(usage.summary.totalTokens, null)
  assert.equal(usage.summary.actualRequests >= usage.summary.businessCalls, true)
})

test('W3.5：usage.json 写入失败只记 lastError，任务主流程仍 committed', async t => {
  const f = await startFixture({ video: false, fakeBili: true, autoModel: true, blockExec: true, usagePathIsDir: true, modelUsage: { prompt_tokens: 17, completion_tokens: 5, total_tokens: 22 } })
  t.after(() => f.stop())
  const stream = await openEventStream(f.base + '/api/events')
  t.after(() => stream.close())
  await stream.waitFor(event => event.type === 'snapshot')
  const response = await post(f.base, '/api/queue/accept', { url: 'https://www.bilibili.com/video/BV1xx411c7mD' })
  assert.equal(response.status, 202)
  const { taskId } = await response.json()
  const terminal = await stream.waitFor(event => event.type === 'task' && event.data?.taskId === taskId && ['committed', 'failed', 'partial', 'recovery-required'].includes(event.data.state), 15000)
  assert.equal(terminal.data.state, 'committed')
  assert.equal(terminal.data.outcome, 'committed')
  const detail = await (await fetch(f.base + '/api/tasks/' + taskId)).json()
  assert.equal(detail.task.state, 'committed')
  const usage = await (await fetch(f.base + '/api/usage')).json()
  assert.equal(usage.ok, true)
  assert.match(usage.lastError, /写入 usage\.json 失败/)
  assert.ok(usage.summary.businessCalls >= 1)
})

test('W3.5：预先存在的 usage.json 可读，按月查询返回已有汇总', async t => {
  const seed = { version: 1, updatedAt: 111, months: { '2025-03': { month: '2025-03', businessCalls: 2, requests: 3, elapsedMs: 100, inputTokens: 10, outputTokens: 5, totalTokens: 15, usageAvailableCalls: 2, usageUnknownCalls: 0, outcomes: { success: 2 }, byStage: {}, byModel: {}, byProvider: {} } } }
  const f = await startFixture({ video: false, usageSeed: seed })
  t.after(() => f.stop())
  const response = await fetch(f.base + '/api/usage?month=2025-03')
  assert.equal(response.status, 200)
  const usage = await response.json()
  assert.equal(usage.ok, true)
  assert.equal(usage.month, '2025-03')
  assert.equal(usage.summary.businessCalls, 2)
  assert.equal(usage.summary.actualRequests, 3)
  assert.equal(usage.summary.totalTokens, 15)
  assert.equal(usage.months.length, 1)
})

test('W3.5：/api/card-evidence 已接入 study.read 只读路由（W3.2 未合流时容错）', async t => {
  const f = await startFixture({ video: false })
  t.after(() => f.stop())
  const response = await fetch(f.base + '/api/card-evidence?notePath=' + encodeURIComponent('视频笔记/笔记/示例/不存在.md') + '&cardId=card-1')
  const text = await response.text()
  assert.notEqual(response.status, 404, text.slice(0, 500))
  const body = JSON.parse(text)
  if (response.status === 200) {
    assert.equal(body.ok, true)
    assert.equal(typeof body.notePath, 'string')
    assert.equal(typeof body.cardId, 'string')
    assert.ok(Array.isArray(body.evidence))
  } else {
    assert.equal(response.status, 409)
    assert.ok(['未知的学习操作', '卡片不存在或操作无效', '笔记已移出或不存在'].includes(body.error), body.error)
  }
  const source = await readFile(serverEntry, 'utf8')
  assert.match(source, /\[['"]\/api\/card-evidence['"],\s*['"]card-evidence['"]\]/)
})


test('W2.2：writer 模式 append 超限返回 HTTP 409 冻结 JSON', async t => {
  const seed = archiveSeedState()
  const f = await startFixture({ video: false, archiveSeed: seed })
  t.after(() => f.stop())
  let preview = {}
  for (let attempt = 0; attempt < 30; attempt++) {
    preview = await (await fetch(f.base + '/api/storage/preview')).json()
    if (preview.rehearsal?.ok) break
    await new Promise(resolveWait => setTimeout(resolveWait, 100))
  }
  assert.equal(preview.rehearsal?.ok, true, JSON.stringify(preview).slice(0, 1000))
  const preparedResponse = await post(f.base, '/api/storage/prepare', { action: 'enable' }, { Origin: f.base })
  const preparedText = await preparedResponse.text()
  assert.equal(preparedResponse.status, 200, preparedText.slice(0, 500))
  const prepared = JSON.parse(preparedText)
  const confirmed = await post(f.base, '/api/storage/confirm', { token: prepared.token, confirmed: true }, { Origin: f.base })
  const confirmedText = await confirmed.text()
  assert.equal(confirmed.status, 200, confirmedText.slice(0, 500))
  const response = await post(f.base, '/api/today/feedback', { notePath: seed.notePath, action: 'open' })
  const text = await response.text()
  assert.equal(response.status, 409, text.slice(0, 500))
  const body = JSON.parse(text)
  assert.deepEqual(Object.keys(body).sort(), ['code', 'limitBytes', 'message', 'ok', 'phase', 'recordType', 'requiredBytes', 'retryable'])
  assert.equal(body.ok, false)
  assert.equal(body.code, 'archive-record-too-large')
  assert.equal(body.recordType, 'note')
  assert.equal(body.phase, 'append')
  assert.equal(body.limitBytes, 262144)
  assert.equal(Number.isInteger(body.requiredBytes), true)
  assert.ok(body.requiredBytes > 262144)
  assert.equal(body.retryable, false)
  assert.equal(body.message, '单条学习记录超过档案容量限制，本次变更未提交。')
})

const swiftClipboardAvailable = process.platform === 'darwin' && spawnSync('swiftc', ['--version'], { stdio: 'ignore', timeout: 5000 }).status === 0

test('W3.4：异步受理 202 回执为 queued，完整提交后终态仍为 committed', async t => {
  const f = await startFixture({ video: false, fakeBili: true, autoModel: true, blockExec: true })
  t.after(() => f.stop())
  const stream = await openEventStream(f.base + '/api/events')
  t.after(() => stream.close())
  await stream.waitFor(event => event.type === 'snapshot')
  const response = await post(f.base, '/api/queue/accept', { url: 'https://www.bilibili.com/video/BV1xx411c7mD' })
  assert.equal(response.status, 202)
  const accepted = await response.json()
  assert.deepEqual(Object.keys(accepted).sort(), ['accepted', 'ok', 'state', 'taskId'])
  assert.equal(accepted.ok, true)
  assert.equal(accepted.accepted, true)
  assert.equal(accepted.state, 'queued')
  assert.equal(typeof accepted.taskId, 'string')
  const terminal = await stream.waitFor(event => event.type === 'task' && event.data?.taskId === accepted.taskId && ['committed', 'failed', 'partial', 'recovery-required'].includes(event.data.state), 15000)
  assert.equal(terminal.data.state, 'committed')
  assert.equal(terminal.data.outcome, 'committed')
  assert.match(terminal.data.notePath, /W2\.7 测试视频\.md$/)
})

test('W3.4：异步受理终态映射已存在与待确认反馈', async t => {
  const seen = {
    'bvid:BV1xx411c7mD': { notePath: '视频笔记/笔记/示例/已有视频.md', title: '已有视频', at: Date.now(), isCourse: true },
    'bvid:BV1xx411c7mE': { isCourse: false, title: '曾判非知识', at: Date.now() },
  }
  const f = await startFixture({ seen })
  t.after(() => f.stop())
  const stream = await openEventStream(f.base + '/api/events')
  t.after(() => stream.close())
  await stream.waitFor(event => event.type === 'snapshot')
  const existingResponse = await post(f.base, '/api/queue/accept', { url: 'https://www.bilibili.com/video/BV1xx411c7mD' })
  assert.equal(existingResponse.status, 202)
  const existing = await existingResponse.json()
  assert.equal(existing.state, 'queued')
  const existingTerminal = await stream.waitFor(event => event.type === 'task' && event.data?.taskId === existing.taskId && event.data.state === 'unchanged')
  assert.equal(existingTerminal.data.outcome, 'unchanged')
  assert.match(existingTerminal.data.message, /已经有笔记/)
  const pendingResponse = await post(f.base, '/api/queue/accept', { url: 'https://www.bilibili.com/video/BV1xx411c7mE' })
  assert.equal(pendingResponse.status, 202)
  const pending = await pendingResponse.json()
  assert.equal(pending.state, 'queued')
  const pendingTerminal = await stream.waitFor(event => event.type === 'task' && event.data?.taskId === pending.taskId && event.data.state === 'unchanged')
  assert.equal(pendingTerminal.data.outcome, 'unchanged')
  assert.match(pendingTerminal.data.message, /确认仍要整理/)
  const detail = await (await fetch(f.base + '/api/tasks/' + pending.taskId)).json()
  assert.equal(detail.task.state, 'unchanged')
})

test('W3.4：异步受理对 YouTube Shorts 与普通抖音链接给出不支持终态', async t => {
  const f = await startFixture({ video: false })
  t.after(() => f.stop())
  const stream = await openEventStream(f.base + '/api/events')
  t.after(() => stream.close())
  await stream.waitFor(event => event.type === 'snapshot')
  const cases = [
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', /YouTube Shorts/],
    ['https://www.douyin.com/video/1234567890', /只处理抖音精选/],
  ]
  for (const [url, pattern] of cases) {
    const response = await post(f.base, '/api/queue/accept', { url })
    assert.equal(response.status, 202)
    const { taskId } = await response.json()
    const terminal = await stream.waitFor(event => event.type === 'task' && event.data?.taskId === taskId && ['failed', 'unchanged'].includes(event.data.state), 5000)
    assert.equal(terminal.data.state, 'failed')
    assert.equal(terminal.data.outcome, 'failed')
    assert.match(terminal.data.message, pattern)
  }
})

test('W3.4：ClipboardLinkCheck 本地判定与 ClipboardAcceptance 状态映射', { skip: !swiftClipboardAvailable }, async () => {
  const repoRoot = resolve(dirname(serverEntry), '..')
  const dir = await mkdtemp(join(tmpdir(), 'seen-clipboard-test-'))
  try {
    const fixture = join(dir, 'fixture.swift')
    const binary = join(dir, 'fixture')
    const swift = [
      'import Foundation',
      '@main struct Fixture {',
      '  static func checkText(_ raw: String) -> String {',
      '    switch ClipboardLinkCheck.check(raw) {',
      '    case .supported: return "S"',
      '    case .unsupported(let message): return "U|" + message',
      '    }',
      '  }',
      '  static func main() {',
      '    let links = [',
      '      "https://www.bilibili.com/video/BV1xx411c7mD",',
      '      "https://b23.tv/abc",',
      '      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",',
      '      "https://youtu.be/dQw4w9WgXcQ",',
      '      "www.bilibili.com/video/BV1xx411c7mD",',
      '      "https://www.douyin.com/jingxuan?modal_id=123",',
      '      "https://www.youtube.com/shorts/dQw4w9WgXcQ",',
      '      "https://www.douyin.com/video/1234567890",',
      '      "https://example.com/not-a-video",',
      '      "not a link"',
      '    ]',
      '    for link in links { print(checkText(link)) }',
      '    print("R1|" + ClipboardAcceptance.feedback(for: QueueAcceptResponse(statusCode: 202, taskId: "task-1", state: "queued", code: "", message: "")))',
      '    print("R2|" + ClipboardAcceptance.feedback(for: QueueAcceptResponse(statusCode: 409, taskId: nil, state: "", code: "duplicate", message: "该视频已经有笔记")))',
      '    print("R3|" + ClipboardAcceptance.feedback(for: QueueAcceptResponse(statusCode: 409, taskId: nil, state: "", code: "pending-confirmation", message: "")))',
      '    print("R4|" + ClipboardAcceptance.feedback(for: QueueAcceptResponse(statusCode: 400, taskId: nil, state: "", code: "unsupported-source", message: "无法识别视频来源")))',
      '    let task = ServiceTask(["taskId": "t", "state": "unchanged", "message": "该视频已经有笔记，不重复生成"])!',
      '    print("T1|" + (ClipboardAcceptance.feedback(for: task) ?? ""))',
      '    let pending = ServiceTask(["taskId": "t", "state": "unchanged", "message": "这个视频之前被判为非知识或已忽略；确认仍要整理请再操作一次"])!',
      '    print("T2|" + (ClipboardAcceptance.feedback(for: pending) ?? ""))',
      '    let failed = ServiceTask(["taskId": "t", "state": "failed", "message": "不处理 YouTube Shorts 短视频：请打开普通视频页面"])!',
      '    print("T3|" + (ClipboardAcceptance.feedback(for: failed) ?? ""))',
      '    let committed = ServiceTask(["taskId": "t", "state": "committed", "notePath": "视频笔记/笔记/示例/已有视频.md", "message": ""])!',
      '    print("T4|" + (ClipboardAcceptance.feedback(for: committed) ?? ""))',
      '  }',
      '}',
    ]
    await writeFile(fixture, swift.join('\n'))
    const compiled = spawnSync('swiftc', ['-parse-as-library', join(repoRoot, 'menubar/Sources/ServiceClient.swift'), fixture, '-o', binary], { encoding: 'utf8', timeout: 30000 })
    assert.equal(compiled.status, 0, compiled.stderr)
    const ran = spawnSync(binary, [], { encoding: 'utf8', timeout: 15000 })
    assert.equal(ran.status, 0, ran.stderr)
    const out = ran.stdout.trimEnd().split('\n')
    assert.equal(out.length, 18)
    for (let i = 0; i < 6; i++) assert.equal(out[i], 'S')
    assert.match(out[6], /^U\|.*不支持.*YouTube Shorts/)
    assert.match(out[7], /^U\|.*只支持抖音精选/)
    assert.match(out[8], /^U\|.*不支持/)
    assert.equal(out[9], 'U|一次只能收录一个链接')
    assert.equal(out[10], 'R1|已入队（queued）：任务 task-1')
    assert.match(out[11], /^R2\|已存在：/)
    assert.match(out[12], /^R3\|待确认：/)
    assert.match(out[13], /^R4\|不支持：/)
    assert.match(out[14], /^T1\|已存在：/)
    assert.match(out[15], /^T2\|待确认：/)
    for (const prefix of ['T3|不支持：', 'T4|已完成：']) assert.ok(out.some(line => line.startsWith(prefix)), prefix)
    const appSource = await readFile(join(repoRoot, 'menubar/Sources/AppDelegate.swift'), 'utf8')
    const panelSource = await readFile(join(repoRoot, 'menubar/Sources/PanelView.swift'), 'utf8')
    const serviceSource = await readFile(join(repoRoot, 'menubar/Sources/ServiceClient.swift'), 'utf8')
    const pasteboardReads = appSource.split('\n').filter(line => !line.trim().startsWith('//') && line.includes('NSPasteboard.general'))
    assert.equal(pasteboardReads.length, 1)
    assert.match(pasteboardReads[0], /string\(forType: \.string\)/)
    assert.equal(panelSource.split('\n').filter(line => !line.trim().startsWith('//') && line.includes('NSPasteboard')).length, 0)
    assert.match(panelSource, /收录剪贴板链接/)
    assert.match(serviceSource, /\/api\/queue\/accept/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('W3.3：/api/card-evidence 返回原片字幕证据，无效卡片与缺失参数走 409', async t => {
  const seed = archiveSeedState({
    timedTranscript: '[00:12] 一小时是多少度？\n[00:15] 地球每小时自转十五度。\n[01:30] 航海钟可以用来比较时间。',
  })
  const f = await startFixture({ video: false, archiveSeed: seed })
  t.after(() => f.stop())
  const card = seed.cards[0]
  const query = new URLSearchParams({ notePath: seed.notePath, cardId: card.cardId })
  const response = await fetch(f.base + '/api/card-evidence?' + query)
  const text = await response.text()
  assert.equal(response.status, 200, text.slice(0, 800))
  const body = JSON.parse(text)
  assert.deepEqual(Object.keys(body).sort(), ['cardId', 'evidence', 'notePath', 'ok', 'question', 'reason'])
  assert.equal(body.ok, true)
  assert.equal(body.notePath, seed.notePath)
  assert.equal(body.cardId, card.cardId)
  assert.equal(body.question, card.question)
  assert.equal(body.reason, null)
  assert.ok(Array.isArray(body.evidence) && body.evidence.length >= 1)
  assert.ok(body.evidence.length <= 3)
  for (const item of body.evidence) {
    assert.deepEqual(Object.keys(item).sort(), ['seconds', 'term', 'text', 'url'])
    assert.equal(typeof item.text, 'string')
    assert.ok(item.text.length > 0)
    assert.equal(Number.isInteger(item.seconds), true)
    assert.ok(item.seconds >= 0)
    assert.match(item.url, /^https:\/\/www\.youtube\.com\/watch\?v=Journey0000(?:&t=\d+s)?$/)
    assert.equal(typeof item.term, 'string')
  }
  assert.ok(body.evidence.some(item => /十五度/.test(item.text) && item.url.includes('t=')))
  const badCard = await fetch(f.base + '/api/card-evidence?' + new URLSearchParams({ notePath: seed.notePath, cardId: 'missing-card' }))
  assert.equal(badCard.status, 409)
  assert.deepEqual(await badCard.json(), { error: '卡片不存在或操作无效' })
  const badNote = await fetch(f.base + '/api/card-evidence?' + new URLSearchParams({ notePath: '视频笔记/笔记/示例/不存在.md', cardId: card.cardId }))
  assert.equal(badNote.status, 409)
  assert.deepEqual(await badNote.json(), { error: '卡片不存在或操作无效' })
  const missing = await fetch(f.base + '/api/card-evidence')
  assert.equal(missing.status, 409)
  assert.deepEqual(await missing.json(), { error: '卡片不存在或操作无效' })
  assert.equal(f.modelRequests.some(request => request.path.includes('/chat/completions')), false, '证据检索只读本机字幕，不调用模型')
})

test('W3.3：本轮临时复测支持加入、作答与清空，不修改正式卡片排期，错误走 409', async t => {
  const seed = archiveSeedState()
  const f = await startFixture({ video: false, archiveSeed: seed })
  t.after(() => f.stop())
  const [card, other] = seed.cards
  const reviews = async () => {
    const response = await fetch(f.base + '/api/reviews?scope=card')
    const text = await response.text()
    assert.equal(response.status, 200, text.slice(0, 500))
    return JSON.parse(text)
  }
  const before = await reviews()
  assert.ok(Array.isArray(before.cards) && before.cards.length >= 1)
  assert.deepEqual(before.retest, { ok: true, count: 0, total: 0, items: [] })
  const invalidRating = await post(f.base, '/api/retest/answer', { notePath: seed.notePath, cardId: card.cardId, rating: 'bogus' })
  assert.equal(invalidRating.status, 409)
  assert.deepEqual(await invalidRating.json(), { error: '评分无效' })
  const notQueued = await post(f.base, '/api/retest/answer', { notePath: seed.notePath, cardId: other.cardId, rating: 'hard' })
  assert.equal(notQueued.status, 409)
  assert.deepEqual(await notQueued.json(), { error: '该题不在本轮临时复测队列中' })
  const missingCard = await post(f.base, '/api/retest/add', { notePath: seed.notePath, cardId: 'missing-card' })
  assert.equal(missingCard.status, 409)
  assert.deepEqual(await missingCard.json(), { error: '卡片不存在或操作无效' })
  const target = { notePath: seed.notePath, cardId: card.cardId, contentRevision: card.contentRevision }
  const addedResponse = await post(f.base, '/api/retest/add', target)
  const addedText = await addedResponse.text()
  assert.equal(addedResponse.status, 200, addedText.slice(0, 500))
  const added = JSON.parse(addedText)
  assert.equal(added.ok, true)
  assert.equal(added.added, true)
  assert.equal(added.count, 1)
  assert.equal(added.items.length, 1)
  assert.equal(added.item.notePath, seed.notePath)
  assert.equal(added.item.cardId, card.cardId)
  assert.equal(added.item.question, card.question)
  assert.equal(added.item.answer, card.answer)
  assert.equal(added.item.contentRevision, card.contentRevision)
  assert.equal(added.item.rating, null)
  assert.equal(added.item.answeredAt, null)
  assert.equal(typeof added.item.addedAt, 'number')
  const duplicateResponse = await post(f.base, '/api/retest/add', target)
  assert.equal(duplicateResponse.status, 200)
  const duplicate = await duplicateResponse.json()
  assert.equal(duplicate.added, false)
  assert.equal(duplicate.count, 1)
  assert.equal(duplicate.items.length, 1)
  const answeredResponse = await post(f.base, '/api/retest/answer', { ...target, entryId: added.item.entryId, rating: 'hard' })
  const answeredText = await answeredResponse.text()
  assert.equal(answeredResponse.status, 200, answeredText.slice(0, 500))
  const answered = JSON.parse(answeredText)
  assert.equal(answered.ok, true)
  assert.equal(answered.count, 1)
  assert.equal(answered.item.rating, 'hard')
  assert.equal(typeof answered.item.answeredAt, 'number')
  const after = await reviews()
  assert.equal(after.retest.ok, true)
  assert.equal(after.retest.count, 1)
  assert.equal(after.retest.items[0].cardId, card.cardId)
  assert.equal(after.retest.items[0].rating, 'hard')
  assert.deepEqual(after.cards, before.cards, '临时复测不写入正式排期')
  const clearedResponse = await post(f.base, '/api/retest/clear', {})
  assert.equal(clearedResponse.status, 200)
  const cleared = await clearedResponse.json()
  assert.equal(cleared.ok, true)
  assert.equal(cleared.count, 0)
  assert.deepEqual(cleared.items, [])
  const empty = await reviews()
  assert.equal(empty.retest.count, 0)
  assert.deepEqual(empty.retest.items, [])
  assert.deepEqual(empty.cards, before.cards)
})

test('复测 HTTP 读取校验原卡，拒绝旧页面提交及缺版本请求，不暴露旧答案', async t => {
  const seed = archiveSeedState()
  const f = await startFixture({ video: false, archiveSeed: seed })
  t.after(() => f.stop())
  const [card, other] = seed.cards
  const call = (action, body) => post(f.base, '/api/retest/' + action, body)
  const read = async () => {
    const r = await fetch(f.base + '/api/retest')
    assert.equal(r.status, 200)
    return r.json()
  }
  const first = (await (await call('add', card)).json()).item
  assert.equal((await call('add', { notePath: seed.notePath, cardId: card.cardId })).status, 409)
  const keep = (await (await call('add', other)).json()).item
  const file = join(f.vault, seed.notePath)
  const original = await readFile(file, 'utf8')
  await writeFile(file, original.replace('十五度', '十五度\n> 新增解释'))
  const changed = (await read()).items
  assert.deepEqual(changed, [keep])
  const missing = await call('answer', { ...first, rating: 'easy' })
  assert.equal(missing.status, 409)
  assert.doesNotMatch(await missing.text(), /十五度/)
  const cards = await (await fetch(f.base + '/api/reviews?scope=card&all=1')).json()
  const fresh = cards.cards.find(x => x.cardId === card.cardId)
  assert.notEqual(fresh.contentRevision, card.contentRevision)
  const added = (await (await call('add', fresh)).json()).item
  assert.match(added.answer, /新增解释/)
  const outdated = await call('answer', { ...first, rating: 'hard' })
  assert.equal(outdated.status, 409)
  assert.equal((await outdated.json()).code, 'retest-stale')
  assert.equal((await read()).items[1].rating, null)
  assert.equal((await call('answer', { ...added, rating: 'hard' })).status, 200)
  assert.equal((await call('clear', { notePath: first.notePath })).status, 409)
  assert.equal((await read()).count, 2)
})

test('W3.3：已登记笔记与生成页的阅读器 wiki 链接可经 notes/open 打开', async t => {
  const f = await startFixture({ videoCount: 2 })
  t.after(() => f.stop())
  const firstRel = '视频笔记/笔记/示例/示例视频.md'
  const secondRel = '视频笔记/笔记/示例/示例视频1.md'
  const handwritten = [
    '手写区链接：',
    '- [[视频笔记/资料/概念/经度|经度]]',
    '- [[视频笔记/资料/主题/航海|航海]]',
    '- [[视频笔记/总览|总览]]',
    '- [[视频笔记/视频索引|视频索引]]',
    '- [[视频笔记/概念索引|概念索引]]',
    '- [[视频笔记/标签索引|标签索引]]',
    '- [[视频笔记/资料/回顾/2026-W50|本周回顾]]',
    '- [[视频笔记/资料/字幕/示例视频|字幕存档]]',
  ].join('\n')
  const first = renderVideoNoteV5({
    title: '示例视频', subject: '示例', summary: '第一版', contentQuality: 'full',
    relatedNotes: [{ title: '示例视频1', notePath: secondRel, reason: '同概念' }],
  }).replace('<!-- MANUAL:START -->', '<!-- MANUAL:START -->\n' + handwritten)
  assert.match(first, /\[\[视频笔记\/资料\/手册\/示例\|示例 学习手册\]\]/)
  assert.match(first, /\[\[视频笔记\/笔记\/示例\/示例视频1\|示例视频 ?1\]\]/)
  assert.match(first, /手写区链接/)
  await mkdir(dirname(join(f.vault, firstRel)), { recursive: true })
  await writeFile(join(f.vault, firstRel), first)
  await writeFile(join(f.vault, secondRel), renderVideoNoteV5({ title: '示例视频1', subject: '示例', summary: '第二版', contentQuality: 'full' }))
  const generated = [
    '视频笔记/总览.md', '视频笔记/视频索引.md', '视频笔记/概念索引.md', '视频笔记/标签索引.md',
    '视频笔记/资料/手册/示例.md', '视频笔记/资料/概念/经度.md', '视频笔记/资料/主题/航海.md',
    '视频笔记/资料/回顾/2026-W50.md', '视频笔记/资料/字幕/示例视频.md',
  ]
  for (const rel of generated) {
    await mkdir(dirname(join(f.vault, rel)), { recursive: true })
    await writeFile(join(f.vault, rel), '# ' + rel + '\n')
  }
  const targets = [
    ['无 .md 的相关笔记', '视频笔记/笔记/示例/示例视频1', secondRel],
    ['带片段的相关笔记', '视频笔记/笔记/示例/示例视频1#核心知识点', secondRel],
    ['无 .md 的学科手册', '视频笔记/资料/手册/示例', '视频笔记/资料/手册/示例.md'],
    ['带片段的学科手册', '视频笔记/资料/手册/示例#核心概念', '视频笔记/资料/手册/示例.md'],
    ['带 .md 和片段的学科手册', '视频笔记/资料/手册/示例.md#核心概念', '视频笔记/资料/手册/示例.md'],
    ['手写区概念链接', '视频笔记/资料/概念/经度', '视频笔记/资料/概念/经度.md'],
    ['手写区主题链接', '视频笔记/资料/主题/航海', '视频笔记/资料/主题/航海.md'],
    ['手写区总览链接', '视频笔记/总览', '视频笔记/总览.md'],
    ['手写区视频索引链接', '视频笔记/视频索引', '视频笔记/视频索引.md'],
    ['手写区概念索引链接', '视频笔记/概念索引', '视频笔记/概念索引.md'],
    ['手写区标签索引链接', '视频笔记/标签索引', '视频笔记/标签索引.md'],
    ['手写区回顾链接', '视频笔记/资料/回顾/2026-W50', '视频笔记/资料/回顾/2026-W50.md'],
    ['手写字幕存档链接', '视频笔记/资料/字幕/示例视频', '视频笔记/资料/字幕/示例视频.md'],
    ['标题片段指向当前笔记', '视频笔记/笔记/示例/示例视频#手写区', firstRel],
  ]
  for (const [label, target] of targets) {
    const response = await post(f.base, '/api/notes/open', { notePath: target })
    const text = await response.text()
    assert.equal(response.status, 200, label + ': ' + text)
    assert.deepEqual(JSON.parse(text), { ok: true })
  }
  const calls = (await readFile(join(f.root, 'open.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(calls.length, targets.length)
  targets.forEach(([, , expected], index) => {
    assert.deepEqual(calls[index], ['-b', 'md.obsidian', 'obsidian://open?path=' + encodeURIComponent(join(f.vault, expected))])
  })
})

test('W3.3：flat 布局的学科手册链接也可经 notes/open 打开', async t => {
  const f = await startFixture({ ui: { noteLayout: 'flat' } })
  t.after(() => f.stop())
  const note = renderVideoNoteV5({ title: '示例视频', subject: '示例', layout: 'flat', summary: '第一版', contentQuality: 'full' })
  assert.match(note, /\[\[视频笔记\/示例\/示例 学习手册\|示例 学习手册\]\]/)
  const manualRel = '视频笔记/示例/示例 学习手册.md'
  await mkdir(dirname(join(f.vault, manualRel)), { recursive: true })
  await writeFile(join(f.vault, manualRel), '# 示例 学习手册\n')
  const response = await post(f.base, '/api/notes/open', { notePath: '视频笔记/示例/示例 学习手册#核心概念' })
  const text = await response.text()
  assert.equal(response.status, 200, text)
  assert.deepEqual(JSON.parse(text), { ok: true })
  const calls = (await readFile(join(f.root, 'open.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(calls, [['-b', 'md.obsidian', 'obsidian://open?path=' + encodeURIComponent(join(f.vault, manualRel))]])
})

test('W3.3：notes/open 拒绝未登记、已移出、身份不符、穿越与符号链接逃逸', async t => {
  const f = await startFixture()
  t.after(() => f.stop())
  const registeredRel = '视频笔记/笔记/示例/示例视频.md'
  const registeredFile = join(f.vault, registeredRel)
  const valid = renderVideoNoteV5({ title: '示例视频', subject: '示例', summary: '第一版', contentQuality: 'full' })
  await mkdir(dirname(registeredFile), { recursive: true })
  await writeFile(registeredFile, valid)
  const conceptDir = join(f.vault, '视频笔记/资料/概念')
  await mkdir(conceptDir, { recursive: true })
  await writeFile(join(conceptDir, '经度.md'), '# 经度\n')
  await writeFile(join(f.vault, '外部.md'), '# 外部\n')
  await writeFile(join(f.vault, '视频笔记/私密.md'), '# 私密\n')
  await writeFile(join(f.vault, '视频笔记/笔记/示例/未登记.md'), '# 未登记\n')
  await writeFile(join(f.root, 'outside.md'), '# outside\n')
  await symlink('../../../外部.md', join(conceptDir, '逃逸.md'))
  await symlink('../../../../outside.md', join(conceptDir, '越界.md'))
  const rejected = [
    '另一篇.md',
    '视频笔记/笔记/示例/未登记.md',
    '视频笔记/笔记/示例/未登记',
    '视频笔记/私密.md',
    '视频笔记/资料/概念/逃逸.md',
    '视频笔记/资料/概念/逃逸',
    '视频笔记/资料/概念/越界.md',
    '视频笔记/资料/概念/../../../外部.md',
    join(f.vault, '视频笔记/资料/概念/经度.md'),
    'https://example.org/note.md',
    'obsidian://open?path=x',
  ]
  for (const notePath of rejected) {
    const response = await post(f.base, '/api/notes/open', { notePath })
    assert.equal(response.status, 409, notePath + ': ' + await response.text())
  }
  await writeFile(registeredFile, '普通私人笔记')
  const mismatch = await post(f.base, '/api/notes/open', { notePath: '视频笔记/笔记/示例/示例视频' })
  assert.equal(mismatch.status, 409)
  assert.match((await mismatch.json()).error, /身份不一致/)
  await writeFile(registeredFile, valid)
  const removed = await post(f.base, '/api/notes/remove', { notePath: registeredRel })
  const removedText = await removed.text()
  assert.equal(removed.status, 200, removedText.slice(0, 500))
  for (const notePath of ['视频笔记/笔记/示例/示例视频', registeredRel, '视频笔记/笔记/示例/示例视频#核心知识点']) {
    const response = await post(f.base, '/api/notes/open', { notePath })
    assert.equal(response.status, 409, notePath + ': ' + await response.text())
  }
  let calls = []
  try { calls = (await readFile(join(f.root, 'open.jsonl'), 'utf8')).trim().split('\n').filter(Boolean) } catch {}
  assert.deepEqual(calls, [])
})
