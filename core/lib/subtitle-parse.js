/**
 * 共用 VTT / SRT 字幕解析器。
 *
 * 纯函数、零运行时依赖：覆盖 WEBVTT 头、NOTE/STYLE/REGION 块、cue ID、时间行位置参数、
 * 多行字幕、滚动字幕去重、内嵌时间戳与标签，以及 mm:ss.mmm / hh:mm:ss.mmm 时间格式。
 * 返回 [{ start, end, text }]，时间单位为秒。
 */

const TIMING_LINE = /^\s*((?:\d{1,3}:){1,2}\d{2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d{1,3}:){1,2}\d{2}(?:[.,]\d{1,3})?)(?:\s+.*)?$/

function timestampSeconds(value) {
  const parts = String(value ?? '').trim().replace(',', '.').split(':')
  if (parts.length !== 2 && parts.length !== 3) return null
  const numbers = parts.map((part) => Number(part))
  if (numbers.some((number) => !Number.isFinite(number) || number < 0)) return null
  if (parts.length === 2) return numbers[0] * 60 + numbers[1]
  return numbers[0] * 3600 + numbers[1] * 60 + numbers[2]
}

function parseTimingLine(line) {
  const match = String(line ?? '').match(TIMING_LINE)
  if (!match) return null
  const start = timestampSeconds(match[1])
  const end = timestampSeconds(match[2])
  if (start === null || end === null) return null
  return { start, end: end >= start ? end : start }
}

function decodeEntities(text) {
  return String(text ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try { return String.fromCodePoint(parseInt(hex, 16)) } catch { return '' }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try { return String.fromCodePoint(parseInt(dec, 10)) } catch { return '' }
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
}

function cleanCueLine(line) {
  const withBreaks = String(line ?? '').replace(/<br\s*\/?>/gi, '\n')
  const stripped = withBreaks
    .replace(/<[^>]*>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/\{[^}]*\}/g, '')
  return decodeEntities(stripped)
    .split('\n')
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

function dedupeCueLines(lines, previousLines, emittedLines) {
  let result = lines.slice()
  const maxOverlap = Math.min(result.length, previousLines.length)
  for (let k = maxOverlap; k >= 1; k -= 1) {
    let matched = true
    for (let j = 0; j < k; j += 1) {
      if (result[j] !== previousLines[previousLines.length - k + j]) { matched = false; break }
    }
    if (matched) { result = result.slice(k); break }
  }
  if (result.length === 0) return []
  const last = emittedLines[emittedLines.length - 1]
  if (last) {
    if (result.length === 1) {
      if (result[0] === last) return []
      if (result[0].startsWith(last) && result[0].length > last.length) {
        const rest = result[0].slice(last.length).trim()
        return rest ? [rest] : []
      }
    } else if (result[0].startsWith(last) && result[0].length > last.length) {
      const rest = result[0].slice(last.length).trim()
      if (rest) result[0] = rest
      else result.shift()
    }
  }
  return result
}

/** 解析 SRT / WebVTT 文本为带时间轴的片段：[{ start, end, text }]。 */
export function parseSubtitleSegments(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!source.trim()) return []
  const lines = source.split('\n')
  const segments = []
  let previousLines = []
  const emittedLines = []
  let i = 0
  while (i < lines.length) {
    const trimmed = String(lines[i] ?? '').trim()
    if (!trimmed) { i += 1; continue }
    if (/^WEBVTT(?:\s|$)/i.test(trimmed)) { i += 1; continue }
    if (/^(NOTE|STYLE|REGION)(?:\s|$)/i.test(trimmed)) {
      i += 1
      while (i < lines.length && String(lines[i] ?? '').trim() !== '') i += 1
      continue
    }
    let timingIndex = i
    if (!String(lines[timingIndex] ?? '').includes('-->')) {
      const next = i + 1
      if (next < lines.length && String(lines[next] ?? '').includes('-->') && parseTimingLine(lines[next])) {
        timingIndex = next
      } else {
        i += 1
        continue
      }
    }
    const timing = parseTimingLine(lines[timingIndex])
    if (!timing) { i = timingIndex + 1; continue }
    i = timingIndex + 1
    const rawLines = []
    while (i < lines.length) {
      const raw = String(lines[i] ?? '')
      const line = raw.trim()
      if (!line) { i += 1; break }
      if (line.includes('-->') && parseTimingLine(line)) break
      if (i + 1 < lines.length && String(lines[i + 1] ?? '').includes('-->') && parseTimingLine(lines[i + 1])) break
      const cleaned = cleanCueLine(raw)
      for (const part of cleaned) rawLines.push(part)
      i += 1
    }
    if (rawLines.length === 0) continue
    const freshLines = dedupeCueLines(rawLines, previousLines, emittedLines)
    previousLines = rawLines
    if (freshLines.length === 0) continue
    const content = freshLines.join(' ').replace(/\s+/g, ' ').trim()
    if (!content) continue
    for (const part of freshLines) emittedLines.push(part)
    segments.push({ start: timing.start, end: timing.end, text: content })
  }
  return segments
}

export const parseVttSegments = parseSubtitleSegments

/** 把片段合并为空格分隔的纯文本。 */
export function parseSubtitleText(text) {
  return parseSubtitleSegments(text)
    .map((segment) => segment.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export const parseVtt = parseSubtitleText

export default {
  parseSubtitleSegments,
  parseVttSegments,
  parseSubtitleText,
  parseVtt,
}
