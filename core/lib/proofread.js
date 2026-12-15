import { createHash } from 'node:crypto'
import { atomicWrite } from './state.js'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { callLlm, parseJson, resolveModel } from './analyze.js'

/** 只有自动识别出来的字幕才做专名校对；人工字幕保持原样。 */
export const PROOFREAD_SOURCES = Object.freeze(['ai-subtitle', 'whisper', 'auto-subtitle'])

export const PROOFREAD_KINDS = Object.freeze(['person', 'place', 'work', 'org', 'event', 'term', 'number'])

export const PROOFREAD_VERSION = 4
export const PROOFREAD_RULE_VERSION = 'proofread-rules-v2'
const MAX_CHUNK_CHARS = 2500
const CHUNK_OVERLAP = 200
const PROOFREAD_CONCURRENCY = 3
const MAX_CORRECTION_CHARS = 80
const MAX_LENGTH_DELTA = 12

const PROOFREAD_SYSTEM = [
  '你是字幕专名校对器。你的唯一任务是从自动识别字幕中找出同音/近音造成的专名错误，并给出最小修正。',
  '只处理：人名、地名、作品名、机构名、历史事件、专业术语、数字。',
  '不要改普通句子、语序、标点、口语和语气；不要润色；不要补充字幕里没有的信息；不要输出解释。',
  '只返回 JSON，不要 Markdown 代码块，不要前后说明。',
  'JSON 格式：{"corrections":[{"before":"字幕原文中逐字出现的连续短片段","after":"修正后的同一片段","kind":"person|place|work|org|event|term|number","confidence":"high|medium","reason":"一句话","sourceStart":12}]}',
  '规则：before 必须能在给定字幕中逐字找到；before 和 after 都不含换行，长度不超过 80 字；同一词出现多次时，before 和 after 都要带一小段可唯一定位的原句，只改错的那几个字，前后文保持不变；可以用 sourceStart 标明这次修改在这段字幕里的原文位置（从 0 开始）；数字、百分比和带括号的时间码不得改；不确定就不要输出。',
  '请按字幕顺序逐段扫描，不要只挑最明显的几个；人名、地名、作品、机构、历史事件、术语、数字都要检查，把本段内所有确定的错误都列出来。',
].join('\n')

const PROMPT_FINGERPRINT = createHash('sha256').update(PROOFREAD_SYSTEM + '\u0000' + PROOFREAD_RULE_VERSION).digest('hex').slice(0, 24)

function cleanText(value) {
  return typeof value === 'string' ? value.replace(/\r/g, '').trim() : ''
}

function codePointLength(value) {
  return [...String(value)].length
}

function stripTimestamps(value) {
  return String(value || '').replace(/^\[\d{1,3}:\d{2}(?::\d{2})?\]\s*/gm, '')
}

function abortError(signal, fallback) {
  const reason = signal?.reason
  if (reason instanceof Error) return reason
  const error = fallback instanceof Error ? fallback : new Error(typeof reason === 'string' ? reason : '校对已取消')
  if (!error.name || error.name === 'Error') error.name = 'AbortError'
  if (!error.code) error.code = 'ABORT_ERR'
  return error
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError(signal)
}

export function shouldProofread(source) {
  return PROOFREAD_SOURCES.includes(String(source || '').trim().toLowerCase())
}

function findOccurrenceStarts(text, needle) {
  const haystack = String(text || '')
  const part = String(needle || '')
  if (!part) return []
  const out = []
  let at = haystack.indexOf(part)
  while (at >= 0) {
    out.push(at)
    at = haystack.indexOf(part, at + 1)
  }
  return out
}

/** 把长字幕切成带少量重叠的块，不截断尾部。 */
export function splitProofreadChunks(text, { maxChars = MAX_CHUNK_CHARS, overlap = CHUNK_OVERLAP } = {}) {
  return splitProofreadChunkSpans(text, { maxChars, overlap }).map((span) => span.text)
}

