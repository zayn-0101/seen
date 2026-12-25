import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createStudy } from '../lib/study.js'
import { renderVideoNoteV5 } from '../lib/render.js'
import { createMenuCards } from '../lib/menu-cards.js'
import { createVaultGuard, VAULT_IO_TIMEOUT_MS } from '../lib/vault-access.js'
import { drainVaultQueue, getVaultGuard, runVaultTask, setVaultGuard, setVaultTimeout } from '../lib/obsidian.js'

async function until(predicate) {
  const start = performance.now()
  while (!predicate()) {
    if (performance.now() - start > 1500) assert.fail('等待菜单栏后台核对超时')
    await wait(5)
  }
}

async function sample(t, size = 2) {
  const vaultPath = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'seen-verify-')))
  const state = { learning: {} }
  const rows = Array.from({ length: size }, (_, i) => ({
    title: '河流' + i, notePath: i + '.md', subject: '地理', createdAt: 1, quality: 4,
    transcriptPath: i + '.srt', contentQuality: 'full', keywords: [], concepts: [],
    source: 'youtube', videoId: 'Journey000' + i, url: 'https://www.youtube.com/watch?v=Journey000' + i,
  }))
  const path = i => join(vaultPath, rows[i].notePath)
  const text = (i, n, answer = '北方') => renderVideoNoteV5({
    ...rows[i], reviewCards: Array.from({ length: n }, (_, k) => ({
      question: '第' + k + '条河在哪里？', answer,
    })),
  })
  const save = (i, n, answer) => fs.writeFile(path(i), text(i, n, answer))
  for (let i = 0; i < size; i++) await save(i, 1)
  let blocked = false, now = new Date(2026, 11, 24, 23, 59, 50).getTime()
  t.mock.method(Date, 'now', () => now)
  const io = { reads: [], stats: [] }
  for (const [name, log] of [['readFile', io.reads], ['stat', io.stats]]) {
    const original = fs[name]
    t.mock.method(fs, name, async (file, ...args) => {
      if (!String(file).startsWith(vaultPath + '/')) return original(file, ...args)
      log.push(file)
      const value = await original(file, ...args)
      if (name === 'readFile') await io.afterRead?.(file)
      return value
    })
  }
  syncBuiltinESMExports()
  t.after(async () => {
    await drainVaultQueue()
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  const study = createStudy({
    state, vaultPath, config: {}, getHistory: () => rows.filter(r => !state.removed?.[r.notePath]),
    blocked: () => blocked, persistState() {}, submit: fn => fn(), rebuild: async () => {},
  })
  const count = () => study.menu().cardCount
  return {
    study, state, rows, path, save, text, io, count,
    read: (i) => study.read('cards', i == null ? {} : { notePath: rows[i].notePath, all: '1' }),
    advance(ms) { now += ms }, block(value) { blocked = value },
    expect: n => until(() => count() === n),
  }
}

test('菜单栏并发预热只读一轮，未过期不碰文件，过期只重读变动篇，零题也能恢复', async t => {
  const f = await sample(t)
  for (let i = 0; i < 20; i++) assert.equal(f.count(), undefined)
  await f.expect(2)
  assert.deepEqual(f.io.reads, [f.path(0), f.path(1)])
  const stats = f.io.stats.length
  await f.save(0, 0)
  f.advance(29_999)
  for (let i = 0; i < 20; i++) assert.equal(f.count(), 2)
  await wait(10)
  assert.equal(f.io.stats.length, stats)
  f.advance(1)
  await f.expect(1)
  assert.deepEqual(f.io.reads.slice(2), [f.path(0)])
  const start = f.io.stats.length
  f.advance(30_000)
  for (let i = 0; i < 20; i++) f.count()
  await until(() => f.io.stats.length >= start + 2)
  await drainVaultQueue()
  assert.equal(f.io.stats.length, start + 2)
  assert.equal(f.io.reads.length, 3)
  await f.save(0, 2)
  f.advance(30_000)
  await f.expect(3)
  assert.deepEqual(f.io.reads.slice(3), [f.path(0)])
  assert.deepEqual(f.state.learning, {})
})

test('菜单栏单篇读取立即更新该篇，不推迟另一篇的核对，主动全量仍重读', async t => {
  const f = await sample(t)
  await f.read()
  f.advance(20_000)
  await f.save(0, 0)
  await f.save(1, 2)
  assert.equal((await f.read(0)).cards.length, 0)
  assert.equal(f.count(), 1)
  f.advance(10_000)
  await f.expect(2)
  assert.deepEqual(f.io.reads.slice(2), [f.path(0), f.path(1)])
  await f.read()
  assert.equal(f.io.reads.length, 6)
})

test('菜单栏识别保留大小与修改时间的改题、替换和暂停题，不复用旧题进度', async t => {
  const f = await sample(t, 1)
  const fixed = new Date(2026, 0, 1)
  const file = f.path(0)
  await fs.utimes(file, fixed, fixed)
  const [card] = (await f.read()).cards
  await f.study.write('grade', { notePath: card.notePath, cardId: card.cardId, revision: 0, rating: 'pause' })
  assert.equal(f.count(), 0)
  const before = await fs.stat(file)
  await wait(10)
  await f.save(0, 1, '南方')
  await fs.utimes(file, fixed, fixed)
  const after = await fs.stat(file)
  assert.equal(before.size, after.size)
  assert.equal(before.mtimeMs, after.mtimeMs)
  f.advance(30_000)
  await f.expect(1)
  await fs.writeFile(file + '.new', f.text(0, 1))
  await fs.utimes(file + '.new', fixed, fixed)
  await fs.rename(file + '.new', file)
  f.advance(30_000)
  await f.expect(0)
  assert.equal(f.state.learning.cards[card.cardId].attempts, 0)
})

test('菜单栏缺失时不报局部题数，文件恢复后仅重试失败篇', async t => {
  const f = await sample(t)
  await f.read()
  await fs.rename(f.path(0), f.path(0) + '.away')
  assert.equal((await f.read()).cards.length, 1)
  assert.equal(f.count(), undefined)
  await fs.rename(f.path(0) + '.away', f.path(0))
  const before = f.io.reads.length
  f.advance(10_000)
  await f.expect(2)
  assert.deepEqual(f.io.reads.slice(before), [f.path(0)])
})

test('菜单栏权限受阻时不读原文，恢复后不沿用旧数，移出与恢复只核对受影响篇目', async t => {
  const f = await sample(t)
  await f.read()
  f.block(true)
  await f.save(0, 0)
  assert.equal(f.count(), undefined)
  assert.equal(f.io.reads.length, 2)
  f.block(false)
  assert.equal(f.count(), undefined)
  await f.expect(1)
  await f.study.write('remove', { notePath: f.rows[1].notePath })
  await f.expect(0)
  await f.study.write('restore', { notePath: f.rows[1].notePath })
  await f.expect(1)
  assert.equal(f.io.reads.filter(file => file === f.path(0)).length, 2)
})

test('菜单栏跳过、评分及跨日按当前进度计算，不为重算题数额外读盘', async t => {
  const f = await sample(t)
  const [a, b] = (await f.read()).cards
  await f.study.write('grade', { notePath: a.notePath, cardId: a.cardId, revision: 0, rating: 'skip' })
  assert.equal(f.count(), 1)
  await f.study.write('grade', { notePath: b.notePath, cardId: b.cardId, revision: 0, rating: 'again' })
  assert.equal(f.count(), 0)
  const reads = f.io.reads.length
  f.advance(11_000)
  assert.equal(f.count(), 2)
  assert.equal(f.io.reads.length, reads)
  assert.equal(f.state.learning.sessions.length, 1)
})

test('菜单栏不等待笔记队列，超过一分钟未核实先隐藏，等待期间撤销登记不能复活', async t => {
  const f = await sample(t, 1)
  await f.read()
  const gate = Promise.withResolvers()
  const pending = runVaultTask(() => gate.promise)
  try {
    f.advance(30_000)
    assert.equal(f.count(), 1)
    f.advance(30_001)
    assert.equal(f.count(), undefined)
    f.state.removed = { [f.rows[0].notePath]: true }
    f.count()
  } finally {
    gate.resolve()
    await pending
  }
  await f.expect(0)
  await drainVaultQueue()
  assert.equal(f.count(), 0)
})

test('读取过程中被替换的原文不能把旧题写进新版本，下一轮重试', async t => {
  const f = await sample(t, 1)
  await f.read()
  await f.save(0, 2)
  f.io.afterRead = async () => {
    f.io.afterRead = null
    await f.save(0, 0)
  }
  f.advance(30_000)
  await f.expect(undefined)
  f.advance(5_000)
  await f.expect(0)
  assert.equal(f.io.reads.length, 3)
})

test('菜单栏核对超时不阻塞状态，权限恢复后只用新文件', async t => {
  const f = await sample(t, 1)
  await f.read()
  const guard = createVaultGuard()
  const gate = Promise.withResolvers()
  const previous = getVaultGuard()
  setVaultGuard(guard)
  const off = guard.onChange(status => f.block(status.blocked))
  try {
    await f.save(0, 0)
    f.io.afterRead = () => gate.promise
    setVaultTimeout(100)
    f.advance(30_000)
    assert.equal(f.count(), 1)
    await until(() => guard.isBlocked())
    assert.equal(guard.status().code, 'timeout')
    assert.equal(f.count(), undefined)
    f.io.afterRead = null
    gate.resolve()
    await drainVaultQueue()
    assert.equal(f.count(), undefined)
    setVaultTimeout(VAULT_IO_TIMEOUT_MS)
    guard.apply({ ok: true })
    await f.expect(0)
  } finally {
    gate.resolve()
    off()
    setVaultTimeout(VAULT_IO_TIMEOUT_MS)
    setVaultGuard(previous)
  }
})

test('一轮核对中的多篇变化一起生效，不能混用新旧题数', async t => {
  const f = await sample(t)
  await f.read()
  await f.save(0, 0)
  await f.save(1, 3)
  const gate = Promise.withResolvers()
  let reached = false
  f.io.afterRead = file => {
    if (file === f.path(1)) {
      reached = true
      return gate.promise
    }
  }
  try {
    f.advance(30_000)
    assert.equal(f.count(), 2)
    await until(() => reached)
    assert.equal(f.count(), 2)
  } finally {
    gate.resolve()
  }
  await f.expect(3)
})

test('旧后台结果迟到不能覆盖主动取题，返回的题数始终按默认上限计算', async () => {
  const slow = Promise.withResolvers()
  const row = { notePath: 'a.md', transcriptPath: 'a.srt', quality: 4 }
  const cards = Array.from({ length: 5 }, (_, i) => ({ ...row, cardId: String(i), contentRevision: 'v' }))
  const cache = createMenuCards({
    blocked: () => false,
    readRow: async (_, sources) => sources ? { cards, version: 'new' } : slow.promise,
  })
  const count = () => cache.count([row], {}, Date.now())
  assert.equal(count(), undefined)
  assert.equal((await cache.read([row], new Map())).length, 5)
  assert.equal(count(), 3)
  slow.resolve({ cards: [], version: 'old' })
  await wait(0)
  assert.equal(count(), 3)
})

test('菜单栏遇到异常编码、路径越界时不沿用旧数字，修复后可重试', async t => {
  const f = await sample(t, 1)
  await f.read()
  const file = f.path(0)
  await fs.writeFile(file, Uint8Array.of(0xff))
  f.advance(30_000)
  await f.expect(undefined)
  const outside = await fs.mkdtemp(join(tmpdir(), 'seen-verify-'))
  const target = join(outside, 'other.md')
  await fs.writeFile(target, f.text(0, 2))
  await fs.rename(file, file + '.bad')
  await fs.symlink(target, file)
  assert.equal((await f.read()).cards.length, 0)
  assert.equal(f.count(), undefined)
  await fs.rename(file, file + '.link')
  await f.save(0, 1)
  f.advance(5_000)
  await f.expect(1)
  assert.equal(f.io.reads.length, 3)
})

test('发现同路径重复登记时不合并题库，解除冲突后恢复计数', async t => {
  const f = await sample(t, 1)
  await f.read()
  f.rows.push({ ...f.rows[0], subject: '历史' })
  assert.equal(f.count(), undefined)
  assert.equal((await f.read()).total, 2)
  assert.equal(f.count(), undefined)
  f.rows.pop()
  await f.expect(1)
})
