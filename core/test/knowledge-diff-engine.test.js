import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { renderVideoNoteV5 } from '../lib/render.js'
import { renderTranscriptNote } from '../lib/transcript-note.js'
import { defaultState } from '../lib/state.js'
import { managedText } from '../lib/note-sections.js'
import { knowledgeDiffCandidates } from '../lib/study.js'
import { knowledgeDiffFingerprint, parseKnowledgeDiffReportCreatedAt } from '../lib/knowledge-diff.js'
import { knowledgeDiffRelPath } from '../lib/paths.js'
import { digest, noteKey } from '../lib/note-versions.js'

const ROOT = '视频笔记'
const SUBJECT = '学习'
const CURRENT_TITLE = '知识管理0'
const CURRENT_PATH = ROOT + '/笔记/' + SUBJECT + '/' + CURRENT_TITLE + '.md'
const MANUAL_CANARY = 'KD-MANUAL-CANARY-77a1'
const REFLECTION_CANARY = 'KD-REFLECTION-CANARY-88b2'

const CURRENT_SUMMARY = '共同概念是知识管理。[01:05](https://www.bilibili.com/video/BVcur?t=65) 间隔重复能提升记忆。补充说明来自新版本。旧说法认为每天复习最佳。案例：使用卡片盒记录问题。'
const PREVIOUS_SUMMARY = '共同概念是知识管理。[02:00](https://www.bilibili.com/video/BVprev?t=120) 间隔重复能提升记忆。旧笔记有基础说明。新说法认为按周复习最佳。例证：使用卡片盒整理资料。'

function manualBlock() {
  return ['<!-- MANUAL:START -->', '## 20 我的读书记录', MANUAL_CANARY + ' 只有我可见的手写补充', REFLECTION_CANARY + ' 只有我可见的个人回顾', '<!-- MANUAL:END -->'].join('\n')
}

