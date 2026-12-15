import { createHash } from 'node:crypto'
import { atomicWrite } from './state.js'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { callLlm, parseJson } from './analyze.js'

/** 只有自动识别出来的字幕才做专名校对；人工字幕保持原样。 */
export const PROOFREAD_SOURCES = Object.freeze(['ai-subtitle', 'whisper', 'auto-subtitle'])

export const PROOFREAD_KINDS = Object.freeze(['person', 'place', 'work', 'org', 'event', 'term', 'number'])

const PROOFREAD_VERSION = 3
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
  'JSON 格式：{"corrections":[{"before":"字幕原文中逐字出现的连续短片段","after":"修正后的同一片段","kind":"person|place|work|org|event|term|number","confidence":"high|medium","reason":"一句话"}]}',
  '规则：before 必须能在给定字幕中逐字找到；before 和 after 都不含换行，长度不超过 80 字；同一词出现多次时，before 和 after 都要带一小段可唯一定位的原句，只改错的那几个字，前后文保持不变；不确定就不要输出。',
  '请按字幕顺序逐段扫描，不要只挑最明显的几个；人名、地名、作品、机构、历史事件、术语、数字都要检查，把本段内所有确定的错误都列出来。',
].join('\n')

function cleanText(value) {
  return typeof value === 'string' ? value.replace(/\r/g, '').trim() : ''
}

function codePointLength(value) {
  return [...String(value)].length
}

function stripTimestamps(value) {
  return String(value || '').replace(/^\[\d{1,3}:\d{2}(?::\d{2})?\]\s*/gm, '')
}

export function shouldProofread(source) {
  return PROOFREAD_SOURCES.includes(String(source || '').trim().toLowerCase())
}

/** 把长字幕切成带少量重叠的块，不截断尾部。 */
export function splitProofreadChunks(text, { maxChars = MAX_CHUNK_CHARS, overlap = CHUNK_OVERLAP } = {}) {
  const source = String(text || '')
  if (!source) return []
  if (source.length <= maxChars) return [source]

  const chunks = []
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
    chunks.push(source.slice(start, end))
    if (end >= source.length) break
    const next = end - overlap
    start = next > start ? next : end
  }
  return chunks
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

/**
 * 校验模型给出的修正。只保留能精确命中原文、改动幅度小、字段合法的项。
 * 返回 { corrections, rejected }；rejected 只用于审计，不参与替换。
 */
export function normalizeCorrections(raw, { transcript = '' } = {}) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.corrections) ? raw.corrections : []
  const rejected = []
  const byBefore = new Map()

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
    if (transcript && !transcript.includes(before)) {
      rejected.push({ before, after, reason: 'not-found' })
      continue
    }

    const correction = {
      before,
      after,
      kind: PROOFREAD_KINDS.includes(kind) ? kind : 'term',
      confidence,
      reason,
    }
    const existing = byBefore.get(before)
    if (!existing) {
      byBefore.set(before, correction)
      continue
    }
    if (existing.after !== after) {
      if (existing.confidence !== 'high' && correction.confidence === 'high') {
        byBefore.set(before, correction)
      }
      rejected.push({ before, after, reason: 'conflict' })
    }
  }

  const corrections = [...byBefore.values()].sort((a, b) => codePointLength(b.before) - codePointLength(a.before))
  return { corrections, rejected }
}

/** 按 before 长度从长到短精确替换，避免短片段先改掉长片段的一部分。 */
export function applyCorrections(text, corrections, { minConfidence = 'high' } = {}) {
  let output = String(text || '')
  const applied = []
  const skipped = []
  const rank = { high: 2, medium: 1 }
  const threshold = rank[minConfidence] || rank.high

  for (const correction of Array.isArray(corrections) ? corrections : []) {
    if (!correction || typeof correction.before !== 'string' || typeof correction.after !== 'string') continue
    if ((rank[correction.confidence] || 0) < threshold) {
      skipped.push({ ...correction, reason: 'low-confidence' })
      continue
    }
    if (!correction.before || !output.includes(correction.before)) {
      skipped.push({ ...correction, reason: 'not-found' })
      continue
    }
    const { before, after } = correction
    const at = output.indexOf(before)
    const line = output.slice(output.lastIndexOf('\n', at) + 1)
    const stamp = line.match(/^\[\d+:\d+(?::\d+)?\]/)?.[0] || ''
    // 无定位的重复词保持原状。数字建议仅供核对，不能改变原始证据。
    if (output.indexOf(before, at + 1) >= 0 || at < output.length - line.length + stamp.length ||
        /\d/.test(before + after) || before.includes('[') || after.includes('[')) {
      skipped.push({ ...correction, reason: 'ambiguous-or-protected' })
      continue
    }
    output = output.slice(0, at) + after + output.slice(at + before.length)
    applied.push({ ...correction, count: 1 })
  }
  return { text: output, applied, skipped }
}

