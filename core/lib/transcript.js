/**
 * 视频字幕 / 转写获取。
 *
 * 优先级：
 *  1) 播放器接口（wbi/v2）给出的 AI 字幕或 UP 主字幕（URL 已校验 aid+cid）
 *  2) yt-dlp 下载字幕（先带浏览器 Cookie，失败自动无 Cookie 重试）
 *  3) 下载音频 + 本地 Whisper 转写
 *
 * 每一步失败都会记录在 detail/attempts 中，便于诊断；不再静默返回空文本。
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { BILI_UA, BILI_REFERER, parsePlayerSubtitles, pickSubtitleEntry, subtitleSourceFromEntry } from './bilibili.js'
import { ensureYtDlp } from './ytdlp.js'
import {
  ensureFfmpeg, ensureWhisperModel, estimateTranscribeMinutes, transcribeAudio, guessWhisperLanguage,
  abortSignalWithTimeout, execFileWithSignal, isCancelledError, throwIfCancelled, toCancelledError,
} from './whisper.js'
import { parseSubtitleSegments, parseSubtitleText } from './subtitle-parse.js'

const SUBTITLE_TIMEOUT_MS = 30000
const MEDIA_TIMEOUT_MS = 600000
const CACHE_VERSION = 2
const CACHE_DIR = join(homedir(), '.seen', 'cache', 'transcripts')

/** 字幕缓存键：多 P 必须按 cid 分开，否则 P2 会拿到 P1 的字幕。 */
export function transcriptCacheName(bvid, cid) {
  const id = String(bvid || '').trim()
  const cidText = String(cid || '').trim()
  return encodeURIComponent(cidText ? id + '__' + cidText : id) + '.json'
}

function cachePath(bvid, cid) {
  return join(CACHE_DIR, transcriptCacheName(bvid, cid))
}

function readCache(bvid, cid, config = {}) {
  if (!bvid || config.useTranscriptCache === false) return null
  try {
    const file = cachePath(bvid, cid)
    if (!existsSync(file)) return null
    const days = Number(config.transcriptCacheDays ?? 30)
    const maxAge = (Number.isFinite(days) && days > 0 ? days : 30) * 24 * 60 * 60 * 1000
    if (Date.now() - statSync(file).mtimeMs > maxAge) return null
    const data = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof data?.text === 'string' && data.text.length > 0) {
      return { text: data.text, segments: Array.isArray(data.segments) ? data.segments : [], timed: typeof data.timed === 'string' ? data.timed : '', source: data.source || 'ai-subtitle', detail: 'cache' }
    }
  } catch { /* 忽略缓存错误 */ }
  return null
}

function writeCache(bvid, cid, result) {
  if (!bvid || !result?.text) return
  try {
    mkdirSync(CACHE_DIR, { recursive: true })
    writeFileSync(cachePath(bvid, cid), JSON.stringify({
      version: CACHE_VERSION,
      bvid: String(bvid || ''),
      cid: String(cid || ''),
      text: result.text,
      timed: result.timed || '',
      segments: result.segments,
      source: result.source || 'ai-subtitle',
      savedAt: new Date().toISOString(),
    }), 'utf8')
  } catch { /* 缓存失败不影响主流程 */ }
}


function cleanLegacySrtLine(line) {
  return String(line ?? '')
    .replace(/<[^>]+>/g, '')
    .replace(/\{[^}]+\}/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .trim()
}

/** 旧版对没有时间行的 SRT 文本按 0 秒片段保留文本；仅在新解析器无产出时兜底。 */
function parseLegacySrtSegments(text) {
  const blocks = String(text ?? '').replace(/\r\n/g, '\n').split(/\n{2,}/)
  const segments = []
  for (const block of blocks) {
    const rawLines = block.split('\n').map((line) => line.trim()).filter(Boolean)
    if (rawLines.length === 0) continue
    const index = /^\d+$/.test(rawLines[0]) ? 1 : 0
    const content = rawLines.slice(index).map(cleanLegacySrtLine).filter(Boolean).join(' ').trim()
    if (content) segments.push({ start: 0, end: 0, text: content })
  }
  return segments
}

/** 解析 SRT / VTT 为带时间轴的片段：[{ start, end, text }]。共用 subtitle-parse.js 实现。 */
export function parseSrtSegments(text) {
  const parsed = parseSubtitleSegments(text)
  return parsed.length > 0 ? parsed : parseLegacySrtSegments(text)
}

