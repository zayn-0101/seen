import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { searchVault, searchVaultDetailed, splitSearchChunks, splitTerms } from '../lib/vault-search.js'
import { locate } from '../lib/retrieval.js'

function makeVault() {
  const vault = mkdtempSync(join(tmpdir(), 'seen-search-'))
  const root = join(vault, '视频笔记')
  mkdirSync(join(root, '写作'), { recursive: true })
  mkdirSync(join(root, '机器学习'), { recursive: true })
  mkdirSync(join(root, '_备份'), { recursive: true })
  writeFileSync(join(root, '写作', '责任前置.md'), '# 责任前置\n\n讲的是先说结论再解释。', 'utf8')
  writeFileSync(join(root, '机器学习', '梯度下降.md'), '# 梯度下降\n\n损失函数沿梯度方向下降。', 'utf8')
  writeFileSync(join(root, '_备份', '责任前置.md'), '# 责任前置 备份', 'utf8')
  return vault
}

test('searchVault matches titles first and skips backups', async () => {
  const vault = makeVault()
  const hits = await searchVault({ vaultPath: vault, noteRoot: '视频笔记', query: '责任前置' })
  assert.equal(hits.length, 1)
  assert.equal(hits[0].title, '责任前置')
  assert.equal(hits[0].relPath, '写作/责任前置.md')
  assert.equal(hits[0].score, 3)
})

test('searchVault matches body text with snippet', async () => {
  const vault = makeVault()
  const hits = await searchVault({ vaultPath: vault, noteRoot: '视频笔记', query: '梯度' })
  assert.equal(hits.length, 1)
  assert.equal(hits[0].title, '梯度下降')
  assert.ok(hits[0].score >= 3)
  const bodyHits = await searchVault({ vaultPath: vault, noteRoot: '视频笔记', query: '损失函数' })
  assert.equal(bodyHits.length, 1)
  assert.ok(bodyHits[0].snippet.includes('损失函数'))
})

test('searchVault returns empty for blank query or missing vault', async () => {
  const vault = makeVault()
  assert.deepEqual(await searchVault({ vaultPath: vault, noteRoot: '视频笔记', query: '   ' }), [])
  assert.deepEqual(await searchVault({ vaultPath: '/tmp/definitely-not-here', noteRoot: 'x', query: 'a' }), [])
})

test('searchVault supports multi-term queries', async () => {
  const vault = makeVault()
  const hits = await searchVault({ vaultPath: vault, noteRoot: '视频笔记', query: '梯度 损失' })
  assert.equal(hits.length, 1)
  assert.ok(hits[0].score >= 4)
})

test('searchVaultDetailed segments Chinese queries and reports scan stats', async () => {
  const vault = makeVault()
  const found = await searchVaultDetailed({ vaultPath: vault, noteRoot: '视频笔记', query: '梯度损失' })
  assert.equal(found.results.length, 1)
  assert.ok(found.results[0].score >= 4, '中文连写也要拆成「梯度」「损失」两个词')
  assert.equal(found.scanned, 2)
  assert.equal(found.skipped, 0)
  assert.equal(found.truncated, false)
  assert.deepEqual(await searchVaultDetailed({ vaultPath: vault, noteRoot: '视频笔记', query: '  ' }), { results: [], scanned: 0, skipped: 0, truncated: false })
})

test('splitTerms 对带空格的中英混合查询也分词并过滤停用词', () => {
  const terms = splitTerms('Transformer 的注意力机制是什么？')
  assert.ok(terms.includes('transformer'))
  assert.ok(terms.includes('注意力'))
  assert.ok(terms.includes('机制'))
  assert.ok(terms.every((term) => !term.includes('什么') && !term.startsWith('的')))
  assert.deepEqual(splitTerms('的 和 是 什么 怎么'), [])
})

test('splitSearchChunks 按时间轴整行切分长字幕，不把一行切成两半', () => {
  const line = '[00:01] 普通字幕行，用来拉长文本。\n'
  const chunks = splitSearchChunks(line.repeat(500), { maxChars: 4000, overlap: 200 })
  assert.ok(chunks.length > 1)
  assert.ok(chunks.every((chunk) => chunk.endsWith('\n')))
  assert.ok(chunks.every((chunk) => chunk.trimEnd().split('\n').every((row) => row.startsWith('[00:01] '))))
})

