// 纯内存的学习档案。初始记录永不重写，变更只保存白名单字段的最终值。
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { archiveRecordTooLargeError, buildBaseline, decode, encode, indexRecords, progressChanges, readRecords, records, restoreEntries } from './learning-archive.js'
import { ARCHIVE_DIR } from './storage-guard.js'
import { isVideoNoteDocument, transcriptMatches, validRegistration } from './note-locator.js'
import { digest, matchesNote, noteKey } from './note-versions.js'
import { dateKey } from './review-schedule.js'
import { seenKey } from './state.js'

const LIMIT = 256 * 1024
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const guide = '# 拾影学习记录\n\n请随整个笔记库一起同步、备份。保留清单、初始记录和所有变更卷。请勿手动改写这些文件。\n\n在拾影「设置 → 数据与恢复」中核验。换设备前请暂停收录，先交接并等待同步完成。只有一台设备可以写入。\n'
const header = '# 拾影学习变更\n\n'
export const folder = root => root + '/' + ARCHIVE_DIR + '/'
export const manifestPath = root => folder(root) + '清单.md'
const hash = value => digest(JSON.stringify(value))

function ensure(ok) {
  if (!ok) throw new Error('学习档案缺失、冲突或校验失败')
}

export function initialize(options) {
  const parts = buildBaseline(options)
  const path = manifestPath(options.noteRoot)
  const base = decode(parts.get(path), '清单')
  const manifest = {
    ...base, version: 2, writerId: randomUUID(), generation: 1, updatedAt: Date.now(),
    head: hash(base), volumes: [],
  }
  parts.set(folder(options.noteRoot) + '使用说明.md', guide)
  parts.set(path, encode('清单', manifest))
  return parts
}

export function transfer(manifest, release) {
  return { ...manifest, generation: manifest.generation + 1, writerId: release ? '' : randomUUID(), updatedAt: Date.now() }
}

function ordered(map) {
  const groups = ['library', 'file', 'note', 'card', 'session', 'ignore']
  const entries = [...map.values()].sort((a,b) => groups.indexOf(a.type) - groups.indexOf(b.type))
  ensure(isDeepStrictEqual(map, indexRecords(entries)))
  return entries
}

function replayJournal({ parts, noteRoot }) {
  const prefix = folder(noteRoot)
  const path = manifestPath(noteRoot)
  const manifest = decode(parts.get(path), '清单')
  const { libraryId, writerId, generation, updatedAt, volumes, version } = manifest
  ensure(Object.keys(manifest).sort().join(' ') === 'generation head lastSeq libraryId parts updatedAt version volumes writerId')
  ensure(version === 2 && (writerId === '' || uuid.test(writerId)) && Number.isSafeInteger(generation) && generation > 0)
  ensure(Number.isSafeInteger(updatedAt) && Array.isArray(volumes) && parts.get(prefix + '使用说明.md') === guide)
  const base = { version: 1, libraryId, lastSeq: 0, parts: manifest.parts }
  const initial = new Map([[path, encode('清单', base)]])
  for (const { file } of base.parts) initial.set(prefix + file, parts.get(prefix + file))
  const map = indexRecords(readRecords(initial, noteRoot).entries)
  ensure(parts.size === initial.size + volumes.length + 1)
  const operations = new Map()
  let head = hash(base), seq = 0, family = null
  const history = [head]
  for (const [i, { file, hash: sha }] of volumes.entries()) {
    ensure(Object.keys(volumes[i]).sort().join(' ') === 'file hash')
    const text = parts.get(prefix + file)
    ensure(/^变更\/\d{4}-\d{2}-\d{3,}\.md$/.test(file) && file.endsWith('-' + String(i+1).padStart(3,'0') + '.md'))
    ensure(text?.startsWith(header) && text.endsWith('\n') && Buffer.byteLength(text) <= LIMIT && digest(text) === sha)
    for (const line of text.slice(header.length, -1).split('\n')) {
      const event = JSON.parse(line.slice(2))
      const { id, prev, put, remove } = event
      ensure(Object.keys(event).sort().join(' ') === 'action at day id libraryId prev put remove request seq zone')
      ensure(Number.isSafeInteger(event.at) && event.at > 0 && /^\d{4}-\d{2}-\d{2}$/.test(event.day))
      ensure(typeof event.zone === 'string' && /^[a-f0-9]{64}$/.test(event.request))
      ensure(line === '- ' + JSON.stringify(event) && prev === head && event.seq === ++seq && event.libraryId === libraryId)
      ensure(/^[a-f0-9]{64}$/.test(id) && !operations.has(id) && Array.isArray(put) && Array.isArray(remove))
      if (family && id === partId(family.id, family.count)) {
        ensure(event.action === family.action && event.request === family.request && event.at === family.at &&
          event.day === family.day && event.zone === family.zone)
        family.count++
      } else family = { id, count: 1, action: event.action, request: event.request, at: event.at, day: event.day, zone: event.zone }
      for (const key of remove) ensure(!key.startsWith('session:') && map.delete(key))
      for (const [key, value] of put) {
        ensure(!key.startsWith('session:') || !map.has(key))
        if (map.get(key)?.id) ensure(value.id === map.get(key).id)
        map.set(key, value)
      }
      operations.set(id, event)
      head = hash(event)
      history.push(head)
    }
  }
  ensure(seq === manifest.lastSeq && head === manifest.head)
  return { libraryId, manifest, operations, map, parts, noteRoot, history, entries: ordered(map) }
}

