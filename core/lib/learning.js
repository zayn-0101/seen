import { dateKey } from './review-schedule.js'
import { findRelatedVideos, conceptKey } from './concept.js'
import { noteKey, cardContentRevision } from './note-versions.js'
import { isoWeek, weekLabel } from './review.js'

function offset(now, days) {
  const d = new Date(now)
  d.setDate(d.getDate() + days)
  return dateKey(d)
}

export function eligible(row) {
  return !!(
    row?.notePath &&
    row.transcriptPath &&
    row.quality !== 1 &&
    !['failed', 'incomplete'].includes(row.status)
  )
}

/** 四概念读取视图：身份与评分并发令牌各司其职，revision 不承担题目版本。 */
export function cardIdentity(card) {
  return {
    noteId: card?.noteId ?? null,
    cardId: card?.cardId ?? null,
    contentRevision: card?.contentRevision || cardContentRevision(card),
    revision: Number.isSafeInteger(card?.revision) ? card.revision : 0,
  }
}

function linkable(row) {
  const people = (row.template?.people || []).map((person) => person?.name).filter(Boolean)
  const concepts = row.conceptDetails?.length ? row.conceptDetails : row.concepts || []
  const keywords = [
    ...new Set([
      ...(row.keywords || []),
      ...people,
      ...(row.tags || []).filter((t) => t !== row.subject && !t.includes('/')),
    ]),
  ].filter((word) => conceptKey(word).length > 1 && !['知识', '视频', '学习', '分享', '教程'].includes(word))
  return { ...row, concepts, keywords }
}

export function related(row, history) {
  const rows = history.filter(eligible).map(linkable)
  return findRelatedVideos(linkable(row), rows, { limit: 30 })
    .map((r) => {
      const item = rows.find((n) => n.notePath === r.notePath)
      return { ...r, summary: item.summary, url: item.url }
    })
    .sort((a, b) => Number(a.subject === row.subject) - Number(b.subject === row.subject))
}

export function today(history, learning = {}, now = Date.now(), compact = false) {
  const day = dateKey(now)
  const notes = learning.notes || {}
  const current = learning.day === day ? learning.current : null
  const recent = (row) => dateKey(row.createdAt) >= offset(now, -7)
  const pref = (row) => notes[noteKey(row)] || {}
  const candidates = history.filter(
    (row) =>
      eligible(row) &&
      row.summary &&
      row.createdAt &&
      dateKey(row.createdAt) < day &&
      !(pref(row).quietUntil > day) &&
      (row.notePath === current || !(pref(row).shown > offset(now, -7)))
  )
  const subjects = new Map()
  for (const row of history)
    if (pref(row).shown >= offset(now, -14)) subjects.set(row.subject, 1 + (subjects.get(row.subject) || 0))
  function rank(row) {
    return (
      (recent(row) !== learning.lastRecent ? 1000 : 0) +
      (pref(row).star ? 4 : 0) -
      (subjects.get(row.subject) || 0) * 3
    )
  }
  const item =
    candidates.find((r) => r.notePath === current) ||
    candidates.sort(
      (a, b) =>
        rank(b) - rank(a) ||
        String(pref(a).shown || '').localeCompare(String(pref(b).shown || '')) ||
        b.createdAt - a.createdAt
    )[0]
  const hint = !!item && learning.seenDay !== day
  if (compact)
    return { hint, title: item?.title || '', summary: item?.summary || '', notePath: item?.notePath || '' }
  if (!item) return { item: null, hint: false, day }
  const links = related(item, history).slice(0, 3)
  const topic = item.concepts?.[0] || item.keywords?.[0] || item.subject
  return {
    day,
    item,
    hint,
    links,
    star: !!pref(item).star,
    opened: pref(item).opened === day,
    prompt: links.length
      ? '这些笔记是怎样解释「' + topic + '」的？它们在哪些地方互相补充？'
      : '「' + topic + '」还能解释生活中的哪些现象？',
  }
}

