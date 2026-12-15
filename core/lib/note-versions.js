import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseNoteMarkdown } from './note-check.js'
import { readVaultText } from './obsidian.js'
import { videoIdentity } from './source.js'
import { explicitPage } from './bilibili.js'
import { manualStart, managedText } from './note-sections.js'
import { parseCards, normalizeCardText } from './card-parser.js'

export { manualStart, managedText } from './note-sections.js'

export const digest = (text) => createHash('sha256').update(text).digest('hex')
export const noteKey = (row) => digest(JSON.stringify([videoIdentity(row), row.notePath]))

/** 题目+答案的内容版本。它与评分并发令牌 revision 分开，不随作答变化。 */
export function cardContentRevision(card) {
  return digest(JSON.stringify([normalizeCardText(card?.question), normalizeCardText(card?.answer)]))
}

/** 卡片身份读取视图：noteId / cardId / contentRevision 三件套；revision 只在 learning.cards 的评分条目里。 */
export function cardIdentityOf(row, card) {
  return {
    noteId: typeof row?.noteId === 'string' && row.noteId ? row.noteId : noteKey(row),
    cardId: card?.cardId,
    contentRevision: cardContentRevision(card),
  }
}

// 只解析明确问答，不把旧版「标题::要点」转成题目。
// 新解析器修复 :: 与多行 ?，并由 card-parser 提供旧解析器对照、唯一映射与旧键兼容。
export function readCards(markdown, row) {
  return parseCards(markdown, noteKey(row)).map((card) => ({ ...card, ...cardIdentityOf(row, card) }))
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
