import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { groundSummary } from '../lib/grounding.js'
import { readCards } from '../lib/note-versions.js'
import { renderVideoNoteV5 } from '../lib/render.js'
import { renderTranscriptNote } from '../lib/transcript-note.js'
import { defaultState } from '../lib/state.js'
import { buildBaseline, readRecords } from '../lib/learning-archive.js'
import { clearCookieCache } from '../lib/session.js'
import { createLlmClient } from '../../server/llm.js'

const ROOT = '视频笔记'
const MANUAL_CANARY = 'W4-MANUAL-CANARY-3b81'
const REFLECTION_CANARY = 'W4-REFLECTION-CANARY-9c4d'
const REPAIR_TRANSCRIPT = '甲组有效率为10%，乙组有效率为20%。该指标上升15%。研究显示这一比例是百分之十五。'
const REPAIR_ROW = {
  title: '航海钟', subject: '地理', source: 'youtube', videoId: 'ExampleTest',
  notePath: '视频笔记/航海钟.md', transcriptPath: '视频笔记/资料/字幕/航海钟.md',
  contentQuality: 'full', quality: 5, summary: '甲组有效率为10%，乙组有效率为20%。',
}
const GOOD_CARDS = [
  { question: '甲组有效率是多少？', answer: '甲组有效率为10%。' },
  { question: '研究显示这一比例是多少？', answer: '这一比例是15%。' },
]
const BAD_CARDS = [
  { question: '乙组有效率是多少？', answer: '乙组有效率为10%。' },
  { question: '该指标变化方向是什么？', answer: '该指标下降15%。' },
  { question: '研究里这一比例是多少？', answer: '这一比例是1.5%。' },
]
const RAW_REPAIR = {
  summary: REPAIR_ROW.summary,
  keyPoints: [{ title: '分组结果', points: ['甲组有效率为10%。'] }],
  reviewCards: [...GOOD_CARDS, ...BAD_CARDS],
  template: { steps: ['先校准甲组有效率为10%。', '再声称乙组有效率为10%。'] },
}

function onlyCard(result, expectedAnswer) {
  assert.equal(result.summary.reviewCards.length, 1)
  assert.match(result.summary.reviewCards[0].answer, new RegExp(expectedAnswer))
  assert.ok(result.dropped.claims.includes('card'))
}

test('reviewCards 反例：错数、方向相反、组别错配与校对改数都被接地过滤', () => {
  const number = groundSummary({
    reviewCards: [
      { question: '研究显示这一比例是多少？', answer: '这一比例是15%。' },
      { question: '研究里这一比例是多少？', answer: '这一比例是1.5%。' },
    ],
  }, { transcript: '研究显示这一比例是百分之十五。' })
  onlyCard(number, '15%')
  assert.equal(number.summary.reviewCards[0].answer.includes('1.5%'), false)

  const direction = groundSummary({
    reviewCards: [
      { question: '该指标如何变化？', answer: '该指标上升15%。' },
      { question: '该指标变化方向是什么？', answer: '该指标下降15%。' },
    ],
  }, { transcript: '该指标上升15%。' })
  onlyCard(direction, '上升15%')
  assert.equal(direction.summary.reviewCards[0].answer.includes('下降'), false)

  const group = groundSummary({
    reviewCards: [
      { question: '甲组有效率是多少？', answer: '甲组有效率为10%。' },
      { question: '乙组有效率是多少？', answer: '乙组有效率为10%。' },
    ],
  }, { transcript: '甲组有效率为10%，乙组有效率为20%。' })
  onlyCard(group, '甲组有效率为10%')
  assert.equal(group.summary.reviewCards[0].answer.includes('乙组'), false)

  const proofread = { corrections: [{ before: '1.5%', after: '15%', kind: 'term', confidence: 'high', sourceStart: 4, sourceEnd: 8, applied: true, rejectionReason: null }] }
  const changed = groundSummary({
    reviewCards: [
      { question: '采用率是多少？', answer: '采用率是1.5%。' },
      { question: '采用率到底是多少？', answer: '采用率是15%。' },
    ],
  }, { transcript: '采用率是1.5%。', proofread })
  onlyCard(changed, '1\\.5%')
  assert.equal(changed.summary.reviewCards[0].answer.includes('15%'), false)
})

function manualBlock() {
  return ['<!-- MANUAL:START -->', '## 20 我的读书记录', '> ' + MANUAL_CANARY, '<!-- MANUAL:END -->'].join('\n')
}

