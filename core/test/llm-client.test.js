import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildTokenLimitParam, createLlmClient, createUsageStore, getLlmConfigPath, loadLlmConfig,
  normalizeUsage, readSavedConfig, resolveLlmConfig, saveLlmConfig, testLlmConfig,
} from '../../server/llm.js'

async function consume(stream) {
  for await (const chunk of stream) void chunk
}

async function withStream(chunks, run) {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const chunk of chunks) res.write(chunk)
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const client = createLlmClient({ baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'fixture' })
    await run(client)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
}

test('流式模型响应兼容 CRLF 和分片的 UTF-8', async () => {
  const payload = Buffer.from(
    'data: {"choices":[{"delta":{"content":"中文"}}]}\r\n\r\n' +
    'data: {"choices":[{"delta":{"content":"笔记"}}]}\r\n\r\n' +
    'data: [DONE]\r\n\r\n',
  )
  const split = payload.indexOf(Buffer.from('中')) + 1
  await withStream([payload.subarray(0, split), payload.subarray(split, split + 9), payload.subarray(split + 9)], async client => {
    let text = ''
    for await (const item of client.stream({ messages: [{ role: 'user', content: 'test' }] })) text += item.text
    assert.equal(text, '中文笔记')
  })
})

test('流结束时仍处理最后一个未附空行的事件', async () => {
  await withStream(['data: {"choices":[{"delta":{"content":"最后一段"}}]}'], async client => {
    let text = ''
    for await (const item of client.stream({ messages: [{ role: 'user', content: 'test' }] })) text += item.text
    assert.equal(text, '最后一段')
  })
})

test('服务端以长度上限结束时，即使已有文本也不能当作成功', async () => {
  const events = 'data: {"choices":[{"delta":{"content":"部分内容"}}]}\n\n' +
    'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n'
  await withStream([events], async client => {
    await assert.rejects(async () => consume(client.stream()), { code: 'OUTPUT_LIMIT' })
  })
})

