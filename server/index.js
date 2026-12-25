#!/usr/bin/env node
/**
 * Seen（拾影）本地服务：轮询 B站/抖音精选/YouTube、生成总结并写入 Obsidian。
 *
 * 前端：http://127.0.0.1:4780
 * 后端：复用 Seen Core 的轮询与总结模块；LLM 默认连接本机 Magpie 网关。
 */
import { createServer } from 'node:http'
import { lstat, readFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, join, dirname, extname, isAbsolute, normalize, relative, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { appearanceCss, colorWoodland, defaultAppearance, menuAppearance, parseAppearance } from '../web/themes.js'
import { atomicWrite } from '../core/lib/state.js'
import { apply } from '../core/lib/index.js'
import { previewStorage } from '../core/lib/storage-preview.js'
import { isArchiveRecordTooLarge } from '../core/lib/learning-archive.js'
import { DEFAULTS, resolveConfig } from '../core/lib/config.js'
import { createNotifier } from '../core/lib/notify.js'
import {
  buildFailedNotification,
  buildQueuedNotification,
  buildSavedNotification,
  buildStartedNotification,
  buildTranscribingNotification,
} from './notification.js'
import { buildWeeklyReview } from '../core/lib/review.js'
import { readRegistered } from '../core/lib/note-versions.js'
import { normalizeNoteLayout, normalizeNoteRoot } from '../core/lib/paths.js'
import { runVaultTask } from '../core/lib/obsidian.js'
import { resolveVaultPath as resolveSafeVaultPath } from '../core/lib/vault-path.js'
import { VAULT_HINT, probeVaultAccess } from '../core/lib/vault-access.js'
import { buildConceptIndex } from '../core/lib/concept.js'
import { buildTagIndex } from '../core/lib/tags.js'
import { searchVaultDetailed } from '../core/lib/vault-search.js'
import { findMnemon } from '../core/lib/mnemon.js'
import { WHISPER_MODELS, findWhisperModel, installWhisperCli, installWhisperModel } from '../core/lib/whisper.js'
import { compareVersions } from '../core/lib/version.js'
import {
  PROVIDERS,
  PROVIDER_GROUPS,
  createLlmClient,
  createUsageStore,
  detectMagpie,
  fetchModels,
  maskKey,
  readSavedConfig,
  resolveLlmConfig,
  saveLlmConfig,
  testLlmConfig,
} from './llm.js'

const here = dirname(fileURLToPath(import.meta.url))
const webRoot = join(here, '..', 'web')
// 临时实例（SEEN_STATE_DIR）把 ui.json 也放进去，避免跑测试时改到真实配置
const uiDir = process.env.SEEN_STATE_DIR ? process.env.SEEN_STATE_DIR : join(homedir(), '.seen')
const uiPath = join(uiDir, 'ui.json')
const PORT = Number(process.env.SEEN_PORT || 4780)

function normalizeBindHost(value) {
  const host = String(value ?? '').trim()
  if (host.startsWith('[') && host.endsWith(']')) return host.slice(1, -1)
  return host || '127.0.0.1'
}

function hostForUrl(host) {
  const value = normalizeBindHost(host)
  return value.includes(':') ? '[' + value + ']' : value
}

const HOST = normalizeBindHost(process.env.SEEN_HOST || '127.0.0.1')
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])
if (!LOOPBACK_HOSTS.has(HOST.toLowerCase())) {
  console.error('SEEN_HOST 只支持本机回环地址（127.0.0.1 / localhost / ::1）；本地服务不提供局域网认证，拒绝启动。')
  process.exit(1)
}
const OPEN_BROWSER = !process.argv.includes('--no-open') && process.env.SEEN_NO_OPEN !== '1'

function log(...args) {
  console.log('[' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) + ']', ...args)
}

async function readJson(file, fallback) {
  try {
    const text = await readFile(file, 'utf8')
    const value = JSON.parse(text)
    return value && typeof value === 'object' ? value : fallback
  } catch {
    return fallback
  }
}

function saveUi(settings = ui) {
  atomicWrite(uiPath, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 })
}

/**
 * 解析启动时的模型配置。刚开机时 Magpie 网关可能还没起来，
 * 探测失败就过一会儿再试，避免服务因为「暂时没有模型」直接退出。
 */
async function resolveStartupLlm({ attempts = 4, delayMs = 1500 } = {}) {
  let resolved = await resolveLlmConfig()
  for (let i = 0; resolved.source === 'none' && i < attempts; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, delayMs))
    resolved = await resolveLlmConfig()
  }
  return resolved
}

const ui = {
  pollIntervalMs: 15000,
  started: false,
  ...(await readJson(uiPath, {})),
}
if (!Number.isFinite(Number(ui.pollIntervalMs))) ui.pollIntervalMs = 15000
ui.appearance = parseAppearance(ui.appearance) || defaultAppearance
// 只用于同一服务中多个窗口的响应排序，和学习档案无关。
let appearanceRevision = 0

// 先判定笔记库是否需要恢复，再连接模型。恢复预览不依赖网络。
const llm = createLlmClient({})
const usageObservations = []
let usageObservationSerial = 0
if (typeof llm.onUsage === 'function') {
  llm.onUsage((observation) => {
    if (!observation || !observation.usage) return
    usageObservations.push({ ...observation, serial: ++usageObservationSerial, consumed: false })
    if (usageObservations.length > 200) usageObservations.splice(0, usageObservations.length - 200)
  })
}
const mnemonBin = await findMnemon({})
const mnemonAvailable = Boolean(mnemonBin)
const mnemonDisabled = process.env.SEEN_DISABLE_MNEMON === '1'
const canUseMnemon = mnemonAvailable && !mnemonDisabled

function mnemonEnabled() {
  return canUseMnemon && ui.mnemonEnabled === true
}

const baseConfig = resolveConfig({
  pollIntervalMs: Number(ui.pollIntervalMs) || 15000,
  autoStart: false,
  exposeController: true,
  enableMnemon: mnemonEnabled(),
  ...(process.env.SEEN_VAULT ? { vaultPath: process.env.SEEN_VAULT } : {}),
  ...(process.env.SEEN_STATE_DIR ? { stateDir: process.env.SEEN_STATE_DIR } : {}),
  ...(process.env.SEEN_NOTE_ROOT ? { noteRoot: process.env.SEEN_NOTE_ROOT } : {}),
  noteLayout: process.env.SEEN_NOTE_LAYOUT || ui.noteLayout || DEFAULTS.noteLayout,
  typeClassifier: process.env.SEEN_TYPE_CLASSIFIER || DEFAULTS.typeClassifier,
  editorPass: Boolean(ui.editorPass),
})

const tools = new Map()
const disposers = []
const ctx = {
  get: () => undefined,
  effect: (fn) => {
    const dispose = fn()
    if (typeof dispose === 'function') disposers.push(dispose)
    return dispose
  },
  tools: {
    register: (definition) => {
      tools.set(definition.name, definition)
      return () => tools.delete(definition.name)
    },
  },
  llm,
}

// 启动先探一次 vault 权限：没有「文稿文件夹」授权时快速降级，绝不让同步 I/O 挂起整个服务。
const vaultProbe = await probeVaultAccess(baseConfig.vaultPath)
baseConfig.vaultAccess = vaultProbe
if (!vaultProbe.ok) {
  log('笔记库不可访问（' + vaultProbe.code + '）：' + VAULT_HINT)
  // 首次访问 tccd 可能还在等用户点授权弹窗，超时不等于真没权限：几秒后自己再探一次
  if (vaultProbe.code === 'timeout') {
    setTimeout(async () => {
      try {
        const status = await engine.reprobeVault()
        log('笔记库权限复查：' + (status.ok ? '正常' : status.code))
      } catch (error) {
        log('笔记库权限复查失败：' + String(error?.message || error))
      }
    }, 4000).unref()
  }
}

const engine = apply(ctx, baseConfig)
if (!engine || typeof engine.getStatus !== 'function') {
  console.error('核心入口没有返回控制器，请检查 core 版本。')
  process.exit(1)
}
await engine.ready
const usageStore = createUsageStore(join(
  engine.getConfig().stateDir || baseConfig.stateDir || join(homedir(), '.seen'),
  'usage.json',
))

function recoveryMode() {
  const reason = engine.getConfig().readOnlyReason
  return reason === 'state-unreadable' || reason.startsWith('storage-')
}

const resolvedLlm = recoveryMode()
  ? await resolveLlmConfig({ detect: async () => ({ ok: false }) })
  : await resolveStartupLlm()
let llmConfig = resolvedLlm.config
let llmSource = llmConfig.model ? resolvedLlm.source : 'none'
llm.updateConfig(llmConfig)
engine.setModel({ provider: llmSource === 'none' ? null : llmConfig.provider, model: llmConfig.model || null, fallbackModel: llmConfig.fallbackModel })
function normalizeHealth(health = {}) {
  const modelsEndpointAvailable = Boolean(health.modelsEndpointAvailable ?? health.ok)
  const modelUsable = health.modelUsable === true
  const ok = health.ok !== undefined ? Boolean(health.ok) : Boolean(modelUsable || modelsEndpointAvailable)
  return {
    ok,
    configured: Boolean(health.configured),
    reachable: Boolean(health.reachable),
    modelUsable,
    modelsEndpointAvailable,
    checkedAt: Number(health.checkedAt) || Date.now(),
    detail: String(health.detail || ''),
    ...(Array.isArray(health.models) ? { models: health.models } : {}),
    ...(health.latency !== undefined ? { latency: health.latency } : {}),
  }
}

