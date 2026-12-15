/**
 * yt-dlp 定位与安装。
 *
 * 优先级：配置 ytdlpBin → PATH → ~/.seen/bin（自动安装）→ 常见安装位置。
 * 运行时通过 ensureYtDlp() 在缺失时自动下载官方二进制，用户不必先装 brew。
 * 只负责找到/安装可执行文件，不读取任何 Cookie。
 */
import { createHash } from 'node:crypto'
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { downloadCandidates } from './download.js'

const execFileP = promisify(execFile)
const INSTALL_DIR = join(homedir(), '.seen', 'bin')
const DOWNLOAD_TIMEOUT_MS = 180000
const VERSION_TIMEOUT_MS = 15000

/** 自动安装位置：~/.seen/bin/yt-dlp（Windows 为 yt-dlp.exe）。 */
export function ytDlpInstallPath(platform = process.platform) {
  return join(INSTALL_DIR, platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp')
}

/** 官方 release 里对应平台/架构的资产名；没有免安装二进制的组合返回 null。 */
export function ytDlpAssetName(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') return 'yt-dlp_macos'
  if (platform === 'win32') {
    if (arch === 'arm64') return 'yt-dlp_arm64.exe'
    if (arch === 'ia32') return 'yt-dlp_x86.exe'
    return 'yt-dlp.exe'
  }
  if (platform === 'linux') {
    if (arch === 'arm64') return 'yt-dlp_linux_aarch64'
    // Linux ARMv7 只发布 .zip，当前安装器只处理裸二进制，交给系统包管理器。
    if (arch === 'arm') return null
    return 'yt-dlp_linux'
  }
  return 'yt-dlp'
}

/** 官方最新版下载地址；当前平台没有免安装二进制时返回 null。 */
export function ytDlpReleaseUrl(platform = process.platform, arch = process.arch) {
  const asset = ytDlpAssetName(platform, arch)
  return asset ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/' + asset : null
}

const CANDIDATES = [
  '/opt/homebrew/bin/yt-dlp',
  '/usr/local/bin/yt-dlp',
  join(homedir(), '.local', 'bin', 'yt-dlp'),
  join(homedir(), 'bin', 'yt-dlp'),
]

/** 查找 yt-dlp（只看已安装的）；配置 ytDlpBin / ytdlpBin 优先。返回绝对路径或 null。 */
export function findYtDlp(config = {}) {
  const configured = config && typeof config === 'object'
    ? (config.ytDlpBin || config.ytdlpBin)
    : null
  if (typeof configured === 'string' && configured.trim()) {
    const text = configured.trim()
    const expanded = text.startsWith('~/') ? join(homedir(), text.slice(2)) : text
    if (existsSync(expanded)) return expanded
  }
  try {
    const result = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['yt-dlp'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
    })
    if (result.status === 0) {
      const first = String(result.stdout ?? '').split(/\r?\n/).map((line) => line.trim()).find(Boolean)
      if (first && existsSync(first)) return first
    }
  } catch { /* 继续找常见路径 */ }
  const installed = ytDlpInstallPath()
  if (existsSync(installed)) return installed
  for (const candidate of CANDIDATES) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

async function verifyYtDlp(file) {
  try {
    const result = await execFileP(file, ['--version'], { timeout: VERSION_TIMEOUT_MS, encoding: 'utf8' })
    return /^\d{4}\.\d{2}\.\d{2}/.test(String(result.stdout || '').trim())
  } catch {
    return false
  }
}

/** yt-dlp 官方 SHA256 校验文件地址。 */
export function ytDlpChecksumUrl() {
  return 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS'
}

/** 解析 SHA2-256SUMS（每行「hash  filename」）为 Map<文件名, hash>。 */
export function parseChecksums(text) {
  const map = new Map()
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i)
    if (match) map.set(match[2].trim(), match[1].toLowerCase())
  }
  return map
}

async function fetchText(url) {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'seen-ytdlp-installer' },
      signal: AbortSignal.timeout(30000),
    })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    return await res.text()
  } catch (error) {
    try {
      const result = await execFileP('curl', ['-fsSL', '--max-time', '30', url], { timeout: 40000, maxBuffer: 2 * 1024 * 1024 })
      return String(result.stdout || '')
    } catch {
      throw error
    }
  }
}

