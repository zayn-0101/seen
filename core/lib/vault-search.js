/**
 * seen-core · 笔记库全文搜索
 *
 * 只扫描 <vault>/<noteRoot> 下的 Markdown，不碰用户其他目录。
 * 打分：文件名命中 ×3，正文按具体词长度加权；被更长词包含的短词不重复计分。
 * 走 obsidian 的 vault 守卫：没有「文稿文件夹」权限时快速失败，不会挂起服务。
 */

import { basename, join } from 'node:path'
import { ARCHIVE_DIR } from './storage-guard.js'
import { runVaultTask } from './obsidian.js'
import { expandQueryTerms, findExpandedTermMatch } from './query-expansion.js'
import { safeReadFile, safeReaddir, safeStat } from './vault-path.js'

const MAX_FILES = 2000
const MAX_DEPTH = 6
export const KNOWLEDGE_DIFF_KIND = '知识对照'
const KNOWLEDGE_DIFF_FILE = /^knowledge-diff-[0-9a-f]{16}\.md$/

function toPosix(value) {
  return String(value ?? '').replace(/\\/g, '/')
}

function normalizeRoot(noteRoot) {
  return toPosix(noteRoot || '视频笔记').replace(/^\.?\/+/, '').replace(/\/+$/, '') || '视频笔记'
}

/** 单个目录/文件不可访问时跳过整次搜索即可，不应让 vault 里一个坏链接拖垮全部结果。 */
function skippable(error) {
  const code = String(error?.code || '')
  return code === 'ENOENT' || code === 'vault-path-missing' || code === 'vault-path-escape' || code === 'vault-path-broken-symlink' || code === 'vault-path-invalid'
}

async function walkMarkdown(vaultPath, rootRel, dirRel, bucket, depth = 0, stats = null) {
  if (depth > MAX_DEPTH || bucket.length >= MAX_FILES) {
    if (stats) stats.truncated = true
    return
  }
  let entries = []
  try {
    entries = await safeReaddir({ vaultPath, relPath: dirRel })
  } catch (error) {
    if (skippable(error)) {
      if (stats) stats.skipped += 1
      return
    }
    throw error
  }
  for (const entry of entries) {
    if (bucket.length >= MAX_FILES) {
      if (stats) stats.truncated = true
      return
    }
    if (entry.name.startsWith('.')) continue
    const childRel = (dirRel ? dirRel + '/' : '') + entry.name
    if (entry.isDirectory()) {
      if (entry.name === '_备份' || childRel === rootRel + '/' + ARCHIVE_DIR) continue
      await walkMarkdown(vaultPath, rootRel, childRel, bucket, depth + 1, stats)
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      bucket.push(childRel.slice(rootRel.length + 1))
    }
  }
}

/**
 * 列出笔记库里的 Markdown 绝对路径与扫描完整性（跳过 _备份、点开头目录）。
 * 崩溃恢复要靠它判断“确实没有笔记”还是“只扫到了一部分”，不能把截断当成不存在。
 * @returns {Promise<{ files: string[], truncated: boolean, skipped: number }>}
 */
export async function listMarkdownFilesDetailed({ vaultPath, noteRoot = '视频笔记' } = {}) {
  if (!vaultPath) return { files: [], truncated: false, skipped: 0 }
  const rootRel = normalizeRoot(noteRoot)
  return runVaultTask(async () => {
    const files = []
    const stats = { truncated: false, skipped: 0 }
    await walkMarkdown(vaultPath, rootRel, rootRel, files, 0, stats)
    return { files: files.map((rel) => join(String(vaultPath), rootRel, rel)), ...stats }
  })
}

/**
 * 列出笔记库里的 Markdown 绝对路径（跳过 _备份、点开头目录）。
 * 供工具脚本（自检）复用；不做词典与打分，直接走文件系统。
 * @returns {Promise<string[]>}
 */
export async function listMarkdownFiles(args = {}) {
  return (await listMarkdownFilesDetailed(args)).files
}

