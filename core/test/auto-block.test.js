import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AUTO_START as start, AUTO_END as end, autoBlock, upsertAutoBlock } from '../lib/render.js'
import { ask, retrieve } from '../lib/retrieval.js'
import { rebuildKnowledgePages } from '../lib/rebuild.js'
import { searchVault } from '../lib/vault-search.js'
import { manualNoteRelPath } from '../lib/paths.js'
import { updateSubjectManual, writeIndexNote } from '../lib/obsidian.js'

const noteRoot = '测试笔记'
const secret = '手写区-CANARY-6b72'
const manual = '\n## 我的补充\n' + secret + '  \r\n\r\n'
const valid = autoBlock('地貌形态 公开资料')
const broken = {
  'auto-missing': '仅有旧内容' + manual,
  'auto-missing-start': '旧内容\n' + end + manual,
  'auto-missing-end': start + '\n旧内容\n' + manual,
  'auto-reversed': end + '\n旧内容\n' + start + manual,
  'auto-duplicate': start + '\n' + manual + valid,
  'auto-overlap': start + '\n旧内容' + manual + end,
  'auto-malformed': start + '\n旧内容\n<!-- AUTO:END --' + manual,
}

test('拒绝异常边界、上次重建追加的标记、伪标记及跨入手写区', () => {
  for (const [code, text] of Object.entries(broken)) {
    assert.throws(() => upsertAutoBlock(text, autoBlock('新内容')), { code })
  }
  for (const text of [valid + manual + valid, start + '\n' + valid + '\n' + end,
    valid + '\n' + end, valid + '\n<!-- AUTO:END --', '前缀' + valid, valid + '尾注',
    '---\n' + valid + '\n---\n', '~~~\n' + valid + '\n~~~', start + '\n<!-- MANUAL:START -->\n' + end,
    start + '\n## 07 我的补充\n' + end, start + '\n<!-- seen-meta: private -->\n' + end]) {
    assert.throws(() => upsertAutoBlock(text, autoBlock('新内容')), /自动区/)
  }
  for (const block of [valid + '\n' + valid, autoBlock('标题 ' + end), autoBlock(manual)]) {
    assert.throws(() => upsertAutoBlock(valid, block), /自动区/)
  }
})

test('只动自动区内部，保留 BOM、CRLF、手写前后缀与文件末尾空格', () => {
  const prefix = '\uFEFF---\r\ntitle: 自定义\r\n---\r\n前言  \r\n' + start
  const suffix = end + '\r\n## 我的补充\r\n我的字👋\r\n  '
  assert.equal(upsertAutoBlock(prefix + '\r\n旧文\r\n' + suffix, autoBlock('新文\n第二行')),
    prefix + '\r\n新文\r\n第二行\r\n' + suffix)
})

async function fixture(layout = 'structured') {
  const root = await mkdtemp(join(tmpdir(), 'seen-verify-'))
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  await mkdir(stateDir)
  await mkdir(join(vaultPath, noteRoot), { recursive: true })
  const videos = [1, 2, 3].map(i => ({
    title: '公开资料' + i, notePath: noteRoot + '/笔记/地理/公开资料' + i + '.md',
    tags: ['地理', '地形研究'], concepts: ['地貌形态'], createdAt: 1700000000000 + i,
  }))
  const state = { subjects: { 地理: { videos } } }
  const options = { vaultPath, stateDir, noteRoot, state, layout }
  const pages = ['总览.md', '视频索引.md', '概念索引.md', '标签索引.md',
    '资料/概念/地貌形态.md', '资料/主题/地形研究.md'].map(p => noteRoot + '/' + p)
  pages.push(manualNoteRelPath({ noteRoot, subject: '地理', layout }))
  return { options, pages, file: rel => join(vaultPath, rel), root }
}

const emptyState = { subjects: {} }

