import test from 'node:test'
import assert from 'node:assert/strict'

import {
  STRUCTURE_EVIDENCE_KEYS,
  decideContentType,
  isContentType,
  normalizeStructureEvidence,
  normalizeTraits,
  pickSupplement,
  templateTraits
} from '../lib/classify-type.js'

function evidence(entries) {
  const raw = {}
  for (const [key, value] of Object.entries(entries)) {
    raw[key] = typeof value === 'string' ? { present: true, evidence: value } : value
  }
  return normalizeStructureEvidence(raw)
}

test('normalizeStructureEvidence distinguishes missing evidence from all-false evidence', () => {
  assert.equal(normalizeStructureEvidence(null), null)
  assert.equal(normalizeStructureEvidence(undefined), null)
  assert.equal(normalizeStructureEvidence({}), null)
  assert.equal(normalizeStructureEvidence({ unrelated: true }), null)
  assert.equal(normalizeStructureEvidence('not json'), null)
  const normalized = normalizeStructureEvidence({ stepByStep: { present: true, evidence: '演示安装步骤' } })
  assert.deepEqual(Object.keys(normalized).sort(), [...STRUCTURE_EVIDENCE_KEYS].sort())
  assert.equal(normalized.stepByStep.present, true)
  assert.equal(normalized.stepByStep.evidence, '演示安装步骤')
  assert.equal(normalized.interviewQA.present, false)
  assert.equal(normalized.interviewQA.evidence, '')
})

test('normalizeStructureEvidence requires evidence when present is true', () => {
  const normalized = normalizeStructureEvidence({ authorArgument: { present: true, evidence: '' } })
  assert.equal(normalized.authorArgument.present, false)
  const fromString = normalizeStructureEvidence({ authorArgument: '作者给出判断' })
  assert.equal(fromString.authorArgument.present, true)
  const fromJson = normalizeStructureEvidence(JSON.stringify({ authorArgument: { present: true, evidence: '作者给出判断' } }))
  assert.equal(fromJson.authorArgument.present, true)
})

test('decideContentType respects user lock and platform genre before evidence', () => {
  assert.deepEqual(decideContentType({ lockedContentType: 'interview', genre: 'documentary', evidence: evidence({ stepByStep: '步骤' }) }), {
    contentType: 'interview',
    typeConfidence: null,
    typeReason: '用户锁定',
    contentTypeSource: 'user'
  })
  assert.deepEqual(decideContentType({ genre: 'documentary', evidence: evidence({ stepByStep: '步骤' }) }), {
    contentType: 'documentary',
    typeConfidence: 0.95,
    typeReason: '平台标注纪录片',
    contentTypeSource: 'platform'
  })
  assert.equal(decideContentType({ lockedContentType: 'not-a-type', evidence: null }), null)
})

test('decideContentType follows the fixed decision table', () => {
  assert.equal(decideContentType({ evidence: evidence({ courseSeries: '系列课', stepByStep: '步骤' }) }).contentType, 'course')
  assert.equal(decideContentType({ evidence: evidence({ productEvaluation: '评测手机', authorArgument: '作者判断' }) }).contentType, 'review')
  assert.equal(decideContentType({ evidence: evidence({ stepByStep: '步骤', authorArgument: '作者判断' }) }).contentType, 'tutorial')
  assert.equal(decideContentType({ evidence: evidence({ interviewQA: '问答', chronologicalEvents: '按时间记录' }) }).contentType, 'interview')
  assert.equal(decideContentType({ evidence: evidence({ interviewQA: '问答' }) }).contentType, 'interview')
  assert.equal(decideContentType({ evidence: evidence({ followsRealPeople: '跟拍', chronologicalEvents: '按时间记录' }) }).contentType, 'documentary')
  assert.equal(decideContentType({ evidence: evidence({ followsRealPeople: '跟拍' }) }).contentType, 'documentary')
  assert.equal(decideContentType({ evidence: evidence({ explainsMechanism: '解释机制', authorArgument: '作者判断' }) }).contentType, 'science')
  assert.equal(decideContentType({ evidence: evidence({ authorArgument: '作者判断' }) }).contentType, 'opinion')
  assert.equal(decideContentType({ evidence: evidence({ stepByStep: { present: false, evidence: '' } }) }).contentType, 'other')
})

test('decideContentType assigns confidence tiers and reasons', () => {
  const course = decideContentType({ evidence: evidence({ courseSeries: '系列课', stepByStep: '步骤' }) })
  assert.equal(course.typeConfidence, 0.8)
  assert.equal(course.contentTypeSource, 'evidence')
  assert.equal(course.typeReason, '系列课程或成套教学')
  const opinion = decideContentType({ evidence: evidence({ authorArgument: '作者判断' }) })
  assert.equal(opinion.typeConfidence, 0.6)
  const other = decideContentType({ evidence: evidence({ stepByStep: { present: false, evidence: '' } }) })
  assert.equal(other.typeConfidence, 0.4)
  assert.equal(other.typeReason, '没有足够结构证据')
})

test('templateTraits renders at most three known blocks in fixed order', () => {
  const template = {
    steps: ['a'],
    timeline: [{ event: 'b' }],
    people: [{ name: 'c' }],
    comparisons: [{ item: 'd' }],
    arguments: ['ignored'],
    doubts: ['ignored']
  }
  assert.deepEqual(templateTraits(template), ['timeline', 'people', 'comparisons'])
  assert.deepEqual(templateTraits({}), [])
  assert.deepEqual(templateTraits({ steps: [] }), [])
  assert.deepEqual(normalizeTraits(['steps', 'bad', 'steps', 'timeline', 'people', 'comparisons']), ['steps', 'timeline', 'people'])
})

test('pickSupplement chooses one section by content type', () => {
  const template = { doubts: ['质疑'], misconceptions: ['误解'] }
  assert.equal(pickSupplement(template, 'science').key, 'misconceptions')
  assert.equal(pickSupplement(template, 'opinion').key, 'doubts')
  assert.equal(pickSupplement({ doubts: ['质疑'] }, 'science').title, '可质疑之处')
  assert.equal(pickSupplement({}, 'opinion'), null)
  assert.equal(isContentType('documentary'), true)
  assert.equal(isContentType('纪录片'), false)
})
