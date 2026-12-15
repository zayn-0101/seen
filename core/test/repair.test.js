import test from 'node:test'
import assert from 'node:assert/strict'
import { createStudy } from '../lib/study.js'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { callLlm, summarize } from '../lib/analyze.js'
import { assessNoteQuality } from '../lib/note-content.js'
import { parseTranscriptNote, renderTranscriptNote } from '../lib/transcript-note.js'
import { repairBatch, repairSteps } from '../../web/repair.js'

const summary = {
  summary: '将观察整理为假设',
  keyPoints: [{ title: '方法', points: ['观察', '记录', '提出假设'] }],
  quotes: [{ text: '观察' }],
  reviewCards: [{ question: '第一步是什么？', answer: '观察' }],
}

test('复习准备度只奖励可用要点、原文依据及问答，揭示校对和数字缺口', () => {
  const score = overrides => assessNoteQuality({ summary, contentQuality: 'full', ...overrides })
  assert.deepEqual(score({}), { score: 5, reasons: [] })
  assert.equal(score({ contentQuality: 'metadata-only' }).score, 1)
  assert.equal(score({ summary: { ...summary, fallback: true } }).score, 1)
  const weak = { summary: '内容', keyPoints: [{ points: ['观察', '观察', '观察'] }] }
  assert.equal(score({ summary: weak, transcriptLength: 100000 }).score, 2)
  assert.equal(score({ dropped: { claims: ['summary'] } }).score, 2)
  assert.deepEqual(score({ proofread: { errors: ['error'] }, dropped: { claims: ['card'] } }),
    { score: 3, reasons: ['字幕校对未完成', '有数字未能通过原文核对'] })
})

test('补齐的字幕能保留自动转写来源，后续重整仍可触发专名校对', () => {
  const md = renderTranscriptNote({ transcript: '字幕原文', transcriptOrigin: 'whisper' })
  assert.equal(parseTranscriptNote(md).origin, 'whisper')
  assert.equal(parseTranscriptNote('## 纯文本\ntranscriptOrigin: "whisper"').origin, undefined)
})

test('已截断的输出使用独立请求重试，扩容有上限', async () => {
  const attempts = []
  const ctx = { llm: { stream(req) {
    attempts.push(req)
    if (attempts.length === 1) throw Object.assign(new Error('截断'), { code: 'OUTPUT_LIMIT' })
    return '完成'
  } } }
  assert.equal(await callLlm(ctx, {}, { maxTokens: 20000 }), '完成')
  assert.deepEqual(attempts.map(r => r.maxTokens), [20000, 32768])
  assert.notEqual(attempts[0].signal, attempts[1].signal)
})

test('长稿原模型两次格式错误后由同服务备用模型完成，未配置时不切换', async () => {
  const calls = []
  const ctx = { llm: { stream({ provider, model, maxTokens }) {
    calls.push([provider, model, maxTokens])
    return model === 'backup' ? JSON.stringify(summary) : '{}'
  } } }
  const input = { transcript: '字'.repeat(9000) }
  const config = { provider: 'test', model: 'main', fallbackModel: 'backup' }
  const result = await summarize(ctx, config, input)
  assert.equal(result.usedFallbackModel, true)
  assert.equal(result.summary, summary.summary)
  assert.deepEqual(calls, [['test', 'main', 8192], ['test', 'main', 16384], ['test', 'backup', 16384]])
  assert.equal((await summarize(ctx, { ...config, fallbackModel: '' }, input)).fallback, true)
  assert.equal(calls.length, 5)
})

