/**
 * seen-core · E5 合集分批导入：纯函数与内存预览存储
 *
 * 只做输入校验、条目映射、分页与状态判定，不读文件、不写 state，不接触网络。
 * 控制器在 core/lib/index.js 里接线：预览拉取由现有 bilibili.fetchView /
 * youtube.fetchYoutubePlaylist 完成。
 */
import { randomBytes } from 'node:crypto'
import { buildBiliDisplayTitle, cleanBiliTitle, extractBvid } from './bilibili.js'
import { extractYoutubeId, videoIdentity } from './source.js'

export const COLLECTION_PREVIEW_TTL_MS = 10 * 60 * 1000
export const COLLECTION_PREVIEW_MAX = 20
export const COLLECTION_MAX_ITEMS = 200
export const COLLECTION_PAGE_SIZE_DEFAULT = 20
export const COLLECTION_PAGE_SIZE_MAX = 50
export const COLLECTION_ENQUEUE_BATCH_MAX = 20

export const COLLECTION_ACTIVE_TASK_STATES = Object.freeze(['queued', 'preparing', 'ready-to-commit', 'committing'])
const ACTIVE_TASK_STATES = new Set(COLLECTION_ACTIVE_TASK_STATES)

export const COLLECTION_ERROR_MESSAGES = Object.freeze({
  'invalid-input': '请输入要预览的合集链接',
  'invalid-page': '分页参数无效',
  'invalid-index': '所选条目无效，请重新选择',
  'not-a-collection': '这不是可以分批导入的合集',
  'collection-too-large': '合集条目超过 200 条，暂不支持分批导入',
  'collection-preview-expired': '预览已过期，请重新获取合集信息',
  'collection-entry-unavailable': '所选条目已收录、已移出或在队列中，请重新预览后再选',
  'collection-fetch-failed': '暂时无法读取合集信息，请稍后重试',
  'collection-internal': '合集导入暂时不可用，请稍后重试',
})

/** E5 统一错误对象：四字段，error 必须等于 message。 */
export function collectionError(code, message = COLLECTION_ERROR_MESSAGES[code] || '合集导入暂时不可用，请稍后重试') {
  return { ok: false, code, message, error: message }
}

const YOUTUBE_PLAYLIST_ID_RE = /^[A-Za-z0-9_-]{1,128}$/

function isAllowedYoutubeHost(hostname) {
  const host = String(hostname || '').toLowerCase()
  if (host === 'youtube.com' || host === 'youtube-nocookie.com') return true
  return host.endsWith('.youtube.com') || host.endsWith('.youtube-nocookie.com')
}

/**
 * 校验并规范合集输入。返回 { ok:true, source, bvid|playlistId, sourceUrl } 或 invalid-input 错误。
 * B 站只看可识别的 BV 号（?p=N 不缩小范围）；YouTube 必须 new URL 严格白名单解析。
 */
export function parseCollectionInput(rawUrl) {
  if (typeof rawUrl !== 'string') return collectionError('invalid-input')
  const raw = rawUrl.trim()
  if (!raw || raw.length > 2048 || /[\u0000-\u001f\u007f]/.test(raw)) return collectionError('invalid-input')

  const bvid = extractBvid(raw)
  if (bvid) {
    return { ok: true, source: 'bilibili', bvid, sourceUrl: 'https://www.bilibili.com/video/' + bvid }
  }

  let parsed
  try { parsed = new URL(raw) } catch { return collectionError('invalid-input') }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return collectionError('invalid-input')
  if (parsed.username || parsed.password) return collectionError('invalid-input')
  if (!isAllowedYoutubeHost(parsed.hostname)) return collectionError('invalid-input')
  const list = parsed.searchParams.get('list')
  if (!list || !YOUTUBE_PLAYLIST_ID_RE.test(list)) return collectionError('invalid-input')
  return { ok: true, source: 'youtube', playlistId: list, sourceUrl: 'https://www.youtube.com/playlist?list=' + list }
}

/** 校验 YouTube 播放列表 id（只允许协议规定的字符集与长度）。 */
export function isYoutubePlaylistId(value) {
  return typeof value === 'string' && YOUTUBE_PLAYLIST_ID_RE.test(value)
}