test('拒绝生成含保留标记的新页，拒绝覆盖无标记、类型冲突或编码损坏的原件', async () => {
  const { options, pages, file } = await fixture()
  const target = file(pages[1])
  const bad = await writeIndexNote({ ...options, markdown: '标题 ' + end })
  assert.equal(bad.pageIssue.code, 'auto-candidate')
  await assert.rejects(readFile(target), { code: 'ENOENT' })
  for (const [code, data] of [
    ['auto-missing', Buffer.from(manual)],
    ['auto-missing', Buffer.alloc(0)],
    ['auto-type', Buffer.from('---\ntype: video-note\n---\n' + valid + manual)],
    ['auto-encoding', Buffer.concat([Buffer.from(valid + manual), Buffer.of(0xff)])],
  ]) {
    await writeFile(target, data)
    const result = await writeIndexNote({ ...options, markdown: '更新' })
    assert.equal(result.pageIssue.code, code)
    assert.deepEqual(await readFile(target), data)
  }
})

test('准备提交后外部编辑或抢先创建，原件优先，不遗留临时文件', async t => {
  const { options, file, pages } = await fixture()
  const target = file(pages[1])
  const originalWrite = fs.writeFile
  let collisions = 0
  const hook = t.mock.method(fs, 'writeFile', async (path, ...args) => {
    await originalWrite(path, ...args)
    if (String(path).includes('视频索引.md.tmp.')) {
      await originalWrite(target, manual + ++collisions)
    }
  })
  syncBuiltinESMExports()
  try {
    for (const exists of [false, true]) {
      if (exists) await originalWrite(target, valid)
      const result = await writeIndexNote({ ...options, markdown: '更新' })
      assert.equal(result.pageIssue.code, 'auto-conflict')
      assert.equal(await readFile(target, 'utf8'), manual + collisions)
    }
    assert.equal(collisions, 2)
    assert.deepEqual(await fs.readdir(file(noteRoot)), ['视频索引.md'])
  } finally {
    hook.mock.restore()
    syncBuiltinESMExports()
  }
})

for (const layout of ['structured', 'flat']) {
  test(layout + ' 七类生成页异常时连续重建两次不动原件，修正后恢复更新', async () => {
    const { options, file, pages } = await fixture(layout)
    await rebuildKnowledgePages(options)
    const originals = await Promise.all(pages.map(async p => (await readFile(file(p), 'utf8')) + manual))
    const damaged = originals.map(text => text.replace(end, ''))
    for (const [i, p] of pages.entries()) await writeFile(file(p), damaged[i])
    for (let n = 0; n < 2; n++) {
      const result = await rebuildKnowledgePages(options)
      assert.equal(result.partial, true)
      assert.deepEqual(result.pageIssues.map(x => x.relPath).sort(), [...pages].sort())
      for (const [i, p] of pages.entries()) assert.deepEqual(await readFile(file(p)), Buffer.from(damaged[i]))
      assert.ok(!JSON.stringify(result).includes(secret))
    }
    for (const [i, p] of pages.entries()) await writeFile(file(p), originals[i].replace(start, start + '\n旧自动内容'))
    for (let n = 0; n < 2; n++) {
      assert.ok(!(await rebuildKnowledgePages(options)).partial)
      for (const [i, p] of pages.entries()) assert.deepEqual(await readFile(file(p)), Buffer.from(originals[i]))
    }
  })
}

test('停用和重新收录都隔离异常页，其余页面继续更新，自建页不接管', async () => {
  const { options, file, pages } = await fixture()
  await rebuildKnowledgePages(options)
  const targets = pages.slice(4, 6)
  const custom = file(noteRoot + '/资料/概念/用户自建.md')
  await writeFile(custom, manual)
  for (const p of targets) {
    const text = await readFile(file(p), 'utf8')
    await writeFile(file(p), text.slice(0, text.indexOf(start)) + broken['auto-duplicate'])
  }
  for (const state of [emptyState, emptyState, options.state]) {
    const result = await rebuildKnowledgePages({ ...options, state })
    assert.deepEqual(result.pageIssues.map(item => item.relPath).sort(), [...targets].sort())
    for (const p of targets) assert.ok((await readFile(file(p), 'utf8')).endsWith(broken['auto-duplicate']))
    assert.equal(await readFile(custom, 'utf8'), manual)
    assert.equal((await readFile(file(pages[1]), 'utf8')).includes('公开资料1'), state !== emptyState)
  }
})

