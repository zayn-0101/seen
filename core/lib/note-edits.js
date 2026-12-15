import { readRegistered, digest, manualStart, noteKey } from './note-versions.js'
import { writeVaultText, readVaultText } from './obsidian.js'
import { parseNoteMarkdown } from './note-check.js'
import { manualNoteLinkTarget } from './paths.js'
import { dateKey } from './review-schedule.js'
import { patchSeenMeta } from './note-meta.js'

const MANUAL = /<!-- MANUAL:START -->([\s\S]*?)<!-- MANUAL:END -->/
function patchMeta(text, patch) {
  const result = patchSeenMeta(text, patch)
  if (!result.ok) throw new Error(result.message)
  return result.text
}

export function reflection(text, value) {
  const clean = String(value || '').trim()
  if (!clean || clean.length > 2000 || /<!--|-->/u.test(clean)) throw new Error('请填写 1～2000 字的纯文字')
  if (manualStart(text) < 0) throw new Error('未找到唯一手写区，请在 Obsidian 核对')
  return text.replace(
    MANUAL,
    (_, body) =>
      '<!-- MANUAL:START -->' +
      body +
      '\n- ' +
      dateKey() +
      '　' +
      clean.replace(/\r?\n/g, '\n  ') +
      '\n<!-- MANUAL:END -->'
  )
}

export function restoreContent(text, item, row) {
  const current = text.match(MANUAL)
  if (manualStart(text) < 0 || manualStart(item.text) < 0) throw new Error('手写区不完整，无法安全恢复')
  const next = item.text.replace(MANUAL, () => current[0])
  return patchMeta(next, { review: row.review })
}

export function tagLine(text, tags) {
  const end = text.indexOf('\n---', 4)
  const front = text.slice(0, end)
  if (end < 0 || !/^tags:/m.test(front)) throw new Error('未找到标签栏')
  return (
    front.replace(/^tags:[^\r\n]*(?:\r?\n[ \t]+-[ \t]+[^\r\n]*)*/m, () => 'tags: ' + JSON.stringify(tags)) +
    text.slice(end)
  )
}

