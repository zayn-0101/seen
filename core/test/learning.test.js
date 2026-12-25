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

test('所有卡片标记都保存原文归属，重试不加次数，旧记录只在新操作时取得路径', () => {
  const task = { cardId: '题目', notePath: '地理/经度.md' }
  for (const rating of ['pin', 'unpin', 'skip', 'pause', 'resume']) {
    const learning = {}
    const args = { rating, revision: 0 }
    const result = grade(task, learning, args, now)
    assert.equal(result.notePath, task.notePath, rating)
    assert.equal(result.attempts, 0)
    assert.equal(result.lastAt, undefined)
    assert.equal(result.due, undefined)
    assert.equal(learning.sessions, undefined)
    assert.deepEqual(grade(task, learning, args, now), result)
    assert.equal(result.revision, 1)
    const old = { cards: { [task.cardId]: { revision: 1, attempts: 0, lastAction: rating } } }
    grade(task, old, args, now)
    assert.equal(old.cards[task.cardId].notePath, undefined)
    grade(task, old, { rating, revision: 1 }, now)
    assert.equal(old.cards[task.cardId].notePath, task.notePath)
  }
})

test('卡片路径缺失或与已存归属相矛盾时，标记和正式评分都不覆盖进度', () => {
  const task = { cardId: '题目', notePath: '经度.md' }
  for (const rating of ['pin', 'easy']) {
    const learning = { cards: { 题目: { revision: 1, attempts: 0, notePath: '纬度.md' } } }
    const before = structuredClone(learning)
    assert.equal(deck([task], learning, now).cards[0].notePath, task.notePath)
    assert.throws(() => grade(task, learning, { rating, revision: 1 }, now), /归属/)
    assert.deepEqual(learning, before)
    assert.throws(() => grade({ cardId: '新题' }, learning, { rating, revision: 0 }, now))
    assert.deepEqual(learning, before)
  }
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

function retestFixture() {
  const rows = ['甲', '乙'].map((name, i) => ({ ...note(name, 2), source: 'youtube',
    videoId: 'Journey000' + i, url: 'https://www.youtube.com/watch?v=Journey000' + i }))
  const texts = rows.map(row => renderVideoNoteV5({ ...row, contentQuality: 'full',
    reviewCards: [{ question: row.title + '是什么？', answer: '原答案' }] }))
  const w = w32Study(rows, texts)
  const cards = rows.map((row, i) => ({ ...readCards(texts[i], row)[0], notePath: row.notePath }))
  return { ...w, rows, texts, cards, change: text => writeFileSync(join(w.vaultPath, rows[0].notePath), text) }
}

test('复测核对同号多行答案，旧请求不能覆盖重加的新题或同版新一轮', async () => {
  const { study, cards: [old], texts, change } = retestFixture()
  const add = card => study.write('retest-add', card)
  const score = item => study.write('retest-answer', { ...item, rating: 'easy' })
  const stale = { code: 'retest-stale' }
  const first = (await add(old)).item
  assert.ok(first.entryId)
  await assert.rejects(add({ notePath: old.notePath, cardId: old.cardId }), stale)
  await assert.rejects(score({ ...first, entryId: undefined }), stale)
  await assert.rejects(score({ ...first, contentRevision: undefined }), stale)
  change(texts[0].replace('原答案', '原答案\n> 新增限定条件'))
  await assert.rejects(score(first), stale)
  const { cards, retest } = await study.read('cards')
  assert.equal(retest.count, 0)
  const current = cards.find(c => c.cardId === old.cardId)
  assert.notEqual(current.contentRevision, old.contentRevision)
  await assert.rejects(add(old), stale)
  const fresh = (await add(current)).item
  assert.match(fresh.answer, /新增限定条件/)
  await assert.rejects(score(first), stale)
  assert.equal((await study.read('retest')).items[0].rating, null)
  await study.write('retest-clear', {})
  const next = (await add(current)).item
  assert.notEqual(next.entryId, fresh.entryId)
  await assert.rejects(score(fresh), stale)
  await assert.rejects(study.write('retest-clear', fresh), stale)
  await assert.rejects(study.write('retest-clear', { cardId: fresh.cardId }), stale)
  assert.equal((await score(next)).item.rating, 'easy')
})

test('复测只隐藏暂时不可读的题，单篇轻复习、部分清空与同版重试保留其他题', async () => {
  const { study, cards, texts, change, rows } = retestFixture()
  const first = (await study.write('retest-add', cards[0])).item
  const second = (await study.write('retest-add', cards[1])).item
  change(Buffer.from([0xff, 0xfe]))
  const result = (await study.read('cards', { notePath: rows[1].notePath })).retest
  assert.equal(result.unavailable, 1)
  assert.deepEqual(result.items, [second])
  assert.doesNotMatch(JSON.stringify(result), /甲是什么/)
  await assert.rejects(study.write('retest-answer', { ...first, rating: 'easy' }), { code: 'retest-unavailable' })
  const partial = await study.write('retest-clear', second)
  assert.equal(partial.count, 0)
  assert.equal(partial.unavailable, 1)
  change(texts[0].replace('原答案', '   原答案'))
  assert.deepEqual((await study.read('retest-queue')).items, [first])
  assert.equal((await study.write('retest-add', cards[0])).added, false)
  rows[0].quality = 1
  assert.equal((await study.read('retest')).count, 0)
  rows[0].quality = 4
  assert.equal((await study.read('retest')).count, 0)
})

test('复测读取剔除换题和身份冲突，其他题的评分和顺序保持，不取决于今日排期', async () => {
  const { study, cards, texts, change } = retestFixture()
  const { item } = await study.write('retest-add', cards[1])
  await study.write('retest-add', cards[0])
  await study.write('grade', { ...cards[1], revision: 0, rating: 'again' })
  change(texts[0].replace('甲是什么？', '为什么改变？'))
  const scored = await study.write('retest-answer', { ...item, rating: 'hard' })
  assert.deepEqual(scored.items, [scored.item])
  assert.equal((await study.read('cards')).retest.items[0].rating, 'hard')
  change(texts[0])
  await study.write('retest-add', cards[0])
  change(texts[1])
  assert.deepEqual((await study.read('retest')).items, [scored.item])
})

for (const archive of [false, true]) {
  test('复测移出后直接恢复也不复活，正式历史与未评分删除独立 · ' + (archive ? '档案' : '旧库'), async t => {
    const { api, notePath, stateDir } = await w32StorageStudy(t)
    if (archive) {
      const offer = await api.storage.prepare('enable')
      assert.equal((await api.storage.confirm(offer.token)).mode, 'writer')
    }
    const study = api.study
    const [card] = (await study.read('cards', { all: '1' })).cards
    const first = (await study.write('retest-add', card)).item
    await study.write('remove', { notePath })
    await study.write('restore', { notePath })
    assert.equal((await study.read('retest')).count, 0)
    const again = (await study.write('retest-add', card)).item
    assert.notEqual(first.entryId, again.entryId)
    await study.write('delete', { notePath })
    await assert.rejects(study.write('retest-answer', { ...again, rating: 'easy' }))
    assert.equal((await study.read('cards')).retest.count, 0)
    assert.equal(JSON.parse(readFileSync(join(stateDir, 'state.json'))).learning?.sessions?.length || 0, 0)
  })
}

test('复测清除单题时也要核对同篇其他题，跨日旧页不能继续提交', async t => {
  t.mock.timers.enable({ apis: ['Date'], now })
  const { api, notePath, vaultPath } = await w32StorageStudy(t)
  const { study } = api
  const { cards } = await study.read('cards', { all: '1' })
  const first = (await study.write('retest-add', cards[0])).item
  const other = (await study.write('retest-add', cards[1])).item
  const file = join(vaultPath, notePath)
  const text = readFileSync(file, 'utf8')
  writeFileSync(file, text.replace('十五度', '十五度\n> 补充说明'))
  const response = await study.write('retest-clear', other)
  assert.equal(response.count, 0)
  writeFileSync(file, text)
  assert.equal((await study.read('retest')).count, 0)
  const item = (await study.write('retest-add', cards[0])).item
  assert.notEqual(item.entryId, first.entryId)
  t.mock.timers.tick(86400000)
  await assert.rejects(study.write('retest-answer', { ...item, rating: 'easy' }), { code: 'retest-stale' })
  assert.equal((await study.read('retest')).count, 0)
})

test('复测原文的可见链接与隐藏视频身份冲突时拒绝评分，不返回旧题', async () => {
  const { study, cards, texts, change } = retestFixture()
  const { item } = await study.write('retest-add', cards[0])
  const conflict = texts[0].replace('watch?v=Journey0000', 'watch?v=Journey0001')
  assert.notEqual(conflict, texts[0])
  change(conflict)
  await assert.rejects(study.write('retest-answer', { ...item, rating: 'hard' }), { code: 'retest-stale' })
  assert.equal((await study.read('retest')).count, 0)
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
  const target = { notePath: row.notePath, cardId: card.cardId, contentRevision: card.contentRevision }
  const added = await w.study.write('retest-add', target)
  assert.equal(added.added, true)
  assert.equal(added.count, 1)
  const duplicate = await w.study.write('retest-add', target)
  assert.equal(duplicate.added, false)
  assert.equal(duplicate.count, 1)
  const answered = await w.study.write('retest-answer', {
    ...target, entryId: added.item.entryId,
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