test('学科手册在两种布局同步清空和恢复，局部重建遵守范围，保留各自手写区', async () => {
  const { options, file } = await fixture()
  const { subjects } = options.state
  const originals = new Map()
  for (const layout of ['structured', 'flat']) {
    await rebuildKnowledgePages({ ...options, layout })
    const path = file(manualNoteRelPath({ noteRoot, subject: '地理', layout }))
    const text = (await readFile(path, 'utf8')) + manual + '[[' + layout + ']]  \r\n'
    await writeFile(path, text)
    originals.set(path, text)
  }
  const { videos } = subjects.地理
  options.state.removed = Object.fromEntries(videos.map(v => [v.notePath, { removedAt: 1 }]))
  subjects.天文 = { videos: [] }
  for (const manualSubjects of [[], ['天文']]) {
    await rebuildKnowledgePages({ ...options, manualSubjects })
    for (const [path, text] of originals) assert.deepEqual(await readFile(path), Buffer.from(text))
  }
  for (const manualSubjects of [['地理'], undefined]) {
    const result = await rebuildKnowledgePages({ ...options, manualSubjects })
    assert.equal(result.subjects, 0)
    assert.ok(!result.partial)
    for (const [path, text] of originals) {
      const empty = await readFile(path, 'utf8')
      assert.match(empty, /暂无视频/)
      assert.doesNotMatch(empty, /公开资料|地貌形态/)
      const outside = s => [s.slice(0, s.indexOf(start) + start.length), s.slice(s.indexOf(end))]
      assert.deepEqual(outside(empty), outside(text))
    }
  }
  options.state.removed = {}
  await rebuildKnowledgePages(options)
  for (const [path, text] of originals) assert.deepEqual(await readFile(path), Buffer.from(text))
  for (const layout of ['structured', 'flat']) {
    await assert.rejects(readFile(file(manualNoteRelPath({ noteRoot, subject: '天文', layout }))), { code: 'ENOENT' })
  }
})

test('学科手册只剩失败记录时更新已有手册，不在另一个布局新建', async () => {
  const { options, pages, file } = await fixture()
  await rebuildKnowledgePages(options)
  for (const video of options.state.subjects.地理.videos) video.status = 'failed'
  await rebuildKnowledgePages({ ...options, layout: 'flat' })
  const text = await readFile(file(pages.at(-1)), 'utf8')
  assert.match(text, /暂无视频/)
  assert.doesNotMatch(text, /公开资料/)
  await assert.rejects(readFile(file(manualNoteRelPath({ noteRoot, subject: '地理', layout: 'flat' }))), { code: 'ENOENT' })
})

test('重建预演只统计可见学科和笔记，保留空学科、移出和失败记录', async () => {
  const { options, file } = await fixture()
  const { state, stateDir, vaultPath } = options
  state.subjects.天文 = { videos: [] }
  state.subjects.历史 = { videos: [{ title: '失败记录', status: 'failed' }] }
  state.subjects.摄影 = { videos: [{ title: '移出记录', notePath: '摄影.md' }] }
  state.removed = { '摄影.md': { removedAt: 1 } }
  const path = join(stateDir, 'state.json')
  await writeFile(path, JSON.stringify(state))
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../../scripts/maintain-vault.mjs', import.meta.url)), '--dry-run'], {
    encoding: 'utf8',
    env: { ...process.env, SEEN_VAULT: vaultPath, SEEN_STATE_DIR: stateDir, SEEN_NOTE_ROOT: noteRoot },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /预演：视频 3 篇，学科 1 个，概念页 1 个，主题页 1 个/)
  assert.deepEqual(await fs.readdir(file(noteRoot)), [])
  assert.equal(await readFile(path, 'utf8'), JSON.stringify(state))
  assert.deepEqual(await rebuildKnowledgePages(options), { videos: 3, subjects: 1, concepts: 1, topics: 1 })
})

test('学科手册清空前核对归属与自动区，不接管同名文件', async () => {
  const { options, file, pages } = await fixture()
  await rebuildKnowledgePages(options)
  const rel = pages.at(-1)
  const original = (await readFile(file(rel), 'utf8')) + manual
  options.state.subjects.地理.videos = []
  for (const source of [
    original.replace(/^type:.*$/m, ''),
    original.replace(/^subject:.*$/m, 'subject: 天文'),
    original.replace(/^title:.*$/m, 'title: 天文 学习手册'),
    original.replace(/^subject:.*$/m, '$&\nsubject: 天文'),
    original.replace(/^title:.*$/m, '"title": 私人资料\n$&'),
    original.replace(/^subject:.*$/m, '') + '\nsubject: 地理\n',
    original.replace(end, ''),
    original.replace(start, start + '\n' + start),
  ]) {
    await writeFile(file(rel), source)
    const result = await rebuildKnowledgePages(options)
    assert.deepEqual(await readFile(file(rel)), Buffer.from(source))
    assert.ok(result.partial && result.pageIssues.some(i => i.relPath === rel && i.subject === '地理'))
  }
})

