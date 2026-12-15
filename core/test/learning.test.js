import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { today, feedback, grade, deck, recap, related, cardIdentity } from '../lib/learning.js'
import { readCards, noteKey } from '../lib/note-versions.js'
import { renderVideoNoteV5 } from '../lib/render.js'
import { createStudy } from '../lib/study.js'
import { dateKey } from '../lib/review-schedule.js'
import { apply } from '../lib/index.js'
import { renderTranscriptNote } from '../lib/transcript-note.js'
const now = new Date(2026, 11, 12, 12).getTime()
function note(id, days, subject = '地理') {
  return {
    notePath: id + '.md',
    title: id,
    subject,
    createdAt: now - days * 86400000,
    quality: 4,
    transcriptPath: id + '.srt',
    summary: '旅行见闻',
  }
}
function w32Study(rows, texts, options = {}) {
  const vaultPath = mkdtempSync(join(tmpdir(), 'seen-w32-test-'))
  for (let i = 0; i < rows.length; i++) writeFileSync(join(vaultPath, rows[i].notePath), texts[i])
  const state = options.state ?? { learning: {} }
  let writes = 0
  const study = createStudy({
    vaultPath,
    getHistory: () => rows,
    blocked: () => false,
    state,
    persistState: () => {
      writes += 1
    },
    config: { noteRoot: '我的笔记' },
    retrieveEvidence: options.retrieveEvidence,
  })
  return { study, state, vaultPath, writes: () => writes }
}

async function w32StorageStudy(t) {
  const root = mkdtempSync(join(tmpdir(), 'seen-w32-mode-'))
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  const noteRoot = '我的笔记'
  const notePath = noteRoot + '/笔记/地理/经度.md'
  mkdirSync(join(vaultPath, noteRoot, '笔记/地理'), { recursive: true })
  mkdirSync(join(vaultPath, noteRoot, '资料/字幕'), { recursive: true })
  mkdirSync(stateDir, { recursive: true })
  const date = Date.parse('2025-12-31T11:00:00+08:00')
  const row = {
    subject: '地理', notePath, title: '经度', source: 'youtube', videoId: 'Journey0000',
    url: 'https://www.youtube.com/watch?v=Journey0000', createdAt: date - 86400000, quality: 5,
    transcriptPath: noteRoot + '/资料/字幕/经度.md', contentQuality: 'full', summary: '从地方时推算经度。',
    review: { due: '2026-01-07', interval: 7, ease: 2.5, reps: 2, lastAt: date }, contentTypeLocked: true,
  }
  writeFileSync(join(vaultPath, notePath), renderVideoNoteV5({ ...row, noteRoot, reviewCards: [
    { question: '一小时是多少度？', answer: '十五度' }, { question: '使用什么工具？', answer: '航海钟' },
  ] }))
  writeFileSync(join(vaultPath, row.transcriptPath), renderTranscriptNote({ ...row, transcript: '字幕原文' }))
  writeFileSync(join(stateDir, 'state.json'), JSON.stringify({
    version: 2, subjects: { 地理: { videos: [row] } }, learning: {}, subjectAliases: {}, seen: {},
  }))
  const api = apply({
    effect(fn) { const dispose = fn(); if (dispose) t.after(dispose) },
    tools: { register: () => () => {} },
    llm: { listProviders: () => [] },
  }, { vaultPath, noteRoot, stateDir, exposeController: true, autoStart: false, enableMnemon: false })
  await api.ready
  return { api, vaultPath, stateDir, noteRoot, notePath, row }
}
test('新旧交替，同日刷新稳定，展开不计答题，七天不重复', () => {
  const notes = [note('昨天', 1), note('上月', 30), note('今天', 0), { ...note('无字幕', 2), quality: 1 }]
  const state = {}
  const first = today(notes, state, now)
  assert.equal(first.item.title, '昨天')
  feedback(notes, state, { action: 'open', notePath: '昨天.md' }, now)
  assert.equal(today(notes, state, now).item.title, '昨天')
  assert.equal(today(notes, state, now + 86400000).item.title, '上月')
  assert.equal(state.cards, undefined)
  feedback(notes, state, { action: 'next', notePath: '昨天.md' }, now)
  assert.equal(today(notes, state, now).item.title, '上月')
  assert.equal(today(notes, state, now + 86400000).item.title, '今天')
  assert.equal(recap(notes, state, 'month', now).revisited.length, 1)
})
test('少看会记住替换后的条目，次日不重复，期满后恢复推荐', () => {
  const notes = [note('近篇', 1), note('远篇', 45)]
  const state = {}
  const next = feedback(notes, state, { action: 'quiet', notePath: '近篇.md' }, now)
  assert.equal(next.item.title, '远篇')
  assert.equal(next.hint, false)
  assert.equal(today(notes, state, now + 86400000).item, null)
  assert.equal(today(notes, state, now + 30 * 86400000).item.title, '近篇')
})
test('同篇卡片独立，重复请求不加分，重排后进度保留', () => {
  const row = note('旧文', 20)
  const reviewCards = [
    { question: '为什么？', answer: '原因' },
    { question: '然后呢？', answer: '结果' },
  ]
  const cards = readCards(renderVideoNoteV5({ ...row, contentQuality: 'full', reviewCards }), row)
  assert.equal(cards.length, 2)
  const state = {}
  const pool = cards.map((card) => ({ ...row, ...card }))
  const task = deck(pool, state, now).cards[0]
  grade(task, state, { rating: 'easy', revision: 0 }, now)
  grade(task, state, { rating: 'easy', revision: 0 }, now)
  assert.equal(state.cards[task.cardId].attempts, 1)
  assert.equal(state.cards[task.cardId].due, '2026-12-15')
  assert.equal(deck(pool, state, now).cards.length, 1)
  assert.notEqual(deck(pool, state, now).cards[0].cardId, task.cardId)
  const reordered = readCards(
    renderVideoNoteV5({ ...row, contentQuality: 'full', reviewCards: reviewCards.reverse() }),
    row
  )
  assert.equal(reordered[1].cardId, cards[0].cardId)
  assert.equal(recap([row], state, 'month', now).rows.length, 0)
})