// 广播给所有客户端的健康摘要：不含 baseURL、密钥、模型清单等细节。
function safeHealth(health = {}) {
  const normalized = normalizeHealth(health)
  return {
    ok: normalized.ok,
    configured: normalized.configured,
    reachable: normalized.reachable,
    modelUsable: normalized.modelUsable,
    modelsEndpointAvailable: normalized.modelsEndpointAvailable,
    checkedAt: normalized.checkedAt,
    detail: normalized.detail,
  }
}

function combineLlmHealth(tested, health, saved) {
  const modelUsable = Boolean(tested?.ok)
  const modelsEndpointAvailable = Boolean(health?.modelsEndpointAvailable)
  const reachable = Boolean(modelUsable || health?.reachable || tested?.reachable)
  const configured = Boolean(saved?.baseURL && saved?.model)
  const detail = modelUsable ? '连接正常' : String(tested?.detail || health?.detail || '模型不可用')
  return normalizeHealth({
    ok: modelUsable,
    configured,
    reachable,
    modelUsable,
    modelsEndpointAvailable,
    checkedAt: Date.now(),
    detail,
    ...(Array.isArray(health?.models) ? { models: health.models } : {}),
    ...(tested?.latency !== undefined ? { latency: tested.latency } : {}),
  })
}

let llmHealth = recoveryMode()
  ? normalizeHealth({ ok: false, configured: Boolean(llmConfig.baseURL && llmConfig.model), reachable: false, modelUsable: false, modelsEndpointAvailable: false, checkedAt: Date.now(), detail: '恢复检查期间暂停联网' })
  : normalizeHealth(await llm.health())

const sseClients = new Set()

function broadcast(event) {
  const payload = 'data: ' + JSON.stringify(event) + '\n\n'
  for (const client of sseClients) {
    try { client.write(payload) } catch { sseClients.delete(client) }
  }
}

// 依赖安装的结构化事件：running → succeeded / failed / cancelled。
function broadcastInstall(jobId, kind, model, state, { percent = null, message = '' } = {}) {
  broadcast({
    type: 'install',
    data: { jobId, kind, model, state, percent, message },
    at: Date.now(),
  })
}

function installFailureState(error) {
  const message = String(error?.message || error || '')
  return error?.code === 'CANCELLED' || error?.name === 'AbortError' || /cancel|取消/i.test(message)
    ? 'cancelled'
    : 'failed'
}

function progressPercent(progress) {
  return typeof progress?.percent === 'number' && Number.isFinite(progress.percent) ? progress.percent : null
}

async function broadcastSnapshotQuietly() {
  try {
    broadcast({ type: 'snapshot', data: await snapshot(), at: Date.now() })
  } catch { /* 快照失败不改变安装终态 */ }
}

const notifier = createNotifier({ enabled: process.env.SEEN_DISABLE_NOTIFY !== '1' })

// 通知同时写入 SSE：菜单栏应用用自己的 UNUserNotificationCenter 投递，
// 独立运行服务时仍由 osascript 兜底。
function emitNotification(payload) {
  log('通知：' + (payload?.title || '') + ' | ' + (payload?.body || ''))
  notifier.notify(payload)
  broadcast({ type: 'notification', data: payload, at: Date.now() })
}

// 面板「安装 whisper-cli」按钮触发的 Homebrew 安装，同一时间只允许一个。
let installingWhisperCli = false
// 面板「下载 Whisper 模型」触发的下载，同一时间只允许一个。
let installingWhisperModel = false
// 面板「重刷历史」一次只跑一批，避免重复触发。
let refreshingHistory = false
let resummarizing = false

function notifySaved(data = {}) {
  if(engine.study.prefs().muted?.includes('saved')) return
  emitNotification(buildSavedNotification(data))
}

/** 识别到视频、开始处理时提醒一次，避免用户以为没反应。 */
function notifyStarted(data = {}) {
  if(engine.study.prefs().muted?.includes('started')) return
  emitNotification(buildStartedNotification(data))
}

/** 进入本地转写（最慢的一步）时提醒，并给出预计耗时。 */
function notifyTranscribing(data = {}) {
  if(engine.study.prefs().muted?.includes('transcribing')) return
  emitNotification(buildTranscribingNotification(data))
}

/** 队列里前面还有任务时提醒一次：否则用户会以为第二条没被识别到。 */
function notifyQueued(data = {}) {
  if(engine.study.prefs().muted?.includes('queued')) return
  emitNotification(buildQueuedNotification(data))
}

function notifyFailed(data = {}) {
  if(engine.study.prefs().muted?.includes('failed')) return
  emitNotification(buildFailedNotification(data))
}

// O05：把 llm.js 实际观察到的 usage 与本机统计事件按时间窗配对；没有观察值就保持 usageAvailable:false。
function enrichUsageRecord(record = {}, eventAt = Date.now()) {
  if (!record || record.usageAvailable === true) return record
  const startedAt = Number(record.startedAt) || Number(eventAt) || Date.now()
  const elapsedMs = Math.max(0, Number(record.elapsedMs) || 0)
  const attempts = Math.max(1, Math.floor(Number(record.attempts) || 1))
  let candidates = usageObservations.filter(item =>
    !item.consumed && item.startedAt >= startedAt - 1000 && item.startedAt <= startedAt + elapsedMs + 2000)
  if (record.provider) {
    const same = candidates.filter(item => item.provider === record.provider)
    if (same.length) candidates = same
  }
  if (record.model) {
    const same = candidates.filter(item => item.model === record.model)
    if (same.length) candidates = same
  }
  if (!candidates.length) return record
  candidates.sort((a, b) => a.startedAt - b.startedAt || a.serial - b.serial)
  const picked = candidates.slice(0, attempts)
  if (!picked.length) return record
  let input = 0, output = 0, total = 0
  let hasInput = false, hasOutput = false, hasTotal = false
  for (const item of picked) {
    item.consumed = true
    const usage = item.usage || {}
    if (usage.inputTokens !== null && usage.inputTokens !== undefined) { hasInput = true; input += usage.inputTokens }
    if (usage.outputTokens !== null && usage.outputTokens !== undefined) { hasOutput = true; output += usage.outputTokens }
    if (usage.totalTokens !== null && usage.totalTokens !== undefined) { hasTotal = true; total += usage.totalTokens }
  }
  return {
    ...record,
    inputTokens: hasInput ? input : null,
    outputTokens: hasOutput ? output : null,
    totalTokens: hasTotal ? total : (hasInput && hasOutput ? input + output : null),
    usageAvailable: true,
  }
}

engine.onEvent((event) => {
  let forwarded = event
  if (event.type === 'stats' && event.data) {
    const enriched = enrichUsageRecord(event.data, event.at)
    try {
      const pending = usageStore.record(enriched)
      if (pending && typeof pending.catch === 'function') pending.catch(() => {})
    } catch { /* 用量账本失败不能影响主流程 */ }
    forwarded = { ...event, data: enriched }
  }
  broadcast(forwarded)
  // 抖音的标签页标题是站点口号，真正标题在页面解析后才有：
  // 等 fetchDouyinContent 发出 metadata 事件再通知，避免通知里出现网站副标题。
  if (event.type === 'detected' && event.data?.source !== 'douyin' && !event.data?.automatic) notifyStarted(event.data)
  // 自动识别要等 gate 判为 auto 才通知；skip/pending 不发“开始整理”或“已加入队列”。
  // 自动任务可能先转写后分类：不承诺“本地转写中”通知，避免转写完成后才提示。
  if (event.type === 'classified' && event.data?.automatic && event.data?.decision === 'auto') notifyStarted(event.data)
  // 抖音前台标题是站点口号，排队通知等不到真实标题，留给真正开始时的「开始整理」通知。
  if (event.type === 'stable' && !event.data?.automatic && event.data?.source !== 'douyin' && Number(event.data?.queueSize) > 1) notifyQueued(event.data)
  if (event.type === 'progress' && !event.data?.automatic && event.data?.stage === 'metadata') notifyStarted(event.data)
  if (event.type === 'progress' && !event.data?.automatic && event.data?.stage === 'transcribe') notifyTranscribing(event.data)
  if (event.type === 'saved') {
    log('笔记已生成：' + event.data?.notePath)
    notifySaved(event.data)
  }
  if (event.type === 'error') {
    log('处理失败：' + event.data?.message)
    notifyFailed(event.data)
  }
  if (event.type === 'vault-blocked') {
    log('笔记没有写入：' + VAULT_HINT)
    notifyFailed({ ...event.data, message: '没有「文稿文件夹」权限，笔记未写入' })
  }
})

if (ui.started && !engine.isReadOnly()) {
  const result = engine.start()
  if (!result.ok) log('自动启动轮询失败：' + result.message)
}

// ---- 版本与更新检查（成功缓存 24 小时，可用 SEEN_DISABLE_UPDATE_CHECK=1 关闭）----
const APP_VERSION = JSON.parse(await readFile(join(here, '..', 'package.json'), 'utf8')).version
const UPDATE_REPO = 'zayn-0101/seen'
const UPDATE_DISABLED = process.env.SEEN_DISABLE_UPDATE_CHECK === '1'
const RELEASES = 'https://github.com/' + UPDATE_REPO + '/releases'
const UPDATE_AGENT = 'seen/' + APP_VERSION
let updateInfo = { checkedAt: 0, latest: '', url: '', available: false }
let checkingUpdate = null
let apiRetryAt = 0

function releaseTag(value) {
  return typeof value === 'string' && /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/i.test(value)
    ? value : null
}

