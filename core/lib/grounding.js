// 接地（grounding）：把生成内容中可核验的实体、数字和原话对照回原始字幕。
// 纯函数、无 IO。原始字幕/转写原文是数字与原话的唯一依据；带定位的已应用校对 span
// 只能补充专名、术语和别名的文字证据，不能为数字作证。

export function normalizeGroundingText(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}\p{Z}\s]+/gu, '')
}

function stripTimestamps(value) {
  return String(value || '').replace(/^\[\d{1,3}:\d{2}(?::\d{2})?\]\s*/gm, '')
}

/** 用标题、简介、原文字幕和带时间戳字幕共同做实体接地依据。 */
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

// ---------------------------------------------------------------------------
// 数字：原文中的阿拉伯数字/中文数词、百分比、单位、日期、组别和方向
// ---------------------------------------------------------------------------

const CN_DIGITS = {
  零: 0, 〇: 0, 一: 1, 壹: 1, 二: 2, 贰: 2, 两: 2, 兩: 2, 三: 3, 叁: 3,
  四: 4, 肆: 4, 五: 5, 伍: 5, 六: 6, 陆: 6, 七: 7, 柒: 7, 八: 8, 捌: 8,
  九: 9, 玖: 9,
}
const CN_SMALL_UNITS = { 十: 10, 拾: 10, 百: 100, 佰: 100, 千: 1000, 仟: 1000 }
const CN_BIG_UNITS = { 万: 10000, 万: 10000, 亿: 100000000, 億: 100000000 }

function parseChineseNumber(raw) {
  const text = String(raw || '').trim()
  if (!text) return null
  const [integerPart, fractionPart = ''] = text.split('点')
  if (!integerPart && !fractionPart) return null
  let total = 0
  let section = 0
  let number = 0
  let any = false
  for (const ch of integerPart) {
    if (Object.prototype.hasOwnProperty.call(CN_DIGITS, ch)) {
      number = CN_DIGITS[ch]
      any = true
    } else if (Object.prototype.hasOwnProperty.call(CN_SMALL_UNITS, ch)) {
      section += (number || 1) * CN_SMALL_UNITS[ch]
      number = 0
      any = true
    } else if (Object.prototype.hasOwnProperty.call(CN_BIG_UNITS, ch)) {
      section = (section + number) * CN_BIG_UNITS[ch]
      total += section
      section = 0
      number = 0
      any = true
    } else {
      return null
    }
  }
  let value = total + section + number
  if (fractionPart) {
    let frac = ''
    for (const ch of fractionPart) {
      if (!Object.prototype.hasOwnProperty.call(CN_DIGITS, ch)) return null
      frac += String(CN_DIGITS[ch])
    }
    if (frac) value += Number('0.' + frac)
  }
  return any ? value : null
}

const NUM_UNIT_SOURCE = '%|％|‰|°C|℃|°|美元|人民币|千克|公斤|纳米|厘米|毫米|公里|千米|万人|亿元|万元|万|亿|克|米|升|元|岁|倍|年|月|日|小时|分钟|秒|人|份|次|个|条|页|字|周|天|度|kg|km|cm|mm|ml|mL|GB|MB|Hz|hz'
const ARABIC_NUM = '[+-]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?'
const DATE_RE = /(?<!\d)(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)|(\d{4})年(\d{1,2})月(\d{1,2})日/g
const TIME_RE = /\d{1,3}:\d{2}(?::\d{2})?/g
const ID_RE = /[A-Za-z][A-Za-z0-9]*(?:[-.][A-Za-z0-9]+)+/g
const CN_PERCENT_RE = /百分之\s*([0-9]+(?:\.[0-9]+)?|[零〇一二三四五六七八九两十百千万亿点]+)/g
const CN_NUMBER_RE = /[零〇一二三四五六七八九十百千万亿两壹贰叁肆伍陆柒捌玖拾佰仟]+(?:点[零〇一二三四五六七八九]+)?/g
const ARABIC_RE = new RegExp('(?<![A-Za-z0-9_])(' + ARABIC_NUM + ')\\s*(' + NUM_UNIT_SOURCE + '|[A-Za-z]+)?', 'g')
const GROUP_RE = /(?:第?\s*[甲乙丙丁A-Da-d]组|对照组|实验组|试验组|治疗组|安慰剂组|男性|女性|成人组|儿童组)/g
const UP_WORDS = ['上升', '上涨', '增长', '提高', '增加', '升高', '提升', '扩大', '多于', '大于', '超过', '高出', '增至', '升至']
const DOWN_WORDS = ['下降', '下跌', '减少', '降低', '缩小', '低于', '小于', '不足', '降至', '跌至', '下滑']
const NEG_WORDS = ['没有', '没', '非', '不', '未', '无法', '并无']