async function makeRepairFixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'seen-w4-grounding-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const vaultPath = join(home, 'vault')
  const stateDir = join(home, 'state')
  await mkdir(join(vaultPath, '视频笔记', '资料', '字幕'), { recursive: true })
  await mkdir(stateDir, { recursive: true })
  const state = defaultState()
  state.subjects.地理 = { videos: [REPAIR_ROW] }
  await writeFile(join(stateDir, 'state.json'), JSON.stringify(state))
  const file = join(vaultPath, REPAIR_ROW.notePath)
  const original = renderVideoNoteV5({ ...REPAIR_ROW, noteRoot: ROOT })
    .replace(/<!-- MANUAL:START -->[\s\S]*?<!-- MANUAL:END -->/, () => manualBlock())
  await writeFile(file, original)
  await writeFile(
    join(vaultPath, REPAIR_ROW.transcriptPath),
    renderTranscriptNote({ ...REPAIR_ROW, noteRoot: ROOT, transcript: REPAIR_TRANSCRIPT.repeat(12) })
  )
  return { home, vaultPath, stateDir, file, original }
}

function fakeModelCtx(raw, requests) {
  return {
    effect: (fn) => fn(),
    tools: { register: () => () => {} },
    llm: {
      stream: async function* (request) {
        requests.push(JSON.stringify(request));
        yield { type: 'text-delta', text: JSON.stringify(raw) };
      },
    },
  }
}

test('补卡端到端过滤坏卡、保留手写与个人回顾，模板坏项也被接地拦截', async (t) => {
  const { vaultPath, stateDir, file } = await makeRepairFixture(t)
  const requests = []
  const ctx = fakeModelCtx(RAW_REPAIR, requests)
  const engine = apply(ctx, {
    vaultPath, stateDir, autoStart: false, exposeController: true, provider: 'fake', model: 'fake',
    enableMnemon: false, openInObsidian: false,
  })
  await engine.ready
  const added = await engine.study.write('reflection', { notePath: REPAIR_ROW.notePath, text: REFLECTION_CANARY + ' 只有我可见的个人回顾' })
  assert.equal(added.ok, true)
  const result = await engine.study.write('repair', { notePath: REPAIR_ROW.notePath, part: 'cards', apply: true })
  assert.equal(result.ok, true)
  const updated = await readFile(file, 'utf8')
  const cards = readCards(updated, REPAIR_ROW)
  assert.equal(cards.length, GOOD_CARDS.length)
  assert.ok(cards.some((card) => card.question.includes('甲组有效率') && card.answer.includes('10%')))
  assert.ok(cards.some((card) => card.question.includes('研究显示') && card.answer.includes('15%')))
  for (const card of cards) {
    assert.equal(card.answer.includes('下降'), false)
    assert.equal(card.answer.includes('1.5%'), false)
    assert.equal(card.answer.includes('乙组'), false)
  }
  assert.ok(updated.includes(MANUAL_CANARY))
  assert.ok(updated.includes(REFLECTION_CANARY))
  assert.ok(requests.length > 0)
  const leaked = requests.filter((request) => request.includes(MANUAL_CANARY) || request.includes(REFLECTION_CANARY))
  assert.equal(leaked.length, 0)

  const grounded = groundSummary(RAW_REPAIR, { transcript: REPAIR_TRANSCRIPT })
  assert.ok(grounded.dropped.claims.includes('template'))
  assert.equal(JSON.stringify(grounded.summary.template).includes('再声称乙组有效率为10%'), false)
  const rendered = renderVideoNoteV5({
    ...REPAIR_ROW, noteRoot: ROOT, contentType: 'tutorial', contentQuality: 'full', ...grounded.summary,
  })
  assert.ok(rendered.includes('先校准甲组有效率'))
  assert.equal(rendered.includes('再声称乙组'), false)
})

