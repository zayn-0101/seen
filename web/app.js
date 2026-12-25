/* global EventSource */
import { renderMarkdown } from './markdown.js'
import { setupStorage } from './storage.js'
import { setupAppearance } from './appearance.js'

const $ = (id) => document.getElementById(id)
const state = {
  snapshot: null,
  history: [],
  summary: null,
  events: [],
  lastPollAt: 0,
  lastForegroundKey: '',
  processingStarted: 0,
  stageLabel: '',
  eventSource: null,
  pending: [],
  pendingCount: 0,
  pendingHasMore: false,
  tasks: new Map(),
  taskStats: new Map(),
  taskNotice: null,
  taskNotified: new Set(),
}

const busyState = { scan: 0, refresh: false }
let collectionImportUi = null

const CONTENT_TYPE_OPTIONS = [
  { id: 'tutorial', label: '教程' },
  { id: 'opinion', label: '观点' },
  { id: 'science', label: '科普' },
  { id: 'review', label: '评测' },
  { id: 'interview', label: '访谈' },
  { id: 'documentary', label: '纪录片' },
  { id: 'course', label: '课程' },
  { id: 'other', label: '其他' },
]

const ICONS = {
  foreground: '观察前台',
  stable: '发现新视频',
  detected: '开始处理',
  fetching: '抓取内容',
  content: '内容已抓取',
  classified: '分类完成',
  transcript: '字幕就绪',
  progress: '处理进度',
  summarizing: '生成总结',
  summarized: '总结完成',
  saved: '已保存笔记',
  skipped: '已跳过',
  pending: '待确认',
  'pending-resolved': '待确认已处理',
  'pending-failed': '待确认失败',
  'pending-full': '待确认已满',
  error: '处理失败',
  status: '轮询状态',
}

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined && text !== null) node.textContent = String(text)
  return node
}

function formatClock(ts) {
  if (!ts) return '尚未轮询'
  try {
    return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  } catch {
    return ''
  }
}

function formatDate(ts) {
  if (!ts) return ''
  try {
    return new Date(ts).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
  } catch { return '' }
}

function extractBvid(url) {
  const match = String(url || '').match(/(BV[0-9A-Za-z]{10})/)
  return match ? match[1] : ''
}

function extractBangumiEpId(url) {
  const match = String(url || '').match(/\/bangumi\/play\/ep(\d{1,12})(?![0-9])/i) ||
    String(url || '').match(/b23\.tv\/ep(\d{1,12})(?![0-9])/i)
  return match ? match[1] : ''
}

function extractDouyinId(url) {
  const match = String(url || '').match(/(?:[?&](?:modal_id|aweme_id)=|\/video\/)(\d{10,})/)
  return match ? match[1] : ''
}

// 只用于展示：判断当前前台页面是不是抖音精选（/jingxuan）。真正是否处理由引擎决定。
function isDouyinJingxuanUrl(value) {
  try {
    const raw = String(value || '').trim()
    if (!raw) return false
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'https://' + raw)
    const host = url.hostname.toLowerCase()
    const isDouyin = host === 'douyin.com' || host.endsWith('.douyin.com') ||
      host === 'iesdouyin.com' || host.endsWith('.iesdouyin.com')
    if (!isDouyin) return false
    return /^\/jingxuan(?:\/|$)/i.test(url.pathname)
  } catch {
    return false
  }
}

function extractYoutubeId(url) {
  const match = String(url || '').match(/(?:[?&]v=|\/shorts\/|\/embed\/|\/live\/|youtu\.be\/)([A-Za-z0-9_-]{11})/)
  return match ? match[1] : ''
}

function platformLabel(source) {
  if (source === 'douyin') return '抖音精选'
  if (source === 'bilibili') return 'B站'
  if (source === 'youtube') return 'YouTube'
  return ''
}

function setPill(node, text, tone, title) {
  const clickable = node.classList.contains('pill-button') ? ' pill-button' : ''
  node.textContent = text
  node.className = 'pill ' + (tone || 'neutral') + clickable
  if (title) node.title = title
}

function showToast(message, stay = false) {
  const toast = $('toast')
  // 原生模态框位于页面顶层。提示放入当前弹窗，才不会被遮罩挡住。
  const host = $('settingsDialog').open ? $('settingsDialog') : document.querySelector('dialog[open]') || document.body
  if (toast.parentElement !== host) host.append(toast)
  $('toastText').textContent = String(message || '')
  toast.classList.add('show')
  clearTimeout(showToast.timer)
  if (!stay) showToast.timer = setTimeout(hideToast, 4200)
}

function hideToast() {
  clearTimeout(showToast.timer)
  $('toast').classList.remove('show')
}

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('close', () => {
    if (!dialog.contains($('toast'))) return
    hideToast()
    document.body.append($('toast'))
  })
}
$('dismissToast').addEventListener('click', hideToast)

function renderConnection(connected) {
  $('connectionDot').className = 'sidebar-dot ' + (connected ? 'online' : 'offline')
  $('connectionLabel').textContent = connected ? '本地服务已连接' : '服务连接中断'
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    const detail = data && (data.error || data.result?.message || data.message)
    const error = new Error(detail || ('HTTP ' + res.status))
    error.data = data
    error.status = res.status
    throw error
  }
  return data
}

function readOnlyDetail(status = {}) {
  const missingCount = Number(state.snapshot?.storage?.missingNotesCount) || 0
  if (status.readOnlyReason === 'storage-archive' && missingCount > 0) {
    return {
      label: missingCount + ' 篇笔记暂时找不到 · 点此核对',
      title: '请打开「设置 → 数据与恢复」，检查笔记是否改名、移动或尚未同步',
    }
  }
  if (status.readOnlyReason?.startsWith('storage-')) {
    return { label: '只读 · 请核对笔记库', title: status.readOnlyMessage || '请打开设置中的「数据与恢复」' }
  }
  if (status.readOnlyReason === 'state-unreadable') {
    return { label: '只读（状态文件无法读取）', title: '请检查 state.json 的权限或从备份恢复，然后重启拾影' }
  }
  if (status.readOnlyReason === 'lock-write-failed') {
    return { label: '只读（实例锁写入失败）', title: '无法写入实例锁：请检查 ~/.seen 目录权限' }
  }
  if (status.readOnlyReason === 'lock-stale-unlink-failed') {
    return { label: '只读（旧实例锁无法清理）', title: '旧实例锁无法清理：请检查 ~/.seen 目录权限' }
  }
  return { label: '另一个实例占用中', title: '另一个 Seen 实例正在运行并持有状态锁' }
}

// 只读与忙碌态的唯一刷新入口：任何异步任务结束时都重新计算，避免 finally 误解禁只读按钮。
function refreshControlStates() {
  const readonly = Boolean(state.snapshot?.status?.readOnly)
  const scanning = busyState.scan > 0
  for (const id of ['manualUrl', 'interval', 'saveInterval', 'noteLayout', 'settingsEditorPass']) {
    const node = $(id)
    if (node) node.disabled = readonly
  }
  for (const id of ['scan', 'scanForce']) {
    const node = $(id)
    if (node) node.disabled = readonly || scanning
  }
  const submit = $('settingsForm')?.querySelector('[type=submit]')
  if (submit) submit.disabled = readonly
  const reprocess = $('reprocess')
  if (reprocess) {
    reprocess.disabled = readonly || busyState.refresh
    reprocess.textContent = busyState.refresh ? '重刷中…' : '重刷历史'
  }
  const hint = $('urlHint')
  if (hint) hint.textContent = readonly
    ? '当前只能浏览，收录和修改设置已暂停。'
    : '支持 B 站、YouTube 和抖音精选页，每行一个链接。'
  collectionImportUi?.refresh?.()
  renderToggle()
  if (modelLoaded) {
    const mnemon = $('mnemonToggle')
    if (mnemon && settingsState.mnemonAvailable) mnemon.disabled = Boolean(settingsState.mnemonDisabled || readonly)
  }
}

function renderToggle() {
  const status = state.snapshot?.status || {}
  const button = $('toggle')
  const label = $('toggleLabel')
  const readonly = Boolean(status.readOnly)
  const readonlyInfo = readOnlyDetail(status)
  button.disabled = readonly
  const manual = status.today?.capture === false
  if (manual) button.removeAttribute('aria-pressed')
  else button.setAttribute('aria-pressed', status.polling ? 'true' : 'false')
  label.textContent = readonly ? '只读' : manual ? '仅手动' : status.polling ? '轮询中' : '已暂停'
  button.title = readonly ? readonlyInfo.title : manual ? '修改收录偏好' : status.polling ? '点击暂停轮询' : '点击开始轮询'
  const pill = $('readonlyPill')
  pill.classList.toggle('hidden', !readonly)
  if (readonly) {
    pill.textContent = readonlyInfo.label
    pill.title = readonlyInfo.title
    pill.onclick = status.readOnlyReason?.startsWith('storage-') || status.readOnlyReason === 'state-unreadable' ? openSettings : null
  }
  const pollState = $('pollState')
  pollState.textContent = readonly ? '只读' : manual ? '仅手动' : status.polling ? '轮询中' : '已停止'
  pollState.className = 'state ' + (!readonly && !manual && status.polling ? 'running' : 'stopped')
  const interval = Math.round((status.pollIntervalMs || 15000) / 1000)
  if (document.activeElement !== $('interval')) $('interval').value = String(interval)
  $('intervalHint').textContent = manual ? '仅手动收录，不采集前台窗口' : '每 ' + interval + ' 秒观察一次前台浏览器'
}

function renderForeground(fg) {
  const box = $('foreground')
  box.replaceChildren()
  state.lastPollAt = fg?.at || state.lastPollAt || Date.now()
  $('lastPoll').textContent = formatClock(state.lastPollAt)

  if (!fg || (!fg.app && !fg.title)) {
    box.className = 'foreground empty'
    box.append(el('div', 'empty-icon', '◌'))
    const copy = el('div')
    copy.append(el('strong', '', '等待浏览器'), el('p', '', '在 Chrome 打开一个 B站 / 抖音精选 / YouTube 视频页，保持前台约 30 秒。'))
    box.append(copy)
    return
  }

  box.className = 'foreground'
  const icon = el('div', 'empty-icon', fg.isBrowser ? '◉' : '◌')
  const body = el('div')
  const title = fg.title || '（无窗口标题）'
  body.append(el('strong', 'fg-title', title))
  const path = [fg.app || '未知应用', fg.isBrowser ? '浏览器' : '非浏览器', fg.source || 'none'].join(' · ')
  body.append(el('p', '', path))

  const meta = el('div', 'fg-meta')
  const bvid = extractBvid(fg.url)
  const bangumiEpId = extractBangumiEpId(fg.url)
  const douyinId = extractDouyinId(fg.url)
  const youtubeId = extractYoutubeId(fg.url)
  if (bvid) meta.append(el('span', 'chip accent', bvid))
  else if (bangumiEpId) meta.append(el('span', 'chip accent', 'ep' + bangumiEpId))
  else if (douyinId && isDouyinJingxuanUrl(fg.url)) meta.append(el('span', 'chip accent', '抖音 ' + douyinId))
  else if (douyinId) meta.append(el('span', 'chip warn', '抖音普通视频（不处理）'))
  else if (youtubeId) meta.append(el('span', 'chip accent', 'YouTube ' + youtubeId))
  if (fg.url) {
    try {
      const host = new URL(fg.url).hostname
      meta.append(el('span', 'chip', host.replace(/^www\./, '')))
    } catch { /* 忽略 */ }
  }
  if (fg.error) meta.append(el('span', 'chip warn', fg.error))
  else if (fg.permission === 'denied' || fg.permission === 'timeout') meta.append(el('span', 'chip warn', '权限：' + fg.permission))
  if (meta.childNodes.length) body.append(meta)
  box.append(icon, body)
}

function statBox(value, label) {
  const box = el('div', 'stat')
  box.append(el('div', 'n', value), el('div', 'l', label))
  return box
}

