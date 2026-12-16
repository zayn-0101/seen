/**
 * YouTube 支持。
 *
 * 数据路径（逐级降级，全部在本机完成，不依赖 YouTube Data API）：
 *  1. yt-dlp -J 取元数据：标题 / 频道 / 时长 / 简介 / 章节 / 字幕轨道清单；
 *  2. 人工字幕优先、自动字幕其次，用 yt-dlp 下载 SRT 交给 transcript.js 解析；
 *  3. 没有可用字幕时下载音频，用本地 whisper.cpp 转写；
 *  4. 全都失败时只保留元数据，交给上层生成 metadata-only 笔记。
 *
 * 结果缓存到 ~/.seen/cache/youtube，避免重复下载与转写。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureYtDlp, findYtDlp } from './ytdlp.js'
import { buildTimedTranscript } from './transcript.js'
import { parseSubtitleSegments } from './subtitle-parse.js'
import { normalizePublishedAt } from './dates.js'
import {
  ensureFfmpeg, ensureWhisperModel, estimateTranscribeMinutes, findFfmpeg, transcribeAudio, guessWhisperLanguage,
  execFileWithSignal, isCancelledError, throwIfCancelled, toCancelledError,
} from './whisper.js'
import { extractYoutubeId, sourceLabel } from './source.js'
import { metadataNoteGate, METADATA_GATE, PENDING_REASONS } from './note-gate.js'

const CACHE_DIR = join(homedir(), '.seen', 'cache', 'youtube')
const YOUTUBE_CACHE_VERSION = 3
const META_TIMEOUT_MS = 120000
const SUB_TIMEOUT_MS = 120000
const MEDIA_TIMEOUT_MS = 600000
const FFMPEG_TIMEOUT_MS = 600000
const MAX_OUTPUT = 60 * 1024 * 1024

// 人工字幕：YouTube 用的是 zh / zh-CN / zh-TW / en 这类键。
const MANUAL_LANGS = ['zh-Hans', 'zh-CN', 'zh', 'zh-TW', 'zh-Hant', 'zh-HK', 'en', 'en-US', 'en-GB']
// 自动字幕：键名是 zh-Hans / en-orig 这类，另有大量 "x from y" 翻译轨道。
const AUTO_LANGS = ['zh-Hans', 'zh-CN', 'zh', 'zh-TW', 'zh-Hant', 'zh-HK', 'en', 'en-orig', 'en-US', 'ja', 'ko']
// 默认 client 取媒体直链常被 403，tv / web_embedded 明显更宽松。
const MEDIA_CLIENT_ARGS = ['--extractor-args', 'youtube:player_client=tv,web_embedded']

function cacheRoot(config = {}) {
  return String(config.youtubeCacheDir || CACHE_DIR)
}

function cachePath(id, config = {}) {
  return join(cacheRoot(config), String(id) + '.json')
}

function readCache(id, config = {}) {
  try {
    const file = cachePath(id, config)
    if (!existsSync(file)) return null
    const days = Number(config.youtubeCacheDays ?? 30)
    const maxAge = (Number.isFinite(days) && days > 0 ? days : 30) * 24 * 60 * 60 * 1000
    if (Date.now() - statSync(file).mtimeMs > maxAge) return null
    const data = JSON.parse(readFileSync(file, 'utf8'))
    if (!data || !data.content || String(data.content.videoId || '') !== String(id)) return null
    const version = Number(data.version) || 1
    return { content: data.content, version }
  } catch { return null }
}

function writeCache(id, content, config = {}) {
  try {
    mkdirSync(cacheRoot(config), { recursive: true })
    writeFileSync(cachePath(id, config), JSON.stringify({ version: YOUTUBE_CACHE_VERSION, content, savedAt: new Date().toISOString() }, null, 2), 'utf8')
  } catch { /* 缓存失败不影响主流程 */ }
}

export function youtubeWatchUrl(id) {
  return 'https://www.youtube.com/watch?v=' + String(id ?? '').trim()
}

