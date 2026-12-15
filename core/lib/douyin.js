/**
 * 抖音精选长视频支持。
 *
 * 数据路径：
 *  1. 用无头 Chrome 打开抖音页面，读取 SSR 的 RENDER_DATA（不需要登录）；
 *  2. 从 videoDetail 取标题、作者、标签、统计和视频直链；
 *  3. 用 ffmpeg 抽音频，用本地 whisper.cpp 转写；
 *  4. 结果缓存到 ~/.seen/cache/douyin，避免重复下载/转写。
 *
 * 不使用 Douyin 私有的签名接口，也不保存 Cookie。
 */
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractDouyinId, sourceLabel } from './source.js'
import { normalizePublishedAt } from './dates.js'
import { ensureFfmpeg, ensureWhisperModel, estimateTranscribeMinutes, findFfmpeg, findWhisperCli, findWhisperModel, transcribeAudio, guessWhisperLanguage } from './whisper.js'

const execFileP = promisify(execFile)
const CACHE_DIR = join(homedir(), '.seen', 'cache', 'douyin')
const DOUYIN_CACHE_VERSION = 3
const DOUYIN_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
const CHROME_TIMEOUT_MS = 70000
const FFMPEG_TIMEOUT_MS = 600000
const MAX_DOM_BYTES = 30 * 1024 * 1024

function expandHome(value) {
  const text = String(value ?? '').trim()
  if (text === '~') return homedir()
  if (text.startsWith('~/')) return join(homedir(), text.slice(2))
  return text
}

function isFile(file) {
  try { return statSync(file).isFile() } catch { return null }
}

function firstFile(candidates) {
  for (const candidate of candidates) {
    if (candidate && isFile(candidate)) return candidate
  }
  return null
}


function whichSync(command) {
  try {
    const result = spawnSync(process.platform === 'win32' ? 'where' : 'which', [command], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    })
    if (result.status !== 0) return null
    return String(result.stdout ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) || null
  } catch {
    return null
  }
}

/** macOS 上按标准位置拼出浏览器可执行文件；Windows/Linux 返回空。 */
function appBundleCandidates(names) {
  if (process.platform !== 'darwin') return []
  const roots = ['/Applications', join(homedir(), 'Applications')]
  const out = []
  for (const root of roots) {
    for (const name of names) out.push(join(root, name + '.app', 'Contents', 'MacOS', name))
  }
  return out
}

const CHROME_APP_NAMES = ['Google Chrome', 'Google Chrome Canary', 'Microsoft Edge', 'Brave Browser', 'Chromium']

export function findChrome(config = {}) {
  const configured = config.chromePath ? expandHome(config.chromePath) : null
  const fromEnv = process.env.SEEN_CHROME_BIN ? expandHome(process.env.SEEN_CHROME_BIN) : null
  return firstFile([
    configured,
    fromEnv,
    whichSync('google-chrome'),
    whichSync('google-chrome-stable'),
    whichSync('chromium'),
    whichSync('chromium-browser'),
    ...appBundleCandidates(CHROME_APP_NAMES),
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ])
}

/* 音频预处理与 Whisper 转写已抽到 whisper.js，这里保留导出以兼容既有调用方。 */
export { findFfmpeg, findWhisperCli, findWhisperModel }

