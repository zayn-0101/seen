/**
 * 本地音频工具与 whisper.cpp 语音转写。
 *
 * 抖音没有可用字幕、YouTube 字幕抓不到时都走这里：
 * 调用方先用 ffmpeg 把音频转成 16kHz 单声道 wav，本模块负责调 whisper-cli 产出文本。
 *
 * 依赖策略（尽量让用户省心）：
 *  - ffmpeg：缺失时自动下载 ffmpeg-static 的静态二进制到 ~/.seen/bin；
 *  - Whisper 模型：缺失时由面板按推荐选择并下载（HF_ENDPOINT / huggingface / hf-mirror 依次尝试）到 ~/.seen/models；
 *  - whisper-cli：官方没有预编译二进制，只能提示用包管理器安装。
 * 系统里已装的始终优先，不会被自动下载的副本覆盖。
 */
import { execFile, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { downloadCandidates } from './download.js'

const BIN_DIR = join(homedir(), '.seen', 'bin')
const DEFAULT_MODEL_DIR = join(homedir(), '.seen', 'models')

/**
 * Whisper 模型目录。SEEN_WHISPER_MODEL_DIR 优先，用于隔离测试或自定义安装位置。
 * 显式指定时只查该目录，不再回退到 ~/.seen/models 与 ~/.cache/whisper，
 * 否则本机装了模型会让「没有模型」的测试失效。
 */
export function whisperModelDir(env = process.env) {
  const configured = env.SEEN_WHISPER_MODEL_DIR ? expandHome(env.SEEN_WHISPER_MODEL_DIR) : null
  return configured || DEFAULT_MODEL_DIR
}

function whisperModelDirs(env = process.env) {
  if (env.SEEN_WHISPER_MODEL_DIR) return [whisperModelDir(env)]
  return [
    DEFAULT_MODEL_DIR,
    join(process.cwd(), 'models'),
    join(homedir(), '.cache', 'whisper'),
  ]
}
const WHISPER_TIMEOUT_MS = 30 * 60 * 1000
const VERIFY_TIMEOUT_MS = 20000
const BINARY_DOWNLOAD_TIMEOUT_MS = 300000
const MODEL_DOWNLOAD_TIMEOUT_MS = 900000
const DEFAULT_MODEL = 'large-v3-turbo'
const CANCEL_KILL_GRACE_MS = 1000

/** 统一取消错误码；所有取消路径都以这个 code 结束，调用方不应重试。 */
export const CANCELLED_ERROR_CODE = 'cancelled'

export class TaskCancelledError extends Error {
  constructor(message = '任务已取消') {
    super(message)
    this.name = 'AbortError'
    this.code = CANCELLED_ERROR_CODE
  }
}

export function toCancelledError(reason) {
  if (isCancelledError(reason)) return reason instanceof TaskCancelledError ? reason : new TaskCancelledError(String(reason?.message || reason || '任务已取消'))
  const message = typeof reason === 'string' && reason.trim() ? reason : String(reason?.message || '') || '任务已取消'
  const error = new TaskCancelledError(message)
  if (reason !== undefined) error.cause = reason
  return error
}

export function isCancelledError(error) {
  const code = error?.code
  return code === CANCELLED_ERROR_CODE || code === 'CANCELLED' || code === 'cancelled'
}

export function throwIfCancelled(signal) {
  if (signal?.aborted) throw toCancelledError(signal.reason)
}

/** 外部 AbortSignal 与单次请求超时合并；超时保持原生 TimeoutError，不等同于用户取消。 */
export function abortSignalWithTimeout(signal, timeoutMs) {
  const timeout = Number(timeoutMs) > 0 ? AbortSignal.timeout(Number(timeoutMs)) : null
  if (!signal) return timeout || undefined
  return timeout ? AbortSignal.any([signal, timeout]) : signal
}

/**
 * 可取消的 execFile：外部 signal 中止时先 SIGTERM，宽限期后升级 SIGKILL。
 * 取消以 TaskCancelledError（code: cancelled）拒绝，区别于普通失败/超时，上层不得吞掉或重试。
 */
export function execFileWithSignal(file, args, {
  timeout = 0, maxBuffer = 10 * 1024 * 1024, encoding = 'utf8', signal, killGraceMs = CANCEL_KILL_GRACE_MS,
  windowsHide = true,
} = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(toCancelledError(signal.reason)); return }
    let child = null
    let settled = false
    let aborting = false
    let timedOut = false
    let timer = null
    let killTimer = null
    const cleanup = () => {
      if (timer) clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      signal?.removeEventListener('abort', onAbort)
    }
    const stopChild = () => {
      try { child?.kill('SIGTERM') } catch { /* 忽略 */ }
      if (!killTimer) killTimer = setTimeout(() => { try { child?.kill('SIGKILL') } catch { /* 忽略 */ } }, Math.max(50, killGraceMs))
    }
    const onAbort = () => { aborting = true; stopChild() }
    try {
      child = execFile(file, args, { maxBuffer, encoding, windowsHide }, (error, stdout, stderr) => {
        if (settled) return
        settled = true
        cleanup()
        if (aborting || signal?.aborted) { reject(toCancelledError(signal?.reason)); return }
        if (timedOut) { reject(new Error('命令执行超时（' + timeout + 'ms）')); return }
        if (error) { reject(error); return }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
      })
    } catch (error) {
      cleanup()
      reject(error)
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (timeout > 0) timer = setTimeout(() => { timedOut = true; stopChild() }, timeout)
  })
}

