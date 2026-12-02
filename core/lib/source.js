/**
 * 视频来源识别。
 *
 * 当前支持：
 *  - bilibili：BV 号 / bilibili.com（含番剧 bangumi/play/ep 单集）/ b23.tv
 *  - douyin：抖音精选 /jingxuan[/...]；detectSource 只识别平台，是否允许处理由 isDouyinJingxuanUrl 判断
 *  - youtube：watch?v= / youtu.be / shorts / embed / live，以及标题后缀「 - YouTube」
 */

import { extractBvid, extractPage } from './bilibili.js'

const DOUYIN_ID_RE = /(?:[?&](?:modal_id|aweme_id)=|\/video\/)(\d{10,})/i
// YouTube 视频 ID 固定 11 位；短链、短裤、嵌入、直播页都在这里取。
const YOUTUBE_ID_RE = /(?:[?&]v=|\/shorts\/|\/embed\/|\/live\/|youtu\.be\/)([A-Za-z0-9_-]{11})/
const YOUTUBE_TITLE_RE = /(^|\s)-\s*YouTube\s*$/i

/**
 * 判断文本里是否出现某个域名（允许子域、允许缺 scheme）。
 * 用逐字符判断而不是正则，避免短域名（youtu.be / b23.tv）在 "https://" 之后匹配不到。
 */
function hasHost(text, host) {
  const source = String(text ?? '').toLowerCase()
  const needle = String(host ?? '').toLowerCase()
  if (!source || !needle) return false
  let index = source.indexOf(needle)
  while (index !== -1) {
    const before = index === 0 ? '' : source[index - 1]
    const after = source[index + needle.length]
    const beforeOk = before === '' || before === '/' || before === '.'
    const afterOk = after === undefined || !/[a-z0-9.-]/.test(after)
    if (beforeOk && afterOk) return true
    index = source.indexOf(needle, index + 1)
  }
  return false
}

export function extractDouyinId(value) {
  const text = String(value ?? '')
  const match = text.match(DOUYIN_ID_RE)
  return match ? match[1] : ''
}

export function isDouyinUrl(value) {
  return hasHost(value, 'douyin.com') || hasHost(value, 'iesdouyin.com')
}

/**
 * 判断抖音链接是否属于「抖音精选」入口。
 * 只认 /jingxuan 或 /jingxuan/... 路径；普通 /video/<id>、用户页、搜索页都不算。
 * 用 URL 解析 hostname，避免 query 里出现 douyin.com 的链接被误判。
 */
export function isDouyinJingxuanUrl(value) {
  const text = String(value ?? '').trim()
  if (!text) return false
  let url
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : 'https://' + text)
  } catch {
    return false
  }
  const host = url.hostname.toLowerCase()
  const isDouyinHost = host === 'douyin.com'
    || host.endsWith('.douyin.com')
    || host === 'iesdouyin.com'
    || host.endsWith('.iesdouyin.com')
  if (!isDouyinHost) return false
  return /^\/jingxuan(?:\/|$)/i.test(url.pathname)
}

export function isBilibiliUrl(value) {
  return hasHost(value, 'bilibili.com') || hasHost(value, 'b23.tv')
}

export function isYoutubeUrl(value) {
  return hasHost(value, 'youtube.com')
    || hasHost(value, 'youtu.be')
    || hasHost(value, 'youtube-nocookie.com')
}

/** 是否为 YouTube Shorts 页面（/shorts/<11 位 ID>）。仅用于排除自动识别和手动粘贴。 */
export function isYoutubeShortsUrl(value) {
  const text = String(value ?? '').trim()
  if (!text) return false
  let url
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : 'https://' + text)
  } catch {
    return false
  }
  const host = url.hostname.toLowerCase()
  const isYoutubeHost = host === 'youtube.com'
    || host.endsWith('.youtube.com')
    || host === 'youtube-nocookie.com'
    || host.endsWith('.youtube-nocookie.com')
  if (!isYoutubeHost) return false
  return /^\/shorts\/[A-Za-z0-9_-]{11}(?:\/|$)/.test(url.pathname)
}

/** 从 YouTube 链接或裸视频 ID 中提取 11 位 ID；识别不到返回空字符串。 */
export function extractYoutubeId(value) {
  const text = String(value ?? '')
  const match = text.match(YOUTUBE_ID_RE)
  if (match) return match[1]
  const bare = text.trim()
  return /^[A-Za-z0-9_-]{11}$/.test(bare) ? bare : ''
}

/** 根据 URL / 浏览器标题判断来源；无法识别返回 null。 */
export function detectSource({ url = '', title = '' } = {}) {
  const text = String(url ?? '')
  const rawTitle = String(title ?? '')
  if (isBilibiliUrl(text) || /BV[0-9A-Za-z]{10}/.test(text)) return 'bilibili'
  if (isDouyinUrl(text) || /(^|\s)-\s*抖音\s*$/.test(rawTitle)) return 'douyin'
  if (isYoutubeUrl(text) || YOUTUBE_TITLE_RE.test(rawTitle)) return 'youtube'
  return null
}

export function sourceLabel(source) {
  if (source === 'douyin') return '抖音精选'
  if (source === 'bilibili') return 'B站'
  if (source === 'youtube') return 'YouTube'
  return '视频'
}

export function sourceDisplayName(source) {
  if (source === 'douyin') return '抖音'
  if (source === 'bilibili') return 'B站'
  if (source === 'youtube') return 'YouTube'
  return '视频'
}

/** 用平台和编号辨认笔记。旧记录可从来源 URL 补全编号或分 P。 */
export function videoIdentity(video) {
  if (!video) return ''
  const { page, url } = video
  const source = video.source || detectSource({ url })
  const bvid = video.bvid || (source === 'bilibili' ? extractBvid(url) : '')
  if (bvid) {
    const id = String(bvid).trim().replace(/^bv/i, 'BV')
    return 'bilibili:' + id + ':p' + (Number(page) || extractPage(url))
  }
  const videoId = video.videoId || (source === 'youtube' ? extractYoutubeId(url) : source === 'douyin' ? extractDouyinId(url) : '')
  return source && videoId ? source + ':' + String(videoId).trim() : ''
}
