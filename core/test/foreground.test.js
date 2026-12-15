import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseLsappinfoFront, parseLsappinfoName, parseLsappinfoPid, parseAppleScriptTab, parseAppleScriptTabs,
  pickAppleScriptTab, classifyForegroundError, parseAppleScriptHelperOutput, appBinaryFromExecPath,
  resolveAppleScriptHelper, parseAXHelperOutput, foregroundSnapshotPath, readForegroundSnapshot, observeDarwin,
  foregroundFromSnapshot,
} from '../lib/foreground-darwin.js'
import { isBrowserName } from '../lib/foreground.js'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('lsappinfo parsers', () => {
  assert.equal(parseLsappinfoFront('ASN:0x0-0x156156: (in front)'), 'ASN:0x0-0x156156:')
  assert.equal(parseLsappinfoName('"Google Chrome" ASN:0x0-0x156156:'), 'Google Chrome')
  assert.equal(parseLsappinfoName('"LSDisplayName"="Safari"'), 'Safari')
  assert.equal(parseLsappinfoName(''), null)
  assert.equal(parseLsappinfoPid('pid = 99601 token=[sess=100020]'), 99601)
  assert.equal(parseLsappinfoPid('pid = 0'), null)
  assert.equal(parseLsappinfoPid('no pid here'), null)
})

test('foreground snapshot distinguishes explicit non-browser from empty browser window', () => {
  const base = { ok: true, trusted: true, updatedAt: Date.now() }
  assert.deepEqual(foregroundFromSnapshot({ ...base, app: '', title: '', url: '' }), {
    platform: 'darwin', app: '', title: '', url: '', source: 'ax-snapshot', permission: 'ok',
  })
  assert.equal(foregroundFromSnapshot({ ...base, app: 'Google Chrome', title: '', url: '' }), null)
  assert.equal(foregroundFromSnapshot({ ok: false, app: '', title: '', url: '' }), null)
  assert.equal(foregroundFromSnapshot({ ...base, app: 'Google Chrome', title: '视频', url: '' }).source, 'ax-snapshot')
  assert.equal(foregroundFromSnapshot({ ...base, app: 'Safari', title: '', url: 'https://example.com/' }).source, 'ax-snapshot')
})

