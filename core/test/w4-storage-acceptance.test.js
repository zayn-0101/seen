import test from 'node:test'
import assert from 'node:assert/strict'
import { access, chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply } from '../lib/index.js'
import { renderVideoNoteV5 } from '../lib/render.js'
import { renderTranscriptNote } from '../lib/transcript-note.js'
import { readCards } from '../lib/note-versions.js'
import { previewStorage } from '../lib/storage-preview.js'
import { storageIO } from '../lib/storage-io.js'
import { readJournal } from '../lib/learning-journal.js'
import { loadState } from '../lib/state.js'
import { buildHistoryFromState } from '../lib/rebuild.js'

const noteRoot = '我的笔记'
const notePath = noteRoot + '/笔记/地理/经度.md'
const FAULT = Symbol.for('seen.test.fault')

// W4.1-A 使用独占临时目录，所有启动都登记 ctx.effect 的释放函数，结束时恢复权限并清理。
async function w4Fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'seen-w4-c-'))
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  await mkdir(join(vaultPath, noteRoot, '笔记', '地理'), { recursive: true })
  await mkdir(stateDir)
  const mode = (await stat(stateDir)).mode & 0o777
  const options = { vaultPath, noteRoot, stateDir, exposeController: true, autoStart: false, enableMnemon: false }
  const disposers = []
  const f = {
    root, vaultPath, stateDir, noteRoot, mode, options,
    async disposeAll() {
      while (disposers.length) {
        const dispose = disposers.pop()
        await dispose()
      }
    },
    async boot(opts = {}) {
      const api = apply({
        effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
        tools: { register: () => () => {} },
        llm: { listProviders: () => [] },
      }, { ...options, ...opts })
      await api.ready
      return api
    },
  }
  t.after(async () => {
    try { await chmod(stateDir, mode) } catch {}
    await f.disposeAll()
    await rm(root, { recursive: true, force: true })
  })
  return f
}

function makeSeed() {
  const createdAt = Date.parse('2025-12-31T11:00:00+08:00')
  const row = {
    subject: '地理', notePath, title: '经度', source: 'youtube', videoId: 'Journey0000',
    url: 'https://www.youtube.com/watch?v=Journey0000', createdAt, quality: 5,
    transcriptPath: noteRoot + '/资料/字幕/经度.md', contentQuality: 'full', summary: '从地方时推算经度。',
    review: { due: '2026-01-07', interval: 7, ease: 2.5, reps: 2, lastAt: createdAt },
    contentTypeLocked: true,
  }
  const text = renderVideoNoteV5({ ...row, noteRoot, reviewCards: [
    { question: '一小时是多少度？', answer: '十五度' },
    { question: '使用什么工具？', answer: '航海钟' },
  ] })
  const documents = new Map([
    [notePath, text],
    [row.transcriptPath, renderTranscriptNote({ ...row, transcript: '字幕原文' })],
  ])
  const state = { version: 2, subjects: { 地理: { videos: [row] } }, learning: {}, removed: {}, subjectAliases: {}, seen: {} }
  return { row, text, documents, state }
}

async function installFiles(f, documents) {
  for (const [path, text] of documents) {
    const target = join(f.vaultPath, path)
    await mkdir(join(target, '..'), { recursive: true })
    await writeFile(target, text)
  }
}

function offline(t) {
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => { calls++; throw new Error('隔离验收测试禁止联网') }
  t.after(() => {
    if (original === undefined) delete globalThis.fetch
    else globalThis.fetch = original
  })
  return { calls: () => calls }
}

const REGISTRATION_FIELDS = [
  'subject', 'notePath', 'transcriptPath', 'source', 'videoId', 'url', 'title', 'createdAt',
  'quality', 'contentTypeLocked', 'review', 'keywords', 'concepts', 'tags', 'noteTags',
  'contentType', 'contentTypeSource', 'category', 'duration', 'publishedAt', 'status', 'cid', 'page', 'bvid',
  'typeConfidence', 'summary',
]

function registrations(history) {
  return history.map(row => {
    const out = {}
    for (const key of REGISTRATION_FIELDS) out[key] = row[key] ?? null
    return out
  }).sort((a, b) => String(a.notePath).localeCompare(String(b.notePath)))
}