/** YouTube chapters（[{start_time,title}]）→ 渲染层用的 [{from,content}]。 */
export function buildYoutubeChapters(chapters) {
  if (!Array.isArray(chapters)) return []
  return chapters
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      from: Math.max(0, Math.floor(Number(item.start_time) || 0)),
      content: String(item.title || '').trim(),
    }))
    .filter((item) => item.content && !/^<.*>$/.test(item.content) && !/^untitled\b/i.test(item.content))
    .sort((a, b) => a.from - b.from)
}

/** 归一化 yt-dlp -J 的 JSON（字符串或对象）。无法识别时返回 null。 */
export function parseYoutubeJson(raw) {
  let data = raw
  if (typeof raw === 'string') {
    try { data = JSON.parse(raw) } catch { return null }
  }
  if (!data || typeof data !== 'object') return null
  const videoId = String(data.id || '').trim()
  if (!videoId) return null
  const subtitles = data.subtitles && typeof data.subtitles === 'object' ? data.subtitles : {}
  const automaticCaptions = data.automatic_captions && typeof data.automatic_captions === 'object' ? data.automatic_captions : {}
  return {
    videoId,
    title: String(data.title || '').trim(),
    author: String(data.uploader || data.channel || '').trim(),
    language: String(data.language || '').trim(),
    duration: Number(data.duration) || 0,
    publishedAt: normalizePublishedAt(data.upload_date || data.release_date || data.timestamp),
    desc: String(data.description || '').trim(),
    tags: Array.isArray(data.tags) ? data.tags.map(String).filter(Boolean) : [],
    categories: Array.isArray(data.categories) ? data.categories.map(String).filter(Boolean) : [],
    isLive: Boolean(data.is_live),
    thumbnail: String(data.thumbnail || ''),
    chapters: buildYoutubeChapters(data.chapters),
    subtitles,
    automaticCaptions,
  }
}

function trackKeys(tracks) {
  if (!tracks || typeof tracks !== 'object') return []
  // live_chat 是直播聊天回放，不是字幕；选中它只会下载一堆聊天记录再失败。
  return Object.keys(tracks).filter((key) =>
    Array.isArray(tracks[key]) && tracks[key].length > 0 && !/live_chat/i.test(key)
  )
}

function lookupTrack(keys, lower, lang) {
  if (!lang) return null
  return lower.get(String(lang).toLowerCase()) || null
}

function pickManualTrack(tracks, original) {
  const keys = trackKeys(tracks)
  if (keys.length === 0) return null
  const lower = new Map(keys.map((key) => [key.toLowerCase(), key]))
  const priority = original ? [original, original + '-orig'] : []
  for (const lang of [...priority, ...MANUAL_LANGS]) {
    const hit = lookupTrack(keys, lower, lang)
    if (hit) return hit
  }
  // 人工字幕始终优于自动字幕；语言不在常见兜底列表时也优先采用。
  return keys[0]
}

function pickAutoTrack(tracks, original) {
  const keys = trackKeys(tracks)
  if (keys.length === 0) return null
  const lower = new Map(keys.map((key) => [key.toLowerCase(), key]))
  // 自动字幕严格顺序：原声 -orig → 任意 -orig → 原声语言 → 语言兜底列表。
  if (original) {
    const originalOrig = lookupTrack(keys, lower, original + '-orig')
    if (originalOrig) return originalOrig
  }
  const anyOrig = keys.find((key) => /-orig$/i.test(key))
  if (anyOrig) return anyOrig
  if (original) {
    const direct = lookupTrack(keys, lower, original)
    if (direct) return direct
  }
  for (const lang of AUTO_LANGS) {
    const hit = lookupTrack(keys, lower, lang)
    if (hit) return hit
  }
  return null
}

/** 挑选字幕轨道：人工原声 > 人工中文/英文 > 自动原声 > 自动中文/英文；原声由 yt-dlp 的 language 字段决定。 */
export function pickYoutubeSubtitle(meta) {
  const original = String(meta?.language || '').trim()
  const manual = pickManualTrack(meta?.subtitles, original)
  if (manual) return { lang: manual, auto: false }
  const auto = pickAutoTrack(meta?.automaticCaptions, original)
  if (auto) return { lang: auto, auto: true }
  return null
}

