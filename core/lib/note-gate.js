/**
 * 非知识视频的纯函数判定。
 *
 * 只做平台元数据层和模型三态层的决策，不读文件、不调用模型。
 * 具体的分类提示词、抓取顺序和状态生命周期分别在 analyze/index/bilibili/youtube 中处理。
 */

export const NOTE_GATE = Object.freeze({ AUTO: 'auto', SKIP: 'skip', PENDING: 'pending' })

export const METADATA_GATE = Object.freeze({ ALLOW: 'allow', REVIEW: 'review', SKIP: 'skip' })

export const PENDING_REASONS = Object.freeze({
  UNCERTAIN: 'uncertain-model',
  REVIEW: 'review-uncertain',
  NO_TRANSCRIPT: 'review-no-transcript',
})

// 只覆盖音乐/娱乐/鬼畜父区里常见的叶子分区。tname 为空时用 tid 兜底。
// B 站叶子 tid 不是父分区 rid；父分区 rid 3/5/119 不能拿来和 tid 比较。
export const BILIBILI_ENTERTAINMENT_TIDS = Object.freeze(new Set([
  // 音乐（3）
  '28', '29', '30', '31', '59', '130', '193', '243', '244', '265', '266', '267',
  // 娱乐（5）
  '71', '137', '241', '242', '262', '263', '264',
  // 鬼畜（119）
  '22', '26', '126', '127', '216',
]))

// 教程类叶子：即使 tname 为空，也不能按纯娱乐硬跳过，必须进入 review。
export const BILIBILI_REVIEW_TIDS = Object.freeze(new Set(['127', '244']))

export const BILIBILI_ENTERTAINMENT_NAMES = Object.freeze(new Set([
  '翻唱', '演奏', '乐评盘点', 'MV', '音乐综合', 'AI音乐', 'VOCALOID·UTAU', '音乐现场',
  '原创音乐', '三次元音乐', '古风音乐', '音乐粉丝饭拍', '电台', '音乐教学',
  '明星综合', '娱乐杂谈', '娱乐粉丝创作', '粉丝创作', '综艺', 'CP安利', '颜值安利', '娱乐资讯',
  '鬼畜调教', '鬼畜剧场', '人力VOCALOID', '音MAD', '教程演示',
]))

// 中英双语；大小写不敏感。标记只决定“是否值得再抓字幕确认”，不直接判知识。
export const KNOWLEDGE_MARKERS = Object.freeze([
  '旅行', '见闻', '经历', '经验', '人物', '访谈录', '纪录', '文化', '赏析', '游记', '故事背后', '机制', 'travel', 'journey', 'experience',
  '教学', '讲解', '乐理', '音乐史', '纪录片', '访谈', '科普', '原理', '评测',
  '教程', '课程', '入门', '分析', '解析', '拆解', '编曲', '和声', '混音', '母带',
  '唱法', '练习', '训练', '干货', '指南', '方法', '技巧', '课堂', '讲座', '音乐制作',
  '乐评', '盘点', '赏析', '如何', '怎么', '为什么',
  'theory', 'tutorial', 'lesson', 'learn', 'explained', 'documentary', 'interview',
  'review', 'analysis', 'history', 'technique', 'masterclass', 'course', 'guide',
  'breakdown', 'lecture', 'how to',
])

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export function normalizeCategories(value) {
  const list = Array.isArray(value) ? value : (value ? [value] : [])
  return [...new Set(list.map((item) => cleanText(String(item ?? ''))).filter(Boolean).map((item) => item.toLowerCase()))]
}

export function hasKnowledgeMarker(...values) {
  const text = values.map((value) => cleanText(String(value ?? ''))).join(' ').toLowerCase()
  if (!text) return false
  return KNOWLEDGE_MARKERS.some((marker) => text.includes(marker.toLowerCase()))
}

function bilibiliCategoryId(categoryId) {
  return cleanText(String(categoryId ?? '')).replace(/[^0-9]/g, '')
}

function isBilibiliEntertainment(categoryId, category) {
  const id = bilibiliCategoryId(categoryId)
  if (id && BILIBILI_ENTERTAINMENT_TIDS.has(id)) return true
  const name = cleanText(category)
  if (!name) return false
  if (BILIBILI_ENTERTAINMENT_NAMES.has(name)) return true
  return false
}

function isYoutubeMusic(categories) {
  return normalizeCategories(categories).some((item) => item === 'music' || item.includes('music'))
}

/**
 * 平台元数据门控。
 * - skip：明确娱乐，自动模式可以直接跳过；
 * - review：分区像娱乐，但标题/简介/标签有知识信号，需要抓字幕后确认；
 * - allow：不命中平台娱乐分区，按模型三态继续。
 */
export function metadataNoteGate({ source = '', categoryId = '', category = '', categories = null, title = '', desc = '', tags = [] } = {}) {
  const normalizedSource = cleanText(String(source)).toLowerCase()
  const id = bilibiliCategoryId(categoryId)
  const cleanCategory = cleanText(category)
  const marker = hasKnowledgeMarker(title, desc, Array.isArray(tags) ? tags.join(' ') : tags, cleanCategory)
  let entertainment = false
  let reviewTid = false

  if (normalizedSource === 'youtube') {
    entertainment = isYoutubeMusic(categories)
  } else if (normalizedSource === 'bilibili') {
    entertainment = isBilibiliEntertainment(categoryId, cleanCategory)
    reviewTid = Boolean(id && BILIBILI_REVIEW_TIDS.has(id))
  }

  // B 站 view 失败、search 又没带分区时，不能把未知分区当成 allow；
  // 先按 review 走完分类，避免音乐区视频被静默整理。
  const categoryUnknown = normalizedSource === 'bilibili' && !cleanCategory && !id
  if (!entertainment && !reviewTid) {
    if (categoryUnknown) return { decision: METADATA_GATE.REVIEW, reason: 'category-unknown', marker }
    return { decision: METADATA_GATE.ALLOW, reason: 'not-entertainment', marker: false }
  }
  if (reviewTid || marker) return { decision: METADATA_GATE.REVIEW, reason: reviewTid ? 'tutorial-partition' : 'entertainment-with-knowledge-marker', marker: true }
  return { decision: METADATA_GATE.SKIP, reason: 'platform-entertainment', marker: false }
}

/**
 * 模型三态决策。true 一律 auto，false 一律 skip；只有 null/缺失才 pending。
 * confidence 只记录，不作为未校准的硬门槛。
 */
export function classifyNoteDecision({ isCourse = null, confidence = null, metadataGate = METADATA_GATE.ALLOW } = {}) {
  if (metadataGate === METADATA_GATE.SKIP) {
    return { decision: NOTE_GATE.SKIP, reason: 'platform-entertainment' }
  }
  if (isCourse === false) {
    return { decision: NOTE_GATE.SKIP, reason: 'model-non-knowledge' }
  }
  if (isCourse === true) {
    return { decision: NOTE_GATE.AUTO, reason: 'model-knowledge' }
  }
  return {
    decision: NOTE_GATE.PENDING,
    reason: metadataGate === METADATA_GATE.REVIEW ? PENDING_REASONS.REVIEW : PENDING_REASONS.UNCERTAIN,
    confidence: Number.isFinite(Number(confidence)) ? Number(confidence) : null,
  }
}
