import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'

function fakeCtx(classification) {
  return {
    get: () => undefined,
    effect: (fn) => fn(),
    tools: { register: () => () => {} },
    llm: {
      listProviders: () => [{ id: 'fake', models: [{ id: 'fake-model' }] }],
      stream: async function* ({ system }) {
        const current = typeof classification === 'function' ? classification() : classification
        const reply = system.includes('分类助手')
          ? current
          : { summary: '摘要', keyPoints: [{title:'示例主题',points:['已核对的示例要点']}], contentType: 'other' }
        yield { type: 'text-delta', text: JSON.stringify(reply) }
      },
    },
  }
}

async function waitFor(predicate, timeoutMs = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  return false
}

function seedFullPending(root) {
  mkdirSync(join(root, 'state'), { recursive: true })
  const pendingCandidates = {}
  for (let i = 0; i < 200; i += 1) {
    const id = 'Seed' + String(i).padStart(7, '0')
    const key = 'youtube:' + id
    pendingCandidates[key] = {
      key,
      title: '种子 ' + i,
      url: 'https://youtu.be/' + id,
      source: 'youtube',
      videoId: id,
      createdAt: i + 1,
    }
  }
  writeFileSync(join(root, 'state', 'state.json'), JSON.stringify({ pendingCandidates }))
}

function makeApi(classification, root) {
  return apply(fakeCtx(classification), {
    vaultPath: join(root, 'vault'),
    stateDir: join(root, 'state'),
    autoStart: false,
    exposeController: true,
    provider: 'fake',
    model: 'fake-model',
    enableMnemon: false,
    fetchContent: false,
    fetchTranscript: false,
    openInObsidian: false,
  })
}

test('automatic uncertain classification creates a pending candidate without a note', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-pending-gate-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const api = makeApi({ isCourse: null, subject: '音乐', title: '不确定的视频' }, root)
  await api.ready
  const result = await api.scan({ title: '不确定的视频', url: 'https://youtu.be/ExamplePending01', automatic: true })
  assert.equal(result.ok, true)
  assert.equal(result.pending, true)
  assert.equal(api.getHistory().length, 0)
  const snapshot = await api.getSnapshot()
  assert.equal(snapshot.pendingCount, 1)
  assert.equal(snapshot.pendingCandidates.length, 1)
  assert.equal(snapshot.pendingCandidates[0].reason, 'uncertain-model')
})

test('confirmPending writes the note and removes the candidate', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-pending-confirm-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const api = makeApi({ isCourse: null, subject: '音乐', title: '确认的视频' }, root)
  await api.ready
  const result = await api.scan({ title: '确认的视频', url: 'https://youtu.be/ExamplePending02', automatic: true })
  assert.equal(result.pending, true)
  const key = result.candidate.key
  const queued = api.confirmPending(key)
  assert.equal(queued.queued, true)
  assert.equal(await waitFor(() => api.getHistory().length === 1), true)
  const snapshot = await api.getSnapshot()
  assert.equal(snapshot.pendingCount, 0)
  assert.equal(snapshot.history.length, 1)
})

test('ignorePending marks the video ignored and removes the candidate', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-pending-ignore-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const api = makeApi({ isCourse: null, subject: '音乐', title: '忽略的视频' }, root)
  await api.ready
  const result = await api.scan({ title: '忽略的视频', url: 'https://youtu.be/ExamplePending03', automatic: true })
  assert.equal(result.pending, true)
  const ignored = api.ignorePending(result.candidate.key)
  assert.equal(ignored.ignored, true)
  assert.equal(api.getHistory().length, 0)
  const snapshot = await api.getSnapshot()
  assert.equal(snapshot.pendingCount, 0)
  const state = JSON.parse(readFileSync(join(root, 'state', 'state.json'), 'utf8'))
  assert.ok(Object.values(state.seen).some((entry) => entry?.ignored === true))
})

test('manual scan of a pending candidate confirms it without a second click', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-pending-manual-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const api = makeApi({ isCourse: null, subject: '音乐', title: '手动确认的视频' }, root)
  await api.ready
  const result = await api.scan({ title: '手动确认的视频', url: 'https://youtu.be/ExamplePending04', automatic: true })
  assert.equal(result.pending, true)
  const manual = await api.scan({ title: '手动确认的视频', url: 'https://youtu.be/ExamplePending04' })
  assert.equal(manual.ok, true)
  assert.equal(api.getHistory().length, 1)
  assert.equal((await api.getSnapshot()).pendingCount, 0)
})

