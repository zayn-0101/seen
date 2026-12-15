import test from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderVideoNoteV5 } from '../lib/render.js'
import { defaultState } from '../lib/state.js'
import { managedText } from '../lib/note-sections.js'

const serverEntry = resolve(dirname(fileURLToPath(import.meta.url)), '../../server/index.js')
const ROOT = '视频笔记'
const SUBJECT = '学习'
const CURRENT_PATH = ROOT + '/笔记/' + SUBJECT + '/知识管理0.md'
const CURRENT_SUMMARY = '共同概念是知识管理。[01:05](https://www.bilibili.com/video/BVcur?t=65) 间隔重复能提升记忆。补充说明来自新版本。旧说法认为每天复习最佳。案例：使用卡片盒记录问题。'
const PREVIOUS_SUMMARY = '共同概念是知识管理。[02:00](https://www.bilibili.com/video/BVprev?t=120) 间隔重复能提升记忆。旧笔记有基础说明。新说法认为按周复习最佳。例证：使用卡片盒整理资料。'
const SUCCESS_MESSAGE = '模型返回的知识对照格式无效'
const MODEL_FAILED_MESSAGE = '模型暂时无法生成知识对照'

function buildRows(count = 6) {
  return Array.from({ length: count }, (_, i) => {
    const title = '知识管理' + i
    const videoId = 'KDVID' + String(i).padStart(5, '0')
    return {
      title,
      subject: SUBJECT,
      source: 'youtube',
      videoId,
      url: 'https://www.youtube.com/watch?v=' + videoId,
      notePath: ROOT + '/笔记/' + SUBJECT + '/' + title + '.md',
      transcriptPath: ROOT + '/资料/字幕/' + title + '.md',
      contentQuality: 'full',
      quality: 5,
      createdAt: 1760000000000 - i * 1000,
      summary: i === 0 ? CURRENT_SUMMARY : PREVIOUS_SUMMARY,
      concepts: ['知识管理'],
      keywords: ['复习方法'],
    }
  })
}

function renderFixtureNote(row) {
  return renderVideoNoteV5({
    ...row,
    noteRoot: ROOT,
    concepts: [{ name: '知识管理', brief: '整理知识的学科', aliases: [] }],
    keyPoints: [],
    terms: [],
  })
}

function successCandidates() {
  return [
    { relation: 'common', currentEvidence: '间隔重复能提升记忆', previousEvidence: '间隔重复能提升记忆', explanation: '两边都强调间隔重复的价值。', conditions: '仅在学习方法部分。' },
    { relation: 'addition', currentEvidence: '补充说明来自新版本', previousEvidence: '旧笔记有基础说明', explanation: '当前笔记多出补充说明。' },
    { relation: 'disagreement', currentEvidence: '旧说法认为每天复习最佳', previousEvidence: '新说法认为按周复习最佳', explanation: '两篇笔记对复习周期看法不同。' },
    { relation: 'example', currentEvidence: '案例：使用卡片盒记录问题', previousEvidence: '例证：使用卡片盒整理资料', explanation: '两边都举了卡片盒的例子。' },
  ]
}

function successReply() {
  return JSON.stringify({ items: successCandidates() })
}

