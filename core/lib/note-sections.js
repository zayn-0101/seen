// 笔记区块的纯字符串切分。不依赖其它 lib 模块，也不读盘。
export const MANUAL_START = '<!-- MANUAL:START -->'
export const MANUAL_END = '<!-- MANUAL:END -->'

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
