// 专用只读盘点。界面和命令行只接收汇总数与固定文案，不返回原文、标识或异常对象。
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { ARCHIVE_DIR, inventory, registeredNotes } from './storage-guard.js'
import { readVaultText } from './obsidian.js'
import { defaultState, loadState, listStateBackups, parseState } from './state.js'
import { initialize, manifestPath, readJournal } from './learning-journal.js'
import { decode, restoreBaseline } from './learning-archive.js'
import { buildHistoryFromState } from './rebuild.js'
import { manualStart, matchesNote, noteKey, readCards, versionStore } from './note-versions.js'
import { NOTE_FORMAT_V5, parseNoteMarkdown } from './note-check.js'
import { transcriptNoteOwner } from './transcript-note.js'
import { transcriptNameMatches } from './transcript-audit.js'
import { deck, eligible, recap, today } from './learning.js'

const messages = {
  inaccessible: '部分目录或文件无法读取，请检查笔记库权限与同步状态。',
  symlink: '发现符号链接，无法完整核对目录。',
  state: '本机登记无法读取或版本不受支持，请检查本机备份。',
  unregistered: '原文缺少本机登记。请找回旧电脑的登记或完整的学习档案。',
  missing: '有登记找不到原文，请检查文件是否改名、移动或尚未同步。',
  identity: '原文与登记的来源不一致，请核对视频身份。',
  duplicate: '同一个文件有多条登记，需确认归属。',
  manual: '手写区标记异常，请检查原文。',
  format: '存在当前版本无法识别的笔记格式。',
  transcript: '字幕有缺失、重复或未匹配的情况，请核对原字幕。',
  orphan: '部分进度或整理记录无法关联原笔记或卡片，已保留原记录。',
  pending: '本机有未完成的写入，请先完成原有操作。',
  archive: '学习档案不完整、版本不受支持，或原文已变动。请核对完整副本。',
  difference: '复原结果与本机登记或学习记录不一致。',
  changed: '检查期间资料发生变化，请稍后重新检查。',
  invalid: '登记中有无法安全还原的字段，未生成可用的预演结果。',
  backup: '存在无法通过校验的本机历史版本。',
}

const count = value => Object.keys(value || {}).length
const KNOWLEDGE_DIFF_REL = /^资料\/对照\/knowledge-diff-[0-9a-f]{16}\.md$/

export async function readFiles(scan, vaultPath) {
  const documents = new Map(), parts = new Map()
  for (const relPath of scan.files) {
    const file = await readVaultText({ vaultPath, relPath, strictUtf8: true })
    if (!file.ok) throw new Error('无法无损读取')
    const archive = relPath.startsWith(scan.root + '/' + ARCHIVE_DIR + '/')
    const target = archive ? parts : documents
    target.set(relPath, file.text)
  }
  return { documents, parts }
}

function classify(documents, root, counts) {
  const notes = new Set(), subtitles = new Set()
  for (const [path, text] of documents) {
    const relative = path.slice(root.length + 1)
    if (relative.startsWith('资料/字幕/') || relative.startsWith('字幕/')) subtitles.add(path)
    else if (relative.startsWith('资料/回顾/')) counts.recaps++
    else if (relative.startsWith('资料/手册/')) counts.manuals++
    else if (relative.startsWith('资料/主题/')) counts.topics++
    else if (relative.startsWith('资料/概念/')) counts.concepts++
    else if (KNOWLEDGE_DIFF_REL.test(relative) && parseNoteMarkdown(text).type === 'knowledge-diff') counts.knowledgeDiffs++
    else if (relative.startsWith('笔记/') || ['video', 'video-note'].includes(parseNoteMarkdown(text).type)) notes.add(path)
    else counts.other++
  }
  counts.files = documents.size
  counts.notes = notes.size
  counts.transcripts = subtitles.size
  return { notes, subtitles }
}

