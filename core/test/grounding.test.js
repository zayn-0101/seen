import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildGroundingSource,
  countDropped,
  groundSummary,
  isGrounded,
  isGroundedEntity,
  normalizeGroundingText,
} from '../lib/grounding.js'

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
