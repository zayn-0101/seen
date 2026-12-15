import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { mkdtempSync, readFileSync, rmSync, existsSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { apply } from '../lib/index.js'
import { renderVideoNoteV5 } from '../lib/render.js'
import { renderTranscriptNote } from '../lib/transcript-note.js'
import { grade, feedback } from '../lib/learning.js'
import { noteKey, readCards } from '../lib/note-versions.js'
import { buildBaseline, restoreBaseline } from '../lib/learning-archive.js'
import { previewStorage } from '../lib/storage-preview.js'
import { buildHistoryFromState, rebuildKnowledgePages } from '../lib/rebuild.js'
import { updateNoteReview, writeWeeklyReview } from '../lib/obsidian.js'
import { serializeSeenMeta, parseSeenMeta, readSeenMeta, patchSeenMeta } from '../lib/note-meta.js'
import { parseClock, formatClock } from '../lib/timestamps.js'
import { compareCardParsers } from '../lib/card-parser.js'
import { checkIndexLinks } from '../lib/note-check.js'
import { buildIndexMarkdown } from '../lib/index-note.js'

const noteRoot = '我的笔记'
const notePath = noteRoot + '/笔记/地理/经度.md'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'seen-w13-'))
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  await mkdir(join(vaultPath, noteRoot, '笔记/地理'), { recursive: true })
  await mkdir(stateDir)
  const options = { vaultPath, noteRoot, stateDir, exposeController: true, autoStart: false, enableMnemon: false }
  const boot = async (opts = {}) => {
    const api = apply({
      effect(fn) { const dispose = fn(); if (dispose) t.after(dispose) },
      tools: { register: () => () => {} },
      llm: { listProviders: () => [] },
    }, { ...options, ...opts })
    await api.ready
    return api
  }
  return { ...options, root, boot }
}

async function installFiles(f, files) {
  for (const [path, text] of files) {
    const target = join(f.vaultPath, path)
    await mkdir(join(target, '..'), { recursive: true })
    await writeFile(target, text)
  }
}

function sample() {
  const date = Date.parse('2025-12-31T11:00:00+08:00')
  const later = date + 86400000 * 2
  const row = {
    subject: '地理', notePath, title: '经度', source: 'youtube', videoId: 'Journey0000',
    url: 'https://www.youtube.com/watch?v=Journey0000', createdAt: date - 86400000, quality: 5,
    transcriptPath: noteRoot + '/资料/字幕/经度.md', contentQuality: 'full', summary: '从地方时推算经度。',
    review: { due: '2026-01-07', interval: 7, ease: 2.5, reps: 2, lastAt: date },
    token: '不应导出', contentTypeLocked: true,
  }
  const copy = { ...row, notePath: notePath.replace('经度.md', '经度二.md'), transcriptPath: '', quality: 1 }
  const text = renderVideoNoteV5({ ...row, noteRoot, reviewCards: [
    { question: '一小时是多少度？', answer: '十五度' }, { question: '使用什么工具？', answer: '航海钟' },
  ] }).replace('<!-- MANUAL:START -->', '<!-- MANUAL:START -->\n私密手写内容')
  const documents = new Map([[notePath, text], [copy.notePath, renderVideoNoteV5({ ...copy, noteRoot, contentQuality: 'metadata-only' })],
    [row.transcriptPath, renderTranscriptNote({ ...row, transcript: '字幕原文' })], [noteRoot + '/资料/回顾/一月.md', '当时的想法']])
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
    subjectAliases: { 地学: '地理' }, subjectMerge: { from: '地学', to: '地理', at: date, oldAlias: '', ids: [noteKey(row)] },
    seen: { secret: { title: '浏览流水' }, 'youtube:Journey0000': { ignored: true, reason: 'user-ignored', at: date, title: '不应导出' } },
    lastForeground: '/Users/PRIVATE', pendingCandidates: {}, version: 2,
  }
  return { documents, state, row, copy }
}

