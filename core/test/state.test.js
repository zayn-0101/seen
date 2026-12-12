import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  defaultState, loadState, saveState, seedStateBackup, listStateBackups, restoreStateBackup, seenKey, isSeen, markSeen, pruneSeen,
  resolveSubjectName, recordFailure, shouldSkipFailure, clearFailure, listFailures,
} from '../lib/state.js'

test('state save/load roundtrip and corrupt fallback', () => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-state-'))
  try {
    const path = join(dir, 'state.json')
    const state = defaultState()
    state.lastTitle = 'hello'
    state.seen['bvid:BV1'] = { at: 1 }
    saveState(path, state)
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).lastTitle, 'hello')
    const loaded = loadState(path)
    assert.equal(loaded.lastTitle, 'hello')
    assert.ok(isSeen(loaded, 'bvid:BV1'))
    writeFileSync(path, '{broken json')
    assert.deepEqual(loadState(path), defaultState())
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('seenKey prefers bvid and normalizes title', () => {
  assert.equal(seenKey({ bvid: 'BV1abc', title: 'x' }), 'bvid:BV1abc')
  assert.equal(seenKey({ title: ' Hello, World! ' }), 'title:helloworld')
  assert.equal(seenKey({ title: '机器学习' }), 'title:机器学习')
})

test('seenKey falls back to URL for unresolved short links', () => {
  const first = seenKey({ title: '', url: 'https://b23.tv/abc123' })
  const second = seenKey({ title: '', url: 'https://b23.tv/xyz789' })
  assert.match(first, /^url:[0-9a-f]{16}$/)
  assert.notEqual(first, second)
  // 分享追踪参数不应该把同一个视频拆成两个 key。
  assert.equal(
    seenKey({ title: '', url: 'https://www.bilibili.com/video/BV1xx?spm_id_from=333.999&vd_source=abc' }),
    seenKey({ title: '', url: 'https://www.bilibili.com/video/BV1xx' })
  )
})

test('subject resolution and failure cooldown', () => {
  assert.equal(resolveSubjectName('机器学习', ['机器学习', '前端开发']), '机器学习')
  assert.equal(resolveSubjectName('机器学习基础', ['机器学习']), '机器学习基础')
  assert.equal(resolveSubjectName('大数据', ['机器学习']), '大数据')
  assert.equal(resolveSubjectName('', ['机器学习']), '未分类')

  const state = defaultState()
  const key = 'bvid:BV1'
  recordFailure(state, key, 'boom')
  recordFailure(state, key, 'boom2')
  recordFailure(state, key, 'boom3')
  assert.equal(state.failures[key].count, 3)
  assert.equal(shouldSkipFailure(state, key, Date.now(), 60_000), true)
  assert.equal(shouldSkipFailure(state, key, Date.now() + 120_000, 60_000), false)
  clearFailure(state, key)
  assert.equal(state.failures[key], undefined)
})

test('recordFailure keeps video meta so the task can be retried', () => {
  const state = defaultState()
  recordFailure(state, 'bvid:BV1abc', 'yt-dlp 超时', {
    title: '梯度下降',
    url: 'https://www.bilibili.com/video/BV1abc',
    source: 'bilibili',
    bvid: 'BV1abc',
  })
  const first = state.failures['bvid:BV1abc']
  assert.equal(first.count, 1)
  assert.equal(first.meta.title, '梯度下降')
  assert.equal(first.meta.source, 'bilibili')
  assert.ok(first.at > 0)

  // 不带 meta 时保留上一次的视频信息，避免重试时丢链接
  recordFailure(state, 'bvid:BV1abc', '又失败了')
  assert.equal(state.failures['bvid:BV1abc'].count, 2)
  assert.equal(state.failures['bvid:BV1abc'].meta.url, 'https://www.bilibili.com/video/BV1abc')
})

test('listFailures returns newest first and honours the limit', () => {
  const state = defaultState()
  state.failures = {
    old: { count: 1, at: 1000, lastError: 'a', meta: { title: 'old' } },
    mid: { count: 2, at: 2000, lastError: 'b', meta: { title: 'mid' } },
    new: { count: 1, at: 3000, lastError: 'c', meta: { title: 'new' } },
  }
  const all = listFailures(state)
  assert.deepEqual(all.map((row) => row.key), ['new', 'mid', 'old'])
  assert.deepEqual(listFailures(state, 2).map((row) => row.key), ['new', 'mid'])
  assert.deepEqual(listFailures(defaultState()), [])
  assert.deepEqual(listFailures(null), [])
})