test('分段失败不能跳段，重试只补缺段，成稿失败后仍能复用合并结果', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'seen-verify-'))
  const config = { provider: 'fixture', model: 'first', stateDir }
  const input = { title: '测试', transcript: '素材'.repeat(15000) }
  let pieces = 0, merges = 0, finals = 0
  const ctx = { llm: { stream({ system }) {
    if (system.includes('字幕压缩')) {
      if (++pieces === 2) throw Error('离线')
      return '段落 ' + pieces
    }
    if (system.includes('纪要编辑')) { merges++; return '完整纪要' }
    return ++finals > 2 ? JSON.stringify(summary) : '{}'
  } } }
  assert.equal((await summarize(ctx, config, input)).failure, 'digest')
  assert.equal(finals, 0)
  assert.equal(merges, 0)
  const count = pieces
  assert.ok(count >= 4)
  assert.equal((await summarize(ctx, config, input)).fallback, true)
  assert.equal((await summarize(ctx, config, input)).summary, summary.summary)
  assert.deepEqual([pieces, merges], [count + 1, 1])
  await summarize(ctx, { ...config, model: 'second' }, input)
  assert.deepEqual([pieces, merges], [count * 2 + 1, 2])
})

test('按篇串行补字幕再重整，逐次复查，失败不阻塞下一篇，停止后不再开始', async () => {
  const items = ['transcript', 'summary', 'proofread', 'quality'].map((kind, i) =>
    ({ title: kind, notePath: String(i), kind, needsSummary: true, reasons: [kind] }))
  const current = new Map(items.map(i => [i.notePath, i]))
  const calls = []
  const results = await repairBatch(items, {
    inspect: path => current.get(path),
    stopped: () => calls.length >= 4,
    progress() {},
    apply(path, step) {
      calls.push(path + step)
      if (path === '1') throw Error('保留旧稿')
      if (step === 'transcript') current.set(path, { kind: 'summary' })
      else current.delete(path)
      return { ok: true }
    },
  })
  assert.deepEqual(calls, ['0transcript', '0summary', '1summary', '2summary'])
  assert.deepEqual(results.map(r => r.ok), [true, false, true])
  assert.deepEqual(repairSteps({ kind: 'transcript', needsSummary: false }), ['transcript'])
  assert.deepEqual(repairSteps({ kind: 'blocked' }), [])
})

test('补字幕后如复读仍缺材料，不调用整理模型，也不报告成功', async () => {
  const note = { kind: 'transcript', notePath: 'a.md', needsSummary: true, title: '示例', reasons: ['缺少字幕'] }
  const actions = []
  const results = await repairBatch([note], {
    inspect: () => note,
    apply: (path, part) => { actions.push(part); return { ok: true } },
    stopped: () => false,
    progress() {},
  })
  assert.deepEqual(actions, ['transcript'])
  assert.deepEqual(results, [{ title: '示例', ok: false, message: '缺少字幕' }])
})

test('字幕归属不明时禁止批量或直接修复，文件确实缺失时仍能补齐', async () => {
  const vaultPath = mkdtempSync(join(tmpdir(), 'seen-verify-'))
  const row = { notePath: 'note.md', transcriptPath: 'source.md', subject: '示例',
    title: '笔记', source: 'youtube', videoId: 'ABCDEFGHIJK', keywords: [], quality: 1 }
  writeFileSync(join(vaultPath, row.notePath),
    '---\ntitle: "笔记"\ntype: "video-note"\nsource: "youtube"\nvideoId: "ABCDEFGHIJK"\n---\n')
  let calls = 0
  const study = createStudy({
    vaultPath, getHistory: () => [row], blocked: () => false, state: { subjects: {} },
    repair: () => { calls++; return { ok: true } },
  })
  const inspect = async () => (await study.read('issues', { notePath: row.notePath })).issues[0]
  const apply = () => study.write('repair', { part: 'transcript', notePath: row.notePath, apply: true })
  assert.equal((await inspect()).kind, 'transcript')
  await apply()
  writeFileSync(join(vaultPath, row.transcriptPath), renderTranscriptNote({ notePath: 'other.md', transcript: '现有字幕' }))
  const item = await inspect()
  assert.equal(item.kind, 'blocked')
  assert.deepEqual(repairSteps(item), [])
  await assert.rejects(apply(), /归属不符/)
  writeFileSync(join(vaultPath, row.transcriptPath), renderTranscriptNote({ notePath: row.notePath, transcript: '已补齐' }))
  await assert.rejects(apply(), /已有字幕/)
  assert.equal(calls, 1)
})