/**
 * 可选转写模型，按推荐力度排序。
 * 面板上「缺少模型」时按这个顺序给用户选。
 */
export const WHISPER_MODELS = Object.freeze([
  {
    id: 'large-v3-turbo',
    label: 'Large v3 Turbo',
    sizeMb: 1550,
    recommended: true,
    note: '准确率接近最强的 large-v3，速度约为它的 6 倍。中文长视频首选，20 分钟视频约 3–4 分钟。',
  },
  {
    id: 'small',
    label: 'Small',
    sizeMb: 445,
    recommended: false,
    note: '速度约为 turbo 的两倍；同音字和专业术语容易出错，适合短视频或只求能看的场景。',
  },
  {
    id: 'medium',
    label: 'Medium',
    sizeMb: 1450,
    recommended: false,
    note: '比 small 准，但更慢更占空间；已有 turbo 的情况下一般不需要选它。',
  },
  {
    id: 'base',
    label: 'Base',
    sizeMb: 135,
    recommended: false,
    note: '只适合快速验证链路，中文准确率明显不足，不建议用它生成课程笔记。',
  },
])

function expandHome(value) {
  const text = String(value ?? '').trim()
  if (text === '~') return homedir()
  if (text.startsWith('~/')) return join(homedir(), text.slice(2))
  return text
}

function isFile(file) {
  try { return statSync(file).isFile() } catch { return null }
}

function firstFile(candidates) {
  for (const candidate of candidates) {
    if (candidate && isFile(candidate)) return candidate
  }
  return null
}

