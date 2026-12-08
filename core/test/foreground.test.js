import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseLsappinfoFront, parseLsappinfoName, parseLsappinfoPid, parseAppleScriptTab, parseAppleScriptTabs,
  pickAppleScriptTab, classifyForegroundError,
} from '../lib/foreground-darwin.js'
import { isBrowserName } from '../lib/foreground.js'

test('lsappinfo parsers', () => {
  assert.equal(parseLsappinfoFront('ASN:0x0-0x156156: (in front)'), 'ASN:0x0-0x156156:')
  assert.equal(parseLsappinfoName('"Google Chrome" ASN:0x0-0x156156:'), 'Google Chrome')
  assert.equal(parseLsappinfoName('"LSDisplayName"="Safari"'), 'Safari')
  assert.equal(parseLsappinfoName(''), null)
  assert.equal(parseLsappinfoPid('pid = 99601 token=[sess=100020]'), 99601)
  assert.equal(parseLsappinfoPid('pid = 0'), null)
  assert.equal(parseLsappinfoPid('no pid here'), null)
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