/** 从 SSR HTML 中提取 RENDER_DATA → videoDetail。 */
export function parseRenderData(html) {
  const source = String(html ?? '')
  const match = source.match(/<script[^>]+id=["']RENDER_DATA["'][^>]*>([\s\S]*?)<\/script>/i)
  if (!match) return null
  let raw = match[1].trim().replace(/&amp;/g, '&')
  let decoded
  try { decoded = decodeURIComponent(raw) } catch { decoded = raw }
  let data
  try { data = JSON.parse(decoded) } catch { return null }
  const direct = data?.app?.videoDetail
  if (direct && direct.awemeId) return direct
  const found = []
  const stack = [{ value: data, depth: 0 }]
  while (stack.length && found.length < 5) {
    const { value, depth } = stack.pop()
    if (!value || typeof value !== 'object' || depth > 7) continue
    if (value.awemeId && (value.video || value.desc || value.itemTitle)) found.push(value)
    for (const key of Object.keys(value)) {
      const child = value[key]
      if (child && typeof child === 'object') stack.push({ value: child, depth: depth + 1 })
    }
  }
  return found[0] || null
}

/** 组装无头 Chrome 参数；第二次尝试延长虚拟时间预算。 */
export function buildDouyinChromeArgs({ profile = '', url = '', attempt = 1 } = {}) {
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-renderer-backgrounding',
    '--mute-audio',
    '--user-agent=' + DOUYIN_UA,
    '--lang=zh-CN',
    '--disable-blink-features=AutomationControlled',
  ]
  if (profile) args.push('--user-data-dir=' + String(profile))
  args.push('--virtual-time-budget=' + (Number(attempt) >= 2 ? '35000' : '25000'), '--dump-dom', String(url ?? ''))
  return args
}

/** 区分正常 RENDER_DATA、验证页、作品不存在与空页面。 */
export function classifyDouyinPage(html) {
  const detail = parseRenderData(html)
  if (detail) return { ok: true, detail }
  const text = String(html ?? '')
  if (/验证|captcha|访问过于频繁|安全验证|滑动验证|人机验证|verify-center/i.test(text)) {
    return { ok: false, reason: 'captcha', message: '抖音触发了安全验证，请稍后重试或先在 Chrome 打开该视频完成验证' }
  }
  if (/作品不存在|作品已删除|视频不存在|页面不存在|not found|404/i.test(text)) {
    return { ok: false, reason: 'missing', message: '抖音作品不存在或已删除' }
  }
  return { ok: false, reason: 'empty', message: '抖音页面没有返回可解析的视频数据' }
}

function mediaUrl(videoDetail) {
  const list = videoDetail?.video?.playAddr
  if (Array.isArray(list)) {
    for (const item of list) {
      if (typeof item === 'string' && item.trim()) return item.trim()
      if (item && typeof item.src === 'string' && item.src.trim()) return item.src.trim()
    }
  }
  if (typeof videoDetail?.video?.playApi === 'string') return videoDetail.video.playApi
  return ''
}

function normalizeTags(detail) {
  const tags = []
  if (Array.isArray(detail?.textExtra)) {
    for (const item of detail.textExtra) {
      const name = String(item?.hashtagName ?? '').trim()
      if (name) tags.push(name)
    }
  }
  return [...new Set(tags)].slice(0, 20)
}

export function buildDouyinContent(detail, { url, id, transcript, timedTranscript = '', transcriptSource = 'whisper' } = {}) {
  const title = String(detail?.itemTitle || detail?.desc || '').split(/\n/)[0].trim() || '未命名抖音视频'
  const desc = String(detail?.desc || '').trim()
  const tags = normalizeTags(detail)
  // 抖音页面里的 video.duration 是毫秒；直接按毫秒换算，避免短视频被误当成秒。
  const durationMs = Number(detail?.video?.duration) || 0
  const duration = durationMs > 0 ? Math.round(durationMs / 1000) : 0
  const totalComments = Number(detail?.stats?.commentCount) || 0
  const totalDanmaku = Number(detail?.danmakuControl?.danmakuCnt) || 0
  const text = String(transcript || '').trim()
  return {
    source: 'douyin',
    platform: 'douyin',
    sourceLabel: sourceLabel('douyin'),
    videoId: String(id || detail?.awemeId || ''),
    bvid: null,
    title,
    url: String(url || ''),
    author: String(detail?.authorInfo?.nickname || '').trim(),
    owner: String(detail?.authorInfo?.nickname || '').trim(),
    desc,
    tags,
    duration,
    publishedAt: normalizePublishedAt(detail?.createTime ?? detail?.create_time ?? detail?.publishTime),
    chapters: [],
    transcript: text,
    timedTranscript: String(timedTranscript || ''),
    transcriptSource: text ? transcriptSource : '',
    contentSource: text ? 'whisper' : 'metadata',
    comments: [],
    danmaku: [],
    matched: true,
    fetchStats: {
      desc: desc.length,
      tags: tags.length,
      transcript: text.length,
      danmaku: 0,
      comments: 0,
      totalDanmaku,
      totalComments,
    },
  }
}

function cacheRoot(config = {}) {
  return String(config.douyinCacheDir || CACHE_DIR)
}

function cachePath(id, config = {}) {
  return join(cacheRoot(config), String(id) + '.json')
}

function readCache(id, config = {}) {
  try {
    const file = cachePath(id, config)
    if (!existsSync(file)) return null
    const days = Number(config.douyinCacheDays ?? 30)
    const maxAge = (Number.isFinite(days) && days > 0 ? days : 30) * 24 * 60 * 60 * 1000
    if (Date.now() - statSync(file).mtimeMs > maxAge) return null
    const data = JSON.parse(readFileSync(file, 'utf8'))
    if (!data || !data.content || !data.content.videoId) return null
    return { content: data.content, version: Number(data.version) || 1 }
  } catch { return null }
}

function writeCache(id, content, config = {}) {
  try {
    mkdirSync(cacheRoot(config), { recursive: true })
    writeFileSync(cachePath(id, config), JSON.stringify({ version: DOUYIN_CACHE_VERSION, content, savedAt: new Date().toISOString() }, null, 2), 'utf8')
  } catch { /* 缓存失败不影响主流程 */ }
}

async function readPage(url, config, onProgress) {
  const chrome = findChrome(config)
  if (!chrome) throw new Error('未找到 Google Chrome，无法解析抖音页面')
  const profile = mkdtempSync(join(tmpdir(), 'seen-douyin-chrome-'))
  let last = null
  try {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (onProgress) onProgress({ stage: 'page', message: '第 ' + attempt + '/2 次解析抖音页面' })
      try {
        const args = buildDouyinChromeArgs({ profile, url, attempt })
        const result = await execFileP(chrome, args, {
          timeout: CHROME_TIMEOUT_MS,
          maxBuffer: MAX_DOM_BYTES,
          encoding: 'utf8',
        })
        const outcome = classifyDouyinPage(result.stdout)
        if (outcome.ok) return outcome.detail
        last = outcome
      } catch (error) {
        last = { reason: 'error', message: '解析抖音页面失败：' + (error?.message || error) }
      }
      if (attempt === 1) await new Promise((resolve) => setTimeout(resolve, 800))
    }
    throw new Error((last?.message || '抖音页面没有返回可解析的视频数据') + '（已尝试 2 次）')
  } finally {
    try { rmSync(profile, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

async function downloadAudio(playUrl, config, onProgress) {
  const ready = await ensureFfmpeg(config, { onProgress })
  if (!ready.ok || !ready.path) throw new Error('未找到 ffmpeg，自动下载也失败：' + (ready.error || '未知原因'))
  const ffmpeg = ready.path
  const dir = mkdtempSync(join(tmpdir(), 'seen-douyin-audio-'))
  const wav = join(dir, 'audio.wav')
  try {
    await execFileP(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-referer', 'https://www.douyin.com/',
      '-i', playUrl,
      '-vn', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav,
    ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 })
    if (!existsSync(wav) || statSync(wav).size < 1000) throw new Error('抖音音频提取结果为空')
    return { dir, wav }
  } catch (error) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
    throw error
  }
}

/**
 * 抓取抖音精选视频内容和转写。
 * @param {object} input { url, title, config, force, onProgress }
 */
export async function fetchDouyinContent({ url, title = '', config = {}, force = false, onProgress } = {}) {
  const id = extractDouyinId(url)
  if (!id) throw new Error('无法从抖音链接中识别视频 ID')
  let staleCache = null
  if (!force) {
    const hit = readCache(id, config)
    if (hit && hit.version >= DOUYIN_CACHE_VERSION) {
      const cached = hit.content
      if (onProgress) onProgress({ stage: 'cache', message: '命中抖音缓存', videoId: id })
      if (onProgress) {
        onProgress({
          stage: 'metadata',
          message: '读取抖音视频信息',
          videoId: id,
          title: cached.title || '',
          author: cached.author || cached.owner || '',
          duration: Number(cached.duration) || 0,
        })
      }
      return cached
    }
    if (hit) {
      staleCache = hit.content
      if (onProgress) onProgress({ stage: 'cache', message: '旧版抖音缓存，重新读取视频信息以校正时长', videoId: id })
    }
  }

  if (onProgress) onProgress({ stage: 'page', message: '解析抖音精选页面', videoId: id })
  let detail
  try {
    detail = await readPage(url, config, onProgress)
  } catch (error) {
    if (staleCache) {
      if (onProgress) onProgress({ stage: 'cache', message: '抖音页面读取失败，沿用旧缓存', videoId: id })
      return staleCache
    }
    throw error
  }
  if (String(detail.awemeId || '') !== String(id)) {
    throw new Error('抖音页面返回的视频与链接不一致')
  }
  const meta = buildDouyinContent(detail, { url, id })
  if (onProgress) {
    onProgress({
      stage: 'metadata',
      message: '读取抖音视频信息',
      videoId: id,
      title: meta.title,
      author: meta.author || meta.owner || '',
      duration: meta.duration,
    })
  }
  if (staleCache && String(staleCache.transcript || '').trim()) {
    const content = buildDouyinContent(detail, {
      url,
      id,
      transcript: staleCache.transcript,
      timedTranscript: staleCache.timedTranscript,
      transcriptSource: staleCache.transcriptSource || 'whisper',
    })
    writeCache(id, content, config)
    if (onProgress) onProgress({ stage: 'transcribed', message: '已更新抖音缓存元数据', videoId: id, length: content.transcript.length })
    return content
  }
  const playUrl = mediaUrl(detail)
  if (!playUrl) throw new Error('抖音页面没有返回可播放地址')
  if (onProgress) onProgress({ stage: 'audio', message: '下载并提取音频', videoId: id, duration: meta.duration })
  const audio = await downloadAudio(playUrl, config, onProgress)
  try {
    const modelReady = await ensureWhisperModel(config)
    if (!modelReady.ok) throw new Error(modelReady.error || '未找到可用的 Whisper 模型')
    const estimateMinutes = estimateTranscribeMinutes(meta.duration)
    if (onProgress) {
      onProgress({
        stage: 'transcribe',
        message: estimateMinutes > 0
          ? '本地 Whisper 转写中，预计约 ' + estimateMinutes + ' 分钟'
          : '本地 Whisper 转写中',
        videoId: id,
        title: meta.title,
        author: meta.author || meta.owner || '',
        duration: meta.duration,
        estimateMinutes,
      })
    }
    const transcription = await transcribeAudio(audio.wav, {
      title: meta.title,
      author: meta.author,
      tags: meta.tags,
      config,
      language: guessWhisperLanguage({ title: meta.title, desc: meta.desc }),
      totalSeconds: meta.duration,
      onProgress: (progress) => onProgress && onProgress({
        stage: 'transcribe-progress',
        message: '本地 Whisper 转写中 ' + progress.percent + '%',
        videoId: id,
        title: meta.title,
        author: meta.author || meta.owner || '',
        percent: progress.percent,
      }),
    })
    const transcript = transcription.text
    const content = buildDouyinContent(detail, { url, id, transcript, timedTranscript: transcription.timed })
    writeCache(id, content, config)
    if (onProgress) onProgress({ stage: 'transcribed', message: '转写完成', videoId: id, length: transcript.length })
    return content
  } finally {
    try { rmSync(audio.dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}
