// 仅在内存构建初始档案。恢复函数没有本机路径、文件读写或联网入口。
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { defaultState, seenKey } from './state.js'
import { ARCHIVE_DIR, registeredNotes } from './storage-guard.js'
import { digest, manualStart, matchesNote, noteKey, readCards } from './note-versions.js'
import { NOTE_FORMAT_V5, parseNoteMarkdown } from './note-check.js'
import { transcriptNoteOwner } from './transcript-note.js'
import { transcriptNameMatches } from './transcript-audit.js'
import { videoIdentity } from './source.js'

const FORMAT = 1
const LIMIT = 256 * 1024
const FENCE = String.fromCharCode(96).repeat(3)
const MANIFEST = '清单.md'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const rowFields = 'subject notePath transcriptPath source bvid videoId page cid status createdAt updatedAt quality contentType contentTypeLocked contentTypeSource typeConfidence category duration publishedAt keywords tags noteTags concepts'
const noteFields = 'star quietUntil shown opened readDays thoughtDays'
const cardFields = 'revision attempts streak rating lastAt due notePath pin paused skipDay lastAction'
const scheduleFields = 'due interval ease reps lastAt'
const dailyFields = 'day current seenDay lastRecent'

function check(ok) {
  if (!ok) throw new Error('学习档案内容或归属校验失败')
}

function exactKeys(object, keys) {
  check(isDeepStrictEqual(Object.keys(object).sort(), keys.split(' ').sort()))
}

function calendarDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function validateProgress(key, value) {
  switch (key) {
    case 'due': case 'shown': case 'opened': case 'day': case 'seenDay': case 'skipDay':
      check(calendarDay(value))
      break
    case 'quietUntil':
      check(value === '' || calendarDay(value))
      break
    case 'readDays': case 'thoughtDays':
      check(Array.isArray(value) && value.every(calendarDay))
      break
    case 'revision': case 'attempts': case 'streak': case 'reps': case 'interval':
      check(Number.isSafeInteger(value) && value >= 0)
      break
    case 'pin': case 'paused': case 'star': case 'lastRecent':
      check(typeof value === 'boolean')
      break
    case 'rating':
      check(['again', 'hard', 'easy'].includes(value))
      break
    case 'lastAction':
      check(['again', 'hard', 'easy', 'pin', 'unpin', 'pause', 'resume', 'skip'].includes(value))
      break
    case 'at': case 'lastAt':
      check(Number.isFinite(value) && value > 0)
      break
  }
}

function safeName(value) {
  check(typeof value === 'string' && value && !['__proto__', 'prototype', 'constructor'].includes(value))
  check(!/^(?:\/|[a-z]:[\\/]|~\/)|[\\\0\r\n]/i.test(value) && !value.split('/').includes('..'))
  return value
}

// 绝不展开整个 v2 行，尤其不能复制其中的抓取数据、私密历史或嵌套对象。
function select(input, fields) {
  const out = {}
  for (const key of fields.split(' ')) {
    if (!Object.hasOwn(input, key) || input[key] === undefined) continue
    const value = input[key]
    validateProgress(key, value)
    for (const item of Array.isArray(value) ? value : [value]) {
      check(item === null || typeof item === 'boolean' || Number.isFinite(item) || typeof item === 'string')
      if (typeof item === 'string' && item) safeName(item)
    }
    out[key] = value
  }
  return out
}

function pathInRoot(path, root) {
  check(safeName(path).startsWith(root + '/') && !path.startsWith(root + '/' + ARCHIVE_DIR + '/'))
  check(!path.split('/').some(p => !p || p === '.') && /\.md$/i.test(path))
  return path
}

function membership(state, rows, cards) {
  const learning = state.learning || {}
  const keys = new Set(rows.map(noteKey))
  const paths = new Map(rows.map(row => [row.notePath, row]))
  check(keys.size === rows.length && paths.size === rows.length)
  check(!learning.current || paths.has(learning.current))
  for (const key of Object.keys(learning.notes || {})) check(keys.has(key))
  for (const key of state.subjectMerge?.ids || []) check(keys.has(key))
  for (const path of Object.keys(state.removed || {})) check(paths.has(path))
  for (const [id, info] of Object.entries(learning.cards || {}))
    check(cards.has(id) && (!info.notePath || info.notePath === cards.get(id)))
  for (const session of learning.sessions || [])
    check(cards.has(session.cardId) && cards.get(session.cardId) === session.notePath)
}

