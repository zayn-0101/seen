// 内容类型判定：结构证据 → 固定决策表；不依赖评分权重。
// 纯函数、无 IO，供 analyze / render / note-content 共用。

import { CONTENT_TYPES, TEMPLATE_RENDER_ORDER, isContentType } from './note-content.js'

export { isContentType }

export const STRUCTURE_EVIDENCE_KEYS = Object.freeze([
  'followsRealPeople',
  'interviewQA',
  'stepByStep',
  'productEvaluation',
  'authorArgument',
  'explainsMechanism',
  'chronologicalEvents',
  'courseSeries'
])

export const EVIDENCE_LABELS = Object.freeze({
  followsRealPeople: '持续跟拍真实人物与事件',
  interviewQA: '两人以上提问回答',
  stepByStep: '手把手操作步骤',
  productEvaluation: '只评具体产品/服务',
  authorArgument: '作者判断是内容主体',
  explainsMechanism: '解释知识、机制或辟谣',
  chronologicalEvents: '按时间顺序记录事件',
  courseSeries: '系列课程或成套教学'
})

const TEMPLATE_RENDER_SET = new Set(TEMPLATE_RENDER_ORDER)

const TYPE_RELATED_KEYS = Object.freeze({
  documentary: ['followsRealPeople', 'chronologicalEvents', 'interviewQA'],
  interview: ['interviewQA', 'followsRealPeople'],
  tutorial: ['stepByStep', 'courseSeries'],
  review: ['productEvaluation'],
  opinion: ['authorArgument', 'explainsMechanism'],
  science: ['explainsMechanism', 'authorArgument'],
  course: ['courseSeries', 'stepByStep'],
  other: []
})

const TYPE_MAIN_KEY = Object.freeze({
  documentary: 'followsRealPeople',
  interview: 'interviewQA',
  tutorial: 'stepByStep',
  review: 'productEvaluation',
  opinion: 'authorArgument',
  science: 'explainsMechanism',
  course: 'courseSeries',
  other: ''
})

function cleanText(value, max = 80) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 归一模型给出的结构证据。
 * 缺失 / null / 非对象 / 没有任何已识别 key → null（表示“这次没有证据”，调用方回退模型结果）。
 * 有已识别 key → 返回完整 8 项，每项 { present, evidence }。
 */
export function normalizeStructureEvidence(raw) {
  if (raw === null || raw === undefined || raw === '') return null
  let value = raw
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (!isPlainObject(value)) return null
  const knownKeys = STRUCTURE_EVIDENCE_KEYS.filter((key) => Object.prototype.hasOwnProperty.call(value, key))
  if (!knownKeys.length) return null
  const result = {}
  for (const key of STRUCTURE_EVIDENCE_KEYS) {
    const item = value[key]
    let evidence = ''
    let present = false
    if (isPlainObject(item)) {
      evidence = cleanText(item.evidence ?? item.detail ?? item.reason ?? item.note, 40)
      present = item.present === true && Boolean(evidence)
    } else if (typeof item === 'string') {
      evidence = cleanText(item, 40)
      present = Boolean(evidence)
    }
    result[key] = { present, evidence }
  }
  return result
}

/**
 * 固定决策表。lockedContentType 是用户锁定；genre 是平台 PGC 分类；
 * evidence 为 null 时返回 null，让调用方沿用模型自己的 contentType。
 */
export function decideContentType({ lockedContentType = '', genre = '', evidence = null } = {}) {
  const locked = String(lockedContentType ?? '').trim()
  if (locked && isContentType(locked)) {
    return { contentType: locked, typeConfidence: null, typeReason: '用户锁定', contentTypeSource: 'user' }
  }
  if (String(genre ?? '').trim() === 'documentary') {
    return { contentType: 'documentary', typeConfidence: 0.95, typeReason: '平台标注纪录片', contentTypeSource: 'platform' }
  }
  if (!evidence) return null

  const has = (key) => evidence[key]?.present === true
  let contentType = 'other'
  if (has('courseSeries')) contentType = 'course'
  else if (has('productEvaluation')) contentType = 'review'
  else if (has('stepByStep')) contentType = 'tutorial'
  else if (has('interviewQA') && !has('chronologicalEvents')) contentType = 'interview'
  else if (has('followsRealPeople') && has('chronologicalEvents')) contentType = 'documentary'
  else if (has('interviewQA')) contentType = 'interview'
  else if (has('followsRealPeople')) contentType = 'documentary'
  else if (has('explainsMechanism')) contentType = 'science'
  else if (has('authorArgument')) contentType = 'opinion'

  const related = TYPE_RELATED_KEYS[contentType] || []
  const relatedCount = related.filter(has).length
  const typeConfidence = contentType === 'other' ? 0.4 : (relatedCount >= 2 ? 0.8 : 0.6)
  const mainKey = TYPE_MAIN_KEY[contentType]
  const reasonKey = (mainKey && has(mainKey)) ? mainKey : related.find(has)
  const typeReason = reasonKey ? EVIDENCE_LABELS[reasonKey] : (contentType === 'other' ? '没有足够结构证据' : '按结构证据判断')
  return { contentType, typeConfidence, typeReason, contentTypeSource: 'evidence' }
}

/** 从 template 派生可渲染的结构块；不持久化 traits。 */
export function templateTraits(template) {
  if (!isPlainObject(template)) return []
  const traits = []
  for (const key of TEMPLATE_RENDER_ORDER) {
    const value = template[key]
    if (Array.isArray(value) && value.length) traits.push(key)
    if (traits.length >= 3) break
  }
  return traits
}

export function normalizeTraits(value) {
  if (!Array.isArray(value)) return []
  const result = []
  for (const item of value) {
    const key = String(item ?? '').trim()
    if (!TEMPLATE_RENDER_SET.has(key) || result.includes(key)) continue
    result.push(key)
    if (result.length >= 3) break
  }
  return result
}

/** 只挑一个补充 H2：科普优先常见误解，观点/纪录片优先可质疑之处。 */
export function pickSupplement(template, contentType) {
  if (!isPlainObject(template)) return null
  const doubts = Array.isArray(template.doubts) ? template.doubts : []
  const misconceptions = Array.isArray(template.misconceptions) ? template.misconceptions : []
  const type = String(contentType ?? '').trim()
  const order = type === 'science' ? ['misconceptions', 'doubts'] : ['doubts', 'misconceptions']
  for (const key of order) {
    const items = key === 'doubts' ? doubts : misconceptions
    if (!items.length) continue
    return {
      key,
      title: key === 'doubts' ? '可质疑之处' : '常见误解',
      items
    }
  }
  return null
}