test('仅对明确指定的 Magpie Flash 整理请求关闭推理，普通问答沿用模型默认值', async () => {
  const payloads = []
  const server = createServer(async (req, res) => {
    let json = ''
    for await (const data of req) json += data
    payloads.push(JSON.parse(json))
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const client = createLlmClient({
      baseURL: 'http://127.0.0.1:' + server.address().port + '/v1',
      provider: 'magpie', model: 'auto/deepseek-v4.1-flash',
    })
    for (const req of [{}, { disableThinking: true }, { disableThinking: true, model: 'alternate' }])
      await consume(client.stream(req))
    assert.deepEqual(payloads.map(p => p.thinking), [undefined, { type: 'disabled' }, undefined])
    assert.ok(payloads.every(p => !('disableThinking' in p)))
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

function withEnv(values) {
  const previous = new Map()
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

async function withJson(body, run, headers = { 'Content-Type': 'application/json' }) {
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    requests.push({ url: req.url, body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null })
    res.writeHead(200, headers)
    res.end(typeof body === 'function' ? body(requests.length) : body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseURL = 'http://127.0.0.1:' + server.address().port + '/v1'
  try {
    await run({ baseURL, requests })
  } finally {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
}

test('LLM 配置跟随 SEEN_STATE_DIR 隔离，不读写真实 ~/.seen', async t => {
  const root = await mkdtemp(join(tmpdir(), 'seen-llm-config-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const stateDir = join(root, 'state-a')
  const otherDir = join(root, 'state-b')
  await mkdir(stateDir, { recursive: true })
  const restore = withEnv({
    SEEN_STATE_DIR: stateDir, SEEN_LLM_BASE_URL: undefined, SEEN_LLM_API_KEY: undefined,
    SEEN_LLM_MODEL: undefined, SEEN_LLM_PROVIDER: undefined,
  })
  t.after(restore)
  assert.equal(getLlmConfigPath(), join(stateDir, 'llm.json'))
  const saved = saveLlmConfig({ provider: 'custom', baseURL: 'https://example.invalid/v1', apiKey: 'test-key', model: 'demo-model' })
  assert.equal(saved.model, 'demo-model')
  assert.equal((await stat(join(stateDir, 'llm.json'))).mode & 0o777, 0o600)
  assert.match(await readFile(join(stateDir, 'llm.json'), 'utf8'), /demo-model/)
  assert.equal(readSavedConfig().baseURL, 'https://example.invalid/v1')
  assert.equal(loadLlmConfig().model, 'demo-model')

  process.env.SEEN_STATE_DIR = otherDir
  assert.equal(getLlmConfigPath(), join(otherDir, 'llm.json'))
  assert.equal(readSavedConfig(), null)
  assert.equal(loadLlmConfig().provider, 'none')
})

test('buildTokenLimitParam 区分推理模型与其他模型并覆盖前缀模型名', () => {
  for (const model of ['o1', 'o3-mini', 'o4-mini', 'gpt-5', 'openai/gpt-5']) {
    assert.deepEqual(buildTokenLimitParam(model, 123), { max_completion_tokens: 123 }, model)
  }
  for (const model of ['gpt-4o', 'deepseek-chat', 'claude-sonnet-4']) {
    assert.deepEqual(buildTokenLimitParam(model, 123), { max_tokens: 123 }, model)
  }
  assert.deepEqual(buildTokenLimitParam('gpt-5'), { max_completion_tokens: 4096 })
})

test('testLlmConfig 与 stream 对推理模型都发送 max_completion_tokens，普通模型仍用 max_tokens', async () => {
  await withJson(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), async ({ baseURL, requests }) => {
    assert.equal((await testLlmConfig({ baseURL, model: 'openai/gpt-5', apiKey: '' })).ok, true)
    await consume(createLlmClient({ baseURL, model: 'openai/gpt-5' }).stream({ messages: [{ role: 'user', content: 'x' }], maxTokens: 321 }))
    assert.equal((await testLlmConfig({ baseURL, model: 'gpt-4o', apiKey: '' })).ok, true)
    await consume(createLlmClient({ baseURL, model: 'gpt-4o' }).stream({ messages: [{ role: 'user', content: 'x' }], maxTokens: 222 }))
    assert.ok('max_completion_tokens' in requests[0].body && !('max_tokens' in requests[0].body))
    assert.equal(requests[0].body.max_completion_tokens, 8)
    assert.ok('max_completion_tokens' in requests[1].body && !('max_tokens' in requests[1].body))
    assert.equal(requests[1].body.max_completion_tokens, 321)
    assert.equal(requests[2].body.max_tokens, 8)
    assert.ok(!('max_completion_tokens' in requests[2].body))
    assert.equal(requests[3].body.max_tokens, 222)
    assert.ok(!('max_completion_tokens' in requests[3].body))
  })
})

test('HTTP 200 的 HTML、{} 与 error 对象不能算模型可用', async () => {
  for (const [body, contentType] of [
    ['<!doctype html><title>wrong page</title>', 'text/html'],
    ['{}', 'application/json'],
    [JSON.stringify({ error: { message: 'quota exhausted', code: 'quota' } }), 'application/json'],
  ]) {
    await withJson(body, async ({ baseURL }) => {
      const tested = await testLlmConfig({ baseURL, model: 'fixture-model' })
      assert.equal(tested.ok, false)
      assert.equal(tested.reachable, true)
      assert.ok(tested.detail)
      const health = await createLlmClient({ baseURL, model: 'fixture-model' }).health()
      assert.equal(health.ok, false)
      assert.equal(health.reachable, true)
      assert.equal(health.modelsEndpointAvailable, false)
      assert.ok(health.detail)
    }, { 'Content-Type': contentType })
  }
})

test('SSE 与普通响应里的 data.error 都作为错误抛出', async () => {
  const events = 'data: {"choices":[{"delta":{"content":"之前"}}]}\n\n' +
    'data: {"error":{"message":"模型限流","code":"quota_exceeded"}}\n\n'
  await withStream([events], async client => {
    let received = ''
    await assert.rejects(async () => {
      for await (const item of client.stream({ messages: [{ role: 'user', content: 'x' }] })) received += item.text
    }, error => {
      assert.equal(error.message, '模型限流')
      assert.equal(error.code, 'quota_exceeded')
      return true
    })
    assert.equal(received, '之前')
  })
  await withJson(JSON.stringify({ error: { message: '普通响应报错', code: 'bad_call' } }), async ({ baseURL }) => {
    await assert.rejects(async () => consume(createLlmClient({ baseURL, model: 'fixture' }).stream()),
      error => error.message === '普通响应报错' && error.code === 'bad_call')
  })
})

test('AbortSignal.reason 原样透传并在 finally 取消 reader', async () => {
  let cancelCalls = 0
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (...args) => {
    const response = await originalFetch(...args)
    if (response.body) {
      const originalGetReader = response.body.getReader.bind(response.body)
      response.body.getReader = (...readerArgs) => {
        const reader = originalGetReader(...readerArgs)
        const originalCancel = reader.cancel.bind(reader)
        reader.cancel = (...cancelArgs) => { cancelCalls++; return originalCancel(...cancelArgs) }
        return reader
      }
    }
    return response
  }
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"content":"首段"}}]}\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const client = createLlmClient({ baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'fixture' })
    const controller = new AbortController()
    const reason = Object.assign(new Error('用户停止生成'), { code: 'USER_ABORT' })
    let caught
    let text = ''
    try {
      for await (const item of client.stream({ messages: [{ role: 'user', content: 'x' }], signal: controller.signal })) {
        text += item.text
        controller.abort(reason)
      }
    } catch (error) { caught = error }
    assert.equal(text, '首段')
    assert.equal(caught, reason)
    assert.ok(cancelCalls >= 1)
  } finally {
    globalThis.fetch = originalFetch
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})

test('流空闲超时抛出 LLM_IDLE_TIMEOUT 并取消 reader', async () => {
  let cancelCalls = 0
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (...args) => {
    const response = await originalFetch(...args)
    if (response.body) {
      const originalGetReader = response.body.getReader.bind(response.body)
      response.body.getReader = (...readerArgs) => {
        const reader = originalGetReader(...readerArgs)
        const originalCancel = reader.cancel.bind(reader)
        reader.cancel = (...cancelArgs) => { cancelCalls++; return originalCancel(...cancelArgs) }
        return reader
      }
    }
    return response
  }
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"content":"半句"}}]}\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const client = createLlmClient({ baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'fixture' })
    let received = ''
    await assert.rejects(async () => {
      for await (const item of client.stream({ messages: [{ role: 'user', content: 'x' }], idleTimeoutMs: 60 })) received += item.text
    }, error => error.code === 'LLM_IDLE_TIMEOUT' && /空闲/.test(error.message))
    assert.equal(received, '半句')
    assert.ok(cancelCalls >= 1)
  } finally {
    globalThis.fetch = originalFetch
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})

