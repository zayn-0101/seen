import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  COLLECTION_PREVIEW_TTL_MS, COLLECTION_PREVIEW_MAX, COLLECTION_MAX_ITEMS,
  COLLECTION_PAGE_SIZE_DEFAULT, COLLECTION_PAGE_SIZE_MAX, COLLECTION_ENQUEUE_BATCH_MAX,
  COLLECTION_ACTIVE_TASK_STATES, COLLECTION_ERROR_MESSAGES, collectionError, parseCollectionInput,
  isYoutubePlaylistId, buildBilibiliCollection, buildYoutubeCollection, annotateCollectionItems,
  collectionPageInfo, normalizeCollectionIndexes, createCollectionPreviewStore,
} from '../lib/collection-import.js'
import { buildBiliDisplayTitle } from '../lib/bilibili.js'
import { videoIdentity } from '../lib/source.js'
import { youtubePlaylistUrl, parseYoutubePlaylistJson, fetchYoutubePlaylist } from '../lib/youtube.js'

const BV = 'BV1xx411c7mD'

function makeView(pages) {
  return { bvid: BV, title: '线性代数', pages }
}

function makePages(count) {
  return Array.from({ length: count }, (_, i) => ({ cid: 1000 + i, page: i + 1, part: '第' + (i + 1) + '讲', duration: 60 + i }))
}

function ytId(i) {
  return ('v' + String(i).padStart(10, 'a')).slice(0, 11)
}

function ytItems(ids = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']) {
  return { title: '机器学习', entries: ids.map((id, i) => ({ id, title: '第' + (i + 1) + '集', duration: 100 + i })) }
}

test('collection constants match protocol v2 and every fixed core error has four fields', () => {
  assert.equal(COLLECTION_PREVIEW_TTL_MS, 600000)
  assert.equal(COLLECTION_PREVIEW_MAX, 20)
  assert.equal(COLLECTION_MAX_ITEMS, 200)
  assert.equal(COLLECTION_PAGE_SIZE_DEFAULT, 20)
  assert.equal(COLLECTION_PAGE_SIZE_MAX, 50)
  assert.equal(COLLECTION_ENQUEUE_BATCH_MAX, 20)
  assert.deepEqual([...COLLECTION_ACTIVE_TASK_STATES], ['queued', 'preparing', 'ready-to-commit', 'committing'])
  const expected = {
    'invalid-input': '请输入要预览的合集链接',
    'invalid-page': '分页参数无效',
    'invalid-index': '所选条目无效，请重新选择',
    'not-a-collection': '这不是可以分批导入的合集',
    'collection-too-large': '合集条目超过 200 条，暂不支持分批导入',
    'collection-preview-expired': '预览已过期，请重新获取合集信息',
    'collection-entry-unavailable': '所选条目已收录、已移出或在队列中，请重新预览后再选',
    'collection-fetch-failed': '暂时无法读取合集信息，请稍后重试',
    'collection-internal': '合集导入暂时不可用，请稍后重试',
  }
  for (const [code, message] of Object.entries(expected)) {
    assert.equal(COLLECTION_ERROR_MESSAGES[code], message)
    const error = collectionError(code)
    assert.deepEqual(error, { ok: false, code, message, error: message })
  }
  const dynamic = collectionError('read-only', '只读：another-instance')
  assert.deepEqual(dynamic, { ok: false, code: 'read-only', message: '只读：another-instance', error: '只读：another-instance' })
})

test('parseCollectionInput accepts B 站 links with an extractable BV (normalizes BV prefix, drops ?p range)', () => {
  const parsed = parseCollectionInput('  https://www.bilibili.com/video/' + BV + '?p=2  ')
  assert.deepEqual(parsed, { ok: true, source: 'bilibili', bvid: BV, sourceUrl: 'https://www.bilibili.com/video/' + BV })
  const lowercasePrefix = parseCollectionInput('https://m.bilibili.com/video/bv1xx411c7mD?spm=1')
  assert.equal(lowercasePrefix.ok, true)
  assert.equal(lowercasePrefix.bvid, BV)
  assert.equal(lowercasePrefix.sourceUrl, 'https://www.bilibili.com/video/' + BV)
})