/** 把片段合并成带时间标记的文本，每块约 maxSeconds 秒。 */
export function buildTimedTranscript(segments, options = {}) {
  const maxSeconds = Number(options.maxSeconds) > 0 ? Number(options.maxSeconds) : 8
  const lines = []
  let bucketStart = null
  let buffer = []
  const flush = () => {
    if (buffer.length === 0) return
    const startSec = Math.max(0, Math.floor(bucketStart ?? 0))
    const mm = String(Math.floor(startSec / 60)).padStart(2, '0')
    const ss = String(startSec % 60).padStart(2, '0')
    lines.push('[' + mm + ':' + ss + '] ' + buffer.join(' '))
    buffer = []
  }
  for (const segment of Array.isArray(segments) ? segments : []) {
    if (!segment || !segment.text) continue
    const start = Number(segment.start) || 0
    if (bucketStart === null) bucketStart = start
    if (start - bucketStart >= maxSeconds && buffer.length > 0) {
      flush()
      bucketStart = start
    }
    buffer.push(segment.text)
  }
  flush()
  return lines.join('\n')
}

/** 解析 SRT / VTT 字幕为纯文本。共用 subtitle-parse.js 实现。 */
export function parseSrt(text) {
  const parsed = parseSubtitleText(text)
  if (parsed) return parsed
  return parseLegacySrtSegments(text).map((segment) => segment.text).join(' ').replace(/\s+/g, ' ').trim()
}

/** 选择字幕：优先 AI 中文，其次中文，最后任意字幕。 */
export function chooseSubtitle(subtitles) {
  if (!Array.isArray(subtitles)) return null
  const list = subtitles.filter((item) => item && typeof item.subtitle_url === 'string' && item.subtitle_url.trim())
  if (list.length === 0) return null
  const priority = ['ai-zh', 'zh-Hans', 'zh-CN', 'zh', 'ai-en', 'en']
  for (const lang of priority) {
    const found = list.find((item) => String(item.lan || '').toLowerCase() === lang.toLowerCase())
    if (found) return found
  }
  const ai = list.find((item) => String(item.lan || '').toLowerCase().startsWith('ai-'))
  return ai || list[0]
}

function subtitleSource(entry) {
  const lan = String(entry?.lan || '').toLowerCase()
  const doc = String(entry?.lan_doc || '').toLowerCase()
  return lan.startsWith('ai-') || doc.includes('ai') || doc.includes('自动') ? 'ai-subtitle' : 'up-subtitle'
}

async function fetchSubtitleText(entry, cookieHeader = '', signal) {
  throwIfCancelled(signal)
  let url = String(entry?.subtitle_url || '').trim()
  if (!url) return ''
  if (url.startsWith('//')) url = 'https:' + url
  const headers = {
    'User-Agent': BILI_UA,
    Referer: BILI_REFERER,
    Accept: 'application/json, text/plain, */*',
    ...(cookieHeader ? { Cookie: cookieHeader } : {}),
  }
  let res
  try {
    res = await fetch(url, { headers, signal: abortSignalWithTimeout(signal, SUBTITLE_TIMEOUT_MS) })
  } catch (error) {
    if (signal?.aborted) throw toCancelledError(signal.reason)
    throw error
  }
  if (!res.ok) return ''
  const data = await res.json()
  const body = Array.isArray(data?.body) ? data.body : []
  return parsePlayerSubtitles(body)
}