// 只读官方跳转，不下载页面、不跟随跳转，也不占用 REST API 的匿名额度。
async function pageTag() {
  const page = RELEASES + '/latest'
  const res = await fetch(page, {
    method: 'HEAD', redirect: 'manual', headers: { 'User-Agent': UPDATE_AGENT },
    signal: AbortSignal.timeout(3000),
  })
  const location = res.headers.get('location')
  if (!location || ![301, 302, 303, 307, 308].includes(res.status)) return null
  const target = new URL(location, page).href
  const prefix = RELEASES + '/tag/'
  return target.startsWith(prefix) ? releaseTag(target.slice(prefix.length)) : null
}

function rateLimitReset(headers) {
  const now = Date.now()
  const retry = headers.get('retry-after')
  const after = /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry)
  if (Number.isFinite(after) && after > now) return after
  const reset = Number(headers.get('x-ratelimit-reset')) * 1000
  if (headers.get('x-ratelimit-remaining') === '0' && Number.isFinite(reset) && reset > now) return reset
  return now + 60000
}

async function apiTag() {
  if (Date.now() < apiRetryAt) throw new Error('GitHub API 暂时限流，请稍后重试')
  const res = await fetch('https://api.github.com/repos/' + UPDATE_REPO + '/releases/latest', {
    redirect: 'error',
    headers: { 'User-Agent': UPDATE_AGENT, Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(5000),
  })
  if (!res.ok) {
    if (res.status === 403 || res.status === 429) apiRetryAt = rateLimitReset(res.headers)
    await res.body?.cancel()
    throw new Error('GitHub Releases 返回 HTTP ' + res.status)
  }
  return releaseTag((await res.json())?.tag_name)
}

async function fetchUpdate() {
  const page = await pageTag().catch(() => null)
  const tag = page ?? await apiTag()
  if (!tag) throw new Error('GitHub Releases 未返回有效的版本号')
  const latest = tag.replace(/^v/i, '')
  updateInfo = {
    checkedAt: Date.now(),
    latest,
    url: RELEASES + '/tag/' + tag,
    available: compareVersions(latest, APP_VERSION) > 0,
  }
  return updateInfo
}

async function checkUpdate({ force = false } = {}) {
  if (UPDATE_DISABLED) return updateInfo
  if (checkingUpdate) return checkingUpdate
  if (!force && updateInfo.checkedAt && Date.now() - updateInfo.checkedAt < 24 * 3600 * 1000) return updateInfo
  checkingUpdate = fetchUpdate().finally(() => { checkingUpdate = null })
  return checkingUpdate
}

async function snapshot() {
  const data = await engine.getSnapshot()
  const lastForeground = data.events.findLast(event => event.type === 'foreground')?.data || engine.getLastForeground()
  return {
    ...data,
    refreshingHistory,
    appearance: ui.appearance,
    appearanceRevision,
    appVersion: APP_VERSION,
    storage: engine.storage.status(),
    status: { ...data.status, lastForeground },
    update: updateInfo.available ? { ...updateInfo, current: APP_VERSION } : null,
    llm: {
      ...normalizeHealth(llmHealth),
      ok: Boolean(llmHealth.ok),
      detail: String(llmHealth.detail || ''),
      model: llm.model,
      baseURL: llm.baseURL,
      provider: llm.id,
      source: llmSource,
      configured: llmSource !== 'none',
      maskedKey: maskKey(llmConfig.apiKey),
      mnemonAvailable,
      enableMnemon: mnemonEnabled(),
    },
  }
}

// 菜单栏与 SSE ?view=menubar 共用的精简快照，避免大库首包超过 1MB 被客户端反复断开。
async function menubarSnapshot() {
  const status = await engine.getStatus({ compact: true })
  status.tasks = liveTaskSnapshots()
  return {
    status,
    llm: {
      ...safeHealth(llmHealth),
      configured: llmSource !== 'none',
      model: llm.model,
      provider: llm.id,
      source: llmSource,
    },
    appearance: menuAppearance(ui.appearance),
  }
}

function json(res, code, value) {
  const body = JSON.stringify(value)
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(body)
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 1024 * 1024) throw Object.assign(new Error('请求体过大'), { statusCode: 413 })
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text) return {}
  let value
  try { value = JSON.parse(text) } catch {
    throw Object.assign(new Error('请求内容不是有效的 JSON'), { statusCode: 400 })
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw Object.assign(new Error('请求内容必须是 JSON 对象'), { statusCode: 400 })
  }
  return value
}

/** 浏览器只能从当前面板的同源页面访问 API；本机原生客户端不携带 Origin。 */
function validateApiRequest(req) {
  let requestOrigin
  try {
    requestOrigin = new URL('http://' + String(req.headers.host || ''))
  } catch {
    return { status: 403, error: '无效的请求地址' }
  }
  const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])
  const boundHost = String(HOST || '').toLowerCase()
  if (boundHost && boundHost !== '0.0.0.0' && boundHost !== '::' && boundHost !== '[::]') allowedHosts.add(boundHost)
  if (!allowedHosts.has(requestOrigin.hostname.toLowerCase())) {
    return { status: 403, error: '请求地址不受信任' }
  }
  const origin = req.headers.origin
  if (origin && origin !== requestOrigin.origin) return { status: 403, error: '不允许跨站访问' }
  const fetchSite = req.headers['sec-fetch-site']
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return { status: 403, error: '不允许跨站访问' }
  if (req.method === 'POST' && !/^application\/json(?:\s*;|\s*$)/i.test(String(req.headers['content-type'] || ''))) {
    return { status: 415, error: '请求必须使用 application/json' }
  }
  return null
}

function keyForEndpoint(baseURL, supplied, current) {
  if (supplied) return String(supplied)
  const normalize = (value) => String(value || '').trim().replace(/\/+$/, '')
  const target = normalize(baseURL)
  return target && target === normalize(current?.baseURL) ? String(current?.apiKey || '') : ''
}

function isHttpBaseURL(value) {
  try {
    const parsed = new URL(String(value || '').trim())
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname)
  } catch {
    return false
  }
}

const TASK_TERMINAL_STATES = new Set(['committed', 'unchanged', 'partial', 'cancelled', 'failed', 'recovery-required'])
const TASK_RECOVERY_GUIDANCE = {
  partial: '任务产生了部分可观察副作用：请先检查已经写入的笔记和状态，再决定是否继续。系统不会自动重试。',
  'recovery-required': '笔记正文已写入，但学习档案提交失败。请按恢复指引确认并修复学习档案；恢复完成前不要再次写入，也不要把本任务当普通失败自动重试。',
}

function taskGuidance(state) {
  const guidance = TASK_RECOVERY_GUIDANCE[state]
  if (!guidance) return null
  return { required: state === 'recovery-required', retryable: false, state, guidance }
}

function withTaskGuidance(task) {
  const guidance = taskGuidance(task?.state)
  return guidance ? { ...task, recovery: guidance } : task
}

function liveTaskSnapshots() {
  return (engine.listTasks() || []).filter(task => !TASK_TERMINAL_STATES.has(task.state)).map(withTaskGuidance)
}

function queueError(res, status, code, message) {
  return json(res, status, { ok: false, code, message, error: message })
}

const GENERATED_NOTE_INDEXES = new Set(['总览.md', '视频索引.md', '概念索引.md', '标签索引.md'])
const GENERATED_NOTE_DIRS = new Set(['手册', '概念', '主题', '回顾', '字幕'])
const KNOWLEDGE_DIFF_REPORT_NAME = /^knowledge-diff-[0-9a-f]{16}\.md$/
const KNOWLEDGE_DIFF_STATUS = new Map([
  ['invalid-input', 400], ['note-not-found', 409], ['previous-note-not-found', 409], ['same-note', 409],
  ['not-related', 409], ['input-too-large', 409], ['read-only', 409], ['vault-blocked', 409],
  ['knowledge-diff-invalid-json', 409], ['knowledge-diff-report-conflict', 409],
  ['knowledge-diff-model-failed', 502], ['knowledge-diff-write-failed', 500],
])
const COLLECTION_ERROR_STATUS = new Map([
  ['invalid-input', 400], ['invalid-page', 400], ['invalid-index', 400], ['invalid-json', 400], ['invalid-json-object', 400],
  ['invalid-request-host', 403], ['untrusted-request-host', 403], ['cross-site-request', 403],
  ['not-a-collection', 409], ['collection-too-large', 409], ['collection-preview-expired', 409],
  ['collection-entry-unavailable', 409], ['read-only', 409], ['request-too-large', 413],
  ['unsupported-media-type', 415], ['collection-not-found', 404], ['collection-fetch-failed', 502],
  ['collection-internal', 500],
])
const COLLECTION_VALIDATION_ERROR_CODES = new Map([
  ['无效的请求地址', 'invalid-request-host'], ['请求地址不受信任', 'untrusted-request-host'],
  ['不允许跨站访问', 'cross-site-request'], ['请求必须使用 application/json', 'unsupported-media-type'],
])
const COLLECTION_BODY_ERRORS = new Map([
  ['请求体过大', [413, 'request-too-large']],
  ['请求内容不是有效的 JSON', [400, 'invalid-json']],
  ['请求内容必须是 JSON 对象', [400, 'invalid-json-object']],
])
const COLLECTION_INTERNAL_MESSAGE = '合集导入暂时不可用，请稍后重试'

function collectionHttpError(res, status, code, message) {
  return json(res, status, { ok: false, code, message, error: message })
}

function collectionBodyError(res, error) {
  const known = COLLECTION_BODY_ERRORS.get(String(error?.message || ''))
  if (!known) return collectionHttpError(res, 500, 'collection-internal', COLLECTION_INTERNAL_MESSAGE)
  return collectionHttpError(res, known[0], known[1], error.message)
}