test('manual override reclassifies instead of defaulting to unclassified', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-pending-override-subject-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let phase = 0
  const api = makeApi(() => (phase === 0
    ? { isCourse: null, subject: '音乐', title: '被忽略的视频' }
    : { isCourse: null, subject: '历史', title: '被忽略的视频' }), root)
  await api.ready
  const result = await api.scan({ title: '被忽略的视频', url: 'https://youtu.be/ExamplePending06', automatic: true })
  assert.equal(result.pending, true)
  api.ignorePending(result.candidate.key)
  phase = 1
  const confirmed = await api.scan({ title: '被忽略的视频', url: 'https://youtu.be/ExamplePending06', userConfirmed: true })
  assert.equal(confirmed.ok, true)
  const state = JSON.parse(readFileSync(join(root, 'state', 'state.json'), 'utf8'))
  assert.ok(state.subjects['历史'], 'manual override should use the classifier subject')
  assert.equal(state.subjects['未分类'], undefined)
})

test('pending candidates stop at 200 and suppress repeated detection', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-pending-full-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const api = makeApi({ isCourse: null, subject: '音乐', title: '批量待确认' }, root)
  await api.ready
  for (let i = 0; i < 200; i += 1) {
    const id = 'Bulk' + String(i).padStart(7, '0')
    const result = await api.scan({ title: '批量 ' + i, url: 'https://youtu.be/' + id, automatic: true })
    assert.equal(result.pending, true)
  }
  assert.equal((await api.getSnapshot()).pendingCount, 200)
  const overflow = await api.scan({ title: '第 201 条', url: 'https://youtu.be/Bulk0000200', automatic: true })
  assert.equal(overflow.ok, false)
  assert.equal(overflow.code, 'pending-full')
  assert.equal(api.getHistory().length, 0)
  const again = await api.scan({ title: '第 201 条', url: 'https://youtu.be/Bulk0000200', automatic: true })
  assert.equal(again.skipped, true)
  assert.equal(again.code, 'pending-full-suppressed')
  const manual = await api.scan({ title: '第 201 条', url: 'https://youtu.be/Bulk0000200' })
  assert.equal(manual.ok, true)
  assert.equal(api.getHistory().length, 1)
})

test('restarting with 200 candidates rejects new pending candidates but suppresses repeats', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-pending-restart-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  seedFullPending(root)
  const api = makeApi({ isCourse: null, subject: '音乐', title: '新视频' }, root)
  await api.ready
  const snapshot = await api.getSnapshot()
  assert.equal(snapshot.pendingCount, 200)
  const result = await api.scan({ title: '新视频', url: 'https://youtu.be/Bulk9999999', automatic: true })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'pending-full')
  assert.equal(api.getHistory().length, 0)
  const again = await api.scan({ title: '新视频', url: 'https://youtu.be/Bulk9999999', automatic: true })
  assert.equal(again.skipped, true)
  assert.equal(again.code, 'pending-full-suppressed')
  api.stop()
})

test('explicit knowledge video still generates a note when pending is full', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-pending-knowledge-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  seedFullPending(root)
  const api = makeApi({ isCourse: true, subject: '历史', title: '知识视频' }, root)
  await api.ready
  const result = await api.scan({ title: '知识视频', url: 'https://youtu.be/Knowledge01', automatic: true })
  assert.equal(result.ok, true)
  assert.notEqual(result.pending, true)
  assert.equal(api.getHistory().length, 1)
  assert.equal((await api.getSnapshot()).pendingCount, 200)
  api.stop()
})

test('manual scan of an ignored video requires explicit userConfirmed', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-pending-override-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const api = makeApi({ isCourse: null, subject: '音乐', title: '被忽略的视频' }, root)
  await api.ready
  const result = await api.scan({ title: '被忽略的视频', url: 'https://youtu.be/ExamplePending05', automatic: true })
  api.ignorePending(result.candidate.key)
  const blocked = await api.scan({ title: '被忽略的视频', url: 'https://youtu.be/ExamplePending05' })
  assert.equal(blocked.ok, true)
  assert.equal(blocked.code, 'manual-override-required')
  const confirmed = await api.scan({ title: '被忽略的视频', url: 'https://youtu.be/ExamplePending05', userConfirmed: true })
  assert.equal(confirmed.ok, true)
  assert.equal(api.getHistory().length, 1)
})
