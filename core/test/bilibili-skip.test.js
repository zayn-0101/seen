import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'

function fakeCtx() {
  return {
    get: () => undefined,
    effect: (fn) => fn(),
    tools: { register: () => () => {} },
    llm: {
      listProviders: () => [{ id: 'fake', models: [{ id: 'fake-model' }] }],
      stream: async function* () {
        yield { type: 'text-delta', text: JSON.stringify({ isCourse: true, subject: '音乐', title: '某首歌' }) }
      },
    },
  }
}

function jsonResponse(body) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(body),
  }
}

test('automatic Bilibili platform skip does not fetch comments or player data', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-bili-skip-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'state'), { recursive: true })

  const calls = []
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async (url) => {
    const text = String(url)
    calls.push(text)
    if (text.includes('/x/web-interface/view')) {
      return jsonResponse({
        code: 0,
        data: {
          bvid: 'BV1Music0001',
          aid: 111,
          cid: 222,
          title: '某首歌',
          desc: '一首歌',
          duration: 180,
          pubdate: 1760000000,
          owner: { name: '音乐 UP' },
          tname: '音乐',
          tid: 31,
          stat: { view: 1000, danmaku: 10, reply: 5 },
          pages: [{ cid: 222, page: 1, part: '', duration: 180 }],
          subtitle: [],
        },
      })
    }
    if (text.includes('/x/tag/archive/tags')) return jsonResponse({ code: 0, data: [] })
    throw new Error('unexpected fetch: ' + text)
  }

  const api = apply(fakeCtx(), {
    vaultPath: join(root, 'vault'),
    stateDir: join(root, 'state'),
    autoStart: false,
    exposeController: true,
    provider: 'fake',
    model: 'fake-model',
    enableMnemon: false,
    fetchContent: true,
    fetchTranscript: false,
    openInObsidian: false,
  })
  await api.ready

  const result = await api.scan({
    url: 'https://www.bilibili.com/video/BV1Music0001',
    title: '某首歌',
    automatic: true,
  })
  assert.equal(result.ok, true)
  assert.equal(result.skipped, true)
  assert.equal(api.getHistory().length, 0)
  assert.equal(calls.some(url => url.includes('comment.bilibili.com')), false)
  assert.equal(calls.some(url => url.includes('/x/v2/reply')), false)
  assert.equal(calls.some(url => url.includes('/x/player/')), false)
})
