import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { spaceCjk } from './text.js'
import { noteLink } from './review.js'
import { dateKey } from './review-schedule.js'
import { createRetest } from './retest.js'
import { createMenuCards } from './menu-cards.js'
import { today, feedback, eligible, related, deck, grade, recap, canPurgeCardProgress } from './learning.js'
import { readRegistered, readRegisteredFile, managedText, manualStart, noteKey, readCards, digest, matchesNote, videoEvidence } from './note-versions.js'
import * as retrieval from './retrieval.js'
import { conceptKey, hydrateConceptDetails } from './concept.js'
import { reflection, restoreContent, changeSubject, editing, tagLine, mergeSubjects } from './note-edits.js'
import { extractManualSection, renderVideoNoteV5, autoBlock } from './render.js'
import { parseNoteMarkdown } from './note-check.js'
import { deleteVaultFile, readVaultText, writeWeeklyReview } from './obsidian.js'
import { seenKey } from './state.js'
import { summarize, classify } from './analyze.js'
import { groundSummary } from './grounding.js'
import { sharedHanziRun } from './subject.js'
import { candidateSummary, locateNoteCandidates, transcriptMatches, validRegistration } from './note-locator.js'
import { registeredNotesIncludingRemoved } from './storage-guard.js'

const ARCHIVE_IGNORE_KEY = /^(?:(?:bvid|youtube|douyin|video):[\w-]+(?::p\d+)?|url:[a-f0-9]{16})$/

/** 把一篇待彻底删除的笔记及其归属字幕原样备份到本机 backups/deleted/（0700/0600）。 */
export async function backupDeletedBundle(stateDir, { row, noteText = null, transcriptPath = '', transcriptText = null, reason = 'user-delete' }) {
  const dir = join(stateDir, '..', 'backups', 'deleted', Date.now() + '-' + randomUUID().slice(0, 8))
  await mkdir(dirname(dir), { recursive: true, mode: 0o700 })
  await mkdir(dir, { mode: 0o700 })
  async function backup(name, content) {
    const file = join(dir, name)
    await writeFile(file, content, { flag: 'wx', mode: 0o600 })
    if (!(await readFile(file)).equals(Buffer.from(content))) throw new Error('删除备份校验失败，已停止操作')
  }
  await backup('meta.json', JSON.stringify({
    deletedAt: Date.now(),
    reason,
    notePath: row?.notePath || '',
    transcriptPath: transcriptPath || '',
    row,
  }, null, 2))
  if (typeof noteText === 'string') await backup('note.md', noteText)
  if (typeof transcriptText === 'string') await backup('transcript.md', transcriptText)
  return dir
}

/** 从内存 state 中彻底清除某篇笔记的登记、卡片、重温、移出与去重引用，并按需标记忽略防止重抓。 */
export function purgeNoteFromState(state, row, { cardIds = new Set(), markIgnored = true } = {}) {
  const notePath = row.notePath
  const key = noteKey(row)
  const group = state.subjects?.[row.subject]
  if (group && Array.isArray(group.videos)) {
    group.videos = group.videos.filter((item) => item.notePath !== notePath)
    group.updatedAt = Date.now()
  }
  if (state.removed && Object.hasOwn(state.removed, notePath)) delete state.removed[notePath]
  if (state.kept && Object.hasOwn(state.kept, notePath)) delete state.kept[notePath]
  if (state.learning) {
    if (state.learning.current === notePath) state.learning.current = ''
    if (state.learning.notes && Object.hasOwn(state.learning.notes, key)) delete state.learning.notes[key]
    if (state.learning.cards) {
      for (const [id, info] of Object.entries(state.learning.cards)) {
        if (cardIds.has(id) || info?.notePath === notePath) delete state.learning.cards[id]
      }
    }
  }
  if (state.subjectMerge && Array.isArray(state.subjectMerge.ids)) {
    state.subjectMerge.ids = state.subjectMerge.ids.filter((id) => id !== key)
    if (!state.subjectMerge.ids.length) state.subjectMerge = null
  }
  const sameSource = registeredNotesIncludingRemoved(state).filter(v => seenKey(v) === seenKey(row))
  const survivingSameKey = sameSource.find(v => !state.removed?.[v.notePath])
  if (state.seen) {
    for (const [seenId, info] of Object.entries(state.seen)) {
      if (info?.notePath === notePath) delete state.seen[seenId]
    }
    const primarySeenKey = seenKey(row)
    if (survivingSameKey && primarySeenKey) {
      state.seen[primarySeenKey] = { notePath: survivingSameKey.notePath, isCourse: true, at: survivingSameKey.createdAt || Date.now() }
    } else if (!sameSource.length && markIgnored && primarySeenKey && ARCHIVE_IGNORE_KEY.test(primarySeenKey)) {
      const entry = { at: Date.now(), source: row.source || 'bilibili', ignored: true, reason: 'user-ignored', isCourse: false }
      if (row.videoId) entry.videoId = row.videoId
      if (row.bvid) entry.bvid = row.bvid
      if (Number.isSafeInteger(row.page) && row.page >= 1) entry.page = row.page
      state.seen[primarySeenKey] = entry
    }
  }
}