function normalizeUnit(raw) {
  let unit = String(raw || '').normalize('NFKC').trim().toLowerCase()
  cell: {
    if (!unit) return ''
    if (unit === '％') unit = '%'
    if (unit === '℃') unit = '°c'
    if (unit === '摄氏度' || unit === '°c') unit = '°c'
  }
  return unit
}

function scaleUnit(value, unit) {
  let v = value
  let u = unit
  for (const [suffix, scale] of [['亿元', 100000000], ['万元', 10000], ['万人', 10000], ['亿', 100000000], ['万', 10000]]) {
    if (u === suffix) { v *= scale; u = suffix === '亿元' ? '元' : suffix === '万元' ? '元' : suffix === '万人' ? '人' : ''; break }
  }
  return { value: v, unit: u }
}

function numericToken(raw, value, unit, kind, start, end) {
  const scaled = scaleUnit(value, normalizeUnit(unit))
  return { raw: String(raw), value: scaled.value, unit: scaled.unit, kind, start, end }
}

/** 抽出文本里的数值主张（只用于比较，不做自然语言理解）。 */
export function extractNumericClaims(value) {
  let text = String(value || '').normalize('NFKC').replace(/−/g, '-').replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, '')
  const masked = text.split('')
  const tokens = []
  const mask = (start, end, token) => { for (let i = start; i < end; i += 1) masked[i] = ' '; if (token) tokens.push(token) }
  for (const m of text.matchAll(DATE_RE)) {
    const [a,b,c] = m[1] ? [m[1],m[2],m[3]] : [m[4],m[5],m[6]]
    mask(m.index, m.index + m[0].length, { raw: m[0], kind: 'date', canonical: String(a) + '-' + String(Number(b)) + '-' + String(Number(c)), value: NaN, unit: '' })
  }
  for (const m of text.matchAll(TIME_RE)) mask(m.index, m.index + m[0].length, null)
  for (const m of text.matchAll(ID_RE)) mask(m.index, m.index + m[0].length, { raw: m[0], kind: 'id', canonical: m[0].toLowerCase(), value: NaN, unit: '' })
  const work = masked.join('')
  for (const m of work.matchAll(CN_PERCENT_RE)) {
    const numberText = m[1]
    const num = /^\d/.test(numberText) ? Number(numberText) : parseChineseNumber(numberText)
    if (num !== null && Number.isFinite(num)) mask(m.index, m.index + m[0].length, numericToken(m[0], num, '%', 'number', m.index, m.index + m[0].length))
  }
  text = masked.join('')
  for (const m of text.matchAll(CN_NUMBER_RE)) {
    if (masked.slice(m.index, m.index + m[0].length).join('').trim() === '') continue
    const before = text[m.index - 1] || ''
    if (before === '第') continue
    // 读作 adverb 的“十分/千万”不当作数值主张。
    if (m[0] === '十分' && !/^[\s]*(钟|秒)/.test(text.slice(m.index + 2))) continue
    if (m[0] === '千万' && /^(不|别|要)/.test(text.slice(m.index + 2))) continue
    const num = parseChineseNumber(m[0])
    if (num === null) continue
    let start = m.index
    let val = num
    if (text[m.index - 1] === '负') { val = -val; start -= 1 }
    const after = text.slice(m.index + m[0].length)
    const um = after.match(new RegExp('^\\s*(' + NUM_UNIT_SOURCE + ')'))
    const end = m.index + m[0].length + (um ? um[0].length : 0)
    if (m[0].length === 1 && !um) continue
    mask(m.index, m.index + m[0].length, numericToken(text.slice(start, end), val, um ? um[1] : '', 'number', start, end))
  }
  text = masked.join('')
  for (const m of text.matchAll(ARABIC_RE)) {
    const raw = m[0]
    const num = Number(m[1].replace(/,/g, ''))
    if (!Number.isFinite(num)) continue
    const unit = m[2] || ''
    mask(m.index, m.index + raw.length, numericToken(raw, num, unit, 'number', m.index, m.index + raw.length))
  }
  tokens.sort((a, b) => a.start - b.start)
  return tokens
}

