import { readRegistered, digest, noteKey } from './note-versions.js'
import { writeVaultText, readVaultText } from './obsidian.js'
import { parseNoteMarkdown } from './note-check.js'
import { manualNoteLinkTarget } from './paths.js'
import { dateKey } from './review-schedule.js'

const MANUAL = /<!-- MANUAL:START -->([\s\S]*?)<!-- MANUAL:END -->/
const META = /<!-- seen-meta\s*\n([\s\S]*?)\n-->/
function patchMeta(text, patch) {
  if (!META.test(text)) throw new Error('旧格式不支持此操作，未修改笔记')
  return text.replace(
    META,
    (_, json) => '<!-- seen-meta\n' + JSON.stringify({ ...JSON.parse(json), ...patch }, null, 2) + '\n-->'
  )
}

export function reflection(text, value) {
  const clean = String(value || '').trim()
  if (!clean || clean.length > 2000 || /<!--|-->/u.test(clean)) throw new Error('请填写 1～2000 字的纯文字')
  if (
    !MANUAL.test(text) ||
    text.split('<!-- MANUAL:START -->').length !== 2 ||
    text.split('<!-- MANUAL:END -->').length !== 2
  )
    throw new Error('未找到唯一手写区，请在 Obsidian 核对')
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
  if (
    !current ||
    !MANUAL.test(item.text) ||
    [text, item.text].some(
      (t) => t.split('<!-- MANUAL:START -->').length !== 2 || t.split('<!-- MANUAL:END -->').length !== 2
    )
  )
    throw new Error('手写区不完整，无法安全恢复')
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

export function editing({ state, vaultPath, versions, persistState, rebuild }) {
  function applyEdit(edit) {
    const { row, record } = edit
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
  async function recover() {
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
  async function commit(row, text, next, record, reason) {
    if (state.pendingEdit) await recover()
    if ((await readRegistered(vaultPath, row)) !== text) throw new Error('笔记已改变，请刷新')
    await versions.snapshot(row, text, reason)
    const edit = { row, record, before: digest(text), after: digest(next) }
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
  }
  return { recover, commit }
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
  if (!undo) {
    state.subjectMerge = {
      from,
      to,
      ids: candidates.map(noteKey),
      oldAlias: state.subjectAliases?.[key] || '',
      at: Date.now(),
    }
    try {
      persistState()
    } catch (e) {
      state.subjectMerge = prior
      throw e
    }
  }
  try {
    for (const { row, text, next, record } of changes)
      await edits.commit(row, text, next, record, undo ? '撤销学科合并' : '合并学科')
    const aliases = { ...state.subjectAliases }
    if (!undo) aliases[key] = to
    else {
      if (aliases[key] === from) {
        if (prior.oldAlias) aliases[key] = prior.oldAlias
        else delete aliases[key]
      }
      delete state.subjectMerge
    }
    state.subjectAliases = aliases
    persistState()
  } finally {
    await rebuild({ manualSubjects: [from, to] })
  }
  return { ok: true, count: changes.length }
}