async function downloadViaYtDlp({ url, config = {}, signal } = {}) {
  throwIfCancelled(signal)
  if (!url) return { error: '缺少视频地址' }
  const ready = await ensureYtDlp(config, { signal })
  throwIfCancelled(signal)
  if (!ready.ok || !ready.path) return { error: ready.error || 'yt-dlp 不可用' }
  const ytdlp = ready.path
  const langs = Array.isArray(config.transcriptLangs) && config.transcriptLangs.length
    ? config.transcriptLangs.join(',')
    : 'ai-zh,zh-Hans,zh-CN,zh'

  const run = async (cookieBrowser) => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'seen-core-subs-'))
    try {
      const args = [
        '--no-warnings',
        '--skip-download',
        '--write-subs',
        '--write-auto-subs',
        '--sub-langs', langs,
        '--sub-format', 'srt',
        '--convert-subs', 'srt',
        '--no-playlist',
        '-o', join(tmpDir, '%(id)s.%(ext)s'),
      ]
      if (cookieBrowser) args.push('--cookies-from-browser', cookieBrowser)
      args.push(url)
      await execFileWithSignal(ytdlp, args, { timeout: 120000, maxBuffer: 30 * 1024 * 1024, signal })
      const files = []
      for (const entry of readdirSync(tmpDir)) {
        const file = join(tmpDir, entry)
        try { if (statSync(file).isFile() && /\.(?:srt|vtt)$/i.test(entry)) files.push(file) } catch { /* 忽略 */ }
      }
      if (files.length === 0) throw new Error('没有下载到字幕文件')
      files.sort((a, b) => {
        const score = (file) => {
          const name = basename(file).toLowerCase()
          const langScore = name.includes('ai-zh') ? 0 : (name.includes('zh-hans') || name.includes('zh-cn') ? 1 : 2)
          const formatScore = name.endsWith('.srt') ? 0 : 1
          return langScore * 2 + formatScore
        }
        return score(a) - score(b)
      })
      const file = files[0]
      const raw = readFileSync(file, 'utf8')
      const segments = parseSubtitleSegments(raw)
      const text = segments.length
        ? segments.map((segment) => segment.text).join(' ').replace(/\s+/g, ' ').trim()
        : parseSubtitleText(raw)
      if (!text) throw new Error('字幕文件没有可用文本')
      const langSegment = basename(file).split('.').slice(-2, -1)[0] || ''
      return {
        text,
        timed: segments.length ? buildTimedTranscript(segments) : '',
        source: /^ai-/i.test(langSegment) ? 'ai-subtitle' : 'up-subtitle',
        detail: cookieBrowser ? 'yt-dlp' : 'no-cookie',
      }
    } finally {
      try { rmSync(tmpDir, { recursive: true, force: true }) } catch { /* 忽略 */ }
    }
  }

  const attempts = []
  const cookieBrowser = config.useBrowserCookies !== false ? (config.cookieBrowser || 'chrome') : ''
  if (cookieBrowser) {
    try { return await run(cookieBrowser) } catch (error) {
      if (isCancelledError(error)) throw error
      attempts.push('带 Cookie 失败：' + (error?.message || error))
    }
  }
  try { return await run('') } catch (error) {
    if (isCancelledError(error)) throw error
    attempts.push('无 Cookie 失败：' + (error?.message || error))
  }
  return { error: attempts.join('；') || 'yt-dlp 没有找到字幕' }
}

/** 组装 B站音频下载参数（单独导出便于测试）。 */
export function buildBilibiliAudioArgs({ url = '', dir = '', cookieBrowser = '' } = {}) {
  const args = [
    '--no-warnings',
    '--no-playlist',
    '-f', 'bestaudio',
    '-o', join(String(dir ?? ''), 'audio.%(ext)s'),
  ]
  if (cookieBrowser) args.push('--cookies-from-browser', String(cookieBrowser))
  args.push(String(url ?? ''))
  return args
}

async function downloadBilibiliAudio({ url, config = {}, onProgress, signal } = {}) {
  throwIfCancelled(signal)
  if (!url) throw new Error('缺少视频地址')
  const ytdlpReady = await ensureYtDlp(config, { onProgress, signal })
  if (!ytdlpReady.ok || !ytdlpReady.path) throw new Error(ytdlpReady.error || 'yt-dlp 不可用')
  const ffmpegReady = await ensureFfmpeg(config, { onProgress, signal })
  if (!ffmpegReady.ok || !ffmpegReady.path) throw new Error(ffmpegReady.error || 'ffmpeg 不可用')

  const tryDownload = async (cookieBrowser) => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'seen-bili-audio-'))
    try {
      const args = buildBilibiliAudioArgs({ url, dir: tmpDir, cookieBrowser })
      await execFileWithSignal(ytdlpReady.path, args, { timeout: MEDIA_TIMEOUT_MS, maxBuffer: 30 * 1024 * 1024, signal })
      const files = readdirSync(tmpDir).filter((name) => /^audio\./i.test(name))
      if (files.length === 0) throw new Error('没有下载到音频文件')
      const audioFile = join(tmpDir, files[0])
      const wav = join(tmpDir, 'audio-16k.wav')
      await execFileWithSignal(ffmpegReady.path, ['-y', '-i', audioFile, '-vn', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav], { timeout: MEDIA_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024, signal })
      if (!existsSync(wav) || statSync(wav).size < 1000) throw new Error('音频转 wav 失败')
      return { dir: tmpDir, wav }
    } catch (error) {
      try { rmSync(tmpDir, { recursive: true, force: true }) } catch { /* 忽略 */ }
      throw error
    }
  }

  const attempts = []
  const cookieBrowser = config.useBrowserCookies !== false ? (config.cookieBrowser || 'chrome') : ''
  if (cookieBrowser) {
    try { return await tryDownload(cookieBrowser) } catch (error) {
      if (isCancelledError(error)) throw error
      attempts.push('带 Cookie 下载音频失败：' + (error?.message || error))
    }
  }
  try { return await tryDownload('') } catch (error) {
    if (isCancelledError(error)) throw error
    attempts.push('无 Cookie 下载音频失败：' + (error?.message || error))
  }
  throw new Error(attempts.join('；') || '音频下载失败')
}

