import test from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { apply } from '../lib/index.js'
import { renderVideoNoteV5 } from '../lib/render.js'
import { renderTranscriptNote } from '../lib/transcript-note.js'
import { grade } from '../lib/learning.js'
import { noteKey, readCards } from '../lib/note-versions.js'
import { previewStorage } from '../lib/storage-preview.js'

const noteRoot = '视频笔记'
const serverEntry = resolve(dirname(fileURLToPath(import.meta.url)), '../../server/index.js')

function makeRow({ title, subject = '地理', bvid = 'BV1xx411c7mD', videoId = '', source = 'bilibili', page = 1, createdAt = Date.parse('2026-01-10T10:00:00+08:00'), hasTranscript = true } = {}) {
  const notePath = `${noteRoot}/笔记/${subject}/${title}.md`
  const transcriptPath = hasTranscript ? `${noteRoot}/资料/字幕/${title}.md` : ''
  const row = {
    subject,
    notePath,
    transcriptPath,
    title,
    source,
    createdAt,
    quality: 4,
    contentQuality: 'full',
    summary: `${title} 的核心摘要。`,
  }
  if (source === 'bilibili') {
    row.bvid = bvid
    row.page = page
    row.url = `https://www.bilibili.com/video/${bvid}`
  } else {
    row.videoId = videoId || 'Journey0000'
    row.url = `https://www.youtube.com/watch?v=${row.videoId}`
  }
  return row
}

async function seedNotes(vaultPath, stateDir, rows, { learning = {}, removed = {}, subjectMerge = null } = {}) {
  const subjects = {}
  const seen = {}
  for (const row of rows) {
    const noteAbs = join(vaultPath, row.notePath)
    await mkdir(dirname(noteAbs), { recursive: true })
    const noteText = renderVideoNoteV5({
      ...row,
      noteRoot,
      reviewCards: [{ question: `${row.title} 的核心问题是什么？`, answer: `${row.title} 的标准答案。` }],
    })
    await writeFile(noteAbs, noteText)
    if (row.transcriptPath) {
      const trAbs = join(vaultPath, row.transcriptPath)
      await mkdir(dirname(trAbs), { recursive: true })
      await writeFile(trAbs, renderTranscriptNote({ ...row, transcript: `${row.title} 完整字幕内容。` }))
    }
    if (!subjects[row.subject]) subjects[row.subject] = { videos: [] }
    subjects[row.subject].videos.push(row)
    const key = row.source === 'bilibili' ? `bvid:${row.bvid}${row.page > 1 ? `:p${row.page}` : ''}` : `youtube:${row.videoId}`
    if (!removed[row.notePath]) seen[key] = { notePath: row.notePath, isCourse: true, at: row.createdAt }
  }
  const state = {
    subjects,
    learning,
    removed,
    subjectAliases: {},
    subjectMerge,
    seen,
    pendingCandidates: {},
    version: 2,
  }
  await writeFile(join(stateDir, 'state.json'), JSON.stringify(state, null, 2))
  return state
}

async function makeFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'seen-delete-test-'))
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  await mkdir(join(vaultPath, noteRoot, '笔记'), { recursive: true })
  await mkdir(stateDir, { recursive: true })
  t.after(() => rm(root, { recursive: true, force: true }))
  const options = { vaultPath, noteRoot, stateDir, exposeController: true, autoStart: false, enableMnemon: false }
  const disposers = []
  const stop = () => { while (disposers.length) disposers.pop()() }
  t.after(stop)
  const boot = async (opts = {}) => {
    stop()
    const api = apply({
      effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
      tools: { register: () => () => {} },
      llm: { listProviders: () => [] },
    }, { ...options, ...opts })
    await api.ready
    return api
  }
  return { root, vaultPath, stateDir, options, boot, stop }
}

async function enableArchive(api) {
  const prep = await api.storage.prepare('enable')
  assert.ok(prep.token, 'expected storage prepare token')
  const res = await api.storage.confirm(prep.token)
  assert.equal(res.mode, 'writer')
  return res
}