const CJK_CHAR = /[\u3400-\u9fff]/
const STOP_WORDS = new Set([
  '的', '了', '和', '与', '及', '或', '是', '在', '有', '对', '为', '把', '被', '让', '给',
  '从', '到', '上', '下', '中', '里', '吗', '呢', '吧', '啊', '呀', '哦', '也', '还', '都',
  '就', '但', '而', '并', '其', '这', '那', '这些', '那些', '一个', '一种', '什么', '怎么',
  '如何', '为什么', '哪个', '哪些', '请问', '请', '可以', '能否', '是否', '关于', '对于',
  '通过', '进行', '以及', '或者', '不是', '是不是', '有没有', '多少', '哪里', '时候',
  '一下', '一些', '解释', '介绍', '帮我', '告诉', '怎么', '怎样', '会', '导致', '通常', '常用',
  'a', 'an', 'the', 'of', 'to', 'in', 'on', 'at', 'from', 'by', 'for', 'with', 'and', 'or',
  'but', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am', 'do', 'does', 'did', 'what',
  'how', 'why', 'which', 'who', 'whom', 'when', 'where', 'please', 'tell', 'me', 'about',
  'can', 'could', 'would', 'should', 'i', 'we', 'you', 'it', 'this', 'that', 'these', 'those',
  'my', 'our', 'your',
])

/**
 * 查询分词：中文用 Intl.Segmenter，不论查询中是否已有空格；过滤标点、单字中文虚词和
 * 中英文停用词。技术词保留 C++ / C# / Node.js 等原样（小写）。
 */
function hasEmbeddedStopWord(word) {
  for (const stop of STOP_WORDS) if (stop.length > 1 && word.includes(stop)) return true
  return false
}

function hasStopBoundary(word) {
  const chars = [...String(word ?? '')]
  return chars.length > 1 && (STOP_WORDS.has(chars[0]) || STOP_WORDS.has(chars[chars.length - 1]))
}

function stripCjkEdges(word) {
  const chars = [...word]
  while (chars.length > 2 && CJK_CHAR.test(chars[0]) && STOP_WORDS.has(chars[0])) chars.shift()
  while (chars.length > 2 && CJK_CHAR.test(chars[chars.length - 1]) && STOP_WORDS.has(chars[chars.length - 1])) chars.pop()
  return chars.join('')
}

function addCompoundTerm(terms, value) {
  const word = stripCjkEdges(String(value ?? '').trim().toLowerCase())
  if ([...word].length < 2 || [...word].length > 12 || STOP_WORDS.has(word) || hasEmbeddedStopWord(word) || hasStopBoundary(word)) return
  terms.add(word)
}

function contiguousCjk(a, b) {
  return Boolean(a && b && a.index + a.segment.length === b.index && CJK_CHAR.test(a.segment) && CJK_CHAR.test(b.segment))
}

function compoundableSegment(value) {
  const word = String(value ?? '').trim().toLowerCase()
  const chars = [...word]
  return Boolean(
    chars.length > 0 &&
    CJK_CHAR.test(word) &&
    !STOP_WORDS.has(word) &&
    !hasEmbeddedStopWord(word) &&
    !STOP_WORDS.has(chars[0]) &&
    !STOP_WORDS.has(chars[chars.length - 1]),
  )
}