/**
 * 获取视频字幕文本：先 B站字幕（wbi/v2 已验证 aid+cid），再 yt-dlp，最后音频 + Whisper。
 * 每一步的失败原因都放进 detail/attempts，避免再次出现“瞬间返回空、日志里什么都没有”。
 * @returns {Promise<{ text: string, timed: string, source: string, detail: string, attempts?: string[] }>}
 */
export async function fetchTranscript({ bvid, cid, page = 1, url, title = '', author = '', duration = 0, config = {}, cookieHeader = '', force = false, allowWhisper = true, onProgress, aid = null, subtitleEntries = [], signal } = {}) {
  throwIfCancelled(signal)
  const attempts = []
  try {
    if (!force) {
      const cached = readCache(bvid, cid, config)
      if (cached) return cached
    }
    // 1) 播放器接口已经给出的字幕（wbi/v2 的 AI 字幕 URL 已包含 aid+cid）。
    const picked = pickSubtitleEntry(subtitleEntries, { aid, cid })
    if (picked) {
      try {
        const { text, timed, segments } = await fetchSubtitleText(picked, cookieHeader, signal)
        if (text) {
          const result = { text, timed, segments, source: subtitleSourceFromEntry(picked), detail: 'player-info', page }
          writeCache(bvid, cid, result)
          return result
        }
        attempts.push('播放器字幕为空')
      } catch (error) {
        if (isCancelledError(error)) throw error
        attempts.push('播放器字幕失败：' + (error?.message || error))
      }
    } else if (Array.isArray(subtitleEntries) && subtitleEntries.length > 0) {
      attempts.push('播放器字幕 URL 与当前视频不匹配')
    } else {
      attempts.push('播放器未返回字幕（未登录或 Cookie 不可用）')
    }

    // 2) yt-dlp：优先带 Cookie，失败后自动无 Cookie 重试（B站音频通常无 Cookie 也能拿）。
    const downloaded = await downloadViaYtDlp({ url, config, signal })
    throwIfCancelled(signal)
    if (downloaded?.text) {
      const result = { ...downloaded, page }
      writeCache(bvid, cid, result)
      return result
    }
    if (downloaded?.error) attempts.push(downloaded.error)
  } catch (error) {
    if (isCancelledError(error)) throw error
    attempts.push('字幕尝试失败：' + (error?.message || error))
  }
  if (config.fetchTranscript === false) return { text: '', timed: '', source: '', detail: '已关闭转写', attempts }
  if (allowWhisper === false) return { text: '', timed: '', source: '', detail: 'review 模式不自动 Whisper；没有现成字幕', attempts }

  // 3) 音频 + 本地 Whisper。
  try {
    throwIfCancelled(signal)
    const modelReady = await ensureWhisperModel(config)
    if (!modelReady.ok) return { text: '', timed: '', source: '', detail: modelReady.error || '未找到可用的 Whisper 模型', attempts }
    if (onProgress) onProgress({ stage: 'audio', message: '没有可用字幕，下载音频后本地转写', bvid, page })
    const audio = await downloadBilibiliAudio({ url, config, onProgress, signal })
    try {
      const seconds = Number(duration) || 0
      const estimateMinutes = estimateTranscribeMinutes(seconds)
      if (onProgress) {
        onProgress({
          stage: 'transcribe',
          message: estimateMinutes > 0 ? '本地 Whisper 转写中，预计约 ' + estimateMinutes + ' 分钟' : '本地 Whisper 转写中',
          bvid,
          page,
          title,
          author,
          duration: seconds,
          estimateMinutes,
        })
      }
      const transcription = await transcribeAudio(audio.wav, {
        title,
        author,
        tags: [],
        config,
        language: guessWhisperLanguage({ title }),
        totalSeconds: seconds,
        signal,
        onProgress: (progress) => onProgress && onProgress({
          stage: 'transcribe-progress',
          message: '本地 Whisper 转写中 ' + progress.percent + '%',
          bvid,
          page,
          title,
          author,
          percent: progress.percent,
        }),
      })
      const result = { text: transcription.text, timed: transcription.timed, source: 'whisper', detail: 'whisper', page }
      writeCache(bvid, cid, result)
      return result
    } finally {
      try { rmSync(audio.dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
    }
  } catch (error) {
    if (isCancelledError(error)) throw error
    if (onProgress) onProgress({ stage: 'transcribe-failed', message: '音频转写失败：' + (error?.message || error), bvid, page })
    return { text: '', timed: '', source: '', detail: '转写失败：' + String(error?.message || error || '未知错误'), attempts }
  }
}