export function readJournal({ parts, documents, noteRoot }, recovering = false) {
  const replay = replayJournal({ parts, noteRoot })
  const restored = restoreEntries({ documents, noteRoot, libraryId: replay.libraryId, entries: replay.entries, live: true, recovering })
  return { ...restored, operations: replay.operations, manifest: replay.manifest, map: replay.map, parts: replay.parts, noteRoot, history: replay.history }
}

const ARCHIVE_IGNORE_KEY = /^(?:(?:bvid|youtube|douyin|video):[\w-]+(?::p\d+)?|url:[a-f0-9]{16})$/

/**
 * 严格校验学习档案本身完好后，盘点磁盘上已缺失的已登记笔记，供用户确认温和清理。
 * 档案损坏、在场笔记身份冲突时返回 canReconcile=false，绝不放宽校验。
 */
export function inspectArchiveMissingNotes({ parts, documents, noteRoot }) {
  let replay
  try {
    replay = replayJournal({ parts, noteRoot })
  } catch (error) {
    return { ok: false, canReconcile: false, reason: 'archive-invalid', message: error?.message || '学习档案校验失败', missing: [] }
  }
  const { entries } = replay
  const cardsByNoteId = new Map()
  const sessions = []
  const noteEntries = []
  const filePaths = new Set()
  for (const entry of entries) {
    if (entry.type === 'file') filePaths.add(entry.path)
    else if (entry.type === 'note') noteEntries.push(entry)
    else if (entry.type === 'card') {
      const list = cardsByNoteId.get(entry.noteId) || []
      list.push(entry.key)
      cardsByNoteId.set(entry.noteId, list)
    } else if (entry.type === 'session') sessions.push(entry.fields)
  }
  const registeredPaths = new Set(noteEntries.map(e => e.fields.notePath))
  const unregisteredNotes = [...documents].filter(([p, text]) =>
    !registeredPaths.has(p) && isVideoNoteDocument(p, text, noteRoot)
  ).map(([p]) => p)
  const missing = []
  let presentValid = true
  for (const entry of noteEntries) {
    const { notePath, subject, createdAt, transcriptPath = '' } = entry.fields
    const text = documents.get(notePath)
    if (!validRegistration(entry.fields, noteRoot) || (text !== undefined &&
        !transcriptMatches(entry.fields, documents.get(transcriptPath), noteRoot))) presentValid = false
    if (text === undefined) {
      const cardKeys = new Set(cardsByNoteId.get(entry.id) || [])
      const sessionCount = sessions.filter(s => s.notePath === notePath || cardKeys.has(s.cardId)).length
      const base = notePath.split('/').pop() || notePath
      missing.push({
        notePath,
        title: base.replace(/\.md$/i, ''),
        subject: subject || '',
        createdAt: createdAt || 0,
        removed: entry.removedAt !== null,
        transcriptPath,
        transcriptExists: Boolean(transcriptPath && documents.has(transcriptPath)),
        sessionCount,
        canClean: sessionCount === 0,
      })
    } else if (!matchesNote(text, entry.fields, { strict: true })) {
      presentValid = false
    }
  }
  return {
    ok: true,
    replay,
    entries,
    missing,
    presentValid,
    hasUnregisteredNotes: unregisteredNotes.length > 0,
    unregisteredNotesCount: unregisteredNotes.length,
    canReconcile: presentValid && !unregisteredNotes.length && missing.length > 0 && missing.every(m => m.canClean),
    reason: !presentValid ? 'present-note-conflict' : missing.length ? 'missing-notes' : 'none',
  }
}

/**
 * 基于已校验的档案条目，移除用户明确确认已删除且无答题历史的缺失笔记，还原存活笔记的合法 state 与身份表。
 */
