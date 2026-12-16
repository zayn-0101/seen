import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { defaultState } from '../lib/state.js'
import { COLLECTION_PREVIEW_TTL_MS, COLLECTION_PREVIEW_MAX } from '../lib/collection-import.js'

const COLLECTION_DEPS = Symbol.for('seen.collection.testDeps')
const BV = 'BV1xx411c7mD'

function ytId(i) {
  return ('v' + String(i).padStart(10, 'a')).slice(0, 11)
}

function makeCtx() {
  return {
    get: () => undefined,
    effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    tools: { register: () => () => {} },
    llm: {
      listProviders: () => [{ id: 'fake', models: [{ id: 'fake-model' }] }],
      stream: async function* () { yield { type: 'text-delta', text: '{}' } },
    },
  }
}

function makeView(count = 3) {
  return {
    bvid: BV,
    title: '线性代数',
    pages: Array.from({ length: count }, (_, i) => ({ cid: 1000 + i, page: i + 1, part: '第' + (i + 1) + '讲', duration: 100 + i })),
  }
}

function makeYtPayload(ids) {
  return {
    title: '机器学习合集',
    entries: ids.map((id, i) => ({ videoId: id, title: '视频' + (i + 1), durationSec: 100 + i })),
  }
}

async function makeEngine(t, options = {}) {
  const deps = options.deps || {}
  const dir = await mkdtemp(join(tmpdir(), 'seen-e5-b-'))
  const vaultPath = join(dir, 'vault')
  const stateDir = join(dir, 'state')
  await mkdir(vaultPath, { recursive: true })
  await mkdir(stateDir, { recursive: true })
  if (options.state) await writeFile(join(stateDir, 'state.json'), JSON.stringify(options.state))
  if (options.lock) await writeFile(join(stateDir, 'instance.lock'), String(process.ppid))
  const api = apply(makeCtx(), {
    vaultPath, stateDir, noteRoot: '视频笔记', autoStart: false, exposeController: true,
    provider: 'fake', model: 'fake-model', enableMnemon: false, openInObsidian: false,
    [COLLECTION_DEPS]: deps,
  })
  await api.ready
  t.after(async () => { try { api.stop() } catch {} ; await rm(dir, { recursive: true, force: true }) })
  return { api, dir, vaultPath, stateDir }
}

test('collection controller exposes the three collection methods after apply', async (t) => {
  const fx = await makeEngine(t)
  assert.equal(typeof fx.api.collectionPreview, 'function')
  assert.equal(typeof fx.api.collectionPreviewPage, 'function')
  assert.equal(typeof fx.api.collectionEnqueue, 'function')
  assert.equal(fx.api.collectionPreview.constructor.name, 'AsyncFunction')
  assert.equal(fx.api.collectionPreviewPage.constructor.name, 'AsyncFunction')
  assert.equal(fx.api.collectionEnqueue.constructor.name, 'AsyncFunction')
})

test('collectionPreview B 站多 P: full original pages order, fields, identity and title, ?p=2 does not narrow', async (t) => {
  const calls = []
  const deps = { now: () => 5000, fetchView: async (...args) => { calls.push(args); return makeView(3) } }
  const fx = await makeEngine(t, { deps })
  const res = await fx.api.collectionPreview({ url: 'https://www.bilibili.com/video/' + BV + '?p=2' })
  assert.equal(res.ok, true)
  assert.equal(res.source, 'bilibili')
  assert.equal(res.title, '线性代数')
  assert.equal(res.sourceUrl, 'https://www.bilibili.com/video/' + BV)
  assert.equal(res.total, 3)
  assert.equal(res.page, 1)
  assert.equal(res.pageSize, 20)
  assert.equal(res.totalPages, 1)
  assert.equal(res.hasMore, false)
  assert.equal(res.expiresAt, 5000 + COLLECTION_PREVIEW_TTL_MS)
  assert.match(res.previewId, /^[0-9a-f]{32}$/)
  assert.deepEqual(res.items.map(i => i.index), [1, 2, 3])
  assert.deepEqual(res.items.map(i => i.page), [1, 2, 3])
  assert.deepEqual(res.items.map(i => i.part), ['第1讲', '第2讲', '第3讲'])
  assert.deepEqual(res.items.map(i => i.durationSec), [100, 101, 102])
  assert.deepEqual(res.items.map(i => i.identity), ['bilibili:' + BV + ':p1', 'bilibili:' + BV + ':p2', 'bilibili:' + BV + ':p3'])
  assert.equal(res.items[0].title, '线性代数')
  assert.equal(res.items[1].title, '线性代数 - P2 第2讲')
  assert.deepEqual(res.items.map(i => i.url), ['https://www.bilibili.com/video/' + BV + '?p=1', 'https://www.bilibili.com/video/' + BV + '?p=2', 'https://www.bilibili.com/video/' + BV + '?p=3'])
  assert.ok(res.items.every(i => i.source === 'bilibili' && i.status === 'new'))
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], BV)
  assert.equal(calls[0][1], 1)
  assert.equal(calls[0][2].signal, undefined)
})

