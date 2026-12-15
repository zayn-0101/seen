// 纯内存的学习档案。初始记录永不重写，变更只保存白名单字段的最终值。
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { archiveRecordTooLargeError, buildBaseline, decode, encode, indexRecords, progressChanges, readRecords, records, restoreEntries } from './learning-archive.js'
import { ARCHIVE_DIR } from './storage-guard.js'
import { digest } from './note-versions.js'
import { dateKey } from './review-schedule.js'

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

export function readJournal({ parts, documents, noteRoot }, recovering = false) {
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
  const restored = restoreEntries({ documents, noteRoot, libraryId, entries: ordered(map), live: true, recovering })
  return { ...restored, operations, manifest, map, parts, noteRoot, history }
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
