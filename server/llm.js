/**
 * LLM 适配器：OpenAI 兼容接口 + 供应商预设 + 本机 Magpie 自动探测。
 *
 * 配置优先级：用户保存的设置（~/.seen/llm.json）→ 环境变量 → 自动探测 Magpie → 未配置。
 * 环境变量：SEEN_LLM_BASE_URL / SEEN_LLM_API_KEY / SEEN_LLM_MODEL / SEEN_LLM_PROVIDER
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { atomicWrite } from '../core/lib/state.js'

export const MAGPIE_BASE_URL = 'http://127.0.0.1:3425/v1'
export const MAGPIE_MODEL = 'auto/deepseek-v4.1-flash'
// llm.json 跟随隔离状态目录；未设置 SEEN_STATE_DIR 时仍使用 ~/.seen/llm.json。
export function getLlmConfigPath() {
  const stateDir = String(process.env.SEEN_STATE_DIR || '').trim()
  return join(stateDir || join(homedir(), '.seen'), 'llm.json')
}

/** 供应商预设。models 只是兜底，界面会优先调用 /models 拉取真实列表。 */
export const PROVIDERS = [
  { id: 'deepseek', name: 'DeepSeek', group: '国内', baseURL: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-reasoner'] },
  { id: 'qwen', name: '阿里通义千问', group: '国内', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen-plus', 'qwen-turbo', 'qwen-max', 'qwen-long'] },
  { id: 'kimi', name: '月之暗面 Kimi', group: '国内', baseURL: 'https://api.moonshot.cn/v1', models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'] },
  { id: 'zhipu', name: '智谱 GLM', group: '国内', baseURL: 'https://open.bigmodel.cn/api/paas/v4', models: ['glm-4-plus', 'glm-4-flash', 'glm-4-air'] },
  { id: 'doubao', name: '字节豆包', group: '国内', baseURL: 'https://ark.cn-beijing.volces.com/api/v3', models: [], note: '模型名填你的接入点 ID（ep- 开头）' },
  { id: 'wenxin', name: '百度文心', group: '国内', baseURL: 'https://qianfan.baidubce.com/v2', models: ['ernie-4.0-8k', 'ernie-3.5-8k'] },
  { id: 'hunyuan', name: '腾讯混元', group: '国内', baseURL: 'https://api.hunyuan.cloud.tencent.com/v1', models: ['hunyuan-turbos-latest', 'hunyuan-lite'] },
  { id: 'spark', name: '讯飞星火', group: '国内', baseURL: 'https://spark-api-open.xf-yun.com/v1', models: ['generalv3.5', '4.0Ultra'] },
  { id: 'minimax', name: 'MiniMax', group: '国内', baseURL: 'https://api.minimax.chat/v1', models: ['abab6.5s-chat'] },
  { id: 'stepfun', name: '阶跃星辰', group: '国内', baseURL: 'https://api.stepfun.com/v1', models: ['step-1-8k', 'step-2-16k'] },
  { id: 'siliconflow', name: '硅基流动', group: '国内', baseURL: 'https://api.siliconflow.cn/v1', models: [] },

  { id: 'openai', name: 'OpenAI', group: '国际', baseURL: 'https://api.openai.com/v1', models: ['gpt-4o', 'gpt-4o-mini', 'o3-mini'] },
  { id: 'gemini', name: 'Google Gemini', group: '国际', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', models: ['gemini-2.0-flash', 'gemini-1.5-pro'] },
  { id: 'openrouter', name: 'OpenRouter', group: '国际', baseURL: 'https://openrouter.ai/api/v1', models: [] },
  { id: 'xai', name: 'xAI Grok', group: '国际', baseURL: 'https://api.x.ai/v1', models: ['grok-2-latest'] },
  { id: 'groq', name: 'Groq', group: '国际', baseURL: 'https://api.groq.com/openai/v1', models: ['llama-3.3-70b-versatile'] },
  { id: 'mistral', name: 'Mistral', group: '国际', baseURL: 'https://api.mistral.ai/v1', models: ['mistral-large-latest', 'mistral-small-latest'] },
  { id: 'together', name: 'Together AI', group: '国际', baseURL: 'https://api.together.xyz/v1', models: [] },
  { id: 'fireworks', name: 'Fireworks', group: '国际', baseURL: 'https://api.fireworks.ai/inference/v1', models: [] },

  { id: 'magpie', name: '本机 Magpie', group: '本地', baseURL: MAGPIE_BASE_URL, models: [MAGPIE_MODEL], note: '自动检测本机是否在运行' },
  { id: 'ollama', name: 'Ollama', group: '本地', baseURL: 'http://127.0.0.1:11434/v1', models: ['qwen3:8b'] },
  { id: 'lmstudio', name: 'LM Studio', group: '本地', baseURL: 'http://127.0.0.1:1234/v1', models: [] },
  { id: 'vllm', name: '其它本地服务', group: '本地', baseURL: 'http://127.0.0.1:8000/v1', models: [] },

  { id: 'custom', name: '自定义', group: '自定义', baseURL: '', models: [], note: '手动填写 baseURL 与模型 ID' },
]

export const PROVIDER_GROUPS = ['国内', '国际', '本地', '自定义']

export function findProvider(id) {
  return PROVIDERS.find((item) => item.id === id) || null
}

/** API Key 脱敏：sk-abcd...wxyz → sk-a***xyz */
export function maskKey(key) {
  const text = String(key || '')
  if (!text) return ''
  if (text.length <= 8) return '***'
  return text.slice(0, 4) + '***' + text.slice(-4)
}

function readConfigFile() {
  try {
    const configPath = getLlmConfigPath()
    if (!existsSync(configPath)) return null
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'))
    if (!parsed || typeof parsed !== 'object') return null
    return parsed
  } catch {
    return null
  }
}

function normalizeBaseURL(value) {
  return String(value || '').trim().replace(/\/+$/, '')
}

/** 保存配置到状态目录下的 llm.json（权限 0600）。 */
export function saveLlmConfig({ provider, baseURL, apiKey, model, fallbackModel } = {}) {
  const data = {
    provider: String(provider || 'custom'),
    baseURL: normalizeBaseURL(baseURL),
    apiKey: String(apiKey || ''),
    model: String(model || '').trim(),
    fallbackModel: String(fallbackModel || '').trim(),
    savedAt: new Date().toISOString(),
  }
  atomicWrite(getLlmConfigPath(), JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
  return data
}

export function readSavedConfig() {
  return readConfigFile()
}

function envConfig() {
  const baseURL = normalizeBaseURL(process.env.SEEN_LLM_BASE_URL)
  const apiKey = String(process.env.SEEN_LLM_API_KEY || '')
  const model = String(process.env.SEEN_LLM_MODEL || '').trim()
  const provider = String(process.env.SEEN_LLM_PROVIDER || 'env').trim()
  if (!baseURL && !apiKey && !model) return null
  return { baseURL, apiKey, model, provider, source: 'env' }
}

/** 探测本机 Magpie 网关。 */
export async function detectMagpie(timeoutMs = 1500) {
  try {
    const res = await fetch(MAGPIE_BASE_URL + '/models', {
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) return { ok: false, detail: 'HTTP ' + res.status }
    const data = await res.json().catch(() => null)
    const models = Array.isArray(data?.data) ? data.data.map((item) => item && item.id).filter(Boolean) : []
    return { ok: true, baseURL: MAGPIE_BASE_URL, models }
  } catch (error) {
    return { ok: false, detail: String((error && error.message) || error) }
  }
}

/**
 * 解析当前生效的 LLM 配置。
 * 顺序：保存的设置 → 环境变量 → 本机 Magpie → 未配置。
 */
export async function resolveLlmConfig({ detect = detectMagpie } = {}) {
  const saved = readConfigFile()
  if (saved && saved.baseURL) {
    return {
      source: 'settings',
      config: {
        provider: saved.provider || 'custom',
        baseURL: normalizeBaseURL(saved.baseURL),
        apiKey: String(saved.apiKey || ''),
        model: String(saved.model || '').trim(),
        ...(saved.fallbackModel ? { fallbackModel: String(saved.fallbackModel).trim() } : {}),
      },
    }
  }

  const fromEnv = envConfig()
  if (fromEnv && fromEnv.baseURL) {
    return { source: 'env', config: { provider: fromEnv.provider, baseURL: fromEnv.baseURL, apiKey: fromEnv.apiKey, model: fromEnv.model } }
  }

  const magpie = await detect()
  if (magpie.ok) {
    const model = magpie.models.includes(MAGPIE_MODEL) ? MAGPIE_MODEL : (magpie.models[0] || MAGPIE_MODEL)
    return {
      source: 'magpie',
      config: { provider: 'magpie', baseURL: MAGPIE_BASE_URL, apiKey: '', model },
    }
  }

  return {
    source: 'none',
    config: { provider: 'none', baseURL: '', apiKey: '', model: '' },
  }
}

/** 拉取供应商模型列表。 */
export async function fetchModels({ baseURL, apiKey, timeoutMs = 8000 } = {}) {
  const url = normalizeBaseURL(baseURL)
  if (!url) return { ok: false, detail: '缺少 baseURL', models: [] }
  try {
    const headers = { 'Content-Type': 'application/json' }
    if (apiKey) headers.Authorization = 'Bearer ' + apiKey
    const res = await fetch(url + '/models', { headers, signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      return { ok: false, detail: 'HTTP ' + res.status + (detail ? '：' + detail.slice(0, 200) : ''), models: [] }
    }
    const data = await res.json().catch(() => null)
    const models = Array.isArray(data?.data)
      ? data.data.map((item) => (typeof item === 'string' ? item : item && item.id)).filter(Boolean)
      : []
    return { ok: true, models, detail: models.length + ' 个模型' }
  } catch (error) {
    return { ok: false, detail: String((error && error.message) || error), models: [] }
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 统一构造 token 上限字段：o1/o3/o4 系列、gpt-5 系列（含 openai/gpt-5 这类带前缀模型名）
 * 使用 max_completion_tokens，其余供应商仍使用 max_tokens。
 */
export function buildTokenLimitParam(model, maxTokens = 4096) {
  const numeric = Number(maxTokens)
  const limit = Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : 4096
  const name = String(model || '').trim().toLowerCase().split('/').pop() || ''
  const usesCompletionLimit = /^(?:o[134](?:$|[^0-9])|gpt-5(?:$|[^0-9]))/.test(name)
  return usesCompletionLimit ? { max_completion_tokens: limit } : { max_tokens: limit }
}

/** 解析 OpenAI 兼容响应中的 error 字段为可读错误；不存在时返回 null。 */
function errorFromPayload(data) {
  if (!isPlainObject(data) || data.error === undefined || data.error === null || data.error === false) return null
  const info = data.error
  let message = ''
  if (typeof info === 'string') message = info
  else if (isPlainObject(info)) {
    if (typeof info.message === 'string') message = info.message
    else if (info.message !== undefined && info.message !== null) message = String(info.message)
    else message = JSON.stringify(info)
  } else message = String(info)
  const error = new Error(message || 'LLM 服务返回错误')
  if (isPlainObject(info) && info.code !== undefined) error.code = info.code
  return error
}

function assertNoPayloadError(data) {
  const error = errorFromPayload(data)
  if (error) throw error
}

/** 校验非流式 chat completion 的结构与完成字段，返回文本内容。 */
function completionText(data, { checkLength = true } = {}) {
  assertNoPayloadError(data)
  if (!isPlainObject(data)) throw new Error('LLM 响应格式无效')
  if (checkLength) checkLimit(data)
  const choice = Array.isArray(data.choices) ? data.choices[0] : null
  const message = isPlainObject(choice) && isPlainObject(choice.message) ? choice.message : null
  if (!message || (typeof message.content !== 'string' && !Array.isArray(message.content))) {
    throw new Error('LLM 响应缺少有效完成字段')
  }
  return textFromContent(message.content)
}

/** 用最小请求测试配置是否可用。 */
export async function testLlmConfig({ baseURL, apiKey, model, timeoutMs = 20000 } = {}) {
  const url = normalizeBaseURL(baseURL)
  if (!url) return { ok: false, reachable: false, detail: '缺少 baseURL' }
  if (!model) return { ok: false, reachable: false, detail: '缺少模型 ID' }
  const headers = { 'Content-Type': 'application/json' }
  if (apiKey) headers.Authorization = 'Bearer ' + apiKey
  const started = Date.now()
  try {
    const res = await fetch(url + '/chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'ping' }],
        ...buildTokenLimitParam(model, 8),
        stream: false,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const latency = Date.now() - started
    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      return { ok: false, reachable: true, latency, detail: 'HTTP ' + res.status + (detail ? '：' + detail.slice(0, 300) : '') }
    }
    const raw = await res.text().catch(() => '')
    let data
    try { data = JSON.parse(raw) } catch {
      return { ok: false, reachable: true, latency, detail: '响应不是有效 JSON' }
    }
    try {
      completionText(data, { checkLength: false })
    } catch (error) {
      return { ok: false, reachable: true, latency, detail: String((error && error.message) || error) }
    }
    return { ok: true, reachable: true, latency, detail: '连接正常' }
  } catch (error) {
    return { ok: false, reachable: false, latency: Date.now() - started, detail: String((error && error.message) || error) }
  }
}

/** 同步读取显式配置（兼容旧调用）；不做网络探测，也不再静默回退到 Magpie。 */
export function loadLlmConfig() {
  const saved = readConfigFile()
  if (saved && saved.baseURL) {
    return {
      provider: saved.provider || 'custom',
      baseURL: normalizeBaseURL(saved.baseURL),
      apiKey: String(saved.apiKey || ''),
      model: String(saved.model || '').trim(),
      ...(saved.fallbackModel ? { fallbackModel: String(saved.fallbackModel).trim() } : {}),
    }
  }
  const fromEnv = envConfig()
  if (fromEnv && fromEnv.baseURL) {
    return {
      provider: fromEnv.provider,
      baseURL: fromEnv.baseURL,
      apiKey: fromEnv.apiKey,
      model: fromEnv.model,
    }
  }
  return { provider: 'none', baseURL: '', apiKey: '', model: '' }
}

function textFromContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => {
      if (typeof part === 'string') return part
      if (part && typeof part === 'object' && typeof part.text === 'string') return part.text
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

function toOpenAiMessages(system, messages) {
  const out = []
  if (system) out.push({ role: 'system', content: String(system) })
  for (const message of Array.isArray(messages) ? messages : []) {
    const role = message && typeof message.role === 'string' ? message.role : 'user'
    const content = textFromContent(message && message.content)
    if (content) out.push({ role, content })
  }
  return out
}

function checkLimit(data) {
  if (data?.choices?.[0]?.finish_reason === 'length')
    throw Object.assign(new Error('输出达到长度上限'), { code: 'OUTPUT_LIMIT' })
}

function* streamDeltas(event) {
  for (const line of event.split(/\r\n|\r|\n/)) {
    if (!line.startsWith('data:')) continue
    const payload = line.slice(5).trim()
    if (!payload || payload === '[DONE]') continue
    let data
    try { data = JSON.parse(payload) } catch { continue }
    assertNoPayloadError(data)
    checkLimit(data)
    const delta = data && data.choices && data.choices[0] && data.choices[0].delta
    const text = delta && typeof delta.content === 'string' ? delta.content : ''
    if (text) yield { type: 'text-delta', text }
  }
}

/**
 * 创建 OpenAI-compatible LLM 客户端。
 * stream() 返回异步迭代器：{ type: 'text-delta', text }。
 */
export function createLlmClient(config = loadLlmConfig()) {
  const initialBaseURL = normalizeBaseURL(config.baseURL)
  let current = {
    baseURL: initialBaseURL,
    apiKey: String(config.apiKey || ''),
    model: String(config.model || ''),
    provider: String(config.provider || (initialBaseURL ? 'custom' : 'none')),
  }

  function currentBaseURL() {
    return normalizeBaseURL(current.baseURL)
  }

  function headers() {
    const h = { 'Content-Type': 'application/json' }
    if (current.apiKey) h.Authorization = 'Bearer ' + current.apiKey
    return h
  }

  async function health() {
    const checkedAt = Date.now()
    const baseURL = currentBaseURL()
    const configured = Boolean(baseURL && current.model)
    if (!configured) {
      return { ok: false, configured: false, reachable: false, modelUsable: false, modelsEndpointAvailable: false, checkedAt, detail: '尚未配置模型' }
    }
    try {
      const res = await fetch(baseURL + '/models', { headers: headers(), signal: AbortSignal.timeout(5000) })
      if (!res.ok) {
        const detail = await res.text().catch(() => '')
        return {
          ok: false, configured: true, reachable: true, modelUsable: false, modelsEndpointAvailable: false, checkedAt,
          detail: 'HTTP ' + res.status + (detail ? '：' + detail.slice(0, 200) : ''),
        }
      }
      const raw = await res.text().catch(() => '')
      let data
      try { data = JSON.parse(raw) } catch {
        return { ok: false, configured: true, reachable: true, modelUsable: false, modelsEndpointAvailable: false, checkedAt, detail: '模型列表响应不是有效 JSON' }
      }
      try { assertNoPayloadError(data) } catch (error) {
        return { ok: false, configured: true, reachable: true, modelUsable: false, modelsEndpointAvailable: false, checkedAt, detail: String((error && error.message) || error) }
      }
      if (!isPlainObject(data) || !Array.isArray(data.data)) {
        return { ok: false, configured: true, reachable: true, modelUsable: false, modelsEndpointAvailable: false, checkedAt, detail: '模型列表响应格式无效' }
      }
      const ids = data.data.map((item) => (typeof item === 'string' ? item : item && item.id)).filter((id) => typeof id === 'string' && id)
      return { ok: true, configured: true, reachable: true, modelUsable: false, modelsEndpointAvailable: true, checkedAt, detail: '已连接 ' + baseURL, models: ids.slice(0, 30) }
    } catch (error) {
      return { ok: false, configured: true, reachable: false, modelUsable: false, modelsEndpointAvailable: false, checkedAt, detail: String((error && error.message) || error) }
    }
  }

  async function* stream(request = {}) {
    const model = request.model || current.model
    const baseURL = currentBaseURL()
    if (!baseURL) throw new Error('尚未配置模型，请先在面板里选择供应商并填好 API Key')
    if (!model) throw new Error('尚未配置模型，请先在面板里选择供应商并填好 API Key')
    const idleMs = Number(request.idleTimeoutMs) > 0 ? Number(request.idleTimeoutMs) : 60000
    const body = {
      model,
      messages: toOpenAiMessages(request.system, request.messages),
      ...buildTokenLimitParam(model, request.maxTokens || 4096),
      stream: true,
      ...(request.disableThinking && current.provider === 'magpie' && /(?:^|\/)deepseek-v4[.]1-flash$/i.test(model)
        ? { thinking: { type: 'disabled' } } : {}),
    }
    const ac = new AbortController()
    let ownAbort = null
    const onAbort = () => ac.abort(request.signal.reason)
    if (request.signal) {
      if (request.signal.aborted) ac.abort(request.signal.reason)
      else request.signal.addEventListener('abort', onAbort, { once: true })
    }
    const abortOwn = (error) => {
      if (ownAbort) return
      ownAbort = error
      ac.abort(error)
    }
    const timer = setTimeout(() => abortOwn(Object.assign(new Error('LLM 请求超时'), { code: 'LLM_TIMEOUT' })), 300000)
    timer.unref?.()
    let idleTimer = null
    let reader = null
    const clearIdle = () => {
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
    }
    const armIdle = () => {
      clearIdle()
      idleTimer = setTimeout(() => abortOwn(Object.assign(new Error('LLM 流空闲超时'), { code: 'LLM_IDLE_TIMEOUT' })), idleMs)
      idleTimer.unref?.()
    }
    const guard = async (promise) => {
      try {
        return await promise
      } catch (error) {
        if (ownAbort) throw ownAbort
        if (request.signal?.aborted) {
          const reason = request.signal.reason
          if (reason !== undefined) throw reason
        }
        throw error
      }
    }
    try {
      const res = await guard(fetch(baseURL + '/chat/completions', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(body),
        signal: ac.signal,
      }))
      if (!res.ok) {
        const detail = await res.text().catch(() => '')
        throw new Error('LLM HTTP ' + res.status + (detail ? '：' + detail.slice(0, 300) : ''))
      }
      const contentType = String(res.headers.get('content-type') || '')
      if (!contentType.includes('text/event-stream')) {
        const raw = await guard(res.text())
        let data
        try { data = JSON.parse(raw) } catch { throw new Error('LLM 响应不是有效 JSON') }
        const text = completionText(data)
        if (text) yield { type: 'text-delta', text }
        return
      }
      reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      while (true) {
        armIdle()
        let read
        try {
          read = await guard(reader.read())
        } finally {
          clearIdle()
        }
        const { value, done } = read
        buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
        let boundary
        while ((boundary = /\r?\n\r?\n|\r\r/.exec(buffer))) {
          const event = buffer.slice(0, boundary.index)
          buffer = buffer.slice(boundary.index + boundary[0].length)
          yield* streamDeltas(event)
        }
        if (done) {
          if (buffer.trim()) yield* streamDeltas(buffer)
          break
        }
      }
    } finally {
      clearTimeout(timer)
      clearIdle()
      if (request.signal) request.signal.removeEventListener('abort', onAbort)
      if (reader) {
        try { await reader.cancel() } catch { /* 连接已结束或已取消 */ }
      }
    }
  }

  return {
    get id() { return current.provider },
    get baseURL() { return currentBaseURL() },
    get model() { return current.model },
    listProviders: () => [{ id: current.provider, models: [{ id: current.model }] }],
    updateConfig(next = {}) {
      const baseURL = normalizeBaseURL(next.baseURL !== undefined ? next.baseURL : current.baseURL)
      current = {
        baseURL,
        apiKey: next.apiKey !== undefined ? String(next.apiKey || '') : current.apiKey,
        model: next.model !== undefined ? String(next.model || '') : current.model,
        provider: next.provider !== undefined
          ? String(next.provider || (baseURL ? 'custom' : 'none'))
          : (current.provider === 'none' && baseURL ? 'custom' : current.provider),
      }
      return { ...current }
    },
    stream,
    health,
  }
}