function progressView(state) {
  const learning = state?.learning || {}
  return {
    cards: learning.cards || {},
    sessions: learning.sessions || [],
    notes: learning.notes || {},
    day: learning.day ?? null,
    current: learning.current ?? null,
    seenDay: learning.seenDay ?? null,
    lastRecent: learning.lastRecent ?? null,
  }
}

function stateView(state) {
  return {
    version: state.version ?? null,
    learning: progressView(state),
    aliases: state.subjectAliases || {},
    merge: state.subjectMerge ?? null,
    removed: state.removed || {},
    registrations: registrations(buildHistoryFromState(state)),
  }
}

async function journalState(f) {
  return readJournal(await storageIO(f).scan()).state
}

// 本机备份只留在本机 stateDir，不属于只复制 vault 的换机内容。
function comparableCounts(report) {
  const { backups, matchingBackups, ...rest } = report.counts
  return rest
}

test('W4.1-A A→B→C 只复制库也逐项一致，B 接管后新增进度可由 C 离线读回，旧 A 写入被拒', async t => {
  const net = offline(t)
  const seed = makeSeed()
  const a = await w4Fixture(t)
  await installFiles(a, seed.documents)
  await writeFile(join(a.stateDir, 'state.json'), JSON.stringify(seed.state))
  const apiA = await a.boot()
  assert.equal(apiA.storage.status().mode, 'legacy')
  await apiA.storage.confirm((await apiA.storage.prepare('enable')).token)
  assert.equal(apiA.storage.status().mode, 'writer')

  const deckA0 = await apiA.study.read('cards', { all: '1' })
  assert.equal(deckA0.cards.length, 2)
  const one = deckA0.cards.find(c => c.question === '一小时是多少度？')
  const two = deckA0.cards.find(c => c.question === '使用什么工具？')
  await apiA.study.write('grade', { notePath, cardId: one.cardId, revision: one.revision, rating: 'easy', operationId: 'w4-a-grade-1' })
  await apiA.study.write('grade', { notePath, cardId: two.cardId, revision: two.revision, rating: 'hard', operationId: 'w4-a-grade-2' })
  await apiA.study.write('feedback', { notePath, action: 'open', operationId: 'w4-a-open-1' })
  await apiA.study.write('feedback', { notePath, action: 'star', operationId: 'w4-a-star-1' })

  const stateA = loadState(join(a.stateDir, 'state.json'), { strict: true })
  const historyA = apiA.getHistory()
  const cardsA = await apiA.study.read('cards', { all: '1' })
  const progressA = progressView(stateA)
  assert.equal(progressA.sessions.length, 2)
  assert.equal(Object.keys(progressA.cards).length, 2)
  const reportA = await previewStorage(a)
  assert.equal(reportA.rehearsal.ok, true)
  assert.equal(reportA.rehearsal.v2Compatible, true)
  assert.equal(reportA.counts.sessions, 2)

  const b = await w4Fixture(t)
  assert.deepEqual(await readdir(b.stateDir), [])
  await cp(a.vaultPath, b.vaultPath, { recursive: true })
  const apiB = await b.boot()
  assert.equal(apiB.storage.status().mode, 'reader')
  assert.equal(apiB.isReadOnly(), true)
  assert.deepEqual(registrations(apiB.getHistory()), registrations(historyA))
  assert.deepEqual(await apiB.study.read('cards', { all: '1' }), cardsA)
  assert.deepEqual(progressView(await journalState(b)), progressA)
  const reportB = await previewStorage(b)
  assert.equal(reportB.rehearsal.ok, true)
  assert.deepEqual(comparableCounts(reportB), comparableCounts(reportA))

  await apiB.storage.confirm((await apiB.storage.prepare('takeover')).token)
  assert.equal(apiB.storage.status().mode, 'writer')
  assert.equal(apiB.isReadOnly(), false)
  const deckB = await apiB.study.read('cards', { all: '1' })
  assert.deepEqual(deckB, cardsA)
  const bOne = deckB.cards.find(c => c.question === '一小时是多少度？')
  await apiB.study.write('grade', { notePath, cardId: bOne.cardId, revision: bOne.revision, rating: 'easy', operationId: 'w4-b-grade-1' })
  const stateBFinal = loadState(join(b.stateDir, 'state.json'), { strict: true })
  const historyBFinal = apiB.getHistory()
  const cardsBFinal = await apiB.study.read('cards', { all: '1' })
  const progressBFinal = progressView(stateBFinal)
  assert.equal(progressBFinal.sessions.length, 3)
  assert.notDeepEqual(progressBFinal, progressA)

  const c = await w4Fixture(t)
  assert.deepEqual(await readdir(c.stateDir), [])
  await cp(b.vaultPath, c.vaultPath, { recursive: true })
  const apiC = await c.boot()
  assert.equal(apiC.storage.status().mode, 'reader')
  assert.equal(apiC.isReadOnly(), true)
  assert.deepEqual(registrations(apiC.getHistory()), registrations(historyBFinal))
  assert.deepEqual(await apiC.study.read('cards', { all: '1' }), cardsBFinal)
  assert.deepEqual(progressView(await journalState(c)), progressBFinal)

  await cp(b.vaultPath, a.vaultPath, { recursive: true })
  await assert.rejects(apiA.study.write('grade', { notePath, cardId: bOne.cardId, revision: bOne.revision + 1, rating: 'hard', operationId: 'w4-a-stale' }), /清单|设备|写入/)
  assert.equal(apiA.isReadOnly(), true)
  assert.equal(apiA.storage.status().mode, 'blocked')
  assert.equal(net.calls(), 0)
})