function clauseAround(text, start, end) {
  let i = start
  while (i > 0 && !/[，,。；;！？!?\n]/.test(text[i - 1])) i -= 1
  let j = end
  while (j < text.length && !/[，,。；;！？!?\n]/.test(text[j])) j += 1
  return { text: text.slice(i, j), offset: i }
}

function featureFor(text, token) {
  const clause = clauseAround(text, token.start, token.end)
  const local = clause.text
  const rel = token.start - clause.offset
  let group = null
  let bestDist = Infinity
  for (const m of local.matchAll(GROUP_RE)) {
    const mid = m.index + m[0].length / 2
    const dist = Math.abs(mid - rel)
    if (dist < bestDist) { bestDist = dist; group = m[0].replace(/\s/g, '') }
  }
  let direction = null
  let dDist = Infinity
  for (const word of UP_WORDS) {
    let at = local.indexOf(word)
    while (at >= 0) { const d = Math.abs(at - rel); if (d < dDist) { dDist = d; direction = 'up' } at = local.indexOf(word, at + 1) }
  }
  for (const word of DOWN_WORDS) {
    let at = local.indexOf(word)
    while (at >= 0) { const d = Math.abs(at - rel); if (d < dDist) { dDist = d; direction = 'down' } at = local.indexOf(word, at + 1) }
  }
  const pre = local.slice(Math.max(0, rel - 8), rel)
  const negated = NEG_WORDS.some((w) => pre.includes(w))
  return { group, direction, negated }
}

// 候选片段只有数值时，可用 meaning 等上下文补足组别/方向线索（仅在候选自身没有线索时）。
function applyContextFeature(feature, context) {
  const ctx = String(context || '')
  if (!ctx) return feature
  if (!feature.group) {
    const groups = [...new Set([...ctx.matchAll(GROUP_RE)].map((m) => m[0].replace(/\s/g, '')))]
    if (groups.length === 1) feature.group = groups[0]
  }
  if (!feature.direction) {
    const up = UP_WORDS.some((word) => ctx.includes(word))
    const down = DOWN_WORDS.some((word) => ctx.includes(word))
    if (up && !down) feature.direction = 'up'
    else if (down && !up) feature.direction = 'down'
  }
  return feature
}

function sameNumber(a, b) {
  if (a.kind === 'date' || a.kind === 'id') return a.canonical === b.canonical
  return Math.abs(a.value - b.value) <= 1e-9 * Math.max(1, Math.abs(a.value), Math.abs(b.value))
}

function buildNumericEvidence(...texts) {
  const out = []
  for (const text of texts) {
    const source = String(text || '')
    for (const token of extractNumericClaims(source)) {
      out.push({ token, ...featureFor(source, token), sourceText: source })
    }
  }
  return out
}

function numericTokenMatches(candidate, context, feature, evidence) {
  for (const item of evidence) {
    const s = item.token
    if (candidate.kind !== s.kind) continue
    if (!sameNumber(candidate, s)) continue
    if (candidate.kind === 'number') {
      if (candidate.unit !== s.unit) continue
    }
    if (feature.group && item.group !== feature.group) continue
    if (feature.direction && item.direction !== feature.direction) continue
    if (feature.negated !== !!item.negated) continue
    return true
  }
  return false
}