test('parseCollectionInput rejects malformed preview urls with invalid-input', () => {
  const bad = [null, undefined, 42, '', '   ', 'not a url', 'ftp://youtube.com/playlist?list=abc', 'x'.repeat(2049), 'https://youtube.com/playlist?list=abc\nnext']
  for (const value of bad) assert.equal(parseCollectionInput(value).code, 'invalid-input')
  for (const value of bad) assert.equal(parseCollectionInput(value).message, COLLECTION_ERROR_MESSAGES['invalid-input'])
})

test('parseCollectionInput YouTube: strict new URL host whitelist, no credentials, list charset 1-128', () => {
  const good = [
    'https://www.youtube.com/playlist?list=PLabc_123-xyz',
    'http://youtube.com/playlist?list=abc',
    'https://music.youtube.com/playlist?list=PL1&si=ignored',
    'https://www.youtube-nocookie.com/playlist?list=PL2',
    'HTTPS://WWW.YOUTUBE.COM/playlist?list=PL3',
  ]
  for (const url of good) {
    const parsed = parseCollectionInput(url)
    assert.equal(parsed.ok, true, url)
    assert.equal(parsed.source, 'youtube')
    assert.match(parsed.playlistId, /^[A-Za-z0-9_-]+$/)
    assert.equal(parsed.sourceUrl, 'https://www.youtube.com/playlist?list=' + parsed.playlistId)
  }
  assert.equal(parseCollectionInput(good[2]).playlistId, 'PL1')
  const bad = [
    'https://evil.example/youtube.com/playlist?list=abc',
    'https://youtube.com.evil.example/playlist?list=abc',
    'https://notyoutube.com/playlist?list=abc',
    'https://www.youtube.com/playlist',
    'https://www.youtube.com/playlist?list=',
    'https://www.youtube.com/playlist?list=abc%20def',
    'https://www.youtube.com/playlist?list=' + 'a'.repeat(129),
    'https://user:pass@www.youtube.com/playlist?list=abc',
    'https://user@www.youtube.com/playlist?list=abc',
    'https://www.youtube.com@evil.example/playlist?list=abc',
    'javascript:alert(1)//youtube.com/playlist?list=abc',
  ]
  for (const url of bad) assert.equal(parseCollectionInput(url).code, 'invalid-input', url)
  assert.equal(isYoutubePlaylistId('abc_DEF-123'), true)
  assert.equal(isYoutubePlaylistId(''), false)
  assert.equal(isYoutubePlaylistId('a b'), false)
  assert.equal(isYoutubePlaylistId('a'.repeat(129)), false)
})

test('buildBilibiliCollection preserves pages array order and maps index/page/part/identity/title/url exactly', () => {
  const pages = [
    { cid: 1, page: 1, part: '第一讲 导论', duration: 600 },
    { cid: 2, page: 2, part: '第二讲 矩阵', duration: 720 },
    { cid: 3, page: 3, part: '第三讲 行列式', duration: 810 },
  ]
  const result = buildBilibiliCollection(makeView(pages), { bvid: BV, sourceUrl: 'https://www.bilibili.com/video/' + BV })
  assert.equal(result.ok, true)
  assert.equal(result.source, 'bilibili')
  assert.equal(result.title, '线性代数')
  assert.equal(result.total, 3)
  assert.deepEqual(result.items.map(i => i.index), [1, 2, 3])
  assert.deepEqual(result.items.map(i => i.page), [1, 2, 3])
  assert.deepEqual(result.items.map(i => i.part), ['第一讲 导论', '第二讲 矩阵', '第三讲 行列式'])
  assert.deepEqual(result.items.map(i => i.durationSec), [600, 720, 810])
  assert.deepEqual(result.items.map(i => i.identity), pages.map(p => videoIdentity({ source: 'bilibili', bvid: BV, page: p.page })))
  assert.equal(result.items[0].identity, 'bilibili:' + BV + ':p1')
  assert.equal(result.items[1].identity, 'bilibili:' + BV + ':p2')
  assert.notEqual(result.items[0].identity, result.items[1].identity)
  assert.equal(result.items[0].title, buildBiliDisplayTitle({ seriesTitle: '线性代数', part: pages[0].part, page: 1 }))
  assert.equal(result.items[1].title, buildBiliDisplayTitle({ seriesTitle: '线性代数', part: pages[1].part, page: 2 }))
  assert.equal(result.items[1].title, '线性代数 - P2 第二讲 矩阵')
  assert.deepEqual(result.items.map(i => i.url), pages.map(p => 'https://www.bilibili.com/video/' + BV + '?p=' + p.page))
  assert.ok(result.items.every(i => i.source === 'bilibili'))
})