async function startHttpServer(t, { vaultPath, stateDir }) {
  const root = dirname(vaultPath)
  const preload = join(root, 'isolate.cjs')
  await writeFile(preload, `
const os = require('node:os')
const http = require('node:http')
os.homedir = () => process.env.SEEN_TEST_ROOT
const createServer = http.createServer
http.createServer = function (...args) {
  const srv = createServer.apply(this, args)
  const listen = srv.listen.bind(srv)
  srv.listen = function (port, host, cb) {
    return listen(0, host, (...a) => {
      process.send && process.send({ port: srv.address().port })
      if (cb) cb(...a)
    })
  }
  return srv
}
`)
  const child = fork(serverEntry, [], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    execArgv: ['--require', preload],
    env: {
      ...process.env,
      SEEN_TEST_ROOT: root,
      SEEN_VAULT: vaultPath,
      SEEN_NOTE_ROOT: noteRoot,
      SEEN_STATE_DIR: stateDir,
      SEEN_DISABLE_UPDATE_CHECK: '1',
      SEEN_PORT: '0',
    },
  })
  t.after(() => { if (child.exitCode === null) child.kill('SIGTERM') })
  const port = await new Promise((resolvePort, rejectPort) => {
    const timer = setTimeout(() => rejectPort(new Error('server start timeout')), 10000)
    child.once('message', msg => { clearTimeout(timer); resolvePort(msg.port) })
    child.once('exit', code => { clearTimeout(timer); rejectPort(new Error('server exited early: ' + code)) })
  })
  const base = `http://127.0.0.1:${port}`
  const post = async (path, body = {}, headers = {}) => {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base, ...headers },
      body: JSON.stringify(body),
    })
    return { status: res.status, data: await res.json() }
  }
  const get = async (path) => {
    const res = await fetch(base + path)
    return { status: res.status, data: await res.json() }
  }
  return { base, child, get, post }
}

test('传统模式彻底删除：备份原文与字幕、删除文件、清理 state、标记 user-ignored 且不影响其他笔记', async t => {
  const f = await makeFixture(t)
  const rowA = makeRow({ title: '经度测量', bvid: 'BV1aa411c7m1' })
  const rowB = makeRow({ title: '纬度测量', bvid: 'BV1bb411c7m2' })
  await seedNotes(f.vaultPath, f.stateDir, [rowA, rowB], {
    learning: { current: rowA.notePath },
    subjectMerge: { from: '旧地理', to: '地理', at: Date.now(), oldAlias: '', ids: [noteKey(rowA)] },
  })
  const api = await f.boot()
  await api.rebuildKnowledgePages()

  const result = await api.study.write('delete', { notePath: rowA.notePath })
  assert.equal(result.ok, true)
  assert.equal(result.deleted, rowA.notePath)
  assert.equal(result.transcriptDeleted, true)
  assert.ok(result.backup)

  // 文件删除与保留检查
  assert.equal(existsSync(join(f.vaultPath, rowA.notePath)), false)
  assert.equal(existsSync(join(f.vaultPath, rowA.transcriptPath)), false)
  assert.equal(existsSync(join(f.vaultPath, rowB.notePath)), true)
  assert.equal(existsSync(join(f.vaultPath, rowB.transcriptPath)), true)

  // 备份目录权限与三件套内容检查
  const backupRoot = join(f.stateDir, '..', 'backups', 'deleted')
  const entries = await readdir(backupRoot)
  assert.equal(entries.length, 1)
  const dir = join(backupRoot, entries[0])
  assert.equal((await stat(dir)).mode & 0o777, 0o700)
  const meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8'))
  assert.equal(meta.notePath, rowA.notePath)
  assert.equal(meta.transcriptPath, rowA.transcriptPath)
  assert.match(await readFile(join(dir, 'note.md'), 'utf8'), /经度测量/)
  assert.match(await readFile(join(dir, 'transcript.md'), 'utf8'), /经度测量 完整字幕内容/)

  // state 清理与防重收检查
  const saved = JSON.parse(await readFile(join(f.stateDir, 'state.json'), 'utf8'))
  assert.deepEqual(saved.subjects['地理'].videos.map(v => v.notePath), [rowB.notePath])
  assert.equal(saved.learning.current || '', '')
  assert.equal(saved.subjectMerge, null)
  assert.equal(saved.seen['bvid:BV1aa411c7m1'].ignored, true)
  assert.equal(saved.seen['bvid:BV1aa411c7m1'].reason, 'user-ignored')

  // 视频索引已重建，不再包含已删除笔记
  const indexText = await readFile(join(f.vaultPath, noteRoot, '视频索引.md'), 'utf8')
  assert.doesNotMatch(indexText, /经度测量/)
  assert.match(indexText, /纬度测量/)
})

