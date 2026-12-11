import { test } from 'node:test'
import assert from 'node:assert/strict'
import { searchVideo } from '../lib/bilibili.js'

function jsonResponse(body) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(body),
  }
}

test('searchVideo keeps the leaf partition for the knowledge gate', async t => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async (url) => {
    const text = String(url)
    if (text.includes('/x/frontend/finger/spi')) {
      return jsonResponse({ code: 0, data: { b_3: 'test-buvid3' } })
    }
    if (text.includes('/x/web-interface/search/type')) {
      return jsonResponse({
        code: 0,
        data: {
          result: [{
            bvid: 'BV1GJ411x7h7',
            aid: 123,
            title: '官方 MV',
            description: '一首歌',
            tag: '音乐,MV',
            typeid: 193,
            typename: 'MV',
          }],
        },
      })
    }
    throw new Error('unexpected fetch: ' + text)
  }

  const result = await searchVideo('官方 MV')
  assert.ok(result)
  assert.equal(result.bvid, 'BV1GJ411x7h7')
  assert.equal(result.categoryId, 193)
  assert.equal(result.category, 'MV')
})
