import { test } from 'node:test'
import assert from 'node:assert/strict'
import { groundSummary } from '../lib/grounding.js'
import { splitProofreadChunks, applyCorrections } from '../lib/proofread.js'

test('核对保留数值边界、单位、对象与正负号', () => {
  const numbers = ['15%', '2%', '1.5%', '12%', '12米', '5℃', '12千克'].map((value) => ({
    value,
    meaning: '甲组',
  }))
  const { summary } = groundSummary(
    { numbers, reviewCards: [{ question: '甲组增长？', answer: '15%' }] },
    { transcript: '甲组增长1.5%，乙组增长12%。温度-5℃，长度12厘米。乙组12千克。' }
  )
  assert.deepEqual(
    summary.numbers.map((n) => n.value),
    ['1.5%']
  )
  assert.equal(summary.reviewCards.length, 0)
})
test('长字幕完整限长，重复片段与时间不被全局替换', () => {
  const chunks = splitProofreadChunks('甲'.repeat(60000) + '尾')
  assert.ok(chunks.every((c) => c.length <= 2500) && chunks.at(-1).endsWith('尾'))
  const input = '[12:12] 第12组与312组，收集12份。'
  assert.equal(applyCorrections(input, [{ before: '12', after: '13', confidence: 'high' }]).text, input)
})

import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply } from '../lib/index.js'
import { ask, retrieve } from '../lib/retrieval.js'

test('问答材料拒绝未登记的随笔和同路径被替换的笔记', async () => {
  const vaultPath = await mkdtemp(join(tmpdir(), 'seen-private-'))
  const noteRoot = '.'
  const path = '日记.md'
  await writeFile(join(vaultPath, path), '这是只留在本机的私人旅行日记。')
  const context = { vaultPath, noteRoot, question: '旅行', history: [] }
  assert.deepEqual(await retrieve(context), [])
  const row = { notePath: path, source: 'youtube', videoId: 'ExampleTest', title: '旅行' }
  const selected = { ...context, history: [row], selection: [row] }
  assert.deepEqual(await retrieve(selected), [])
  await writeFile(
    join(vaultPath, path),
    '---\ntype: video-note\nsource: youtube\nvideoId: OtherTest01\n---\n旅行时刻'
  )
  assert.deepEqual(await retrieve(selected), [])
  await writeFile(
    join(vaultPath, path),
    '---\ntype: video-note\nsource: youtube\nvideoId: ExampleTest\n---\n旅行时刻'
  )
  assert.equal((await retrieve(selected)).length, 1)
})

test('按登记范围筛选再截取，后段原句能进入问答材料，离线也能查看', async () => {
  const vaultPath = await mkdtemp(join(tmpdir(), 'seen-excerpt-'))
  const noteRoot = '视频笔记'
  const question = '靛蓝松塔'
  const evidence = '松塔对应行的证据句'
  const row = { notePath: noteRoot + '/示例.md', source: 'youtube', videoId: 'ExampleTest', title: '示例' }
  await mkdir(join(vaultPath, noteRoot, '资料/字幕'), { recursive: true })
  for (let i = 0; i < 42; i++) {
    const dir = i < 8 ? '资料/字幕/' : ''
    await writeFile(join(vaultPath, noteRoot, dir + question + i + '.md'), '无关随笔')
  }
  for (let i = 0; i < 8; i++)
    await writeFile(join(vaultPath, noteRoot, question + '草稿' + i + '.md'), '无关草稿')
  await writeFile(
    join(vaultPath, row.notePath),
    '---\ntype: video-note\nsource: youtube\nvideoId: ExampleTest\n---\n' +
      '甲'.repeat(5200) +
      question +
      evidence +
      '\n## 我的补充\n<!-- MANUAL:START -->私密文字<!-- MANUAL:END -->'
  )
  let prompt = ''
  const llm = {
    stream: async ({ messages }) => {
      prompt = JSON.stringify(messages)
      throw new Error('模拟模型离线')
    },
  }
  const result = await ask({
    vaultPath,
    noteRoot,
    history: [row],
    question,
    llm,
    config: { provider: 'fake', model: 'fake' },
  })
  assert.deepEqual(
    result.sources.map((s) => s.notePath),
    [row.notePath]
  )
  assert.equal(result.offline, true)
  assert.ok(prompt.includes(evidence))
  assert.ok(!prompt.includes('私密文字'))
})