function addCjkCompounds(parts, terms) {
  const cjk = parts.filter((part) => part.isWordLike && compoundableSegment(part.segment))
  for (let i = 0; i < cjk.length; i++) {
    const current = cjk[i]
    if ([...current.segment].length !== 1) continue
    const previous = cjk[i - 1]
    const next = cjk[i + 1]
    const previousUsable = previous && contiguousCjk(previous, current) && !STOP_WORDS.has(previous.segment)
    const nextUsable = next && contiguousCjk(current, next) && !STOP_WORDS.has(next.segment)
    if (previousUsable && [...previous.segment].length >= 2) {
      addCompoundTerm(terms, previous.segment + current.segment)
      const beforePrevious = cjk[i - 2]
      if (beforePrevious && contiguousCjk(beforePrevious, previous)) {
        addCompoundTerm(terms, beforePrevious.segment + previous.segment + current.segment)
      }
    } else if (nextUsable && [...next.segment].length >= 2) {
      addCompoundTerm(terms, current.segment + next.segment)
    }
  }

  for (let i = 0; i < cjk.length;) {
    if ([...cjk[i].segment].length !== 1) {
      i += 1
      continue
    }
    const start = i
    while (i + 1 < cjk.length && [...cjk[i + 1].segment].length === 1 && contiguousCjk(cjk[i], cjk[i + 1])) i += 1
    const run = cjk.slice(start, i + 1)
    if (run.length >= 2) {
      const runText = run.map((part) => part.segment).join('')
      addCompoundTerm(terms, runText)
      const previous = cjk[start - 1]
      if (previous && contiguousCjk(previous, run[0]) && !STOP_WORDS.has(previous.segment)) addCompoundTerm(terms, previous.segment + runText)
      const next = cjk[i + 1]
      if (next && contiguousCjk(run[run.length - 1], next) && !STOP_WORDS.has(next.segment)) addCompoundTerm(terms, runText + next.segment)
    }
    i += 1
  }
}

/**
 * 只保留查询中不被更长词包含的具体词，避免「学习」盖过「学习率」这类完整命中。
 */
export function selectSpecificTerms(terms) {
  const list = [...new Set((terms || []).map((term) => String(term ?? '').trim().toLowerCase()).filter(Boolean))]
  return list.filter((term) => !list.some((other) => other !== term && [...other].length > [...term].length && other.includes(term)))
}