export function feedback(history, learning, { notePath, action }, now = Date.now()) {
  const row = history.find((r) => r.notePath === notePath)
  if (!row || !['open', 'seen', 'next', 'star', 'unstar', 'quiet', 'resume'].includes(action))
    throw new Error('重温内容或操作无效')
  const key = noteKey(row)
  const day = dateKey(now)
  const info = ((learning.notes ||= {})[key] ||= {})
  if (action === 'star' || action === 'unstar') info.star = action === 'star'
  else if (action === 'resume') info.quietUntil = ''
  else {
    if (today(history, learning, now, true).notePath !== notePath) throw new Error('今日内容已更新，请刷新')
    const replace = action === 'next' || action === 'quiet'
    if (action === 'quiet') info.quietUntil = offset(now, 30)
    learning.day = day
    learning.current = replace ? '' : notePath
    learning.seenDay = day
    info.shown = day
    learning.lastRecent = dateKey(row.createdAt) >= offset(now, -7)
    if (action === 'open') {
      if (info.opened !== day) (info.readDays ||= []).push(day)
      info.opened = day
    }
    // 换一条和少看都会立即展示新条目。它参与去重，但不算主动重温。
    if (replace) {
      const next = today(history, learning, now, true)
      if (next.notePath) return feedback(history, learning, { notePath: next.notePath, action: 'seen' }, now)
    }
  }
  return today(history, learning, now)
}

const markActions = new Set(['skip', 'pause', 'resume', 'pin', 'unpin'])

// 旧标记允许由原题单独证明归属，答题历史必须同时匹配路径。恢复预演另区分失联和改题。
export function cardProgressIssue(owner, path, paths, session = false) {
  if (owner) return (session || path) && owner !== path ? '归属矛盾' : ''
  if (!path) return '无证据'
  return paths?.has(path) ? '改题有归属' : '原笔记失联'
}

// 旧库没有档案中的卡片关联表。模拟清理后的进度，不改写现有记录或从缺失篇数猜测归属。
export function canPurgeCardProgress(learning = {}, owners, deleting) {
  for (const [id, info] of Object.entries(learning.cards || {})) {
    const owner = owners.get(id)
    if (deleting.has(owner) || deleting.has(info.notePath)) {
      if (owner && info.notePath && owner !== info.notePath) return false
      if (!/^[a-f0-9]{64}$/.test(id) || info.attempts !== 0 || info.rating || info.lastAt ||
          !markActions.has(info.lastAction)) return false
    } else if (cardProgressIssue(owner, info.notePath)) return false
  }
  return (learning.sessions || []).every(({ cardId, notePath }) =>
    !deleting.has(notePath) && !cardProgressIssue(owners.get(cardId), notePath, null, true))
}

export function grade(card, learning, { rating, revision }, now = Date.now()) {
  if (!card?.cardId || typeof card.notePath !== 'string' || !card.notePath.trim() ||
      (!markActions.has(rating) && !['again', 'hard', 'easy'].includes(rating)))
    throw new Error('卡片不存在或操作无效')
  const entry = learning.cards?.[card.cardId] || { revision: 0, attempts: 0 }
  if (entry.notePath && entry.notePath !== card.notePath)
    throw new Error('卡片归属与原笔记不一致，已保留进度，请到「数据与恢复」核对')
  if (revision !== entry.revision) {
    if (revision === entry.revision - 1 && rating === entry.lastAction) return entry
    throw new Error('该题已经更新，请重新打开')
  }
  // 标记也会留下持久进度。只在用户实际操作时记录从登记原文读到的归属。
  entry.notePath = card.notePath
  ;(learning.cards ||= {})[card.cardId] = entry
  if (rating === 'pause' || rating === 'resume') entry.paused = rating === 'pause'
  else if (rating === 'pin' || rating === 'unpin') entry.pin = rating === 'pin'
  else if (rating === 'skip') entry.skipDay = dateKey(now)
  else {
    const streak = rating === 'easy' ? (entry.streak || 0) + 1 : 0
    const days = rating === 'again' ? 1 : rating === 'hard' ? 2 : [3, 7, 16, 35][Math.min(3, streak - 1)]
    Object.assign(entry, {
      streak,
      lastAt: now,
      rating,
      due: offset(now, days),
      attempts: entry.attempts + 1,
    })
    ;(learning.sessions ||= []).push({ cardId: card.cardId, notePath: card.notePath, at: now, rating })
  }
  entry.lastAction = rating
  entry.revision++
  return entry
}