test('W3.2 卡片身份四字段与旧键兼容：重排空白稳定，改题保留旧成绩，恢复原文回到旧卡', () => {
  const row = {
    ...note('身份', 20),
    source: 'youtube',
    videoId: 'Identity001',
    url: 'https://www.youtube.com/watch?v=Identity001',
  }
  const build = (reviewCards) => readCards(renderVideoNoteV5({ ...row, contentQuality: 'full', reviewCards }), row)
  const reviewCards = [
    { question: '什么是向量？', answer: '有方向的量' },
    { question: '为什么用向量？', answer: '便于计算' },
  ]
  const cards = build(reviewCards)
  assert.equal(cards.length, 2)
  for (const card of cards) {
    assert.match(card.noteId, /^[a-f0-9]{64}$/)
    assert.match(card.cardId, /^[a-f0-9]{64}$/)
    assert.match(card.contentRevision, /^[a-f0-9]{64}$/)
    assert.deepEqual(cardIdentity(card), {
      noteId: card.noteId,
      cardId: card.cardId,
      contentRevision: card.contentRevision,
      revision: 0,
    })
  }
  const reordered = build([...reviewCards].reverse())
  assert.deepEqual(reordered.map((c) => c.cardId).sort(), cards.map((c) => c.cardId).sort())
  const spaced = build([{ question: '  什么是向量？  ', answer: '有方向的量' }, reviewCards[1]])
  assert.deepEqual(spaced.map((c) => c.cardId).sort(), cards.map((c) => c.cardId).sort())
  const old = cards.find((c) => c.question === '什么是向量？')
  const learning = {}
  const task = deck(cards.map((c) => ({ ...row, ...c })), learning, now, { all: true }).cards.find(
    (c) => c.cardId === old.cardId
  )
  grade(task, learning, { rating: 'easy', revision: 0 }, now)
  assert.equal(learning.cards[old.cardId].attempts, 1)
  assert.equal(learning.sessions[0].cardId, old.cardId)
  const changed = build([{ question: '什么是向量？', answer: '有方向和大小的量' }, reviewCards[1]])
  const changedCard = changed.find((c) => c.question === '什么是向量？')
  assert.notEqual(changedCard.cardId, old.cardId)
  assert.notEqual(changedCard.contentRevision, old.contentRevision)
  assert.equal(learning.cards[changedCard.cardId], undefined)
  assert.equal(learning.cards[old.cardId].attempts, 1)
  const restored = build(reviewCards).find((c) => c.question === '什么是向量？')
  assert.equal(restored.cardId, old.cardId)
  const restoredTask = deck(restored ? [{ ...row, ...restored }] : [], learning, now, { all: true }).cards[0]
  assert.equal(restoredTask.revision, 1)
  assert.equal(restoredTask.attempts, 1)
  assert.deepEqual(cardIdentity(restoredTask), {
    noteId: old.noteId,
    cardId: old.cardId,
    contentRevision: old.contentRevision,
    revision: 1,
  })
})

