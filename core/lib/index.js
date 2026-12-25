/**
 * seen-core · Obsidian 版
 *
 * 实时检测 B 站网页课程视频 → 学科分类 → 抓取简介/字幕/弹幕/评论 →
 * LLM 知识总结 → Obsidian 笔记/学习手册/总览 + dsh-mnemon insight。
 *
 * 基于 linner1224/dsh-video-coursemap 2.0.0（MIT）的架构 fork，
 * 新增 macOS 前台窗口检测、Obsidian 输出与 mnemon 集成。
 */

import { createStudy, knowledgeDiffCandidates } from './study.js'
import { versionStore, readRegistered, contentLoss, readCards, digest, noteKey } from './note-versions.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, appendFileSync, statSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import {
  resolveConfig,
} from './config.js'
import {
  defaultState, loadState, saveState, seedStateBackup, seenKey, isSeen, markSeen, pruneSeen,
  resolveSubjectName, recordFailure, shouldSkipFailure, clearFailure, listFailures,
} from './state.js'
import { observeForeground, isBrowserName, DEFAULT_BROWSER_NAMES } from './foreground.js'
import { probeDarwinPermission } from './foreground-darwin.js'
import { fetchContent, fetchComments, fetchView, cleanBiliTitle, extractBvid, extractPage, extractBangumiEpId, isBilibiliVideoUrl, resolveBangumiEpisode } from './bilibili.js'
import { classify, segmentTranscript, summarize, resolveModel, callLlm } from './analyze.js'
import { getBilibiliCookieHeader } from './session.js'
import { fetchTranscript } from './transcript.js'
import { findYtDlp } from './ytdlp.js'
import { videoIdentity, detectSource, extractDouyinId, extractYoutubeId, isDouyinJingxuanUrl, isYoutubeShortsUrl, sourceLabel } from './source.js'
import { fetchDouyinContent, fetchDouyinMetadata, fetchDouyinTranscript, findChrome, findFfmpeg } from './douyin.js'
import { findWhisperCli, findWhisperModel, isCancelledError, toCancelledError } from './whisper.js'
import { fetchYoutubeContent, fetchYoutubeMetadata, fetchYoutubeTranscript, probeYoutube, youtubeWatchUrl, fetchYoutubePlaylist } from './youtube.js'
import { COLLECTION_PAGE_SIZE_DEFAULT, collectionError, parseCollectionInput, buildBilibiliCollection, buildYoutubeCollection, annotateCollectionItems, collectionPageInfo, normalizeCollectionIndexes, createCollectionPreviewStore } from './collection-import.js'
import { renderVideoNoteV5 } from './render.js'
import { managedText } from './note-sections.js'
import { proofreadTranscript, shouldProofread } from './proofread.js'
import { groundSummary, countDropped } from './grounding.js'
import { classifyNoteDecision, metadataNoteGate, NOTE_GATE, METADATA_GATE, PENDING_REASONS } from './note-gate.js'
import { cleanDisplayTitle, pickOriginalTitle } from './text.js'
import { findRelatedVideos } from './concept.js'
import { buildTagVocabulary, mergeNoteTags, mergeTags, mergeTagInVideos, rememberTags } from './tags.js'
import { buildHistoryFromState, findDuplicateVideos, manualPathKey, pageWarning, rebuildKnowledgePages as rebuildPages, writeKnowledgeIndexes } from './rebuild.js'
import { storageSession } from './storage-session.js'
import { checkStorage, storageReasons } from './storage-guard.js'
import { ask } from './retrieval.js'
import { searchVault, listMarkdownFiles, listMarkdownFilesDetailed } from './vault-search.js'
import { contentTypeDisplayLabel, isContentType, normalizeContentType, assessNoteQuality } from './note-content.js'
import { parseNoteMarkdown } from './note-check.js'
import { parseSeenMeta } from './note-meta.js'
import { normalizeNoteLayout, normalizeNoteRoot, normalizeStateAuxPaths, transcriptNoteRelPath, AUX_DIR, BACKUP_DIR, TRANSCRIPT_DIR, VIDEO_DIR, knowledgeDiffRelPath } from './paths.js'
import { KNOWLEDGE_DIFF_MAX_SOURCE, buildKnowledgeDiffPrompt, validateKnowledgeDiff, knowledgeDiffFingerprint, renderKnowledgeDiffReport, knowledgeDiffReportComparable } from './knowledge-diff.js'
import { writeWeeklyReview, writeVaultText, resolveVaultPath, ensureVaultDirs, writeVideoNote, writeTranscriptNote, readTranscriptNote, readVaultText, readNoteIdentity, updateNoteReview, updateNoteTags, updateNoteType, openInObsidian, setVaultGuard, drainVaultQueue, toPosix } from './obsidian.js'
import { parseTranscriptNote, renderTranscriptNote, transcriptNoteOwner } from './transcript-note.js'
import { collectReviews, initialReview, nextReview, normalizeRating } from './review-schedule.js'
import { VAULT_HINT, createVaultGuard, probeVaultAccess } from './vault-access.js'
import { findMnemon, rememberVideo } from './mnemon.js'
import { createProcessQueue, createTaskQueue } from './process-queue.js'
import { acquireInstanceLock, releaseInstanceLock } from './instance-lock.js'

export { LOCK_EMPTY_STALE_MS, inspectInstanceLock, createInstanceLock, removeStaleInstanceLock, acquireInstanceLock, releaseInstanceLock } from './instance-lock.js'

export const name = 'seen-core'

/**
 * 计算要持久化到 state.lastForeground 的快照。
 * 前台探针报错或辅助功能被拒时，不能把上一次成功观察到的前景抹成空白；
 * 保留上一次的 app/title/url/source，同时记下 permission 和 error 供面板提示。
 */
export function resolveLastForeground(previous, fg, now = Date.now()) {
  const prev = previous && typeof previous === 'object' ? previous : {}
  const next = fg && typeof fg === 'object' ? fg : {}
  const degraded = Boolean(next.error) || next.permission === 'denied'
  const pick = (field) => String(degraded ? (next[field] || prev[field] || '') : (next[field] || ''))
  const source = degraded
    ? String(next.source && next.source !== 'none' ? next.source : (prev.source || 'none'))
    : String(next.source || 'none')
  return {
    at: now,
    app: pick('app'),
    title: pick('title'),
    url: pick('url'),
    source,
    permission: next.permission || 'unknown',
    error: next.error || '',
  }
}

const BANGUMI_BVID_TTL_MS = 10 * 60 * 1000
const BANGUMI_BVID_FAIL_TTL_MS = 60 * 1000
const bangumiBvidCache = new Map()

/** 番剧 ep 没有 BV 号；识别时先换成 bvid，去重键才能和入库后的记录一致。 */
async function resolveBangumiBvid(epId) {
  const id = String(epId || '').trim()
  if (!id) return null
  const cached = bangumiBvidCache.get(id)
  const ttl = cached?.bvid ? BANGUMI_BVID_TTL_MS : BANGUMI_BVID_FAIL_TTL_MS
  if (cached && Date.now() - cached.at < ttl) return cached.bvid || null
  const episode = await resolveBangumiEpisode(id).catch(() => null)
  const bvid = episode?.bvid || ''
  bangumiBvidCache.set(id, { bvid, at: Date.now() })
  return bvid || null
}

const TITLE_SUFFIXES = [
  ' - Google Chrome', ' - Microsoft Edge', ' - Mozilla Firefox',
  ' - Chromium', ' - Opera', ' - Brave', ' - Internet Explorer',
  ' - 谷歌浏览器', ' - 微软 Edge', ' - 火狐浏览器', ' - 360极速浏览器',
  '_哔哩哔哩_bilibili', '_哔哩哔哩', ' - 哔哩哔哩', ' - bilibili', '-bilibili', ' - Bilibili',
  ' - YouTube', ' - 优酷', ' - 爱奇艺', ' - 腾讯视频', ' - 芒果TV', ' - 抖音', ' - 快手', ' - 夸克', ' - Quark',
]

export function cleanTitle(raw) {
  let t = String(raw || '').trim()
  let changed = true
  while (changed) {
    changed = false
    for (const suf of TITLE_SUFFIXES) {
      if (t.endsWith(suf)) { t = t.slice(0, -suf.length).trim(); changed = true }
    }
  }
  return t
}

function ensureDir(p) { if (!existsSync(p)) mkdirSync(p, { recursive: true }) }

function makeLogger(stateDir) {
  const logPath = join(stateDir, 'poll.log')
  let lastKey = ''
  return {
    log(msg) {
      try {
        if (existsSync(logPath) && statSync(logPath).size > 2 * 1024 * 1024) renameSync(logPath, logPath + '.1')
        appendFileSync(logPath, '[' + new Date().toISOString() + '] ' + msg + '\n', 'utf8')
      } catch { /* 日志失败不影响主流程 */ }
    },
    logOnce(key, msg) {
      if (key === lastKey) return
      lastKey = key
      this.log(msg)
    },
    path: logPath,
  }
}