export function buildReconcileArchiveState({ replay, entries, documents, noteRoot, selectedPaths, deletedTranscriptPaths = [] }) {
  const selected = new Set(selectedPaths)
  const droppedFiles = new Set([...selected, ...deletedTranscriptPaths])
  const deletedNoteIds = new Set()
  const deletedNoteKeys = new Set()
  const deletedRows = []
  const survivingSeenKeys = new Set()
  for (const entry of entries) {
    if (entry.type !== 'note') continue
    if (selected.has(entry.fields.notePath)) {
      deletedNoteIds.add(entry.id)
      deletedNoteKeys.add(entry.key)
      deletedRows.push(entry.fields)
    } else {
      const key = seenKey(entry.fields)
      if (key) survivingSeenKeys.add(key)
    }
  }
  const existingIgnores = new Set(entries.filter(e => e.type === 'ignore').map(e => e.key))
  const filtered = []
  for (const entry of entries) {
    if (entry.type === 'library') {
      const daily = { ...entry.daily }
      if (daily.current && selected.has(daily.current)) daily.current = ''
      let merge = entry.merge ? { ...entry.merge } : null
      if (merge && Array.isArray(merge.ids)) {
        merge.ids = merge.ids.filter(id => !deletedNoteKeys.has(id))
        if (!merge.ids.length) merge = null
      }
      filtered.push({ ...entry, daily, merge })
    } else if (entry.type === 'file') {
      if (droppedFiles.has(entry.path) || !documents.has(entry.path)) continue
      filtered.push(entry)
    } else if (entry.type === 'note') {
      if (selected.has(entry.fields.notePath)) continue
      filtered.push(entry)
    } else if (entry.type === 'card') {
      if (deletedNoteIds.has(entry.noteId)) continue
      filtered.push(entry)
    } else {
      filtered.push(entry)
    }
  }
  const now = Date.now()
  for (const row of deletedRows) {
    const key = seenKey(row)
    if (!key || survivingSeenKeys.has(key) || existingIgnores.has(key) || !ARCHIVE_IGNORE_KEY.test(key)) continue
    existingIgnores.add(key)
    const fields = { at: now, source: row.source || 'bilibili' }
    if (row.videoId) fields.videoId = row.videoId
    if (row.bvid) fields.bvid = row.bvid
    if (Number.isSafeInteger(row.page) && row.page >= 1) fields.page = row.page
    filtered.push({ type: 'ignore', key, fields })
  }
  const restored = restoreEntries({ documents, noteRoot, libraryId: replay.libraryId, entries: filtered, live: true, recovering: true })
  return {
    ...restored,
    baseJournal: { ...replay, noteRoot, noteIds: restored.noteIds, cardIds: restored.cardIds, owned: restored.owned },
    deletedRows,
  }
}

const requestFor = (action, args = {}) => {
  const at = key => args[key] === undefined ? null : args[key]
  switch (action) {
    case 'grade': return hash(['grade', at('notePath'), at('cardId'), at('revision'), at('rating')])
    case 'feedback': return hash(['feedback', at('notePath'), at('action')])
    case 'alias': return hash(['alias', at('from'), at('to')])
    case 'subject-merge': return hash(['subject-merge', at('from'), at('to'), at('undo'), at('previewHash')])
    case 'reflection': return hash(['reflection', at('notePath'), at('beforeHash'), at('digest')])
    case 'card-edit': return hash(['card-edit', at('noteId'), at('cardId'), at('revision'), at('digest')])
    case 'capture': return hash(['capture', at('videoIdentity'), at('targetNotePath'), at('intent')])
    case 'delete': return hash(['delete', at('notePath')])
    case 'reconcile-deleted': return hash(['reconcile-deleted', Array.isArray(args.notePaths) ? [...args.notePaths].sort() : null])
    default: return hash([action, args.notePath, args.cardId, args.revision, args.rating, args.action])
  }
}

export function partId(id, index) {
  ensure(typeof id === 'string' && /^[a-f0-9]{64}$/.test(id) && Number.isSafeInteger(index) && index >= 0)
  return index === 0 ? id : digest(id + ':part:' + index)
}

export function operation(action, args = {}) {
  const raw = args.operationId === undefined || args.operationId === null ? '' : String(args.operationId)
  if (/^[a-f0-9]{64}:part:(?:0|[1-9]\d*)$/.test(raw)) throw new Error('操作编号占用了内部保留编号，请更换')
  const id = digest(raw || randomUUID())
  const request = requestFor(action, args)
  const legacyRequest = hash([action, args.notePath, args.cardId, args.revision, args.rating, args.action])
  const value = { id, request }
  Object.defineProperty(value, 'legacyRequest', { value: legacyRequest, enumerable: false })
  return value
}