function whichSync(command) {
  try {
    const result = spawnSync(process.platform === 'win32' ? 'where' : 'which', [command], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    })
    if (result.status !== 0) return null
    return String(result.stdout ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) || null
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ */
/* 定位                                                                 */
/* ------------------------------------------------------------------ */

/** 查找 whisper-cli；配置 whisperBin 优先。返回绝对路径或 null。 */
export function findWhisperCli(config = {}) {
  const configured = config.whisperBin ? expandHome(config.whisperBin) : null
  const fromEnv = process.env.SEEN_WHISPER_BIN ? expandHome(process.env.SEEN_WHISPER_BIN) : null
  return firstFile([
    configured,
    fromEnv,
    whichSync('whisper-cli'),
    whichSync('whisper-cpp'),
    '/opt/homebrew/bin/whisper-cli',
    '/usr/local/bin/whisper-cli',
    join(homedir(), '.local', 'bin', 'whisper-cli'),
    join(homedir(), 'bin', 'whisper-cli'),
  ])
}

/** 自动安装的 ffmpeg 位置：~/.seen/bin/ffmpeg。 */
export function ffmpegInstallPath(platform = process.platform) {
  return join(BIN_DIR, platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
}

/** 查找 ffmpeg（只看已安装的）；配置 ffmpegBin 优先。返回绝对路径或 null。 */
export function findFfmpeg(config = {}) {
  const configured = config.ffmpegBin ? expandHome(config.ffmpegBin) : null
  const fromEnv = process.env.SEEN_FFMPEG_BIN ? expandHome(process.env.SEEN_FFMPEG_BIN) : null
  return firstFile([
    configured,
    fromEnv,
    whichSync('ffmpeg'),
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    '/usr/bin/ffmpeg',
    ffmpegInstallPath(),
  ])
}

/** 默认 Whisper 模型路径。 */
export function whisperModelPath(model = DEFAULT_MODEL, env = process.env) {
  return join(whisperModelDir(env), 'ggml-' + model + '.bin')
}

/** 查找 whisper 模型；配置 whisperModel 优先。返回绝对路径或 null。 */
export function findWhisperModel(config = {}) {
  const dirs = whisperModelDirs()
  const inDirs = dirs.flatMap(dir => [
    // 用户手动装了更准的模型时优先用；模型越大越准，同名冲突按准确率排序。
    join(dir, 'ggml-large-v3-turbo.bin'),
    join(dir, 'ggml-medium.bin'),
    join(dir, 'ggml-small.bin'),
    join(dir, 'ggml-base.bin'),
  ])
  return firstFile([
    config.whisperModel ? expandHome(config.whisperModel) : null,
    ...inDirs,
  ])
}

/* ------------------------------------------------------------------ */
/* 下载安装                                                             */
/* ------------------------------------------------------------------ */

/** ffmpeg-static 对应平台的资产名；不支持的平台返回 null。 */
export function ffmpegAssetName(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') return arch === 'arm64' ? 'ffmpeg-darwin-arm64' : 'ffmpeg-darwin-x64'
  if (platform === 'win32') return 'ffmpeg-win32-x64'
  if (platform === 'linux') {
    if (arch === 'arm64') return 'ffmpeg-linux-arm64'
    if (arch === 'ia32') return 'ffmpeg-linux-ia32'
    if (arch === 'arm') return 'ffmpeg-linux-arm'
    return 'ffmpeg-linux-x64'
  }
  return null
}

/** 固定 ffmpeg-static 版本，避免 latest 漂移后校验值失效。 */
export const FFMPEG_STATIC_VERSION = 'b6.1.1'

/** 各平台官方 ffmpeg 二进制的 SHA256（来自该 release 的 asset digest）。 */
const FFMPEG_ASSET_SHA256 = Object.freeze({
  'ffmpeg-darwin-arm64': 'a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584',
  'ffmpeg-darwin-x64': 'ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894',
  'ffmpeg-linux-arm': '0afba4a11110e6e402053e0fc14c33a7eb207d7a588688ae87dba471a0f06c71',
  'ffmpeg-linux-arm64': '6bb182d0d75d23028db82e9e4f723ca69b853d055698486e6984ddb2c06fb8ce',
  'ffmpeg-linux-ia32': 'c6472eb993612db72ca50893a34137ba11173e60a1a4c028d4660a3f755d2490',
  'ffmpeg-linux-x64': 'e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99',
  'ffmpeg-win32-x64': '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00',
})

export function ffmpegAssetSha256(assetName) {
  return FFMPEG_ASSET_SHA256[assetName] || null
}

/** ffmpeg 静态二进制下载地址；不支持的平台返回 null。 */
export function ffmpegReleaseUrl(platform = process.platform, arch = process.arch) {
  const asset = ffmpegAssetName(platform, arch)
  return asset
    ? 'https://github.com/eugeneware/ffmpeg-static/releases/download/' + FFMPEG_STATIC_VERSION + '/' + asset
    : null
}

/** Whisper 模型下载地址列表：HF_ENDPOINT 优先，其次官方，最后国内镜像。 */
export function whisperModelUrls(model = DEFAULT_MODEL) {
  const endpoint = String(process.env.HF_ENDPOINT || '').trim().replace(/\/+$/, '')
  const bases = []
  if (endpoint) bases.push(endpoint)
  bases.push('https://huggingface.co', 'https://hf-mirror.com')
  return [...new Set(bases)].map((base) => base + '/ggerganov/whisper.cpp/resolve/main/ggml-' + model + '.bin')
}

/** 独立临时文件名：与目标同目录（保证 rename 原子），失败只清理这个临时文件。 */
function stagingPath(target) {
  const suffix = target.toLowerCase().endsWith('.exe') ? '.exe' : ''
  const base = suffix ? target.slice(0, -suffix.length) : target
  return base + '.part-' + process.pid + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) + suffix
}

/** 把响应写入调用方给出的临时文件；处理背压与写入流错误，不改动最终目标。 */
async function downloadTo(url, destination, { timeout = BINARY_DOWNLOAD_TIMEOUT_MS, minBytes = 1024, onProgress, signal } = {}) {
  throwIfCancelled(signal)
  mkdirSync(dirname(destination), { recursive: true })
  let res
  try {
    res = await fetch(url, { signal: abortSignalWithTimeout(signal, timeout) })
  } catch (error) {
    if (signal?.aborted) throw toCancelledError(signal.reason)
    throw error
  }
  if (!res.ok || !res.body) throw new Error('HTTP ' + res.status)
  const total = Number(res.headers.get('content-length')) || 0
  let received = 0
  let lastReport = 0
  const out = createWriteStream(destination)
  let streamError = null
  out.on('error', (error) => { streamError = error })
  const reader = res.body.getReader()
  const writeChunk = (buffer) => new Promise((resolve, reject) => {
    if (streamError) { reject(streamError); return }
    let settled = false
    const cleanup = () => {
      out.off('error', onError)
      out.off('drain', onDrain)
    }
    const onError = (error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const onDrain = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }
    let accepted
    try {
      accepted = out.write(buffer)
    } catch (error) {
      onError(error)
      return
    }
    if (accepted) { cleanup(); resolve(); return }
    out.once('error', onError)
    out.once('drain', onDrain)
  })
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (!value || value.length === 0) continue
      await writeChunk(Buffer.from(value))
      if (streamError) throw streamError
      received += value.length
      const now = Date.now()
      if (onProgress && now - lastReport > 800) {
        lastReport = now
        onProgress({
          received,
          total,
          percent: total ? Math.round((received / total) * 100) : null,
        })
      }
    }
    if (streamError) throw streamError
    await new Promise((resolve, reject) => {
      let settled = false
      const fail = (error) => {
        if (settled) return
        settled = true
        reject(error)
      }
      out.once('error', fail)
      out.end((error) => {
        if (settled) return
        if (error) { fail(error); return }
        settled = true
        resolve()
      })
    })
    if (streamError) throw streamError
  } catch (error) {
    try { out.destroy() } catch { /* 忽略 */ }
    try { await reader.cancel(error) } catch { /* 忽略 */ }
    try { rmSync(destination, { force: true }) } catch { /* 忽略 */ }
    if (signal?.aborted) throw toCancelledError(signal.reason)
    throw error
  }
  const size = statSync(destination).size
  if (size < minBytes) {
    try { rmSync(destination, { force: true }) } catch { /* 忽略 */ }
    throw new Error('下载内容过小（' + size + ' 字节）')
  }
  return size
}