test('收录到重整、移出、恢复；不发送手写内容，不误伤另一张卡', () => learningJourney(false))
test('启用学习档案后收录、重整、移出、恢复、学科合并和保存回顾', () => learningJourney(true))

async function learningJourney(portable) {
  const root = await mkdtemp(join(tmpdir(), 'seen-personal-'))
  const vaultPath = join(root, 'vault'),
    stateDir = join(root, 'state')
  let fail = false,
    privateSent = false
  const ctx = {
    effect: (fn) => fn(),
    get: () => undefined,
    tools: { register: () => () => {} },
    llm: {
      listProviders: () => [{ id: 'fake', models: [{ id: 'fake' }] }],
      stream: async function* ({ system, messages }) {
        if (JSON.stringify(messages).includes('仅我自己可见')) privateSent = true
        const reply = system.includes('分类助手')
          ? { isCourse: true, subject: '地理', keywords: ['航海'], title: '导航课程' }
          : fail
            ? {}
            : {
                summary: '导航的历史',
                keyPoints: [{ title: '航海', points: ['原理'] }],
                terms: [{ name: '地理', definition: '科学' }],
                reviewCards: [
                  { question: '哪儿？', answer: '海上' },
                  { question: '怎么定位？', answer: '观测星星' },
                ],
              }
        yield { type: 'text-delta', text: JSON.stringify(reply) }
      },
    },
  }
  const engine = apply(ctx, {
    stateDir,
    vaultPath,
    exposeController: true,
    autoStart: false,
    provider: 'fake',
    model: 'fake',
    fetchContent: false,
    fetchTranscript: false,
    enableMnemon: false,
    openInObsidian: false,
  })
  await engine.ready
  const { notePath } = await engine.scan({
    url: 'https://youtu.be/ExampleTest',
    title: '导航的历史',
    transcript: '海上航海，观测星星。'.repeat(30),
  })
  const read = () => readFile(join(vaultPath, notePath), 'utf8')
  const initial = await read()
  if (portable) {
    const offer = await engine.storage.prepare('enable')
    await engine.storage.confirm(offer.token)
  }
  fail = true
  assert.equal((await engine.resummarizeNote({ notePath })).code, 'kept')
  assert.equal(await read(), initial)
  fail = false
  const before = await engine.study.read('cards')
  assert.equal(before.total, 2)
  await engine.study.write('grade', { ...before.cards[0], rating: 'hard' })
  await engine.study.write('reflection', { notePath, text: '仅我自己可见' })
  await engine.study.write('subject', { notePath, subject: '航海史' })
  const versions = await engine.study.read('versions', { notePath })
  await engine.study.write('restore-version', { notePath, id: versions.versions[0].id })
  assert.match(await read(), /仅我自己可见/)
  assert.equal(engine.getHistory()[0].subject, '地理')
  assert.equal((await engine.study.read('cards')).done, 1)
  await engine.study.write('remove', { notePath })
  assert.equal(engine.getHistory().length, 0)
  assert.equal((await engine.study.read('cards')).total, 0)
  await engine.study.write('restore', { notePath })
  assert.equal((await engine.study.read('cards')).done, 1)
  await engine.askLibrary({ question: '导航' })
  const report = await engine.study.read('recaps', { period: 'year' })
  const notePaths = report.picks.map((r) => r.notePath)
  const response = await engine.askLibrary({ mode: 'recap', notePaths })
  assert.equal(response.ok, true)
  assert.equal(response.sources.length, 1)
  assert.equal(privateSent, false)
  assert.deepEqual(
    report.thoughts.map((t) => t.text),
    ['仅我自己可见']
  )
  const saved = await engine.study.write('save-recap', { period: 'year', notePaths, answer: '按需回顾' })
  const reportText = await readFile(join(vaultPath, saved.relPath), 'utf8')
  assert.match(reportText, /仅我自己可见/)
  assert.match(reportText, /按需回顾/)
  await engine.scan({ url: 'https://youtu.be/OtherTest01', title: '另一门课' })
  const meta = engine.getHistory().find((r) => r.quality === 1)
  assert.deepEqual(meta.terms, [])
  assert.deepEqual(meta.template, {})
  await engine.study.write('subject', { notePath: meta.notePath, subject: '旅行' })
  const merge = { from: '地理', to: '旅行' }
  const preview = await engine.study.write('subject-merge', merge)
  assert.equal(preview.count, 1)
  await engine.study.write('reflection', { notePath, text: '合并前补充' })
  await assert.rejects(
    engine.study.write('subject-merge', { ...merge, apply: true, token: preview.token }),
    /预览/
  )
  const { token } = await engine.study.write('subject-merge', merge)
  await engine.study.write('subject-merge', { ...merge, apply: true, token })
  assert.equal((await engine.study.read('issues')).aliases.地理, '旅行')
  assert.equal(engine.getHistory().filter((r) => r.subject === '旅行').length, 2)
  await engine.study.write('reflection', { notePath, text: '合并后补充' })
  const undo = await engine.study.write('subject-merge', { undo: true })
  await engine.study.write('subject-merge', { undo: true, apply: true, token: undo.token })
  assert.equal(engine.getHistory().filter((r) => r.subject === '旅行').length, 1)
  assert.match(await read(), /合并后补充/)
  const events = []
  engine.onEvent((e) => events.push(e.type))
  fail = true
  const draft = await engine.scan({
    url: 'https://youtu.be/ThirdTest01',
    title: '另一个视频',
    transcript: '一段清晰的航海材料。'.repeat(15),
  })
  assert.equal(draft.status, 'failed')
  assert.equal(draft.ok, false)
  assert.equal(events.includes('saved'), false)
  assert.ok(events.includes('error'))
  assert.equal((await engine.study.read('explore')).rows.length, 1)
  assert.equal(
    (await engine.study.read('issues')).issues.some((r) => r.notePath === draft.notePath),
    true
  )
  assert.equal((await engine.study.read('cards')).done, 1)
  if (portable) {
    const { previewStorage } = await import('../lib/storage-preview.js')
    const check = await previewStorage(engine.getConfig())
    assert.deepEqual(check.issues, [])
    assert.equal(check.counts.sessions, 1)
    assert.equal(check.counts.registered, 3)
    assert.equal(check.counts.recaps, 1)
  }
}
import { videosForManual } from '../lib/rebuild.js'
import { proofreadTranscript } from '../lib/proofread.js'

