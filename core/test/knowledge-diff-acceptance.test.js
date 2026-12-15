import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { renderVideoNoteV5 } from '../lib/render.js'
import { defaultState } from '../lib/state.js'
import { managedText } from '../lib/note-sections.js'
import { knowledgeDiffFingerprint } from '../lib/knowledge-diff.js'
import { knowledgeDiffRelPath } from '../lib/paths.js'
import { digest, noteKey } from '../lib/note-versions.js'
import { createUsageStore } from '../../server/llm.js'

// E4.5: independent acceptance coverage for docs/knowledge-diff-protocol.md §10.
// This file deliberately does not import knowledge-diff-engine.test.js; the small
// fixture builders below follow the same patterns so this suite stays self-contained.

const ROOT = '视频笔记'
const SUBJECT = '学习'
const CURRENT_TITLE = '知识管理0'
const CURRENT_PATH = ROOT + '/笔记/' + SUBJECT + '/' + CURRENT_TITLE + '.md'
const MANUAL_CANARY = 'KD-ACCEPT-MANUAL-CANARY-5e1d'
const REFLECTION_CANARY = 'KD-ACCEPT-REFLECTION-CANARY-7b2c'
const CHANGED_MANUAL_CANARY = 'KD-ACCEPT-MANUAL-CANARY-CHANGED-0f9a'
const OLD_NOTE_CANARY = 'KD-ACCEPT-OLD-NOTE-CANARY-9a64'
const OLD_NOTE_ONLY = '旧笔记独有自动整理正文'

const CURRENT_SUMMARY = '共同概念是知识管理。[01:05](https://www.bilibili.com/video/BVcur?t=65) 间隔重复能提升记忆。补充说明来自新版本。旧说法认为每天复习最佳。案例：使用卡片盒记录问题。'
const PREVIOUS_SUMMARY = '共同概念是知识管理。[02:00](https://www.bilibili.com/video/BVprev?t=120) 间隔重复能提升记忆。旧笔记有基础说明。新说法认为按周复习最佳。例证：使用卡片盒整理资料。'

function manualBlock() {
  return ['<!-- MANUAL:START -->', '## 20 我的读书记录', MANUAL_CANARY + ' 只有我可见的手写补充', REFLECTION_CANARY + ' 只有我可见的个人回顾', '<!-- MANUAL:END -->'].join('\n')
}

function buildRows(count = 6) {
  return Array.from({ length: count }, (_, i) => {
    const title = '知识管理' + i
    const videoId = 'KDACC' + String(i).padStart(5, '0')
    return {
      title,
      subject: SUBJECT,
      source: 'youtube',
      videoId,
      url: 'https://www.youtube.com/watch?v=' + videoId,
      notePath: ROOT + '/笔记/' + SUBJECT + '/' + title + '.md',
      transcriptPath: ROOT + '/资料/字幕/' + title + '.md',
      contentQuality: 'full',
      quality: 5,
      createdAt: 1760000000000 - i * 1000,
      summary: i === 0 ? CURRENT_SUMMARY : PREVIOUS_SUMMARY,
      concepts: ['知识管理'],
      keywords: ['复习方法'],
    }
  })
}

function renderFixtureNote(row) {
  const text = renderVideoNoteV5({
    ...row,
    noteRoot: ROOT,
    concepts: [{ name: '知识管理', brief: '整理知识的学科', aliases: [] }],
    keyPoints: [],
    terms: [],
  })
  return text.replace(/<!-- MANUAL:START -->[\s\S]*?<!-- MANUAL:END -->/, () => manualBlock())
}

function makeModelCtx(requests, control) {
  return {
    get: () => undefined,
    effect(fn) {
      return fn()
    },
    tools: { register: () => () => {} },
    llm: {
      stream: async function* (request) {
        requests.push(JSON.stringify(request))
        if (control.error) throw control.error
        const reply = typeof control.respond === 'function' ? control.respond(request) : control.text
        yield { type: 'text-delta', text: reply }
      },
    },
  }
}

