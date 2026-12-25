import { join } from 'node:path'
import { searchVault, selectSpecificTerms, splitTerms } from './vault-search.js'
import { readVaultText } from './obsidian.js'
import { managedText, matchesNote } from './note-versions.js'
import { autoPageIssue, inspectAutoBlock } from './note-sections.js'
import { autoPageMeta } from './note-check.js'
import { answerQuestion } from './ask.js'
import { parseTranscriptNote, transcriptNoteOwner } from './transcript-note.js'
import { buildTimeLink } from './render.js'
import { parseClock } from './timestamps.js'

function visible(text, kind, relPath, onPageIssue) {
  if (kind === '视频笔记') return managedText(text)
  const type = autoPageMeta(text).type
  if (type && type !== (kind === '概念页' ? 'concept' : 'topic')) return null
  const block = inspectAutoBlock(text)
  if (!block.ok) {
    // 同目录的普通自建页没有生成页标识，不当作损坏文件提示。
    if (type || block.code !== 'auto-missing') onPageIssue?.(autoPageIssue(relPath, block.code))
    return null
  }
  return block.body.trim() ? block.body : null
}

export function excerpt(text, query, max = 5000) {
  const lower = text.toLowerCase()
  let at = lower.indexOf(query.toLowerCase())
  if (at < 0) {
    const terms = splitTerms(query)
    let best = 0
    for (const term of terms) {
      const pos = lower.indexOf(term)
      if (pos < 0) continue
      const area = lower.slice(Math.max(0, pos - 400), pos + 400)
      const score = terms.filter((word) => area.includes(word)).length
      if (score > best) {
        best = score
        at = pos
      }
    }
  }
  const start = at >= max - String(query).length ? Math.max(0, at - Math.floor(max * 0.35)) : 0
  return text.slice(start, start + max)
}

export async function archiveFor(vaultPath, row, { strict = false } = {}) {
  if (!row || !row.transcriptPath) return null
  const file = await readVaultText({ vaultPath, relPath: row.transcriptPath, strictUtf8: strict })
  if (!file.ok) {
    if (strict && file.code !== 'not-found') throw new Error('字幕无法读取，请检查文件和权限')
    return null
  }
  if (transcriptNoteOwner(file.text) !== row.notePath) {
    if (strict) throw new Error('字幕归属不符，请核对原文件')
    return null
  }
  return parseTranscriptNote(file.text)
}

const TIMED_LINE = /^\s*\[([^\]]+)\]\s*(.*)$/

function timedParts(line) {
  const match = String(line ?? '').match(TIMED_LINE)
  if (!match) return { seconds: null, text: String(line ?? '').trim(), raw: String(line ?? '') }
  const seconds = parseClock(match[1].trim())
  return { seconds, text: String(match[2] ?? '').trim(), raw: String(line ?? '') }
}

function focusTermsOf(query) {
  const raw = String(query ?? '').trim()
  const at = raw.lastIndexOf('的')
  if (at < 0) return new Set()
  const tail = raw.slice(at + 1).trim()
  if (!tail) return new Set()
  const lowerTail = tail.toLowerCase()
  // 先按整条查询取词再确认它确实出现在“的”后，避免只留下短语中的子词（核函数→函数）。
  const focus = new Set(splitTerms(raw).filter((term) => lowerTail.includes(term)))
  // 无空格查询里 splitTerms 会把未登录词切碎；去掉常见问句尾后显式保留完整实词短语。
  const phrase = tail
    .replace(/[？?。.!！\s]+$/u, '')
    .replace(/\s*(?:是什么意思|是什么|有哪些|怎么样|怎么|如何|为什么|吗|呢)$/u, '')
    .trim()
    .replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, '')
  if (phrase) {
    const lowerPhrase = phrase.toLowerCase()
    for (const term of splitTerms('的 ' + phrase)) if (lowerPhrase.includes(term)) focus.add(term)
  }
  return focus
}

/** 只按「不被更长命中词包含」的最大词计分，避免长词拆出的子词重复加分抬高标题行。 */
function scoreLine(text, terms, focusTerms = new Set(), specificTerms = selectSpecificTerms(terms)) {
  const lower = String(text ?? '').toLowerCase()
  const maximal = specificTerms.filter((term) => lower.includes(term))
  let score = 0
  let best = ''
  for (const term of maximal) {
    const weight = Math.min([...term].length, 30) + 1
    score += weight + (focusTerms.has(term) ? weight * 4 : 0)
    if ([...term].length > [...best].length) best = term
  }
  return score > 0 ? { score, term: best } : null
}

function timedLinesOf(archive, terms, focusTerms = new Set()) {
  const result = []
  const specificTerms = selectSpecificTerms(terms)
  const source = String(archive?.timed || '')
  if (source) {
    const seen = new Set()
    source.split(/\r?\n/).forEach((line, index) => {
      const parts = timedParts(line)
      const scored = scoreLine(parts.text, terms, focusTerms, specificTerms)
      if (!scored) return
      const key = parts.text + '\u0000' + String(parts.seconds)
      if (seen.has(key)) return
      seen.add(key)
      result.push({ ...parts, ...scored, index })
    })
  }
  // 并列时偏向较后的解释句（标题/概览句常先出现）；同分选择不改原文次序以外的事实。
  return result.sort((a, b) => b.score - a.score || b.index - a.index)
}

