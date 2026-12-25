import { randomUUID } from 'node:crypto'
import { dateKey, REVIEW_RATINGS } from './review-schedule.js'
import { eligible } from './learning.js'
import { noteKey } from './note-versions.js'

const keyOf = ({ notePath, cardId }) => JSON.stringify([notePath, cardId])
const stale = () => Object.assign(new Error('这道题已变化，请重新查看本轮复测。'), { code: 'retest-stale' })
const unavailable = () => Object.assign(new Error('暂时读不到原文，请稍后重新检查。'), { code: 'retest-unavailable' })

// 只保存本轮的身份和反馈。题文每次从当前原卡取，不能从正式排期反推。
export function createRetest({ getHistory, pool, writable }) {
  const queue = new Map()
  let day = dateKey()
  let tail = Promise.resolve()
  let generation = 0

  function forget(notePath) {
    generation++
    for (const [key, entry] of queue) if (entry.notePath === notePath) queue.delete(key)
  }

  function checkDay() {
    const today = dateKey()
    if (today === day) return
    queue.clear()
    day = today
    generation++
  }

  // 只将复测操作串行化。普通学习与笔记写入不等待复测，移出与清理可立即撤销。
  function run(action = 'read', args = {}, loaded) {
    const result = tail.then(() => check(action, args, loaded))
    tail = result.then(() => {}, () => {})
    return result
  }

  function visibleNotes(paths) {
    const visible = new Map()
    for (const row of getHistory()) {
      if (!paths.has(row.notePath)) continue
      // 同一路径重复登记时无法证明原题归属。
      visible.set(row.notePath, visible.has(row.notePath) || !eligible(row) ? null : row)
    }
    return visible
  }

  // 轻复习已读过的原文只复用这一次，期间重新加入过题就重新核对。
  function sources() {
    const byPath = new Map()
    for (const entry of queue.values()) byPath.set(entry.notePath, null)
    return { generation, byPath }
  }

  async function check(action, args, loaded) {
    checkDay()
    if (action === 'retest-answer' && !REVIEW_RATINGS.includes(args.rating)) throw new Error('评分无效')
    if (action === 'retest-clear' && Object.keys(args).length === 0) {
      writable()
      queue.clear()
      return { ok: true, count: 0, total: 0, items: [] }
    }
    const key = keyOf(args)
    const start = generation
    const byPath = loaded?.generation === start ? loaded.byPath : sources().byPath
    if (action === 'retest-add') byPath.set(args.notePath, null)
    const current = new Map()
    const pending = new Set()
    if (byPath.size) {
      const visible = visibleNotes(byPath)
      const missing = [...visible.values()].filter(row => row && !byPath.get(row.notePath))
      // 最后读当前操作的笔记，缩短核对与提交之间的间隔。
      missing.sort((a, b) => Number(a.notePath === args.notePath) - Number(b.notePath === args.notePath))
      if (missing.length) await pool(missing, byPath)
      checkDay()
      const latest = missing.length ? visibleNotes(byPath) : visible
      for (const [path, source] of byPath) {
        const row = latest.get(path)
        if (!row || !source || noteKey(row) !== source.noteKey) continue
        if (source.unavailable) pending.add(path)
        else for (const card of source.cards) current.set(keyOf(card), card)
      }
    }
    if (action !== 'read') writable()
    for (const [id, entry] of queue) {
      if (!pending.has(entry.notePath) && current.get(id)?.contentRevision !== entry.contentRevision) queue.delete(id)
    }
    const view = entry => {
      const { question, answer } = current.get(keyOf(entry))
      return { ...entry, question, answer }
    }
    const response = () => {
      const items = []
      for (const entry of queue.values()) if (!pending.has(entry.notePath)) items.push(view(entry))
      const result = { ok: true, count: items.length, total: items.length, items }
      if (items.length < queue.size) result.unavailable = queue.size - items.length
      return result
    }
    if (action === 'read') return response()
    const existing = queue.get(key)
    if (action === 'retest-clear') {
      if (!existing || existing.entryId !== args.entryId || existing.contentRevision !== args.contentRevision) throw stale()
      queue.delete(key)
      return response()
    }
    if (pending.has(args.notePath)) throw unavailable()
    if (action === 'retest-add') {
      const card = current.get(key)
      if (!card) throw new Error('卡片不存在或操作无效')
      if (generation !== start || card.contentRevision !== args.contentRevision) throw stale()
      const entry = existing || {
        notePath: card.notePath, cardId: card.cardId, contentRevision: card.contentRevision,
        entryId: randomUUID(), addedAt: Date.now(), rating: null, answeredAt: null,
      }
      if (!existing) generation++
      queue.set(key, entry)
      return { ...response(), added: !existing, item: view(entry) }
    }
    if (!existing) {
      if (args.entryId) throw stale()
      throw new Error('该题不在本轮临时复测队列中')
    }
    if (existing.entryId !== args.entryId || existing.contentRevision !== args.contentRevision) throw stale()
    existing.rating = args.rating
    existing.answeredAt = Date.now()
    return { ...response(), item: view(existing) }
  }

  return { run, forget, sources }
}