async function runYtDlp(args, { config = {}, timeout = META_TIMEOUT_MS, signal } = {}) {
  throwIfCancelled(signal)
  const bin = findYtDlp(config)
  if (!bin) throw new Error('未找到 yt-dlp，也无法自动安装（可运行 brew install yt-dlp 手动安装）')
  try {
    const result = await execFileWithSignal(bin, args, { timeout, maxBuffer: MAX_OUTPUT, encoding: 'utf8', signal })
    return String(result.stdout || '')
  } catch (error) {
    if (isCancelledError(error) || signal?.aborted) throw isCancelledError(error) ? error : toCancelledError(signal?.reason)
    const detail = String((error && (error.stderr || error.message)) || error || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !/^\[download\]/.test(line))
      .slice(-3)
      .join(' / ')
    throw new Error('yt-dlp 执行失败：' + (detail || '未知错误'))
  }
}

/**
 * 轻量探测 yt-dlp 能否解析一条公开 YouTube 视频，供诊断使用。
 * Node 的 fetch 在开启 HTTPS 中间人代理的机器上会因证书链失败，所以这里走 yt-dlp 本身。
 */
export async function probeYoutube(config = {}, { signal } = {}) {
  try {
    const stdout = await runYtDlp([
      '--no-warnings',
      '--no-playlist',
      '--skip-download',
      '--print', 'id',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    ], { config, timeout: 20000, signal })
    const id = String(stdout || '').trim().split(/\r?\n/).pop()
    if (!id) return { ok: false, detail: 'yt-dlp 没有返回视频信息' }
    return { ok: true, detail: 'yt-dlp 可解析 YouTube（' + id.slice(0, 16) + '）' }
  } catch (error) {
    if (isCancelledError(error)) throw error
    return { ok: false, detail: String(error?.message || error).slice(0, 160) }
  }
}

async function fetchMetadata({ url, config, onProgress, signal }) {
  throwIfCancelled(signal)
  if (onProgress) onProgress({ stage: 'meta', message: '读取 YouTube 视频信息' })
  const stdout = await runYtDlp([
    '-J',
    '--no-warnings',
    '--no-playlist',
    '--skip-download',
    url,
  ], { config, signal })
  const meta = parseYoutubeJson(stdout)
  if (!meta) throw new Error('yt-dlp 返回的 YouTube 数据无法解析')
  return meta
}

async function downloadSubtitle({ url, track, config, signal }) {
  throwIfCancelled(signal)
  const dir = mkdtempSync(join(tmpdir(), 'seen-youtube-sub-'))
  try {
    // 只指定一个精确语言键：一次请求几十条轨道会触发 YouTube 429。
    await runYtDlp([
      '--no-warnings',
      '--no-playlist',
      '--skip-download',
      '--sub-format', 'srt',
      '--convert-subs', 'srt',
      track.auto ? '--write-auto-subs' : '--write-subs',
      '--sub-langs', track.lang,
      '-o', join(dir, '%(id)s.%(ext)s'),
      url,
    ], { config, timeout: SUB_TIMEOUT_MS, signal })
    const files = readdirSync(dir)
      .filter((name) => /\.(?:srt|vtt)$/i.test(name))
      .sort((a, b) => Number(b.toLowerCase().endsWith('.srt')) - Number(a.toLowerCase().endsWith('.srt')))
    if (files.length === 0) return null
    const raw = readFileSync(join(dir, files[0]), 'utf8')
    const segments = parseSubtitleSegments(raw)
    const text = segments.length
      ? segments.map((segment) => segment.text).join(' ').replace(/\s+/g, ' ').trim()
      : ''
    if (!text) return null
    return {
      text,
      timed: segments.length ? buildTimedTranscript(segments) : '',
      source: track.auto ? 'auto-subtitle' : 'youtube-subtitle',
      lang: track.lang,
    }
  } catch (error) {
    if (isCancelledError(error)) throw error
    return null
  } finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

async function downloadAudioOnce({ url, config, onProgress, clients, signal }) {
  throwIfCancelled(signal)
  const ready = await ensureFfmpeg(config, { onProgress, signal })
  if (!ready.ok || !ready.path) throw new Error('未找到 ffmpeg，自动下载也失败：' + (ready.error || '未知原因'))
  const ffmpeg = ready.path
  const dir = mkdtempSync(join(tmpdir(), 'seen-youtube-audio-'))
  try {
    await runYtDlp([
      '--no-warnings',
      '--no-playlist',
      '-f', 'bestaudio',
      ...clients,
      '-o', join(dir, 'audio.%(ext)s'),
      url,
    ], { config, timeout: MEDIA_TIMEOUT_MS, signal })
    const files = readdirSync(dir).filter((name) => /^audio\./i.test(name))
    if (files.length === 0) throw new Error('yt-dlp 没有下载到 YouTube 音频')
    const wav = join(dir, 'audio.wav')
    await execFileWithSignal(ffmpeg, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', join(dir, files[0]),
      '-vn', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav,
    ], { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024, signal })
    if (!existsSync(wav) || statSync(wav).size < 1000) throw new Error('YouTube 音频提取结果为空')
    return { dir, wav }
  } catch (error) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
    throw error
  }
}