function buildRows(count = 6) {
  return Array.from({ length: count }, (_, i) => {
    const title = '知识管理' + i
    const videoId = 'KDVID' + String(i).padStart(6, '0')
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
    effect(fn) {
      const dispose = fn()
      return dispose
    },
    tools: { register: () => () => {} },
    llm: {
      stream: async function* (request) {
        requests.push(JSON.stringify(request))
        if (control.beforeReply) await control.beforeReply()
        if (control.error) throw control.error
        yield { type: 'text-delta', text: control.text }
      },
    },
  }
}

async function makeEngine(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'seen-e41-kd-'))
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
  if (options.withTranscripts) {
    await mkdir(join(vaultPath, ROOT, '资料/字幕'), { recursive: true })
    for (const row of rows) await writeFile(join(vaultPath, row.transcriptPath),
      renderTranscriptNote({ ...row, transcript: row.summary }))
  }
  const requests = []
  const control = { text: JSON.stringify({ items: [] }), error: null }
  let ctx = makeModelCtx(requests, control)
  ctx.effect = (fn) => { const dispose = fn(); if (typeof dispose === 'function') t.after(dispose) }
  const api = apply(ctx, {
    vaultPath, stateDir, noteRoot: ROOT, autoStart: false, exposeController: true,
    provider: 'fake', model: 'fake', enableMnemon: false, openInObsidian: false,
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

function assertProtocolError(result, code, message) {
  assert.equal(result.ok, false)
  assert.equal(result.code, code)
  assert.equal(typeof result.message, 'string')
  if (message !== undefined) assert.equal(result.message, message)
  assert.equal(result.error, result.message)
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

test('knowledgeDiff 成功路径：四类关系、服务端回填、dropped、独立报告与原笔记不变', async (t) => {
  const fx = await makeEngine(t)
  const previousPath = await defaultPair(fx.api)
  const beforeState = await readFile(join(fx.stateDir, 'state.json'), 'utf8')
  const beforeCurrent = await readFile(join(fx.vaultPath, CURRENT_PATH), 'utf8')
  const beforePrevious = await readFile(join(fx.vaultPath, previousPath), 'utf8')
  const events = []
  fx.api.onEvent((event) => events.push(event.type))

  const extra = [
    { relation: 'common', currentEvidence: '不存在的证据文本', previousEvidence: '间隔重复能提升记忆', explanation: '这句没有原文证据。' },
    successCandidates()[0],
    { ...successCandidates()[0], explanation: '这条说法提升了 93%。' },
  ]
  fx.control.text = successReply(extra)
  const result = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })

  assert.equal(result.ok, true)
  assert.equal(result.generated, true)
  assert.equal(result.reused, false)
  assert.equal(result.items.length, 4)
  assert.deepEqual(result.items.map((item) => item.relation), ['common', 'addition', 'disagreement', 'example'])
  assert.equal(result.dropped, extra.length)
  assert.equal(fx.requests.length, 1)
  assert.ok(fx.requests[0].includes('间隔重复能提升记忆'))
  assert.equal(fx.requests[0].includes(MANUAL_CANARY), false)
  assert.equal(fx.requests[0].includes(REFLECTION_CANARY), false)

  const historyRow = fx.api.getHistory().find((row) => row.notePath === CURRENT_PATH)
  const previousRow = fx.api.getHistory().find((row) => row.notePath === previousPath)
  const currentId = noteKey(historyRow)
  const previousId = noteKey(previousRow)
  assert.equal(result.items[0].current.noteId, currentId)
  assert.equal(result.items[0].previous.noteId, previousId)
  assert.equal(result.items[0].current.seconds, 65)
  assert.equal(result.items[0].previous.seconds, 120)
  assert.equal(result.items[0].current.evidence, '间隔重复能提升记忆')
  assert.equal(result.items[0].conditions, '仅在学习方法部分。')

  const currentManaged = managedText(beforeCurrent)
  const previousManaged = managedText(beforePrevious)
  const expectedFp = knowledgeDiffFingerprint({
    version: 1, currentNoteId: currentId, previousNoteId: previousId,
    currentHash: digest(currentManaged), previousHash: digest(previousManaged), items: result.items,
  })
  assert.equal(result.reportPath, knowledgeDiffRelPath({ noteRoot: ROOT, fingerprint: expectedFp }))
  assert.match(result.reportPath, /^视频笔记\/资料\/对照\/knowledge-diff-[0-9a-f]{16}\.md$/)
  assert.equal(result.reportPath.includes('\\'), false)
  assert.equal(result.reportPath.startsWith('/'), false)

  const report = await readFile(join(fx.vaultPath, result.reportPath), 'utf8')
  assert.ok(report.includes('模型归纳，非事实核验。'))
  assert.ok(report.includes('不进入视频主总结'))
  assert.ok(report.includes('间隔重复能提升记忆'))
  assert.ok(report.includes('旧笔记有基础说明'))
  assert.equal(report.includes(MANUAL_CANARY), false)
  assert.equal(report.includes(REFLECTION_CANARY), false)
  assert.ok(parseKnowledgeDiffReportCreatedAt(report))

  assert.equal(await readFile(join(fx.stateDir, 'state.json'), 'utf8'), beforeState)
  assert.equal(await readFile(join(fx.vaultPath, CURRENT_PATH), 'utf8'), beforeCurrent)
  assert.equal(await readFile(join(fx.vaultPath, previousPath), 'utf8'), beforePrevious)
  assert.equal(events.includes('saved'), false)

  const bytes = await readFile(join(fx.vaultPath, result.reportPath), 'utf8')
  fx.control.text = successReply(extra)
  const again = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })
  assert.equal(again.ok, true)
  assert.equal(again.reused, true)
  assert.equal(again.reportPath, result.reportPath)
  assert.equal(await readFile(join(fx.vaultPath, result.reportPath), 'utf8'), bytes)
  assert.equal(parseKnowledgeDiffReportCreatedAt(await readFile(join(fx.vaultPath, result.reportPath), 'utf8')), parseKnowledgeDiffReportCreatedAt(bytes))
})

