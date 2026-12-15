/**
 * seen-core · 文本清洗
 *
 * 纯函数，不访问文件系统。用于标题清洗和中英文混排空格。
 */

export const TITLE_SUFFIXES = [
  ' - Google Chrome', ' - Microsoft Edge', ' - Mozilla Firefox',
  ' - Chromium', ' - Opera', ' - Brave', ' - Internet Explorer',
  ' - 谷歌浏览器', ' - 微软 Edge', ' - 火狐浏览器', ' - 360极速浏览器',
  '_哔哩哔哩_bilibili', '_哔哩哔哩', ' - 哔哩哔哩', ' - bilibili', '-bilibili', ' - Bilibili',
  ' - YouTube', ' - 优酷', ' - 爱奇艺', ' - 腾讯视频', ' - 芒果TV', ' - 抖音', ' - 快手', ' - 夸克', ' - Quark',
]

// 只剔除明确属于栏目/促销/画质的方括号词，不碰未知的【P2】之类的分集信息。
const TITLE_BRACKET_NOISE = new Set([
  '游戏之外', '社会观察', '全网最全', '保姆级', '保姆级教学', '深度',
  '4K', '4k', '8K', '8k', '高清', '蓝光',
])

const CJK = '\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff'
const LATIN = 'A-Za-z0-9'
const CJK_LATIN = new RegExp('([' + CJK + '])([' + LATIN + '%])', 'g')
const LATIN_CJK = new RegExp('([' + LATIN + '%])([' + CJK + '])', 'g')

/** 在中文和拉丁字母/数字之间补空格；纯文本函数，不负责 Markdown/URL 保护。 */
export function spaceCjk(value) {
  let text = String(value ?? '')
  text = text.replace(CJK_LATIN, '$1 $2')
  text = text.replace(LATIN_CJK, '$1 $2')
  return text.replace(/[ \t]+/g, ' ').trim()
}

const MD_BACKTICK = String.fromCharCode(96)

function mdStash(tokens, text) {
  tokens.push(text)
  return '\u0000' + (tokens.length - 1) + '\u0000'
}

function mdRestore(text, tokens) {
  return text.replace(/\u0000(\d+)\u0000/g, (full, index) => tokens[Number(index)] ?? '')
}

function bareUrlStart(text, index) {
  if (index > 0 && /[A-Za-z0-9]/.test(text[index - 1])) return false
  return /^(?:https?|ftp):\/\//i.test(text.slice(index))
}

function bareUrlEnd(text, start) {
  let index = start
  let depth = 0
  while (index < text.length) {
    const ch = text[index]
    if (/\s/.test(ch) || ch === '<' || ch === '>') break
    if (ch === '(') { depth += 1; index += 1; continue }
    if (ch === ')') { if (depth === 0) break; depth -= 1; index += 1; continue }
    if ('，。；：！？、'.includes(ch)) break
    index += 1
  }
  return index
}

function inlineCodeEnd(text, start, run) {
  let index = start + run
  while (index < text.length) {
    if (text[index] === MD_BACKTICK) {
      let length = 0
      while (text[index + length] === MD_BACKTICK) length += 1
      if (length === run) return index
      index += length
    } else index += 1
  }
  return -1
}

/** 处理链接别名/图片说明中的可见文字：保护行内代码和裸 URL 后再补空格。 */
function formatMarkdownInlineFragment(text) {
  const tokens = []
  let out = ''
  let index = 0
  while (index < text.length) {
    if (text[index] === MD_BACKTICK) {
      let run = 0
      while (text[index + run] === MD_BACKTICK) run += 1
      const close = inlineCodeEnd(text, index, run)
      if (close >= 0) {
        out += mdStash(tokens, text.slice(index, close + run))
        index = close + run
        continue
      }
      out += text.slice(index, index + run)
      index += run
      continue
    }
    if (bareUrlStart(text, index)) {
      const end = bareUrlEnd(text, index)
      out += mdStash(tokens, text.slice(index, end))
      index = end
      continue
    }
    out += text[index]
    index += 1
  }
  return mdRestore(spaceCjk(out), tokens)
}