async function makeEngine(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'seen-e45-kd-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const vaultPath = join(dir, 'vault')
  const stateDir = join(dir, 'state')
  const rows = buildRows(options.count ?? 6)
  const state = defaultState()
  state.subjects[SUBJECT] = { videos: rows }
  await mkdir(join(vaultPath, ROOT, '笔记', SUBJECT), { recursive: true })
  await mkdir(stateDir, { recursive: true })
  await writeFile(join(stateDir, 'state.json'), JSON.stringify(state))
  for (const row of rows) await writeFile(join(vaultPath, row.notePath), renderFixtureNote(row))
  const requests = []
  const control = { text: JSON.stringify({ items: [] }), error: null, respond: null }
  const ctx = makeModelCtx(requests, control)
  ctx.effect = (fn) => { const dispose = fn(); if (typeof dispose === 'function') t.after(dispose) }
  const api = apply(ctx, {
    vaultPath, stateDir, noteRoot: ROOT, autoStart: false, exposeController: true,
    provider: 'fake', model: 'fake', enableMnemon: false, openInObsidian: false,
    fetchContent: false, fetchTranscript: false,
  })
  await api.ready
  return { dir, vaultPath, stateDir, rows, api, requests, control }
}

function successCandidates() {
  return [
    { relation: 'common', currentEvidence: '间隔重复能提升记忆', previousEvidence: '间隔重复能提升记忆', explanation: '两边都强调间隔重复的价值。', conditions: '仅在学习方法部分。' },
    { relation: 'addition', currentEvidence: '补充说明来自新版本', previousEvidence: '旧笔记有基础说明', explanation: '当前笔记多出补充说明。' },
    { relation: 'disagreement', currentEvidence: '旧说法认为每天复习最佳', previousEvidence: '新说法认为按周复习最佳', explanation: '两篇笔记对复习周期看法不同。' },
    { relation: 'example', currentEvidence: '案例：使用卡片盒记录问题', previousEvidence: '例证：使用卡片盒整理资料', explanation: '两边都举了卡片盒的例子。' },
  ]
}

function successReply(extra = []) {
  return JSON.stringify({ items: [...successCandidates(), ...extra] })
}

async function defaultPair(api) {
  const candidates = await api.study.knowledgeDiffCandidates(CURRENT_PATH)
  assert.ok(candidates.length >= 4)
  return candidates[0].notePath
}

async function reportFiles(vaultPath) {
  const dir = join(vaultPath, ROOT, '资料', '对照')
  if (!existsSync(dir)) return []
  try { return (await readdir(dir, { recursive: true })).map(String) } catch { return [] }
}

function countOccurrences(text, needle) {
  return String(text).split(needle).length - 1
}

function assertNoCanaries(text, label, canaries) {
  for (const canary of canaries) {
    assert.equal(countOccurrences(text, canary), 0, label + ' 不应出现 ' + canary)
  }
}

function assertCompleteSuccessResponse(result) {
  assert.equal(result.ok, true)
  assert.equal(result.generated, true)
  assert.equal(result.reused, false)
  assert.equal(typeof result.reportPath, 'string')
  assert.match(result.reportPath, /^视频笔记\/资料\/对照\/knowledge-diff-[0-9a-f]{16}\.md$/)
  assert.equal(typeof result.dropped, 'number')
  assert.ok(Array.isArray(result.items))
  assert.ok(result.items.length >= 1 && result.items.length <= 5)
  assert.deepEqual(Object.keys(result).sort(), ['dropped', 'generated', 'items', 'ok', 'reportPath', 'reused'])
  for (const item of result.items) {
    assert.ok(['common', 'addition', 'disagreement', 'example'].includes(item.relation))
    assert.equal(typeof item.explanation, 'string')
    assert.ok(item.explanation.length > 0)
    for (const side of ['current', 'previous']) {
      assert.equal(typeof item[side].noteId, 'string')
      assert.ok(item[side].noteId.length > 0)
      assert.equal(typeof item[side].evidence, 'string')
      assert.ok(item[side].evidence.length >= 4)
      assert.ok(item[side].seconds === null || Number.isInteger(item[side].seconds))
    }
  }
}

