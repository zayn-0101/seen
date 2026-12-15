// 与 core/lib/render.js 的笔记格式配套。只创建固定标签，所有笔记文本用
// textContent 或 append(string) 插入。不解析 HTML，也不自动加载图片和嵌入。
// 视频名里常见 [上集]。允许这样的成对方括号，但不把教学示例 [[]] 当成链接。
const wikiLink = /!?\[\[(?:[^\[\]\n]|\[[^\[\]\n]*\])+\]\]/
const inlineCode = /`[^`\n]+`/
const tokens = [
  /\\[\\`*_[\]|~!]/,
  inlineCode,
  wikiLink,
  /!?\[[^\[\]\n]*\]\((?:[^()\n]|\([^()\n]*\))*\)/,
  /\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|==[^=\n]+==/,
  /\*[^*\n]+\*|(?<![\w])_[^_\n]+_(?!\w)/,
]
const inlineToken = new RegExp(tokens.map(re => re.source).join('|'), 'g')
const cellToken = new RegExp([/\\\|/, inlineCode, wikiLink, /[^|`[\\]+|./].map(re => re.source).join('|'), 'gu')
const marks = { '**': 'strong', '__': 'strong', '~~': 'del', '==': 'mark', '*': 'em', _: 'em' }
const listItem = /^(\s*)([-+*]|\d+[.)])\s+(.+)$/
const callout = /^\[!([\w-]+)\]([+-]?)\s*(.*)$/

function externalUrl(value) {
  if (!/^https?:\/\//i.test(value)) return ''
  try {
    const url = new URL(value)
    if (!url.username && !url.password) return url.href
  } catch {}
  return ''
}

function cells(line) {
  // 转义竖线、行内代码和 [[路径|别名]] 内部的竖线不分列。
  const result = ['']
  for (const [part] of line.trim().replace(/^\||\|$/g, '').matchAll(cellToken)) {
    if (part === '|') result.push('')
    else result[result.length - 1] += part === '\\|' ? '|' : part
  }
  return result.map(s => s.trim())
}

export function renderMarkdown(source, { el, openNote, frontmatter = false, notePath = '', citations }) {
  const root = el('div', 'note-markdown')
  let text = String(source ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (frontmatter) text = text.replace(/^---[ \t]*\n(?:[^\n]*\n)*?(?:---|\.\.\.)[ \t]*(?:\n|$)/, '')

  function inline(parent, line, depth = 0) {
    if (depth >= 5) return parent.append(line)
    let at = 0
    for (const match of line.matchAll(inlineToken)) {
      const token = match[0]
      if (match.index > at) parent.append(line.slice(at, match.index))
      at = match.index + token.length
      if (token[0] === '\\') parent.append(token.slice(1))
      else if (token[0] === '`') parent.append(el('code', '', token.slice(1, -1)))
      else if (token[0] === '[' || token[0] === '!') {
        const value = token.replace(/^!/, '')
        const wiki = value.startsWith('[[')
        const split = value.indexOf('](')
        const [file, alias] = wiki ? value.slice(2, -2).split('|') : [value.slice(split + 2, -1), value.slice(1, split)]
        const dest = file.trim()
        const label = (wiki && citations?.get(dest)) || alias?.trim() || (wiki ? dest.split('/').pop().replace(/\.md$/i, '') : dest)
        const target = dest.startsWith('#') && notePath ? notePath.replace(/\.md$/i, '') + dest : dest
        const local = (wiki || /\.md(?:#.*)?$/i.test(dest) || dest.startsWith('#')) &&
          target && !/^(?:\/|#)|[:\\\u0000-\u001f]|(?:^|\/)\.\.?(?:\/|$)/.test(target)
        if (token[0] === '!') {
          parent.append(label)
          continue
        }
        if (local) {
          // 笔记只在用户点击后经服务端校验并打开，不生成 obsidian:// 直链绕过校验。
          const button = el('button', 'note-wiki', label)
          button.type = 'button'
          button.title = '在 Obsidian 中打开 · ' + target
          if (typeof openNote === 'function') {
            button.onclick = () => { Promise.resolve(openNote(target)).catch(() => {}) }
          } else button.disabled = true
          parent.append(button)
          continue
        }
        const href = wiki ? '' : externalUrl(dest)
        if (!href) {
          parent.append(label)
          continue
        }
        const stamp = /^\d{1,3}:\d\d(?::\d\d)?$/.test(label)
        const link = el('a', stamp ? 'note-time' : '', label)
        link.href = href
        link.rel = 'noopener noreferrer'
        link.target = '_blank'
        parent.append(link)
      } else {
        const mark = marks[token.slice(0, 2)] ? token.slice(0, 2) : token[0]
        const node = el(marks[mark])
        inline(node, token.slice(mark.length, -mark.length), depth + 1)
        parent.append(node)
      }
    }
    if (at < line.length) parent.append(line.slice(at))
  }

  function rich(tag, content, cls = '') {
    const node = el(tag, cls)
    inline(node, content)
    return node
  }

  function table(parent, rows) {
    const box = el('div', 'note-table')
    const grid = el('table')
    const head = el('thead')
    const body = el('tbody')
    rows.forEach((values, i) => {
      const row = el('tr')
      for (const value of values) row.append(rich(i ? 'td' : 'th', value))
      const section = i ? body : head
      section.append(row)
    })
    grid.append(head, body)
    box.append(grid)
    parent.append(box)
  }

  function quote(parent, lines, depth) {
    const match = lines[0].match(callout)
    if (!match) {
      const block = el('blockquote')
      blocks(block, lines, depth + 1)
      parent.append(block)
      return
    }
    const [, type, fold, title] = match
    const kind = type.toLowerCase()
    const box = el(fold ? 'details' : 'section', 'note-callout note-' + kind)
    if (fold === '+') box.open = true
    box.append(rich(fold ? 'summary' : 'div', title || kind, 'note-callout-title'))
    // Spaced Repetition 用单独一行问号分隔问答，阅读时只需展示问题和答案。
    const body = lines.slice(1)
    blocks(box, kind === 'summary' ? body.filter(s => s.trim() !== '?') : body, depth + 1)
    parent.append(box)
  }

  function blocks(parent, lines, depth = 0) {
    if (depth > 6) return parent.append(lines.join('\n'))
    let i = 0
    while (i < lines.length) {
      const raw = lines[i++]
      const line = raw.trim()
      if (!line) continue
      const fence = line.match(/^(`{3,}|~{3,})/)
      const heading = line.match(/^(#{1,6})\s+(.+)$/)
      const item = raw.match(listItem)
      if (fence) {
        const code = []
        while (i < lines.length && !lines[i].trimStart().startsWith(fence[1])) code.push(lines[i++])
        i++
        const pre = el('pre')
        pre.append(el('code', '', code.join('\n')))
        parent.append(pre)
      } else if (heading) {
        parent.append(rich('h' + heading[1].length, heading[2]))
      } else if (line.startsWith('>')) {
        const group = [line.replace(/^> ?/, '')]
        while (i < lines.length && /^\s*>/.test(lines[i])) group.push(lines[i++].replace(/^\s*> ?/, ''))
        quote(parent, group, depth)
      } else if (line.includes('|') && lines[i]?.includes('|') && cells(lines[i]).every(c => /^:?-+:?$/.test(c))) {
        const rows = [cells(line)]
        i++
        const columns = rows[0].length
        while (i < lines.length) {
          const candidate = lines[i]
          const trimmed = candidate.trim()
          // 表格行必须仍与表头列数一致，且不是标题、列表或引用等新块。
          if (!candidate.includes('|') || cells(candidate).length !== columns) break
          if (/^(?:#{1,6}\s|>|`{3,}|~{3,})/.test(trimmed) || listItem.test(candidate)) break
          rows.push(cells(candidate))
          i++
        }
        table(parent, rows)
      } else if (item) {
        const ordered = /^\d/.test(item[2])
        const list = el(ordered ? 'ol' : 'ul')
        if (ordered) list.start = parseInt(item[2], 10)
        i--
        while (i < lines.length) {
          const entry = lines[i].match(listItem)
          if (!entry || entry[1].length !== item[1].length || /^\d/.test(entry[2]) !== ordered) break
          i++
          const li = rich('li', entry[3])
          const nested = []
          while (i < lines.length && lines[i].trim() && lines[i].search(/\S/) > item[1].length)
            nested.push(lines[i++])
          if (nested.length) blocks(li, nested, depth + 1)
          list.append(li)
        }
        parent.append(list)
      } else if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) {
        parent.append(el('hr'))
      } else {
        parent.append(rich('p', line))
      }
    }
  }

  blocks(root, text.split('\n'))
  return root
}
