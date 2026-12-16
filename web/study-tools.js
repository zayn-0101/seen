// 低频操作与日常翻卡分离。
import { repairBatch, repairSteps } from './repair.js'
export function toolsView({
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
}) {
  const selection = new Map()
  let view = '学科',
    period = 'week',
    anchor = ''
  const field = (text, value = '') => {
    const input = el('input', 'study-field')
    input.placeholder = text
    input.value = value
    input.setAttribute('aria-label', text)
    return input
  }
  function switcher(name, options, value, choose) {
    const bar = el('div', 'view-switch')
    bar.setAttribute('role', 'group')
    bar.setAttribute('aria-label', name)
    for (const [key, text] of options) {
      const item = button(text, () => choose(key), 'view-option')
      item.setAttribute('aria-pressed', String(key === value))
      bar.append(item)
    }
    return bar
  }
  function compareBox() {
    const panel = el('div', 'comparison')
    const message = label('')
    const output = el('div')
    const send = button(
      '开始对照',
      async () => {
        const notePaths = [...selection.keys()]
        if (notePaths.length < 2 || notePaths.length > 5) throw new Error('请选择 2～5 篇')
        const loading = label('正在整理各篇的观点和依据…')
        output.replaceChildren(loading)
        let data
        try {
          data = await post('ask', { notePaths })
        } catch (e) {
          if (output.contains(loading)) output.replaceChildren(el('p', 'reading-error', e.message))
          return
        }
        if (!output.contains(loading)) return
        output.replaceChildren(markdown(data.answer))
        for (const source of data.sources)
          output.append(noteButton(source, source.evidence?.text || source.snippet))
        if (data.offline || state.snapshot?.status?.readOnly) return
        output.append(
          button('保存到 Obsidian', async () => {
            const response = await post('notes/comparison', { notePaths, answer: data.answer })
            showToast(response.skipped ? '已保存过这份对照' : '已保存到「资料 / 回顾」')
          })
        )
      },
      'solid'
    )
    const count = () => {
      message.textContent = '已选 ' + selection.size + ' 篇（可选 2～5 篇）。开始对照后只将自动整理的内容发给模型。'
      send.disabled = selection.size < 2
    }
    message.setAttribute('role', 'status')
    output.setAttribute('aria-live', 'polite')
    count()
    panel.append(row(message, send), output)
    const choose = (item) => {
      const box = el('input')
      box.type = 'checkbox'
      box.checked = selection.has(item.notePath)
      box.setAttribute('aria-label', '对照 ' + item.title)
      box.onchange = () => {
        if (box.checked && selection.size >= 5) {
          box.checked = false
          showToast('一次最多对照 5 篇')
          return
        }
        if (box.checked) selection.set(item.notePath, item)
        else selection.delete(item.notePath)
        count()
        output.replaceChildren()
      }
      return row(box, noteButton(item))
    }
    return { panel, choose }
  }

  async function explore(box) {
    const { rows } = await get('explore')
    for (const key of selection.keys()) if (!rows.some((r) => r.notePath === key)) selection.delete(key)
    const draw = () => {
      const views = ['学科', '概念', '时间', '想记住', '对照阅读']
      const nav = switcher('探索方式', views.map(name => [name, name]), view, name => {
        if (view === name) return
        view = name
        draw()
        box.querySelector('.view-option[aria-pressed=true]').focus({ preventScroll: true })
      })
      box.replaceChildren(title('探索'), nav)
      if (!rows.length) {
        box.append(label('有完整资料的笔记会出现在这里。'))
        return
      }
      if (view === '对照阅读') {
        const { panel, choose } = compareBox()
        box.append(panel, ...rows.map(choose))
        return
      }
      if (view === '想记住') {
        const saved = rows.filter((r) => r.preference?.star || r.preference?.quietUntil)
        if (!saved.length) box.append(label('点过「想记住」的内容和暂时少看的笔记会留在这里。'))
        for (const r of saved) {
          box.append(
            row(
              noteButton(r),
              ...(state.snapshot?.status?.readOnly ? [] : [button(r.preference?.quietUntil ? '恢复推荐' : '取消标记', async () => {
                await post('today/feedback', {
                  notePath: r.notePath,
                  action: r.preference?.quietUntil ? 'resume' : 'unstar',
                })
                await explore(box)
              })])
            )
          )
        }
        return
      }
      const groups = new Map()
      for (const item of rows) {
        const keys =
          view === '学科'
            ? [item.subject]
            : view === '概念'
              ? item.concepts
              : [day(item.createdAt).replace(/\d+日$/, '')]
        for (const key of keys) {
          if (!groups.has(key)) groups.set(key, [])
          groups.get(key).push(item)
        }
      }
      if (view === '概念') {
        const result = el('div')
        const map = el('div', 'concept-map')
        const keys = [...groups].sort((a, b) => b[1].length - a[1].length)
        const filter = field('查找一个概念')
        function showConcept(name, active) {
          for (const chip of map.children) chip.setAttribute('aria-pressed', String(chip === active))
          const notes = groups.get(name)
          const neighbors = new Set(notes.flatMap(note => note.concepts))
          neighbors.delete(name)
          result.replaceChildren(group(name, ...notes.map(r => noteButton(r))))
          if (neighbors.size) result.append(row(...[...neighbors].slice(0, 29).map(key =>
            button(key, () => {
              filter.value = key
              drawMap()
              map.firstChild.focus()
            })
          )))
        }
        function drawMap() {
          const term = filter.value.trim().toLowerCase()
          const matches = keys.filter(([name]) => name.toLowerCase().includes(term))
          const exact = matches.findIndex(([name]) => name === filter.value.trim())
          if (exact > 0) matches.unshift(...matches.splice(exact, 1))
          map.replaceChildren(...matches.slice(0, 30).map(([name, notes]) =>
            button(name + '　' + notes.length, item => showConcept(name, item))
          ))
          if (matches.length) showConcept(matches[0][0], map.firstChild)
          else result.replaceChildren(label('没有找到这个概念，试试其他关键词。'))
        }
        filter.oninput = drawMap
        drawMap()
        box.append(filter, map, result)
      } else {
        for (const [name, items] of groups) {
          const section = fold(
            name + '　' + items.length + ' 篇',
            ...items.map((item) => noteButton(item, item.concepts.slice(0, 2).join('、')))
          )
          box.append(section)
        }
        if (view === '时间') {
          const recent = rows
            .filter((r) => r.preference?.opened)
            .sort((a, b) => b.preference.opened.localeCompare(a.preference.opened))
          if (recent.length)
            box.append(group('最近重温', ...recent.map((r) => noteButton(r, r.preference.opened))))
        }
      }
    }
    draw()
  }

  let recapRequest = 0
  async function recaps(box, focus = '', request = { period, date: anchor }) {
    const requestId = ++recapRequest
    let data
    try {
      data = await get('recaps', request)
    } catch (error) {
      if (requestId !== recapRequest) return
      const date = box.querySelector('input[type=date]')
      if (date) date.value = anchor
      throw error
    }
    if (requestId !== recapRequest) return
    period = request.period
    anchor = request.date
    const date = field('选择日期', anchor)
    date.type = 'date'
    let selected = period
    date.onchange = () => {
      recaps(box, 'date', { period: selected, date: date.value }).catch((e) => showToast(e.message))
    }
    const options = [
      ['week', '周'],
      ['month', '月'],
      ['year', '年'],
    ]
    const periods = switcher('回顾周期', options, period, key => {
      if (key === period && key === selected) return
      selected = key
      return recaps(box, 'period', { period: key, date: date.value })
    })
    box.replaceChildren(
      title('回顾'),
      row(periods, date),
      el('h2', '', data.label),
      label(
        '收录 ' +
          data.rows.length +
          ' 篇完整笔记，重温 ' +
          data.revisited.length +
          ' 篇，答过 ' +
          data.attempts +
          ' 题。'
      )
    )
    if (focus) (focus === 'date' ? date : periods.querySelector('[aria-pressed=true]')).focus({ preventScroll: true })
    if (data.unavailable?.length)
      box.append(label('有 ' + data.unavailable.length + ' 篇的补充未能读取，详见材料补全。'))
    if (data.subjects.length)
      box.append(row(...data.subjects.map(([name, n]) => el('span', 'topic', name + ' ' + n))))
    if (data.newSubjects.length) box.append(label('新接触的领域　' + data.newSubjects.join('、')))
    if (data.picks.length) box.append(group('值得记住', ...data.picks.map((r) => noteButton(r, r.summary))))
    if (data.back) box.append(group('以前的你也看过', noteButton(data.back)))
    if (data.concepts.length)
      box.append(
        group(
          '反复遇见的概念',
          row(...data.concepts.map(([name, n]) => el('span', 'topic', name + ' × ' + n)))
        )
      )
    if (data.connections.length)
      box.append(group('学科之间', ...data.connections.map((r) => noteButton(r, r.from + ' · ' + r.reason))))
    if (data.thoughts.length)
      box.append(group('自己的想法', ...data.thoughts.map((r) => noteButton(r, r.text))))
    if (data.undated?.length) box.append(fold('未标日期的补充', ...data.undated.map(r => noteButton(r, r.text))))
    if (data.revisited.length) box.append(fold('这段时间重温过', ...data.revisited.map((r) => noteButton(r))))
    if (data.rows.length) box.append(fold('全部收录', ...data.rows.map((r) => noteButton(r))))
    const readOnly = state.snapshot?.status?.readOnly
    const save = async (extra) => {
      const saved = await post('recaps', { ...request, ...extra })
      showToast(saved.skipped ? '这期已保存，原文件未更改' : '已保存回顾')
    }
    const controls = row(readOnly ? label('只读浏览，暂时不能保存回顾。') : button('保存回顾到 Obsidian', () => save({})))
    const result = el('div')
    if (data.picks.length) {
      const notePaths = data.picks.map((r) => r.notePath)
      controls.append(
        button('深入回顾', async () => {
          const response = await post('ask', { notePaths, mode: 'recap' })
          result.replaceChildren(
            markdown(response.answer),
            ...response.sources.map((s) => noteButton(s, s.evidence?.text || s.snippet))
          )
          if (!response.offline && !readOnly)
            result.append(button('保存深入回顾', () => save({ notePaths, answer: response.answer })))
        }),
        label('深入回顾会将上方精选的 ' + notePaths.length + ' 篇自动整理内容发给模型，不含我的补充。')
      )
    }
    box.append(controls, result)
  }

  async function preferences(box) {
    const data = await get('preferences')
    const readOnly = Boolean(state.snapshot?.status?.readOnly)
    const mode = select(
      [
        ['smart', '智能收录'],
        ['manual', '仅手动收录'],
        ['authors', '指定作者'],
      ],
      data.mode
    )
    mode.setAttribute('aria-label', '收录方式')
    const authors = field('作者名，用逗号分开', data.authors.join('，'))
    mode.disabled = authors.disabled = readOnly
    mode.onchange = () => (authors.hidden = mode.value !== 'authors')
    mode.onchange()
    const muted = new Set(data.muted)
    const choices = Object.entries({
      started: '开始',
      queued: '排队',
      transcribing: '转写',
      saved: '完成',
      failed: '失败',
    }).map(([value, name]) => {
      const node = el('label')
      const input = el('input')
      input.type = 'checkbox'
      input.disabled = readOnly
      input.checked = !muted.has(value)
      input.onchange = () => (input.checked ? muted.delete(value) : muted.add(value))
      node.append(input, name)
      return node
    })
    const save = button('保存偏好', async () => {
      await post('preferences', {
        mode: mode.value,
        authors: authors.value.split(/[,，]/),
        muted: [...muted],
      })
      await load()
      showToast('偏好已保存')
    })
    const count = label('当前队列共 ' + (state.snapshot?.status?.queue || 0) + ' 项')
    count.id = 'queueCount'
    box.replaceChildren(
      fold(
        '收录偏好与通知',
        row(mode, authors),
        label('接收这些阶段的通知'),
        row(...choices, readOnly ? label('只读浏览，暂时不能保存偏好。') : save),
        label(
          '检测作者需要先读取平台资料。分类、校对、总结和主动问答会向配置的模型发送相关内容。重温和翻卡只使用本地材料。'
        )
      ),
      count
    )
  }

  let batch = null
  let lastBatch = null
  async function issues(box, key) {
    const data = await get('maintenance/issues')
    const readOnly = Boolean(state.snapshot?.status?.readOnly)
    box.replaceChildren(title(key === 'removed' ? '已移出' : '材料补全'))
    if (key === 'removed') {
      box.append(label(data.removed.length ? '保留了原笔记和学习记录。' : '目前没有移出的笔记。'))
      for (const r of data.removed) {
        const item = row(el('strong', '', r.title))
        if (!readOnly) {
          item.append(
            button('恢复收录', async () => {
              await post('notes/restore', { notePath: r.notePath })
              await load()
              await route()
            }),
            button('彻底删除', async () => {
              if (!confirm('彻底删除「' + r.title + '」？\n会先备份到本机 backups/deleted/，再删除 Obsidian 中的原笔记与归属字幕，并从拾影移除记录。')) return
              await post('notes/delete', { notePath: r.notePath })
              await load()
              await route()
            }, 'quiet danger')
          )
        }
        box.append(item)
      }
      return
    }
    if (readOnly) box.append(label('只读浏览，暂时不能调整学科或补全材料。'))
    if (batch) {
      box.append(batch)
      return
    }
    if (lastBatch) box.append(lastBatch)
    const choices = [
      ['transcript', '缺字幕'], ['summary', '待重整正文'],
      ['proofread', '校对未完成'], ['quality', '低分待核对'], ['other', '其他'], ['blocked', '需手动核对'],
    ]
    const groups = choices.map(([kind, name]) => [kind, name, data.issues.filter(item => item.kind === kind)])
    const picker = select([['all', '全部 · ' + data.issues.length],
      ...groups.filter(([, , items]) => items.length).map(([k, name, items]) => [k, name + ' · ' + items.length])], 'all')
    picker.setAttribute('aria-label', '按材料问题筛选')
    const list = el('div', '')
    function render() {
      const items = picker.value === 'all' ? data.issues : data.issues.filter(i => i.kind === picker.value)
      const pending = items.filter(item => repairSteps(item).length)
      list.replaceChildren()
      if (!readOnly && pending.length) {
        list.append(row(button('预览批量修复 · ' + pending.length + ' 篇', () => startBatch(box, pending), 'solid')))
      }
      listIssues(list, { issues: items }, readOnly)
    }
    picker.onchange = render
    box.append(row(picker), label('评分衡量材料和问答是否便于复习，事实仍需对照原片。批量只处理字幕、正文、校对和低分问题。'), list)
    render()
    if (!readOnly) subjectTools(box, data)
  }

  async function startBatch(box, pending) {
    if (batch || state.snapshot?.status?.readOnly) return
    const lines = pending.map(item => '《' + item.title + '》 ' +
      repairSteps(item).map(step => step === 'transcript' ? '补字幕' : '校对并重整正文').join(' → '))
    if (!confirm(lines.join('\n') + '\n\n会联网获取缺失材料，可能在本机转写并向当前模型发送字幕，消耗额度。重整前保留原稿。请保持页面打开。继续吗？')) return
    let stop = false
    const status = label('准备修复')
    status.setAttribute('role', 'status')
    batch = group('正在修复', status, button('本篇完成后停止', b => {
      stop = true
      b.disabled = true
      b.textContent = '已停止排入下一篇'
    }))
    box.replaceChildren(batch)
    try {
      const results = await repairBatch(pending, {
        inspect: async notePath => (await get('maintenance/issues', { notePath })).issues[0],
        apply: (notePath, part) => post('maintenance/repair', { notePath, part, apply: true }),
        stopped: () => stop || state.snapshot?.status?.readOnly,
        progress: (name, index) => { status.textContent = (index + 1) + ' / ' + pending.length + '　' + name },
      })
      const completed = results.filter(item => item.ok).length
      lastBatch = group('上次修复', label('已复核 ' + completed + ' 篇，待处理 ' +
        (results.length - completed) + ' 篇，未开始 ' + (pending.length - results.length) + ' 篇'),
        ...results.map(item => label('《' + item.title + '》 ' + item.message)))
    } finally {
      batch = null
      await load()
      await route()
    }
  }

  function subjectTools(box, data) {
    const from = field('别名'),
      to = field('对应的已有学科')
    const alias = async (from, to) => {
      await post('notes/alias', { from, to })
      await route()
    }
    box.append(
      fold(
        '管理学科别名',
        label('别名用于以后收录，已收录笔记可单独调整。'),
        row(
          from,
          to,
          button('添加', () => alias(from.value, to.value))
        ),
        ...Object.entries(data.aliases).map(([a, b]) =>
          row(
            label(a + ' → ' + b),
            button('撤销', () => alias(a, ''))
          )
        )
      )
    )
    const options = data.subjects.map((s) => [s, s])
    const left = select(options, data.subjects[0]),
      right = select(options, data.subjects[1])
    left.setAttribute('aria-label', '待合并学科')
    right.setAttribute('aria-label', '保留学科')
    const preview = el('div')
    const plan = async (undo) => {
      const req = { from: left.value, to: right.value, undo }
      const p = await post('notes/subject-merge', req)
      preview.replaceChildren(
        label(p.from + ' → ' + p.to + '，共 ' + p.count + ' 篇，不移动文件。'),
        ...p.titles.map((t) => el('p', '', t)),
        button(
          undo ? '确认撤销' : '确认合并',
          async () => {
            await post('notes/subject-merge', { ...req, token: p.token, apply: true })
            await load()
            await route()
            showToast('已调整 ' + p.count + ' 篇')
          },
          'solid'
        )
      )
    }
    left.onchange = right.onchange = () => preview.replaceChildren()
    const merge = fold(
      '合并学科',
      label('逐篇保留版本，新收录也将使用合并后的学科。可直接撤销最近一次合并。')
    )
    if (options.length >= 2)
      merge.append(
        row(
          left,
          label('合并到'),
          right,
          button('预览合并', () => plan(false))
        )
      )
    if (data.merge)
      merge.append(button('撤销上一次合并 · ' + data.merge.from + ' → ' + data.merge.to, () => plan(true)))
    if (options.length >= 2 || data.merge) {
      merge.append(preview)
      box.append(merge)
    }
  }

  function listIssues(box, data, readOnly) {
    const parts = {
      transcript: '补字幕',
      timeline: '补时间轴',
      keywords: '补关键词',
      cards: '补问答',
      summary: '重整正文',
    }
    for (const item of data.issues) {
      const reasons = item.reasons.join('、')
      const actions = []
      const repair = async (part) => {
        const body = { notePath: item.notePath, part }
        const plan = await post('maintenance/repair', body)
        if (
          !confirm(
            '仅处理《' +
              item.title +
              '》 · ' +
              parts[part] +
              '。' +
              (plan.platform ? '会联网读取平台材料，可能调用本地转写。' : '会向模型发送相关材料。') +
              (part === 'summary' ? '将重新生成自动整理部分，写入前保留版本。' : '')
          )
        )
          return
        const result = await post('maintenance/repair', { ...body, apply: true })
        await load()
        await route()
        showToast(result.message || '已更新')
      }
      if (item.kind === 'transcript') actions.push('transcript')
      else if (item.kind !== 'blocked') {
        if (reasons.includes('无时间轴')) actions.push('timeline')
        if (reasons.includes('缺少关键词')) actions.push('keywords')
        if (repairSteps(item).includes('summary') || item.diff) actions.push('summary')
        else if (reasons.includes('缺少问答')) actions.push('cards')
      }
      box.append(
        group(
          item.title,
          label([...new Set([...item.reasons, ...(item.qualityReasons || [])])].join('、') || '学科名称相似，未自动合并'),
          label(
            (item.diff ? '卡片 ' + item.diff.before + ' → ' + item.diff.after + '　' : '') +
              (item.suggestions.length ? '相近学科　' + item.suggestions.join('、') : '')
          ),
          ...(item.diff?.proposal
            ? [
                fold(
                  '查看摘要变化',
                  label('已保留　' + item.diff.previous),
                  label('未采用　' + item.diff.proposal)
                ),
              ]
            : []),
          row(
            button('查看笔记', () => open(item.notePath)),
            ...(readOnly ? [] : actions.map((part) => button(parts[part], () => repair(part))))
          )
        )
      )
    }
    if (!data.issues.length) box.append(label('暂时没有缺失的材料。'))
  }
  return { explore, recaps, preferences, issues }
}