test('学习档案 v2 模式下彻底删除未答卡笔记：提交变更卷、重启仍为 writer 且预览零异常', async t => {
  const f = await makeFixture(t)
  const rowA = makeRow({ title: '洋流基础', bvid: 'BV1cc411c7m1' })
  const rowB = makeRow({ title: '季风环流', bvid: 'BV1dd411c7m2' })
  await seedNotes(f.vaultPath, f.stateDir, [rowA, rowB])

  const api1 = await f.boot()
  await enableArchive(api1)
  await api1.study.write('delete', { notePath: rowA.notePath })

  assert.equal(existsSync(join(f.vaultPath, rowA.notePath)), false)
  assert.equal(existsSync(join(f.vaultPath, rowA.transcriptPath)), false)
  assert.equal(existsSync(join(f.vaultPath, rowB.notePath)), true)

  // 重启全新引擎，验证档案完整可写
  const api2 = await f.boot()
  const status = await api2.getStatus()
  assert.equal(status.readOnly, false)
  assert.equal(api2.storage.status().mode, 'writer')

  const preview = await previewStorage({ vaultPath: f.vaultPath, noteRoot, stateDir: f.stateDir })
  assert.deepEqual(preview.issues, [])
  assert.equal(preview.rehearsal.ok, true)
})

test('已有答卡记录的笔记禁止彻底删除，返回 409 note-has-sessions 且不触碰原文件', async t => {
  const f = await makeFixture(t)
  const rowA = makeRow({ title: '板块构造', bvid: 'BV1ee411c7m1' })
  const rowB = makeRow({ title: '地震波', bvid: 'BV1ff411c7m2' })
  await seedNotes(f.vaultPath, f.stateDir, [rowA, rowB])

  const noteText = await readFile(join(f.vaultPath, rowA.notePath), 'utf8')
  const [card] = readCards(noteText, rowA)
  const learning = {}
  grade({ ...card, notePath: rowA.notePath }, learning, { rating: 'easy', revision: 0 }, Date.parse('2026-01-12T10:00:00+08:00'))
  const rawState = JSON.parse(await readFile(join(f.stateDir, 'state.json'), 'utf8'))
  rawState.learning = learning
  await writeFile(join(f.stateDir, 'state.json'), JSON.stringify(rawState))

  const api = await f.boot()
  await enableArchive(api)

  await assert.rejects(
    api.study.write('delete', { notePath: rowA.notePath }),
    err => err.code === 'note-has-sessions' && err.statusCode === 409 && err.sessionCount === 1
  )
  assert.equal(existsSync(join(f.vaultPath, rowA.notePath)), true)
  assert.equal(existsSync(join(f.vaultPath, rowA.transcriptPath)), true)
})

test('已移出知识库的笔记可以在传统模式和档案模式下彻底删除', async t => {
  const f = await makeFixture(t)
  const rowA = makeRow({ title: '冰川地貌', bvid: 'BV1gg411c7m1' })
  const rowB = makeRow({ title: '喀斯特地貌', bvid: 'BV1hh411c7m2' })
  await seedNotes(f.vaultPath, f.stateDir, [rowA, rowB])

  const api = await f.boot()
  await enableArchive(api)
  await api.study.write('remove', { notePath: rowA.notePath })
  assert.equal(existsSync(join(f.vaultPath, rowA.notePath)), true)

  const res = await api.study.write('delete', { notePath: rowA.notePath })
  assert.equal(res.ok, true)
  assert.equal(existsSync(join(f.vaultPath, rowA.notePath)), false)

  const api2 = await f.boot()
  assert.equal((await api2.getStatus()).readOnly, false)
  const preview = await previewStorage({ vaultPath: f.vaultPath, noteRoot, stateDir: f.stateDir })
  assert.deepEqual(preview.issues, [])
  assert.equal(preview.rehearsal.ok, true)
})