function renderSummary(data, stageText) {
  if (!data) return
  state.summary = data
  const body = $('summaryBody')
  body.className = 'summary-body'
  body.replaceChildren()

  const title = data.title || '（未命名视频）'
  const source = data.source || data.platform || (data.contentSource === 'whisper' ? 'douyin' : 'bilibili')
  const sourceName = platformLabel(source)
  body.append(el('h3', 'summary-title', title))
  const subjectLine = [data.subject, sourceName].filter(Boolean).join(' · ')
  if (subjectLine) body.append(el('div', 'summary-subject', subjectLine))
  if (data.notePath && data.contentType) {
    const typeRow = el('div', 'summary-type')
    typeRow.append(el('span', 'summary-type-label', '类型：'))
    const select = el('select', 'summary-type-select')
    select.setAttribute('aria-label', '内容类型')
    const autoOption = el('option', '', '自动判定')
    autoOption.value = 'auto'
    select.append(autoOption)
    for (const option of CONTENT_TYPE_OPTIONS) {
      const node = el('option', '', option.label)
      node.value = option.id
      select.append(node)
    }
    select.value = data.contentTypeLocked ? data.contentType : 'auto'
    const current = contentTypeDisplay(data)
    const status = el('span', 'summary-type-status', data.contentTypeLocked ? '已锁定 · ' + current : '自动判定 · ' + current)
    select.addEventListener('change', () => updateNoteType(data, select, status))
    typeRow.append(select, status, el('span', 'summary-type-note', '类型只是标签，正文不会因此重写。'))
    body.append(typeRow)
  }

  if (data.summary) body.append(el('blockquote', 'summary-quote', data.summary))

  if (Array.isArray(data.keyPoints) && data.keyPoints.length) {
    const section = el('div', 'summary-section')
    section.append(el('h3', '', '核心知识点'))
    for (const point of data.keyPoints) {
      const group = el('div', 'point-group')
      if (point.title) group.append(el('strong', '', point.title))
      if (Array.isArray(point.points) && point.points.length) {
        const ul = el('ul')
        for (const item of point.points) ul.append(el('li', '', typeof item === 'string' ? item : (item?.text || '')))
        group.append(ul)
      }
      section.append(group)
    }
    body.append(section)
  }

  if (Array.isArray(data.discussion) && data.discussion.length) {
    const section = el('div', 'summary-section')
    section.append(el('h3', '', source === 'douyin' || source === 'youtube' ? '讨论焦点（基于主题）' : '弹幕与评论焦点'))
    const ul = el('ul')
    for (const item of data.discussion) ul.append(el('li', '', item))
    section.append(ul)
    body.append(section)
  }

  if (Array.isArray(data.chapters) && data.chapters.length) {
    const section = el('div', 'summary-section')
    section.append(el('h3', '', '章节'))
    const wrap = el('div', 'chapters')
    for (const chapter of data.chapters.slice(0, 12)) {
      const seconds = Number(chapter.from) || 0
      const mm = String(Math.floor(seconds / 60)).padStart(2, '0')
      const ss = String(Math.floor(seconds % 60)).padStart(2, '0')
      wrap.append(el('span', '', mm + ':' + ss + ' ' + (chapter.content || '')))
    }
    section.append(wrap)
    body.append(section)
  }

  const stats = data.fetchStats || null
  if (stats) {
    const douyin = source === 'douyin'
    const youtube = source === 'youtube'
    const grid = el('div', 'stats')
    const transcriptLabel = data.contentSource === 'ai-subtitle'
      ? 'AI 字幕'
      : data.contentSource === 'up-subtitle'
        ? 'UP 主字幕'
        : data.contentSource === 'youtube-subtitle'
          ? 'YouTube 字幕'
          : data.contentSource === 'auto-subtitle'
            ? '自动字幕'
            : data.contentSource === 'whisper' || douyin
              ? '音频转写'
              : '字幕'
    grid.append(statBox(String(stats.transcript || 0) + ' 字', transcriptLabel))
    if (douyin) {
      grid.append(statBox(String(stats.totalComments || '—'), '全站评论（暂未抓取）'))
      grid.append(statBox(String(stats.totalDanmaku || '—'), '全站弹幕（暂未抓取）'))
    } else if (youtube) {
      grid.append(statBox(String((data.chapters || []).length), '章节'))
      grid.append(statBox('暂未抓取', '评论（无弹幕）'))
    } else {
      grid.append(statBox(String(stats.comments || 0) + ' / ' + (stats.totalComments || '—'), '评论（抓取 / 全站）'))
      grid.append(statBox(String(stats.danmaku || 0) + ' / ' + (stats.totalDanmaku || '—'), '弹幕（抓取 / 全站）'))
    }
    grid.append(statBox(data.contentQuality === 'full' ? '完整' : '有限', '内容依据'))
    body.append(grid)
  }

  const warnings = Array.isArray(data.warnings) ? data.warnings.filter(Boolean) : []
  if (data.stateSaved === false && !warnings.length) warnings.push('状态保存失败：重启后可能重复处理这条视频')
  if (warnings.length) {
    const notice = el('div', 'summary-warnings')
    notice.append(el('strong', '', '已完成，但有以下提醒'))
    const ul = el('ul')
    for (const warning of warnings) ul.append(el('li', '', String(warning)))
    notice.append(ul)
    body.append(notice)
  }

  if (data.notePath) {
    const link = el('button', 'note-link', '在 Obsidian 中打开 ↗')
    link.type = 'button'
    link.addEventListener('click', () => openNoteInObsidian(data.notePath))
    body.append(link)
  }

  if (data.notePath && data.transcriptPath && !state.snapshot?.status?.readOnly) {
    const action = el('button', 'button text-button', '用存档字幕重新整理')
    action.type = 'button'
    action.title = '使用本地字幕存档离线重跑总结，不重新抓取或转写'
    action.addEventListener('click', () => resummarizeNote(data.notePath, action))
    body.append(action)
  }

  state.stageLabel = stageText || '已生成'
  state.processingStarted = 0
  $('summaryStage').textContent = state.stageLabel
  $('summaryStage').className = 'stage done'
}

/** 所有打开 Obsidian 的入口都走服务端校验，不再生成 obsidian:// 直链。 */
async function openNoteInObsidian(notePath) {
  if (!notePath) return
  try {
    await api('/api/notes/open', { method: 'POST', body: JSON.stringify({ notePath }) })
  } catch (error) {
    showToast('打开笔记失败：' + (error?.message || String(error)))
  }
}

/** 按搜索词与学科筛选知识库；关键词里含学科与摘要，方便找回旧笔记。 */
function filterHistory(rows) {
  const query = String($('historySearch')?.value || '').trim().toLowerCase()
  const subject = String($('historySubject')?.value || '')
  const type = String($('historyType')?.value || '')
  return rows.filter((row) => {
    if (subject && row.subject !== subject) return false
    if (type && row.contentType !== type) return false
    if (!query) return true
    const haystack = [row.title, row.subject, row.author, row.summary, row.contentTypeDisplay, ...(row.keywords || []), ...(row.concepts || []), ...(row.tags || [])]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    return haystack.includes(query)
  })
}

let vaultSearchTimer = null
let vaultSearchToken = 0

/** 渲染笔记库全文搜索结果（服务端扫 vault 里的 Markdown）。 */
function renderVaultSearch(results, query, stats = {}) {
  const box = $('vaultSearch')
  if (!box) return
  if (stats.blocked || stats.error) {
    const notice = document.createElement('p')
    notice.className = 'vault-search-head'
    notice.textContent = stats.blocked
      ? '笔记库不可访问：' + (stats.hint || '请检查 Obsidian 仓库路径')
      : '搜索失败：' + stats.error
    box.replaceChildren(notice)
    box.hidden = false
    return
  }
  const notes = []
  if (stats.truncated) notes.push('笔记较多，只扫描了前 2000 篇')
  if (stats.skipped) notes.push('跳过 ' + stats.skipped + ' 个无法读取的文件')
  if (!results.length) {
    if (!notes.length) {
      box.hidden = true
      box.replaceChildren()
      return
    }
    const empty = document.createElement('p')
    empty.className = 'vault-search-head'
    empty.textContent = '笔记库中没有匹配「' + query + '」的笔记（' + notes.join('；') + '）'
    box.replaceChildren(empty)
    box.hidden = false
    return
  }
  const head = document.createElement('p')
  head.className = 'vault-search-head'
  head.textContent = '笔记库中还有 ' + results.length + ' 篇匹配「' + query + '」' + (notes.length ? '（' + notes.join('；') + '）' : '')
  const list = document.createElement('ul')
  list.className = 'vault-search-list'
  for (const item of results) {
    const li = document.createElement('li')
    const notePath=(state.snapshot?.status?.noteRoot || '视频笔记')+'/'+item.relPath
    const row=state.history?.find(r=>r.notePath===notePath || r.transcriptPath===notePath)
    const title=document.createElement(row?'button':'a')
    if (row) {
      title.className='local-source'
      title.onclick=()=>document.dispatchEvent(new CustomEvent('seen:open',{detail:{notePath:row.notePath,q:query}}))
    } else {
      title.className='local-source'
      title.type='button'
      title.onclick=()=>openNoteInObsidian(notePath)
    }
    title.textContent = item.title
    const path = document.createElement('span')
    path.className = 'vault-search-path'
    const label = item.kind || '视频笔记'
    const hit = item.match === 'title' ? '命中文件名' : '命中正文'
    path.textContent = '[' + label + ' · ' + hit + '] ' + item.relPath
    li.append(title, path)
    if (item.snippet) {
      const snippet = document.createElement('p')
      snippet.className = 'vault-search-snippet'
      snippet.textContent = item.snippet
      li.appendChild(snippet)
    }
    list.appendChild(li)
  }
  box.replaceChildren(head, list)
  box.hidden = false
}

/** 输入停顿后再查笔记库，避免每敲一个字都扫一遍 vault。 */
function scheduleVaultSearch() {
  clearTimeout(vaultSearchTimer)
  const query = String($('historySearch')?.value || '').trim()
  const box = $('vaultSearch')
  if (query.length < 2) {
    vaultSearchToken += 1
    if (box) {
      box.hidden = true
      box.replaceChildren()
    }
    return
  }
  vaultSearchTimer = setTimeout(async () => {
    const token = ++vaultSearchToken
    try {
      const data = await api('/api/search?limit=12&q=' + encodeURIComponent(query))
      if (token !== vaultSearchToken) return
      renderVaultSearch(data.results || [], query, {
        truncated: Boolean(data.truncated),
        skipped: Number(data.skipped) || 0,
        blocked: Boolean(data.blocked),
        hint: data.hint || '',
      })
    } catch (error) {
      if (token !== vaultSearchToken) return
      renderVaultSearch([], query, { error: error?.message || String(error) })
    }
  }, 260)
}

let conceptCache = null
let conceptActive = ''

/** 概念浏览：列出笔记里出现过的核心概念，点开看关联笔记。 */
async function toggleConceptBrowse() {
  const box = $('conceptBrowse')
  const toggle = $('conceptToggle')
  if (!box) return
  const next = box.hidden
  box.hidden = !next
  toggle?.setAttribute('aria-expanded', next ? 'true' : 'false')
  if (next) await loadConcepts()
}

async function loadConcepts() {
  const box = $('conceptBrowse')
  if (conceptCache) {
    renderConcepts(conceptCache)
    return
  }
  box.replaceChildren(el('p', 'concept-empty', '正在整理概念…'))
  try {
    const response = await fetch('/api/concepts')
    if (!response.ok) throw new Error('bad status')
    const data = await response.json()
    conceptCache = Array.isArray(data.concepts) ? data.concepts : []
    renderConcepts(conceptCache)
  } catch {
    box.replaceChildren(el('p', 'concept-empty', '读取概念失败，确认服务已启动。'))
  }
}

/** 概念标签云 + 选中概念的关联笔记。 */
function renderConcepts(rows) {
  const box = $('conceptBrowse')
  if (!box) return
  if (!rows.length) {
    box.replaceChildren(el('p', 'concept-empty', '还没有概念。生成几篇笔记后这里会自动汇总。'))
    return
  }
  const cloud = el('div', 'concept-cloud')
  for (const item of rows) {
    const chip = el('button', 'concept-chip' + (item.name === conceptActive ? ' active' : ''))
    chip.type = 'button'
    chip.append(document.createTextNode(item.name), el('span', 'concept-count', String(item.count)))
    chip.addEventListener('click', () => {
      conceptActive = conceptActive === item.name ? '' : item.name
      renderConcepts(rows)
    })
    cloud.append(chip)
  }
  box.replaceChildren(el('p', 'concept-head', '共 ' + rows.length + ' 个概念，点一个看关联笔记'), cloud)
  const active = rows.find((item) => item.name === conceptActive)
  if (!active) return
  const list = el('ul', 'concept-videos')
  for (const video of active.videos) {
    const item = el('li')
    const pick = el('button', 'concept-video', video.title + (video.subject ? ' · ' + video.subject : ''))
    pick.type = 'button'
    pick.title = '在知识库中筛选概念「' + active.name + '」'
    pick.addEventListener('click', () => {
      const search = $('historySearch')
      if (search) {
        search.value = active.name
        renderHistory()
        search.focus({ preventScroll: true })
        $('history')?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
      }
    })
    item.append(pick)
    list.append(item)
  }
  box.append(list)
}