async function verifyRuns(file, args = ['-version'], signal) {
  try {
    const result = await execFileWithSignal(file, args, { timeout: VERIFY_TIMEOUT_MS, encoding: 'utf8', signal })
    return Boolean(String((result.stdout || '') + (result.stderr || '')).trim())
  } catch (error) {
    if (isCancelledError(error)) throw error
    return false
  }
}

let ffmpegTask = null
let ffmpegTried = false

/** 下载 ffmpeg 静态二进制到 ~/.seen/bin 并校验；并发调用共享同一次下载。 */
export async function installFfmpeg({ force = false, onProgress, target: targetOverride = '', signal } = {}) {
  throwIfCancelled(signal)
  const target = targetOverride ? String(targetOverride) : ffmpegInstallPath()
  if (!force && existsSync(target) && await verifyRuns(target, ['-version'], signal)) {
    return { ok: true, path: target, skipped: true }
  }
  if (ffmpegTask) return ffmpegTask
  ffmpegTask = (async () => {
    const url = ffmpegReleaseUrl()
    if (!url) return { ok: false, error: '当前平台没有可用的 ffmpeg 静态构建' }
    const asset = ffmpegAssetName()
    const expectedSha = ffmpegAssetSha256(asset)
    if (!expectedSha) return { ok: false, error: '当前平台没有登记 ffmpeg 校验值，已中止安装' }
    try {
      if (onProgress) onProgress({ stage: 'download', message: '正在下载 ffmpeg（约 45MB）' })
      // 官方 GitHub 失败时按镜像重试（国内直连常常超时）
      let lastError = null
      for (const candidate of downloadCandidates(url)) {
        const stage = stagingPath(target)
        try {
          await downloadTo(candidate, stage, {
            timeout: BINARY_DOWNLOAD_TIMEOUT_MS,
            minBytes: 1024 * 1024,
            signal,
            onProgress: (p) => onProgress && onProgress({ ...p, stage: 'download', message: '正在下载 ffmpeg' }),
          })
          const actualSha = createHash('sha256').update(readFileSync(stage)).digest('hex')
          if (actualSha !== expectedSha) throw new Error('SHA256 校验失败：下载的 ffmpeg 与官方校验值不符，已中止安装')
          chmodSync(stage, 0o755)
          if (!await verifyRuns(stage, ['-version'], signal)) throw new Error('下载的 ffmpeg 无法运行')
          renameSync(stage, target)
          return { ok: true, path: target }
        } catch (error) {
          lastError = error
          try { rmSync(stage, { force: true }) } catch { /* 忽略 */ }
          if (isCancelledError(error)) throw error
        }
      }
      throw lastError || new Error('下载失败')
    } catch (error) {
      if (isCancelledError(error)) throw error
      return { ok: false, error: String(error?.message || error || '下载失败') }
    } finally {
      ffmpegTask = null
    }
  })()
  return ffmpegTask
}

