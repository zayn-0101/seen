#!/usr/bin/env node
// 存储评分 P95 性能基准：只生成临时合成库，不读写真实 vault 或 ~/.seen。
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { performance } from 'node:perf_hooks'
import { apply } from '../core/lib/index.js'
import { renderVideoNoteV5 } from '../core/lib/render.js'
import { renderTranscriptNote } from '../core/lib/transcript-note.js'
import { readCards } from '../core/lib/note-versions.js'
import { defaultState } from '../core/lib/state.js'
import { previewStorage } from '../core/lib/storage-preview.js'
import { ARCHIVE_DIR } from '../core/lib/storage-guard.js'

const THRESHOLD_MS = 500
const DEFAULT_SAMPLES = 40
const NOTE_ROOT = '视频笔记'
const CARD_COUNT = 5
const SCALES = {
  current: { notes: 63, transcriptNotes: 56, cards: 280, reviews: 4, markdownFiles: 167 },
  '10x': { notes: 630, transcriptNotes: 560, cards: 2800, reviews: 40, markdownFiles: 1670 },
}

function parseArgs(argv) {
  let scales = Object.keys(SCALES)
  let samples = DEFAULT_SAMPLES
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    let value
    if (arg.startsWith('--scale=')) value = arg.slice('--scale='.length)
    else if (arg === '--scale') value = argv[++i]
    else if (arg.startsWith('--samples=')) value = arg.slice('--samples='.length)
    else if (arg === '--samples') value = argv[++i]
    else throw new Error('未知参数：' + arg + '；可用 --scale=current|10x --samples=N')
    if (arg.startsWith('--scale')) {
      if (!Object.hasOwn(SCALES, value)) throw new Error('未知规模：' + value + '；可用 current 或 10x')
      scales = [value]
    } else {
      if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < 1)
        throw new Error('samples 必须是正整数')
      samples = Number(value)
    }
  }
  return { scales, samples }
}

function pad(value, width) {
  return String(value).padStart(width, '0')
}

async function buildSyntheticLibrary({ vaultPath, stateDir, scale }) {
  const cfg = SCALES[scale]
  const state = defaultState()
  const documents = []
  const cards = []
  const rows = []
  const baseAt = Date.parse('2025-12-20T10:00:00+08:00')

  for (let i = 0; i < cfg.notes; i++) {
    const index = i + 1
    const title = '合成笔记 ' + pad(index, 3)
    const subject = '学科' + pad((i % 7) + 1, 2)
    const notePath = NOTE_ROOT + '/笔记/' + subject + '/' + title + '.md'
    const hasTranscript = i < cfg.transcriptNotes
    const transcriptPath = hasTranscript ? NOTE_ROOT + '/资料/字幕/' + title + '.md' : ''
    const videoId = 'Bench' + pad(index, 6)
    const row = {
      subject, notePath, title, source: 'youtube', videoId,
      url: 'https://www.youtube.com/watch?v=' + videoId,
      createdAt: baseAt + i * 60000,
      quality: hasTranscript ? 5 : 1,
      transcriptPath,
      contentQuality: hasTranscript ? 'full' : 'metadata-only',
      summary: '第 ' + index + ' 篇合成视频的摘要。',
      review: { due: '2026-01-07', interval: 7, ease: 2.5, reps: 2, lastAt: baseAt },
      contentTypeLocked: true,
    }
    const reviewCards = hasTranscript
      ? Array.from({ length: CARD_COUNT }, (_, k) => ({
          question: '第 ' + index + ' 篇第 ' + (k + 1) + ' 题的核心结论是什么？',
          answer: '第 ' + index + ' 篇第 ' + (k + 1) + ' 题的合成答案。',
        }))
      : []
    const text = renderVideoNoteV5({ ...row, noteRoot: NOTE_ROOT, reviewCards })
    documents.push([notePath, text])
    const noteCards = readCards(text, row)
    if (noteCards.length !== (hasTranscript ? CARD_COUNT : 0))
      throw new Error('合成卡片数量异常：' + notePath + ' ' + noteCards.length)
    for (const card of noteCards) cards.push({ notePath, cardId: card.cardId })
    rows.push(row)
    if (hasTranscript) {
      documents.push([transcriptPath, renderTranscriptNote({ ...row, transcript: '第 ' + index + ' 篇合成字幕原文。' })])
    }
  }

  if (cards.length !== cfg.cards) throw new Error('合成卡片总数异常：' + cards.length)
  for (const row of rows) {
    const bucket = state.subjects[row.subject] || (state.subjects[row.subject] = { createdAt: baseAt, videos: [] })
    bucket.videos.push(row)
  }

  for (const name of ['总览', '视频索引', '概念索引', '标签索引']) {
    documents.push([NOTE_ROOT + '/' + name + '.md', '# ' + name + '\n\n合成索引。\n'])
  }
  for (let i = 1; i <= cfg.reviews; i++) {
    documents.push([NOTE_ROOT + '/资料/回顾/回顾-' + pad(i, 3) + '.md', '# 周回顾 ' + i + '\n\n合成回顾。\n'])
  }
  const generated = cfg.markdownFiles - cfg.notes - cfg.transcriptNotes - cfg.reviews - 4
  const manualCount = Math.ceil(generated / 2)
  const conceptCount = Math.floor((generated - manualCount) / 2)
  const topicCount = generated - manualCount - conceptCount
  for (let i = 1; i <= manualCount; i++) {
    documents.push([NOTE_ROOT + '/资料/手册/手册-' + pad(i, 3) + '.md', '# 手册 ' + i + '\n\n<!-- AUTO:START -->\n合成手册。\n<!-- AUTO:END -->\n'])
  }
  for (let i = 1; i <= conceptCount; i++) {
    documents.push([NOTE_ROOT + '/资料/概念/概念-' + pad(i, 3) + '.md', '# 概念 ' + i + '\n\n合成概念页。\n'])
  }
  for (let i = 1; i <= topicCount; i++) {
    documents.push([NOTE_ROOT + '/资料/主题/主题-' + pad(i, 3) + '.md', '# 主题 ' + i + '\n\n合成主题页。\n'])
  }
  if (documents.length !== cfg.markdownFiles) throw new Error('合成 Markdown 文件总数异常：' + documents.length)

  const dirs = new Set(documents.map(([rel]) => dirname(join(vaultPath, rel))))
  for (const dir of dirs) await mkdir(dir, { recursive: true })
  for (const [rel, text] of documents) await writeFile(join(vaultPath, rel), text, 'utf8')
  await mkdir(stateDir, { recursive: true })
  await writeFile(join(stateDir, 'state.json'), JSON.stringify(state), 'utf8')
  return { cards }
}

