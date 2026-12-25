import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { apply } from '../lib/index.js'
import { searchVault } from '../lib/vault-search.js'
import { renderVideoNote, renderVideoNoteV5 } from '../lib/render.js'
import { renderTranscriptNote } from '../lib/transcript-note.js'
import { feedback, grade } from '../lib/learning.js'
import { noteKey, readCards } from '../lib/note-versions.js'
import { buildBaseline, restoreBaseline } from '../lib/learning-archive.js'
import { previewStorage } from '../lib/storage-preview.js'

const noteRoot = '我的笔记'
const notePath = noteRoot + '/笔记/地理/经度.md'
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'seen-verify-'))
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  await mkdir(join(vaultPath, noteRoot, '笔记/地理'), { recursive: true })
  await mkdir(stateDir)
  const options = { vaultPath, noteRoot, stateDir, exposeController: true, autoStart: false, enableMnemon: false }
  const boot = async (opts = {}) => {
    const api = apply({
      effect(fn) { const dispose = fn(); if (dispose) t.after(dispose) },
      tools: { register: () => () => {} },
      llm: { listProviders: () => [] },
    }, { ...options, ...opts })
    await api.ready
    return api
  }
  return { ...options, root, boot }
}

test('新机没有登记时先保护已有库，自动轮询、重建和学习写入均不能启动', async t => {
  const f = await fixture(t)
  await writeFile(join(f.vaultPath, notePath), '我的旧笔记')
  const index = join(f.vaultPath, noteRoot, '视频索引.md')
  await writeFile(index, '原来的索引')
  const api = await f.boot({ autoStart: true })
  assert.equal((await api.getStatus()).readOnlyReason, 'storage-unregistered')
  assert.equal(api.isStarted(), false)
  assert.equal((await api.rebuildKnowledgePages()).ok, false)
  await assert.rejects(api.study.write('preferences', { mode: 'manual' }), /不可写/)
  assert.equal(await readFile(index, 'utf8'), '原来的索引')
  assert.equal((await readdir(f.stateDir)).includes('state.json'), false)
})

test('学习档案残缺时拒绝旧版写入，常规全文搜索不索引档案', async t => {
  const f = await fixture(t)
  const dir = join(f.vaultPath, noteRoot, '资料/学习记录/初始记录')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, '001.md'), '私有评分标记')
  await writeFile(join(f.vaultPath, notePath), '普通笔记')
  await writeFile(join(f.stateDir, 'state.json'), JSON.stringify({ subjects: { 地理: { videos: [{ notePath }] } } }))
  const api = await f.boot()
  assert.equal((await api.getStatus()).readOnlyReason, 'storage-archive')
  assert.deepEqual(await searchVault({ ...f, query: '私有评分标记' }), [])
  assert.equal((await searchVault({ ...f, query: '普通笔记' })).length, 1)
  assert.equal((await api.rebuildKnowledgePages()).ok, false)
})

test('空登记时命令行维护可预览，实际重建必须被阻止', async t => {
  const f = await fixture(t)
  const index = join(f.vaultPath, noteRoot, '视频索引.md')
  await writeFile(index, '保存好的索引')
  const script = fileURLToPath(new URL('../../scripts/maintain-vault.mjs', import.meta.url))
  const run = (...args) => spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, SEEN_NOTE_ROOT: noteRoot, SEEN_VAULT: f.vaultPath, SEEN_STATE_DIR: f.stateDir },
  })
  assert.equal(run('--dry-run').status, 0)
  const failure = run()
  assert.equal(failure.status, 1)
  assert.match(failure.stderr, /没有匹配/)
  assert.equal(await readFile(index, 'utf8'), '保存好的索引')
})

function sample() {
  const date = Date.parse('2025-12-31T11:00:00+08:00')
  const later = date + 86400000 * 2
  const row = {
    subject: '地理', notePath, title: '经度', source: 'youtube', videoId: 'Journey0000',
    url: 'https://www.youtube.com/watch?v=Journey0000', createdAt: date - 86400000, quality: 5,
    transcriptPath: noteRoot + '/资料/字幕/经度.md', contentQuality: 'full', summary: '从地方时推算经度。',
    review: { due: '2026-01-07', interval: 7, ease: 2.5, reps: 2, lastAt: date },
    token: '不应导出', contentTypeLocked: true,
  }
  const copy = { ...row, notePath: notePath.replace('经度.md', '经度二.md'), transcriptPath: '', quality: 1 }
  const text = renderVideoNoteV5({ ...row, noteRoot, reviewCards: [
    { question: '一小时是多少度？', answer: '十五度' }, { question: '使用什么工具？', answer: '航海钟' },
  ] }).replace('<!-- MANUAL:START -->', '<!-- MANUAL:START -->\n私密手写内容')
  const documents = new Map([[notePath, text], [copy.notePath, renderVideoNoteV5({ ...copy, noteRoot, contentQuality: 'metadata-only' })],
    [row.transcriptPath, renderTranscriptNote({ ...row, transcript: '字幕原文' })], [noteRoot + '/资料/回顾/一月.md', '当时的想法']])
  const learning = {}
  const [one, two] = readCards(text, row).map(card => ({ ...card, notePath }))
  grade(one, learning, { rating: 'again', revision: 0 }, date)
  grade(one, learning, { rating: 'easy', revision: 1 }, later)
  grade(one, learning, { rating: 'pin', revision: 2 }, later)
  grade(two, learning, { rating: 'skip', revision: 0 }, date)
  grade(two, learning, { rating: 'pause', revision: 1 }, later)
  feedback([row], learning, { notePath, action: 'open' }, later)
  feedback([row], learning, { notePath, action: 'star' }, later)
  const state = {
    subjects: { 地理: { videos: [row, copy] } }, learning, removed: { [copy.notePath]: { ...copy, removedAt: later } },
    subjectAliases: { 地学: '地理' }, subjectMerge: { from: '地学', to: '地理', at: date, oldAlias: '', ids: [noteKey(row)] },
    seen: { secret: { title: '浏览流水' }, 'youtube:Journey8000': { ignored: true, reason: 'user-ignored', at: date, title: '不应导出' } },
    lastForeground: '/Users/PRIVATE', pendingCandidates: {}, version: 2,
  }
  return { documents, state, row, copy }
}

test('隔离恢复仅用原文与初始卷，保留同源两篇、跨年评分和整理决定，不带私密内容', () => {
  const { documents, state, copy } = sample()
  const parts = buildBaseline({ documents, state, noteRoot })
  const encoded = [...parts.values()].join('')
  assert.doesNotMatch(encoded, /不应导出|浏览流水|PRIVATE|私密手写|十五度|字幕原文|当时的想法/)
  const restored = restoreBaseline({ documents, parts, noteRoot })
  assert.deepEqual(restored, restoreBaseline({ documents, parts, noteRoot }))
  assert.equal(new Set(Object.values(restored.noteIds)).size, 2)
  assert.equal(Object.keys(restored.cardIds).length, 2)
  assert.deepEqual(restored.state.learning, state.learning)
  assert.deepEqual(restored.state.subjectAliases, state.subjectAliases)
  assert.deepEqual(restored.state.subjectMerge, state.subjectMerge)
  assert.equal(restored.state.removed[copy.notePath].removedAt, state.removed[copy.notePath].removedAt)
  assert.equal(restored.state.seen['youtube:Journey8000'].ignored, true)
  assert.equal(restored.state.subjects.地理.videos[0].summary, '从地方时推算经度。')
  assert.deepEqual(restored.state.subjects.地理.videos[0].review, state.subjects.地理.videos[0].review)
})

