import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseNoteMarkdown } from './note-check.js'
import { readVaultText } from './obsidian.js'
import { videoIdentity } from './source.js'
import { explicitPage } from './bilibili.js'

export const digest = (text) => createHash('sha256').update(text).digest('hex')
export const noteKey = (row) => digest(JSON.stringify([videoIdentity(row), row.notePath]))
export const managedText = (text) =>
  String(text)
    .split(/<!--\s*(?:MANUAL:START|seen-meta)|^##\s+(?:\d+\s+)?我的补充\s*$/m)[0]
    .trimEnd()

// 只解析明确问答，不把旧版「标题::要点」转成题目。
export function readCards(markdown, row) {
  const block =
    managedText(markdown)
      .split(/^##\s+(?:\d+\s+)?复习卡片\s*$/m)[1]
      ?.split(/^## /m)[0] || ''
  const lines = block
    .split(/\r?\n/)
    .map((line) => line.replace(/^>\s?/, '').replace(/\*\*/g, '').trim())
    .filter(Boolean)
  const cards = new Map()
  const norm = (value) => value.normalize('NFC').trim().replace(/\s+/g, ' ')
  for (const [i, line] of lines.entries()) {
    const [question, answer] =
      line === '?' ? [lines[i - 1], lines[i + 1]?.replace(/^答案[：:]\s*/, '')] : line.split('::')
    if (!question || !/[?？]$/.test(question) || !answer?.trim()) continue
    const cardId = digest(JSON.stringify([noteKey(row), norm(question), norm(answer)]))
    cards.set(cardId, { cardId, question, answer })
  }
  return [...cards.values()]
}

// 写入前要求手写区唯一且闭合。只允许在起始标记之前调整生成的章节。
export function manualStart(text) {
  const begin = '<!-- MANUAL:START -->'
  const end = '<!-- MANUAL:END -->'
  const at = text.indexOf(begin)
  const until = text.indexOf(end)
  return at >= 0 && until > at && at === text.lastIndexOf(begin) && until === text.lastIndexOf(end) ? at : -1
}

export function contentLoss(original, next, row) {
  const prev = parseNoteMarkdown(original)
  if (prev.isV5 && manualStart(original) < 0) return '手写区标记异常'
  if (prev.contentQuality === 'full' && parseNoteMarkdown(next).contentQuality !== 'full')
    return '本次缺少字幕'
  if (readCards(original, row).length > readCards(next, row).length) return '复习卡片减少'
  for (const section of ['### 章节', '核心知识点']) {
    if (original.includes(section) && !next.includes(section)) return '缺少' + section.replace('### ', '')
  }
  const topics = (text) =>
    (
      managedText(text)
        .split(/核心知识点\s*\n/)[1]
        ?.split(/^## /m)[0]
        ?.match(/^### /gm) || []
    ).length
  if (topics(original) && !topics(next)) return '知识点缺失'
  return ''
}

export function matchesNote(text, row, { strict = false } = {}) {
  const parsed = parseNoteMarkdown(text)
  if (strict && !['video', 'video-note'].includes(parsed.type)) return false
  const page = explicitPage(parsed.url)
  if (page && parsed.meta.page && page !== Number(parsed.meta.page) && row.bvid) return false
  const id = videoIdentity({
    ...parsed.meta,
    source: parsed.source || row.source,
    page: parsed.meta?.page || page || row.page,
    url: parsed.url,
  })
  const expected = videoIdentity(row)
  return expected ? id === expected || (!strict && !id) : !strict || parsed.title === row.title
}

export async function readRegistered(vaultPath, row, options) {
  const file = await readVaultText({ vaultPath, relPath: row.notePath })
  if (!file.ok) throw new Error(file.error)
  if (!matchesNote(file.text, row, options)) throw new Error('笔记与登记的视频身份不一致')
  return file.text
}

// 只通过 vault 适配器读取正文。外部版本文件独立命名，绝不覆盖上一个版本。
export function versionStore(config, vaultPath) {
  const directory = (row) =>
    join(config.stateDir, '..', 'backups', 'versions', digest(vaultPath), noteKey(row))
  async function snapshot(row, text, reason) {
    const dir = directory(row)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const id = Date.now() + '-' + randomUUID()
    const body = JSON.stringify({ id, reason, at: Date.now(), text, row, hash: digest(text) })
    await writeFile(join(dir, id + '.json'), body, { flag: 'wx', mode: 0o600 })
    return id
  }
  async function read(row, id) {
    if (!/^\d+-[a-f0-9-]{36}$/.test(id)) throw new Error('版本标识无效')
    const item = JSON.parse(await readFile(join(directory(row), id + '.json'), 'utf8'))
    if (item.id !== id || item.hash !== digest(item.text) || noteKey(item.row) !== noteKey(row))
      throw new Error('版本内容或身份校验失败')
    return item
  }
  async function list(row) {
    let files
    try {
      files = await readdir(directory(row))
    } catch (e) {
      if (e.code === 'ENOENT') return []
      throw e
    }
    const versions = []
    for (const file of files.sort().reverse()) {
      if (!file.endsWith('.json')) continue
      try {
        const { id, reason, at, text } = await read(row, file.slice(0, -5))
        versions.push({ id, reason, at, size: text.length, cards: readCards(text, row).length })
      } catch {
        versions.push({ invalid: true, reason: '版本校验失败，已禁止恢复' })
      }
    }
    return versions
  }
  return { snapshot, read, list }
}