test('searchVault 搜索超过 250KB 的有时间轴与无时间轴字幕，不误报 skipped/truncated', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-long-search-'))
  const dir = join(vault, '视频笔记', '资料', '字幕')
  mkdirSync(dir, { recursive: true })
  let timed = ''
  const timedLine = '[00:01] 这是普通的字幕填充内容，用来模拟一个很长的视频字幕文件。\n'
  while (Buffer.byteLength(timed, 'utf8') < 250 * 1024) timed += timedLine
  timed += '[02:30] 量子纠缠的原句证据。\n'
  let plain = ''
  const plainLine = '这是普通的纯文本填充内容，用来模拟一个没有时间轴的长字幕文件。'
  while (Buffer.byteLength(plain, 'utf8') < 250 * 1024) plain += plainLine
  plain += '\n量子纠缠的原句证据。'
  writeFileSync(join(dir, '很长的时间轴字幕.md'), timed, 'utf8')
  writeFileSync(join(dir, '很长的纯文本字幕.md'), plain, 'utf8')
  assert.ok(Buffer.byteLength(timed, 'utf8') > 250 * 1024)
  assert.ok(Buffer.byteLength(plain, 'utf8') > 250 * 1024)

  const found = await searchVaultDetailed({ vaultPath: vault, noteRoot: '视频笔记', query: '量子纠缠', limit: 10 })
  assert.equal(found.results.length, 2)
  assert.ok(found.results.every((hit) => hit.snippet.includes('量子纠缠')))
  assert.equal(found.scanned, 2)
  assert.equal(found.skipped, 0)
  assert.equal(found.truncated, false)
})

// 旧版（commit 0a65e3a4）改动前实测：Recall@5 0.95（19/20）、MRR 0.9216666666666666、字幕定位 ±15s 1/12（0.0833）、leakage 0。
// 本测试断言新实现：Recall@5 ≥95% 且 ≥旧版，MRR ≥旧版，定位 ≥90%，LEAKAGE 目标 0。
test('W3.1 冻结离线检索基准：原篇 Recall@5/MRR 与字幕定位不低旧版', async () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/w3-retrieval-benchmark.json', import.meta.url), 'utf8'))
  const vault = mkdtempSync(join(tmpdir(), 'seen-w3-benchmark-'))
  const root = join(vault, '视频笔记')
  for (const doc of fixture.documents) {
    const file = join(root, doc.relPath)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, doc.content, 'utf8')
  }

  let top5 = 0
  let reciprocal = 0
  for (const query of fixture.queries) {
    const result = await searchVaultDetailed({ vaultPath: vault, noteRoot: '视频笔记', query: query.query, limit: 50 })
    const rank = result.results.findIndex((hit) => hit.relPath === query.expectedRelPath)
    if (rank >= 0) {
      reciprocal += 1 / (rank + 1)
      if (rank < 5) top5 += 1
    }
  }
  const recallAt5 = top5 / fixture.queries.length
  const mrr = reciprocal / fixture.queries.length
  assert.ok(recallAt5 >= 0.95, 'Recall@5: ' + recallAt5)
  assert.ok(recallAt5 >= fixture.measurements.oldImplementation.recallAt5)
  assert.ok(mrr >= fixture.measurements.oldImplementation.mrr, 'MRR: ' + mrr)

  let localized = 0
  for (const item of fixture.localizationCases) {
    const doc = fixture.documents.find((row) => row.id === item.docId)
    const archive = { text: doc.timedTranscript.replace(/^\[[^\]]+\]\s*/gm, ''), timed: doc.timedTranscript }
    const row = { url: 'https://www.youtube.com/watch?v=w3fixture' + item.id, source: 'youtube', title: doc.title, notePath: '视频笔记/' + doc.relPath }
    const hit = locate(archive, row, item.query)
    assert.ok(hit, item.id + ' 应有定位')
    assert.equal(typeof hit.text, 'string')
    assert.equal(typeof hit.time, 'number')
    assert.equal(typeof hit.url, 'string')
    assert.ok(hit.url.length > 0)
    assert.equal(typeof hit.term, 'string')
    assert.equal(hit.seconds, hit.time)
    if (Math.abs(hit.seconds - item.expectedSeconds) <= 15) localized += 1
  }
  const locateWithin15 = localized / fixture.localizationCases.length
  assert.ok(locateWithin15 >= fixture.measurements.targets.locateWithin15Min, '字幕定位: ' + locateWithin15)
})