test('buildBilibiliCollection keeps array position after out-of-order page.page and does not sort/renumber', () => {
  const pages = [
    { cid: 3, page: 3, part: '三', duration: 30 },
    { cid: 1, page: 1, part: '一', duration: 10 },
    { cid: 2, page: 2, part: '二', duration: 20 },
  ]
  const result = buildBilibiliCollection(makeView(pages), { bvid: BV })
  assert.deepEqual(result.items.map(i => i.index), [1, 2, 3])
  assert.deepEqual(result.items.map(i => i.page), [3, 1, 2])
  assert.deepEqual(result.items.map(i => i.identity), ['bilibili:' + BV + ':p3', 'bilibili:' + BV + ':p1', 'bilibili:' + BV + ':p2'])
  assert.deepEqual(result.items.map(i => i.url), ['https://www.bilibili.com/video/' + BV + '?p=3', 'https://www.bilibili.com/video/' + BV + '?p=1', 'https://www.bilibili.com/video/' + BV + '?p=2'])
})

test('buildBilibiliCollection rejects <2 and >200 without truncating', () => {
  assert.equal(buildBilibiliCollection(makeView([]), { bvid: BV }).code, 'not-a-collection')
  assert.equal(buildBilibiliCollection(makeView(makePages(1)), { bvid: BV }).code, 'not-a-collection')
  assert.equal(buildBilibiliCollection(makeView(makePages(201)), { bvid: BV }).code, 'collection-too-large')
  assert.equal(buildBilibiliCollection(makeView(makePages(200)), { bvid: BV }).total, 200)
})

test('buildYoutubeCollection keeps entries order and maps valid ids/unavailable positions exactly', () => {
  const payload = { title: ' 机器学习 ', entries: [
    { id: 'aaaaaaaaaaa', title: ' 第一集 ', duration: 100 },
    { id: 'short', title: '坏条目' },
    { id: 'bbbbbbbbbbb', title: '第二集', duration: '90' },
    { title: '无 id 的条目' },
    { id: 'ignored', title: '从 URL 识别', url: 'https://www.youtube.com/watch?v=ccccccccccc' },
  ] }
  const result = buildYoutubeCollection(payload, { sourceUrl: 'https://www.youtube.com/playlist?list=PL1' })
  assert.equal(result.ok, true)
  assert.equal(result.source, 'youtube')
  assert.equal(result.title, '机器学习')
  assert.equal(result.total, 5)
  assert.deepEqual(result.items.map(i => i.index), [1, 2, 3, 4, 5])
  assert.equal(result.items[0].identity, 'youtube:aaaaaaaaaaa')
  assert.equal(result.items[0].url, 'https://www.youtube.com/watch?v=aaaaaaaaaaa')
  assert.equal(result.items[0].durationSec, 100)
  assert.equal(result.items[0].title, '第一集')
  assert.equal(result.items[1].status, 'unavailable')
  assert.equal(result.items[1].identity, '')
  assert.equal(result.items[1].url, '')
  assert.equal(result.items[3].status, 'unavailable')
  assert.equal(result.items[2].durationSec, 90)
  assert.equal(result.items[4].identity, 'youtube:ccccccccccc')
  assert.ok(result.items.every(i => i.page === null && i.part === null && i.source === 'youtube'))
})

test('buildYoutubeCollection rejects <2 and >200', () => {
  assert.equal(buildYoutubeCollection({ entries: [] }).code, 'not-a-collection')
  assert.equal(buildYoutubeCollection({ entries: [{ id: 'aaaaaaaaaaa' }] }).code, 'not-a-collection')
  assert.equal(buildYoutubeCollection({ entries: Array.from({ length: 201 }, () => ({ id: 'aaaaaaaaaaa' })) }).code, 'collection-too-large')
  assert.equal(buildYoutubeCollection({ entries: Array.from({ length: 200 }, (_, i) => ({ id: ytId(i) })) }).total, 200)
})