test('主总结 processTitle 的 summarize 请求不受旧笔记污染，knowledgeDiff 前后主总结文件哈希不变', async (t) => {
  const fx = await makeEngine(t)

  // 在旧候选笔记的自动整理正文（managedText）中埋入独有 canary 与独有文本。
  for (const row of fx.rows) {
    if (row.notePath === CURRENT_PATH) continue
    const file = join(fx.vaultPath, row.notePath)
    const original = await readFile(file, 'utf8')
    assert.ok(original.includes('旧笔记有基础说明'))
    const injected = original.replace('旧笔记有基础说明', '旧笔记有基础说明 ' + OLD_NOTE_CANARY + ' ' + OLD_NOTE_ONLY)
    assert.notEqual(injected, original)
    await writeFile(file, injected)
  }

  fx.control.respond = (request) => {
    const system = String(request?.system || '')
    if (system.includes('分类助手')) {
      return JSON.stringify({ isCourse: true, subject: SUBJECT, title: '新知识视频', keywords: ['复习方法'] })
    }
    if (system.includes('学习笔记整理专家')) {
      return JSON.stringify({ summary: '新视频介绍间隔重复。', keyPoints: ['间隔重复能提升记忆'], concepts: ['知识管理'] })
    }
    if (system.includes('知识对照分析助手')) return JSON.stringify({ items: [] })
    return JSON.stringify({})
  }

  const scan = await fx.api.scan({
    title: '新知识视频',
    url: 'https://www.youtube.com/watch?v=ACCEPTVID01',
    transcript: '新视频介绍间隔重复。',
    transcriptSource: 'up-subtitle',
  })
  assert.equal(scan.ok, true, scan.message)
  assert.equal(scan.status, 'complete')
  assert.ok(scan.notePath)

  const scanRequests = fx.requests.slice()
  const summarizeRequests = scanRequests.filter((raw) => String(JSON.parse(raw).system || '').includes('学习笔记整理专家'))
  assert.equal(summarizeRequests.length, 1)
  for (const raw of summarizeRequests) {
    assert.equal(countOccurrences(raw, OLD_NOTE_CANARY), 0)
    assert.equal(countOccurrences(raw, OLD_NOTE_ONLY), 0)
    assert.equal(countOccurrences(raw, '旧笔记有基础说明'), 0)
  }
  for (const raw of scanRequests) assert.equal(countOccurrences(raw, OLD_NOTE_CANARY), 0)

  const mainFile = join(fx.vaultPath, scan.notePath)
  const mainText = await readFile(mainFile, 'utf8')
  assert.equal(mainText.includes(OLD_NOTE_CANARY), false)
  const mainHashBefore = digest(mainText)

  const candidates = await fx.api.study.knowledgeDiffCandidates(scan.notePath)
  assert.ok(candidates.length >= 1)
  const oldPath = candidates[0].notePath
  const oldFile = join(fx.vaultPath, oldPath)
  assert.ok((await readFile(oldFile, 'utf8')).includes(OLD_NOTE_CANARY))
  const oldHashBefore = digest(await readFile(oldFile, 'utf8'))

  const diff = await fx.api.knowledgeDiff({ notePath: scan.notePath, previousNotePath: oldPath })
  assert.equal(diff.ok, true, JSON.stringify(diff))
  assert.equal(diff.generated, false)
  assert.equal(diff.reason, 'no-evidence')

  assert.equal(digest(await readFile(mainFile, 'utf8')), mainHashBefore)
  assert.equal(digest(await readFile(oldFile, 'utf8')), oldHashBefore)
})