function scanMarkdownInline(text, tokens) {
  let out = ''
  let index = 0
  while (index < text.length) {
    if (text.startsWith('<!--', index)) {
      const end = text.indexOf('-->', index + 4)
      if (end >= 0) {
        out += mdStash(tokens, text.slice(index, end + 3))
        index = end + 3
        continue
      }
      out += mdStash(tokens, text.slice(index))
      break
    }
    if (text[index] === MD_BACKTICK) {
      let run = 0
      while (text[index + run] === MD_BACKTICK) run += 1
      const close = inlineCodeEnd(text, index, run)
      if (close >= 0) {
        out += mdStash(tokens, text.slice(index, close + run))
        index = close + run
        continue
      }
      out += text.slice(index, index + run)
      index += run
      continue
    }
    const isEmbed = text[index] === '!' && text.startsWith('[[', index + 1)
    if (text.startsWith('[[', index) || isEmbed) {
      const open = isEmbed ? index + 1 : index
      const close = text.indexOf(']]', open + 2)
      if (close >= 0) {
        const inner = text.slice(open + 2, close)
        const pipe = inner.indexOf('|')
        let rendered
        if (pipe >= 0) {
          // 表格里的 \| 也是分隔符：pathPart 保留末尾反斜杠，路径和分隔符都原样不动，只处理别名。
          const pathPart = inner.slice(0, pipe)
          const alias = inner.slice(pipe + 1)
          rendered = '[[' + pathPart + '|' + formatMarkdownInlineFragment(alias) + ']]'
        } else {
          rendered = text.slice(open, close + 2)
        }
        out += (isEmbed ? '!' : '') + mdStash(tokens, rendered)
        index = close + 2
        continue
      }
    }
    const isImage = text[index] === '!' && text[index + 1] === '[' && text[index + 2] !== '['
    if (text[index] === '[' || isImage) {
      const open = isImage ? index + 1 : index
      let bracketDepth = 0
      let close = -1
      for (let cursor = open; cursor < text.length; cursor += 1) {
        const ch = text[cursor]
        if (ch === '\\') { cursor += 1; continue }
        if (ch === '[') bracketDepth += 1
        else if (ch === ']') {
          bracketDepth -= 1
          if (bracketDepth === 0) { close = cursor; break }
        }
      }
      if (close > open && text[close + 1] === '(') {
        let parenDepth = 0
        let end = -1
        for (let cursor = close + 1; cursor < text.length; cursor += 1) {
          const ch = text[cursor]
          if (ch === '\\') { cursor += 1; continue }
          if (ch === '(') parenDepth += 1
          else if (ch === ')') {
            parenDepth -= 1
            if (parenDepth === 0) { end = cursor; break }
          }
        }
        if (end > close + 1) {
          const label = text.slice(open + 1, close)
          const target = text.slice(close + 1, end + 1)
          const rendered = '[' + formatMarkdownInlineFragment(label) + ']' + target
          out += (isImage ? '!' : '') + mdStash(tokens, rendered)
          index = end + 1
          continue
        }
      }
    }
    if (bareUrlStart(text, index)) {
      const end = bareUrlEnd(text, index)
      out += mdStash(tokens, text.slice(index, end))
      index = end
      continue
    }
    out += text[index]
    index += 1
  }
  return spaceCjk(out)
}

function processMarkdownLine(rawLine) {
  const cr = rawLine.endsWith('\r') ? '\r' : ''
  const line = cr ? rawLine.slice(0, -1) : rawLine
  if (!line) return rawLine
  const indent = (line.match(/^[ \t]*/) || [''])[0]
  const trailing = (line.match(/[ \t]*$/) || [''])[0]
  if (indent.length + trailing.length >= line.length) return rawLine
  const body = line.slice(indent.length, line.length - trailing.length)
  const tokens = []
  const formatted = scanMarkdownInline(body, tokens)
  return indent + mdRestore(formatted, tokens) + trailing + cr
}

const MD_FENCE_OPEN = /^ {0,3}(\x60{3,}|~{3,})(.*)$/
const MD_FENCE_CLOSE = /^ {0,3}(\x60{3,}|~{3,})[ \t]*$/

/**
 * 在 Markdown 正文里补中英文空格：轻量逐行状态机保护围栏代码块、多反引号行内代码、
 * 双链/嵌入（含表格 \| 与别名）、链接/图片（含 URL 嵌套括号）、裸 URL 和 HTML 注释。
 * 只处理可见文字；双链路径、代码块/行内代码和 URL 绝不插入空格，保留缩进与双空格硬换行。
 */
