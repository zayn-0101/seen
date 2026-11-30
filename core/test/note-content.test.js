import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CONTENT_TYPES,
  TEMPLATE_LIMITS,
  normalizeContentType,
  normalizeKeyPointPoints,
  normalizeQuality,
  normalizeQuotes,
  normalizeResources,
  normalizeReviewCards,
  normalizeTemplate,
  normalizeTemplateAll,
  normalizeTerms,
  normalizeTypeConfidence,
  normalizeTypeReason,
  scoreNoteQuality,
  templateSections,
} from '../lib/note-content.js'

test('normalizeContentType accepts labels and aliases', () => {
  assert.equal(normalizeContentType('教程'), 'tutorial')
  assert.equal(normalizeContentType('观点'), 'opinion')
  assert.equal(normalizeContentType('科普'), 'science')
  assert.equal(normalizeContentType('评测'), 'review')
  assert.equal(normalizeContentType('访谈'), 'interview')
  assert.equal(normalizeContentType('纪录'), 'documentary')
  assert.equal(normalizeContentType('课程'), 'course')
  assert.equal(normalizeContentType('tutorial'), 'tutorial')
  assert.equal(normalizeContentType('盘点'), 'other')
  assert.equal(normalizeContentType('播客'), 'other')
  assert.equal(normalizeContentType('podcast'), 'other')
  assert.equal(normalizeContentType('unknown'), 'other')
  assert.equal(normalizeContentType(''), 'other')
})

test('normalizeTypeConfidence clamps numbers and ignores junk', () => {
  assert.equal(normalizeTypeConfidence(0.876), 0.88)
  assert.equal(normalizeTypeConfidence(1.2), 1)
  assert.equal(normalizeTypeConfidence(-1), 0)
  assert.equal(normalizeTypeConfidence('0.4'), 0.4)
  assert.equal(normalizeTypeConfidence('junk'), null)
  assert.equal(normalizeTypeConfidence(null), null)
  assert.equal(normalizeTypeConfidence(''), null)
  assert.equal(normalizeTypeConfidence('   '), null)
  assert.equal(normalizeTypeReason('  全程跟拍摊贩，作者是记录者  '), '全程跟拍摊贩，作者是记录者')
  assert.equal(normalizeTypeReason('x'.repeat(80)).length, 60)
})

test('normalizeKeyPointPoints turns strings and objects into text/time points', () => {
  const points = normalizeKeyPointPoints([
    '第一条',
    { text: '第二条', time: 83 },
    { text: '', time: 10 },
    null,
  ])
  assert.deepEqual(points, [
    { text: '第一条' },
    { text: '第二条', time: 83 },
  ])
  assert.equal(normalizeKeyPointPoints('nope').length, 0)
})

test('normalizeTemplate keeps only keys for the content type', () => {
  const raw = {
    prerequisites: ['装了 Node'],
    steps: [{ text: '打开终端', time: 12 }],
    exercises: ['练习一'],
    arguments: [{ claim: '不该这样', basis: '因为…' }],
  }
  const tutorial = normalizeTemplate(raw, 'tutorial')
  assert.deepEqual(Object.keys(tutorial).sort(), ['prerequisites', 'steps'])
  assert.equal(tutorial.steps[0].time, 12)
  const course = normalizeTemplate(raw, 'course')
  assert.deepEqual(Object.keys(course).sort(), ['exercises', 'prerequisites', 'steps'])
  assert.equal(normalizeTemplate(raw, 'other').steps, undefined)
})

test('normalizeTemplate caps steps and prerequisites', () => {
  const steps = Array.from({ length: 20 }, (_, index) => ({ text: '步骤 ' + index }))
  const template = normalizeTemplate({ steps, prerequisites: Array.from({ length: 20 }, (_, i) => '前置 ' + i) }, 'tutorial')
  assert.equal(template.steps.length, TEMPLATE_LIMITS.steps)
  assert.equal(template.prerequisites.length, TEMPLATE_LIMITS.prerequisites)
})

test('normalizeTemplate 保留模型用字符串返回的观点、机制、对比和人物', () => {
  assert.deepEqual(normalizeTemplate({ arguments: ['一个观点'] }, 'opinion').arguments, [{ claim: '一个观点' }])
  assert.deepEqual(normalizeTemplate({ mechanisms: ['一个机制'] }, 'science').mechanisms, [{ point: '一个机制' }])
  assert.deepEqual(normalizeTemplate({ comparisons: ['一个对象'] }, 'review').comparisons, [{ item: '一个对象' }])
  assert.deepEqual(normalizeTemplate({ people: ['受访者'] }, 'interview').people, [{ name: '受访者' }])
})

test('normalizeQuotes keeps at most three short quotes', () => {
  const quotes = normalizeQuotes([
    { text: '第一句', time: 1 },
    { text: '第二句' },
    { text: '第三句' },
    { text: '第四句' },
    { text: 'x'.repeat(90) },
  ])
  assert.equal(quotes.length, 3)
  assert.equal(quotes[0].time, 1)
  assert.equal(normalizeQuotes([{ text: '零秒', time: 0 }])[0].time, undefined)
  assert.equal(normalizeQuotes('bad').length, 0)
})