test('knowledgeDiff 隐私零泄漏：请求、报告、state、poll.log、usage.json 无手写或回顾 canary；只改手写区不改 fingerprint/reportPath', async (t) => {
  const fx = await makeEngine(t)
  const previousPath = await defaultPair(fx.api)
  fx.control.text = successReply()

  // 走真实 logger（makeLogger 的 poll.log）与真实 server usage ledger，证明扫描对象存在。
  fx.api.setEditorPass(true)
  fx.api.setEditorPass(false)
  const usagePath = join(fx.stateDir, 'usage.json')
  const usageStore = createUsageStore(usagePath)
  let statsRecords = 0
  fx.api.onEvent((event) => {
    if (event.type === 'stats' && event.data) {
      statsRecords += 1
      usageStore.record(event.data)
    }
  })

  const firstText = await readFile(join(fx.vaultPath, CURRENT_PATH), 'utf8')
  const result = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })
  assertCompleteSuccessResponse(result)
  await usageStore.summary()
  assert.ok(statsRecords >= 1)

  const reportText = await readFile(join(fx.vaultPath, result.reportPath), 'utf8')
  const stateText = await readFile(join(fx.stateDir, 'state.json'), 'utf8')
  const pollText = await readFile(join(fx.stateDir, 'poll.log'), 'utf8')
  const usageText = await readFile(usagePath, 'utf8')
  assert.ok(pollText.length > 0)
  assert.ok(usageText.includes('knowledge-diff'))
  assert.ok(reportText.includes('模型归纳，非事实核验。'))
  for (const [label, text] of [['请求', fx.requests.join('\n')], ['报告', reportText], ['state', stateText], ['poll.log', pollText], ['usage.json', usageText]]) {
    assertNoCanaries(text, label, [MANUAL_CANARY, REFLECTION_CANARY])
  }

  const history = fx.api.getHistory()
  const currentRow = history.find((row) => row.notePath === CURRENT_PATH)
  const previousRow = history.find((row) => row.notePath === previousPath)
  const currentId = currentRow.noteId || noteKey(currentRow)
  const previousId = previousRow.noteId || noteKey(previousRow)
  const beforeFp = knowledgeDiffFingerprint({
    version: 1, currentNoteId: currentId, previousNoteId: previousId,
    currentHash: digest(managedText(firstText)), previousHash: digest(managedText(await readFile(join(fx.vaultPath, previousPath), 'utf8'))),
    items: result.items,
  })
  assert.equal(result.reportPath, knowledgeDiffRelPath({ noteRoot: ROOT, fingerprint: beforeFp }))

  // 只改当前笔记手写区的 canary：managedText 与原 fingerprint 必须完全不变。
  const changedText = firstText.replace(MANUAL_CANARY, CHANGED_MANUAL_CANARY)
  assert.notEqual(changedText, firstText)
  assert.equal(managedText(changedText), managedText(firstText))
  await writeFile(join(fx.vaultPath, CURRENT_PATH), changedText)

  const second = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })
  assert.equal(second.ok, true)
  assert.equal(second.generated, true)
  assert.equal(second.reused, true)
  assert.equal(second.reportPath, result.reportPath)
  const afterFp = knowledgeDiffFingerprint({
    version: 1, currentNoteId: currentId, previousNoteId: previousId,
    currentHash: digest(managedText(changedText)), previousHash: digest(managedText(await readFile(join(fx.vaultPath, previousPath), 'utf8'))),
    items: second.items,
  })
  assert.equal(afterFp, beforeFp)
  assert.equal(second.reportPath, knowledgeDiffRelPath({ noteRoot: ROOT, fingerprint: afterFp }))
  assertNoCanaries(fx.requests.join('\n'), '两次请求', [MANUAL_CANARY, REFLECTION_CANARY, CHANGED_MANUAL_CANARY])
})