/** 确保有可用的 ffmpeg：已安装直接用，缺失时自动下载一次。 */
export async function ensureFfmpeg(config = {}, { onProgress, signal } = {}) {
  throwIfCancelled(signal)
  const found = findFfmpeg(config)
  if (found) return { ok: true, path: found, skipped: true }
  if (ffmpegTried) return { ok: false, error: 'ffmpeg 不可用（本次运行已尝试过自动下载）' }
  ffmpegTried = true
  const result = await installFfmpeg({ onProgress, signal })
  if (!result.ok) return result
  const after = findFfmpeg(config)
  return after ? { ok: true, path: after } : { ok: false, error: '安装完成但找不到 ffmpeg' }
}

let modelTask = null

/** 下载 Whisper 模型到模型目录（默认 ~/.seen/models）；HF_ENDPOINT → huggingface → hf-mirror 依次尝试。 */
export async function installWhisperModel({ model = DEFAULT_MODEL, force = false, onProgress, target: targetOverride = '', signal } = {}) {
  throwIfCancelled(signal)
  const target = targetOverride ? String(targetOverride) : whisperModelPath(model)
  const modelInfo = WHISPER_MODELS.find((item) => item.id === model)
  const sizeText = modelInfo ? `（约 ${modelInfo.sizeMb}MB）` : ''
  if (!force && existsSync(target) && statSync(target).size > 100 * 1024 * 1024) {
    return { ok: true, path: target, skipped: true }
  }
  if (modelTask) return modelTask
  modelTask = (async () => {
    const urls = whisperModelUrls(model)
    let lastError = null
    for (const url of urls) {
      const stage = stagingPath(target)
      try {
        if (onProgress) onProgress({ stage: 'download', message: `正在下载 Whisper 模型${sizeText}` })
        await downloadTo(url, stage, {
          timeout: MODEL_DOWNLOAD_TIMEOUT_MS,
          minBytes: 100 * 1024 * 1024,
          signal,
          onProgress: (p) => onProgress && onProgress({
            ...p,
            stage: 'download',
            message: '正在下载 Whisper 模型' + (p.percent === null ? '' : ' ' + p.percent + '%'),
          }),
        })
        renameSync(stage, target)
        return { ok: true, path: target }
      } catch (error) {
        lastError = error
        try { rmSync(stage, { force: true }) } catch { /* 忽略 */ }
        if (isCancelledError(error)) throw error
      }
    }
    if (isCancelledError(lastError)) throw lastError
    return { ok: false, error: String(lastError?.message || lastError || '下载失败') }
  })()
  try {
    return await modelTask
  } finally {
    modelTask = null
  }
}