async function installFiles(f, files) {
  for (const [path, text] of files) {
    const target = join(f.vaultPath, path)
    await mkdir(join(target, '..'), { recursive: true })
    await writeFile(target, text)
  }
}

test('只读预览逐项对账，报告不带私密值，空主目录仅凭库副本可以重复恢复', async t => {
  const { state, documents } = sample()
  const source = await fixture(t)
  await installFiles(source, documents)
  const raw = JSON.stringify(state)
  await writeFile(join(source.stateDir, 'state.json'), raw)
  const report = await previewStorage(source)
  assert.deepEqual(report.issues, [])
  assert.equal(report.mode, 'legacy')
  assert.equal(report.rehearsal.ok, true)
  assert.ok(report.rehearsal.bytes > 0)
  assert.equal(report.counts.notes, 2)
  assert.equal(report.counts.removed, 1)
  assert.equal(report.counts.cards, 2)
  assert.equal(report.counts.sessions, 2)
  assert.equal(report.counts.revisits, 1)
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|不应导出|经度|私密手写|Journey|\.md|浏览流水/)
  assert.deepEqual(await readdir(source.stateDir), ['state.json'])
  assert.equal(await readFile(join(source.stateDir, 'state.json'), 'utf8'), raw)
  assert.deepEqual((await readdir(join(source.vaultPath, noteRoot, '资料'))).sort(), ['回顾', '字幕'])
  const destination = await fixture(t)
  await installFiles(destination, documents)
  await installFiles(destination, buildBaseline({ state, documents, noteRoot }))
  const restored = await previewStorage(destination)
  assert.equal(restored.mode, 'archive')
  assert.deepEqual(restored.issues, [])
  assert.equal(restored.rehearsal.ok, true)
  assert.deepEqual(restored.counts, report.counts)
  assert.deepEqual(await previewStorage(destination), restored)
  assert.deepEqual(await readdir(destination.stateDir), [])
})

test('清单缺卷、内容变动、错归属或未知格式均无法通过校验', () => {
  const { documents, state } = sample()
  const parts = buildBaseline({ documents, state, noteRoot })
  const [volume, manifest] = parts.keys()
  const restore = (changes) => restoreBaseline({ documents, parts, noteRoot, ...changes })
  assert.throws(() => restore({ parts: new Map([[manifest, parts.get(manifest)]]) }))
  assert.throws(() => restore({ parts: new Map(parts).set(volume, parts.get(volume) + 'changed') }))
  assert.throws(() => restore({ parts: new Map(parts).set(manifest, parts.get(manifest).replace('"version":1', '"version":9')) }))
  assert.throws(() => restore({ parts: new Map(parts).set(volume + '.md', parts.get(volume)) }))
  assert.throws(() => restore({ documents: new Map(documents).set(notePath, documents.get(notePath) + '手写修改') }))
  assert.throws(() => restore({ documents: new Map([...documents].slice(1)) }))
  state.learning.sessions[0].notePath = '别的笔记'
  assert.throws(() => buildBaseline({ documents, state, noteRoot }))
})

test('体检报告分别统计改题、缺文、字幕串联与待完成的本机操作', async t => {
  const f = await fixture(t)
  const { state, documents, row, copy } = sample()
  documents.set(notePath, documents.get(notePath).replace('十五度', '十五度左右'))
  documents.set(row.transcriptPath, renderTranscriptNote({ ...copy, transcript: '错误归属' }))
  await installFiles(f, [...documents].filter(([path]) => path !== copy.notePath))
  state.pendingEdit = { notePath }
  await writeFile(join(f.stateDir, 'state.json'), JSON.stringify(state))
  const result = await previewStorage(f)
  assert.equal(result.rehearsal.ok, false)
  assert.deepEqual(result.issues.map(i => i.code).sort(), ['missing', 'orphan', 'pending', 'transcript'])
  assert.equal(result.issues.find(i => i.code === 'orphan').count, 3)
})

test('未来版登记不能降级成 v2，启动与只读检查均停止', async t => {
  const f = await fixture(t)
  const raw = JSON.stringify({ version: 99, subjects: {} })
  await writeFile(join(f.stateDir, 'state.json'), raw)
  const api = await f.boot({ autoStart: true })
  assert.equal((await api.getStatus()).readOnlyReason, 'state-unreadable')
  assert.equal((await previewStorage(f)).issues[0]?.code, 'state')
  assert.equal(await readFile(join(f.stateDir, 'state.json'), 'utf8'), raw)
})

test('区分原有替换字符和无效的 UTF-8 字节，校验保留 BOM', async t => {
  const f = await fixture(t)
  const { state, documents } = sample()
  const path = noteRoot + '/资料/回顾/一月.md'
  documents.set(path, '\uFEFF原文有\uFFFD')
  await installFiles(f, documents)
  await installFiles(f, buildBaseline({ state, documents, noteRoot }))
  assert.equal((await previewStorage(f)).rehearsal.ok, true)
  await writeFile(join(f.vaultPath, path), Buffer.of(0xc0, 0xab))
  assert.equal((await previewStorage(f)).issues[0].code, 'inaccessible')
})

test('发现字幕有登记外副本、名称不符或缺登记时不能误报完整', async t => {
  const f = await fixture(t)
  const { state, documents, row } = sample()
  documents.set(noteRoot + '/资料/字幕/另一份.md', documents.get(row.transcriptPath))
  await installFiles(f, documents)
  await writeFile(join(f.stateDir, 'state.json'), JSON.stringify(state))
  const result = await previewStorage(f)
  assert.equal(result.rehearsal.ok, false)
  assert.ok(result.issues.some(item => item.code === 'transcript'))
})

test('相同路径换成另一视频或未来格式时，启动先停写，不提前更新本机备份', async t => {
  for (const replacement of [text => text.replaceAll('Journey0000', 'Journey1111'), text => text.replace(/"format":\s*5/, '"format":35')]) {
    const { state, documents } = sample()
    const f = await fixture(t)
    documents.set(notePath, replacement(documents.get(notePath)))
    await installFiles(f, documents)
    const raw = JSON.stringify(state)
    await writeFile(join(f.stateDir, 'state.json'), raw)
    const api = await f.boot({ autoStart: true })
    assert.equal((await api.getStatus()).readOnlyReason, 'storage-conflict')
    assert.equal(api.isStarted(), false)
    assert.equal(await readFile(join(f.stateDir, 'state.json'), 'utf8'), raw)
    assert.equal((await readdir(f.stateDir)).some(file => file.includes('backup')), false)
  }
})

test('只读预演拒绝执行参数，已有档案也不能用旧版命令直接覆盖本机登记', async t => {
  const f = await fixture(t)
  const { documents, state } = sample()
  await installFiles(f, documents)
  await installFiles(f, buildBaseline({ state, documents, noteRoot }))
  const raw = JSON.stringify({ version: 2, subjects: {} })
  await writeFile(join(f.stateDir, 'state.json'), raw)
  await writeFile(join(f.stateDir, 'state.json.backup.latest'), JSON.stringify(state))
  const run = (name, ...args) => spawnSync(process.execPath, [
    fileURLToPath(new URL('../../scripts/' + name + '.mjs', import.meta.url)), ...args,
  ], { encoding: 'utf8', env: {
    HOME: f.root, SEEN_VAULT: f.vaultPath, SEEN_STATE_DIR: f.stateDir, SEEN_NOTE_ROOT: noteRoot,
  } })
  const preview = run('storage-preview')
  assert.equal(preview.status, 0, preview.stdout)
  assert.equal(JSON.parse(preview.stdout).counts.sessions, 2)
  assert.equal(run('storage-preview', '--apply').status, 2)
  assert.equal(run('restore-state').status, 0)
  const result = run('restore-state', '--apply')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /学习档案/)
  assert.equal(await readFile(join(f.stateDir, 'state.json'), 'utf8'), raw)
})