/**
 * 用原文建立数值核验器。支持中文数词/百分比的确定性等值（百分之三十 ≡ 30%），
 * 并检查数值所属组别、方向、正负号（ GPT-4o 和日期不会被当成负号）。
 */
export function numericCheck(transcript) {
  const evidence = buildNumericEvidence(transcript)
  return (text, context = text) => {
    const source = String(text || '')
    const tokens = extractNumericClaims(source)
    for (const token of tokens) {
      const feature = featureFor(source, token)
      if (context && context !== source) applyContextFeature(feature, context)
      if (!numericTokenMatches(token, context, feature, evidence)) return false
    }
    return true
  }
}

// ---------------------------------------------------------------------------
// 实体与数组过滤
// ---------------------------------------------------------------------------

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

function proofreadEntityText(proofread, proofreadCorrections) {
  const source = proofread && typeof proofread === 'object' && !Array.isArray(proofread)
    ? (proofread.corrections || proofread.items || []) : (proofread || proofreadCorrections || [])
  const allowed = []
  for (const item of Array.isArray(source) ? source : []) {
    if (!item || item.applied === false) continue
    if (!Number.isInteger(item.sourceStart) || !Number.isInteger(item.sourceEnd) || item.sourceEnd <= item.sourceStart) continue
    if (typeof item.after !== 'string' || !item.after.trim()) continue
    // 只把带定位的专名/术语 span 当实体证据，不把其中的数字当数值证据。
    if (/\d/.test(item.after)) continue
    allowed.push(item.after)
  }
  return normalizeGroundingText(allowed.join('\n'))
}

function sentencesOf(text) {
  return String(text || '').match(/[^。！？!?；;\n]+[。！？!?；;]?|[。！？!?；;]+/g) || []
}

function hasAnaphora(sentence) {
  return /^\s*(?:这|那|此|该|其|它|他|她|他们|她们|上述|以上|前面|前者|后者|由此|因此|进而|于是|而|但|但是|不过|所以|此外|同时|另外)/.test(sentence)
}

// ---------------------------------------------------------------------------
// groundSummary 主流程
// ---------------------------------------------------------------------------