test('学习档案只导出白名单字段：禁止字段、手写区与个人回顾零进入', async () => {
  const forbidden = {
    apiKey: 'W4-FORBIDDEN-api-key-01', cookieHeader: 'W4-FORBIDDEN-cookie-02', modelBaseURL: 'W4-FORBIDDEN-modelurl-03',
    authorization: 'W4-FORBIDDEN-auth-04', absolutePath: 'W4-FORBIDDEN-abspath-05', foregroundSample: 'W4-FORBIDDEN-foreground-06',
    failureRetry: 'W4-FORBIDDEN-retry-07', tempDownloadPath: 'W4-FORBIDDEN-temp-08', logText: 'W4-FORBIDDEN-log-09',
    instanceLock: 'W4-FORBIDDEN-lock-10', pendingTask: 'W4-FORBIDDEN-pending-11', watchTitle: 'W4-FORBIDDEN-watch-12',
  }
  const subtitleCanary = 'W4-SUBTITLE-CANARY-77f1'
  const row = {
    title: '经度', subject: '地理', source: 'youtube', videoId: 'Journey0000',
    url: 'https://www.youtube.com/watch?v=Journey0000', createdAt: 1700000000000, quality: 5,
    notePath: '视频笔记/笔记/地理/经度.md', transcriptPath: '视频笔记/资料/字幕/经度.md',
    contentQuality: 'full', summary: '从地方时推算经度。',
    ...forbidden,
  }
  const state = defaultState()
  state.subjects = { 地理: { videos: [row], ...forbidden } }
  state.learning = {}
  state.lastForeground = forbidden.foregroundSample
  state.failures = { retry: { message: forbidden.failureRetry, apiKey: forbidden.apiKey } }
  state.pendingVideos = { pending: { title: forbidden.watchTitle, task: forbidden.pendingTask } }
  state.pendingCandidates = { candidate: { summary: forbidden.pendingTask } }
  state.pendingReviews = { review: { note: forbidden.watchTitle } }
  state.logs = forbidden.logText
  state.instanceLock = forbidden.instanceLock
  state.pendingTask = forbidden.pendingTask
  state.seen = { 'youtube:Journey0000': { title: forbidden.watchTitle, watchedAt: 1700000000000, ignored: false } }
  const note = renderVideoNoteV5({
    ...row, noteRoot: ROOT, reviewCards: [{ question: '一小时是多少度？', answer: '十五度' }],
  }).replace('<!-- MANUAL:START -->', '<!-- MANUAL:START -->\n' + MANUAL_CANARY + '\n' + REFLECTION_CANARY)
  const transcript = renderTranscriptNote({ ...row, noteRoot: ROOT, transcript: subtitleCanary })
  const documents = new Map([[row.notePath, note], [row.transcriptPath, transcript]])
  const parts = buildBaseline({ state, documents, noteRoot: ROOT })
  const encoded = [...parts.values()].join('\n')
  const restored = readRecords(parts, ROOT)
  const serialized = JSON.stringify(restored.entries)
  assert.ok(restored.entries.length > 0)
  assert.ok(serialized.includes('地理'))
  for (const value of [...Object.values(forbidden), subtitleCanary, MANUAL_CANARY, REFLECTION_CANARY]) {
    assert.equal(encoded.includes(value), false)
    assert.equal(serialized.includes(value), false)
  }
})

test('真实 apply 的 poll.log 不写 Cookie 与 API Key canary', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'seen-w4-log-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const vaultPath = join(home, 'vault')
  const stateDir = join(home, 'state')
  await mkdir(vaultPath, { recursive: true })
  await mkdir(stateDir, { recursive: true })
  const cookieCanary = 'W4-COOKIE-CANARY-5a6e'
  const apiKeyCanary = 'W4-APIKEY-CANARY-8d3f'
  const ytdlp = join(home, 'fake-ytdlp')
  const script = [
    '#!/usr/bin/env node',
    "const fs = require('node:fs')",
    'const args = process.argv.slice(2)',
    "const i = args.indexOf('--cookies')",
    'if (i >= 0 && args[i + 1]) {',
    '  const tab = String.fromCharCode(9)',
    "  const line = ['.bilibili.com', 'TRUE', '/', 'TRUE', '2147483647', 'SESSDATA', " + JSON.stringify(cookieCanary) + "].join(tab) + String.fromCharCode(10)",
    '  fs.writeFileSync(args[i + 1], line)',
    '}',
  ].join(String.fromCharCode(10))
  await writeFile(ytdlp, script, { mode: 0o755 })
  await chmod(ytdlp, 0o755)
  const requests = []
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      requests.push({ authorization: req.headers.authorization || '', body })
      const content = JSON.stringify({ isCourse: false, subject: '其他', title: 'W4 日志零泄漏', keywords: [], confidence: 0.99, reason: 'fixture' })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content } }] }))
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.() }))
  const port = server.address().port
  const llm = createLlmClient({ baseURL: 'http://127.0.0.1:' + port + '/v1', apiKey: apiKeyCanary, model: 'fixture', provider: 'custom' })
  const ctx = { effect: (fn) => fn(), tools: { register: () => () => {} }, llm }
  clearCookieCache()
  t.after(() => clearCookieCache())
  const engine = apply(ctx, {
    vaultPath, stateDir, autoStart: false, exposeController: true, provider: 'custom', model: 'fixture',
    fetchContent: false, fetchTranscript: false, useBrowserCookies: true, cookieBrowser: 'w4-fixture',
    ytdlpBin: ytdlp, enableMnemon: false, openInObsidian: false,
  })
  await engine.ready
  const result = await engine.scan({ url: 'https://www.bilibili.com/video/BV1xx411c7mD', title: 'W4 日志零泄漏' })
  assert.equal(result.ok, true)
  assert.ok(requests.length > 0)
  assert.equal(requests[0].authorization, 'Bearer ' + apiKeyCanary)
  const log = await readFile(join(stateDir, 'poll.log'), 'utf8')
  assert.match(log, /bili cookie=ok/)
  assert.equal(log.includes(cookieCanary), false)
  assert.equal(log.includes(apiKeyCanary), false)
})