test('分卷初始记录在新主目录断网复原，旧版可读的回退预演保留评分顺序和排期', async t => {
  const { documents, state } = sample()
  // 通过真正的评分动作跨过分卷边界，保证尝试次数与历史一致。
  const card = { ...readCards(documents.get(notePath), state.subjects.地理.videos[0])[0], notePath }
  for (let i = 0; i < 1800; i++) {
    grade(card, state.learning, { rating: 'easy', revision: 3 + i }, Date.UTC(2026, 0, 4) + i * 1000)
  }
  const parts = buildBaseline({ documents, state, noteRoot })
  assert.ok(parts.size >= 3)
  assert.ok([...parts.values()].every(text => Buffer.byteLength(text) <= 256 * 1024))
  const target = await fixture(t)
  await installFiles(target, documents)
  await installFiles(target, parts)
  const script = fileURLToPath(new URL('../../scripts/storage-preview.mjs', import.meta.url))
  const run = () => spawnSync(process.execPath, ['--input-type=module', '-e', [
    "import { pathToFileURL } from 'node:url'",
    "import net from 'node:net'",
    "const block = () => { throw Error('禁止联网') }",
    "net.Socket.prototype.connect = block",
    "globalThis.fetch = block",
    "await import(pathToFileURL(process.argv[1]))",
  ].join('\n'), script], {
    encoding: 'utf8', cwd: target.root, env: { HOME: target.root, SEEN_VAULT: target.vaultPath, SEEN_NOTE_ROOT: noteRoot },
  })
  const a = run()
  assert.equal(a.status, 0, a.stderr + a.stdout)
  const report = JSON.parse(a.stdout)
  assert.equal(report.rehearsal.comparedLocal, false)
  assert.equal(report.rehearsal.v2Compatible, true)
  assert.equal(report.counts.sessions, 1802)
  assert.deepEqual(JSON.parse(run().stdout), report)
  assert.deepEqual((await readdir(target.root)).sort(), ['state', 'vault'])
  assert.deepEqual(restoreBaseline({ documents, parts, noteRoot }).state.learning, state.learning)
})

test('本机状态损坏时仍能独立核对完整档案，并指出本机无法对账', async t => {
  const f = await fixture(t)
  const { documents, state } = sample()
  await installFiles(f, documents)
  await installFiles(f, buildBaseline({ state, documents, noteRoot }))
  await writeFile(join(f.stateDir, 'state.json'), '{')
  const report = await previewStorage(f)
  assert.equal(report.mode, 'archive')
  assert.equal(report.counts.sessions, 2)
  assert.equal(report.rehearsal.comparedLocal, false)
  assert.equal(report.rehearsal.v2Compatible, true)
  assert.equal(report.rehearsal.ok, false)
  assert.equal(report.issues[0].code, 'state')
})

test('多分 P 核对优先用原文明确标注的分集，不能只靠旧登记补值', async t => {
  const f = await fixture(t)
  const row = { subject: '地理', notePath, title: '经度', source: 'bilibili', page: 1, bvid: 'BV1test12345',
    url: 'https://www.bilibili.com/video/BV1test12345?p=1', createdAt: 1 }
  const state = { subjects: { 地理: { videos: [row] } } }
  const other = renderVideoNoteV5({ ...row, page: 2, url: row.url.replace('p=1', 'p=2') })
  await installFiles(f, new Map([[notePath, other]]))
  await writeFile(join(f.stateDir, 'state.json'), JSON.stringify(state))
  assert.equal((await previewStorage(f)).issues[0]?.code, 'identity')
  assert.equal((await f.boot()).isReadOnly(), true)
})

test('不相关的未完成任务不能让空登记绕过启动保护', async t => {
  const f = await fixture(t)
  const { documents } = sample()
  await installFiles(f, documents)
  const raw = JSON.stringify({ subjects: {}, pendingVideos: { queued: { source: 'youtube', videoId: 'Unrelated01' } } })
  await writeFile(join(f.stateDir, 'state.json'), raw)
  const api = await f.boot()
  assert.equal(api.isReadOnly(), true)
  assert.equal(await readFile(join(f.stateDir, 'state.json'), 'utf8'), raw)
  assert.deepEqual((await readdir(f.stateDir)).filter(name => name.startsWith('state.json')), ['state.json'])
})

test('阻止符号链接和不可访问的目录，权限恢复后仍核对原有笔记', async t => {
  const f = await fixture(t)
  const { documents } = sample()
  await installFiles(f, documents)
  await symlink(f.stateDir, join(f.vaultPath, noteRoot, '外部目录'))
  const api = await f.boot({ vaultAccess: { ok: false, code: 'denied' }, autoStart: true })
  assert.equal((await api.getStatus()).readOnlyReason, 'storage-unavailable')
  await api.reprobeVault()
  assert.equal((await api.getStatus()).readOnlyReason, 'storage-symlink')
  assert.equal(api.isStarted(), false)
  assert.equal((await readdir(f.stateDir)).includes('state.json'), false)
})

test('缺少本机状态时区分可读取的备份与能匹配本库原文的备份，不自动套用', async t => {
  const f = await fixture(t)
  const { state, documents } = sample()
  await installFiles(f, documents)
  await writeFile(join(f.stateDir, 'state.json.backup.latest'), JSON.stringify(state))
  const other = structuredClone(state)
  other.subjects.地理.videos[0].videoId = 'Different01'
  await writeFile(join(f.stateDir, 'state.json.backup.previous'), JSON.stringify(other))
  const report = await previewStorage(f)
  assert.equal(report.counts.backups, 2)
  assert.equal(report.counts.matchingBackups, 1)
  assert.equal(report.mode, 'content-only')
  assert.equal(report.rehearsal.ok, false)
  assert.equal((await readdir(f.stateDir)).includes('state.json'), false)
})

test('档案中有未知清单字段或无效排期时拒绝恢复', () => {
  const { state, documents } = sample()
  const parts = buildBaseline({ state, documents, noteRoot })
  const manifest = noteRoot + '/资料/学习记录/清单.md'
  const unknown = parts.get(manifest).replace('"lastSeq":0', '"lastSeq":0,"extra":true')
  assert.throws(() => restoreBaseline({ documents, parts: new Map(parts).set(manifest, unknown), noteRoot }))
  const first = Object.values(state.learning.cards)[0]
  first.due = '2099-02-31'
  assert.throws(() => buildBaseline({ state, documents, noteRoot }))
})

test('新机只有原文和字幕时提示找回登记，不把字幕误报为损坏', async t => {
  const f = await fixture(t)
  await installFiles(f, sample().documents)
  const report = await previewStorage(f)
  assert.equal(report.mode, 'content-only')
  assert.equal(report.counts.transcripts, 1)
  assert.deepEqual(report.issues.map(issue => issue.code), ['unregistered'])
})

test('旧版模板和扁平目录保留摘要、原收录时间以及整篇排期', async t => {
  const f = await fixture(t)
  const { row } = sample()
  const legacy = { ...row, notePath: noteRoot + '/地理/经度.md', transcriptPath: '' }
  const documents = new Map([[legacy.notePath, renderVideoNote({ ...legacy, noteRoot })]])
  const state = { subjects: { 地理: { videos: [legacy] } } }
  const parts = buildBaseline({ documents, state, noteRoot })
  await installFiles(f, documents)
  await installFiles(f, parts)
  const report = await previewStorage(f)
  assert.equal(report.rehearsal.ok, true)
  assert.equal(report.counts.notes, 1)
  const recovered = restoreBaseline({ documents, parts, noteRoot }).state.subjects.地理.videos[0]
  assert.equal(recovered.createdAt, row.createdAt)
  assert.equal(recovered.summary, row.summary)
  assert.deepEqual(recovered.review, row.review)
})

