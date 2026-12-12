import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../lib/index.js'
import { readCards } from '../lib/note-versions.js'
import { renderVideoNoteV5 } from '../lib/render.js'
import { renderTranscriptNote } from '../lib/transcript-note.js'
import { defaultState } from '../lib/state.js'

const entry = fileURLToPath(new URL('../../scripts/refill-review-cards.mjs', import.meta.url))
const row = {
  title: '航海钟',
  subject: '地理',
  source: 'youtube',
  videoId: 'ExampleTest',
  notePath: '视频笔记/航海钟.md',
  transcriptPath: '视频笔记/资料/字幕/航海钟.md',
  contentQuality: 'full',
  quality: 5,
  summary: '航海钟记录出发地时间。',
}
const manual = '<!-- MANUAL:START -->\n## 20 我的读书记录\n> ?\n<!-- MANUAL:END -->'
const cards = [
  { question: '航海钟记录什么？', answer: '出发地时间。' },
  { question: '要和什么对照？', answer: '地方时。' },
  { question: '可以估算什么？', answer: '经度。' },
]

async function fixture(reviewCards = [], personal = manual) {
  const home = await mkdtemp(join(tmpdir(), 'seen-refill-'))
  const vaultPath = join(home, 'vault')
  const stateDir = join(home, 'state')
  await mkdir(join(vaultPath, '视频笔记/资料/字幕'), { recursive: true })
  await mkdir(stateDir)
  const state = defaultState()
  state.subjects.地理 = { videos: [row] }
  await writeFile(join(stateDir, 'state.json'), JSON.stringify(state))
  const file = join(vaultPath, row.notePath)
  const original = renderVideoNoteV5({ ...row, reviewCards }).replace(
    /<!-- MANUAL:START -->[\s\S]*?<!-- MANUAL:END -->/,
    () => personal
  )
  await writeFile(file, original)
  await writeFile(
    join(vaultPath, row.transcriptPath),
    renderTranscriptNote({
      ...row,
      transcript: '航海钟记录出发地时间，和地方时对照可以估算经度。'.repeat(12),
    })
  )
  return { home, vaultPath, stateDir, file, original }
}

test('材料补全只重排生成区标题，手写内容逐字保留，损坏的手写区拒绝写入', async () => {
  const { vaultPath, stateDir, file, original } = await fixture()
  let calls = 0
  const ctx = {
    effect: (fn) => fn(),
    tools: { register: () => () => {} },
    llm: {
      stream: async function* () {
        calls++
        const data = {
          summary: row.summary,
          keyPoints: [{ title: '航海', points: ['记录出发地时间'] }],
          reviewCards: cards,
        }
        yield { type: 'text-delta', text: JSON.stringify(data) }
      },
    },
  }
  const engine = apply(ctx, {
    vaultPath,
    stateDir,
    autoStart: false,
    exposeController: true,
    provider: 'fake',
    model: 'fake',
  })
  await engine.ready
  const repair = () => engine.study.write('repair', { notePath: row.notePath, part: 'cards', apply: true })
  assert.equal((await repair()).ok, true)
  const updated = await readFile(file, 'utf8')
  assert.equal(readCards(updated, row).length, 3)
  assert.ok(updated.includes(manual))
  assert.equal(
    Number(updated.match(/^## (\d+) 我的补充/m)[1]),
    Number(original.match(/^## (\d+) 我的补充/m)[1]) + 1
  )
  const damaged = original.replace('<!-- MANUAL:END -->', '')
  await writeFile(file, damaged)
  const before = calls
  await assert.rejects(repair(), /手写区/)
  assert.equal(calls, before)
  assert.equal(await readFile(file, 'utf8'), damaged)
})

async function runRefill({ home, stateDir, vaultPath }) {
  const preload = join(home, 'mock.cjs')
  await writeFile(
    preload,
    `
    require('node:os').homedir = () => process.env.HOME
    require('node:module').syncBuiltinESMExports()
    globalThis.fetch = async () => Response.json({ choices: [{ message: { content: ${JSON.stringify(JSON.stringify(cards))} } }] })
  `
  )
  return spawnSync(process.execPath, ['--require', preload, entry, '--apply'], {
    encoding: 'utf8',
    timeout: 8000,
    env: {
      HOME: home,
      PATH: process.env.PATH,
      SEEN_VAULT: vaultPath,
      SEEN_STATE_DIR: stateDir,
      SEEN_LLM_BASE_URL: 'http://127.0.0.1:1/v1',
      SEEN_LLM_MODEL: 'test',
    },
  })
}

test('批量补卡不把手写的同名复习区当成可替换的卡片', async () => {
  const personal =
    '<!-- MANUAL:START -->\n## 90 复习卡片\n> [!summary]- 手写卡\n> 私人内容\n<!-- MANUAL:END -->'
  const sample = await fixture([], personal)
  const result = await runRefill(sample)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(await readFile(sample.file, 'utf8'), sample.original)
})

test('批量补卡只统计自动区的问答，忽略手写引文中的问号', async () => {
  const sample = await fixture(cards.slice(0, 1))
  const result = await runRefill(sample)
  assert.equal(result.status, 0, result.stderr)
  const updated = await readFile(sample.file, 'utf8')
  assert.equal(readCards(updated, row).length, 3)
  assert.ok(updated.includes(manual))
})
