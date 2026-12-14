// 纯内存的学习档案。初始记录永不重写，变更只保存白名单字段的最终值。
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { buildBaseline, decode, encode, indexRecords, progressChanges, readRecords, records, restoreEntries } from './learning-archive.js'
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
  let head = hash(base), seq = 0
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

export function operation(action, args = {}) {
  const id = digest(String(args.operationId || randomUUID()))
  const request = hash([action, args.notePath, args.cardId, args.revision, args.rating, args.action])
  return { id, request }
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
  const at = Date.now(), day = dateKey(at)
  const event = { ...op, action, seq: manifest.lastSeq + 1, libraryId: manifest.libraryId, prev: manifest.head,
    at, day, zone: Intl.DateTimeFormat().resolvedOptions().timeZone, put, remove }
  const line = '- ' + JSON.stringify(event) + '\n'
  const volumes = manifest.volumes.slice()
  const base = folder(noteRoot) + '变更/' + day.slice(0, 7) + '-'
  let path = folder(noteRoot) + volumes.at(-1)?.file
  let content = parts.get(path)
  if (!path.startsWith(base) || Buffer.byteLength(content + line) > LIMIT) {
    path = base + String(volumes.length + 1).padStart(3, '0') + '.md'
    content = header
    volumes.push(null)
  }
  content += line
  ensure(Buffer.byteLength(content) <= LIMIT)
  volumes[volumes.length-1] = { file: path.slice(folder(noteRoot).length), hash: digest(content) }
  const updated = { ...manifest, lastSeq: event.seq, updatedAt: at, head: hash(event), volumes }
  const updatedParts = new Map([...parts, [path, content], [manifestPath(noteRoot), encode('清单', updated)]])
  const map = new Map(journal.map)
  for (const key of remove) map.delete(key)
  for (const [key, value] of put) map.set(key, value)
  const operations = new Map(journal.operations)
  operations.set(op.id, event)
  return { ...journal, map, operations, parts: updatedParts, manifest: updated, history: [...journal.history, updated.head] }
}