/**
 * 确保有可用的 Whisper 模型。
 * 不再静默下载：缺失时返回 needsChoice，由面板让用户按推荐选一个（模型从 135MB 到 1.6GB，体积差异大）。
 */
export async function ensureWhisperModel(config = {}) {
  const found = findWhisperModel(config)
  if (found) return { ok: true, path: found, skipped: true }
  return {
    ok: false,
    needsChoice: true,
    models: WHISPER_MODELS,
    error: '还没有转写模型：请在面板「诊断」里选择并下载（推荐 Large v3 Turbo）',
  }
}

/** 仅测试用：重置自动安装状态。 */
export function resetWhisperState() {
  ffmpegTask = null
  ffmpegTried = false
  modelTask = null
}

/* ------------------------------------------------------------------ */
/* whisper-cli（Homebrew）                                              */
/* ------------------------------------------------------------------ */

/** 探测 Homebrew 可执行文件。 */
export function findHomebrew() {
  const candidates = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew']
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return whichSync('brew')
}

/**
 * 用 Homebrew 安装 whisper.cpp（官方没有免安装的预编译包）。
 * 只在用户明确触发时调用；进度按 brew 的输出行回调。
 */
export async function installWhisperCli({ onProgress, timeout = 15 * 60 * 1000, signal } = {}) {
  throwIfCancelled(signal)
  const existing = findWhisperCli()
  if (existing) return { ok: true, path: existing, skipped: true }

  const brew = findHomebrew()
  if (!brew) {
    return { ok: false, error: '未找到 Homebrew：请先安装 https://brew.sh，或自行编译 whisper.cpp' }
  }

  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      HOMEBREW_NO_AUTO_UPDATE: '1',
      HOMEBREW_NO_INSTALL_CLEANUP: '1',
      HOMEBREW_NO_ENV_HINTS: '1',
    }
    const child = spawn(brew, ['install', 'whisper.cpp'], { env, windowsHide: true })
    let settled = false
    let killTimer = null
    const cleanup = () => {
      clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      signal?.removeEventListener?.('abort', onAbort)
    }
    const finish = (result) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }
    const fail = (error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const onAbort = () => {
      if (settled) return
      try { child.kill('SIGTERM') } catch { /* 忽略 */ }
      killTimer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* 忽略 */ } }, CANCEL_KILL_GRACE_MS)
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM') } catch { /* 忽略 */ }
      finish({ ok: false, error: '安装超时（15 分钟）' })
    }, timeout)
    const report = (chunk) => {
      if (!onProgress) return
      const lines = String(chunk || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      if (lines.length === 0) return
      onProgress({ message: lines[lines.length - 1].slice(0, 200) })
    }
    child.stdout.on('data', report)
    child.stderr.on('data', report)
    child.on('error', (error) => {
      if (signal?.aborted) return fail(toCancelledError(signal.reason))
      finish({ ok: false, error: String(error?.message || error) })
    })
    child.on('close', (code) => {
      if (signal?.aborted) return fail(toCancelledError(signal.reason))
      if (code !== 0) return finish({ ok: false, error: 'brew install 退出码 ' + code })
      const bin = findWhisperCli()
      finish(bin ? { ok: true, path: bin } : { ok: false, error: '安装完成但找不到 whisper-cli' })
    })
    if (signal?.aborted) onAbort()
  })
}

