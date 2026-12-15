/**
 * 概念归一与跨笔记关联。
 *
 * 目标：同一概念在不同视频里叫法不同（如「责任前置」「责任前置原则」），
 * 用归一键把它们对齐，再据此生成笔记间的双链。
 */

import { videoIdentity } from './source.js'

// 去掉空白与普通标点，保留技术词里有意义的 +、#、.（C++ / C# / Node.js 不与 C、Nodejs 撞键）
const PUNCT = /[\s\u3000·・,，。;；:：!！?？'"“”‘’()（）\[\]【】《》<>/\\|^*~`_\-]+/g

/** 概念的归一键：去普通标点空白、统一小写，保留有意义的 +/#/.。 */
export function conceptKey(name) {
  const text = typeof name === 'string' ? name : String(name?.displayName ?? name?.name ?? '')
  return text.replace(PUNCT, '').toLowerCase()
}

/** 概念条目既可能是字符串，也可能是 { name }，统一取名字。 */
export function conceptNameOf(item) {
  if (typeof item === 'string') return item.trim()
  return String(item?.displayName ?? item?.name ?? '').trim()
}

function toNames(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const result = []
  for (const item of list) {
    const name = conceptNameOf(item)
    const key = conceptKey(name)
    if (!name || !key || seen.has(key)) continue
    seen.add(key)
    result.push(name)
  }
  return result
}

/** 一个概念的全部称呼（正名 + 别名）的归一键。 */
function conceptKeysOf(item) {
  if (typeof item === 'string') {
    const key = conceptKey(item)
    return key ? [key] : []
  }
  const names = [item?.name, ...(Array.isArray(item?.aliases) ? item.aliases : [])]
  const keys = []
  for (const name of names) {
    const key = conceptKey(name)
    if (key) keys.push(key)
  }
  return keys
}

function sameVideo(a = {}, b = {}) {
  if (a.bvid && b.bvid) {
    return videoIdentity(a) === videoIdentity(b)
  }
  if (a.videoId && b.videoId) return a.videoId === b.videoId && (!a.source || !b.source || a.source === b.source)
  if (a.url && b.url) return a.url === b.url
  return Boolean(a.title && b.title && a.title === b.title)
}

/**
 * 找出与当前视频相关的历史笔记。
 * 打分：共同概念 ×2 + 共同关键词 ×1，按分数取前 limit 条。
 */
export function findRelatedVideos(current = {}, videos = [], options = {}) {
  const limit = Number.isFinite(options.limit) && options.limit > 0 ? Math.floor(options.limit) : 5
  const currentConcepts = toNames(current.concepts)
  const currentKeywords = toNames(current.keywords)
  const conceptKeys = new Set((Array.isArray(current.concepts) ? current.concepts : []).flatMap(conceptKeysOf))
  const keywordKeys = new Set(currentKeywords.map(conceptKey))
  if (conceptKeys.size === 0 && keywordKeys.size === 0) return []

  const scored = []
  for (const video of Array.isArray(videos) ? videos : []) {
    if (!video || sameVideo(current, video)) continue
    const sharedConcepts = toNames(video.concepts).filter((name) => conceptKeys.has(conceptKey(name)))
    const sharedKeywords = toNames(video.keywords).filter((name) => keywordKeys.has(conceptKey(name)))
    const score = sharedConcepts.length * 2 + sharedKeywords.length
    if (score <= 0) continue
    const parts = []
    if (sharedConcepts.length > 0) parts.push('共同概念：' + sharedConcepts.slice(0, 3).join('、'))
    if (sharedKeywords.length > 0) parts.push('共同关键词：' + sharedKeywords.slice(0, 3).join('、'))
    scored.push({
      title: String(video.title ?? ''),
      notePath: String(video.notePath ?? ''),
      subject: String(video.subject ?? ''),
      score,
      reason: parts.join('；'),
    })
  }
  scored.sort((a, b) => b.score - a.score || String(b.title).localeCompare(String(a.title)))
  return scored.slice(0, limit)
}

/** 概念 → 出现过的视频（供概念索引页使用）。 */
export function buildConceptIndex(videos = []) {
  const map = new Map()
  for (const video of Array.isArray(videos) ? videos : []) {
    if (!video) continue
    for (const name of toNames(video.concepts)) {
      const key = conceptKey(name)
      if (!key) continue
      if (!map.has(key)) map.set(key, { name, videos: [] })
      map.get(key).videos.push({
        title: String(video.title ?? ''),
        notePath: String(video.notePath ?? ''),
        subject: String(video.subject ?? ''),
      })
    }
  }
  return [...map.values()].sort((a, b) => b.videos.length - a.videos.length || a.name.localeCompare(b.name))
}

function splitTableCells(line) {
  let text = line.trim()
  if (text.startsWith('|')) text = text.slice(1)
  if (text.endsWith('|')) text = text.slice(0, -1)
  const cells = []
  let cell = ''
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\' && text[i + 1] === '|') {
      cell += '|'
      i += 1
    } else if (text[i] === '|') {
      cells.push(cell.trim())
      cell = ''
    } else cell += text[i]
  }
  cells.push(cell.trim())
  return cells
}

/**
 * 从 format 5 的「核心概念与术语」表重建 conceptDetails。
 * 换机恢复只带 concepts 名字，aliases / brief 在这里回到原文派生出来，不改任何文件。
 */
export function parseConceptDetails(markdown, concepts = null) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n')
  const head = lines.findIndex((line) => /^##\s+(?:\d+\s+)?核心概念与术语\s*$/.test(line))
  if (head < 0) return []
  const parsed = []
  for (let i = head + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) break
    if (!lines[i].trim().startsWith('|')) continue
    const cells = splitTableCells(lines[i])
    if (cells.length < 2 || !cells[0] || /^[-: ]+$/.test(cells[0].replaceAll('|', ''))) continue
    if (cells[0].includes('概念') && cells[1].includes('解释')) continue
    let name = cells[0].trim()
    const aliases = []
    const open = name.lastIndexOf('（')
    if (open > 0 && name.endsWith('）')) {
      const inner = name.slice(open + 1, -1).trim()
      if (inner) for (const alias of inner.split('、').map((x) => x.trim()).filter(Boolean)) aliases.push(alias)
      name = name.slice(0, open).trim()
    }
    if (!name) continue
    const brief = cells[1].trim() === '—' ? '' : cells[1].trim()
    parsed.push({ name, brief, aliases })
  }
  if (concepts == null) return parsed
  const byKey = new Map()
  for (const item of parsed) {
    for (const name of [item.name, ...item.aliases]) {
      const key = conceptKey(name)
      if (key && !byKey.has(key)) byKey.set(key, item)
    }
  }
  const result = []
  const seen = new Set()
  for (const name of toNames(concepts)) {
    const key = conceptKey(name)
    const item = byKey.get(key)
    if (!item || seen.has(key)) continue
    seen.add(key)
    result.push(item)
  }
  return result
}

/** 给换机恢复的 history 行补回派生概念细节；已有细节时原样返回。 */
export function hydrateConceptDetails(row, markdown) {
  if (Array.isArray(row?.conceptDetails) && row.conceptDetails.length) return row
  const details = parseConceptDetails(markdown, row?.concepts)
  return details.length ? { ...row, conceptDetails: details } : row
}