export function splitTerms(query) {
  const text = String(query ?? '').trim().toLowerCase()
  if (!text) return []
  const terms = new Set()
  try {
    const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
    const parts = [...segmenter.segment(text)]
    for (const part of parts) {
      if (!part.isWordLike) continue
      const word = stripCjkEdges(part.segment.trim().toLowerCase())
      if (!word || STOP_WORDS.has(word) || hasEmbeddedStopWord(word) || hasStopBoundary(word)) continue
      if (CJK_CHAR.test(word) && [...word].length < 2) continue
      terms.add(word)
    }
    // 未登录中文词会被 Segmenter 逐字切开（紫/杉/醇、过/拟/合）。只把「从词边界起的
    // 连续单字块」回拼成候选，避免把已正确分词的相邻词（责任/前置）误连。
    let singleRun = ''
    let singleAllowed = false
    let lastWord = null
    const flushSingle = () => {
      if (singleAllowed && [...singleRun].length >= 2 && !STOP_WORDS.has(singleRun) && !hasEmbeddedStopWord(singleRun)) terms.add(singleRun)
      singleRun = ''
      singleAllowed = false
    }
    for (const part of parts) {
      const raw = part.segment.trim().toLowerCase()
      const isSingle = part.isWordLike && CJK_CHAR.test(raw) && [...raw].length === 1
      if (isSingle && STOP_WORDS.has(raw)) {
        flushSingle()
        lastWord = raw
        continue
      }
      if (isSingle) {
        if (!singleRun) {
          const at = part.index
          singleAllowed = at === 0 || lastWord === null || STOP_WORDS.has(lastWord) || !CJK_CHAR.test(text[at - 1] || '')
        }
        singleRun += raw
        continue
      }
      flushSingle()
      if (part.isWordLike) lastWord = raw
    }
    flushSingle()
    addCjkCompounds(parts, terms)
  } catch { /* 旧运行时没有 Intl.Segmenter 时继续走技术词与空白兜底 */ }
  // 带空格时原始短语块（如「学习率」「梯度下降」）也是实词，避免只留下拆散的单字。
  if (/\s/.test(text)) {
    for (const raw of text.split(/\s+/)) {
      const word = stripCjkEdges(raw.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, '').toLowerCase())
      if (word.length >= 2 && !STOP_WORDS.has(word) && !hasEmbeddedStopWord(word) && !hasStopBoundary(word)) terms.add(word)
    }
  }
  // Segmenter 会把 C++ / C# / Node.js 之类的技术符号拆碎，单独把它们保留为一个词。
  for (const match of text.matchAll(/[a-z][a-z0-9]*(?:(?:\+\+|#)(?![a-z0-9])|\.[a-z0-9]+)*(?:[-_][a-z0-9]+)*/gi)) {
    const word = match[0].toLowerCase()
    if (word && word.length >= 2 && !STOP_WORDS.has(word)) terms.add(word)
  }
  if (terms.size === 0) {
    // 没有可用分词时只保留非停用的原词；纯停用词查询返回空，不拿虚词去匹配。
    for (const word of text.split(/\s+/).filter(Boolean)) {
      const cleaned = stripCjkEdges(word)
      if (cleaned && !STOP_WORDS.has(cleaned) && !hasStopBoundary(cleaned)) terms.add(cleaned)
    }
  }
  return [...terms]
}

/**
 * 长字幕分块：先以换行（优先时间轴完整行）为边界按 maxChars 切块，再带 overlap 回退。
 * 无时间轴的纯文本也走同一回退路径（按字符窗口），不会整文件跳过。
 */
export function splitSearchChunks(text, { maxChars = 4000, overlap = 200 } = {}) {
  const source = String(text ?? '')
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : 4000
  const back = Number.isFinite(overlap) && overlap > 0 ? Math.floor(overlap) : 0
  if (!source) return []
  if (source.length <= limit) return [source]
  const chunks = []
  let pos = 0
  while (pos < source.length) {
    let end = Math.min(source.length, pos + limit)
    if (end < source.length) {
      const nl = source.lastIndexOf('\n', end - 1)
      if (nl > pos + Math.floor(limit * 0.5)) end = nl + 1
    }
    chunks.push(source.slice(pos, end))
    if (end >= source.length) break
    let next = end
    if (back > 0) {
      const candidate = Math.max(pos + 1, end - back)
      const nl = source.indexOf('\n', candidate)
      next = nl !== -1 && nl < end ? nl + 1 : candidate
    }
    pos = next > pos ? next : end
  }
  return chunks
}

function makeSnippet(text, term, match = null) {
  const lower = text.toLowerCase()
  const at = Number.isInteger(match?.index) ? match.index : lower.indexOf(term)
  if (at < 0) return ''
  const length = Number.isInteger(match?.length) ? match.length : term.length
  const start = Math.max(0, at - 40)
  const end = Math.min(text.length, at + length + 60)
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ').trim() + (end < text.length ? '…' : '')
}

function findSearchTerm(text, term, expanded) {
  if (!expanded) {
    const at = text.indexOf(term)
    return at >= 0 ? { index: at, length: term.length } : null
  }
  return findExpandedTermMatch(text, term)
}

export function kindOf(relPath) {
  const parts = toPosix(relPath).split('/')
  const first = parts[0] || ''
  if (first === '笔记') return '视频笔记'
  if (first === '资料') {
    const kind = parts[1] || ''
    if (kind === '字幕') return '字幕'
    if (kind === '手册') return '学科手册'
    if (kind === '概念') return '概念页'
    if (kind === '主题') return '主题综述'
    if (kind === '回顾') return '周回顾'
    if (kind === '对照' && parts.length === 3 && KNOWLEDGE_DIFF_FILE.test(parts[2])) return KNOWLEDGE_DIFF_KIND
  }
  if (first === '字幕') return '字幕'
  if (first === '手册') return '学科手册'
  if (first === '概念') return '概念页'
  if (first === '主题') return '主题综述'
  if (first === '回顾') return '周回顾'
  if (first === '总览.md' || first === '视频索引.md' || first === '概念索引.md' || first === '标签索引.md') return '索引'
  if (String(parts[parts.length - 1] || '').includes('学习手册')) return '学科手册'
  return '视频笔记'
}

async function search(vaultPath, noteRoot, terms, limit, { kinds, exclude, include, transform, originalTerms, expandedTerms }) {
  const rootRel = normalizeRoot(noteRoot)
  const files = []
  const stats = { truncated: false, skipped: 0 }
  try {
    await walkMarkdown(vaultPath, rootRel, rootRel, files, 0, stats)
  } catch (error) {
    if (skippable(error)) return { results: [], scanned: 0, skipped: 0, truncated: false }
    throw error
  }

  const results = []
  const baseTerms = originalTerms?.length ? originalTerms : terms
  const baseSpecificTerms = selectSpecificTerms(baseTerms)
  const expandedSet = new Set(expandedTerms || [])
  const specificTerms = [
    ...baseSpecificTerms,
    ...selectSpecificTerms(expandedTerms || []).filter((term) => !baseSpecificTerms.some((base) => term.includes(base))),
  ]
  for (const relPath of files) {
    const fullRel = rootRel + '/' + relPath
    const kind = kindOf(relPath)
    if (kind === KNOWLEDGE_DIFF_KIND && !kinds?.includes?.(kind)) continue
    if (exclude?.has(fullRel) || (kinds && !kinds.includes(kind))) continue
    if (include && !include(fullRel, kind)) continue
    let content = ''
    try {
      const info = await safeStat({ vaultPath, relPath: fullRel })
      if (!info.isFile()) {
        stats.skipped += 1
        continue
      }
      content = await safeReadFile({ vaultPath, relPath: fullRel })
    } catch (error) {
      if (skippable(error)) {
        stats.skipped += 1
        continue
      }
      throw error
    }
    if (transform) {
      content = transform(content, kind, fullRel)
      // 材料筛选返回 null 时整页不参与排名，标题也不能挤掉其他安全材料。
      if (content == null) continue
    }
    const name = basename(relPath, '.md')
    const lowerName = name.toLowerCase()
    const chunks = splitSearchChunks(content)
    const lowerChunks = chunks.map((chunk) => chunk.toLowerCase())
    let score = 0
    let directScore = 0
    let firstSnippet = ''
    let nameHit = false
    for (const term of specificTerms) {
      const expanded = expandedSet.has(term)
      const titleWeight = expanded ? 1 : 3
      const contentWeight = expanded ? 1 : Math.min([...term].length, 6)
      const titleMatch = findSearchTerm(lowerName, term, expanded)
      if (titleMatch) {
        score += titleWeight
        if (!expanded) directScore += titleWeight
        nameHit = true
      } else {
        const index = lowerChunks.findIndex((chunk) => findSearchTerm(chunk, term, expanded))
        if (index >= 0) {
          const match = findSearchTerm(lowerChunks[index], term, expanded)
          score += contentWeight
          if (!expanded) directScore += contentWeight
          if (!firstSnippet) firstSnippet = makeSnippet(chunks[index], term, match)
        }
      }
    }
    // 扩展词只负责同一批直接命中材料里的低权重排序，避免一个泛化动作词
    // 把完全没有原问题锚点的篇目带进问答材料。
    if (expandedSet.size && directScore === 0) continue
    if (score === 0) continue
    results.push({ title: name, relPath, snippet: firstSnippet, score, kind, match: nameHit ? 'title' : 'content' })
  }

  results.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
  const max = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 20
  return {
    results: results.slice(0, max),
    scanned: files.length,
    skipped: stats.skipped,
    truncated: stats.truncated,
  }
}

/**
 * 搜索笔记库，并返回扫描统计（是否因上限截断、跳过多少文件）。
 * @returns {Promise<{ results: object[], scanned: number, skipped: number, truncated: boolean }>}
 */
export async function searchVaultDetailed({ vaultPath, noteRoot, query, limit = 20, ...options } = {}) {
  const parsed = expandQueryTerms(query, splitTerms(query))
  if (!vaultPath || parsed.terms.length === 0) return { results: [], scanned: 0, skipped: 0, truncated: false }
  return runVaultTask(() => search(vaultPath, noteRoot, parsed.terms, limit, {
    ...options,
    originalTerms: parsed.originalTerms,
    expandedTerms: parsed.expandedTerms,
  }))
}

/**
 * 搜索笔记库。
 * @returns {Promise<{ title: string, relPath: string, snippet: string, score: number }[]>}
 */
export async function searchVault(options = {}) {
  const detailed = await searchVaultDetailed(options)
  return detailed.results
}
