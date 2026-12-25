/**
 * seen-core · 知识库页面重建
 *
 * 把 state 里的历史记录重新渲染成索引、概念页、主题综述、学科手册与总览。
 * 服务、引擎与 scripts/maintain-vault.mjs 共用这一份实现。
 */

import {
  updateOverview,
  markInactiveKnowledgePages,
  subjectManualRelPath,
  updateSubjectManual,
  writeConceptIndexNote,
  writeConceptPage,
  writeIndexNote,
  writeTagIndexNote,
  writeTopicPage,
} from './obsidian.js'
import { normalizeNoteLayout } from './paths.js'
import { buildConceptIndexMarkdown, buildIndexMarkdown, buildTagIndexMarkdown } from './index-note.js'
import { buildConceptIndex } from './concept.js'
import { buildTagIndex } from './tags.js'
import { contentTypeDisplayLabel } from './note-content.js'
import { detectSource, videoIdentity } from './source.js'
import { buildConceptPageMarkdown, buildTopicPageMarkdown, collectConceptPages, collectTopicPages } from './topic-pages.js'

/** 把 state.subjects 摊平成 history 行；字段与 engine.getHistory() 保持一致。 */
export function buildHistoryFromState(state) {
  const rows = []
  for (const [subject, data] of Object.entries(state?.subjects || {})) {
    if (!Array.isArray(data?.videos)) continue
    for (const video of data.videos) {
      if (!video || typeof video !== 'object') continue
      if (state.removed?.[video.notePath]) continue
      rows.push({
        chapters: video.chapters,
        cid: video.cid,
        publishedAt: video.publishedAt,
        status: video.status,
        proofread: video.proofread,
        noteTags: video.noteTags,
        subject,
        title: video.title,
        source: video.source || detectSource({ url: video.url }) || (video.bvid ? 'bilibili' : ''),
        page: Number(video.page) || undefined,
        bvid: video.bvid || '',
        videoId: video.videoId || '',
        url: video.url || '',
        author: video.author || '',
        notePath: video.notePath || '',
        transcriptPath: video.transcriptPath || '',
        summary: video.summary || '',
        question: video.question || '',
        answer: video.answer || '',
        keywords: video.keywords || [],
        concepts: Array.isArray(video.concepts) ? video.concepts : [],
        conceptDetails: Array.isArray(video.conceptDetails) ? video.conceptDetails : [],
        terms: Array.isArray(video.terms) ? video.terms : [],
        template: video.template && typeof video.template === 'object' ? video.template : {},
        tags: (Array.isArray(video.tags) ? video.tags : []).filter((tag) => !String(tag ?? '').startsWith('类型/')),
        contentType: video.contentType || '',
        contentTypeDisplay: video.contentType ? contentTypeDisplayLabel(video.contentType) : '',
        contentTypeLocked: video.contentTypeLocked === true,
        contentTypeSource: video.contentTypeSource || 'model',
        typeConfidence: video.typeConfidence ?? null,
        typeReason: video.typeReason || '',
        category: video.category || '',
        qualityReasons: video.qualityReasons || [],
        quality: Number(video.quality) || 0,
        review: video.review && typeof video.review === 'object' ? video.review : null,
        createdAt: video.createdAt || 0,
      })
    }
  }
  rows.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  return rows
}