export function* records(state, documents, root, ids) {
  const learning = state.learning || {}
  const aliases = Object.entries(state.subjectAliases || {}).map(([a, b]) => [safeName(a), safeName(b)])
  const subjects = Object.entries(state.subjects).map(([key, group]) => [safeName(key), select(group, 'createdAt updatedAt')])
  const merge = state.subjectMerge ? select(state.subjectMerge, 'from to at ids oldAlias') : null
  yield { type: 'library', subjects, aliases, merge, daily: select(learning, dailyFields) }
  for (const [path, text] of documents)
    yield { type: 'file', path: pathInRoot(path, root), hash: digest(text) }
  const cardPaths = new Map()
  const rows = registeredNotes(state)
  for (const row of rows) {
    const text = documents.get(pathInRoot(row.notePath, root))
    check(text && matchesNote(text, row, { strict: true }))
    const parsed = parseNoteMarkdown(text)
    check(parsed.format <= NOTE_FORMAT_V5 && (!parsed.isV5 || manualStart(text) >= 0))
    if (row.transcriptPath) {
      const transcript = documents.get(pathInRoot(row.transcriptPath, root))
      check(transcript && transcriptNoteOwner(transcript) === row.notePath && transcriptNameMatches(row.transcriptPath, row.notePath))
    }
    const key = noteKey(row)
    const id = ids?.noteIds[key] || randomUUID()
    const removed = state.removed?.[row.notePath]
    yield {
      type: 'note', id, key, sourceId: videoIdentity(row), fields: select(row, rowFields),
      review: row.review ? select(row.review, scheduleFields) : null,
      removedAt: removed ? removed.removedAt : null,
      progress: learning.notes?.[key] ? select(learning.notes[key], noteFields) : null,
    }
    // 改题后旧卡继续用于核对历史，不进入由当前正文生成的题组。
    const keys = new Set(readCards(text, row).map(card => card.cardId))
    for (const old of ids?.owned?.get(id) || []) keys.add(old)
    for (const cardId of keys) {
      cardPaths.set(cardId, row.notePath)
      yield {
        type: 'card', id: ids?.cardIds[cardId] || randomUUID(), key: cardId, noteId: id,
        progress: learning.cards?.[cardId] ? select(learning.cards[cardId], cardFields) : null,
      }
    }
  }
  membership(state, rows, cardPaths)
  for (const entry of learning.sessions || [])
    yield { type: 'session', fields: select(entry, 'cardId notePath at rating') }
  for (const [key, item] of Object.entries(state.seen || {})) {
    if (item?.reason !== 'user-ignored' || item.ignored !== true) continue
    // 仅允许平台键及已摘要的 URL 键，禁止把前台采样标题带入档案。
    check(/^(?:(?:bvid|youtube|douyin|video):[\w-]+(?::p\d+)?|url:[a-f0-9]{16})$/.test(key))
    yield { type: 'ignore', key, fields: select(item, 'at source videoId bvid page') }
  }
}

export function encode(label, data) {
  return '# 拾影学习记录 · ' + label + '\n\n' + FENCE + 'json\n' + JSON.stringify(data) + '\n' + FENCE + '\n'
}

export function decode(text, label) {
  check(typeof text === 'string')
  const data = JSON.parse(text.split('\n')[3])
  check(text === encode(label, data))
  return data
}

// Map 的键均为库内相对路径。分卷按完整记录切分，不截断 UTF-8 字符。
export function buildBaseline({ state, documents, noteRoot }) {
  const folder = safeName(noteRoot) + '/' + ARCHIVE_DIR + '/'
  const parts = new Map()
  const manifest = { version: FORMAT, libraryId: randomUUID(), lastSeq: 0, parts: [] }
  let batch = [], bytes = 0
  function flush() {
    const file = '初始记录/' + String(parts.size + 1).padStart(3, '0') + '.md'
    const text = encode('初始记录', { version: FORMAT, libraryId: manifest.libraryId, records: batch })
    check(Buffer.byteLength(text) <= LIMIT)
    manifest.parts.push({ file, hash: digest(text) })
    parts.set(folder + file, text)
    batch = []
    bytes = 0
  }
  for (const record of records(state, documents, noteRoot)) {
    const size = Buffer.byteLength(JSON.stringify(record)) + 1
    if (batch.length && bytes + size > LIMIT - 256) flush()
    batch.push(record)
    bytes += size
  }
  if (batch.length) flush()
  parts.set(folder + MANIFEST, encode('清单', manifest))
  return parts
}