test('annotateCollectionItems: new/collected/removed/queued states and precedence are recalculated without mutation', () => {
  const items = [1, 2, 3, 4, 5].map(i => ({ index: i, identity: 'youtube:' + ytId(i), source: 'youtube', status: 'new', title: 't' + i, durationSec: 1, page: null, part: null, url: 'https://www.youtube.com/watch?v=' + ytId(i) }))
  const snapshot = JSON.stringify(items)
  const collectedRow = { source: 'youtube', videoId: ytId(1), notePath: '笔记/1.md', status: 'committed' }
  const activeNoStatusRow = { source: 'youtube', videoId: ytId(2), notePath: '笔记/2.md' }
  const failedRow = { source: 'youtube', videoId: ytId(3), notePath: '笔记/3.md', status: 'failed' }
  const incompleteRow = { source: 'youtube', videoId: ytId(4), notePath: '笔记/4.md', status: 'incomplete' }
  const noNoteRow = { source: 'youtube', videoId: ytId(5), notePath: '' }
  const a = annotateCollectionItems(items, { history: [collectedRow, activeNoStatusRow, failedRow, incompleteRow, noNoteRow], removed: [], listTasks: [] })
  assert.deepEqual(a.map(i => i.status), ['collected', 'collected', 'new', 'new', 'new'])
  assert.equal(JSON.stringify(items), snapshot)
  assert.deepEqual(items.map(i => i.status), ['new', 'new', 'new', 'new', 'new'])
  const removedRows = [{ source: 'youtube', videoId: ytId(2) }, { source: 'youtube', videoId: ytId(5) }]
  const b = annotateCollectionItems(items, { history: [collectedRow], removed: removedRows, listTasks: [] })
  assert.deepEqual(b.map(i => i.status), ['collected', 'removed', 'new', 'new', 'removed'])
  const tasks = [['youtube:' + ytId(3), 'queued'], ['youtube:' + ytId(4), 'preparing'], ['youtube:' + ytId(5), 'ready-to-commit']].map(([key, state]) => ({ key, state }))
  const c = annotateCollectionItems(items, { history: [], removed: [removedRows[0]], listTasks: tasks })
  assert.deepEqual(c.map(i => i.status), ['new', 'removed', 'queued', 'queued', 'queued'])
  for (const state of COLLECTION_ACTIVE_TASK_STATES) assert.equal(annotateCollectionItems([items[2]], { listTasks: [{ key: 'youtube:' + ytId(3), state }] })[0].status, 'queued')
  for (const state of ['committed', 'unchanged', 'partial', 'cancelled', 'failed', 'recovery-required']) assert.equal(annotateCollectionItems([items[2]], { listTasks: [{ key: 'youtube:' + ytId(3), state }] })[0].status, 'new')
  const both = annotateCollectionItems([items[0]], { history: [collectedRow], removed: [removedRows[0]], listTasks: [{ key: 'youtube:' + ytId(1), state: 'queued' }] })
  assert.equal(both[0].status, 'collected')
})

test('annotateCollectionItems marks later duplicate positions with duplicateOf earliest and unavailable stays unavailable', () => {
  const items = [
    { index: 1, identity: 'youtube:aaaaaaaaaaa', source: 'youtube', status: 'new' },
    { index: 2, identity: 'youtube:bbbbbbbbbbb', source: 'youtube', status: 'new' },
    { index: 3, identity: 'youtube:aaaaaaaaaaa', source: 'youtube', status: 'new' },
    { index: 4, identity: '', source: 'youtube', status: 'unavailable' },
    { index: 5, identity: 'youtube:bbbbbbbbbbb', source: 'youtube', status: 'new' },
  ]
  const out = annotateCollectionItems(items, {})
  assert.deepEqual(out.map(i => i.status), ['new', 'new', 'duplicate', 'unavailable', 'duplicate'])
  assert.equal(out[2].duplicateOf, 1)
  assert.equal(out[4].duplicateOf, 2)
  assert.equal(out[0].duplicateOf, undefined)
  const withCollected = annotateCollectionItems(items, { history: [{ source: 'youtube', videoId: 'aaaaaaaaaaa', notePath: 'x.md', status: 'committed' }] })
  assert.equal(withCollected[0].status, 'collected')
  assert.equal(withCollected[2].status, 'duplicate')
})

