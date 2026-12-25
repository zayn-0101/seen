import { setupNavigation } from './navigation.js'
import { toolsView } from './study-tools.js'
import { renderMarkdown } from './markdown.js'
import { readerCards } from './reader-cards.js'

// 整页刷新时只清空一次本轮临时复测；页面内路由切换不会重复清空。
let retestClearedThisLoad = false

// 轻复习只对忘了/模糊展示原片证据；本轮临时复测只走独立的 retest 接口。
export function ratingNeedsEvidence(rating) {
  return rating === 'again' || rating === 'hard'
}

export function evidenceSupplementText(item) {
  const text = String(item?.text || '').trim()
  const url = String(item?.url || '').trim()
  return (text + (url ? '（原片：' + url + '）' : '')).slice(0, 2000)
}

export function normalizeRetestState(data) {
  const items = Array.isArray(data?.items) ? data.items : []
  const count = Number(data?.count)
  const total = Number(data?.total)
  return {
    count: Number.isFinite(count) ? count : items.length,
    total: Number.isFinite(total) ? total : items.length,
    ...(data?.unavailable > 0 ? { unavailable: data.unavailable } : {}),
    items,
  }
}

export function findTranscriptMatches(text, query) {
  const term = String(query || '').trim()
  if (!term) return []
  const needle = term.toLowerCase()
  const matches = []
  String(text ?? '').split('\n').forEach((line, lineIndex) => {
    const lower = line.toLowerCase()
    let from = 0
    while (from <= lower.length - needle.length) {
      const index = lower.indexOf(needle, from)
      if (index < 0) break
      matches.push({
        lineIndex,
        index,
        line,
        stamp: line.match(/^\[([\d:]+)\]/)?.[1] || '',
        length: needle.length,
      })
      from = index + Math.max(1, needle.length)
    }
  })
  return matches
}

export function transcriptTimeUrl(item, stamp) {
  if (!stamp || item?.source === 'douyin' || !/^https?:/.test(item?.url || '')) return ''
  try {
    const url = new URL(item.url)
    const seconds = stamp.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
    url.searchParams.set('t', seconds + (item.source === 'youtube' ? 's' : ''))
    return url.href
  } catch {
    return ''
  }
}

export const KNOWLEDGE_DIFF_RELATION_NAMES = {
  common: '共同点',
  addition: '补充',
  disagreement: '分歧',
  example: '例证',
}

export function knowledgeDiffRelationName(relation) {
  return KNOWLEDGE_DIFF_RELATION_NAMES[relation] || String(relation || '')
}

export function knowledgeDiffSecondsLabel(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return ''
  const whole = Math.floor(seconds)
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0')
}

