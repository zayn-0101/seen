import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchContent, getBuvid3, resetBuvidCache } from '../lib/bilibili.js'

function responseJson(value) {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })
}

function withMockedFetch(mock, run) {
  const original = globalThis.fetch
  globalThis.fetch = mock
  return Promise.resolve(run()).finally(() => { globalThis.fetch = original })
}

test('fetchContent keeps bvid, desc and tags when the category is missing', async () => {
  resetBuvidCache()
  const view = {
    bvid: 'BV1NoCat0001', aid: 1001, cid: 2002, title: '缺分区测试', desc: '保留这段简介',
    duration: 123, pubdate: 1760000000, owner: { name: '测试作者' },
    pages: [{ cid: 2002, page: 1, part: '', duration: 123 }],
    stat: { view: 99, danmaku: 7, reply: 3 }, subtitle: [],
  }
  await withMockedFetch(async (url) => {
    const u = String(url)
    if (u.includes('/x/frontend/finger/spi')) return responseJson({ code: 0, data: { b_3: 'buvid-ok' } })
    if (u.includes('/x/web-interface/view')) return responseJson({ code: 0, data: view })
    if (u.includes('/x/tag/archive/tags')) return responseJson({ code: 0, data: [{ tag_name: '标签甲' }, { tag_name: '标签乙' }, { tag_name: '标签甲' }] })
    if (u.includes('/x/player/')) return responseJson({ code: 0, data: { subtitle: { subtitles: [] }, view_points: [] } })
    if (u.includes('/x/v2/reply') || u.includes('/comment')) return responseJson({ code: 0, data: { replies: [] } })
    return new Response('', { status: 200 })
  }, async () => {
    const result = await fetchContent({ ref: 'https://www.bilibili.com/video/BV1NoCat0001' })
    assert.equal(result.bvid, 'BV1NoCat0001')
    assert.equal(result.desc, '保留这段简介')
    assert.deepEqual(result.tags, ['标签甲', '标签乙'])
    assert.equal(result.gateCategoryMissing, true)
    assert.equal(result.category, '')
    assert.equal(result.categoryId, null)
    assert.equal(result.knowledgeGate, 'review')
  })
  resetBuvidCache()
})

test('fetchContent preserves bangumi and parsed metadata for a missing-category PGC episode', async () => {
  resetBuvidCache()
  const season = {
    code: 0,
    result: { title: '测试番剧', type: 2, episodes: [{ ep_id: 737919, bvid: 'BV1Bangumi01', aid: 333, cid: 444, title: '第1话', show_title: '测试番剧', duration: 600000, pub_time: 1760000000, stat: { play: 10, danmakus: 2, reply: 1 } }] },
  }
  const view = { bvid: 'BV1Bangumi01', aid: 333, cid: 444, title: '测试番剧', desc: '番剧简介', duration: 600, pubdate: 1760000000, owner: { name: '官方' }, stat: { view: 10 }, pages: [{ cid: 444, page: 1, part: '', duration: 600 }], subtitle: [] }
  await withMockedFetch(async (url) => {
    const u = String(url)
    if (u.includes('/x/frontend/finger/spi')) return responseJson({ code: 0, data: { b_3: 'buvid-ok' } })
    if (u.includes('/pgc/view/web/season')) return responseJson(season)
    if (u.includes('/x/web-interface/view')) return responseJson({ code: 0, data: view })
    if (u.includes('/x/tag/archive/tags')) return responseJson({ code: 0, data: [{ tag_name: '动画' }] })
    if (u.includes('/x/player/')) return responseJson({ code: 0, data: { subtitle: { subtitles: [] }, view_points: [] } })
    return new Response('', { status: 200 })
  }, async () => {
    const result = await fetchContent({ ref: 'https://www.bilibili.com/bangumi/play/ep737919' })
    assert.equal(result.bvid, 'BV1Bangumi01')
    assert.equal(result.desc, '番剧简介')
    assert.deepEqual(result.tags, ['动画'])
    assert.equal(result.bangumi.epId, '737919')
    assert.equal(result.bangumi.seasonTitle, '测试番剧')
    assert.equal(result.bangumi.bvid, 'BV1Bangumi01')
    assert.equal(result.bangumi.duration, 600)
    assert.equal(result.gateCategoryMissing, true)
  })
  resetBuvidCache()
})

test('getBuvid3 caches a failure for five minutes and retries afterwards', async () => {
  resetBuvidCache()
  const originalNow = Date.now
  let now = 1790000000000
  Date.now = () => now
  let calls = 0
  let success = false
  const mock = async (url) => {
    if (!String(url).includes('/x/frontend/finger/spi')) throw new Error('unexpected ' + url)
    calls += 1
    return success ? responseJson({ data: { b_3: 'buvid-good' } }) : new Response('bad gateway', { status: 502 })
  }
  try {
    await withMockedFetch(mock, async () => {
      assert.equal(await getBuvid3(), '')
      assert.equal(calls, 1)
      assert.equal(await getBuvid3(), '')
      assert.equal(calls, 1)
      now += 299000
      assert.equal(await getBuvid3(), '')
      assert.equal(calls, 1)
      now += 2000
      success = true
      assert.equal(await getBuvid3(), 'buvid-good')
      assert.equal(calls, 2)
      assert.equal(await getBuvid3(), 'buvid-good')
      assert.equal(calls, 2)
    })
  } finally { Date.now = originalNow; resetBuvidCache() }
})

test('getBuvid3 deduplicates concurrent lookups into one request', async () => {
  resetBuvidCache()
  let calls = 0
  const mock = async (url) => {
    if (!String(url).includes('/x/frontend/finger/spi')) throw new Error('unexpected ' + url)
    calls += 1
    await new Promise((resolve) => setTimeout(resolve, 20))
    return responseJson({ data: { b_3: 'buvid-concurrent' } })
  }
  await withMockedFetch(mock, async () => {
    const values = await Promise.all([getBuvid3(), getBuvid3(), getBuvid3()])
    assert.deepEqual(values, ['buvid-concurrent', 'buvid-concurrent', 'buvid-concurrent'])
    assert.equal(calls, 1)
  })
  resetBuvidCache()
})
