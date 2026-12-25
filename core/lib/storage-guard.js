// 迁移前先核对目录，不使用带命中数和层级上限的全文搜索。
import { join } from 'node:path'
import { withInstanceLock } from './instance-lock.js'
import { loadState } from './state.js'
import { readNoteIdentity, readVaultText, resolveVaultPath, runVaultTask } from './obsidian.js'
import { safeReaddir } from './vault-path.js'
import { normalizeNoteRoot } from './paths.js'
import { matchesNote } from './note-versions.js'
import { videoIdentity } from './source.js'
import { NOTE_FORMAT_V5, parseNoteMarkdown } from './note-check.js'

export const ARCHIVE_DIR = '资料/学习记录'
export const storageReasons = {
  'storage-conflict': '文件与原登记不符或版本过新，请在设置中查看数据与恢复',
  'storage-checking': '正在核对笔记库',
  'storage-unavailable': '暂时无法完整核对笔记库，请检查目录和访问权限',
  'storage-unregistered': '发现旧笔记，但没有匹配的本机登记。请在设置中查看数据与恢复',
  'storage-symlink': '笔记根目录内存在符号链接，无法完整核对资料',
  'storage-archive': '当前设备暂停写入学习档案。请在设置中查看数据与恢复',
}

export function registeredNotes(state) {
  return Object.entries(state.subjects || {}).flatMap(([subject, group]) =>
    (group.videos || []).map(row => ({ ...row, subject })))
}

// 主动删除和缺失核对需要同时看活跃与已移出登记。日常历史视图仍只返回 active rows。
export function registeredNotesIncludingRemoved(state) {
  const rows = registeredNotes(state)
  const paths = new Set(rows.map(row => row.notePath).filter(Boolean))
  for (const [notePath, row] of Object.entries(state.removed || {})) {
    if (!row || paths.has(notePath)) continue
    rows.push({ ...row, notePath, removed: true })
  }
  return rows
}

export async function inventory({ vaultPath, noteRoot }) {
  const root = normalizeNoteRoot(noteRoot)
  const files = []
  const dirs = [root]
  let archive = false
  let complete = true
  while (dirs.length) {
    const relPath = dirs.pop()
    let entries
    try {
      entries = await runVaultTask(() => safeReaddir({ vaultPath, relPath, noLinks: true }))
    } catch (error) {
      if (relPath === root && error.code === 'ENOENT') break
      throw error
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === '_备份') continue
      const path = relPath + '/' + entry.name
      if (path === root + '/' + ARCHIVE_DIR) archive = true
      if (entry.isSymbolicLink()) complete = false
      else if (entry.isDirectory()) dirs.push(path)
      else if (entry.isFile() && /\.md$/i.test(path)) files.push(path)
    }
  }
  return { root, files: files.sort(), archive, complete }
}

export function storageReason(state, scan) {
  if (scan.archive || state.libraryId) return 'storage-archive'
  if (!scan.complete) return 'storage-symlink'
  if (!scan.files.length) return ''
  const paths = new Set(scan.files)
  const registered = registeredNotes(state).filter(row => row.notePath)
  const known = new Set(registered.map(row => row.notePath))
  if (scan.files.some(path => path.startsWith(scan.root + '/笔记/') && !known.has(path)))
    return 'storage-unregistered'
  if (registered.some(row => paths.has(row.notePath))) return ''
  // 仅剩字幕时保留已有登记的原文修复入口，归属仍由字幕适配器逐篇核对。
  if (registered.length && scan.files.every(path => path.startsWith(scan.root + '/资料/字幕/'))) return ''
  return 'storage-unregistered'
}

// 未完成的收录只能凭原文身份恢复，单有一条任务不能解除陌生库的保护。
async function matchesPending(config, scan, state) {
  const pending = new Set(Object.values(state.pendingVideos || {}).map(videoIdentity).filter(Boolean))
  if (!pending.size) return false
  const matches = new Set()
  const registered = new Set(registeredNotes(state).map(row => row.notePath))
  for (const relPath of scan.files) {
    if (registered.has(relPath)) continue
    const parts = relPath.slice(scan.root.length + 1).split('/')
    if (parts.length < 2 || ['资料', '字幕'].includes(parts[0])) continue
    const meta = await readNoteIdentity({ vaultPath: config.vaultPath, relPath })
    const id = videoIdentity(meta)
    if (!pending.has(id)) continue
    if (matches.has(id)) return false
    matches.add(id)
  }
  // 只放行能逐一匹配的事务。补记后再次检查，其他未登记文件仍保持只读。
  return matches.size === pending.size
}

export async function checkStorage(config, state) {
  try {
    const scan = await inventory(config)
    const reason = storageReason(state, scan)
    if (reason && !(reason === 'storage-unregistered' && await matchesPending(config, scan, state))) return reason
    const paths = new Set(scan.files)
    const seen = new Set()
    for (const row of registeredNotes(state)) {
      const relPath = row.notePath
      if (!relPath) continue
      if (seen.has(relPath)) return 'storage-conflict'
      seen.add(relPath)
      if (!paths.has(relPath)) continue
      const file = await readVaultText({ vaultPath: config.vaultPath, relPath, strictUtf8: true })
      if (!file.ok) return 'storage-unavailable'
      const parsed = parseNoteMarkdown(file.text)
      // 早期无类型的原稿仍可补全。已声明的视频必须与登记身份一致。
      if (parsed.format > NOTE_FORMAT_V5 || (parsed.type && !matchesNote(file.text, row, { strict: true })))
        return 'storage-conflict'
    }
    return ''
  } catch (error) {
    // 独立引擎允许首次创建目录。服务端另有系统权限探针。
    if (error.code === 'vault-path-missing' && !state.libraryId && !registeredNotes(state).length) return ''
    return 'storage-unavailable'
  }
}

// 维护脚本和服务共用一把锁，必须取得锁后再检查状态和实际目录。
export function withStorageLock(config, task) {
  return withInstanceLock(config.stateDir, async () => {
    const state = loadState(join(config.stateDir, 'state.json'), { strict: true })
    const reason = await checkStorage({ vaultPath: resolveVaultPath(config), noteRoot: config.noteRoot }, state)
    if (reason) throw new Error(storageReasons[reason])
    if (state.pendingEdit || Object.keys(state.pendingVideos).length || Object.keys(state.pendingReviews).length)
      throw new Error('尚有未完成的写入，请先在拾影中完成恢复')
    return task()
  })
}