let tagCache = null
let tagActive = ''

/** 标签浏览：列出全库标签，支持把同义主题合并成一个。 */
async function toggleTagBrowse() {
  const box = $('tagBrowse')
  const toggle = $('tagToggle')
  if (!box) return
  const next = box.hidden
  box.hidden = !next
  toggle?.setAttribute('aria-expanded', next ? 'true' : 'false')
  if (!next) return
  await loadTags()
}

async function loadTags() {
  const box = $('tagBrowse')
  if (!box) return
  if (tagCache) {
    renderTags(tagCache)
    return
  }
  box.replaceChildren(el('p', 'concept-empty', '正在整理标签…'))
  try {
    const response = await fetch('/api/tags')
    if (!response.ok) throw new Error('bad status')
    const data = await response.json()
    tagCache = Array.isArray(data.tags) ? data.tags : []
    renderTags(tagCache)
  } catch {
    box.replaceChildren(el('p', 'concept-empty', '读取标签失败，确认服务已启动。'))
  }
}

/** 标签云 + 选中主题后的合并操作。 */
function renderTags(rows) {
  const box = $('tagBrowse')
  if (!box) return
  const themes = rows.filter((item) => item.type === 'theme')
  if (!themes.length) {
    box.replaceChildren(el('p', 'concept-empty', '还没有主题标签。生成几篇笔记后这里会自动汇总。'))
    return
  }
  const cloud = el('div', 'concept-cloud')
  const readonly = Boolean(state.snapshot?.status?.readOnly)
  for (const item of themes) {
    const chip = el('button', 'concept-chip' + (item.name === tagActive ? ' active' : ''))
    chip.type = 'button'
    chip.disabled = readonly
    chip.append(document.createTextNode(item.name), el('span', 'concept-count', String(item.count)))
    chip.addEventListener('click', () => {
      tagActive = tagActive === item.name ? '' : item.name
      renderTags(rows)
    })
    cloud.append(chip)
  }
  box.replaceChildren(el('p', 'concept-head', '共 ' + themes.length + ' 个主题标签' +
    (readonly ? '，只读时无法合并。' : '，点一个可以合并到同义主题')), cloud)
  if (readonly) return
  const active = themes.find((item) => item.name === tagActive)
  if (!active) return
  const bar = el('div', 'tag-merge')
  bar.append(el('span', 'tag-merge-label', '把「' + active.name + '」合并到：'))
  const select = document.createElement('select')
  select.className = 'history-subject'
  for (const item of themes) {
    if (item.name === active.name) continue
    const option = document.createElement('option')
    option.value = item.name
    option.textContent = item.name + '（' + item.count + ' 篇）'
    select.append(option)
  }
  if (!select.options.length) {
    box.append(el('p', 'concept-empty', '至少要有两个主题标签才能合并。'))
    return
  }
  const button = el('button', 'button ghost', '合并')
  button.type = 'button'
  button.addEventListener('click', () => mergeTags(active.name, select.value, button))
  bar.append(select, button)
  box.append(bar)
}

async function mergeTags(from, to, button) {
  if (!from || !to) return
  if (!window.confirm('把「' + from + '」合并到「' + to + '」？会改写所有相关笔记的标签。')) return
  button.disabled = true
  button.textContent = '合并中…'
  try {
    const data = await api('/api/tags/merge', { method: 'POST', body: JSON.stringify({ from, to }) })
    renderSnapshot(data)
    const warnings = Array.isArray(data.result?.warnings) ? data.result.warnings : []
    const partial = data.result && (data.result.partial || data.result.ok === false)
    showToast((data.result?.message || '标签已合并') + (warnings.length ? '；' + warnings.join('；') : ''), Boolean(partial || warnings.length))
    tagCache = null
    tagActive = ''
    await loadTags()
  } catch (error) {
    showToast(error.message)
    button.disabled = false
    button.textContent = '合并'
  }
}

/** 问笔记库：把问题和检索到的笔记交给模型，回答带可点击的引用。 */
async function askLibrary() {
  const input = $('askInput')
  const button = $('askButton')
  const box = $('askAnswer')
  const question = String(input?.value || '').trim()
  if (!question) { showToast('先输入一个问题'); return }
  button.disabled = true
  button.textContent = '思考中…'
  box.hidden = false
  box.replaceChildren(el('p', 'ask-loading', '正在翻笔记…'))
  try {
    const data = await api('/api/ask', { method: 'POST', body: JSON.stringify({ question }) })
    renderAskAnswer(data)
  } catch (error) {
    box.replaceChildren(el('p', 'ask-error', '回答失败：' + error.message))
  } finally {
    button.disabled = false
    button.textContent = '提问'
  }
}

function renderAskAnswer(data) {
  const box = $('askAnswer')
  if (!box) return
  if (!data || data.ok === false) {
    box.replaceChildren(el('p', 'ask-error', data?.message || '回答失败'))
    return
  }
  const citations = Array.isArray(data.citations) ? data.citations : []
  const citationsByPath = new Map(citations.map((item) => [item.notePath, item.title]))
  const body = renderMarkdown(data.answer, { el, openNote: openNoteInObsidian, citations: citationsByPath })
  box.replaceChildren(body)
  if (data.pageIssues?.length) {
    const known = new Set((state.snapshot?.status?.pageIssues || []).map(item => item.relPath))
    const extra = data.pageIssues.filter(item => !known.has(item.relPath))
    if (extra.length) {
      const notice = el('details', 'quality-hint')
      const list = el('ul')
      for (const issue of extra) list.append(el('li', '', issue.relPath + '　' + issue.message))
      notice.append(el('summary', '', '本次检索跳过 ' + extra.length + ' 个需要核对的页面'), list)
      box.append(notice)
    }
  }
  for (const source of data.sources || []) {
    const registered=state.history?.some(r=>r.notePath===source.notePath)
    const button = el(registered?'button':'a','local-source',source.title+' · '+(source.evidence?.text || source.snippet || '打开原文'))
    if(registered) button.addEventListener('click',()=>document.dispatchEvent(new CustomEvent('seen:open',{detail:{notePath:source.notePath,q:source.evidence?.term || data.question}})))
    else { button.type='button'; button.addEventListener('click',()=>openNoteInObsidian(source.notePath)) }
    box.append(button)
  }
  if (citations.length) {
    const listNode = el('div', 'ask-citations')
    listNode.append(el('span', 'ask-citations-label', '引用：'))
    for (const item of citations) {
      const link = document.createElement('button')
      link.type = 'button'
      link.className = 'ask-citation'
      link.addEventListener('click', () => openNoteInObsidian(item.notePath))
      link.textContent = item.title || item.notePath
      listNode.append(link)
    }
    box.append(listNode)
  }
}

/** 学科下拉只列出实际存在的学科，保持当前选中项。 */
function renderSubjectOptions(rows) {
  const select = $('historySubject')
  if (!select) return
  const current = select.value
  const subjects = [...new Set(rows.map((row) => row.subject).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  select.replaceChildren()
  const all = document.createElement('option')
  all.value = ''
  all.textContent = '全部学科'
  select.appendChild(all)
  for (const name of subjects) {
    const option = document.createElement('option')
    option.value = name
    option.textContent = name
    select.appendChild(option)
  }
  select.value = subjects.includes(current) ? current : ''
}

function renderQualityHint(history) {
  const hint = $('qualityHint')
  if (!hint) return
  const low = (Array.isArray(history) ? history : []).filter((row) => Number(row.quality) > 0 && Number(row.quality) <= 2)
  if (!low.length) {
    hint.hidden = true
    hint.textContent = ''
    return
  }
  hint.hidden = false
  const repair = el('a', '', '查看材料补全')
  repair.href = '#repair'
  const missing = low.filter(item => !item.transcriptPath).length
  const failed = low.filter(item => item.transcriptPath && item.status === 'failed').length
  const other = low.length - missing - failed
  hint.replaceChildren([missing && missing + ' 篇缺字幕', failed && failed + ' 篇总结失败',
    other && other + ' 篇待核对'].filter(Boolean).join('，') + '。', repair)
}

function renderDuplicateNotes(groups = []) {
  const details = $('duplicateNotes')
  details.hidden = groups.length === 0
  $('duplicateNotesTitle').textContent = groups.length + ' 个视频有重复笔记'
  const list = $('duplicateNotesList')
  list.replaceChildren()
  for (const { notes } of groups) {
    const group = el('li', '', notes[0].title)
    const paths = el('ul')
    for (const note of notes) {
      const item = el('li')
      const link = el('button', 'text-button', note.subject + ' · ' + note.title)
      link.type = 'button'
      link.addEventListener('click', () => openNoteInObsidian(note.notePath))
      link.title = note.notePath
      item.append(link)
      paths.append(item)
    }
    group.append(paths)
    list.append(group)
  }
}

function renderHistory(history) {
  const box = $('history')
  const all = Array.isArray(history) ? history : state.history || []
  if (Array.isArray(history)) {
    state.history = history
    renderSubjectOptions(history)
    renderQualityHint(history)
  }
  box.replaceChildren()
  const rows = filterHistory(all)
  const filtering = rows.length !== all.length
  $('historyCount').textContent = filtering ? rows.length + ' / ' + all.length + ' 个视频' : all.length + ' 个视频'
  if (!all.length) {
    box.className = 'history-grid empty'
    box.append(el('p', 'empty-line', '还没有笔记。到「收录与处理」粘贴一条感兴趣的视频链接。'))
    return
  }
  if (!rows.length) {
    box.className = 'history-grid empty'
    box.append(el('p', 'empty-line', '没有匹配的笔记，换个关键词或学科试试。'))
    return
  }
  box.className = 'history-grid'
  // 有筛选条件时多显示一些，方便一次看全匹配结果
  const limit = rows.length
  if (filtering) {
    for (const row of rows.slice(0, limit)) box.append(historyItem(row))
    return
  }
  // 未筛选时按学科分组，直接看出自己的知识分布在哪些领域
  const groups = new Map()
  for (const row of rows) {
    const key = row.subject || '未分类'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  let shown = 0
  for (const [subject, items] of groups) {
    if (shown >= limit) break
    const section = el('div', 'history-group')
    section.append(el('p', 'history-group-title', subject + ' · ' + items.length + ' 个'))
    for (const row of items.slice(0, Math.max(1, limit - shown))) {
      section.append(historyItem(row))
      shown += 1
    }
    box.append(section)
  }
}

/** 知识库的一张笔记卡片（带快捷移出与彻底删除入口）。 */
function historyItem(row) {
  const wrap = el('div', 'history-row')
  const button = el('button', 'history-item')
  button.type = 'button'
  const quality = row.status==='failed'?' · 待重试':row.quality===1?' · 待补材料':Number(row.quality) > 0 ? ' · 准备度 ' + Number(row.quality) + '/5' : ''
  const typeText = row.contentTypeDisplay ? ' · ' + row.contentTypeDisplay : ''
  button.append(el('div', 'h-subject', [row.subject || '未分类', platformLabel(row.source)].filter(Boolean).join(' · ') + typeText + quality))
  button.append(el('div', 'h-title', row.title || '（未命名视频）'))
  if (row.summary) button.append(el('div', 'h-summary', row.summary))
  button.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('seen:open',{detail:row.notePath}))
  })
  wrap.append(button)
  if (!state.snapshot?.status?.readOnly && row.notePath) {
    const actions = el('div', 'history-actions')
    const removeBtn = el('button', 'h-act', '移出')
    removeBtn.type = 'button'
    removeBtn.setAttribute('aria-label', '移出知识库：' + (row.title || row.notePath))
    removeBtn.addEventListener('click', async (event) => {
      event.stopPropagation()
      if (!confirm('移出「' + (row.title || '这篇笔记') + '」？\n移出后将暂停推荐和复习，保留原文件，可随时恢复。')) return
      removeBtn.disabled = true
      try {
        await api('/api/notes/remove', { method: 'POST', body: JSON.stringify({ notePath: row.notePath }) })
        showToast('已移出知识库')
        await refreshSavedLibrary()
      } catch (error) {
        showToast(error.message || '移出失败', true)
      } finally {
        removeBtn.disabled = false
      }
    })
    const deleteBtn = el('button', 'h-act danger', '删除')
    deleteBtn.type = 'button'
    deleteBtn.setAttribute('aria-label', '彻底删除：' + (row.title || row.notePath))
    deleteBtn.addEventListener('click', async (event) => {
      event.stopPropagation()
      if (!confirm('彻底删除「' + (row.title || '这篇笔记') + '」？\n拾影会先核对并备份原文和对应字幕，再删除文件和登记。若没有同一视频的其他笔记，将停止自动收录这个视频。')) return
      deleteBtn.disabled = true
      try {
        await api('/api/notes/delete', { method: 'POST', body: JSON.stringify({ notePath: row.notePath }) })
        showToast('已备份并彻底删除')
        await refreshSavedLibrary()
      } catch (error) {
        if (error?.data?.code === 'note-has-sessions') {
          if (confirm(error.message + '\n\n是否改为「移出知识库」？')) {
            try {
              await api('/api/notes/remove', { method: 'POST', body: JSON.stringify({ notePath: row.notePath }) })
              showToast('已改为移出知识库')
              await refreshSavedLibrary()
            } catch (removeErr) {
              showToast(removeErr.message || '移出失败', true)
            }
          }
          return
        }
        showToast(error.message || '删除失败', true)
      } finally {
        deleteBtn.disabled = false
      }
    })
    actions.append(removeBtn, deleteBtn)
    wrap.append(actions)
  }
  return wrap
}