test('Obsidian 外部删除笔记：启动温和提示缺失，一键确认清理孤立字幕并恢复 writer', async t => {
  const f = await makeFixture(t)
  const rowA = makeRow({ title: '气候带', bvid: 'BV1ii411c7m1' })
  const rowB = makeRow({ title: '大气压强', bvid: 'BV1jj411c7m2' })
  await seedNotes(f.vaultPath, f.stateDir, [rowA, rowB], {
    learning: { current: rowA.notePath },
  })

  const api1 = await f.boot()
  await enableArchive(api1)

  // 模拟用户在 Obsidian / Finder 里直接删掉笔记文件（字幕仍留在资料/字幕/）
  await rm(join(f.vaultPath, rowA.notePath))

  const api2 = await f.boot()
  const status2 = await api2.getStatus()
  assert.equal(status2.readOnly, true)
  assert.equal(status2.readOnlyReason, 'storage-archive')
  assert.equal(api2.storage.status().missingNotesCount, 1)
  assert.equal(api2.storage.status().cleanableMissingCount, 1)
  assert.equal(api2.storage.status().hasUnregisteredNotes, false)

  const missingInfo = await api2.storage.missingNotes()
  assert.equal(missingInfo.canReconcile, true)
  assert.equal(missingInfo.hasUnregisteredNotes, false)
  assert.equal(missingInfo.missing.length, 1)
  assert.equal(missingInfo.missing[0].notePath, rowA.notePath)
  assert.equal(missingInfo.missing[0].canClean, true)
  assert.equal(missingInfo.missing[0].transcriptExists, true)

  // 一键确认清理
  const reconciled = await api2.storage.reconcileDeleted([rowA.notePath])
  assert.equal(reconciled.ok, true)
  assert.equal(reconciled.mode, 'writer')
  assert.equal(reconciled.cleaned.length, 1)
  assert.equal(reconciled.transcriptDeletedCount, 1)

  // 立即恢复可写、孤立字幕已备份并删除、索引已同步
  assert.equal((await api2.getStatus()).readOnly, false)
  assert.equal(api2.storage.status().missingNotesCount, 0)
  assert.equal(existsSync(join(f.vaultPath, rowA.transcriptPath)), false)
  assert.equal(existsSync(join(f.vaultPath, rowB.notePath)), true)

  // 重启再次校验零异常
  const api3 = await f.boot()
  assert.equal((await api3.getStatus()).readOnly, false)
  assert.equal(api3.storage.status().mode, 'writer')
  const preview = await previewStorage({ vaultPath: f.vaultPath, noteRoot, stateDir: f.stateDir })
  assert.deepEqual(preview.issues, [])
  assert.equal(preview.rehearsal.ok, true)
})

test('外部删除保护：疑似重命名（存在未登记笔记）或缺失笔记有答卡记录时拒绝自动清理', async t => {
  // 场景 A：疑似重命名
  const f1 = await makeFixture(t)
  const rowA = makeRow({ title: '原名笔记', bvid: 'BV1kk411c7m1' })
  const rowB = makeRow({ title: '保留笔记', bvid: 'BV1ll411c7m2' })
  await seedNotes(f1.vaultPath, f1.stateDir, [rowA, rowB])
  const api1 = await f1.boot()
  await enableArchive(api1)

  const oldContent = await readFile(join(f1.vaultPath, rowA.notePath), 'utf8')
  await rm(join(f1.vaultPath, rowA.notePath))
  await writeFile(join(f1.vaultPath, noteRoot, '笔记/地理/改名后的笔记.md'), oldContent)

  const api1b = await f1.boot()
  const info1 = await api1b.storage.missingNotes()
  assert.equal(info1.hasUnregisteredNotes, true)
  assert.equal(info1.missing.length, 1)
  await assert.rejects(api1b.storage.reconcileDeleted([rowA.notePath]), /未登记|重命名/)
  assert.equal(existsSync(join(f1.vaultPath, rowA.transcriptPath)), true)

  // 场景 B：缺失笔记有历史答卡记录
  const f2 = await makeFixture(t)
  const rowC = makeRow({ title: '已答卡笔记', bvid: 'BV1mm411c7m1' })
  const rowD = makeRow({ title: '未答卡笔记', bvid: 'BV1nn411c7m2' })
  await seedNotes(f2.vaultPath, f2.stateDir, [rowC, rowD])
  const textC = await readFile(join(f2.vaultPath, rowC.notePath), 'utf8')
  const [cardC] = readCards(textC, rowC)
  const learning = {}
  grade({ ...cardC, notePath: rowC.notePath }, learning, { rating: 'hard', revision: 0 }, Date.parse('2026-01-13T10:00:00+08:00'))
  const rawState = JSON.parse(await readFile(join(f2.stateDir, 'state.json'), 'utf8'))
  rawState.learning = learning
  await writeFile(join(f2.stateDir, 'state.json'), JSON.stringify(rawState))

  const api2 = await f2.boot()
  await enableArchive(api2)
  await rm(join(f2.vaultPath, rowC.notePath))

  const api2b = await f2.boot()
  const info2 = await api2b.storage.missingNotes()
  assert.equal(info2.missing.length, 1)
  assert.equal(info2.missing[0].canClean, false)
  assert.equal(info2.missing[0].sessionCount, 1)
  await assert.rejects(api2b.storage.reconcileDeleted([rowC.notePath]), /复习答题历史|学习档案/)
})