test('W4.1-A 档案与设备写入后本机 state.json 落盘失败：重启从 pending 恢复，不重复计分并清空 pending', async t => {
  const f = await w4Fixture(t)
  const seed = makeSeed()
  await installFiles(f, seed.documents)
  await writeFile(join(f.stateDir, 'state.json'), JSON.stringify(seed.state))
  let armed = false
  let deviceSeen = false
  let changed = false
  const fault = async (stage) => {
    if (armed && stage === 'after-device') {
      deviceSeen = true
      await chmod(f.stateDir, 0o555)
      changed = true
    }
  }
  const api = await f.boot({ [FAULT]: fault })
  await api.storage.confirm((await api.storage.prepare('enable')).token)
  assert.equal(api.storage.status().mode, 'writer')
  const statePath = join(f.stateDir, 'state.json')
  const beforeRaw = await readFile(statePath, 'utf8')
  const before = JSON.parse(beforeRaw)
  const beforeSessions = before.learning?.sessions?.length || 0
  const deck = await api.study.read('cards', { all: '1' })
  const target = deck.cards.find(c => c.question === '一小时是多少度？')
  const args = { notePath, cardId: target.cardId, revision: target.revision, rating: 'hard', operationId: 'w4-local-state-fault' }
  armed = true
  let failure
  try { await api.study.write('grade', args) } catch (error) { failure = error }
  assert.ok(failure, '本机状态写入失败应使评分调用失败')
  assert.match(String(failure.message), /state\.json/)
  assert.match(String(failure.code || failure.message), /EACCES|EPERM|permission/i)
  assert.equal(deviceSeen, true)
  assert.equal(changed, true)
  assert.equal(api.storage.status().mode, 'blocked')
  assert.equal(api.isReadOnly(), true)
  assert.equal(api.storage.status().lastError?.scope, 'storage.save')
  assert.equal(await readFile(statePath, 'utf8'), beforeRaw)
  const pending = JSON.parse(await readFile(join(f.stateDir, 'storage-pending.json'), 'utf8'))
  assert.ok(pending)
  const committed = progressView(await journalState(f))
  assert.equal(committed.sessions.length, beforeSessions + 1, '故障前档案与设备已经写入新评分')
  assert.equal(committed.cards[target.cardId].revision, target.revision + 1)

  await chmod(f.stateDir, f.mode)
  await f.disposeAll()
  const restarted = await f.boot()
  assert.equal(restarted.storage.status().mode, 'writer')
  assert.equal(restarted.isReadOnly(), false)
  assert.equal(JSON.parse(await readFile(join(f.stateDir, 'storage-pending.json'), 'utf8')), null)
  const afterRaw = await readFile(statePath, 'utf8')
  const after = JSON.parse(afterRaw)
  assert.equal(after.learning.sessions.length, beforeSessions + 1)
  const entry = after.learning.cards[target.cardId]
  assert.equal(entry.revision, target.revision + 1)
  assert.equal(entry.attempts, (before.learning.cards?.[target.cardId]?.attempts || 0) + 1)
  assert.equal(entry.rating, 'hard')
  assert.equal(entry.streak, 0)
  assert.equal(after.learning.sessions.at(-1).cardId, target.cardId)
  assert.equal(after.learning.sessions.at(-1).rating, 'hard')

  await restarted.study.write('grade', args)
  assert.equal(await readFile(statePath, 'utf8'), afterRaw)
  const report = await previewStorage(f)
  assert.equal(report.rehearsal.ok, true)
  assert.equal(report.counts.sessions, beforeSessions + 1)
  assert.deepEqual(report.issues, [])
})