export function groundSummary(summary, {
  title = '', desc = '', transcript = '', timedTranscript = '',
  proofread = null, proofreadCorrections = null,
} = {}) {
  const source = buildGroundingSource({ title, desc, transcript, timedTranscript })
  const entitySource = normalizeGroundingText([source, proofreadEntityText(proofread, proofreadCorrections)].join('\n'))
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

  const numericEvidence = buildNumericEvidence(transcript, timedTranscript, title, desc)
  const verifyText = (text, context = '') => {
    const sourceText = String(text || '')
    const tokens = extractNumericClaims(sourceText)
    for (const token of tokens) {
      const feature = featureFor(sourceText, token)
      if (context && context !== sourceText) applyContextFeature(feature, context)
      if (!numericTokenMatches(token, sourceText, feature, numericEvidence)) return false
    }
    return true
  }
  const checkText = (text) => verifyText(text)
  const check = (text) => sentencesOf(text).every(part => checkText(part))

  const concepts = []
  for (const concept of Array.isArray(summary.concepts) ? summary.concepts : []) {
    const aliases = (Array.isArray(concept?.aliases) ? concept.aliases : [])
      .filter((alias) => isGrounded(alias, entitySource) || isGroundedEntity(alias, entitySource, concept?.brief || ''))
    const nameOk = isGroundedEntity(concept?.name, entitySource, concept?.brief) || aliases.length
    const briefOk = !concept?.brief || checkText(concept.brief)
    if (nameOk && briefOk) {
      concepts.push({ ...concept, aliases })
    } else {
      dropped.concepts.push({ name: concept?.name || '' })
    }
  }

  const terms0 = dropList(summary.terms, entitySource, (item) => item?.name, isGroundedEntity, (item) => item?.definition)
  const terms = { kept: terms0.kept.filter((item) => !item?.definition || checkText(item.definition)), dropped: [...terms0.dropped] }
  for (const item of terms0.kept) if (item?.definition && !checkText(item.definition)) terms.dropped.push(item)
  const resources = dropList(summary.resources, entitySource, (item) => item?.name)

  const raw = transcript || timedTranscript
  const quotes = dropList(summary.quotes, raw, item => item?.text,
    value => !!value && !/^\s*\[译\]/.test(String(value)) && raw.replace(/\s+/g,'').includes(String(value).replace(/^\s*\[译\]\s*/,'').replace(/\s+/g,'')))
  const numbers = dropList(summary.numbers, raw, item => item,
    item => extractNumericClaims(item?.value).length > 0 && verifyText(item.value, item?.meaning || ''))

  const verified = { ...summary }

  // 摘要按完整语义句隔离：只删坏句及明显依赖坏句的指代句；一处也不按逗号切。
  if (typeof summary.summary === 'string' && summary.summary) {
    const parts = sentencesOf(summary.summary)
    const kept = []
    let droppedAny = false
    let previousDropped = false
    for (const sentence of parts) {
      if (/^[\s。！？!?；;]+$/.test(sentence)) { if (!previousDropped) kept.push(sentence); continue }
      const ok = checkText(sentence) && !(previousDropped && hasAnaphora(sentence))
      if (ok) kept.push(sentence)
      else { droppedAny = true; previousDropped = true }
      if (ok) previousDropped = false
    }
    if (droppedAny) {
      ;(dropped.claims ||= []).push('summary')
      const out = kept.join('').trim()
      verified.summary = out || '摘要中的数字待核对，请查看原文。'
    }
  }
  for (const key of ['question', 'answer']) {
    if (summary[key] && !check(summary[key])) {
      ;(dropped.claims ||= []).push(key)
      verified[key] = ''
    }
  }
  if (Array.isArray(summary.reviewCards)) verified.reviewCards = summary.reviewCards.filter(card => {
    const valid = checkText(card.question) && verifyText(card.answer)
    if (!valid) (dropped.claims ||= []).push('card')
    return valid
  })
  if (Array.isArray(summary.keyPoints)) verified.keyPoints = summary.keyPoints.map(topic => {
    const points = (topic.points || []).filter(point => checkText(typeof point === 'string' ? point : point?.text))
    if (points.length !== topic.points?.length || !checkText(topic.title)) (dropped.claims ||= []).push('point')
    return { ...topic, points: checkText(topic.title) ? points : [] }
  }).filter(topic => topic.points.length)

  // 观众讨论里的事实数字同样要接地（弹幕/评论原文不是数字证据，源只有字幕/标题/简介）。
  if (Array.isArray(summary.discussion)) {
    const keptDiscussion = []
    for (const item of summary.discussion) {
      const ok = checkText(typeof item === 'string' ? item : JSON.stringify(item || ''))
      if (ok) keptDiscussion.push(item)
      else {
        ;(dropped.claims ||= []).push('discussion')
        ;(dropped.discussion ||= []).push(typeof item === 'string' ? item : '')
      }
    }
    verified.discussion = keptDiscussion
  }

  // 结构模板（尤其 mechanisms/comparisons/arguments）逐字段核验。
  if (summary.template && typeof summary.template === 'object' && !Array.isArray(summary.template)) {
    const template = { ...summary.template }
    let bad = 0
    const works = (item) => {
      const strings = []
      const walk = (v, key = '') => {
        if (typeof v === 'string') { if (!['time', 'start', 'at', 'seconds', 'timestamp'].includes(key)) strings.push(v); return }
        if (Array.isArray(v)) { for (const x of v) walk(x, key); return }
        if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k)
      }
      walk(item)
      return strings.every((t) => checkText(t))
    }
    for (const [key, value] of Object.entries(template)) {
      if (Array.isArray(value)) {
        template[key] = value.filter((item) => { const ok = works(item); if (!ok) bad += 1; return ok })
      } else if (typeof value === 'string' && !checkText(value)) { bad += 1; template[key] = '' }
    }
    if (bad) (dropped.claims ||= []).push('template')
    verified.template = template
  }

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