test('HTTP 接口集成：/api/notes/delete 正常删除与 409 拦截，只读态下 /api/storage/reconcile-deleted 可恢复写回', async t => {
  const f = await makeFixture(t)
  const rowA = makeRow({ title: '接口测试一', bvid: 'BV1pp411c7m1' })
  const rowB = makeRow({ title: '接口测试二', bvid: 'BV1qq411c7m2' })
  const rowC = makeRow({ title: '接口测试三', bvid: 'BV1rr411c7m3' })
  await seedNotes(f.vaultPath, f.stateDir, [rowA, rowB, rowC])

  // 给 rowB 写入一条答卡记录
  const textB = await readFile(join(f.vaultPath, rowB.notePath), 'utf8')
  const [cardB] = readCards(textB, rowB)
  const learning = {}
  grade({ ...cardB, notePath: rowB.notePath }, learning, { rating: 'easy', revision: 0 }, Date.parse('2026-01-14T10:00:00+08:00'))
  const rawState = JSON.parse(await readFile(join(f.stateDir, 'state.json'), 'utf8'))
  rawState.learning = learning
  await writeFile(join(f.stateDir, 'state.json'), JSON.stringify(rawState))

  // 先开启学习档案，再释放锁并启动独立 server
  const bootApi = await f.boot()
  await enableArchive(bootApi)
  f.stop()

  const srv1 = await startHttpServer(t, f)
  // 1) 彻底删除未答卡的 rowA -> 200
  const delA = await srv1.post('/api/notes/delete', { notePath: rowA.notePath })
  assert.equal(delA.status, 200)
  assert.equal(delA.data.ok, true)
  assert.equal(existsSync(join(f.vaultPath, rowA.notePath)), false)

  // 2) 彻底删除已答卡的 rowB -> 409 + code: note-has-sessions
  const delB = await srv1.post('/api/notes/delete', { notePath: rowB.notePath })
  assert.equal(delB.status, 409)
  assert.equal(delB.data.code, 'note-has-sessions')
  assert.equal(delB.data.sessionCount, 1)
  assert.equal(existsSync(join(f.vaultPath, rowB.notePath)), true)

  srv1.child.kill('SIGTERM')
  await new Promise(resolveExit => srv1.child.once('exit', resolveExit))

  // 3) 外部删除 rowC -> 重启 server 进入只读，但允许查询缺失并确认清理
  await rm(join(f.vaultPath, rowC.notePath))
  const srv2 = await startHttpServer(t, f)
  const st = await srv2.get('/api/status')
  assert.equal(st.data.status.readOnly, true)
  assert.equal(st.data.storage.missingNotesCount, 1)

  const missing = await srv2.get('/api/storage/missing-notes')
  assert.equal(missing.status, 200)
  assert.equal(missing.data.missing.length, 1)
  assert.equal(missing.data.missing[0].notePath, rowC.notePath)

  // 未传 confirmed 或缺少 Origin 被拒
  const noConfirm = await srv2.post('/api/storage/reconcile-deleted', { notePaths: [rowC.notePath] })
  assert.equal(noConfirm.status, 400)
  const noOriginRes = await fetch(srv2.base + '/api/storage/reconcile-deleted', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ notePaths: [rowC.notePath], confirmed: true }),
  })
  assert.equal(noOriginRes.status, 403)

  // 正常确认清理 -> 200 且立即恢复可写
  const rec = await srv2.post('/api/storage/reconcile-deleted', { notePaths: [rowC.notePath], confirmed: true })
  assert.equal(rec.status, 200)
  assert.equal(rec.data.ok, true)
  assert.equal(rec.data.mode, 'writer')

  const stAfter = await srv2.get('/api/status')
  assert.equal(stAfter.data.status.readOnly, false)
  assert.equal(stAfter.data.storage.missingNotesCount, 0)
})
