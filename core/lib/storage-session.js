// 一个实例只负责一个库。所有变更和写入权切换共享串行队列。
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { basename, join } from 'node:path'
import { loadState } from './state.js'
import { noteKey, digest, matchesNote, readCards } from './note-versions.js'
import { registeredNotes, registeredNotesIncludingRemoved } from './storage-guard.js'
import { previewStorage } from './storage-preview.js'
import { canPurgeCardProgress } from './learning.js'
import { storageIO } from './storage-io.js'
import { encode, isArchiveRecordTooLarge } from './learning-archive.js'
import { advance, append, buildReconcileArchiveState, initialize, inspectArchiveMissingNotes, operation, readJournal, requestMatches, transfer } from './learning-journal.js'
import { deleteVaultFile, readVaultText } from './obsidian.js'
import { backupDeletedBundle, purgeNoteFromState } from './study.js'
import { candidateSummary, isVideoNoteDocument, locateNoteCandidates, transcriptMatches, validRegistration } from './note-locator.js'

const STORAGE_CONTEXT = Symbol.for('seen.storageContext')

// 前台采样是纯运行态信息：不参与换机档案，也不参与启用前的业务状态一致性比较。
function businessState(value) {
  const { lastForeground, ...rest } = value
  return rest
}

export function storageSession({ config, state, persistState, protect, busy, disabled, recoverEdits, rebuildDerivedPages, rebuildKnowledgePages, onReconcile, logger }) {
  const io = storageIO(config)
  let mode = 'legacy', journal, offer, deletionOffer
  let missingSummary = { count: 0, cleanableCount: 0, hasUnregisteredNotes: false }
  let queue = null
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
  function conflict(code, message) {
    const error = new Error(message)
    error.code = code
    error.statusCode = 409
    return error
  }
  function serial(fn) {
    // 空闲时立即调用，保留旧库同步接口，以及整篇复习在第一个 await 前落盘的意图。
    const result = queue ? queue.then(fn) : fn()
    if (!result?.then) return result
    const done = () => { if (queue === tail) queue = null }
    const tail = result.then(done, done)
    queue = tail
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
        cleanableCount: 0, // 启动不扫描管理目录外，未主动核对前不承诺可清理。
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

  function legacyMissing(data, rows) {
    const registered = new Set(rows.map(row => row.notePath))
    const unregistered = [...data.documents].filter(([p, text]) =>
      !registered.has(p) && isVideoNoteDocument(p, text, config.noteRoot))
    const missing = []
    let presentValid = registered.size === rows.length
    for (const row of rows) {
      const { notePath, transcriptPath = '' } = row
      if (!validRegistration(row, config.noteRoot)) {
        presentValid = false
        continue
      }
      if (data.documents.has(notePath)) {
        if (!matchesNote(data.documents.get(notePath), row, { strict: true })) presentValid = false
        continue
      }
      const cards = new Set(Object.entries(state.learning?.cards || {})
        .filter(([, info]) => info?.notePath === notePath).map(([key]) => key))
      const sessionCount = (state.learning?.sessions || []).filter(s => s.notePath === notePath || cards.has(s.cardId)).length
      missing.push({ notePath, title: row.title || basename(notePath, '.md'), subject: row.subject || '',
        createdAt: row.createdAt || 0, removed: Boolean(state.removed?.[notePath]), transcriptPath,
        transcriptExists: data.documents.has(transcriptPath), sessionCount })
    }
    return { missing, presentValid, unregisteredNotesCount: unregistered.length }
  }

  function summarize(report) {
    missingSummary = {
      count: report.missing.length,
      cleanableCount: report.canReconcile ? report.missing.filter(item => item.canClean).length : 0,
      hasUnregisteredNotes: Boolean(report.hasUnregisteredNotes),
    }
    return report
  }

  // 每次从登记、在场原文和同库候选重新计算。原始文档和档案条目不能返回给网页。
  async function checkDeletion() {
    const unavailable = (reason, message) => ({ report: { mode, canReconcile: false, reason, message, missing: [] } })
    const waiting = busy()
    if (waiting) return unavailable('busy', waiting)
    const data = await io.scan()
    const legacy = mode === 'legacy' && !data.archive && !state.libraryId
    const inspected = legacy ? null : inspectArchiveMissingNotes(data)
    if (inspected && !inspected.ok) return unavailable('archive-invalid', '学习档案未通过校验，请先核对完整副本')
    const rows = legacy ? registeredNotesIncludingRemoved(state)
      : inspected.entries.filter(e => e.type === 'note').map(e => e.fields)
    const byPath = new Map(rows.map(row => [row.notePath, row]))
    const { missing, presentValid, unregisteredNotesCount } = inspected || legacyMissing(data, rows)
    let reason = !presentValid || byPath.size !== rows.length ? 'present-note-conflict' : ''
    if (await io.pending() || await io.edit() || state.pendingEdit || state.pendingBatch ||
        Object.keys(state.pendingVideos || {}).length || Object.keys(state.pendingReviews || {}).length) reason = 'pending-transaction'
    const owner = await io.binding()
    if (legacy) {
      if (owner) reason = 'not-writer'
    } else {
      const { manifest, libraryId } = inspected.replay
      if (!manifest.writerId || owner?.writerId !== manifest.writerId || owner.libraryId !== libraryId ||
          state.libraryId !== libraryId || owner.generation !== manifest.generation ||
          owner.lastSeq !== manifest.lastSeq || owner.head !== manifest.head ||
          owner.proof !== digest(data.parts.get(io.path))) reason = 'not-writer'
    }
    const targets = missing.map(item => byPath.get(item.notePath))
    const located = missing.length && await locateNoteCandidates({ vaultPath: config.vaultPath,
      noteRoot: config.noteRoot, rows: targets, registered: rows, documents: data.documents })
    for (const item of missing) {
      const row = byPath.get(item.notePath)
      const found = candidateSummary(located, item.notePath)
      item.candidates = found.candidates
      item.scanComplete = found.complete
      item.reason = found.reason
      if (!transcriptMatches(row, data.documents.get(row.transcriptPath), config.noteRoot) ||
          (row.transcriptPath && rows.some(other => other !== row && other.transcriptPath === row.transcriptPath)))
        item.reason = 'transcript-conflict'
      if (item.sessionCount) item.reason = 'note-has-sessions'
      if (item.reason !== 'missing') reason ||= item.reason
    }
    const extras = new Set(missing.flatMap(item => item.candidates).filter(p => !data.documents.has(p)))
    const unregistered = unregisteredNotesCount + extras.size
    if (unregistered) reason ||= 'unregistered'
    if (legacy && missing.length && !reason &&
        (Object.keys(state.learning?.cards || {}).length || state.learning?.sessions?.length)) {
      const owners = new Map()
      for (const row of rows) {
        const text = data.documents.get(row.notePath)
        if (text === undefined) continue
        for (const { cardId } of readCards(text, row)) owners.set(cardId, row.notePath)
      }
      if (!canPurgeCardProgress(state.learning, owners, new Set(missing.map(item => item.notePath)))) {
        reason = 'card-progress-conflict'
        for (const item of missing) item.reason = reason
      }
    }
    const busyMessage = busy()
    if (busyMessage) reason = 'busy'
    if (disabled()) reason ||= 'read-only'
    for (const item of missing) item.canClean = !reason
    const report = { mode, canReconcile: !reason && missing.length > 0, reason: reason || (missing.length ? 'missing-notes' : 'none'),
      hasUnregisteredNotes: unregistered > 0, unregisteredNotesCount: unregistered, missing }
    if (busyMessage) report.message = busyMessage
    if (!report.canReconcile) return { report }
    // 同一份检测凭据只覆盖这次检查过的登记、版本、学习记录和字幕。
    const local = loadState(join(config.stateDir, 'state.json'), { strict: true })
    const records = value => [value.libraryId, value.subjects, value.removed, value.seen, value.learning]
    if (legacy && !isDeepStrictEqual(JSON.parse(JSON.stringify(records(local))), JSON.parse(JSON.stringify(records(state)))))
      return unavailable('state-changed', '本机登记或学习记录已变化，请重启拾影后重新核对')
    const versions = rows.map(row => [row.notePath, row.transcriptPath].map(p =>
      data.documents.has(p) ? digest(data.documents.get(p)) : null))
    const fingerprint = digest(JSON.stringify([rows, records(local), records(state), owner, versions, inspected?.replay.manifest]))
    return { report, fingerprint, data, byPath, inspected }
  }

  async function safeDeletionCheck() {
    try { return await checkDeletion() }
    catch (error) {
      if (error?.vaultBlocked) throw error
      return { report: { mode, canReconcile: false, missing: [], reason: 'scan-incomplete',
        message: '暂时无法完整核对笔记库，请检查文件权限、同步状态和符号链接后重新检查' } }
    }
  }

  async function inspectMissingNotes() {
    deletionOffer = null
    const { report, fingerprint } = await safeDeletionCheck()
    if (report.canReconcile) {
      report.token = randomUUID()
      deletionOffer = { token: report.token, fingerprint, expires: Date.now() + 300000 }
    }
    return summarize(report)
  }

  function rejected(reason) {
    const messages = {
      'note-moved': ['note-moved', '发现未登记的原文候选，笔记可能已改名或移动，请重新核对'],
      'multiple-candidates': ['note-ambiguous', '发现多份未登记的原文候选，请重新核对'],
      'scan-incomplete': ['note-scan-incomplete', '无法完整核对笔记库，请检查权限和同步状态后重新检查'],
      'transcript-conflict': ['note-transcript-conflict', '字幕归属异常，已停止清理，请重新核对'],
      'present-note-conflict': ['note-identity-conflict', '在场笔记与登记的视频身份不一致，请重新核对'],
      'note-has-sessions': ['note-has-sessions', '笔记已有复习答题历史，学习档案不允许清除登记'],
      'card-progress-conflict': ['card-progress-conflict', '无法确认复习进度的归属，已保留登记和字幕。请恢复含原题的笔记后重新检查'],
      unregistered: ['note-unregistered', '存在未登记的笔记，请先核对文件后再操作'],
      'not-writer': ['storage-not-writer', '当前设备没有学习档案写入权，请重新核对'],
      'pending-transaction': ['storage-pending', '存在未完成的写入，请先重启恢复'],
      'archive-invalid': ['storage-archive-invalid', '学习档案未通过校验，已停止清理'],
      'read-only': ['storage-read-only', '当前实例不可写，请检查权限和实例锁'],
    }
    return conflict(...(messages[reason] || ['storage-confirmation-expired', '清理确认已过期，文件或登记可能已变动，请重新检查']))
  }

  function reconcileDeleted(notePaths, token) {
    return serial(async () => {
      const offer = deletionOffer
      deletionOffer = null
      const list = Array.isArray(notePaths) ? [...new Set(notePaths)] : []
      const expired = () => rejected('expired')
      const check = async () => {
        checkIdle()
        const result = await safeDeletionCheck()
        const report = summarize(result.report)
        if (report.reason === 'busy') throw conflict('storage-busy', report.message)
        if (!report.canReconcile && (!offer || !token)) throw rejected(report.reason)
        if (!offer || !report.canReconcile || token !== offer.token || Date.now() > offer.expires ||
            offer.fingerprint !== result.fingerprint || !list.length ||
            list.some(path => !report.missing.some(item => item.notePath === path)) ||
            (result.inspected && list.length !== report.missing.length)) throw expired()
        return result
      }
      const initial = await check()
      const bundles = list.map(path => {
        const row = initial.byPath.get(path)
        const text = initial.data.documents.get(row.transcriptPath)
        return { row, noteText: null, transcriptPath: text === undefined ? '' : row.transcriptPath,
          transcriptText: text, reason: 'external-delete-reconcile' }
      })
      const backups = []
      try {
        for (const bundle of bundles) {
          const dir = await backupDeletedBundle(config.stateDir, bundle)
          backups.push(basename(dir))
        }
      } catch {
        throw conflict('note-backup-failed', '未能完成全部本机备份，已停止清理。请检查磁盘空间和写入权限')
      }
      if (config.fault) await config.fault('reconcile-backed-up')
      const { data, inspected } = await check()
      const transcripts = bundles.filter(bundle => bundle.transcriptPath)
      // 先在内存中验证整批清理后的档案归属，再开始删除第一份字幕。
      let reconciled
      if (inspected) {
        const documents = new Map(data.documents)
        for (const bundle of transcripts) documents.delete(bundle.transcriptPath)
        reconciled = buildReconcileArchiveState({ replay: inspected.replay, entries: inspected.entries,
          documents, noteRoot: config.noteRoot, selectedPaths: list, deletedTranscriptPaths: transcripts.map(b => b.transcriptPath) })
      }
      // 同库扫描可能较慢。紧邻删除再逐一确认原路径和字幕，不让一项变化导致整批只删了一半。
      const read = relPath => readVaultText({ vaultPath: config.vaultPath, relPath, noLinks: true, strictUtf8: true })
      for (const { row, transcriptText } of bundles) {
        if ((await read(row.notePath)).code !== 'not-found') throw expired()
        if (row.transcriptPath) {
          const file = await read(row.transcriptPath)
          if (transcriptText === undefined ? file.code !== 'not-found' : !file.ok || file.text !== transcriptText) throw expired()
        }
      }
      if (inspected) await io.verify(inspected.replay)
      checkIdle()
      if (disabled() || Date.now() > offer.expires) throw expired()
      const rebuild = rebuildDerivedPages || rebuildKnowledgePages
      try {
        for (const bundle of transcripts)
          await deleteVaultFile({ vaultPath: config.vaultPath, relPath: bundle.transcriptPath, expectedText: bundle.transcriptText })
        if (inspected) {
          protect('storage-checking')
          adopt({ ...reconciled.baseJournal, state: reconciled.state, libraryId: reconciled.libraryId }, true)
        } else {
          for (const { row } of bundles) purgeNoteFromState(state, row)
          persistState()
        }
        if (typeof rebuild === 'function') {
          const res = await rebuild()
          if (res !== undefined && res?.ok !== true) throw new Error(res?.message || '清理后重建索引失败')
        }
        if (inspected) {
          const data2 = await io.scan()
          if (!isDeepStrictEqual(data2.parts, inspected.replay.parts)) throw new Error('清理期间学习档案发生变化，已暂停提交')
          const op = operation('reconcile-deleted', { notePaths: list })
          const next = append(reconciled.baseJournal, state, data2.documents, 'reconcile-deleted', op)
          if (!next) throw new Error('未能生成有效的档案清理记录')
          const committed = await io.commit(data2, next)
          adopt(committed, true)
          persistState()
          io.finish()
          protect('')
        }
        onReconcile?.(list)
        missingSummary = { count: initial.report.missing.length - list.length, cleanableCount: 0, hasUnregisteredNotes: false }
        return { ok: true, cleaned: list, backups, transcriptDeletedCount: transcripts.length, ...status() }
      } catch (error) {
        recordError('storage.reconcileDeleted', error)
        if (inspected) block(inspected)
        throw conflict('storage-reconcile-interrupted', '清理中断，部分文件可能已改变。请先重启核对，并保留本机 backups/deleted/ 下的备份 ' + backups.join('、'))
      }
    })
  }

  function checkIdle() {
    const message = busy()
    if (message) throw conflict('storage-busy', message)
  }

  function checkAction(action) {
    checkIdle()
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
  async function verifyWriter() {
    try {
      if (mode === 'legacy') await io.verifyLegacy()
      else await io.verify(journal)
    } catch (error) {
      recordError('storage.verify', error)
      block()
      throw error
    }
  }

  // 独立报告只在写文件时和交接互斥，不产生学习事务，也不在模型请求期间持锁。
  function writeReport(task) {
    return serial(async () => {
      if (disabled() || (mode !== 'legacy' && mode !== 'writer')) return taskReadOnly()
      await verifyWriter()
      if (disabled()) return taskReadOnly()
      return task()
    })
  }

  function run(action, args, task, draftField) {
    if (mode === 'legacy' && !queue) return serial(task)
    return serial(async () => {
      if (mode === 'legacy') return task()
      if (mode !== 'writer' || disabled()) return taskReadOnly()
      await verifyWriter()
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
  return { open: archive => serial(() => open(archive)), run, writeReport, logs: () => logs.slice(), api: { status, prepare, confirm, missingNotes: () => serial(inspectMissingNotes), reconcileDeleted, logs: () => logs.slice() } }
}