test('W1.3 note-meta: --> 序列化转义、CRLF 往返与 patch 错误码', () => {
  const meta = { title: '箭头 --> 尾', nested: { note: 'a --> b' } }
  const block = serializeSeenMeta(meta)
  const inner = block.slice('<!-- seen-meta\n'.length, block.length - '\n-->'.length)
  assert.equal(inner.includes('-->'), false)
  assert.ok(inner.includes('--\\u003e'))
  assert.deepEqual(parseSeenMeta(block), meta)
  assert.deepEqual(parseSeenMeta(block.replaceAll('\n', '\r\n')), meta)
  const info = readSeenMeta('前言\r\n' + block.replaceAll('\n', '\r\n') + '\r\n后文')
  assert.equal(info.found, true)
  assert.equal(info.ok, true)
  assert.deepEqual(info.meta, meta)
  const patched = patchSeenMeta(block, { review: { due: '2026-02-01' } })
  assert.equal(patched.ok, true)
  assert.equal(patched.meta.review.due, '2026-02-01')
  assert.equal(parseSeenMeta(patched.text).title, meta.title)
  assert.deepEqual(parseSeenMeta(patched.text).nested, meta.nested)
  assert.equal(patchSeenMeta('# 无 meta', {}).code, 'seen-meta-missing')
  assert.equal(patchSeenMeta('<!-- seen-meta\n{nope}\n-->', {}).code, 'seen-meta-invalid')
})

test('W1.3 timestamps: parseClock 统一两段/三段式并拒绝非法时间', () => {
  assert.equal(parseClock('105:30'), 6330)
  assert.equal(parseClock('1:02:03'), 3723)
  assert.equal(parseClock('00:59'), 59)
  assert.equal(parseClock(' 2:03 '), 123)
  assert.equal(parseClock(0), 0)
  for (const bad of ['', '-1:00', '1:-1', '1:60', '1:75:30', '1:02:60', '1:02:3:4', 'abc', '1'])
    assert.equal(parseClock(bad), null)
  assert.equal(formatClock(6330), '1:45:30')
  assert.equal(formatClock(90), '01:30')
  assert.equal(formatClock(-1), null)
})

test('W1.3 checkIndexLinks: 表格转义的 \\| 双链被实际检查', () => {
  const good = '视频笔记/笔记/学科/甲.md'
  const missing = '视频笔记/笔记/学科/不存在.md'
  const markdown = buildIndexMarkdown([
    { title: '甲', notePath: good, subject: '学科', source: 'bilibili', createdAt: 1 },
    { title: '乙', notePath: missing, subject: '学科', source: 'bilibili', createdAt: 2 },
  ], { noteRoot: '视频笔记' })
  assert.ok(markdown.includes('\\|'))
  const calls = []
  const findings = checkIndexLinks(markdown, { exists: p => { calls.push(p); return p === good } })
  assert.equal(calls.length, 2)
  assert.ok(calls.every(p => !p.includes('\\')))
  assert.ok(calls.includes(good))
  assert.ok(calls.includes(missing))
  assert.equal(findings.length, 1)
  assert.equal(findings[0].code, 'index-broken')
  assert.match(findings[0].message, /不存在/)
  assert.equal(findings[0].message.includes('别名'), false)
})

test('W1.3 card-parser: std::vector 保留且普通旧卡精确沿用旧 cardId', () => {
  const key = 'a'.repeat(64)
  const vector = compareCardParsers('## 复习卡片\n\n什么是 std::vector？::一种动态数组。\n', key)
  assert.equal(vector.legacyCards.length, 0)
  const card = vector.cards.find(item => item.question === '什么是 std::vector？')
  assert.ok(card)
  assert.equal(card.answer, '一种动态数组。')
  assert.equal(card.compat, 'new')
  assert.equal(vector.mapping.newCards.length, 1)
  const normal = compareCardParsers('## 复习卡片\n\n问题？::答案\n', key)
  assert.equal(normal.legacyCards.length, 1)
  assert.equal(normal.cards.length, 1)
  assert.equal(normal.cards[0].compat, 'exact')
  assert.equal(normal.cards[0].cardId, normal.legacyCards[0].cardId)
})

