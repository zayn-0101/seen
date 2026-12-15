// 一个实例只负责一个库。所有变更和写入权切换共享串行队列。
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { join } from 'node:path'
import { loadState } from './state.js'
import { noteKey, digest } from './note-versions.js'
import { registeredNotes } from './storage-guard.js'
import { previewStorage } from './storage-preview.js'
import { storageIO } from './storage-io.js'
import { encode, isArchiveRecordTooLarge } from './learning-archive.js'
import { advance, append, initialize, operation, readJournal, requestMatches, transfer } from './learning-journal.js'

const STORAGE_CONTEXT = Symbol.for('seen.storageContext')

// 前台采样是纯运行态信息：不参与换机档案，也不参与启用前的业务状态一致性比较。
function businessState(value) {
  const { lastForeground, ...rest } = value
  return rest
}

export function storageSession({ config, state, persistState, protect, busy, disabled, recoverEdits, rebuildDerivedPages, rebuildKnowledgePages, logger }) {
  const io = storageIO(config)
  let mode = 'legacy', journal, offer
  let queue = Promise.resolve()
  // 批次意图只在本地，这里给 note-edits 提供当前档案的只读身份快照。
  try {
    Object.defineProperty(state, STORAGE_CONTEXT, {
      configurable: true,
      enumerable: false,
      value: () => ({ libraryId: journal?.libraryId ?? state.libraryId ?? null,
        generation: journal?.manifest?.generation ?? null, baseHead: journal?.manifest?.head ?? null }),
    })
  } catch {}
  const logs = []
  function recordError(scope, error) {
    const item = { at: Date.now(), scope, name: error?.name || 'Error', code: error?.code || 'unknown',
      message: String(error?.message || error).slice(0, 400) }
    logs.push(item)
    if (logs.length > 100) logs.shift()
    if (typeof logger === 'function') logger(item)
    else if (logger && typeof logger.log === 'function') logger.log(item)
    return item
  }
  function serial(fn) {
    const result = queue.then(fn)
    queue = result.catch(() => {})
    return result
  }
  function status() {
    const m = journal?.manifest
    return { mode, lastSeq: m?.lastSeq, generation: m?.generation, updatedAt: m?.updatedAt,
      code: m?.head.slice(0, 10), released: m?.writerId === '', lastError: logs.at(-1) || null }
  }
  function block() {
    mode = 'blocked'
    offer = null
    protect('storage-archive')
  }
  function adopt(current, writable) {
    const source = current.state
    const localSubjects = state.pendingBatch ? state.subjects : null
    const local = new Map(registeredNotes(state).map(row => [noteKey(row), row]))
    const subjects = structuredClone(source.subjects)
    for (const group of Object.values(subjects))
      group.videos = group.videos.map(row => ({ ...local.get(noteKey(row)), ...row }))
    // title: 忽略只属于本机状态，不进入可移植档案；其他设备的档案不会覆盖它们。
    const seen = Object.fromEntries(Object.entries(state.seen).filter(([key, item]) =>
      key.startsWith('title:') || (!item?.notePath && !item?.ignored)))
    Object.assign(state, { subjects, seen: { ...seen, ...source.seen }, learning: source.learning,
      subjectAliases: source.subjectAliases, subjectMerge: source.subjectMerge, removed: source.removed,
      libraryId: current.libraryId })
    // 批次尚未并入档案记录之前，state.json 里的局部进度比档案快照新。
    if (localSubjects) state.subjects = localSubjects
    journal = current
    mode = writable ? 'writer' : 'reader'
  }
  async function open(archive) {
    const tx = await io.pending()
    const device = await io.binding()
    const edit = await io.edit()
    if (!edit && !tx && !device && !state.libraryId && !archive) return false
    try {
      protect('storage-checking')
      const data = await io.scan()
      let current = tx ? await io.resume(tx, data) : readJournal(data, Boolean(edit))
      const { manifest } = current
      const owner = tx ? await io.binding() : device
      if ((state.libraryId && state.libraryId !== current.libraryId) ||
          (!state.libraryId && registeredNotes(state).length && !tx) ||
          (owner && (owner.libraryId !== current.libraryId || owner.generation > manifest.generation ||
            owner.lastSeq > manifest.lastSeq || current.history[owner.lastSeq] !== owner.head || (owner.generation === manifest.generation &&
              owner.proof !== digest(current.parts.get(io.path)))))) throw new Error('库编号或进度不匹配')
      const writable = Boolean(manifest.writerId && owner?.writerId === manifest.writerId)
      if (edit && !tx) {
        if (!writable || edit.proof !== owner.proof || state.libraryId !== current.libraryId)
          throw new Error('未完成的整理与设备记录不匹配')
        await io.verify(current)
        await recoverEdits()
        if (state.pendingEdit || Object.keys(state.pendingVideos).length || Object.keys(state.pendingReviews).length ||
            (state.pendingBatch && !state.pendingBatch.completed))
          throw new Error('仍有未完成的原文写入')
        journal = current
        await save(edit.action, {}, edit.op)
        current = journal
        io.endEdit()
      }
      adopt(current, writable)
      if (!edit && writable && state.pendingBatch && !state.pendingBatch.completed) {
        await recoverEdits()
        if (state.pendingBatch && !state.pendingBatch.completed) throw new Error('仍有未完成的批量编辑')
      }
      if (writable || tx) {
        persistState()
        if (tx) io.finish()
      }
      const rebuild = rebuildDerivedPages || rebuildKnowledgePages
      if (writable && typeof rebuild === 'function') {
        const result = await rebuild(current)
        if (result !== undefined && result?.ok !== true) {
          const error = new Error(result?.message || result?.readOnlyMessage || '启动重建失败')
          error.name = 'StorageRebuildError'
          error.code = result?.code || 'storage-rebuild-failed'
          throw error
        }
      }
      protect(writable ? '' : 'storage-archive')
    } catch (error) {
      recordError('storage.open', error)
      block()
    }
    return true
  }

  function checkAction(action) {
    if (busy()) throw new Error('请暂停自动收录，并等待正在处理的任务完成')
    if (disabled() || ({ enable: 'legacy', takeover: 'reader', handoff: 'writer' })[action] !== mode)
      throw new Error('当前设备不能执行此操作，请先核对档案和写入权限')
  }

  function prepare(action) {
    return serial(async () => {
      checkAction(action)
      offer = null
      const before = await io.snapshot()
      const report = await previewStorage(config)
      if (!report.rehearsal.ok || (action === 'enable') !== (report.mode === 'legacy') ||
          before.fingerprint !== (await io.snapshot()).fingerprint || await io.pending())
        throw new Error('资料未通过恢复预演或检查期间发生变化，请重新检查')
      if (action === 'enable') {
        const local = loadState(join(config.stateDir, 'state.json'), { strict: true })
        if (!isDeepStrictEqual(businessState(local), businessState(JSON.parse(JSON.stringify(state))))) throw new Error('本机状态有变动，请重新检查')
      } else if (journal.parts.get(io.path) !== before.data.parts.get(io.path)) throw new Error('清单已改变，请重新启动')
      checkAction(action)
      const token = randomUUID()
      offer = { token, action, fingerprint: before.fingerprint, expires: Date.now() + 300000 }
      return { token, action, notes: report.counts.notes, files: before.files.size, ...status() }
    })
  }

  function confirm(token) {
    return serial(async () => {
      if (!offer || token !== offer.token || Date.now() > offer.expires) throw new Error('预览无效或过期，请重新检查')
      const { action, fingerprint } = offer
      offer = null
      checkAction(action)
      const before = await io.snapshot()
      if (before.fingerprint !== fingerprint) throw new Error('资料已变化，请重新预览')
      const release = action === 'handoff'
      const { data } = before
      const next = action === 'enable' ? initialize({ ...data, state }) :
        new Map([...data.parts, [io.path, encode('清单', transfer(journal.manifest, release))]])
      readJournal({ ...data, parts: next })
      const backup = await io.backup(before)
      if (fingerprint !== (await io.snapshot()).fingerprint) throw new Error('备份期间资料已变化，请重新预览')
      checkAction(action)
      protect('storage-checking')
      try {
        const current = await io.commit(data, next, release)
        adopt(current, !release)
        persistState()
        io.finish()
        protect(release ? 'storage-archive' : '')
        return { ...status(), backup }
      } catch (error) {
        recordError('storage.confirm', error)
        if (isArchiveRecordTooLarge(error)) { protect(''); throw error }
        block()
        throw error
      }
    })
  }

  // 评分和重温使用草稿。清单提交前，读取接口始终只看已确认的记录。
  async function save(action, args, op, draft) {
    const updated = draft ? { ...state, ...draft } : state
    const fast = ['grade', 'feedback'].includes(action)
      ? advance(journal, state.learning || {}, updated.learning, action, args, op) : null
    if (fast === undefined) return
    if (fast) {
      journal = await io.commit({ parts: journal.parts }, fast.parts, false, fast)
    } else {
      const data = await io.scan()
      if (!isDeepStrictEqual(data.parts, journal.parts)) throw new Error('学习档案已变化，已暂停写入')
      const next = append(journal, updated, data.documents, action, op)
      if (!next) return
      journal = await io.commit(data, next)
    }
    if (draft) Object.assign(state, draft)
    persistState()
    io.finish()
  }
  function run(action, args, task, draftField) {
    if (mode === 'legacy') return task()
    if (mode !== 'writer') return taskReadOnly()
    return serial(async () => {
      if (mode !== 'writer' || disabled()) return taskReadOnly()
      try { await io.verify(journal) }
      catch (error) { recordError('storage.verify', error); block(); throw error }
      const op = operation(action, args)
      const existing = journal.operations.get(op.id)
      if (existing) {
        if (!requestMatches(existing, op)) throw new Error('操作编号已使用，请刷新后重试')
        if (action === 'grade') return existing.put.find(([key]) => key === 'card:' + args.cardId)?.[1].progress
        return { ok: true, repeated: true }
      }
      const draft = draftField ? {} : null
      if (!draft) io.beginEdit(journal, action, op)
      let result
      try {
        result = await task(draft)
      } catch (error) {
        if (!draft) {
          if (state.pendingEdit || Object.keys(state.pendingVideos).length || Object.keys(state.pendingReviews).length ||
              (state.pendingBatch && !state.pendingBatch.completed)) block()
          else io.endEdit()
        }
        throw error
      }
      try {
        await save(action, args, op, draft)
        if (!draft) io.endEdit()
      } catch (error) {
        recordError('storage.save', error)
        if (isArchiveRecordTooLarge(error)) {
          if (!draft) { try { io.endEdit() } catch {} }
          throw error
        }
        block()
        throw error
      }
      return result
    })
  }
  function taskReadOnly() {
    return Promise.reject(new Error('当前不可写，请核对设备和清单'))
  }
  return { open: archive => serial(() => open(archive)), run, logs: () => logs.slice(), api: { status, prepare, confirm, logs: () => logs.slice() } }
}
