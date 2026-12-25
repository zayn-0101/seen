// 笔记区块的纯字符串切分。不依赖其它 lib 模块，也不读盘。
export const MANUAL_START = '<!-- MANUAL:START -->'
export const MANUAL_END = '<!-- MANUAL:END -->'
export const AUTO_START = '<!-- AUTO:START -->'
export const AUTO_END = '<!-- AUTO:END -->'

const autoReasons = {
  'auto-missing': '未找到自动区，可能是旧版或自建文件',
  'auto-missing-start': '自动区缺少开始标记',
  'auto-missing-end': '自动区缺少结束标记',
  'auto-reversed': '自动区标记顺序颠倒',
  'auto-duplicate': '自动区标记重复或嵌套',
  'auto-malformed': '自动区标记残缺或位置异常',
  'auto-overlap': '自动区与个人补充或隐藏信息重叠',
  'auto-candidate': '新生成的自动区含有保留标记或边界异常',
  'auto-conflict': '文件已变化，自动区未更新',
  'auto-encoding': '无法按 UTF-8 读取，自动区未更新',
  'auto-type': '文件类型不匹配，自动区未更新',
  'auto-manual-owner': '无法确认手册归属，请核对文件开头的类型、学科和标题',
  'auto-manual-path': '手册路径冲突，请核对学科名称和文件位置',
}

export function autoPageIssue(relPath, code) {
  return { relPath, code, level: code === 'auto-missing' ? 'warn' : 'error', message: autoReasons[code] }
}

export class AutoBlockError extends Error {
  constructor(code) {
    super(autoReasons[code])
    this.code = code
  }
}

// 代码示例和 YAML 里的标记不能作为正文边界。检查两端，防止区内未闭合的围栏吞掉结束标记。
function hasHiddenMarker(text, end) {
  let yaml = false
  let fence = ''
  for (const [i, line] of text.slice(0, end).replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    if (i === 0 && line === '---') yaml = true
    else if (yaml && /^(?:---|\.\.\.)[ \t]*$/.test(line)) yaml = false
    else if (line === AUTO_START && (yaml || fence)) return true
    if (yaml) continue
    const run = /^ {0,3}(~{3,}|\x60{3,})/.exec(line)?.[1]
    if (!run) continue
    if (!fence) fence = run
    else if (run.startsWith(fence) && line.trim() === run) fence = ''
  }
  return Boolean(yaml || fence)
}

/** start/end 是原字符串的内部切片位置。无标记不表示文件不存在。 */
export function inspectAutoBlock(text) {
  const source = String(text ?? '')
  const tokens = source.match(/<!-- AUTO:(?:START|END) -->|<!--\s*AUTO\b|\bAUTO[ \t]*[:：][ \t]*(?:START|END)\b/gi) || []
  if (!tokens.length) return { ok: false, code: 'auto-missing' }
  if (tokens.some(t => t !== AUTO_START && t !== AUTO_END)) return { ok: false, code: 'auto-malformed' }
  if (tokens.length > 2 || tokens[0] === tokens[1]) return { ok: false, code: 'auto-duplicate' }
  if (tokens.length === 1) return { ok: false, code: tokens[0] === AUTO_START ? 'auto-missing-end' : 'auto-missing-start' }
  if (tokens[0] === AUTO_END) return { ok: false, code: 'auto-reversed' }
  const start = source.indexOf(AUTO_START) + AUTO_START.length
  const end = source.indexOf(AUTO_END)
  if (!/^\uFEFF?<!-- AUTO:START -->\r?$/m.test(source) || !/^<!-- AUTO:END -->\r?$/m.test(source) || hasHiddenMarker(source, end)) {
    return { ok: false, code: 'auto-malformed' }
  }
  if (/<!--\s*(?:MANUAL\b|seen-meta\b)|^[ \t]*#{1,6}[ \t]+(?:\d+[ \t]+)?我的补充/im.test(source.slice(0, end))) {
    return { ok: false, code: 'auto-overlap' }
  }
  return { ok: true, start, end, body: source.slice(start, end) }
}

/** 写入前要求手写区唯一且闭合；只允许在起始标记之前调整生成区。 */
export function manualStart(text) {
  const source = String(text ?? '')
  const at = source.indexOf(MANUAL_START)
  const until = source.indexOf(MANUAL_END)
  return at >= 0 && until > at && at === source.lastIndexOf(MANUAL_START) && until === source.lastIndexOf(MANUAL_END) ? at : -1
}

/** 生成区文本：到手写区、seen-meta 或「我的补充」为止，保持旧实现的 trimEnd 语义。 */
export function managedText(text) {
  return String(text ?? '')
    .split(/<!--\s*(?:MANUAL:START|seen-meta)|^##\s+(?:\d+\s+)?我的补充\s*$/m)[0]
    .trimEnd()
}

export function reviewBlock(text) {
  return managedText(text).split(/^##\s+(?:\d+\s+)?复习卡片\s*$/m)[1]?.split(/^## /m)[0] || ''
}

/** 取出某个二级标题下的正文（到下一个 ## 为止）；标题序号可选。 */
export function sectionBody(text, title) {
  const body = String(text ?? '').replace(/\r\n/g, '\n')
  const escaped = String(title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp('^##\\s+(?:\\d+\\s+)?' + escaped + '\\s*$', 'm').exec(body)
  if (!match) return ''
  return body.slice(match.index + match[0].length).split(/^## /m)[0] || ''
}