test('W1.3 card-parser: 多行 ? 答案解析唯一映射且沿用旧成绩 cardId', () => {
  const key = 'b'.repeat(64)
  const markdown = '## 复习卡片\n\n> **为什么天是蓝的？**\n>\n> ?\n>\n> **答案：** 瑞利散射\n>\n> 短波散射更强\n'
  const compared = compareCardParsers(markdown, key)
  assert.equal(compared.legacyCards.length, 1)
  assert.equal(compared.legacyCards[0].answer, '瑞利散射')
  assert.equal(compared.mapping.inferred.length, 1)
  assert.equal(compared.mapping.exact.length, 0)
  const card = compared.cards.find(item => item.compat === 'inferred')
  assert.ok(card)
  assert.equal(card.cardId, compared.legacyCards[0].cardId)
  assert.equal(card.legacyCardId, compared.legacyCards[0].cardId)
  assert.equal(card.answer, '瑞利散射\n\n短波散射更强')
})

test('W1.3 纯解析模块不依赖文件系统、模型或循环模块', async () => {
  const names = ['note-meta.js', 'note-sections.js', 'card-parser.js', 'timestamps.js']
  for (const name of names) {
    const source = readFileSync(new URL('../lib/' + name, import.meta.url), 'utf8')
    for (const match of source.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      assert.equal(/^(?:node:fs(?:\/promises)?|node:child_process)$/.test(match[1]), false)
      assert.equal(/(?:^|\/)(?:obsidian|render|index)\.js$/.test(match[1]), false)
    }
    assert.equal(/\bfetch\s*\(/.test(source), false)
  }
})

test('W1.3 learning-archive: prototype / \\frac 等关键词读写往返且危险对象键仍拒绝', () => {
  const { documents, state, row } = sample()
  row.keywords = ['prototype', 'constructor', '/api/v1', '\\frac']
  row.concepts = ['prototype', '\\frac']
  row.tags = ['prototype']
  row.noteTags = ['constructor']
  const parts = buildBaseline({ documents, state, noteRoot })
  const restored = restoreBaseline({ documents, parts, noteRoot })
  const out = restored.state.subjects.地理.videos.find(video => video.notePath === row.notePath)
  assert.deepEqual(out.keywords, row.keywords)
  assert.deepEqual(out.concepts, row.concepts)
  assert.deepEqual(out.tags, row.tags)
  assert.deepEqual(out.noteTags, row.noteTags)
  const bad = structuredClone(state)
  bad.subjectAliases = { constructor: '地理' }
  assert.throws(() => buildBaseline({ documents, state: bad, noteRoot }), /学习档案内容或归属校验失败/)
  const unsafe = structuredClone(state)
  unsafe.subjects.地理.videos[0].keywords = ['bad\nkeyword']
  assert.throws(() => buildBaseline({ documents, state: unsafe, noteRoot }), /学习档案内容或归属校验失败/)
})

test('W1.3 obsidian: v5 写盘 I/O 失败传播，不改原 frontmatter', async t => {
  const root = await mkdtemp(join(tmpdir(), 'seen-w13-io-'))
  const vaultPath = join(root, 'vault')
  const relPath = '视频笔记/笔记/测试.md'
  const absPath = join(vaultPath, relPath)
  const dir = dirname(absPath)
  await mkdir(dir, { recursive: true })
  const original = '---\ntitle: 测试\n---\n\n正文\n\n' + serializeSeenMeta({ title: '测试', format: 5, review: { due: '2026-01-01' } })
  await writeFile(absPath, original)
  t.after(async () => { try { chmodSync(dir, 0o755) } catch {} await rm(root, { recursive: true, force: true }) })
  chmodSync(dir, 0o555)
  try {
    await assert.rejects(async () => updateNoteReview({ vaultPath, notePath: relPath, review: { due: '2026-03-01' } }), /EACCES|EPERM|permission denied/i)
  } finally {
    chmodSync(dir, 0o755)
  }
  assert.equal(await readFile(absPath, 'utf8'), original)
  const changed = await updateNoteReview({ vaultPath, notePath: relPath, review: { due: '2026-03-01' } })
  assert.equal(changed.ok, true)
  const next = await readFile(absPath, 'utf8')
  assert.equal(next.startsWith('---\ntitle: 测试\n---'), true)
  assert.equal(next.includes('\nreview:'), false)
  assert.equal(parseSeenMeta(next).review.due, '2026-03-01')
})

test('W1.3 obsidian: 损坏 seen-meta 返回 seen-meta-invalid 且绝不回退写 frontmatter', async t => {
  const root = await mkdtemp(join(tmpdir(), 'seen-w13-invalid-'))
  const vaultPath = join(root, 'vault')
  const relPath = '视频笔记/笔记/坏.md'
  const absPath = join(vaultPath, relPath)
  await mkdir(dirname(absPath), { recursive: true })
  const original = '---\ntitle: 坏\n---\n\n<!-- seen-meta\n{broken}\n-->\n'
  await writeFile(absPath, original)
  t.after(() => rm(root, { recursive: true, force: true }))
  const result = await updateNoteReview({ vaultPath, notePath: relPath, review: { due: '2026-03-01' } })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'seen-meta-invalid')
  assert.equal(await readFile(absPath, 'utf8'), original)
})