function collectionResultResponse(res, result, successStatus) {
  if (!result || result.ok !== true) {
    const code = typeof result?.code === 'string' ? result.code : 'collection-internal'
    const status = COLLECTION_ERROR_STATUS.get(code) || 500
    const message = typeof result?.message === 'string' && result.message ? result.message : COLLECTION_INTERNAL_MESSAGE
    return json(res, status, { ...(result || {}), ok: false, code, message, error: message })
  }
  return json(res, successStatus, result)
}

function normalizeOpenNoteTarget(raw) {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text || text.length > 2048) return null
  const hash = text.indexOf('#')
  const base = (hash >= 0 ? text.slice(0, hash) : text).trim()
  if (!base || /[\u0000-\u001f\u007f\\]/.test(base)) return null
  if (base.startsWith('/') || /^[A-Za-z]:/.test(base) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(base)) return null
  const parts = base.split('/')
  if (parts.some(part => !part || part === '.' || part === '..')) return null
  return { base, withMd: /\.md$/i.test(base) ? base : base + '.md' }
}

function generatedNoteCandidate(target, config = {}) {
  const root = normalizeNoteRoot(config.noteRoot)
  const rel = target.withMd
  if (!rel.startsWith(root + '/')) return ''
  const rest = rel.slice(root.length + 1)
  if (GENERATED_NOTE_INDEXES.has(rest)) return rel
  const parts = rest.split('/')
  const generatedName = value => typeof value === 'string' && value.endsWith('.md') && value.length > 3 && !value.startsWith('.')
  if (parts.length === 3 && parts[0] === '资料' && GENERATED_NOTE_DIRS.has(parts[1]) && generatedName(parts[2])) return rel
  if (normalizeNoteLayout(config.noteLayout) === 'flat' && parts.length === 2) {
    const [subject, filename] = parts
    if (subject && !subject.startsWith('.') && filename === subject + ' 学习手册.md' && generatedName(filename)) return rel
  }
  return ''
}

async function generatedNoteExists({ vaultPath, noteRoot, rel }) {
  try {
    return await runVaultTask(async () => {
      const realRoot = await resolveSafeVaultPath({ vaultPath, relPath: normalizeNoteRoot(noteRoot) })
      const realTarget = await resolveSafeVaultPath({ vaultPath, relPath: rel })
      const inside = relative(realRoot, realTarget)
      if (!inside || inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)) return false
      return (await stat(realTarget)).isFile()
    })
  } catch {
    return false
  }
}

async function knowledgeDiffReportExists({ vaultPath, noteRoot, rel }) {
  try {
    return await runVaultTask(async () => {
      const info = await lstat(join(vaultPath, rel)).catch(() => null)
      if (!info || !info.isFile()) return false
      const realRoot = await resolveSafeVaultPath({ vaultPath, relPath: normalizeNoteRoot(noteRoot) })
      const realTarget = await resolveSafeVaultPath({ vaultPath, relPath: rel })
      const inside = relative(realRoot, realTarget)
      if (!inside || inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)) return false
      const text = await readFile(realTarget, 'utf8')
      const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
      const frontmatter = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
      if (!frontmatter) return false
      for (const line of frontmatter[1].split('\n')) {
        const at = line.indexOf(':')
        if (at >= 0 && line.slice(0, at).trim() === 'type') {
          return line.slice(at + 1).trim().replace(/^['"]|['"]$/g, '') === 'knowledge-diff'
        }
      }
      return false
    })
  } catch {
    return false
  }
}

function knowledgeDiffReportCandidate(target, config = {}) {
  const root = normalizeNoteRoot(config.noteRoot)
  const rel = target.withMd
  if (!rel.startsWith(root + '/')) return ''
  const parts = rel.slice(root.length + 1).split('/')
  if (parts.length !== 3 || parts[0] !== '资料' || parts[1] !== '对照') return ''
  return KNOWLEDGE_DIFF_REPORT_NAME.test(parts[2]) ? rel : ''
}

async function resolveNoteOpenUri(notePath) {
  const target = normalizeOpenNoteTarget(notePath)
  if (!target) throw new Error('笔记已移出或不存在')
  const row = engine.getHistory().find(item => item.notePath === target.base || item.notePath === target.withMd)
  if (row) return await engine.study.read('obsidian', { notePath: row.notePath })
  const config = engine.getConfig()
  const report = knowledgeDiffReportCandidate(target, config)
  if (report) {
    if (await knowledgeDiffReportExists({ vaultPath: config.vaultPath, noteRoot: config.noteRoot, rel: report })) {
      return 'obsidian://open?path=' + encodeURIComponent(join(config.vaultPath, report))
    }
    throw new Error('笔记已移出或不存在')
  }
  const generated = generatedNoteCandidate(target, config)
  if (!generated || !(await generatedNoteExists({ vaultPath: config.vaultPath, noteRoot: config.noteRoot, rel: generated }))) {
    throw new Error('笔记已移出或不存在')
  }
  return 'obsidian://open?path=' + encodeURIComponent(join(config.vaultPath, generated))
}

const studyReads = new Map([
  ['/api/today','today'], ['/api/explore','explore'], ['/api/recaps','recaps'],
  ['/api/notes/versions','versions'], ['/api/maintenance/issues','issues'], ['/api/preferences','preferences'],
  ['/api/card-evidence','card-evidence'], ['/api/retest','retest']
])
const studyWrites = new Map([
  ['/api/today/feedback','feedback'], ['/api/notes/reflection','reflection'], ['/api/notes/subject','subject'],
  ['/api/notes/remove','remove'], ['/api/notes/delete','delete'], ['/api/notes/restore','restore'], ['/api/notes/restore-version','restore-version'],
  ['/api/maintenance/repair','repair'], ['/api/preferences','preferences'], ['/api/notes/alias','alias'], ['/api/notes/subject-merge','subject-merge'],
  ['/api/recaps','save-recap'], ['/api/notes/comparison','comparison'],
  ['/api/retest/add','retest-add'], ['/api/retest/answer','retest-answer'], ['/api/retest/clear','retest-clear']
])

let storagePreview = null
const READ_ONLY_POSTS = new Set(['/api/storage/prepare', '/api/storage/confirm', '/api/storage/reconcile-deleted', '/api/ask', '/api/check', '/api/llm/models', '/api/llm/test', '/api/vault/probe', '/api/notes/open', '/api/queue/accept', '/api/queue/cancel'])

async function serveStatic(res, { pathname, searchParams }) {
  const safe = pathname === '/' ? '/index.html' : pathname
  const file = normalize(join(webRoot, safe))
  if (relative(webRoot, file).startsWith('..')) { json(res, 403, { error: 'forbidden' }); return }
  try {
    const info = await stat(file)
    if (!info.isFile()) throw new Error('not file')
    const ext = extname(file)
    const types = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.ico': 'image/vnd.microsoft.icon',
      '.webmanifest': 'application/manifest+json; charset=utf-8',
    }
    let content = await readFile(file)
    if (safe === '/index.html') {
      // 首屏直接采用已保存的明暗模式，不等脚本、模型或学习资料载入。
      const { theme, mode } = ui.appearance
      const style = `<style id="appearance" data-theme="${theme}" data-mode="${mode}">${appearanceCss(ui.appearance)}</style>`
      content = content.toString().replace('<!-- appearance -->', style)
    } else if (safe === '/woodland.svg') {
      content = colorWoodland(content.toString(), { theme: searchParams.get('theme'), mode: searchParams.get('mode') })
    }
    res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Cache-Control': 'no-store, must-revalidate' })
    res.end(content)
  } catch {
    json(res, 404, { error: 'not found' })
  }
}

