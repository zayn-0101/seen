import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { noteProperties, parseNoteMarkdown } from './note-check.js'
import { readVaultText } from './obsidian.js'
import { detectSource, extractDouyinId, extractYoutubeId, videoIdentity } from './source.js'
import { explicitPage, extractBvid } from './bilibili.js'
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

// 分开读取可见属性和隐藏字段，不能让其中一方覆盖另一方的矛盾证据。
// 只取来源字段，手写区中的普通链接不构成身份证据。
export function videoEvidence(text) {
  const { properties, seenMeta, body, frontmatter } = noteProperties(text)
  const meta = { ...properties, ...seenMeta }
  const type = String(meta.type || '').trim()
  const urls = [...new Set([properties['视频链接'], properties.url, seenMeta?.url].filter(Boolean))]
  const sources = new Set()
  const ids = new Set()
  const pages = new Set()
  const markers = body.match(/<!--\s*seen-meta\b/g)?.length || 0
  let conflict = markers > 1 || (markers && !seenMeta) || Boolean(properties.type && properties.type !== type)
  for (const field of ['type', 'bvid', 'videoId', 'source', 'page', 'url', '视频链接', 'notePath']) {
    if (frontmatter.match(new RegExp('^' + field + '[ \\t]*:', 'gm'))?.length > 1) conflict = true
  }
  const platform = String(properties['平台'] || '').replace(/\s/g, '').toLowerCase()
  const visibleSource = { 'b站': 'bilibili', '哔哩哔哩': 'bilibili', '抖音': 'douyin', '抖音精选': 'douyin', youtube: 'youtube' }[platform]
  if (visibleSource) sources.add(visibleSource)
  for (const field of [properties, seenMeta]) {
    if (!field) continue
    if (field.source) sources.add(String(field.source).trim().toLowerCase())
    if (field.bvid) {
      sources.add('bilibili')
      ids.add(String(field.bvid).trim().replace(/^bv/i, 'BV'))
    }
    if (field.videoId) ids.add(String(field.videoId).trim())
    if (field.page != null) pages.add(Number(field.page))
  }
  for (const url of urls) {
    const source = detectSource({ url })
    if (!source) continue
    sources.add(source)
    const id = source === 'bilibili' ? extractBvid(url) : source === 'douyin' ? extractDouyinId(url) : extractYoutubeId(url)
    if (id) ids.add(id)
    if (source === 'bilibili') {
      const p = explicitPage(url)
      if (p) pages.add(p)
      for (const [, value] of String(url).matchAll(/[?&](?:p|page)=([^&#]*)/gi)) pages.add(Number(value))
    }
  }
  const [source] = sources, [id] = ids, [page] = pages
  if (sources.size > 1 || ids.size > 1 || pages.size > 1 || (pages.size && (!Number.isSafeInteger(page) || page < 1))) conflict = true
  const identity = source && id ? videoIdentity(source === 'bilibili' ? { bvid: id, page } : { source, videoId: id }) : ''
  const video = type === 'video' || type === 'video-note'
  const suspect = video || Boolean(markers || properties.bvid || properties.videoId || properties['视频链接'] ||
    (properties.source && identity) || /(?:^|\n)cssclasses:.*seen-note/.test(frontmatter))
  return { type, video, identity, suspect, conflict: Boolean(conflict), explicitPage: page }
}

export function matchesNote(text, row, { strict = false } = {}) {
  const expected = videoIdentity(row)
  if (strict) {
    const evidence = videoEvidence(text)
    if (!evidence.video || evidence.conflict) return false
    if (expected) return evidence.identity === expected
    // 仅为没有来源编号的历史登记保留原有读取能力，删除另行要求有效编号。
    return parseNoteMarkdown(text).title === row.title
  }
  const parsed = parseNoteMarkdown(text)
  const page = explicitPage(parsed.url)
  if (page && parsed.meta.page && page !== Number(parsed.meta.page) && row.bvid) return false
  const id = videoIdentity({
    ...parsed.meta, source: parsed.source || row.source,
    page: parsed.meta?.page || page || row.page, url: parsed.url,
  })
  return !expected || !id || id === expected
}

export async function readRegistered(vaultPath, row, options) {
  return (await readRegisteredFile(vaultPath, row, options)).text
}

export async function readRegisteredFile(vaultPath, row, options, ifVersion) {
  const file = await readVaultText({ vaultPath, relPath: row.notePath, strictUtf8: options?.strictUtf8 === true, ifVersion })
  if (!file.ok) {
    const error = new Error(file.error)
    error.code = file.code
    throw error
  }
  if (!file.unchanged && !matchesNote(file.text, row, options)) {
    const error = new Error('笔记与登记的视频身份不一致')
    error.code = 'identity-conflict'
    throw error
  }
  return file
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