test('未配置时客户端不自动探测或回退 Magpie', async t => {
  const root = await mkdtemp(join(tmpdir(), 'seen-llm-none-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const restore = withEnv({
    SEEN_STATE_DIR: join(root, 'state'), SEEN_LLM_BASE_URL: undefined, SEEN_LLM_API_KEY: undefined,
    SEEN_LLM_MODEL: undefined, SEEN_LLM_PROVIDER: undefined,
  })
  t.after(restore)
  await mkdir(join(root, 'state'), { recursive: true })
  const originalFetch = globalThis.fetch
  let fetchCalls = 0
  globalThis.fetch = async () => { fetchCalls++; throw new Error('不应访问网络') }
  try {
    const config = loadLlmConfig()
    assert.equal(config.provider, 'none')
    assert.equal(config.baseURL, '')
    const client = createLlmClient(config)
    assert.equal((await client.health()).configured, false)
    await assert.rejects(async () => consume(client.stream({ messages: [{ role: 'user', content: 'x' }] })), /尚未配置模型/)
    assert.equal(fetchCalls, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
  let detected = false
  const resolved = await resolveLlmConfig({ detect: async () => { detected = true; return { ok: false } } })
  assert.equal(detected, true)
  assert.equal(resolved.source, 'none')
})

test('normalizeUsage 只保留实际返回的 token 数字，不把缺失字段伪造成 0', () => {
  assert.deepEqual(normalizeUsage({ prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 }), { inputTokens: 12, outputTokens: 4, totalTokens: 16 })
  assert.deepEqual(normalizeUsage({ input_tokens: '7', output_tokens: '3' }), { inputTokens: 7, outputTokens: 3, totalTokens: 10 })
  assert.deepEqual(normalizeUsage({ prompt_tokens: 5 }), { inputTokens: 5, outputTokens: null, totalTokens: null })
  assert.equal(normalizeUsage({}), null)
  assert.equal(normalizeUsage(null), null)
  assert.equal(normalizeUsage({ prompt_tokens: 'unknown', completion_tokens: -1 }), null)
})

test('createUsageStore 并发记录串行落盘、按月汇总并区分业务调用和实际请求', async t => {
  const root = await mkdtemp(join(tmpdir(), 'seen-usage-store-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'state', 'usage.json')
  const store = createUsageStore(file)
  const jan = new Date(2026, 0, 15, 12).getTime()
  const feb = new Date(2026, 1, 10, 12).getTime()
  await Promise.all([
    store.record({ stage: 'summarize', provider: 'fixture', model: 'm', startedAt: jan, at: jan, elapsedMs: 120, attempts: 2, inputTokens: 10, outputTokens: 5, totalTokens: 15, usageAvailable: true, outcome: 'success' }),
    store.record({ stage: 'classify', provider: 'fixture', model: 'm', startedAt: jan + 1000, at: jan + 1000, elapsedMs: 20, attempts: 1, inputTokens: 2, outputTokens: 1, totalTokens: 3, usageAvailable: true, outcome: 'success' }),
    store.record({ stage: 'summarize', provider: 'fixture', model: 'm', startedAt: feb, at: feb, elapsedMs: 50, attempts: 1, inputTokens: null, outputTokens: null, usageAvailable: false, outcome: 'failure' }),
  ])
  const got = await store.summary('2026-01')
  assert.equal(got.month, '2026-01')
  assert.equal(got.summary.businessCalls, 2)
  assert.equal(got.summary.requests, 3)
  assert.equal(got.summary.actualRequests, 3)
  assert.equal(got.summary.elapsedMs, 140)
  assert.equal(got.summary.inputTokens, 12)
  assert.equal(got.summary.outputTokens, 6)
  assert.equal(got.summary.totalTokens, 18)
  assert.equal(got.summary.usageAvailableCalls, 2)
  assert.equal(got.summary.usageUnknownCalls, 0)
  assert.equal(got.summary.byStage.find(item => item.stage === 'summarize').businessCalls, 1)
  assert.equal(got.summary.byModel[0].name, 'fixture / m')
  assert.deepEqual(got.months.map(item => item.month), ['2026-02', '2026-01'])
  const febView = await store.summary('2026-02')
  assert.equal(febView.summary.businessCalls, 1)
  assert.equal(febView.summary.usageAvailableCalls, 0)
  assert.equal(febView.summary.inputTokens, null)
  const disk = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(disk.version, 1)
  assert.equal(disk.months['2026-01'].businessCalls, 2)
  const again = createUsageStore(file)
  assert.equal((await again.summary('2026-01')).summary.businessCalls, 2)
})

test('createUsageStore 遇到损坏文件可恢复，写盘失败只记录 lastError 不抛出', async t => {
  const root = await mkdtemp(join(tmpdir(), 'seen-usage-bad-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const corrupt = join(root, 'corrupt.json')
  await writeFile(corrupt, '{bad json')
  const store = createUsageStore(corrupt)
  const first = await store.summary('2026-01')
  assert.equal(first.summary.businessCalls, 0)
  assert.match(store.lastError, /读取 usage.json 失败/)
  const at = new Date(2026, 0, 15, 12).getTime()
  await store.record({ stage: 's', provider: 'p', model: 'm', at, elapsedMs: 1, attempts: 1, usageAvailable: false, outcome: 'success' })
  assert.equal((await store.summary('2026-01')).summary.businessCalls, 1)
  await writeFile(join(root, 'blocked'), 'not a directory')
  const broken = createUsageStore(join(root, 'blocked', 'usage.json'))
  await broken.record({ stage: 's', provider: 'p', model: 'm', at, elapsedMs: 1, attempts: 1, usageAvailable: false, outcome: 'success' })
  assert.match(broken.lastError, /写入 usage.json 失败/)
  assert.equal((await broken.summary('2026-01')).summary.businessCalls, 1)
})

test('流式与普通响应的真实 usage 都会上报 onUsage，流式请求带 include_usage', async () => {
  const bodies = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    bodies.push(JSON.parse(raw))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"content":"内容"}}]}\n\n')
    res.write('data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":4,"total_tokens":15}}\n\n')
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const notes = []
  try {
    const client = createLlmClient({ baseURL: 'http://127.0.0.1:' + server.address().port + '/v1', provider: 'fixture', model: 'gpt-4o' })
    const off = client.onUsage(item => notes.push(item))
    let text = ''
    for await (const chunk of client.stream({ messages: [{ role: 'user', content: 'x' }] })) text += chunk.text
    assert.equal(text, '内容')
    assert.deepEqual(bodies[0].stream_options, { include_usage: true })
    assert.equal(notes.length, 1)
    assert.deepEqual(notes[0].usage, { inputTokens: 11, outputTokens: 4, totalTokens: 15 })
    assert.equal(notes[0].provider, 'fixture')
    assert.equal(notes[0].model, 'gpt-4o')
    assert.equal(typeof notes[0].startedAt, 'number')
    assert.equal(typeof notes[0].at, 'number')
    off()
  } finally {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
  await withJson(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 } }), async ({ baseURL }) => {
    const client = createLlmClient({ baseURL, provider: 'fixture', model: 'gpt-4o' })
    const seen = []
    client.onUsage(item => seen.push(item))
    await consume(client.stream({ messages: [{ role: 'user', content: 'x' }] }))
    assert.equal(seen.length, 1)
    assert.deepEqual(seen[0].usage, { inputTokens: 7, outputTokens: 2, totalTokens: 9 })
  })
  await withJson(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), async ({ baseURL }) => {
    const client = createLlmClient({ baseURL, provider: 'fixture', model: 'gpt-4o' })
    const seen = []
    client.onUsage(item => seen.push(item))
    await consume(client.stream({ messages: [{ role: 'user', content: 'x' }] }))
    assert.equal(seen.length, 0)
  })
})