function skipReasonText(reason) {
  switch (reason) {
    case 'platform-entertainment': return '音乐/娱乐分区'
    case 'uncertain-model': return '不确定，已放待确认'
    case 'review-uncertain': return '分区像娱乐，字幕里也没看出明确讲解，已放待确认'
    case 'review-no-transcript': return '没有可判断的字幕，已放待确认'
    case 'model-non-knowledge': return '模型判断不是知识内容'
    case 'user-ignored': return '你选择不再自动整理'
    case 'non-course': return '非知识内容'
    default: return reason || '非知识内容'
  }
}

function renderEvents(events) {
  const list = $('events')
  list.replaceChildren()
  const rows = (Array.isArray(events) ? events : []).slice(-14).reverse()
  for (const event of rows) {
    if (!event || !ICONS[event.type]) continue
    if (event.type === 'foreground') continue
    const li = el('li', event.type === 'error' ? 'err' : event.type === 'saved' || event.type === 'summarized' ? 'hot' : '')
    li.append(el('span', 'dot'))
    li.append(el('span', 't', formatClock(event.at)))
    let text = ICONS[event.type]
    if (event.type === 'saved' && event.data?.title) text = '已保存：' + event.data.title
    else if (event.type === 'error' && event.data?.message) text = '失败：' + event.data.message
    else if (event.type === 'status' && event.data) text = event.data.polling ? '轮询已启动' : '轮询已停止'
    else if (event.type === 'transcript' && event.data) text = '字幕就绪：' + (event.data.length || 0) + ' 字'
    else if (event.type === 'progress' && event.data?.message) text = event.data.message
    else if (event.type === 'skipped') text = '已跳过：' + skipReasonText(event.data?.reason)
    else if (event.type === 'pending' && event.data?.candidate?.title) text = '待确认：' + event.data.candidate.title
    li.append(el('span', '', text))
    list.append(li)
  }
}

function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = String(Math.floor(total / 60)).padStart(2, '0')
  const seconds = String(total % 60).padStart(2, '0')
  return minutes + ':' + seconds
}

function updateStageClock() {
  const stage = $('summaryStage')
  if (!stage) return
  if (!state.processingStarted) {
    stage.textContent = state.stageLabel || '等待新视频'
    return
  }
  stage.textContent = (state.stageLabel || '处理中') + ' · ' + formatElapsed(Date.now() - state.processingStarted)
}

function stopStageClock() {
  state.processingStarted = 0
}

function renderUpdate(update, options = {}) {
  const banner = $('updateBanner')
  const dot = $('updateDot')
  const release = $('aboutRelease')
  if (!banner) return
  if (!update || !update.latest) {
    banner.hidden = true
    if (!release.hidden) $('aboutUpdateStatus').textContent = '发现新版本时会在页面顶部提醒。'
    release.hidden = true
    if (dot) dot.classList.add('hidden')
    return
  }
  $('aboutUpdateStatus').textContent = '有新版本 v' + update.latest
  release.href = update.url || 'https://github.com/zayn-0101/seen/releases'
  release.hidden = false
  // 用户点过「关闭」的版本不再提示；手动点「检查更新」时强制显示
  let dismissed = ''
  try { dismissed = localStorage.getItem('seen.updateDismissed') || '' } catch { dismissed = '' }
  if (!options.ignoreDismissed && dismissed === update.latest) {
    banner.hidden = true
    if (dot) dot.classList.add('hidden')
    return
  }
  banner.hidden = false
  banner.dataset.latest = update.latest
  if (dot) dot.classList.remove('hidden')
  $('updateText').textContent = '发现新版本 v' + update.latest + '（当前 v' + (update.current || '') + '）'
  $('updateLink').href = release.href
}

async function checkForUpdates() {
  const button = $('navUpdate')
  const status = $('aboutUpdateStatus')
  if (button.disabled) return
  button.disabled = true
  button.textContent = '检查中…'
  try {
    const data = await api('/api/update?force=1')
    if (data.disabled) {
      status.textContent = '本机已关闭更新检查。'
      return
    }
    if (data.available) {
      renderUpdate(data, { ignoreDismissed: true })
      return
    }
    renderUpdate(null)
    status.textContent = '已是最新版本。'
  } catch {
    status.textContent = '暂时无法检查更新，请稍后重试。'
  } finally {
    button.textContent = '检查更新'
    button.disabled = false
  }
}

function renderVaultBanner(vault) {
  const banner = $('vaultBanner')
  if (!banner) return
  if (!vault || vault.ok !== false) {
    banner.hidden = true
    return
  }
  const code = String(vault.code || 'error')
  let dismissed = ''
  try { dismissed = sessionStorage.getItem('seen.vaultDismissed') || '' } catch { dismissed = '' }
  if (dismissed === code) {
    banner.hidden = true
    return
  }
  banner.hidden = false
  banner.dataset.code = code
  const help = {
    denied: '拾影没有访问笔记库的权限。请在「系统设置 → 隐私与安全性 → 文件与文件夹」中允许 Seen 访问笔记所在目录。',
    missing: '找不到笔记库。请确认目录仍在原位置，存放笔记的磁盘已连接。',
    timeout: '读取笔记库超时。请确认笔记文件在本机可用，稍后重新检测。',
  }
  $('vaultText').textContent = help[code] || '暂时无法访问笔记库（' + code + '）。请检查笔记目录后重新检测。'
}

function renderFailures(failures) {
  const card = $('failuresCard')
  const list = $('failures')
  if (!card || !list) return
  const rows = Array.isArray(failures) ? failures : []
  card.hidden = rows.length === 0
  if (rows.length === 0) {
    list.innerHTML = ''
    return
  }
  const count = $('failuresCount')
  if (count) count.textContent = rows.length + ' 条待处理'
  list.innerHTML = ''
  for (const row of rows) {
    const item = el('li', 'failure-item')
    const head = el('div', 'failure-head')
    head.appendChild(el('strong', '', row.meta?.title || row.key))
    const metaText = [
      row.meta?.source || '',
      row.count > 1 ? '失败 ' + row.count + ' 次' : '',
      formatClock(row.at),
    ].filter(Boolean).join(' · ')
    head.appendChild(el('span', 'failure-meta', metaText))
    item.appendChild(head)
    item.appendChild(el('p', 'failure-error', row.lastError || '未知错误'))
    const actions = el('div', 'failure-actions')
    if (!state.snapshot?.status?.readOnly && (row.meta?.url || row.meta?.title)) {
      const retry = el('button', 'button text-button', '重试')
      retry.type = 'button'
      retry.addEventListener('click', () => retryFailure(row.key, retry))
      actions.appendChild(retry)
    }
    if (row.meta?.url) {
      const link = el('a', 'button text-button', '打开原视频')
      link.href = row.meta.url
      link.target = '_blank'
      link.rel = 'noreferrer'
      actions.appendChild(link)
    }
    item.appendChild(actions)
    list.appendChild(item)
  }
}

async function retryFailure(key, button) {
  const label = button ? button.textContent : ''
  if (button) {
    button.disabled = true
    button.textContent = '重试中…'
  }
  try {
    const data = await api('/api/retry', { method: 'POST', body: JSON.stringify({ key }) })
    renderSnapshot(data)
    const result = data.result || {}
    if (!result.ok) {
      showToast('仍然失败：' + String(result.message || '').slice(0, 80))
    } else if (result.stateSaved === false) {
      const warning = (result.warnings || []).join('；') || '状态保存失败，重启后可能重复处理这条视频'
      showToast('重试完成，但' + warning, true)
    } else {
      showToast('重试完成')
    }
  } catch (error) {
    showToast('重试失败：' + (error?.message || error))
  } finally {
    if (button) {
      button.disabled = false
      button.textContent = label || '重试'
    }
  }
}

let libraryRevision = 0

async function refreshSavedLibrary() {
  const revision = ++libraryRevision
  try {
    const snap = await api('/api/status')
    if (revision !== libraryRevision) return
    if (state.snapshot?.status) state.snapshot.status.pageIssues = snap.status?.pageIssues
    renderPageIssues(snap.status?.pageIssues)
    renderHistory(snap.history || [])
    renderDuplicateNotes(snap.duplicateVideos || [])

    renderFailures(snap.status?.failures || [])
    conceptCache = null
    tagCache = null
    if (!$('conceptBrowse').hidden) void loadConcepts()
    if (!$('tagBrowse').hidden) void loadTags()
  } catch (error) {
    showToast('刷新知识库失败：' + error.message, true)
  }
}

function pendingReasonText(candidate = {}) {
  const reason = String(candidate.reason || '')
  if (candidate.gateReason === 'category-unknown') return '分区信息缺失，先按待确认处理'
  if (reason === 'platform-entertainment') return '分区像音乐/娱乐，未发现讲解标记'
  if (reason === 'uncertain-model') return '模型不确定是不是知识视频'
  if (reason === 'review-uncertain') return '分区像娱乐，字幕里也没看出明确讲解'
  if (reason === 'review-no-transcript') return '分区像娱乐，没拿到可判断的字幕'
  if (reason === 'stale-cache') return '旧缓存没有分类信息，按娱乐分区待确认'
  return '需要你确认是否整理成笔记'
}

function pendingDuration(seconds) {
  const value = Number(seconds) || 0
  if (!value) return ''
  const mm = Math.floor(value / 60)
  const ss = String(Math.floor(value % 60)).padStart(2, '0')
  return mm + ':' + ss
}

function renderPending(items, count, hasMore) {
  const card = $('pendingCard')
  const list = $('pendingList')
  if (!card || !list) return
  state.pending = Array.isArray(items) ? items.slice() : []
  state.pendingCount = Number(count) || state.pending.length
  state.pendingHasMore = Boolean(hasMore)
  const shortcut = $('pendingShortcut')
  const amount = state.pendingCount
  shortcut.hidden = card.hidden = amount === 0
  shortcut.textContent = amount > 99 ? '99+' : String(amount)
  shortcut.title = amount + ' 个视频待确认'
  shortcut.setAttribute('aria-label', shortcut.title)
  list.replaceChildren()
  for (const candidate of state.pending) {
    const row = el('div', 'pending-item')
    const info = el('div', 'pending-info')
    info.append(el('div', 'pending-title', candidate.title || '未命名视频'))
    const meta = [candidate.subject, candidate.author, pendingDuration(candidate.duration), platformLabel(candidate.source)].filter(Boolean).join(' · ')
    const metaLine = el('div', 'pending-meta', meta)
    if (candidate.url) {
      if (meta) metaLine.append(document.createTextNode(' · '))
      const link = el('a', 'pending-link', '原视频')
      link.href = candidate.url
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      metaLine.append(link)
    }
    if (meta || candidate.url) info.append(metaLine)
    info.append(el('div', 'pending-reason', pendingReasonText(candidate)))
    if (candidate.lastError) {
      info.append(el('div', 'pending-error', '上次失败：' + String(candidate.lastError).slice(0, 160)))
    }
    row.append(info)
    const actions = el('div', 'pending-actions')
    const confirmLabel = candidate.processing ? '整理中…' : (candidate.lastError ? '重试整理' : '整理成笔记')
    const confirm = el('button', 'button primary', confirmLabel)
    confirm.type = 'button'
    confirm.disabled = Boolean(candidate.processing || state.snapshot?.status?.readOnly)
    confirm.addEventListener('click', () => pendingDecision(candidate.key, 'confirm', confirm))
    const ignore = el('button', 'button ghost pending-ignore', '以后都不自动整理')
    ignore.type = 'button'
    ignore.disabled = confirm.disabled
    ignore.addEventListener('click', () => pendingDecision(candidate.key, 'ignore', ignore))
    actions.append(confirm, ignore)
    row.append(actions)
    list.append(row)
  }
  const more = $('pendingMore')
  if (more) more.hidden = !state.pendingHasMore
}