test('W3.2 错题原片证据只读本笔记、原样回传并隔离手写区', async () => {
  const row = {
    ...note('证据', 3),
    source: 'youtube',
    videoId: 'Evidence001',
    url: 'https://www.youtube.com/watch?v=Evidence001',
  }
  const other = {
    ...note('另一篇', 4),
    source: 'youtube',
    videoId: 'Evidence002',
    url: 'https://www.youtube.com/watch?v=Evidence002',
  }
  const reviewCards = [{ question: 'std::vector 扩容规则？', answer: '按容量倍增' }]
  const text = renderVideoNoteV5({ ...row, contentQuality: 'full', reviewCards }).replace(
    '<!-- MANUAL:START -->',
    '<!-- MANUAL:START -->\n- 2026-12-14 私密手写内容'
  )
  const otherText = renderVideoNoteV5({ ...other, contentQuality: 'full', reviewCards })
  assert.ok(text.includes('私密手写内容'))
  const card = readCards(text, row).find((c) => c.question.includes('std::vector'))
  const calls = []
  let reply = {
    items: [
      {
        text: '原片字幕：std::vector 的容量通常按倍数增长',
        seconds: 12,
        url: 'https://www.youtube.com/watch?v=Evidence001&t=12',
        term: 'std::vector',
        extra: 'must-drop',
      },
    ],
    reason: null,
  }
  const retrieveEvidence = async (arg) => {
    calls.push(arg)
    return reply
  }
  const w = w32Study([row, other], [text, otherText], { retrieveEvidence })
  const before = JSON.stringify(w.state)
  const result = await w.study.read('card-evidence', { notePath: row.notePath, cardId: card.cardId })
  assert.deepEqual(result, {
    ok: true,
    notePath: row.notePath,
    cardId: card.cardId,
    question: card.question,
    evidence: [
      {
        text: '原片字幕：std::vector 的容量通常按倍数增长',
        seconds: 12,
        url: 'https://www.youtube.com/watch?v=Evidence001&t=12',
        term: 'std::vector',
      },
    ],
    reason: null,
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].vaultPath, w.vaultPath)
  assert.equal(calls[0].row.notePath, row.notePath)
  assert.equal(calls[0].limit, 3)
  assert.equal(calls[0].query, card.question + '\n' + card.answer)
  assert.equal(JSON.stringify(calls[0]).includes('私密手写内容'), false)
  assert.equal(JSON.stringify(result).includes('私密手写内容'), false)
  assert.equal(JSON.stringify(w.state), before)
  const callCount = calls.length
  await assert.rejects(
    w.study.read('card-evidence', { notePath: other.notePath, cardId: card.cardId }),
    /卡片不存在或操作无效/
  )
  await assert.rejects(
    w.study.read('card-evidence', { notePath: '不存在.md', cardId: card.cardId }),
    /卡片不存在或操作无效/
  )
  assert.equal(calls.length, callCount)
  reply = { items: [], reason: 'no-transcript' }
  const none = await w.study.read('card-evidence', { notePath: row.notePath, cardId: card.cardId })
  assert.equal(none.evidence.length, 0)
  assert.equal(none.reason, 'no-transcript')
  assert.equal(calls.length, callCount + 1)
})