/** 历史重复项仅列出同一平台身份下的不同文件。 */
export function findDuplicateVideos(history) {
  const groups = new Map()
  for (const row of history) {
    const identity = videoIdentity(row)
    const notePath = String(row.notePath || '').trim().replaceAll('\\', '/').replace(/^\.\//, '')
    if (!identity || !notePath) continue
    if (!groups.has(identity)) groups.set(identity, new Map())
    groups.get(identity).set(notePath, { subject: row.subject, title: row.title, notePath })
  }
  return [...groups].filter(([, notes]) => notes.size > 1)
    .map(([identity, notes]) => ({ identity, notes: [...notes.values()] }))
}

/** 学科手册需要的精简字段。 */
export function videosForManual(state, subject) {
  const videos = state?.subjects?.[subject]?.videos
  if (!Array.isArray(videos)) return []
  return videos.filter(video => video && typeof video === 'object' && video.status !== 'failed' && !state.removed?.[video.notePath]).map((video) => ({
    title: video.title,
    bvid: video.bvid || '',
    notePath: video.notePath,
    summary: video.summary || '',
    concepts: Array.isArray(video.concepts) ? video.concepts : [],
    terms: video.quality !== 1 && Array.isArray(video.terms) ? video.terms : [],
    template: video.quality !== 1 && video.template && typeof video.template === 'object' ? video.template : {},
    question: video.question || '',
    answer: video.answer || '',
    createdAt: video.createdAt || Date.now(),
  }))
}

export const manualPathKey = rel => rel.replaceAll('\\', '/').split('/').filter(part => part && part !== '.')
  .join('/').normalize('NFC').toLowerCase()

/** 按全部登记识别冲突，局部重建也不能占用未选中学科的路径。只做内存计算。 */
function planManuals({ state, noteRoot, layout, manualSubjects }) {
  const selected = manualSubjects && new Set(manualSubjects)
  if (selected?.size === 0) return []
  const current = normalizeNoteLayout(layout)
  const owners = new Map()
  const plans = new Map()
  const notes = new Set()
  for (const [subject, data] of Object.entries(state?.subjects || {})) {
    const registered = Array.isArray(data?.videos)
    if (registered) {
      for (const video of data.videos) {
        if (typeof video?.notePath === 'string') notes.add(manualPathKey(video.notePath))
      }
    }
    const include = registered && subject.trim() !== '' && (!selected || selected.has(subject))
    const videos = include ? videosForManual(state, subject) : []
    for (const target of ['structured', 'flat']) {
      const key = manualPathKey(subjectManualRelPath({ noteRoot, subject, layout: target }))
      owners.set(key, (owners.get(key) || 0) + 1)
      if (!include) continue
      const existingOnly = target !== current || !videos.length
      // 一个冲突路径只提示一次。若有一方需要新建，路径尚不存在时也要提示。
      if (!plans.has(key) || !existingOnly) plans.set(key, { subject, videos, layout: target, existingOnly })
    }
  }
  return [...plans].map(([key, plan]) => ({ ...plan, pathConflict: owners.get(key) > 1 || notes.has(key) }))
}

/** 按同一份历史快照写入三份索引，供全量重建与重打标签共用。 */
export async function writeKnowledgeIndexes({ vaultPath, noteRoot, history }) {
  // 索引是派生视图：失败记录仍留在 state 的登记里供维修，但不能进入索引。
  const visible = history.filter(video => video?.status !== 'failed')
  const results = [
    await writeIndexNote({ vaultPath, noteRoot, markdown: buildIndexMarkdown(visible, { noteRoot }) }),
    await writeConceptIndexNote({ vaultPath, noteRoot, markdown: buildConceptIndexMarkdown(buildConceptIndex(visible), { noteRoot }) }),
    await writeTagIndexNote({ vaultPath, noteRoot, markdown: buildTagIndexMarkdown(buildTagIndex(visible), { noteRoot }) }),
  ]
  return results.map(result => result.pageIssue).filter(Boolean)
}

export function pageWarning(issues) {
  if (!issues?.length) return ''
  return issues.length + ' 个页面未更新，已保留原件。' + issues[0].relPath + '（' + issues[0].message + '）'
}

/** 维护预演和实际重建共用同一份可见内容统计，空手册不计作活跃学科。 */
export function knowledgePageSnapshot(state) {
  const visible = buildHistoryFromState(state).filter(video => video.status !== 'failed')
  const countsBySubject = new Map()
  for (const { subject } of visible) countsBySubject.set(subject, (countsBySubject.get(subject) || 0) + 1)
  const activeSubjects = Object.keys(state?.subjects || {}).filter(name => countsBySubject.has(name))
    .map(name => ({ name, count: countsBySubject.get(name) }))
  const conceptPages = collectConceptPages(visible)
  const topicPages = collectTopicPages(visible, { conceptPages })
  const counts = { videos: visible.length, concepts: conceptPages.length, topics: topicPages.length, subjects: activeSubjects.length }
  return { visible, activeSubjects, conceptPages, topicPages, counts }
}

/**
 * 重建全部知识库页面。
 * 页级保护只报告受影响的文件，其他写入异常仍抛给上层。
 */
export async function rebuildKnowledgePages({ vaultPath, noteRoot, state, layout, manualSubjects, log = () => {} } = {}) {
  const { visible, activeSubjects, conceptPages, topicPages, counts } = knowledgePageSnapshot(state)
  const manuals = planManuals({ state, noteRoot, layout, manualSubjects })
  const pageIssues = await writeKnowledgeIndexes({ vaultPath, noteRoot, history: visible })
  const conceptPageNames = new Set()
  for (const page of conceptPages) {
    const result = await writeConceptPage({ vaultPath, noteRoot, name: page.name, markdown: buildConceptPageMarkdown({ ...page, noteRoot }) })
    if (result.pageIssue) pageIssues.push(result.pageIssue)
    else conceptPageNames.add(page.name)
  }
  for (const page of topicPages) {
    // 只链接真实存在的概念页，避免主题页里出现断链
    const concepts = page.concepts.filter((item) => conceptPageNames.has(item.name))
    const result = await writeTopicPage({ vaultPath, noteRoot, name: page.name, markdown: buildTopicPageMarkdown({ ...page, concepts, noteRoot }) })
    if (result.pageIssue) pageIssues.push(result.pageIssue)
  }
  pageIssues.push(...await markInactiveKnowledgePages({ vaultPath, noteRoot, concepts: conceptPages, topics: topicPages }))
  let manualCount = 0
  for (const manual of manuals) {
    const result = await updateSubjectManual({ vaultPath, noteRoot, ...manual })
    if (result?.pageIssue) pageIssues.push({ ...result.pageIssue, subject: manual.subject })
    if (result?.ok) manualCount++
  }
  const overview = await updateOverview({ vaultPath, noteRoot, subjects: activeSubjects, videos: visible, layout })
  if (overview.pageIssue) pageIssues.push(overview.pageIssue)
  log('rebuild.pages videos=' + visible.length + ' concepts=' + conceptPages.length + ' topics=' + topicPages.length + ' manuals=' + manualCount)
  return pageIssues.length ? { ...counts, partial: true, pageIssues } : counts
}