test('只恢复了部分登记时不能提前重建索引或提交不完整状态', async t => {
  const f = await fixture(t)
  const { documents, row, copy } = sample()
  documents.set(copy.notePath, documents.get(copy.notePath).replaceAll('Journey0000', 'Journey1111'))
  const index = noteRoot + '/视频索引.md'
  documents.set(index, '旧索引含个人补充')
  await installFiles(f, documents)
  const raw = JSON.stringify({ subjects: {}, pendingVideos: { queued: row } })
  await writeFile(join(f.stateDir, 'state.json'), raw)
  const api = await f.boot({ autoStart: true })
  assert.equal(api.isReadOnly(), true)
  assert.equal(api.isStarted(), false)
  assert.equal(await readFile(join(f.vaultPath, index), 'utf8'), documents.get(index))
  assert.equal(await readFile(join(f.stateDir, 'state.json'), 'utf8'), raw)
  assert.deepEqual((await readdir(f.stateDir)).filter(name => name.startsWith('state.json')), ['state.json'])
})

test('显式启用后写入学习档案，空设备能读回，换机接管后旧设备停写', async t => {
  const { cp } = await import('node:fs/promises')
  const a = await fixture(t)
  const { documents, state, row } = sample()
  await installFiles(a, documents)
  await writeFile(join(a.stateDir, 'state.json'), JSON.stringify(state))
  const api = await a.boot()
  const offer = await api.storage.prepare('enable')
  assert.equal(offer.notes, 2)
  await assert.rejects(api.storage.confirm('wrong'), /预览/)
  await api.storage.confirm(offer.token)
  assert.equal(api.storage.status().mode, 'writer')
  const card = readCards(documents.get(notePath), row)[0]
  const args = { notePath, cardId: card.cardId, revision: 3, rating: 'hard', operationId: 'device-a-rating-01' }
  await api.study.write('grade', args)
  await api.study.write('grade', args)
  await api.study.write('feedback', { notePath, action: 'unstar' })
  const report = await previewStorage(a)
  assert.deepEqual(report.issues, [])
  assert.equal(report.counts.sessions, 3)
  assert.equal(await readFile(join(a.vaultPath, notePath), 'utf8'), documents.get(notePath))
  const b = await fixture(t)
  await cp(a.vaultPath, b.vaultPath, { recursive: true })
  const reader = await b.boot({ autoStart: true })
  assert.equal(reader.isReadOnly(), true)
  assert.equal(reader.isStarted(), false)
  assert.equal(reader.getHistory().length, 1)
  const takeover = await reader.storage.prepare('takeover')
  await reader.storage.confirm(takeover.token)
  await reader.study.write('grade', { ...args, revision: 4, rating: 'easy', operationId: 'device-b-rating-01' })
  const later = await previewStorage(b)
  assert.deepEqual(later.issues, [])
  assert.equal(later.counts.sessions, 4)
  await cp(b.vaultPath, a.vaultPath, { recursive: true })
  await assert.rejects(api.study.write('feedback', { notePath, action: 'star' }), /清单|设备|写入/)
  assert.equal(api.isReadOnly(), true)
})

async function prepareFixture(t) {
  const f = await fixture(t)
  const { documents, state, row } = sample()
  await installFiles(f, documents)
  await writeFile(join(f.stateDir, 'state.json'), JSON.stringify(state))
  const api = await f.boot()
  const offer = await api.storage.prepare('enable')
  return { f, api, offer, documents, row, state }
}

test('仅手动时可以核对、启用和交接，恢复自动收录后旧确认不能放行', async t => {
  const { api, f } = await prepareFixture(t)
  const mode = m => api.study.write('preferences', { mode: m, authors: ['作者'] })
  api.setPollInterval(600000)
  api.start()
  for (const m of ['smart', 'authors']) {
    await mode(m)
    assert.equal((await api.storage.missingNotes()).reason, 'busy')
    await assert.rejects(api.storage.prepare('enable'), { code: 'storage-busy' })
  }
  await mode('manual')
  assert.equal((await api.storage.missingNotes()).reason, 'none')
  assert.equal((await api.storage.confirm((await api.storage.prepare('enable')).token)).mode, 'writer')
  const status = await api.getStatus({ compact: true })
  assert.equal(status.polling, true)
  assert.equal(status.today.capture, false)
  const stale = await api.storage.prepare('handoff')
  await mode('smart')
  await assert.rejects(api.storage.confirm(stale.token), { code: 'storage-busy' })
  assert.equal(api.storage.status().mode, 'writer')
  await mode('manual')
  const release = await api.storage.prepare('handoff')
  assert.equal((await api.storage.confirm(release.token)).mode, 'reader')
  assert.equal(api.isStarted(), false)
  assert.equal(api.isReadOnly(), true)
  assert.equal((await previewStorage(f)).rehearsal.ok, true)
  const takeover = await api.storage.prepare('takeover')
  assert.equal((await api.storage.confirm(takeover.token)).mode, 'writer')
})

test('仅手动启动和调整轮询间隔不采样，显式暂停后切回智能仍暂停', async t => {
  const f = await fixture(t)
  const { documents, state } = sample()
  await installFiles(f, documents)
  await writeFile(join(f.stateDir, 'state.json'), JSON.stringify({ ...state, preferences: { mode: 'manual' } }))
  const api = await f.boot({ autoStart: true, pollIntervalMs: 600000 })
  api.setPollInterval(500000)
  assert.equal(api.isStarted(), true)
  assert.ok((await api.storage.prepare('enable')).token)
  await assert.rejects(api.study.write('preferences', { mode: 'authors' }), /指定作者/)
  assert.equal((await api.storage.missingNotes()).reason, 'none')
  api.stop()
  await api.study.write('preferences', { mode: 'smart' })
  assert.equal(api.isStarted(), false)
  assert.ok((await api.storage.prepare('enable')).token)
})

test('预览过期不能写档案，独立备份可逐项校验，迁移保留所有原文', async t => {
  const { f, api, offer, documents } = await prepareFixture(t)
  const { digest } = await import('../lib/note-versions.js')
  const path = join(f.vaultPath, notePath)
  const edited = documents.get(notePath).replace('私密手写内容', '新增的想法')
  await writeFile(path, edited)
  documents.set(notePath, edited)
  await assert.rejects(api.storage.confirm(offer.token), /已变化/)
  assert.ok(!(await readdir(join(f.vaultPath, noteRoot, '资料'))).includes('学习记录'))
  const confirmed = await api.storage.confirm((await api.storage.prepare('enable')).token)
  await assert.rejects(api.storage.confirm(offer.token), /预览/)
  const hashes = JSON.parse(await readFile(join(confirmed.backup, 'manifest.json'), 'utf8'))
  for (const [i, [, hash]] of hashes.entries())
    assert.equal(digest(await readFile(join(confirmed.backup, String(i+1) + '.txt'))), hash)
  for (const [file, text] of documents) assert.equal(await readFile(join(f.vaultPath, file), 'utf8'), text)
})

