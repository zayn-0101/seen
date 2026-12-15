/**
 * seen-core · B 站内容抓取
 *
 * 纯 ESM、零运行时依赖。只使用 Node 内置的 fetch（Node 18+）。
 *
 * 抓取链路：
 *   ref（BV/URL/短链/标题）→ resolveVideoInput → searchVideo（必要时）
 *   → fetchView（分 P 选择 cid）→ fetchSubtitle / fetchDanmaku / fetchComments
 *
 * 约定：
 *  - 所有请求带 BILI_UA、Referer、buvid3 Cookie；
 *  - 10s 超时、2 次重试；HTML 响应视为风控失败；
 *  - fetchContent 内部捕获所有异常，永不抛出。
 */

import { normalizePublishedAt } from './dates.js'
import { metadataNoteGate, METADATA_GATE } from './note-gate.js'
import { abortSignalWithTimeout, isCancelledError, throwIfCancelled, toCancelledError } from './whisper.js'

export const BILI_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

export const BILI_REFERER = 'https://www.bilibili.com/'

const BILI_API = 'https://api.bilibili.com'
const DEFAULT_TIMEOUT_MS = 10000
const DEFAULT_RETRIES = 2
const DANMAKU_MAX_BYTES = 5 * 1024 * 1024
const DANMAKU_MAX_ITEMS = 150
const SEARCH_MIN_SIMILARITY = 0.5
const BUVID_FAILURE_TTL_MS = 5 * 60 * 1000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function sleepWithSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(toCancelledError(signal.reason)); return }
    const timer = setTimeout(() => { cleanup(); resolve() }, ms)
    const onAbort = () => { clearTimeout(timer); cleanup(); reject(toCancelledError(signal.reason)) }
    const cleanup = () => signal?.removeEventListener?.('abort', onAbort)
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

function rethrowIfCancelled(error, signal) {
  if (isCancelledError(error)) throw error
  if (signal?.aborted) throw toCancelledError(signal.reason)
}

/* ------------------------------------------------------------------ */
/* 文本 / URL 工具                                                      */
/* ------------------------------------------------------------------ */

export function decodeXml(input) {
  return String(input ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try { return String.fromCodePoint(parseInt(hex, 16)) } catch { return '' }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try { return String.fromCodePoint(parseInt(dec, 10)) } catch { return '' }
    })
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/gi, (_, name) => {
      const map = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
      return map[String(name).toLowerCase()] ?? ''
    })
}

export function stripHtml(input) {
  return decodeXml(
    String(input ?? '')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]*>/g, '')
  )
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\s*\n\s*/g, ' ')
    .trim()
}