test('collectionPreview YouTube: normalized playlist URL, entries order, unavailable and duplicate statuses', async (t) => {
  const calls = []
  const entries = [
    { videoId: 'aaaaaaaaaaa', title: '第一集', durationSec: 100 },
    { videoId: 'bbbbbbbbbbb', title: '第二集', durationSec: 101 },
    { videoId: 'aaaaaaaaaaa', title: '重复的第一集', durationSec: 102 },
    { videoId: '', title: '坏条目', durationSec: 103 },
  ]
  const deps = { fetchYoutubePlaylist: async (...args) => { calls.push(args); return { title: '机器学习合集', entries } } }
  const fx = await makeEngine(t, { deps })
  const res = await fx.api.collectionPreview({ url: 'https://www.YouTube.com/playlist?list=PLtest_123&si=evil' })
  assert.equal(res.ok, true)
  assert.equal(res.source, 'youtube')
  assert.equal(res.title, '机器学习合集')
  assert.equal(res.sourceUrl, 'https://www.youtube.com/playlist?list=PLtest_123')
  assert.equal(res.total, 4)
  assert.deepEqual(res.items.map(i => i.index), [1, 2, 3, 4])
  assert.deepEqual(res.items.map(i => i.status), ['new', 'new', 'duplicate', 'unavailable'])
  assert.equal(res.items[2].duplicateOf, 1)
  assert.equal(res.items[0].identity, 'youtube:aaaaaaaaaaa')
  assert.equal(res.items[3].identity, '')
  assert.equal(res.items[3].url, '')
  assert.ok(res.items.every(i => i.source === 'youtube' && i.page === null && i.part === null))
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'PLtest_123')
  assert.equal(calls[0][1].signal, undefined)
})

test('collectionPreview invalid input never calls fetch; fetch failure is collection-fetch-failed four-field error', async (t) => {
  let called = 0
  const deps = { fetchView: async () => { called += 1; throw new Error('boom-network') }, fetchYoutubePlaylist: async () => { called += 1; throw new Error('boom-playlist') } }
  const fx = await makeEngine(t, { deps })
  for (const input of [{ url: '' }, { url: '   ' }, {}, null]) {
    const res = await fx.api.collectionPreview(input)
    assert.equal(res.ok, false)
    assert.equal(res.code, 'invalid-input')
    assert.equal(res.message, '请输入要预览的合集链接')
    assert.equal(res.error, res.message)
  }
  assert.equal(called, 0)
  const failed = await fx.api.collectionPreview({ url: 'https://www.bilibili.com/video/' + BV })
  assert.deepEqual(failed, { ok: false, code: 'collection-fetch-failed', message: '暂时无法读取合集信息，请稍后重试', error: '暂时无法读取合集信息，请稍后重试' })
  const ytFailed = await fx.api.collectionPreview({ url: 'https://www.youtube.com/playlist?list=PLx' })
  assert.equal(ytFailed.code, 'collection-fetch-failed')
})

