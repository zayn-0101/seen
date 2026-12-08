import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applyCorrections,
  buildProofreadPrompt,
  normalizeCorrections,
  parseProofreadJson,
  proofreadTranscript,
  shouldProofread,
  splitProofreadChunks,
} from '../lib/proofread.js'

test('shouldProofread only accepts automatic transcript sources', () => {
  assert.equal(shouldProofread('ai-subtitle'), true)
  assert.equal(shouldProofread('whisper'), true)
  assert.equal(shouldProofread('auto-subtitle'), true)
  assert.equal(shouldProofread('up-subtitle'), false)
  assert.equal(shouldProofread('manual'), false)
  assert.equal(shouldProofread('archive'), false)
})

test('splitProofreadChunks keeps chunks bounded and covers the tail', () => {
  const text = ('第一段内容。\n' + 'x'.repeat(120)).repeat(90)
  const chunks = splitProofreadChunks(text, { maxChars: 500, overlap: 40, maxChunks: 12 })
  assert.ok(chunks.length > 1)
  assert.ok(chunks.every((chunk) => chunk.length > 0))
  assert.ok(chunks[chunks.length - 1].length > 0)
  assert.equal(chunks.join('').includes(text.slice(-30)), true)
})

test('normalizeCorrections rejects unsafe or unmatched corrections', () => {
  const transcript = '林世公在波斯坦，首礼城。'
  const result = normalizeCorrections({
    corrections: [
      { before: '林世公', after: '林世功', kind: 'person', confidence: 'high', reason: '人名' },
      { before: '波斯坦', after: '波茨坦', kind: 'place', confidence: 'medium' },
      { before: '不存在', after: '也不存在', kind: 'term', confidence: 'high' },
      { before: '首礼城', after: '首里城', kind: 'place', confidence: 'high' },
      { before: '林世公', after: '林世功', kind: 'person', confidence: 'high' },
      { before: '林世公', after: '另一个名字', kind: 'person', confidence: 'high' },
      { before: '首礼城', after: '首里城' + 'x'.repeat(20), kind: 'place', confidence: 'high' },
    ],
  }, { transcript })
  assert.equal(result.corrections.length, 3)
  assert.equal(result.corrections.some((item) => item.before === '林世公' && item.after === '林世功'), true)
  assert.equal(result.rejected.some((item) => item.reason === 'not-found'), true)
  assert.equal(result.rejected.some((item) => item.reason === 'conflict'), true)
})

test('applyCorrections replaces longest matches first and skips medium confidence', () => {
  const corrections = normalizeCorrections({
    corrections: [
      { before: '林世公', after: '林世功', confidence: 'high' },
      { before: '林世公在波斯坦', after: '林世功在波茨坦', confidence: 'high' },
      { before: '首礼', after: '首里', confidence: 'medium' },
    ],
  }).corrections
  const result = applyCorrections('林世公在波斯坦，首礼城。', corrections)
  assert.equal(result.text, '林世功在波茨坦，首礼城。')
  assert.equal(result.applied.length, 1)
  assert.equal(result.applied[0].count, 1)
  assert.equal(result.skipped.some((item) => item.reason === 'low-confidence'), true)
})

test('parseProofreadJson handles fenced JSON and prose', () => {
  assert.deepEqual(parseProofreadJson('前言\n\u0060\u0060\u0060json\n{"corrections":[]}\n\u0060\u0060\u0060\n后记'), { corrections: [] })
  assert.deepEqual(parseProofreadJson('[{"before":"甲","after":"乙"}]'), { corrections: [{ before: '甲', after: '乙' }] })
  assert.equal(parseProofreadJson('not json'), null)
})

function fakeCtx(reply) {
  return {
    llm: {
      stream: async () => {
        if (reply instanceof Error) throw reply
        return [{ type: 'text-delta', text: typeof reply === 'function' ? reply() : reply }]
      },
    },
  }
}

test('proofreadTranscript applies corrections and caches by transcript hash', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-proofread-'))
  try {
    const config = { provider: 'test', model: 'test', maxTokens: 512, transcriptProofread: true, stateDir: dir }
    const payload = JSON.stringify({ corrections: [
      { before: '林世公', after: '林世功', kind: 'person', confidence: 'high' },
    ] })
    const first = await proofreadTranscript(fakeCtx(payload), config, {
      title: '琉球',
      transcript: '林世公在波斯坦。',
      timedTranscript: '[00:01] 林世公在波斯坦。',
      source: 'ai-subtitle',
      cacheDir: dir,
    })
    assert.equal(first.transcript, '林世功在波斯坦。')
    assert.equal(first.timedTranscript, '[00:01] 林世功在波斯坦。')
    assert.equal(first.stats.applied, 2)
    assert.equal(first.stats.cached, false)

    const cacheNames = readdirSync(join(dir, 'proofread'))
    assert.equal(cacheNames.length, 1)
    const cacheBody = readFileSync(join(dir, 'proofread', cacheNames[0]), 'utf8')
    assert.match(cacheBody, /林世功/)

    const second = await proofreadTranscript(fakeCtx(new Error('should not call llm')), config, {
      title: '琉球',
      transcript: '林世公在波斯坦。',
      timedTranscript: '[00:01] 林世公在波斯坦。',
      source: 'ai-subtitle',
      cacheDir: dir,
    })
    assert.equal(second.transcript, '林世功在波斯坦。')
    assert.equal(second.stats.cached, true)
    assert.equal(second.stats.errors.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('proofreadTranscript falls back to the original text on LLM failure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-proofread-fail-'))
  try {
    const config = { provider: 'test', model: 'test', maxTokens: 512, transcriptProofread: true, stateDir: dir }
    const result = await proofreadTranscript(fakeCtx(new Error('network down')), config, {
      title: '标题',
      transcript: '林世公在波斯坦。',
      source: 'whisper',
      cacheDir: dir,
    })
    assert.equal(result.transcript, '林世公在波斯坦。')
    assert.equal(result.stats.errors.length, 1)
    assert.equal(existsSync(join(dir, 'proofread')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('proofreadTranscript does not cache an empty model response', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-proofread-empty-'))
  try {
    const config = { provider: 'test', model: 'test', maxTokens: 512, transcriptProofread: true, stateDir: dir }
    const result = await proofreadTranscript(fakeCtx(''), config, {
      title: '标题',
      transcript: '林世公在波斯坦。',
      source: 'ai-subtitle',
      cacheDir: dir,
    })
    assert.equal(result.transcript, '林世公在波斯坦。')
    assert.ok(result.stats.errors.includes('empty-output'))
    assert.equal(existsSync(join(dir, 'proofread')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