test('学科手册未建或已移走时，空学科与旧布局不创建文件及目录', async () => {
  const { options, file } = await fixture()
  const subject = '地理'
  const videos = options.state.subjects[subject].videos
  for (const layout of ['flat', 'structured']) {
    const request = { ...options, subject, layout }
    assert.equal(await updateSubjectManual({ ...request, videos: [] }), undefined)
    assert.equal(await updateSubjectManual({ ...request, videos, existingOnly: true }), undefined)
    assert.deepEqual(await fs.readdir(file(noteRoot)), [])
  }
  const created = await updateSubjectManual({ ...options, subject, videos })
  await fs.rename(created.absPath, file(noteRoot + '/自己保留.md'))
  options.state.subjects[subject].videos = []
  const result = await rebuildKnowledgePages(options)
  assert.equal(result.subjects, 0)
  assert.ok(!result.partial)
  await assert.rejects(readFile(created.absPath), { code: 'ENOENT' })
  assert.match(await readFile(file(noteRoot + '/自己保留.md'), 'utf8'), /公开资料/)
})

test('学科手册旧布局遇符号链接时原件不动，当前布局仍能更新', async () => {
  const { options, file, pages } = await fixture()
  await rebuildKnowledgePages(options)
  const original = await readFile(file(pages.at(-1)))
  await writeFile(file(noteRoot + '/私人资料.md'), original)
  const alias = manualNoteRelPath({ noteRoot, subject: '地理', layout: 'flat' })
  await mkdir(file(noteRoot + '/地理'))
  await fs.symlink('../私人资料.md', file(alias))
  options.state.subjects.地理.videos = []
  const result = await rebuildKnowledgePages(options)
  assert.deepEqual(result.pageIssues.map(i => [i.relPath, i.code]), [[alias, 'auto-manual-path']])
  assert.ok((await fs.lstat(file(alias))).isSymbolicLink())
  assert.deepEqual(await readFile(file(alias)), original)
  assert.match(await readFile(file(pages.at(-1)), 'utf8'), /暂无视频/)
})

test('学科手册清空提交前被外部移走，保留原文件且不补建', async t => {
  const { options, file, pages } = await fixture()
  await rebuildKnowledgePages(options)
  const target = file(pages.at(-1))
  const moved = file(noteRoot + '/已移动.md')
  const original = (await readFile(target, 'utf8')) + manual
  await writeFile(target, original)
  options.state.subjects.地理.videos = []
  const write = fs.writeFile
  const hook = t.mock.method(fs, 'writeFile', async (path, ...args) => {
    await write(path, ...args)
    if (String(path).includes('地理.md.tmp.')) await fs.rename(target, moved)
  })
  syncBuiltinESMExports()
  try {
    const result = await rebuildKnowledgePages(options)
    assert.deepEqual(result.pageIssues.map(i => [i.relPath, i.code]), [[pages.at(-1), 'auto-conflict']])
    assert.deepEqual(await readFile(moved), Buffer.from(original))
    assert.deepEqual(await fs.readdir(file(noteRoot + '/资料/手册')), [])
  } finally {
    hook.mock.restore()
    syncBuiltinESMExports()
  }
})

test('学科手册不能占用登记原文路径或归一后同名的其他学科路径', async () => {
  const { options, file } = await fixture('flat')
  const subject = 'Café'
  const rel = manualNoteRelPath({ noteRoot, subject, layout: 'flat' })
  const videos = options.state.subjects.地理.videos
  options.state.subjects = { [subject]: { videos }, ['Cafe\u0301'.toUpperCase()]: { videos: [] } }
  for (const manualSubjects of [undefined, [subject]]) {
    const result = await rebuildKnowledgePages({ ...options, manualSubjects })
    assert.deepEqual(result.pageIssues.map(i => i.code), ['auto-manual-path'])
    await assert.rejects(readFile(file(rel)), { code: 'ENOENT' })
  }
  options.state.subjects = { [subject]: { videos: [{ title: '原文', notePath: rel }] } }
  const result = await rebuildKnowledgePages(options)
  assert.deepEqual(result.pageIssues.map(i => i.relPath), [rel])
  await assert.rejects(readFile(file(rel)), { code: 'ENOENT' })
})