test('W3.2 临时复测只用本轮内存：每卡一次、不改正式进度或档案，重启即清空', async () => {
  const row = {
    ...note('复测', 2),
    source: 'youtube',
    videoId: 'Retest0001',
    url: 'https://www.youtube.com/watch?v=Retest0001',
  }
  const text = renderVideoNoteV5({
    ...row,
    contentQuality: 'full',
    reviewCards: [{ question: '为什么复测？', answer: '巩固错题' }],
  })
  const w = w32Study([row], [text])
  const card = (await w.study.read('cards')).cards[0]
  await w.study.write('grade', { notePath: row.notePath, cardId: card.cardId, revision: 0, rating: 'easy' })
  const before = JSON.stringify(w.state)
  const writes = w.writes()
  const added = await w.study.write('retest-add', { notePath: row.notePath, cardId: card.cardId })
  assert.equal(added.added, true)
  assert.equal(added.count, 1)
  const duplicate = await w.study.write('retest-add', { notePath: row.notePath, cardId: card.cardId })
  assert.equal(duplicate.added, false)
  assert.equal(duplicate.count, 1)
  const answered = await w.study.write('retest-answer', {
    notePath: row.notePath,
    cardId: card.cardId,
    rating: 'hard',
  })
  assert.equal(answered.item.rating, 'hard')
  assert.equal(answered.count, 1)
  assert.equal(JSON.stringify(w.state), before)
  assert.equal(w.writes(), writes)
  const after = await w.study.read('cards')
  assert.equal(after.retest.count, 1)
  assert.equal(after.retest.items[0].rating, 'hard')
  assert.equal(w.state.learning.cards[card.cardId].attempts, 1)
  assert.equal(w.state.learning.sessions.length, 1)
  const restarted = createStudy({
    vaultPath: w.vaultPath,
    getHistory: () => [row],
    blocked: () => false,
    state: w.state,
    persistState: () => {},
    config: { noteRoot: '我的笔记' },
  })
  assert.equal((await restarted.read('retest')).count, 0)
  assert.equal((await w.study.write('retest-clear', {})).count, 0)
})

test('W3.2 本地反思并置只读原文手写：同概念或同学科历史可见，thoughtDays 仅提示', async () => {
  const day = dateKey()
  const current = {
    ...note('当前反思', 1),
    source: 'youtube',
    videoId: 'Reflect001',
    url: 'https://www.youtube.com/watch?v=Reflect001',
    concepts: ['向量'],
  }
  const old = {
    ...note('旧反思', 30),
    source: 'youtube',
    videoId: 'Reflect002',
    url: 'https://www.youtube.com/watch?v=Reflect002',
    concepts: ['向量'],
  }
  const old2 = {
    ...note('无提示反思', 25),
    source: 'youtube',
    videoId: 'Reflect003',
    url: 'https://www.youtube.com/watch?v=Reflect003',
    concepts: ['向量'],
  }
  const currentText = renderVideoNoteV5({
    ...current,
    contentQuality: 'full',
    reviewCards: [{ question: '今天复习什么？', answer: '向量' }],
  })
  const oldText = renderVideoNoteV5({
    ...old,
    contentQuality: 'full',
    reviewCards: [{ question: '以前想过什么？', answer: '向量' }],
  }).replace('<!-- MANUAL:START -->', '<!-- MANUAL:START -->\n- ' + day + ' 旧反思：向量的几何意义')
  const old2Text = renderVideoNoteV5({
    ...old2,
    contentQuality: 'full',
    reviewCards: [{ question: '没有提示呢？', answer: '也算' }],
  }).replace('<!-- MANUAL:START -->', '<!-- MANUAL:START -->\n- ' + day + ' 无提示反思：也应当出现')
  const state = { learning: { notes: { [noteKey(old)]: { thoughtDays: [day] } } } }
  const w = w32Study([current, old, old2], [currentText, oldText, old2Text], { state })
  const before = JSON.stringify(state)
  const result = await w.study.read('today')
  assert.equal(result.item.notePath, current.notePath)
  const hinted = result.reflections.find((x) => x.text.includes('旧反思：向量的几何意义'))
  assert.ok(hinted)
  assert.equal(hinted.sameSubject, true)
  assert.equal(hinted.sameConcept, true)
  assert.equal(hinted.thoughtDay, true)
  assert.deepEqual(hinted.thoughtDays, [day])
  const unhinted = result.reflections.find((x) => x.text.includes('无提示反思：也应当出现'))
  assert.ok(unhinted)
  assert.equal(unhinted.thoughtDay, false)
  assert.ok(result.reflectionHint >= 1)
  assert.equal(JSON.stringify(state), before)
  const month = await w.study.read('recaps', { period: 'month', date: day })
  assert.ok(month.thoughts.some((x) => x.text.includes('旧反思：向量的几何意义')))
})