export function requestMatches(event, op) {
  return event.request === op.request || (op.legacyRequest !== undefined && event.request === op.legacyRequest)
}

export function append(journal, state, documents, action, op) {
  const { noteRoot, map } = journal
  const next = indexRecords(records(state, documents, noteRoot, journal))
  const put = [...next].filter(([key, value]) => !isDeepStrictEqual(map.get(key), value))
  const remove = [...map.keys()].filter(key => !next.has(key))
  return changes(journal, action, op, put, remove)?.parts || null
}

// 快速路径只更新已核验的索引，整库重放留给启动、结构变化和主动核对。
export function advance(journal, before, learning, action, args, op) {
  const put = progressChanges(journal.map, before, learning, action, args)
  return put && changes(journal, action, op, put, [])
}

function changes(journal, action, op, put, remove) {
  if (!put.length && !remove.length) return undefined
  const { noteRoot, parts, manifest } = journal
  const at = Date.now(), day = dateKey(at), zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const prefix = folder(noteRoot)
  const base = prefix + '变更/' + day.slice(0, 7) + '-'
  // grade 的幂等重放必须能从首片直接取得目标卡片进度。
  const orderedPut = action === 'grade' ? [...put].sort((a, b) => Number(b[0].startsWith('card:')) - Number(a[0].startsWith('card:'))) : put
  const entries = [...orderedPut.map(([key, value]) => ['put', key, value]), ...remove.map(key => ['remove', key])]
  const volumes = manifest.volumes.slice()
  let cursor = 0, index = 0, seq = manifest.lastSeq, head = manifest.head
  let path = '', content = '', hasVolume = false, fresh = false
  if (volumes.at(-1)) {
    const candidate = prefix + volumes.at(-1).file
    const text = parts.get(candidate)
    if (candidate.startsWith(base) && typeof text === 'string') { path = candidate; content = text; hasVolume = true }
  }
  const texts = new Map()
  const events = []
  while (cursor < entries.length) {
    if (!hasVolume) { path = base + String(volumes.length + 1).padStart(3, '0') + '.md'; content = header; hasVolume = true; fresh = true }
    const id = partId(op.id, index)
    const make = count => {
      const slice = entries.slice(cursor, cursor + count)
      const event = { id, request: op.request, action, seq: seq + 1, libraryId: manifest.libraryId, prev: head, at, day, zone,
        put: slice.filter(entry => entry[0] === 'put').map(entry => [entry[1], entry[2]]),
        remove: slice.filter(entry => entry[0] === 'remove').map(entry => entry[1]) }
      return { event, line: '- ' + JSON.stringify(event) + '\n' }
    }
    let low = 1, high = entries.length - cursor, best = null
    while (low <= high) {
      const mid = (low + high) >> 1
      const candidate = make(mid)
      if (Buffer.byteLength(content + candidate.line) <= LIMIT) { best = { ...candidate, count: mid }; low = mid + 1 }
      else high = mid - 1
    }
    if (!best) {
      if (!fresh) { hasVolume = false; continue }
      const first = make(1)
      const recordType = entries[cursor][0] === 'put' && entries[cursor][2]?.type ? entries[cursor][2].type : 'record'
      throw archiveRecordTooLargeError(recordType, 'append', Buffer.byteLength(content + first.line))
    }
    content += best.line
    const file = path.slice(prefix.length)
    if (fresh) { volumes.push({ file, hash: digest(content) }); fresh = false }
    else volumes[volumes.length - 1] = { file, hash: digest(content) }
    texts.set(path, content)
    events.push(best.event)
    cursor += best.count
    index++
    seq = best.event.seq
    head = hash(best.event)
  }
  const allIds = new Set()
  for (const event of events) {
    ensure(!allIds.has(event.id) && !journal.operations.has(event.id))
    allIds.add(event.id)
  }
  const updated = { ...manifest, lastSeq: seq, updatedAt: at, head, volumes }
  const updatedParts = new Map(parts)
  for (const [file, text] of texts) updatedParts.set(file, text)
  updatedParts.set(manifestPath(noteRoot), encode('清单', updated))
  const map = new Map(journal.map)
  for (const key of remove) map.delete(key)
  for (const [key, value] of put) map.set(key, value)
  const operations = new Map(journal.operations)
  for (const event of events) operations.set(event.id, event)
  return { ...journal, map, operations, parts: updatedParts, manifest: updated, history: [...journal.history, ...events.map(event => hash(event))] }
}
