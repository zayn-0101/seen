#!/usr/bin/env node
// 只读本地笔记。用内存中的模型替身检查进入请求的材料，绝不打印问题、标题或原文。
import { join } from 'node:path'
import { resolveConfig } from '../core/lib/config.js'
import { resolveVaultPath } from '../core/lib/obsidian.js'
import { probeVaultAccess } from '../core/lib/vault-access.js'
import { loadState } from '../core/lib/state.js'
import { buildHistoryFromState } from '../core/lib/rebuild.js'
import { readRegistered, readCards, managedText } from '../core/lib/note-versions.js'
import { eligible, deck, today } from '../core/lib/learning.js'
import { archiveFor, ask, retrieve } from '../core/lib/retrieval.js'

globalThis.fetch = async () => {
  throw new Error('离线检查不允许联网')
}
const config = resolveConfig({
  ...(process.env.SEEN_VAULT ? { vaultPath: process.env.SEEN_VAULT } : {}),
  ...(process.env.SEEN_STATE_DIR ? { stateDir: process.env.SEEN_STATE_DIR } : {}),
  ...(process.env.SEEN_NOTE_ROOT ? { noteRoot: process.env.SEEN_NOTE_ROOT } : {}),
})
const vaultPath = resolveVaultPath(config)
if (!(await probeVaultAccess(vaultPath)).ok) throw new Error('未能读取笔记库')
const state = loadState(join(config.stateDir, 'state.json'), { strict: true })
const history = buildHistoryFromState(state)
const exclude = new Set(Object.values(state.removed || {}).flatMap((v) => [v.notePath, v.transcriptPath]))
const context = { history, vaultPath, noteRoot: config.noteRoot, exclude }
const probes = new Map(),
  pool = [],
  byNote = []
let archives = 0,
  timed = 0,
  missing = 0
for (const row of history.filter(eligible)) {
  const text = await readRegistered(vaultPath, row)
  const archive = await archiveFor(vaultPath, row)
  if (!archive?.text) missing++
  else archives++
  if (archive?.timed) timed++
  const cards = readCards(text, row).map((c) => ({
    ...c,
    subject: row.subject,
    review: row.review,
    notePath: row.notePath,
  }))
  if (cards.length) byNote.push(cards)
  pool.push(...cards)
  const body = managedText(text).toLowerCase()
  for (const value of [...row.concepts, ...row.terms.map((t) => t.name)]) {
    const term = String(value || '').toLowerCase()
    const index = body.indexOf(term)
    if (term.length < 2 || index < 0) continue
    const probe = probes.get(term) || { index, paths: new Set() }
    probe.index = Math.min(probe.index, index)
    probe.paths.add(row.notePath)
    probes.set(term, probe)
  }
}
console.log(
  '笔记 %d 篇，可核对的字幕 %d 份，其中 %d 份有时间轴，归属或读取异常 %d 份。',
  history.length,
  archives,
  timed,
  missing
)
console.log(
  '重温 %d 篇，复习卡 %d 张，今日推荐 %d 张。',
  Number(!!today(history, state.learning).item),
  pool.length,
  deck(pool, state.learning).cards.length
)
if (missing) process.exitCode = 1
let other = 0,
  origin = 0,
  shown = 0,
  leaked = 0
const count = Math.min(20, byNote.length)
let prompt = ''
const llm = {
  stream: async ({ messages }) => {
    prompt = messages[0].content[0].text
    return [{ type: 'text-delta', text: '离线检测' }]
  },
}
for (let i = 0; i < count; i++) {
  const cards = byNote[Math.floor((i * byNote.length) / count)]
  const card = cards[i % cards.length]
  prompt = ''
  const result = await ask({
    ...context,
    question: card.question,
    llm,
    config: { provider: 'offline', model: 'test' },
  })
  if (result.sources.some((v) => v.notePath === card.notePath)) origin++
  if (prompt.includes(card.answer)) shown++
  if (result.sources.some((v) => v.evidence)) other++
  if (/MANUAL:START|<!-- seen-meta/.test(prompt)) leaked++
}
console.log(
  '抽取已有题目 %d 道，找回原笔记 %d 道，答案进入材料 %d 道，附字幕片段 %d 道，含保留区标记 %d 道。',
  count,
  origin,
  shown,
  other,
  leaked
)
if (leaked) process.exitCode = 1
if (process.argv.includes('--terms')) {
  let found = 0,
    deep = 0,
    deepHits = 0,
    own = 0
  const times = []
  for (const [question, { index, paths }] of probes) {
    const start = performance.now()
    const notes = await retrieve({ question, ...context })
    times.push(performance.now() - start)
    const hits = notes.filter((n) => n.body.toLowerCase().includes(question))
    if (hits.length) found++
    if (hits.some((n) => paths.has(n.notePath))) own++
    if (index >= 5000) {
      deep++
      if (hits.length) deepHits++
    }
  }
  const median = times.sort((a, b) => a - b)[Math.floor(times.length / 2)]
  console.log(
    '概念和术语 %d/%d，正文后段 %d/%d，来自原篇 %d，检索中位耗时 %s ms。',
    found,
    probes.size,
    deepHits,
    deep,
    own,
    median?.toFixed(1) || '-'
  )
}
console.log('只衡量本地材料覆盖，不评估模型答案是否正确。')
