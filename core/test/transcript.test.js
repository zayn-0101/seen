import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseSrt, chooseSubtitle, transcriptCacheName, buildBilibiliAudioArgs } from '../lib/transcript.js'
import { fetchTranscript } from '../lib/transcript.js'

test('parseSrt strips indexes timestamps and tags', () => {
  const srt = [
    '1',
    '00:00:00,000 --> 00:00:02,880',
    '<b>第一句</b>',
    '',
    '2',
    '00:00:02,880 --> 00:00:04,480',
    '第二句',
  ].join('\n')
  assert.equal(parseSrt(srt), '第一句 第二句')
  assert.equal(parseSrt(''), '')
})

test('chooseSubtitle prefers AI Chinese', () => {
  const list = [
    { lan: 'en', subtitle_url: '//e' },
    { lan: 'ai-en', subtitle_url: '//ae' },
    { lan: 'ai-zh', subtitle_url: '//az' },
    { lan: 'zh-CN', subtitle_url: '//z' },
  ]
  assert.equal(chooseSubtitle(list).lan, 'ai-zh')
  assert.equal(chooseSubtitle([{ lan: 'zh-CN', subtitle_url: '//z' }]).lan, 'zh-CN')
  assert.equal(chooseSubtitle([]), null)
})

test('transcriptCacheName separates pages by cid', () => {
  assert.equal(transcriptCacheName('BV1abc'), 'BV1abc.json')
  assert.equal(transcriptCacheName('BV1abc', '123'), 'BV1abc__123.json')
  assert.notEqual(transcriptCacheName('BV1abc', '111'), transcriptCacheName('BV1abc', '222'))
})

test('buildBilibiliAudioArgs asks yt-dlp for the best audio track', () => {
  const args = buildBilibiliAudioArgs({ url: 'https://www.bilibili.com/video/BV1abc?p=2', dir: '/tmp/x' })
  assert.ok(args.includes('--no-playlist'))
  assert.deepEqual(args.slice(args.indexOf('-f'), args.indexOf('-f') + 2), ['-f', 'bestaudio'])
  assert.ok(args.some((arg) => String(arg).endsWith('audio.%(ext)s')))
  assert.equal(args.at(-1), 'https://www.bilibili.com/video/BV1abc?p=2')
  assert.ok(buildBilibiliAudioArgs({ url: 'u', dir: '/tmp', cookieBrowser: 'chrome' }).includes('--cookies-from-browser'))
})

function writeFakeSubtitleTool(dir, vttName, body) {
  const log = join(dir, 'args.log')
  const fixture = join(dir, 'fixture.vtt')
  const script = join(dir, 'fake-yt-dlp.sh')
  writeFileSync(fixture, body, 'utf8')
  writeFileSync(script, [
    '#!/bin/sh',
    'printf "%s\\n" "$@" > "' + log + '"',
    'out=""; prev=""',
    'for arg in "$@"; do if [ "$prev" = "-o" ]; then out="$arg"; fi; prev="$arg"; done',
    'dir=$(dirname "$out")',
    'cp "' + fixture + '" "$dir/' + vttName + '"',
  ].join('\n') + '\n', 'utf8')
  chmodSync(script, 0o755)
  return { script, log }
}

test('fetchTranscript parses a direct .vtt subtitle and only prefixes ai files as AI subtitles', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-transcript-vtt-'))
  const vtt = ['WEBVTT', '', 'NOTE test comment', '', '00:00:00.000 --> 00:00:01.500 align:start position:0%', '第一行', '', '00:00:01.500 --> 00:00:02.800', '第一行', '第二行'].join('\n')
  try {
    const up = writeFakeSubtitleTool(dir, 'sample.en.vtt', vtt)
    const upResult = await fetchTranscript({
      bvid: '', url: 'https://www.bilibili.com/video/BV1vtttest01', config: { ytdlpBin: up.script, useBrowserCookies: false }, allowWhisper: false,
    })
    assert.equal(upResult.text, '第一行 第二行')
    assert.equal(upResult.source, 'up-subtitle')
    assert.ok(upResult.timed.includes('00:00'))
    const upArgs = readFileSync(up.log, 'utf8').split('\n')
    assert.equal(upArgs[upArgs.indexOf('--convert-subs') + 1], 'srt')

    const ai = writeFakeSubtitleTool(dir, 'sample.ai-zh.vtt', vtt)
    const aiResult = await fetchTranscript({
      bvid: '', url: 'https://www.bilibili.com/video/BV1vtttest01', config: { ytdlpBin: ai.script, useBrowserCookies: false }, allowWhisper: false,
    })
    assert.equal(aiResult.source, 'ai-subtitle')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('fetchTranscript requests player subtitles with a 30-second AbortSignal timeout', async () => {
  const originalFetch = globalThis.fetch
  const originalTimeout = AbortSignal.timeout
  let seenTimeout = 0
  let seenSignal = null
  AbortSignal.timeout = (ms) => { seenTimeout = ms; return originalTimeout.call(AbortSignal, ms) }
  globalThis.fetch = async (url, options) => {
    seenSignal = options?.signal
    return new Response(JSON.stringify({ body: [{ from: 0, to: 1.2, content: '第一句' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const result = await fetchTranscript({ bvid: '', aid: 11, cid: 22, subtitleEntries: [{ lan: 'zh-Hans', lan_doc: '中文', subtitle_url: 'https://example.com/sub.json' }] })
    assert.equal(result.text, '第一句')
    assert.equal(seenTimeout, 30000)
    assert.equal(typeof seenSignal?.aborted, 'boolean')
  } finally {
    globalThis.fetch = originalFetch
    AbortSignal.timeout = originalTimeout
  }
})
