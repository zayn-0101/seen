/** 把文本归一成可做包含判断的形式：全半角、大小写、标点、空白都不参与比较。 */
export function normalizeGroundingText(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}\p{Z}\s]+/gu, '')
}

function stripTimestamps(value) {
  return String(value || '').replace(/^\[\d{1,3}:\d{2}(?::\d{2})?\]\s*/gm, '')
}

/** 用标题、简介、校对后的纯文本和带时间戳字幕共同做接地依据。 */
export function buildGroundingSource({ title = '', desc = '', transcript = '', timedTranscript = '' } = {}) {
  return normalizeGroundingText([
    title,
    desc,
    transcript,
    stripTimestamps(timedTranscript),
  ].filter(Boolean).join('\n'))
}

export function isGrounded(value, source) {
  const needle = normalizeGroundingText(value)
  if (!needle) return false
  return String(source || '').includes(needle)
}

function isMostlyLatin(source) {
  const latin = (String(source || '').match(/[a-z]/g) || []).length
  const han = (String(source || '').match(/\p{Script=Han}/gu) || []).length
  return latin > han * 2
}

function hanChars(value) {
  return [...new Set([...normalizeGroundingText(value)].filter((char) => /\p{Script=Han}/u.test(char)))]
}

function hasOrderedWindow(value, source, maxGap = 4) {
  const chars = [...normalizeGroundingText(value)]
  if (chars.length !== 2) return false
  const text = String(source || '')
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== chars[0]) continue
    for (let j = i + 1; j <= i + maxGap && j < text.length; j += 1) {
      if (text[j] === chars[1]) return true
    }
  }
  return false
}

/** 解释文字里出现 4 字以上的原文片段，说明这个词有上下文支撑，可放行短词。 */
function hasSupportingPhrase(support, source) {
  const text = normalizeGroundingText(support)
  if (text.length < 4) return false
  for (let size = 6; size >= 4; size -= 1) {
    for (let i = 0; i <= text.length - size; i += 1) {
      if (String(source || '').includes(text.slice(i, i + size))) return true
    }
  }
  return false
}

/**
 * 实体接地：精确命中优先；英文/数字术语和英文素材不硬卡中文译名；
 * 中文实体至少要有部分汉字出现在素材里，两字词要求两个字都出现，避免「泡盛」这类凭空补充。
 */
export function isGroundedEntity(value, source, support = '') {
  if (isGrounded(value, source)) return true
  const needle = normalizeGroundingText(value)
  if (!needle) return false
  if (/[a-z0-9]/i.test(needle)) return true
  if (isMostlyLatin(source)) return true
  if (hasSupportingPhrase(support, source)) return true
  const chars = hanChars(needle)
  if (!chars.length) return true
  // 两字中文词要求两个字在短窗口内按顺序出现（如「双链」可由「双向链接」支撑）；
  // 三字及以上允许部分汉字出现（应对同音错字/译名）。
  if (chars.length === 2) return hasOrderedWindow(needle, source)
  return chars.some((char) => String(source || '').includes(char))
}

function dropList(list, source, pick, predicate = isGrounded, supportPick = () => '') {
  const kept = []
  const dropped = []
  for (const item of Array.isArray(list) ? list : []) {
    const value = pick(item)
    if (predicate(value, source, supportPick(item))) kept.push(item)
    else dropped.push(item)
  }
  return { kept, dropped }
}

/**
 * 过滤 summary 里可核验的实体：概念、术语、资源、原话、关键数字。
 * 不碰 summary/question/answer/keyPoints/reviewCards/template 这类改写型内容。
 */
export function groundSummary(summary, { title = '', desc = '', transcript = '', timedTranscript = '' } = {}) {
  const source = buildGroundingSource({ title, desc, transcript, timedTranscript })
  const dropped = {
    concepts: [],
    terms: [],
    resources: [],
    quotes: [],
    numbers: [],
  }
  if (!summary || typeof summary !== 'object') {
    return { summary, dropped, grounded: false, sourceLength: source.length }
  }
  if (source.length < 10) {
    return { summary, dropped, grounded: false, sourceLength: source.length }
  }

  const concepts = []
  for (const concept of Array.isArray(summary.concepts) ? summary.concepts : []) {
    const aliases = (Array.isArray(concept?.aliases) ? concept.aliases : [])
      .filter((alias) => isGrounded(alias, source))
    if (isGroundedEntity(concept?.name, source, concept?.brief) || aliases.length) {
      concepts.push({ ...concept, aliases })
    } else {
      dropped.concepts.push({ name: concept?.name || '' })
    }
  }

  const terms = dropList(summary.terms, source, (item) => item?.name, isGroundedEntity, (item) => item?.definition)
  const resources = dropList(summary.resources, source, (item) => item?.name)
  const quotes = dropList(summary.quotes, source, (item) => item?.text)
  const numbers = dropList(summary.numbers, source, (item) => item?.value)

  dropped.terms = terms.dropped.map((item) => ({ name: item?.name || '' }))
  dropped.resources = resources.dropped.map((item) => ({ name: item?.name || '' }))
  dropped.quotes = quotes.dropped.map((item) => ({ text: item?.text || '' }))
  dropped.numbers = numbers.dropped.map((item) => ({ value: item?.value || '' }))

  return {
    summary: {
      ...summary,
      concepts,
      terms: terms.kept,
      resources: resources.kept,
      quotes: quotes.kept,
      numbers: numbers.kept,
    },
    dropped,
    grounded: true,
    sourceLength: source.length,
  }
}

export function countDropped(dropped) {
  if (!dropped || typeof dropped !== 'object') return 0
  return Object.values(dropped).reduce((total, list) => total + (Array.isArray(list) ? list.length : 0), 0)
}