export function readRecords(parts, root) {
  const folder = safeName(root) + '/' + ARCHIVE_DIR + '/'
  const manifest = decode(parts.get(folder + MANIFEST), '清单')
  exactKeys(manifest, 'version libraryId lastSeq parts')
  check(manifest.version === FORMAT && manifest.lastSeq === 0 && UUID.test(manifest.libraryId))
  check(Array.isArray(manifest.parts) && manifest.parts.length + 1 === parts.size)
  const entries = []
  for (const [index, { file, hash }] of manifest.parts.entries()) {
    exactKeys(manifest.parts[index], 'file hash')
    check(file === '初始记录/' + String(index + 1).padStart(3, '0') + '.md')
    const text = parts.get(folder + file)
    check(text && Buffer.byteLength(text) <= LIMIT && digest(text) === hash)
    const volume = decode(text, '初始记录')
    exactKeys(volume, 'version libraryId records')
    check(volume.libraryId === manifest.libraryId && volume.version === FORMAT && Array.isArray(volume.records))
    for (const entry of volume.records) entries.push(entry)
  }
  return { libraryId: manifest.libraryId, entries }
}

function readRow(entry, documents, root) {
  const fields = select(entry.fields, rowFields)
  const text = documents.get(pathInRoot(fields.notePath, root))
  check(text)
  const { meta, body, title, displayTitle, url } = parseNoteMarkdown(text)
  const summary = body.match(/^> \[!abstract\].*\r?\n(?:> \*\*概述\*\*\r?\n)?> (.*)$/m)?.[1]
  const row = {
    ...fields, title: displayTitle || title, originalTitle: title, displayTitle, url, author: meta.author || '',
    summary: summary === '（暂无摘要）' ? '' : summary || '',
    question: body.match(/^> \*\*核心问题\*\*\r?\n> (.*)$/m)?.[1] || '',
    answer: body.match(/^> \*\*核心结论\*\*\r?\n> (.*)$/m)?.[1] || '',
  }
  if (Array.isArray(meta.qualityReasons)) {
    row.qualityReasons = meta.qualityReasons.filter(reason => typeof reason === 'string')
  }
  if (meta.proofreadIncomplete === true) row.proofread = { errors: ['校对未完成'] }
  if (entry.review) row.review = select(entry.review, scheduleFields)
  check(noteKey(row) === entry.key && videoIdentity(row) === entry.sourceId)
  return row
}

// 恢复旧键和排期，不重放答题动作。所有引用只查调用方提供的内存表。
export function restoreBaseline({ documents, parts, noteRoot }) {
  const { libraryId, entries } = readRecords(parts, noteRoot)
  return restoreEntries({ documents, noteRoot, libraryId, entries })
}

