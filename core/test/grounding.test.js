import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildGroundingSource,
  countDropped,
  extractNumericClaims,
  groundSummary,
  isGrounded,
  isGroundedEntity,
  normalizeGroundingText,
  numericCheck,
} from '../lib/grounding.js'
import { assessNoteQuality } from '../lib/note-content.js'

test('normalizeGroundingText removes punctuation, spaces and width differences', () => {
  assert.equal(normalizeGroundingText('林世功，在 波茨坦！'), '林世功在波茨坦')
  assert.equal(normalizeGroundingText('ＯｐｅｎＡＩ'), 'openai')
})

test('isGrounded matches normalized substrings', () => {
  const source = buildGroundingSource({
    title: '琉球',
    desc: '首里城与波茨坦公告',
    transcript: '林世功在首里城。',
    timedTranscript: '[00:01] 林世功在首里城。',
  })
  assert.equal(isGrounded('林世功', source), true)
  assert.equal(isGrounded('首里城', source), true)
  assert.equal(isGrounded('泡盛', source), false)
})

test('isGroundedEntity keeps short terms with nearby or definition support', () => {
  const source = normalizeGroundingText('Obsidian 的笔记可以双向链接。')
  assert.equal(isGroundedEntity('双链', source), true)
  assert.equal(isGroundedEntity('泡盛', source), false)
  assert.equal(isGroundedEntity('双链', normalizeGroundingText('这里讲双向链接'), '双向链接'), true)
  assert.equal(isGroundedEntity('泡盛', normalizeGroundingText('这里讲双向链接'), '琉球特产的烈性蒸馏酒'), false)
  assert.equal(isGroundedEntity('OpenAI', normalizeGroundingText('完全无关的中文')), false)
  assert.equal(isGroundedEntity('GPT42', normalizeGroundingText('介绍GPT4的原理')), false)
  assert.equal(isGroundedEntity('自由落体', normalizeGroundingText('自我成长与时间管理')), false)
})

test('groundSummary drops concepts, terms, resources, quotes and numbers without evidence', () => {
  const summary = {
    summary: '摘要',
    question: '问题',
    answer: '答案',
    keyPoints: [{ title: '主题', points: ['要点'] }],
    concepts: [
      { name: '林世功', brief: '琉球人', aliases: ['林世公', '林世功'] },
      { name: '泡盛', brief: '酒', aliases: [] },
      { name: '首里城', brief: '都城', aliases: ['守礼城'] },
    ],
    terms: [
      { name: '方言札', definition: '方言牌' },
      { name: '双链', definition: '双向链接' },
      { name: '泡盛', definition: '酒' },
    ],
    resources: [
      { name: '波茨坦公告', note: '国际文件' },
      { name: '不存在的书', note: '无' },
    ],
    quotes: [
      { text: '林世功在首里城。', time: '00:01' },
      { text: '这句话字幕里没有。', time: '00:02' },
    ],
    numbers: [
      { value: '200万美元', meaning: '金额' },
      { value: '4亿美元', meaning: '金额' },
    ],
  }
  const result = groundSummary(summary, {
    title: '琉球',
    desc: '波茨坦公告',
    transcript: '林世功在首里城。方言札是方言牌。笔记可以双向链接。这里提到 200万美元。',
  })
  assert.equal(result.grounded, true)
  assert.deepEqual(result.summary.concepts.map((item) => item.name), ['林世功', '首里城'])
  assert.deepEqual(result.summary.concepts[0].aliases, ['林世功'])
  assert.deepEqual(result.summary.terms.map((item) => item.name), ['方言札', '双链'])
  assert.deepEqual(result.summary.resources.map((item) => item.name), ['波茨坦公告'])
  assert.deepEqual(result.summary.quotes.map((item) => item.text), ['林世功在首里城。'])
  assert.deepEqual(result.summary.numbers.map((item) => item.value), ['200万美元'])
  assert.equal(countDropped(result.dropped), 5)
  assert.equal(result.summary.question, '问题')
  assert.equal(result.summary.keyPoints.length, 1)
})

test('groundSummary leaves metadata-only summaries alone', () => {
  const summary = { concepts: [{ name: '泡盛' }], terms: [{ name: '泡盛' }] }
  const result = groundSummary(summary, { title: '', desc: '', transcript: '' })
  assert.equal(result.grounded, false)
  assert.equal(result.summary, summary)
  assert.equal(countDropped(result.dropped), 0)
})

test('groundSummary requires numeric equivalence: 1.5% does not match 百分之十五', () => {
  const bad = groundSummary({ summary: '这一比例是1.5%。', numbers: [{ value: '1.5%', meaning: '比例' }] }, { transcript: '研究显示这一比例是百分之十五。' })
  assert.equal(bad.summary.numbers.length, 0)
  assert.equal(bad.dropped.numbers.length, 1)
  assert.ok(bad.dropped.claims.includes('summary'))
  assert.equal(bad.summary.summary, '摘要中的数字待核对，请查看原文。')
  const good = groundSummary({ summary: '这一比例是30%。', numbers: [{ value: '30%', meaning: '比例' }] }, { transcript: '研究显示这一比例是百分之三十。' })
  assert.equal(good.summary.numbers.length, 1)
  assert.equal(numericCheck('共有两万人')('20000人'), true)
  assert.equal(extractNumericClaims('共有两万人').some((token) => token.value === 20000), true)
})

