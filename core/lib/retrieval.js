import { join } from 'node:path'
import { searchVault, splitTerms } from './vault-search.js'
import { readVaultText } from './obsidian.js'
import { managedText, matchesNote } from './note-versions.js'
import { answerQuestion } from './ask.js'
import { parseTranscriptNote, transcriptNoteOwner } from './transcript-note.js'
import { buildTimeLink } from './render.js'

function visible(text, kind) {
  if (kind === '视频笔记') return managedText(text)
  return text.match(/<!-- AUTO:START -->([\s\S]*?)<!-- AUTO:END -->/)?.[1] || ''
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
  if (!row.transcriptPath) return null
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

export function locate(archive, row, query) {
  if (!archive || !query) return null
  const terms = [query, ...splitTerms(query)].map((s) => s.toLowerCase())
  const lines = archive.timed.split('\n')
  for (const term of terms) {
    const line = lines.find((l) =>
      l
        .replace(/^\[.*?\]/, '')
        .toLowerCase()
        .includes(term)
    )
    const stamp = line?.match(/^\[(\d+):(\d+)(?::(\d+))?\]/)
    if (stamp) {
      const seconds = stamp
        .slice(1)
        .filter(Boolean)
        .reduce((s, n) => s * 60 + Number(n), 0)
      return { text: line, time: seconds, url: buildTimeLink(row.url, row.source, seconds) || row.url, term }
    }
    if (archive.text.toLowerCase().includes(term))
      return { text: excerpt(archive.text, term, 225), url: row.url, term }
  }
  return null
}

function usable(row) {
  return row && row.quality !== 1 && !['failed', 'incomplete'].includes(row.status)
}

export async function retrieve({ question, history, vaultPath, noteRoot, exclude, selection }) {
  const registered = new Map(history.filter(usable).map((row) => [row.notePath, row]))
  const hits = selection
    ? selection.map((row) => ({ ...row, kind: '视频笔记' }))
    : await searchVault({
        vaultPath,
        noteRoot,
        query: question,
        limit: 40,
        exclude,
        kinds: ['视频笔记', '概念页', '主题综述'],
        transform: visible,
        include: (path, kind) => kind !== '视频笔记' || registered.has(path),
      })
  const notes = []
  for (const hit of hits) {
    const notePath = hit.notePath || join(noteRoot, hit.relPath)
    const row = registered.get(notePath)
    if (hit.kind === '视频笔记' && !row) continue
    const file = await readVaultText({ vaultPath, relPath: notePath })
    if (!file.ok) continue
    if (row && !matchesNote(file.text, row, { strict: true })) continue
    const body = excerpt(visible(file.text, hit.kind), question)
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

export async function ask({ question, notePaths, mode, history, vaultPath, noteRoot, exclude, llm, config }) {
  const compare = Array.isArray(notePaths)
  const deep = mode === 'recap'
  if (deep && !compare) return { ok: false, message: '没有可回顾的材料' }
  const selection = compare ? history.filter((r) => notePaths.includes(r.notePath)) : null
  if (
    compare &&
    (selection.length < (deep ? 1 : 2) || selection.length > 5 || selection.length !== notePaths.length)
  )
    return { ok: false, message: '请选择 2～5 篇有效笔记' }
  const q = deep
    ? '请为兴趣学习做一次简短回顾。提炼值得记住的内容，用朴素语言解释，指出不同主题之间有依据的联系。最后留一个可以继续探索的问题。不要推断用户想法。'
    : compare
      ? '对照以下材料，说明共同观点、分歧、适用条件和各自的原文依据。' + String(question || '')
      : String(question || '').trim()
  if (!q) return { ok: false, message: '请输入一个问题' }
  const notes = await retrieve({ question: q, history, vaultPath, noteRoot, exclude, selection })
  if (compare && notes.length !== selection.length)
    return { ok: false, message: '所选内容有缺失，请先补全材料' }
  if (!compare && notes.length < 5) {
    const archives = new Map(history.filter(usable).map((row) => [row.transcriptPath, row]))
    const matches = await searchVault({
      vaultPath,
      noteRoot,
      query: q,
      kinds: ['字幕'],
      limit: 10,
      exclude,
      include: (path) => archives.has(path),
    })
    for (const hit of matches) {
      const row = archives.get(join(noteRoot, hit.relPath))
      if (!row || notes.some((n) => n.notePath === row.notePath)) continue
      const archive = await archiveFor(vaultPath, row)
      if (!archive) continue
      notes.push({
        title: row.title,
        notePath: row.notePath,
        url: row.url,
        body: excerpt(archive.text, q),
        snippet: excerpt(archive.text, q, 220),
      })
      if (notes.length === 5) break
    }
  }
  for (const note of notes) {
    const row = history.find((r) => r.notePath === note.notePath)
    if (!row) continue
    const evidence = locate(
      await archiveFor(vaultPath, row),
      row,
      compare ? row.concepts?.[0] || row.keywords?.[0] || row.subject : q
    )
    if (evidence) {
      note.evidence = evidence
      note.body = excerpt(note.body, q, 4600) + '\n对应字幕片段：' + evidence.text.slice(0, 360)
    }
  }
  const sources = notes.map(({ body, ...rest }) => rest)
  try {
    const result = await answerQuestion({ question: q, notes, llm, config })
    return { ok: true, question: q, ...result, sources }
  } catch {
    return {
      ok: true,
      question: q,
      answer: '模型暂时不可用，下面是本地找到的材料。',
      citations: [],
      sources,
      offline: true,
    }
  }
}
