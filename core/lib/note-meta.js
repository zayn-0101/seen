// seen-meta 的唯一读写入口。纯字符串函数，不读盘、不调用模型。
// 旧笔记的 frontmatter 仍由 note-check/obsidian 的既有解析器读取；这里只负责文末隐藏块。
const META_PATTERN = /<!--\s*seen-meta[ \t]*\r?\n([\s\S]*?)\r?\n-->/

/** 定位第一个 seen-meta 块；start/end 为整段 <!-- seen-meta ... --> 的下标（end 不含）。 */
export function locateSeenMeta(text) {
  const source = String(text ?? '')
  const match = META_PATTERN.exec(source)
  if (!match) return null
  return { start: match.index, end: match.index + match[0].length, raw: match[0], json: match[1] }
}

/** 需要区分「没有该块」与「块损坏」时使用。 */
export function readSeenMeta(text) {
  const located = locateSeenMeta(text)
  if (!located) return { found: false, ok: false, meta: null, raw: null, error: null, start: -1, end: -1 }
  let parsed
  try {
    parsed = JSON.parse(located.json)
  } catch (error) {
    return { found: true, ok: false, meta: null, raw: located.raw, error: String(error?.message || error), start: located.start, end: located.end }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { found: true, ok: false, meta: null, raw: located.raw, error: 'seen-meta 不是对象', start: located.start, end: located.end }
  }
  return { found: true, ok: true, meta: parsed, raw: located.raw, error: null, start: located.start, end: located.end }
}

/** 兼容旧调用：返回 meta 对象；缺块、坏 JSON 或非对象返回 null。 */
export function parseSeenMeta(text) {
  const result = readSeenMeta(text)
  return result.ok ? result.meta : null
}

/** 序列化完整块（不带结尾换行）。把 --> 写成 JSON 中的字面 \u003e 转义，避免提前闭合注释。 */
export function serializeSeenMeta(meta, options = {}) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new TypeError('seen-meta 必须是对象')
  const space = typeof options === 'number' ? options : options?.space ?? 2
  const json = JSON.stringify(meta, null, space)
  if (typeof json !== 'string') throw new TypeError('seen-meta 无法序列化')
  return '<!-- seen-meta\n' + json.replaceAll('-->', '--\\u003e') + '\n-->'
}

/** 纯字符串补丁：合并字段并替换第一条 seen-meta 块，不自行写盘。 */
export function patchSeenMeta(text, patch, options = {}) {
  const source = String(text ?? '')
  const current = readSeenMeta(source)
  if (!current.found) return { ok: false, code: 'seen-meta-missing', message: '旧格式不支持此操作，未修改笔记' }
  if (!current.ok) return { ok: false, code: 'seen-meta-invalid', message: 'seen-meta 无法解析，未修改笔记' }
  const merged = { ...current.meta, ...(patch && typeof patch === 'object' ? patch : {}) }
  return {
    ok: true,
    meta: merged,
    text: source.slice(0, current.start) + serializeSeenMeta(merged, options) + source.slice(current.end),
  }
}