async function pendingDecision(key, action, button) {
  if (!key) return
  if (action === 'ignore' && !window.confirm('以后都不自动整理这个视频？\n\n这个视频不会自动生成笔记；需要时可以手动粘贴链接再整理。')) return
  button.disabled = true
  try {
    const data = await api('/api/pending/' + action, { method: 'POST', body: JSON.stringify({ key }) })
    const result = data.result || {}
    if (result.queued) showToast('已加入整理队列')
    else if (result.alreadyResolved) showToast(result.reason === 'ignored' ? '这个视频已经设为不再自动整理' : '这个视频已经处理过')
    else if (result.ignored) showToast('以后不再自动整理这个视频')
    renderSnapshot(data)
  } catch (error) {
    if (error.data) renderSnapshot(error.data)
    const notePath = error.data?.result?.notePath
    const noteExists = error.data?.result?.code === 'note-exists'
    showToast(notePath ? (error.message || '操作失败') + '：' + notePath : (error.message || '操作失败'), !noteExists)
    button.disabled = false
  }
}

async function loadMorePending() {
  try {
    const data = await api('/api/pending?offset=' + state.pending.length + '&limit=20')
    const merged = state.pending.concat(Array.isArray(data.items) ? data.items : [])
    renderPending(merged, data.count, data.hasMore)
  } catch (error) {
    showToast(error.message || '加载待确认失败', true)
  }
}

async function refreshPendingOnly() {
  try {
    // 保留用户已经展开的页数，避免一次后台刷新就折叠回第一页。
    const limit = Math.max(20, state.pending.length || 20)
    const data = await api('/api/pending?offset=0&limit=' + limit)
    renderPending(data.items || [], data.count, data.hasMore)
  } catch { /* 忽略 */ }
}
function renderPageIssues(issues = []) {
  const details = $('pageIssues')
  details.hidden = !issues.length
  if (!issues.length) details.open = false
  $('pageIssuesTitle').textContent = issues.length + ' 个页面未更新，原件已保留'
  $('pageIssuesList').replaceChildren(...issues.map(item => el('li', '', item.relPath + '　' + item.message)))
}

function renderSnapshot(snap) {
  libraryRevision++
  conceptCache = null
  tagCache = null
  const readonly = Boolean(snap.status?.readOnly)
  state.snapshot = snap
  appearance.setReadOnly(readonly)
  $('aboutVersion').textContent = snap.appVersion ? '当前版本 v' + snap.appVersion : ''
  stopStageClock()
  state.events = Array.isArray(snap.events) ? snap.events.slice() : state.events
  refreshControlStates()
  renderLlmPill(snap.llm || {})
  const vaultPath = snap.status?.vaultPath ? String(snap.status.vaultPath) : ''
  $('footerPath').textContent = vaultPath.replace(/^\/(Users|home)\/[^/]+/, '~')
  renderUpdate(snap.update || null)
  renderVaultBanner(snap.status?.vault || snap.vault || null)
  renderPageIssues(snap.status?.pageIssues)
  setRefreshState(Boolean(snap.refreshingHistory))
  const layoutSelect = $('noteLayout')
  if (layoutSelect && snap.config?.noteLayout) layoutSelect.value = snap.config.noteLayout
  const editorPassToggle = $('settingsEditorPass')
  if (editorPassToggle) editorPassToggle.checked = Boolean(snap.config?.editorPass)
  renderHistory(snap.history || [])
  if (state.pending.length>20) refreshPendingOnly()
  else renderPending(snap.pendingCandidates || [], snap.pendingCount, snap.pendingHasMore)
  renderDuplicateNotes(snap.duplicateVideos || [])

  renderFailures(snap.status?.failures || [])
  renderEvents(state.events)
  if (snap.status?.lastForeground) renderForeground({ ...snap.status.lastForeground, isBrowser: snap.status.lastForeground.isBrowser !== false })
  const saved = [...state.events].reverse().find((event) => event.type === 'saved')
  if (saved?.data) renderSummary(saved.data, '已生成')
  else if (snap.history?.length) {
    const latest = snap.history[0]
    renderSummary({ ...latest, contentQuality: 'history' }, '历史笔记')
  } else {
    state.stageLabel = '等待新视频'
    state.processingStarted = 0
    const stage = $('summaryStage')
    stage.textContent = state.stageLabel
    stage.className = 'stage idle'
  }
  if (snap.status?.readOnly) {
    showToast(readOnlyDetail(snap.status).title, true)
  }
}

function renderLlmPill(llm = {}) {
  const configured = llm.configured !== false
  const model = String(llm.model || '').slice(0, 28)
  const label = !configured ? '未配置模型' : (llm.ok ? model || 'LLM 就绪' : 'LLM 不可用')
  setPill($('llmPill'), label, llm.ok ? 'ok' : 'bad', (llm.detail || '') + (llm.source ? ' · 来源：' + llm.source : ''))
}

const TASK_TERMINAL_STATES = new Set(['committed', 'unchanged', 'partial', 'cancelled', 'failed', 'recovery-required'])
const TASK_STATE_TEXT = {
  queued: '排队中', preparing: '准备中', 'ready-to-commit': '待提交', committing: '提交中',
  committed: '已完成', unchanged: '无变化', cancelled: '已取消', failed: '失败',
  partial: '部分完成 · 请核对', 'recovery-required': '需要恢复 · 请勿重试',
}
const TASK_RECOVERY_TEXT = {
  partial: '任务产生了部分可观察副作用：请先检查已经写入的笔记和状态，再决定是否继续。系统不会自动重试。',
  'recovery-required': '笔记正文已写入，但学习档案提交失败。请按恢复指引确认并修复学习档案；恢复完成前不要再次写入，也不要把本任务当普通失败自动重试。',
}

function activeTaskList() {
  return [...state.tasks.values()]
    .filter(task => task && task.taskId && !TASK_TERMINAL_STATES.has(task.state))
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
}

function setupTaskUI() {
  if ($('taskBar')) return
  const topbar = document.querySelector('.topbar')
  const actions = topbar?.querySelector('.top-actions') || topbar
  if (!topbar || !actions) return
  const bar = el('div', 'task-bar hidden')
  bar.id = 'taskBar'
  bar.setAttribute('role', 'status')
  bar.setAttribute('aria-live', 'polite')
  bar.append(el('span', 'task-state'))
  bar.firstChild.id = 'taskState'
  const title = el('span', 'task-title')
  title.id = 'taskTitle'
  const stage = el('span', 'task-stage')
  stage.id = 'taskStage'
  const cancel = el('button', 'task-cancel', '取消任务')
  cancel.id = 'taskCancel'
  cancel.type = 'button'
  cancel.addEventListener('click', () => { void cancelActiveTask() })
  bar.append(title, stage, cancel)
  actions.prepend(bar)

  const notice = el('div', 'task-notice hidden')
  notice.id = 'taskNotice'
  notice.setAttribute('role', 'alert')
  topbar.after(notice)
  renderTaskBar()
  renderTaskNotice()
}

function renderTaskBar() {
  const bar = $('taskBar')
  if (!bar) return
  const active = activeTaskList()
  bar.classList.toggle('hidden', active.length === 0)
  if (!active.length) return
  const task = active[0]
  $('taskState').textContent = TASK_STATE_TEXT[task.state] || task.state || '处理中'
  $('taskTitle').textContent = (task.title || task.source || task.key || '未命名视频') + (active.length > 1 ? ' 等 ' + active.length + ' 个任务' : '')
  const record = state.taskStats.get(task.taskId)
  $('taskStage').textContent = record?.stage ? '阶段：' + record.stage : ''
  const cancel = $('taskCancel')
  cancel.textContent = task.state === 'committing' ? '提交中，不能取消' : '取消任务'
  cancel.dataset.state = task.state || ''
}

function renderTaskNotice() {
  const notice = $('taskNotice')
  if (!notice) return
  const task = state.taskNotice
  notice.replaceChildren()
  notice.classList.toggle('hidden', !task)
  notice.dataset.state = task?.state || ''
  if (!task) return
  const title = el('strong', '', TASK_STATE_TEXT[task.state] || task.state)
  const text = el('span', '', (task.title || task.source || '整理任务') + '：' + (task.message || TASK_RECOVERY_TEXT[task.state] || ''))
  notice.append(title, text)
  const guidance = task.recovery?.guidance || TASK_RECOVERY_TEXT[task.state] || ''
  if (guidance) notice.append(el('p', 'task-guidance', guidance))
  if (Array.isArray(task.warnings) && task.warnings.length) notice.append(el('p', 'task-warning', task.warnings.join('；')))
  const close = el('button', 'task-dismiss', '知道了')
  close.type = 'button'
  close.addEventListener('click', () => { state.taskNotice = null; renderTaskNotice() })
  notice.append(close)
}

function announceTaskTerminal(task) {
  if (!task?.taskId || state.taskNotified.has(task.taskId)) return
  state.taskNotified.add(task.taskId)
  const title = task.title || task.source || ''
  if (task.state === 'committed') showToast('整理已完成：' + title)
  else if (task.state === 'unchanged') showToast('整理完成：没有需要保存的变化：' + title)
  else if (task.state === 'cancelled') showToast(task.message || '整理任务已取消')
  else if (task.state === 'failed') showToast((task.message || '整理失败') + (title ? '：' + title : ''), true)
  else if (task.state === 'partial' || task.state === 'recovery-required') {
    state.taskNotice = task
    renderTaskNotice()
    showToast((TASK_STATE_TEXT[task.state] || task.state) + '：' + (task.message || ''), true)
  }
}

function applyTaskEvent(task) {
  if (!task?.taskId) return
  if (TASK_TERMINAL_STATES.has(task.state)) {
    state.tasks.delete(task.taskId)
    announceTaskTerminal(task)
  } else {
    state.tasks.set(task.taskId, { ...(state.tasks.get(task.taskId) || {}), ...task })
  }
  renderTaskBar()
}

function applyTaskStats(record) {
  if (!record?.taskId) return
  state.taskStats.set(record.taskId, record)
  renderTaskBar()
}

async function refreshTasks() {
  try {
    const data = await api('/api/tasks')
    const active = new Map()
    for (const task of data.tasks || []) {
      if (task && task.taskId && !TASK_TERMINAL_STATES.has(task.state)) active.set(task.taskId, task)
    }
    state.tasks = active
    renderTaskBar()
  } catch { /* 任务列表不可用时保持当前事件状态 */ }
}

async function cancelActiveTask() {
  const active = activeTaskList()
  if (!active.length) return
  const task = active[0]
  const button = $('taskCancel')
  if (button) button.disabled = true
  try {
    const data = await api('/api/queue/cancel', { method: 'POST', body: JSON.stringify({ taskId: task.taskId }) })
    showToast(data.message || '整理任务已取消')
    applyTaskEvent({ ...task, state: 'cancelled', outcome: 'cancelled', message: data.message || '整理任务已取消' })
    await refreshTasks()
  } catch (error) {
    showToast(error.data?.code === 'committing' ? '任务已进入提交阶段，不能取消' : (error.message || '取消失败'), true)
    await refreshTasks()
  } finally {
    if (button) button.disabled = false
  }
}

