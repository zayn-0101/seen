import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
      stream: async function* ({ system }) {
        const reply = system.includes('分类助手')
          ? { isCourse: true, subject: '计算机', title: '短链视频' }
          : { summary: '摘要', keyPoints: [{title:'示例主题',points:['已核对的示例要点']}], contentType: 'other' }
        yield { type: 'text-delta', text: JSON.stringify(reply) }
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

function textResponse(body, contentType = 'text/xml') {
  return {
    ok: true,
    status: 200,
    headers: { get: () => contentType },
    text: async () => body,
  }
}

function installFetchMock(t) {
  const originalFetch = globalThis.fetch
  const calls = { view: 0 }
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async (url) => {
    const text = String(url)
    if (text.includes('b23.tv/ShortAbc123')) {
      return {
        ok: true,
        status: 200,
        url: 'https://www.bilibili.com/video/BV1Test00001',
        headers: { get: () => 'text/html' },
        text: async () => '',
      }
    }
    if (text.includes('/x/frontend/finger/spi')) {
      return jsonResponse({ code: 0, data: { b_3: 'test-buvid3' } })
    }
    if (text.includes('/x/web-interface/view')) {
      calls.view += 1
      return jsonResponse({
        code: 0,
        data: {
          bvid: 'BV1Test00001',
          aid: 456,
          cid: 789,
          title: '短链视频',
          desc: '用于验证 b23 抓取后复查',
          duration: 600,
          pubdate: 1760000000,
          owner: { name: '测试 UP' },
          tname: '科学科普',
          tid: 201,
          stat: { view: 1000, danmaku: 10, reply: 5 },
          pages: [{ cid: 789, page: 1, part: '', duration: 600 }],
          subtitle: [],
        },
      })
    }
    if (text.includes('/x/tag/archive/tags')) {
      return jsonResponse({ code: 0, data: [] })
    }
    if (text.includes('/x/player/')) {
      return jsonResponse({ code: 0, data: { subtitle: { subtitles: [] }, view_points: [] } })
    }
    if (text.includes('comment.bilibili.com')) {
      return textResponse('<i></i>')
    }
    if (text.includes('/x/v2/reply')) {
      return jsonResponse({ code: 0, data: { replies: [], page: { count: 0 } } })
    }
    throw new Error('unexpected fetch: ' + text)
  }
  return calls
}

test('b23 rescued bvid still honours the post-fetch manual override', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-b23-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'state'), { recursive: true })
  writeFileSync(join(root, 'state', 'state.json'), JSON.stringify({
    seen: {
      'bvid:BV1Test00001': { isCourse: false, ignored: true, at: Date.now() },
    },
  }))
  installFetchMock(t)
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

  const blocked = await api.scan({ url: 'https://b23.tv/ShortAbc123', title: '短链视频' })
  assert.equal(blocked.ok, true)
  assert.equal(blocked.code, 'manual-override-required')
  assert.equal(api.getHistory().length, 0)

  const confirmed = await api.scan({ url: 'https://b23.tv/ShortAbc123', title: '短链视频', userConfirmed: true })
  assert.equal(confirmed.ok, true)
  assert.equal(api.getHistory().length, 1)
})

test('automatic b23 polling with only an old bvid key fetches once after alias write', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-b23-auto-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'state'), { recursive: true })
  writeFileSync(join(root, 'state', 'state.json'), JSON.stringify({
    seen: {
      'bvid:BV1Test00001': { isCourse: false, ignored: true, at: Date.now() },
    },
  }))
  const calls = installFetchMock(t)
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

  const first = await api.scan({ url: 'https://b23.tv/ShortAbc123', title: '短链视频', automatic: true })
  assert.equal(first.skipped, true)
  assert.equal(calls.view, 1)

  const second = await api.scan({ url: 'https://b23.tv/ShortAbc123', title: '短链视频', automatic: true })
  assert.equal(second.skipped, true)
  assert.equal(calls.view, 1)
})
