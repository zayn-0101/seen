import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createLlmClient } from '../../server/llm.js'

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