function stageForEvent(event) {
  const stage = $('summaryStage')
  if (event.type === 'progress' && event.data?.message) {
    if (!state.processingStarted) state.processingStarted = Date.now()
    state.stageLabel = event.data.message
    stage.className = 'stage working'
    updateStageClock()
    return
  }
  const map = {
    stable: ['已发现新视频', 'working'],
    detected: ['开始处理', 'working'],
    fetching: ['抓取内容', 'working'],
    content: ['内容已抓取', 'working'],
    classified: ['分类完成', 'working'],
    transcript: ['字幕就绪', 'working'],
    summarizing: ['生成总结', 'working'],
    summarized: ['总结完成', 'done'],
    saved: ['已保存', 'done'],
    skipped: ['已跳过', 'idle'],
    error: ['处理失败', 'error'],
  }
  const item = map[event.type]
  if (!item) return
  const terminal = ['saved', 'skipped', 'error'].includes(event.type)
  if (terminal) stopStageClock()
  else if (!state.processingStarted) state.processingStarted = Date.now()
  state.stageLabel = item[0]
  stage.className = 'stage ' + item[1]
  updateStageClock()
}

function handleEvent(event) {
  if (!event || !event.type) return
  if (event.type === 'appearance') return appearance.sync(event.data, event.revision)
  // 通知事件只给菜单栏应用消费；网页不需要显示。
  if (event.type === 'notification') return
  if (event.type === 'preferences' && typeof event.data?.capture === 'boolean') {
    const today = state.snapshot?.status?.today
    if (today) {
      today.capture = event.data.capture
      renderToggle()
    }
    return
  }
  if (event.type === 'task') { applyTaskEvent(event.data || {}); return }
  if (event.type === 'stats') { applyTaskStats(event.data || {}); return }
  state.events.push(event)
  if (state.events.length > 100) state.events.shift()
  if (event.type === 'queue' || event.type === 'stable') {
    const size=event.data.size ?? event.data.queueSize ?? 0
    if(state.snapshot) state.snapshot.status.queue=size
    if($('queueCount')) $('queueCount').textContent=size?'正在处理 1 项，另有 '+Math.max(0,size-1)+' 项等待':'当前没有等待中的任务'
    if(event.type==='queue') return
  }
  if (event.type === 'error' && event.data?.notePath) void refreshSavedLibrary()
  if (event.type === 'foreground') renderForeground(event.data)
  if (event.type === 'status') {
    if (state.snapshot) state.snapshot.status = {
      ...state.snapshot.status,
      polling: Boolean(event.data?.polling),
      pollIntervalMs: event.data?.pollIntervalMs,
      readOnly: event.data?.readOnly,
      readOnlyReason: event.data?.readOnlyReason || '',
    }
    renderToggle()
    refreshControlStates()
  }
  if (event.type === 'llm') {
    if (state.snapshot) {
      state.snapshot.llm = { ...(state.snapshot.llm || {}), ...(event.data || {}) }
      renderLlmPill(state.snapshot.llm)
    }
    return
  }
  if (event.type === 'refresh-start' || event.type === 'refresh') setRefreshState(true)
  if (event.type === 'refresh-done') {
    setRefreshState(false)
    void refreshSavedLibrary()
    const result = event.data || {}
    const warnings = result.warnings || []
    const message = result.ok
      ? '更新 ' + result.updated + ' 篇，保留旧稿 ' + result.kept + ' 篇，待补材料 ' + result.incomplete + ' 篇，失败 ' + result.failed + ' 篇'
      : (result.message || '重刷中断') + (result.remaining ? '，剩余 ' + result.remaining + ' 篇' : '')
    showToast([message, ...warnings].join('；'), true)
  }
  if (event.type === 'update') renderUpdate(event.data)
  if (event.type === 'pages-warning') showToast(event.data?.message || '知识库页面更新失败', true)
  if (event.type === 'pages-warning' || event.type === 'pages-checked') void refreshSavedLibrary()
  if (event.type === 'pending' || event.type === 'pending-resolved' || event.type === 'pending-failed' || event.type === 'pending-full') {
    void refreshPendingOnly()
    if (event.type === 'pending-failed') showToast(event.data?.message || '待确认整理失败', true)
    if (event.type === 'pending-full') showToast('待确认已满，请先处理已有候选', true)
  }
  if (event.type === 'saved' && event.data) {
    renderSummary(event.data, '已生成')
    void refreshSavedLibrary()
  }
  if (event.type === 'summarized' && event.data && !state.summary) renderSummary({ ...event.data, chapters: [], fetchStats: null }, '总结完成')
  if (event.type === 'install') {
    const install = event.data || {}
    const message = String(install.message || '')
    if (install.state === 'running') {
      // 按钮在发起请求时已置为忙碌；进度只更新提示文案，无需另加一套状态。
    } else if (install.state === 'succeeded') {
      finishInstallButtons(install)
      showToast(message || '安装完成', false)
      setTimeout(check, 500)
    } else if (install.state === 'failed' || install.state === 'cancelled') {
      finishInstallButtons(install)
      showToast(message || (install.state === 'cancelled' ? '安装已取消' : '安装失败'), true)
    }
    return
  }
  if (event.type === 'vault') renderVaultBanner(event.data || null)
  if (event.type === 'vault-blocked' && event.data) {
    renderVaultBanner({ ok: false, ...event.data })
    showToast('笔记没有写入：' + String(event.data.hint || '笔记库不可访问'), true)
  }
  if (event.type === 'snapshot') {
    appearance.sync(event.data.appearance, event.data.appearanceRevision)
    renderSnapshot(event.data)
    return
  }
  if (event.type === 'scan-batch-progress') {
    state.stageLabel = '批量处理 ' + event.data.done + ' / ' + event.data.total
    $('summaryStage').className = 'stage working'
    updateStageClock()
  }
  stageForEvent(event)
  renderEvents(state.events.slice(-20))
}

function connect() {
  if (state.eventSource) state.eventSource.close()
  const source = new EventSource('/api/events')
  state.eventSource = source
  source.onopen = () => {
    appearance.beginStream()
    renderConnection(true)
    void refreshTasks()
  }
  source.onmessage = (message) => {
    try { handleEvent(JSON.parse(message.data)) } catch { /* 忽略 */ }
  }
  source.onerror = () => {
    renderConnection(false)
    source.close()
    setTimeout(connect, 3000)
  }
}

async function load() {
  try {
    const snap = await api('/api/status')
    renderConnection(true)
    renderSnapshot(snap)
    await refreshTasks()
  } catch (error) {
    renderConnection(false)
    showToast('无法连接本地服务：' + error.message, true)
  }
}

async function setStarted(started) {
  const button = $('toggle')
  button.disabled = true
  try {
    const snap = await api('/api/config', { method: 'POST', body: JSON.stringify({ started }) })
    renderSnapshot(snap)
    showToast(started ? '轮询已启动' : '轮询已暂停')
  } catch (error) {
    showToast(error.message)
  } finally {
    renderToggle()
  }
}

async function saveInterval() {
  const seconds = Number($('interval').value)
  if (!Number.isFinite(seconds) || seconds < 2 || seconds > 600) {
    showToast('轮询间隔需在 2 到 600 秒之间')
    return
  }
  try {
    const snap = await api('/api/config', { method: 'POST', body: JSON.stringify({ pollIntervalMs: Math.round(seconds * 1000) }) })
    renderSnapshot(snap)
    showToast('轮询间隔已保存：' + seconds + ' 秒')
  } catch (error) {
    showToast(error.message)
  }
}

async function saveNoteLayout(layout) {
  try {
    const snap = await api('/api/config', { method: 'POST', body: JSON.stringify({ noteLayout: layout }) })
    renderSnapshot(snap)
    showToast(snap.message || '目录布局已更新')
  } catch (error) {
    showToast(error.message)
  }
}

/** 解析输入框：支持一行一个，也容忍空格 / 逗号分隔。 */
function fitManualUrl() {
  const input = $('manualUrl')
  if (!input) return
  input.style.height = 'auto'
  input.style.height = Math.min(input.scrollHeight, 96) + 'px'
}

function parseScanInput(raw) {
  return String(raw || '')
    .split(/[\s,，、]+/)
    .map((token) => token.trim())
    .filter(Boolean)
}

function showManualOverride(message, items = []) {
  const body = $('summaryBody')
  if (!body) return
  const originalItems = Array.isArray(items) ? items.slice() : []
  body.className = 'summary-body'
  body.replaceChildren()
  body.append(el('h3', 'summary-title', '需要确认'))
  body.append(el('blockquote', 'summary-quote', message || '这个视频之前被判为非知识或已忽略。确认后仍会整理成笔记。'))
  if (originalItems.length) body.append(el('p', 'summary-subject', originalItems.join('、')))
  const action = el('button', 'button primary', '仍要整理')
  action.type = 'button'
  action.addEventListener('click', async () => {
    const label = action.textContent
    action.disabled = true
    action.textContent = '处理中…'
    try {
      // 用弹层创建时的原始条目重跑，避免用户中途改了输入框后整理到别的链接。
      await scan(false, true, originalItems)
    } finally {
      action.disabled = Boolean(state.snapshot?.status?.readOnly)
      action.textContent = label
    }
  })
  body.append(action)
  state.processingStarted = 0
  state.stageLabel = '需要确认'
  $('summaryStage').textContent = state.stageLabel
  $('summaryStage').className = 'stage stopped'
}

function showBatchManualOverride(items = []) {
  const body = $('summaryBody')
  if (!body) return
  const entries = (Array.isArray(items) ? items : []).filter(item => item && item.url)
  if (!entries.length) return
  body.className = 'summary-body'
  body.replaceChildren()
  body.append(el('h3', 'summary-title', '需要确认的批量视频'))
  body.append(el('blockquote', 'summary-quote', '这些视频之前被判为非知识或已忽略。默认不勾选；只整理你确认的视频。'))
  const list = el('ul', 'summary-list batch-confirm-list')
  for (const item of entries) {
    const row = el('li', 'batch-confirm-item')
    const label = el('label', 'batch-confirm-label')
    const check = document.createElement('input')
    check.type = 'checkbox'
    check.className = 'batch-confirm-check'
    check.value = item.url
    const text = el('span', 'batch-confirm-text', item.title || item.url)
    label.append(check, text)
    const single = el('button', 'button ghost', '仍要整理')
    single.type = 'button'
    single.addEventListener('click', async () => {
      const textLabel = single.textContent
      single.disabled = true
      single.textContent = '处理中…'
      try {
        await scan(false, true, [item.url])
      } finally {
        single.disabled = Boolean(state.snapshot?.status?.readOnly)
        single.textContent = textLabel
      }
    })
    row.append(label, single)
    list.append(row)
  }
  body.append(list)
  body.append(el('p', 'summary-subject', '勾选后点“整理选中项”；也可以逐条点“仍要整理”。'))
  const action = el('button', 'button primary', '整理选中项')
  action.type = 'button'
  action.addEventListener('click', async () => {
    const selected = [...body.querySelectorAll('.batch-confirm-check:checked')].map(check => check.value).filter(Boolean)
    if (!selected.length) {
      showToast('先勾选要整理的视频')
      return
    }
    const label = action.textContent
    action.disabled = true
    action.textContent = '处理中…'
    try {
      await scan(false, true, selected)
    } finally {
      action.disabled = Boolean(state.snapshot?.status?.readOnly)
      action.textContent = label
    }
  })
  body.append(action)
  state.processingStarted = 0
  state.stageLabel = '需要确认'
  $('summaryStage').textContent = state.stageLabel
  $('summaryStage').className = 'stage stopped'
}

function applyBatchScanResult(result = {}, extraMessage = '') {
  stopStageClock()
  const stage = $('summaryStage')
  const saved = Number(result.saved) || 0
  const pending = Number(result.pending) || 0
  const skipped = Number(result.skipped) || 0
  const failed = Number(result.failed) || 0
  const manualItems = Array.isArray(result.manualOverrideItems) ? result.manualOverrideItems : []
  const manual = Number(result.manualOverride) || manualItems.length
  state.stageLabel = '批量完成：' + saved + ' 篇笔记 · ' + pending + ' 待确认 · ' + skipped + ' 跳过 · ' + failed + ' 失败' + (manual ? ' · ' + manual + ' 需要确认' : '')
  stage.textContent = state.stageLabel
  stage.className = 'stage ' + (failed ? 'error' : 'done')
  updateStageClock()
  if (manualItems.length) showBatchManualOverride(manualItems)
  else {
    const body = $('summaryBody')
    if (body?.querySelector('.batch-confirm-list')) body.replaceChildren()
  }
  const issues = [extraMessage, ...(result.failures || []).map(item => item.message), ...(result.warnings || [])].filter(Boolean)
  showToast([state.stageLabel, ...new Set(issues)].join(' · '), issues.length > 0)
}