test('W3.2 换机空状态后从原文核心概念表补回 conceptDetails，别名关联一致', async () => {
  const a = {
    ...note('向量笔记', 1, '数学'),
    source: 'youtube',
    videoId: 'Concept001',
    url: 'https://www.youtube.com/watch?v=Concept001',
    concepts: ['向量'],
    keywords: [],
  }
  const b = {
    ...note('矢量笔记', 2, '物理'),
    source: 'youtube',
    videoId: 'Concept002',
    url: 'https://www.youtube.com/watch?v=Concept002',
    concepts: ['矢量'],
    keywords: [],
  }
  const textA = renderVideoNoteV5({
    ...a,
    contentQuality: 'full',
    concepts: [{ name: '向量', aliases: ['矢量'], brief: '有方向的量' }],
    reviewCards: [{ question: '什么是向量？', answer: '有方向的量' }],
  })
  const textB = renderVideoNoteV5({
    ...b,
    contentQuality: 'full',
    concepts: [{ name: '矢量', brief: '有方向的量' }],
    reviewCards: [{ question: '什么是矢量？', answer: '有方向的量' }],
  })
  assert.equal(related(a, [a, b]).length, 0)
  const w = w32Study([a, b], [textA, textB])
  const result = await w.study.read('today')
  assert.equal(result.item.notePath, a.notePath)
  assert.ok(result.item.conceptDetails)
  assert.deepEqual(result.item.conceptDetails[0].aliases, ['矢量'])
  assert.ok(result.links.some((x) => x.notePath === b.notePath))
  assert.equal(a.conceptDetails, undefined)
})

test('W3.2 卡片身份兼容层在 legacy 与 writer 双模式下都可读可评分，正式进度不新增字段', async (t) => {
  const f = await w32StorageStudy(t)
  assert.equal(f.api.storage.status().mode, 'legacy')
  const legacyView = await f.api.study.read('cards', { all: '1' })
  const legacyCard = legacyView.cards.find((card) => card.question === '一小时是多少度？')
  assert.ok(legacyCard)
  assert.equal(legacyCard.noteId, noteKey(f.row))
  assert.match(legacyCard.cardId, /^[a-f0-9]{64}$/)
  assert.match(legacyCard.contentRevision, /^[a-f0-9]{64}$/)
  assert.equal(legacyCard.revision, 0)
  await f.api.study.write('grade', { notePath: f.notePath, cardId: legacyCard.cardId, revision: 0, rating: 'easy' })
  const legacyAfter = (await f.api.study.read('cards', { all: '1' })).cards.find((card) => card.cardId === legacyCard.cardId)
  assert.equal(legacyAfter.revision, 1)
  await f.api.storage.prepare('enable').then((offer) => f.api.storage.confirm(offer.token))
  assert.equal(f.api.storage.status().mode, 'writer')
  const writerView = await f.api.study.read('cards', { all: '1' })
  const writerCard = writerView.cards.find((card) => card.cardId === legacyCard.cardId)
  assert.equal(writerCard.noteId, legacyCard.noteId)
  assert.equal(writerCard.contentRevision, legacyCard.contentRevision)
  assert.equal(writerCard.revision, 1)
  assert.equal(writerCard.attempts, 1)
  await f.api.study.write('grade', { notePath: f.notePath, cardId: writerCard.cardId, revision: 1, rating: 'hard' })
  const writerAfter = (await f.api.study.read('cards', { all: '1' })).cards.find((card) => card.cardId === legacyCard.cardId)
  assert.equal(writerAfter.revision, 2)
  const stored = JSON.parse(readFileSync(join(f.stateDir, 'state.json'), 'utf8')).learning.cards[writerCard.cardId]
  assert.equal(stored.contentRevision, undefined)
  assert.equal(stored.noteId, undefined)
})