test('collectionPreview passes through not-a-collection and collection-too-large without storing preview', async (t) => {
  const deps = { fetchView: async () => makeView(1) }
  const fx = await makeEngine(t, { deps })
  const one = await fx.api.collectionPreview({ url: 'https://www.bilibili.com/video/' + BV })
  assert.deepEqual(one, { ok: false, code: 'not-a-collection', message: '这不是可以分批导入的合集', error: '这不是可以分批导入的合集' })
  deps.fetchView = async () => makeView(201)
  const big = await fx.api.collectionPreview({ url: 'https://www.bilibili.com/video/' + BV })
  assert.equal(big.code, 'collection-too-large')
  assert.equal(big.error, big.message)
})

test('collectionPreviewPage paginates default 20, custom pageSize, last page and hasMore with complete index coverage', async (t) => {
  const deps = { fetchView: async () => makeView(45) }
  const fx = await makeEngine(t, { deps })
  const first = await fx.api.collectionPreview({ url: 'https://www.bilibili.com/video/' + BV })
  assert.equal(first.total, 45)
  assert.equal(first.page, 1)
  assert.equal(first.pageSize, 20)
  assert.equal(first.totalPages, 3)
  assert.equal(first.hasMore, true)
  assert.deepEqual(first.items.map(i => i.index), Array.from({ length: 20 }, (_, i) => i + 1))
  const p2 = await fx.api.collectionPreviewPage({ previewId: first.previewId, page: 2, pageSize: 20 })
  assert.equal(p2.ok, true)
  assert.equal(p2.previewId, first.previewId)
  assert.equal(p2.page, 2)
  assert.equal(p2.hasMore, true)
  assert.deepEqual(p2.items.map(i => i.index), Array.from({ length: 20 }, (_, i) => i + 21))
  const p3 = await fx.api.collectionPreviewPage({ previewId: first.previewId, page: 3, pageSize: 20 })
  assert.equal(p3.hasMore, false)
  assert.deepEqual(p3.items.map(i => i.index), [41, 42, 43, 44, 45])
  const all = [...first.items, ...p2.items, ...p3.items].map(i => i.index)
  assert.deepEqual(all, Array.from({ length: 45 }, (_, i) => i + 1))
  const again = await fx.api.collectionPreviewPage({ previewId: first.previewId })
  assert.deepEqual(again.items.map(i => i.index), first.items.map(i => i.index))
  const wide = await fx.api.collectionPreviewPage({ previewId: first.previewId, page: 1, pageSize: 50 })
  assert.equal(wide.pageSize, 50)
  assert.equal(wide.totalPages, 1)
  assert.equal(wide.hasMore, false)
  assert.equal(wide.items.length, 45)
})

test('collectionPreviewPage rejects invalid page/pageSize and unknown/expired preview with fixed errors', async (t) => {
  const deps = { fetchView: async () => makeView(45) }
  const fx = await makeEngine(t, { deps })
  const first = await fx.api.collectionPreview({ url: 'https://www.bilibili.com/video/' + BV })
  for (const arg of [{ page: 0 }, { page: 4 }, { page: -1 }, { page: 1.5 }, { page: 'abc' }, { page: 1, pageSize: 0 }, { page: 1, pageSize: 51 }, { page: 1, pageSize: 1.5 }]) {
    const res = await fx.api.collectionPreviewPage({ previewId: first.previewId, ...arg })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'invalid-page')
    assert.equal(res.message, '分页参数无效')
    assert.equal(res.error, res.message)
  }
  const unknown = await fx.api.collectionPreviewPage({ previewId: '0'.repeat(32) })
  assert.equal(unknown.code, 'collection-preview-expired')
  assert.equal(unknown.error, unknown.message)
})