test('回顾直接读外部修改的手写区，保留跨行与未标日期的条目，档案不保存私密正文', async t => {
  const { f, api, offer, documents } = await prepareFixture(t)
  await api.storage.confirm(offer.token)
  const manual = '待查问题\n- 2026-02-26 课外阅读\n  第二行\n- 2026-02-30 错误日期\n- 2026-03-01　下月'
  await writeFile(join(f.vaultPath, notePath), documents.get(notePath).replace('私密手写内容', manual))
  const recap = await api.study.read('recaps', { period: 'month', date: '2026-02-15' })
  assert.deepEqual(recap.thoughts.map(r => r.text), ['课外阅读 第二行'])
  assert.deepEqual(recap.undated.map(r => r.text), ['待查问题', '2026-02-30 错误日期'])
  await api.study.write('reflection', { notePath, text: '这是另一个手写想法' })
  const { readFiles } = await import('../lib/storage-preview.js')
  const { inventory } = await import('../lib/storage-guard.js')
  const { parts } = await readFiles(await inventory(f), f.vaultPath)
  assert.doesNotMatch([...parts.values()].join(''), /这是另一个手写想法|课外阅读|私密手写内容|不应导出|PRIVATE|浏览流水/)
  assert.equal((await previewStorage(f)).rehearsal.ok, true)
})

test('并发评分只记一次，操作编号不能复用，交接后停止写入', async t => {
  const { f, api, offer, row, documents } = await prepareFixture(t)
  await api.storage.confirm(offer.token)
  const { cardId } = readCards(documents.get(notePath), row)[0]
  const args = { notePath, cardId, revision: 3, rating: 'easy', operationId: 'same-op' }
  const results = await Promise.all(Array.from({ length: 4 }, () => api.study.write('grade', args)))
  for (const item of results) assert.deepEqual(item, results[0])
  await assert.rejects(api.study.write('grade', { ...args, rating: 'hard' }), /编号/)
  const report = await previewStorage(f)
  assert.equal(report.counts.sessions, 3)
  const release = await api.storage.prepare('handoff')
  assert.equal(release.lastSeq, 1)
  await api.storage.confirm(release.token)
  assert.equal(api.isReadOnly(), true)
  await assert.rejects(api.study.write('grade', args), /不可写/)
  assert.equal((await previewStorage(f)).rehearsal.ok, true)
})

test('中断后只补交未确认的清单，重复启动仍只有一条新记录', async t => {
  const { cp } = await import('node:fs/promises')
  const { storageIO } = await import('../lib/storage-io.js')
  const { append, operation, readJournal } = await import('../lib/learning-journal.js')
  const { f, api, offer, row, documents } = await prepareFixture(t)
  await api.storage.confirm(offer.token)
  const b = await fixture(t)
  await cp(f.vaultPath, b.vaultPath, { recursive: true })
  for (const name of ['state.json', 'storage-device.json'])
    await cp(join(f.stateDir, name), join(b.stateDir, name))
  const io = storageIO(b)
  const data = await io.scan()
  const journal = readJournal(data)
  const card = readCards(documents.get(notePath), row)[0]
  const args = { notePath, cardId: card.cardId, revision: 3, rating: 'easy', operationId: 'retry' }
  grade({ ...card, notePath }, journal.state.learning, args)
  const next = append(journal, journal.state, data.documents, 'grade', operation('grade', args))
  await io.commit(data, next)
  await writeFile(join(b.vaultPath, io.path), data.parts.get(io.path))
  await cp(join(f.stateDir, 'storage-device.json'), join(b.stateDir, 'storage-device.json'))
  const resumed = await b.boot()
  assert.equal(resumed.storage.status().mode, 'writer')
  await resumed.study.write('grade', args)
  assert.equal((await previewStorage(b)).counts.sessions, 3)
  assert.equal(await io.pending(), null)
})

test('已更换的问题不继承旧成绩，移出和恢复写入学习档案', async t => {
  const { f, api, offer, documents } = await prepareFixture(t)
  await api.storage.confirm(offer.token)
  await writeFile(join(f.vaultPath, notePath), documents.get(notePath).replace('一小时是多少度？', '经度的范围？'))
  await api.study.write('remove', { notePath })
  const removed = await previewStorage(f)
  assert.deepEqual(removed.issues, [])
  assert.equal(removed.counts.removed, 2)
  await api.study.write('restore', { notePath })
  const restored = await previewStorage(f)
  assert.deepEqual(restored.issues, [])
  assert.equal(restored.counts.sessions, 2)
  assert.equal(restored.counts.removed, 1)
})

test('同步冲突副本与被替换的初始卷都能在下一次评分前拦住，原进度不动', async t => {
  for (const target of ['初始记录/001.md', '清单 (同步冲突).md']) {
    const { f, api, offer, documents, row } = await prepareFixture(t)
    await api.storage.confirm(offer.token)
    const archive = join(f.vaultPath, noteRoot, '资料/学习记录')
    const before = await readFile(join(f.stateDir, 'state.json'), 'utf8')
    const manifest = await readFile(join(archive, '清单.md'), 'utf8')
    await writeFile(join(archive, target), '意外改写')
    const [{ cardId }] = readCards(documents.get(notePath), row)
    await assert.rejects(api.study.write('grade', { notePath, cardId, revision: 3, rating: 'easy' }), /清单/)
    assert.equal(api.isReadOnly(), true)
    assert.equal(await readFile(join(f.stateDir, 'state.json'), 'utf8'), before)
    assert.equal(await readFile(join(archive, '清单.md'), 'utf8'), manifest)
    assert.equal((await previewStorage(f)).rehearsal.ok, false)
  }
})

test('中断的整理只能在原设备恢复，恢复后的旧版整篇排期仍能用空设备读取', async t => {
  const { cp } = await import('node:fs/promises')
  const { storageIO } = await import('../lib/storage-io.js')
  const { operation, readJournal } = await import('../lib/learning-journal.js')
  const { f, api, offer } = await prepareFixture(t)
  await api.storage.confirm(offer.token)
  const b = await fixture(t)
  await cp(f.vaultPath, b.vaultPath, { recursive: true })
  for (const name of ['state.json', 'storage-device.json'])
    await cp(join(f.stateDir, name), join(b.stateDir, name))
  const io = storageIO(b)
  io.beginEdit(readJournal(await io.scan()), 'edit', operation('edit'))
  const path = join(b.stateDir, 'state.json')
  const state = JSON.parse(await readFile(path, 'utf8'))
  state.subjectAliases = { 航海学: '地理' }
  await writeFile(path, JSON.stringify(state))
  const resumed = await b.boot()
  assert.equal(resumed.storage.status().mode, 'writer')
  assert.equal(resumed.storage.status().lastSeq, 1)
  assert.equal(await io.edit(), null)
  assert.equal((await resumed.recordReview({ notePath, rating: 'easy' })).ok, true)
  const c = await fixture(t)
  await cp(b.vaultPath, c.vaultPath, { recursive: true })
  const reader = await c.boot()
  assert.equal(reader.storage.status().mode, 'reader')
  assert.equal((await reader.study.read('issues')).aliases.航海学, '地理')
  assert.equal(reader.getHistory()[0].review.reps, 3)
  assert.equal((await previewStorage(c)).counts.sessions, 2)
})

test('同一笔记库的旧副本不能覆盖本机已经确认的更新', async t => {
  const { cp } = await import('node:fs/promises')
  const { f, api, offer } = await prepareFixture(t)
  await api.storage.confirm(offer.token)
  const b = await fixture(t)
  await cp(f.vaultPath, b.vaultPath, { recursive: true })
  await api.study.write('feedback', { notePath, action: 'unstar' })
  for (const name of ['state.json', 'storage-device.json'])
    await cp(join(f.stateDir, name), join(b.stateDir, name))
  const local = await readFile(join(b.stateDir, 'state.json'), 'utf8')
  const stale = await b.boot({ autoStart: true })
  assert.equal(stale.storage.status().mode, 'blocked')
  assert.equal(stale.isStarted(), false)
  await assert.rejects(stale.storage.prepare('takeover'), /不能/)
  assert.equal(await readFile(join(b.stateDir, 'state.json'), 'utf8'), local)
})