/** 与 splitProofreadChunks 相同的切法，但保留每块在原文字符串中的绝对偏移。 */
export function splitProofreadChunkSpans(text, { maxChars = MAX_CHUNK_CHARS, overlap = CHUNK_OVERLAP } = {}) {
  const source = String(text || '')
  if (!source) return []
  if (source.length <= maxChars) return [{ text: source, start: 0, end: source.length }]

  const spans = []
  let start = 0
  while (start < source.length) {
    let end = Math.min(start + maxChars, source.length)
    if (end < source.length) {
      const window = source.slice(start, end)
      const candidates = ['\n', '。', '！', '？', '；', '.', '!', '?', ';']
      let cut = -1
      for (const mark of candidates) cut = Math.max(cut, window.lastIndexOf(mark))
      if (cut > Math.floor(maxChars * 0.55)) end = start + cut + 1
    }
    spans.push({ text: source.slice(start, end), start, end })
    if (end >= source.length) break
    const next = end - overlap
    start = next > start ? next : end
  }
  return spans
}

export function buildProofreadPrompt({ title = '', source = '', text = '', index = 1, total = 1 } = {}) {
  const sourceLabel = source === 'whisper' ? 'Whisper 本地转写' : source === 'auto-subtitle' ? 'YouTube 自动字幕' : 'B 站 AI 字幕'
  const head = [
    '视频标题：' + (title || '未命名'),
    '字幕来源：' + sourceLabel + '（自动识别，可能有同音错字）',
    '这是第 ' + index + '/' + total + ' 段字幕。只输出本段内能逐字找到的修正。',
  ].join('\n')
  return head + '\n\n字幕原文：\n' + text
}

export function parseProofreadJson(text) {
  if (typeof text !== 'string' || !text.trim()) return null
  const parsed = parseJson(text)
  if (!parsed || typeof parsed !== 'object') return null
  if (Array.isArray(parsed)) return { corrections: parsed }
  if (Array.isArray(parsed.corrections)) return parsed
  return null
}

function lineNumberAt(text, index) {
  return String(text || '').slice(0, Math.max(0, index)).split('\n').length - 1
}

function segmentIdsFor(text, start, end) {
  if (!Number.isInteger(start)) return []
  const first = lineNumberAt(text, start)
  const last = lineNumberAt(text, Math.max(start, Number.isInteger(end) ? end - 1 : start))
  const ids = []
  for (let i = first; i <= last; i += 1) ids.push(i)
  return ids
}

/**
 * 校验模型给出的修正，并给每条记录附上原文坐标。
 * 重复词没有唯一上下文/坐标时拒绝，绝不全局替换。
 * 返回 { corrections, rejected }；rejected 只用于审计，不参与替换。
 */