export function restoreEntries({ documents, noteRoot, libraryId, entries, live = false, recovering = false }) {
  const header = entries[0]
  check(header?.type === 'library')
  const state = defaultState()
  const learning = state.learning = select(header.daily, dailyFields)
  state.subjectAliases = Object.fromEntries(header.aliases)
  if (header.merge) state.subjectMerge = select(header.merge, 'from to at ids oldAlias')
  for (const [subject, info] of header.subjects)
    state.subjects[safeName(subject)] = { ...select(info, 'createdAt updatedAt'), videos: [] }
  const ids = { noteIds: {}, cardIds: {} }
  if (live) ids.owned = new Map()
  const used = new Set()
  const files = new Map()
  const notes = new Set()
  for (const entry of entries.slice(1)) {
    const { type, key, id, progress } = entry
    if (type === 'file') {
      const path = pathInRoot(entry.path, noteRoot)
      check(documents.has(path) && !files.has(path) && (live || digest(documents.get(path)) === entry.hash))
      files.set(path, documents.get(path))
    } else if (type === 'note' || type === 'card') {
      check(UUID.test(id) && !used.has(id) && /^[a-f0-9]{64}$/.test(key))
      used.add(id)
      if (type === 'note') {
        const row = readRow(entry, files, noteRoot)
        check(Object.hasOwn(state.subjects, row.subject) && !ids.noteIds[key])
        ids.noteIds[key] = id
        notes.add(id)
        ids.owned?.set(id, [])
        state.subjects[row.subject].videos.push(row)
        if (entry.removedAt !== null) {
          check(Number.isFinite(entry.removedAt))
          state.removed[row.notePath] = { ...row, removedAt: entry.removedAt }
        } else state.seen[seenKey(row)] = { notePath: row.notePath, isCourse: true, at: row.createdAt }
        if (progress) (learning.notes ||= {})[key] = select(progress, noteFields)
      } else {
        check(notes.has(entry.noteId) && !ids.cardIds[key])
        ids.cardIds[key] = id
        ids.owned?.get(entry.noteId).push(key)
        if (progress) (learning.cards ||= {})[key] = select(progress, cardFields)
      }
    } else if (type === 'session') {
      exactKeys(entry.fields, 'cardId notePath at rating')
      learning.sessions ||= []
      learning.sessions.push(select(entry.fields, 'cardId notePath at rating'))
    } else if (type === 'ignore') {
      state.seen[safeName(key)] = { ...select(entry.fields, 'at source videoId bvid page'), ignored: true, reason: 'user-ignored', isCourse: false }
    } else check(false)
  }
  if (live) {
    for (const [path, text] of documents) {
      if (files.has(path)) continue
      if (!recovering) check(!path.startsWith(noteRoot + '/笔记/') && !path.startsWith(noteRoot + '/资料/字幕/'))
      files.set(path, text)
    }
    const expected = indexRecords([...records(state, files, noteRoot, ids)])
    for (const [key, value] of indexRecords(entries)) {
      if (value.type === 'file') {
        exactKeys(value, 'type path hash')
        check(/^[0-9a-f]{64}$/.test(value.hash))
      } else check(isDeepStrictEqual(value, expected.get(key)))
    }
    return { libraryId, state, ...ids }
  }
  check(files.size === documents.size)
  // 从恢复结果独立重算所有文件、卡片与旧键的归属，拒绝漏卷、重复项与额外字段。
  check(isDeepStrictEqual(entries, [...records(state, files, noteRoot, ids)]))
  return { libraryId, state, ...ids }
}

export function indexRecords(entries) {
  const map = new Map()
  let ordinal = 0
  for (const entry of entries) {
    const key = entry.type + ':' + (entry.type === 'session' ? ordinal++ : entry.path ?? entry.key ?? '')
    check(!map.has(key))
    map.set(key, entry)
  }
  return map
}

// 日常评分由学习引擎核对当前原题。只挑出本次涉及的卡片、追加的历史或重温字段。
export function progressChanges(map, before, learning, action, args) {
  const put = []
  function update(key, progress) {
    const entry = map.get(key)
    check(entry)
    if (!isDeepStrictEqual(entry.progress, progress)) put.push([key, { ...entry, progress }])
  }
  if (action === 'grade') {
    const key = 'card:' + args.cardId
    if (!map.has(key)) return null // 外部新增的原题，需重新登记
    update(key, select(learning.cards[args.cardId], cardFields))
    const count = before.sessions?.length || 0
    const sessions = learning.sessions || []
    if (sessions.length > count) {
      const entry = sessions[count]
      check(sessions.length === count + 1 && entry.cardId === args.cardId && entry.notePath === args.notePath)
      check(!map.has('session:' + count))
      put.push(['session:' + count, { type: 'session', fields: select(entry, 'cardId notePath at rating') }])
    }
  } else {
    const header = map.get('library:')
    const daily = select(learning, dailyFields)
    if (!isDeepStrictEqual(daily, header.daily)) put.push(['library:', { ...header, daily }])
    for (const [key, info] of Object.entries(learning.notes || {})) {
      if (!isDeepStrictEqual(before.notes?.[key], info)) update('note:' + key, select(info, noteFields))
    }
  }
  return put
}