const W22_BULK_SESSIONS = 2601

test('W2.2 2,600+ 条记录多卷提交在五个中断点都能恢复', async t => {
  const { cp } = await import('node:fs/promises')
  const { storageIO } = await import('../lib/storage-io.js')
  const { append, operation, readJournal } = await import('../lib/learning-journal.js')
  const base = await prepareFixture(t)
  await base.api.storage.confirm(base.offer.token)
  const data = await storageIO(base.f).scan()
  const journal = readJournal(data)
  const card = readCards(base.documents.get(notePath), base.row)[0]
  const bulk = JSON.parse(JSON.stringify(journal.state))
  bulk.learning.sessions ||= []
  const beforeSessions = bulk.learning.sessions.length
  for (let i = 0; i < W22_BULK_SESSIONS; i++)
    bulk.learning.sessions.push({ cardId: card.cardId, notePath, at: 1700000000000 + i, rating: 'easy' })
  const op = operation('feedback', { notePath, action: 'star', operationId: 'bulk-2601' })
  const next = append(journal, bulk, data.documents, 'feedback', op)
  const newVolumes = [...next.keys()].filter(file => !data.parts.has(file) && file.includes('/变更/'))
  assert.ok(newVolumes.length >= 2, '需要至少两卷变更记录：' + newVolumes.length)
  for (const point of ['after-pending', 'after-volume:1', 'after-volume:2', 'after-manifest', 'after-device']) {
    const f = await fixture(t)
    await cp(base.f.vaultPath, f.vaultPath, { recursive: true })
    for (const name of ['state.json', 'storage-device.json'])
      await cp(join(base.f.stateDir, name), join(f.stateDir, name))
    let hit = false
    const io = storageIO({ ...f, async fault(stage, relPath, index) {
      if (!hit && (stage === point || (stage === 'after-volume' && 'after-volume:' + index === point))) {
        hit = true
        throw new Error('注入中断 ' + point)
      }
    } })
    await assert.rejects(io.commit(data, next), /注入中断/)
    assert.equal(hit, true, point)
    const recovered = await f.boot()
    assert.equal(recovered.storage.status().mode, 'writer', point)
    const rebuilt = readJournal(await storageIO(f).scan())
    assert.equal(rebuilt.state.learning.sessions.length, beforeSessions + W22_BULK_SESSIONS, point)
    assert.equal(await storageIO(f).pending(), null, point)
  }
})

test('W2.2 第二卷写入期间篡改第一卷会被拦截并保留待恢复事务', async t => {
  const { cp } = await import('node:fs/promises')
  const { storageIO } = await import('../lib/storage-io.js')
  const { append, operation, readJournal } = await import('../lib/learning-journal.js')
  const base = await prepareFixture(t)
  await base.api.storage.confirm(base.offer.token)
  const data = await storageIO(base.f).scan()
  const journal = readJournal(data)
  const card = readCards(base.documents.get(notePath), base.row)[0]
  const bulk = JSON.parse(JSON.stringify(journal.state))
  bulk.learning.sessions ||= []
  for (let i = 0; i < W22_BULK_SESSIONS; i++)
    bulk.learning.sessions.push({ cardId: card.cardId, notePath, at: 1700000000000 + i, rating: 'easy' })
  const next = append(journal, bulk, data.documents, 'feedback', operation('feedback', { notePath, action: 'star', operationId: 'bulk-tamper' }))
  const f = await fixture(t)
  await cp(base.f.vaultPath, f.vaultPath, { recursive: true })
  for (const name of ['state.json', 'storage-device.json'])
    await cp(join(base.f.stateDir, name), join(f.stateDir, name))
  let hit = false
  const io = storageIO({ ...f, async fault(stage, relPath, index) {
    if (!hit && stage === 'after-volume' && index === 1) {
      hit = true
      await writeFile(join(f.vaultPath, relPath), '篡改第一卷')
    }
  } })
  await assert.rejects(io.commit(data, next), /清单或写入位置已变化/)
  assert.equal(hit, true)
  assert.notEqual(await io.pending(), null)
  const blocked = await f.boot()
  assert.equal(blocked.storage.status().mode, 'blocked')
  assert.equal(blocked.storage.status().lastError.scope, 'storage.open')
  assert.match(blocked.storage.status().lastError.message, /清单或写入位置已变化/)
  assert.ok(blocked.storage.logs().length > 0)
  assert.equal(await readFile(join(f.vaultPath, [...next.keys()].find(file => !data.parts.has(file) && file.includes('/变更/'))), 'utf8'), '篡改第一卷')
})

test('W2.2 单条记录超限在 baseline 与 append 都返回精确的 archive-record-too-large', async t => {
  const { buildBaseline, isArchiveRecordTooLarge } = await import('../lib/learning-archive.js')
  const { storageIO } = await import('../lib/storage-io.js')
  const { advance, operation, readJournal } = await import('../lib/learning-journal.js')
  const { state, documents, row } = sample()
  const key = noteKey(row)
  const hugeDays = Array.from({ length: 30000 }, () => '2026-01-01')
  const hugeState = JSON.parse(JSON.stringify(state))
  hugeState.learning ||= {}
  hugeState.learning.notes ||= {}
  hugeState.learning.notes[key] = { ...(hugeState.learning.notes[key] || {}), readDays: hugeDays }
  const check = error => {
    assert.equal(isArchiveRecordTooLarge(error), true)
    assert.equal(error.code, 'archive-record-too-large')
    assert.equal(error.limitBytes, 262144)
    assert.ok(error.requiredBytes > 262144)
    assert.equal(error.retryable, false)
    assert.equal(error.message, '单条学习记录超过档案容量限制，本次变更未提交。')
    assert.equal(JSON.parse(JSON.stringify(error)).ok, false)
    return true
  }
  assert.throws(() => buildBaseline({ state: hugeState, documents, noteRoot }), error => check(error) && error.phase === 'baseline' && error.recordType === 'note')
  const base = await prepareFixture(t)
  await base.api.storage.confirm(base.offer.token)
  const data = await storageIO(base.f).scan()
  const journal = readJournal(data)
  const huge = JSON.parse(JSON.stringify(journal.state))
  huge.learning ||= {}
  huge.learning.notes ||= {}
  huge.learning.notes[key] = { ...(huge.learning.notes[key] || {}), readDays: hugeDays }
  assert.throws(() => advance(journal, journal.state.learning, huge.learning, 'feedback', { notePath, action: 'star' }, operation('feedback', { notePath, action: 'star', operationId: 'too-large' })),
    error => check(error) && error.phase === 'append' && error.recordType === 'note')
  assert.deepEqual(journal.parts, data.parts)
})