export function normalizeCorrections(raw, { transcript = '', segments = null } = {}) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.corrections) ? raw.corrections : []
  const rejected = []
  const byLocation = new Map()
  const text = String(transcript || '')

  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const before = cleanText(item.before ?? item.original ?? item.wrong)
    const after = cleanText(item.after ?? item.corrected ?? item.right)
    const kind = cleanText(item.kind).toLowerCase()
    const confidence = cleanText(item.confidence).toLowerCase() === 'high' ? 'high' : 'medium'
    const reason = cleanText(item.reason).slice(0, 120)

    if (!before || !after) {
      rejected.push({ before, after, reason: 'empty' })
      continue
    }
    if (before === after) {
      rejected.push({ before, after, reason: 'unchanged' })
      continue
    }
    if (before.includes('\n') || after.includes('\n')) {
      rejected.push({ before, after, reason: 'newline' })
      continue
    }
    if (codePointLength(before) < 2 || codePointLength(before) > MAX_CORRECTION_CHARS || codePointLength(after) > MAX_CORRECTION_CHARS) {
      rejected.push({ before, after, reason: 'length' })
      continue
    }
    if (Math.abs(codePointLength(after) - codePointLength(before)) > MAX_LENGTH_DELTA) {
      rejected.push({ before, after, reason: 'delta' })
      continue
    }
    if (/[0-9０-９%％]/.test(before + after)) {
      rejected.push({ before, after, reason: 'numeric' })
      continue
    }

    const occurrences = text ? findOccurrenceStarts(text, before) : []
    let sourceStart = null
    const explicit = item.sourceStart ?? item.source_start ?? item.start
    if (explicit !== undefined && explicit !== null && explicit !== '') {
      const candidate = Number(explicit)
      if (Number.isInteger(candidate) && candidate >= 0 && text.slice(candidate, candidate + before.length) === before) {
        sourceStart = candidate
      } else {
        rejected.push({ before, after, reason: 'bad-location' })
        continue
      }
    } else if (!text) {
      sourceStart = null
    } else if (occurrences.length === 1) {
      sourceStart = occurrences[0]
    } else if (occurrences.length > 1) {
      const context = cleanText(item.context ?? item.sentence ?? '')
      if (context.includes(before)) {
        const contextHits = findOccurrenceStarts(text, context)
        if (contextHits.length === 1) sourceStart = contextHits[0] + context.indexOf(before)
      }
      if (sourceStart === null && Number.isInteger(Number(item.occurrence))) {
        const nth = Number(item.occurrence)
        if (nth >= 1 && nth <= occurrences.length) sourceStart = occurrences[nth - 1]
      }
      if (sourceStart === null) {
        rejected.push({ before, after, reason: 'ambiguous-location' })
        continue
      }
    } else {
      rejected.push({ before, after, reason: 'not-found' })
      continue
    }

    const sourceEnd = sourceStart === null ? null : sourceStart + before.length
    const ids = sourceStart === null ? [] : segmentIdsFor(text, sourceStart, sourceEnd)
    const correction = {
      before,
      after,
      kind: PROOFREAD_KINDS.includes(kind) ? kind : 'term',
      confidence,
      reason,
      sourceStart,
      sourceEnd,
      segmentIds: ids,
      applied: false,
      rejectionReason: null,
    }
    const key = (sourceStart === null ? before : before + '\u0000' + sourceStart)
    const existing = byLocation.get(key)
    if (!existing) {
      byLocation.set(key, correction)
      continue
    }
    if (existing.after !== after) {
      if (existing.confidence !== 'high' && correction.confidence === 'high') byLocation.set(key, correction)
      rejected.push({ before, after, reason: 'conflict' })
    }
  }

  const corrections = [...byLocation.values()].sort((a, b) =>
    codePointLength(b.before) - codePointLength(a.before) || (a.sourceStart ?? 0) - (b.sourceStart ?? 0))
  return { corrections, rejected }
}

function skippedRecord(correction, reason) {
  return { ...correction, applied: false, rejectionReason: reason, reason }
}

/** 按原文坐标精确替换；没有坐标的重复 before 一律跳过，不做全局替换。 */
export function applyCorrections(text, corrections, { minConfidence = 'high' } = {}) {
  const source = String(text || '')
  const applied = []
  const skipped = []
  const rank = { high: 2, medium: 1 }
  const threshold = rank[minConfidence] || rank.high
  const candidates = []

  for (const correction of Array.isArray(corrections) ? corrections : []) {
    if (!correction || typeof correction.before !== 'string' || typeof correction.after !== 'string') continue
    if ((rank[correction.confidence] || 0) < threshold) {
      skipped.push(skippedRecord(correction, 'low-confidence'))
      continue
    }
    const before = correction.before
    let start = -1
    if (Number.isInteger(correction.sourceStart) && correction.sourceStart >= 0) {
      if (source.slice(correction.sourceStart, correction.sourceStart + before.length) === before) {
        start = correction.sourceStart
      } else {
        skipped.push(skippedRecord(correction, 'bad-location'))
        continue
      }
    } else {
      const hits = findOccurrenceStarts(source, before)
      if (hits.length === 1) start = hits[0]
      else if (hits.length > 1) {
        skipped.push(skippedRecord(correction, 'ambiguous-location'))
        continue
      } else {
        skipped.push(skippedRecord(correction, 'not-found'))
        continue
      }
    }
    candidates.push({ correction, start, end: start + before.length })
  }

  // 先选长片段（与旧实现一致），重叠的短片段不再应用。
  candidates.sort((a, b) => codePointLength(b.correction.before) - codePointLength(a.correction.before) || a.start - b.start)
  const accepted = []
  for (const candidate of candidates) {
    if (accepted.some((other) => candidate.start < other.end && candidate.end > other.start)) {
      skipped.push(skippedRecord(candidate.correction, 'overlap'))
      continue
    }
    accepted.push(candidate)
  }
  accepted.sort((a, b) => b.start - a.start)
  let output = source
  for (const candidate of accepted) {
    const { correction, start, end } = candidate
    output = output.slice(0, start) + correction.after + output.slice(end)
    applied.push({ ...correction, applied: true, rejectionReason: null, count: 1 })
  }
  return { text: output, applied, skipped }
}