export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig)
  if (typeof rawConfig[Symbol.for('seen.test.fault')] === 'function') config.fault = rawConfig[Symbol.for('seen.test.fault')]
  const collectionDeps = rawConfig[Symbol.for('seen.collection.testDeps')] || {}

  let vaultPath
  try {
    vaultPath = resolveVaultPath(config)
  } catch (error) {
    vaultPath = join(homedir(), 'Documents', 'Obsidian Vault')
  }

  // vault 访问守卫：服务启动时已经探过权限，这里沿用结果；没有结果时先按可用处理。
  const vaultGuard = createVaultGuard({ initial: config.vaultAccess || null })
  setVaultGuard(vaultGuard)

  ensureDir(config.stateDir)
  const versions = versionStore(config,vaultPath)
  const logger = makeLogger(config.stateDir)
  const statePath = join(config.stateDir, 'state.json')
  const lockPath = join(config.stateDir, 'instance.lock')
  let readOnly = false
  let readOnlyReason = ''
  const lock = acquireInstanceLock(lockPath)
  if (!lock.ok) {
    readOnly = true
    readOnlyReason = lock.reason || 'locked-by-other'
  }
  let state
  try {
    state = loadState(statePath, { strict: true })
  } catch (error) {
    logger.log('state.load.error ' + error.message)
    state = defaultState()
    readOnly = true
    readOnlyReason = 'state-unreadable'
  }
  const reasonLabels = {
    'state-unreadable': 'state.json 无法读取或格式无效',
    'lock-write-failed': '实例锁写入失败',
    'lock-stale-unlink-failed': '旧实例锁无法清理',
  }
  const fixedReason = readOnlyReason
  let readOnlyLabel, readOnlyMessage
  function setProtection(reason, { silent = false } = {}) {
    readOnlyReason = reason
    readOnly = Boolean(reason)
    readOnlyLabel = storageReasons[reason] || reasonLabels[reason] || '另一个实例持有锁'
    readOnlyMessage = readOnly ? readOnlyLabel + '，当前为只读模式' : ''
    if (!silent) emit('status', { polling: started, pollIntervalMs: config.pollIntervalMs, readOnly, readOnlyReason })
  }
  // 首次调用发生在事件容器/started 初始化之前，不能在这里 emit；后续保护状态切换统一广播 status。
  setProtection(fixedReason || 'storage-checking', { silent: true })

  function prepareLocalState() {
    // 通过保护检查后先留下有效状态，再做归一化。
    if (readOnly) return
    try { seedStateBackup(statePath) } catch (error) {
      logger.log('state.backup.error ' + (error.code || error.message))
    }
    const normalizedAuxPaths = normalizeStateAuxPaths(state, { vaultPath, noteRoot: config.noteRoot })
    if (!normalizedAuxPaths) return
    try {
      persistState()
      logger.log('state.aux-path.saved count=' + normalizedAuxPaths)
    } catch (error) {
      logger.log('state.aux-path.save.error msg=' + (error?.message || error))
    }
  }

  let pending = null
  let started = false
  let pollTimer = null
  let pollGeneration = 0
  const eventListeners = new Set()
  const recentEvents = []
  const changedSubjects = new Set()
  let openBatches = 0
  let activeComparisons = 0
  let pageUpdates = Promise.resolve()
  let pageIssues = []

  // 只在取得实例锁之后准备笔记目录，并让调用方能够等待初始化结束。
  // 首次启动 TCC 授权超时、之后 reprobe 成功的路径也必须补跑恢复，且与 ready 共用同一个任务。
  let recoveryPromise = null
  // 补记先留在内存。库中仍有未登记原文时，权限重试也不能先提交局部结果。
  let stagedRecovery = null
  let disposed = false
  const storage = storageSession({
    config: { vaultPath, noteRoot: config.noteRoot, stateDir: config.stateDir, fault: config.fault },
    state, persistState,
    async recoverEdits() {
      await reconcilePendingState()
      await study.recover()
    },
    protect(reason) {
      // 仅手动时没有采样。启用或清理期间的临时保护不应改变用户原来的启停选择。
      if (reason && started && !(reason === 'storage-checking' && state.preferences?.mode === 'manual')) stop()
      setProtection(reason)
    },
    busy() {
      if (samplingEnabled()) return '请先暂停轮询或切换到「仅手动收录」，再重新检查。'
      if (activeComparisons) return '正在生成知识对照，请等对照完成后重新检查。'
      if (processQueue.size() || openBatches || studyEditQueue.size()) return '正在整理或保存笔记，请等任务完成后重新检查。'
      if (stagedRecovery) return '还有未完成的恢复，请先核对笔记库。'
      return ''
    },
    disabled: () => Boolean(fixedReason || disposed || recoveryPromise || vaultGuard.isBlocked() ||
      (readOnly && readOnlyReason !== 'storage-archive')),
    onReconcile: paths => paths.forEach(study.forgetRetest),
    rebuildDerivedPages: async () => rebuildKnowledgePages({ allowStorageCheckRebuild: true }),
    logger,
  })
  function schedulePendingRecovery() {
    if (fixedReason || disposed) return Promise.resolve()
    if (recoveryPromise) return recoveryPromise
    setProtection('storage-checking')
    recoveryPromise = (async () => {
      const configForCheck = { vaultPath, noteRoot: config.noteRoot }
      const reason = vaultGuard.isBlocked() ? 'storage-unavailable' : await checkStorage(configForCheck, state)
      if (disposed) return
      if (!vaultGuard.isBlocked() && await storage.open(reason === 'storage-archive')) return
      if (reason) {
        if (started) stop()
        setProtection(reason)
        return
      }
      const hadPending = Object.keys(state.pendingVideos).length > 0
      const changes = await reconcilePendingState()
      if (changes) stagedRecovery = { rebuild: changes.rebuild || Boolean(stagedRecovery?.rebuild) }
      if (hadPending) {
        const remaining = await checkStorage(configForCheck, { ...state, pendingVideos: {} })
        if (remaining) {
          if (started) stop()
          setProtection(remaining)
          return
        }
      }
      if (disposed) return
      await ensureVaultDirs({ ...configForCheck, stateDir: config.stateDir })
      if (disposed) return
      setProtection('')
      prepareLocalState()
      const recovered = stagedRecovery
      if (recovered) {
        persistState()
        stagedRecovery = null
      }
      await study.recover()
      if (recovered?.rebuild && !disposed) await rebuildKnowledgePages()
    })().catch((error) => {
      setProtection('storage-unavailable')
      if (started) stop()
      if (!error?.vaultBlocked) logger.log('storage.check.failed ' + (error.code || 'unknown'))
    }).finally(() => { recoveryPromise = null })
    return recoveryPromise
  }
  const ready = schedulePendingRecovery()

  const outputDir = join(vaultPath, config.noteRoot)

  function emit(type, data) {
    const event = { type, data: data === undefined ? null : data, at: Date.now() }
    recentEvents.push(event)
    if (recentEvents.length > 100) recentEvents.shift()
    for (const listener of eventListeners) {
      try { listener(event) } catch { /* 单个订阅失败不影响轮询 */ }
    }
  }

  function onEvent(listener) {
    if (typeof listener !== 'function') return () => {}
    eventListeners.add(listener)
    return () => eventListeners.delete(listener)
  }

  vaultGuard.onChange((status) => emit('vault', status))

  function persistState(options) {
    const { backupError } = saveState(statePath, state, options)
    if (backupError) logger.log('state.backup.error ' + backupError)
  }

  function save(options) {
    try {
      persistState(options)
      return true
    } catch (error) {
      logger.log('state.save.error msg=' + (error?.message || error))
      return false
    }
  }

  function parseFrontmatterReview(text) {
    const meta = parseSeenMeta(text)
    if (meta?.review && typeof meta.review === 'object') return meta.review
    const match = String(text || '').match(/^---\r?\n([\s\S]*?)\r?\n---/)
    if (!match) return null
    const line = match[1].match(/^review:\s*(.+)$/m)
    if (!line) return null
    try { return JSON.parse(line[1]) } catch { return null }
  }

  // 作者过滤只是临时抑制：不写 state.seen / markSeen，改了作者偏好或过期就自动恢复自动收录。
  const AUTHOR_FILTER_SUPPRESSION_TTL_MS = 24 * 60 * 60 * 1000
  const authorFilterSuppressions = new Map()
  function currentAuthorPreferenceHash() {
    const prefs = state.preferences && typeof state.preferences === 'object' ? state.preferences : {}
    const authors = Array.isArray(prefs.authors)
      ? [...new Set(prefs.authors.map((name) => String(name ?? '').trim()).filter(Boolean))].sort()
      : []
    return createHash('sha256').update(JSON.stringify([prefs.mode || '', authors])).digest('hex')
  }
  function isAuthorFilterSuppressed(videoKey, now = Date.now()) {
    if (!videoKey) return false
    const entry = authorFilterSuppressions.get(videoKey)
    if (!entry) return false
    if (entry.preferenceHash !== currentAuthorPreferenceHash() || entry.expiresAt <= now) {
      authorFilterSuppressions.delete(videoKey)
      return false
    }
    return true
  }
  function rememberAuthorFilterSuppression(videoKey) {
    if (!videoKey) return
    const now = Date.now()
    const preferenceHash = currentAuthorPreferenceHash()
    for (const mapKey of new Set([videoKey, ...authorFilterSuppressions.keys()])) {
      const entry = authorFilterSuppressions.get(mapKey)
      if (entry && (entry.preferenceHash !== preferenceHash || entry.expiresAt <= now)) authorFilterSuppressions.delete(mapKey)
    }
    authorFilterSuppressions.set(videoKey, {
      videoKey,
      preferenceHash,
      reason: 'author-filtered',
      expiresAt: now + AUTHOR_FILTER_SUPPRESSION_TTL_MS,
    })
  }

  /** 取 Obsidian callout 的正文（不含 [!kind] 标题行）。 */
  function calloutText(text, kind) {
    const lines = String(text || '').split(/\r?\n/)
    const marker = new RegExp('^>\\s*\\[!' + kind + '\\]', 'i')
    const out = []
    let inside = false
    for (const line of lines) {
      if (!inside) {
        if (marker.test(line)) inside = true
        continue
      }
      if (/^>/.test(line)) {
        out.push(line.replace(/^>\s?/, ''))
        continue
      }
      if (!line.trim() && out.length) break
      if (line.trim()) break
    }
    return out.join('\n').trim()
  }

  /** 崩溃恢复时从已写好的笔记回填状态里缺的字段，避免索引与跨笔记关联永久缺这篇。 */
  function recoverVideoFields(text) {
    const parsed = parseNoteMarkdown(text)
    const concepts = parsed.tags
      .filter((tag) => tag.startsWith('概念/'))
      .map((tag) => tag.slice('概念/'.length).trim())
      .filter(Boolean)
    return {
      summary: calloutText(parsed.body, 'abstract'),
      question: calloutText(parsed.body, 'question'),
      answer: calloutText(parsed.body, 'success'),
      tags: parsed.tags,
      concepts,
      quality: parsed.quality || 0,
      contentType: parsed.contentType || '',
      contentQuality: parsed.contentQuality || '',
      contentTypeLocked: parsed.meta?.contentTypeLocked === true,
      contentTypeSource: parsed.meta?.contentTypeLocked === true
        ? 'user'
        : (parsed.meta?.contentTypeSource || (parsed.meta?.genre === 'documentary' ? 'platform' : 'model')),
      review: parseFrontmatterReview(text),
    }
  }

  // 启动恢复：上一次进程在「笔记已写、state 未落」之间崩溃时，凭身份把记录补回状态。
  async function reconcilePendingState() {
    const pendingVideos = state.pendingVideos && typeof state.pendingVideos === 'object' ? Object.entries(state.pendingVideos) : []
    const pendingReviews = state.pendingReviews && typeof state.pendingReviews === 'object' ? Object.entries(state.pendingReviews) : []
    const pendingCandidates = state.pendingCandidates && typeof state.pendingCandidates === 'object' ? Object.entries(state.pendingCandidates) : []
    if (!pendingVideos.length && !pendingReviews.length && !pendingCandidates.length) return
    let changed = false
    let restored = false
    let listing = null
    const hasIdentity = (item) => Boolean(item?.bvid || item?.videoId)
    const identityMatches = (pending, candidate) => {
      const id = videoIdentity(pending)
      return Boolean(id && candidate && videoIdentity(candidate) === id)
    }
    const listNotes = async () => {
      if (!listing) {
        const scan = await listMarkdownFilesDetailed({ vaultPath, noteRoot: config.noteRoot })
        const root = toPosix(vaultPath).replace(/\/+$/, '') + '/'
        const rootRel = normalizeNoteRoot(config.noteRoot)
        const auxDirs = new Set([AUX_DIR, TRANSCRIPT_DIR, BACKUP_DIR])
        // 恢复不能只看当前布局：用户可能刚在 structured / flat 之间切过。
        const found = scan.files.map((file) => toPosix(file).replace(root, '')).filter((rel) => {
          if (!rel.startsWith(rootRel + '/')) return false
          const rest = rel.slice(rootRel.length + 1).split('/')
          if (rest.length < 2 || auxDirs.has(rest[0])) return false
          return rest[0] === VIDEO_DIR ? rest.length >= 3 : rest.length === 2
        })
        listing = { files: found, incomplete: scan.truncated || scan.skipped > 0 }
      }
      return listing
    }

    for (const [pendingKey, pending] of pendingVideos) {
      let notePath = toPosix(pending?.notePath || '')
      let noteText = ''
      let identity = null
      if (notePath) {
        const read = await readVaultText({ vaultPath, relPath: notePath })
        if (read.ok) {
          noteText = read.text
          try { identity = await readNoteIdentity({ vaultPath, relPath: notePath }) } catch { identity = null }
        }
        // 有身份的记录必须与笔记 frontmatter 对得上，不能只看路径存在。
        if (identity && hasIdentity(pending) && !identityMatches(pending, identity)) {
          identity = null
          notePath = ''
        }
      }
      if (!notePath || !identity) {
        const matches = []
        let scanFailed = false
        const scanned = await listNotes()
        for (const rel of scanned.files) {
          let candidate = null
          try { candidate = await readNoteIdentity({ vaultPath, relPath: rel }) } catch { scanFailed = true; continue }
          if (identityMatches(pending, candidate)) matches.push(rel)
        }
        if (matches.length === 1) {
          notePath = matches[0]
          const read = await readVaultText({ vaultPath, relPath: notePath })
          if (read.ok) noteText = read.text
          try { identity = await readNoteIdentity({ vaultPath, relPath: notePath }) } catch { identity = null }
        } else if (matches.length > 1) {
          logger.log('state.pending.reconcile.ambiguous key=' + JSON.stringify(pendingKey) + ' matches=' + matches.length)
          continue
        } else if (scanFailed || scanned.incomplete) {
          logger.log('state.pending.reconcile.scan-incomplete key=' + JSON.stringify(pendingKey) + ' truncated=' + scanned.incomplete + ' failed=' + scanFailed)
          continue
        } else {
          // 笔记根本没有落盘（崩溃发生在写入前），待处理记录已无恢复价值。
          delete state.pendingVideos[pendingKey]
          changed = true
          logger.log('state.pending.video.dropped key=' + JSON.stringify(pendingKey))
          continue
        }
      }
      if (!notePath || !identity) continue
      const recovered = noteText ? recoverVideoFields(noteText) : {}
      const recoveredTags = Array.isArray(recovered.tags) ? recovered.tags.filter(Boolean) : []
      const recoveredConcepts = Array.isArray(recovered.concepts) ? recovered.concepts.filter(Boolean) : []
      // 刷新可能改了标题、学科或路径：按身份跨学科收集记录，优先用新路径那条。
      const matches = []
      for (const [bucketName, bucket] of Object.entries(state.subjects || {})) {
        if (!bucket || !Array.isArray(bucket.videos)) continue
        for (const video of bucket.videos) {
          if (video && (identityMatches(pending, video) || identityMatches(identity, video))) matches.push({ bucketName, video })
        }
      }
      const samePath = matches.filter(match => toPosix(match.video.notePath || '') === notePath)
      let chosen = samePath[0] || null
      if (!chosen && matches.length === 1) {
        const otherPath = toPosix(matches[0].video.notePath || '')
        const missing = !otherPath || (await readVaultText({ vaultPath, relPath: otherPath })).code === 'not-found'
        if (missing) chosen = matches[0]
      }
      const subject = pending.subject || chosen?.bucketName || '未分类'
      if (!state.subjects[subject] || typeof state.subjects[subject] !== 'object') state.subjects[subject] = { videos: [], updatedAt: Date.now() }
      const videos = Array.isArray(state.subjects[subject].videos) ? state.subjects[subject].videos : (state.subjects[subject].videos = [])
      let target = chosen?.video || null
      if (!target) {
        target = {
          title: pending.title || '',
          source: pending.source || identity.source || '',
          bvid: pending.bvid || identity.bvid || '',
          videoId: pending.videoId || identity.videoId || '',
          page: pending.page || identity.page || 1,
          url: pending.url || '',
          author: pending.author || '',
          notePath,
          transcriptPath: pending.transcriptPath || '',
          createdAt: pending.createdAt || Date.now(),
          summary: recovered.summary || '',
          question: recovered.question || '',
          answer: recovered.answer || '',
          tags: recoveredTags,
          concepts: recoveredConcepts,
          conceptDetails: [],
          quality: recovered.quality || 0,
          contentType: recovered.contentType || '',
          contentQuality: recovered.contentQuality || '',
          review: recovered.review || null,
        }
        videos.push(target)
      } else {
        // 同一个文件只保留一条记录，其他路径可能有各自的手写内容。
        for (const match of samePath) {
          if (match.video === target) continue
          const bucket = state.subjects[match.bucketName]
          if (!bucket || !Array.isArray(bucket.videos)) continue
          const index = bucket.videos.indexOf(match.video)
          if (index >= 0) bucket.videos.splice(index, 1)
        }
        if (chosen.bucketName !== subject) {
          const oldBucket = state.subjects[chosen.bucketName]
          if (oldBucket && Array.isArray(oldBucket.videos)) {
            const index = oldBucket.videos.indexOf(target)
            if (index >= 0) oldBucket.videos.splice(index, 1)
          }
          if (!videos.includes(target)) videos.push(target)
        }
        Object.assign(target, {
          title: pending.title || target.title || '',
          source: pending.source || identity.source || target.source || '',
          bvid: pending.bvid || identity.bvid || target.bvid || '',
          videoId: pending.videoId || identity.videoId || target.videoId || '',
          page: pending.page || identity.page || target.page || 1,
          url: pending.url || target.url || '',
          author: pending.author || target.author || '',
          notePath,
          transcriptPath: pending.transcriptPath || target.transcriptPath || '',
          summary: recovered.summary || target.summary || '',
          question: recovered.question || target.question || '',
          answer: recovered.answer || target.answer || '',
          tags: recoveredTags.length ? recoveredTags : (target.tags || []),
          concepts: recoveredConcepts.length ? recoveredConcepts : (target.concepts || []),
          quality: recovered.quality || target.quality || 0,
          contentType: recovered.contentType || target.contentType || '',
          contentQuality: recovered.contentQuality || target.contentQuality || '',
          review: recovered.review || target.review || null,
        })
        if (!target.conceptDetails) target.conceptDetails = []
        if (!target.createdAt) target.createdAt = pending.createdAt || Date.now()
      }
      restored = true
      markSeen(state, pending.activeKey || pending.key || pendingKey, {
        at: Date.now(),
        title: pending.title || '',
        source: pending.source || identity.source || '',
        bvid: pending.bvid || identity.bvid || '',
        videoId: pending.videoId || identity.videoId || '',
        notePath,
        isCourse: true,
      })
      delete state.pendingVideos[pendingKey]
      changed = true
      logger.log('state.pending.video.reconciled key=' + JSON.stringify(pendingKey) + ' note=' + JSON.stringify(notePath))
    }

    for (const [notePath, pending] of pendingReviews) {
      const read = await readVaultText({ vaultPath, relPath: notePath })
      if (!read.ok) {
        // 只有「这篇笔记确定不存在」才能丢弃恢复意图；笔记库不可访问、权限、守卫、超时都要保留。
        if (read.code === 'not-found') {
          delete state.pendingReviews[notePath]
          changed = true
        } else {
          logger.log('state.pending.review.read-failed path=' + JSON.stringify(notePath) + ' code=' + JSON.stringify(read.code || ''))
        }
        continue
      }
      const review = parseFrontmatterReview(read.text)
      const expected = pending?.review
      if (review && expected && JSON.stringify(review) === JSON.stringify(expected)) {
        for (const bucket of Object.values(state.subjects || {})) {
          const video = (bucket?.videos || []).find((item) => toPosix(item?.notePath || '') === toPosix(notePath))
          if (video) video.review = review
        }
      } else {
        // 笔记里的复习状态与待处理记录不一致：以笔记为准丢弃 pending，但要留下可追踪的日志。
        logger.log('state.pending.review.mismatch path=' + JSON.stringify(notePath))
      }
      // 笔记已经读到了：要么恢复成功，要么说明当时的写入没发生，pending 都不再需要。
      delete state.pendingReviews[notePath]
      changed = true
    }

    // 候选与已生成/已忽略/已移出的记录冲突时，在启动阶段清理，避免永久阻塞自动检测。
    for (const [candidateKey, candidate] of Object.entries(pendingCandidateStore())) {
      if (!candidate || typeof candidate !== 'object') { delete state.pendingCandidates[candidateKey]; changed = true; continue }
      const keys = pendingKeys(candidate)
      const conflicting = keys.some((key) => {
        const seen = state.seen?.[key]
        return Boolean(seen?.notePath || seen?.ignored === true || seen?.removed === true)
      })
      if (!conflicting && !findExistingNoteForCandidate(candidate)) continue
      delete state.pendingCandidates[candidateKey]
      changed = true
      logger.log('state.pending.candidate.dropped key=' + JSON.stringify(candidateKey))
    }
    rebuildPendingFullKeys()

    return changed ? { rebuild: restored } : null
  }

  function identifyInput(input) {
    const title = cleanTitle(input?.title || '')
    const url = input?.url || ''
    const declaredSource = ['bilibili', 'douyin', 'youtube'].includes(input?.source) ? input.source : ''
    const source = detectSource({ url, title: input?.title || title }) || declaredSource || (input?.bvid ? 'bilibili' : '')
    const bvid = input?.bvid || (source === 'bilibili' ? extractBvid(url) : null)
    const videoId = input?.videoId || (source === 'douyin' ? extractDouyinId(url) : source === 'youtube' ? extractYoutubeId(url) : '')
    const page = source === 'bilibili' ? Number(input?.page) || extractPage(url) : 1
    const key = seenKey({ bvid, videoId, source, title, page, url })
    return { title, source, bvid, videoId, page, key }
  }

  async function processTitle(input, control = null) {
    const { title: rawTitle, source, bvid: inputBvid, videoId: inputVideoId, page: inputPage, key } = identifyInput(input)
    let activeKey = key
    let displayTitle = ''
    let noteWritten = false
    const warnings = []
    const taskSignal = control?.signal || null
    const reportStats = (record) => { try { control?.recordStats?.(record) } catch { /* 统计失败不影响主流程 */ } }
    const throwIfAborted = () => { if (taskSignal?.aborted || control?.isCancelled?.()) throw toCancelledError(taskSignal?.reason) }
    try {
      throwIfAborted()
      // 重整理使用本地字幕存档时，不重新抓取平台内容，也不重新转写。
      const refresh = Boolean(input?.refresh)
      const archiveOnly = Boolean(input?.archiveOnly)
      const subjectLocked = Boolean(input?.subjectLocked)
      const automatic = Boolean(input?.automatic)
      let userConfirmed = Boolean(input?.userConfirmed || input?.forceKnowledge)
      const prefetchedContent = input?.prefetchedContent && typeof input.prefetchedContent === 'object' ? input.prefetchedContent : null
      // 抓取后平台才给出 bvid / videoId：短链（如 b23）初始键是 URL，必须在这里再按真实身份查一次。
      // 用户明确确认（userConfirmed）时不再静默跳过；已有笔记返回 note-exists，忽略/移出则允许继续。
      const rememberObservedAlias = (record) => {
        if (!record || !key || key === fetchedKeyForAlias) return false
        markSeen(state, key, { ...record, at: record.at || Date.now() })
        return true
      }
      let fetchedKeyForAlias = ''
      const postFetchDuplicate = (fetchedKey, label) => {
        if (!fetchedKey || fetchedKey === key || refresh || input?.force) return null
        fetchedKeyForAlias = fetchedKey
        const record = state.seen?.[fetchedKey] || null
        if (record?.notePath) {
          // 旧状态可能只有 bvid 键；把这次识别到的 URL 键也写成别名，
          // 否则自动轮询下一轮仍会从 URL 开始完整抓取。
          rememberObservedAlias(record)
          removePendingCandidate(fetchedKey)
          removePendingCandidate(key)
          if (!save()) warnings.push('状态保存失败：短链别名可能未写入，下一轮可能重复抓取')
          return { ok: true, skipped: true, code: 'note-exists', title: content?.title || rawTitle, notePath: record.notePath, message: '该视频已经有笔记，不重复生成' }
        }
        if (userConfirmed) return null
        if (!automatic && record && (record.isCourse === false || record.ignored === true || record.removed === true)) {
          if (rememberObservedAlias(record) && !save()) warnings.push('状态保存失败：短链别名可能未写入')
          return { ok: true, skipped: true, code: 'manual-override-required', requiresConfirmation: true, title: record?.title || content?.title || rawTitle, message: '这个视频之前被判为非知识或已忽略；确认仍要整理请再操作一次' }
        }
        if (record || findPendingCandidate(fetchedKey)) {
          if (rememberObservedAlias(record) && !save()) warnings.push('状态保存失败：短链别名可能未写入')
          return { ok: true, skipped: true, title: content?.title || rawTitle, message: label + '已处理过，保持静默' }
        }
        return null
      }
      if (!source) {
        return { ok: false, code: 'unsupported-source', message: '无法识别视频来源：只支持 B站、抖音精选和 YouTube 视频链接' }
      }
      if (source === 'douyin' && !refresh && !isDouyinJingxuanUrl(input?.url || '')) {
        return { ok: false, code: 'douyin-not-jingxuan', message: '只处理抖音精选视频：请从精选页复制带 modal_id 的链接；普通 /video/ 视频不处理' }
      }
      // 识别阶段排除 YouTube Shorts；历史重刷和存档重整仍允许维护已有笔记。
      if (source === 'youtube' && isYoutubeShortsUrl(input?.url || '') && !refresh && !archiveOnly) {
        return { ok: false, code: 'youtube-shorts', message: '不处理 YouTube Shorts 短视频：请打开普通视频页面' }
      }
      if (!refresh && !input?.force && isSeen(state, key)) {
        const seen = state.seen[key] || {}
        if (seen.notePath && !input?.force) {
          return { ok: true, skipped: true, code: 'note-exists', notePath: seen.notePath, message: '该视频已经有笔记，不重复生成' }
        }
        if (!userConfirmed && !automatic && (seen.isCourse === false || seen.ignored === true || seen.removed === true)) {
          return { ok: true, skipped: true, code: 'manual-override-required', requiresConfirmation: true, title: seen?.title || rawTitle, message: '这个视频之前被判为非知识或已忽略；确认仍要整理请再操作一次' }
        }
        if (!userConfirmed) {
          return { ok: true, skipped: true, message: '已处理过该视频，保持静默' }
        }
      }
      // 手动粘贴/扫描命中待确认，视为用户明确要整理；自动路径仍需等待用户确认。
      const pendingCandidate = findPendingCandidate(key)
      if (!automatic && !userConfirmed && pendingCandidate) userConfirmed = true
      if (automatic && !refresh && !input?.force && !userConfirmed && pendingCandidate) {
        return { ok: true, skipped: true, code: 'pending-confirmation', message: '该视频在待确认列表中，等待用户选择' }
      }
      if (automatic && !refresh && !input?.force && !userConfirmed && pendingFullKeys.has(key)) {
        return { ok: true, skipped: true, code: 'pending-full-suppressed', message: '待确认已满，暂时不再检测这个视频' }
      }
      if (!refresh && !input?.force && !input?.retryKey && !userConfirmed && shouldSkipFailure(state, key)) {
        return { ok: true, skipped: true, message: '该视频最近失败次数过多，已冷却；可稍后手动重试' }
      }
      if (automatic && !userConfirmed && !refresh && !input?.force &&
          (isAuthorFilterSuppressed(key) || isAuthorFilterSuppressed(activeKey))) {
        return { ok: true, skipped: true, code: 'author-filtered', message: '未在指定作者中' }
      }
      if (!rawTitle && !input?.url && !input?.bvid && !input?.videoId) {
        return { ok: false, message: '缺少视频标题或 URL' }
      }
      emit('detected', { title: rawTitle, url: input?.url || '', bvid: inputBvid || null, videoId: inputVideoId || null, source, force: Boolean(input?.force), automatic: Boolean(input?.automatic) })

      let cookieHeader = null
      if (!archiveOnly && source === 'bilibili') {
        try { cookieHeader = await getBilibiliCookieHeader({ config, url: input?.url || '' }) } catch { cookieHeader = null }
        logger.log('bili cookie=' + (cookieHeader ? 'ok' : 'none'))
      }
      let content = prefetchedContent
      let douyinMetadata = null
      let youtubeMetadata = null
      if (!archiveOnly && config.fetchContent) {
        if (source === 'douyin') {
          emit('fetching', { source, title: rawTitle, message: '解析抖音精选页面，下载音频并转写' })
          douyinMetadata = await fetchDouyinMetadata({
            url: input?.url || (inputVideoId ? 'https://www.douyin.com/video/' + inputVideoId : ''),
            config,
            force: Boolean(input?.force),
            onProgress: (progress) => emit('progress', { source, automatic: Boolean(input?.automatic), ...progress }),
            signal: taskSignal,
          })
          content = douyinMetadata.content
          logger.log('douyin content title=' + JSON.stringify(content?.title || rawTitle) + ' videoId=' + (content?.videoId || 'none') + ' transcript=' + (content?.fetchStats?.transcript || 0) + ' comments=' + (content?.fetchStats?.totalComments || 0))
          emit('content', { source, videoId: content?.videoId || null, title: content?.title || rawTitle, fetchStats: content?.fetchStats || null, chapters: [] })
          if (content?.videoId) {
            const videoKey = seenKey({ videoId: content.videoId, source: 'douyin', title: content.title || rawTitle })
            const duplicate = postFetchDuplicate(videoKey, '该抖音视频')
            if (duplicate) return duplicate
            activeKey = videoKey
          }
        } else if (source === 'youtube') {
          emit('fetching', { source, title: rawTitle, message: '解析 YouTube 视频，获取字幕或本地转写' })
          youtubeMetadata = await fetchYoutubeMetadata({
            url: input?.url || (inputVideoId ? youtubeWatchUrl(inputVideoId) : ''),
            config,
            force: Boolean(input?.force),
            automatic,
            confirmed: userConfirmed,
            onProgress: (progress) => emit('progress', { source, automatic: Boolean(input?.automatic), ...progress }),
            signal: taskSignal,
          })
          content = youtubeMetadata.content
          logger.log('youtube content title=' + JSON.stringify(content?.title || rawTitle) + ' videoId=' + (content?.videoId || 'none') + ' source=' + (content?.transcriptSource || 'none') + ' transcript=' + (content?.fetchStats?.transcript || 0))
          emit('content', { source, videoId: content?.videoId || null, title: content?.title || rawTitle, fetchStats: content?.fetchStats || null, chapters: content?.chapters || [] })
          if (content?.videoId) {
            const videoKey = seenKey({ videoId: content.videoId, source: 'youtube', title: content.title || rawTitle })
            const duplicate = postFetchDuplicate(videoKey, '该 YouTube 视频')
            if (duplicate) return duplicate
            activeKey = videoKey
          }
        } else {
          emit('fetching', { source, title: rawTitle, message: '抓取 B 站视频信息、字幕、弹幕与评论' })
          content = await fetchContent({
            ref: input?.url || input?.bvid || rawTitle,
            title: rawTitle,
            cookieHeader,
            commentLimit: config.commentLimit,
            automatic: Boolean(input?.automatic),
            force: Boolean(input?.force),
            confirmed: userConfirmed,
            signal: taskSignal,
          })
          logger.log('bili content title=' + JSON.stringify(rawTitle) + ' matched=' + Boolean(content?.matched) + ' bvid=' + (content?.bvid || 'none') + ' danmaku=' + (content?.fetchStats?.danmaku || 0) + ' comments=' + (content?.fetchStats?.comments || 0) + ' transcript=' + (content?.fetchStats?.transcript || 0))
          emit('content', { source, bvid: content?.bvid || null, title: content?.title || rawTitle, fetchStats: content?.fetchStats || null, chapters: content?.chapters || [] })
          // 平台 gate 判定 skip 时不抓评论：bilibili.js 已提前返回 metadata-only，
          // 这里不能再补 Cookie 和评论，否则「skip 不抓评论」只是字面承诺。
          if (!cookieHeader && content?.url && content?.knowledgeGate !== METADATA_GATE.SKIP) {
            try {
              cookieHeader = await getBilibiliCookieHeader({ config, url: content.url })
              if (cookieHeader && content?.aid) {
                const moreComments = await fetchComments(content.aid, { limit: config.commentLimit, cookieHeader, signal: taskSignal }).catch(() => [])
                if (moreComments.length > content.comments.length) {
                  content.comments = moreComments
                  content.fetchStats.comments = moreComments.length
                }
              }
            } catch { /* 降级 */ }
          }
          if (content?.bvid) {
            const bvidKey = seenKey({ bvid: content.bvid, title: content.title || rawTitle, page: content.page || inputPage })
            const duplicate = postFetchDuplicate(bvidKey, '该视频（bvid）')
            if (duplicate) return duplicate
            activeKey = bvidKey
          }
        }
      }

      const noteBvid = content?.bvid || inputBvid || ''
      const noteVideoId = content?.videoId || inputVideoId || ''
      const notePage = content?.page || inputPage || 1
      const noteUrl = content?.url || input?.url || ''
      const identity = videoIdentity({ bvid: noteBvid, videoId: noteVideoId, source, page: notePage, url: noteUrl })
      const historyVideos = getHistory()
      if (identity && Object.values(state.removed || {}).some(r => videoIdentity(r) === identity) &&
          !historyVideos.some(r => videoIdentity(r) === identity)) return {ok:true, skipped:true, code:'removed', message:'此视频已移出，可在已移出页面恢复'}
      const contentAuthor = String(content?.owner || content?.author || '').trim()
      if (automatic && !userConfirmed && state.preferences?.mode === 'authors' && contentAuthor) {
        const preferredAuthors = Array.isArray(state.preferences.authors) ? state.preferences.authors : []
        if (!preferredAuthors.includes(contentAuthor)) {
          rememberAuthorFilterSuppression(activeKey)
          rememberAuthorFilterSuppression(key)
          return { ok: true, skipped: true, code: 'author-filtered', message: '未在指定作者中' }
        }
      }
      const targetPath = toPosix(input?.previousNotePath || '')
      const byPath = targetPath && historyVideos.find(video => toPosix(video.notePath || '') === targetPath)
      const pathIdentity = videoIdentity(byPath)
      if (targetPath && (!byPath || (pathIdentity && pathIdentity !== identity))) {
        return { ok: false, code: 'note-identity-mismatch', message: '历史笔记的路径或视频编号已变化，请重新打开笔记再试' }
      }
      const matches = identity ? historyVideos.filter(video => videoIdentity(video) === identity) : []
      const matchingPaths = new Set(matches.map(video => toPosix(video.notePath || '')).filter(Boolean))
      if (!byPath && matchingPaths.size > 1) {
        return { ok: false, code: 'duplicate-video', message: '同一视频已有多篇笔记。请在知识库展开「重复笔记」查看，选择一篇用存档字幕重新整理' }
      }
      let previousRecord = byPath || matches.find(video => video.notePath) || matches[0]
      const trustedPreviousNotePath = toPosix(previousRecord?.notePath || '')
      let original = trustedPreviousNotePath ? await readVaultText({vaultPath,relPath:trustedPreviousNotePath}) : null
      if (original && !original.ok && original.code !== 'not-found') throw new Error(original.error)
      let actualPrevious = original?.ok ? parseNoteMarkdown(original.text) : null
      let lockedContentType = ''
      const prefetchedLock = prefetchedContent?.contentTypeLocked === true ? String(prefetchedContent.contentType || '').trim() : ''
      if (isContentType(prefetchedLock)) lockedContentType = prefetchedLock
      else if (previousRecord?.contentTypeLocked === true && isContentType(previousRecord.contentType)) lockedContentType = normalizeContentType(previousRecord.contentType)
      else if (trustedPreviousNotePath) {
        try {
          const previousNote = await readVaultText({ vaultPath, relPath: trustedPreviousNotePath })
          if (previousNote?.ok) {
            const parsedPrevious = parseNoteMarkdown(previousNote.text)
            const noteLocked = parsedPrevious?.meta?.contentTypeLocked === true ? String(parsedPrevious.meta.contentType || '').trim() : ''
            if (isContentType(noteLocked)) lockedContentType = normalizeContentType(noteLocked)
          }
        } catch { /* 旧笔记读不到时按未锁定处理 */ }
      }
      const matchesVideo = (video) => {
        if (!video) return false
        if (trustedPreviousNotePath) return toPosix(video.notePath || '') === trustedPreviousNotePath
        if (identity) return videoIdentity(video) === identity
        return !videoIdentity(video) && video.title === finalTitle
      }

      const fallbackTitle = rawTitle || inputBvid || inputVideoId || '未命名视频'
      const fetchedTitle = (content?.matched && content.title && !/^https?:\/\//i.test(content.title)) ? content.title : ''
      const title = pickOriginalTitle(rawTitle, fetchedTitle) || (source === 'bilibili' ? cleanBiliTitle(fallbackTitle) : cleanTitle(fallbackTitle))
      displayTitle = title
      const desc = content?.desc || ''
      const tags = content?.tags || []
      const existing = Object.keys(state.subjects)
      const forceKnowledge = Boolean(subjectLocked || input?.forceKnowledge || input?.refresh || archiveOnly || userConfirmed)
      const sourceGate = content?.knowledgeGate || ''
      let metadataGate = metadataNoteGate({
        source,
        categoryId: content?.categoryId,
        category: content?.category,
        categories: content?.categories,
        title,
        desc,
        tags,
      })
      if (sourceGate === METADATA_GATE.SKIP) metadataGate = { decision: METADATA_GATE.SKIP, reason: 'platform-entertainment' }
      if (sourceGate === METADATA_GATE.REVIEW && metadataGate.decision === METADATA_GATE.ALLOW) metadataGate = { decision: METADATA_GATE.REVIEW, reason: 'stale-cache' }
      const skipCurrent = (reason) => {
        if (previousRecord) return {ok:true, skipped:true, code:'kept', notePath:trustedPreviousNotePath, message:'保留旧稿，新的分类判断未改变收录状态'}
        const seenInfo = { at: Date.now(), title, source, bvid: content?.bvid || inputBvid || null, videoId: content?.videoId || inputVideoId || null, page: content?.page || inputPage || 1, cid: content?.cid || null, isCourse: false, reason }
        const skipAliases = new Set([activeKey, key, pendingCandidate?.key, pendingCandidate?.activeKey, pendingCandidate?.observedKey].filter(Boolean))
        for (const alias of skipAliases) markSeen(state, alias, seenInfo)
        for (const alias of skipAliases) clearFailure(state, alias)
        state.lastTitle = title
        state.stats.skipped += 1
        pruneSeen(state)
        for (const alias of skipAliases) removePendingCandidate(alias)
        const stateSaved = save()
        if (!stateSaved) warnings.push('状态保存失败：重启后可能重复判断这条视频')
        emit('skipped', { reason, title, key, activeKey: activeKey || key, bvid: content?.bvid || inputBvid || '', videoId: content?.videoId || inputVideoId || '' })
        return { ok: true, skipped: true, stateSaved, warnings, title, message: '非知识内容，已静默忽略' }
      }
      if (automatic && !input?.force && !forceKnowledge && metadataGate.decision === METADATA_GATE.SKIP) {
        return skipCurrent('platform-entertainment')
      }
      const reviewNeedsTranscript = automatic && !input?.force && !forceKnowledge && metadataGate.decision === METADATA_GATE.REVIEW
      // 重整理时优先使用传入的存档字幕。
      let transcript = input?.transcript || content?.transcript || ''
      let timedTranscript = input?.timedTranscript || content?.timedTranscript || ''
      let transcriptSource = input?.transcriptSource || content?.transcriptSource || (transcript ? 'up-subtitle' : '')
      let transcriptDetail = ''
      let transcriptAttempts = []
      let transcriptLoaded = false
      const loadTranscript = async (mode = 'allow') => {
        if (transcriptLoaded) return
        transcriptLoaded = true
        throwIfAborted()
        if (archiveOnly || transcript || !config.fetchTranscript) return
        if (content?.bvid) {
          try {
            const tr = await fetchTranscript({
              bvid: content.bvid,
              cid: content.cid,
              page: content.page || inputPage,
              url: content.url || input?.url,
              title: content.title || title,
              author: content.owner || '',
              duration: Number(content.duration) || 0,
              config,
              cookieHeader,
              force: Boolean(input?.force),
              allowWhisper: !reviewNeedsTranscript,
              aid: content.aid || null,
              subtitleEntries: content.subtitleEntries || [],
              signal: taskSignal,
              onProgress: (progress) => emit('progress', {
                source,
                automatic: Boolean(input?.automatic),
                title: content?.title || title,
                author: content?.owner || content?.author || '',
                ...progress,
              }),
            })
            transcriptDetail = tr?.detail || ''
            transcriptAttempts = Array.isArray(tr?.attempts) ? tr.attempts : []
            if (tr?.text) {
              transcript = tr.text
              timedTranscript = tr.timed || ''
              transcriptSource = tr.source || 'ai-subtitle'
            }
            logger.log('transcript source=' + (transcriptSource || 'none') + ' detail=' + transcriptDetail + ' length=' + transcript.length + (transcriptAttempts.length ? ' attempts=' + transcriptAttempts.join(' | ') : ''))
          } catch (error) {
            if (isCancelledError(error) || taskSignal?.aborted) throw error
            transcriptDetail = '调用异常：' + (error?.message || error)
            logger.log('transcript.error msg=' + (error?.message || error))
          }
        } else if (source === 'youtube' && youtubeMetadata) {
          try {
            const tr = await fetchYoutubeTranscript(youtubeMetadata, {
              config, mode, signal: taskSignal,
              onProgress: (progress) => emit('progress', { source, automatic: Boolean(input?.automatic), ...progress }),
            })
            content = tr.content || content
            const text = tr.content?.transcript || ''
            if (text) {
              transcript = text
              timedTranscript = tr.content?.timedTranscript || ''
              transcriptSource = tr.content?.transcriptSource || 'ai-subtitle'
            }
            if (tr.transcriptionFailed) warnings.push('音频转写失败，仅保留元数据')
            logger.log('youtube transcript mode=' + mode + ' source=' + (transcriptSource || 'none') + ' length=' + transcript.length)
          } catch (error) {
            if (isCancelledError(error) || taskSignal?.aborted) throw error
            transcriptDetail = '调用异常：' + (error?.message || error)
            logger.log('transcript.error msg=' + (error?.message || error))
          }
        } else if (source === 'douyin' && douyinMetadata) {
          try {
            const tr = await fetchDouyinTranscript(douyinMetadata, {
              config, mode, signal: taskSignal,
              onProgress: (progress) => emit('progress', { source, automatic: Boolean(input?.automatic), ...progress }),
            })
            content = tr.content || content
            const text = tr.content?.transcript || ''
            if (text) {
              transcript = text
              timedTranscript = tr.content?.timedTranscript || ''
              transcriptSource = tr.content?.transcriptSource || 'whisper'
            }
            if (tr.transcriptionFailed) warnings.push('音频转写失败，仅保留元数据')
            logger.log('douyin transcript mode=' + mode + ' source=' + (transcriptSource || 'none') + ' length=' + transcript.length)
          } catch (error) {
            if (isCancelledError(error) || taskSignal?.aborted) throw error
            transcriptDetail = '调用异常：' + (error?.message || error)
            logger.log('transcript.error msg=' + (error?.message || error))
          }
        }
      }
      if (reviewNeedsTranscript) await loadTranscript('review')
      // 只有明确锁定学科/重刷/存档整理时才跳过模型分类。
      // 用户点「仍要整理」或「整理成笔记」只表示允许越过 gate，学科仍应由模型判断，避免整批落进「未分类」。
      const lockedClassification = subjectLocked || refresh || archiveOnly
      const cls = lockedClassification
        ? { isCourse: true, subject: input?.subject || previousRecord?.subject || pendingCandidate?.subject || '未分类', title: input?.title || rawTitle, keywords: input?.keywords || pendingCandidate?.keywords || [] }
        : await classify(ctx, config, { title, desc, tags, categories: content?.categories || (content?.category ? [content.category] : []), transcriptSample: reviewNeedsTranscript && transcript ? transcript.slice(0, 1500) : '', existingSubjects: existing, signal: taskSignal, onStats: reportStats })
      logger.log('classify title=' + JSON.stringify(title) + ' locked=' + subjectLocked + ' gate=' + metadataGate.decision + ' result=' + JSON.stringify(cls))
      if (!cls) {
        throw new Error('视频分类失败（LLM 返回无法解析或调用失败），稍后重试')
      }
      const subject = previousRecord?.subject || (subjectLocked && input?.subject) || resolveSubjectName(cls.subject || pendingCandidate?.subject, existing, { maxSubjects: config.maxSubjects, aliases:state.subjectAliases })
      const manualKnowledge = !automatic && cls.isCourse !== false
      let decision = forceKnowledge || manualKnowledge
        ? { decision: NOTE_GATE.AUTO, reason: 'explicit' }
        : classifyNoteDecision({ isCourse: cls.isCourse, confidence: cls.confidence, metadataGate: metadataGate.decision })
      if (reviewNeedsTranscript && decision.decision === NOTE_GATE.AUTO && !transcript) {
        decision = { decision: NOTE_GATE.PENDING, reason: PENDING_REASONS.NO_TRANSCRIPT }
      }
      emit('classified', {
        isCourse: decision.decision === NOTE_GATE.AUTO,
        decision: decision.decision,
        automatic: Boolean(input?.automatic),
        subject,
        title,
        source,
        url: content?.url || input?.url || '',
        author: content?.owner || content?.author || '',
        bvid: content?.bvid || inputBvid || '',
        videoId: content?.videoId || inputVideoId || '',
        keywords: cls.keywords || [],
      })
      if (decision.decision === NOTE_GATE.SKIP) {
        return skipCurrent(decision.reason || 'non-course')
      }
      if (decision.decision === NOTE_GATE.PENDING) {
        const candidate = {
          key: activeKey || key,
          activeKey: activeKey || key,
          observedKey: key,
          title: cls.title || title,
          url: content?.url || input?.url || '',
          source,
          bvid: content?.bvid || inputBvid || null,
          videoId: content?.videoId || inputVideoId || null,
          page: content?.page || inputPage || 1,
          author: content?.owner || content?.author || '',
          duration: Number(content?.duration) || 0,
          subject,
          keywords: Array.isArray(cls.keywords) ? cls.keywords.slice(0, 10) : [],
          confidence: Number.isFinite(Number(cls.confidence)) ? Number(cls.confidence) : null,
          reason: decision.reason || PENDING_REASONS.UNCERTAIN,
          metadataGate: metadataGate.decision,
          gateReason: metadataGate.reason || '',
          createdAt: Date.now(),
        }
        const added = addPendingCandidate(candidate)
        state.lastTitle = title
        if (!added.ok) {
          emit('pending-full', { title, count: pendingCandidateCount() })
          logger.log('pending.full title=' + JSON.stringify(title))
          return { ok: false, code: 'pending-full', warnings, message: '待确认已满 200 条，请先处理已有候选' }
        }
        const stateSaved = save()
        if (!stateSaved) warnings.push('状态保存失败：待确认候选可能未持久化')
        emit('pending', { candidate, count: pendingCandidateCount() })
        return { ok: true, pending: true, candidate, stateSaved, warnings, message: '已放入待确认' }
      }
      if (!reviewNeedsTranscript) await loadTranscript('allow')

      if(input.repairPart && previousRecord) {
        if (!transcript || (input.repairPart==='timeline' && !timedTranscript)) throw new Error('未取得需要的字幕，未修改原材料')
        const archive=renderTranscriptNote({...previousRecord,transcript,timedTranscript,transcriptOrigin:transcriptSource})
        if (previousRecord.transcriptPath) {
          const old=await readVaultText({vaultPath,relPath:previousRecord.transcriptPath})
          if(old.ok && transcriptNoteOwner(old.text)!==trustedPreviousNotePath) throw new Error('字幕归属不明')
          if(old.ok && parseTranscriptNote(old.text).text) {
            if(input.repairPart!=='timeline' || parseTranscriptNote(old.text).timed) throw new Error('已有字幕，已保留原件')
            const next=old.text.replace(/^## 纯文本/m,()=> '## 带时间戳字幕\n\n'+timedTranscript+'\n\n## 纯文本')
            if(next===old.text) throw new Error('字幕格式不支持补时间轴')
            await writeVaultText({vaultPath,relPath:previousRecord.transcriptPath,content:next,expectedText:old.text})
            return {ok:true}
          }
        }
        const out=await writeTranscriptNote({vaultPath,noteRoot:config.noteRoot,noteName:basename(trustedPreviousNotePath,'.md'),content:archive})
        const record=state.subjects[previousRecord.subject].videos.find(v=>v.notePath===trustedPreviousNotePath)
        record.transcriptPath=out.relPath
        persistState()
        return {ok:true,message:'已补齐字幕，可按需重整正文'}
      }
      const keywords = cls.keywords?.length ? cls.keywords.map(String).filter(Boolean).slice(0,10) : previousRecord?.keywords || []
      if (previousRecord?.transcriptPath && (!transcript || !timedTranscript)) {
        const stored = await readVaultText({vaultPath,relPath:previousRecord.transcriptPath})
        if (stored.ok && transcriptNoteOwner(stored.text) === trustedPreviousNotePath) {
          const archive = parseTranscriptNote(stored.text)
          if (!transcript || (archive.timed && !timedTranscript)) {
            transcript = archive.text
            timedTranscript = archive.timed
            transcriptSource = 'archive'
            warnings.push('本次材料不全，已使用原字幕存档')
          }
        }
      }

      // 重整理时内容来源标为 archive，但评分与来源说明仍使用原始字幕来源。
      const noteTranscriptOrigin = String(input?.transcriptOrigin || (transcriptSource === 'archive' && (actualPrevious?.meta?.transcriptOrigin || actualPrevious?.meta?.contentSource)) || transcriptSource || '').trim()
      // 存档字幕保留自动识别的原文；校对只作用于进入总结的副本。
      const originalTranscript = transcript
      const originalTimedTranscript = timedTranscript
      let proofreadStats = null
      let proofreadCorrections = null
      if (transcript && config.transcriptProofread !== false && shouldProofread(noteTranscriptOrigin)) {
        try {
          const proofread = await proofreadTranscript(ctx, config, {
            title: content?.title || title,
            transcript,
            timedTranscript,
            source: noteTranscriptOrigin,
            cacheDir: config.stateDir,
            signal: taskSignal,
          })
          transcript = proofread.transcript
          timedTranscript = proofread.timedTranscript
          proofreadCorrections = proofread.corrections || null
          proofreadStats = proofread.stats
          if (proofread.stats.applied > 0) {
            logger.log('proofread.applied=' + proofread.stats.applied + ' cached=' + proofread.stats.cached + ' corrections=' + proofread.stats.corrections)
          }
          if (proofread.stats.errors.length > 0) {
            logger.log('proofread.errors=' + proofread.stats.errors.join(' | '))
          }
        } catch (error) {
          if (isCancelledError(error) || taskSignal?.aborted) throw error
          proofreadStats = { errors: ['校对未完成'] }
          logger.log('proofread.failed')
        }
      }
      if (content) {
        content.transcript = transcript
        content.transcriptSource = transcriptSource
        content.timedTranscript = timedTranscript
        if (content.fetchStats) content.fetchStats.transcript = transcript.length
      }
      emit('transcript', { source: transcriptSource || 'none', length: transcript.length, detail: transcriptDetail })
      const contentForSummary = content
        ? { ...content, transcript, transcriptSource, timedTranscript }
        : (transcript ? { transcript, transcriptSource } : null)
      const originalTitle = pickOriginalTitle(title, cls.title)
      const finalTitle = cleanDisplayTitle(originalTitle)
      displayTitle = finalTitle
      emit('summarizing', { title: finalTitle, subject, transcriptLength: transcript.length })
      let summary = await summarize(ctx, config, {
        title: finalTitle, subject, keywords, content: contentForSummary, transcript, transcriptSource,
        // 历史主题词表：让同一主题在不同视频里沿用同一种写法，避免标签漂移
        vocabulary: buildTagVocabulary(state),
        lockedContentType,
        signal: taskSignal,
        onStats: reportStats,
      })
      const contentQuality = transcript ? 'full' : 'metadata-only'
      let groundingDropped = null
      if (contentQuality === 'full') {
        const grounded = groundSummary(summary, {
          title: finalTitle,
          desc: content?.desc || '',
          transcript: originalTranscript,
          timedTranscript: originalTimedTranscript,
          proofreadCorrections,
        })
        summary = grounded.summary
        groundingDropped = grounded.dropped
        const droppedCount = countDropped(groundingDropped)
        if (droppedCount > 0) {
          logger.log('grounding.dropped=' + droppedCount + ' ' + JSON.stringify(groundingDropped))
        }
      }
      const summaryFailure = summary.failure === 'digest' ? '分段总结未完成，重试会复用已保存的片段' : '模型连续失败'
      if (summary.fallback) warnings.push(summaryFailure)
      if (summary.usedFallbackModel) warnings.push('正文已由备用模型完成')
      if (groundingDropped?.claims?.length) warnings.push('部分数字无法核对，已移出相关结论或题目')
      if (!transcript) warnings.push('材料不足，未生成知识卡片')
      // 元数据版没有字幕支撑，概念与数字容易被模型编出来，不写进笔记与状态
      const noteConcepts = contentQuality === 'full' ? summary.concepts : []
      const noteNumbers = contentQuality === 'full' ? summary.numbers : []
      const noteContentType = summary.contentType || 'other'
      const noteTemplate = contentQuality === 'full' ? summary.template : {}
      const noteQuotes = contentQuality === 'full' ? summary.quotes : []
      const noteTerms = contentQuality === 'full' ? summary.terms : []
      const noteResources = contentQuality === 'full' ? summary.resources : []
      const { score: noteQuality, reasons: qualityReasons } = assessNoteQuality({
        summary, contentQuality, proofread: proofreadStats, dropped: groundingDropped,
      })
      if (!summary.fallback) emit('summarized', { title: finalTitle, subject, source, summary: summary.summary, keyPoints: summary.keyPoints, discussion: summary.discussion, contentQuality })
      const processedAt = Date.now()
      let noteChapters = content?.chapters?.length ? content.chapters : previousRecord?.chapters || []
      if (noteChapters.length === 0 && content?.timedTranscript) {
        const segments = await segmentTranscript(ctx, config, {
          title: finalTitle,
          timedTranscript: content.timedTranscript,
          duration: Number(content?.duration) || 0,
          signal: taskSignal,
          onStats: reportStats,
        })
        if (segments.length > 0) noteChapters = segments
      }
      // F01/F03：准备阶段到此为止。不持 storage.run 锁；等提交器真正拿到短锁后再继续写盘。
      if (control?.checkpoint) {
        const storageContext = state[Symbol.for('seen.storageContext')] || {}
        const digestOf = (value) => createHash('sha256').update(String(value ?? '')).digest('hex')
        await control.checkpoint({
          jobId: control.taskId || '',
          identity,
          intent: archiveOnly ? 'archive-resummarize' : refresh ? 'refresh' : 'capture',
          base: {
            libraryId: storageContext.libraryId ?? state.libraryId ?? null,
            generation: storageContext.generation ?? null,
            noteId: previousRecord?.noteId || trustedPreviousNotePath || null,
            notePath: trustedPreviousNotePath,
            sourceHash: digestOf(original?.ok ? original.text : ''),
            transcriptHash: digestOf(originalTranscript),
            preferenceRevision: digestOf(JSON.stringify(state.preferences || {})),
          },
          candidate: {
            summary: summary.summary || '', concepts: noteConcepts, reviewCards: summary.reviewCards || [],
            transcript: originalTranscript, grounding: groundingDropped,
          },
        })
      }
      // 提交前在短锁内重读原文、身份、手写区、评分与类型锁。手写区/评分可能刚被局部编辑写入，
      // 必须用最新原文作为 expectedText 和版本快照，不能拿准备期的旧副本覆盖。
      if (control && trustedPreviousNotePath) {
        const fresh = await readVaultText({ vaultPath, relPath: trustedPreviousNotePath })
        if (!fresh?.ok) {
          return { ok: false, outcome: 'recovery-required', code: 'note-changed', notePath: trustedPreviousNotePath, warnings: ['原笔记已移动或被改动，已停止覆盖'], message: '原笔记已移动或被改动，已停止覆盖' }
        }
        if (original?.ok && managedText(fresh.text) !== managedText(original.text)) {
          return { ok: false, outcome: 'recovery-required', code: 'note-changed', notePath: trustedPreviousNotePath, warnings: ['笔记正文在整理期间已改变，已停止覆盖'], message: '笔记正文在整理期间已改变，已停止覆盖' }
        }
        original = fresh
        actualPrevious = parseNoteMarkdown(fresh.text)
        const currentRecord = getHistory().find((video) => toPosix(video.notePath || '') === trustedPreviousNotePath)
        if (!currentRecord || (videoIdentity(currentRecord) && videoIdentity(currentRecord) !== identity)) {
          return { ok: false, outcome: 'recovery-required', code: 'note-identity-mismatch', notePath: trustedPreviousNotePath, warnings: ['视频身份在整理期间发生变化，已停止覆盖'], message: '视频身份在整理期间发生变化，已停止覆盖' }
        }
        previousRecord = currentRecord
        const latestLock = actualPrevious?.meta?.contentTypeLocked === true ? String(actualPrevious.meta.contentType || '').trim() : ''
        if (isContentType(latestLock)) lockedContentType = normalizeContentType(latestLock)
      }
      const relatedNotes = findRelatedVideos(
        { title: finalTitle, source, bvid: noteBvid, page: notePage, videoId: noteVideoId, url: noteUrl, concepts: noteConcepts, keywords },
        historyVideos.filter(video => !matchesVideo(video)),
        { limit: 5 },
      )
      // 重刷时保留原有复习进度，新笔记从今天开始排期。
      const previousCreatedAt = Number(previousRecord?.createdAt)
      const createdAt = Number.isFinite(previousCreatedAt) && previousCreatedAt > 0 ? previousCreatedAt : processedAt
      const noteReview = previousRecord?.review && previousRecord.review.due ? previousRecord.review : initialReview(createdAt)
      // 完整四层标签供状态、索引和面板使用；笔记只显示学科 + 主题。
      const allTags = mergeTags({
        subject,
        themes: summary.tags?.themes,
        concepts: noteConcepts,
      })
      const noteTags = mergeNoteTags({
        subject,
        themes: summary.tags?.themes,
        extras: actualPrevious?.tags?.filter(t => !['flashcards','review'].includes(t) && !previousRecord?.tags?.includes(t)),
      })

      const note = renderVideoNoteV5({
        title: finalTitle,
        originalTitle,
        displayTitle: finalTitle,
        subject,
        source,
        platform: source,
        bvid: content?.bvid || inputBvid || '',
        videoId: content?.videoId || inputVideoId || '',
        url: content?.url || input?.url || '',
        author: content?.owner || content?.author || '',
        createdAt,
        updatedAt: processedAt,
        summary: summary.summary,
        question: summary.question,
        answer: summary.answer,
        reviewCards: summary.reviewCards,
        keyPoints: summary.keyPoints,
        concepts: noteConcepts,
        numbers: noteNumbers,
        discussion: summary.discussion,
        duration: Number(content?.duration) || 0,
        publishedAt: content?.publishedAt || '',
        contentType: noteContentType,
        typeConfidence: summary.typeConfidence,
        typeReason: summary.typeReason,
        contentTypeLocked: Boolean(lockedContentType),
        genre: content?.genre || '',
        template: noteTemplate,
        quotes: noteQuotes,
        terms: noteTerms,
        resources: noteResources,
        quality: noteQuality,
        qualityReasons,
        proofreadIncomplete: Boolean(proofreadStats?.errors?.length),
        review: noteReview,
        transcriptLength: transcript.length,
        relatedNotes,
        fetchStats: content?.fetchStats || null,
        tags: noteTags,
        includeConceptTags: false,
        chapters: noteChapters,
        transcriptOrigin: noteTranscriptOrigin,
        contentSource: transcriptSource || 'metadata',
        contentQuality,
        noteRoot: config.noteRoot,
        layout: config.noteLayout,
      })

      // 结果生命周期：只有 complete 进入正常学习池；incomplete 与 failed（材料已保存）都保留重试入口。
      const status = summary.fallback ? 'failed' : !transcript ? 'incomplete' : 'complete'
      if (original?.ok) {
        const loss = summary.fallback ? summaryFailure
          : groundingDropped?.claims?.includes('summary') ? '摘要中的数字缺少依据' : contentLoss(original.text, note, previousRecord)
        if (loss) {
          const message = '保留旧稿 · ' + loss
          const diff = { before:readCards(original.text,previousRecord).length, after:readCards(note,previousRecord).length,
            previous:previousRecord.summary, proposal:summary.fallback?'':summary.summary.slice(0,300) }
          ;(state.kept ||= {})[trustedPreviousNotePath] = {message,diff,at:Date.now()}
          const stateSaved = save()
          emit('error',{title:finalTitle,message})
          return {ok:false, code:'kept', status:'kept', message, warnings:[message],diff,stateSaved}
        }
        await versions.snapshot(previousRecord,original.text,archiveOnly?'存档重整':'更新笔记')
      }
      // 写笔记前先把恢复意图落盘：崩溃后启动时可凭 bvid/videoId 身份找回这篇笔记，避免重复生成。
      const pendingKey = activeKey || key
      const pendingSnapshot = {
        key,
        activeKey,
        title: finalTitle,
        subject,
        source,
        bvid: noteBvid,
        videoId: noteVideoId,
        page: notePage,
        url: content?.url || input?.url || '',
        author: content?.owner || content?.author || '',
        notePath: trustedPreviousNotePath,
        transcriptPath: previousRecord?.transcriptPath || '',
        createdAt,
        at: Date.now(),
      }
      state.pendingVideos[pendingKey] = pendingSnapshot
      if (!save({ checkpoint: false })) {
        delete state.pendingVideos[pendingKey]
        return { ok: false, stateSaved: false, warnings: ['状态保存失败：未写入笔记，避免重启后出现无记录的孤儿笔记'], message: '状态保存失败，已停止写入这篇笔记' }
      }

      const writeResult = await writeVideoNote({
        vaultPath,
        noteRoot: config.noteRoot,
        layout: config.noteLayout,
        subject,
        title: finalTitle,
        bvid: noteBvid,
        page: notePage,
        videoId: noteVideoId,
        source,
        previousNotePath: trustedPreviousNotePath,
        expectedText: original?.ok ? original.text : undefined,
        preservePreviousPath: Boolean(trustedPreviousNotePath),
        content: note,
        force: refresh || Boolean(input?.force),
        backupDir: config.stateDir ? join(config.stateDir, '..', 'backups') : '',
      })
      noteWritten = true

      // 字幕原文单独存档，记录实际路径以区分不同学科的同名笔记。
      let transcriptPath = (archiveOnly && input.verifiedArchivePath) || previousRecord?.transcriptPath || ''
      if (transcript && !(transcriptSource === 'archive' && transcriptPath)) {
        try {
          const noteName = basename(writeResult.relPath, '.md')
          const archive = renderTranscriptNote({
            title: finalTitle,
            subject,
            source,
            url: content?.url || input?.url || '',
            bvid: content?.bvid || inputBvid || '',
            videoId: content?.videoId || inputVideoId || '',
            author: content?.owner || content?.author || '',
            createdAt,
            transcript: originalTranscript,
            transcriptOrigin: noteTranscriptOrigin,
            timedTranscript: originalTimedTranscript,
            notePath: writeResult.relPath,
          })
          const saved = await writeTranscriptNote({ vaultPath, noteRoot: config.noteRoot, noteName, content: archive })
          transcriptPath = saved.relPath
        } catch (error) {
          const msg = '字幕存档失败：' + String(error?.message || error)
          warnings.push(msg)
          logger.log('transcript.archive.error msg=' + msg)
        }
      }

      if (state.pendingVideos[pendingKey]) {
        state.pendingVideos[pendingKey].notePath = writeResult.relPath
        state.pendingVideos[pendingKey].transcriptPath = transcriptPath
        if (!save({ checkpoint: false })) warnings.push('状态保存失败：重启后可能重复处理这条视频')
      }

      const isNewSubject = !state.subjects[subject]
      if (isNewSubject) state.subjects[subject] = { createdAt, updatedAt: createdAt, videos: [] }
      if (!Array.isArray(state.subjects[subject].videos)) state.subjects[subject].videos = []
      const videoRecord = {
        title: finalTitle,
        originalTitle,
        displayTitle: finalTitle,
        source,
        bvid: content?.bvid || inputBvid || '',
        videoId: content?.videoId || inputVideoId || '',
        page: notePage,
        cid: content?.cid || null,
        publishedAt: content?.publishedAt || '',
        url: content?.url || input?.url || '',
        author: content?.owner || content?.author || '',
        notePath: writeResult.relPath,
        transcriptPath,
        keywords,
        summary: summary.summary.slice(0, 120),
        question: summary.question || '',
        answer: summary.answer || '',
        concepts: noteConcepts.map((item) => item.name),
        conceptDetails: noteConcepts.map((item) => ({ name: item.name, brief: item.brief || '', aliases: Array.isArray(item.aliases) ? item.aliases : [] })),
        terms: noteTerms,
        template: noteTemplate,
        status, chapters:noteChapters,
        tags: allTags,
        noteTags,
        contentType: noteContentType,
        contentTypeLocked: Boolean(lockedContentType),
        contentTypeSource: summary.contentTypeSource || 'model',
        typeConfidence: summary.typeConfidence ?? null,
        typeReason: summary.typeReason || '',
        category: content?.category || '',
        quality: noteQuality,
        qualityReasons,
        review: noteReview,
        createdAt,
        proofread: proofreadStats,
        ...(groundingDropped && countDropped(groundingDropped) > 0 ? { grounding: { dropped: groundingDropped } } : {}),
      }
      if (state.kept) delete state.kept[writeResult.relPath]
      const videos = state.subjects[subject].videos
      const existed = videos.findIndex(matchesVideo)
      if (existed >= 0) videos[existed] = { ...videos[existed], ...videoRecord }
      else videos.push(videoRecord)
      state.subjects[subject].updatedAt = processedAt

        const successSeen = {
          at: Date.now(),
          title: finalTitle,
          source,
          bvid: content?.bvid || inputBvid || null,
          videoId: content?.videoId || inputVideoId || null,
          page: content?.page || inputPage || 1,
          cid: content?.cid || null,
          subject,
          notePath: writeResult.relPath,
          isCourse: true,
        }
        const successAliases = new Set([activeKey, key, pendingCandidate?.key, pendingCandidate?.activeKey, pendingCandidate?.observedKey].filter(Boolean))
        for (const alias of successAliases) markSeen(state, alias, successSeen)
        state.lastTitle = finalTitle
        state.lastRunAt = Date.now()
        // fallback 是 failed（只是材料已保存）：不冒充成功，不计 processed。
        if (summary.fallback) state.stats.failed += 1
        else state.stats.processed += 1
        // 词表只累计主题词，供下一篇提示词复用；学科名不是主题。
        rememberTags(state, Array.isArray(summary.tags?.themes) ? summary.tags.themes : [])
        if (!summary.fallback) for (const alias of successAliases) clearFailure(state, alias)
        pruneSeen(state)
        delete state.pendingVideos[pendingKey]
        for (const alias of successAliases) removePendingCandidate(alias)
        const stateSaved = save()
        if (!stateSaved) warnings.push('状态保存失败：重启后可能重复处理这条视频')
        changedSubjects.add(subject)

      const afterCommit = async () => {
        if (config.openInObsidian) {
          const opened = await openInObsidian({ vaultPath, notePath: writeResult.relPath })
          if (!opened.ok) logger.log('obsidian.open.error msg=' + (opened.error || 'unknown'))
        }

        if (config.enableMnemon && status === 'complete') {
          const m = await rememberVideo({
            config,
            title: finalTitle,
            subject,
            summary: summary.summary,
            keyPoints: summary.keyPoints,
            notePath: writeResult.relPath,
            bvid: content?.bvid || inputBvid || '',
            videoId: content?.videoId || inputVideoId || '',
            url: content?.url || input?.url || '',
            keywords,
            tags: allTags,
            platformLabel: sourceLabel(source),
          })
          state.stats.lastMnemon = { ok: Boolean(m?.ok), at: Date.now(), error: m?.error || '' }
          if (!m?.ok) logger.log('mnemon.error title=' + JSON.stringify(finalTitle) + ' msg=' + (m?.error || 'unknown'))
          try { save() } catch { /* 统计性字段写入失败不影响已提交的结果 */ }
        }


        logger.log('note.saved subject=' + JSON.stringify(subject) + ' title=' + JSON.stringify(finalTitle) + ' path=' + writeResult.relPath + ' skipped=' + writeResult.skipped)
        if (summary.fallback) emit('error', { title: finalTitle, source, notePath:writeResult.relPath, message: summaryFailure + '，原始材料已保存，可在「材料补全」重试' })
        else emit('saved', {
          title: finalTitle, status,
          subject,
          source,
          platform: source,
          notePath: writeResult.relPath,
          transcriptPath,
          bvid: content?.bvid || inputBvid || '',
          videoId: content?.videoId || inputVideoId || '',
          author: content?.owner || content?.author || '',
          url: content?.url || input?.url || '',
          summary: summary.summary,
          keyPoints: summary.keyPoints,
          discussion: summary.discussion,
          contentSource: transcriptSource || 'metadata',
          contentQuality,
          contentType: noteContentType,
          contentTypeDisplay: contentTypeDisplayLabel(noteContentType),
          contentTypeLocked: Boolean(lockedContentType),
          fetchStats: content?.fetchStats || null,
          chapters: noteChapters,
          warnings: warnings.slice(),
          stateSaved,
        })
        console.log('[seen-core] ' + (isNewSubject ? '新学科' : '更新学科') + '「' + subject + '」 ← ' + finalTitle)
        return stateSaved
      }
      const finalResult = {
        ok: !summary.fallback, status,
        message: (summary.fallback ? summaryFailure + '，已保留基础材料' : !transcript ? '材料不足，已生成基础资料' : '已生成') + '「' + subject + '」笔记：' + writeResult.relPath + (warnings.length ? '（' + warnings.length + ' 项警告）' : ''),
        subject,
        notePath: writeResult.relPath,
        warnings: warnings.slice(),
        stateSaved,
        transcriptPath,
      }
      Object.defineProperty(finalResult, 'afterCommit', { value: afterCommit, enumerable: false })
      return finalResult
    } catch (error) {
      const msg = String(error?.message || error)
      if (isCancelledError(error) || taskSignal?.aborted) {
        return { ok: false, code: 'cancelled', outcome: 'cancelled', message: '整理任务已取消', warnings }
      }
      if (error && error.vaultBlocked) {
        logger.log('vault.blocked code=' + (error.code || '') + ' msg=' + msg)
        emit('vault-blocked', { code: error.code || 'timeout', detail: error.detail || msg, hint: VAULT_HINT, title: displayTitle || rawTitle, source })
        return { ok: false, message: '笔记没有写入：' + VAULT_HINT }
      }
      let errorStateSaved = true
      if (activeKey || key) {
        const failureKeys = new Set([activeKey, key].filter(Boolean))
        for (const failureKey of failureKeys) {
          if (!noteWritten && state.pendingVideos[failureKey]) delete state.pendingVideos[failureKey]
          recordFailure(state, failureKey, msg, {
            title: rawTitle,
            url: input?.url || '',
            source,
            bvid: inputBvid || null,
            videoId: inputVideoId || null,
          })
        }
        state.stats.failed += 1
        if (!save()) {
          errorStateSaved = false
          warnings.push('状态保存失败：重启后失败记录可能丢失，也可能重复处理这条视频')
        }
      }
      logger.log('process.error key=' + JSON.stringify(key) + ' msg=' + msg)
      emit('error', { message: msg, title: displayTitle || rawTitle, source })
      console.error('[seen-core] 处理失败（不影响后续轮询）：', error)
      return { ok: false, code: error?.code === 'note-identity-mismatch' ? error.code : undefined, message: '处理失败：' + msg, stateSaved: errorStateSaved, warnings }
    }
  }

  // W2.6/F01/F03：准备阶段不持 storage.run 锁，只有短小的提交闭包进入统一串行提交器。
  const taskStatsEvents = []
  function inferOutcome(result) {
    if (result && typeof result === 'object' && result.outcome) return result.outcome
    if (result?.code === 'kept' || result?.skipped || result?.pending) return 'unchanged'
    if (result?.notePath && result?.status) return result.stateSaved === false ? 'partial' : 'committed'
    if (result?.ok === true) return result.notePath ? 'committed' : 'unchanged'
    if (result?.code === 'cancelled') return 'cancelled'
    return 'failed'
  }
  function decorateCaptureResult(result, taskCtx, forcedOutcome = '') {
    const r = result && typeof result === 'object' ? result : { ok: false, message: String(result ?? '') }
    if (!Array.isArray(r.warnings)) r.warnings = r.warnings ? [String(r.warnings)] : []
    if (!Object.prototype.hasOwnProperty.call(r, 'notePath')) r.notePath = null
    if (!Object.prototype.hasOwnProperty.call(r, 'operationId')) r.operationId = taskCtx.taskId
    if (!Object.prototype.hasOwnProperty.call(r, 'outcome')) r.outcome = forcedOutcome || inferOutcome(r)
    else if (forcedOutcome) r.outcome = forcedOutcome
    if (!Object.prototype.hasOwnProperty.call(r, 'persisted')) r.persisted = ['committed', 'partial', 'recovery-required'].includes(r.outcome)
    return r
  }
  async function executeCaptureTask(item, taskCtx) {
    let startedQueueEvent = false
    try {
      if (item.automatic && state.preferences?.mode === 'manual') {
        return decorateCaptureResult({ ok: true, skipped: true, message: '当前仅手动收录' }, taskCtx)
      }
      emit('queue', { size: processQueue.size(), waiting: Math.max(0, processQueue.size() - 1) })
      startedQueueEvent = true
      let markReady = null
      const ready = new Promise((resolve) => { markReady = resolve })
      let releaseCommit = null
      let rejectCommit = null
      let gateSettled = false
      const commitGate = new Promise((resolve, reject) => { releaseCommit = resolve; rejectCommit = reject })
      const control = {
        taskId: taskCtx.taskId,
        signal: taskCtx.signal,
        recordStats: (record) => {
          try { taskCtx.recordStats(record) } catch { /* 统计写入失败不影响主流程 */ }
          const event = { ...record, taskId: taskCtx.taskId, at: Date.now() }
          taskStatsEvents.push(event)
          if (taskStatsEvents.length > 200) taskStatsEvents.shift()
          try { emit('stats', event) } catch { /* SSE 监听失败不影响主流程 */ }
        },
        isCancelled: () => taskCtx.signal.aborted,
        checkpoint: async (prepared) => {
          control.prepared = prepared
          taskCtx.setState('ready-to-commit')
          markReady(prepared)
          await commitGate
        },
      }
      const work = processTitle(item, control)
      // processTitle 可能在到检查点前就早退（skip/待确认/失败）。准备完成后应立即让出，
      // 不能把整个慢过程塞在 storage.run 的锁里。
      const first = await Promise.race([
        work.then((value) => ({ kind: 'settled', value })),
        ready.then((value) => ({ kind: 'ready', value })),
      ])
      if (first.kind === 'settled') {
        const result = decorateCaptureResult(first.value, taskCtx)
        if (result.outcome === 'committed' && typeof first.value?.afterCommit === 'function') await first.value.afterCommit()
        if (openBatches === 0 && processQueue.size() === 1) {
          const warning = await updateChangedPages()
          if (warning) result.warnings = [...(result.warnings || []), warning]
        }
        return result
      }
      let commitStarted = false
      let result
      try {
        const prepared = first.value || control.prepared || {}
        const captureArgs = {
          operationId: taskCtx.taskId,
          videoIdentity: prepared.identity || '',
          targetNotePath: prepared.base?.notePath || '',
          intent: prepared.intent || 'capture',
        }
        result = await storage.run('capture', captureArgs, async () => {
          if (taskCtx.signal.aborted) throw toCancelledError(taskCtx.signal.reason)
          commitStarted = true
          taskCtx.setState('committing')
          gateSettled = true
          releaseCommit()
          return await work
        })
      } catch (error) {
        if (taskCtx.signal.aborted || isCancelledError(error)) {
          if (!gateSettled) { gateSettled = true; rejectCommit(toCancelledError(error)) }
          await work.catch(() => {})
          return decorateCaptureResult({ ok: false, code: 'cancelled', message: '整理任务已取消' }, taskCtx, 'cancelled')
        }
        if (!commitStarted) {
          if (!gateSettled) { gateSettled = true; rejectCommit(error) }
          let stopped
          try { stopped = await work } catch (cause) { stopped = { ok: false, message: String(cause?.message || cause) } }
          const failed = decorateCaptureResult(stopped, taskCtx, stopped?.outcome || 'failed')
          failed.ok = false
          if (!failed.message) failed.message = '处理失败：' + String(error?.message || error)
          return failed
        }
        // 原文已经写出，但学习档案清单提交失败：不能冒充成功，也不能发 saved/mnemon。
        let base
        try { base = await work } catch (cause) { base = { ok: false, message: String(cause?.message || cause) } }
        base.ok = false
        base.message = '笔记已写入，但学习档案提交失败，需按恢复指引确认：' + String(error?.message || error)
        base.warnings = [...(Array.isArray(base.warnings) ? base.warnings : []), '学习档案提交失败：' + String(error?.message || error)]
        return decorateCaptureResult(base, taskCtx, 'recovery-required')
      }
      const decorated = decorateCaptureResult(result, taskCtx)
      if (decorated.outcome === 'committed' && typeof result?.afterCommit === 'function') {
        await result.afterCommit()
      }
      if (result && typeof result === 'object') { try { delete result.afterCommit } catch { /* 非配置属性 */ } }
      if (openBatches === 0 && processQueue.size() === 1) {
        const warning = await updateChangedPages()
        if (warning) decorated.warnings = [...(decorated.warnings || []), warning]
      }
      return decorated
    } finally {
      if (startedQueueEvent) emit('queue', { size: Math.max(0, processQueue.size() - 1), waiting: Math.max(0, processQueue.size() - 2) })
    }
  }
  const processQueue = createTaskQueue({
    run: executeCaptureTask,
    keyOf: item => item?.key || identifyInput(item).key,
    maxPending: 8,
    maxPreparing: 1,
    onState: (snapshot) => { try { emit('task', snapshot) } catch { /* 事件监听失败不影响主流程 */ } },
    onError: (error, item) => { logger.log('process.queue.error key=' + JSON.stringify(item?.key || '') + ' msg=' + (error?.message || error)) },
  })
  // 学习评分、反思等局部编辑走独立的串行存储提交器：不和 15 分钟的抓取/转写排同一条准备队。
  const studyCallContext = new AsyncLocalStorage()
  const studyEditQueue = createTaskQueue({
    run: async (item, ctx) => {
      const result = await storage.run('edit', item.args || {}, () => item.localEdit())
      if (openBatches === 0 && studyEditQueue.size() === 1) await updateChangedPages()
      return result
    },
    keyOf: () => '',
    maxPending: 32,
    rejectOnError: true,
    onError: (error) => { logger.log('study.edit.error msg=' + (error?.message || error)) },
  })

  function pendingCandidateStore() {
    if (!state.pendingCandidates || typeof state.pendingCandidates !== 'object') state.pendingCandidates = {}
    return state.pendingCandidates
  }

  function findPendingCandidate(key) {
    const store = pendingCandidateStore()
    if (store[key]) return store[key]
    for (const candidate of Object.values(store)) {
      if (candidate && (candidate.key === key || candidate.activeKey === key || candidate.observedKey === key)) return candidate
    }
    return null
  }

  const pendingFullKeys = new Set()
  let pendingFullAtBoot = false

  // 满 200 是当天进程内的抑制状态；重启后必须按现有候选重建，
  // 否则自动检测会重新抓取同一批视频。
  function rebuildPendingFullKeys() {
    pendingFullKeys.clear()
    const store = pendingCandidateStore()
    pendingFullAtBoot = pendingCapacityReached()
    if (!pendingFullAtBoot) return
    for (const candidate of Object.values(store)) {
      for (const key of [candidate?.key, candidate?.activeKey, candidate?.observedKey]) {
        if (key) pendingFullKeys.add(key)
      }
    }
  }

  function addPendingCandidate(candidate) {
    const store = pendingCandidateStore()
    if (findPendingCandidate(candidate.key) || (candidate.activeKey && findPendingCandidate(candidate.activeKey)) || (candidate.observedKey && findPendingCandidate(candidate.observedKey))) {
      return { ok: true, existing: true }
    }
    if (Object.keys(store).length >= 200) {
      for (const key of [candidate.key, candidate.activeKey, candidate.observedKey]) {
        if (key) pendingFullKeys.add(key)
      }
      return { ok: false, code: 'pending-full' }
    }
    store[candidate.key] = candidate
    return { ok: true }
  }

  function removePendingCandidate(key) {
    const store = pendingCandidateStore()
    let removed = null
    for (const [storedKey, candidate] of Object.entries(store)) {
      if (storedKey === key || candidate?.key === key || candidate?.activeKey === key || candidate?.observedKey === key) {
        removed = candidate
        delete store[storedKey]
      }
    }
    if (removed) {
      for (const alias of [removed.key, removed.activeKey, removed.observedKey]) {
        if (alias) pendingFullKeys.delete(alias)
      }
      if (pendingCandidateCount() < 200) {
        pendingFullKeys.clear()
        pendingFullAtBoot = false
      }
    }
    return removed
  }

  function restorePendingCandidate(candidate) {
    if (!candidate?.key) return
    pendingCandidateStore()[candidate.key] = candidate
    for (const key of [candidate.key, candidate.activeKey, candidate.observedKey]) {
      if (key) pendingFullKeys.delete(key)
    }
    pendingFullAtBoot = pendingCapacityReached()
  }

  function pendingKeys(candidate) {
    return [...new Set([candidate?.key, candidate?.activeKey, candidate?.observedKey].filter(Boolean))]
  }

  function pendingCandidateCount() {
    return Object.keys(pendingCandidateStore()).length
  }

  function pendingCapacityReached() {
    return pendingCandidateCount() >= 200
  }

  const pendingProcessing = new Set()

  function pendingCandidatesSorted() {
    return Object.values(pendingCandidateStore())
      .filter((candidate) => candidate && candidate.title)
      .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
  }

  function pendingCandidateForClient(candidate) {
    return { ...candidate, processing: pendingKeys(candidate).some((key) => pendingProcessing.has(key)) }
  }

  function listPendingCandidates({ limit = 20, offset = 0 } = {}) {
    const all = pendingCandidatesSorted()
    const start = Math.max(0, Number(offset) || 0)
    const size = Math.min(200, Math.max(1, Number(limit) || 20))
    return {
      items: all.slice(start, start + size).map(pendingCandidateForClient),
      count: all.length,
      offset: start,
      limit: size,
      hasMore: start + size < all.length,
    }
  }

  function findExistingNoteForCandidate(candidate) {
    const keys = [candidate.activeKey, candidate.key, candidate.observedKey].filter(Boolean)
    for (const key of keys) {
      const seen = state.seen?.[key]
      if (seen?.notePath) return seen.notePath
    }
    const page = Number(candidate.page) || 1
    for (const data of Object.values(state.subjects || {})) {
      for (const video of Array.isArray(data?.videos) ? data.videos : []) {
        if (candidate.bvid && video.bvid === candidate.bvid && (Number(video.page) || 1) === page) return video.notePath || ''
        if (candidate.videoId && video.videoId === candidate.videoId && video.source === candidate.source) return video.notePath || ''
      }
    }
    return ''
  }

  function confirmPending(key) {
    if (readOnly) return { ok: false, code: 'read-only', message: readOnlyMessage }
    const candidate = findPendingCandidate(String(key || '').trim())
    if (!candidate) {
      const seen = state.seen?.[String(key || '').trim()]
      if (seen?.notePath) return { ok: true, alreadyResolved: true, reason: 'generated', notePath: seen.notePath }
      if (seen?.ignored === true) return { ok: true, alreadyResolved: true, reason: 'ignored' }
      if (seen?.removed === true) return { ok: true, alreadyResolved: true, reason: 'removed' }
      return { ok: false, code: 'candidate-not-found', message: '待确认候选不存在或已处理' }
    }
    const existing = findExistingNoteForCandidate(candidate)
    if (existing) {
      const removed = removePendingCandidate(candidate.key)
      if (!save()) {
        restorePendingCandidate(removed || candidate)
        return { ok: false, code: 'state-save-failed', notePath: existing, message: '已有笔记，但待确认状态保存失败' }
      }
      emit('pending-resolved', { key: candidate.key, action: 'confirmed', notePath: existing })
      return { ok: false, code: 'note-exists', notePath: existing, message: '这个视频已经有笔记，不生成第二篇' }
    }
    const ids = pendingKeys(candidate)
    if (ids.some((id) => pendingProcessing.has(id))) return { ok: false, code: 'busy', message: '这个视频正在整理' }
    if (processQueue.size() >= 8) return { ok: false, code: 'queue-full', message: '等待整理的视频已满，请稍后再试' }
    for (const id of ids) pendingProcessing.add(id)
    const task = {
      ...candidate,
      automatic: false,
      userConfirmed: true,
      forceKnowledge: true,
      subject: candidate.subject || '',
      keywords: Array.isArray(candidate.keywords) ? candidate.keywords : [],
      force: false,
    }
    const running = processQueue.submit(task)
    running.then((result) => {
      for (const key of ids) pendingProcessing.delete(key)
      const resolvedPath = result?.notePath || (result?.code === 'note-exists' ? result?.notePath : '')
      const current = findPendingCandidate(candidate.key)
      if (!current) {
        // processTitle 写盘成功后已自行移除了候选；这里绝不能再写 lastError 或发 pending-failed。
        const seenAfter = ids.map((id) => state.seen?.[id]).find((entry) => entry && typeof entry === 'object')
        const pathAfter = resolvedPath || seenAfter?.notePath || ''
        if (pathAfter) emit('pending-resolved', { key: candidate.key, action: 'confirmed', notePath: pathAfter })
        else emit('pending-resolved', { key: candidate.key, action: ['ignored', 'removed'].includes(seenAfter?.reason) || seenAfter?.ignored === true || seenAfter?.removed === true ? 'ignored' : 'confirmed' })
        return
      }
      if (resolvedPath) {
        const removed = removePendingCandidate(candidate.key)
        if (!save()) {
          restorePendingCandidate(removed || candidate)
          emit('pending-failed', { key: candidate.key, message: '笔记已生成，但待确认状态保存失败' })
          return
        }
        emit('pending-resolved', { key: candidate.key, action: 'confirmed', notePath: resolvedPath })
        return
      }
      const rawMessage = result?.message || (result?.skipped ? '整理未完成，稍后可重试' : '整理失败')
      current.lastError = /[\u4e00-\u9fff]/.test(String(rawMessage)) ? String(rawMessage) : '整理失败，请稍后重试'
      save()
      emit('pending-failed', { key: candidate.key, message: current.lastError })
    }).catch((error) => {
      for (const key of ids) pendingProcessing.delete(key)
      logger.log('pending.confirm.failed key=' + JSON.stringify(candidate.key) + ' error=' + JSON.stringify(String(error?.message || error)))
      const current = findPendingCandidate(candidate.key)
      if (!current) return
      current.lastError = '整理失败，请稍后重试'
      save()
      emit('pending-failed', { key: candidate.key, message: current.lastError })
    })
    return { ok: true, queued: true, key: candidate.key, message: '已加入整理队列' }
  }

  function ignorePending(key) {
    if (readOnly) return { ok: false, code: 'read-only', message: readOnlyMessage }
    const candidate = findPendingCandidate(String(key || '').trim())
    if (!candidate) {
      const seen = state.seen?.[String(key || '').trim()]
      if (seen?.ignored === true) return { ok: true, alreadyResolved: true, reason: 'ignored' }
      if (seen?.removed === true) return { ok: true, alreadyResolved: true, reason: 'removed' }
      if (seen?.notePath) return { ok: true, alreadyResolved: true, reason: 'generated', notePath: seen.notePath }
      return { ok: false, code: 'candidate-not-found', message: '待确认候选不存在或已处理' }
    }
    if (pendingKeys(candidate).some((id) => pendingProcessing.has(id))) {
      return { ok: false, code: 'busy', message: '这个视频正在整理，暂时不能忽略' }
    }
    // 候选还在、笔记其实已生成（例如写完笔记后 state 落盘失败）时，绝不能把它标成“以后都不整理”。
    const existingNote = findExistingNoteForCandidate(candidate)
    if (existingNote) {
      const removed = removePendingCandidate(candidate.key)
      const seenInfo = {
        at: Date.now(), title: candidate.title, source: candidate.source, bvid: candidate.bvid, videoId: candidate.videoId, page: candidate.page,
        notePath: existingNote, isCourse: true,
      }
      for (const alias of pendingKeys(candidate)) markSeen(state, alias, seenInfo)
      const stateSaved = save()
      if (!stateSaved) {
        restorePendingCandidate(removed || candidate)
        return { ok: false, code: 'state-save-failed', message: '状态保存失败，候选仍保留' }
      }
      emit('pending-resolved', { key: candidate.key, action: 'generated', notePath: existingNote })
      return { ok: true, alreadyResolved: true, reason: 'generated', notePath: existingNote, message: '这个视频已经有笔记，不需要再忽略' }
    }
    const removed = removePendingCandidate(candidate.key)
    const seenInfo = {
      at: Date.now(), title: candidate.title, source: candidate.source, bvid: candidate.bvid, videoId: candidate.videoId, page: candidate.page,
      isCourse: false, ignored: true, reason: 'user-ignored',
    }
    for (const alias of pendingKeys(candidate)) markSeen(state, alias, seenInfo)
    const stateSaved = save()
    if (!stateSaved) {
      restorePendingCandidate(removed || candidate)
      return { ok: false, code: 'state-save-failed', message: '状态保存失败，候选仍保留' }
    }
    emit('pending-resolved', { key: candidate.key, action: 'ignored' })
    return { ok: true, ignored: true, stateSaved, message: '以后不再自动整理这个视频' }
  }
  function samplingEnabled() {
    return config.enabled && started && !readOnly && !disposed && state.preferences?.mode !== 'manual'
  }

  async function observeOnce(generation) {
    if (generation !== pollGeneration || !samplingEnabled()) return
    let fg
    try {
      fg = await observeForeground(config)
    } catch (error) {
      if (generation !== pollGeneration) return
      pending = null
      logger.log('foreground.error msg=' + (error?.message || error))
      return
    }
    if (generation !== pollGeneration || !samplingEnabled()) return
    const previous = pending
    pending = null
    const foregroundDegraded = Boolean(fg?.error) || fg?.permission === 'denied'
    if (!foregroundDegraded && !isBrowserName(fg?.app,config)) fg = {app:'',title:'',url:'',source:'none',permission:fg?.permission || 'unknown'}
    state.lastForeground = resolveLastForeground(state.lastForeground, fg, Date.now())
    if (fg?.error) logger.logOnce('fg|' + fg.source + '|' + fg.error, 'foreground.degraded app=' + JSON.stringify(fg.app || '') + ' source=' + fg.source + ' msg=' + fg.error)
    emit('foreground', { app: state.lastForeground.app, title: state.lastForeground.title, url: state.lastForeground.url, source: state.lastForeground.source, permission: state.lastForeground.permission, error: state.lastForeground.error, isBrowser: isBrowserName(state.lastForeground.app, config), at: state.lastForeground.at })
    if (foregroundDegraded || generation !== pollGeneration || !isBrowserName(fg?.app, config)) return

    const rawTitle = fg?.title || ''
    const rawUrl = fg?.url || ''
    const title = cleanTitle(rawTitle)
    if (!title || title.length < config.titleMinLen) return
    const source = detectSource({ url: rawUrl, title: rawTitle })
    if (!source) return
    if (source === 'douyin' && !isDouyinJingxuanUrl(rawUrl)) {
      logger.logOnce('douyin-skip|' + rawUrl, 'foreground.skip source=douyin reason=not-jingxuan app=' + JSON.stringify(fg.app) + ' url=' + JSON.stringify(rawUrl))
      return
    }
    if (source === 'youtube' && isYoutubeShortsUrl(rawUrl)) {
      logger.logOnce('youtube-shorts|' + rawUrl, 'foreground.skip source=youtube reason=shorts app=' + JSON.stringify(fg.app) + ' url=' + JSON.stringify(rawUrl))
      return
    }
    const bangumiEpId = source === 'bilibili' ? extractBangumiEpId(rawUrl) : ''
    let bvid = source === 'bilibili' ? (extractBvid(rawUrl) || null) : null
    if (source === 'bilibili' && !bvid && bangumiEpId) {
      bvid = await resolveBangumiBvid(bangumiEpId)
      if (generation !== pollGeneration || !samplingEnabled()) return
    }
    const videoId = source === 'douyin'
      ? (extractDouyinId(rawUrl) || null)
      : source === 'youtube' ? (extractYoutubeId(rawUrl) || null) : null
    if (source === 'bilibili') {
      const onBilibili = /(^|\.)bilibili\.com\b|(^|\.)b23\.tv\b/i.test(rawUrl)
      const biliTitle = /哔哩哔哩|bilibili/i.test(rawTitle)
      // B 站首页/搜索页/分类页等非视频页面静默忽略；番剧 ep 单集也算视频页。
      if (!bvid && !isBilibiliVideoUrl(rawUrl)) {
        if (onBilibili) return
        if (!biliTitle) return
      }
    } else if ((source === 'douyin' || source === 'youtube') && !videoId) {
      // 抖音首页、YouTube 主页/搜索页/频道页都没有视频 ID，静默忽略。
      return
    }
    // 多 P 视频的前台 URL 带 ?p=n，去重键也要带分 P 号，否则看完 P1 后 P2 会被当成已看过
    const page = source === 'bilibili' ? extractPage(rawUrl) : 1
    const key = seenKey({ bvid, videoId, source, title, page, url: rawUrl })
    if (isSeen(state, key) || findPendingCandidate(key) || pendingFullKeys.has(key) || shouldSkipFailure(state, key) || isAuthorFilterSuppressed(key)) return
    logger.logOnce('obs|' + key, 'foreground.browser app=' + JSON.stringify(fg.app) + ' title=' + JSON.stringify(title) + ' source=' + source + ' id=' + (bvid || videoId || 'none'))
    const count = previous?.key === key ? previous.count + 1 : 1
    pending = { key, title, url: rawUrl, bvid, videoId, source, page, count, automatic: true }
    if (pending.count >= config.stablePolls) {
      const p = pending
      pending = null
      const queued = processQueue.push(p)
      if (queued.ok) {
        // queueSize 含正在处理的那条。自动识别只更新面板，分类通过后才通知。
        emit('stable', { title: p.title, url: p.url, bvid: p.bvid, videoId: p.videoId, source: p.source, queueSize: queued.size, automatic: Boolean(p.automatic) })
      } else if (queued.full) {
        logger.log('process.queue.full key=' + JSON.stringify(p.key) + ' size=' + queued.size)
      }
    }
  }

  async function buildStatus({ compact = false } = {}) {
    const subjects = Object.entries(state.subjects).map(([subject, data]) => ({
      subject, videos: data?.videos?.filter(v => v && !state.removed?.[v.notePath]).length ?? 0
    })).filter(group => group.videos > 0)
    const status = {
      ok: true,
      enabled: config.enabled,
      polling: started,
      pollIntervalMs: config.pollIntervalMs,
      readOnly,
      readOnlyReason,
      readOnlyMessage,
      outputDir,
      vaultPath,
      vault: vaultGuard.status(),
      noteRoot: config.noteRoot,
      lastTitle: state.lastTitle,
      lastRunAt: state.lastRunAt,
      subjects,
      pendingCount: pendingCandidateCount(),
    }
    status.today=study.menu()
    status.queue=processQueue.size()
    if (compact) {
      status.captureApps = config.browserNames?.length ? config.browserNames : DEFAULT_BROWSER_NAMES
      return status
    }
    if (pageIssues.length) status.pageIssues = pageIssues
    let mnemonReady = false
    try { mnemonReady = Boolean(await findMnemon(config)) } catch { mnemonReady = false }
    const lastError = state.lastForeground?.error || ''
    const message = [
      '拾影 状态：',
      '- 轮询：' + (readOnly ? '只读（' + readOnlyLabel + '）' : !status.today.capture ? '仅手动' : started ? '运行中' : '已停止'),
      '- 轮询间隔：' + config.pollIntervalMs + 'ms',
      '- 启用：' + config.enabled,
      '- 笔记库权限：' + (vaultGuard.status().ok ? '正常' : vaultGuard.status().code + '（' + VAULT_HINT + '）'),
      '- Obsidian：' + outputDir,
      '- 学科数：' + subjects.length,
      ...subjects.map((s) => '  · ' + s.subject + '（' + s.videos + ' 个视频）'),
      '- 最近观察：' + (state.lastTitle || '（无）'),
      '- 前台检测：' + (state.lastForeground ? (state.lastForeground.app || '未知') + ' / ' + (state.lastForeground.error || '正常') : '（尚未运行）'),
      '- mnemon：' + (mnemonReady ? '可用' : '未找到 CLI'),
    ].join('\n')
    return {
      ...status,
      lastError,
      mnemonReady,
      failures: listFailures(state, 10),
      message,
    }
  }

  function getSafeConfig() {
    return {
      pollIntervalMs: config.pollIntervalMs,
      enabled: config.enabled,
      polling: started,
      readOnly,
      readOnlyReason,
      readOnlyMessage,
      vaultPath,
      noteRoot: config.noteRoot,
      noteLayout: config.noteLayout,
      stateDir: config.stateDir,
      provider: config.provider,
      model: config.model,
      fetchTranscript: config.fetchTranscript,
      transcriptProofread: Boolean(config.transcriptProofread),
      useBrowserCookies: config.useBrowserCookies,
      commentLimit: config.commentLimit,
      editorPass: Boolean(config.editorPass),
      typeClassifier: config.typeClassifier,
    }
  }

  function getHistory() {
    return buildHistoryFromState(state)
  }

  function clearPollTimer() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null }
  }

  function schedulePoll() {
    if (!samplingEnabled()) return
    clearPollTimer()
    const generation = ++pollGeneration
    pollTimer = setTimeout(async () => {
      pollTimer = null
      try {
        await observeOnce(generation)
      } catch (error) {
        logger.log('observe.error msg=' + (error?.message || error))
        emit('error', { message: String(error?.message || error) })
      }
      if (started && generation === pollGeneration) schedulePoll()
    }, Math.max(1000, Number(config.pollIntervalMs) || 15000))
  }

  function start() {
    if (readOnly) return { ok: false, message: readOnlyMessage }
    if (!config.enabled) return { ok: false, message: 'Agent 未启用（config.enabled=false）' }
    if (started) return { ok: true, message: '轮询已在运行' }
    started = true
    logger.log('polling.started interval=' + config.pollIntervalMs)
    emit('status', { polling: true, pollIntervalMs: config.pollIntervalMs, readOnly })
    schedulePoll()
    return { ok: true, message: '轮询已启动' }
  }

  function pauseSampling() {
    pollGeneration++
    clearPollTimer()
    pending = null
    const cleared = processQueue.clear({ automaticOnly: true })
    if (cleared > 0) logger.log('process.queue.cleared count=' + cleared)
  }

  function stop() {
    pauseSampling()
    if (!started) return { ok: true, message: '轮询已停止' }
    started = false
    logger.log('polling.stopped')
    emit('status', { polling: false, pollIntervalMs: config.pollIntervalMs, readOnly })
    return { ok: true, message: '轮询已停止' }
  }

  function setPollInterval(ms) {
    if (readOnly) return { ok: false, message: readOnlyMessage }
    const value = Math.floor(Number(ms))
    if (!Number.isFinite(value) || value < 2000 || value > 600000) {
      return { ok: false, message: '轮询间隔需在 2 秒到 10 分钟之间' }
    }
    config.pollIntervalMs = value
    if (started) schedulePoll()
    logger.log('polling.interval=' + value)
    emit('status', { polling: started, pollIntervalMs: value, readOnly })
    return { ok: true, message: '轮询间隔已更新', pollIntervalMs: value }
  }

  function setNoteLayout(layout) {
    if (readOnly) return { ok: false, message: readOnlyMessage }
    const next = normalizeNoteLayout(layout)
    if (next === config.noteLayout) {
      return { ok: true, message: '目录布局没有变化', noteLayout: next }
    }
    const previous = config.noteLayout
    config.noteLayout = next
    logger.log('note.layout=' + previous + '->' + next)
    emit('status', { polling: started, pollIntervalMs: config.pollIntervalMs, readOnly })
    const message = next === 'structured'
      ? '已切到结构化布局。旧笔记还在原目录，先运行 node scripts/migrate-vault.mjs --apply 迁移'
      : '已切回按学科平铺的布局。结构化目录里的旧笔记不会被自动移回'
    return { ok: true, message, noteLayout: next }
  }

  function setEditorPass(value) {
    if (readOnly) return { ok: false, message: readOnlyMessage }
    const next = Boolean(value)
    if (next === Boolean(config.editorPass)) {
      return { ok: true, message: '润色没有变化', editorPass: next }
    }
    config.editorPass = next
    logger.log('editor.pass=' + next)
    return { ok: true, message: next ? '已开启发布前润色' : '已关闭发布前润色', editorPass: next }
  }

  async function scan(input) {
    if (readOnly) return { ok: false, message: readOnlyMessage }
    const ahead = processQueue.size()
    const job = processQueue.submit(input)
    if (ahead > 0 && processQueue.size() > ahead) {
      const { title, source } = identifyInput(input)
      emit('stable', { title, source, queueSize: ahead + 1, automatic: Boolean(input?.automatic) })
      emit('queue', { size: ahead + 1, waiting: ahead })
    }
    return job
  }

  async function batchPageUpdates(task) {
    openBatches++
    let result
    try {
      result = await task()
      return result
    } finally {
      openBatches--
      if (openBatches === 0) {
        const warning = await storage.run('pages', {}, updateChangedPages)
        if (warning && result) result.warnings = [...(result.warnings || []), warning]
      }
    }
  }

  async function scanBatch(inputs) {
    if (readOnly) return { ok: false, message: readOnlyMessage }
    return batchPageUpdates(async () => {
      const results = []
      for (const input of inputs) {
        const result = await scan(input)
        results.push({ ...result, url: input.url, title: result.title || input.title || input.url || '' })
        emit('scan-batch-progress', { done: results.length, total: inputs.length })
      }
      const failed = results.filter(item => !item.ok)
      const pendingItems = results.filter(item => item.ok && item.pending)
      const manualOverrideItems = results.filter(item => item.ok && item.skipped && !item.pending && item.code === 'manual-override-required')
      const skippedItems = results.filter(item => item.ok && item.skipped && !item.pending && item.code !== 'manual-override-required')
      const saved = results.filter(item => item.ok && !item.pending && !item.skipped)
      return {
        ok: true,
        total: inputs.length,
        saved: saved.length,
        pending: pendingItems.length,
        skipped: skippedItems.length,
        manualOverride: manualOverrideItems.length,
        succeeded: results.length - failed.length,
        failed: failed.length,
        failures: failed,
        pendingItems,
        skippedItems,
        manualOverrideItems,
        warnings: results.flatMap(result => result.warnings || []),
      }
    })
  }

  /** 重试一条失败记录：用保存的链接重新处理，成功后清理失败记录。 */
  async function retryFailure(key) {
    if (readOnly) return { ok: false, message: readOnlyMessage }
    const failures = state.failures && typeof state.failures === 'object' ? state.failures : {}
    const record = failures[key]
    if (!record || typeof record !== 'object') return { ok: false, message: '这条失败记录已经不存在了' }
    const meta = record.meta && typeof record.meta === 'object' ? record.meta : {}
    const input = {}
    if (meta.url) input.url = meta.url
    if (meta.title) input.title = meta.title
    if (meta.source) input.source = meta.source
    if (meta.bvid) input.bvid = meta.bvid
    if (meta.videoId) input.videoId = meta.videoId
    if (meta.page) input.page = meta.page
    if (!input.url && !input.title) {
      return { ok: false, message: '这条记录是旧版本产生的，没有保存视频链接，请手动粘贴链接重试' }
    }
    const result = await processQueue.submit({ ...input, retryKey: key })
    if (!result.ok || result.stateSaved === false || !state.failures[key]) return result
    // 已处理过、非知识视频或识别到了更准确的 ID 时，也要结清原失败记录。
    clearFailure(state, key)
    if (!save()) {
      const warnings = Array.isArray(result.warnings) ? result.warnings.slice() : []
      warnings.push('状态保存失败：重启后可能重复处理这条视频')
      return { ...result, stateSaved: false, warnings }
    }
    return result
  }

  /** 重刷历史笔记，内容缓存失效时可能重新抓取或转写。 */
  async function refreshHistory({ limit = 0, onProgress = null } = {}) {
    if (readOnly) return { ok: false, message: readOnlyMessage }
    return batchPageUpdates(async () => {
      const rows = []
      for (const [subject, data] of Object.entries(state.subjects || {})) {
        for (const video of data?.videos || []) {
          if (state.removed?.[video?.notePath]) continue
          if (!video?.title && !video?.url && !video?.bvid && !video?.videoId) continue
          rows.push({ subject, video })
        }
      }
      rows.sort((a, b) => (b.video.createdAt || 0) - (a.video.createdAt || 0))
      const targets = limit > 0 ? rows.slice(0, limit) : rows
      let done = 0
      let failed = 0, kept = 0, incomplete = 0, updated = 0
      const warnings = []
      let allStateSaved = true
      for (const { video } of targets) {
        const input = { title: video.title || '', url: video.url || '', source: video.source || '', bvid: video.bvid || '', videoId: video.videoId || '', page: video.page, refresh: true, previousNotePath: video.notePath || '' }
        let result = null
        try {
          result = await processQueue.submit(input)
        } catch (error) {
          result = { ok: false, message: error?.message || String(error) }
        }
        if (result?.code === 'queue-full') {
          return { ...result, total: targets.length, done, failed, kept, incomplete, updated, remaining: targets.length - done, stateSaved: allStateSaved, warnings }
        }
        done += 1
        if (result?.code === 'kept') kept += 1
        else if (!result?.ok) failed += 1
        else if (result.status === 'incomplete') incomplete += 1
        else if (!result.skipped) updated += 1
        if (result?.stateSaved === false) {
          allStateSaved = false
          for (const warning of result.warnings || ['状态保存失败：重启后可能重复处理视频']) {
            warnings.push((video.title || '未命名视频') + '：' + warning)
          }
        }
        if (!result?.ok && result?.message) warnings.push((video.title || '未命名视频') + '：' + result.message)
        const progress = { done, total: targets.length, title: video.title || '', ok: Boolean(result?.ok), warnings: result?.warnings || [] }
        emit('refresh', progress)
        if (typeof onProgress === 'function') onProgress(progress)
        logger.log('refresh.note=' + done + '/' + targets.length + ' ok=' + Boolean(result?.ok) + ' title=' + JSON.stringify(video.title || ''))
      }
      return { ok: true, total: targets.length, done, failed, kept, incomplete, updated, stateSaved: allStateSaved, warnings }
    })
  }

  /** 用字幕存档重新整理一篇历史笔记；只读存档，不重新抓取或转写。 */
  async function resummarizeNote({ notePath } = {}) {
    if (readOnly) return { ok: false, message: readOnlyMessage }
    const targetPath = toPosix(String(notePath || '').trim())
    if (!targetPath) return { ok: false, message: '缺少笔记路径' }
    let found = null
    for (const [subject, data] of Object.entries(state.subjects || {})) {
      for (const video of data?.videos || []) {
        if (toPosix(video?.notePath || '') === targetPath) { found = { subject, video }; break }
      }
      if (found) break
    }
    if (!found || state.removed?.[targetPath]) return { ok: false, message: '没有找到这条历史笔记' }
    const noteName = basename(found.video.notePath || found.video.title || '未命名视频', '.md')
    let markdown = null
    let verifiedArchivePath = found.video.transcriptPath
    let archiveOwner = ''
    try {
      if (found.video.transcriptPath) {
        const archived = await readVaultText({ vaultPath, relPath: found.video.transcriptPath })
        if (archived.ok) {
          markdown = archived.text
          archiveOwner = toPosix(transcriptNoteOwner(markdown))
          if (archiveOwner && archiveOwner !== targetPath) markdown = null
        }
      }
      if (!markdown) {
        const saved = await readTranscriptNote({vaultPath,noteRoot:config.noteRoot,noteName,owner:targetPath,allowUnowned:true,details:true})
        markdown = saved?.text
        verifiedArchivePath = saved?.relPath
        if (markdown) archiveOwner = toPosix(transcriptNoteOwner(markdown))
      }
    } catch (error) {
      return { ok: false, message: '读取字幕存档失败：' + String(error?.message || error) }
    }
    if (!markdown) {
      const legacy = await readVaultText({ vaultPath, relPath: transcriptNoteRelPath({ noteRoot: config.noteRoot, noteName }) })
      if (legacy.ok) {
        const legacyOwner = toPosix(transcriptNoteOwner(legacy.text))
        if (legacyOwner && legacyOwner !== targetPath) {
          return { ok: false, message: '字幕存档属于另一篇笔记，已停止重整理，请先检查同名字幕存档' }
        }
      }
      return { ok: false, message: '这篇笔记还没有字幕存档，先重刷一次生成存档后再试' }
    }
    if (archiveOwner && archiveOwner !== targetPath) {
      return { ok: false, message: '字幕存档属于另一篇笔记，已停止重整理，请先检查同名字幕存档' }
    }
    if (!archiveOwner) {
      const sameName = getHistory().filter((video) => basename(video.notePath || video.title || '', '.md') === noteName)
      if (sameName.length > 1) return { ok: false, message: '同名字幕存档没有所属笔记信息，已停止重整理，请先检查存档' }
    }
    const parsed = parseTranscriptNote(markdown)
    if (!parsed.text && !parsed.timed) return { ok: false, message: '字幕存档是空的' }
    let noteMeta = null
    try {
      const noteText = await readVaultText({ vaultPath, relPath: targetPath })
      if (noteText.ok) noteMeta = parseNoteMarkdown(noteText.text)
    } catch { /* 缺元数据时退回 state 记录 */ }
    const archiveTitle = noteMeta?.title || found.video.title || ''
    const archiveUrl = found.video.url || noteMeta?.url || ''
    const archiveSource = found.video.source || noteMeta?.source || ''
    const archiveBvid = found.video.bvid || noteMeta?.meta?.bvid || ''
    const archiveVideoId = found.video.videoId || noteMeta?.meta?.videoId || ''
    const archivePage = Number(found.video.page) || Number(noteMeta?.meta?.page) || (archiveSource === 'bilibili' ? extractPage(noteMeta?.url || '') : 1)
    const archiveTranscript = parsed.text || parsed.timed
    const archiveOrigin = String(parsed.origin || noteMeta?.meta?.transcriptOrigin || noteMeta?.meta?.contentSource || '').trim()
    let archiveGenre = String(noteMeta?.meta?.genre || '').trim()
    let archiveCategory = String(noteMeta?.meta?.category || '').trim()
    if (!archiveGenre) {
      const archiveEpId = extractBangumiEpId(archiveUrl)
      if (archiveEpId) {
        const episode = await resolveBangumiEpisode(archiveEpId).catch(() => null)
        archiveGenre = episode?.genre || ''
        archiveCategory = archiveCategory || episode?.category || ''
      }
    }
    if (!archiveCategory && archiveGenre === 'documentary') archiveCategory = '纪录片'
    const prefetchedContent = {
      title: archiveTitle,
      url: archiveUrl,
      source: archiveSource,
      genre: archiveGenre,
      category: archiveCategory,
      bvid: archiveBvid,
      videoId: archiveVideoId,
      page: archivePage,
      publishedAt: found.video.publishedAt || noteMeta?.meta?.publishedAt || '',
      owner: noteMeta?.meta?.author || found.video.author || '',
      duration: Number(noteMeta?.duration) || 0,
      chapters: [],
      contentType: noteMeta?.meta?.contentType || found.video.contentType || '',
      contentTypeLocked: noteMeta?.meta?.contentTypeLocked === true || found.video.contentTypeLocked === true,
      // 存档里已经有字幕正文，来源统计不应再显示 0 字。
      fetchStats: { transcript: archiveTranscript.length },
    }
    logger.log('resummarize.note=' + JSON.stringify(archiveTitle) + ' chars=' + archiveTranscript.length + ' origin=' + (archiveOrigin || 'unknown') + ' archiveOnly=true')
    return processQueue.submit({
      title: archiveTitle,
      url: archiveUrl,
      source: archiveSource,
      bvid: archiveBvid,
      videoId: archiveVideoId,
      page: archivePage,
      subject: found.subject,
      subjectLocked: true,
      transcript: archiveTranscript,
      timedTranscript: parsed.timed,
      transcriptSource: 'archive',
      transcriptOrigin: archiveOrigin,
      refresh: true,
      archiveOnly: true,
      verifiedArchivePath,
      previousNotePath: targetPath,
      prefetchedContent,
    })
  }

  /** 用户手动改类型；只改笔记类型字段与状态，不重写正文。 */
  async function setNoteType({ notePath, contentType } = {}) {
    if (readOnly) return { ok: false, code: 'read-only', message: readOnlyMessage }
    const targetPath = toPosix(String(notePath || '').trim())
    if (!targetPath) return { ok: false, code: 'missing-note-path', message: '缺少笔记路径' }
    const requested = String(contentType || '').trim().toLowerCase()
    const auto = requested === 'auto'
    if (!auto && !isContentType(requested)) {
      return { ok: false, code: 'invalid-type', message: '未知的内容类型' }
    }
    let found = null
    for (const [subject, data] of Object.entries(state.subjects || {})) {
      const video = (Array.isArray(data?.videos) ? data.videos : []).find((item) => toPosix(item?.notePath || '') === targetPath)
      if (video) { found = { subject, video }; break }
    }
    if (!found) return { ok: false, code: 'note-not-found', message: '没有找到这条历史笔记' }
    const busy = processQueue.busy((item) => {
      const path = toPosix(item?.previousNotePath || item?.notePath || '')
      return Boolean(path) && path === targetPath
    })
    if (busy) return { ok: false, code: 'busy', message: '这篇笔记正在整理，完成后再改' }

    const nextType = auto ? normalizeContentType(found.video.contentType || 'other') : requested
    const locked = !auto
    const reason = locked ? '用户手动指定' : ''
    const backupRoot = join(config.stateDir, 'backups', 'note-type', String(Date.now()))
    const row = {...found.video,subject:found.subject}
    await versions.snapshot(row,await readRegistered(vaultPath,row),'修改内容类型')
    const result = await updateNoteType({
      vaultPath,
      notePath: targetPath,
      contentType: nextType,
      locked,
      reason,
      backup: { root: backupRoot, destRelPath: basename(targetPath) },
    })
    if (!result.ok) {
      return {
        ok: false,
        code: result.code || 'note-type-failed',
        message: result.error || result.message || '改类型失败',
      }
    }

    found.video.contentType = nextType
    found.video.contentTypeLocked = locked
    found.video.contentTypeSource = locked ? 'user' : (found.video.contentTypeSource === 'platform' ? 'platform' : 'model')
    found.video.typeReason = locked ? reason : ''
    found.video.typeConfidence = null
    const stateSaved = save()
    const warnings = []
    if (!stateSaved) warnings.push('状态保存失败：重启后可能从笔记恢复')
    try {
      const issues = await writeKnowledgeIndexes({ vaultPath, noteRoot: config.noteRoot, history: buildHistoryFromState(state) })
      const indexes = new Set(['视频索引.md', '标签索引.md', '概念索引.md'].map(name => config.noteRoot + '/' + name))
      reportPageIssues(issues, item => !indexes.has(item.relPath))
      if (issues.length) warnings.push(pageWarning(issues))
    } catch (error) {
      warnings.push('标签索引刷新失败：' + String(error?.message || error))
    }
    logger.log('note-type.note=' + JSON.stringify(targetPath) + ' type=' + nextType + ' locked=' + locked)
    return {
      ok: true,
      notePath: targetPath,
      contentType: nextType,
      contentTypeDisplay: contentTypeDisplayLabel(nextType),
      contentTypeLocked: locked,
      stateSaved,
      warnings,
    }
  }

  /** 今日复习队列与学习统计（只读）。 */
  function getReviews(history = getHistory()) {
    return collectReviews(history.filter(r=>r.status!=='failed' && r.status!=='incomplete' && r.quality!==1), { limit: 20 })
  }

  /** 记录一次复习反馈：更新 state、frontmatter，并按 SM-2 排下一次。 */
  async function recordReview({ notePath, rating } = {}) {
    if (readOnly) return { ok: false, message: readOnlyMessage }
    const relPath = String(notePath || '').trim()
    if (!relPath) return { ok: false, message: '缺少 notePath' }
    const normalized = normalizeRating(rating)
    if (!normalized) return { ok: false, message: '复习反馈只能是 again / hard / easy' }
    let found = null
    for (const [, data] of Object.entries(state.subjects || {})) {
      const video = (Array.isArray(data?.videos) ? data.videos : []).find((item) => item.notePath === relPath)
      if (video) { found = video; break }
    }
    if (!found) return { ok: false, message: '找不到这篇笔记：' + relPath }
    const now = Date.now()
    const previousReview = found.review
    const current = found.review && found.review.due ? found.review : initialReview(now)
    const review = nextReview(current, normalized, now)
    // 先落盘复习意图：笔记已改、状态未落之间崩溃时，启动恢复可据此补回 state。
    state.pendingReviews[relPath] = { review, at: now }
    if (!save({ checkpoint: false })) {
      delete state.pendingReviews[relPath]
      return { ok: false, stateSaved: false, retryable: true, message: '状态保存失败，未修改笔记；请稍后重试', review }
    }
    let noteResult
    let noteError = null
    try {
      noteResult = await updateNoteReview({ vaultPath, notePath: relPath, review })
    } catch (error) {
      // 超时/权限失败时底层写入可能已经发生，不能删 pending，留给启动对账或用户重试。
      noteError = error
      noteResult = { ok: false, error: error?.message || '更新笔记里的复习状态失败' }
    }
    if (!noteResult.ok) {
      if (noteError) {
        return {
          ok: false,
          retryable: true,
          pendingSaved: true,
          message: (noteResult.error || '更新笔记里的复习状态失败') + '；已保留恢复记录，稍后可重试',
          review,
        }
      }
      delete state.pendingReviews[relPath]
      save()
      return { ok: false, message: noteResult.error || '更新笔记里的复习状态失败', review }
    }
    found.review = review
    const warnings = []
    let stateSaved = true
    delete state.pendingReviews[relPath]
    try {
      persistState()
    } catch (error) {
      stateSaved = false
      // 内存里的进度也要回滚：否则同进程重试会在未落盘的进度上再前进一档。
      found.review = previousReview
      // 保存失败时把待处理记录放回内存，磁盘上的旧 pending 仍可用于重启恢复。
      state.pendingReviews[relPath] = { review, at: now }
      warnings.push('状态保存失败：重启后可能丢失这次复习进度')
      logger.log('state.save.error msg=' + (error?.message || error))
    }
    logger.log('review.record title=' + JSON.stringify(found.title) + ' rating=' + normalized + ' due=' + review.due)
    emit('review', { title: found.title, rating: normalized, review })
    const message = stateSaved
      ? (normalized === 'easy' ? '记住了，下次 ' + review.due + ' 再见' : normalized === 'hard' ? '有点模糊，' + review.due + ' 再复习一次' : '没关系，明天再来')
      : '复习进度已写入笔记，但状态保存失败：重启后可能丢失这次复习进度'
    return stateSaved
      ? { ok: true, stateSaved, warnings, message, review }
      : { ok: false, partial: true, stateSaved: false, retryable: true, warnings, message, review }
  }

  /** 问笔记库：搜索相关笔记，读正文交给模型回答并返回引用。 */
  function excludedPaths() {
    return new Set(Object.values(state.removed || {}).flatMap(r=>[r.notePath,r.transcriptPath]).filter(Boolean))
  }

  async function askLibrary({ question, notePaths, mode } = {}) {
    if (vaultGuard.isBlocked()) return {ok:false,blocked:true,message:VAULT_HINT}
    return ask({question,notePaths,mode,history:getHistory(),vaultPath,noteRoot:config.noteRoot,
      exclude:excludedPaths(),llm:ctx.llm,config:{provider:config.provider,model:config.model}})
  }

  /** 把一个主题标签合并到另一个主题（同时改 state 与笔记 frontmatter）。 */
  async function renameTag({ from, to } = {}) {
    if (readOnly) return { ok: false, message: readOnlyMessage }
    const source = String(from || '').trim()
    const target = String(to || '').trim()
    if (!source || !target) return { ok: false, message: '缺少源标签或目标标签' }
    if (source === target) return { ok: false, message: '两个标签相同' }
    if (source.startsWith('类型/') || source.startsWith('概念/') || target.startsWith('类型/') || target.startsWith('概念/')) {
      return { ok: false, message: '目前只支持合并主题标签，类型和概念请用回填脚本处理' }
    }
    const videos = getHistory()
    if (videos.some((video) => String(video.subject || '') === source)) {
      return { ok: false, message: '学科标签不能合并' }
    }
    const result = mergeTagInVideos(videos, source, target)
    if (result.changed === 0) return { ok: false, message: '没有找到这个主题标签' }
    let changed = 0
    // 没有 notePath 的旧记录无法写回笔记，跳过而不是让它永远卡在 partial。
    const targets = result.changedVideos.filter((item) => String(item.notePath || '').trim())
    const skipped = result.changedVideos.length - targets.length
    for (const item of targets) {
      let noteResult
      try {
        const row = videos.find(v => v.notePath===item.notePath)
        const text = await readRegistered(vaultPath,row)
        const visible = [...new Set(parseNoteMarkdown(text).tags.map(tag => tag===source ? target : tag))]
        await versions.snapshot(row,text,'合并主题')
        noteResult = await updateNoteTags({vaultPath,notePath:item.notePath,tags:visible,expectedText:text})
        noteResult.noteTags = visible
      } catch (error) {
        noteResult = { ok: false, error: String(error?.message || error) }
      }
      if (!noteResult.ok) {
        if (changed > 0) {
          try { await rebuildKnowledgePages() } catch (error) { logger.log('tags.merge.rebuild.error msg=' + (error?.message || error)) }
        }
        return { ok: false, partial: changed > 0, changed, remaining: targets.length - changed, retryable: true, message: noteResult.error || '更新笔记标签失败', warnings: changed > 0 ? ['部分笔记已更新，剩余笔记未处理，可稍后重试'] : [] }
      }
      let previousTags = [], previousVisible
      for (const data of Object.values(state.subjects || {})) {
        const video = (Array.isArray(data?.videos) ? data.videos : []).find((entry) => entry.notePath === item.notePath)
        if (video) {
          previousTags = Array.isArray(video.tags) ? video.tags.slice() : []
          previousVisible = video.noteTags
          video.noteTags = noteResult.noteTags
          video.tags = item.tags
          break
        }
      }
      changed += 1
      try {
        persistState()
      } catch (error) {
        logger.log('state.save.error msg=' + (error?.message || error))
        // 回滚当前这篇的内存标签，保证同进程重试时还能再次改这篇笔记。
        for (const data of Object.values(state.subjects || {})) {
          const video = (Array.isArray(data?.videos) ? data.videos : []).find((entry) => entry.notePath === item.notePath)
          if (video) { video.tags = previousTags; video.noteTags = previousVisible; break }
        }
        return { ok: false, partial: true, stateSaved: false, retryable: true, changed, remaining: targets.length - changed, message: '笔记已更新，但保存状态失败：' + (error?.message || error), warnings: ['状态保存失败：请稍后重试，部分笔记可能已更新'] }
      }
    }
    if (state.tagVocabulary && typeof state.tagVocabulary === 'object') {
      const count = Number(state.tagVocabulary[source] || 0)
      if (count > 0) state.tagVocabulary[target] = (Number(state.tagVocabulary[target]) || 0) + count
      delete state.tagVocabulary[source]
    }
    try {
      persistState()
    } catch (error) {
      logger.log('state.save.error msg=' + (error?.message || error))
      return { ok: false, partial: true, stateSaved: false, retryable: true, changed, remaining: 0, message: '标签已合并到笔记，但保存状态失败：' + (error?.message || error), warnings: ['状态保存失败：重启后标签索引可能不一致'] }
    }
    logger.log('tags.merge from=' + JSON.stringify(source) + ' to=' + JSON.stringify(target) + ' changed=' + changed)
    const warnings = []
    if (skipped > 0) warnings.push('有 ' + skipped + ' 条旧记录没有笔记路径，已跳过')
    try {
      const result = await rebuildKnowledgePages()
      if (result.partial) warnings.push(pageWarning(result.pageIssues))
    } catch (error) {
      logger.log('tags.merge.rebuild.error msg=' + (error?.message || error))
      warnings.push('知识库页面重建失败：' + (error?.message || error))
    }
    return { ok: true, changed, warnings, message: '已把「' + source + '」合并到「' + target + '」，更新 ' + changed + ' 篇笔记' + (warnings.length ? '（有警告）' : '') }
  }

  /** 局部更新未检查到的页面保留上次提醒。只在提醒发生变化时通知前端。 */
  function reportPageIssues(issues = [], keep) {
    if (!issues.length && !pageIssues.length) return
    // 同一文件可能对应两个重名学科，局部重建的新提示替换该路径的旧提示。
    const refreshed = new Set(issues.filter(item => item.subject).map(item => manualPathKey(item.relPath)))
    const retained = keep ? pageIssues.filter(item => keep(item) && !(item.subject && refreshed.has(manualPathKey(item.relPath)))) : []
    const next = [...retained, ...issues]
    const previous = new Map(pageIssues.map(item => [item.relPath, item.code]))
    pageIssues = next
    if (next.length === previous.size && next.every(item => previous.get(item.relPath) === item.code)) return
    if (issues.length) emit('pages-warning', { message: pageWarning(issues) })
    else emit('pages-checked', {})
  }

  /** 串行写知识库页面，快照在轮到本次写入时生成。 */
  function rebuildKnowledgePages({ manualSubjects, allowStorageCheckRebuild = false } = {}) {
    const next = pageUpdates.then(async () => {
      if (readOnly && !(allowStorageCheckRebuild && readOnlyReason === 'storage-checking')) return { ok: false, message: readOnlyMessage }
      if (vaultGuard.isBlocked()) return { ok: false, message: VAULT_HINT }
      await ensureVaultDirs({ vaultPath, noteRoot: config.noteRoot, stateDir: config.stateDir })
      const result = await rebuildPages({
        vaultPath, noteRoot: config.noteRoot, state, layout: config.noteLayout, manualSubjects,
        log: line => logger.log(line),
      })
      const selected = manualSubjects && new Set(manualSubjects)
      reportPageIssues(result.pageIssues, item => selected && item.subject && !selected.has(item.subject))
      return { ok: true, ...result }
    })
    pageUpdates = next.catch(() => {})
    return next
  }

  async function updateChangedPages() {
    if (!changedSubjects.size) return ''
    const manualSubjects = [...changedSubjects]
    changedSubjects.clear()
    try {
      const result = await rebuildKnowledgePages({ manualSubjects })
      if (result.ok) return pageWarning(result.pageIssues)
      throw new Error(result.message)
    } catch (error) {
      for (const subject of manualSubjects) changedSubjects.add(subject)
      const warning = '笔记已保存，知识库页面更新失败：' + (error?.message || error)
      logger.log('rebuild.pages.error ' + warning)
      emit('pages-warning', { message: warning })
      return warning
    }
  }

  /** 最近的失败记录（面板展示用） */
  function getFailures(limit = 20) {
    return listFailures(state, limit)
  }

  async function getSnapshot() {
    const status = await buildStatus()
    const history = getHistory()
    const pending = listPendingCandidates({ limit: 20, offset: 0 })
    return {
      status,
      config: getSafeConfig(),
      history,
      pendingCandidates: pending.items,
      pendingCount: pending.count,
      pendingHasMore: pending.hasMore,
      duplicateVideos: findDuplicateVideos(history),
      reviews: getReviews(history),
      events: recentEvents.slice(-40),
    }
  }

  // ---- 工具：状态 ----
  ctx.effect(() => ctx.tools.register({
    name: 'course_map_status',
    description: '查看「拾影」的运行状态：是否启用、Obsidian vault、学科与视频数、最近错误、mnemon 状态。',
    parameters: { type: 'object', properties: {} },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' }, enabled: { type: 'boolean' },
          polling: { type: 'boolean' }, pollIntervalMs: { type: 'integer' }, readOnly: { type: 'boolean' },
          outputDir: { type: 'string' }, vaultPath: { type: 'string' }, noteRoot: { type: 'string' },
          vault: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' }, code: { type: 'string' }, detail: { type: 'string' }, hint: { type: 'string' }, blocked: { type: 'boolean' }, checkedAt: { type: 'integer' } }, required: ['ok', 'code'] },
          lastTitle: { type: 'string' }, lastRunAt: { type: 'integer' },
          lastError: { type: 'string' }, mnemonReady: { type: 'boolean' },
          subjects: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { subject: { type: 'string' }, videos: { type: 'integer' } }, required: ['subject', 'videos'] } },
          message: { type: 'string' },
        },
        required: ['ok'],
      },
      render: (_a, v) => [{ type: 'text', text: v.message ?? '' }],
    },
    async execute() {
      return await buildStatus()
    },
  }), 'seen-core: status tool')

  // ---- 工具：手动扫描 ----
  ctx.effect(() => ctx.tools.register({
    name: 'course_map_scan',
    description: '立即执行一次视频检测与知识地图生成（绕过轮询间隔）；可传 title 或 url 直接指定视频，force 可重新生成已处理视频。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '可选：视频标题（跳过前台窗口读取）' },
        url: { type: 'string', description: '可选：B站视频 URL 或 BV 号（优先使用，可直接命中 bvid）' },
        force: { type: 'boolean', description: '可选：强制重新生成已处理视频（覆盖前备份旧笔记）' },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: { ok: { type: 'boolean' }, message: { type: 'string' }, subject: { type: 'string' }, notePath: { type: 'string' } },
        required: ['ok'],
      },
      render: (_a, v) => [{ type: 'text', text: v.message ?? '' }],
    },
    async execute(args) {
      if (!config.enabled) return { ok: false, message: 'Agent 未启用（config.enabled=false）' }
      if (readOnly) return { ok: false, message: readOnlyMessage }
      let title = typeof args?.title === 'string' ? args.title.trim() : ''
      let url = typeof args?.url === 'string' ? args.url.trim() : ''
      if (!title && !url) {
        const fg = await observeForeground(config)
        if (!fg || !isBrowserName(fg.app, config)) return { ok: false, message: '前台不是浏览器/视频客户端（' + (fg?.app || '未知') + '）：' + (fg?.title || '') }
        title = cleanTitle(fg.title)
        url = fg.url || ''
      }
      return scan({ title, url, force: Boolean(args?.force) })
    },
  }), 'seen-core: scan tool')

  // ---- 工具：诊断 ----
  ctx.effect(() => ctx.tools.register({
    name: 'course_map_check',
    description: '诊断拾影 的运行前提：macOS 前台窗口权限、Obsidian vault、状态目录、mnemon CLI、B站接口、LLM 模型解析。',
    parameters: { type: 'object', properties: {} },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          checks: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { id: { type: 'string' }, ok: { type: 'boolean' }, detail: { type: 'string' } }, required: ['id', 'ok', 'detail'] } },
          message: { type: 'string' },
        },
        required: ['ok'],
      },
      render: (_a, v) => [{ type: 'text', text: v.message ?? '' }],
    },
    async execute() {
      const checks = []
      const add = (id, label, ok, detail) => checks.push({ id, label, ok: Boolean(ok), detail: String(detail || '') })
      add('platform', '运行环境', process.platform === 'darwin' || process.platform === 'win32', process.platform + ' ' + process.arch)
      let fg = null
      try { fg = await observeForeground(config) } catch (e) { fg = { error: String(e?.message || e) } }
      let fgOk = Boolean(fg && (fg.title || fg.url) && !fg.error)
      let fgDetail = fg ? ('app=' + (fg.app || '?') + ' source=' + (fg.source || '?') + ' title=' + (fg.title || '') + (fg.error ? ' error=' + fg.error : '')) : '无法读取'
      if (process.platform === 'darwin') {
        try {
          const perm = await probeDarwinPermission()
          if (perm.ok) {
            fgOk = true
            fgDetail = perm.detail + '；当前前台=' + (fg?.app || '?') + '（非浏览器时插件会静默）'
          } else {
            fgOk = false
            fgDetail = perm.detail
          }
        } catch (e) {
          fgOk = false
          fgDetail = '权限探测失败：' + String(e?.message || e)
        }
      }
      add('foreground', '读取浏览器窗口', fgOk, fgDetail)
      const vaultState = vaultGuard.status()
      add('vault', 'Obsidian 笔记库', vaultState.ok, vaultState.ok ? vaultPath + ' → ' + outputDir : vaultState.code + '：' + VAULT_HINT)
      let stateOk = false
      try { ensureDir(config.stateDir); stateOk = existsSync(config.stateDir) } catch { stateOk = false }
      add('state', '数据目录', stateOk, config.stateDir)
      let mnemonPath = null
      try { mnemonPath = await findMnemon(config) } catch { mnemonPath = null }
      add('mnemon', '记忆库（可选）', Boolean(mnemonPath), mnemonPath || '未找到 mnemon CLI（可配置 mnemonBin）')
      const ytdlpPath = findYtDlp(config)
      add('ytdlp', 'yt-dlp（B站字幕 / YouTube 解析）', Boolean(ytdlpPath), ytdlpPath || '未安装：首次处理视频时会自动下载到 ~/.seen/bin（也可 brew install yt-dlp）')
      const chromePath = findChrome(config)
      const ffmpegPath = findFfmpeg(config)
      const whisperPath = findWhisperCli(config)
      const whisperModel = findWhisperModel(config)
      add('douyin-chrome', '抖音解析所需的 Chrome', Boolean(chromePath), chromePath || '未找到 Chrome（抖音页面解析需要）')
      add('ffmpeg', 'ffmpeg（音频预处理）', Boolean(ffmpegPath), ffmpegPath || '未安装：首次需要时自动下载到 ~/.seen/bin（也可 brew install ffmpeg）')
      add('whisper-cli', 'whisper-cli（本地语音转写）', Boolean(whisperPath), whisperPath || '未安装：运行 brew install whisper.cpp（官方没有预编译包）')
      add('whisper-model', 'Whisper 模型（B站 / 抖音 / YouTube 无字幕）', Boolean(whisperModel), whisperModel || '未安装：在下方按推荐选择一个下载（推荐 Large v3 Turbo）')
      let biliOk = false
      let biliDetail = ''
      try {
        const res = await fetch('https://api.bilibili.com/x/frontend/finger/spi', { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36' } })
        const j = await res.json()
        biliOk = res.ok && j?.code === 0
        biliDetail = 'HTTP ' + res.status + ' code=' + (j?.code ?? '?')
      } catch (e) { biliDetail = String(e?.message || e) }
      add('bilibili', 'B站接口', biliOk, biliDetail)
      let ytCheck = { ok: false, detail: '未找到 yt-dlp（可运行 brew install yt-dlp 安装）' }
      if (ytdlpPath) {
        try { ytCheck = await probeYoutube(config) } catch (e) { ytCheck = { ok: false, detail: String(e?.message || e) } }
      }
      add('youtube', 'YouTube 网络', ytCheck.ok, ytCheck.detail || '无法访问 YouTube')
      let model = null
      try { model = resolveModel(ctx, config) } catch { model = null }
      add('llm', '模型服务', Boolean(model), model ? model.provider + '/' + model.model : '无法解析模型')
      const failed = checks.filter((c) => !c.ok)
      const message = failed.length === 0
        ? '一切正常'
        : '有 ' + failed.length + ' 项需要处理：' + '\n' + failed.map((c) => '· ' + c.label + '：' + c.detail).join('\n')
      return { ok: failed.length === 0, checks, message }
    },
  }), 'seen-core: check tool')

  // ---- 轮询定时器 ----
  ctx.effect(() => {
    ready.then(() => {
      if (disposed) return
      if (readOnly) {
        logger.log('readonly reason=' + readOnlyReason)
        emit('status', { polling: false, pollIntervalMs: config.pollIntervalMs, readOnly, readOnlyReason })
      } else if (config.autoStart) start()
    })
    return () => {
      disposed = true
      stop()
      if (lock.ok) releaseInstanceLock(lockPath)
    }
  }, 'seen-core: poll timer')

  logger.log('apply pollIntervalMs=' + config.pollIntervalMs + ' autoStart=' + config.autoStart + ' vault=' + vaultPath + ' noteRoot=' + config.noteRoot + ' mnemon=' + config.enableMnemon + (readOnly ? ' readonly' : ''))

  /** 当前 vault 访问状态。 */
  function getVaultStatus() {
    return vaultGuard.status()
  }

  /** 用一次探测结果覆盖 vault 状态（服务端探针调用）。 */
  function setVaultAccess(result) {
    return vaultGuard.apply(result)
  }

  /** 重新探测 vault 权限；成功则补齐目录。 */
  async function reprobeVault() {
    const drained = await drainVaultQueue({ timeoutMs: 2000 })
    if (!drained.ok) {
      const status = vaultGuard.status()
      return {
        ...status,
        ok: false,
        blocked: true,
        code: 'vault-queue-stuck',
        detail: '上一次 vault 操作仍未结束，已保持只读；请重启应用后再试',
        hint: VAULT_HINT,
      }
    }
    const result = await probeVaultAccess(vaultPath)
    vaultGuard.apply(result)
    if (result.ok) {
      await schedulePendingRecovery()
      if (!readOnly) await updateChangedPages()
    } else if (!fixedReason) {
      if (started) stop()
      setProtection('storage-unavailable')
    }
    return vaultGuard.status()
  }

  function knowledgeDiffFail(code, message, extra = {}) {
    return { ok: false, code, message, error: message, ...extra }
  }

  function knowledgeDiffBlockedMessage() {
    const status = vaultGuard.status()
    return 'vault 不可访问（' + status.code + '）' + (status.detail ? '：' + status.detail : '')
  }

  async function readKnowledgeDiffSource(relPath) {
    try {
      const result = await readVaultText({ vaultPath, relPath })
      if (!result?.ok) return { ok: false, message: result?.error || ('无法读取：' + relPath) }
      return { ok: true, text: result.text }
    } catch (error) {
      return { ok: false, message: error?.message || String(error) }
    }
  }

  async function knowledgeDiff(input = {}, legacyPrevious) {
    activeComparisons++
    try { return await generateKnowledgeDiff(input, legacyPrevious) }
    finally { activeComparisons-- }
  }

  async function generateKnowledgeDiff(input, legacyPrevious) {
    if (readOnly) return knowledgeDiffFail('read-only', readOnlyMessage || String(getSafeConfig().readOnlyMessage || ''))
    const body = typeof input === 'string' ? { notePath: input, previousNotePath: legacyPrevious } : input
    if (!body || typeof body !== 'object' || Array.isArray(body)) return knowledgeDiffFail('invalid-input', '请选择要对照的两篇笔记')
    const notePath = typeof body.notePath === 'string' ? body.notePath.trim() : ''
    const previousNotePath = typeof body.previousNotePath === 'string' ? body.previousNotePath.trim() : ''
    if (!notePath || !previousNotePath) return knowledgeDiffFail('invalid-input', '请选择要对照的两篇笔记')
    if (notePath === previousNotePath) return knowledgeDiffFail('same-note', '请选择另一篇相关笔记')
    if (vaultGuard.isBlocked()) return knowledgeDiffFail('vault-blocked', knowledgeDiffBlockedMessage(), { blocked: true })

    let hydrated
    try {
      hydrated = await study.hydratedRows(getHistory())
    } catch (error) {
      return knowledgeDiffFail('vault-blocked', error?.message || knowledgeDiffBlockedMessage(), { blocked: true })
    }
    const currentRow = hydrated.find((row) => row.notePath === notePath)
    if (!currentRow) return knowledgeDiffFail('note-not-found', '没有找到这篇笔记')
    const previousRow = hydrated.find((row) => row.notePath === previousNotePath)
    if (!previousRow) return knowledgeDiffFail('previous-note-not-found', '没有找到要对照的旧笔记')
    const view = hydrated.find((row) => row.notePath === notePath) || currentRow
    const candidates = knowledgeDiffCandidates(view, hydrated)
    if (!candidates.some((row) => row.notePath === previousNotePath)) return knowledgeDiffFail('not-related', '这篇笔记不在相关笔记候选中')

    const [currentSource, previousSource] = await Promise.all([readKnowledgeDiffSource(currentRow.notePath), readKnowledgeDiffSource(previousRow.notePath)])
    if (!currentSource.ok) return knowledgeDiffFail('vault-blocked', currentSource.message, { blocked: true })
    if (!previousSource.ok) return knowledgeDiffFail('vault-blocked', previousSource.message, { blocked: true })
    const currentManaged = managedText(currentSource.text)
    const previousManaged = managedText(previousSource.text)
    if (currentManaged.length + previousManaged.length > KNOWLEDGE_DIFF_MAX_SOURCE) {
      return knowledgeDiffFail('input-too-large', '两篇笔记的自动整理正文过长，请选择较短的旧笔记')
    }

    const prompt = buildKnowledgeDiffPrompt({ currentTitle: currentRow.title || notePath, previousTitle: previousRow.title || previousNotePath, currentText: currentManaged, previousText: previousManaged })
    const onStats = (record) => {
      const event = { ...record, at: Date.now() }
      taskStatsEvents.push(event)
      if (taskStatsEvents.length > 200) taskStatsEvents.shift()
      try { emit('stats', event) } catch { /* 统计事件监听失败不影响主流程 */ }
    }
    let response
    try {
      response = await callLlm(ctx, config, { system: prompt.system, messages: prompt.messages, maxTokens: 2000, disableThinking: true, signal: undefined, onStats, stage: 'knowledge-diff' })
    } catch (error) {
      logger.log('knowledge-diff.model.failed ' + String(error?.code || error?.name || 'error'))
      return knowledgeDiffFail('knowledge-diff-model-failed', '模型暂时无法生成知识对照')
    }

    const currentNoteId = currentRow.noteId || noteKey(currentRow)
    const previousNoteId = previousRow.noteId || noteKey(previousRow)
    const valid = validateKnowledgeDiff(response, { currentText: currentManaged, previousText: previousManaged, currentNoteId, previousNoteId })
    if (!valid.ok) return knowledgeDiffFail('knowledge-diff-invalid-json', '模型返回的知识对照格式无效')
    if (!valid.items.length) return { ok: true, generated: false, reason: 'no-evidence', items: [], reportPath: null, dropped: valid.dropped }

    const currentHash = digest(currentManaged)
    const previousHash = digest(previousManaged)
    const fingerprint = knowledgeDiffFingerprint({ version: 1, currentNoteId, previousNoteId, currentHash, previousHash, items: valid.items })
    const reportPath = knowledgeDiffRelPath({ noteRoot: config.noteRoot, fingerprint })
    const report = renderKnowledgeDiffReport({ currentTitle: currentRow.title || notePath, previousTitle: previousRow.title || previousNotePath, currentNotePath: notePath, previousNotePath, createdAt: new Date().toISOString(), items: valid.items, currentText: currentManaged, previousText: previousManaged })
    const result = { ok: true, generated: true, reused: false, reportPath, dropped: valid.dropped, items: valid.items }

    let writeResult
    try {
      writeResult = await storage.writeReport(() =>
        writeVaultText({ vaultPath, relPath: reportPath, content: report, expectedText: null }))
    } catch (error) {
      if (readOnly || disposed) return knowledgeDiffFail('read-only', readOnlyMessage || '当前不可写，请核对设备和清单')
      if (vaultGuard.isBlocked()) return knowledgeDiffFail('vault-blocked', knowledgeDiffBlockedMessage(), { blocked: true })
      if (error?.code === 'EEXIST') {
        try {
          const existing = await readVaultText({ vaultPath, relPath: reportPath })
          if (existing?.ok && knowledgeDiffReportComparable(existing.text) === knowledgeDiffReportComparable(report)) return { ...result, reused: true }
          if (!existing?.ok) return knowledgeDiffFail('knowledge-diff-write-failed', '知识对照报告写入失败')
        } catch (readError) {
          if (readError?.vaultBlocked) return knowledgeDiffFail('vault-blocked', readError.message, { blocked: true })
        }
        return knowledgeDiffFail('knowledge-diff-report-conflict', '同位置已有内容不一致的知识对照报告')
      }
      if (error?.vaultBlocked) return knowledgeDiffFail('vault-blocked', error.message || knowledgeDiffBlockedMessage(), { blocked: true })
      return knowledgeDiffFail('knowledge-diff-write-failed', '知识对照报告写入失败')
    }
    if (!writeResult?.ok) return knowledgeDiffFail('knowledge-diff-write-failed', '知识对照报告写入失败')
    return result
  }

  const study=createStudy({state,config,ctx,vaultPath,versions,persistState,getHistory,readOnly:()=>readOnly,blocked:()=>vaultGuard.isBlocked(),
    rebuild:rebuildKnowledgePages,
    onCaptureChange: allowed => allowed ? schedulePoll() : pauseSampling(),
    submit:localEdit=>studyEditQueue.submit({localEdit, action:studyCallContext.getStore()?.action || 'local-edit', args:studyCallContext.getStore()?.args || {}}),
    repair:(row,part)=>part==='summary'?resummarizeNote(row):processQueue.submit({...row,repairPart:part,refresh:true,force:true,previousNotePath:row.notePath})})
  vaultGuard.onChange(() => study.invalidateMenu())
  const store = (action, task) => (...args) => readOnly ? task(...args) : storage.run(action, args[0] || {}, () => task(...args))

  const collectionStore = createCollectionPreviewStore({
    now: typeof collectionDeps.now === 'function' ? collectionDeps.now : undefined,
  })
  const collectionSubmitting = new Map()

  function collectionStatusedItems(record) {
    const history = typeof collectionDeps.getHistory === 'function' ? collectionDeps.getHistory() : getHistory()
    const removed = Array.isArray(collectionDeps.removed) ? collectionDeps.removed : Object.values(state.removed || {})
    const listTasks = typeof collectionDeps.listTasks === 'function' ? collectionDeps.listTasks() : processQueue.listTasks()
    return annotateCollectionItems(record.items, {
      history,
      removed,
      listTasks,
      keyOf: item => identifyInput({ url: item.url, source: item.source }).key,
    })
  }

  function collectionPagePayload(record, info) {
    const all = collectionStatusedItems(record)
    const start = (info.page - 1) * info.pageSize
    return {
      ok: true,
      previewId: record.previewId,
      source: record.source,
      title: record.title,
      sourceUrl: record.sourceUrl,
      total: record.total,
      page: info.page,
      pageSize: info.pageSize,
      totalPages: info.totalPages,
      hasMore: info.hasMore,
      expiresAt: record.expiresAt,
      items: all.slice(start, start + info.pageSize),
    }
  }

  async function collectionPreview(input) {
    try {
      const parsed = parseCollectionInput(input?.url)
      if (!parsed.ok) return parsed
      let built
      try {
        if (parsed.source === 'bilibili') {
          const fetchViewFn = typeof collectionDeps.fetchView === 'function' ? collectionDeps.fetchView : fetchView
          const view = await fetchViewFn(parsed.bvid, 1, { signal: collectionDeps.signal })
          built = buildBilibiliCollection(view, { bvid: parsed.bvid, sourceUrl: parsed.sourceUrl })
        } else {
          const fetchPlaylist = typeof collectionDeps.fetchYoutubePlaylist === 'function' ? collectionDeps.fetchYoutubePlaylist : fetchYoutubePlaylist
          const playlist = await fetchPlaylist(parsed.playlistId, { signal: collectionDeps.signal })
          built = buildYoutubeCollection(playlist, { sourceUrl: parsed.sourceUrl })
        }
      } catch {
        return collectionError('collection-fetch-failed')
      }
      if (!built?.ok) return built
      const record = collectionStore.put({ source: built.source, title: built.title, sourceUrl: built.sourceUrl, items: built.items })
      const info = collectionPageInfo(record.total, 1, COLLECTION_PAGE_SIZE_DEFAULT)
      if (!info.ok) return collectionError('collection-internal')
      return collectionPagePayload(record, info)
    } catch {
      return collectionError('collection-internal')
    }
  }

  async function collectionPreviewPage(input) {
    try {
      const record = collectionStore.get(typeof input?.previewId === 'string' ? input.previewId : '')
      if (!record) return collectionError('collection-preview-expired')
      const info = collectionPageInfo(record.total, input?.page, input?.pageSize)
      if (!info.ok) return info
      return collectionPagePayload(record, info)
    } catch {
      return collectionError('collection-internal')
    }
  }

  async function collectionEnqueue(input) {
    if (readOnly) return collectionError('read-only', readOnlyMessage)
    try {
      const record = collectionStore.get(typeof input?.previewId === 'string' ? input.previewId : '')
      if (!record) return collectionError('collection-preview-expired')
      const validated = normalizeCollectionIndexes(input?.indexes, record.total)
      if (!validated.ok) return validated
      const sorted = validated.indexes
      const statused = collectionStatusedItems(record)
      const byIndex = new Map(statused.map(item => [item.index, item]))
      const reserved = collectionSubmitting.get(record.previewId) || new Set()
      const blocked = sorted.map(index => byIndex.get(index))
        .filter(item => item && (item.status !== 'new' || reserved.has(item.index)))
        .map(item => ({ index: item.index, status: item.status === 'new' ? 'queued' : item.status }))
      if (blocked.length) return { ...collectionError('collection-entry-unavailable'), blocked }
      const claimed = new Set(reserved)
      for (const index of sorted) claimed.add(index)
      collectionSubmitting.set(record.previewId, claimed)
      const accepted = []
      let stopped = null
      let cursor = 0
      try {
        for (; cursor < sorted.length; cursor++) {
          const index = sorted[cursor]
          const item = byIndex.get(index)
          const result = await controller.enqueueTask({ url: item.url, title: item.title, source: item.source })
          if (result?.code === 'queue-full') { stopped = 'queue-full'; break }
          if (!result || result.ok === false || !result.taskId) throw new Error('collection enqueue failed')
          accepted.push({ index, identity: item.identity, title: item.title, taskId: result.taskId })
        }
      } finally {
        const left = collectionSubmitting.get(record.previewId)
        if (left) {
          for (const index of sorted) left.delete(index)
          if (!left.size) collectionSubmitting.delete(record.previewId)
        }
      }
      const remainingIndexes = stopped ? sorted.slice(cursor) : []
      return { ok: true, acceptedCount: accepted.length, accepted, remainingIndexes, stopped }
    } catch {
      return collectionError('collection-internal')
    }
  }

  const controller = {
    storage: storage.api,
    saveWeeklyReview: store('weekly', ({ label, markdown }) => {
      if (readOnly) throw new Error(readOnlyMessage)
      return writeWeeklyReview({ label, markdown, vaultPath, noteRoot: config.noteRoot })
    }),
    study: {
      ...study,
      write(action, args) {
        if (['grade', 'feedback', 'alias'].includes(action))
          return storage.run(action, args, draft => study.write(action, args, draft), true)
        if (['comparison', 'save-recap'].includes(action))
          return storage.run(action, args, () => study.write(action, args))
        return studyCallContext.run({ action, args: args || {} }, () => study.write(action, args))
      },
    },
    knowledgeDiff,
    ready,
    start,
    stop,
    setPollInterval,
    setNoteLayout,
    setEditorPass,
    setMnemonEnabled(value) {
      config.enableMnemon = Boolean(value)
    },
    setModel({ provider, model, fallbackModel }) {
      config.provider = provider
      config.model = model
      config.fallbackModel = fallbackModel || null
    },
    getVaultStatus,
    setVaultAccess,
    reprobeVault,
    scan,
    scanBatch,
    retryFailure,
    refreshHistory,
    resummarizeNote,
    setNoteType: store('setNoteType', setNoteType),
    rebuildKnowledgePages: store('rebuildKnowledgePages', rebuildKnowledgePages),
    getReviews,
    recordReview: store('recordReview', recordReview),
    askLibrary,
    excludedPaths,
    renameTag: store('renameTag', renameTag),
    getFailures,
    getStatus: buildStatus,
    getSnapshot,
    getHistory,
    listPendingCandidates,
    confirmPending,
    ignorePending: store('ignorePending', ignorePending),
    getConfig: getSafeConfig,
    getEvents: () => recentEvents.slice(-40),
    collectionPreview,
    collectionPreviewPage,
    collectionEnqueue,
    enqueueTask: (input) => readOnly ? { ok: false, message: readOnlyMessage } : processQueue.enqueue(input),
    cancelTask: (taskId) => processQueue.cancel(taskId),
    getTask: (taskId) => processQueue.getTask(taskId),
    listTasks: () => processQueue.listTasks(),
    getStatsEvents: () => taskStatsEvents.slice(),
    getLastForeground: () => state.lastForeground ? { ...state.lastForeground, isBrowser: isBrowserName(state.lastForeground.app, config) } : null,
    onEvent,
    isReadOnly: () => readOnly,
    isStarted: () => started,
  }
  if (config.exposeController) return controller
}
