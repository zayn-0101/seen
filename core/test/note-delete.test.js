import test from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { apply } from '../lib/index.js'
import { renderVideoNoteV5 } from '../lib/render.js'
import { renderTranscriptNote } from '../lib/transcript-note.js'
import { patchSeenMeta } from '../lib/note-meta.js'
import { inspectAutoBlock } from '../lib/note-sections.js'
import { manualNoteRelPath } from '../lib/paths.js'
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
      layout: row.notePath.includes('/笔记/') ? 'structured' : 'flat',
      tags: [row.subject, '实地考察'],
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
      SEEN_NO_OPEN: '1',
      SEEN_DISABLE_NOTIFY: '1',
      SEEN_DISABLE_MNEMON: '1',
      SEEN_LLM_BASE_URL: 'http://127.0.0.1:1/v1',
      SEEN_LLM_MODEL: 'offline',
      SEEN_PORT: '0',
    },
  })
  t.after(() => { if (child.exitCode === null) child.kill('SIGTERM') })
  const port = await new Promise((resolvePort, rejectPort) => {
    const timer = setTimeout(() => {
      // 仅终止本用例尚未就绪的隔离服务，避免其 IPC 通道拖住整个测试进程。
      if (child.exitCode === null) child.kill('SIGKILL')
      rejectPort(new Error('server start timeout'))
    }, 10000)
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

for (const archive of [false, true]) {
  for (const layout of ['structured', 'flat']) {
    test('最后一篇笔记移出、恢复、删除和外部清理时同步学科手册 · ' + (archive ? '档案库' : '旧库') + ' · ' + layout, async t => {
      const { vaultPath, stateDir, root, boot } = await makeFixture(t)
      const rows = [
        makeRow({ title: '冰川移动' }),
        makeRow({ title: '月相观测', subject: '天文', bvid: 'BV1aa411c7m1' }),
        makeRow({ title: '花期记录', subject: '植物', bvid: 'BV1bb411c7m2' }),
      ]
      if (layout === 'flat') for (const row of rows) row.notePath = row.notePath.replace('/笔记/', '/')
      await seedNotes(vaultPath, stateDir, rows)
      const api = await boot({ noteLayout: layout })
      if (archive) await enableArchive(api)
      await api.rebuildKnowledgePages()
      const linked = async row => {
        const path = manualNoteRelPath({ noteRoot, subject: row.subject, layout })
        const block = inspectAutoBlock(await readFile(join(vaultPath, path), 'utf8'))
        assert.ok(block.ok, path)
        return block.body.includes('[[' + row.notePath.replace(/\.md$/, '') + '|')
      }
      const [moved, deleted, external] = rows
      assert.deepEqual(await Promise.all(rows.map(linked)), [true, true, true])
      await api.study.write('remove', { notePath: moved.notePath })
      const afterRemove = await linked(moved)
      await api.study.write('restore', { notePath: moved.notePath })
      const afterRestore = await linked(moved)
      await api.study.write('delete', { notePath: deleted.notePath })
      const afterDelete = await linked(deleted)
      await rename(join(vaultPath, external.notePath), join(root, '移到库外.md'))
      const checked = await api.storage.missingNotes()
      assert.ok(checked.canReconcile && checked.token)
      const result = await api.storage.reconcileDeleted([external.notePath], checked.token)
      assert.deepEqual(result.cleaned, [external.notePath])
      const afterCleanup = await linked(external)
      assert.deepEqual({ afterRemove, afterRestore, afterDelete, afterCleanup },
        { afterRemove: false, afterRestore: true, afterDelete: false, afterCleanup: false })

      const restarted = await boot({ noteLayout: layout })
      const rebuilt = await restarted.rebuildKnowledgePages()
      assert.equal(rebuilt.subjects, 1)
      assert.deepEqual(await Promise.all(rows.map(linked)), [true, false, false])
    })
  }

  test('仅手动核对缺失笔记，切回自动阻止旧确认，重新核对可清理 · ' + (archive ? '档案库' : '旧库'), async t => {
    const { vaultPath, stateDir, root, boot } = await makeFixture(t)
    const row = makeRow({ title: '资料核对' })
    await seedNotes(vaultPath, stateDir, [row, makeRow({ title: '仍在库中', bvid: 'BV1yy511c7mE' })])
    const api = await boot({ pollIntervalMs: 600000 })
    if (archive) await enableArchive(api)
    api.start()
    await api.study.write('preferences', { mode: 'manual' })
    await rename(join(vaultPath, row.notePath), join(root, '移到库外.md'))
    const transcript = join(vaultPath, row.transcriptPath)
    const before = await readFile(transcript)
    const initial = await api.storage.missingNotes()
    assert.equal(initial.canReconcile, true)
    await api.study.write('preferences', { mode: 'smart' })
    await assert.rejects(api.storage.reconcileDeleted([row.notePath], initial.token), { code: 'storage-busy' })
    assert.deepEqual(await readFile(transcript), before)
    await api.study.write('preferences', { mode: 'manual' })
    const checked = await api.storage.missingNotes()
    assert.equal(checked.canReconcile, true)
    const result = await api.storage.reconcileDeleted([row.notePath], checked.token)
    assert.deepEqual(result.cleaned, [row.notePath])
    assert.equal(api.isStarted(), true)
    assert.equal((await api.storage.missingNotes()).reason, 'none')
  })
}

test('学科手册重名时交替局部重建，同一文件只提示一次', async t => {
  const { vaultPath, stateDir, boot } = await makeFixture(t)
  const state = await seedNotes(vaultPath, stateDir, [makeRow({ title: '冰川移动' })])
  state.subjects['地:理'] = { videos: [] }
  await writeFile(join(stateDir, 'state.json'), JSON.stringify(state))
  const rel = manualNoteRelPath({ noteRoot, subject: '地理', layout: 'structured' })
  const path = join(vaultPath, rel)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, '自建文件')
  const api = await boot()
  for (const manualSubjects of [undefined, ['地:理'], ['地理'], ['天文']]) {
    await api.rebuildKnowledgePages({ manualSubjects })
    const warnings = (await api.getStatus()).pageIssues
    assert.deepEqual(warnings.map(i => [i.relPath, i.code]), [[rel, 'auto-manual-path']])
    assert.equal(await readFile(path, 'utf8'), '自建文件')
  }
})

test('学科手册合并与撤销同步两种布局，局部重建保留未选中学科的提醒', async t => {
  const { vaultPath, stateDir, boot } = await makeFixture(t)
  const first = makeRow({ title: '冰川移动' })
  const second = makeRow({ title: '月相观测', subject: '天文', bvid: 'BV1aa411c7m1' })
  await seedNotes(vaultPath, stateDir, [first, second])
  const api = await boot()
  const layouts = ['structured', 'flat']
  const path = (subject, layout) => manualNoteRelPath({ noteRoot, subject, layout })
  for (const layout of layouts) {
    assert.ok(api.setNoteLayout(layout).ok)
    assert.ok((await api.rebuildKnowledgePages()).ok)
  }
  const merge = async args => {
    const { token } = await api.study.write('subject-merge', args)
    assert.ok(token)
    assert.ok((await api.study.write('subject-merge', { ...args, token, apply: true })).ok)
  }
  const check = async merged => {
    for (const layout of layouts) {
      const read = async subject => inspectAutoBlock(await readFile(join(vaultPath, path(subject, layout)), 'utf8')).body
      const source = await read(first.subject)
      const target = await read(second.subject)
      assert.equal(source.includes('暂无视频'), merged)
      assert.equal(source.includes(first.title), !merged)
      assert.equal(target.includes(first.title), merged)
      assert.ok(target.includes(second.title))
    }
  }
  await merge({ from: first.subject, to: second.subject })
  await check(true)
  await merge({ undo: true })
  await check(false)

  const rel = path(first.subject, 'structured')
  const original = await readFile(join(vaultPath, rel), 'utf8')
  const wrong = original.replace(/^subject:.*$/m, 'subject: 天文')
  await writeFile(join(vaultPath, rel), wrong)
  await api.study.write('remove', { notePath: first.notePath })
  for (const manualSubjects of [[], [second.subject]]) {
    await api.rebuildKnowledgePages({ manualSubjects })
    const issues = (await api.getStatus()).pageIssues
    assert.deepEqual(issues.map(i => [i.relPath, i.code, i.subject]), [[rel, 'auto-manual-owner', first.subject]])
    assert.equal(await readFile(join(vaultPath, rel), 'utf8'), wrong)
  }
  await writeFile(join(vaultPath, rel), original)
  await api.rebuildKnowledgePages({ manualSubjects: [first.subject] })
  assert.ok(!(await api.getStatus()).pageIssues?.length)
  assert.match(await readFile(join(vaultPath, rel), 'utf8'), /暂无视频/)
})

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
  const stateAfterDelete = JSON.parse(await readFile(join(f.stateDir, 'state.json'), 'utf8'))
  assert.equal(stateAfterDelete.subjects['地理'].videos.some(v => v.notePath === rowA.notePath), false)
  assert.equal(stateAfterDelete.seen['bvid:BV1cc411c7m1'].reason, 'user-ignored')

  // 重启全新引擎，验证档案完整可写
  const api2 = await f.boot()
  const status = await api2.getStatus()
  assert.equal(status.readOnly, false)
  assert.equal(api2.storage.status().mode, 'writer')
  const stateAfterRestart = JSON.parse(await readFile(join(f.stateDir, 'state.json'), 'utf8'))
  assert.equal(stateAfterRestart.subjects['地理'].videos.some(v => v.notePath === rowA.notePath), false)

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
  assert.equal(api2.storage.status().cleanableMissingCount, 0)
  assert.equal(api2.storage.status().hasUnregisteredNotes, false)

  const missingInfo = await api2.storage.missingNotes()
  assert.equal(missingInfo.canReconcile, true)
  assert.equal(missingInfo.hasUnregisteredNotes, false)
  assert.equal(missingInfo.missing.length, 1)
  assert.equal(missingInfo.missing[0].notePath, rowA.notePath)
  assert.equal(missingInfo.missing[0].canClean, true)
  assert.equal(missingInfo.missing[0].transcriptExists, true)

  // 一键确认清理
  assert.equal(api2.storage.status().cleanableMissingCount, 1)
  const reconciled = await api2.storage.reconcileDeleted([rowA.notePath], missingInfo.token)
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

test('传统外部清理保留未登记原文保护，不因目标缺失而清掉字幕', async t => {
  const f = await makeFixture(t)
  const row = makeRow({ title: '未登记保护', bvid: 'BV1oo411c7m9' })
  await seedNotes(f.vaultPath, f.stateDir, [row])
  const api = await f.boot()
  await rm(join(f.vaultPath, row.notePath))
  const extra = noteRoot + '/笔记/地理/用户新文件.md'
  await mkdir(dirname(join(f.vaultPath, extra)), { recursive: true })
  await writeFile(join(f.vaultPath, extra), '# 用户新文件\n')
  const info = await api.storage.missingNotes()
  assert.equal(info.hasUnregisteredNotes, true)
  await assert.rejects(api.storage.reconcileDeleted([row.notePath]), /未登记|重命名/)
  assert.equal(existsSync(join(f.vaultPath, row.transcriptPath)), true)
  assert.equal(existsSync(join(f.vaultPath, extra)), true)
})

test('平铺布局的未登记视频原文同样关闭外部清理入口', async t => {
  const f = await makeFixture(t)
  const row = makeRow({ title: '平铺缺失保护', bvid: 'BV1oo411c7m8' })
  await seedNotes(f.vaultPath, f.stateDir, [row])
  const api = await f.boot({ noteLayout: 'flat' })
  await rm(join(f.vaultPath, row.notePath))
  const extra = noteRoot + '/其它学科/未登记平铺视频.md'
  await mkdir(dirname(join(f.vaultPath, extra)), { recursive: true })
  await writeFile(join(f.vaultPath, extra), renderVideoNoteV5({
    ...row,
    notePath: extra,
    title: '未登记平铺视频',
    noteRoot,
    reviewCards: [{ question: '问题', answer: '答案' }],
  }))
  const info = await api.storage.missingNotes()
  assert.equal(info.hasUnregisteredNotes, true)
  assert.equal(info.canReconcile, false)
  await assert.rejects(api.storage.reconcileDeleted([row.notePath]), /未登记|重命名/)
  assert.equal(existsSync(join(f.vaultPath, row.transcriptPath)), true)
  assert.equal(existsSync(join(f.vaultPath, extra)), true)
})

test('外部清理混合批次有一篇改名候选时整批停止', async t => {
  const f = await makeFixture(t)
  const rowA = makeRow({ title: '混合候选', bvid: 'BV1oo411c7m6' })
  const rowB = makeRow({ title: '混合真删', bvid: 'BV1oo411c7m7' })
  await seedNotes(f.vaultPath, f.stateDir, [rowA, rowB])
  const api1 = await f.boot()
  await enableArchive(api1)
  const textA = await readFile(join(f.vaultPath, rowA.notePath), 'utf8')
  await rm(join(f.vaultPath, rowA.notePath))
  await rm(join(f.vaultPath, rowB.notePath))
  const candidate = noteRoot + '/笔记/地理/混合候选-新名.md'
  await mkdir(dirname(join(f.vaultPath, candidate)), { recursive: true })
  await writeFile(join(f.vaultPath, candidate), textA)
  const api2 = await f.boot()
  const info = await api2.storage.missingNotes()
  assert.equal(info.missing.length, 2)
  assert.equal(info.canReconcile, false)
  await assert.rejects(api2.storage.reconcileDeleted([rowA.notePath, rowB.notePath]), /改名|移动|候选|重新核对/)
  assert.equal(existsSync(join(f.vaultPath, rowA.transcriptPath)), true)
  assert.equal(existsSync(join(f.vaultPath, rowB.transcriptPath)), true)
  assert.equal(existsSync(join(f.vaultPath, candidate)), true)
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

  const unbound = await srv2.post('/api/storage/reconcile-deleted', { notePaths: [rowC.notePath], confirmed: true })
  assert.equal(unbound.status, 409)
  assert.equal(unbound.data.code, 'storage-confirmation-expired')
  assert.ok(existsSync(join(f.vaultPath, rowC.transcriptPath)))
  const checked = await srv2.get('/api/storage/missing-notes')
  const rec = await srv2.post('/api/storage/reconcile-deleted', { notePaths: [rowC.notePath], confirmed: true, token: checked.data.token })
  assert.equal(rec.status, 200)
  assert.equal(rec.data.ok, true)
  assert.equal(rec.data.mode, 'writer')

  const stAfter = await srv2.get('/api/status')
  assert.equal(stAfter.data.status.readOnly, false)
  assert.equal(stAfter.data.storage.missingNotesCount, 0)
})

test('普通删除：登记原文改名后停止，不把缺失当作已删除（传统模式）', async t => {
  const f = await makeFixture(t)
  const row = makeRow({ title: '改名保护-传统', bvid: 'BV1aa411c7m1' })
  await seedNotes(f.vaultPath, f.stateDir, [row])
  const api = await f.boot()
  const original = await readFile(join(f.vaultPath, row.notePath), 'utf8')
  const movedPath = noteRoot + '/地理/改名保护-传统-新名.md'
  await rm(join(f.vaultPath, row.notePath))
  await mkdir(dirname(join(f.vaultPath, movedPath)), { recursive: true })
  await writeFile(join(f.vaultPath, movedPath), original)

  await assert.rejects(
    api.study.write('delete', { notePath: row.notePath }),
    error => error.code === 'note-moved' && error.statusCode === 409 && error.candidates?.includes(movedPath)
  )
  assert.equal(await readFile(join(f.vaultPath, movedPath), 'utf8'), original)
  assert.equal(existsSync(join(f.vaultPath, row.transcriptPath)), true)
  const state = JSON.parse(await readFile(join(f.stateDir, 'state.json'), 'utf8'))
  assert.equal(state.subjects.地理.videos.length, 1)
  assert.equal(state.seen['bvid:BV1aa411c7m1'].ignored, undefined)
})

test('普通删除：已移出笔记移动到库内其他目录后同样停止（学习档案）', async t => {
  const f = await makeFixture(t)
  const row = makeRow({ title: '改名保护-移出', bvid: 'BV1bb411c7m2' })
  await seedNotes(f.vaultPath, f.stateDir, [row])
  const api = await f.boot()
  await enableArchive(api)
  await api.study.write('remove', { notePath: row.notePath })
  const original = await readFile(join(f.vaultPath, row.notePath), 'utf8')
  const movedPath = '其它资料/跨目录-改名保护.md'
  await rm(join(f.vaultPath, row.notePath))
  await mkdir(dirname(join(f.vaultPath, movedPath)), { recursive: true })
  await writeFile(join(f.vaultPath, movedPath), original)

  await assert.rejects(
    api.study.write('delete', { notePath: row.notePath }),
    error => error.code === 'note-moved' && error.statusCode === 409 && error.candidates?.includes(movedPath)
  )
  assert.equal(await readFile(join(f.vaultPath, movedPath), 'utf8'), original)
  assert.equal(existsSync(join(f.vaultPath, row.transcriptPath)), true)
  const status = await api.getStatus()
  assert.equal(status.readOnly, false)
})

test('B站 P2 改名文件缺少分 P 时不回填登记值，仍按身份候选拦截删除', async t => {
  const f = await makeFixture(t)
  const row = makeRow({ title: '缺分P保护', bvid: 'BV1cc411c7m8', page: 2 })
  await seedNotes(f.vaultPath, f.stateDir, [row])
  const api = await f.boot()
  const original = await readFile(join(f.vaultPath, row.notePath), 'utf8')
  const candidate = noteRoot + '/地理/缺分P保护-新名.md'
  await rm(join(f.vaultPath, row.notePath))
  await mkdir(dirname(join(f.vaultPath, candidate)), { recursive: true })
  // 模拟外部改名后丢失文件自身的分 P 元数据。候选扫描不能拿登记行的 P2 补回。
  const changed = patchSeenMeta(original, { page: undefined }).text
  assert.doesNotMatch(changed, /"page"/)
  await writeFile(join(f.vaultPath, candidate), changed)

  await assert.rejects(
    api.study.write('delete', { notePath: row.notePath }),
    error => error.code === 'note-moved' && error.statusCode === 409 && error.candidates?.includes(candidate)
  )
  assert.equal(existsSync(join(f.vaultPath, row.transcriptPath)), true)
  assert.equal(await readFile(join(f.vaultPath, candidate), 'utf8'), changed)
})

test('外部清理：同库管理根目录外发现同身份改名时拒绝清理，且候选路径可解释', async t => {
  for (const archive of [false, true]) {
    const f = await makeFixture(t)
    const row = makeRow({ title: archive ? '外部改名-档案' : '外部改名-传统', bvid: archive ? 'BV1dd411c7m4' : 'BV1cc411c7m3' })
    await seedNotes(f.vaultPath, f.stateDir, [row])
    const api1 = await f.boot()
    if (archive) await enableArchive(api1)
    const original = await readFile(join(f.vaultPath, row.notePath), 'utf8')
    const candidate = archive ? '库外资料/改名后的原文.md' : '根目录改名原文.md'
    await rm(join(f.vaultPath, row.notePath))
    await mkdir(dirname(join(f.vaultPath, candidate)), { recursive: true })
    await writeFile(join(f.vaultPath, candidate), original)
    const api2 = await f.boot()
    const info = await api2.storage.missingNotes()
    assert.equal(info.missing.length, 1)
    assert.equal(info.missing[0].canClean, false)
    assert.deepEqual(info.missing[0].candidates, [candidate])
    assert.equal(info.canReconcile, false)
    await assert.rejects(api2.storage.reconcileDeleted([row.notePath]), /改名|移动|候选|重新核对/)
    assert.equal(existsSync(join(f.vaultPath, row.transcriptPath)), true)
    assert.equal(existsSync(join(f.vaultPath, candidate)), true)
  }
})

test('外部清理：预览后出现新路径或多个同身份副本时，提交前整批停止', async t => {
  const f = await makeFixture(t)
  const row = makeRow({ title: '确认过期', bvid: 'BV1ee411c7m5' })
  await seedNotes(f.vaultPath, f.stateDir, [row])
  const api1 = await f.boot()
  await enableArchive(api1)
  await rm(join(f.vaultPath, row.notePath))
  const api2 = await f.boot()
  const first = await api2.storage.missingNotes()
  assert.equal(first.canReconcile, true)
  const original = await readFile(join(f.vaultPath, row.transcriptPath), 'utf8')
  const one = '稍后出现/原文一.md'
  const two = '稍后出现/原文二.md'
  const noteText = renderVideoNoteV5({ ...row, noteRoot, reviewCards: [{ question: '问题', answer: '答案' }] })
  await mkdir(dirname(join(f.vaultPath, one)), { recursive: true })
  await writeFile(join(f.vaultPath, one), noteText)
  await writeFile(join(f.vaultPath, two), noteText)
  await assert.rejects(api2.storage.reconcileDeleted([row.notePath]), /改名|移动|候选|重新核对/)
  assert.equal(await readFile(join(f.vaultPath, row.transcriptPath), 'utf8'), original)
  assert.equal(existsSync(join(f.vaultPath, one)), true)
  assert.equal(existsSync(join(f.vaultPath, two)), true)
})

for (const archive of [false, true]) {
  const mode = archive ? '档案' : '旧库'
  test(mode + ' · 自定义根目录的平铺原文移到资料区或库外层，不能当成派生页或缺失', async t => {
    const f = await makeFixture(t)
    const root = '我的收藏/精读'
    const row = makeRow({ title: '地貌考察', source: 'youtube' })
    row.notePath = root + '/地理/地貌考察.md'
    row.transcriptPath = row.transcriptPath.replace(noteRoot, root)
    await seedNotes(f.vaultPath, f.stateDir, [row])
    const api = await f.boot({ noteRoot: root, noteLayout: 'flat' })
    if (archive) await enableArchive(api)
    const original = await readFile(join(f.vaultPath, row.notePath))
    const transcript = await readFile(join(f.vaultPath, row.transcriptPath))
    const registration = await readFile(join(f.stateDir, 'state.json'))
    let from = row.notePath
    for (const into of [root + '/资料/手册/临时.md', root + '/资料/字幕/临时.md', root + '/临时.md',
      root + '/其它学科/临时.md', '随手记/临时.md', '临时.md']) {
      await mkdir(dirname(join(f.vaultPath, into)), { recursive: true })
      await rename(join(f.vaultPath, from), join(f.vaultPath, into))
      from = into
      const report = await api.storage.missingNotes()
      assert.equal(report.canReconcile, false, into)
      assert.equal(report.missing[0].canClean, false)
      assert.deepEqual(report.missing[0].candidates, [into])
      assert.equal(api.storage.status().cleanableMissingCount, 0)
      assert.equal(JSON.stringify(report).includes('核心摘要'), false)
      await assert.rejects(api.storage.reconcileDeleted([row.notePath]), /改名|移动|重命名/)
      await assert.rejects(api.study.write('delete', { notePath: row.notePath }), { code: 'note-moved' })
      assert.deepEqual(await readFile(join(f.vaultPath, into)), original)
      assert.deepEqual(await readFile(join(f.vaultPath, row.transcriptPath)), transcript)
      assert.deepEqual(await readFile(join(f.stateDir, 'state.json')), registration)
    }
  })

  test(mode + ' · 确认绑定本次预览，字幕变动、原件恢复、批次备份后出现新路径均保留全部登记', async t => {
    const f = await makeFixture(t)
    const rows = [makeRow({ title: '第一课' }), makeRow({ title: '第二课', bvid: 'BV1xx411c7mE' })]
    await seedNotes(f.vaultPath, f.stateDir, rows)
    const original = await readFile(join(f.vaultPath, rows[1].notePath))
    let interrupt = false
    const api = await f.boot({ [Symbol.for('seen.test.fault')]: async point => {
      if (interrupt && point === 'reconcile-backed-up') await writeFile(join(f.vaultPath, '另存.md'), original)
    } })
    if (archive) await enableArchive(api)
    const paths = rows.map(row => row.notePath)
    const file = join(f.vaultPath, rows[1].transcriptPath)
    const first = join(f.vaultPath, rows[0].transcriptPath)
    const bytes = await readFile(first)
    const before = await readFile(join(f.stateDir, 'state.json'))
    for (const path of paths) await rm(join(f.vaultPath, path))
    const preview = await api.storage.missingNotes()
    assert.equal(preview.canReconcile, true)
    const changed = (await readFile(file, 'utf8')) + '\n后来补的字幕'
    await writeFile(file, changed)
    await assert.rejects(api.storage.reconcileDeleted(paths, preview.token), { code: 'storage-confirmation-expired' })
    const fresh = await api.storage.missingNotes()
    await writeFile(join(f.vaultPath, paths[1]), original)
    await assert.rejects(api.storage.reconcileDeleted(paths, fresh.token), { code: 'storage-confirmation-expired' })
    await rm(join(f.vaultPath, paths[1]))
    const last = await api.storage.missingNotes()
    interrupt = true
    await assert.rejects(api.storage.reconcileDeleted(paths, last.token), { code: 'storage-confirmation-expired' })
    assert.deepEqual(await readFile(join(f.vaultPath, '另存.md')), original)
    assert.deepEqual(await readFile(first), bytes)
    assert.equal(await readFile(file, 'utf8'), changed)
    assert.deepEqual(await readFile(join(f.stateDir, 'state.json')), before)
    assert.equal((await readdir(join(f.root, 'backups/deleted'))).length, 2)
  })

  test(mode + ' · 登记的同源另一篇不算改名，真实删除后不误设忽略，重启可预演', async t => {
    const f = await makeFixture(t)
    const a = makeRow({ title: '重复整理一', hasTranscript: false })
    const b = makeRow({ title: '重复整理二' })
    await seedNotes(f.vaultPath, f.stateDir, [a, b])
    const api = await f.boot()
    if (archive) await enableArchive(api)
    const saved = await readFile(join(f.vaultPath, b.notePath))
    await rm(join(f.vaultPath, a.notePath))
    const report = await api.storage.missingNotes()
    assert.equal(report.canReconcile, true)
    assert.deepEqual(report.missing[0].candidates, [])
    await api.storage.reconcileDeleted([a.notePath], report.token)
    const restart = await f.boot()
    assert.equal(restart.storage.status().mode, archive ? 'writer' : 'legacy')
    const after = JSON.parse(await readFile(join(f.stateDir, 'state.json')))
    assert.equal(after.seen['bvid:' + a.bvid].notePath, b.notePath)
    assert.deepEqual(await readFile(join(f.vaultPath, b.notePath)), saved)
    assert.equal((await previewStorage(f.options)).rehearsal.ok, true)
  })

  test(mode + ' · 字幕被占用或可见链接被改动，普通删除与外部清理都要拒绝', async t => {
    const f = await makeFixture(t)
    const row = makeRow({ title: '视频身份' })
    await seedNotes(f.vaultPath, f.stateDir, [row])
    const api = await f.boot()
    if (archive) await enableArchive(api)
    const note = join(f.vaultPath, row.notePath)
    const original = await readFile(note, 'utf8')
    const transcript = join(f.vaultPath, row.transcriptPath)
    await writeFile(note, original.replace(row.bvid, 'BV1xx411c7mF'))
    await assert.rejects(api.study.write('delete', { notePath: row.notePath }), { code: 'note-identity-conflict' })
    await writeFile(note, original)
    const wrong = renderTranscriptNote({ ...row, notePath: '别人的.md', transcript: '保留原样' })
    await writeFile(transcript, wrong)
    await assert.rejects(api.study.write('delete', { notePath: row.notePath }), { code: 'note-transcript-conflict' })
    await rm(note)
    const report = await api.storage.missingNotes()
    assert.equal(report.canReconcile, false)
    assert.equal(report.missing[0].reason, 'transcript-conflict')
    assert.equal(await readFile(transcript, 'utf8'), wrong)
    assert.equal(existsSync(join(f.root, 'backups/deleted')), false)
  })
}

test('读取不完整、符号链接、损坏的来源信息和同名不同源各自独立判断', async t => {
  const f = await makeFixture(t)
  const row = makeRow({ title: '原篇', source: 'douyin', videoId: '7380011223344556677' })
  row.url = 'https://www.douyin.com/video/' + row.videoId
  await seedNotes(f.vaultPath, f.stateDir, [row])
  const api = await f.boot()
  const note = join(f.vaultPath, row.notePath)
  const text = await readFile(note, 'utf8')
  const moved = join(f.vaultPath, '原篇.md')
  await rename(note, moved)
  assert.deepEqual((await api.storage.missingNotes()).missing[0].candidates, ['原篇.md'])
  await writeFile(moved, text.replace('<!-- seen-meta', '<!-- seen-meta\n错误'))
  assert.equal((await api.storage.missingNotes()).canReconcile, false)
  await writeFile(moved, renderVideoNoteV5(makeRow({ title: '原篇', source: 'youtube' })))
  const first = await api.storage.missingNotes()
  assert.equal(first.canReconcile, true)
  const broken = join(f.vaultPath, '无法解码.md')
  await writeFile(broken, Buffer.from([0xff]))
  assert.equal((await api.storage.missingNotes()).reason, 'scan-incomplete')
  await rename(broken, join(f.root, '隔离样本'))
  await symlink(f.stateDir, join(f.vaultPath, '不要跟随'))
  assert.equal((await api.storage.missingNotes()).reason, 'scan-incomplete')
  await assert.rejects(api.storage.reconcileDeleted([row.notePath], first.token), { code: 'note-scan-incomplete' })
  assert.ok(existsSync(join(f.vaultPath, row.transcriptPath)))
})

test('普通删除拒绝未标明分 P 的 P2、分 P 冲突、陈旧内容和改名后占用原路径的另一篇', async t => {
  const f = await makeFixture(t)
  const row = makeRow({ title: '第二集', page: 2 })
  await seedNotes(f.vaultPath, f.stateDir, [row])
  const api = await f.boot()
  const note = join(f.vaultPath, row.notePath)
  const original = await readFile(note, 'utf8')
  const sub = await readFile(join(f.vaultPath, row.transcriptPath))
  await assert.rejects(api.study.write('delete', { notePath: row.notePath, hash: 'stale' }), { code: 'note-changed' })
  for (const text of [patchSeenMeta(original, { page: undefined }).text,
    original.replace(row.url, row.url + '?p=3'), renderVideoNoteV5(makeRow({ title: row.title, bvid: 'BV1xx411c7mY' }))]) {
    await writeFile(note, text)
    await assert.rejects(api.study.write('delete', { notePath: row.notePath }), { code: 'note-identity-conflict' })
    assert.equal(await readFile(note, 'utf8'), text)
    assert.deepEqual(await readFile(join(f.vaultPath, row.transcriptPath)), sub)
  }
  assert.equal((await api.storage.missingNotes()).reason, 'present-note-conflict')
})

for (const archive of [false, true]) {
  test((archive ? '档案' : '旧库') + ' · 备份无法创建时两种删除均保留文件和登记', async t => {
    const f = await makeFixture(t)
    const row = makeRow({ title: '备份受阻' })
    await seedNotes(f.vaultPath, f.stateDir, [row])
    const api = await f.boot()
    if (archive) await enableArchive(api)
    await mkdir(join(f.root, 'backups'), { recursive: true })
    await writeFile(join(f.root, 'backups/deleted'), '占用备份目录')
    const note = join(f.vaultPath, row.notePath)
    const state = await readFile(join(f.stateDir, 'state.json'))
    const transcript = join(f.vaultPath, row.transcriptPath)
    const original = await readFile(note)
    const sub = await readFile(transcript)
    await assert.rejects(api.study.write('delete', { notePath: row.notePath }), { code: 'note-backup-failed' })
    assert.deepEqual(await readFile(note), original)
    await rename(note, join(f.root, '移到库外.md'))
    const preview = await api.storage.missingNotes()
    await assert.rejects(api.storage.reconcileDeleted([row.notePath], preview.token), { code: 'note-backup-failed' })
    assert.deepEqual(await readFile(transcript), sub)
    assert.deepEqual(await readFile(join(f.stateDir, 'state.json')), state)
  })

  test((archive ? '档案' : '旧库') + ' · 登记变化及旧确认不可复用，改名拦截后重启再放回可重新核对', async t => {
    const f = await makeFixture(t)
    const row = makeRow({ title: '回到原路径' })
    const other = makeRow({ title: '另一篇', bvid: 'BV1xx411c7mH' })
    await seedNotes(f.vaultPath, f.stateDir, [row, other])
    let api = await f.boot()
    if (archive) await enableArchive(api)
    const file = join(f.vaultPath, row.notePath)
    const out = join(f.root, '库外.md')
    const saved = join(f.vaultPath, '别名.md')
    await rename(file, out)
    const first = await api.storage.missingNotes()
    const latest = await api.storage.missingNotes()
    await assert.rejects(api.storage.reconcileDeleted([row.notePath], first.token), { code: 'storage-confirmation-expired' })
    await assert.rejects(api.storage.reconcileDeleted([row.notePath], latest.token), { code: 'storage-confirmation-expired' })
    const beforeChange = await api.storage.missingNotes()
    const fileState = join(f.stateDir, 'state.json')
    const raw = await readFile(fileState)
    const changed = JSON.parse(raw)
    changed.subjects.地理.videos[0].createdAt++
    await writeFile(fileState, JSON.stringify(changed))
    await assert.rejects(api.storage.reconcileDeleted([row.notePath], beforeChange.token), { code: 'storage-confirmation-expired' })
    await writeFile(fileState, raw)
    await rename(out, saved)
    await assert.rejects(api.study.write('delete', { notePath: row.notePath }), { code: 'note-moved' })
    api = await f.boot()
    const report = await api.storage.missingNotes()
    assert.equal(report.canReconcile, false)
    assert.deepEqual(report.missing[0].candidates, ['别名.md'])
    assert.ok(existsSync(join(f.vaultPath, row.transcriptPath)))
    await rename(saved, file)
    assert.equal((await api.storage.missingNotes()).missing.length, 0)
    api = await f.boot()
    assert.equal((await api.getStatus()).readOnly, false)
    assert.equal((await previewStorage(f.options)).rehearsal.ok, true)
  })
}

async function progressFixture(t, { flat = false, count = 2 } = {}) {
  const f = await makeFixture(t)
  const rows = ['山地', '河流', '海岸'].slice(0, count).map((title, i) =>
    makeRow({ title, bvid: 'BV1xx411c7m' + i }))
  if (flat) for (const row of rows) row.notePath = row.notePath.replace('/笔记/', '/')
  const state = await seedNotes(f.vaultPath, f.stateDir, rows)
  const file = join(f.stateDir, 'state.json')
  const inspect = async () => JSON.parse(await readFile(file, 'utf8'))
  const save = () => writeFile(file, JSON.stringify(state))
  const boot = (opts = {}) => f.boot({ noteLayout: flat ? 'flat' : 'structured', ...opts })
  const notes = await Promise.all(rows.map(async row => {
    const { notePath } = row
    const file = join(f.vaultPath, notePath)
    const text = await readFile(file, 'utf8')
    const { cardId } = readCards(text, row)[0]
    const outside = join(f.root, row.title + '.md')
    return { notePath, file, text, cardId, args: { notePath, cardId }, transcript: join(f.vaultPath, row.transcriptPath),
      takeOut: () => rename(file, outside), putBack: () => rename(outside, file) }
  }))
  return { ...f, rows, notes, state, file, inspect, save, boot }
}

const oldMark = () => ({ revision: 1, attempts: 0, pin: true, lastAction: 'pin' })

for (const actions of [['pin'], ['skip'], ['pause'], ['pin', 'unpin'], ['pause', 'resume']]) {
  test('旧库 · ' + actions.join(' → ') + ' 后外部清理，重启仍可启用档案', async t => {
    const f = await progressFixture(t, { flat: actions.length === 2 })
    const [a, b] = f.notes
    const api = await f.boot()
    for (const [revision, rating] of actions.entries())
      await api.study.write('grade', { ...a.args, rating, revision })
    await api.study.write('grade', { ...b.args, rating: 'easy', revision: 0 })
    const { learning } = await f.inspect()
    assert.equal((await previewStorage(f.options)).rehearsal.ok, true)
    await a.takeOut()
    const report = await api.storage.missingNotes()
    assert.ok(report.canReconcile && report.token)
    const result = await api.storage.reconcileDeleted([a.notePath], report.token)
    assert.equal(result.transcriptDeletedCount, 1)
    const next = await f.boot()
    const saved = (await f.inspect()).learning
    assert.deepEqual(saved.cards, { [b.cardId]: learning.cards[b.cardId] })
    assert.deepEqual(saved.sessions, learning.sessions)
    assert.equal((await previewStorage(f.options)).rehearsal.ok, true)
    await enableArchive(next)
    assert.equal((await f.boot()).storage.status().mode, 'writer')
    assert.equal((await previewStorage(f.options)).rehearsal.ok, true)
  })
}

test('旧库 · 无路径旧标记无法反查时整批停止，恢复含原题的原文后可正常删除', async t => {
  const f = await progressFixture(t, { count: 3 })
  const [a, b, c] = f.notes
  f.state.learning.cards = { [a.cardId]: oldMark(), [c.cardId]: oldMark() }
  await f.save()
  const api = await f.boot()
  await api.study.write('remove', { notePath: a.notePath })
  const before = await readFile(f.file)
  const subs = await Promise.all([a, b].map(n => readFile(n.transcript)))
  await a.takeOut()
  await b.takeOut()
  const report = await api.storage.missingNotes()
  assert.equal(report.reason, 'card-progress-conflict')
  assert.equal(report.canReconcile, false)
  assert.equal(report.token, undefined)
  assert.equal(report.missing.length, 2)
  assert.ok(report.missing.every(item => !item.canClean))
  assert.equal(api.storage.status().cleanableMissingCount, 0)
  assert.ok(!JSON.stringify(report).includes(a.cardId))
  for (const paths of [[b.notePath], [a.notePath, b.notePath]])
    await assert.rejects(api.storage.reconcileDeleted(paths), { statusCode: 409, code: 'card-progress-conflict' })
  assert.deepEqual(await readFile(f.file), before)
  assert.deepEqual(await Promise.all([a, b].map(n => readFile(n.transcript))), subs)
  assert.equal(existsSync(join(f.root, 'backups/deleted')), false)
  await a.putBack()
  const next = await api.storage.missingNotes()
  assert.ok(next.canReconcile)
  await api.storage.reconcileDeleted([b.notePath], next.token)
  assert.deepEqual((await f.inspect()).learning.cards, f.state.learning.cards)
  assert.equal((await previewStorage(f.options)).rehearsal.ok, true)
  await api.study.write('delete', { notePath: a.notePath })
  assert.deepEqual((await f.inspect()).learning.cards, { [c.cardId]: oldMark() })
  assert.ok((await (await f.boot()).storage.prepare('enable')).token)
})

test('旧库 · 原题已改、路径与其他笔记矛盾或答题次数与历史不符时不清理', async t => {
  for (const problem of ['改题', '错指目标', '错指他篇', '缺少历史']) {
    const f = await progressFixture(t)
    const [a, b] = f.notes
    const progress = oldMark()
    const id = problem === '错指目标' ? b.cardId : a.cardId
    if (problem === '改题') await writeFile(a.file, a.text.replace('标准答案', '已修改的答案'))
    if (problem === '错指目标') progress.notePath = a.notePath
    if (problem === '错指他篇') progress.notePath = b.notePath
    if (problem === '缺少历史') Object.assign(progress, { notePath: a.notePath, attempts: 1 })
    f.state.learning.cards = { [id]: progress }
    await f.save()
    const api = await f.boot()
    const original = await readFile(a.file)
    const before = await readFile(f.file)
    const transcript = await readFile(a.transcript)
    await assert.rejects(api.study.write('delete', { notePath: a.notePath }), { code: 'card-progress-conflict' }, problem)
    assert.deepEqual(await readFile(a.file), original)
    await a.takeOut()
    const report = await api.storage.missingNotes()
    assert.equal(report.reason, 'card-progress-conflict', problem)
    await assert.rejects(api.storage.reconcileDeleted([a.notePath]), { code: 'card-progress-conflict' })
    assert.deepEqual(await readFile(a.transcript), transcript)
    assert.deepEqual(await readFile(f.file), before)
    assert.equal(existsSync(join(f.root, 'backups/deleted')), false)
    f.stop()
  }
})

test('旧库 · 预览后或备份后在场原题变动，旧确认不能清理字幕和登记', async t => {
  const f = await progressFixture(t)
  const [a, b] = f.notes
  f.state.learning.cards = { [b.cardId]: oldMark() }
  await f.save()
  const change = () => writeFile(b.file, b.text.replace('标准答案', '已修改的答案'))
  const api = await f.boot({ [Symbol.for('seen.test.fault')]: async point => {
    if (point === 'reconcile-backed-up') await change()
  } })
  await a.takeOut()
  const before = await readFile(f.file)
  const transcript = await readFile(a.transcript)
  for (const early of [true, false]) {
    await writeFile(b.file, b.text)
    const report = await api.storage.missingNotes()
    assert.ok(report.token)
    if (early) await change()
    await assert.rejects(api.storage.reconcileDeleted([a.notePath], report.token), { code: 'storage-confirmation-expired' })
    assert.equal((await api.storage.missingNotes()).reason, 'card-progress-conflict')
    assert.deepEqual(await readFile(f.file), before)
    assert.deepEqual(await readFile(a.transcript), transcript)
  }
})

test('旧库 · 无关笔记暂时缺失不阻止可核实的普通删除，保留另一篇的旧标记', async t => {
  const f = await progressFixture(t, { count: 3 })
  const [a, b, c] = f.notes
  f.state.learning.cards = { [a.cardId]: oldMark(), [c.cardId]: oldMark() }
  await f.save()
  const api = await f.boot()
  await b.takeOut()
  await api.study.write('delete', { notePath: a.notePath })
  assert.deepEqual((await f.inspect()).learning.cards, { [c.cardId]: oldMark() })
  assert.ok(existsSync(b.transcript))
  await b.putBack()
  assert.ok((await previewStorage(f.options)).rehearsal.ok)
})

test('旧库 · 只凭路径不能清理缺少有效卡片编号或仍有答题痕迹的进度', async t => {
  for (const invalid of ['无效编号', '答题痕迹']) {
    const f = await progressFixture(t)
    const [a] = f.notes
    const id = invalid === '无效编号' ? 'unknown' : a.cardId
    const entry = { ...oldMark(), notePath: a.notePath }
    if (invalid === '答题痕迹') entry.lastAction = 'hard'
    f.state.learning.cards = { [id]: entry }
    await f.save()
    const api = await f.boot()
    await a.takeOut()
    const report = await api.storage.missingNotes()
    assert.equal(report.reason, 'card-progress-conflict')
    assert.equal(report.token, undefined)
    assert.deepEqual((await f.inspect()).learning.cards, f.state.learning.cards)
    assert.ok(existsSync(a.transcript))
    f.stop()
  }
})

test('HTTP · 无路径旧标记关闭确认入口且后端拒绝清理，恢复后再标记可完成核对', async t => {
  const f = await progressFixture(t)
  const [a] = f.notes
  f.state.learning.cards = { [a.cardId]: oldMark() }
  await f.save()
  const srv = await startHttpServer(t, f)
  await srv.get('/api/status')
  await a.takeOut()
  const check = () => srv.get('/api/storage/missing-notes')
  const submit = token => srv.post('/api/storage/reconcile-deleted', { notePaths: [a.notePath], confirmed: true, token })
  const blocked = await check()
  assert.equal(blocked.data.reason, 'card-progress-conflict')
  assert.equal(blocked.data.token, undefined)
  const refusal = await submit()
  assert.equal(refusal.status, 409)
  assert.equal(refusal.data.code, 'card-progress-conflict')
  assert.match(refusal.data.error, /恢复/)
  assert.ok(!JSON.stringify([blocked.data, refusal.data]).includes(a.cardId))
  assert.ok(existsSync(a.transcript))
  await a.putBack()
  const updated = await srv.post('/api/reviews', { ...a.args, rating: 'unpin', revision: 1 })
  assert.equal(updated.status, 200)
  assert.equal(updated.data.result.notePath, a.notePath)
  await a.takeOut()
  const report = await check()
  assert.ok(report.data.token)
  assert.equal((await submit(report.data.token)).status, 200)
  assert.equal((await srv.get('/api/storage/preview')).data.rehearsal.ok, true)
  assert.equal((await srv.post('/api/storage/prepare', { action: 'enable' })).status, 200)
})

test('档案 · 旧标记原本没有路径，已建立的档案归属仍可保护其他卡片', async t => {
  const f = await progressFixture(t)
  const [a, b] = f.notes
  f.state.learning.cards = { [a.cardId]: oldMark(), [b.cardId]: oldMark() }
  await f.save()
  const api = await f.boot()
  await enableArchive(api)
  await a.takeOut()
  const report = await api.storage.missingNotes()
  await api.storage.reconcileDeleted([a.notePath], report.token)
  assert.equal((await f.boot()).storage.status().mode, 'writer')
  assert.deepEqual((await f.inspect()).learning.cards, { [b.cardId]: oldMark() })
  assert.ok((await previewStorage(f.options)).rehearsal.ok)
})

test('档案两种删除在事务各步骤中断后，重启能恢复写入和通过预演', async t => {
  for (const action of ['delete', 'reconcile']) {
    for (const point of ['after-pending', 'after-volume', 'after-manifest', 'after-device']) {
      const f = await makeFixture(t)
      const row = makeRow({ title: '中断恢复' })
      const other = makeRow({ title: '保留样本', bvid: 'BV1xx411c7mS' })
      await seedNotes(f.vaultPath, f.stateDir, [row, other])
      let armed = false, hit = false
      const api = await f.boot({ [Symbol.for('seen.test.fault')](stage) {
        if (armed && stage === point) {
          hit = true
          throw new Error('模拟事务中断')
        }
      } })
      await enableArchive(api)
      armed = true
      if (action === 'delete') {
        await assert.rejects(api.study.write('delete', { notePath: row.notePath }), /模拟事务中断/)
      } else {
        await rename(join(f.vaultPath, row.notePath), join(f.root, '库外.md'))
        const preview = await api.storage.missingNotes()
        await assert.rejects(api.storage.reconcileDeleted([row.notePath], preview.token), { code: 'storage-reconcile-interrupted' })
      }
      assert.ok(hit, action + ' ' + point)
      f.stop()
      const restart = await f.boot()
      assert.equal(restart.storage.status().mode, 'writer')
      assert.equal(restart.getHistory().length, 1)
      assert.equal(existsSync(join(f.vaultPath, row.transcriptPath)), false)
      assert.equal((await previewStorage(f.options)).rehearsal.ok, true)
      f.stop()
    }
  }
})