function pickUrl(input) {
  const text = String(input ?? '')
  const direct = text.match(/https?:\/\/[^\s<>"'）)】。，；！？]+/i)
  if (direct) return direct[0]
  const bili = text.match(/(?:www\.|m\.)?bilibili\.com\/video\/[^\s<>"'）)】。，；！？]+/i)
  if (bili) return 'https://' + bili[0]
  const bangumi = text.match(/(?:www\.|m\.)?bilibili\.com\/bangumi\/play\/ep\d+[^\s<>"'）)】。，；！？]*/i)
  if (bangumi) return 'https://' + bangumi[0]
  const short = text.match(/(?:www\.)?b23\.tv\/[^\s<>"'）)】。，；！？]+/i)
  if (short) return 'https://' + short[0]
  return ''
}

function isShortUrl(url) {
  return /^(?:https?:\/\/)?(?:www\.)?b23\.tv\//i.test(String(url ?? ''))
}

function canonicalVideoUrl(bvid, p = 1) {
  const page = Number.isInteger(Number(p)) && Number(p) > 1 ? Number(p) : 1
  return 'https://www.bilibili.com/video/' + bvid + (page > 1 ? '?p=' + page : '')
}

/** 番剧/影视单集的规范播放页（去掉 trackid 等追踪参数）。 */
export function canonicalBangumiUrl(epId) {
  const id = String(epId ?? '').replace(/\D/g, '')
  return id ? 'https://www.bilibili.com/bangumi/play/ep' + id : ''
}

/**
 * 从链接/文本中解析 B 站番剧/影视的 ep 号。
 * 支持 /bangumi/play/ep737919、b23.tv/ep737919、?ep_id=737919、裸 ep737919。
 * 季页面（/bangumi/play/ss...）不是单集，返回 null。
 */
export function extractBangumiEpId(input) {
  const text = String(input ?? '').trim()
  if (!text) return null
  const patterns = [
    /\/bangumi\/play\/ep(\d{1,12})(?![0-9])/i,
    /b23\.tv\/ep(\d{1,12})(?![0-9])/i,
    /[?&]ep_id=(\d{1,12})(?![0-9])/i,
    /^ep(\d{1,12})$/i,
  ]
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (match) return match[1]
  }
  return null
}

/** B 站视频页：普通 BV 视频或番剧/影视 ep 单集。 */
export function isBilibiliVideoUrl(input) {
  return Boolean(extractBvid(input) || extractBangumiEpId(input))
}

/**
 * 从 PGC season 响应里找到指定 ep（主集或 section 里的短片/预告）。
 * 纯函数，便于测试。
 */
export function findBangumiEpisode(payload, epId) {
  const target = String(epId ?? '').trim()
  if (!target) return null
  const result = payload?.result && typeof payload.result === 'object'
    ? payload.result
    : payload?.data?.result && typeof payload.data.result === 'object'
      ? payload.data.result
      : null
  if (!result) return null

  const groups = []
  if (Array.isArray(result.episodes)) groups.push(result.episodes)
  for (const key of ['section', 'sections']) {
    if (!Array.isArray(result[key])) continue
    for (const section of result[key]) {
      if (Array.isArray(section?.episodes)) groups.push(section.episodes)
    }
  }
  for (const group of groups) {
    for (const ep of group) {
      if (!ep) continue
      const id = String(ep.ep_id ?? ep.id ?? '')
      if (id === target) return ep
    }
  }
  return null
}

function normalizeBangumiEpisode(payload, epId) {
  const ep = findBangumiEpisode(payload, epId)
  if (!ep) return null
  const id = String(ep.ep_id ?? ep.id ?? epId).replace(/\D/g, '')
  const bvid = extractBvid(ep.bvid) || String(ep.bvid ?? '').trim()
  const rawDuration = toNumber(ep.duration)
  const stat = ep.stat && typeof ep.stat === 'object' ? ep.stat : {}
  const showTitle = stripHtml(ep.show_title || ep.long_title || ep.title || '')
  const genre = Number(payload?.result?.type ?? payload?.data?.result?.type) === 3 ? 'documentary' : ''
  return {
    epId: id,
    bvid,
    aid: toNumber(ep.aid),
    cid: toNumber(ep.cid),
    title: showTitle,
    showTitle,
    seasonTitle: stripHtml(payload?.result?.title || payload?.data?.result?.title || ''),
    genre,
    category: genre === 'documentary' ? '纪录片' : '',
    // PGC 的 duration 是毫秒；正常视频的 duration 是秒，调用方优先用 fetchView。
    duration: rawDuration && rawDuration > 0 ? Math.round(rawDuration / 1000) : 0,
    publishedAt: normalizePublishedAt(ep.pub_time),
    stat: {
      ...stat,
      danmaku: toNumber(stat.danmakus) ?? toNumber(stat.danmaku),
      reply: toNumber(stat.reply),
      view: toNumber(stat.play) ?? toNumber(stat.view),
    },
    url: canonicalBangumiUrl(id),
  }
}

/** 用 ep 号查 PGC season，拿到 bvid/aid/cid 后复用普通视频的抓取链路。失败返回 null。 */
export async function resolveBangumiEpisode(epId, { signal } = {}) {
  const id = String(epId ?? '').trim()
  if (!id) return null
  try {
    const data = await biliFetch(
      BILI_API + '/pgc/view/web/season?ep_id=' + encodeURIComponent(id),
      { signal }
    )
    if (data?.code !== 0) return null
    return normalizeBangumiEpisode(data, id)
  } catch (error) {
    rethrowIfCancelled(error, signal)
    return null
  }
}

function toNumber(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/* ------------------------------------------------------------------ */
/* URL / BV 解析                                                        */
/* ------------------------------------------------------------------ */

/**
 * 从任意输入中解析 BVID。
 * 支持裸 BV 号、/video/BV...、bvid=BV... 等；短链返回 null（需 resolveVideoInput 跟随重定向）。
 */
export function extractBvid(input) {
  const text = String(input ?? '')
  if (!text) return null
  const match = text.match(/(?:^|[^0-9A-Za-z])(BV[0-9A-Za-z]{10})(?![0-9A-Za-z])/i)
  if (!match) return null
  return 'BV' + match[1].slice(2)
}

/** 解析分 P 参数（?p=2 / &page=2），默认 1。 */
export function extractPage(input) {
  return explicitPage(input) || 1
}

/** 原文未注明分 P 时保留缺省，调用方才能区分第一集与未记录。 */
export function explicitPage(input) {
  const text = String(input ?? '')
  const query = text.match(/[?&](?:p|page)=(\d{1,4})(?:[&#]|$)/i)
  if (query) {
    const n = Number(query[1])
    if (Number.isInteger(n) && n > 0) return n
    return 1
  }
  const path = text.match(/\/p(\d{1,4})(?:\/|$)/i)
  if (path) {
    const n = Number(path[1])
    if (Number.isInteger(n) && n > 0) return n
  }
  return null
}

function extractAvId(input) {
  const text = String(input ?? '')
  const match = text.match(/(?:^|\/|video\/|av)(?:av)?(\d{1,12})(?![0-9])/i)
  if (!match) return null
  // 避免把普通标题中的数字误判成 av 号：只在纯 av 输入或 /video/av 链接里接受
  if (/^av\d+$/i.test(text.trim())) return match[1]
  if (/\/video\/av\d+/i.test(text)) return match[1]
  return null
}

async function expandShortUrl(url, signal) {
  throwIfCancelled(signal)
  const requestSignal = abortSignalWithTimeout(signal, DEFAULT_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': BILI_UA,
        Referer: BILI_REFERER,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      signal: requestSignal,
    })
    const finalUrl = typeof res?.url === 'string' && res.url ? res.url : url
    // 最终 URL 已含 BV 或番剧 ep 时无需读取 HTML 正文
    if (extractBvid(finalUrl) || extractBangumiEpId(finalUrl)) return { url: finalUrl, text: '' }
    let text = ''
    try { text = await readResponseText(res) } catch (error) { rethrowIfCancelled(error, signal); text = '' }
    return { url: finalUrl, text }
  } catch (error) {
    rethrowIfCancelled(error, signal)
    return {}
  }
}

async function avToBvid(aid, signal) {
  try {
    const data = await biliFetch(
      BILI_API + '/x/web-interface/view?aid=' + encodeURIComponent(String(aid)),
      { signal }
    )
    if (data?.code === 0 && data?.data?.bvid) return String(data.data.bvid)
  } catch (error) {
    rethrowIfCancelled(error, signal)
    /* 降级 */
  }
  return null
}

/**
 * 解析视频输入：裸 BV / 完整 URL / b23.tv 短链 / 纯标题。
 * 永不抛错；无法识别时返回 { title } 或 {}。
 */
export async function resolveVideoInput(ref, { signal } = {}) {
  try {
    throwIfCancelled(signal)
    let raw = ''
    if (typeof ref === 'string') raw = ref.trim()
    else if (ref && typeof ref === 'object') {
      raw = String(ref.url ?? ref.ref ?? ref.title ?? '').trim()
    }
    if (!raw) return {}

    let url = pickUrl(raw)
    if (url && isShortUrl(url)) {
      const expanded = await expandShortUrl(url, signal)
      if (expanded.url && (extractBvid(expanded.url) || extractBangumiEpId(expanded.url))) url = expanded.url
      else if (expanded.text && (extractBvid(expanded.text) || extractBangumiEpId(expanded.text))) url = expanded.text
    }

    const source = url || raw
    const bangumiEpId = extractBangumiEpId(source) || extractBangumiEpId(raw)
    if (bangumiEpId) {
      const bangumi = await resolveBangumiEpisode(bangumiEpId, { signal })
      if (bangumi?.bvid) {
        return { bvid: bangumi.bvid, aid: bangumi.aid, cid: bangumi.cid, p: 1, url: bangumi.url, title: bangumi.title || '', bangumi }
      }
      return {
        p: 1,
        url: bangumi?.url || canonicalBangumiUrl(bangumiEpId),
        title: bangumi?.title || '',
        bangumi,
      }
    }

    let bvid = extractBvid(source) || extractBvid(raw)
    const p = extractPage(url || raw)

    if (!bvid) {
      const avId = extractAvId(source)
      if (avId) {
        const converted = await avToBvid(avId, signal)
        if (converted) bvid = converted
      }
    }

    if (bvid) return { bvid, p, url: canonicalVideoUrl(bvid, p) }
    if (url) return { p, url }
    const title = cleanBiliTitle(raw)
    return title ? { title } : {}
  } catch (error) {
    rethrowIfCancelled(error, signal)
    return {}
  }
}

/** 清洗视频标题：去 HTML、去浏览器/平台后缀、压缩空白。 */
const TITLE_SUFFIXES = [
  ' - Google Chrome', ' - Microsoft Edge', ' - Mozilla Firefox', ' - Safari',
  ' - Chromium', ' - Opera', ' - Brave', ' - Internet Explorer', ' - Arc',
  ' - 谷歌浏览器', ' - 微软 Edge', ' - 火狐浏览器', ' - 360极速浏览器',
  '_哔哩哔哩_bilibili', '_哔哩哔哩', ' - 哔哩哔哩', ' - bilibili', '-bilibili',
  ' - Bilibili', '_bilibili', ' - 哔哩哔哩弹幕视频网',
  ' - YouTube', ' - 优酷', ' - 爱奇艺', ' - 腾讯视频', ' - 芒果TV',
  ' - 抖音', ' - 快手', ' - 夸克', ' - Quark',
]

export function cleanBiliTitle(raw) {
  let title = stripHtml(String(raw ?? ''))
  let changed = true
  while (changed) {
    changed = false
    const lower = title.toLowerCase()
    for (const suffix of TITLE_SUFFIXES) {
      if (lower.endsWith(suffix.toLowerCase())) {
        title = title.slice(0, title.length - suffix.length).trim()
        changed = true
        break
      }
    }
  }
  return title.replace(/\s+/g, ' ').trim()
}

/** 多 P 视频的展示标题：P1 保持系列名，P2+ 追加分 P 名。 */
export function buildBiliDisplayTitle({ seriesTitle = '', part = '', page = 1 } = {}) {
  const series = cleanBiliTitle(seriesTitle)
  const partName = cleanBiliTitle(part)
  const pageNum = Number(page)
  if (pageNum > 1 && partName && partName !== series) {
    return (series ? series + ' - ' : '') + 'P' + pageNum + ' ' + partName
  }
  return series || partName
}

/* ------------------------------------------------------------------ */
/* 标题相似度                                                           */
/* ------------------------------------------------------------------ */

function normalizeTitle(text) {
  return stripHtml(String(text ?? ''))
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

/**
 * 标题相似度：包含关系直接 1，否则按字符 bigram 的 Dice 系数。
 * 返回 0 ~ 1。
 */
export function titleSimilarity(a, b) {
  const na = normalizeTitle(a)
  const nb = normalizeTitle(b)
  if (!na || !nb) return 0
  if (na === nb) return 1
  if (na.length >= 2 && nb.length >= 2 && (na.includes(nb) || nb.includes(na))) return 1
  if (na.length < 2 || nb.length < 2) return 0

  const bigrams = (s) => {
    const set = new Set()
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2))
    return set
  }
  const A = bigrams(na)
  const B = bigrams(nb)
  if (!A.size || !B.size) return 0
  let intersection = 0
  for (const token of A) if (B.has(token)) intersection++
  return (2 * intersection) / (A.size + B.size)
}

/* ------------------------------------------------------------------ */
/* HTTP 基础                                                            */
/* ------------------------------------------------------------------ */

let cachedBuvid3 = null
let cachedBuvidFetch = null
let cachedBuvidFailure = false
let cachedBuvid3ExpiresAt = 0
let cachedBuvidPromise = null

/** 获取并缓存 buvid3（用于 Cookie 风控）。成功长期缓存；失败只缓存 5 分钟，并发请求共享同一次探测。 */
export async function getBuvid3(signal) {
  throwIfCancelled(signal)
  const fetchRef = globalThis.fetch
  // 若外部替换了全局 fetch（测试常见），缓存失效，避免测试间串值
  if (cachedBuvid3 !== null && cachedBuvidFetch === fetchRef) {
    if (!cachedBuvidFailure || Date.now() < cachedBuvid3ExpiresAt) return cachedBuvid3
  }
  // 带 signal 的调用不加入共享 Promise：任一调用方取消只中止自己的请求。
  if (!signal && cachedBuvidPromise && cachedBuvidPromise.fetchRef === fetchRef) return cachedBuvidPromise.promise
  const entry = { fetchRef, promise: null }
  entry.promise = (async () => {
    let value = ''
    try {
      const res = await fetch(BILI_API + '/x/frontend/finger/spi', {
        headers: {
          'User-Agent': BILI_UA,
          Referer: BILI_REFERER,
          Accept: 'application/json, text/plain, */*',
        },
        signal: abortSignalWithTimeout(signal, DEFAULT_TIMEOUT_MS),
      })
      const text = await readResponseText(res)
      if (!looksLikeHtml(text)) {
        try {
          const json = JSON.parse(text)
          value = typeof json?.data?.b_3 === 'string' ? json.data.b_3 : ''
        } catch {
          value = ''
        }
      }
    } catch (error) {
      rethrowIfCancelled(error, signal)
      value = ''
    }
    cachedBuvid3 = value
    cachedBuvidFetch = fetchRef
    cachedBuvidFailure = !value
    cachedBuvid3ExpiresAt = value ? Infinity : Date.now() + BUVID_FAILURE_TTL_MS
    return value
  })()
  if (!signal) cachedBuvidPromise = entry
  try {
    return await entry.promise
  } finally {
    if (!signal && cachedBuvidPromise === entry) cachedBuvidPromise = null
  }
}

/** 仅测试用：清空 buvid3 缓存状态。 */
export function resetBuvidCache() {
  cachedBuvid3 = null
  cachedBuvidFetch = null
  cachedBuvidFailure = false
  cachedBuvid3ExpiresAt = 0
  cachedBuvidPromise = null
}

async function readResponseText(res) {
  if (typeof res?.text === 'function') return String(await res.text())
  if (typeof res?.json === 'function') return JSON.stringify(await res.json())
  if (typeof res?.arrayBuffer === 'function') {
    return new TextDecoder().decode(await res.arrayBuffer())
  }
  return ''
}

function looksLikeHtml(text) {
  const head = String(text ?? '').slice(0, 1024).trim().toLowerCase()
  return (
    head.startsWith('<!doctype html') ||
    head.startsWith('<html') ||
    /<head[\s>]/.test(head) ||
    (/<body[\s>]/.test(head) && !head.startsWith('<?xml'))
  )
}

/**
 * 带 UA / Referer / buvid3 的 GET 请求。
 * - 默认 JSON；json:false 返回文本
 * - 10s 超时、2 次重试
 * - HTML 响应抛错（视为被风控）
 */
export async function biliFetch(url, options = {}) {
  const {
    json = true,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retries = DEFAULT_RETRIES,
    maxBytes = 0,
    headers: extraHeaders = {},
    signal = null,
  } = options
  throwIfCancelled(signal)
  const buvid3 = await getBuvid3(signal)
  let lastError = null
  for (let attempt = 0; attempt <= retries; attempt++) {
    throwIfCancelled(signal)
    const requestSignal = abortSignalWithTimeout(signal, timeoutMs)
    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': BILI_UA,
          Referer: BILI_REFERER,
          Origin: 'https://www.bilibili.com',
          Accept: json ? 'application/json, text/plain, */*' : 'text/xml,application/xml,text/plain,*/*',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
          ...(buvid3 ? { Cookie: 'buvid3=' + buvid3 } : {}),
          ...extraHeaders,
        },
        signal: requestSignal,
      })
      const status = Number(res?.status ?? 0)
      const ok = typeof res?.ok === 'boolean' ? res.ok : status >= 200 && status < 300
      if (status === 412) throw new Error('B站接口 HTTP 412（风控）')
      if (!ok) throw new Error('B站接口 HTTP ' + (status || 'unknown'))

      const contentType = String(res?.headers?.get?.('content-type') ?? '')
      if (/text\/html/i.test(contentType)) throw new Error('B站接口返回 HTML（可能被风控）')

      const text = await readResponseText(res)
      if (maxBytes > 0 && Buffer.byteLength(text, 'utf8') > maxBytes) {
        throw new Error('B站响应超过 ' + maxBytes + ' 字节上限')
      }
      if (looksLikeHtml(text)) throw new Error('B站接口返回 HTML（可能被风控）')
      if (!json) return text
      try {
        return JSON.parse(text)
      } catch {
        throw new Error('B站接口返回了无法解析的 JSON')
      }
    } catch (error) {
      rethrowIfCancelled(error, signal)
      lastError = error
      if (attempt < retries) await sleepWithSignal(400 * (attempt + 1), signal)
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError ?? 'B站请求失败'))
}

/* ------------------------------------------------------------------ */
/* 搜索 / 视频信息                                                      */
/* ------------------------------------------------------------------ */

function parseTags(value) {
  if (Array.isArray(value)) {
    return [...new Set(value.map((v) => stripHtml(v)).filter(Boolean))].slice(0, 20)
  }
  return [...new Set(String(value ?? '').split(/[,，、]/).map((v) => stripHtml(v)).filter(Boolean))].slice(0, 20)
}

/**
 * 按标题搜索 B 站视频；相似度 < 0.5 返回 null。
 * 返回 { bvid, aid, title, desc, tags, category, categoryId }。
 */
export async function searchVideo(title, { signal } = {}) {
  throwIfCancelled(signal)
  const keyword = String(title ?? '').trim()
  if (!keyword) return null
  const url =
    BILI_API +
    '/x/web-interface/search/type?search_type=video&keyword=' +
    encodeURIComponent(keyword)
  const data = await biliFetch(url, { signal })
  if (data?.code !== 0) throw new Error('B站搜索接口返回 code ' + data?.code)

  const results = Array.isArray(data?.data?.result)
    ? data.data.result.filter((item) => item && item.bvid)
    : []
  if (!results.length) return null

  let best = null
  let bestScore = -1
  for (const item of results.slice(0, 20)) {
    const cleanTitle = stripHtml(item.title)
    const score = titleSimilarity(keyword, cleanTitle)
    if (score > bestScore) {
      bestScore = score
      best = item
    }
  }
  if (!best || bestScore < SEARCH_MIN_SIMILARITY) return null

  return {
    bvid: String(best.bvid),
    aid: toNumber(best.aid),
    title: stripHtml(best.title),
    desc: stripHtml(best.description ?? best.desc ?? ''),
    tags: parseTags(best.tag ?? best.tags),
    // 搜索接口没有 view 时也要保留分区，否则知识 gate 会把未知分区当成 allow。
    categoryId: toNumber(best.typeid),
    category: String(best.typename ?? '').trim(),
  }
}

/**
 * 获取视频信息；p 为 1-based 分 P 序号，cid 按分 P 选择。
 * 返回 { bvid, aid, cid, page, part, title, desc, duration, publishedAt, owner, stat, pages, subtitle }。
 */
export async function fetchView(bvid, p = 1, { signal } = {}) {
  throwIfCancelled(signal)
  const id = extractBvid(String(bvid ?? '')) || String(bvid ?? '').trim()
  if (!id) throw new Error('fetchView: 缺少 bvid')
  const data = await biliFetch(
    BILI_API + '/x/web-interface/view?bvid=' + encodeURIComponent(id),
    { signal }
  )
  if (data?.code !== 0) throw new Error('B站视频信息接口返回 code ' + data?.code)

  const d = data?.data ?? {}
  const pages = Array.isArray(d.pages)
    ? d.pages.map((page) => ({
        cid: toNumber(page?.cid),
        page: toNumber(page?.page),
        part: String(page?.part ?? ''),
        duration: toNumber(page?.duration) ?? 0,
      }))
    : []
  const pageNum = Number.isInteger(Number(p)) && Number(p) >= 1 ? Number(p) : 1
  const selected = pages[pageNum - 1] ?? null

  return {
    bvid: String(d.bvid || id),
    aid: toNumber(d.aid),
    cid: toNumber(selected?.cid ?? d.cid ?? pages[0]?.cid),
    page: pageNum,
    part: String(selected?.part ?? ''),
    title: String(d.title ?? ''),
    desc: String(d.desc ?? ''),
    duration: toNumber(selected?.duration) ?? toNumber(d.duration) ?? 0,
    publishedAt: normalizePublishedAt(d.pubdate),
    owner: String(d.owner?.name ?? ''),
    category: String(d.tname ?? ''),
    categoryId: toNumber(d.tid),
    stat: d.stat && typeof d.stat === 'object' ? d.stat : {},
    pages,
    subtitle: Array.isArray(d?.subtitle?.list)
      ? d.subtitle.list
      : Array.isArray(d?.subtitle)
        ? d.subtitle
        : [],
  }
}

/**
 * 获取视频标签（搜索接口不可用时的补充）。
 * 失败静默返回空数组。
 */
export async function fetchTags(bvid, { signal } = {}) {
  throwIfCancelled(signal)
  const id = extractBvid(String(bvid ?? '')) || String(bvid ?? '').trim()
  if (!id) return []
  try {
    const data = await biliFetch(
      BILI_API + '/x/tag/archive/tags?bvid=' + encodeURIComponent(id),
      { signal }
    )
    if (data?.code !== 0) return []
    const list = Array.isArray(data?.data) ? data.data : []
    return [...new Set(list.map((tag) => stripHtml(tag?.tag_name ?? tag?.name ?? '')).filter(Boolean))].slice(0, 20)
  } catch (error) {
    rethrowIfCancelled(error, signal)
    return []
  }
}

/* ------------------------------------------------------------------ */
/* 弹幕 / 评论 / 字幕                                                   */
/* ------------------------------------------------------------------ */

/**
 * 获取播放器信息：字幕列表（需要登录时可能为空）与章节 view_points。
 * 匿名也能拿到 view_points；登录 Cookie 可拿到 AI 字幕列表。
 *
 * 注意：优先使用 /x/player/wbi/v2。部分登录态下 /x/player/v2 会把
 * “最近观看视频”的 AI 字幕 URL 返回给当前视频，不能直接采信。
 */
export async function fetchPlayerInfo(bvid, cid, { cookieHeader = '', signal } = {}) {
  throwIfCancelled(signal)
  const id = extractBvid(String(bvid ?? '')) || String(bvid ?? '').trim()
  if (!id || !cid) return { needLoginSubtitle: false, subtitles: [], viewPoints: [] }
  const headers = cookieHeader ? { Cookie: cookieHeader } : {}
  const params = 'bvid=' + encodeURIComponent(id) + '&cid=' + encodeURIComponent(String(cid))
  const urls = [
    BILI_API + '/x/player/wbi/v2?' + params,
    BILI_API + '/x/player/v2?' + params,
  ]
  for (const url of urls) {
    try {
      const data = await biliFetch(url, { headers, signal })
      if (data?.code !== 0) continue
      const d = data?.data ?? {}
      const subtitles = Array.isArray(d?.subtitle?.subtitles) ? d.subtitle.subtitles : []
      const viewPoints = Array.isArray(d?.view_points)
        ? d.view_points.map((item) => ({
            from: toNumber(item?.from) ?? 0,
            to: toNumber(item?.to) ?? 0,
            content: String(item?.content ?? ''),
          }))
        : []
      if (subtitles.length === 0 && viewPoints.length === 0) continue
      return {
        needLoginSubtitle: d.need_login_subtitle === true,
        subtitles,
        viewPoints,
      }
    } catch (error) {
      rethrowIfCancelled(error, signal)
      /* 换下一个接口 */
    }
  }
  return { needLoginSubtitle: false, subtitles: [], viewPoints: [] }
}

/** 抓取弹幕 XML：去重、最多 150 条、响应上限 5MB。 */
export async function fetchDanmaku(cid, { signal } = {}) {
  throwIfCancelled(signal)
  const id = String(cid ?? '').trim()
  if (!id) return []
  let xml
  try {
    xml = await biliFetch('https://comment.bilibili.com/' + encodeURIComponent(id) + '.xml', {
      json: false,
      maxBytes: DANMAKU_MAX_BYTES,
      signal,
    })
  } catch (error) {
    rethrowIfCancelled(error, signal)
    // 超大 / 非 XML 的弹幕响应直接降级为空
    if (/超过|上限|too large|5MB/i.test(String(error?.message ?? error))) return []
    throw error
  }

  const items = []
  const seen = new Set()
  const re = /<d(?:\s[^>]*)?>([\s\S]*?)<\/d>/gi
  let match
  while ((match = re.exec(xml)) !== null) {
    let text = decodeXml(match[1]).replace(/<\!\[CDATA\[|\]\]>/g, '')
    text = text.replace(/\s+/g, ' ').trim()
    if (!text) continue
    if (text.startsWith('[') && text.endsWith(']')) continue // 高级弹幕 JSON
    if (seen.has(text)) continue
    seen.add(text)
    items.push(text)
    if (items.length >= DANMAKU_MAX_ITEMS) break
  }
  return items
}

/**
 * 抓取一级评论（按热度）。
 * - 匿名接口每页实际约 3 条；带 Cookie 登录态可每页 20 条。
 * - limit 默认 20，最大 100；带 Cookie 时自动翻页。
 */
export async function fetchComments(aid, { limit = 20, cookieHeader = '', signal } = {}) {
  throwIfCancelled(signal)
  const id = String(aid ?? '').trim()
  if (!id) return []
  const max = Math.max(1, Math.min(100, Number(limit) || 20))
  const results = []
  const seen = new Set()
  let page = 1
  while (results.length < max && page <= 6) {
    const data = await biliFetch(
      BILI_API + '/x/v2/reply?type=1&oid=' + encodeURIComponent(id) + '&sort=2&ps=20&pn=' + page,
      { headers: cookieHeader ? { Cookie: cookieHeader } : {}, signal }
    )
    if (data?.code !== 0) break
    const replies = Array.isArray(data?.data?.replies) ? data.data.replies : []
    if (replies.length === 0) break
    for (const reply of replies) {
      const message = stripHtml(reply?.content?.message ?? '')
      if (!message || seen.has(message)) continue
      seen.add(message)
      results.push(message)
      if (results.length >= max) break
    }
    if (!cookieHeader && replies.length <= 3) break
    const total = Number(data?.data?.page?.count ?? data?.data?.page?.acount ?? 0)
    if (total > 0 && page * 20 >= total) break
    page += 1
    await sleepWithSignal(250, signal)
  }
  return results.slice(0, max)
}

/** 规范化字幕 URL：补协议、只允许 http(s)。 */
export function normalizeSubtitleUrl(value) {
  let url = String(value ?? '').trim()
  if (url.startsWith('//')) url = 'https:' + url
  else if (url.startsWith('http://')) url = 'https://' + url.slice('http://'.length)
  return /^https:\/\//i.test(url) ? url : ''
}

/** AI 字幕（B站服务端预生成的 ASR 资源）还是 UP 主上传字幕。 */
export function isAiSubtitleEntry(entry) {
  const lan = String(entry?.lan || '').toLowerCase()
  const doc = String(entry?.lan_doc || '').toLowerCase()
  return lan.startsWith('ai-') || doc.includes('ai') || doc.includes('自动')
}

export function subtitleSourceFromEntry(entry) {
  return isAiSubtitleEntry(entry) ? 'ai-subtitle' : 'up-subtitle'
}

/**
 * 从字幕列表中选一条可用字幕。
 * AI 字幕 URL 必须包含当前视频的 aid+cid：B站 player/v2 在部分登录态下
 * 会返回“最近观看视频”的字幕 URL，若不校验会把别的视频内容当成本视频。
 */
export function pickSubtitleEntry(entries, { aid = null, cid = null } = {}) {
  const list = Array.isArray(entries)
    ? entries.filter((entry) => entry && normalizeSubtitleUrl(entry.subtitle_url))
    : []
  const usable = list.filter((entry) => {
    if (!isAiSubtitleEntry(entry) || !aid || !cid) return true
    const url = normalizeSubtitleUrl(entry.subtitle_url)
    return url.includes(String(aid) + String(cid))
  })
  const priority = ['ai-zh', 'zh-Hans', 'zh-CN', 'zh', 'ai-en', 'en']
  for (const lang of priority) {
    const found = usable.find((entry) => String(entry.lan || '').toLowerCase() === lang.toLowerCase())
    if (found) return found
  }
  return usable.find((entry) => isAiSubtitleEntry(entry)) || usable[0] || null
}

export function parsePlayerSubtitles(body) {
  const segments = (Array.isArray(body) ? body : []).map(entry => ({
    text: String(entry?.content ?? '').trim(), start: entry?.from, end: entry?.to,
  })).filter(entry => entry.text)
  const timed = segments.filter(s => Number.isFinite(s.start) && s.start >= 0).map(s =>
    '[' + String(Math.floor(s.start/60)).padStart(2,'0') + ':' + String(Math.floor(s.start%60)).padStart(2,'0') + '] ' + s.text).join('\n')
  return { text:segments.map(s=>s.text).join(' '), timed, segments }
}

/** 播放器字幕保留原始区间与带时间文本。 */
export async function fetchSubtitle(view, options = {}) {
  try {
    throwIfCancelled(options.signal)
    const list = Array.isArray(options.entries)
      ? options.entries
      : Array.isArray(view?.subtitle)
        ? view.subtitle
        : Array.isArray(view?.subtitle?.list)
          ? view.subtitle.list
          : []
    const item = pickSubtitleEntry(list, options)
    if (!item) return ''
    const url = normalizeSubtitleUrl(item.subtitle_url)
    if (!url) return ''
    const data = await biliFetch(url, {
      headers: options.cookieHeader ? { Cookie: options.cookieHeader } : {},
      signal: options.signal,
    })
    const body = Array.isArray(data?.body) ? data.body : []
    return parsePlayerSubtitles(body)
  } catch (error) {
    rethrowIfCancelled(error, options.signal)
    return ''
  }
}

/* ------------------------------------------------------------------ */
/* 综合抓取                                                             */
/* ------------------------------------------------------------------ */

function emptyContent(overrides = {}) {
  return {
    matched: false,
    bvid: null,
    aid: null,
    cid: null,
    page: 1,
    part: '',
    url: '',
    duration: 0,
    publishedAt: '',
    title: '',
    desc: '',
    tags: [],
    owner: '',
    genre: '',
    category: '',
    categoryId: null,
    gateCategoryMissing: false,
    bangumi: null,
    knowledgeGate: '',
    stat: {},
    transcript: '',
    transcriptSource: '',
    danmaku: [],
    comments: [],
    chapters: [],
    subtitleEntries: [],
    needLoginSubtitle: false,
    fetchStats: { desc: 0, tags: 0, transcript: 0, danmaku: 0, comments: 0, totalDanmaku: 0, totalComments: 0 },
    ...overrides,
  }
}

/**
 * 综合抓取视频内容。
 * @param {{ ref?: string, title?: string, fetchContent?: boolean, cookieHeader?: string, commentLimit?: number }} input
 * @returns {Promise<object>} ContentResult；永不抛错。
 */
export async function fetchContent(input = {}) {
  const options = input && typeof input === 'object' ? input : { ref: input }
  const { ref, title, fetchContent: withContent = true, cookieHeader = '', commentLimit = 20, automatic = false, force = false, confirmed = false, signal = null } = options
  throwIfCancelled(signal)
  const refText = typeof ref === 'string' ? ref.trim() : ''
  const titleText = typeof title === 'string' ? title.trim() : ''

  let fallbackTitle = ''
  try {
    fallbackTitle = cleanBiliTitle(titleText || refText)
  } catch {
    fallbackTitle = String(titleText || refText || '')
  }

  try {
    let resolved = {}
    try {
      resolved = await resolveVideoInput(refText || titleText, { signal })
    } catch (error) {
      rethrowIfCancelled(error, signal)
      resolved = {}
    }

    let bvid = resolved.bvid || null
    const p = resolved.p || 1
    const resolvedUrl = String(resolved.url || '').trim()
    const bangumi = resolved.bangumi || null
    const searchTitle =
      titleText ||
      (refText && !pickUrl(refText) ? cleanBiliTitle(refText) : '') ||
      resolved.title ||
      ''

    let search = null
    if (!bvid && withContent && searchTitle) {
      try {
        search = await searchVideo(searchTitle, { signal })
      } catch (error) {
        rethrowIfCancelled(error, signal)
        search = null
      }
      if (search?.bvid) bvid = search.bvid
    }

    const displayTitle = cleanBiliTitle(
      search?.title || bangumi?.showTitle || bangumi?.title || resolved.title || fallbackTitle || searchTitle
    )

    if (!bvid) {
      const missingCategory = !(bangumi?.category || search?.category || '') && (bangumi?.categoryId ?? search?.categoryId ?? null) === null
      return emptyContent({
        url: resolvedUrl,
        page: p,
        title: displayTitle,
        desc: search?.desc || '',
        tags: search?.tags || [],
        genre: bangumi?.genre || '',
        category: bangumi?.category || search?.category || '',
        categoryId: bangumi?.categoryId ?? search?.categoryId ?? null,
        gateCategoryMissing: missingCategory,
        bangumi,
      })
    }

    if (!withContent) {
      const missingCategory = !(bangumi?.category || search?.category || '') && (bangumi?.categoryId ?? search?.categoryId ?? null) === null
      return emptyContent({
        matched: true,
        bvid,
        aid: search?.aid ?? bangumi?.aid ?? null,
        cid: bangumi?.cid ?? null,
        page: p,
        url: resolvedUrl || canonicalVideoUrl(bvid, p),
        title: displayTitle,
        desc: search?.desc || bangumi?.desc || '',
        tags: search?.tags || [],
        genre: bangumi?.genre || '',
        category: bangumi?.category || search?.category || '',
        categoryId: bangumi?.categoryId ?? search?.categoryId ?? null,
        gateCategoryMissing: missingCategory,
        bangumi,
        duration: bangumi?.duration || 0,
        publishedAt: bangumi?.publishedAt || '',
        stat: bangumi?.stat && typeof bangumi.stat === 'object' ? bangumi.stat : {},
      })
    }

    let view = null
    try {
      view = await fetchView(bvid, p, { signal })
    } catch (error) {
      rethrowIfCancelled(error, signal)
      view = null
    }

    const aid = view?.aid ?? bangumi?.aid ?? search?.aid ?? null
    const cid = view?.cid ?? bangumi?.cid ?? null
    const desc = String(view?.desc || bangumi?.desc || search?.desc || '').trim()
    const owner = String(view?.owner || bangumi?.owner || '')
    const part = String(view?.part || '')
    const stat = view?.stat && typeof view.stat === 'object'
      ? view.stat
      : (bangumi?.stat && typeof bangumi.stat === 'object' ? bangumi.stat : {})

    const fetchedTags = search?.tags?.length ? search.tags : await fetchTags(bvid, { signal }).catch((error) => { rethrowIfCancelled(error, signal); return [] })
    const tags = fetchedTags.length ? fetchedTags : []
    const category = view?.category || bangumi?.category || search?.category || ''
    const categoryId = view?.categoryId ?? bangumi?.categoryId ?? search?.categoryId ?? null
    const gateCategoryMissing = !category && categoryId === null
    const finalTitle = buildBiliDisplayTitle({ seriesTitle: view?.title || bangumi?.showTitle || displayTitle, part, page: p })
    const metadataGate = metadataNoteGate({
      source: 'bilibili',
      categoryId,
      category,
      title: finalTitle,
      desc,
      tags,
    })
    if (automatic && !force && !confirmed && metadataGate.decision === METADATA_GATE.SKIP) {
      return emptyContent({
        matched: true,
        bvid,
        aid,
        cid,
        page: p,
        part,
        url: resolvedUrl || canonicalVideoUrl(bvid, p),
        duration: Number(view?.duration) || bangumi?.duration || 0,
        publishedAt: bangumi?.publishedAt || view?.publishedAt || '',
        title: finalTitle,
        desc,
        tags,
        owner,
        genre: bangumi?.genre || '',
        category,
        categoryId,
        gateCategoryMissing,
        bangumi,
        stat,
        knowledgeGate: metadataGate.decision,
        fetchStats: { desc: desc.length, tags: tags.length, transcript: 0, danmaku: 0, comments: 0, totalDanmaku: Number(stat?.danmaku) || 0, totalComments: Number(stat?.reply) || 0 },
      })
    }

    let playerInfo = { needLoginSubtitle: false, subtitles: [], viewPoints: [] }
    try {
      playerInfo = await fetchPlayerInfo(bvid, cid, { cookieHeader, signal })
    } catch (error) {
      rethrowIfCancelled(error, signal)
      /* 降级 */
    }
    const officialSubtitles = Array.isArray(view?.subtitle)
      ? view.subtitle
      : (Array.isArray(view?.subtitle?.list) ? view.subtitle.list : [])
    const subtitleEntries = []
    const seenSubtitles = new Set()
    for (const entry of [...playerInfo.subtitles, ...officialSubtitles]) {
      if (!entry || !normalizeSubtitleUrl(entry.subtitle_url)) continue
      const key = String(entry.lan || '') + '|' + String(entry.subtitle_url)
      if (seenSubtitles.has(key)) continue
      seenSubtitles.add(key)
      subtitleEntries.push(entry)
    }
    const pickedSubtitle = pickSubtitleEntry(subtitleEntries, { aid, cid })
    const pickedSubtitleSource = pickedSubtitle ? subtitleSourceFromEntry(pickedSubtitle) : ''

    const [subtitle, danmaku, comments] = await Promise.all([
      // 优先 wbi/v2 的 AI 字幕；pickSubtitleEntry 会校验 AI 字幕 URL 的 aid+cid，
      // 避免 player/v2 在部分登录态下返回“最近观看视频”的字幕。
      fetchSubtitle(view, { entries: subtitleEntries, aid, cid, cookieHeader, signal }).catch((error) => { rethrowIfCancelled(error, signal); return '' }),
      cid ? fetchDanmaku(cid, { signal }).catch((error) => { rethrowIfCancelled(error, signal); return [] }) : Promise.resolve([]),
      aid ? fetchComments(aid, { limit: commentLimit, cookieHeader, signal }).catch((error) => { rethrowIfCancelled(error, signal); return [] }) : Promise.resolve([]),
    ])
    const transcript = subtitle?.text || ''
    const transcriptSource = transcript ? (pickedSubtitleSource || 'up-subtitle') : ''

    return emptyContent({
      matched: true,
      bvid,
      aid,
      cid,
      page: p,
      part,
      url: resolvedUrl || canonicalVideoUrl(bvid, p),
      duration: Number(view?.duration) || bangumi?.duration || 0,
      publishedAt: bangumi?.publishedAt || view?.publishedAt || '',
      title: finalTitle,
      desc,
      tags,
      owner,
      genre: bangumi?.genre || '',
      category,
      categoryId,
      gateCategoryMissing,
      bangumi,
      knowledgeGate: metadataGate.decision,
      stat,
      transcript,
      timedTranscript: subtitle?.timed || '',
      subtitleSegments: subtitle?.segments || [],
      transcriptSource,
      danmaku,
      comments,
      chapters: playerInfo.viewPoints,
      subtitleEntries,
      needLoginSubtitle: playerInfo.needLoginSubtitle,
      fetchStats: {
        desc: desc.length,
        tags: tags.length,
        transcript: transcript.length,
        danmaku: danmaku.length,
        comments: comments.length,
        totalDanmaku: Number(stat?.danmaku) || 0,
        totalComments: Number(stat?.reply) || 0,
      },
    })
  } catch (error) {
    rethrowIfCancelled(error, signal)
    return emptyContent({
      url: '',
      title: fallbackTitle,
    })
  }
}

/* ------------------------------------------------------------------ */
/* 兼容别名（原插件命名）                                                */
/* ------------------------------------------------------------------ */

export const searchBili = searchVideo
export const viewBili = fetchView
export const titleSimilar = titleSimilarity

export default {
  BILI_UA,
  BILI_REFERER,
  extractBvid,
  extractPage,
  canonicalBangumiUrl,
  extractBangumiEpId,
  isBilibiliVideoUrl,
  findBangumiEpisode,
  resolveBangumiEpisode,
  resolveVideoInput,
  cleanBiliTitle,
  titleSimilarity,
  searchVideo,
  fetchView,
  fetchPlayerInfo,
  fetchTags,
  fetchDanmaku,
  fetchComments,
  fetchSubtitle,
  fetchContent,
}