/** YouTube 的媒体直链偶发 403，重试一次（实测第二次通常能过）。 */
async function downloadAudio({ url, config, onProgress, signal }) {
  let lastError = null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await downloadAudioOnce({ url, config, onProgress, clients: attempt ? [] : MEDIA_CLIENT_ARGS, signal })
    } catch (error) {
      if (isCancelledError(error)) throw error
      lastError = error
    }
  }
  throw lastError || new Error('YouTube 音频下载失败')
}

/** 组装与 fetchContent 同形的内容对象。 */
export function buildYoutubeContent({ meta = {}, id, url, transcript = '', timedTranscript = '', transcriptSource = '' } = {}) {
  const videoId = String(id || meta.videoId || '').trim()
  const text = String(transcript || '').trim()
  const desc = String(meta.desc || '')
  const tags = Array.isArray(meta.tags) ? meta.tags : []
  const chapters = Array.isArray(meta.chapters) ? meta.chapters : []
  const contentSource = text ? (transcriptSource || 'youtube-subtitle') : 'metadata'
  return {
    source: 'youtube',
    platform: 'youtube',
    sourceLabel: sourceLabel('youtube'),
    videoId,
    bvid: null,
    title: String(meta.title || '').trim() || '未命名 YouTube 视频',
    url: String(url || '').trim() || youtubeWatchUrl(videoId),
    author: String(meta.author || '').trim(),
    owner: String(meta.author || '').trim(),
    desc,
    tags,
    categories: Array.isArray(meta.categories) ? meta.categories : [],
    knowledgeGate: String(meta.knowledgeGate || ''),
    duration: Number(meta.duration) || 0,
    publishedAt: String(meta.publishedAt || ''),
    chapters,
    transcript: text,
    timedTranscript: String(timedTranscript || ''),
    transcriptSource: text ? contentSource : '',
    contentSource,
    comments: [],
    danmaku: [],
    matched: true,
    fetchStats: {
      desc: desc.length,
      tags: tags.length,
      transcript: text.length,
      danmaku: 0,
      comments: 0,
      totalDanmaku: 0,
      totalComments: 0,
    },
  }
}

/**
 * 第一步：轻量元数据抓取。只跑 yt-dlp -J（或读已有缓存），不下载字幕/音频，也不调用 Whisper。
 * 返回的 metadataGate 是 note-gate.metadataNoteGate 的完整结果，供 W2.6 做统一三分支。
 * 返回值直接交给 fetchYoutubeTranscript(metadata, ...)。
 */