export function spaceCjkMarkdown(value) {
  const source = String(value ?? '')
  const lines = source.split('\n')
  const output = []
  let fence = null
  let inComment = false
  for (const rawLine of lines) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (inComment) {
      output.push(rawLine)
      if (line.includes('-->')) inComment = false
      continue
    }
    if (fence) {
      output.push(rawLine)
      const close = line.match(MD_FENCE_CLOSE)
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null
      continue
    }
    const opening = line.match(MD_FENCE_OPEN)
    if (opening && !(opening[1][0] === MD_BACKTICK && opening[2].includes(MD_BACKTICK))) {
      fence = { char: opening[1][0], length: opening[1].length }
      output.push(rawLine)
      continue
    }
    const commentStart = line.indexOf('<!--')
    const unclosedComment = commentStart >= 0 && line.indexOf('-->', commentStart + 4) < 0
    output.push(processMarkdownLine(rawLine))
    if (unclosedComment) inComment = true
  }
  return output.join('\n')
}

function stripPlatformSuffixes(text) {
  let t = text
  let changed = true
  while (changed) {
    changed = false
    for (const suffix of TITLE_SUFFIXES) {
      if (t.endsWith(suffix)) {
        t = t.slice(0, -suffix.length).trim()
        changed = true
      }
    }
  }
  return t
}

function stripHashtags(text) {
  return text
    .replace(/(^|[\s，。！？；：、,.!?;:])#[^\s#]+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function stripBracketNoise(text) {
  return text.replace(/[【\[]([^】\]]+)[】\]]/g, (full, inner) => {
    return TITLE_BRACKET_NOISE.has(String(inner).trim()) ? '' : full
  }).replace(/\s+/g, ' ').trim()
}

function sanitizeTitleChars(text) {
  const map = { '\\': '＼', '/': '／', ':': '：', '*': '＊', '?': '？', '"': '＂', '<': '＜', '>': '＞', '|': '｜' }
  // 展示标题要和 Obsidian 文件名使用同一套可用字符，避免文件名与标题不一致。
  return text.replace(/[\\/:*?"<>|]/g, (ch) => map[ch] || ch).replace(/([：，。！？；、])\s+/g, '$1')
}

function cutAtPunctuation(text, maxLength) {
  const chars = [...text]
  if (chars.length <= maxLength) return text
  const head = chars.slice(0, maxLength).join('')
  const match = head.match(/^(.+[，。！？；：、,.!?;:])(?:[^，。！？；：、,.!?;:]*)$/u)
  let cut = match ? match[1] : head
  // 英文标题常在很靠前的句号后接长句；截得太短时退回最近的空格，避免只剩标题前半句。
  if (cut.length < head.length && cut.length < maxLength * 0.5) {
    const space = head.lastIndexOf(' ')
    if (space > cut.length) cut = head.slice(0, space)
  }
  return cut.replace(/[\s，。！？；：、,.!?;:]+$/u, '').trim()
}

/**
 * 生成展示标题：保留原题语义，去掉平台后缀、hashtag、明确栏目/促销/画质方括号，
 * 中英文之间补空格，并在过长时按标点截断。
 */
export function cleanDisplayTitle(raw, { maxLength = 40 } = {}) {
  const original = String(raw ?? '').trim()
  if (!original) return ''
  let text = stripPlatformSuffixes(original)
  text = stripHashtags(text)
  text = stripBracketNoise(text)
  text = spaceCjk(text)
  text = sanitizeTitleChars(text)
  text = cutAtPunctuation(text, Math.max(8, Number(maxLength) || 40))
  text = text.replace(/[\s，,。．.；;：:、]+$/u, '').trim()
  return text || original
}

/** 优先保留抓取/输入的真实标题；只有它缺失或明显无效时才用模型生成的标题。 */
export function pickOriginalTitle(inputTitle, classifiedTitle) {
  const input = String(inputTitle ?? '').trim()
  const classified = String(classifiedTitle ?? '').trim()
  if (!input || input === '未命名视频') return classified || input
  if (!classified) return input
  // 分类模型偶尔会把简介/副标题拼在标题后面；这种「原题 + 大段补充」不要覆盖真实标题。
  const compact = (value) => value.replace(/\s+/g, '')
  const grew = [...classified].length > [...input].length + 8
  if (grew && compact(classified).startsWith(compact(input))) return input
  return classified
}