async function startKdFixture({ locked = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'seen-kd-http-'))
  const vault = join(root, 'vault')
  const stateDir = join(root, 'state')
  await mkdir(vault, { recursive: true })
  await mkdir(stateDir, { recursive: true })

  const rows = buildRows(6)
  const state = defaultState()
  state.subjects[SUBJECT] = { videos: rows }
  await writeFile(join(stateDir, 'state.json'), JSON.stringify(state))
  for (const row of rows) {
    const file = join(vault, row.notePath)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, renderFixtureNote(row))
  }
  if (locked) await writeFile(join(stateDir, 'instance.lock'), String(process.pid))

  const control = { mode: 'text', text: successReply(), chatCalls: 0 }
  const modelServer = createServer(async (req, res) => {
    if (String(req.url).endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'kd-http-model' }] }))
      return
    }
    for await (const _chunk of req) { /* drain request body */ }
    control.chatCalls += 1
    if (control.mode === 'error') {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'fixture model failure' } }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content: control.text } }] }))
  })
  modelServer.listen(0, '127.0.0.1')
  await once(modelServer, 'listening')
  const modelBase = 'http://127.0.0.1:' + modelServer.address().port
  await writeFile(join(stateDir, 'llm.json'), JSON.stringify({
    provider: 'fixture', baseURL: modelBase + '/v1', model: 'kd-http-model', apiKey: 'fixture-key-not-secret',
  }))

  const preloadPath = join(root, 'isolate.cjs')
  const preload = [
    "const os = require('node:os')",
    'os.homedir = () => process.env.SEEN_TEST_ROOT',
    "const cp = require('node:child_process')",
    'const originalExecFile = cp.execFile',
    'cp.execFile = (bin, args, options, done) => {',
    "  if (bin === 'open') {",
    "    require('node:fs').appendFileSync(process.env.SEEN_TEST_ROOT + '/open.jsonl', JSON.stringify(args) + '\\n')",
    "    return done(null, '', '')",
    '  }',
    '  return originalExecFile(bin, args, options, done)',
    '}',
    "const http = require('node:http')",
    'const originalCreateServer = http.createServer',
    'http.createServer = function (...args) {',
    '  const server = originalCreateServer.apply(this, args)',
    "  server.once('listening', () => process.send?.({ port: server.address().port }))",
    '  return server',
    '}',
    "require('node:module').syncBuiltinESMExports()",
  ].join('\n')
  await writeFile(preloadPath, preload)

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
    root, vault, stateDir, base, control, child,
    async stop() {
      try {
        if (child.exitCode === null) {
          child.kill('SIGTERM')
          await once(child, 'exit')
        }
      } finally {
        await new Promise(resolveClose => modelServer.close(resolveClose))
        await rm(root, { recursive: true, force: true })
      }
    },
  }
}

