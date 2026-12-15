import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { KNOWLEDGE_DIFF_KIND, kindOf, searchVault, searchVaultDetailed } from '../lib/vault-search.js'
import { previewStorage } from '../lib/storage-preview.js'

const noteRoot = '视频笔记'
const validReportRel = '资料/对照/knowledge-diff-0123456789abcdef.md'

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'seen-kdiff-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function put(root, rel, text) {
  const file = join(root, rel)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text, 'utf8')
  return file
}

function reportText(extra = '') {
  return ['---', 'type: knowledge-diff', 'format: 1', 'createdAt: 2026-12-15T00:00:00.000Z',
    'currentNote: 视频笔记/笔记/地理/经度.md', 'previousNote: 视频笔记/笔记/地理/纬度.md',
    'knowledgeDiffVersion: 1', '---', '', '# 知识对照：经度 ↔ 纬度', '', '> 模型归纳，非事实核验', '', extra].join('\n')
}

test('E4.2 vault-search：知识对照报告有独立 kind，默认搜索零命中，显式 kind 才可取回', async t => {
  const vault = workspace(t)
  put(vault, noteRoot + '/笔记/地理/基线.md', '# 基线\n\n普通搜索词仍然可以找到。')
  put(vault, noteRoot + '/' + validReportRel, reportText('知识对照独有 KDCANARY9F3A 句子。'))

  assert.equal(kindOf(validReportRel), KNOWLEDGE_DIFF_KIND)
  for (const rel of [
    '资料/对照/knowledge-diff-0123456789abcde.md',
    '资料/对照/knowledge-diff-0123456789abcdef0.md',
    '资料/对照/knowledge-diff-AABBCCDDEEFF0011.md',
    '资料/对照/knowledge-diff-0123456789abcdeg.md',
    '资料/对照/说明.md',
    '资料/对照/子目录/knowledge-diff-3333333333333333.md',
  ]) assert.notEqual(kindOf(rel), KNOWLEDGE_DIFF_KIND, rel)

  assert.deepEqual(await searchVault({ vaultPath: vault, noteRoot, query: 'KDCANARY9F3A' }), [])
  const hidden = await searchVaultDetailed({ vaultPath: vault, noteRoot, query: 'KDCANARY9F3A' })
  assert.equal(hidden.results.length, 0)
  assert.equal(hidden.scanned, 2)
  assert.equal(hidden.truncated, false)

  const explicit = await searchVaultDetailed({ vaultPath: vault, noteRoot, query: 'KDCANARY9F3A', kinds: [KNOWLEDGE_DIFF_KIND] })
  assert.equal(explicit.results.length, 1)
  assert.equal(explicit.results[0].kind, KNOWLEDGE_DIFF_KIND)
  assert.equal(explicit.results[0].relPath, validReportRel)
  assert.equal((await searchVaultDetailed({ vaultPath: vault, noteRoot, query: 'KDCANARY9F3A', kinds: ['视频笔记'] })).results.length, 0)

  const normal = await searchVault({ vaultPath: vault, noteRoot, query: '普通搜索词' })
  assert.equal(normal.length, 1)
  assert.equal(normal[0].relPath, '笔记/地理/基线.md')
})

test('E4.2 storage-preview：只把合法命名且 type: knowledge-diff 的 资料/对照 报告计入 knowledgeDiffs', async t => {
  const vault = workspace(t)
  const stateDir = join(vault, 'state')
  mkdirSync(stateDir, { recursive: true })
  put(vault, noteRoot + '/笔记/地理/基线.md', '# 基线\n\n正文')
  put(vault, noteRoot + '/' + validReportRel, reportText('有效报告'))

  const invalid = [
    ['资料/对照/knowledge-diff-0123456789abcde.md', reportText('短名')],
    ['资料/对照/knowledge-diff-0123456789abcdef0.md', reportText('长名')],
    ['资料/对照/knowledge-diff-AABBCCDDEEFF0011.md', reportText('大写 hex')],
    ['资料/对照/knowledge-diff-0123456789abcdeg.md', reportText('非 hex')],
    ['资料/对照/knowledge-diff-1111111111111111.md', '---\ntype: knowledge-note\n---\n\n错 type'],
    ['资料/对照/knowledge-diff-2222222222222222.md', '# 没有 frontmatter'],
    ['资料/对照/说明.md', reportText('目录里的普通文件')],
    ['资料/对照/子目录/knowledge-diff-3333333333333333.md', reportText('嵌套')],
    ['资料/其他/knowledge-diff-4444444444444444.md', reportText('其它目录')],
    ['资料/对照/knowledge-diff-5555555555555555.MD', reportText('大写扩展名')],
  ]
  for (const [rel, text] of invalid) put(vault, noteRoot + '/' + rel, text)

  const result = await previewStorage({ vaultPath: vault, noteRoot, stateDir })
  assert.equal(result.counts.knowledgeDiffs, 1)
  assert.equal(result.counts.other, invalid.length)
  assert.equal(result.counts.notes, 1)
  assert.equal(result.counts.files, invalid.length + 2)
})