test('preview cache TTL expiry: before TTL ok, at TTL 409 collection-preview-expired and entry is cleared', async (t) => {
  let clock = 1000
  const deps = { now: () => clock, fetchView: async () => makeView(3) }
  const fx = await makeEngine(t, { deps })
  const first = await fx.api.collectionPreview({ url: 'https://www.bilibili.com/video/' + BV })
  assert.equal(first.expiresAt, 1000 + COLLECTION_PREVIEW_TTL_MS)
  clock = 1000 + COLLECTION_PREVIEW_TTL_MS - 1
  assert.equal((await fx.api.collectionPreviewPage({ previewId: first.previewId })).ok, true)
  clock = 1000 + COLLECTION_PREVIEW_TTL_MS
  const expired = await fx.api.collectionPreviewPage({ previewId: first.previewId })
  assert.equal(expired.ok, false)
  assert.equal(expired.code, 'collection-preview-expired')
  assert.equal(expired.message, '预览已过期，请重新获取合集信息')
  assert.equal(expired.error, expired.message)
  assert.equal((await fx.api.collectionPreviewPage({ previewId: first.previewId })).code, 'collection-preview-expired')
})

test('preview cache keeps at most 20 entries and evicts the oldest on the 21st put', async (t) => {
  const deps = { now: () => 1000, fetchYoutubePlaylist: async () => makeYtPayload(['aaaaaaaaaaa', 'bbbbbbbbbbb']) }
  const fx = await makeEngine(t, { deps })
  const ids = []
  for (let i = 0; i < COLLECTION_PREVIEW_MAX; i++) ids.push((await fx.api.collectionPreview({ url: 'https://www.youtube.com/playlist?list=P' + i })).previewId)
  assert.equal(new Set(ids).size, 20)
  assert.equal((await fx.api.collectionPreviewPage({ previewId: ids[0] })).ok, true)
  const extra = await fx.api.collectionPreview({ url: 'https://www.youtube.com/playlist?list=Pnew' })
  assert.equal(extra.ok, true)
  assert.equal((await fx.api.collectionPreviewPage({ previewId: ids[0] })).code, 'collection-preview-expired')
  assert.equal((await fx.api.collectionPreviewPage({ previewId: ids[1] })).ok, true)
  assert.equal((await fx.api.collectionPreviewPage({ previewId: extra.previewId })).ok, true)
})

test('preview/status is computed live from history: collected excludes failed/incomplete/no-notePath; removed; queued; state changes update next page', async (t) => {
  const ids = [ytId(1), ytId(2), ytId(3), ytId(4), ytId(5), ytId(6)]
  let tasks = []
  const deps = {
    fetchYoutubePlaylist: async () => makeYtPayload(ids),
    getHistory: () => [
      { source: 'youtube', videoId: ids[0], notePath: '笔记/a.md', status: 'committed' },
      { source: 'youtube', videoId: ids[1], notePath: '笔记/b.md', status: 'failed' },
      { source: 'youtube', videoId: ids[2], notePath: '笔记/c.md', status: 'incomplete' },
      { source: 'youtube', videoId: ids[3], notePath: '', status: 'committed' },
    ],
    removed: [{ source: 'youtube', videoId: ids[4] }],
    listTasks: () => tasks,
  }
  const fx = await makeEngine(t, { deps })
  const first = await fx.api.collectionPreview({ url: 'https://www.youtube.com/playlist?list=PLstate' })
  assert.deepEqual(first.items.map(i => i.status), ['collected', 'new', 'new', 'new', 'removed', 'new'])
  tasks = [{ key: 'youtube:' + ids[5], state: 'queued' }]
  const second = await fx.api.collectionPreviewPage({ previewId: first.previewId })
  assert.equal(second.items[5].status, 'queued')
  tasks = [{ key: 'youtube:' + ids[5], state: 'failed' }]
  assert.equal((await fx.api.collectionPreviewPage({ previewId: first.previewId })).items[5].status, 'new')
  tasks = [{ key: 'youtube:' + ids[5], state: 'preparing' }]
  assert.equal((await fx.api.collectionPreviewPage({ previewId: first.previewId })).items[5].status, 'queued')
})