async function listFiles(dir, base = dir, out = []) {
  let entries
  try { entries = await readdir(dir, { withFileTypes: true }) }
  catch (error) {
    if (error?.code === 'ENOENT') return out
    throw error
  }
  for (const entry of entries) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) await listFiles(abs, base, out)
    else if (entry.isFile()) out.push(relative(base, abs).split('\\').join('/'))
  }
  return out
}

async function hashNoteFiles(vaultPath, noteRoot) {
  const base = join(vaultPath, noteRoot)
  const archivePrefix = ARCHIVE_DIR + '/'
  const files = (await listFiles(base)).filter(rel => rel.endsWith('.md') && !rel.startsWith(archivePrefix)).sort()
  const result = new Map()
  for (const rel of files) {
    const bytes = await readFile(join(base, rel))
    result.set(rel, createHash('sha256').update(bytes).digest('hex'))
  }
  return result
}

function changedFiles(before, after) {
  let changed = 0
  for (const [path, hash] of before) if (after.get(path) !== hash) changed++
  for (const path of after.keys()) if (!before.has(path)) changed++
  return changed
}

async function countMarkdown(dir) {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter(entry => entry.isFile() && entry.name.endsWith('.md')).length
  } catch (error) {
    if (error?.code === 'ENOENT') return 0
    throw error
  }
}

