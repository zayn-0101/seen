// 一个实例只负责一个库。所有变更和写入权切换共享串行队列。
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { basename, join } from 'node:path'
import { loadState } from './state.js'
import { noteKey, digest } from './note-versions.js'
import { registeredNotes } from './storage-guard.js'
import { previewStorage } from './storage-preview.js'
import { storageIO } from './storage-io.js'
import { encode, isArchiveRecordTooLarge } from './learning-archive.js'
import { advance, append, buildReconcileArchiveState, initialize, inspectArchiveMissingNotes, operation, readJournal, requestMatches, transfer } from './learning-journal.js'
import { deleteVaultFile, readVaultText } from './obsidian.js'
import { transcriptNoteOwner } from './transcript-note.js'
import { backupDeletedBundle, purgeNoteFromState } from './study.js'

const STORAGE_CONTEXT = Symbol.for('seen.storageContext')

// 前台采样是纯运行态信息：不参与换机档案，也不参与启用前的业务状态一致性比较。
function businessState(value) {
  const { lastForeground, ...rest } = value
  return rest
}

export function storageSession({ config, state, persistState, protect, busy, disabled, recoverEdits, rebuildDerivedPages, rebuildKnowledgePages, logger }) {
  const io = storageIO(config)
  let mode = 'legacy', journal, offer
  let missingSummary = { count: 0, cleanableCount: 0, hasUnregisteredNotes: false }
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
      code: m?.head.slice(0, 10), released: m?.writerId === '', lastError: logs.at(-1) || null,
      missingNotesCount: missingSummary.count, cleanableMissingCount: missingSummary.cleanableCount,
      hasUnregisteredNotes: missingSummary.hasUnregisteredNotes }
  }
  function block(missing = null) {
    mode = 'blocked'
    offer = null
    if (missing) {
      missingSummary = {
        count: missing.missing?.length || 0,
        cleanableCount: (missing.missing || []).filter(m => m.canClean).length,
        hasUnregisteredNotes: Boolean(missing.hasUnregisteredNotes),
      }
    }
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
      missingSummary = { count: 0, cleanableCount: 0, hasUnregisteredNotes: false }
      protect(writable ? '' : 'storage-archive')
    } catch (error) {
      recordError('storage.open', error)
      let missing = null
      try {
        const data = await io.scan()
        const inspected = inspectArchiveMissingNotes(data)
        if (inspected.ok && inspected.missing.length) missing = inspected
      } catch {}
      block(missing)
    }
    return true
  }

  async function inspectMissingNotes() {
    if (busy()) {
      return { mode, canReconcile: false, reason: 'busy', message: '有正在进行的任务，请等待完成后核对', missing: [] }
    }
    const data = await io.scan()
    if (mode === 'legacy' && !data.archive && !state.libraryId) {
      const rows = registeredNotes(state)
      const sessions = state.learning?.sessions || []
      const missing = []
      for (const row of rows) {
        if (data.documents.has(row.notePath)) continue
        const cardIds = new Set(Object.entries(state.learning?.cards || {}).filter(([, info]) => info?.notePath === row.notePath).map(([id]) => id))
        const sessionCount = sessions.filter(s => s.notePath === row.notePath || cardIds.has(s.cardId)).length
        missing.push({
          notePath: row.notePath,
          title: row.title || (row.notePath.split('/').pop() || row.notePath).replace(/\.md$/i, ''),
          subject: row.subject || '',
          createdAt: row.createdAt || 0,
          removed: Boolean(state.removed?.[row.notePath]),
          transcriptPath: row.transcriptPath || '',
          transcriptExists: Boolean(row.transcriptPath && data.documents.has(row.transcriptPath)),
          sessionCount,
          canClean: sessionCount === 0,
        })
      }
      const registeredPaths = new Set(rows.map(r => r.notePath))
      const unregisteredNotes = [...data.documents.keys()].filter(p => p.startsWith(config.noteRoot + '/笔记/') && !registeredPaths.has(p))
      missingSummary = { count: missing.length, cleanableCount: missing.filter(m => m.canClean).length, hasUnregisteredNotes: unregisteredNotes.length > 0 }
      return {
        mode: 'legacy',
        canReconcile: missing.some(m => m.canClean),
        reason: missing.length ? 'missing-notes' : 'none',
        hasUnregisteredNotes: unregisteredNotes.length > 0,
        unregisteredNotesCount: unregisteredNotes.length,
        missing,
      }
    }
    const inspected = inspectArchiveMissingNotes(data)
    if (!inspected.ok) {
      return { mode, canReconcile: false, reason: inspected.reason, message: inspected.message, hasUnregisteredNotes: false, missing: [] }
    }
    const owner = await io.binding()
    const isWriter = Boolean(inspected.replay.manifest.writerId && owner?.writerId === inspected.replay.manifest.writerId)
    const hasPending = Boolean(await io.pending())
    missingSummary = {
      count: inspected.missing.length,
      cleanableCount: inspected.missing.filter(m => m.canClean).length,
      hasUnregisteredNotes: inspected.hasUnregisteredNotes,
    }
    return {
      mode,
      canReconcile: Boolean(inspected.canReconcile && isWriter && !hasPending),
      reason: !isWriter ? 'not-writer' : hasPending ? 'pending-transaction' : inspected.reason,
      hasUnregisteredNotes: inspected.hasUnregisteredNotes,
      unregisteredNotesCount: inspected.unregisteredNotesCount,
      missing: inspected.missing,
    }
  }

  function reconcileDeleted(notePaths) {
    return serial(async () => {
      if (busy()) throw new Error('请先暂停自动收录并等待正在处理的任务完成')
      if (disabled()) throw new Error('当前实例不可写，请检查权限和实例锁')
      const list = [...new Set((Array.isArray(notePaths) ? notePaths : []).map(p => String(p || '').trim()).filter(Boolean))]
      if (!list.length) throw new Error('请先选择要确认清理的笔记')
      const data = await io.scan()
      if (mode === 'legacy' && !data.archive && !state.libraryId) {
        const allRows = registeredNotes(state)
        const targets = list.map(p => {
          const row = allRows.find(r => r.notePath === p)
          if (!row) throw new Error('未找到登记笔记：' + p)
          if (data.documents.has(p)) throw new Error('笔记文件仍在磁盘上，未执行清理：' + p)
          const cardIds = new Set(Object.entries(state.learning?.cards || {}).filter(([, info]) => info?.notePath === p).map(([id]) => id))
          const sessionCount = (state.learning?.sessions || []).filter(s => s.notePath === p || cardIds.has(s.cardId)).length
          if (sessionCount > 0) throw new Error('笔记已有复习答题历史，不允许清除登记：' + p)
          return { row, cardIds }
        })
        const backups = []
        for (const { row, cardIds } of targets) {
          let tPath = '', tText = null
          if (row.transcriptPath) {
            const tRead = await readVaultText({ vaultPath: config.vaultPath, relPath: row.transcriptPath, strictUtf8: true })
            if (tRead.ok && transcriptNoteOwner(tRead.text) === row.notePath) {
              tPath = row.transcriptPath
              tText = tRead.text
            }
          }
          const dir = await backupDeletedBundle(config.stateDir, { row, noteText: null, transcriptPath: tPath, transcriptText: tText, reason: 'external-delete-reconcile' })
          backups.push(basename(dir))
          if (tPath) await deleteVaultFile({ vaultPath: config.vaultPath, relPath: tPath, expectedText: tText })
          purgeNoteFromState(state, row, { cardIds, markIgnored: true })
        }
        persistState()
        const rebuild = rebuildDerivedPages || rebuildKnowledgePages
        if (typeof rebuild === 'function') await rebuild()
        missingSummary = { count: 0, cleanableCount: 0, hasUnregisteredNotes: false }
        return { ok: true, cleaned: list, backups, mode: 'legacy', ...status() }
      }
      if (await io.pending()) throw new Error('存在未完成的档案事务，请先重启恢复')
      const inspected = inspectArchiveMissingNotes(data)
      if (!inspected.ok || !inspected.presentValid) throw new Error('学习档案或在场笔记存在其他冲突，已停止自动清理')
      if (inspected.hasUnregisteredNotes) throw new Error('笔记目录存在未登记的新文件（可能是外部重命名而非删除），请先核对文件后再操作')
      const owner = await io.binding()
      const { manifest } = inspected.replay
      if (!manifest.writerId || owner?.writerId !== manifest.writerId) throw new Error('当前设备不是档案写入者，不能执行清理')
      const missingByPath = new Map(inspected.missing.map(m => [m.notePath, m]))
      for (const p of list) {
        const item = missingByPath.get(p)
        if (!item) throw new Error('该笔记不在缺失列表中：' + p)
        if (!item.canClean) throw new Error('该笔记已有复习答题历史，学习档案 v2 不允许清除：' + p)
      }
      if (inspected.missing.length !== list.length) {
        throw new Error('请一次性确认清理全部可清理的缺失笔记，或先把其余笔记放回 Obsidian 后重试')
      }
      const deletedTranscriptPaths = []
      const backups = []
      for (const p of list) {
        const item = missingByPath.get(p)
        let tPath = '', tText = null
        if (item.transcriptPath && data.documents.has(item.transcriptPath)) {
          const text = data.documents.get(item.transcriptPath)
          if (transcriptNoteOwner(text) === p) {
            tPath = item.transcriptPath
            tText = text
          }
        }
        const entry = inspected.entries.find(e => e.type === 'note' && e.fields.notePath === p)
        const dir = await backupDeletedBundle(config.stateDir, {
          row: entry?.fields || { notePath: p },
          noteText: null,
          transcriptPath: tPath,
          transcriptText: tText,
          reason: 'external-delete-reconcile',
        })
        backups.push(basename(dir))
        if (tPath) {
          await deleteVaultFile({ vaultPath: config.vaultPath, relPath: tPath, expectedText: tText })
          deletedTranscriptPaths.push(tPath)
        }
      }
      const afterTranscripts = await io.scan()
      const reconciled = buildReconcileArchiveState({
        replay: inspected.replay,
        entries: inspected.entries,
        documents: afterTranscripts.documents,
        noteRoot: config.noteRoot,
        selectedPaths: list,
        deletedTranscriptPaths,
      })
      protect('storage-checking')
      try {
        adopt({ ...reconciled.baseJournal, state: reconciled.state, libraryId: reconciled.libraryId }, true)
        const rebuild = rebuildDerivedPages || rebuildKnowledgePages
        if (typeof rebuild === 'function') {
          const res = await rebuild()
          if (res !== undefined && res?.ok !== true) throw new Error(res?.message || '清理后重建索引失败')
        }
        const data2 = await io.scan()
        if (!isDeepStrictEqual(data2.parts, inspected.replay.parts)) throw new Error('清理期间学习档案发生变化，已暂停提交')
        const op = operation('reconcile-deleted', { notePaths: list })
        const next = append(reconciled.baseJournal, state, data2.documents, 'reconcile-deleted', op)
        if (!next) throw new Error('未能生成有效的档案清理记录')
        const committed = await io.commit(data2, next)
        adopt(committed, true)
        persistState()
        io.finish()
        missingSummary = { count: 0, cleanableCount: 0, hasUnregisteredNotes: false }
        protect('')
        return { ok: true, cleaned: list, backups, transcriptDeletedCount: deletedTranscriptPaths.length, ...status() }
      } catch (error) {
        recordError('storage.reconcileDeleted', error)
        block(inspected)
        throw error
      }
    })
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
        let missing = null
        try {
          const data = await io.scan()
          const inspected = inspectArchiveMissingNotes(data)
          if (inspected.ok && inspected.missing.length) missing = inspected
        } catch {}
        block(missing)
        throw error
      }
      return result
    })
  }
  function taskReadOnly() {
    return Promise.reject(new Error('当前不可写，请核对设备和清单'))
  }
  return { open: archive => serial(() => open(archive)), run, logs: () => logs.slice(), api: { status, prepare, confirm, missingNotes: inspectMissingNotes, reconcileDeleted, logs: () => logs.slice() } }
}