/**
 * 兼容旧调用：返回刚好命中的一条字幕定位（text/time/url/term 旧字段都在），
 * 额外提供 seconds（与 time 相同）便于新调用点统一按秒数判断 ±15s。
 */
export function locate(archive, row, query) {
  if (!archive || !query) return null
  const terms = splitTerms(query)
  if (!terms.length) return null
  const timed = timedLinesOf(archive, terms, focusTermsOf(query))
  if (timed.length) {
    const hit = timed[0]
    const seconds = hit.seconds
    return {
      text: hit.raw,
      time: seconds,
      url: (seconds !== null && buildTimeLink(row?.url, row?.source, seconds)) || row?.url || '',
      term: hit.term,
      seconds,
    }
  }
  // 没有时间轴的同源原文也允许文本定位，但绝不伪造 seconds。
  const text = String(archive.text || '')
  const specificTerms = selectSpecificTerms(terms)
  let best = null
  text.split(/\r?\n/).forEach((line, index) => {
    const scored = scoreLine(line, terms, new Set(), specificTerms)
    if (scored && (!best || scored.score > best.score)) best = { ...scored, line, index }
  })
  if (!best) return null
  const term = best.term
  return { text: excerpt(text, term, 225), time: null, url: row?.url || '', term, seconds: null }
}

function usable(row) {
  return row && row.quality !== 1 && !['failed', 'incomplete'].includes(row.status)
}

function isExcluded(exclude, row) {
  if (!exclude) return false
  return Boolean((row?.notePath && exclude.has(row.notePath)) || (row?.transcriptPath && exclude.has(row.transcriptPath)))
}

/**
 * W3.1 ↔ W3.2 冻结接口。只读 row.transcriptPath 指向、归属核验过的原始字幕归档。
 * 不搜全库、不读笔记正文或手写区；无归属/读取失败一律 no-transcript，不泄露原因内容。
 */
export async function retrieveEvidence({ query, row, vaultPath, limit = 3 } = {}) {
  const terms = splitTerms(query)
  if (!terms.length) return { items: [], reason: 'no-match' }
  let archive = null
  try {
    archive = await archiveFor(vaultPath, row, { strict: true })
  } catch {
    return { items: [], reason: 'no-transcript' }
  }
  if (!archive) return { items: [], reason: 'no-transcript' }

  const max = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 3
  const focusTerms = focusTermsOf(query)
  const specificTerms = selectSpecificTerms(terms)
  const seen = new Set()
  const candidates = []
  for (const hit of timedLinesOf(archive, terms, focusTerms)) {
    const text = String(hit.text || '').trim().slice(0, 500)
    if (!text || seen.has(text)) continue
    seen.add(text)
    candidates.push({
      text,
      seconds: hit.seconds !== null && hit.seconds >= 0 ? Math.trunc(hit.seconds) : null,
      url: (hit.seconds !== null && buildTimeLink(row.url, row.source, hit.seconds)) || row.url || '',
      term: hit.term,
      _score: hit.score,
      _index: hit.index,
    })
  }
  if (!candidates.length) {
    // 无时间轴原文（archive.timed 为空）同样只能来自归属核验的原始字幕 text 区。
    const lines = String(archive.text || '').split(/\r?\n/).filter((line) => line.trim())
    lines.forEach((line, index) => {
      const scored = scoreLine(line, terms, focusTerms, specificTerms)
      if (!scored) return
      const text = line.trim().slice(0, 500)
      if (!text || seen.has(text)) return
      seen.add(text)
      candidates.push({ text, seconds: null, url: row.url || '', term: scored.term, _score: scored.score, _index: index })
    })
  }
  candidates.sort((a, b) => b._score - a._score || a._index - b._index)
  const items = candidates.slice(0, max).map(({ _score, _index, ...item }) => item)
  return items.length ? { items, reason: null } : { items: [], reason: 'no-match' }
}