test('controller queued matching uses seenKey: B 站 P1 matches bvid:<BV>, P2 requires bvid:<BV>:p2', async (t) => {
  let tasks = [{ key: 'bvid:' + BV, state: 'queued' }]
  const deps = { fetchView: async () => makeView(3), listTasks: () => tasks }
  const fx = await makeEngine(t, { deps })
  const first = await fx.api.collectionPreview({ url: 'https://www.bilibili.com/video/' + BV })
  assert.deepEqual(first.items.map(i => i.status), ['queued', 'new', 'new'])
  tasks = [{ key: 'bvid:' + BV + ':p2', state: 'preparing' }]
  assert.deepEqual((await fx.api.collectionPreviewPage({ previewId: first.previewId })).items.map(i => i.status), ['new', 'queued', 'new'])
  tasks = [{ key: 'bvid:' + BV + ':p1', state: 'queued' }]
  assert.deepEqual((await fx.api.collectionPreviewPage({ previewId: first.previewId })).items.map(i => i.status), ['new', 'new', 'new'])
})

test('collectionEnqueue readOnly returns four-field read-only with engine.getConfig().readOnlyMessage and preview/page remain readable', async (t) => {
  const deps = { fetchView: async () => makeView(3) }
  const fx = await makeEngine(t, { deps, lock: true })
  assert.equal(fx.api.isReadOnly(), true)
  const preview = await fx.api.collectionPreview({ url: 'https://www.bilibili.com/video/' + BV })
  assert.equal(preview.ok, true)
  assert.equal((await fx.api.collectionPreviewPage({ previewId: preview.previewId })).ok, true)
  const res = await fx.api.collectionEnqueue({ previewId: preview.previewId, indexes: [1] })
  const message = fx.api.getConfig().readOnlyMessage
  assert.deepEqual(res, { ok: false, code: 'read-only', message, error: message })
})

test('collectionEnqueue accepts all new indices in ascending order regardless of request order, with exact accepted taskIds', async (t) => {
  const deps = { fetchYoutubePlaylist: async () => makeYtPayload(['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']) }
  const fx = await makeEngine(t, { deps })
  const preview = await fx.api.collectionPreview({ url: 'https://www.youtube.com/playlist?list=PLenqueue' })
  const calls = []
  fx.api.enqueueTask = (input) => { calls.push(input); return { ok: true, accepted: true, taskId: 'task-' + input.url.split('=')[1], state: 'queued' } }
  const res = await fx.api.collectionEnqueue({ previewId: preview.previewId, indexes: [3, 1, 2] })
  assert.equal(res.ok, true)
  assert.equal(res.acceptedCount, 3)
  assert.deepEqual(res.accepted.map(a => a.index), [1, 2, 3])
  assert.deepEqual(res.accepted.map(a => a.identity), preview.items.map(i => i.identity))
  assert.deepEqual(res.accepted.map(a => a.title), preview.items.map(i => i.title))
  assert.deepEqual(res.accepted.map(a => a.taskId), ['task-aaaaaaaaaaa', 'task-bbbbbbbbbbb', 'task-ccccccccccc'])
  assert.deepEqual(res.remainingIndexes, [])
  assert.equal(res.stopped, null)
  assert.equal(calls.length, 3)
  assert.deepEqual(calls.map(c => c.url), preview.items.map(i => i.url))
  assert.deepEqual(calls[0], { url: preview.items[0].url, title: preview.items[0].title, source: 'youtube' })
})

test('collectionEnqueue invalid indexes return invalid-index before any enqueue call', async (t) => {
  const deps = { fetchYoutubePlaylist: async () => makeYtPayload(['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']) }
  const fx = await makeEngine(t, { deps })
  const preview = await fx.api.collectionPreview({ url: 'https://www.youtube.com/playlist?list=PLbadidx' })
  let calls = 0
  fx.api.enqueueTask = () => { calls += 1; return { ok: true, taskId: 'x' } }
  const bad = [[], [0], [4], [1.5], ['1'], [1, 1], Array.from({ length: 21 }, (_, i) => i + 1), undefined, '1']
  for (const indexes of bad) {
    const res = await fx.api.collectionEnqueue({ previewId: preview.previewId, indexes })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'invalid-index')
    assert.equal(res.message, '所选条目无效，请重新选择')
    assert.equal(res.error, res.message)
  }
  assert.equal(calls, 0)
})