async function scan(force, userConfirmed = false, explicitItems = []) {
  const provided = Array.isArray(explicitItems) ? explicitItems.filter(Boolean) : []
  const items = provided.length ? provided : parseScanInput($('manualUrl').value)
  if (!items.length) { showToast('先粘贴视频链接或 BV 号'); return }
  busyState.scan++
  refreshControlStates()
  const stage = $('summaryStage')
  stopStageClock()
  state.stageLabel = '处理中'
  stage.className = 'stage working'
  stage.textContent = state.stageLabel
  try {
    const payload = items.length === 1
      ? { url: items[0], force, userConfirmed }
      : { urls: items, force, userConfirmed }
    const data = await api('/api/scan', { method: 'POST', body: JSON.stringify(payload) })
    const result = data.result || {}
    if (data.history) renderHistory(data.history)
    if (data.duplicateVideos) renderDuplicateNotes(data.duplicateVideos)
    if (items.length === 1) {
      if (result.requiresConfirmation || result.code === 'manual-override-required') {
        stopStageClock()
        state.stageLabel = '需要确认'
        stage.textContent = state.stageLabel
        stage.className = 'stage stopped'
        showManualOverride(result.message, items)
      } else if (result.pending) {
        stopStageClock()
        state.stageLabel = '已放入待确认'
        stage.textContent = state.stageLabel
        stage.className = 'stage stopped'
        showToast(result.message || '已放入待确认', false)
      } else if (result.skipped) {
        stopStageClock()
        state.stageLabel = '已跳过'
        stage.textContent = state.stageLabel
        stage.className = 'stage stopped'
        showToast(result.message || '已跳过', false)
      } else if (result.message) {
        const warnings = result.warnings || []
        showToast([result.message, ...warnings].join(' · '), warnings.length > 0)
      }
    } else {
      applyBatchScanResult(result)
    }
  } catch (error) {
    stopStageClock()
    if (error.data) renderSnapshot(error.data)
    if (items.length > 1 && error.data?.result) {
      applyBatchScanResult(error.data.result, error.message)
    } else {
      state.stageLabel = '处理失败'
      stage.textContent = state.stageLabel
      stage.className = 'stage error'
      showToast(error.message)
    }
  } finally {
    busyState.scan = Math.max(0, busyState.scan - 1)
    refreshControlStates()
  }
}

function setRefreshState(active) {
  busyState.refresh = Boolean(active)
  refreshControlStates()
}

async function reprocessHistory() {
  if (!window.confirm('重刷现有 ' + (state.snapshot?.history?.length ?? '全部') + ' 篇笔记？可能联网读取视频材料、调用转写和模型。替换前会保留版本及「我的补充」，生成失败或材料减少将保留旧稿。')) return
  setRefreshState(true)
  try {
    const data = await api('/api/reprocess', { method: 'POST', body: '{}' })
    showToast(data.message || '已开始重刷历史笔记', true)
  } catch (error) {
    showToast(error.message)
    setRefreshState(false)
  }
}

function contentTypeDisplay(data) {
  if (data?.contentTypeDisplay) return data.contentTypeDisplay
  const found = CONTENT_TYPE_OPTIONS.find((item) => item.id === data?.contentType)
  return found ? found.label : '其他'
}

async function updateNoteType(data, select, status) {
  const previous = data.contentTypeLocked ? data.contentType : 'auto'
  select.disabled = true
  try {
    const payload = await api('/api/note-type', {
      method: 'POST',
      body: JSON.stringify({ notePath: data.notePath, contentType: select.value }),
    })
    const result = payload.result || {}
    if (!result.ok) {
      select.value = previous
      showToast('改类型失败：' + String(result.message || '未知原因').slice(0, 120), true)
      return
    }
    const next = {
      ...data,
      contentType: result.contentType,
      contentTypeDisplay: result.contentTypeDisplay,
      contentTypeLocked: result.contentTypeLocked === true,
    }
    if (select.closest('#reader')) {
      Object.assign(data, next)
      status.textContent = (next.contentTypeLocked ? '已锁定 · ' : '自动判定 · ') + contentTypeDisplay(next)
    }
    if (state.summary?.notePath === data.notePath) renderSummary(next, '类型已更新')
    if (Array.isArray(payload.history)) renderHistory(payload.history)
    const warnings = Array.isArray(result.warnings) ? result.warnings.filter(Boolean) : []
    showToast('类型已改为「' + contentTypeDisplay(next) + '」' + (next.contentTypeLocked ? '（已锁定）' : '（自动）') + (warnings.length ? '；' + warnings.join('；') : ''), warnings.length > 0)
  } catch (error) {
    select.value = previous
    showToast('改类型失败：' + (error?.message || error), true)
  } finally {
    select.disabled = false
  }
}

async function resummarizeNote(notePath, button) {
  if (!window.confirm('用这篇笔记的字幕存档重新整理？原笔记会先备份，「我的补充」会保留。')) return
  const original = button.textContent
  button.disabled = true
  button.textContent = '重整理中…'
  try {
    const data = await api('/api/resummarize', { method: 'POST', body: JSON.stringify({ notePath }) })
    if (data.status && data.config) state.snapshot = data
    const result = data.result || {}
    if (!result.ok) {
      showToast('重整理失败：' + String(result.message || '未知原因').slice(0, 120), true)
    } else {
      const warnings = Array.isArray(result.warnings) ? result.warnings.filter(Boolean) : []
      showToast((result.message || '重整理完成') + (warnings.length ? '；' + warnings.join('；') : ''), warnings.length > 0)
      if (data.history) renderHistory(data.history)
      return true
    }
  } catch (error) {
    showToast('重整理失败：' + (error?.message || error), true)
  } finally {
    button.disabled = false
    button.textContent = original
  }
}

function renderCheckPanel(data) {
  const panel = $('checkPanel')
  const list = $('checkList')
  list.replaceChildren()
  for (const item of data.checks || []) {
    const row = el('li', item.ok ? 'ok' : 'bad')
    row.append(el('span', 'check-label', (item.ok ? '✓ ' : '✕ ') + (item.label || item.id)))
    if (item.detail) row.append(el('span', 'check-detail', item.detail))
    if (!item.ok && item.id === 'whisper-cli') {
      const install = el('button', 'button text-button', '安装 whisper-cli')
      install.type = 'button'
      install.title = '执行 brew install whisper.cpp（需要本机已装 Homebrew）'
      install.addEventListener('click', () => installWhisperCli(install))
      row.append(install)
    }
    if (!item.ok && item.id === 'whisper-model') renderModelPicker(row)
    list.append(row)
  }
  panel.hidden = false
}

async function renderModelPicker(row) {
  try {
    const data = await api('/api/whisper-models')
    const box = el('div', 'model-picker')
    for (const model of data.models || []) {
      const card = el('div', 'model-option' + (model.recommended ? ' recommended' : ''))
      const head = el('div', 'model-head')
      head.append(el('strong', '', model.label))
      if (model.recommended) head.append(el('span', 'chip accent', '推荐'))
      head.append(el('span', 'model-size', String(model.sizeMb) + ' MB'))
      card.append(head)
      if (model.note) card.append(el('p', 'model-note', model.note))
      const button = el('button', 'button text-button', '下载')
      button.type = 'button'
      button.addEventListener('click', () => installWhisperModel(button, model))
      card.append(button)
      box.append(card)
    }
    row.append(box)
  } catch { /* 取不到列表时保持纯文本提示 */ }
}

function finishInstallButtons(install = {}) {
  for (const button of document.querySelectorAll('button[data-install-kind]')) {
    if (button.dataset.installKind !== install.kind) continue
    if (install.kind === 'whisper-model' && button.dataset.installModel !== String(install.model || '')) continue
    button.disabled = Boolean(state.snapshot?.status?.readOnly)
    button.textContent = install.kind === 'whisper-cli' ? '安装 whisper-cli' : '下载'
    delete button.dataset.installKind
    delete button.dataset.installModel
  }
}

async function installWhisperModel(button, model) {
  button.disabled = true
  button.textContent = '下载中…'
  button.dataset.installKind = 'whisper-model'
  button.dataset.installModel = model.id
  try {
    const data = await api('/api/install/whisper-model', { method: 'POST', body: JSON.stringify({ model: model.id }) })
    showToast(data.message || '已开始下载', true)
  } catch (error) {
    showToast(error.message)
    finishInstallButtons({ kind: 'whisper-model', model: model.id })
  }
}

async function installWhisperCli(button) {
  button.disabled = true
  button.textContent = '安装中…'
  button.dataset.installKind = 'whisper-cli'
  try {
    const data = await api('/api/install/whisper-cli', { method: 'POST', body: '{}' })
    showToast(data.message || '已开始安装', true)
  } catch (error) {
    showToast(error.message)
    finishInstallButtons({ kind: 'whisper-cli' })
  }
}

async function check() {
  showToast('正在检查…', true)
  try {
    const data = await api('/api/check', { method: 'POST', body: '{}' })
    renderCheckPanel(data)
    const failed = (data.checks || []).filter((item) => !item.ok)
    showToast(failed.length === 0 ? '一切正常' : '有 ' + failed.length + ' 项需要处理')
  } catch (error) {
    showToast(error.message)
  }
}

$('toggle').addEventListener('click', () => {
  if (state.snapshot?.status?.today?.capture === false) {
    if (location.hash !== '#preferences') location.hash = 'preferences'
    else {
      const panel = $('preferences').querySelector('details')
      if (panel) {
        panel.open = true
        panel.scrollIntoView({block:'center'})
      }
    }
    return
  }
  const polling = Boolean(state.snapshot?.status?.polling)
  setStarted(!polling)
})
$('saveInterval').addEventListener('click', saveInterval)
$('noteLayout').addEventListener('change', (event) => saveNoteLayout(event.target.value))
$('interval').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
  saveInterval()
})
$('scan').addEventListener('click', () => scan(false))
$('updateClose').addEventListener('click', () => {
  $('updateBanner').hidden = true
  $('updateDot').classList.add('hidden')
  const latest = $('updateBanner').dataset.latest
  if (latest) {
    try { localStorage.setItem('seen.updateDismissed', latest) } catch { /* 忽略 */ }
  }
})
$('vaultRetry').addEventListener('click', async () => {
  const button = $('vaultRetry')
  const label = button.textContent
  button.disabled = true
  button.textContent = '检测中…'
  try {
    const data = await api('/api/vault/probe', { method: 'POST', body: '{}' })
    try { sessionStorage.removeItem('seen.vaultDismissed') } catch { /* 忽略 */ }
    renderSnapshot(data)
    const vault = data.vault || data.status?.vault || {}
    showToast(vault.ok ? '笔记库已恢复' : '仍然无法访问笔记库，请查看顶部提示。', !vault.ok)
  } catch (error) {
    showToast('检测失败：' + (error?.message || error), true)
  } finally {
    button.disabled = false
    button.textContent = label || '重新检测'
  }
})
$('vaultClose').addEventListener('click', () => {
  $('vaultBanner').hidden = true
  const code = $('vaultBanner').dataset.code
  if (code) {
    try { sessionStorage.setItem('seen.vaultDismissed', code) } catch { /* 忽略 */ }
  }
})
$('historySearch').addEventListener('input', () => {
  renderHistory()
  scheduleVaultSearch()
})
$('historySubject').addEventListener('change', () => renderHistory())
$('historyType')?.addEventListener('change', () => renderHistory())
$('scanForce').addEventListener('click', () => scan(true))
$('reprocess').addEventListener('click', reprocessHistory)
$('manualUrl').addEventListener('input', fitManualUrl)
$('manualUrl').addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  if (!event.repeat && !$('scan').disabled && !$('scanForce').disabled) scan(false)
})
$('check').addEventListener('click', check)
$('checkClose').addEventListener('click', () => { $('checkPanel').hidden = true })
$('pendingMore')?.addEventListener('click', loadMorePending)
$('conceptToggle')?.addEventListener('click', toggleConceptBrowse)
$('tagToggle')?.addEventListener('click', toggleTagBrowse)
$('askButton')?.addEventListener('click', askLibrary)
$('askInput')?.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
  if (!event.shiftKey) { event.preventDefault(); askLibrary() }
})