export function mergeCorrections(lists) {
  const byLocation = new Map()
  for (const list of Array.isArray(lists) ? lists : []) {
    for (const correction of Array.isArray(list) ? list : []) {
      if (!correction?.before) continue
      const key = correction.sourceStart === undefined || correction.sourceStart === null
        ? 'text:' + correction.before
        : 'loc:' + correction.sourceStart + ':' + correction.before
      const existing = byLocation.get(key)
      if (!existing) {
        byLocation.set(key, correction)
        continue
      }
      if (existing.after !== correction.after && existing.confidence !== 'high' && correction.confidence === 'high') {
        byLocation.set(key, correction)
      }
    }
  }
  return [...byLocation.values()].sort((a, b) =>
    codePointLength(b.before) - codePointLength(a.before) || (a.sourceStart ?? 0) - (b.sourceStart ?? 0))
}

function serviceIdentity(ctx, config = {}) {
  let resolved = { provider: '', model: '' }
  try { resolved = resolveModel(ctx, config) || resolved } catch { /* 仅缓存键，解析失败时仍用显式配置 */ }
  const safe = {}
  for (const key of ['provider', 'providerId', 'service', 'baseURL', 'baseUrl', 'apiBase', 'apiEndpoint', 'apiVersion', 'organization', 'projectId', 'profileId', 'configName']) {
    const value = config?.[key]
    if ((typeof value === 'string' || typeof value === 'number') && String(value).trim()) safe[key] = String(value)
  }
  // 只收服务/模型身份，绝不把 apiKey、token、headers 等密钥材料放进缓存键。
  return JSON.stringify({
    ...safe,
    provider: String(safe.provider || resolved.provider || ''),
    model: String(resolved.model || config?.model || ''),
    configuredModel: String(config?.model || ''),
  })
}

export function buildProofreadCacheKey(ctx, config, { title = '', source = '', text = '', chunkChars = MAX_CHUNK_CHARS, chunkOverlap = CHUNK_OVERLAP } = {}) {
  const material = JSON.stringify([
    PROOFREAD_VERSION,
    PROOFREAD_RULE_VERSION,
    PROMPT_FINGERPRINT,
    chunkChars,
    chunkOverlap,
    title,
    source,
    serviceIdentity(ctx, config),
    text,
  ])
  return createHash('sha256').update(material).digest('hex')
}

async function readCachedCorrections(cachePath) {
  if (!cachePath) return null
  try {
    const parsed = JSON.parse(await readFile(cachePath, 'utf8'))
    if (!parsed || parsed.version !== PROOFREAD_VERSION || !Array.isArray(parsed.corrections)) return null
    return parsed
  } catch {
    return null
  }
}

async function writeCachedCorrections(cachePath, payload) {
  if (!cachePath) return
  try {
    atomicWrite(cachePath, JSON.stringify(payload), { mode: 0o600 })
  } catch {
    /* 缓存失败不影响笔记生成 */
  }
}

async function requestProofread(ctx, config, prompt, signal) {
  const ask = async (suffix = '') => {
    throwIfAborted(signal)
    const text = await callLlm(ctx, config, {
      system: PROOFREAD_SYSTEM,
      disableThinking: true,
      signal,
      messages: [{ role: 'user', content: [{ type: 'text', text: suffix ? prompt + '\n\n' + suffix : prompt }] }],
      maxTokens: 4096,
    })
    return parseProofreadJson(text)
  }
  const first = await ask()
  if (first) return first
  throwIfAborted(signal)
  return ask('上一次输出无法解析。请只返回一个 JSON 对象，形如 {"corrections":[...]}；没有可修正项时返回 {"corrections":[]}。')
}