test('W4.1-A 回退演练 a：启用确认前资料变化时仍是 legacy，原状态和原文保留且没有半成品档案', async t => {
  const f = await w4Fixture(t)
  const seed = makeSeed()
  await installFiles(f, seed.documents)
  const statePath = join(f.stateDir, 'state.json')
  await writeFile(statePath, JSON.stringify(seed.state))
  const api = await f.boot()
  assert.equal(api.storage.status().mode, 'legacy')
  const rawBefore = await readFile(statePath, 'utf8')
  const offer = await api.storage.prepare('enable')
  assert.ok(offer.token)
  await writeFile(join(f.vaultPath, notePath), seed.text.replace('十五度', '十六度'))
  await assert.rejects(api.storage.confirm(offer.token), /已变化|重新预览/)
  assert.equal(api.storage.status().mode, 'legacy')
  assert.equal(api.isReadOnly(), false)
  assert.equal(await readFile(statePath, 'utf8'), rawBefore)
  assert.equal((await readdir(join(f.vaultPath, noteRoot, '资料'))).includes('学习记录'), false)
  const files = await readdir(f.stateDir)
  assert.equal(files.includes('storage-device.json'), false)
  assert.equal(files.includes('storage-pending.json'), false)
  await assert.rejects(access(join(f.vaultPath, noteRoot, '资料', '学习记录')))
  assert.equal((await previewStorage(f)).mode, 'legacy')
})

test('W4.1-A 回退演练 b/c：无新记录时 v2 候选与启用前一致，有新记录时候选含最新进度而不只靠旧 state.json', async t => {
  const f = await w4Fixture(t)
  const seed = makeSeed()
  await installFiles(f, seed.documents)
  const statePath = join(f.stateDir, 'state.json')
  await writeFile(statePath, JSON.stringify(seed.state))
  const api = await f.boot()
  const pre = loadState(statePath, { strict: true })
  const preView = stateView(pre)
  await api.storage.confirm((await api.storage.prepare('enable')).token)
  assert.equal(api.storage.status().mode, 'writer')

  const report0 = await previewStorage(f)
  assert.equal(report0.rehearsal.ok, true)
  assert.equal(report0.rehearsal.v2Compatible, true)
  assert.deepEqual(stateView(await journalState(f)), preView)

  const deck = await api.study.read('cards', { all: '1' })
  const target = deck.cards.find(c => c.question === '一小时是多少度？')
  await api.study.write('grade', { notePath, cardId: target.cardId, revision: target.revision, rating: 'easy', operationId: 'w4-rollback-new-record' })
  const report1 = await previewStorage(f)
  assert.equal(report1.rehearsal.ok, true)
  assert.equal(report1.rehearsal.v2Compatible, true)
  const candidate = await journalState(f)
  const now = progressView(candidate)
  assert.equal(now.sessions.length, 1)
  assert.equal(now.cards[target.cardId].rating, 'easy')
  assert.equal(now.cards[target.cardId].revision, target.revision + 1)
  assert.notDeepEqual(now, progressView(pre))
  assert.equal(Object.keys(pre.learning?.cards || {}).length, 0)
  assert.equal((pre.learning?.sessions || []).length, 0)
  assert.deepEqual(progressView(loadState(statePath, { strict: true })), now)
})