test('全坏候选：N 条全被 validate 丢弃时 generated:false、reason:no-evidence、dropped:N 且不写报告', async (t) => {
  const fx = await makeEngine(t)
  const previousPath = await defaultPair(fx.api)
  const badCandidates = [
    { relation: 'unknown', currentEvidence: '间隔重复能提升记忆', previousEvidence: '间隔重复能提升记忆', explanation: '关系不合法。' },
    { relation: 'common', currentEvidence: '短', previousEvidence: '间隔重复能提升记忆', explanation: '证据太短。' },
    { relation: 'common', currentEvidence: '间隔重复能提升记忆', previousEvidence: '完全不存在于旧笔记', explanation: '旧侧证据不存在。' },
    { relation: 'common', currentEvidence: '间隔重复能提升记忆', previousEvidence: '间隔重复能提升记忆', explanation: '这条说法提升了 88%。' },
    { relation: 'common', currentEvidence: '<script>alert(1)</script>', previousEvidence: '间隔重复能提升记忆', explanation: '带有危险标签。' },
    { relation: 'common', currentEvidence: '间隔重复能提升记忆', previousEvidence: '间隔重复能提升记忆', explanation: '' },
  ]
  const N = badCandidates.length
  fx.control.text = JSON.stringify({ items: badCandidates })
  const result = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })
  assert.deepEqual(result, { ok: true, generated: false, reason: 'no-evidence', items: [], reportPath: null, dropped: N })
  assert.equal(fx.requests.length, 1)
  assert.deepEqual(await reportFiles(fx.vaultPath), [])
  assert.equal(existsSync(join(fx.vaultPath, ROOT, '资料', '对照')), false)
})

test('来自手写区的 evidence 即使字面存在手写区也被 validate 丢弃且不写报告', async (t) => {
  const fx = await makeEngine(t)
  const previousPath = await defaultPair(fx.api)
  const phrase = MANUAL_CANARY + ' 只有我可见的手写补充'
  const currentText = await readFile(join(fx.vaultPath, CURRENT_PATH), 'utf8')
  const previousText = await readFile(join(fx.vaultPath, previousPath), 'utf8')
  assert.ok(currentText.includes(phrase))
  assert.ok(previousText.includes(phrase))
  assert.equal(managedText(currentText).includes(phrase), false)
  assert.equal(managedText(previousText).includes(phrase), false)

  fx.control.text = JSON.stringify({ items: [{
    relation: 'common', currentEvidence: phrase, previousEvidence: phrase, explanation: '这段证据只在手写区里出现。',
  }] })
  const result = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })
  assert.deepEqual(result, { ok: true, generated: false, reason: 'no-evidence', items: [], reportPath: null, dropped: 1 })
  assert.equal(fx.requests.length, 1)
  assert.deepEqual(await reportFiles(fx.vaultPath), [])
})

test('成功 response 的 dropped 准确计数重复与超过 5 条的候选，且 response 字段完整', async (t) => {
  const fx = await makeEngine(t)
  const previousPath = await defaultPair(fx.api)
  const firstFour = successCandidates()
  const fifth = {
    relation: 'common', currentEvidence: '共同概念是知识管理。', previousEvidence: '共同概念是知识管理。',
    explanation: '两边都先提出共同概念。', conditions: '仅适用于学习方法部分。',
  }
  const sixth = {
    relation: 'common', currentEvidence: '知识管理', previousEvidence: '知识管理', explanation: '两边都以知识管理为主题。',
  }
  // 1 条重复（第一条重复一次）+ 6 条不同有效候选（前四条加第五、第六）：只保留前 5 条。
  const rawItems = [firstFour[0], firstFour[0], firstFour[1], firstFour[2], firstFour[3], fifth, sixth]
  fx.control.text = JSON.stringify({ items: rawItems })
  const result = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })

  assertCompleteSuccessResponse(result)
  assert.equal(result.items.length, 5)
  assert.equal(result.dropped, 2)
  assert.equal(result.dropped, rawItems.length - result.items.length)
  assert.deepEqual(result.items.map((item) => item.relation), ['common', 'addition', 'disagreement', 'example', 'common'])
  assert.equal(result.items[4].current.evidence, '共同概念是知识管理。')
  assert.equal(result.items[4].conditions, '仅适用于学习方法部分。')
  assert.equal(result.items[0].conditions, '仅在学习方法部分。')
  assert.equal(fx.requests.length, 1)

  const report = await readFile(join(fx.vaultPath, result.reportPath), 'utf8')
  assert.equal((report.match(/^## \d+\. /gm) || []).length, 5)
  assert.ok(report.includes('模型归纳，非事实核验。'))
})