/**
 * 估算转写耗时（分钟），只用于给用户一个心理预期。
 * 实测 large-v3-turbo 在 M3 上约 3 倍速：45 分钟音频约 15 分钟。
 */
export function estimateTranscribeMinutes(seconds) {
  const total = Number(seconds) || 0
  if (total <= 0) return 0
  return Math.max(1, Math.round(total / 180))
}

/* ------------------------------------------------------------------ */
/* 转写                                                                 */
/* ------------------------------------------------------------------ */

/** 标题/简介含中文用 zh，其余交给 whisper 自动检测；YouTube、B 站与抖音共用。 */
export function guessWhisperLanguage(meta = {}) {
  const text = String(meta?.title || '') + ' ' + String(meta?.desc || '').slice(0, 500)
  return /[\u4e00-\u9fff]/.test(text) ? 'zh' : 'auto'
}

/**
 * 组装 whisper-cli 参数（argv[0] 为 bin）。
 * language 默认 zh；外文视频传 auto 让 whisper 自行判断。
 */
export function buildWhisperArgs({ bin, model, wav, prompt = '', language = 'zh' } = {}) {
  const base = String(wav ?? '').replace(/\.wav$/i, '')
  // 不加 -np：保留分段输出，才能解析时间戳算转写进度。
  const args = [
    '-m', String(model ?? ''),
    '-f', String(wav ?? ''),
    '-l', String(language || 'zh'),
    '-otxt',
    // 同时出 srt，用来还原带时间戳的逐句文本（无章节视频要靠它切逻辑段）
    '-osrt',
    '-of', base,
  ]
  const text = String(prompt ?? '').trim()
  if (text) args.push('--prompt', text.slice(0, 500))
  return [String(bin ?? ''), ...args]
}

/**
 * 从 whisper-cli 的 stderr 片段里解析进度百分比。
 * 时间戳形如「[00:00:05.000 --> 00:00:08.000]」，用结束时间 / 音频总长估算。
 * 没有新进度时返回 null。
 */
export function parseWhisperProgress(chunk, totalSeconds, previous = 0) {
  if (!(Number(totalSeconds) > 0)) return null
  const matches = String(chunk ?? '').match(/-->\s*(\d{2}):(\d{2}):(\d{2})\.\d{3}/g)
  if (!matches || matches.length === 0) return null
  const last = matches[matches.length - 1].match(/-->\s*(\d{2}):(\d{2}):(\d{2})/)
  if (!last) return null
  const end = Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3])
  const percent = Math.max(0, Math.min(99, Math.round((end / Number(totalSeconds)) * 100)))
  return percent > previous ? percent : null
}

/**
 * 跑 whisper-cli，同时从 stderr 的分段输出里解析进度。
 */
function runWhisper(argv, { timeout = WHISPER_TIMEOUT_MS, totalSeconds = 0, onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(toCancelledError(signal.reason)); return }
    const child = spawn(argv[0], argv.slice(1), { windowsHide: true })
    let stderrTail = ''
    let lastPercent = 0
    let settled = false
    let aborting = false
    let timedOut = false
    let killTimer = null
    const cleanup = () => {
      clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      signal?.removeEventListener('abort', onAbort)
    }
    const settle = (fn) => {
      if (settled) return
      settled = true
      cleanup()
      fn()
    }
    const stopChild = () => {
      try { child.kill('SIGTERM') } catch { /* 忽略 */ }
      if (!killTimer) killTimer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* 忽略 */ } }, CANCEL_KILL_GRACE_MS)
    }
    const onAbort = () => { aborting = true; stopChild() }
    const timer = setTimeout(() => { timedOut = true; stopChild() }, timeout)
    signal?.addEventListener('abort', onAbort, { once: true })
    const handleOutput = (chunk) => {
      const text = String(chunk ?? '')
      stderrTail = (stderrTail + text).slice(-4000)
      if (!onProgress) return
      // 分段文本可能走 stdout，进度日志走 stderr，两边都解析。
      const percent = parseWhisperProgress(text, totalSeconds, lastPercent)
      if (percent !== null) {
        lastPercent = percent
        onProgress({ percent })
      }
    }
    child.stdout.on('data', handleOutput)
    child.stderr.on('data', handleOutput)
    child.on('error', (error) => {
      settle(() => reject(aborting || signal?.aborted ? toCancelledError(signal?.reason) : error))
    })
    child.on('close', (code) => {
      if (aborting || signal?.aborted) return settle(() => reject(toCancelledError(signal?.reason)))
      if (timedOut) return settle(() => reject(new Error('Whisper 转写超时')))
      if (code !== 0) {
        const detail = stderrTail.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' / ')
        return settle(() => reject(new Error('whisper-cli 退出码 ' + code + (detail ? '：' + detail.slice(0, 200) : ''))))
      }
      settle(resolve)
    })
  })
}