export async function retrieve({ question, history, vaultPath, noteRoot, exclude, selection, config, onPageIssue }) {
  const root = noteRoot || config?.noteRoot || '视频笔记'
  const safeHistory = Array.isArray(history) ? history : []
  const registered = new Map(safeHistory.filter(usable).filter((row) => !isExcluded(exclude, row)).map((row) => [row.notePath, row]))
  const hitSelection = Array.isArray(selection)
    ? selection
        .filter((row) => usable(row) && registered.has(row.notePath) && !isExcluded(exclude, row))
        .map((row) => ({ ...row, kind: '视频笔记' }))
    : null
  const hits = hitSelection
    ? hitSelection
    : await searchVault({
        vaultPath,
        noteRoot: root,
        query: question,
        limit: 40,
        exclude,
        kinds: ['视频笔记', '概念页', '主题综述'],
        transform: (text, kind, path) => visible(text, kind, path, onPageIssue),
        include: (path, kind) => kind !== '视频笔记' || registered.has(path),
      })
  const notes = []
  for (const hit of hits) {
    const notePath = hit.notePath || join(root, hit.relPath)
    const row = registered.get(notePath)
    if (hit.kind === '视频笔记' && !row) continue
    const file = await readVaultText({ vaultPath, relPath: notePath, strictUtf8: true })
    if (!file.ok) continue
    if (row && !matchesNote(file.text, row, { strict: true })) continue
    const body = visible(file.text, hit.kind, notePath, onPageIssue)
    if (!body) continue
    notes.push({
      title: hit.title,
      subject: row?.subject,
      notePath,
      body,
      snippet: excerpt(body, question, 220),
      url: row?.url,
    })
    if (notes.length === 5) break
  }
  return notes
}

function fallbackEvidenceQuery(selection) {
  return (selection || [])
    .flatMap((row) => [row?.title, row?.subject, ...(row?.concepts || []), ...(row?.keywords || [])])
    .filter(Boolean)
    .join(' ')
    .trim()
}

export async function ask({ question, notePaths, mode, history, vaultPath, noteRoot, exclude, llm, config, conversationTurns = [] }) {
  const root = noteRoot || config?.noteRoot || '视频笔记'
  const compare = Array.isArray(notePaths)
  const deep = mode === 'recap'
  if (deep && !compare) return { ok: false, message: '没有可回顾的材料' }
  const selection = compare
    ? (history || []).filter((r) => notePaths.includes(r.notePath) && usable(r) && !isExcluded(exclude, r))
    : null
  if (
    compare &&
    (selection.length < (deep ? 1 : 2) || selection.length > 5 || selection.length !== notePaths.length)
  )
    return { ok: false, message: '请选择 2～5 篇有效笔记' }
  const originalQuestion = String(question || '').trim()
  // 固定提示词只用于末轮模型提问，绝不 直接当检索词。
  const modelQuestion = deep
    ? originalQuestion || '请为兴趣学习做一次简短回顾。提炼值得记住的内容，用朴素语言解释，指出不同主题之间有依据的联系。最后留一个可以继续探索的问题。不要推断用户想法。'
    : compare
      ? '对照以下材料，说明共同观点、分歧、适用条件和各自的原文依据。' + originalQuestion
      : originalQuestion
  const searchQuery = originalQuestion || fallbackEvidenceQuery(selection) || modelQuestion
  if (!modelQuestion) return { ok: false, message: '请输入一个问题' }
  const pageIssues = []
  const notes = await retrieve({
    question: searchQuery, history, vaultPath, noteRoot: root, exclude, selection,
    onPageIssue: issue => pageIssues.push(issue),
  })
  if (compare && notes.length !== selection.length)
    return { ok: false, message: '所选内容有缺失，请先补全材料' }
  if (!compare && notes.length < 5) {
    const archives = new Map((history || []).filter(usable).filter((row) => !isExcluded(exclude, row)).map((row) => [row.transcriptPath, row]))
    const matches = await searchVault({
      vaultPath,
      noteRoot: root,
      query: searchQuery,
      kinds: ['字幕'],
      limit: 10,
      exclude,
      include: (path) => archives.has(path),
    })
    for (const hit of matches) {
      const row = archives.get(join(root, hit.relPath))
      if (!row || notes.some((n) => n.notePath === row.notePath)) continue
      const archive = await archiveFor(vaultPath, row, { strict: true }).catch(() => null)
      if (!archive) continue
      notes.push({
        title: row.title,
        notePath: row.notePath,
        url: row.url,
        body: archive.text || archive.timed || '',
        snippet: excerpt(archive.text || archive.timed || '', searchQuery, 220),
      })
      if (notes.length === 5) break
    }
  }
  for (const note of notes) {
    const row = (history || []).find((r) => r.notePath === note.notePath)
    if (!row || isExcluded(exclude, row)) continue
    const archive = await archiveFor(vaultPath, row, { strict: true }).catch(() => null)
    if (!archive) continue
    const evidence = locate(archive, row, searchQuery)
    if (evidence) note.evidence = evidence
    const indexed = await retrieveEvidence({ query: searchQuery, row, vaultPath, limit: 3 })
    if (indexed.items.length) note.subtitleEvidence = indexed.items
  }
  const sources = notes.map(({ body, ...rest }) => rest)
  const local = pageIssues.length ? { sources, pageIssues } : { sources }
  try {
    const result = await answerQuestion({ question: modelQuestion, notes, llm, config, conversationTurns })
    return { ok: true, question: modelQuestion, ...result, ...local }
  } catch {
    return {
      ok: true,
      question: modelQuestion,
      answer: '模型暂时不可用，下面是本地找到的材料。',
      citations: [],
      ...local,
      offline: true,
    }
  }
}
