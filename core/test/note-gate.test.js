import { test } from 'node:test'
import assert from 'node:assert/strict'
import { metadataNoteGate, classifyNoteDecision, normalizeCategories, hasKnowledgeMarker, METADATA_GATE, NOTE_GATE } from '../lib/note-gate.js'

test('normalizeCategories supports arrays, strings and null', () => {
  assert.deepEqual(normalizeCategories(['Music', 'Music']), ['music'])
  assert.deepEqual(normalizeCategories('Music'), ['music'])
  assert.deepEqual(normalizeCategories(null), [])
})

test('YouTube Music with no teaching marker is a hard skip', () => {
  const result = metadataNoteGate({ source: 'youtube', categories: ['Music'], title: 'Official MV', desc: 'New single' })
  assert.equal(result.decision, METADATA_GATE.SKIP)
})

test('YouTube Music with an English knowledge marker goes to review', () => {
  const result = metadataNoteGate({ source: 'youtube', categories: ['Music'], title: 'Learn Music Theory in Half an Hour' })
  assert.equal(result.decision, METADATA_GATE.REVIEW)
  assert.equal(result.marker, true)
})

test('YouTube non-music is allowed', () => {
  const result = metadataNoteGate({ source: 'youtube', categories: ['Education'], title: 'How to write a song' })
  assert.equal(result.decision, METADATA_GATE.ALLOW)
})

test('Bilibili real leaf tname is a hard skip', () => {
  for (const name of ['翻唱', '演奏', 'MV', '音乐综合', '鬼畜调教', '明星综合']) {
    const result = metadataNoteGate({ source: 'bilibili', category: name, title: '某首歌' })
    assert.equal(result.decision, METADATA_GATE.SKIP, name)
  }
})

test('Bilibili review leaf name is classified as review', () => {
  const result = metadataNoteGate({ source: 'bilibili', category: '乐评盘点', title: '某首歌' })
  assert.equal(result.decision, METADATA_GATE.REVIEW)
})

test('Bilibili empty tname uses leaf tid', () => {
  const result = metadataNoteGate({ source: 'bilibili', categoryId: 193, category: '', title: '官方 MV' })
  assert.equal(result.decision, METADATA_GATE.SKIP)
})

test('Bilibili music leaf with a teaching marker goes to review', () => {
  const result = metadataNoteGate({ source: 'bilibili', category: '乐评盘点', title: '这首歌的和声解析' })
  assert.equal(result.decision, METADATA_GATE.REVIEW)
})

test('Bilibili bangumi documentary is not treated as entertainment', () => {
  const result = metadataNoteGate({ source: 'bilibili', category: '纪录片', title: '历史纪录片' })
  assert.equal(result.decision, METADATA_GATE.ALLOW)
})

test('Bilibili unknown category is review instead of silently allowed', () => {
  const result = metadataNoteGate({ source: 'bilibili', category: '', categoryId: null, title: '某首歌' })
  assert.equal(result.decision, METADATA_GATE.REVIEW)
  assert.equal(result.reason, 'category-unknown')
})

test('review gate with an uncertain model result keeps the review reason', () => {
  const result = classifyNoteDecision({ isCourse: null, metadataGate: METADATA_GATE.REVIEW })
  assert.equal(result.decision, NOTE_GATE.PENDING)
  assert.equal(result.reason, 'review-uncertain')
})

test('hasKnowledgeMarker is bilingual and case insensitive', () => {
  assert.equal(hasKnowledgeMarker('Music Theory for Beginners'), true)
  assert.equal(hasKnowledgeMarker('钢琴教程'), true)
  assert.equal(hasKnowledgeMarker('Official MV'), false)
})

test('classifyNoteDecision: true auto, false skip, null pending', () => {
  assert.equal(classifyNoteDecision({ isCourse: true }).decision, NOTE_GATE.AUTO)
  assert.equal(classifyNoteDecision({ isCourse: false }).decision, NOTE_GATE.SKIP)
  assert.equal(classifyNoteDecision({ isCourse: null }).decision, NOTE_GATE.PENDING)
  assert.equal(classifyNoteDecision({}).decision, NOTE_GATE.PENDING)
})

test('classifyNoteDecision does not use an uncalibrated confidence threshold', () => {
  assert.equal(classifyNoteDecision({ isCourse: true, confidence: 0.3 }).decision, NOTE_GATE.AUTO)
})

test('metadata skip overrides a model true', () => {
  assert.equal(classifyNoteDecision({ isCourse: true, metadataGate: METADATA_GATE.SKIP }).decision, NOTE_GATE.SKIP)
})

test('Bilibili knowledge areas 96 and animal parent 217 are not entertainment', () => {
  assert.equal(metadataNoteGate({ source: 'bilibili', categoryId: 96, category: '星海', title: '知识视频' }).decision, METADATA_GATE.ALLOW)
  assert.equal(metadataNoteGate({ source: 'bilibili', categoryId: 217, category: '动物圈', title: '猫猫视频' }).decision, METADATA_GATE.ALLOW)
})

test('Bilibili music and guichu leaf tids skip even when tname is empty', () => {
  for (const id of [31, 130, 22, 126, 216]) {
    const result = metadataNoteGate({ source: 'bilibili', categoryId: id, category: '', title: '某段内容' })
    assert.equal(result.decision, METADATA_GATE.SKIP, String(id))
  }
})

test('Bilibili newly covered entertainment leaves are hard skips', () => {
  for (const [id, name] of [[71, '综艺'], [262, 'CP安利'], [263, '颜值安利'], [264, '娱乐资讯'], [266, '音乐粉丝饭拍'], [267, '电台']]) {
    const result = metadataNoteGate({ source: 'bilibili', categoryId: id, category: name, title: '某段内容' })
    assert.equal(result.decision, METADATA_GATE.SKIP, id + ' ' + name)
  }
})

test('Bilibili tutorial leaves 127 and 244 always review', () => {
  assert.equal(metadataNoteGate({ source: 'bilibili', categoryId: 127, category: '', title: '鬼畜教程' }).decision, METADATA_GATE.REVIEW)
  assert.equal(metadataNoteGate({ source: 'bilibili', categoryId: 244, category: '', title: '基础乐理' }).decision, METADATA_GATE.REVIEW)
})

test('Bilibili category marker itself can turn a music leaf into review', () => {
  const result = metadataNoteGate({ source: 'bilibili', categoryId: 244, category: '音乐教学', title: '第一课' })
  assert.equal(result.decision, METADATA_GATE.REVIEW)
  assert.equal(result.marker, true)
})