test('markSeen and pruneSeen keep newest', () => {
  const state = defaultState()
  for (let i = 0; i < 5; i++) markSeen(state, 'k' + i, { at: i })
  pruneSeen(state, 2)
  assert.deepEqual(Object.keys(state.seen).sort(), ['k3', 'k4'])
})

test('seenKey separates later pages of a multi-part video', () => {
  assert.equal(seenKey({ bvid: 'BV1abc', title: 'x', page: 1 }), 'bvid:BV1abc')
  assert.equal(seenKey({ bvid: 'BV1abc', title: 'x', page: 2 }), 'bvid:BV1abc:p2')
  assert.equal(seenKey({ bvid: 'BV1abc', title: 'x' }), 'bvid:BV1abc')
})

test('严格读取保留首次运行与旧状态，对已损坏的文件报错', t => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-state-read-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json')
  assert.deepEqual(loadState(file, { strict: true }), defaultState())
  writeFileSync(file, '{"lastTitle":"示例"}')
  assert.equal(loadState(file, { strict: true }).lastTitle, '示例')
  for (const value of ['{', '[]', '{"subjects":null}']) {
    writeFileSync(file, value)
    assert.throws(() => loadState(file, { strict: true }), /state\.json/)
    assert.equal(readFileSync(file, 'utf8'), value)
  }
})

test('状态备份轮换两份已提交的内容，恢复时原样留存损坏文件', t => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-state-backup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json')
  const state = { ...defaultState(), lastTitle: '旧版有效状态' }
  writeFileSync(file, JSON.stringify(state))
  seedStateBackup(file)

  state.lastTitle = '第一份已提交状态'
  assert.deepEqual(saveState(file, state), {})
  saveState(file, state)
  state.lastTitle = '第二份已提交状态'
  saveState(file, state)
  state.pendingVideos.waiting = { title: '还在处理' }
  saveState(file, state, { checkpoint: false })
  assert.deepEqual(listStateBackups(file).map(backup => backup.valid), [true, true])
  assert.equal(loadState(file + '.backup.previous', { strict: true }).lastTitle, '第一份已提交状态')
  assert.deepEqual(loadState(file + '.backup.latest', { strict: true }).pendingVideos, {})

  const broken = Buffer.from('{"lastTitle":')
  writeFileSync(file, broken)
  assert.throws(() => loadState(file, { strict: true }), /无法读取/)
  const restored = restoreStateBackup(file, 'latest')
  assert.deepEqual(readFileSync(restored.preservedPath), broken)
  assert.equal(loadState(file, { strict: true }).lastTitle, '第二份已提交状态')
})
test('pending candidates are normalized and ignored/removed survive pruneSeen', t => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-state-pending-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json')
  writeFileSync(file, JSON.stringify({
    pendingCandidates: {
      good: { title: ' 待确认 ', source: 'youtube', page: '2', confidence: '0.5', createdAt: 123 },
      bad: { title: '' },
      nope: 'not-an-object',
    },
    seen: {
      keepIgnored: { at: 1, ignored: true },
      keepRemoved: { at: 2, removed: true },
      dropOld: { at: 3 },
      dropNew: { at: 4 },
    },
  }))
  const state = loadState(file, { strict: true })
  assert.equal(Object.keys(state.pendingCandidates).length, 1)
  assert.equal(state.pendingCandidates.good.title, '待确认')
  assert.equal(state.pendingCandidates.good.page, 2)
  assert.equal(state.pendingCandidates.good.confidence, 0.5)
  pruneSeen(state, 2)
  assert.ok(state.seen.keepIgnored)
  assert.ok(state.seen.keepRemoved)
})

test('old state with more than 200 pending candidates is preserved on load', t => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-state-pending-overflow-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'state.json')
  const pendingCandidates = {}
  for (let i = 0; i < 250; i += 1) {
    const key = 'youtube:Old' + String(i).padStart(4, '0')
    pendingCandidates[key] = { key, title: '旧候选 ' + i, source: 'youtube', createdAt: i }
  }
  writeFileSync(file, JSON.stringify({ pendingCandidates }))
  const state = loadState(file, { strict: true })
  assert.equal(Object.keys(state.pendingCandidates).length, 250)
  assert.ok(state.pendingCandidates['youtube:Old0000'])
  assert.ok(state.pendingCandidates['youtube:Old0249'])
})