export async function fetchYoutubeMetadata({ url = '', config = {}, force = false, automatic = false, confirmed = false, onProgress, signal } = {}) {
  throwIfCancelled(signal)
  const id = extractYoutubeId(url)
  if (!id) throw new Error('无法从链接中识别 YouTube 视频 ID')
  const watchUrl = youtubeWatchUrl(id)
  let staleCache = null

  if (!force) {
    const hit = readCache(id, config)
    if (hit) {
      const content = hit.content
      // 旧缓存没有 timedTranscript 字段时重建一次，否则无章节视频切不出逻辑段。
      const complete = hit.version >= YOUTUBE_CACHE_VERSION && typeof content.timedTranscript === 'string'
      if (complete) {
        const cachedGate = metadataNoteGate({
          source: 'youtube',
          categories: content.categories,
          title: content.title,
          desc: content.desc,
          tags: content.tags,
        })
        const emptyTranscript = !String(content.transcript || '').trim()
        const refreshEmpty = emptyTranscript && (confirmed || config.fetchTranscript !== false)
        if (!refreshEmpty) {
          const skipMessage = automatic && !force && !confirmed && cachedGate.decision === METADATA_GATE.SKIP
          if (onProgress) onProgress({ stage: 'cache', message: skipMessage ? '命中 YouTube 缓存（元数据判定跳过）' : '命中 YouTube 缓存', videoId: id })
          return { id, url: watchUrl, meta: null, content: { ...content, knowledgeGate: cachedGate.decision }, metadataGate: cachedGate, fromCache: true, complete: true, staleCache: null }
        }
        // 旧缓存为空字幕（可能由转写瞬时失败写入）时重拉一次；不直接相信空转写。
        staleCache = content
      } else {
        staleCache = content
      }
    }
  }

  const ready = await ensureYtDlp(config, { onProgress, signal })
  if (!ready.ok) throw new Error('未找到 yt-dlp，自动安装也失败：' + (ready.error || '未知原因'))
  throwIfCancelled(signal)

  let meta = null
  try {
    meta = await fetchMetadata({ url: watchUrl, config, onProgress, signal })
  } catch (error) {
    if (isCancelledError(error)) throw error
    if (staleCache) {
      if (onProgress) onProgress({ stage: 'cache', message: 'YouTube 信息刷新失败，沿用旧缓存', videoId: id })
      // 旧缓存没有 categories，不能当成 allow；交给上层按 review 再判断。
      return {
        id, url: watchUrl, meta: null,
        content: { ...staleCache, knowledgeGate: METADATA_GATE.REVIEW },
        metadataGate: { decision: METADATA_GATE.REVIEW, reason: 'cache-refresh-failed', marker: null },
        fromCache: true, complete: true, staleCache: null,
      }
    }
    throw error
  }
  if (meta.isLive) throw new Error('该 YouTube 视频正在直播，暂不处理')

  const metadataGate = metadataNoteGate({
    source: 'youtube',
    categories: meta.categories,
    title: meta.title,
    desc: meta.desc,
    tags: meta.tags,
  })
  meta.knowledgeGate = metadataGate.decision
  return {
    id,
    url: watchUrl,
    meta,
    content: buildYoutubeContent({ meta, id, url: watchUrl }),
    metadataGate,
    fromCache: false,
    complete: false,
    staleCache,
  }
}

/**
 * 第二步：按统一三分支取字幕/转写。
 * mode='review' 只抓已有字幕（不自动 Whisper；分类样本最多 1500 字；无字幕返回 pending）；
 * mode='allow' 在无字幕且允许时下载音频并本地 Whisper；mode='skip' 直接返回元数据。
 * 返回值：{ content, metadataGate, transcriptSample, pending, pendingReason, transcriptionFailed }。
 */