function inspect(state, documents, { notes, subtitles }, counts, issue, restored) {
  const rows = registeredNotes(state)
  const learning = state.learning || {}
  const orphan = counts.orphan
  let orphanIssueItem
  const orphanIssue = kind => { orphan[kind] += 1; orphanIssueItem = issue('orphan') }
  const paths = new Set(), keys = new Set(), cards = new Map(), transcripts = new Set()
  counts.registered = rows.length
  counts.subjects = count(state.subjects)
  counts.aliases = count(state.subjectAliases)
  counts.manualSections = 0
  counts.removed = count(state.removed)
  counts.sessions = learning.sessions?.length || 0
  counts.graded = Object.values(learning.cards || {}).filter(c => c.attempts > 0).length
  counts.revisits = Object.values(learning.notes || {}).reduce((n, item) => n + (item.readDays?.length || 0), 0)
  counts.progress = count(learning.notes)
  counts.scheduled = rows.filter(r => r.review?.reps > 0).length
  for (const row of rows) {
    const { notePath, transcriptPath } = row
    if (paths.has(notePath)) issue('duplicate')
    paths.add(notePath)
    keys.add(noteKey(row))
    const text = documents.get(notePath)
    if (!text) { issue('missing'); continue }
    if (!matchesNote(text, row, { strict: true })) { issue('identity'); continue }
    const parsed = parseNoteMarkdown(text)
    if (parsed.format > NOTE_FORMAT_V5) issue('format')
    if (manualStart(text) >= 0) counts.manualSections++
    else if (parsed.isV5 || text.includes('<!-- MANUAL:')) issue('manual')
    if (transcriptPath) {
      const transcript = documents.get(transcriptPath)
      if (!transcript || transcriptNoteOwner(transcript) !== notePath ||
          !transcriptNameMatches(transcriptPath, notePath)) issue('transcript')
      else transcripts.add(transcriptPath)
      subtitles.delete(transcriptPath)
    }
    const owned = restored?.owned?.get(restored.noteIds[noteKey(row)]) || []
    for (const key of owned) cards.set(key, notePath)
    const items = readCards(text, row)
    for (const card of items) cards.set(card.cardId, notePath)
    const currentCards = new Set(items.map(card => card.cardId))
    for (const key of owned) if (!currentCards.has(key)) orphan['改题有归属'] += 1
    if (eligible(row) && !state.removed?.[notePath]) counts.cards += items.length
  }
  // 只有原文的新机没有可供对照的登记，此时不能判断字幕是否缺失或重复。
  if (rows.length && subtitles.size) issue('transcript', subtitles.size)
  for (const path of notes) if (!paths.has(path)) issue('unregistered')
  if (!rows.length && documents.size && !notes.size) issue('unregistered')
  for (const key of [...Object.keys(learning.notes || {}), ...(state.subjectMerge?.ids || [])])
    if (!keys.has(key)) orphanIssue('原笔记失联')
  for (const path of Object.keys(state.removed || {}))
    if (path && !paths.has(path)) orphanIssue('删题保留历史')
  if (learning.current && !paths.has(learning.current))
    orphanIssue(Object.hasOwn(state.removed || {}, learning.current) ? '删题保留历史' : '原笔记失联')
  for (const [key, value] of Object.entries(learning.cards || {}))
    if (!cards.has(key)) {
      if (value?.notePath && paths.has(value.notePath)) orphanIssue('改题有归属')
      else if (value?.notePath) orphanIssue('原笔记失联')
      else orphanIssue('无证据')
    } else if (value.notePath && value.notePath !== cards.get(key)) orphanIssue('归属矛盾')
  for (const { cardId, notePath } of learning.sessions || [])
    if (!cards.has(cardId)) {
      if (notePath && paths.has(notePath)) orphanIssue('改题有归属')
      else if (notePath) orphanIssue('原笔记失联')
      else orphanIssue('无证据')
    } else if (cards.get(cardId) !== notePath) orphanIssue('归属矛盾')
  if (orphanIssueItem) orphanIssueItem.breakdown = { ...orphan }
  counts.linkedTranscripts = transcripts.size
  return rows
}

// 只比较可移植字段与实际学习结果，不把本机浏览记录、凭据或生成缓存作为恢复输入。
function snapshot(state, documents, now) {
  const rows = buildHistoryFromState(state)
  const learning = state.learning || {}
  const pool = rows.filter(eligible).flatMap(row =>
    readCards(documents.get(row.notePath), row).map(({ cardId }) =>
      ({ cardId, subject: row.subject, notePath: row.notePath, review: row.review })))
  const periods = ['week', 'month', 'year'].map(period => {
    const result = recap(rows, learning, period, now)
    const paths = items => items.map(row => row.notePath)
    return { ...result, rows: paths(result.rows), picks: paths(result.picks), back: result.back?.notePath,
      revisited: paths(result.revisited) }
  })
  return {
    rows: registeredNotes(state).map(row => [noteKey(row), row.subject, row.createdAt, row.review || null,
      row.transcriptPath, row.contentTypeLocked, state.removed?.[row.notePath]?.removedAt]),
    aliases: state.subjectAliases || {}, merge: state.subjectMerge || null,
    learning: { notes: {}, cards: {}, sessions: [], ...learning },
    periods, today: today(rows, learning, now, true).notePath,
    queue: deck(pool, learning, now), all: deck(pool, learning, now, { all: true }),
  }
}