export function changeSubject(text, row, subject, config) {
  if (
    subject.length < 2 ||
    subject.length > 40 ||
    /[\/\\:*?"<>|#\[\]\r\n]/.test(subject) ||
    subject in Object.prototype
  )
    throw new Error('请输入 2～40 字的学科名，不含路径符号')
  const parsed = parseNoteMarkdown(text)
  if (!parsed.isV5 || parsed.subject !== row.subject) throw new Error('笔记学科或版式不一致，请先核对')
  const target = manualNoteLinkTarget({ subject, layout: config.noteLayout, noteRoot: config.noteRoot })
  const tags = [...new Set([subject, ...parsed.tags.filter((t) => t !== row.subject)])]
  const next = tagLine(patchMeta(text, { subject }), tags)
    .replace(/^学科:.*$/m, () => '学科: ' + JSON.stringify(subject))
    .replace(/^学科：\[\[.*?学习手册\]\]/m, () => '学科：[[' + target + '|' + subject + ' 学习手册]]')
  return {
    next,
    record: {
      ...row,
      subject,
      noteTags: tags,
      tags: [...new Set([subject, ...row.tags.filter((t) => t !== row.subject)])],
    },
  }
}

export function editing({ state, config, vaultPath, versions, persistState, rebuild, getHistory }) {
  function applyEdit(edit) {
    const { row, record } = edit
    if (edit.learningAfter) state.learning = structuredClone(edit.learningAfter)
    const from = state.subjects[row.subject]
    const existing = from?.videos.find((v) => v.notePath === row.notePath)
    // 文件写入完成、最终状态保存失败时，本进程内重试可能已经换过学科。
    const destRecord = state.subjects[record.subject]?.videos.find((v) => v.notePath === row.notePath)
    if (!existing && destRecord && noteKey(destRecord) === noteKey(row)) {
      delete state.pendingEdit
      try {
        persistState()
      } catch (error) {
        state.pendingEdit = edit
        throw error
      }
      return
    }
    if (!existing || noteKey(existing) !== noteKey(row)) throw new Error('原记录有变化，请核对笔记归属')
    if (row.subject !== record.subject) {
      const dest = (state.subjects[record.subject] ||= { createdAt: Date.now(), videos: [] })
      from.videos = from.videos.filter((v) => v !== existing)
      dest.videos.push(existing)
      for (const value of Object.values(state.seen))
        if (value.notePath === row.notePath) value.subject = record.subject
    }
    // 历史展示会过滤类型标签，局部改动不能连带丢掉它们。
    const controls = (existing.tags || []).filter((t) => String(t).startsWith('类型/'))
    Object.assign(existing, record)
    if (controls.length) existing.tags = [...new Set([...(record.tags || []), ...controls])]
    delete state.pendingEdit
    try {
      persistState()
    } catch (error) {
      state.pendingEdit = edit
      throw error
    }
  }
  async function recoverEdit() {
    const pending = state.pendingEdit
    if (!pending) return
    const file = await readVaultText({ vaultPath, relPath: pending.row.notePath })
    if (!file.ok) throw new Error(file.error)
    const current = digest(file.text)
    if (current === pending.after) {
      applyEdit(pending)
      await rebuild()
    } else if (current === pending.before) {
      delete state.pendingEdit
      persistState()
    } else throw new Error('未完成的写入与现有正文冲突，请检查版本')
  }
  async function commit(row, text, next, record, reason, extra) {
    if (state.pendingEdit) await recoverEdit()
    if ((await readRegistered(vaultPath, row)) !== text) throw new Error('笔记已改变，请刷新')
    const versionId = await versions.snapshot(row, text, reason)
    const edit = { row, record, before: digest(text), after: digest(next) }
    if (extra?.learningAfter) edit.learningAfter = structuredClone(extra.learningAfter)
    state.pendingEdit = edit
    try {
      persistState({ checkpoint: false })
    } catch (e) {
      delete state.pendingEdit
      throw e
    }
    try {
      const result = await writeVaultText({
        vaultPath,
        relPath: row.notePath,
        content: next,
        expectedText: text,
      })
      if (!result.ok) throw new Error(result.error)
      applyEdit(edit)
    } catch (e) {
      if (e.message === '正文已改变，请刷新后重试') {
        delete state.pendingEdit
        try {
          persistState()
        } catch {
          state.pendingEdit = edit
        }
      }
      throw e
    }
    return versionId
  }

  function findBatchRow(item) {
    if (typeof getHistory === 'function') {
      const row = getHistory().find((value) => noteKey(value) === item.noteId)
      if (row) return row
    }
    for (const group of Object.values(state.subjects || {})) {
      const row = (group?.videos || []).find((v) => noteKey(v) === item.noteId)
      if (row) return row
    }
    return null
  }
  function batchResult(batch, outcome, warnings = []) {
    const changed = batch.items.filter((item) => item.status === 'done').length
    const remaining = batch.items.length - changed
    const common = { outcome, operationId: batch.operationId, notePath: null, persisted: true,
      changed, remaining, warnings }
    if (outcome === 'committed') return { ok: true, count: batch.items.length, ...common, partial: false, retryable: false }
    return { ok: false, partial: changed > 0, ...common, retryable: true }
  }
  async function rebuildBatch(batch, warnings) {
    try {
      await rebuild({ manualSubjects: [batch.from, batch.to] })
    } catch (error) {
      warnings.push('知识库页面重建失败：' + (error?.message || error))
    }
  }
  // 本地批次意图：逐项用 beforeHash / afterHash 判断进度。第三种内容属于用户最新手写，立即停止。
  async function runBatch(batch) {
    if (batch.completed) return batchResult(batch, 'committed')
    batch.phase = 'committing'
    for (let index = 0; index < batch.items.length; index++) {
      const item = batch.items[index]
      const file = await readVaultText({ vaultPath, relPath: item.path })
      if (!file.ok) {
        item.status = 'conflict'
        batch.phase = 'recovery-required'
        try { persistState() } catch {}
        const warnings = ['第 ' + (index + 1) + ' 项原文不可读，已停止恢复：' + String(file.error || '读取失败')]
        await rebuildBatch(batch, warnings)
        return batchResult(batch, 'recovery-required', warnings)
      }
      const current = digest(file.text)
      if (current === item.afterHash) {
        item.status = 'done'
        continue
      }
      if (current !== item.beforeHash) {
        item.status = 'conflict'
        batch.phase = 'recovery-required'
        try { persistState() } catch {}
        const warnings = ['第 ' + (index + 1) + ' 项已出现用户最新手写，已停止恢复，未覆盖现有内容']
        await rebuildBatch(batch, warnings)
        return batchResult(batch, 'recovery-required', warnings)
      }
      const row = findBatchRow(item)
      if (!row) {
        item.status = 'conflict'
        batch.phase = 'recovery-required'
        try { persistState() } catch {}
        const warnings = ['第 ' + (index + 1) + ' 项的原记录已变化，已停止恢复']
        await rebuildBatch(batch, warnings)
        return batchResult(batch, 'recovery-required', warnings)
      }
      let change
      try {
        change = changeSubject(file.text, row, batch.to, config)
        if (digest(change.next) !== item.afterHash) throw new Error('候选正文与批次意图不一致')
      } catch (error) {
        item.status = 'conflict'
        batch.phase = 'recovery-required'
        try { persistState() } catch {}
        const warnings = ['第 ' + (index + 1) + ' 项无法按批次意图恢复，已停止：' + (error?.message || error)]
        await rebuildBatch(batch, warnings)
        return batchResult(batch, 'recovery-required', warnings)
      }
      try {
        const versionId = await commit(row, file.text, change.next, change.record, batch.reason)
        item.versionId = versionId || null
        item.status = 'done'
        persistState()
      } catch (error) {
        const after = await readVaultText({ vaultPath, relPath: item.path }).catch(() => null)
        if (after?.ok && digest(after.text) === item.afterHash) item.status = 'done'
        else item.status = 'pending'
        batch.phase = 'partial'
        try { persistState() } catch {}
        const warnings = ['部分笔记已更新，剩余笔记未处理，可稍后重试：' + (error?.message || error)]
        await rebuildBatch(batch, warnings)
        return batchResult(batch, 'partial', warnings)
      }
    }
    const aliases = { ...state.subjectAliases }
    if (batch.undo) {
      if (aliases[batch.key] === batch.from) {
        const old = state.subjectMerge?.oldAlias
        if (old) aliases[batch.key] = old
        else delete aliases[batch.key]
      }
      delete state.subjectMerge
    } else aliases[batch.key] = batch.to
    state.subjectAliases = aliases
    batch.completed = true
    batch.phase = 'committed'
    try {
      persistState()
    } catch (error) {
      batch.completed = false
      batch.phase = 'partial'
      return batchResult(batch, 'partial', ['笔记已更新，但保存状态失败：' + (error?.message || error)])
    }
    const warnings = []
    await rebuildBatch(batch, warnings)
    return batchResult(batch, 'committed', warnings)
  }
  async function recover() {
    await recoverEdit()
    const batch = state.pendingBatch
    if (!batch || batch.completed) return
    return runBatch(batch)
  }
  return { recover, commit, runBatch }
}

// 学科合并只调整归属，不移动文件。记录原来的名单，撤销时不误改后来加入的笔记。
export async function mergeSubjects({ state, config, vaultPath, edits, rows, rebuild, persistState }, args) {
  const prior = state.subjectMerge
  const undo = args.undo === true
  if (undo && !prior) throw new Error('没有可撤销的合并')
  const from = undo ? prior.to : String(args.from || '').trim()
  const to = undo ? prior.from : String(args.to || '').trim()
  if (!from || from === to || !Object.hasOwn(state.subjects, to)) throw new Error('请选择两个不同的已有学科')
  const key = (undo ? to : from).replace(/\s+/g, '')
  if (!undo && (state.subjectAliases?.[to] || Object.values(state.subjectAliases || {}).includes(from)))
    throw new Error('请先解除已有的别名关联，避免多重指向')
  const candidates = rows.filter((r) => r.subject === from && (!undo || prior.ids.includes(noteKey(r))))
  if (!undo && !candidates.length) throw new Error('这个学科没有可调整的笔记')
  const changes = []
  for (const row of candidates) {
    const text = await readRegistered(vaultPath, row)
    changes.push({ row, text, ...changeSubject(text, row, to, config) })
  }
  const token = digest(
    JSON.stringify([
      from,
      to,
      undo,
      state.subjectAliases,
      changes.map((c) => [noteKey(c.row), digest(c.text)]),
    ])
  )
  if (!args.apply)
    return { ok: true, token, from, to, titles: candidates.map((r) => r.title), count: changes.length }
  if (args.token !== token) throw new Error('预览后内容已改变，请重新预览')
  const ctx = typeof state[Symbol.for('seen.storageContext')] === 'function'
    ? state[Symbol.for('seen.storageContext')]() || {} : {}
  const batch = {
    operationId: String(args.operationId || digest(JSON.stringify(['subject-merge-batch', token]))),
    action: 'subject-merge',
    libraryId: ctx.libraryId ?? state.libraryId ?? null,
    generation: ctx.generation ?? null,
    baseHead: ctx.baseHead ?? null,
    items: changes.map((c) => ({ noteId: noteKey(c.row), path: c.row.notePath,
      beforeHash: digest(c.text), afterHash: digest(c.next), versionId: null, status: 'pending' })),
    completed: false,
    phase: 'accepted',
    from, to, undo, key,
    reason: undo ? '撤销学科合并' : '合并学科',
  }
  const previousBatch = state.pendingBatch
  state.pendingBatch = batch
  if (!undo) {
    state.subjectMerge = {
      from,
      to,
      ids: candidates.map(noteKey),
      oldAlias: state.subjectAliases?.[key] || '',
      at: Date.now(),
    }
  }
  try {
    persistState()
  } catch (e) {
    state.pendingBatch = previousBatch
    state.subjectMerge = prior
    throw e
  }
  return edits.runBatch(batch)
}
