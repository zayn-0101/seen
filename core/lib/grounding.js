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
 * 短缩写允许相邻字支持。外文、数字、译名须确有出处或有明确的原文别名。
 */
export function isGroundedEntity(value, source, support = '') {
  if (isGrounded(value, source)) return true
  const needle = normalizeGroundingText(value)
  if (!needle) return false
  if (/[a-z0-9]/i.test(needle)) return false
  if (isMostlyLatin(source)) return hasSupportingPhrase(support, source)
  const chars = hanChars(needle)
  if (chars.length === 2) return hasOrderedWindow(needle, source)
  return chars.length > 2 && hasSupportingPhrase(support, source) &&
    chars.filter(char => source.includes(char)).length >= Math.ceil(chars.length * 0.75)
}

// 以原句中的完整测量值为准。不能用去掉标点的检索键验证数字。
const measure = /[+-]?\d+(?:\.\d+)?(?:[~至–—-][+-]?\d+(?:\.\d+)?)?(?:%|‰|°C|℃|美元|人民币|千克|公斤|纳米|厘米|毫米|公里|千米|万人|亿元|万元|万|亿|克|米|升|元|岁|倍|年|月|日|小时|分钟|秒|人|份|次|[a-zA-Z]+)?/gu
function measurements(text) {
  return String(text || '').normalize('NFKC').replace(/−/g, '-').replace(/(?<=\d),(?=\d{3}\b)/g, '')
    .replace(/(?<=\d)\s+(?=[%℃°a-zA-Z])/g, '').match(measure) || []
}

export function numericCheck(transcript) {
  const lookup = new Map()
  const raw = String(transcript || '').replace(/^\[\d+:\d+(?::\d+)?\]/gm, '')
  for (const sentence of raw.split(/[，。！？；\n]|,(?!\d)/u)) {
    for (const n of measurements(sentence)) {
      if (!lookup.has(n)) lookup.set(n, [])
      lookup.get(n).push(sentence)
    }
  }
  const groups = /[甲乙丙丁ABCD]组|对照组|实验组|治疗组|安慰剂组|男性|女性/gu
  return (text, context = text) => {
    const labels = String(context || '').match(groups) || []
    return measurements(text).every(n => (lookup.get(n) || []).some(line => labels.every(label => line.includes(label))))
  }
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
 * 摘要、问题、答案、知识点和卡片还需单独检查数值。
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
  if (!String(transcript || timedTranscript).trim() && source.length < 10) {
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
  const raw = transcript || timedTranscript
  const supported = numericCheck(raw)
  const quotes = dropList(summary.quotes, raw, item => item?.text,
    value => !!value && raw.replace(/\s+/g,'').includes(String(value).replace(/\s+/g,'')))
  const numbers = dropList(summary.numbers, raw, item => item,
    item => measurements(item?.value).length && supported(item.value, item.meaning))
  const check = (text) => String(text || '').split(/[，。；！？\n]/).every(part => supported(part))
  const verified = { ...summary }
  for (const key of ['summary','question','answer']) {
    if (summary[key] && !check(summary[key])) {
      ;(dropped.claims ||= []).push(key)
      verified[key] = key === 'summary' ? '摘要中的数字待核对，请查看原文。' : ''
    }
  }
  if (Array.isArray(summary.reviewCards)) verified.reviewCards = summary.reviewCards.filter(card => {
    const valid = check(card.question) && supported(card.answer, card.question + card.answer)
    if (!valid) (dropped.claims ||= []).push('card')
    return valid
  })
  if (Array.isArray(summary.keyPoints)) verified.keyPoints = summary.keyPoints.map(topic => {
    const points = (topic.points || []).filter(point => check(point.text || point))
    if (points.length !== topic.points?.length || !check(topic.title)) (dropped.claims ||= []).push('point')
    return { ...topic, points: check(topic.title) ? points : [] }
  }).filter(topic => topic.points.length)

  dropped.terms = terms.dropped.map((item) => ({ name: item?.name || '' }))
  dropped.resources = resources.dropped.map((item) => ({ name: item?.name || '' }))
  dropped.quotes = quotes.dropped.map((item) => ({ text: item?.text || '' }))
  dropped.numbers = numbers.dropped.map((item) => ({ value: item?.value || '' }))

  return {
    summary: {
      ...verified,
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