test('仅手动下知识对照阻止交接和过期确认，等待模型时仍可重温，保存不改档案', async t => {
  const { api, control, vaultPath } = await makeEngine(t, { withTranscripts: true })
  await api.study.write('preferences', { mode: 'manual' })
  await api.storage.confirm((await api.storage.prepare('enable')).token)
  const previousNotePath = await defaultPair(api)
  const offer = await api.storage.prepare('handoff')
  const reached = Promise.withResolvers(), release = Promise.withResolvers()
  control.beforeReply = () => { reached.resolve(); return release.promise }
  control.text = successReply()
  const work = api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath })
  let before, result
  try {
    await Promise.race([reached.promise, work.then(r => assert.fail(JSON.stringify(r)))])
    assert.equal((await api.getStatus({ compact: true })).queue, 0)
    const missing = await api.storage.missingNotes()
    assert.equal(missing.reason, 'busy')
    assert.match(missing.message, /知识对照/)
    await assert.rejects(api.storage.prepare('handoff'), { code: 'storage-busy' })
    await assert.rejects(api.storage.confirm(offer.token), { code: 'storage-busy' })
    await api.study.write('feedback', { notePath: CURRENT_PATH, action: 'open' })
    before = api.storage.status().lastSeq
  } finally { release.resolve(); result = await work }
  assert.equal(result.generated, true)
  assert.equal((await reportFiles(vaultPath)).length, 1)
  assert.equal(api.storage.status().lastSeq, before)
  const next = await api.storage.prepare('handoff')
  assert.equal((await api.storage.confirm(next.token)).mode, 'reader')
  assertProtocolError(await api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath }), 'read-only')
})

test('知识对照等模型期间设备绑定变化，落盘前停写且不生成报告', async t => {
  const { api, control, stateDir, vaultPath } = await makeEngine(t, { withTranscripts: true })
  await api.storage.confirm((await api.storage.prepare('enable')).token)
  const previousNotePath = await defaultPair(api)
  const path = join(stateDir, 'storage-device.json')
  const device = JSON.parse(await readFile(path, 'utf8'))
  control.beforeReply = () => writeFile(path, JSON.stringify({ ...device, writerId: 'other' }))
  control.text = successReply()
  assertProtocolError(await api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath }), 'read-only')
  assert.equal(api.isReadOnly(), true)
  assert.deepEqual(await reportFiles(vaultPath), [])
})

test('旧库知识对照等模型期间同步进学习档案，未经接管不能写报告', async t => {
  const { api, control, vaultPath } = await makeEngine(t)
  const previousNotePath = await defaultPair(api)
  control.beforeReply = () => mkdir(join(vaultPath, ROOT, '资料/学习记录'), { recursive: true })
  control.text = successReply()
  assertProtocolError(await api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath }), 'read-only')
  assert.equal(api.isReadOnly(), true)
  assert.deepEqual(await reportFiles(vaultPath), [])
})

test('knowledgeDiff no-evidence 返回固定形状且不写文件', async (t) => {
  const fx = await makeEngine(t)
  const previousPath = await defaultPair(fx.api)
  fx.control.text = JSON.stringify({ items: [] })
  const result = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })
  assert.deepEqual(result, { ok: true, generated: false, reason: 'no-evidence', items: [], reportPath: null, dropped: 0 })
  assert.equal(fx.requests.length, 1)
  assert.deepEqual(await reportFiles(fx.vaultPath), [])
})