test('collectionEnqueue whole-batch precheck blocks any non-new selection with full sorted blocked list and 0 enqueue', async (t) => {
  const ids = [ytId(1), ytId(2), ytId(3), ytId(4), ytId(5), ytId(4), '']
  const deps = {
    fetchYoutubePlaylist: async () => makeYtPayload(ids),
    getHistory: () => [{ source: 'youtube', videoId: ytId(1), notePath: '笔记/x.md', status: 'committed' }],
    removed: [{ source: 'youtube', videoId: ytId(2) }],
    listTasks: () => [{ key: 'youtube:' + ytId(3), state: 'queued' }],
  }
  const fx = await makeEngine(t, { deps })
  const preview = await fx.api.collectionPreview({ url: 'https://www.youtube.com/playlist?list=PLblock' })
  assert.deepEqual(preview.items.map(i => i.status), ['collected', 'removed', 'queued', 'new', 'new', 'duplicate', 'unavailable'])
  let calls = 0
  fx.api.enqueueTask = () => { calls += 1; return { ok: true, taskId: 'should-not' } }
  const res = await fx.api.collectionEnqueue({ previewId: preview.previewId, indexes: [4, 1, 2, 3, 6, 7] })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'collection-entry-unavailable')
  assert.equal(res.message, '所选条目已收录、已移出或在队列中，请重新预览后再选')
  assert.equal(res.error, res.message)
  assert.deepEqual(res.blocked, [
    { index: 1, status: 'collected' }, { index: 2, status: 'removed' }, { index: 3, status: 'queued' },
    { index: 6, status: 'duplicate' }, { index: 7, status: 'unavailable' },
  ])
  assert.equal(calls, 0)
})

test('collectionEnqueue queue-full stops immediately, keeps accepted, leaves current and following indexes sorted in remainingIndexes; retry advances them', async (t) => {
  const ids = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd', 'eeeeeeeeeee']
  const deps = { fetchYoutubePlaylist: async () => makeYtPayload(ids) }
  const fx = await makeEngine(t, { deps })
  const preview = await fx.api.collectionPreview({ url: 'https://www.youtube.com/playlist?list=PLfull' })
  const calls = []
  let acceptAll = false
  fx.api.enqueueTask = (input) => {
    calls.push(input.url)
    if (!acceptAll && calls.length > 2) return { ok: false, code: 'queue-full', message: '等待整理的视频已满，请稍后再试' }
    return { ok: true, accepted: true, taskId: 'task-' + input.url.split('=')[1], state: 'queued' }
  }
  const first = await fx.api.collectionEnqueue({ previewId: preview.previewId, indexes: [5, 2, 4, 1, 3] })
  assert.equal(first.ok, true)
  assert.equal(first.acceptedCount, 2)
  assert.deepEqual(first.accepted.map(a => a.index), [1, 2])
  assert.deepEqual(first.accepted.map(a => a.taskId), ['task-aaaaaaaaaaa', 'task-bbbbbbbbbbb'])
  assert.deepEqual(first.remainingIndexes, [3, 4, 5])
  assert.equal(first.stopped, 'queue-full')
  assert.equal(calls.length, 3)
  assert.equal(calls[2], 'https://www.youtube.com/watch?v=ccccccccccc')
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(calls.length, 3)
  acceptAll = true
  const second = await fx.api.collectionEnqueue({ previewId: preview.previewId, indexes: [5, 3, 4] })
  assert.equal(second.acceptedCount, 3)
  assert.deepEqual(second.accepted.map(a => a.index), [3, 4, 5])
  assert.deepEqual(second.remainingIndexes, [])
  assert.equal(second.stopped, null)
  assert.equal(new Set([...first.accepted, ...second.accepted].map(a => a.taskId)).size, 5)
})

test('collectionEnqueue with first item queue-full returns the same 202-shape with acceptedCount 0 and all indexes remaining', async (t) => {
  const deps = { fetchYoutubePlaylist: async () => makeYtPayload(['aaaaaaaaaaa', 'bbbbbbbbbbb']) }
  const fx = await makeEngine(t, { deps })
  const preview = await fx.api.collectionPreview({ url: 'https://www.youtube.com/playlist?list=PLzero' })
  let calls = 0
  fx.api.enqueueTask = () => { calls += 1; return { ok: false, code: 'queue-full', message: '等待整理的视频已满，请稍后再试' } }
  const res = await fx.api.collectionEnqueue({ previewId: preview.previewId, indexes: [2, 1] })
  assert.deepEqual(Object.keys(res).sort(), ['accepted', 'acceptedCount', 'ok', 'remainingIndexes', 'stopped'])
  assert.deepEqual(res, { ok: true, acceptedCount: 0, accepted: [], remainingIndexes: [1, 2], stopped: 'queue-full' })
  assert.equal(calls, 1)
})