async function mapWithConcurrency(tasks, limit) {
  const results = new Array(tasks.length)
  if (!tasks.length) return results
  let next = 0
  const workers = Array.from({ length: Math.min(Math.max(1, limit), tasks.length) }, async () => {
    while (next < tasks.length) {
      const index = next
      next += 1
      results[index] = await tasks[index]()
    }
  })
  await Promise.all(workers)
  return results
}

/** 去掉每行开头的时间码，同时保留字符到 timedTranscript 原串的索引表。 */
function buildTimedView(timedText) {
  const text = String(timedText || '')
  let view = ''
  const map = []
  let i = 0
  let lineStart = true
  while (i < text.length) {
    if (lineStart) {
      let j = i
      while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j += 1
      if (text[j] === '[') {
        const close = text.indexOf(']', j + 1)
        const inside = close >= 0 ? text.slice(j + 1, close) : ''
        if (close >= 0 && /^\d{1,3}:\d{2}(?::\d{2})?$/.test(inside)) {
          i = close + 1
          while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i += 1
          lineStart = false
          continue
        }
      }
    }
    view += text[i]
    map.push(i)
    lineStart = text[i] === '\n'
    i += 1
  }
  return { text: view, map }
}

function translateCorrectionsToTimed(transcriptText, timedText, corrections) {
  const timedView = buildTimedView(timedText)
  if (!timedView.text) return []
  const out = []
  for (const correction of corrections) {
    if (!Number.isInteger(correction.sourceStart)) continue
    let candidate = null
    if (timedView.text === transcriptText && correction.sourceStart < timedView.text.length) {
      candidate = correction.sourceStart
    } else {
      const prior = findOccurrenceStarts(transcriptText, correction.before).filter((i) => i < correction.sourceStart).length
      const hits = findOccurrenceStarts(timedView.text, correction.before)
      if (hits[prior] !== undefined) candidate = hits[prior]
    }
    if (candidate === null || timedView.text.slice(candidate, candidate + correction.before.length) !== correction.before) continue
    const endMap = timedView.map[candidate + correction.before.length - 1]
    if (!Number.isInteger(endMap)) continue
    out.push({ ...correction, sourceStart: timedView.map[candidate], sourceEnd: endMap + 1 })
  }
  return out
}

function annotateApplied(corrections, applied, skipped) {
  const key = (item) => [item.sourceStart, item.before, item.after].join('\u0000')
  const appliedKeys = new Set(applied.map(key))
  const skipMap = new Map(skipped.map((item) => [key(item), item.rejectionReason || item.reason || 'not-applied']))
  return corrections.map((item) => appliedKeys.has(key(item))
    ? { ...item, applied: true, rejectionReason: null }
    : { ...item, applied: false, rejectionReason: skipMap.get(key(item)) || 'not-applied' })
}

/**
 * 校对自动字幕。返回带定位的修改记录和校对后的 transcript/timedTranscript；
 * 失败时回退原文，绝不阻塞总结。
 */