// “能读”只代表 v2 结构有效。另行确认每篇原文身份，不能凭备份存在就承诺能恢复进度。
function inspectBackups(statePath, documents, notes, counts) {
  const backups = listStateBackups(statePath).filter(backup => backup.valid)
  counts.backups = backups.length
  counts.matchingBackups = 0
  for (const backup of backups) {
    const state = loadState(backup.path, { strict: true })
    const rows = registeredNotes(state)
    const paths = new Set(rows.map(row => row.notePath))
    if (rows.length && paths.size === rows.length && paths.size === notes.size &&
        rows.every(row => notes.has(row.notePath) && matchesNote(documents.get(row.notePath), row, { strict: true })))
      counts.matchingBackups++
  }
}

export async function previewStorage({ vaultPath, noteRoot, stateDir }) {
  const counts = { files: 0, notes: 0, transcripts: 0, recaps: 0, manuals: 0, topics: 0, concepts: 0, knowledgeDiffs: 0,
    other: 0, cards: 0, versions: 0, candidates: 0, backups: 0,
    orphan: { '改题有归属': 0, '删题保留历史': 0, '原笔记失联': 0, '归属矛盾': 0, '无证据': 0 } }
  const issues = []
  const issue = (code, amount = 1) => {
    const found = issues.find(item => item.code === code)
    if (found) found.count += amount
    else issues.push({ code, count: amount, message: messages[code] })
    return found || issues.at(-1)
  }
  const report = { mode: 'unavailable', counts, issues, rehearsal: { ok: false, bytes: 0, volumes: 0 } }
  const statePath = join(stateDir, 'state.json')
  let stage = 'inaccessible'
  try {
    const scan = await inventory({ vaultPath, noteRoot })
    const { documents, parts } = await readFiles(scan, vaultPath)
    const options = { documents, noteRoot: scan.root }
    const catalog = classify(documents, scan.root, counts)
    if (!scan.complete) issue('symlink')
    stage = 'state'
    inspectBackups(statePath, documents, catalog.notes, counts)
    let local
    try {
      local = loadState(statePath, { strict: true })
    } catch {
      issue('state')
      if (!scan.archive) return report
    }
    const localReadable = Boolean(local)
    local ||= defaultState()
    counts.candidates = count(local.pendingCandidates)
    if (local.pendingEdit || count(local.pendingVideos) || count(local.pendingReviews)) issue('pending')
    let state = local, restored
    report.mode = scan.archive ? 'archive' : count(local.subjects) ? 'legacy' : documents.size ? 'content-only' : 'empty'
    if (scan.archive) {
      stage = 'archive'
      const current = decode(parts.get(manifestPath(scan.root)), '清单').version === 2
      restored = current ? readJournal({ ...options, parts }) : restoreBaseline({ ...options, parts })
      if (local.libraryId && local.libraryId !== restored.libraryId) issue('archive')
      state = restored.state
    } else if (local.libraryId) issue('archive')
    stage = 'invalid'
    const rows = inspect(state, documents, catalog, counts, issue, restored)
    const versions = versionStore({ stateDir }, vaultPath)
    for (const row of rows) {
      const list = await versions.list(row)
      counts.versions += list.length
      for (const version of list) if (version.invalid) issue('backup')
    }
    if (!rows.length || issues.some(item => item.code !== 'state')) return report
    const archive = scan.archive ? parts : initialize({ ...options, state })
    const rehearsal = report.rehearsal
    rehearsal.bytes = [...archive.values()].reduce((size, text) => size + Buffer.byteLength(text), 0)
    rehearsal.volumes = [...archive.keys()].filter(path => /\/(?:初始记录|变更)\//.test(path)).length
    const now = Date.now()
    restored ||= readJournal({ ...options, parts: archive })
    stage = 'difference'
    const baseline = snapshot(restored.state, documents, now)
    const v2 = parseState(JSON.stringify(restored.state), { strict: true })
    rehearsal.v2Compatible = v2.version === 2 && isDeepStrictEqual(baseline, snapshot(v2, documents, now))
    rehearsal.comparedLocal = localReadable && count(local.subjects) > 0
    if (!rehearsal.v2Compatible || (rehearsal.comparedLocal &&
        !isDeepStrictEqual(snapshot(local, documents, now), baseline))) issue('difference')
    stage = 'changed'
    const after = await inventory({ vaultPath, noteRoot })
    if (!isDeepStrictEqual(scan, after) || !isDeepStrictEqual({ documents, parts }, await readFiles(after, vaultPath))
      || (localReadable && !isDeepStrictEqual(local, loadState(statePath, { strict: true })))) issue('changed')
    rehearsal.ok = issues.length === 0
  } catch {
    issue(stage)
  }
  return report
}