test('concurrent collectionEnqueue on the same preview accepts one request and blocks the other as queued', async (t) => {
  const fakeTasks = []
  const deps = { fetchYoutubePlaylist: async () => makeYtPayload(['aaaaaaaaaaa', 'bbbbbbbbbbb']), listTasks: () => fakeTasks }
  const fx = await makeEngine(t, { deps })
  const preview = await fx.api.collectionPreview({ url: 'https://www.youtube.com/playlist?list=PLconcurrent' })
  let calls = 0
  fx.api.enqueueTask = async (input) => {
    calls += 1
    await new Promise(resolve => setTimeout(resolve, 20))
    const id = input.url.split('=')[1]
    fakeTasks.push({ taskId: 'task-' + id, key: 'youtube:' + id, state: 'queued' })
    return { ok: true, accepted: true, taskId: 'task-' + id, state: 'queued' }
  }
  const [a, b] = await Promise.all([
    fx.api.collectionEnqueue({ previewId: preview.previewId, indexes: [1, 2] }),
    fx.api.collectionEnqueue({ previewId: preview.previewId, indexes: [2, 1] }),
  ])
  const ok = [a, b].find(r => r.ok === true)
  const blocked = [a, b].find(r => r.ok === false)
  assert.equal([a, b].filter(r => r.ok === true).length, 1)
  assert.equal(ok.acceptedCount, 2)
  assert.equal(calls, 2)
  assert.equal(blocked.code, 'collection-entry-unavailable')
  assert.deepEqual(blocked.blocked, [{ index: 1, status: 'queued' }, { index: 2, status: 'queued' }])
  const page = await fx.api.collectionPreviewPage({ previewId: preview.previewId })
  assert.deepEqual(page.items.map(i => i.status), ['queued', 'queued'])
})

test('collection preview/page/enqueue are read-only: state file and state.seen are unchanged, no task enqueued', async (t) => {
  const state = defaultState()
  const deps = { fetchYoutubePlaylist: async () => makeYtPayload(['aaaaaaaaaaa', 'bbbbbbbbbbb']) }
  const fx = await makeEngine(t, { deps, state })
  const statePath = join(fx.stateDir, 'state.json')
  const before = await readFile(statePath, 'utf8')
  const beforeFiles = (await readdir(fx.stateDir, { recursive: true })).sort()
  const preview = await fx.api.collectionPreview({ url: 'https://www.youtube.com/playlist?list=PLreadonly' })
  await fx.api.collectionPreviewPage({ previewId: preview.previewId, page: 1 })
  const after = await readFile(statePath, 'utf8')
  const afterFiles = (await readdir(fx.stateDir, { recursive: true })).sort()
  assert.equal(after, before)
  assert.deepEqual(afterFiles, beforeFiles)
  const parsed = JSON.parse(after)
  assert.deepEqual(parsed.seen, {})
  assert.deepEqual(parsed.removed, {})
  assert.equal(fx.api.listTasks().length, 0)
})

test('collectionEnqueue unexpected enqueueTask rejection becomes collection-internal and does not hang', async (t) => {
  const deps = { fetchYoutubePlaylist: async () => makeYtPayload(['aaaaaaaaaaa', 'bbbbbbbbbbb']) }
  const fx = await makeEngine(t, { deps })
  const preview = await fx.api.collectionPreview({ url: 'https://www.youtube.com/playlist?list=PLthrow' })
  fx.api.enqueueTask = async () => { throw new Error('unexpected') }
  const res = await fx.api.collectionEnqueue({ previewId: preview.previewId, indexes: [1] })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'collection-internal')
  assert.equal(res.error, res.message)
})