export function mergeCorrections(lists) {
  const byBefore = new Map()
  for (const list of Array.isArray(lists) ? lists : []) {
    for (const correction of Array.isArray(list) ? list : []) {
      if (!correction?.before) continue
      const existing = byBefore.get(correction.before)
      if (!existing) {
        byBefore.set(correction.before, correction)
        continue
      }
      if (existing.after !== correction.after && existing.confidence !== 'high' && correction.confidence === 'high') {
        byBefore.set(correction.before, correction)
      }
    }
  }
  return [...byBefore.values()].sort((a, b) => codePointLength(b.before) - codePointLength(a.before))
}

function hashTranscript({ title, source, text, chunkChars }) {
  return createHash('sha256')
    .update([PROOFREAD_VERSION, chunkChars, title, source, text].join('\u0000'))
    .digest('hex')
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

async function requestProofread(ctx, config, prompt) {
  const ask = async (suffix = '') => {
    const text = await callLlm(ctx, config, {
      system: PROOFREAD_SYSTEM,
      disableThinking: true,
      messages: [{ role: 'user', content: [{ type: 'text', text: suffix ? prompt + '\n\n' + suffix : prompt }] }],
      maxTokens: 4096,
    })
    return parseProofreadJson(text)
  }
  const first = await ask()
  if (first) return first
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

/**
 * 校对自动字幕。返回修正后的 transcript/timedTranscript、应用记录和统计；
 * 失败时回退原文，绝不阻塞总结。
 */
export async function proofreadTranscript(ctx, config = {}, {
  title = '',
  transcript = '',
  timedTranscript = '',
  source = '',
  cacheDir = '',
  chunkChars = MAX_CHUNK_CHARS,
  concurrency = PROOFREAD_CONCURRENCY,
} = {}) {
  const plain = String(transcript || '')
  const timed = String(timedTranscript || '')
  const textForPrompt = plain.trim() ? plain : stripTimestamps(timed)
  const stats = {
    source,
    cached: false,
    chunks: 0,
    corrections: 0,
    applied: 0,
    skipped: 0,
    errors: [],
  }

  if (!textForPrompt.trim() || !shouldProofread(source) || config?.transcriptProofread === false) {
    return { transcript: plain, timedTranscript: timed, corrections: [], stats }
  }

  const hash = hashTranscript({ title, source, text: plain + '\u0000' + timed, chunkChars })
  const cachePath = cacheDir ? join(cacheDir, 'proofread', hash + '.json') : ''
  const cached = await readCachedCorrections(cachePath)
  let corrections = []

  if (cached && !cached.partial) {
    const normalized = normalizeCorrections(cached, { transcript: textForPrompt })
    corrections = normalized.corrections
    stats.cached = true
    stats.corrections = corrections.length
  } else {
    const chunks = splitProofreadChunks(textForPrompt, { maxChars: chunkChars })
    stats.chunks = chunks.length
    const completed = { ...cached?.partial }
    stats.reused = 0
    const tasks = chunks.map((chunk, index) => async () => {
      try {
        const saved = cached?.partial?.[index]
        if (Array.isArray(saved)) {
          const normalized = normalizeCorrections(saved, { transcript: chunk })
          completed[index] = normalized.corrections
          stats.reused += 1
          return { corrections: normalized.corrections, rejected: normalized.rejected.length, error: '' }
        }
        const raw = await requestProofread(ctx, config, buildProofreadPrompt({
          title,
          source,
          text: chunk,
          index: index + 1,
          total: chunks.length,
        }))
        if (!raw) return { corrections: [], rejected: 0, error: 'empty-output' }
        const normalized = normalizeCorrections(raw, { transcript: chunk })
        completed[index] = normalized.corrections
        // 使用同步原子替换，防止并发校对时较旧的快照覆盖新进度。
        await writeCachedCorrections(cachePath, {
          version: PROOFREAD_VERSION, hash, partial: completed, corrections: [],
        })
        return { corrections: normalized.corrections, rejected: normalized.rejected.length, error: '' }
      } catch (error) {
        return { corrections: [], rejected: 0, error: String(error?.message || error).slice(0, 200) }
      }
    })
    const results = await mapWithConcurrency(tasks, concurrency)
    const collected = []
    for (const [index,result] of results.entries()) {
      collected.push(result.corrections)
      stats.skipped += result.rejected
      if (result.error) {
        stats.errors.push(result.error)
        ;(stats.failedChunks ||= []).push(index + 1)
      }
    }
    corrections = mergeCorrections(collected)
    stats.corrections = corrections.length
    // 缓存只复用本次字幕散列下成功的段。失败段下次重试，原文仍可阅读。
    if (Object.keys(completed).length) {
      await writeCachedCorrections(cachePath, {
        version: PROOFREAD_VERSION,
        hash,
        title,
        source,
        chunkChars,
        createdAt: new Date().toISOString(),
        corrections,
        ...(stats.errors.length ? { partial: completed } : {}),
        errors: stats.errors,
      })
    }
  }

  const plainResult = applyCorrections(plain, corrections)
  const timedResult = timed ? applyCorrections(timed, corrections) : { text: '', applied: [], skipped: [] }
  stats.applied = plainResult.applied.length + timedResult.applied.length
  stats.skipped += plainResult.skipped.length + timedResult.skipped.length
  return {
    transcript: plainResult.text,
    timedTranscript: timedResult.text,
    corrections,
    stats,
  }
}