test('annotateCollectionItems default queue key maps bilibili P1 to bvid:<BV> and P2+ to bvid:<BV>:pN', () => {
  const item = (index, identity) => ({ index, identity, source: 'bilibili', status: 'new' })
  const items = [item(1, 'bilibili:' + BV + ':p1'), item(2, 'bilibili:' + BV + ':p2')]
  const out = annotateCollectionItems(items, { listTasks: [{ key: 'bvid:' + BV, state: 'queued' }, { key: 'bvid:' + BV + ':p2', state: 'queued' }] })
  assert.deepEqual(out.map(i => i.status), ['queued', 'queued'])
  const none = annotateCollectionItems(items, { listTasks: [{ key: 'bvid:' + BV + ':p1', state: 'queued' }] })
  assert.deepEqual(none.map(i => i.status), ['new', 'new'])
})

test('collectionPageInfo defaults, custom page sizes, last page and hasMore', () => {
  assert.deepEqual(collectionPageInfo(42), { ok: true, page: 1, pageSize: 20, totalPages: 3, hasMore: true })
  assert.deepEqual(collectionPageInfo(42, '2', '20'), { ok: true, page: 2, pageSize: 20, totalPages: 3, hasMore: true })
  assert.deepEqual(collectionPageInfo(42, 3, 20), { ok: true, page: 3, pageSize: 20, totalPages: 3, hasMore: false })
  assert.deepEqual(collectionPageInfo(42, 1, 50), { ok: true, page: 1, pageSize: 50, totalPages: 1, hasMore: false })
  assert.deepEqual(collectionPageInfo(1, undefined, undefined), { ok: true, page: 1, pageSize: 20, totalPages: 1, hasMore: false })
  for (const args of [[42, 0], [42, -1], [42, 4], [42, 1.5], [42, 'abc'], [42, 1, 0], [42, 1, 51], [42, 1, 1.5]]) {
    const out = collectionPageInfo(...args)
    assert.equal(out.ok, false)
    assert.equal(out.code, 'invalid-page')
    assert.equal(out.message, COLLECTION_ERROR_MESSAGES['invalid-page'])
    assert.equal(out.error, out.message)
  }
})

test('normalizeCollectionIndexes sorts ascending and rejects empty/duplicate/out-of-range/non-integer/>20', () => {
  assert.deepEqual(normalizeCollectionIndexes([3, 1, 2], 5), { ok: true, indexes: [1, 2, 3] })
  for (const bad of [[], [0], [6], [1, 1], [1.5], ['1'], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21]]) {
    const out = normalizeCollectionIndexes(bad, 5)
    assert.equal(out.ok, false)
    assert.equal(out.code, 'invalid-index')
    assert.equal(out.message, COLLECTION_ERROR_MESSAGES['invalid-index'])
  }
})

test('createCollectionPreviewStore: 128-bit hex ids, TTL expiry, oldest eviction at 20, no persistence fields', () => {
  let now = 1000
  const store = createCollectionPreviewStore({ now: () => now })
  const record = store.put({ source: 'bilibili', title: 'T', sourceUrl: 'u', items: [{ index: 1, identity: 'x' }] })
  assert.match(record.previewId, /^[0-9a-f]{32}$/)
  assert.equal(record.expiresAt, 1000 + COLLECTION_PREVIEW_TTL_MS)
  assert.equal(store.get(record.previewId), record)
  now = 1000 + COLLECTION_PREVIEW_TTL_MS - 1
  assert.ok(store.get(record.previewId))
  now = 1000 + COLLECTION_PREVIEW_TTL_MS
  assert.equal(store.get(record.previewId), null)
  assert.equal(store.size(), 0)
  const ids = []
  for (let i = 0; i < COLLECTION_PREVIEW_MAX; i++) ids.push(store.put({ source: 'youtube', title: 'T' + i, sourceUrl: 'u', items: [] }).previewId)
  assert.equal(store.size(), COLLECTION_PREVIEW_MAX)
  assert.ok(store.get(ids[0]))
  const newest = store.put({ source: 'youtube', title: 'newest', sourceUrl: 'u', items: [] })
  assert.equal(store.size(), COLLECTION_PREVIEW_MAX)
  assert.equal(store.get(ids[0]), null)
  assert.ok(store.get(ids[1]))
  assert.ok(store.get(newest.previewId))
})

