// 本机事务只记录拟写入的学习档案。备份与可移植档案隔离，不经过模型或搜索。
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { atomicWrite, loadState } from './state.js'
import { ARCHIVE_DIR, inventory, registeredNotes } from './storage-guard.js'
import { safeLstat } from './vault-path.js'
import { readFiles } from './storage-preview.js'
import { readVaultText, writeVaultText, runVaultTask } from './obsidian.js'
import { digest, noteKey, versionStore } from './note-versions.js'
import { folder, manifestPath, readJournal } from './learning-journal.js'

function requireMatch(ok) {
  if (!ok) throw new Error('清单或写入位置已变化，已暂停写入')
}

async function optional(path) {
  try { return await readFile(path, 'utf8') }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  return null
}

export function storageIO(config) {
  const { stateDir, vaultPath, noteRoot } = config
  const fault = typeof config.fault === 'function' ? config.fault : null
  const devicePath = join(stateDir, 'storage-device.json')
  const pendingPath = join(stateDir, 'storage-pending.json')
  const editPath = join(stateDir, 'storage-edit.json')
  const edit = async () => JSON.parse(await optional(editPath))
  const path = manifestPath(noteRoot)
  const binding = async () => JSON.parse(await optional(devicePath))
  const pending = async () => JSON.parse(await optional(pendingPath))
  const writeLocal = (file, value) => atomicWrite(file, JSON.stringify(value), { mode: 0o600 })
  const beginEdit = (journal, action, op) => writeLocal(editPath, {
    action, op, proof: digest(journal.parts.get(path)),
  })
  const endEdit = () => writeLocal(editPath, null)
  function finish() {
    endEdit()
    writeLocal(pendingPath, null)
  }
  async function text(relPath) {
    const result = await readVaultText({ vaultPath, relPath, strictUtf8: true })
    requireMatch(result.ok || result.code === 'not-found')
    return result.ok ? result.text : null
  }
  async function scan() {
    const listing = await inventory(config)
    requireMatch(listing.complete)
    return { ...await readFiles(listing, vaultPath), archive: listing.archive, noteRoot }
  }

  async function localFiles() {
    const files = new Map()
    for (const name of ['state.json', 'state.json.backup.latest', 'state.json.backup.previous', 'storage-device.json']) {
      const value = await optional(join(stateDir, name))
      if (value !== null) files.set('state/' + name, value)
    }
    const state = loadState(join(stateDir, 'state.json'), { strict: true })
    const versions = versionStore(config, vaultPath)
    for (const row of registeredNotes(state)) {
      for (const item of await versions.list(row)) {
        requireMatch(!item.invalid)
        const name = join('versions', digest(vaultPath), noteKey(row), item.id + '.json')
        files.set(name, await readFile(join(stateDir, '..', 'backups', name), 'utf8'))
      }
    }
    return files
  }

  async function snapshot() {
    const data = await scan()
    const local = await localFiles()
    const files = new Map([...local])
    for (const [key, value] of [...data.documents, ...data.parts]) files.set('vault/' + key, value)
    const hashes = [...files].map(([key, value]) => [key, digest(value)])
    return { data, files, hashes, fingerprint: digest(JSON.stringify(hashes)) }
  }
  async function backup({ files, hashes, fingerprint }) {
    const dir = join(stateDir, '..', 'backups', 'storage-' + Date.now() + '-' + randomUUID())
    const needed = [...files.values()].reduce((n, text) => n + Buffer.byteLength(text) + 4096, 0) + 1048576
    const local = await statfs(stateDir)
    const vault = await runVaultTask(() => statfs(vaultPath))
    if (local.bavail * local.bsize < needed * 2 || vault.bavail * vault.bsize < needed)
      throw new Error('可用空间不足，请为备份和学习档案留出空间')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    // 用序号而非原文件名作目标，路径只写进校验表。
    let index = 0
    for (const [key, sha] of [...hashes, ['manifest.json', fingerprint]]) {
      const last = key === 'manifest.json'
      const file = join(dir, last ? key : String(++index) + '.txt')
      await writeFile(file, last ? JSON.stringify(hashes) : files.get(key), { flag: 'wx', mode: 0o600 })
      requireMatch(digest(await readFile(file)) === sha)
    }
    return dir
  }

  async function verifyLegacy() {
    // 旧库等待对照期间可能同步进另一台设备的档案。目录刚出现、清单尚未到齐时也应停写。
    requireMatch(!await binding())
    try {
      await runVaultTask(() => safeLstat({ vaultPath, relPath: noteRoot + '/' + ARCHIVE_DIR }))
    } catch (error) {
      if (error.code === 'ENOENT') return
      throw error
    }
    throw new Error('检测到新的学习档案，请重新核对写入权限')
  }

  async function verify(journal) {
    requireMatch(await text(path) === journal.parts.get(path))
    const device = await binding()
    requireMatch(device?.proof === digest(journal.parts.get(path)) && device.writerId === journal.manifest.writerId)
    // 只遍历学习档案，避免逐次评分重新打开所有笔记和字幕。
    const listing = await inventory({ vaultPath, noteRoot: folder(noteRoot) })
    requireMatch(listing.complete && listing.files.length === journal.parts.size)
    for (const file of listing.files)
      requireMatch(journal.parts.has(file) && await text(file) === journal.parts.get(file))
  }

  // 中断后只允许从精确旧值续写，或确认已经落盘的新值。清单始终最后写。
  async function resume(tx, data, candidate) {
    const { writes, before, release } = tx
    requireMatch(tx.root === noteRoot && tx.vault === digest(vaultPath) && writes.at(-1)[0] === path)
    const current = data.parts.get(path) ?? null
    const target = writes.at(-1)[2]
    requireMatch(current === before || current === target)
    const next = new Map(data.parts)
    for (const [file, expected, content] of writes) {
      const relative = file.slice(folder(noteRoot).length)
      requireMatch(file.startsWith(folder(noteRoot)) && /^(?:清单|使用说明|初始记录\/\d{3,}|变更\/\d{4}-\d{2}-\d{3,})\.md$/.test(relative))
      const existing = data.parts.get(file) ?? null
      requireMatch(existing === content || (current === before && existing === expected))
      next.set(file, content)
    }
    const journal = candidate || readJournal({ ...data, parts: next })
    requireMatch(isDeepStrictEqual(journal.parts, next))
    const { manifest } = journal
    const original = await binding()
    requireMatch(isDeepStrictEqual(original, tx.device) || original?.proof === digest(target))
    // 先写完所有数据卷并逐卷读回；此刻旧清单仍必须原样，设备身份也必须是事务开始时的。
    for (const [index, [relPath, expectedText, content]] of writes.slice(0, -1).entries()) {
      const existing = await text(relPath)
      if (existing === content) continue
      requireMatch(existing === expectedText && await text(path) === before)
      await writeVaultText({ vaultPath, relPath, content, expectedText })
      requireMatch(await text(relPath) === content)
      if (fault) await fault('after-volume', relPath, index + 1)
    }
    if (await text(path) !== target) {
      requireMatch(await text(path) === before)
      for (const [file, content] of journal.parts) if (file !== path) requireMatch(await text(file) === content)
      requireMatch(await text(path) === before && isDeepStrictEqual(await binding(), tx.device))
      const [relPath, expectedText, content] = writes.at(-1)
      requireMatch(relPath === path && expectedText === before && await text(relPath) === expectedText)
      await writeVaultText({ vaultPath, relPath, content, expectedText })
      requireMatch(await text(path) === target)
      if (fault) await fault('after-manifest')
    }
    // 清单切换后再次核对提交结果与设备身份，然后才写本机 device 证明。
    for (const [file, content] of journal.parts) requireMatch(await text(file) === content)
    const after = await binding()
    requireMatch(isDeepStrictEqual(after, tx.device) || after?.proof === digest(target))
    writeLocal(devicePath, { libraryId: manifest.libraryId, generation: manifest.generation,
      lastSeq: manifest.lastSeq, head: manifest.head, writerId: release ? '' : manifest.writerId, proof: digest(target) })
    if (fault) await fault('after-device')
    return journal
  }

  async function commit(data, next, release = false, candidate) {
    const writes = []
    for (const [file, content] of next) {
      if (file !== path && content !== data.parts.get(file)) writes.push([file, data.parts.get(file) ?? null, content])
    }
    const before = data.parts.get(path) ?? null
    writes.push([path, before, next.get(path)])
    const tx = { root: noteRoot, vault: digest(vaultPath), before, writes, release, device: await binding() }
    requireMatch(!await pending() && await text(path) === before)
    candidate ||= readJournal({ ...data, parts: next })
    requireMatch(isDeepStrictEqual(candidate.parts, next))
    writeLocal(pendingPath, tx)
    if (fault) await fault('after-pending')
    return resume(tx, data, candidate)
  }
  return { scan, snapshot, backup, verify, verifyLegacy, binding, pending, resume, commit, finish, path, edit, beginEdit, endEdit }
}
