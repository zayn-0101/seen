// 卡片纯解析：修复 std::vector 的 :: 分隔与多行 ? 答案解析，同时保留旧解析器对照与唯一映射。
// 不读盘、不调用模型、不依赖 obsidian.js / render.js / index.js。
import { createHash } from 'node:crypto'
import { reviewBlock } from './note-sections.js'

const hash = (text) => createHash('sha256').update(text).digest('hex')
export const normalizeCardText = (value) => String(value ?? '').normalize('NFC').trim().replace(/\s+/g, ' ')

// noteKeyValue 是 noteKey(row) 返回的 64 位十六进制摘要；与旧公式保持一致。
export function cardIdFor(noteKeyValue, question, answer) {
  if (typeof noteKeyValue !== 'string') throw new TypeError('noteKey 必须是字符串')
  return hash(JSON.stringify([noteKeyValue, normalizeCardText(question), normalizeCardText(answer)]))
}

function legacyLines(markdown) {
  return reviewBlock(markdown)
    .split(/\r?\n/)
    .map((line) => line.replace(/^>\s?/, '').replace(/\*\*/g, '').trim())
    .filter(Boolean)
}

/** 旧解析器原文对照：逐字保留旧 readCards 的规则，用于唯一匹配与兼容回退。 */
export function parseLegacyCards(markdown, noteKeyValue) {
  const lines = legacyLines(markdown)
  const cards = new Map()
  for (const [i, line] of lines.entries()) {
    const [question, answer] =
      line === '?' ? [lines[i - 1], lines[i + 1]?.replace(/^答案[：:]\s*/, '')] : line.split('::')
    if (!question || !/[?？]$/.test(question) || !answer?.trim()) continue
    const cardId = cardIdFor(noteKeyValue, question, answer)
    cards.set(cardId, { cardId, question, answer })
  }
  return [...cards.values()]
}

function paragraphBlocks(markdown) {
  const lines = reviewBlock(markdown)
    .split(/\r?\n/)
    .map((line) => line.replace(/^>\s?/, '').replace(/\*\*/g, '').trim())
    .filter((line) => !/^\[!\w+\]/.test(line))
  const blocks = []
  let current = []
  for (const line of lines) {
    if (!line) {
      if (current.length) blocks.push(current)
      current = []
    } else current.push(line)
  }
  if (current.length) blocks.push(current)
  return blocks
}

function deriveCandidates(markdown, noteKeyValue) {
  const blocks = paragraphBlocks(markdown)
  const delimiters = []
  blocks.forEach((block, index) => {
    if (block.length === 1 && block[0] === '?') delimiters.push(index)
  })
  const consumed = new Set()
  const found = []
  for (let index = 0; index < delimiters.length; index += 1) {
    const delimiter = delimiters[index]
    const questionIndex = delimiter - 1
    if (questionIndex < 0 || consumed.has(questionIndex)) continue
    const questionBlock = blocks[questionIndex]
    if (questionBlock.length === 1 && questionBlock[0] === '?') continue
    const nextDelimiter = delimiters[index + 1]
    const answerEnd = nextDelimiter === undefined ? blocks.length : nextDelimiter - 1
    if (answerEnd <= delimiter) continue
    const question = questionBlock.join('\n').trim()
    if (!/[?？]$/.test(question)) continue
    const answer = blocks
      .slice(delimiter + 1, answerEnd)
      .map((block) => block.join('\n'))
      .join('\n\n')
      .replace(/^答案[：:]\s*/, '')
      .trim()
    if (!answer) continue
    consumed.add(questionIndex)
    consumed.add(delimiter)
    for (let i = delimiter + 1; i < answerEnd; i += 1) consumed.add(i)
    found.push({ question, answer, order: questionIndex, method: 'v5-multiline' })
  }
  // 保留空行边界后，只有真正没被 ? 卡片占用的段落才按旧式「问题?::答案」读取。
  // 用问号后的第一个 :: 作为分隔，因此 std::vector 这类技术词中的 :: 不会被切开。
  for (const [blockIndex, block] of blocks.entries()) {
    if (consumed.has(blockIndex)) continue
    for (const [lineIndex, line] of block.entries()) {
      if (line === '?') continue
      const match = /^(.*?[?？])::(.*)$/.exec(line)
      if (!match) continue
      const question = match[1].trim()
      const answer = match[2].trim()
      if (!question || !answer) continue
      found.push({ question, answer, order: blockIndex + lineIndex / 1000, method: 'inline' })
    }
  }
  found.sort((a, b) => a.order - b.order)
  const cards = []
  const seen = new Set()
  for (const item of found) {
    const contentCardId = cardIdFor(noteKeyValue, item.question, item.answer)
    if (seen.has(contentCardId)) continue
    seen.add(contentCardId)
    cards.push({ ...item, contentCardId })
  }
  return cards
}

function containsRepair(oldText, newText) {
  if (oldText === newText) return true
  return newText.startsWith(oldText + ' ') || newText.includes(' ' + oldText + ' ') || newText.endsWith(' ' + oldText)
}