export function deck(pool, learning = {}, now = Date.now(), { more = false, all = false, limit = 3 } = {}) {
  const day = dateKey(now)
  const mapped = pool.map((item) => {
    const current = learning.cards?.[item.cardId]
    return {
      ...item,
      contentRevision: item.contentRevision || cardContentRevision(item),
      revision: 0,
      due: item.review?.due || day,
      ...current,
      // 进度只能补充排期，不能把卡片指向另一篇笔记。
      notePath: item.notePath,
    }
  })
  const done = mapped.filter((c) => c.lastAt && dateKey(c.lastAt) === day).length
  const due = mapped.filter((c) => !c.paused && c.skipDay !== day && c.due <= day)
  const urgency = (c) => (c.rating === 'again' ? 3 : c.lastAt ? 2 : 1) + (c.pin ? 3 : 0)
  due.sort(
    (a, b) => urgency(b) - urgency(a) || a.due.localeCompare(b.due) || a.cardId.localeCompare(b.cardId)
  )
  const cards = []
  const visited = new Set(),
    subjects = new Set()
  const take = more ? limit : Math.max(0, limit - done)
  for (const pass of [0, 1, 2])
    for (const c of due) {
      if (cards.length >= take) break
      if (cards.includes(c) || (pass < 2 && visited.has(c.notePath)) || (!pass && subjects.has(c.subject)))
        continue
      visited.add(c.notePath)
      subjects.add(c.subject)
      cards.push(c)
    }
  return { cards: all ? mapped : cards, done, more: due.length > cards.length, total: pool.length }
}

export function recap(history, learning = {}, period = 'week', now = Date.now()) {
  const current = new Date(now)
  const { year, week } = isoWeek(current)
  const label =
    period === 'year'
      ? dateKey(now).slice(0, 4)
      : period === 'month'
        ? dateKey(now).slice(0, 7)
        : weekLabel(year, week)
  const belongs = (at) => {
    const d = new Date(at)
    if (!Number.isFinite(d.getTime())) return false
    if (period !== 'week') return dateKey(d).startsWith(label)
    const w = isoWeek(d)
    return w.year === year && w.week === week
  }
  const valid = history.filter(eligible)
  const rows = valid.filter((row) => belongs(row.createdAt))
  const revisited = valid.filter((row) =>
    learning.notes?.[noteKey(row)]?.readDays?.some((day) => belongs(day + 'T12:00:00'))
  )
  const attempts = (learning.sessions || []).filter(
    (e) => belongs(e.at) && valid.some((r) => r.notePath === e.notePath)
  )
  const counts = new Map(),
    concepts = new Map()
  for (const row of rows) {
    counts.set(row.subject, (counts.get(row.subject) || 0) + 1)
    for (const name of row.concepts || []) concepts.set(name, (concepts.get(name) || 0) + 1)
  }
  const popular = (map) => [...map].sort((a, b) => b[1] - a[1])
  const earlier = valid.filter((row) => row.createdAt < now && !belongs(row.createdAt))
  const picks = rows
    .slice()
    .sort(
      (a, b) => Number(!!learning.notes?.[noteKey(b)]?.star) - Number(!!learning.notes?.[noteKey(a)]?.star)
    )
    .slice(0, 5)
  return {
    label,
    rows,
    picks,
    back: earlier[0],
    revisited,
    attempts: attempts.length,
    subjects: popular(counts),
    newSubjects: [...counts.keys()].filter((s) => !earlier.some((r) => r.subject === s)),
    concepts: popular(concepts)
      .filter(([, n]) => n > 1)
      .slice(0, 12),
  }
}