async function handleCollectionApi(req, res, url) {
  const pathname = url.pathname
  try {
    if (pathname === '/api/collection/preview') {
      if (req.method !== 'POST') return collectionHttpError(res, 404, 'collection-not-found', '没有这个合集接口')
      let body
      try {
        body = await readBody(req)
      } catch (error) {
        return collectionBodyError(res, error)
      }
      const result = await engine.collectionPreview(body)
      return collectionResultResponse(res, result, 200)
    }
    if (pathname.startsWith('/api/collection/preview/')) {
      if (req.method !== 'GET') return collectionHttpError(res, 404, 'collection-not-found', '没有这个合集接口')
      const previewId = pathname.slice('/api/collection/preview/'.length)
      if (!previewId || previewId.includes('/')) return collectionHttpError(res, 404, 'collection-not-found', '没有这个合集接口')
      const result = await engine.collectionPreviewPage({
        previewId,
        page: url.searchParams.get('page'),
        pageSize: url.searchParams.get('pageSize'),
      })
      return collectionResultResponse(res, result, 200)
    }
    if (pathname === '/api/collection/enqueue') {
      if (req.method !== 'POST') return collectionHttpError(res, 404, 'collection-not-found', '没有这个合集接口')
      let body
      try {
        body = await readBody(req)
      } catch (error) {
        return collectionBodyError(res, error)
      }
      const result = await engine.collectionEnqueue(body)
      return collectionResultResponse(res, result, 202)
    }
    return collectionHttpError(res, 404, 'collection-not-found', '没有这个合集接口')
  } catch (error) {
    console.error('collection request failed:', error)
    return collectionHttpError(res, 500, 'collection-internal', COLLECTION_INTERNAL_MESSAGE)
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://' + hostForUrl(HOST) + ':' + PORT)
    const pathname = url.pathname
    if (pathname.startsWith('/api/')) {
      const isCollectionApi = pathname === '/api/collection' || pathname.startsWith('/api/collection/')
      const problem = validateApiRequest(req)
      if (problem) {
        if (isCollectionApi) {
          const code = COLLECTION_VALIDATION_ERROR_CODES.get(problem.error)
          if (code) return collectionHttpError(res, problem.status, code, problem.error)
          return collectionHttpError(res, 500, 'collection-internal', COLLECTION_INTERNAL_MESSAGE)
        }
        return json(res, problem.status, { ok: false, error: problem.error })
      }
      if (isCollectionApi) return await handleCollectionApi(req, res, url)
      if (pathname === '/api/knowledge-diff' && req.method === 'POST') {
        if (engine.isReadOnly()) {
          const message = engine.getConfig().readOnlyMessage
          return json(res, 409, { ok: false, code: 'read-only', message, error: message })
        }
        let body
        try {
          body = await readBody(req)
        } catch (error) {
          if (Number(error?.statusCode) === 413) return json(res, 413, { ok: false, code: 'input-too-large', message: '请求体过大', error: '请求体过大' })
          return json(res, 400, { ok: false, code: 'invalid-input', message: '请选择要对照的两篇笔记', error: '请选择要对照的两篇笔记' })
        }
        try {
          const result = await engine.knowledgeDiff(body)
          if (result?.ok === false) {
            return json(res, KNOWLEDGE_DIFF_STATUS.get(result.code) ?? 500, { ...result, error: result.message })
          }
          return json(res, 200, result)
        } catch (error) {
          console.error('knowledge-diff request failed:', error)
          const message = '知识对照报告写入失败'
          return json(res, 500, { ok: false, code: 'knowledge-diff-write-failed', message, error: message })
        }
      }
      if (req.method === 'POST' && engine.isReadOnly() && !READ_ONLY_POSTS.has(pathname)) {
        return json(res, 409, { ok: false, error: engine.getConfig().readOnlyMessage })
      }
    }

    // 内嵌浏览器可能不支持自定义协议。仅用户点击后由系统打开核对过的原文件。
    if (pathname === '/api/notes/open' && req.method === 'POST') {
      const { notePath } = await readBody(req)
      let uri
      try {
        uri = await resolveNoteOpenUri(notePath)
      } catch (error) {
        if (isArchiveRecordTooLarge(error)) return json(res, 409, error.toJSON())
        return json(res, 409, { error: error.message })
      }
      try {
        await promisify(execFile)('open', ['-b', 'md.obsidian', uri], { timeout: 5000 })
        return json(res, 200, { ok: true })
      } catch {
        return json(res, 503, { error: '无法启动 Obsidian，请确认本机已安装并能打开笔记库。' })
      }
    }

    const readAction=req.method==='GET' && (studyReads.get(pathname) ||
      (pathname==='/api/reviews' && url.searchParams.get('scope')==='card' && 'cards'))
    const writeAction=req.method==='POST' && studyWrites.get(pathname)
    if(readAction || writeAction) {
      try {
        const result=readAction ? await engine.study.read(readAction,Object.fromEntries(url.searchParams)) :
          await engine.study.write(writeAction,await readBody(req))
        if (writeAction === 'preferences') broadcast({ type: 'preferences', data: { capture: result.mode !== 'manual' }, at: Date.now() })
        if(result?.ok===false) return json(res,409,{...result,error:result.message})
        return json(res,200,{ok:true,...result})
      } catch(error) {
        if (isArchiveRecordTooLarge(error)) return json(res, 409, error.toJSON())
        const extra = {}
        if (error?.code) extra.code = error.code
        if (Number.isFinite(error?.sessionCount)) extra.sessionCount = error.sessionCount
        return json(res,error.statusCode || 409,{...extra,error:error.message})
      }
    }

    if (pathname === '/api/storage/preview' && req.method === 'GET') {
      if (url.search) return json(res, 400, { error: '只读检查不接受参数' })
      storagePreview ||= previewStorage(engine.getConfig()).finally(() => { storagePreview = null })
      return json(res, 200, { ...await storagePreview, device: engine.storage.status() })
    }

    if (pathname === '/api/storage/missing-notes' && req.method === 'GET') {
      if (url.search) return json(res, 400, { error: '只读检查不接受参数' })
      try {
        return json(res, 200, await engine.storage.missingNotes())
      } catch (error) {
        return json(res, 409, { ok: false, error: error.message || '暂时无法检查缺失笔记' })
      }
    }

    if (req.method === 'POST' && ['/api/storage/prepare', '/api/storage/confirm', '/api/storage/reconcile-deleted'].includes(pathname)) {
      if (!req.headers.origin || url.search) return json(res, 403, { error: '请从本机设置页操作' })
      const body = await readBody(req)
      try {
        if (pathname === '/api/storage/prepare') return json(res, 200, await engine.storage.prepare(body.action))
        if (pathname === '/api/storage/reconcile-deleted') {
          if (body.confirmed !== true) return json(res, 400, { error: '需要明确确认' })
          if (!Array.isArray(body.notePaths) || !body.notePaths.length) return json(res, 400, { error: '缺少要清理的笔记列表' })
          return json(res, 200, await engine.storage.reconcileDeleted(body.notePaths, body.token))
        }
        if (body.confirmed !== true) return json(res, 400, { error: '需要明确确认' })
        const { backup, ...result } = await engine.storage.confirm(body.token)
        return json(res, 200, { ...result, backup: basename(backup) })
      } catch (error) {
        if (isArchiveRecordTooLarge(error)) return json(res, 409, error.toJSON())
        const message = /^[一-鿿]/.test(error.message) ? error.message : '操作未完成，请检查权限、剩余空间和学习档案'
        const extra = {}
        if (error?.code) extra.code = error.code
        return json(res, 409, { ...extra, error: message })
      }
    }

    if (pathname === '/api/appearance' && req.method === 'POST') {
      const appearance = parseAppearance(await readBody(req))
      if (!appearance) return json(res, 400, { error: '请选择内置主题和有效的明暗模式' })
      saveUi({ ...ui, appearance })
      ui.appearance = appearance
      const revision = ++appearanceRevision
      broadcast({ type: 'appearance', data: appearance, revision, at: Date.now() })
      return json(res, 200, { appearance, revision })
    }

    if (pathname === '/api/status' && req.method === 'GET') {
      if (url.searchParams.get('view') === 'menubar') {
        return json(res, 200, await menubarSnapshot())
      }
      return json(res, 200, await snapshot())
    }

    if (pathname === '/api/usage' && req.method === 'GET') {
      const data = await usageStore.summary(url.searchParams.get('month') || undefined)
      return json(res, 200, { ok: true, ...data })
    }

    if (pathname === '/api/update' && req.method === 'GET') {
      let info
      try {
        info = await checkUpdate({ force: url.searchParams.get('force') === '1' })
      } catch (error) {
        return json(res, 502, { ok: false, error: String(error?.message || '无法连接 GitHub Releases') })
      }
      return json(res, 200, {
        ok: true,
        current: APP_VERSION,
        latest: info.latest,
        available: info.available,
        url: info.url,
        checkedAt: info.checkedAt,
        disabled: UPDATE_DISABLED,
      })
    }

    if (pathname === '/api/search' && req.method === 'GET') {
      const status = await engine.getStatus()
      if (!status.vaultPath) return json(res, 400, { error: '没有找到 Obsidian vault' })
      if (status.vault && status.vault.ok === false) {
        return json(res, 200, { query: url.searchParams.get('q') || '', results: [], blocked: true, hint: VAULT_HINT })
      }
      const query = url.searchParams.get('q') || ''
      const limit = Number(url.searchParams.get('limit')) || 20
      const found = await searchVaultDetailed({ vaultPath: status.vaultPath, noteRoot: status.noteRoot, query, limit, exclude:engine.excludedPaths() })
      return json(res, 200, { query, ...found })
    }

    if (pathname === '/api/concepts' && req.method === 'GET') {
      const history = engine.getHistory()
      const concepts = buildConceptIndex(history).map((item) => ({
        name: item.name,
        count: item.videos.length,
        videos: item.videos,
      }))
      return json(res, 200, { concepts })
    }

    if (pathname === '/api/quality' && req.method === 'GET') {
      const history = engine.getHistory()
      const scored = history.filter((item) => Number(item.quality) > 0)
      const low = history
        .filter((item) => Number(item.quality) > 0 && Number(item.quality) <= 2)
        .map((item) => ({ title: item.title, subject: item.subject, quality: item.quality, notePath: item.notePath }))
      return json(res, 200, { total: history.length, scored: scored.length, low })
    }

    if (pathname === '/api/reviews' && req.method === 'GET') {
      return json(res, 200, engine.getReviews())
    }

    if (pathname === '/api/tags' && req.method === 'GET') {
      const history = engine.getHistory()
      const tags = buildTagIndex(history).map((item) => ({
        name: item.name,
        type: item.type,
        count: item.videos.length,
      }))
      return json(res, 200, { tags })
    }

    // 把一个主题标签合并到另一个主题（改 state 与笔记 frontmatter）。
    if (pathname === '/api/tags/merge' && req.method === 'POST') {
      const body = await readBody(req)
      const result = await engine.renameTag({ from: body.from, to: body.to })
      const data = await snapshot()
      const accepted = result.ok || result.partial
      return json(res, accepted ? 200 : 400, { ...data, result, error: accepted ? undefined : result.message })
    }

    // 问笔记库：检索相关笔记后让模型回答，返回答案与引用。
    if (pathname === '/api/ask' && req.method === 'POST') {
      const body = await readBody(req)
      const result = await engine.askLibrary({ question: body.question, notePaths:body.notePaths, mode:body.mode })
      return json(res, result.ok ? 200 : 400, result.ok ? result : { ...result, error: result.message })
    }

    if (pathname === '/api/config' && req.method === 'POST') {
      const body = await readBody(req)
      const before = engine.getConfig()
      const beforeUi = {
        pollIntervalMs: ui.pollIntervalMs,
        noteLayout: ui.noteLayout,
        started: ui.started,
        editorPass: ui.editorPass,
      }
      // 先全量校验，再应用，任何字段不通过都不会留下半成功的内存状态。
      const patch = {}
      if (body.pollIntervalMs !== undefined) {
        const value = Math.floor(Number(body.pollIntervalMs))
        if (!Number.isFinite(value) || value < 2000 || value > 600000) {
          return json(res, 400, { error: '轮询间隔需在 2 秒到 10 分钟之间' })
        }
        patch.pollIntervalMs = value
      }
      if (body.noteLayout !== undefined) patch.noteLayout = normalizeNoteLayout(body.noteLayout)
      if (body.started !== undefined) {
        if (body.started && !before.enabled && !before.polling) {
          return json(res, 409, { error: 'Agent 未启用（config.enabled=false）' })
        }
        patch.started = Boolean(body.started)
      }
      if (body.editorPass !== undefined) patch.editorPass = Boolean(body.editorPass)

      const rollback = () => {
        try { if (before.polling) engine.start() } catch { /* 尽力恢复 */ }
        try { engine.setPollInterval(before.pollIntervalMs) } catch { /* 尽力恢复 */ }
        try { engine.setNoteLayout(before.noteLayout) } catch { /* 尽力恢复 */ }
        try { engine.setEditorPass(Boolean(before.editorPass)) } catch { /* 尽力恢复 */ }
        try { if (!before.polling) engine.stop() } catch { /* 尽力恢复 */ }
        Object.assign(ui, beforeUi)
      }
      let message = ''
      try {
        if (patch.pollIntervalMs !== undefined) {
          const result = engine.setPollInterval(patch.pollIntervalMs)
          if (!result.ok) { rollback(); return json(res, 400, { error: result.message }) }
          ui.pollIntervalMs = result.pollIntervalMs
          message = result.message
        }
        if (patch.noteLayout !== undefined) {
          const result = engine.setNoteLayout(patch.noteLayout)
          if (!result.ok) { rollback(); return json(res, 400, { error: result.message }) }
          ui.noteLayout = result.noteLayout
          message = result.message
        }
        if (patch.started !== undefined) {
          const result = patch.started ? engine.start() : engine.stop()
          if (!result.ok) { rollback(); return json(res, 409, { error: result.message }) }
          ui.started = patch.started
          message = result.message
        }
        if (patch.editorPass !== undefined) {
          const result = engine.setEditorPass(patch.editorPass)
          if (!result.ok) { rollback(); return json(res, 400, { error: result.message }) }
          ui.editorPass = result.editorPass
          message = result.message
        }
        saveUi()
      } catch (error) {
        rollback()
        throw error
      }
      const data = await snapshot()
      return json(res, 200, { ok: true, message, ...data })
    }

    if (pathname === '/api/pending' && req.method === 'GET') {
      const url = new URL(req.url, 'http://127.0.0.1')
      const limit = Number(url.searchParams.get('limit')) || 20
      const offset = Number(url.searchParams.get('offset')) || 0
      const page = engine.listPendingCandidates({ limit, offset })
      return json(res, 200, { ok: true, ...page })
    }

    if (pathname === '/api/pending/confirm' && req.method === 'POST') {
      const body = await readBody(req)
      const key = String(body.key || '').trim()
      if (!key) return json(res, 400, { ok: false, error: '缺少 key' })
      const result = await engine.confirmPending(key)
      const data = await snapshot()
      const status = result.ok
        ? (result.queued ? 202 : 200)
        : result.code === 'candidate-not-found' ? 404
          : result.code === 'queue-full' ? 429
            : 409
      return json(res, status, { ...data, result, ...(result.ok ? {} : { error: result.message }) })
    }

    if (pathname === '/api/pending/ignore' && req.method === 'POST') {
      const body = await readBody(req)
      const key = String(body.key || '').trim()
      if (!key) return json(res, 400, { ok: false, error: '缺少 key' })
      const result = await engine.ignorePending(key)
      const data = await snapshot()
      const status = result.ok ? 200 : result.code === 'candidate-not-found' ? 404 : 409
      return json(res, status, { ...data, result, ...(result.ok ? {} : { error: result.message }) })
    }
    if (pathname === '/api/scan' && req.method === 'POST') {
      const body = await readBody(req)
      if (body.urls !== undefined) {
        if (!Array.isArray(body.urls) || !body.urls.length || body.urls.some(url => typeof url !== 'string' || !url.trim())) {
          return json(res, 400, { error: '请提供至少一个视频链接' })
        }
        if (body.urls.length > 20) return json(res, 400, { error: '一次最多粘贴 20 个视频链接' })
        const result = await engine.scanBatch(body.urls.map(url => ({ url: url.trim(), force: Boolean(body.force), userConfirmed: Boolean(body.userConfirmed) })))
        const pendingFull = (result.failures || []).some(item => item?.code === 'pending-full')
        const error = pendingFull ? '待确认已满 200 条：部分视频已处理，其余未加入待确认' : undefined
        return json(res, result.ok && !pendingFull ? 200 : 409, { ...await snapshot(), result, ...(error ? { error } : {}) })
      }
      const result = await engine.scan({ title: body.title, url: body.url, force: Boolean(body.force), userConfirmed: Boolean(body.userConfirmed) })
      const data = await snapshot()
      const recovery = taskGuidance(result?.outcome)
      const status = recovery?.state === 'recovery-required' ? 409
        : recovery?.state === 'partial' ? 200
        : result.ok ? 200
        : result.code === 'queue-full' ? 429
        : result.code === 'pending-full' ? 409
        : ['duplicate-video', 'note-identity-mismatch'].includes(result.code) ? 409
        : (result.code === 'douyin-not-jingxuan' || result.code === 'unsupported-source' || result.code === 'youtube-shorts') ? 400
        : 500
      return json(res, status, { ...data, result, ...(recovery ? { recovery } : {}), ...(result.ok ? {} : { error: result.message }) })
    }

    // W2.7：异步受理与同步 /api/scan 使用同一份 scan 输入；立即 202，不等待整理完成。
    if (pathname === '/api/queue/accept' && req.method === 'POST') {
      if (engine.isReadOnly()) {
        return queueError(res, 409, 'read-only', engine.getConfig().readOnlyMessage)
      }
      const body = await readBody(req)
      const force = Boolean(body.force)
      const userConfirmed = Boolean(body.userConfirmed)
      if (body.urls !== undefined) {
        if (!Array.isArray(body.urls) || !body.urls.length || body.urls.some(url => typeof url !== 'string' || !url.trim())) {
          return queueError(res, 400, 'invalid-input', '请提供至少一个视频链接')
        }
        if (body.urls.length > 20) return queueError(res, 400, 'invalid-input', '一次最多粘贴 20 个视频链接')
        const accepted = []
        for (const raw of body.urls) {
          const result = engine.enqueueTask({ url: raw.trim(), force, userConfirmed })
          if (!result?.ok) {
            for (const done of accepted) engine.cancelTask(done.taskId)
            const status = result?.code === 'queue-full' ? 429 : 409
            return queueError(res, status, result?.code || 'queue-rejected', result?.message || '无法加入整理队列')
          }
          accepted.push(result)
        }
        return json(res, 202, {
          ok: true, accepted: true, count: accepted.length,
          taskId: accepted[0].taskId, taskIds: accepted.map(item => item.taskId), state: 'queued',
        })
      }
      if (body.url !== undefined && typeof body.url !== 'string') return queueError(res, 400, 'invalid-input', '视频链接必须是字符串')
      if (body.title !== undefined && typeof body.title !== 'string') return queueError(res, 400, 'invalid-input', '视频标题必须是字符串')
      if (!String(body.url || '').trim() && !String(body.title || '').trim()) {
        return queueError(res, 400, 'invalid-input', '请提供视频链接或标题')
      }
      const result = engine.enqueueTask({ title: body.title, url: body.url, force, userConfirmed })
      if (!result?.ok) {
        const status = result?.code === 'queue-full' ? 429 : result?.code === 'read-only' ? 409 : 409
        return queueError(res, status, result?.code || 'queue-rejected', result?.message || '无法加入整理队列')
      }
      return json(res, 202, { ok: true, accepted: true, taskId: result.taskId, state: 'queued' })
    }

    if (pathname === '/api/queue/cancel' && req.method === 'POST') {
      const body = await readBody(req)
      const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : ''
      if (!taskId) return queueError(res, 400, 'invalid-task-id', '缺少 taskId')
      const result = engine.cancelTask(taskId)
      if (result?.ok) return json(res, 200, result)
      const status = result?.code === 'task-not-found' ? 404 : 409
      return json(res, status, { ...result, error: result?.message || '无法取消任务' })
    }

    if (pathname === '/api/tasks' && req.method === 'GET') {
      const tasks = (engine.listTasks() || []).map(withTaskGuidance)
      return json(res, 200, { ok: true, tasks, activeCount: tasks.filter(task => !TASK_TERMINAL_STATES.has(task.state)).length })
    }

    if (pathname.startsWith('/api/tasks/') && req.method === 'GET') {
      let taskId
      try { taskId = decodeURIComponent(pathname.slice('/api/tasks/'.length)) } catch { taskId = '' }
      const task = taskId ? engine.getTask(taskId) : null
      if (!task) return queueError(res, 404, 'task-not-found', '没有这个整理任务')
      return json(res, 200, { ok: true, task: withTaskGuidance(task) })
    }

    // 重试一条失败记录：用保存的链接重新走一遍处理流程。
    if (pathname === '/api/retry' && req.method === 'POST') {
      const body = await readBody(req)
      const key = String(body.key || '').trim()
      if (!key) return json(res, 400, { ok: false, error: '缺少 key' })
      log('重试失败任务：' + key)
      const result = await engine.retryFailure(key)
      const data = await snapshot()
      return json(res, result.ok ? 200 : result.code === 'queue-full' ? 429 : 500, { ...data, result, ...(result.ok ? {} : { error: result.message }) })
    }

    // 重刷历史笔记：只重做整理与版式，内容/字幕走已有缓存。
    if (pathname === '/api/reprocess' && req.method === 'POST') {
      const body = await readBody(req)
      if (refreshingHistory) return json(res, 409, { ok: false, error: '正在重刷历史笔记，请稍候' })
      const limit = Math.max(0, Math.floor(Number(body.limit) || 0))
      refreshingHistory = true
      broadcast({ type: 'refresh-start', at: Date.now() })
      log('开始重刷历史笔记' + (limit ? '：前 ' + limit + ' 篇' : '：全部'))
      engine.refreshHistory({ limit })
        .catch(error => ({ ok: false, message: String(error?.message || error) }))
        .then(result => {
          refreshingHistory = false
          log(result.ok ? '重刷历史完成：' + result.done + '/' + result.total + '，失败 ' + result.failed : '重刷中断：' + result.message)
          broadcast({ type: 'refresh-done', data: result, at: Date.now() })
        })
      return json(res, 202, { ok: true, message: '已开始重刷历史笔记' })
    }

    // 记录一次复习反馈：again / hard / easy，按 SM-2 排下一次。
    if (pathname === '/api/reviews' && req.method === 'POST') {
      const body = await readBody(req)
      if (body.cardId) {
        try { return json(res,200,{ok:true,result:await engine.study.write('grade',body)}) }
        catch(error) {
          if (isArchiveRecordTooLarge(error)) return json(res, 409, error.toJSON())
          return json(res,409,{error:error.message})
        }
      }
      const result = await engine.recordReview({ notePath: body.notePath, rating: body.rating })
      const data = await snapshot()
      const accepted = result.ok || result.partial
      return json(res, accepted ? 200 : 400, { ...data, result, error: accepted ? undefined : result.message })
    }

    // 用户手动改内容类型：只改类型字段，不重写正文。
    if (pathname === '/api/note-type' && req.method === 'POST') {
      const body = await readBody(req)
      const result = await engine.setNoteType({ notePath: body.notePath, contentType: body.contentType })
      const data = await snapshot()
      if (!result.ok) {
        const status = ['invalid-type', 'missing-note-path'].includes(result.code) ? 400
          : result.code === 'note-not-found' ? 404
            : ['busy', 'read-only', 'note-format-unsupported'].includes(result.code) ? 409
              : 400
        return json(res, status, { ...data, result, error: result.message })
      }
      return json(res, 200, { ...data, result })
    }

    // 用字幕存档重整理一篇历史笔记；只读存档，不重新抓取或转写。
    if (pathname === '/api/resummarize' && req.method === 'POST') {
      const body = await readBody(req)
      if (resummarizing) return json(res, 409, { ok: false, error: '正在重整理笔记，请稍候' })
      const notePath = String(body.notePath || '').trim()
      if (!notePath) return json(res, 400, { ok: false, error: '缺少 notePath' })
      resummarizing = true
      log('用字幕存档重新整理：' + notePath)
      try {
        const result = await engine.resummarizeNote({ notePath })
        const data = await snapshot()
        return json(res, result.ok ? 200 : result.code === 'queue-full' ? 429 : 500, { ...data, result, ...(result.ok ? {} : { error: result.message }) })
      } finally {
        resummarizing = false
      }
    }

    // 用户在面板点「重试」时重新探测 vault 权限（授权后无需重启服务）。
    if (pathname === '/api/vault/probe' && req.method === 'POST') {
      const status = await engine.reprobeVault()
      log('重新探测笔记库权限：' + (status.ok ? '正常' : status.code))
      const data = await snapshot()
      return json(res, 200, { ...data, vault: status })
    }

    if (pathname === '/api/check' && req.method === 'POST') {
      const check = tools.get('course_map_check')
      if (!check) return json(res, 500, { error: 'check tool missing' })
      return json(res, 200, await check.execute({}))
    }

    // 用户点「安装 whisper-cli」后才会执行，属于显式授权；进度通过结构化 SSE install 事件推送。
    if (pathname === '/api/install/whisper-cli' && req.method === 'POST') {
      if (installingWhisperCli) return json(res, 409, { ok: false, error: '正在安装 whisper-cli，请稍候' })
      installingWhisperCli = true
      const jobId = randomUUID()
      log('开始安装 whisper-cli：brew install whisper.cpp')
      broadcastInstall(jobId, 'whisper-cli', null, 'running', { message: 'whisper-cli：准备安装' })
      installWhisperCli({
        onProgress: (progress) => broadcastInstall(jobId, 'whisper-cli', null, 'running', {
          percent: progressPercent(progress),
          message: 'whisper-cli：' + (progress?.message || ''),
        }),
      }).then(async (result) => {
        log('whisper-cli 安装' + (result.ok ? '完成：' + result.path : '失败：' + result.error))
        broadcastInstall(jobId, 'whisper-cli', null, result.ok ? 'succeeded' : 'failed', {
          percent: result.ok ? 100 : null,
          message: result.ok ? 'whisper-cli 安装完成，可以重新诊断' : 'whisper-cli 安装失败：' + (result.error || '未知原因'),
        })
        await broadcastSnapshotQuietly()
      }).catch(async (error) => {
        const detail = String(error?.message || error || '未知原因')
        const state = installFailureState(error)
        log(state === 'cancelled' ? 'whisper-cli 安装已取消：' + detail : 'whisper-cli 安装异常：' + detail)
        broadcastInstall(jobId, 'whisper-cli', null, state, {
          message: 'whisper-cli ' + (state === 'cancelled' ? '安装已取消：' : '安装失败：') + detail,
        })
        await broadcastSnapshotQuietly()
      }).finally(() => {
        installingWhisperCli = false
      })
      return json(res, 202, { ok: true, jobId, message: '已开始安装 whisper-cli（brew install whisper.cpp），进度会显示在面板上' })
    }

    // 转写模型的可选清单与当前状态（面板缺模型时按推荐顺序展示）
    if (pathname === '/api/whisper-models' && req.method === 'GET') {
      return json(res, 200, {
        models: WHISPER_MODELS,
        current: findWhisperModel(baseConfig),
      })
    }

    // 用户点「下载」后才会执行，进度通过结构化 SSE install 事件推送。
    if (pathname === '/api/install/whisper-model' && req.method === 'POST') {
      const body = await readBody(req)
      const modelId = String(body?.model || '').trim()
      const entry = WHISPER_MODELS.find((item) => item.id === modelId)
      if (!entry) return json(res, 400, { ok: false, error: '不支持的模型：' + (modelId || '（空）') })
      if (installingWhisperModel) return json(res, 409, { ok: false, error: '已有模型正在下载，请稍候' })
      installingWhisperModel = true
      const jobId = randomUUID()
      log('开始下载 Whisper 模型：' + entry.id + '（' + entry.sizeMb + 'MB）')
      broadcastInstall(jobId, 'whisper-model', entry.id, 'running', {
        message: 'Whisper 模型：开始下载 ' + entry.label + '（' + entry.sizeMb + 'MB）',
      })
      installWhisperModel({
        model: entry.id,
        onProgress: (progress) => broadcastInstall(jobId, 'whisper-model', entry.id, 'running', {
          percent: progressPercent(progress),
          message: 'Whisper 模型：' + (progress?.message || ''),
        }),
      }).then(async (result) => {
        log('Whisper 模型' + (result.ok ? '下载完成：' + result.path : '下载失败：' + result.error))
        broadcastInstall(jobId, 'whisper-model', entry.id, result.ok ? 'succeeded' : 'failed', {
          percent: result.ok ? 100 : null,
          message: result.ok
            ? 'Whisper 模型下载完成（' + entry.label + '），可以重新诊断'
            : 'Whisper 模型下载失败：' + (result.error || '未知原因'),
        })
        await broadcastSnapshotQuietly()
      }).catch(async (error) => {
        const detail = String(error?.message || error || '未知原因')
        const state = installFailureState(error)
        log(state === 'cancelled' ? 'Whisper 模型下载已取消：' + detail : 'Whisper 模型下载异常：' + detail)
        broadcastInstall(jobId, 'whisper-model', entry.id, state, {
          message: 'Whisper 模型' + (state === 'cancelled' ? '下载已取消：' : '下载失败：') + detail,
        })
        await broadcastSnapshotQuietly()
      }).finally(() => {
        installingWhisperModel = false
      })
      return json(res, 202, { ok: true, jobId, message: '已开始下载 ' + entry.label + '（' + entry.sizeMb + 'MB），进度会显示在面板上' })
    }

    if (pathname === '/api/events' && req.method === 'GET') {
      const menubarView = url.searchParams.get('view') === 'menubar'
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      res.write(': connected\n\n')
      sseClients.add(res)
      let keepAlive = null
      let cleaned = false
      function cleanup() {
        if (cleaned) return
        cleaned = true
        if (keepAlive) { clearInterval(keepAlive); keepAlive = null }
        sseClients.delete(res)
        res.off('close', cleanup)
        res.off('error', onError)
        req.off('close', cleanup)
      }
      function onError() { cleanup() }
      // 先挂清理监听，再等待异步快照：客户端提前断开也不会留下 interval 或幽灵订阅。
      res.on('close', cleanup)
      res.on('error', onError)
      req.on('close', cleanup)
      try {
        const data = menubarView ? await menubarSnapshot() : await snapshot()
        if (cleaned || res.destroyed || res.writableEnded) { cleanup(); return }
        res.write('data: ' + JSON.stringify({ type: 'snapshot', data, at: Date.now() }) + '\n\n')
      } catch {
        cleanup()
        return
      }
      if (cleaned || res.destroyed || res.writableEnded) { cleanup(); return }
      keepAlive = setInterval(() => {
        if (cleaned || res.destroyed || res.writableEnded) { cleanup(); return }
        try { res.write(': ping\n\n') } catch { cleanup() }
      }, 15000)
      keepAlive.unref?.()
      return
    }

    if (pathname === '/api/llm' && req.method === 'GET') {
      const saved = readSavedConfig()
      return json(res, 200, {
        provider: llm.id,
        baseURL: llm.baseURL,
        model: llm.model,
        source: llmSource,
        health: normalizeHealth(llmHealth),
        hasKey: Boolean(llmConfig.apiKey),
        maskedKey: maskKey(llmConfig.apiKey),
        saved: saved ? { provider: saved.provider, baseURL: saved.baseURL, model: saved.model, fallbackModel: saved.fallbackModel, maskedKey: maskKey(saved.apiKey) } : null,
        providers: PROVIDERS,
        groups: PROVIDER_GROUPS,
        mnemonAvailable,
        mnemonDisabled,
        enableMnemon: mnemonEnabled(),
      })
    }

    if (pathname === '/api/llm/models' && req.method === 'POST') {
      const body = await readBody(req)
      const providerId = body.provider || ''
      const preset = PROVIDERS.find((item) => item.id === providerId)
      const baseURL = String(body.baseURL || (preset ? preset.baseURL : '')).trim()
      if (!isHttpBaseURL(baseURL)) return json(res, 400, { ok: false, error: '服务地址只支持 http:// 或 https://' })
      const apiKey = keyForEndpoint(baseURL, body.apiKey, llmConfig)
      return json(res, 200, await fetchModels({ baseURL, apiKey }))
    }

    if (pathname === '/api/llm/test' && req.method === 'POST') {
      const body = await readBody(req)
      const baseURL = String(body.baseURL || '').trim()
      if (!isHttpBaseURL(baseURL)) return json(res, 400, { ok: false, error: '服务地址只支持 http:// 或 https://' })
      return json(res, 200, await testLlmConfig({ ...body, baseURL, apiKey: keyForEndpoint(baseURL, body.apiKey, llmConfig) }))
    }

    if (pathname === '/api/llm' && req.method === 'POST') {
      const body = await readBody(req)
      const baseURL = String(body.baseURL || '').trim()
      if (!isHttpBaseURL(baseURL) || !String(body.model || '').trim()) {
        return json(res, 400, { ok: false, error: '请填写有效的服务地址和模型 ID' })
      }
      const apiKey = keyForEndpoint(baseURL, body.apiKey, llmConfig)
      const saved = saveLlmConfig({ provider: body.provider, baseURL, apiKey, model: body.model, fallbackModel: body.fallbackModel })
      llmConfig = saved
      llmSource = 'settings'
      llm.updateConfig(saved)
      engine.setModel(saved)
      llmHealth = normalizeHealth({
        ok: false,
        configured: true,
        reachable: false,
        modelUsable: false,
        modelsEndpointAvailable: false,
        checkedAt: Date.now(),
        detail: '正在检查模型连接',
      })
      const checks = Promise.all([testLlmConfig(saved), llm.health()])
      let mnemonNote = ''
      if (typeof body.enableMnemon === 'boolean' && canUseMnemon && ui.mnemonEnabled !== body.enableMnemon) {
        saveUi({ ...ui, mnemonEnabled: body.enableMnemon })
        ui.mnemonEnabled = body.enableMnemon
        engine.setMnemonEnabled(mnemonEnabled())
        mnemonNote = ui.mnemonEnabled ? '今后生成的摘要会写入本机记忆库' : '已关闭写入本机记忆库'
      }
      const [tested, modelsHealth] = await checks
      const health = combineLlmHealth(tested, modelsHealth, saved)
      if (llmConfig === saved) {
        llmHealth = health
        broadcast({ type: 'llm', data: safeHealth(llmHealth), at: Date.now() })
      }
      return json(res, 200, {
        ok: tested.ok,
        saved: { provider: saved.provider, baseURL: saved.baseURL, model: saved.model, fallbackModel: saved.fallbackModel, maskedKey: maskKey(saved.apiKey) },
        test: tested,
        health: normalizeHealth(health),
        mnemonNote,
      })
    }

    if (pathname === '/api/magpie' && req.method === 'GET') {
      return json(res, 200, await detectMagpie())
    }

    if (pathname === '/api/review' && req.method === 'POST') {
      const status = await engine.getStatus()
      if (status.vault && status.vault.ok === false) return json(res, 503, { error: VAULT_HINT })
      const review = buildWeeklyReview({ videos: engine.getHistory(), now: new Date() })
      if (review.count === 0) return json(res, 200, { ok: true, week: review.label, count: 0, skipped: true })
      const written = await engine.saveWeeklyReview({
        vaultPath: status.vaultPath,
        noteRoot: status.noteRoot,
        label: review.label,
        markdown: review.markdown,
      })
      return json(res, 200, { ok: true, week: review.label, count: review.count, ...written })
    }

    if (pathname.startsWith('/api/')) return json(res, 404, { error: 'not found' })
    return await serveStatic(res, url)
  } catch (error) {
    if (isArchiveRecordTooLarge(error)) {
      if (!res.headersSent) return json(res, 409, error.toJSON())
      return res.end()
    }
    const status = Number(error?.statusCode) || 500
    if (status >= 500) console.error('request error:', error)
    if (!res.headersSent) json(res, status, { error: String(error?.message || error) })
    else res.end()
  }
})