test('W1.3 obsidian: 个人回顾原件存在时返回 exists 提示且不覆盖', async t => {
  const root = await mkdtemp(join(tmpdir(), 'seen-w13-weekly-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const first = await writeWeeklyReview({ vaultPath: root, noteRoot: '视频笔记', label: '2026-W01', markdown: '原稿' })
  assert.equal(first.ok, true)
  assert.equal(first.skipped, false)
  assert.equal(first.exists, false)
  const file = join(root, first.relPath)
  assert.match(await readFile(file, 'utf8'), /原稿/)
  const again = await writeWeeklyReview({ vaultPath: root, noteRoot: '视频笔记', label: '2026-W01', markdown: '覆盖稿' })
  assert.equal(again.ok, true)
  assert.equal(again.skipped, true)
  assert.equal(again.exists, true)
  assert.match(again.message, /原件|另存/)
  assert.match(await readFile(file, 'utf8'), /原稿/)
})

test('W1.3 storage-session: 仅 lastForeground 可漂移，其他业务状态仍严格比较', async t => {
  const f = await fixture(t)
  const { documents, state } = sample()
  await installFiles(f, documents)
  await writeFile(join(f.stateDir, 'state.json'), JSON.stringify(state))
  const api = await f.boot()
  const stateFile = join(f.stateDir, 'state.json')
  const withRuntime = JSON.parse(JSON.stringify(state))
  withRuntime.lastForeground = '/changed-only-runtime'
  await writeFile(stateFile, JSON.stringify(withRuntime))
  const offer = await api.storage.prepare('enable')
  assert.equal(offer.action, 'enable')
  for (const change of [s => { s.lastTitle = '外部变动' }, s => { s.lastRunAt = 123456 }]) {
    const changed = JSON.parse(JSON.stringify(withRuntime))
    change(changed)
    await writeFile(stateFile, JSON.stringify(changed))
    await assert.rejects(api.storage.prepare('enable'), /本机状态有变动，请重新检查/)
  }
})

test('W1.3 storage-session: 本机 title: 忽略在 adopt 后仍保留', async t => {
  const f = await fixture(t)
  const { documents, state } = sample()
  state.seen['title:旧视频'] = { ignored: true, reason: 'user-ignored', at: Date.now(), title: '旧视频' }
  await installFiles(f, documents)
  await writeFile(join(f.stateDir, 'state.json'), JSON.stringify(state))
  const api = await f.boot()
  const offer = await api.storage.prepare('enable')
  await api.storage.confirm(offer.token)
  const saved = JSON.parse(await readFile(join(f.stateDir, 'state.json'), 'utf8'))
  assert.equal(saved.seen['title:旧视频']?.ignored, true)
})

test('W1.3 storage-preview: orphan 五类汇总计数与旧 orphan 计数兼容', async t => {
  const f = await fixture(t)
  const { state, documents } = sample()
  await installFiles(f, documents)
  await writeFile(join(f.stateDir, 'state.json'), JSON.stringify(state))
  const clean = await previewStorage(f)
  assert.deepEqual(Object.keys(clean.counts.orphan), ['改题有归属', '删题保留历史', '原笔记失联', '归属矛盾', '无证据'])
  assert.equal(Object.values(clean.counts.orphan).reduce((a, b) => a + b, 0), 0)
  const dirty = structuredClone(state)
  dirty.learning.notes['orphan-key'] = { star: false }
  dirty.learning.cards['f'.repeat(64)] = { due: '2026-01-01', notePath: '视频笔记/笔记/不存在.md' }
  dirty.removed['视频笔记/笔记/已删.md'] = { removedAt: Date.now() }
  await writeFile(join(f.stateDir, 'state.json'), JSON.stringify(dirty))
  const result = await previewStorage(f)
  const item = result.issues.find(issue => issue.code === 'orphan')
  assert.ok(item)
  assert.equal(item.breakdown['原笔记失联'] >= 1, true)
  assert.equal(item.breakdown['删题保留历史'] >= 1, true)
  assert.equal(Object.values(item.breakdown).reduce((a, b) => a + b, 0), item.count)
  assert.equal(JSON.stringify(result).includes('/Users/'), false)
})

test('W1.3 rebuild: failed 笔记保留在维修视图但不进派生索引', async t => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-w13-rebuild-'))
  t.after(() => rmSync(vault, { recursive: true, force: true }))
  const now = Date.now()
  const state = {
    subjects: {
      知识管理: { videos: [
        { title: '第一篇', notePath: '视频笔记/笔记/知识管理/第一篇.md', summary: '第一篇文章', tags: ['知识管理', '笔记工具', '类型/教程'], concepts: ['双向链接', '卡片笔记'], createdAt: now - 3600000 },
        { title: '第二篇', notePath: '视频笔记/笔记/知识管理/第二篇.md', summary: '第二篇文章', tags: ['知识管理', '笔记工具'], concepts: ['双向链接'], createdAt: now - 7200000 },
      ] },
      科技评论: { videos: [{ title: '第三篇', notePath: '视频笔记/笔记/科技评论/第三篇.md', summary: '第三篇文章', tags: ['科技评论', '笔记工具'], concepts: ['双向链接'], createdAt: now - 10800000 }] },
    },
  }
  for (let i = 0; i < 3; i++) state.subjects.知识管理.videos.push({
    title: '失败篇' + i, notePath: '视频笔记/笔记/知识管理/失败篇' + i + '.md', summary: '失败摘要', status: 'failed',
    tags: ['知识管理', '失败主题'], concepts: ['失败概念'], createdAt: now - 1000 * i,
  })
  const history = buildHistoryFromState(state)
  assert.equal(history.length, 6)
  assert.equal(history.filter(video => video.status === 'failed').length, 3)
  const result = await rebuildKnowledgePages({ vaultPath: vault, noteRoot: '视频笔记', state, layout: 'structured' })
  assert.deepEqual(result, { videos: 3, concepts: 1, topics: 1, subjects: 2 })
  const index = readFileSync(join(vault, '视频笔记', '视频索引.md'), 'utf8')
  assert.equal(index.includes('失败篇'), false)
  const overview = readFileSync(join(vault, '视频笔记', '总览.md'), 'utf8')
  assert.equal(overview.includes('失败篇'), false)
  assert.match(overview, /知识管理\]\] — 2 个视频/)
  assert.equal(existsSync(join(vault, '视频笔记', '资料', '概念', '失败概念.md')), false)
  assert.equal(existsSync(join(vault, '视频笔记', '资料', '主题', '失败主题.md')), false)
})