test('createCollectionPreviewStore ids are distinct random hex values across many puts', () => {
  const store = createCollectionPreviewStore({ now: () => 1 })
  const ids = new Set(Array.from({ length: 30 }, (_, i) => store.put({ source: 'youtube', title: 'T' + i, sourceUrl: 'u', items: [] }).previewId))
  assert.equal(ids.size, 30)
  assert.equal(store.size(), 20)
  for (const id of ids) assert.match(id, /^[0-9a-f]{32}$/)
})

test('youtubePlaylistUrl validates the playlist id and returns only the canonical URL', () => {
  assert.equal(youtubePlaylistUrl('PLabc_123-xyz'), 'https://www.youtube.com/playlist?list=PLabc_123-xyz')
  for (const bad of [null, '', 'a'.repeat(129), 'bad space', 'bad/slash', 'PL&list=x']) {
    assert.throws(() => youtubePlaylistUrl(bad), /无效的 YouTube 播放列表 id/)
  }
})

test('parseYoutubePlaylistJson preserves entry order and normalizes invalid or missing entries', () => {
  const raw = JSON.stringify({
    title: ' 播放列表 ',
    entries: [
      { id: 'aaaaaaaaaaa', title: ' 第一集 ', duration: 12.5 },
      { url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', title: '第二集' },
      { id: 'too-short', title: '坏条目', duration: 5 },
      null,
      { id: 'ccccccccccc', duration_seconds: '33' },
    ],
  })
  assert.deepEqual(parseYoutubePlaylistJson(raw), {
    title: '播放列表',
    entries: [
      { videoId: 'aaaaaaaaaaa', title: '第一集', durationSec: 12.5 },
      { videoId: 'bbbbbbbbbbb', title: '第二集', durationSec: null },
      { videoId: '', title: '坏条目', durationSec: 5 },
      { videoId: '', title: '', durationSec: null },
      { videoId: 'ccccccccccc', title: '', durationSec: 33 },
    ],
  })
  for (const bad of ['', 'not-json', '[]', 'null']) assert.throws(() => parseYoutubePlaylistJson(bad), /无法解析/)
})

test('fetchYoutubePlaylist passes a normalized URL argv array to the injected runner and returns parsed entries', async () => {
  const calls = []
  const config = { youtubeCacheDays: 30 }
  const runner = async (args, opts) => {
    calls.push({ args, opts })
    return JSON.stringify({ title: 'T', entries: [{ id: 'aaaaaaaaaaa', title: '一' }, { id: 'bbbbbbbbbbb', title: '二' }] })
  }
  const out = await fetchYoutubePlaylist('PLabc_123-xyz', { config, runner })
  assert.deepEqual(out.entries.map((entry) => entry.videoId), ['aaaaaaaaaaa', 'bbbbbbbbbbb'])
  assert.equal(calls.length, 1)
  assert.ok(Array.isArray(calls[0].args))
  assert.deepEqual(calls[0].args, ['-J', '--flat-playlist', '--ignore-errors', '--no-warnings', '--skip-download', 'https://www.youtube.com/playlist?list=PLabc_123-xyz'])
  assert.equal(calls[0].opts.config, config)
})

test('fetchYoutubePlaylist wraps runner failure as collection-fetch-failed and never runs invalid ids', async () => {
  let calls = 0
  await assert.rejects(
    () => fetchYoutubePlaylist('PLok', { runner: async () => { calls++; throw new Error('boom') } }),
    (error) => error.code === 'collection-fetch-failed' && /boom/.test(error.message),
  )
  assert.equal(calls, 1)
  await assert.rejects(() => fetchYoutubePlaylist('bad id', { runner: async () => { calls++; return '{}' } }), /无效的 YouTube 播放列表 id/)
  assert.equal(calls, 1)
})