export async function proofreadTranscript(ctx, config = {}, {
  title = '',
  transcript = '',
  timedTranscript = '',
  source = '',
  cacheDir = '',
  chunkChars = MAX_CHUNK_CHARS,
  chunkOverlap = CHUNK_OVERLAP,
  concurrency = PROOFREAD_CONCURRENCY,
  signal = null,
} = {}) {
  const plain = String(transcript || '')
  const timed = String(timedTranscript || '')
  const timedView = buildTimedView(timed)
  const textForPrompt = plain.trim() ? plain : timedView.text
  const stats = {
    source,
    cached: false,
    chunks: 0,
    corrections: 0,
    applied: 0,
    skipped: 0,
    errors: [],
    reused: 0,
  }

  throwIfAborted(signal)
  if (!textForPrompt.trim() || !shouldProofread(source) || config?.transcriptProofread === false) {
    return { transcript: plain, timedTranscript: timed, corrections: [], stats }
  }

  const hash = buildProofreadCacheKey(ctx, config, { title, source, text: plain + '\u0000' + timed, chunkChars, chunkOverlap })
  const cachePath = cacheDir ? join(cacheDir, 'proofread', hash + '.json') : ''
  const cached = await readCachedCorrections(cachePath)
  let corrections = []

  if (cached && !cached.partial) {
    const normalized = normalizeCorrections(cached, { transcript: textForPrompt })
    corrections = normalized.corrections
    stats.cached = true
    stats.corrections = corrections.length
  } else {
    const spans = splitProofreadChunkSpans(textForPrompt, { maxChars: chunkChars, overlap: chunkOverlap })
    stats.chunks = spans.length
    const completed = { ...cached?.partial }
    const tasks = spans.map((span, index) => async () => {
      try {
        throwIfAborted(signal)
        const saved = cached?.partial?.[index]
        if (Array.isArray(saved)) {
          const normalized = normalizeCorrections(saved, { transcript: span.text })
          completed[index] = normalized.corrections
          stats.reused += 1
          return { corrections: normalized.corrections.map((c) => ({ ...c, sourceStart: c.sourceStart === null ? null : c.sourceStart + span.start, sourceEnd: c.sourceEnd === null ? null : c.sourceEnd + span.start })), rejected: normalized.rejected.length, error: '' }
        }
        const raw = await requestProofread(ctx, config, buildProofreadPrompt({
          title, source, text: span.text, index: index + 1, total: spans.length,
        }), signal)
        if (!raw) return { corrections: [], rejected: 0, error: 'empty-output' }
        const normalized = normalizeCorrections(raw, { transcript: span.text })
        completed[index] = normalized.corrections
        await writeCachedCorrections(cachePath, {
          version: PROOFREAD_VERSION, hash, partial: completed, corrections: [],
        })
        return {
          corrections: normalized.corrections.map((c) => ({ ...c, sourceStart: c.sourceStart === null ? null : c.sourceStart + span.start, sourceEnd: c.sourceEnd === null ? null : c.sourceEnd + span.start })),
          rejected: normalized.rejected.length,
          error: '',
        }
      } catch (error) {
        if (signal?.aborted) throw abortError(signal, error)
        return { corrections: [], rejected: 0, error: String(error?.message || error).slice(0, 200) }
      }
    })
    const results = await mapWithConcurrency(tasks, concurrency)
    const collected = []
    for (const [index, result] of results.entries()) {
      collected.push(result.corrections)
      stats.skipped += result.rejected
      if (result.error) {
        stats.errors.push(result.error)
        ;(stats.failedChunks ||= []).push(index + 1)
      }
    }
    corrections = mergeCorrections(collected)
    stats.corrections = corrections.length
    if (Object.keys(completed).length) {
      await writeCachedCorrections(cachePath, {
        version: PROOFREAD_VERSION,
        hash,
        title,
        source,
        chunkChars,
        chunkOverlap,
        createdAt: new Date().toISOString(),
        corrections,
        ...(stats.errors.length ? { partial: completed } : {}),
        errors: stats.errors,
      })
    }
  }

  throwIfAborted(signal)
  const plainResult = applyCorrections(plain, corrections)
  const timedCorrections = timed ? translateCorrectionsToTimed(plain.trim() ? plain : timedView.text, timed, corrections) : []
  const timedResult = timed ? applyCorrections(timed, timedCorrections) : { text: '', applied: [], skipped: [] }
  stats.applied = plainResult.applied.length + timedResult.applied.length
  stats.skipped += plainResult.skipped.length + timedResult.skipped.length
  // annotate 用 textForPrompt 坐标系（有 plain 时就是 plain 坐标；只有 timed 时是去时间码的 view 坐标）。
  // timedResult.applied 的 sourceStart 已被 translation 改成含时间码的原串坐标，不能拿它来比对。
  const viewResult = plain.trim() ? plainResult : applyCorrections(textForPrompt, corrections)
  const finalCorrections = annotateApplied(corrections, viewResult.applied, viewResult.skipped)
  return {
    transcript: plainResult.text,
    timedTranscript: timedResult.text,
    corrections: finalCorrections,
    stats,
  }
}