const { archiveFor, locate } = retrieval

/** 知识对照共享候选：与 study.read('explore').links 及服务端复核共用同一数组，只取前 4 条。 */
export function knowledgeDiffCandidates(view, hydrated) {
  if (!view || !Array.isArray(hydrated)) return []
  return related(view, hydrated).slice(0, 4)
}

export function createStudy({
  state,
  config,
  ctx,
  vaultPath,
  versions,
  persistState,
  getHistory,
  rebuild,
  blocked,
  readOnly,
  submit,
  onCaptureChange,
  repair,
  retrieveEvidence,
}) {
  const edits = editing({ state, config, vaultPath, versions, persistState, rebuild, getHistory })
  const prefs = () => state.preferences || { mode: 'smart', authors: [], muted: [] }
  const captureAllowed = () => prefs().mode !== 'manual'
  function writable() {
    if ((typeof readOnly === 'function' ? readOnly() : readOnly) || blocked()) throw new Error('当前不可写，请检查权限和实例锁')
  }
  const retest = createRetest({ getHistory, pool, writable })
  const menuCards = createMenuCards({ blocked, readRow })
  function menu() {
    if (blocked()) {
      menuCards.invalidate()
      return { hint: false, capture: captureAllowed() }
    }
    const rows = getHistory()
    const now = Date.now()
    const status = { ...today(rows, state.learning, now, true), capture: captureAllowed() }
    const count = menuCards.count(rows, state.learning, now)
    if (count != null) status.cardCount = count
    return status
  }
  function saveField(key, value) {
    const old = state[key]
    state[key] = value
    try {
      persistState()
    } catch (e) {
      state[key] = old
      throw e
    }
  }
  function find(notePath) {
    const row = getHistory().find((v) => v.notePath && v.notePath === notePath)
    if (!row) throw new Error('笔记已移出或不存在')
    return row
  }
  // null 代表未能核对该篇，空卡片列表代表原文确实没有题。
  async function readRow(row, sources, ifVersion) {
    const checking = sources?.has(row.notePath)
    let file
    try {
      file = await readRegisteredFile(vaultPath, row, { strictUtf8: checking || ifVersion != null }, ifVersion)
    } catch (error) {
      if (error.vaultBlocked) throw error
      if (checking) sources.set(row.notePath, { noteKey: noteKey(row), cards: [], unavailable: error.code !== 'identity-conflict' })
      return null
    }
    if (file.unchanged) return file
    const { text, version } = file
    const cards = readCards(text, row).map(card => ({
      title: row.title, subject: row.subject, url: row.url,
      notePath: row.notePath, review: row.review, ...card,
    }))
    if (checking) {
      const conflict = videoEvidence(text).conflict
      sources.set(row.notePath, { noteKey: noteKey(row), cards: conflict ? [] : cards })
    }
    return { cards, version }
  }
  async function pool(rows, sources) {
    const result = []
    for (const row of rows.filter(eligible)) {
      const file = await readRow(row, sources)
      if (file) result.push(...file.cards)
    }
    return result
  }
  async function report(rows) {
    const issues = []
    for (const row of rows) {
      const reasons = []
      let count = 0
      let kind = 'other'
      const low = row.quality > 0 && row.quality <= 2
      const needsSummary = low || row.status === 'failed' || row.status === 'incomplete'
      try {
        const text = await readRegistered(vaultPath, row, { strict: true })
        count = readCards(text, row).length
        const source = await archiveFor(vaultPath, row, { strict: true })
        if (!source?.text) {
          kind = 'transcript'
          reasons.push(row.transcriptPath ? '字幕文件缺失或为空' : '缺少字幕')
        } else {
          if (row.status === 'failed' || row.status === 'incomplete') kind = 'summary'
          else if (row.proofread?.errors?.length) kind = 'proofread'
          else if (low) kind = 'quality'
          if (!source.timed) reasons.push('无时间轴')
          if (!count) reasons.push('缺少问答')
        }
        if (!row.keywords.length) reasons.push('缺少关键词')
        if (row.status === 'failed') reasons.push('总结生成失败')
        else if (kind === 'summary') reasons.push('已补字幕，待重整正文')
        else if (low && kind !== 'transcript') reasons.push('复习准备度较低')
        if (row.proofread?.errors?.length) reasons.push('有字幕未校对')
        if (row.quality === 1 && row.terms?.length) reasons.push('术语来源不足')
        if (state.kept?.[row.notePath]) reasons.push(state.kept[row.notePath].message)
      } catch (e) {
        kind = 'blocked'
        reasons.push(e.message)
      }
      const suggestions = Object.keys(state.subjects).filter(
        (s) => s !== row.subject && sharedHanziRun(s, row.subject) >= 2
      )
      if (reasons.length || suggestions.length)
        issues.push({ ...row, kind, needsSummary, count, reasons, suggestions, diff: state.kept?.[row.notePath]?.diff })
    }
    const subjects = [...new Set(rows.map((r) => r.subject))]
    const last = state.subjectMerge
    return {
      issues,
      subjects,
      merge: last ? { from: last.from, to: last.to } : null,
      removed: Object.values(state.removed || {}),
      aliases: state.subjectAliases || {},
    }
  }

  // 换机空状态恢复后的行没有 conceptDetails：按原文的核心概念表补回派生细节。
  async function hydratedRows(rows) {
    const result = []
    for (const row of rows) {
      if ((row.conceptDetails || []).length || !(row.concepts || []).length) {
        result.push(row)
        continue
      }
      try {
        const text = await readRegistered(vaultPath, row)
        result.push(hydrateConceptDetails(row, text))
      } catch (error) {
        if (error.vaultBlocked) throw error
        result.push(row)
      }
    }
    return result
  }

  async function cardEvidence(args) {
    const notePath = String(args.notePath ?? '')
    const cardId = String(args.cardId ?? '')
    const row = getHistory().find((item) => item.notePath === notePath)
    if (!row) throw new Error('卡片不存在或操作无效')
    let text
    try {
      text = await readRegistered(vaultPath, row)
    } catch (error) {
      if (error.vaultBlocked) throw error
      throw new Error('卡片不存在或操作无效')
    }
    const card = readCards(text, row).find((item) => item.cardId === cardId)
    if (!card) throw new Error('卡片不存在或操作无效')
    const provider =
      (typeof retrieveEvidence === 'function' && retrieveEvidence) ||
      (typeof retrieval.retrieveEvidence === 'function' ? retrieval.retrieveEvidence : null)
    if (!provider) throw new Error('错题原片证据接口不可用')
    const result = await provider({
      query: [card.question, card.answer].filter(Boolean).join('\n'),
      row,
      vaultPath,
      limit: 3,
    })
    const list = Array.isArray(result?.items) ? result.items.slice(0, 3) : []
    const evidence = list.map((item) => ({
      text: String(item?.text ?? '').slice(0, 500),
      seconds: Number.isFinite(item?.seconds) ? item.seconds : null,
      url: String(item?.url ?? ''),
      term: String(item?.term ?? ''),
    }))
    const reason = evidence.length
      ? null
      : result?.reason === 'no-transcript'
        ? 'no-transcript'
        : 'no-match'
    return { ok: true, notePath, cardId, question: card.question, evidence, reason }
  }

  function manualThoughtLines(source) {
    const text = extractManualSection(source).replace(/\r\n?/g, '\n').replace(/\n[ \t]+/g, ' ')
    const result = []
    for (const line of text.split('\n')) {
      const entry = line.trim().replace(/^[-*]\s+/, '')
      if (!entry) continue
      const match = entry.match(/^(\d{4}-\d{2}-\d{2})\s+(.+)/)
      const at = match && new Date(match[1] + 'T12:00:00').getTime()
      if (!match || !Number.isFinite(at) || dateKey(at) !== match[1]) result.push({ text: entry, date: null, at: null })
      else result.push({ text: match[2], date: match[1], at })
    }
    return result
  }

  async function localReflections(item, rows, learning) {
    const baseKeys = new Set()
    for (const concept of item.conceptDetails || []) {
      for (const name of [concept.name, ...(concept.aliases || [])]) {
        const key = conceptKey(name)
        if (key) baseKeys.add(key)
      }
    }
    for (const name of item.concepts || []) {
      const key = conceptKey(name)
      if (key) baseKeys.add(key)
    }
    const ranked = rows
      .filter((row) => row.notePath !== item.notePath && eligible(row))
      .map((row) => {
        const shared = []
        const seen = new Set()
        for (const concept of row.conceptDetails || []) {
          for (const name of [concept.name, ...(concept.aliases || [])]) {
            const key = conceptKey(name)
            if (baseKeys.has(key) && !seen.has(key)) {
              seen.add(key)
              shared.push(concept.name)
            }
          }
        }
        for (const name of row.concepts || []) {
          const key = conceptKey(name)
          if (baseKeys.has(key) && !seen.has(key)) {
            seen.add(key)
            shared.push(name)
          }
        }
        return { row, shared, sameSubject: row.subject === item.subject }
      })
      .filter((entry) => entry.shared.length || entry.sameSubject)
      .sort((a, b) => b.shared.length - a.shared.length || Number(b.sameSubject) - Number(a.sameSubject) || (b.row.createdAt || 0) - (a.row.createdAt || 0))
    const result = []
    const day = dateKey()
    for (const entry of ranked) {
      let source
      try {
        source = await readRegistered(vaultPath, entry.row, { strict: true })
        if (source.includes('<!-- MANUAL:') && manualStart(source) < 0) continue
      } catch (error) {
        if (error.vaultBlocked) throw error
        continue
      }
      const thoughtDays = Array.isArray(learning.notes?.[noteKey(entry.row)]?.thoughtDays)
        ? learning.notes[noteKey(entry.row)].thoughtDays
        : []
      for (const line of manualThoughtLines(source)) {
        result.push({
          notePath: entry.row.notePath,
          title: entry.row.title,
          subject: entry.row.subject,
          text: line.text,
          date: line.date,
          concepts: entry.shared.slice(0, 3),
          sameSubject: entry.sameSubject,
          sameConcept: entry.shared.length > 0,
          thoughtDays,
          thoughtDay: line.date ? thoughtDays.includes(line.date) : thoughtDays.includes(day),
        })
      }
    }
    return result.slice(0, 30)
  }

  async function read(action, args = {}) {
    if (blocked()) throw new Error('请先恢复笔记目录权限')
    if (action === 'card-evidence') return cardEvidence(args)
    if (action === 'retest' || action === 'retest-queue') return retest.run()
    const learning = state.learning || {}
    const rows = getHistory()
    if (action === 'today') {
      const hydrated = await hydratedRows(rows)
      const result = today(hydrated, learning)
      if (!result.item) return { ...result, reflections: [], reflectionHint: 0 }
      const reflections = await localReflections(result.item, hydrated, learning)
      return { ...result, reflections, reflectionHint: reflections.filter((item) => item.thoughtDay).length }
    }
    if (action === 'preferences') return prefs()
    if (action === 'issues') return report(args.notePath ? [find(args.notePath)] : rows)
    if (action === 'cards') {
      const sources = retest.sources()
      if (args.notePath) find(args.notePath)
      const cards = await menuCards.read(rows, sources.byPath, args.notePath)
      const checked = await retest.run('read', {}, sources)
      return { ...deck(cards, learning, Date.now(), { more: args.more === '1', all: args.all === '1' }), retest: checked }
    }
    if (action === 'explore' && !args.notePath) {
      const hydrated = await hydratedRows(rows)
      return { rows: hydrated.filter(eligible).map((r) => ({ ...r, preference: learning.notes?.[noteKey(r)] })) }
    }
    if (action === 'recaps') return periodReview(await hydratedRows(rows), learning, args)
    const row = find(args.notePath)
    const text = await readRegistered(vaultPath, row, { strict: action === 'obsidian' })
    if (action === 'obsidian') {
      if (!/\.md$/i.test(row.notePath)) throw new Error('请检查 Obsidian 中的笔记文件格式')
      return 'obsidian://open?path=' + encodeURIComponent(join(vaultPath, row.notePath))
    }
    if (action === 'versions') {
      if (!args.id) return { versions: await versions.list(row) }
      const item = await versions.read(row, args.id)
      return { previous: managedText(item.text), current: managedText(text), hash: digest(text) }
    }
    if (action === 'explore') {
      const hydrated = await hydratedRows(rows)
      const view = hydrated.find((item) => item.notePath === row.notePath) || row
      const archive = await archiveFor(vaultPath, row)
      const query = args.q || row.concepts[0] || row.keywords[0]
      return {
        // 展示标题可能为了文件名截断，阅读时优先使用笔记保留的原题。
        readingTitle: spaceCjk(parseNoteMarkdown(text).title) || row.title,
        row: { ...view, star: !!learning.notes?.[noteKey(row)]?.star },
        links: knowledgeDiffCandidates(view, hydrated),
        manual: extractManualSection(text),
        text: managedText(text),
        evidence: locate(archive, row, query),
        transcript: archive?.timed || archive?.text || '',
        hash: digest(text),
      }
    }
    throw new Error('未知的学习操作')
  }

  async function periodReview(rows, learning, { period = 'week', date } = {}) {
    if (!['week', 'month', 'year'].includes(period)) throw new Error('回顾周期无效')
    const now = date ? new Date(date + 'T12:00:00').getTime() : Date.now()
    if (!Number.isFinite(now)) throw new Error('请选择日期')
    const report = recap(rows, learning, period, now)
    report.thoughts = []
    report.undated = []
    for (const row of rows) {
      let lines
      try {
        const source = await readRegistered(vaultPath, row, { strict: true })
        if (source.includes('<!-- MANUAL:') && manualStart(source) < 0) throw new Error('手写区标记异常')
        lines = manualThoughtLines(source)
      } catch (error) {
        if (error.vaultBlocked) throw error
        ;(report.unavailable ||= []).push(row.title)
        continue
      }
      for (const line of lines) {
        const source = { title: row.title, notePath: row.notePath }
        if (!line.date) {
          report.undated.push({ ...source, text: line.text })
        } else if (recap([], {}, period, line.at).label === report.label) {
          report.thoughts.push({ ...source, text: line.text, date: line.date })
        }
      }
    }
    report.connections = report.picks.flatMap((r) =>
      related(r, rows)
        .filter((l) => l.subject !== r.subject)
        .slice(0, 1)
        .map((l) => ({ ...l, from: r.title }))
    )
    return report
  }

  async function supplemental(row, args, text) {
    const source = await archiveFor(vaultPath, row)
    if (!source?.text) throw new Error('请先补充有效字幕')
    if (args.part === 'keywords') {
      const result = await classify(ctx, config, {
        title: row.title,
        desc: source.text.slice(0, 1500),
        existingSubjects: [row.subject],
      })
      if (!result?.keywords?.length) throw new Error('模型未返回有效关键词')
      await edits.commit(row, text, text, { ...row, keywords: result.keywords }, '补关键词')
      return
    }
    if (args.part !== 'cards' || !eligible(row)) throw new Error('请先补全正文')
    if (readCards(text, row).length) throw new Error('已有问答，已保留原题')
    const boundary = manualStart(text)
    if (boundary < 0) throw new Error('手写区标记异常，未修改笔记')
    const generated = text.slice(0, boundary)
    const section = generated.match(/^## (\d+) (附录|我的补充)\s*$/m)
    if (!section || /^## \d+ 复习卡片/m.test(generated)) throw new Error('卡片区格式需要手动检查')
    const result = await summarize(ctx, config, {
      title: row.title,
      subject: row.subject,
      transcript: source.text,
    })
    if (result.fallback) throw new Error('生成失败，未修改笔记')
    const { summary } = groundSummary(result, { transcript: source.text })
    const sample = renderVideoNoteV5({ ...row, contentQuality: 'full', reviewCards: summary.reviewCards })
    const block = sample.match(/^## \d+ 复习卡片\n([\s\S]*?)(?=^## )/m)
    if (!block || !readCards(sample, row).length) throw new Error('没有有效的问答')
    const tags = [...new Set([...parseNoteMarkdown(text).tags, 'flashcards'])]
    const tail = generated
      .slice(section.index)
      .replace(
        /^## (\d+) (?=附录\s*$|我的补充\s*$)/gm,
        (_, n) => '## ' + String(Number(n) + 1).padStart(2, '0') + ' '
      )
    const next = tagLine(
      generated.slice(0, section.index) +
        '## ' +
        section[1] +
        ' 复习卡片\n' +
        block[1] +
        tail +
        text.slice(boundary),
      tags
    )
    await edits.commit(row, text, next, { ...row, noteTags: tags }, '补问答')
  }

  async function edit(action, args) {
    if (action === 'subject-merge') {
      await edits.recover()
      return mergeSubjects(
        { state, config, vaultPath, edits, rows: getHistory(), rebuild, persistState },
        args
      )
    }
    const { notePath } = args
    if (action === 'delete') {
      const allRegistered = registeredNotesIncludingRemoved(state)
      const rows = allRegistered.filter(item => item.notePath === notePath)
      const [row] = rows
      const fail = (code, message, extra) => { throw Object.assign(new Error(message), { code, statusCode: 409, ...extra }) }
      if (!row) fail('note-not-found', '暂时找不到这篇笔记的登记，请刷新后重新核对')
      if (rows.length !== 1 || !validRegistration(row, config.noteRoot))
        fail('note-identity-conflict', '无法确认笔记的路径和视频身份，已停止删除')
      const read = relPath => readVaultText({ vaultPath, relPath, strictUtf8: true, noLinks: true })
      const probe = await read(row.notePath)
      if (!probe.ok) {
        if (probe.code !== 'not-found') fail('note-read-failed', '暂时无法读取原文，已停止删除。请检查文件权限与同步状态')
        const located = await locateNoteCandidates({ vaultPath, noteRoot: config.noteRoot, rows: [row], registered: allRegistered })
        const { complete, candidates } = candidateSummary(located, notePath)
        const hint = '请到「设置 → 数据与恢复」重新核对。'
        if (!complete) fail('note-scan-incomplete', '暂时无法完整核对笔记库，已停止删除。' + hint)
        if (candidates.length > 1) fail('note-ambiguous', '找到多份可能的原文，已停止删除。' + hint, { candidates })
        if (candidates.length) fail('note-moved', '原文可能已改名或移动，已停止删除。' + hint, { candidates })
        fail('note-not-found', '暂时找不到原文，已保留登记和字幕。' + hint)
      }
      const noteText = probe.text
      if (!matchesNote(noteText, row, { strict: true }))
        fail('note-identity-conflict', '原路径上的笔记与登记的视频身份不一致，已停止删除，请重新核对')
      if (args.hash !== undefined && digest(noteText) !== args.hash)
        fail('note-changed', '笔记已经变动，请重新查看')
      const owners = new Map(readCards(noteText, row).map(c => [c.cardId, notePath]))
      const cardIds = new Set(owners.keys())
      for (const [id, info] of Object.entries(state.learning?.cards || {})) {
        if (info?.notePath === notePath) cardIds.add(id)
      }
      const sessionCount = (state.learning?.sessions || []).filter((s) => s.notePath === notePath || cardIds.has(s.cardId)).length
      if (sessionCount > 0) {
        const error = new Error('这篇笔记已有 ' + sessionCount + ' 条复习答题历史，学习档案 v2 为保护历史记录不允许彻底删除，建议改用「移出知识库」')
        error.code = 'note-has-sessions'
        error.statusCode = 409
        error.sessionCount = sessionCount
        throw error
      }
      // 旧版标记可能没有路径。只核对已登记的原文，不遍历其他目录，不从同源笔记猜测。
      if (!state.libraryId && (Object.keys(state.learning?.cards || {}).length || state.learning?.sessions?.length)) {
        // 新记录可直接取对应的原文。缺路径或目标原题已变时才需要在其他登记中排除冲突。
        const referenced = new Set((state.learning.sessions || []).map(s => s.notePath))
        let checkAll = false
        for (const [id, info] of Object.entries(state.learning.cards || {})) {
          if (!info.notePath || (info.notePath === notePath && !owners.has(id))) checkAll = true
          referenced.add(info.notePath)
        }
        for (const other of allRegistered) {
          if (other.notePath === notePath || (!checkAll && !referenced.has(other.notePath))) continue
          if (!validRegistration(other, config.noteRoot))
            fail('card-progress-conflict', '无法核对其他笔记的登记，已停止删除。请到「数据与恢复」检查原文')
          const file = await read(other.notePath)
          if (file.code === 'not-found') continue
          if (!file.ok || !matchesNote(file.text, other, { strict: true }))
            fail('card-progress-conflict', '无法核对其他笔记的复习进度，已停止删除。请到「数据与恢复」检查原文')
          for (const { cardId } of readCards(file.text, other)) owners.set(cardId, other.notePath)
        }
        if (!canPurgeCardProgress(state.learning, owners, new Set([notePath])))
          fail('card-progress-conflict', '复习进度与原题无法对应，已停止删除。请恢复含原题的笔记后重新检查')
      }
      async function readTranscript() {
        if (!row.transcriptPath) return null
        if (!transcriptMatches(row, undefined, config.noteRoot) ||
            allRegistered.some(other => other !== row && other.transcriptPath === row.transcriptPath))
          fail('note-transcript-conflict', '字幕登记异常，已停止删除。请核对字幕的路径和归属')
        const file = await read(row.transcriptPath)
        if (file.code === 'not-found') return null
        if (!file.ok || !transcriptMatches(row, file.text, config.noteRoot))
          fail('note-transcript-conflict', '无法确认字幕归属，已停止删除。请检查字幕与同步状态')
        return file.text
      }
      const ownedTranscriptText = await readTranscript()
      const ownedTranscriptPath = ownedTranscriptText === null ? '' : row.transcriptPath
      let backupDir
      try {
        backupDir = await backupDeletedBundle(config.stateDir, {
          row, noteText, transcriptPath: ownedTranscriptPath, transcriptText: ownedTranscriptText,
        })
      } catch {
        fail('note-backup-failed', '未能完成本机备份，已停止删除。请检查磁盘空间和写入权限')
      }
      if (await readTranscript() !== ownedTranscriptText)
        fail('note-changed', '备份期间字幕发生变化，请重新核对')
      try {
        await deleteVaultFile({ vaultPath, relPath: row.notePath, expectedText: noteText })
      } catch {
        fail('note-changed', '原文已变动或无法删除，已保留登记和字幕。请重新核对')
      }
      if (ownedTranscriptPath) {
        try {
          await deleteVaultFile({ vaultPath, relPath: ownedTranscriptPath, expectedText: ownedTranscriptText })
        } catch {
          fail('note-delete-interrupted', '原文已移除，字幕未能删除。请保留本机备份 backups/deleted/' + basename(backupDir) + ' 并重新核对')
        }
      }
      retest.forget(notePath)
      purgeNoteFromState(state, row, { cardIds, markIgnored: true })
      persistState()
      await rebuild()
      return {
        ok: true,
        deleted: notePath,
        backup: basename(backupDir),
        transcriptDeleted: Boolean(ownedTranscriptPath),
      }
    }
    if (action === 'restore' || action === 'remove') {
      const removed = { ...state.removed }
      if (action === 'remove') {
        const row = find(notePath)
        removed[notePath] = { ...row, removedAt: Date.now() }
      } else {
        if (!Object.hasOwn(removed, notePath)) throw new Error('没有找到移出记录')
        await readRegistered(vaultPath, removed[notePath])
        delete removed[notePath]
      }
      saveField('removed', removed)
      if (action === 'remove') retest.forget(notePath)
    } else {
      const row = find(notePath)
      const text = await readRegistered(vaultPath, row)
      if (args.hash && digest(text) !== args.hash) throw new Error('笔记已经变动，请重新查看')
      if (action === 'reflection') {
        const learning = structuredClone(state.learning || {})
        const info = ((learning.notes ||= {})[noteKey(row)] ||= {})
        info.thoughtDays = [...new Set([...(info.thoughtDays || []), dateKey()])]
        await edits.commit(row, text, reflection(text, args.text), row, '写下想法', { learningAfter: learning })
        return { ok: true }
      } else if (action === 'subject') {
        const { next, record } = changeSubject(text, row, String(args.subject || '').trim(), config)
        await edits.commit(row, text, next, record, '调整学科')
      } else if (action === 'restore-version') {
        const item = await versions.read(row, args.id)
        const next = restoreContent(text, item, row)
        await edits.commit(
          row,
          text,
          next,
          { ...item.row, review: row.review, transcriptPath: row.transcriptPath },
          '版本回退'
        )
      } else if (action === 'repair') await supplemental(row, args, text)
      else throw new Error('未知修改操作')
    }
    await rebuild()
    return { ok: true }
  }

  async function write(action, args = {}, draft) {
    const stage = (key, value) => {
      if (draft) draft[key] = value
      else saveField(key, value)
    }
    writable()
    if (action === 'feedback' || action === 'grade') {
      const card =
        action === 'grade' ? (await pool([find(args.notePath)])).find((c) => c.cardId === args.cardId) : null
      const learning = structuredClone(state.learning || {})
      const result = action === 'grade' ? grade(card, learning, args) : feedback(getHistory(), learning, args)
      stage('learning', learning)
      return result
    }
    if (action === 'preferences') {
      if (!['smart', 'authors', 'manual'].includes(args.mode)) throw new Error('收录方式无效')
      const authors = (args.authors || []).map((v) => String(v).trim()).filter(Boolean)
      if (args.mode === 'authors' && !authors.length) throw new Error('请先填写指定作者')
      const wasAllowed = captureAllowed()
      saveField('preferences', { mode: args.mode, authors, muted: (args.muted || []).map(String) })
      const allowed = captureAllowed()
      if (wasAllowed !== allowed) onCaptureChange?.(allowed)
      return prefs()
    }
    if (['retest-add', 'retest-answer', 'retest-clear'].includes(action)) return retest.run(action, args)
    if (action === 'alias') {
      const aliases = { ...state.subjectAliases }
      const from = String(args.from || '').replace(/\s+/g, '')
      if (from.length < 2 || from in Object.prototype) throw new Error('学科名无效')
      if (args.to) {
        if (!Object.hasOwn(state.subjects, args.to) || args.to === from || aliases[args.to])
          throw new Error('请选择不同的已有学科')
        aliases[from] = args.to
      } else delete aliases[from]
      stage('subjectAliases', aliases)
      return { ok: true }
    }
    if (action === 'repair') {
      const row = find(args.notePath)
      const platform = ['transcript', 'timeline'].includes(args.part)
      if (!args.apply) return { title: row.title, platform, model: !platform, part: args.part }
      if (platform || args.part === 'summary') {
        await readRegistered(vaultPath, row, { strict: true })
        const source = await archiveFor(vaultPath, row, { strict: true })
        if (args.part === 'transcript' && source?.text) throw new Error('已有字幕，已保留原件')
        if (args.part === 'timeline' && source?.timed) throw new Error('已有时间轴，已保留原件')
        return repair(row, args.part)
      }
    }
    if (action === 'comparison') {
      const rows = (args.notePaths || []).map(find)
      const answer = String(args.answer || '').trim()
      if (
        !answer ||
        answer.length > 12000 ||
        /<!--|-->/.test(answer) ||
        rows.length < 2 ||
        rows.length > 5 ||
        new Set(args.notePaths).size !== rows.length
      )
        throw new Error('对照内容无效')
      const text = ['# 对照阅读', ...rows.map(noteLink), '', answer].join('\n')
      return writeWeeklyReview({
        vaultPath,
        noteRoot: config.noteRoot,
        label: dateKey() + '-对照-' + digest(text).slice(0, 10),
        markdown: autoBlock(text),
      })
    }
    if (action === 'save-recap') {
      const r = await periodReview(getHistory(), state.learning || {}, args)
      const lines = [
        '# ' + r.label + ' · 拾影回顾',
        '',
        r.rows.length + ' 篇新笔记，重温 ' + r.revisited.length + ' 篇，答题 ' + r.attempts + ' 次。',
        '',
      ]
      const answer = String(args.answer || '').trim()
      if (answer.length > 12000 || /<!--|-->/.test(answer)) throw new Error('请检查回顾内容')
      if (
        answer &&
        (!r.picks.length || JSON.stringify(args.notePaths) !== JSON.stringify(r.picks.map((p) => p.notePath)))
      )
        throw new Error('回顾内容已变，请重新生成')
      if (answer) lines.push('## 深入回顾 · 模型整理', '', answer, '')
      if (r.newSubjects.length) lines.push('新接触的领域　' + r.newSubjects.join('、'), '')
      if (r.concepts.length)
        lines.push('反复遇见　' + r.concepts.map(([k, n]) => k + ' × ' + n).join('、'), '')
      if (r.picks.length)
        lines.push('## 值得记住', '', ...r.picks.map((p) => '- ' + noteLink(p) + '　' + p.summary), '')
      if (r.back) lines.push('## 以前也看过', '', noteLink(r.back) + '　' + r.back.summary, '')
      if (r.connections.length)
        lines.push(
          '## 跨学科联系',
          '',
          ...r.connections.map((c) => '- ' + c.from + ' → ' + noteLink(c) + '　' + c.reason),
          ''
        )
      if (r.revisited.length) lines.push('## 重温过', '', ...r.revisited.map((p) => '- ' + noteLink(p)), '')
      if (r.thoughts.length)
        lines.push(
          '## 我的想法',
          '',
          ...r.thoughts.map((t) => '- ' + t.date + ' ' + noteLink(t) + '　' + t.text),
          ''
        )
      if (r.rows.length) lines.push('## 全部收录', '', ...r.rows.map((p) => '- ' + noteLink(p)))
      const label = r.label + (answer ? '-深入回顾-' + digest(answer).slice(0, 10) : '-个人回顾')
      return writeWeeklyReview({
        vaultPath,
        noteRoot: config.noteRoot,
        label,
        markdown: autoBlock(lines.join('\n')),
      })
    }
    return submit(async () => {
      try {
        return await edit(action, args)
      } finally {
        menuCards.invalidate(args.notePath)
      }
    })
  }
  return {
    read,
    write,
    menu,
    prefs,
    recover: edits.recover,
    forgetRetest: retest.forget,
    invalidateMenu: menuCards.invalidate,
    hydratedRows,
    async knowledgeDiffCandidates(notePath) {
      const hydrated = await hydratedRows(getHistory())
      const view = hydrated.find((item) => item.notePath === notePath)
      return view ? knowledgeDiffCandidates(view, hydrated) : []
    },
  }
}