export async function fetchYoutubeTranscript(metadata, { config = {}, mode = 'allow', signal, onProgress, maxTranscriptChars = 1500, writeCache: persist = true } = {}) {
  throwIfCancelled(signal)
  if (!metadata || typeof metadata !== 'object') throw new Error('fetchYoutubeTranscript 需要 fetchYoutubeMetadata 的返回值')
  const metadataGate = metadata.metadataGate || { decision: METADATA_GATE.ALLOW }
  const sampleLimit = Math.max(0, Math.min(1500, Number(maxTranscriptChars) || 1500))
  const wrap = (content, extra = {}) => ({
    content,
    metadataGate,
    transcriptSample: String(content?.transcript || '').slice(0, sampleLimit),
    pending: extra.pending === true,
    pendingReason: extra.pendingReason || '',
    transcriptionFailed: extra.transcriptionFailed === true,
  })
  if (metadata.complete) return wrap(metadata.content)
  if (mode === 'skip') return wrap(metadata.content)

  const id = String(metadata.id || '')
  const watchUrl = metadata.url || youtubeWatchUrl(id)
  const meta = metadata.meta
  if (!meta) throw new Error('fetchYoutubeTranscript 缺少元数据，请先调用 fetchYoutubeMetadata')
  const staleCache = metadata.staleCache || null

  let transcript = ''
  let timedTranscript = ''
  let transcriptSource = ''
  const track = pickYoutubeSubtitle(meta)
  if (track) {
    if (onProgress) {
      onProgress({
        stage: 'subtitle',
        message: track.auto ? '下载 YouTube 自动字幕' : '下载 YouTube 字幕',
        videoId: id,
        lang: track.lang,
      })
    }
    const subtitle = await downloadSubtitle({ url: watchUrl, track, config, signal })
    if (subtitle?.text) {
      transcript = subtitle.text
      transcriptSource = subtitle.source
      // 字幕自带时间轴，一并带上：没有原生章节的 YouTube 视频靠它切逻辑段
      timedTranscript = subtitle.timed || ''
      if (onProgress) onProgress({ stage: 'subtitle-ok', message: '已获取 YouTube 字幕', videoId: id, length: transcript.length })
    }
  }

  // 字幕抓取失败但旧缓存里还有逐字稿时，先沿用旧文本，避免长视频被降级成 metadata-only
  if (!transcript && staleCache?.transcript) {
    transcript = staleCache.transcript
    timedTranscript = String(staleCache.timedTranscript || '')
    transcriptSource = staleCache.transcriptSource || ''
    if (onProgress) onProgress({ stage: 'cache', message: '字幕刷新失败，沿用旧转写', videoId: id })
  }

  if (mode === 'review') {
    const content = buildYoutubeContent({ meta, id, url: watchUrl, transcript, timedTranscript, transcriptSource })
    const pending = !String(transcript || '').trim()
    return wrap(content, { pending, pendingReason: pending ? PENDING_REASONS.NO_TRANSCRIPT : '' })
  }

  let transcriptionFailed = false
  if (!transcript && config.fetchTranscript !== false) {
    try {
      throwIfCancelled(signal)
      const modelReady = await ensureWhisperModel(config)
      if (!modelReady.ok) throw new Error(modelReady.error || '未找到可用的 Whisper 模型')
      if (onProgress) onProgress({ stage: 'audio', message: '没有可用字幕，下载音频后本地转写', videoId: id })
      const audio = await downloadAudio({ url: watchUrl, config, onProgress, signal })
      try {
        const estimateMinutes = estimateTranscribeMinutes(meta.duration)
        if (onProgress) {
          onProgress({
            stage: 'transcribe',
            message: estimateMinutes > 0
              ? '本地 Whisper 转写中，预计约 ' + estimateMinutes + ' 分钟'
              : '本地 Whisper 转写中',
            videoId: id,
            title: meta.title,
            author: meta.author,
            duration: meta.duration,
            estimateMinutes,
          })
        }
        const transcription = await transcribeAudio(audio.wav, {
          title: meta.title,
          author: meta.author,
          tags: meta.tags,
          config,
          language: guessWhisperLanguage(meta),
          totalSeconds: meta.duration,
          signal,
          onProgress: (progress) => onProgress && onProgress({
            stage: 'transcribe-progress',
            message: '本地 Whisper 转写中 ' + progress.percent + '%',
            videoId: id,
            title: meta.title,
            author: meta.author,
            percent: progress.percent,
          }),
        })
        transcript = transcription.text
        timedTranscript = transcription.timed
        transcriptSource = 'whisper'
        if (!String(transcript || '').trim()) transcriptionFailed = true
      } finally {
        try { rmSync(audio.dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
      }
    } catch (error) {
      if (isCancelledError(error)) throw error
      transcriptionFailed = true
      // 转写失败不影响元数据笔记，交给上层标记「内容依据有限」。
      if (onProgress) {
        onProgress({
          stage: 'transcribe-failed',
          message: '音频转写失败：' + (error?.message || error),
          videoId: id,
        })
      }
    }
  }

  const content = buildYoutubeContent({ meta, id, url: watchUrl, transcript, timedTranscript, transcriptSource })
  // review/no-Whisper 不写完整缓存；音频或 Whisper 瞬时失败也不写入 30 天空字幕缓存。
  if (persist && !transcriptionFailed) writeCache(id, content, config)
  return wrap(content, { transcriptionFailed })
}

/**
 * 兼容旧调用：元数据先行 → 按原自动 gate 规则决定是否取字幕/转写。
 * 新代码（W2.6）应直接分两步调用 fetchYoutubeMetadata / fetchYoutubeTranscript。
 */
export async function fetchYoutubeContent({ url = '', title = '', config = {}, force = false, automatic = false, confirmed = false, onProgress, signal } = {}) {
  const metadata = await fetchYoutubeMetadata({ url, config, force, automatic, confirmed, onProgress, signal })
  if (metadata.complete) return metadata.content
  if (automatic && !force && !confirmed && metadata.metadataGate.decision === METADATA_GATE.SKIP) return metadata.content
  const reviewMode = automatic && !confirmed && metadata.metadataGate.decision === METADATA_GATE.REVIEW
  const result = await fetchYoutubeTranscript(metadata, {
    config, mode: reviewMode ? 'review' : 'allow', signal, onProgress,
  })
  return result.content
}

const YOUTUBE_PLAYLIST_ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/

/** 仅用于 YouTube 播放列表枚举：只接受白名单 id，返回固定规范化地址。 */
export function youtubePlaylistUrl(playlistId) {
  const id = String(playlistId || '')
  if (!YOUTUBE_PLAYLIST_ID_RE.test(id)) throw new Error('无效的 YouTube 播放列表 id')
  return 'https://www.youtube.com/playlist?list=' + id
}

function normalizePlaylistEntry(entry) {
  if (!entry || typeof entry !== 'object') return { videoId: '', title: '', durationSec: null }
  let videoId = ''
  for (const candidate of [entry.videoId, entry.id]) {
    if (typeof candidate === 'string' && YOUTUBE_VIDEO_ID_RE.test(candidate.trim())) { videoId = candidate.trim(); break }
  }
  if (!videoId) {
    for (const candidate of [entry.webpage_url, entry.url]) {
      if (typeof candidate === 'string' && candidate) {
        const id = extractYoutubeId(candidate)
        if (id && YOUTUBE_VIDEO_ID_RE.test(id)) { videoId = id; break }
      }
    }
  }
  const rawDuration = entry.duration ?? entry.duration_seconds
  const duration = rawDuration == null || rawDuration === '' ? NaN : Number(rawDuration)
  return {
    videoId,
    title: entry.title == null ? '' : String(entry.title).trim(),
    durationSec: Number.isFinite(duration) && duration >= 0 ? duration : null,
  }
}

/** 解析 yt-dlp 的 -J 播放列表输出；entries 原序保留，缺失/非法 videoId 令 videoId 为空。 */
export function parseYoutubePlaylistJson(raw) {
  let data
  try { data = JSON.parse(String(raw || '')) } catch { throw new Error('yt-dlp 返回的 YouTube 播放列表数据无法解析') }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('yt-dlp 返回的 YouTube 播放列表数据无法解析')
  const entries = Array.isArray(data.entries) ? data.entries.map(normalizePlaylistEntry) : []
  return { title: String(data.title || '').trim(), entries }
}

/**
 * 枚举 YouTube 播放列表（只读元数据）。只把规范化后的 playlist URL 以参数数组交给 yt-dlp，
 * 不接触原始用户输入、不经过 shell。runner 可注入用于测试。
 */
export async function fetchYoutubePlaylist(playlistId, { config = {}, signal, runner = runYtDlp } = {}) {
  const url = youtubePlaylistUrl(playlistId)
  try {
    const raw = await runner([
      '-J',
      '--flat-playlist',
      '--ignore-errors',
      '--no-warnings',
      '--skip-download',
      url,
    ], { config, signal })
    return parseYoutubePlaylistJson(raw)
  } catch (error) {
    if (isCancelledError(error)) throw error
    const wrapped = new Error('YouTube 播放列表枚举失败：' + String(error?.message || error))
    wrapped.code = 'collection-fetch-failed'
    throw wrapped
  }
}
