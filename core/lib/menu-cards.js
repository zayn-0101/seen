import { eligible, deck } from './learning.js'

const CHECK_MS = 30_000
const RETRY_MS = 5_000
const MAX_AGE_MS = 60_000

// 仅缓存当天选题所需的字段，不缓存题文、答案、答题进度或最终数字。
function scheduleFields({ cardId, contentRevision, notePath, subject, review }) {
  return { cardId, contentRevision, notePath, subject, review }
}

export function createMenuCards({ blocked, readRow }) {
  let entries = new Map()
  let preparing = false

  function invalidate(path) {
    if (path) entries.delete(path)
    else entries.clear()
  }

  function sync(rows) {
    const next = new Map()
    const list = []
    for (const row of rows) {
      if (!eligible(row)) continue
      const key = JSON.stringify([row.source, row.bvid, row.videoId, row.page, row.url,
        row.subject, row.transcriptPath, row.status, row.quality, row.review?.due])
      const old = entries.get(row.notePath)
      const entry = old?.key === key ? old : { key }
      next.set(row.notePath, entry)
      list.push({ row, entry })
    }
    entries = next
    return list
  }

  function due(entry, now) {
    if (entry.job) return false
    const age = now - entry.checkedAt
    return entry.checkedAt == null || age < 0 || age >= (entry.cards ? CHECK_MS : RETRY_MS)
  }

  // 每篇独立核对。主动读取始终读原文，优先于较早发起的后台复核。
  async function update({ row, entry }, sources, batch) {
    const job = {}
    entry.job = job
    const started = batch?.started ?? Date.now()
    let result
    try {
      const ifVersion = batch ? entry.version || '' : ''
      result = await readRow(row, sources, ifVersion)
      return result?.cards || []
    } finally {
      const publish = () => {
        if (entry.job !== job || entries.get(row.notePath) !== entry) return
        entry.job = null
        entry.checkedAt = started
        if (!result?.unchanged) {
          entry.version = result?.version
          entry.cards = result?.cards.map(scheduleFields)
        }
      }
      // 一次外部保存可能影响多篇。整轮完成再展示新题数，已知失败立即隐藏。
      if (batch && result) batch.pending.push(publish)
      else publish()
    }
  }

  async function prepare(list, started) {
    preparing = true
    const batch = { started, pending: [] }
    try {
      for (const item of list) {
        if (blocked()) break
        if (entries.get(item.row.notePath) !== item.entry || !due(item.entry, Date.now())) continue
        await update(item, null, batch)
      }
    } finally {
      preparing = false
      for (const publish of batch.pending) publish()
    }
  }

  function count(rows, learning, now) {
    const list = sync(rows)
    // 同一路径重复登记时不能确认题目归属，主动取题仍按原登记逐篇核对。
    if (list.length !== entries.size) return undefined
    if (!preparing && list.some(({ entry }) => due(entry, now))) {
      prepare(list, now).catch(() => { if (blocked()) invalidate() })
    }
    const cards = []
    for (const { entry } of list) {
      if (!entry.cards || now < entry.checkedAt || now - entry.checkedAt >= MAX_AGE_MS) return undefined
      cards.push(...entry.cards)
    }
    return deck(cards, learning, now).cards.length
  }

  async function read(rows, sources, notePath) {
    const cards = []
    for (const item of sync(rows)) {
      if (notePath && item.row.notePath !== notePath) continue
      const fresh = await update(item, sources)
      cards.push(...fresh)
    }
    return cards
  }

  return { count, read, invalidate }
}