async function postJson(base, path, body) {
  const response = await fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const text = await response.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { /* leave null for diagnostic */ }
  return { status: response.status, data, text }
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

async function openLines(fx) {
  try {
    return (await readFile(join(fx.root, 'open.jsonl'), 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  } catch { return [] }
}

async function exploreContext(fx) {
  const response = await fetch(fx.base + '/api/explore?' + new URLSearchParams({ notePath: CURRENT_PATH }))
  const data = await response.json()
  assert.equal(response.status, 200)
  assert.equal(data.links.length, 4)
  return { previousPath: data.links[0].notePath, links: data.links.map(item => item.notePath) }
}

test('POST /api/knowledge-diff HTTP 成功透传完整形状并写独立报告，notes/open 可打开该报告', async t => {
  const fx = await startKdFixture()
  t.after(() => fx.stop())
  const { previousPath } = await exploreContext(fx)
  const response = await postJson(fx.base, '/api/knowledge-diff', { notePath: CURRENT_PATH, previousNotePath: previousPath })
  assert.equal(response.status, 200, response.text)
  const data = response.data
  assert.equal(data.ok, true)
  assert.equal(data.generated, true)
  assert.equal(data.reused, false)
  assert.equal(data.dropped, 0)
  assert.match(data.reportPath, /^视频笔记\/资料\/对照\/knowledge-diff-[0-9a-f]{16}\.md$/)
  assert.deepEqual(data.items.map(item => item.relation), ['common', 'addition', 'disagreement', 'example'])
  assert.equal(data.items.length, 4)
  assert.equal(data.items[0].explanation, '两边都强调间隔重复的价值。')
  assert.equal(data.items[0].conditions, '仅在学习方法部分。')
  assert.equal(data.items[0].current.evidence, '间隔重复能提升记忆')
  assert.equal(data.items[0].previous.evidence, '间隔重复能提升记忆')
  assert.equal(data.items[0].current.seconds, 65)
  assert.equal(data.items[0].previous.seconds, 120)
  assert.equal(typeof data.items[0].current.noteId, 'string')
  assert.equal(typeof data.items[0].previous.noteId, 'string')

  const reportText = await readFile(join(fx.vault, data.reportPath), 'utf8')
  assert.match(reportText, /知识对照/)
  assert.ok(reportText.includes('模型归纳，非事实核验。'))

  const again = await postJson(fx.base, '/api/knowledge-diff', { notePath: CURRENT_PATH, previousNotePath: previousPath })
  assert.equal(again.status, 200, again.text)
  assert.equal(again.data.reused, true)
  assert.equal(again.data.reportPath, data.reportPath)

  const open = await postJson(fx.base, '/api/notes/open', { notePath: data.reportPath })
  assert.equal(open.status, 200, open.text)
  assert.deepEqual(open.data, { ok: true })
  const lines = await openLines(fx)
  assert.equal(lines.length, 1)
  assert.deepEqual(lines[0], ['-b', 'md.obsidian', 'obsidian://open?path=' + encodeURIComponent(join(fx.vault, data.reportPath))])
})

test('POST /api/knowledge-diff HTTP 完整错误矩阵与输入守卫', async t => {
  const fx = await startKdFixture()
  t.after(() => fx.stop())
  const { previousPath, links } = await exploreContext(fx)
  const allPaths = buildRows().map(row => row.notePath)
  const outsider = allPaths.find(path => path !== CURRENT_PATH && !links.includes(path))
  assert.ok(outsider)

  let result = await postJson(fx.base, '/api/knowledge-diff', {})
  assertFour(result, 400, 'invalid-input', '请选择要对照的两篇笔记')
  result = await postJson(fx.base, '/api/knowledge-diff', [])
  assertFour(result, 400, 'invalid-input', '请选择要对照的两篇笔记')
  result = await postJson(fx.base, '/api/knowledge-diff', { notePath: '   ', previousNotePath: CURRENT_PATH })
  assertFour(result, 400, 'invalid-input', '请选择要对照的两篇笔记')

  result = await postJson(fx.base, '/api/knowledge-diff', { notePath: CURRENT_PATH, previousNotePath: CURRENT_PATH })
  assertFour(result, 409, 'same-note', '请选择另一篇相关笔记')
  result = await postJson(fx.base, '/api/knowledge-diff', { notePath: CURRENT_PATH + '.missing.md', previousNotePath: CURRENT_PATH })
  assertFour(result, 409, 'note-not-found', '没有找到这篇笔记')
  result = await postJson(fx.base, '/api/knowledge-diff', { notePath: CURRENT_PATH, previousNotePath: CURRENT_PATH + '.missing.md' })
  assertFour(result, 409, 'previous-note-not-found', '没有找到要对照的旧笔记')
  result = await postJson(fx.base, '/api/knowledge-diff', { notePath: CURRENT_PATH, previousNotePath: outsider })
  assertFour(result, 409, 'not-related', '这篇笔记不在相关笔记候选中')
  assert.equal(fx.control.chatCalls, 0)

  fx.control.text = 'not a json object'
  result = await postJson(fx.base, '/api/knowledge-diff', { notePath: CURRENT_PATH, previousNotePath: previousPath })
  assertFour(result, 409, 'knowledge-diff-invalid-json', SUCCESS_MESSAGE)

  fx.control.mode = 'error'
  result = await postJson(fx.base, '/api/knowledge-diff', { notePath: CURRENT_PATH, previousNotePath: previousPath })
  assertFour(result, 502, 'knowledge-diff-model-failed', MODEL_FAILED_MESSAGE)
  fx.control.mode = 'text'
  fx.control.text = successReply()

  result = await postJson(fx.base, '/api/knowledge-diff', { notePath: CURRENT_PATH, previousNotePath: previousPath })
  assert.equal(result.status, 200, result.text)
  const reportPath = result.data.reportPath
  const reportFile = join(fx.vault, reportPath)
  const originalReport = await readFile(reportFile, 'utf8')
  await writeFile(reportFile, originalReport + '\n篡改')
  result = await postJson(fx.base, '/api/knowledge-diff', { notePath: CURRENT_PATH, previousNotePath: previousPath })
  assertFour(result, 409, 'knowledge-diff-report-conflict', '同位置已有内容不一致的知识对照报告')

  await rm(reportFile, { force: true })
  await mkdir(reportFile, { recursive: true })
  result = await postJson(fx.base, '/api/knowledge-diff', { notePath: CURRENT_PATH, previousNotePath: previousPath })
  assertFour(result, 500, 'knowledge-diff-write-failed', '知识对照报告写入失败')
  await rm(reportFile, { recursive: true, force: true })

  const currentFile = join(fx.vault, CURRENT_PATH)
  const previousFile = join(fx.vault, previousPath)
  const originalCurrent = await readFile(currentFile, 'utf8')
  const originalPrevious = await readFile(previousFile, 'utf8')
  const baseLength = managedText(originalCurrent).length + managedText(originalPrevious).length
  const marker = '> [!abstract] 摘要'
  const at = originalCurrent.indexOf(marker)
  assert.ok(at > 0)
  const tooLarge = originalCurrent.slice(0, at) + 'A'.repeat(60001 - baseLength) + originalCurrent.slice(at)
  assert.equal(managedText(tooLarge).length + managedText(originalPrevious).length, 60001)
  await writeFile(currentFile, tooLarge)
  result = await postJson(fx.base, '/api/knowledge-diff', { notePath: CURRENT_PATH, previousNotePath: previousPath })
  assertFour(result, 409, 'input-too-large', '两篇笔记的自动整理正文过长，请选择较短的旧笔记')
  await writeFile(currentFile, originalCurrent)

  await rm(currentFile)
  result = await postJson(fx.base, '/api/knowledge-diff', { notePath: CURRENT_PATH, previousNotePath: previousPath })
  assertFour(result, 409, 'vault-blocked')
  assert.equal(result.data.blocked, true)
  await writeFile(currentFile, originalCurrent)
})

test('POST /api/knowledge-diff 只读时先于通用只读闸返回完整四字段', async t => {
  const fx = await startKdFixture({ locked: true })
  t.after(() => fx.stop())
  const result = await postJson(fx.base, '/api/knowledge-diff', {})
  assertFour(result, 409, 'read-only')
  assert.match(result.data.message, /当前为只读模式$/)
  assert.equal(Object.hasOwn(result.data, 'error'), true)
  assert.equal(result.data.error, result.data.message)
  assert.equal(result.data.ok, false)
})

test('/api/notes/open 仅允许合法 Knowledge Diff 报告白名单', async t => {
  const fx = await startKdFixture()
  t.after(() => fx.stop())
  const dir = ROOT + '/资料/对照'
  const dirAbs = join(fx.vault, dir)
  await mkdir(dirAbs, { recursive: true })
  const valid = dir + '/knowledge-diff-0123456789abcdef.md'
  const report = ['---', 'type: knowledge-diff', '---', '', '正文'].join('\n')
  await writeFile(join(fx.vault, valid), report)
  await writeFile(join(dirAbs, 'knowledge-diff-abcdef0123456789.md'), ['---', 'type: note', '---', '', '错类型'].join('\n'))
  await writeFile(join(dirAbs, 'knowledge-diff-0000000000000000.md'), '没有 frontmatter\n')
  await writeFile(join(dirAbs, '其他.md'), report)
  await writeFile(join(dirAbs, 'knowledge-diff-0123456789ABCEDF.md'), report)
  await writeFile(join(dirAbs, 'knowledge-diff-1234.md'), report)

  const open = await postJson(fx.base, '/api/notes/open', { notePath: valid })
  assert.equal(open.status, 200, open.text)
  const lines = await openLines(fx)
  assert.equal(lines.length, 1)
  assert.deepEqual(lines[0], ['-b', 'md.obsidian', 'obsidian://open?path=' + encodeURIComponent(join(fx.vault, valid))])

  for (const rejected of [
    dir + '/knowledge-diff-0000000000000000.md',
    dir + '/knowledge-diff-abcdef0123456789.md',
    dir + '/其他.md',
    dir + '/knowledge-diff-0123456789ABCEDF.md',
    dir + '/knowledge-diff-1234.md',
    ROOT + '/资料/对照/../对照/knowledge-diff-0123456789abcdef.md',
    ROOT + '/资料/对照/../../外部.md',
    join(fx.vault, valid),
    'https://example.org/knowledge-diff-0123456789abcdef.md',
  ]) {
    const denied = await postJson(fx.base, '/api/notes/open', { notePath: rejected })
    assert.equal(denied.status, 409, rejected + ' :: ' + denied.text)
    assert.equal(typeof denied.data.error, 'string')
  }
  assert.equal((await openLines(fx)).length, 1)
})
