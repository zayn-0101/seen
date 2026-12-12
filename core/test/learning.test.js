import { test } from 'node:test'
import assert from 'node:assert/strict'
import { today, feedback, grade, deck, recap } from '../lib/learning.js'
import { readCards } from '../lib/note-versions.js'
import { renderVideoNoteV5 } from '../lib/render.js'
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