async function startGeneratedPages() {
  if (engine.isReadOnly() || engine.storage.status().mode !== 'legacy') return
  const rows = engine.getHistory()
  if (!rows.length) return
  // 等待同步完成，不能根据一份脱离原文的本机快照写入空目录或覆盖既有页面。
  for (const row of rows) await readRegistered(baseConfig.vaultPath, row, { strict: true })
  await ensureLastWeekReview()
  await rebuildIndexNote()
}

async function rebuildIndexNote() {
  try {
    if (engine.isReadOnly() || !engine.getHistory().length) return
    const status = await engine.getStatus()
    if (!status.vaultPath) return
    if (status.vault && status.vault.ok === false) return
    const result = await engine.rebuildKnowledgePages()
    if (!result?.ok) log('更新索引失败：' + String(result?.message || '未知原因'))
  } catch (error) {
    log('更新索引失败：' + String(error?.message || error))
  }
}

// 启动时补生成上周回顾（本周文件已存在时自动跳过）
async function ensureLastWeekReview() {
  try {
    if (engine.isReadOnly() || !engine.getHistory().length) return
    const status = await engine.getStatus()
    if (!status.vaultPath) return
    if (status.vault && status.vault.ok === false) return
    const lastWeek = new Date()
    lastWeek.setDate(lastWeek.getDate() - 7)
    const review = buildWeeklyReview({ videos: engine.getHistory(), now: lastWeek })
    if (review.count === 0) return
    const written = await engine.saveWeeklyReview({
      label: review.label,
      markdown: review.markdown,
    })
    log('上周回顾：' + (written.skipped ? '已存在，跳过' : written.relPath))
  } catch (error) {
    log('生成上周回顾失败：' + String(error?.message || error))
  }
}