function toDurationSec(value) {
  if (value == null || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

/**
 * 用 fetchView 的返回值生成 B 站多 P 合集条目（保持 pages 原序）。
 * 少于 2 条 / 超过 200 条返回固定 409 错误对象。
 */
export function buildBilibiliCollection(view, { bvid = '', sourceUrl = '' } = {}) {
  const pages = Array.isArray(view?.pages) ? view.pages : []
  if (pages.length < 2) return collectionError('not-a-collection')
  if (pages.length > COLLECTION_MAX_ITEMS) return collectionError('collection-too-large')
  const seriesTitle = String(view?.title || '')
  const cleanTitle = cleanBiliTitle(seriesTitle) || seriesTitle.trim()
  const cleanBvid = bvid || String(view?.bvid || '')
  const items = pages.map((page, offset) => {
    const pageNo = Number(page?.page) || offset + 1
    const part = page?.part == null ? '' : String(page.part)
    return {
      index: offset + 1,
      identity: videoIdentity({ source: 'bilibili', bvid: cleanBvid, page: pageNo }),
      source: 'bilibili',
      status: 'new',
      title: buildBiliDisplayTitle({ seriesTitle: view?.title, part, page: pageNo }),
      durationSec: toDurationSec(page?.duration),
      page: pageNo,
      part,
      url: 'https://www.bilibili.com/video/' + cleanBvid + '?p=' + pageNo,
    }
  })
  return {
    ok: true,
    source: 'bilibili',
    title: cleanTitle,
    sourceUrl: sourceUrl || ('https://www.bilibili.com/video/' + cleanBvid),
    total: items.length,
    items,
  }
}

function youtubeEntryVideoId(entry) {
  if (!entry || typeof entry !== 'object') return ''
  const rawIds = [entry.videoId, entry.id]
  for (const candidate of rawIds) {
    if (typeof candidate === 'string' && /^[A-Za-z0-9_-]{11}$/.test(candidate.trim())) return candidate.trim()
  }
  for (const candidate of [entry.webpage_url, entry.url]) {
    if (typeof candidate === 'string' && candidate) {
      const id = extractYoutubeId(candidate)
      if (id && /^[A-Za-z0-9_-]{11}$/.test(id)) return id
    }
  }
  return ''
}

/**
 * 用 YouTube playlist 枚举结果生成条目（entries 原序；缺 videoId 的位置是 unavailable）。
 */
export function buildYoutubeCollection(payload, { sourceUrl = '' } = {}) {
  const entries = Array.isArray(payload?.entries) ? payload.entries : []
  if (entries.length < 2) return collectionError('not-a-collection')
  if (entries.length > COLLECTION_MAX_ITEMS) return collectionError('collection-too-large')
  const items = entries.map((entry, offset) => {
    const videoId = youtubeEntryVideoId(entry)
    const title = entry && typeof entry === 'object' && entry.title != null ? String(entry.title).trim() : ''
    if (!videoId) {
      return { index: offset + 1, identity: '', source: 'youtube', status: 'unavailable', title, durationSec: null, page: null, part: null, url: '' }
    }
    return {
      index: offset + 1,
      identity: videoIdentity({ source: 'youtube', videoId }),
      source: 'youtube',
      status: 'new',
      title,
      durationSec: toDurationSec(entry?.duration ?? entry?.duration_seconds),
      page: null,
      part: null,
      url: 'https://www.youtube.com/watch?v=' + videoId,
    }
  })
  return {
    ok: true,
    source: 'youtube',
    title: String(payload?.title || '').trim(),
    sourceUrl,
    total: items.length,
    items,
  }
}

function rowIsActiveCollected(row, identity) {
  if (!row || !row.notePath) return false
  if (row.status === 'failed' || row.status === 'incomplete') return false
  return videoIdentity(row) === identity
}

/**
 * 每次读预览页现算的状态标注。不修改入参，返回新数组：
 * unavailable / duplicate 优先；否则 collected > removed > queued > new。
 */
export function annotateCollectionItems(items, { history = [], removed = [], listTasks = [], keyOf = null } = {}) {
  const list = Array.isArray(items) ? items : []
  const firstBy = new Map()
  for (const item of list) {
    if (!item || item.status === 'unavailable' || !item.identity) continue
    if (!firstBy.has(item.identity)) firstBy.set(item.identity, item.index)
  }
  const queueKey = typeof keyOf === 'function' ? keyOf : (item) => {
    const identity = String(item?.identity || '')
    const match = /^bilibili:(.+):p(\d+)$/.exec(identity)
    if (!match) return identity
    return Number(match[2]) === 1 ? 'bvid:' + match[1] : 'bvid:' + match[1] + ':p' + match[2]
  }
  return list.map((item) => {
    const base = { ...item }
    if (!item || item.status === 'unavailable' || !item.identity) return { ...base, status: 'unavailable' }
    const first = firstBy.get(item.identity)
    if (first !== item.index) return { ...base, status: 'duplicate', duplicateOf: first }
    if (history.some((row) => rowIsActiveCollected(row, item.identity))) return { ...base, status: 'collected' }
    if (Array.isArray(removed) && removed.some((row) => row && videoIdentity(row) === item.identity)) return { ...base, status: 'removed' }
    let key = ''
    try { key = queueKey(item) } catch { key = '' }
    if (key && Array.isArray(listTasks) && listTasks.some((task) => task && task.key === key && ACTIVE_TASK_STATES.has(task.state))) return { ...base, status: 'queued' }
    return { ...base, status: 'new' }
  })
}

/** page/pageSize 解析与越界校验；成功返回分页元数据。 */
export function collectionPageInfo(total, pageInput, pageSizeInput) {
  const parse = (value, fallback) => {
    if (value === undefined || value === null || value === '') return fallback
    if (typeof value === 'number') return Number.isInteger(value) && Number.isFinite(value) ? value : NaN
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim())
    return NaN
  }
  const page = parse(pageInput, 1)
  const pageSize = parse(pageSizeInput, COLLECTION_PAGE_SIZE_DEFAULT)
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > COLLECTION_PAGE_SIZE_MAX) return collectionError('invalid-page')
  const totalPages = Math.max(1, Math.ceil(Number(total || 0) / pageSize))
  if (page > totalPages) return collectionError('invalid-page')
  return { ok: true, page, pageSize, totalPages, hasMore: page < totalPages }
}