test('knowledgeDiff 输入与候选守卫：无效输入、同篇、找不到、前四之外均模型 0 调用', async (t) => {
  const fx = await makeEngine(t)
  assertProtocolError(await fx.api.knowledgeDiff(), 'invalid-input', '请选择要对照的两篇笔记')
  assertProtocolError(await fx.api.knowledgeDiff(null), 'invalid-input', '请选择要对照的两篇笔记')
  assertProtocolError(await fx.api.knowledgeDiff([]), 'invalid-input', '请选择要对照的两篇笔记')
  assertProtocolError(await fx.api.knowledgeDiff({ notePath: '   ', previousNotePath: CURRENT_PATH }), 'invalid-input', '请选择要对照的两篇笔记')
  assertProtocolError(await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: CURRENT_PATH }), 'same-note', '请选择另一篇相关笔记')
  assertProtocolError(await fx.api.knowledgeDiff({ notePath: CURRENT_PATH + '.missing.md', previousNotePath: CURRENT_PATH }), 'note-not-found', '没有找到这篇笔记')
  assertProtocolError(await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: CURRENT_PATH + '.missing.md' }), 'previous-note-not-found', '没有找到要对照的旧笔记')

  const links = (await fx.api.study.knowledgeDiffCandidates(CURRENT_PATH)).map((row) => row.notePath)
  const all = fx.api.getHistory().map((row) => row.notePath)
  const outside = all.find((p) => p !== CURRENT_PATH && !links.includes(p))
  assert.ok(outside)
  assertProtocolError(await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: outside }), 'not-related', '这篇笔记不在相关笔记候选中')
  assert.equal(fx.requests.length, 0)
})

test('knowledgeDiff 60000 字守卫：恰好 60000 可调用，60001 模型 0 调用且不写文件', async (t) => {
  const fx = await makeEngine(t)
  const previousPath = await defaultPair(fx.api)
  const currentFile = join(fx.vaultPath, CURRENT_PATH)
  const previousFile = join(fx.vaultPath, previousPath)
  const originalCurrent = await readFile(currentFile, 'utf8')
  const originalPrevious = await readFile(previousFile, 'utf8')
  const base = managedText(originalCurrent).length + managedText(originalPrevious).length
  const marker = '> [!abstract] 摘要'
  const at = originalCurrent.indexOf(marker)
  assert.ok(at > 0)
  const text = originalCurrent.slice(0, at) + 'A'.repeat(60000 - base - 1) + '\n' + originalCurrent.slice(at)
  assert.equal(managedText(text).length + managedText(originalPrevious).length, 60000)
  await writeFile(currentFile, text)

  fx.control.text = JSON.stringify({ items: [] })
  const accepted = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })
  assert.equal(accepted.ok, true)
  assert.equal(accepted.generated, false)
  assert.equal(fx.requests.length, 1)

  const tooMuch = text.replace(marker, 'A' + marker)
  assert.equal(managedText(tooMuch).length + managedText(originalPrevious).length, 60001)
  await writeFile(currentFile, tooMuch)
  const rejected = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })
  assertProtocolError(rejected, 'input-too-large', '两篇笔记的自动整理正文过长，请选择较短的旧笔记')
  assert.equal(fx.requests.length, 1)
  assert.deepEqual(await reportFiles(fx.vaultPath), [])
})

test('knowledgeDiff 共享 hydrated 候选：raw 缺 conceptDetails 时与 study.read(explore).links 同一数组', async (t) => {
  const fx = await makeEngine(t)
  const raw = fx.api.getHistory().find((row) => row.notePath === CURRENT_PATH)
  assert.deepEqual(raw.conceptDetails, [])
  const hydrated = await fx.api.study.hydratedRows(fx.api.getHistory())
  const view = hydrated.find((row) => row.notePath === CURRENT_PATH)
  assert.ok(view.conceptDetails.length > 0)
  const expected = knowledgeDiffCandidates(view, hydrated).map((row) => row.notePath)
  assert.equal(expected.length, 4)
  const explore = await fx.api.study.read('explore', { notePath: CURRENT_PATH })
  assert.deepEqual(explore.links.map((row) => row.notePath), expected)
  assert.deepEqual((await fx.api.study.knowledgeDiffCandidates(CURRENT_PATH)).map((row) => row.notePath), expected)

  fx.control.text = JSON.stringify({ items: [] })
  const accepted = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: expected[0] })
  assert.equal(accepted.ok, true)
  assert.equal(fx.requests.length, 1)

  const outside = fx.api.getHistory().map((row) => row.notePath).find((p) => p !== CURRENT_PATH && !expected.includes(p))
  assert.ok(outside)
  assertProtocolError(await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: outside }), 'not-related', '这篇笔记不在相关笔记候选中')
  assert.equal(fx.requests.length, 1)
})