/** 比对文件 SHA256；拿不到校验文件时返回 null。 */
async function verifyChecksum(file, assetName) {
  // 校验文件只能来自官方地址：镜像若同时提供二进制和校验值，就失去了校验意义。
  try {
    const expected = parseChecksums(await fetchText(ytDlpChecksumUrl())).get(assetName)
    if (!expected) return null
    const actual = createHash('sha256').update(readFileSync(file)).digest('hex')
    return actual === expected
  } catch {
    return null
  }
}

async function downloadOnce(url, tempPath) {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'seen-ytdlp-installer' },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const buffer = Buffer.from(await res.arrayBuffer())
    if (buffer.length < 1024) throw new Error('下载内容过小')
    writeFileSync(tempPath, buffer)
    return
  } catch (error) {
    // 部分代理环境下 Node 的证书链不可用，退回系统 curl（走系统证书）
    try {
      await execFileP('curl', ['-fsSL', '--max-time', '180', '-o', tempPath, url], { timeout: DOWNLOAD_TIMEOUT_MS })
      if (statSync(tempPath).size < 1024) throw new Error('下载内容过小')
    } catch {
      throw error
    }
  }
}

/** 官方地址失败后按镜像重试（国内直连 GitHub 常常超时）。 */
async function downloadFile(url, tempPath) {
  const candidates = downloadCandidates(url)
  let lastError = null
  for (const candidate of candidates) {
    try {
      await downloadOnce(candidate, tempPath)
      return candidate
    } catch (error) {
      lastError = error
      try { rmSync(tempPath, { force: true }) } catch { /* 忽略 */ }
    }
  }
  throw lastError || new Error('下载失败')
}

let installTask = null

/**
 * 下载官方 yt-dlp 到 ~/.seen/bin 并校验可执行。
 * 并发调用共享同一次下载；失败不会重试（由 ensureYtDlp 控制）。
 */
export async function installYtDlp({ force = false, onProgress } = {}) {
  const target = ytDlpInstallPath()
  if (!force && existsSync(target) && await verifyYtDlp(target)) {
    return { ok: true, path: target, skipped: true }
  }
  if (installTask) return installTask
  const releaseUrl = ytDlpReleaseUrl()
  if (!releaseUrl) {
    return { ok: false, error: '当前平台没有可直接安装的 yt-dlp 二进制，请用系统包管理器安装' }
  }
  installTask = (async () => {
    const temp = target + '.part'
    try {
      if (onProgress) onProgress({ stage: 'download', message: '正在下载 yt-dlp（约 37MB）' })
      mkdirSync(dirname(target), { recursive: true })
      await downloadFile(releaseUrl, temp)
      chmodSync(temp, 0o755)
      // 校验下载文件：无论官方还是镜像，取不到官方校验值都中止安装。
      const checksum = await verifyChecksum(temp, ytDlpAssetName())
      if (checksum === false) throw new Error('SHA256 校验失败：下载的文件与官方校验值不符，已中止安装')
      if (checksum !== true) {
        throw new Error('取不到官方校验文件，无法确认下载内容，已中止安装；可换网络重试')
      }
      renameSync(temp, target)
      if (!await verifyYtDlp(target)) throw new Error('下载的 yt-dlp 无法运行')
      return { ok: true, path: target }
    } catch (error) {
      try { rmSync(temp, { force: true }) } catch { /* 忽略 */ }
      return { ok: false, error: String(error?.message || error || '下载失败') }
    } finally {
      installTask = null
    }
  })()
  return installTask
}

let autoInstallTried = false

/**
 * 确保有可用的 yt-dlp：已安装直接用，缺失时自动下载一次。
 * 返回 { ok, path?, error?, skipped? }，不抛错。
 */
export async function ensureYtDlp(config = {}, { onProgress } = {}) {
  const found = findYtDlp(config)
  if (found) return { ok: true, path: found, skipped: true }
  if (autoInstallTried) {
    return { ok: false, error: 'yt-dlp 不可用（本次运行已尝试过自动安装）' }
  }
  autoInstallTried = true
  const result = await installYtDlp({ onProgress })
  if (!result.ok) return result
  const after = findYtDlp(config)
  return after ? { ok: true, path: after } : { ok: false, error: '安装完成但找不到 yt-dlp' }
}

/** 仅测试用：重置自动安装状态。 */
export function resetYtDlpState() {
  autoInstallTried = false
  installTask = null
}
