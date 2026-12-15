// 纯时间码解析：不读盘、不联网、不依赖其它模块。
// parseClock(value) -> 秒数；非法时间返回 null。
// 两段式 mm:ss 允许分钟 > 59（如 105:30）；三段式 hh:mm:ss 只允许分、秒 0–59。
export function parseClock(value) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) return null
    return value
  }
  if (typeof value !== 'string') return null
  const text = value
    .replace(/[\uFF10-\uFF19]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\uFF1A/g, ':')
    .trim()
  if (!text) return null
  if (!/^\d+(?::\d{1,2}){1,2}$/.test(text)) return null
  const parts = text.split(':').map(Number)
  if (parts.some((part) => !Number.isSafeInteger(part) || part < 0)) return null
  if (parts.length === 2) {
    const [minutes, seconds] = parts
    if (seconds > 59) return null
    const total = minutes * 60 + seconds
    return Number.isSafeInteger(total) ? total : null
  }
  const [hours, minutes, seconds] = parts
  if (minutes > 59 || seconds > 59) return null
  const total = hours * 3600 + minutes * 60 + seconds
  return Number.isSafeInteger(total) ? total : null
}

export function formatClock(value) {
  const seconds = typeof value === 'number' ? value : parseClock(value)
  if (!Number.isFinite(seconds) || seconds < 0) return null
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n) => String(n).padStart(2, '0')
  return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : pad(m) + ':' + pad(s)
}