test('knowledgeDiff read-only 与 vault-blocked 返回四字段错误且模型 0 调用', async (t) => {
  const fx = await makeEngine(t)
  const previousPath = await defaultPair(fx.api)
  const requests2 = []
  const control2 = { text: JSON.stringify({ items: [] }), error: null }
  const ctx2 = makeModelCtx(requests2, control2)
  ctx2.effect = (fn) => { const dispose = fn(); if (typeof dispose === 'function') t.after(dispose) }
  const readOnlyApi = apply(ctx2, {
    vaultPath: fx.vaultPath, stateDir: fx.stateDir, noteRoot: ROOT, autoStart: false,
    exposeController: true, provider: 'fake', model: 'fake', enableMnemon: false, openInObsidian: false,
  })
  await readOnlyApi.ready
  assert.equal(readOnlyApi.isReadOnly(), true)
  const readOnlyMessage = readOnlyApi.getConfig().readOnlyMessage
  assert.ok(readOnlyMessage)
  const ro = await readOnlyApi.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })
  assertProtocolError(ro, 'read-only', readOnlyMessage)
  assert.equal(requests2.length, 0)

  fx.api.setVaultAccess({ ok: false, code: 'denied', detail: 'KD blocked fixture' })
  const blocked = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })
  assertProtocolError(blocked, 'vault-blocked')
  assert.equal(blocked.blocked, true)
  assert.equal(fx.requests.length, 0)
})

test('knowledgeDiff 模型失败为 502，无效 JSON 为 409，均按四字段返回', async (t) => {
  const fx = await makeEngine(t)
  const previousPath = await defaultPair(fx.api)
  fx.control.text = 'not a json object'
  const invalid = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })
  assertProtocolError(invalid, 'knowledge-diff-invalid-json', '模型返回的知识对照格式无效')
  assert.equal(fx.requests.length, 1)

  fx.control.error = new Error('model blew up')
  const failed = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })
  assertProtocolError(failed, 'knowledge-diff-model-failed', '模型暂时无法生成知识对照')
  assert.equal(failed.message.includes('model blew up'), false)
})

test('knowledgeDiff 并发同结果 EEXIST 重读为 reused；篡改报告冲突；不同结果另写', async (t) => {
  const fx = await makeEngine(t)
  const previousPath = await defaultPair(fx.api)
  fx.control.text = successReply()
  const [one, two] = await Promise.all([
    fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath }),
    fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath }),
  ])
  assert.equal(one.ok, true); assert.equal(two.ok, true)
  assert.equal(one.reportPath, two.reportPath)
  assert.equal(one.reused, false)
  assert.equal(two.reused, true)
  const before = await readFile(join(fx.vaultPath, one.reportPath), 'utf8')
  const created = parseKnowledgeDiffReportCreatedAt(before)
  assert.ok(created)

  fx.control.text = successReply()
  const reused = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })
  assert.equal(reused.reused, true)
  assert.equal(parseKnowledgeDiffReportCreatedAt(await readFile(join(fx.vaultPath, one.reportPath), 'utf8')), created)

  const tampered = before.replace('模型归纳，非事实核验。', '模型归纳，非事实核验。被篡改')
  await writeFile(join(fx.vaultPath, one.reportPath), tampered)
  const conflict = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })
  assertProtocolError(conflict, 'knowledge-diff-report-conflict')
  assert.equal(await readFile(join(fx.vaultPath, one.reportPath), 'utf8'), tampered)

  fx.control.text = JSON.stringify({ items: [{ ...successCandidates()[0], conditions: '换成不同条件'}] })
  const different = await fx.api.knowledgeDiff({ notePath: CURRENT_PATH, previousNotePath: previousPath })
  assert.equal(different.ok, true)
  assert.equal(different.reused, false)
  assert.notEqual(different.reportPath, one.reportPath)
  assert.equal(await readFile(join(fx.vaultPath, one.reportPath), 'utf8'), tampered)
})