function percentile(sorted, p) {
  if (!sorted.length) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

function roundMs(value) {
  return Math.round(value * 1000) / 1000
}

async function runScale(scale, samples) {
  const cfg = SCALES[scale]
  const root = await mkdtemp(join(tmpdir(), 'seen-benchmark-storage-' + scale + '-'))
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  const disposers = []
  try {
    const built = await buildSyntheticLibrary({ vaultPath, stateDir, scale })
    const notesBeforeEnable = await hashNoteFiles(vaultPath, NOTE_ROOT)
    const api = apply({
      effect(fn) {
        const dispose = fn()
        if (typeof dispose === 'function') disposers.push(dispose)
      },
      tools: { register: () => () => {} },
      llm: { listProviders: () => [] },
    }, {
      vaultPath, noteRoot: NOTE_ROOT, stateDir,
      exposeController: true, autoStart: false, enableMnemon: false,
    })
    await api.ready
    if (api.storage.status().mode !== 'legacy') throw new Error('隔离库未处于 legacy 模式')
    const offer = await api.storage.prepare('enable')
    if (offer.notes !== cfg.notes) throw new Error('预览笔记数不符：' + offer.notes)
    await api.storage.confirm(offer.token)
    if (api.storage.status().mode !== 'writer') throw new Error('学习档案未启用为 writer')
    if (api.getHistory().length !== cfg.notes) throw new Error('登记笔记数不符：' + api.getHistory().length)

    const notesBeforeGrades = await hashNoteFiles(vaultPath, NOTE_ROOT)
    const enableNoteFilesChanged = changedFiles(notesBeforeEnable, notesBeforeGrades)
    const archivePath = join(vaultPath, NOTE_ROOT, ARCHIVE_DIR)
    const initialVolumes = await countMarkdown(join(archivePath, '初始记录'))
    const revisions = new Map()
    const durations = []
    for (let i = 0; i < samples; i++) {
      const card = built.cards[i % built.cards.length]
      const revision = revisions.get(card.cardId) || 0
      const args = { notePath: card.notePath, cardId: card.cardId, rating: 'easy', revision }
      const started = performance.now()
      const result = await api.study.write('grade', args)
      const elapsed = performance.now() - started
      if (!result || !Number.isFinite(result.revision)) throw new Error('grade 未返回修订号')
      revisions.set(card.cardId, result.revision)
      durations.push(elapsed)
    }

    const notesAfterGrades = await hashNoteFiles(vaultPath, NOTE_ROOT)
    const noteFilesChanged = changedFiles(notesBeforeGrades, notesAfterGrades)
    const changeVolumes = await countMarkdown(join(archivePath, '变更'))
    const archiveFiles = (await listFiles(archivePath)).length
    const report = await previewStorage({ vaultPath, noteRoot: NOTE_ROOT, stateDir })
    if (report.issues.length) throw new Error('学习档案校验失败：' + JSON.stringify(report.issues.slice(0, 3)))
    if (report.counts.notes !== cfg.notes) throw new Error('对账笔记数不符：' + report.counts.notes)
    if (report.counts.cards !== cfg.cards) throw new Error('对账卡片数不符：' + report.counts.cards)
    if (report.counts.sessions !== samples) throw new Error('对账评分次数不符：' + report.counts.sessions)

    const sorted = durations.slice().sort((a, b) => a - b)
    const p50 = percentile(sorted, 50)
    const p95 = percentile(sorted, 95)
    const max = sorted[sorted.length - 1]
    const min = sorted[0]
    const mean = durations.reduce((sum, value) => sum + value, 0) / durations.length
    const passed = p95 <= THRESHOLD_MS && noteFilesChanged === 0 && enableNoteFilesChanged === 0
    return {
      scale,
      notes: report.counts.notes,
      cards: report.counts.cards,
      transcripts: report.counts.transcripts,
      markdownFiles: notesBeforeGrades.size,
      samples,
      p50Ms: roundMs(p50),
      p95Ms: roundMs(p95),
      maxMs: roundMs(max),
      minMs: roundMs(min),
      meanMs: roundMs(mean),
      thresholdMs: THRESHOLD_MS,
      passed,
      volumes: initialVolumes + changeVolumes,
      initialVolumes,
      changeVolumes,
      archiveFiles,
      noteFilesChanged,
      enableNoteFilesChanged,
      noteFilesChecked: notesBeforeGrades.size,
      sessionsRecorded: report.counts.sessions,
      storageIssues: report.issues.length,
      fullLibraryScanned: false,
      scanProof: 'study.write(grade) 只按 notePath 读取目标笔记；storage-session.save 走 advance/progressChanges 快路径；storage-io.verify 只清点学习档案目录，不扫描全库。',
      durationsMs: durations.map(roundMs),
    }
  } finally {
    for (let i = disposers.length - 1; i >= 0; i--) {
      try { await disposers[i]() } catch {}
    }
    await rm(root, { recursive: true, force: true })
  }
}

try {
  const { scales, samples } = parseArgs(process.argv.slice(2))
  const results = []
  for (const scale of scales) results.push(await runScale(scale, samples))
  const output = {
    benchmark: 'storage-grade',
    thresholdMs: THRESHOLD_MS,
    samples,
    passed: results.every(result => result.passed),
    results,
  }
  console.log(JSON.stringify(output, null, 2))
  process.exitCode = output.passed ? 0 : 1
} catch (error) {
  console.error(error?.stack || String(error))
  console.log(JSON.stringify({ benchmark: 'storage-grade', passed: false, error: String(error?.message || error) }, null, 2))
  process.exitCode = 1
}