export function normalizeCollectionIndexes(indexes, total) {
  if (!Array.isArray(indexes) || indexes.length < 1 || indexes.length > COLLECTION_ENQUEUE_BATCH_MAX) return collectionError('invalid-index')
  const seen = new Set()
  for (const value of indexes) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > total || seen.has(value)) return collectionError('invalid-index')
    seen.add(value)
  }
  return { ok: true, indexes: [...seen].sort((a, b) => a - b) }
}

/** 进程内预览缓存：随机 128 位 previewId、TTL、最多 20 项逐出最旧。不持久化。 */
export function createCollectionPreviewStore({ now = Date.now, ttlMs = COLLECTION_PREVIEW_TTL_MS, max = COLLECTION_PREVIEW_MAX } = {}) {
  const entries = new Map()
  function purge() {
    const current = now()
    for (const [id, entry] of entries) {
      if (entry.expiresAt <= current) entries.delete(id)
    }
  }
  return {
    put({ source, title, sourceUrl, items }) {
      purge()
      while (entries.size >= max) entries.delete(entries.keys().next().value)
      let previewId = ''
      do { previewId = randomBytes(16).toString('hex') } while (entries.has(previewId))
      const expiresAt = now() + ttlMs
      const record = { previewId, source, title, sourceUrl, total: items.length, items, expiresAt }
      entries.set(previewId, record)
      return record
    },
    get(previewId) {
      purge()
      const entry = entries.get(previewId)
      if (!entry) return null
      if (entry.expiresAt <= now()) { entries.delete(previewId); return null }
      return entry
    },
    delete(previewId) { entries.delete(previewId) },
    clear() { entries.clear() },
    size() { purge(); return entries.size },
  }
}
