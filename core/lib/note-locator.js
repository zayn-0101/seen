// 仅用户主动核对时在管理目录之外寻找原文。结果只含候选相对路径。
import { readVaultText, runVaultTask } from './obsidian.js'
import { safeReaddir } from './vault-path.js'
import { normalizeNoteRoot } from './paths.js'
import { videoIdentity } from './source.js'
import { matchesNote, videoEvidence } from './note-versions.js'
import { transcriptNoteOwner } from './transcript-note.js'

const housekeeping = new Set(['.obsidian', '.trash', '.git', '_备份', 'backups'])
const derived = new Set(['transcript', 'subject-manual', 'course-overview', 'knowledge-diff', 'weekly-review',
  'video-index', 'concept-index', 'tag-index', 'topic', 'concept', 'topic-page', 'concept-page'])

export function validRegistration(row, noteRoot) {
  const path = row?.notePath
  const root = normalizeNoteRoot(noteRoot)
  return typeof path === 'string' && path.startsWith(root + '/') && /\.md$/i.test(path) &&
    !path.startsWith(root + '/资料/学习记录/') && !path.includes('\\') &&
    !path.split('/').some(part => !part || part === '.' || part === '..' || housekeeping.has(part)) &&
    /^(bilibili:BV[\da-zA-Z]{10}:p[1-9]\d*|douyin:\d{10,}|youtube:[\w-]{11})$/.test(videoIdentity(row))
}

export function transcriptMatches(row, text, noteRoot) {
  const path = row.transcriptPath
  const root = normalizeNoteRoot(noteRoot)
  if (!path) return true
  if (!(path.startsWith(root + '/资料/字幕/') || path.startsWith(root + '/字幕/')) ||
      !/\.md$/i.test(path) || path.includes('\\') || path.split('/').some(part => !part || part === '.' || part === '..')) return false
  if (text === undefined) return true
  const evidence = videoEvidence(text)
  if (evidence.type !== 'transcript' || evidence.conflict || transcriptNoteOwner(text) !== row.notePath) return false
  // 旧字幕只存归属路径，不一定带视频 ID 或分 P。
  const expected = videoIdentity(row)
  return !evidence.identity || evidence.identity === expected ||
    (!evidence.explicitPage && family(evidence.identity) === family(expected))
}

function family(id) {
  return id.startsWith('bilibili:') ? id.replace(/:p\d+$/, '') : id
}

function possibleOriginal(evidence) {
  return evidence.video || (!derived.has(evidence.type) && evidence.suspect)
}

// 资料区也可能被用户用来存放原文。文件自身的类型优先于目录名。
// 结构化笔记目录中即使是没有元数据的陌生 Markdown 也继续保护。
export function isVideoNoteDocument(path, text, noteRoot) {
  const root = normalizeNoteRoot(noteRoot)
  if (!path.startsWith(root + '/')) return false
  const evidence = videoEvidence(text)
  return possibleOriginal(evidence) || (path.startsWith(root + '/笔记/') && !derived.has(evidence.type))
}

async function inventoryVaultMarkdown(vaultPath, root) {
  const dirs = [''], files = []
  while (dirs.length) {
    const relPath = dirs.pop()
    const entries = await runVaultTask(() => safeReaddir({ vaultPath, relPath, noLinks: true }))
    for (const entry of entries) {
      const path = relPath ? relPath + '/' + entry.name : entry.name
      if (entry.isSymbolicLink() || entry.name.includes('\\')) throw new Error('无法安全遍历笔记库')
      if (entry.isDirectory()) {
        if (housekeeping.has(entry.name) || path === root + '/资料/学习记录') continue
        dirs.push(path)
      } else if (/\.md$/i.test(path)) {
        if (!entry.isFile()) throw new Error('无法核对非普通文件')
        files.push(path)
      }
    }
  }
  return files.sort()
}

export async function locateNoteCandidates({ vaultPath, noteRoot, rows, registered = rows, documents }) {
  const candidates = new Map(rows.map(row => [row.notePath, []]))
  const known = new Map(registered.map(row => [row.notePath, row]))
  const expected = rows.map(row => [row.notePath, videoIdentity(row)])
  try {
    const files = await inventoryVaultMarkdown(vaultPath, normalizeNoteRoot(noteRoot))
    for (const relPath of files) {
      if (candidates.has(relPath)) throw new Error('原路径已恢复，请重新核对')
      let text = documents?.get(relPath)
      if (text === undefined) {
        const file = await readVaultText({ vaultPath, relPath, strictUtf8: true, noLinks: true })
        if (!file.ok) throw new Error('无法完整读取笔记')
        text = file.text
      }
      const registeredRow = known.get(relPath)
      if (registeredRow && matchesNote(text, registeredRow, { strict: true })) continue
      const evidence = videoEvidence(text)
      if (!possibleOriginal(evidence)) continue
      for (const [path, id] of expected) {
        // 明确的另一分 P 不是同一篇。缺分 P、链接矛盾和残缺原文均不得判为已删除。
        if (evidence.identity === id || (!evidence.explicitPage && family(evidence.identity) === family(id)) ||
            evidence.conflict || !evidence.identity) candidates.get(path).push(relPath)
      }
    }
    return { complete: true, candidates }
  } catch {
    return { complete: false, candidates: new Map() }
  }
}

export function candidateSummary(result, notePath) {
  if (!result?.complete) return { complete: false, candidates: [], reason: 'scan-incomplete' }
  const candidates = result.candidates.get(notePath) || []
  return { complete: true, candidates, reason: candidates.length > 1 ? 'multiple-candidates' : candidates.length ? 'note-moved' : 'missing' }
}