export function knowledgeDiffTimeUrl(url, seconds) {
  if (!Number.isFinite(seconds) || seconds < 0 || typeof url !== 'string' || !/^https?:\/\//i.test(url)) return ''
  try {
    const target = new URL(url)
    const youtube = /(^|\.)youtube\.com$|(^|\.)youtu\.be$/i.test(target.hostname)
    target.searchParams.set('t', Math.floor(seconds) + (youtube ? 's' : ''))
    return target.href
  } catch {
    return ''
  }
}

export function shouldRefreshOnVisible({ visibilityState, dialogOpen, view, editing, hasDraft }) {
  return visibilityState === 'visible' && !dialogOpen && view === 'today' && !editing && !hasDraft
}

// 阅读笔记使用本地 Markdown 视图。字幕、文件名和错误仍按纯文本显示。
export function mount({
  api,
  el,
  load,
  showToast,
  openNote,
  updateNoteType,
  resummarizeNote,
  types,
  state,
}) {
  const $ = (id) => document.getElementById(id)
  const page = $('study'),
    dialog = $('reading'),
    reader = $('reader')
  const navigate = setupNavigation(document)
  const get = (path, params = {}) => api('/api/' + path + '?' + new URLSearchParams(params))
  const post = (path, data) => api('/api/' + path, { method: 'POST', body: JSON.stringify(data) })
  const markdown = (text, options) => renderMarkdown(text, { el, openNote, ...options })
  const title = (text) => el('h1', 'study-title', text)
  const label = (text) => el('p', 'label', text)
  const day = (ms) =>
    new Date(ms).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })
  const row = (...nodes) => {
    const box = el('div', 'study-row')
    box.append(...nodes)
    return box
  }
  const group = (name, ...nodes) => {
    const box = el('section', 'study-group')
    box.append(el('h2', '', name), ...nodes)
    return box
  }
  const link = (text, href, cls = 'quiet') => {
    const a = el('a', cls, text)
    if (/^https?:\/\//i.test(href)) {
      a.href = href
      a.target = '_blank'
      a.rel = 'noreferrer'
    } else if (href?.startsWith('#')) a.href = href
    else a.hidden = true
    return a
  }
  function warn(error) {
    if (dialog.open) {
      $('readerNotice').textContent = error.message
    } else showToast(error.message)
  }
  function button(text, fn, cls = 'quiet') {
    const b = el('button', cls, text)
    b.type = 'button'
    b.onclick = async () => {
      // 保留键盘焦点。控件自身的 disabled（例如对照篇数不足）由对应表单负责。
      if (b.ariaBusy === 'true' || b.disabled) return
      b.ariaBusy = 'true'
      try {
        await fn(b)
      } catch (e) {
        warn(e)
      } finally {
        b.ariaBusy = 'false'
      }
    }
    return b
  }
  function select(options, chosen) {
    const box = el('select', 'study-field')
    for (const [value, text] of options) box.add(new Option(text, value, false, value === chosen))
    return box
  }
  function openOriginal(notePath, cls = 'quiet') {
    // 所有打开 Obsidian 的入口都经服务端校验，不再生成 obsidian:// 直链。
    const b = button('在 Obsidian 中打开', () => post('notes/open', { notePath }), cls)
    b.title = '由本机服务校验后打开 Obsidian'
    return b
  }
  const readOnly = () => Boolean(state.snapshot?.status?.readOnly)
  const drafts = new Map()
  function reflection(notePath, onSaved) {
    if (readOnly()) return label('只读浏览，可在 Obsidian 中查看原文。')
    const input = el('textarea', 'thought')
    input.placeholder = '这次想到什么？写一句就好。'
    input.setAttribute('aria-label', '给这篇笔记写补充')
    input.rows = 1
    input.value = drafts.get(notePath) || ''
    input.oninput = () => drafts.set(notePath, input.value)
    const save = button('写进笔记', async () => {
      if (!input.value.trim()) {
        input.focus()
        return
      }
      const text = input.value
      await post('notes/reflection', { notePath, text })
      if (drafts.get(notePath) === text) drafts.delete(notePath)
      if (input.value === text) input.value = ''
      save.textContent = '已保存'
      setTimeout(() => (save.textContent = '写进笔记'), 1800)
      if (onSaved) await onSaved()
    })
    return row(input, save)
  }
  function noteButton(item, reason = '') {
    const detail = reason || item.reason
    const b = button('', () => open(item.notePath), 'reading-link' + (detail ? '' : ' simple'))
    b.append(
      el('span', '', item.subject || '笔记'),
      el('strong', '', item.title)
    )
    if (detail) b.append(el('span', '', detail))
    return b
  }
  const fold = (heading, ...nodes) => {
    const d = el('details', 'fold')
    d.append(el('summary', '', heading), ...nodes)
    return d
  }
  function knowledgeDiffPanel(notePath, data) {
    const candidates = data.links.slice(0, 4)
    const panel = fold('知识对照')
    panel.classList.add('knowledge-diff-panel')
    const picker = select(
      candidates.map((item) => [item.notePath, item.title || item.notePath]),
      candidates[0].notePath
    )
    picker.value = candidates[0].notePath
    picker.setAttribute('aria-label', '选择要对照的相关笔记')
    picker.classList.add('knowledge-diff-select')
    const result = el('div', 'knowledge-diff-result')
    const evidence = (heading, side, source) => {
      const box = el('div', 'knowledge-diff-side')
      box.append(el('h4', '', heading), el('blockquote', 'knowledge-diff-evidence', side.evidence || ''))
      const seconds = Number(side.seconds)
      if (Number.isFinite(seconds) && seconds >= 0) {
        const text = knowledgeDiffSecondsLabel(seconds)
        const url = knowledgeDiffTimeUrl(source?.url || '', seconds)
        box.append(url ? link(text, url, 'knowledge-diff-time') : el('span', 'knowledge-diff-time', text))
      }
      return box
    }
    const renderResult = (answer, previousNotePath) => {
      result.replaceChildren()
      const items = Array.isArray(answer?.items) ? answer.items : []
      if (!items.length) {
        result.append(el('p', 'knowledge-diff-empty', '两篇笔记没有找到两边都有原文依据的对照。'))
        return
      }
      const previous = candidates.find((candidate) => candidate.notePath === previousNotePath) || {}
      for (const item of items) {
        const box = el('article', 'knowledge-diff-item')
        box.setAttribute('data-relation', String(item.relation || ''))
        box.append(
          el('h3', 'knowledge-diff-relation', knowledgeDiffRelationName(item.relation)),
          el('p', 'knowledge-diff-explanation', item.explanation || '')
        )
        if (item.conditions) box.append(el('p', 'knowledge-diff-conditions', '条件：' + item.conditions))
        const sides = el('div', 'knowledge-diff-sides')
        sides.append(evidence('当前笔记', item.current || {}, data.row), evidence('旧笔记', item.previous || {}, previous))
        box.append(sides)
        result.append(box)
      }
      if (answer.reportPath) {
        result.append(button('打开对照报告', () => post('notes/open', { notePath: answer.reportPath }), 'quiet'))
      }
    }
    const generate = button('生成知识对照', async () => {
      const previousNotePath = picker.value || candidates[0].notePath
      result.replaceChildren(label('正在生成知识对照…'))
      try {
        const answer = await post('knowledge-diff', { notePath, previousNotePath })
        renderResult(answer, previousNotePath)
      } catch (error) {
        result.replaceChildren(el('p', 'reading-error', error.message))
        throw error
      }
    }, 'solid')
    const disclaimer = el('p', 'knowledge-diff-disclaimer', '模型归纳，非事实核验。证据只证原文出处，不代表事实已核实。')
    panel.append(disclaimer, label('选择一篇相关笔记，由你主动生成知识对照。'), row(picker, generate), result)
    return panel
  }
  let serial = 0,
    seq = 0,
    shortcut = null
  dialog.addEventListener('close', () => { seq++ })
  async function open(notePath, q = '', refresh = '') {
    const req = ++seq
    const data = await get('explore', { notePath, q })
    if (req !== seq) return
    const item = data.row
    $('readerNotice').textContent = ''
    const renderNote = text => markdown(text, { frontmatter: true, notePath })
    const readAgain = button('重新读取', () => open(notePath, q, 'reload'), 'reader-reload')
    readAgain.title = '从 Obsidian 笔记库重新读取正文和补充'
    $('readerControls').replaceChildren(readAgain, openOriginal(notePath, 'reader-open'))
    const showManual = refresh === 'saved' || (refresh === 'reload' && reader.querySelector('.reader-manual')?.open)
    reader.replaceChildren(label(item.subject + '　' + day(item.createdAt)), title(data.readingTitle || item.title))
    const removeNote = async () => {
      if (!confirm('移出后将暂停推荐和复习，保留原文件，可随时恢复。')) return
      await post('notes/remove', { notePath })
      dialog.close()
      await load()
      await route()
    }
    const deleteNote = async () => {
      if (!confirm('彻底删除这篇笔记？\n拾影会先核对并备份原文和对应字幕，再删除文件和登记。若没有同一视频的其他笔记，将停止自动收录这个视频。')) return
      try {
        await post('notes/delete', { notePath, hash: data.hash })
        dialog.close()
        await load()
        await route()
      } catch (error) {
        if (error?.data?.code === 'note-has-sessions') {
          if (confirm(error.message + '\n\n是否改为「移出知识库」？')) {
            await post('notes/remove', { notePath })
            dialog.close()
            await load()
            await route()
          }
          return
        }
        throw error
      }
    }
    const actions = row(link('打开原片', item.url))
    const star = button(item.star ? '取消想记住' : '想记住', async () => {
      await post('today/feedback', { notePath, action: item.star ? 'unstar' : 'star' })
      item.star = !item.star
      star.textContent = item.star ? '取消想记住' : '想记住'
    })
    if (!readOnly()) {
      actions.append(
        star,
        button('移出知识库', removeNote, 'quiet'),
        button('彻底删除', deleteNote, 'quiet danger')
      )
    }
    reader.append(actions, reflection(notePath, async () => {
      if (req === seq && dialog.open) await open(notePath, q, 'saved')
    }))
    if (item.qualityReasons?.length) reader.append(label('复习准备度 ' + item.quality + '/5 · ' + item.qualityReasons.join('、')))
    if (data.manual) {
      const manual = fold('我的补充', markdown(data.manual, { notePath }))
      manual.classList.add('reader-manual')
      manual.open = !!showManual
      reader.append(manual)
    }
    const evidence = data.evidence
    if (evidence) {
      const excerpt = fold('字幕中的相关片段', el('p', 'quote', evidence.text))
      // 从检索或复习进入时直接定位相关片段。日常阅读优先展示笔记摘要。
      excerpt.open = Boolean(q)
      if (Number.isFinite(evidence.time) && item.source !== 'douyin')
        excerpt.append(link('从这里播放', evidence.url))
      reader.append(excerpt)
    }
    reader.append(renderNote(data.text))
    const hasTranscript = Boolean(String(data.transcript || '').trim())
    if (hasTranscript) {
      const source = el('pre', 'reading-text')
      const lines = data.transcript.split('\n')
      const lineNodes = lines.map((line, index) => {
        const span = el('span', 'transcript-line', line + (index < lines.length - 1 ? '\n' : ''))
        span.id = 'transcript-line-' + req + '-' + index
        source.append(span)
        return span
      })
      const search = el('input', 'study-field')
      search.placeholder = '在字幕里找一句话'
      search.setAttribute('aria-label', search.placeholder)
      const results = el('div', 'find-lines')
      const locateLine = (index) => {
        for (const node of lineNodes) node.classList?.remove?.('located')
        const target = lineNodes[index]
        if (!target) return
        target.classList?.add?.('located')
        if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'center', behavior: 'smooth' })
        if (typeof target.focus === 'function') {
          target.tabIndex = -1
          target.focus({ preventScroll: true })
        }
      }
      search.oninput = () => {
        results.replaceChildren()
        const term = search.value.trim()
        if (!term) return
        const matches = findTranscriptMatches(data.transcript, term)
        if (!matches.length) {
          results.append(label('没找到匹配的原句'))
          return
        }
        results.append(label('找到 ' + matches.length + ' 处匹配'))
        for (const match of matches) {
          const hit = el('div', 'transcript-hit')
          const quote = el('p', 'quote')
          const before = match.line.slice(0, match.index)
          const text = match.line.slice(match.index, match.index + match.length)
          const after = match.line.slice(match.index + match.length)
          quote.append(before, el('mark', '', text), after)
          const actions = el('div', 'transcript-hit-actions')
          actions.append(button('定位字幕行', () => locateLine(match.lineIndex), 'quiet'))
          const url = transcriptTimeUrl(item, match.stamp)
          if (url) actions.append(link('跳到原片', url))
          hit.append(quote, actions)
          results.append(hit)
        }
      }
      reader.append(fold('查看字幕原文', search, results, source))
    }
    reader.append(readerCards({
      el, rate, readOnly,
      loadCards: () => get('reviews', { scope: 'card', all: '1', notePath }),
    }))
    if (data.links.length) {
      reader.append(group('相关笔记', ...data.links.slice(0, 4).map(rel => noteButton(rel))))
      if (!readOnly()) reader.append(knowledgeDiffPanel(notePath, data))
    }
    const subject = el('input', 'study-field')
    subject.value = item.subject
    subject.setAttribute('aria-label', '学科')
    const type = select(
      [['auto', '自动判断类型'], ...types.map((t) => [t.id, t.label])],
      item.contentTypeLocked ? item.contentType : 'auto'
    )
    type.setAttribute('aria-label', '类型')
    const status = label('')
    status.setAttribute('role', 'status')
    type.onchange = () => updateNoteType(item, type, status)
    const versions = el('div')
    const versionPanel = fold('版本历史', versions)
    versionPanel.ontoggle = async () => {
      if (!versionPanel.open) return
      try {
        const list = await get('notes/versions', { notePath })
        versions.replaceChildren()
        if (!list.versions.length) versions.append(label('还没有历史版本。'))
        for (const v of list.versions) {
          if (v.invalid) {
            versions.append(label(v.reason))
            continue
          }
          const comparison = el('div', 'version-comparison')
          const link = button(
            new Date(v.at).toLocaleString() + '　' + v.reason + '　' + v.cards + ' 张卡片',
            async () => {
              if (comparison.childElementCount) {
                comparison.replaceChildren()
                link.setAttribute('aria-expanded', 'false')
                return
              }
              const diff = await get('notes/versions', { notePath, id: v.id })
              const box = el('div', 'changes')
              box.append(
                group('当时', renderNote(diff.previous), fold('查看源文件', el('pre', 'reading-text', diff.previous))),
                group('现在', renderNote(diff.current), fold('查看源文件', el('pre', 'reading-text', diff.current)))
              )
              link.setAttribute('aria-expanded', 'true')
              comparison.append(
                box,
                button(
                  '恢复这一版，保留当前补充与答题进度',
                  async () => {
                    if (!confirm('恢复这篇笔记的历史版本？当前内容会先备份。')) return
                    await post('notes/restore-version', { notePath, id: v.id, hash: diff.hash })
                    await load()
                    await open(notePath)
                  },
                  'solid'
                )
              )
            }
          )
          link.setAttribute('aria-expanded', 'false')
          versions.append(link, comparison)
        }
      } catch (e) {
        warn(e)
      }
    }
    if (!readOnly()) {
      const manageActions = [
        button('移出知识库', removeNote, 'quiet'),
        button('彻底删除', deleteNote, 'quiet danger'),
      ]
      if (hasTranscript) {
        manageActions.unshift(button('用存档重新整理', async (b) => {
          const changed = await resummarizeNote(notePath, b)
          if (changed && seq === req && dialog.open) await open(notePath)
        }))
      }
      reader.append(
        versionPanel,
        fold(
          '整理与管理',
          row(
            subject,
            button('调整学科', async () => {
              await post('notes/subject', { notePath, subject: subject.value, hash: data.hash })
              await load()
              await open(notePath)
            }),
            type,
            status
          ),
          row(...manageActions)
        )
      )
    }
    if (!dialog.open) dialog.showModal()
    if (refresh) {
      if (refresh === 'reload') readAgain.focus({ preventScroll: true })
      readAgain.textContent = refresh === 'saved' ? '已保存' : '已重读'
      setTimeout(() => (readAgain.textContent = '重新读取'), 1600)
    } else dialog.scrollTop = 0
  }

  const tools = toolsView({
    markdown,
    get,
    post,
    el,
    button,
    group,
    fold,
    link,
    label,
    select,
    noteButton,
    open,
    row,
    title,
    load,
    state,
    showToast,
    route,
    day,
  })
  const attempts = new WeakMap()
  async function rate(c, rating) {
    let attempt = attempts.get(c)
    if (attempt?.rating !== rating || attempt.revision !== c.revision) {
      attempt = { notePath: c.notePath, cardId: c.cardId, revision: c.revision, rating, operationId: crypto.randomUUID() }
      attempts.set(c, attempt)
    }
    const result = await post('reviews', attempt)
    attempts.delete(c)
    return result
  }
  async function home(box) {
    const [data, reviews] = await Promise.all([get('today'), get('reviews', { scope: 'card' })])
    const item = data.item
    const heading = el('header', 'dayline')
    heading.append(
      title('今日重温'),
      label(new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }))
    )
    box.append(heading)
    const feature = el('section', 'feature')
    if (!item) {
      feature.append(
        el('h2', '', '留点好奇，明天再来。'),
        el('p', 'lead', '今天没有合适的旧笔记。可以随意翻翻知识库，或记下一段新见闻。'),
        row(link('翻翻知识库', '#knowledge', 'solid'), link('添加视频', '#workspace'))
      )
    } else {
      const notePath = item.notePath
      const action = async (action) => {
        if (readOnly()) return open(notePath)
        await post('today/feedback', { notePath, action, operationId: crypto.randomUUID() })
        if (action === 'open') await open(notePath)
        else await route()
      }
      const paths = row(
        button('展开看看', () => action('open'), 'solid'),
        openOriginal(notePath),
        link('回到原片', item.url)
      )
      paths.classList.add('today-actions')
      feature.append(
        label(item.subject + '　' + day(item.createdAt) + ' 收录'),
        el('h2', '', item.title),
        el('p', 'lead', item.answer || item.summary),
        paths
      )
      if (!readOnly()) {
        const choices = row(
          button(data.star ? '取消想记住' : '想记住', () => action(data.star ? 'unstar' : 'star'), 'sub-action'),
          button('换一条', () => action('next'), 'sub-action'),
          button('少看 30 天', () => action('quiet'), 'sub-action')
        )
        choices.classList.add('today-choices')
        feature.append(choices)
      }
      if (data.hint && location.hash !== '#settings' && !state.snapshot?.status?.readOnly)
        post('today/feedback', { notePath, action: 'seen' }).catch(() => {})
    }
    box.append(feature)
    if (item) box.append(reflection(item.notePath))
    if (Array.isArray(data.reflections) && data.reflections.length) {
      const related = el('section', 'today-reflections')
      related.append(
        el('h2', '', '以前写下的想法'),
        label('这些是你写在相关笔记「我的补充」里的思考，只在今天页本机并置，不会发给模型。' +
          (data.reflectionHint ? ' 共 ' + data.reflectionHint + ' 段相关手写。' : ''))
      )
      for (const thought of data.reflections) {
        const card = el('article', 'reflection-card')
        const clues = []
        if (thought.sameConcept) {
          clues.push('同概念' + (thought.concepts?.length ? '：' + thought.concepts.join('、') : ''))
        }
        if (thought.sameSubject) clues.push('同学科' + (thought.subject ? '：' + thought.subject : ''))
        const meta = [thought.date, ...clues].filter(Boolean).join(' · ')
        card.append(
          el('h3', '', thought.title),
          label(meta),
          el('blockquote', 'reflection-text', thought.text),
          button('打开这篇笔记', () => open(thought.notePath), 'quiet')
        )
        related.append(card)
      }
      box.append(related)
    }
    const n = reviews.cards.length
    const line = row(
      el('strong', '', n ? '有空，试试这 ' + n + ' 道题' : '想再想想？'),
      link(n ? '开始轻复习' : '随意翻卡', '#cards', 'solid')
    )
    line.classList.add('invitation')
    box.append(line)
    if (item) {
      if (data.links.length) box.append(group('你可能还记得', ...data.links.map((l) => noteButton(l))))
      box.append(
        group(
          '沿着这个问题继续看',
          el('p', 'lead', data.prompt),
          row(
            button('在笔记库里找', () => {
              $('historySearch').value = item.concepts?.[0] || item.subject
              $('historySearch').dispatchEvent(new Event('input'))
              location.hash = 'knowledge'
            }),
            link('去浏览器搜索', 'https://www.google.com/search?q=' + encodeURIComponent(data.prompt))
          )
        )
      )
    }
  }

  async function cards(box, more = false) {
    const pageId = serial
    const result = await get('reviews', { scope: 'card', more: more ? '1' : '0' })
    const list = result.cards || []
    let retest = normalizeRetestState(result.retest)
    const evidenceCache = new Map()
    const appendedEvidence = new Set()
    let pos = 0
    let retestMode = false
    let retestIndex = 0
    let retestShowAnswer = false
    let displayId = 0

    const focusStable = () => {
      if (location.hash !== '#cards') return
      box.tabIndex = -1
      if (typeof box.focus === 'function') box.focus({ preventScroll: true })
    }
    const cardKey = (c) => String(c.notePath || '') + '::' + String(c.cardId || '')
    const target = ({ notePath, cardId, contentRevision }) => ({ notePath, cardId, contentRevision })
    const inRetest = c => retest.items.some(item => cardKey(item) === cardKey(c) && item.contentRevision === c.contentRevision)
    const ratingLabel = (rating) => rating === 'again' ? '忘了' : rating === 'hard' ? '有点模糊' : rating === 'easy' ? '记住了' : ''
    let retestBusy = false
    let retestRequest = 0
    let graded = false
    let syncAddButton
    const currentView = id => id === displayId && pageId === serial
    async function clearRetest() {
      const request = ++retestRequest
      const data = await post('retest/clear', {})
      if (request !== retestRequest || pageId !== serial) return
      retest = normalizeRetestState(data)
      if (retestMode) {
        retestMode = false
        retestShowAnswer = false
        display()
      } else renderRetestSummary()
      showToast('已清空本轮临时复测')
    }

    // 以本次加入的编号找回目标，列表缩短时绝不把揭晓或评分转给另一道题。
    async function checkRetest(index, { reveal = false, rating, summary = false } = {}) {
      if (retestBusy) return
      const id = displayId
      const request = ++retestRequest
      const previous = retest.items
      const wanted = previous[index]
      let data, failure
      retestBusy = true
      try {
        if (rating) {
          try {
            data = await post('retest/answer', { ...target(wanted), entryId: wanted.entryId, rating })
          } catch (error) {
            if (error.status !== 409) throw error
            failure = error
          }
        }
        if (!data) data = await get('retest')
        if (!currentView(id) || request !== retestRequest) return
        retest = normalizeRetestState(data)
        if (summary) { renderRetestSummary(); return }
        const positions = new Map(retest.items.map((entry, i) => [entry.entryId, i]))
        const found = positions.get(wanted?.entryId)
        const next = previous.slice(index + 1).find(entry => positions.has(entry.entryId))
        retestIndex = found ?? positions.get(next?.entryId) ?? Math.max(0, Math.min(index, retest.items.length - 1))
        retestMode = retest.items.length > 0
        retestShowAnswer = found !== undefined && !failure && (reveal || Boolean(rating))
        display()
        if (failure && found !== undefined) showToast(failure.message)
        else if (found === undefined) {
          showToast(retest.unavailable ? '部分原文暂时读不到，已跳过。' : '原题已变化或退出本轮。')
        } else if (rating && !failure) showToast('本轮复测已记录：' + ratingLabel(rating))
      } finally {
        retestBusy = false
      }
    }

    function appendRetry(host) {
      if (!retest.unavailable) return
      host.append(row(label('有 ' + retest.unavailable + ' 道题暂时读不到原文，已保留。'),
        button('重新检查', () => checkRetest(retestIndex, { summary: !retestMode }))))
    }

    async function loadEvidence(c, myId, redraw) {
      const key = cardKey(c)
      try {
        const data = await get('card-evidence', { notePath: c.notePath, cardId: c.cardId })
        if (myId !== displayId) return
        evidenceCache.set(key, { status: 'ready', data })
      } catch (error) {
        if (myId !== displayId) return
        evidenceCache.set(key, { status: 'error', message: error.message })
      }
      if (myId === displayId) redraw()
    }

    function renderEvidence(host, c, myId) {
      host.replaceChildren()
      host.append(el('h3', '', '原片字幕证据'), label('来自这道题对应笔记的原始字幕，只在本机读取，不会送给模型。'))
      const key = cardKey(c)
      const state = evidenceCache.get(key)
      const redraw = () => {
        if (myId !== displayId) return
        renderEvidence(host, c, myId)
      }
      if (!state || state.status === 'loading') {
        host.append(el('p', 'label', '正在查找原片证据…'))
        return
      }
      if (state.status === 'error') {
        host.append(el('p', 'reading-error', '原片证据读取失败：' + state.message))
        host.append(button('重试读取证据', () => {
          evidenceCache.set(key, { status: 'loading' })
          redraw()
          return loadEvidence(c, myId, redraw)
        }, 'quiet'))
        return
      }
      const items = Array.isArray(state.data?.evidence) ? state.data.evidence : []
      if (!items.length) {
        const reason = state.data?.reason
        host.append(el('p', 'label',
          reason === 'no-transcript'
            ? '这篇笔记没有可用的字幕存档，暂时找不到原片证据。'
            : reason === 'no-match'
              ? '原片字幕里没有找到与这道题直接对应的句子。'
              : '暂时没有找到对应的原片证据。'))
        return
      }
      for (const item of items) {
        const entry = el('div', 'evidence-item')
        entry.append(el('blockquote', 'evidence-text', item.text))
        const actions = el('div', 'evidence-actions')
        if (typeof item.url === 'string' && /^https?:\/\//i.test(item.url)) {
          const stamp = Number.isFinite(item.seconds) ? ' ' + Math.floor(item.seconds / 60) + ':' + String(Math.floor(item.seconds % 60)).padStart(2, '0') : ''
          actions.append(link('看原片' + stamp, item.url))
        }
        const appendKey = key + '::' + String(item.text || '')
        const appended = appendedEvidence.has(appendKey)
        const add = button(appended ? '已写入我的补充' : '追加到我的补充', async () => {
          await post('notes/reflection', { notePath: c.notePath, text: evidenceSupplementText(item) })
          appendedEvidence.add(appendKey)
          add.textContent = '已写入我的补充'
          add.disabled = true
          showToast('已写入这篇笔记的「我的补充」')
        }, 'quiet')
        add.disabled = appended
        actions.append(add)
        entry.append(actions)
        host.append(entry)
      }
    }

    const retestSummaryHost = el('section', 'retest-summary')
    function renderRetestSummary() {
      syncAddButton?.()
      retestSummaryHost.replaceChildren()
      appendRetry(retestSummaryHost)
      if (!retest.items.length && !retest.unavailable) {
        retestSummaryHost.append(label('本轮临时复测还没有题目。答「忘了」或「有点模糊」后，可以把题加入本轮；不影响正式排期。'))
        return
      }
      retestSummaryHost.append(
        el('h2', '', '本轮临时复测'),
        label('本轮可复测 ' + retest.items.length + ' 道题，不改正式排期或复习档案。'),
        row(
          ...(retest.items.length ? [button('开始本轮复测', () => checkRetest(0), 'solid')] : []),
          button('清空本轮', clearRetest, 'quiet danger')
        )
      )
    }

    function renderRetestView() {
      box.replaceChildren(title('本轮临时复测'))
      box.append(label('只记录本轮，不影响正式排期，也不会重复写正式复习记录；整页刷新会清空本轮。'))
      if (!retest.items.length) {
        box.append(label('本轮没有待复测的题。'), button('回到轻复习', () => { retestMode = false; display() }, 'solid'))
        focusStable()
        return
      }
      if (retestIndex >= retest.items.length) retestIndex = retest.items.length - 1
      const item = retest.items[retestIndex]
      const desk = el('section', 'feature flash retest-card')
      desk.append(label('本轮临时复测　' + (retestIndex + 1) + ' / ' + retest.items.length), el('h2', '', item.question))
      const reveal = button('查看答案', () => checkRetest(retestIndex, { reveal: true }), 'solid')
      if (!retestShowAnswer) desk.append(reveal)
      else {
        desk.append(el('p', 'answer', item.answer))
        const choose = rating => checkRetest(retestIndex, { rating })
        const ratings = ['again', 'hard', 'easy'].map((rating, i) =>
          button(['1　忘了', '2　有点模糊', '3　记住了'][i], () => choose(rating), i === 2 ? 'solid' : 'quiet')
        )
        const feedback = row(...ratings)
        feedback.classList.add('rating-actions')
        if (item.rating) feedback.prepend(label('本轮结果：' + ratingLabel(item.rating)))
        desk.append(feedback)
        shortcut = (event) => ratings[Number(event.key) - 1]?.click()
      }
      if (!retestShowAnswer) {
        shortcut = (event) => {
          if (event.code === 'Space') { event.preventDefault(); reveal.click() }
        }
      }
      const queue = el('div', 'retest-queue')
      retest.items.forEach((entry, index) => {
        const jump = button((index + 1) + '. ' + entry.question + (entry.rating ? ' · ' + ratingLabel(entry.rating) : ''),
          () => checkRetest(index), index === retestIndex ? 'solid' : 'quiet')
        jump.setAttribute('aria-current', String(index === retestIndex))
        queue.append(jump)
      })
      const prev = button('上一题', () => checkRetest(retestIndex - 1), 'quiet')
      prev.disabled = retestIndex === 0
      const next = button('下一题', () => checkRetest(retestIndex + 1), 'quiet')
      next.disabled = retestIndex >= retest.items.length - 1
      box.append(
        desk,
        row(prev, next, button('回到轻复习', () => { retestMode = false; display() }, 'solid')),
        fold('本轮队列（' + retest.items.length + '）', queue),
        row(button('清空本轮', clearRetest, 'quiet danger'))
      )
      appendRetry(box)
      focusStable()
    }

    const display = () => {
      shortcut = null
      const myId = ++displayId
      syncAddButton = null
      if (retestMode) { renderRetestView(); return }
      if (graded) { pos++; graded = false }
      box.replaceChildren(title('轻复习'))
      const c = list[pos]
      if (!c) {
        box.append(el('p', 'lead', result.total ? '今天就到这里。' : '还没有可以翻看的问答。'))
        const actions = row(link('探索知识库', '#explore'))
        if (result.more) actions.prepend(button('再翻几张', () => cards(box, true), 'solid'))
        box.append(actions, retestSummaryHost)
        renderRetestSummary()
        focusStable()
        return
      }
      const desk = el('section', 'feature flash')
      desk.append(label(c.subject + '　' + (pos + 1) + ' / ' + list.length), el('h2', '', c.question))
      let submitting = false
      let evidenceHost = null
      let feedback = null

      const ensureEvidence = () => {
        if (!evidenceHost) {
          evidenceHost = el('div', 'review-evidence')
          desk.append(evidenceHost)
        }
        const key = cardKey(c)
        const cached = evidenceCache.get(key)
        if (!cached) {
          evidenceCache.set(key, { status: 'loading' })
          renderEvidence(evidenceHost, c, myId)
          void loadEvidence(c, myId, () => {
            if (myId === displayId) renderEvidence(evidenceHost, c, myId)
          })
        } else renderEvidence(evidenceHost, c, myId)
      }

      const advance = async (rating) => {
        if (submitting) return
        submitting = true
        const needsEvidence = ratingNeedsEvidence(rating)
        if (needsEvidence) ensureEvidence()
        else if (evidenceHost) { evidenceHost.remove(); evidenceHost = null }
        try {
          await rate(c, rating)
          if (myId !== displayId) return
          if (!needsEvidence) {
            pos++
            display()
            return
          }
          shortcut = null
          graded = true
          const doneLabel = label('已记下：' + ratingLabel(rating))
          const nextButton = button('下一题', display, 'solid')
          const addToRetest = button(inRetest(c) ? '已在本轮复测' : '加入本轮复测', async () => {
            const request = ++retestRequest
            try {
              const data = await post('retest/add', target(c))
              if (pageId !== serial || request !== retestRequest) return
              retest = normalizeRetestState(data)
              if (myId !== displayId) { renderRetestSummary(); return }
              addToRetest.textContent = data.added ? '已加入本轮复测' : '已在本轮复测'
              addToRetest.disabled = true
              renderRetestSummary()
              showToast(data.added ? '已加入本轮临时复测' : '这张卡已在本轮临时复测中')
            } catch (error) {
              if (!currentView(myId) || request !== retestRequest) return
              if (error.status === 409) {
                await checkRetest(0, { summary: true })
                if (currentView(myId) && error.data?.code !== 'retest-unavailable') display()
              }
              throw error
            }
          }, 'quiet')
          syncAddButton = () => {
            addToRetest.disabled = inRetest(c)
            if (!addToRetest.disabled) addToRetest.textContent = '加入本轮复测'
          }
          syncAddButton()
          if (feedback) {
            feedback.replaceChildren(doneLabel, nextButton, addToRetest)
            feedback.classList.add('rating-done')
          }
        } finally {
          submitting = false
        }
      }

      const nav = row(
        button('打开笔记', () => open(c.notePath, c.answer)),
        link('原片', c.url),
        ...(readOnly() ? [] : [button('跳过', () => advance('skip')),
          button('暂停这题', () => advance('pause'))])
      )
      const reveal = button(
        '查看答案',
        () => {
          reveal.remove()
          if (readOnly()) {
            shortcut = null
            desk.append(el('p', 'answer', c.answer), button('下一题', () => { pos++; display() }))
            focusStable()
            return
          }
          const ratings = ['again', 'hard', 'easy'].map((rating, i) =>
            button(
              ['1　忘了', '2　有点模糊', '3　记住了'][i],
              () => advance(rating),
              i === 2 ? 'solid' : 'quiet'
            )
          )
          feedback = row(...ratings)
          feedback.classList.add('rating-actions')
          desk.append(el('p', 'answer', c.answer), feedback)
          shortcut = (event) => ratings[Number(event.key) - 1]?.click()
          focusStable()
        },
        'solid'
      )
      desk.append(label(c.title), reveal)
      shortcut = (event) => {
        if (event.code === 'Space') {
          event.preventDefault()
          reveal.click()
        }
      }
      renderRetestSummary()
      box.append(
        desk,
        nav,
        reflection(c.notePath),
        label(readOnly() ? '只读浏览，不记录答题进度。' : '空格查看答案，按 1、2、3 反馈。跳过不会影响成绩。'),
        retestSummaryHost
      )
      focusStable()
    }
    display()
  }

  async function route() {
    const id = ++serial
    shortcut = null
    if (dialog.open) dialog.close()
    const { key, preferences } = navigate(location.hash)
    $('pendingView').hidden = key !== 'pending'
    $('captureView').hidden = key !== 'workspace'
    $('libraryView').hidden = key !== 'knowledge'
    page.hidden = ['workspace', 'knowledge', 'pending'].includes(key)
    const changed = document.body.dataset.view !== key
    document.body.dataset.view = key
    if (key === 'knowledge' || key === 'pending') return
    const target = key === 'workspace' ? $('preferences') : page
    // 慢请求期间不保留上一个页面的操作。旧请求出错也不覆盖新页面。
    if (changed) target.replaceChildren(label('正在读取…'))
    try {
      await showPage(key, id, preferences)
    } catch (error) {
      if (id !== serial) return
      target.replaceChildren(row(el('p', 'reading-error', error.message), button('重新加载', () => route())))
    }
  }

  async function showPage(key, id, preferences) {
    if (key === 'workspace') {
      const container = $('preferences')
      await tools.preferences(container)
      if (preferences && id === serial) {
        container.querySelector('details').open = true
        container.querySelector('select').focus()
      }
      return
    }
    const box = el('div', 'study-pane')
    if (key === 'today') await home(box)
    else if (key === 'cards') await cards(box)
    else if (key === 'explore') await tools.explore(box)
    else if (key === 'recaps') await tools.recaps(box)
    else await tools.issues(box, key)
    if (id === serial) {
      page.replaceChildren(box)
      if (key === 'cards') {
        box.tabIndex = -1
        box.focus({ preventScroll: true })
      }
    }
  }

  document.addEventListener('keydown', (event) => {
    if (
      event.repeat ||
      event.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      document.querySelector('dialog[open]') ||
      event.target.closest('button, textarea, input, select, a, summary')
    )
      return
    if (location.hash === '#cards') shortcut?.(event)
  })
  document.addEventListener('seen:open', (event) =>
    open(event.detail?.notePath || event.detail, event.detail?.q || '').catch(warn)
  )
  document.addEventListener('seen:route', () => {
    window.scrollTo({ top: 0, behavior: 'instant' })
    route().catch(warn)
  })
  const isEditing = () => {
    const active = document.activeElement
    if (!active) return false
    if (active.isContentEditable) return true
    return ['INPUT', 'TEXTAREA', 'SELECT'].includes(String(active.tagName || '').toUpperCase())
  }
  document.addEventListener('visibilitychange', () => {
    const hasDraft = [...drafts.values()].some((value) => String(value || '').trim())
    if (shouldRefreshOnVisible({
      visibilityState: document.visibilityState,
      dialogOpen: Boolean(dialog.open),
      view: document.body.dataset.view,
      editing: isEditing(),
      hasDraft,
    })) route().catch(warn)
  })
  let initialRetestClear = Promise.resolve()
  if (!retestClearedThisLoad) {
    retestClearedThisLoad = true
    if (!readOnly()) initialRetestClear = post('retest/clear', {}).catch(() => {})
  }
  // 首次读取卡片前先完成本轮临时复测清理，避免刷新瞬间显示上一轮的题。
  return initialRetestClear.then(() => route())
}