/**
 * 转写一段 wav 音频（调用前请确保模型已就绪，可用 ensureWhisperModel）。
 * @param {string} wav 16kHz 单声道 wav 绝对路径
 * @param {{ title?: string, author?: string, tags?: string[], config?: object, language?: string, totalSeconds?: number, onProgress?: Function }} options
 * @returns {Promise<{ text: string, timed: string }>} text 为纯文本（多行），timed 为「[mm:ss] 一句」的带时间戳文本（srt 缺失时为空串）
 */
export async function transcribeAudio(wav, {
  title = '',
  author = '',
  tags = [],
  config = {},
  language = 'zh',
  totalSeconds = 0,
  onProgress,
  signal,
} = {}) {
  throwIfCancelled(signal)
  const bin = findWhisperCli(config)
  if (!bin) throw new Error('未找到 whisper-cli：请运行 brew install whisper.cpp（官方没有免安装的预编译包）')
  const model = findWhisperModel(config)
  if (!model) throw new Error('未找到 Whisper 模型：请在面板「诊断」里选择并下载，或运行 node scripts/install-whisper-model.mjs')
  const prompt = [title, author, ...(Array.isArray(tags) ? tags.slice(0, 8) : [])]
    .filter(Boolean).join(' ')
  const argv = buildWhisperArgs({ bin, model, wav, prompt, language })
  await runWhisper(argv, { timeout: WHISPER_TIMEOUT_MS, totalSeconds, onProgress, signal })
  throwIfCancelled(signal)
  const txt = String(wav).replace(/\.wav$/i, '') + '.txt'
  if (!existsSync(txt)) throw new Error('Whisper 没有生成转写文本')
  const text = readFileSync(txt, 'utf8')
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
  if (!text) throw new Error('Whisper 转写结果为空')
  const timed = parseSrtTimed(String(wav).replace(/\.wav$/i, '') + '.srt')
  return { text, timed }
}

/**
 * 把 whisper 的 srt 转成「[mm:ss] 一句」的逐行文本，供章节分段使用。
 * srt 缺失或解析不出内容时返回空串。
 */
export function parseSrtTimed(srtPath) {
  if (!srtPath || !existsSync(srtPath)) return ''
  const raw = readFileSync(srtPath, 'utf8').replace(/\r/g, '')
  const rows = []
  for (const block of raw.split(/\n{2,}/)) {
    const lines = block.split('\n').map((line) => line.trim()).filter(Boolean)
    if (lines.length < 2) continue
    const timeLine = lines.find((line) => line.includes('-->'))
    if (!timeLine) continue
    const match = timeLine.match(/(\d{2}):(\d{2}):(\d{2})/)
    if (!match) continue
    const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
    const text = lines.slice(lines.indexOf(timeLine) + 1).join(' ')
    if (!text) continue
    const mm = String(Math.floor(seconds / 60)).padStart(2, '0')
    const ss = String(seconds % 60).padStart(2, '0')
    rows.push(`[${mm}:${ss}] ${text}`)
  }
  return rows.join('\n')
}