setInterval(updateStageClock, 1000)
const appearance = setupAppearance({ $, el, api, showToast })
setupTaskUI()
const initialStatus = load()
connect()
initialStatus.then(handleSettingsHash)

// ---------------- 模型设置 ----------------
const settingsState = { providers: [], groups: [] }

function renderProviderOptions() {
  const select = $('providerSelect')
  select.replaceChildren()
  const grouped = {}
  for (const provider of settingsState.providers) {
    const key = provider.group || '其它'
    if (!grouped[key]) grouped[key] = []
    grouped[key].push(provider)
  }
  for (const name of settingsState.groups) {
    const list = grouped[name] || []
    if (!list.length) continue
    const group = document.createElement('optgroup')
    group.label = name
    for (const provider of list) {
      const option = document.createElement('option')
      option.value = provider.id
      option.textContent = provider.name
      group.append(option)
    }
    select.append(group)
  }
}

function setModelOptions(models, selected) {
  const select = $('modelSelect')
  select.replaceChildren()
  const list = []
  for (const item of Array.isArray(models) ? models : []) {
    const text = String(item || '').trim()
    if (text && !list.includes(text)) list.push(text)
  }
  if (selected && !list.includes(selected)) list.unshift(selected)
  if (!list.length) {
    const option = document.createElement('option')
    option.value = ''
    option.textContent = '（点「获取模型列表」或手动输入）'
    select.append(option)
  }
  for (const text of list) {
    const option = document.createElement('option')
    option.value = text
    option.textContent = text
    select.append(option)
  }
  if (selected) select.value = selected
}

function applyPreset(id) {
  const provider = settingsState.providers.find((item) => item.id === id)
  if (!provider) return
  const baseURL = $('baseUrlInput')
  baseURL.value = provider.baseURL || ''
  baseURL.readOnly = id !== 'custom'
  setModelOptions(provider.models || [], '')
  $('customModel').value = ''
  $('fallbackModel').value = ''
  $('settingsResult').textContent = provider.note || ''

  const isLocal = provider.group === '本地'
  const keyInput = $('apiKeyInput')
  keyInput.disabled = isLocal
  keyInput.placeholder = isLocal ? '本地服务通常不需要 API Key' : '粘贴 API Key'
  keyInput.value = ''
}

function currentForm() {
  const keyInput = $('apiKeyInput')
  return {
    provider: $('providerSelect').value,
    baseURL: $('baseUrlInput').value.trim(),
    fallbackModel: $('fallbackModel').value.trim(),
    model: $('customModel').value.trim() || $('modelSelect').value,
    apiKey: keyInput.disabled ? '' : keyInput.value.trim(),
  }
}

const checkStorage = setupStorage({ $, api, el, closeSettingsDialog })
const settingsTabs = document.querySelectorAll('.settings-switch button')
let modelRequest = 0
let modelLoaded = false
let usageRequest = 0

function formatUsageNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number.toLocaleString('zh-CN') : '—'
}

function formatUsageDuration(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return '—'
  return number < 1000 ? Math.round(number) + ' ms' : (number / 1000).toFixed(1) + ' s'
}

async function loadUsageSummary() {
  const request = ++usageRequest
  const text = $('usageSummaryText')
  const detail = $('usageSummaryDetail')
  if (!text || !detail) return
  text.textContent = '正在读取本月用量…'
  detail.textContent = ''
  try {
    const data = await api('/api/usage')
    if (request !== usageRequest) return
    const summary = data.summary || {}
    const hasUsage = Number(summary.usageAvailableCalls) > 0
    const tokens = hasUsage
      ? '输入 ' + formatUsageNumber(summary.inputTokens) + ' · 输出 ' + formatUsageNumber(summary.outputTokens) + ' · 总计 ' + formatUsageNumber(summary.totalTokens)
      : 'Token 未知（没有可用的 usage 返回）'
    text.textContent = (summary.month || data.month || '本月') + '：业务调用 ' + formatUsageNumber(summary.businessCalls) +
      ' 次 · 实际请求 ' + formatUsageNumber(summary.actualRequests ?? summary.requests) + ' 次（含重试/备用模型）· 耗时 ' +
      formatUsageDuration(summary.elapsedMs) + ' · ' + tokens
    const stages = Array.isArray(summary.byStage) ? summary.byStage.slice(0, 4) : []
    detail.textContent = '有 usage 返回 ' + formatUsageNumber(summary.usageAvailableCalls) + ' 次，未知 ' +
      formatUsageNumber(summary.usageUnknownCalls) + ' 次' +
      (stages.length ? ' · 阶段：' + stages.map(item => item.stage + ' ' + formatUsageNumber(item.businessCalls) + ' 次/' + formatUsageNumber(item.actualRequests ?? item.requests) + ' 请求').join('、') : '')
  } catch (error) {
    if (request === usageRequest) text.textContent = '本月用量读取失败：' + error.message
  }
}

function showSettingsSection(tab) {
  for (const button of settingsTabs) {
    button.setAttribute('aria-pressed', String(button === tab))
    const panel = $(button.getAttribute('aria-controls'))
    panel.hidden = button !== tab
    if (!panel.hidden) panel.querySelector('.settings-fields').scrollTop = 0
  }
  if (tab === $('showStorage')) checkStorage()
  if (tab === $('showModel')) {
    if (!modelLoaded) loadModelSettings()
    void loadUsageSummary()
  }
}

function openSettings(event) {
  const source = event?.currentTarget
  const reason = state.snapshot?.status?.readOnlyReason
  const recovery = reason?.startsWith('storage-') || reason === 'state-unreadable'
  let tab = $('showModel')
  if (source?.classList.contains('open-appearance')) tab = $('showAppearance')
  else if (source !== $('llmPill') && recovery) tab = $('showStorage')
  showSettingsSection(tab)
  $('settingsDialog').showModal()
  tab.focus({ preventScroll: true })
}

async function loadModelSettings() {
  const request = ++modelRequest
  $('settingsForm').inert = true
  $('settingsStatus').textContent = '正在读取模型设置…'
  try {
    const data = await api('/api/llm')
    if (request !== modelRequest) return
    settingsState.providers = data.providers || []
    settingsState.groups = data.groups || []
    settingsState.mnemonAvailable = Boolean(data.mnemonAvailable)
    settingsState.mnemonDisabled = Boolean(data.mnemonDisabled)
    renderProviderOptions()

    $('settingsStatus').textContent = data.source === 'none'
      ? '尚未配置模型，处理视频前请先设置'
      : '当前：' + (data.provider || '') + ' / ' + (data.model || '') + '（来源：' + data.source + '）'

    const current = data.saved || data
    const preset = settingsState.providers.find(item => item.id === current.provider && item.baseURL === current.baseURL)
    const id = data.source === 'none' ? 'deepseek' : preset?.id || 'custom'
    $('providerSelect').value = id
    applyPreset(id)
    if (data.source !== 'none') {
      $('fallbackModel').value = current.fallbackModel || ''
      $('baseUrlInput').value = current.baseURL || ''
      setModelOptions([...(preset?.models || []), ...(data.health?.models || [])], current.model)
      if (current.maskedKey && !$('apiKeyInput').disabled) {
        $('apiKeyInput').placeholder = '已配置 ' + current.maskedKey + '（同一服务留空沿用）'
      }
    }

    const mnemon = $('mnemonToggle')
    mnemon.disabled = !data.mnemonAvailable || Boolean(data.mnemonDisabled || state.snapshot?.status?.readOnly)
    mnemon.checked = Boolean(data.enableMnemon)
    if (state.snapshot?.status?.readOnly) $('settingsStatus').append('。只读模式，可测试连接，无法保存设置。')
    $('mnemonHint').textContent = data.mnemonDisabled ? '已由环境变量停用'
      : data.mnemonAvailable ? '开启后将新摘要写入本机 mnemon' : '未检测到 mnemon CLI'

    modelLoaded = true
    $('settingsForm').inert = false
  } catch {
    if (request === modelRequest) $('settingsStatus').textContent = '读取失败，点击「模型设置」重试。'
  }
}

async function fetchModelList() {
  const form = currentForm()
  $('settingsResult').textContent = '正在获取模型列表…'
  try {
    const data = await api('/api/llm/models', { method: 'POST', body: JSON.stringify(form) })
    const current = currentForm()
    if (current.provider !== form.provider || current.baseURL !== form.baseURL) return
    if (!data.ok) {
      $('settingsResult').textContent = '获取失败：' + (data.detail || '未知错误')
      return
    }
    setModelOptions(data.models, current.model)
    $('settingsResult').textContent = '获取到 ' + data.models.length + ' 个模型'
  } catch (error) {
    $('settingsResult').textContent = '获取失败：' + error.message
  }
}

async function testCurrent() {
  const form = currentForm()
  if (!form.baseURL || !form.model) {
    $('settingsResult').textContent = '先选择供应商并确定模型'
    return
  }
  $('settingsResult').textContent = '测试中…'
  try {
    const data = await api('/api/llm/test', { method: 'POST', body: JSON.stringify(form) })
    $('settingsResult').textContent = data.ok
      ? '✓ 连接正常（' + data.latency + ' ms）'
      : '✗ ' + (data.detail || '连接失败')
  } catch (error) {
    $('settingsResult').textContent = '✗ ' + error.message
  }
}

async function saveSettings(event) {
  if (event) event.preventDefault()
  if (state.snapshot?.status?.readOnly) return
  const form = currentForm()
  if (!form.baseURL || !form.model) {
    $('settingsResult').textContent = '请先确定 baseURL 和模型'
    return
  }
  $('settingsResult').textContent = '保存并测试…'
  try {
    const payload = { ...form, enableMnemon: $('mnemonToggle').checked }
    const data = await api('/api/llm', { method: 'POST', body: JSON.stringify(payload) })
    await api('/api/config', { method: 'POST', body: JSON.stringify({ editorPass: $('settingsEditorPass').checked }) })
    $('settingsResult').textContent = (data.ok ? '已保存 ✓（' + data.test.latency + ' ms）' : '已保存，但测试未通过：' + data.test.detail) + (data.mnemonNote ? '　' + data.mnemonNote : '')
    showToast(data.ok ? '模型已保存：' + data.saved.model : '模型已保存，但暂时连不上')
    await load()
  } catch (error) {
    $('settingsResult').textContent = '保存失败：' + error.message
  }
}

function closeSettingsDialog() {
  $('settingsDialog').close()
  if (location.hash === '#settings') {
    history.replaceState(null, '', location.pathname + location.search)
  }
}

function handleSettingsHash() {
  if (location.hash === '#settings') openSettings()
}

function updateNavigation() {
  document.dispatchEvent(new Event('seen:route'))
}

$('llmPill').addEventListener('click', openSettings)
$('navSettings').addEventListener('click', openSettings)
for (const button of document.querySelectorAll('.open-appearance')) button.addEventListener('click', openSettings)
for (const tab of settingsTabs) tab.addEventListener('click', () => showSettingsSection(tab))
$('closeAppearance').addEventListener('click', closeSettingsDialog)
$('navUpdate').addEventListener('click', checkForUpdates)
$('closeSettings').addEventListener('click', closeSettingsDialog)
$('settingsDialog').addEventListener('close', () => {
  modelRequest++
  modelLoaded = false
  usageRequest++
  $('apiKeyInput').value = ''
  if (location.hash === '#settings') {
    history.replaceState(null, '', location.pathname + location.search)
  }
})
window.addEventListener('hashchange', handleSettingsHash)
window.addEventListener('hashchange', updateNavigation)
updateNavigation()
$('settingsForm').addEventListener('submit', saveSettings)
$('baseUrlInput').addEventListener('input', () => { $('fallbackModel').value = '' })
$('providerSelect').addEventListener('change', (event) => applyPreset(event.target.value))
$('modelSelect').addEventListener('change', () => { $('customModel').value = '' })
$('fetchModels').addEventListener('click', fetchModelList)
$('testLlm').addEventListener('click', testCurrent)

// 学习页首次绘制依赖只读状态与笔记库路径，和脚本并行加载。
Promise.all([import('./study.js'), initialStatus])
  .then(([{ mount, mountCollectionImport }]) => {
    mount({ api, el, load, showToast, openNote: openNoteInObsidian, updateNoteType, resummarizeNote, types: CONTENT_TYPE_OPTIONS, state })
    collectionImportUi = mountCollectionImport({ api, el, showToast, state })
  })
  .catch(error=>showToast('学习面板载入失败 · '+error.message,true))