test('groundSummary rejects swapped group numbers and accepts correct attribution', () => {
  const source = '甲组有效率为10%，乙组有效率为20%。'
  const good = groundSummary({ summary: '甲组有效率为10%，乙组有效率为20%。', numbers: [{ value: '10%', meaning: '甲组' }, { value: '20%', meaning: '乙组' }] }, { transcript: source })
  assert.equal(good.summary.numbers.length, 2)
  const bad = groundSummary({ summary: '甲组有效率为20%，乙组有效率为10%。', numbers: [{ value: '20%', meaning: '甲组' }, { value: '10%', meaning: '乙组' }] }, { transcript: source })
  assert.equal(bad.summary.numbers.length, 0)
  assert.ok(bad.dropped.claims.includes('summary'))
})

test('groundSummary rejects reversed numeric direction', () => {
  const bad = groundSummary({ summary: '该指标下降15%。', numbers: [{ value: '15%', meaning: '下降' }] }, { transcript: '该指标上升15%。' })
  assert.equal(bad.summary.numbers.length, 0)
  assert.ok(bad.dropped.claims.includes('summary'))
  const good = groundSummary({ summary: '该指标上升15%。', numbers: [{ value: '15%', meaning: '上升' }] }, { transcript: '该指标上升15%。' })
  assert.equal(good.summary.numbers.length, 1)
})

test('proofread numbers cannot self-certify and dates or identifiers are not negative signs', () => {
  const evidence = { corrections: [{ before: '1.5%', after: '15%', kind: 'term', confidence: 'high', sourceStart: 4, sourceEnd: 8, applied: true, rejectionReason: null }] }
  const result = groundSummary({ summary: '采用率是15%。', numbers: [{ value: '15%', meaning: '采用率' }] }, { transcript: '采用率是1.5%。', proofread: evidence })
  assert.equal(result.summary.numbers.length, 0)
  assert.equal(extractNumericClaims('GPT-4o 与 2024-05-01 发布').map((token) => token.kind).sort().join(','), 'date,id')
  assert.equal(numericCheck('2024-05-01 发布了 GPT-4o')('2024-05-01 发布了 GPT-4o'), true)
  const covered = groundSummary({ summary: '采用率达到了30%。', numbers: [{ value: '30%', meaning: '采用率' }] }, { title: '采用率30%的实践', desc: '一份报告说采用率30%。', transcript: '正文没有提数字。' })
  assert.equal(covered.summary.numbers.length, 1)
})

test('groundSummary rejects [译] quotes and accepts only located applied proofread entity spans', () => {
  const quote = groundSummary({ quotes: [{ text: '[译] 原文在此。' }, { text: '原文在此。' }] }, { transcript: '原文在此。' })
  assert.deepEqual(quote.summary.quotes.map((item) => item.text), ['原文在此。'])
  const proofread = { corrections: [{ before: '林世公', after: '林世功', sourceStart: 0, sourceEnd: 3, applied: true }] }
  assert.equal(groundSummary({ concepts: [{ name: '林世功', brief: '人物' }] }, { transcript: '林世公出场。', proofread }).summary.concepts.length, 1)
  assert.equal(groundSummary({ concepts: [{ name: '林世功', brief: '人物' }] }, { transcript: '林世公出场。', proofread: { corrections: [{ before: '林世公', after: '林世功', applied: true }] } }).summary.concepts.length, 0)
})

test('groundSummary blocks wrong numbers in template.mechanisms and term definitions', () => {
  const bad = groundSummary({ summary: '摘要', template: { mechanisms: [{ name: '机制', description: '可降低风险15%。' }] } }, { transcript: '可降低风险10%。' })
  assert.deepEqual(bad.summary.template.mechanisms, [])
  assert.ok(bad.dropped.claims.includes('template'))
  const terms = groundSummary({ terms: [{ name: '复利', definition: '每年增长15%' }] }, { transcript: '复利每年增长10%。' })
  assert.equal(terms.summary.terms.length, 0)
})

test('groundSummary isolates a bad summary sentence, keeps dropped.claims and caps quality at 2', () => {
  const result = groundSummary({
    summary: '第一句是真的。甲组有20%的人。第二句也是真的。',
    keyPoints: [{ title: '主题', points: ['一', '二', '三'] }],
    quotes: [{ text: '第一句是真的。' }],
    reviewCards: [{ question: '这句话对吗？', answer: '第一句是真的。' }],
  }, { transcript: '第一句是真的。甲组有10%的人。第二句也是真的。' })
  assert.equal(result.summary.summary, '第一句是真的。第二句也是真的。')
  assert.ok(result.dropped.claims.includes('summary'))
  const scored = assessNoteQuality({ summary: result.summary, contentQuality: 'full', proofread: { errors: [] }, dropped: result.dropped })
  assert.equal(scored.score, 2)
})