test('手册仅保留材料不足篇目的入口，跳过失败稿与无出处术语', () => {
  const video = {
    title: '航海',
    notePath: '视频笔记/甲.md',
    quality: 1,
    terms: [{ name: '无出处' }],
    template: { steps: ['存疑'] },
  }
  const rows = videosForManual(
    { subjects: { 地理: { videos: [video, { ...video, status: 'failed' }] } } },
    '地理'
  )
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0].terms, [])
  assert.deepEqual(rows[0].template, {})
})

test('校对按失败片段重试，段落变化时旧结果失效', async () => {
  const cacheDir = await mkdtemp(join(tmpdir(), 'seen-segments-'))
  const config = { provider: 'fake', model: 'fake', transcriptProofread: true }
  const input = { transcript: '甲'.repeat(3000) + '末尾', source: 'ai-subtitle', cacheDir }
  let calls = 0,
    fail = true
  const ctx = {
    llm: {
      stream: async ({ messages }) => {
        calls++
        const text = fail && JSON.stringify(messages).includes('末尾') ? '' : '{"corrections":[]}'
        return [{ type: 'text-delta', text }]
      },
    },
  }
  const first = await proofreadTranscript(ctx, config, input)
  assert.deepEqual(first.stats.failedChunks, [2])
  calls = 0
  fail = false
  const next = await proofreadTranscript(ctx, config, input)
  assert.equal(next.stats.reused, 1)
  assert.equal(calls, 1)
  assert.equal((await proofreadTranscript(ctx, config, input)).stats.cached, true)
  assert.equal(calls, 1)
  await proofreadTranscript(ctx, config, { ...input, transcript: input.transcript + '改' })
  assert.equal(calls, 3)
})