// 旧题被截断、新解析把同题补全时：两边都各自只有一个候选才建立旧键关联。
function looksLikeRepair(legacy, candidate) {
  const lq = normalizeCardText(legacy.question)
  const la = normalizeCardText(legacy.answer)
  const nq = normalizeCardText(candidate.question)
  const na = normalizeCardText(candidate.answer)
  const questionMatch = containsRepair(lq, nq) || nq.endsWith(lq)
  const answerMatch = containsRepair(la, na) || na.startsWith(la)
  return questionMatch && answerMatch
}

function analyze(markdown, noteKeyValue) {
  const legacyCards = parseLegacyCards(markdown, noteKeyValue)
  const candidates = deriveCandidates(markdown, noteKeyValue)
  const legacyByContent = new Map(legacyCards.map((card) => [card.cardId, card]))
  const exactByCandidate = new Map()
  const exactLegacy = new Set()
  const exact = []
  for (const candidate of candidates) {
    const legacy = legacyByContent.get(candidate.contentCardId)
    if (!legacy) continue
    exactByCandidate.set(candidate.contentCardId, legacy)
    exactLegacy.add(legacy.cardId)
    exact.push({ legacyCardId: legacy.cardId, cardId: legacy.cardId, contentCardId: candidate.contentCardId })
  }
  const remainingNew = candidates.filter((card) => !exactByCandidate.has(card.contentCardId))
  const remainingLegacy = legacyCards.filter((card) => !exactLegacy.has(card.cardId))
  const newCandidates = new Map(remainingNew.map((card) => [card.contentCardId, remainingLegacy.filter((legacy) => looksLikeRepair(legacy, card))]))
  const legacyCandidates = new Map(remainingLegacy.map((legacy) => [legacy.cardId, remainingNew.filter((card) => looksLikeRepair(legacy, card))]))
  const inferredByCandidate = new Map()
  const inferredLegacy = new Set()
  const inferred = []
  for (const [cardId, matches] of newCandidates) {
    if (matches.length !== 1) continue
    const legacy = matches[0]
    if (legacyCandidates.get(legacy.cardId)?.length !== 1) continue
    const candidate = remainingNew.find((card) => card.contentCardId === cardId)
    inferredByCandidate.set(cardId, legacy)
    inferredLegacy.add(legacy.cardId)
    inferred.push({ legacyCardId: legacy.cardId, cardId: legacy.cardId, contentCardId: candidate.contentCardId,
      legacyQuestion: legacy.question, legacyAnswer: legacy.answer, question: candidate.question, answer: candidate.answer })
  }
  const ambiguous = []
  for (const [legacyCardId, matches] of legacyCandidates) {
    if (matches.length > 1) ambiguous.push({ legacyCardId, candidateCardIds: matches.map((card) => card.contentCardId) })
  }
  for (const [cardId, matches] of newCandidates) {
    if (matches.length > 1) ambiguous.push({ contentCardId: cardId, candidateLegacyIds: matches.map((legacy) => legacy.cardId) })
  }
  const legacyOnly = remainingLegacy.filter((legacy) => !inferredLegacy.has(legacy.cardId))
  const cards = []
  const usedIds = new Set()
  for (const candidate of candidates) {
    const exactLegacyCard = exactByCandidate.get(candidate.contentCardId)
    const inferredLegacyCard = inferredByCandidate.get(candidate.contentCardId)
    let card
    if (exactLegacyCard) {
      card = { cardId: exactLegacyCard.cardId, question: candidate.question, answer: candidate.answer,
        contentCardId: candidate.contentCardId, legacyCardId: exactLegacyCard.cardId, compat: 'exact' }
    } else if (inferredLegacyCard) {
      card = { cardId: inferredLegacyCard.cardId, question: candidate.question, answer: candidate.answer,
        contentCardId: candidate.contentCardId, legacyCardId: inferredLegacyCard.cardId,
        legacyQuestion: inferredLegacyCard.question, legacyAnswer: inferredLegacyCard.answer, compat: 'inferred' }
    } else {
      card = { cardId: candidate.contentCardId, question: candidate.question, answer: candidate.answer,
        contentCardId: candidate.contentCardId, compat: 'new' }
    }
    if (usedIds.has(card.cardId)) continue
    usedIds.add(card.cardId)
    cards.push(card)
  }
  // 旧解析器仍能读到、但新规则无法归属的卡原样保留，确保旧成绩不消失；不改写原件。
  for (const legacy of legacyOnly) {
    if (usedIds.has(legacy.cardId)) continue
    usedIds.add(legacy.cardId)
    cards.push({ cardId: legacy.cardId, question: legacy.question, answer: legacy.answer,
      contentCardId: legacy.cardId, legacyCardId: legacy.cardId, compat: 'legacy-only' })
  }
  const newCards = candidates.filter((card) => !exactByCandidate.has(card.contentCardId) && !inferredByCandidate.has(card.contentCardId))
    .map((card) => card.contentCardId)
  return { cards, legacyCards, mapping: { exact, inferred, ambiguous, legacyOnly, newCards } }
}

/** Wave 1 兼容读取：新规则解析；有唯一旧映射时沿用旧 cardId，未归属的旧卡也保留。 */
export function parseCards(markdown, noteKeyValue) {
  return analyze(markdown, noteKeyValue).cards
}

/** 对照读取：同时返回新兼容视图、旧解析器视图与映射明细。 */
export function compareCardParsers(markdown, noteKeyValue) {
  return analyze(markdown, noteKeyValue)
}