export const COLLECTION_IMPORT_STATUS_TEXT = Object.freeze({
  new: '待导入',
  collected: '已收录',
  removed: '已移出',
  queued: '队列中',
  duplicate: '重复',
  unavailable: '不可用',
})

export function collectionImportStatusText(status) {
  return COLLECTION_IMPORT_STATUS_TEXT[status] || String(status || '未知')
}

export function collectionImportDuration(seconds) {
  if (seconds === null || seconds === undefined || seconds === '') return '—'
  const total = Number(seconds)
  if (!Number.isFinite(total) || total < 0) return '—'
  const whole = Math.floor(total)
  return String(Math.floor(whole / 60)).padStart(2, '0') + ':' + String(whole % 60).padStart(2, '0')
}

const COLLECTION_TASK_STATE_TEXT = {
  queued: '排队中',
  preparing: '准备中',
  'ready-to-commit': '待提交',
  committing: '提交中',
  committed: '已完成',
  unchanged: '无变化',
  cancelled: '已取消',
  failed: '失败',
  partial: '部分完成 · 请核对',
  'recovery-required': '需要恢复 · 请勿重试',
}

export function mountCollectionImport({ api, el, showToast = () => {}, state = {} } = {}) {
  const root = document.getElementById('collectionImport')
  if (!root) return { refresh() {} }
  const readOnly = () => Boolean(state.snapshot?.status?.readOnly)
  const messageOf = (error) => String(error?.message || error || '合集导入暂时不可用，请稍后重试')
  let preview = null
  let selected = new Set()
  let accepted = []
  let remaining = []
  let taskStates = new Map()
  let busy = false
  let notice = ''
  let noticeIsError = false
  let stopped = null

  function buttonNode(text, className, handler) {
    const node = el('button', 'button text-button ' + className, text)
    node.type = 'button'
    node.addEventListener('click', handler)
    return node
  }

  async function previewCollection() {
    if (busy || readOnly()) return
    const input = document.getElementById('manualUrl')
    const url = String(input?.value || '').trim()
    busy = true
    notice = '正在读取合集信息…'
    noticeIsError = false
    render()
    try {
      const data = await api('/api/collection/preview', { method: 'POST', body: JSON.stringify({ url }) })
      preview = data
      selected = new Set()
      accepted = []
      remaining = []
      taskStates = new Map()
      stopped = null
      notice = ''
    } catch (error) {
      preview = null
      notice = messageOf(error)
      noticeIsError = true
    } finally {
      busy = false
      render()
    }
  }

  async function loadPage(page) {
    if (busy || !preview) return
    busy = true
    notice = '正在读取第 ' + page + ' 页…'
    noticeIsError = false
    render()
    try {
      const query = '?page=' + encodeURIComponent(String(page)) + '&pageSize=' + encodeURIComponent(String(preview.pageSize || 20))
      preview = await api('/api/collection/preview/' + encodeURIComponent(preview.previewId) + query)
      notice = ''
    } catch (error) {
      notice = messageOf(error)
      noticeIsError = true
    } finally {
      busy = false
      render()
    }
  }

  async function enqueueIndexes(indexes) {
    if (busy || !preview) return
    if (indexes.length > 20) {
      notice = '本批最多导入 20 条，请减少选择。'
      noticeIsError = true
      render()
      return
    }
    busy = true
    notice = '正在导入所选…'
    noticeIsError = false
    render()
    try {
      const data = await api('/api/collection/enqueue', {
        method: 'POST',
        body: JSON.stringify({ previewId: preview.previewId, indexes }),
      })
      if (Array.isArray(data.accepted)) accepted.push(...data.accepted)
      remaining = Array.isArray(data.remainingIndexes) ? data.remainingIndexes.slice() : []
      stopped = data.stopped || null
      if (stopped === 'queue-full') notice = '队列已满，已入队 ' + accepted.length + ' 条，可稍后继续'
      else notice = '已入队 ' + accepted.length + ' 条'
      noticeIsError = false
      selected = new Set()
    } catch (error) {
      notice = messageOf(error)
      noticeIsError = true
    } finally {
      busy = false
      render()
    }
  }

  function stopContinue() {
    remaining = []
    stopped = null
    notice = '已停止继续，已接受的任务不受影响。'
    noticeIsError = false
    render()
  }

  function render() {
    root.hidden = readOnly()
    root.replaceChildren()
    if (root.hidden) return

    const head = el('div', 'collection-import-head')
    head.append(el('strong', 'collection-import-title', '合集导入'))
    head.append(el('span', 'hint', 'B 站同 BV 多 P 或 YouTube 播放列表：先预览，再选择要导入的条目。'))
    const start = buttonNode('合集导入', 'collection-import-start', previewCollection)
    start.disabled = busy
    head.append(start)
    root.append(head)
    root.append(el('p', 'hint collection-import-lead', '预览只读取合集目录，不修改笔记。'))
    const message = el('p', 'collection-import-message' + (noticeIsError ? ' error' : ''), notice)
    message.setAttribute('role', 'status')
    root.append(message)
    if (!preview) return

    const summary = el('div', 'collection-import-summary')
    summary.append(el('strong', 'collection-import-title', preview.title || '未命名合集'))
    summary.append(el('span', 'collection-import-total', '共 ' + preview.total + ' 条'))
    summary.append(el('span', 'collection-import-page-info', '第 ' + preview.page + ' / ' + preview.totalPages + ' 页'))
    const previous = buttonNode('上一页', 'collection-import-prev', () => loadPage(preview.page - 1))
    previous.disabled = busy || preview.page <= 1
    const next = buttonNode('下一页', 'collection-import-next', () => loadPage(preview.page + 1))
    next.disabled = busy || preview.page >= preview.totalPages
    summary.append(previous, next)
    root.append(summary)

    const list = el('ul', 'collection-import-list')
    for (const item of Array.isArray(preview.items) ? preview.items : []) {
      const line = el('li', 'collection-import-item')
      line.setAttribute('data-index', String(item.index))
      line.setAttribute('data-status', String(item.status || ''))
      const checkbox = el('input', 'collection-import-check')
      checkbox.type = 'checkbox'
      checkbox.value = String(item.index)
      checkbox.checked = selected.has(item.index)
      const selectable = item.status === 'new'
      checkbox.disabled = !selectable || busy
      checkbox.setAttribute('aria-label', '选择第 ' + item.index + ' 项：' + (item.title || ''))
      checkbox.addEventListener('change', () => {
        if (!selectable) {
          checkbox.checked = false
          return
        }
        if (checkbox.checked) selected.add(item.index)
        else selected.delete(item.index)
        render()
      })
      line.append(checkbox)
      const main = el('div', 'collection-import-item-main')
      main.append(el('span', 'collection-import-item-index', '第 ' + item.index + ' 项'))
      main.append(el('strong', 'collection-import-item-title', item.title || ''))
      main.append(el('span', 'collection-import-item-status', collectionImportStatusText(item.status)))
      main.append(el('span', 'collection-import-item-duration', '时长：' + collectionImportDuration(item.durationSec)))
      if (item.duplicateOf !== undefined) main.append(el('span', 'collection-import-item-note', '重复第 ' + item.duplicateOf + ' 项'))
      line.append(main)
      list.append(line)
    }
    root.append(list)

    const actions = el('div', 'collection-import-actions')
    const submit = buttonNode('导入所选', 'collection-import-submit', () => enqueueIndexes([...selected].sort((a, b) => a - b)))
    submit.disabled = busy || selected.size === 0 || selected.size > 20
    actions.append(submit)
    actions.append(el('span', 'collection-import-selection', '已选 ' + selected.size + ' / 20 条'))
    if (selected.size > 20) actions.append(el('span', 'collection-import-warning', '本批最多导入 20 条，请减少选择。'))
    root.append(actions)

    if (accepted.length) {
      const block = el('div', 'collection-import-accepted-block')
      block.append(el('h4', 'collection-import-accepted-title', '已接受的任务'))
      const acceptedList = el('ul', 'collection-import-accepted')
      for (const item of accepted) {
        const row = el('li', 'collection-import-accepted-item')
        row.append(el('code', 'collection-import-task-id', item.taskId || ''))
        const info = taskStates.get(item.taskId) || {}
        const stateText = info.state ? ' · ' + (COLLECTION_TASK_STATE_TEXT[info.state] || info.state) : ''
        const messageText = info.message ? ' · ' + info.message : ''
        const entry = buttonNode('查看任务状态' + stateText + messageText, 'collection-import-task-entry', async () => {
          try {
            const data = await api('/api/tasks/' + encodeURIComponent(item.taskId))
            const task = data.task || data || {}
            taskStates.set(item.taskId, { state: task.state || '', message: task.message || '' })
          } catch (error) {
            taskStates.set(item.taskId, { state: 'failed', message: messageOf(error) })
          }
          render()
        })
        entry.setAttribute('data-task-id', item.taskId || '')
        entry.setAttribute('aria-label', '查看任务 ' + (item.taskId || '') + ' 状态')
        row.append(entry)
        acceptedList.append(row)
      }
      block.append(acceptedList)
      root.append(block)
    }

    if (remaining.length) {
      const box = el('div', 'collection-import-remaining')
      if (stopped === 'queue-full') box.append(el('p', 'collection-import-queue-full', '队列已满，已入队 ' + accepted.length + ' 条，可稍后继续'))
      box.append(el('p', 'collection-import-remaining-info', '还有 ' + remaining.length + ' 条未入队。'))
      const tools = el('div', 'collection-import-continue-row')
      const continueButton = buttonNode('继续导入剩余（' + remaining.length + '）', 'collection-import-continue', () => enqueueIndexes(remaining.slice()))
      continueButton.disabled = busy
      const stopButton = buttonNode('停止继续', 'collection-import-stop', stopContinue)
      stopButton.disabled = busy
      tools.append(continueButton, stopButton)
      box.append(tools)
      root.append(box)
    }
  }

  render()
  return { refresh() { render() } }
}