test('W2.2 旧 operationId 的旧六元素摘要仍被接受，新请求摘要保持类型化', async () => {
  const { digest } = await import('../lib/note-versions.js')
  const { operation, partId, requestMatches } = await import('../lib/learning-journal.js')
  const args = { notePath, cardId: 'a'.repeat(64), revision: 3, rating: 'easy', operationId: 'legacy-op' }
  const op = operation('grade', args)
  const legacy = digest(JSON.stringify(['grade', args.notePath, args.cardId, args.revision, args.rating, undefined]))
  assert.equal(op.legacyRequest, legacy)
  assert.notEqual(op.request, legacy)
  assert.equal(requestMatches({ request: legacy }, op), true)
  assert.equal(requestMatches({ request: op.request }, op), true)
  assert.equal(requestMatches({ request: digest('other') }, op), false)
  assert.equal(operation('grade', { ...args }).request, op.request)
  assert.equal(operation('grade', { ...args, rating: 'hard' }).request === op.request, false)
  assert.equal(partId(op.id, 0), op.id)
  assert.equal(partId(op.id, 1), digest(op.id + ':part:1'))
  assert.match(partId(op.id, 1), /^[a-f0-9]{64}$/)
  assert.throws(() => operation('grade', { ...args, operationId: 'a'.repeat(64) + ':part:1' }), /内部保留编号/)
})


async function w23MergeFixture(t, count = 6) {
  const f = await fixture(t)
  const { state: base, documents: baseDocuments } = sample()
  const rows = []
  const documents = new Map()
  for (let i = 0; i < count; i++) {
    const path = i === 0 ? notePath : noteRoot + '/笔记/地理/经度' + i + '.md'
    const id = 'Journey' + String(i).padStart(4, '0')
    const item = { ...base.subjects.地理.videos[0], notePath: path, title: '经度' + i, videoId: id,
      url: 'https://www.youtube.com/watch?v=' + id, transcriptPath: '' }
    rows.push(item)
    documents.set(path, i === 0 ? baseDocuments.get(notePath) : renderVideoNoteV5({ ...item, noteRoot,
      reviewCards: [{ question: '这一页讲什么？', answer: '地理知识' }] })
      .replace('<!-- MANUAL:START -->', '<!-- MANUAL:START -->\n私密手写内容'))
  }
  const state = JSON.parse(JSON.stringify(base))
  state.subjects = { 地理: { createdAt: Date.now(), videos: rows }, 历史: { createdAt: Date.now(), videos: [] } }
  state.removed = {}
  state.subjectAliases = {}
  state.seen = {}
  delete state.subjectMerge
  await installFiles(f, documents)
  await writeFile(join(f.stateDir, 'state.json'), JSON.stringify(state))
  const api = await f.boot()
  const offer = await api.storage.prepare('enable')
  await api.storage.confirm(offer.token)
  return { f, api, documents, rows }
}

test('W2.3 第6篇学科合并遇正文冲突返回 partial，重启遇用户新写停止且不覆盖，改正后可续完', async t => {
  const { parseNoteMarkdown } = await import('../lib/note-check.js')
  const { f, api, documents, rows } = await w23MergeFixture(t)
  const previewed = await api.study.write('subject-merge', { from: '地理', to: '历史' })
  assert.equal(previewed.count, 6)
  const pending = api.study.write('subject-merge', { from: '地理', to: '历史', apply: true, token: previewed.token })
  while ((await readFile(join(f.vaultPath, rows[0].notePath), 'utf8')) === documents.get(rows[0].notePath))
    await new Promise(resolve => setTimeout(resolve, 1))
  const sixth = rows[5].notePath
  const modified = documents.get(sixth).replace('私密手写内容', '私密手写内容\n- 2026-12-15 用户新增手写')
  await writeFile(join(f.vaultPath, sixth), modified)
  const partial = await pending
  assert.equal(partial.ok, false)
  assert.equal(partial.partial, true)
  assert.equal(partial.changed, 5)
  assert.equal(partial.remaining, 1)
  assert.equal(partial.retryable, true)
  assert.equal(partial.outcome, 'recovery-required')
  let disk = JSON.parse(await readFile(join(f.stateDir, 'state.json'), 'utf8'))
  assert.equal(disk.pendingBatch.phase, 'recovery-required')
  assert.equal(disk.pendingBatch.action, 'subject-merge')
  assert.equal(disk.pendingBatch.items.length, 6)
  assert.ok(disk.pendingBatch.libraryId)
  assert.ok(disk.pendingBatch.generation)
  assert.ok(disk.pendingBatch.baseHead)
  assert.equal(disk.pendingBatch.items.filter(item => item.status === 'done').length, 5)
  assert.equal(disk.subjects.历史.videos.length, 5)
  assert.equal(parseNoteMarkdown(await readFile(join(f.vaultPath, rows[0].notePath), 'utf8')).subject, '历史')
  assert.equal(await readFile(join(f.vaultPath, sixth), 'utf8'), modified)
  const { cp } = await import('node:fs/promises')
  const copyFrom = async source => {
    const next = await fixture(t)
    await cp(source.vaultPath, next.vaultPath, { recursive: true })
    for (const name of ['state.json', 'storage-device.json']) await cp(join(source.stateDir, name), join(next.stateDir, name))
    return next
  }
  const second = await copyFrom(f)
  const stopped = await second.boot()
  assert.equal(stopped.storage.status().mode, 'blocked')
  assert.match(stopped.storage.status().lastError.message, /批量编辑/)
  disk = JSON.parse(await readFile(join(second.stateDir, 'state.json'), 'utf8'))
  assert.equal(disk.pendingBatch.phase, 'recovery-required')
  assert.equal(await readFile(join(second.vaultPath, sixth), 'utf8'), modified)
  assert.equal(parseNoteMarkdown(await readFile(join(second.vaultPath, sixth), 'utf8')).subject, '地理')
  await writeFile(join(second.vaultPath, sixth), documents.get(sixth))
  const third = await copyFrom(second)
  const recovered = await third.boot()
  assert.equal(recovered.storage.status().mode, 'writer')
  assert.equal(recovered.getHistory().filter(row => row.subject === '历史').length, 6)
  disk = JSON.parse(await readFile(join(third.stateDir, 'state.json'), 'utf8'))
  assert.equal(disk.pendingBatch.completed, true)
  assert.equal(disk.pendingBatch.phase, 'committed')
  assert.equal(disk.pendingBatch.items.every(item => item.status === 'done'), true)
  assert.equal(parseNoteMarkdown(await readFile(join(third.vaultPath, sixth), 'utf8')).subject, '历史')
})

test('W2.3 同步冲突副本在下一次评分前仍被拦截且原进度不动', async t => {
  const { f, api, offer, documents, row } = await prepareFixture(t)
  await api.storage.confirm(offer.token)
  const archive = join(f.vaultPath, noteRoot, '资料/学习记录')
  const before = await readFile(join(f.stateDir, 'state.json'), 'utf8')
  const manifest = await readFile(join(archive, '清单.md'), 'utf8')
  await writeFile(join(archive, '清单 (同步冲突).md'), '意外改写')
  const [{ cardId }] = readCards(documents.get(notePath), row)
  await assert.rejects(api.study.write('grade', { notePath, cardId, revision: 3, rating: 'easy' }), /清单/)
  assert.equal(api.isReadOnly(), true)
  assert.equal(await readFile(join(f.stateDir, 'state.json'), 'utf8'), before)
  assert.equal(await readFile(join(archive, '清单.md'), 'utf8'), manifest)
})