test('normalizeReviewCards keeps real short Q&A and adds question marks', () => {
  const cards = normalizeReviewCards([
    { question: '3A 是什么', answer: '高投入游戏的营销标签' },
    '买断制和持续运营有什么区别？::一个先付费，一个靠长期内购',
    { question: '', answer: '空问题' },
    { question: '重复？', answer: '答案' },
    { question: '重复？', answer: '另一个答案' },
  ])
  assert.equal(cards.length, 3)
  assert.equal(cards[0].question, '3A 是什么？')
  assert.equal(cards[1].question, '买断制和持续运营有什么区别？')
  assert.equal(cards.filter((card) => card.question === '重复？').length, 1)
  assert.equal(normalizeReviewCards('bad').length, 0)
})

test('normalizeTerms filters bad names and caps definitions', () => {
  const terms = normalizeTerms([
    { name: '闭包', definition: '函数与其词法环境的组合' },
    { name: 'A', definition: '太短' },
    { name: '很长的术语名称超过十二个字啊啊', definition: '超长' },
    { name: '递归', definition: 'x'.repeat(120) },
    '字符串术语',
  ])
  assert.deepEqual(terms.map((item) => item.name), ['闭包', '递归'])
  assert.equal(terms[1].definition.length, 80)
})

test('normalizeResources caps name/note and item count', () => {
  const resources = normalizeResources(Array.from({ length: 10 }, (_, index) => ({ name: '资源 ' + index, note: '说明' })))
  assert.equal(resources.length, TEMPLATE_LIMITS.resources)
  assert.equal(normalizeResources([{ name: '' }]).length, 0)
})

test('templateSections maps content types to ordered sections', () => {
  assert.deepEqual(templateSections('tutorial').map((item) => item.title), ['前置条件', '操作步骤'])
  assert.deepEqual(templateSections('course').map((item) => item.title), ['前置条件', '课程脉络', '练习'])
  assert.deepEqual(templateSections('opinion').map((item) => item.title), ['论证结构', '可质疑之处'])
  assert.deepEqual(templateSections('science').map((item) => item.title), ['机制与证据', '常见误解'])
  assert.deepEqual(templateSections('other'), [])
})

test('normalizeTemplateAll keeps every structural field without type filtering', () => {
  const template = normalizeTemplateAll({
    prerequisites: ['先装 Node'],
    steps: [{ text: '运行命令' }],
    arguments: [{ claim: '作者判断', basis: '证据' }],
    doubts: ['样本是否足够'],
    mechanisms: [{ point: '机制', evidence: '证据' }],
    misconceptions: ['常见误解'],
    comparisons: [{ item: 'A', verdict: '更好', basis: '理由' }],
    people: [{ name: '受访者', view: '观点' }],
    timeline: [{ label: '第一天', event: '开始' }],
    exercises: ['练习一'],
    quotes: ['不该被带进来'],
    terms: [{ name: '术语', definition: '解释' }],
  })
  assert.deepEqual(Object.keys(template).sort(), [
    'arguments', 'comparisons', 'doubts', 'exercises', 'mechanisms',
    'misconceptions', 'people', 'prerequisites', 'steps', 'timeline',
  ])
  assert.equal(template.quotes, undefined)
  assert.equal(template.terms, undefined)
})

test('templateSections follows traits and caps at three', () => {
  assert.deepEqual(
    templateSections('opinion', ['steps', 'timeline', 'doubts', 'people', 'comparisons']).map((item) => item.title),
    ['事件时间线', '人物观点', '对比']
  )
  assert.deepEqual(templateSections('course', ['steps']).map((item) => item.title), ['课程脉络'])
  assert.deepEqual(templateSections('tutorial', []), [])
})

test('templateSections includes documentary timeline and doubts', () => {
  assert.deepEqual(templateSections('documentary').map((item) => item.title), ['事件时间线', '可质疑之处'])
})

test('normalizeTemplate keeps timeline and doubts for documentary', () => {
  const template = normalizeTemplate({
    timeline: [{ label: '2023 年', event: '记者开始调查' }],
    doubts: ['归因是否成立'],
    arguments: [{ claim: '不该这样' }],
  }, 'documentary')
  assert.deepEqual(Object.keys(template).sort(), ['doubts', 'timeline'])
  assert.equal(template.timeline[0].event, '记者开始调查')
  assert.deepEqual(template.doubts, ['归因是否成立'])
})

test('scoreNoteQuality rewards rich transcripts and penalises thin notes', () => {
  assert.equal(scoreNoteQuality({ contentQuality: 'metadata-only' }), 1)
  assert.equal(scoreNoteQuality({ contentQuality: 'full', transcriptSource: 'whisper', transcriptLength: 1000, keyPointCount: 3, conceptCount: 2 }), 3)
  assert.equal(scoreNoteQuality({ contentQuality: 'full', transcriptSource: 'up-subtitle', transcriptLength: 1000, keyPointCount: 6, conceptCount: 4 }), 5)
  assert.equal(scoreNoteQuality({ contentQuality: 'full', transcriptSource: 'whisper', transcriptLength: 9000, keyPointCount: 2, conceptCount: 1 }), 3)
  assert.equal(normalizeQuality('4'), 4)
  assert.equal(normalizeQuality(5), 5)
  assert.equal(normalizeQuality(9), 1)
  assert.equal(normalizeQuality(0, 2), 2)
})

test('CONTENT_TYPES has stable ids', () => {
  assert.deepEqual(CONTENT_TYPES.map((item) => item.id), [
    'tutorial', 'opinion', 'science', 'review', 'interview', 'documentary', 'course', 'other',
  ])
})