test('observeDarwin returns an explicit non-browser snapshot directly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'seen-fg-empty-'))
  try {
    await writeFile(foregroundSnapshotPath(dir), JSON.stringify({
      ok: true, trusted: true, app: '', title: '', url: '', updatedAt: Date.now(),
    }))
    const result = await observeDarwin({ stateDir: dir })
    assert.equal(result.source, 'ax-snapshot')
    assert.equal(result.app, '')
    assert.equal(result.title, '')
    assert.equal(result.url, '')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('AppleScript tab output parser', () => {
  assert.deepEqual(parseAppleScriptTab('视频标题\nhttps://www.bilibili.com/video/BV1xx'), {
    title: '视频标题', url: 'https://www.bilibili.com/video/BV1xx',
  })
  assert.deepEqual(parseAppleScriptTab('only title'), { title: 'only title', url: '' })
  assert.equal(parseAppleScriptTab(''), null)
})

test('AppleScript multi-window parser', () => {
  const tabs = parseAppleScriptTabs('视频标题\u001fhttps://www.bilibili.com/video/BV1xx\n\u001fabout:blank\n')
  assert.deepEqual(tabs, [
    { title: '视频标题', url: 'https://www.bilibili.com/video/BV1xx' },
    { title: '', url: 'about:blank' },
  ])
})

test('pickAppleScriptTab skips blank windows and prefers video tabs', () => {
  const picked = pickAppleScriptTab([
    { title: 'about:blank', url: 'about:blank' },
    { title: '普通页面', url: 'https://example.com/' },
    { title: '视频', url: 'https://www.bilibili.com/video/BV1xx' },
  ])
  assert.deepEqual(picked, { title: '视频', url: 'https://www.bilibili.com/video/BV1xx' })
  assert.equal(pickAppleScriptTab([{ title: 'about:blank', url: 'about:blank' }]), null)
  assert.deepEqual(
    pickAppleScriptTab([
      { title: '普通页面', url: 'https://example.com/' },
      { title: '番剧', url: 'https://www.bilibili.com/bangumi/play/ep737919' },
    ]),
    { title: '番剧', url: 'https://www.bilibili.com/bangumi/play/ep737919' },
  )
})

test('AppleScript helper output parser', () => {
  assert.deepEqual(parseAppleScriptHelperOutput('{"ok":true,"result":"Google Chrome"}'), {
    ok: true, result: 'Google Chrome',
  })
  assert.deepEqual(parseAppleScriptHelperOutput('{"ok":false,"error":"not authorized","number":-25211}'), {
    ok: false, error: 'not authorized', number: -25211,
  })
  assert.equal(parseAppleScriptHelperOutput('not json'), null)
  assert.equal(parseAppleScriptHelperOutput(''), null)
})

test('AX helper output parser', () => {
  assert.deepEqual(
    parseAXHelperOutput('{"ok":true,"trusted":true,"app":"Google Chrome","pid":99601,"title":"视频","url":"https://www.bilibili.com/video/BV1xx"}'),
    { ok: true, trusted: true, app: 'Google Chrome', pid: 99601, title: '视频', url: 'https://www.bilibili.com/video/BV1xx' },
  )
  assert.deepEqual(parseAXHelperOutput('{"ok":false,"trusted":false,"error":"denied","code":-25211}'), {
    ok: false, trusted: false, error: 'denied', code: -25211,
  })
  assert.equal(parseAXHelperOutput('not json'), null)
  assert.equal(parseAXHelperOutput(''), null)
})

test('Seen app binary path from embedded Node', () => {
  assert.equal(
    appBinaryFromExecPath('/Applications/Seen.app/Contents/Resources/runtime/node-arm64'),
    '/Applications/Seen.app/Contents/MacOS/Seen',
  )
  assert.equal(appBinaryFromExecPath('/usr/local/bin/node'), null)
  assert.equal(resolveAppleScriptHelper({ SEEN_APP_BINARY: '/bin/sh' }, '/usr/local/bin/node'), '/bin/sh')
  assert.equal(resolveAppleScriptHelper({ SEEN_APP_BINARY: '/nonexistent/Seen' }, '/usr/local/bin/node'), null)
})

test('error classification', () => {
  assert.equal(classifyForegroundError(new Error('AppleEvent timed out (-1712)')), 'timeout')
  assert.equal(classifyForegroundError(new Error('not authorized to send Apple events')), 'denied')
  assert.equal(classifyForegroundError(new Error('something else')), 'unknown')
})

test('browser name matching', () => {
  assert.equal(isBrowserName('Google Chrome'), true)
  assert.equal(isBrowserName('Safari'), true)
  assert.equal(isBrowserName('Finder'), false)
  assert.equal(isBrowserName('Chrome', { browserNames: ['Chrome'] }), true)
})

test('foreground snapshot path and freshness', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'seen-fg-snapshot-'))
  try {
    assert.equal(foregroundSnapshotPath(dir), join(dir, 'foreground.json'))
    assert.equal(await readForegroundSnapshot(dir), null)

    const now = 1_800_000_000_000
    const snapshot = {
      ok: true, trusted: true, app: 'Google Chrome', pid: 99601,
      title: '视频', url: 'https://www.bilibili.com/video/BV1xx', updatedAt: now - 1000,
    }
    await writeFile(foregroundSnapshotPath(dir), JSON.stringify(snapshot))
    assert.deepEqual(await readForegroundSnapshot(dir, now), snapshot)
    assert.equal(await readForegroundSnapshot(dir, now + 6000), null)

    await writeFile(foregroundSnapshotPath(dir), JSON.stringify({ ...snapshot, ok: false }))
    assert.equal(await readForegroundSnapshot(dir, now), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('observeDarwin prefers a fresh menu bar snapshot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'seen-fg-observe-'))
  try {
    await writeFile(foregroundSnapshotPath(dir), JSON.stringify({
      ok: true, trusted: true, app: 'Google Chrome', pid: 99601,
      title: '视频', url: 'https://www.bilibili.com/video/BV1xx', updatedAt: Date.now(),
    }))
    const result = await observeDarwin({ stateDir: dir })
    assert.equal(result.source, 'ax-snapshot')
    assert.equal(result.app, 'Google Chrome')
    assert.equal(result.url, 'https://www.bilibili.com/video/BV1xx')
    assert.equal(result.permission, 'ok')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