test('学科手册路径清洗后重名时，局部重建空学科也保护未选中学科的手册', async () => {
  const { options, file, pages } = await fixture()
  await rebuildKnowledgePages(options)
  const rel = pages.at(-1)
  const original = await readFile(file(rel))
  options.state.subjects['地:理'] = { videos: [] }
  const result = await rebuildKnowledgePages({ ...options, manualSubjects: ['地:理'] })
  assert.deepEqual(await readFile(file(rel)), original)
  assert.ok(result.partial && result.pageIssues.some(i => i.relPath === rel))
})

test('问答初筛排除标题命中的坏页，实际模型消息、离线结果和引用不含手写内容', async () => {
  const { file, options, pages } = await fixture()
  const dir = noteRoot + '/资料/概念/'
  await mkdir(file(dir), { recursive: true })
  const question = '地貌形态'
  const requests = []
  const llm = { stream: async args => {
    requests.push(JSON.stringify(args.messages))
    return [{ type: 'text-delta', text: '已核对' }]
  } }
  const input = { ...options, question, history: [], llm }
  for (let n = 0; n < 45; n++) {
    await writeFile(file(dir + question + n + '.md'), '---\ntype: concept\n---\n' + broken['auto-duplicate'])
  }
  assert.equal((await retrieve(input)).length, 0)
  const none = await ask(input)
  assert.equal(none.sources.length, 0)
  assert.equal(none.pageIssues.length, 45)
  assert.ok(none.pageIssues.every(issue => issue.relPath.startsWith(dir) && issue.code === 'auto-duplicate'))
  assert.equal(requests.length, 0)
  assert.ok((await searchVault({ ...options, query: 'CANARY' })).length)
  await mkdir(file(noteRoot + '/资料/主题'))
  await writeFile(file(pages[5]), '---\ntype: topic\n---\n' + valid + manual)
  const result = await ask(input)
  assert.deepEqual(result.sources.map(r => r.notePath), [pages[5]])
  assert.equal(requests.length, 1)
  assert.match(requests[0], /公开资料/)
  assert.doesNotMatch(requests[0], /auto-duplicate|资料\/概念\//)
  const offline = await ask({ ...input, llm: null })
  assert.equal(offline.offline, true)
  assert.ok(!JSON.stringify({ requests, result, offline }).includes(secret))
})

test('自检覆盖七类已有页面，报告具体路径，不输出手写内容，不接管其他自建页', async () => {
  const { options, file, pages, root } = await fixture('flat')
  await rebuildKnowledgePages(options)
  await writeFile(file(noteRoot + '/资料/概念/自建.md'), manual)
  for (const [i, p] of pages.entries()) {
    const text = await readFile(file(p), 'utf8')
    await writeFile(file(p), text.slice(0, text.indexOf(start)) + Object.values(broken)[i])
  }
  const output = join(root, 'report.json')
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../../scripts/self-check.mjs', import.meta.url)), '--json', output], {
    encoding: 'utf8',
    env: { ...process.env, SEEN_VAULT: options.vaultPath, SEEN_STATE_DIR: options.stateDir, SEEN_NOTE_ROOT: noteRoot, SEEN_NOTE_LAYOUT: 'flat' },
  })
  assert.equal(result.status, 1)
  const json = await readFile(output, 'utf8')
  const findings = JSON.parse(json).indexes.findings.filter(x => x.code.startsWith('auto-'))
  assert.deepEqual(findings.map(x => x.note).sort(), [...pages].sort())
  assert.deepEqual(findings.map(x => x.code).sort(), Object.keys(broken).sort())
  assert.equal(findings.find(x => x.code === 'auto-missing').level, 'warn')
  assert.ok(!(json + result.stdout + result.stderr).includes(secret))
})