server.listen(PORT, HOST, () => {
  const url = 'http://' + hostForUrl(HOST) + ':' + server.address().port
  log('Seen 独立服务已启动：' + url)
  log('模型：' + (llmSource === 'none' ? '未配置，请在面板里设置' : llm.id + ' / ' + llm.model + '（来源：' + llmSource + '）'))
  log('状态目录：' + baseConfig.stateDir)
  if (engine.isReadOnly()) log(engine.getConfig().readOnlyMessage)
  if (OPEN_BROWSER && process.platform === 'darwin') {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref()
  }
  startGeneratedPages().catch(() => log('无法确认原笔记，暂不更新周报和索引'))
  if (recoveryMode()) return
  checkUpdate().then((info) => {
    if (!info.available) return
    log('发现新版本 v' + info.latest + '（当前 v' + APP_VERSION + '）：' + info.url)
    broadcast({ type: 'update', data: { ...info, current: APP_VERSION } })
  }).catch(() => {})
})

function shutdown(code = 0) {
  try { engine.stop() } catch { /* 忽略 */ }
  for (const client of sseClients) {
    try { client.end() } catch { /* 忽略 */ }
  }
  server.close(() => process.exit(code))
  setTimeout(() => process.exit(code), 1000).unref()
}

// 关闭 HTTP 时可能还有正在整理的视频，实例锁保留到进程退出。
process.once('exit', () => {
  for (const dispose of disposers) {
    try { dispose() } catch { /* 忽略 */ }
  }
})

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
