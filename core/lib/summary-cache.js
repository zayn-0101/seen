// 缓存仅加速模型处理，笔记和原始字幕仍以库内文件为准。
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { atomicWrite } from './state.js'

export async function cachedDigest(dir, identity, produce) {
  if (!dir) return produce()
  const key = createHash('sha256').update(JSON.stringify(identity)).digest('hex')
  const file = join(dir, 'summary-cache', key + '.json')
  try {
    const entry = JSON.parse(await readFile(file, 'utf8'))
    if (entry.key === key && typeof entry.text === 'string' && entry.text.trim()) return entry.text
  } catch { /* 未命中或文件损坏，重新生成本段 */ }
  const text = await produce()
  if (text?.trim()) {
    try { atomicWrite(file, JSON.stringify({ key, text }), { mode: 0o600 }) }
    catch { /* 缓存不可写时仍可完成当次总结 */ }
  }
  return text
}
