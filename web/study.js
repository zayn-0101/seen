import { setupNavigation } from './navigation.js'
import { toolsView } from './study-tools.js'
import { renderMarkdown } from './markdown.js'
import { readerCards } from './reader-cards.js'

// 阅读笔记使用本地 Markdown 视图。字幕、文件名和错误仍按纯文本显示。
export function mount({
  api,
  el,
  load,
  showToast,
  obsidianUrl,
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
  const markdown = (text, options) => renderMarkdown(text, { el, obsidianUrl, ...options })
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
    if (/^https?:\/\/|^obsidian:\/\//i.test(href)) {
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
    const a = link('在 Obsidian 中打开', obsidianUrl(notePath), cls)
    a.removeAttribute('target')
    a.onclick = async (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
      event.preventDefault()
      if (a.ariaBusy === 'true') return
      a.ariaBusy = 'true'
      try {
        await post('notes/open', { notePath })
      } catch (error) {
        if (error.status === 503) {
          a.onclick = null
          a.textContent = '尝试用 Obsidian 链接打开'
        }
        warn(error)
      } finally {
        a.ariaBusy = 'false'
      }
    }
    return a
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
    const actions = row(link('打开原片', item.url))
    const star = button(item.star ? '取消想记住' : '想记住', async () => {
      await post('today/feedback', { notePath, action: item.star ? 'unstar' : 'star' })
      item.star = !item.star
      star.textContent = item.star ? '取消想记住' : '想记住'
    })
    if (!readOnly()) actions.append(star)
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
    if (data.transcript) {
      const source = el('pre', 'reading-text', data.transcript)
      const search = el('input', 'study-field')
      search.placeholder = '在字幕里找一句话'
      search.setAttribute('aria-label', search.placeholder)
      const results = el('div', 'find-lines')
      search.oninput = () => {
        results.replaceChildren()
        const term = search.value.trim()
        if (!term) return
        const pos = data.transcript.toLowerCase().indexOf(term.toLowerCase())
        if (pos < 0) results.append(label('没找到匹配的原句'))
        else {
          const start = data.transcript.lastIndexOf('\n', pos) + 1
          const line = data.transcript.slice(start).split('\n')[0]
          results.append(el('p', 'quote', line.slice(Math.max(0, pos - start - 90), pos - start + 160)))
          const stamp = line.match(/^\[([\d:]+)\]/)
          if (stamp && item.source !== 'douyin' && /^https?:/.test(item.url)) {
            const url = new URL(item.url)
            url.searchParams.set(
              't',
              stamp[1].split(':').reduce((s, n) => s * 60 + Number(n), 0) +
                (item.source === 'youtube' ? 's' : '')
            )
            results.append(link('跳到原片', url.href))
          }
        }
      }
      reader.append(fold('查看字幕原文', search, results, source))
    }
    reader.append(readerCards({
      el, rate, readOnly,
      loadCards: () => get('reviews', { scope: 'card', all: '1', notePath }),
    }))
    if (data.links.length)
      reader.append(group('相关笔记', ...data.links.slice(0, 4).map(rel => noteButton(rel))))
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
    if (!readOnly()) reader.append(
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
        row(
          button('用存档重新整理', async (b) => {
            const changed = await resummarizeNote(notePath, b)
            if (changed && seq === req && dialog.open) await open(notePath)
          }),
          button('移出知识库', async () => {
            if (!confirm('移出后将暂停推荐和复习，保留原文件，可随时恢复。')) return
            await post('notes/remove', { notePath })
            dialog.close()
            await load()
            await route()
          }, 'quiet danger')
        )
      )
    )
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
    const result = await get('reviews', { scope: 'card', more: more ? '1' : '0' })
    const list = result.cards
    let pos = 0
    const display = () => {
      shortcut = null
      box.replaceChildren(title('轻复习'))
      const c = list[pos]
      if (!c) {
        box.append(el('p', 'lead', result.total ? '今天就到这里。' : '还没有可以翻看的问答。'))
        const actions = row(link('探索知识库', '#explore'))
        if (result.more) actions.prepend(button('再翻几张', () => cards(box, true), 'solid'))
        box.append(actions)
        return
      }
      const desk = el('section', 'feature flash')
      desk.append(label(c.subject + '　' + (pos + 1) + ' / ' + list.length), el('h2', '', c.question))
      let submitting = false
      const advance = async (rating) => {
        if (submitting) return
        submitting = true
        try {
          await rate(c, rating)
          pos++
          display()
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
            return
          }
          const ratings = ['again', 'hard', 'easy'].map((rating, i) =>
            button(
              ['1　忘了', '2　有点模糊', '3　记住了'][i],
              () => advance(rating),
              i === 2 ? 'solid' : 'quiet'
            )
          )
          const feedback = row(...ratings)
          feedback.classList.add('rating-actions')
          desk.append(el('p', 'answer', c.answer), feedback)
          shortcut = (event) => ratings[Number(event.key) - 1]?.click()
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
      box.append(
        desk,
        nav,
        reflection(c.notePath),
        label(readOnly() ? '只读浏览，不记录答题进度。' : '空格查看答案，按 1、2、3 反馈。跳过不会影响成绩。')
      )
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
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !dialog.open && document.body.dataset.view === 'today')
      route().catch(warn)
  })
  return route()
}