test('W2.3 reflection 的 thoughtDays 随 pendingEdit 原子恢复，不在写原文后单独漂移', async t => {
  const { writeFileSync } = await import('node:fs')
  const { editing, reflection } = await import('../lib/note-edits.js')
  const { noteKey: keyOf, digest: hash } = await import('../lib/note-versions.js')
  const { state, documents, row } = sample()
  const f = await fixture(t)
  await installFiles(f, documents)
  const statePath = join(f.stateDir, 'state.json')
  const text = documents.get(notePath)
  const next = reflection(text, '原子恢复测试')
  const versions = { async snapshot() { return '1-' + 'a'.repeat(36) } }
  let calls = 0
  const persistState = () => {
    calls += 1
    if (calls === 2) throw new Error('写盘失败')
    writeFileSync(statePath, JSON.stringify(state))
  }
  const edits = editing({ state, config: { noteRoot }, vaultPath: f.vaultPath, versions, persistState, rebuild: async () => {} })
  await assert.rejects(edits.commit(row, text, next, row, '写下想法', {
    learningAfter: { ...state.learning, notes: { [keyOf(row)]: { thoughtDays: ['2026-12-15'] } } },
  }), /写盘失败/)
  const disk = JSON.parse(await readFile(statePath, 'utf8'))
  assert.ok(disk.pendingEdit)
  assert.deepEqual(disk.pendingEdit.learningAfter.notes[keyOf(row)].thoughtDays, ['2026-12-15'])
  assert.equal(disk.learning.notes?.[keyOf(row)]?.thoughtDays?.includes('2026-12-15') || false, false)
  const resumed = editing({ state: disk, config: { noteRoot }, vaultPath: f.vaultPath, versions,
    persistState: () => writeFileSync(statePath, JSON.stringify(disk)), rebuild: async () => {} })
  await resumed.recover()
  const after = JSON.parse(await readFile(statePath, 'utf8'))
  assert.deepEqual(after.learning.notes[keyOf(row)].thoughtDays, ['2026-12-15'])
  assert.equal(after.pendingEdit, undefined)
  assert.equal(hash(await readFile(join(f.vaultPath, notePath), 'utf8')), hash(next))
})

test('LV-W2-01 storageSession.open 校验 rebuild 返回值：{ok:true} 正常，{ok:false} 记录 storage.open 并 block', async t => {
  const { storageSession } = await import('../lib/storage-session.js')
  const { f, api, offer } = await prepareFixture(t)
  await api.storage.confirm(offer.token)
  const snapshot = JSON.parse(await readFile(join(f.stateDir, 'state.json'), 'utf8'))
  const make = (state, rebuild) => {
    const protects = []
    const logs = []
    const session = storageSession({
      config: f, state, persistState() {}, protect: reason => protects.push(reason),
      busy: () => false, disabled: () => false, recoverEdits: async () => {}, rebuildDerivedPages: rebuild,
      logger: item => logs.push(item),
    })
    return { session, protects, logs }
  }
  let calls = 0
  const good = make(structuredClone(snapshot), async () => { calls += 1; return { ok: true } })
  assert.equal(await good.session.open(false), true)
  assert.equal(calls, 1)
  assert.equal(good.session.api.status().mode, 'writer')
  assert.deepEqual(good.protects, ['storage-checking', ''])
  assert.equal(good.logs.length, 0)

  let legacyCalls = 0
  const legacy = make(structuredClone(snapshot), async () => { legacyCalls += 1 })
  assert.equal(await legacy.session.open(false), true)
  assert.equal(legacyCalls, 1)
  assert.equal(legacy.session.api.status().mode, 'writer')
  assert.deepEqual(legacy.protects, ['storage-checking', ''])

  const bad = make(structuredClone(snapshot), async () => ({ ok: false, message: '启动重建被拒绝：只读守卫' }))
  assert.equal(await bad.session.open(false), true)
  assert.equal(bad.session.api.status().mode, 'blocked')
  assert.deepEqual(bad.protects, ['storage-checking', 'storage-archive'])
  assert.equal(bad.logs.length, 1)
  assert.equal(bad.session.api.status().lastError.scope, 'storage.open')
  assert.match(bad.session.api.status().lastError.message, /启动重建被拒绝：只读守卫/)
  assert.equal(bad.session.api.status().lastError.code, 'storage-rebuild-failed')

  const thrown = make(structuredClone(snapshot), async () => { throw new Error('重建回调抛错') })
  assert.equal(await thrown.session.open(false), true)
  assert.equal(thrown.session.api.status().mode, 'blocked')
  assert.equal(thrown.session.api.status().lastError.scope, 'storage.open')
  assert.match(thrown.session.api.status().lastError.message, /重建回调抛错/)
})

for (const archive of [false, true]) {
  test((archive ? '学习档案' : '旧库') + '启动和两次重建隔离异常页，手动修正后清除提醒', async t => {
    const { f, api, offer } = await prepareFixture(t)
    if (archive) await api.storage.confirm(offer.token)
    const { cp } = await import('node:fs/promises')
    const b = await fixture(t)
    await cp(f.vaultPath, b.vaultPath, { recursive: true })
    for (const name of archive ? ['state.json', 'storage-device.json'] : ['state.json']) {
      await cp(join(f.stateDir, name), join(b.stateDir, name))
    }
    const path = join(b.vaultPath, noteRoot, '视频索引.md')
    const damaged = '<!-- AUTO:START -->\n原来的自动段\n## 我的补充\n只在本地的想法  \n'
    await writeFile(path, damaged)
    const booted = await b.boot()
    assert.equal(booted.isReadOnly(), false)
    if (archive) assert.equal(booted.storage.status().mode, 'writer')
    assert.equal(await readFile(path, 'utf8'), damaged)
    for (let n = 0; n < 2; n++) {
      const result = await booted.rebuildKnowledgePages()
      assert.equal(result.ok, true)
      assert.equal(result.partial, true)
      assert.equal(result.pageIssues[0].code, 'auto-missing-end')
      assert.equal(await readFile(path, 'utf8'), damaged)
      assert.ok(!JSON.stringify(result).includes('只在本地的想法'))
    }
    await writeFile(path, damaged.replace('## 我的补充', '<!-- AUTO:END -->\n## 我的补充'))
    assert.ok(!(await booted.rebuildKnowledgePages()).partial)
    assert.equal((await booted.getStatus()).pageIssues, undefined)
    assert.match(await readFile(path, 'utf8'), /经度[\s\S]*只在本地的想法  \n$/)
  })
}

test('LV-W2-01 真实启动在 storage-checking 中重建派生页并开放 writer，其他只读仍受保护', async t => {
  const { cp } = await import('node:fs/promises')
  const { f, api, offer } = await prepareFixture(t)
  await api.storage.confirm(offer.token)
  const b = await fixture(t)
  await cp(f.vaultPath, b.vaultPath, { recursive: true })
  for (const name of ['state.json', 'storage-device.json']) await cp(join(f.stateDir, name), join(b.stateDir, name))
  const indexPath = join(b.vaultPath, noteRoot, '视频索引.md')
  await writeFile(indexPath, '<!-- AUTO:START -->\n旧索引占位\n<!-- AUTO:END -->\n')
  const legacy = join(b.vaultPath, noteRoot, '概念索引.md')
  await writeFile(legacy, '旧版无标记，保留尾部空格  ')
  const booted = await b.boot()
  assert.equal(booted.storage.status().mode, 'writer')
  assert.equal((await booted.getStatus()).readOnlyReason, '')
  assert.match(await readFile(indexPath, 'utf8'), /经度/)
  assert.equal(await readFile(legacy, 'utf8'), '旧版无标记，保留尾部空格  ')
  assert.equal((await booted.getStatus()).pageIssues[0].code, 'auto-missing')

  const blocked = await fixture(t)
  await writeFile(join(blocked.vaultPath, notePath), '已有旧笔记')
  const apiBlocked = await blocked.boot()
  assert.equal((await apiBlocked.getStatus()).readOnlyReason, 'storage-unregistered')
  assert.equal((await apiBlocked.rebuildKnowledgePages({ allowStorageCheckRebuild: true })).ok, false)
})
