import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildYoutubeChapters,
  buildYoutubeContent,
  fetchYoutubeContent,
  fetchYoutubeMetadata,
  fetchYoutubeTranscript,
  parseYoutubeJson,
  pickYoutubeSubtitle,
  youtubeWatchUrl,
} from '../lib/youtube.js'
import { detectSource, extractYoutubeId, isYoutubeShortsUrl, isYoutubeUrl, sourceLabel } from '../lib/source.js'
import { buildTimeLink, renderVideoNote } from '../lib/render.js'

const META_JSON = JSON.stringify({
  id: 'aircAruvnKk',
  title: 'But what is a neural network?',
  uploader: '3Blue1Brown',
  duration: 1120,
  upload_date: '20231118',
  description: 'This is the first video in a series.',
  tags: ['neural network', 'deep learning'],
  categories: ['Education'],
  thumbnail: 'https://i.ytimg.com/vi/aircAruvnKk/maxresdefault.jpg',
  chapters: [
    { start_time: 67, title: 'Series preview' },
    { start_time: 0, title: 'Introduction example' },
  ],
  subtitles: { zh: [{ ext: 'vtt', url: 'https://example.com/zh.vtt' }], en: [{ ext: 'vtt', url: 'https://example.com/en.vtt' }] },
  automatic_captions: { 'zh-Hans': [{ ext: 'vtt' }], en: [{ ext: 'vtt' }] },
})

test('extractYoutubeId supports every URL shape', () => {
  assert.equal(extractYoutubeId('https://www.youtube.com/watch?v=aircAruvnKk'), 'aircAruvnKk')
  assert.equal(extractYoutubeId('https://youtu.be/aircAruvnKk?t=30'), 'aircAruvnKk')
  assert.equal(extractYoutubeId('https://www.youtube.com/shorts/abc123XYZ_-'), 'abc123XYZ_-')
  assert.equal(extractYoutubeId('https://www.youtube.com/embed/aircAruvnKk'), 'aircAruvnKk')
  assert.equal(extractYoutubeId('https://www.youtube.com/live/aircAruvnKk'), 'aircAruvnKk')
  assert.equal(extractYoutubeId('https://www.youtube.com/watch?v=aircAruvnKk&list=PL123'), 'aircAruvnKk')
  assert.equal(extractYoutubeId('aircAruvnKk'), 'aircAruvnKk')
  assert.equal(extractYoutubeId('https://www.bilibili.com/video/BV1GJ411x7h7'), '')
  assert.equal(extractYoutubeId(''), '')
})

test('detectSource recognises YouTube without breaking other platforms', () => {
  assert.equal(detectSource({ url: 'https://www.youtube.com/watch?v=aircAruvnKk' }), 'youtube')
  assert.equal(detectSource({ url: 'https://youtu.be/aircAruvnKk' }), 'youtube')
  assert.equal(detectSource({ title: '线性代数 - YouTube' }), 'youtube')
  assert.equal(detectSource({ url: 'https://www.bilibili.com/video/BV1GJ411x7h7' }), 'bilibili')
  assert.equal(detectSource({ url: 'https://b23.tv/abc123' }), 'bilibili')
  assert.equal(detectSource({ url: 'https://www.douyin.com/video/7699902138868059392' }), 'douyin')
  assert.equal(detectSource({ url: 'https://example.com/' }), null)
  assert.equal(isYoutubeUrl('https://m.youtube.com/watch?v=aircAruvnKk'), true)
  assert.equal(isYoutubeUrl('https://notyoutube.com/watch?v=aircAruvnKk'), false)
  assert.equal(isYoutubeShortsUrl('https://www.youtube.com/shorts/abc123XYZ_-'), true)
  assert.equal(isYoutubeShortsUrl('https://m.youtube.com/shorts/abc123XYZ_-?feature=share'), true)
  assert.equal(isYoutubeShortsUrl('youtube.com/shorts/abc123XYZ_-'), true)
  assert.equal(isYoutubeShortsUrl('https://youtu.be/abc123XYZ_-'), false)
  assert.equal(isYoutubeShortsUrl('https://www.youtube.com/watch?v=abc123XYZ_-'), false)
  assert.equal(isYoutubeShortsUrl('https://notyoutube.com/shorts/abc123XYZ_-'), false)
  assert.equal(isYoutubeShortsUrl(''), false)
  assert.equal(sourceLabel('youtube'), 'YouTube')
  assert.equal(youtubeWatchUrl('aircAruvnKk'), 'https://www.youtube.com/watch?v=aircAruvnKk')
})

test('parseYoutubeJson normalises yt-dlp output', () => {
  const meta = parseYoutubeJson(META_JSON)
  assert.equal(meta.videoId, 'aircAruvnKk')
  assert.equal(meta.title, 'But what is a neural network?')
  assert.equal(meta.author, '3Blue1Brown')
  assert.equal(meta.duration, 1120)
  assert.equal(meta.publishedAt, '2023-11-18')
  assert.equal(meta.tags.length, 2)
  assert.deepEqual(meta.categories, ['Education'])
  assert.equal(meta.thumbnail, 'https://i.ytimg.com/vi/aircAruvnKk/maxresdefault.jpg')
  assert.deepEqual(meta.chapters, [
    { from: 0, content: 'Introduction example' },
    { from: 67, content: 'Series preview' },
  ])
  assert.equal(typeof meta.subtitles, 'object')
  assert.equal(typeof meta.automaticCaptions, 'object')
})

test('parseYoutubeJson rejects unusable payloads', () => {
  assert.equal(parseYoutubeJson('not json'), null)
  assert.equal(parseYoutubeJson('{}'), null)
  assert.equal(parseYoutubeJson(null), null)
  assert.equal(parseYoutubeJson({ id: 'abc' }).videoId, 'abc')
})

test('pickYoutubeSubtitle prefers manual Chinese, then manual English, then auto', () => {
  assert.deepEqual(pickYoutubeSubtitle({ subtitles: { zh: [{}], en: [{}] }, automaticCaptions: {} }), { lang: 'zh', auto: false })
  assert.deepEqual(pickYoutubeSubtitle({ subtitles: { en: [{}] }, automaticCaptions: { 'zh-Hans': [{}] } }), { lang: 'en', auto: false })
  assert.deepEqual(pickYoutubeSubtitle({ subtitles: {}, automaticCaptions: { 'zh-Hans': [{}], en: [{}] } }), { lang: 'zh-Hans', auto: true })
  assert.deepEqual(pickYoutubeSubtitle({ subtitles: {}, automaticCaptions: { 'en-orig': [{}] } }), { lang: 'en-orig', auto: true })
  assert.equal(pickYoutubeSubtitle({ subtitles: {}, automaticCaptions: {} }), null)
  assert.equal(pickYoutubeSubtitle({}), null)
  // 只有各语言空数组时也应视为无字幕
  assert.equal(pickYoutubeSubtitle({ subtitles: { zh: [] }, automaticCaptions: {} }), null)
  // live_chat 是直播聊天回放，不能当字幕
  assert.equal(pickYoutubeSubtitle({ subtitles: { live_chat: [{}] }, automaticCaptions: {} }), null)
  assert.deepEqual(
    pickYoutubeSubtitle({ subtitles: { live_chat: [{}], en: [{}] }, automaticCaptions: {} }),
    { lang: 'en', auto: false }
  )
})

test('buildYoutubeChapters maps start_time and drops empty titles', () => {
  assert.deepEqual(buildYoutubeChapters([{ start_time: 90, title: 'B' }, { start_time: 10, title: 'A' }]), [
    { from: 10, content: 'A' },
    { from: 90, content: 'B' },
  ])
  assert.deepEqual(buildYoutubeChapters([{ start_time: 5, title: '  ' }]), [])
  assert.deepEqual(buildYoutubeChapters([{ start_time: 0, title: '<Untitled Chapter 1>' }, { start_time: 9, title: 'Untitled' }]), [])
  assert.deepEqual(buildYoutubeChapters(null), [])
})

test('buildYoutubeContent mirrors the fetchContent shape', () => {
  const meta = parseYoutubeJson(META_JSON)
  const full = buildYoutubeContent({ meta, id: 'aircAruvnKk', transcript: '字幕内容', transcriptSource: 'youtube-subtitle' })
  assert.equal(full.source, 'youtube')
  assert.equal(full.platform, 'youtube')
  assert.equal(full.videoId, 'aircAruvnKk')
  assert.equal(full.bvid, null)
  assert.equal(full.url, 'https://www.youtube.com/watch?v=aircAruvnKk')
  assert.equal(full.author, '3Blue1Brown')
  assert.deepEqual(full.categories, ['Education'])
  assert.equal(full.publishedAt, '2023-11-18')
  assert.equal(full.transcript, '字幕内容')
  assert.equal(full.transcriptSource, 'youtube-subtitle')
  assert.equal(full.contentSource, 'youtube-subtitle')
  assert.equal(full.fetchStats.transcript, 4)
  assert.equal(full.fetchStats.danmaku, 0)
  assert.deepEqual(full.chapters.length, 2)

  const bare = buildYoutubeContent({ meta, id: 'aircAruvnKk', transcript: '', transcriptSource: '' })
  assert.equal(bare.transcriptSource, '')
  assert.equal(bare.contentSource, 'metadata')
})

test('renderVideoNote renders YouTube source, chapters and timestamp links', () => {
  const note = renderVideoNote({
    title: '神经网络是什么',
    subject: '机器学习',
    source: 'youtube',
    videoId: 'aircAruvnKk',
    url: 'https://www.youtube.com/watch?v=aircAruvnKk',
    author: '3Blue1Brown',
    summary: '讲解神经网络结构。',
    keyPoints: [{ title: '神经元', points: ['加权求和'], time: 162 }],
    chapters: [{ from: 0, content: '引入' }, { from: 67, content: '预览' }],
    fetchStats: { desc: 120, tags: 2, transcript: 5000, danmaku: 0, comments: 0, totalDanmaku: 0, totalComments: 0 },
    contentSource: 'youtube-subtitle',
    contentQuality: 'full',
  })
  assert.match(note, /source: "youtube"/)
  assert.match(note, /videoId: "aircAruvnKk"/)
  assert.match(note, /内容来源：YouTube 字幕/)
  assert.match(note, /YouTube 不提供弹幕/)
  assert.match(note, /&t=67s/)
  assert.match(note, /&t=162s/)
  assert.match(note, /- 章节：2 个/)
  assert.match(note, /- 评论：暂未抓取/)
  assert.match(note, /## 讨论焦点/)
  assert.doesNotMatch(note, /## 弹幕与评论讨论焦点/)
})

test('parseYoutubeJson keeps the original language', () => {
  const meta = parseYoutubeJson(JSON.stringify({ id: 'x', language: 'ja', title: 't' }))
  assert.equal(meta.language, 'ja')
  assert.equal(parseYoutubeJson(META_JSON).language, '')
})

test('pickYoutubeSubtitle prefers the original language over translations', () => {
  const meta = parseYoutubeJson(JSON.stringify({
    id: 'x', language: 'ja',
    subtitles: {},
    automatic_captions: { 'en': [{ ext: 'vtt' }], 'ja': [{ ext: 'vtt' }], 'zh-Hans': [{ ext: 'vtt' }] },
  }))
  assert.deepEqual(pickYoutubeSubtitle(meta), { lang: 'ja', auto: true })
  const manual = parseYoutubeJson(JSON.stringify({
    id: 'x', language: 'ja',
    subtitles: { en: [{ ext: 'vtt' }] },
    automatic_captions: { ja: [{ ext: 'vtt' }] },
  }))
  assert.deepEqual(pickYoutubeSubtitle(manual), { lang: 'en', auto: false })
})

test('buildTimeLink supports bilibili and youtube only', () => {
  assert.equal(buildTimeLink('https://www.bilibili.com/video/BV1xx?p=2', 'bilibili', 45), 'https://www.bilibili.com/video/BV1xx?p=2&t=45')
  assert.equal(buildTimeLink('https://www.youtube.com/watch?v=abc', 'youtube', 45), 'https://www.youtube.com/watch?v=abc&t=45s')
  assert.equal(buildTimeLink('https://youtu.be/abc', 'youtube', 0), 'https://youtu.be/abc?t=0s')
  assert.equal(buildTimeLink('https://example.com/x', 'youtube', 5), '')
  assert.equal(buildTimeLink('https://www.bilibili.com/video/BV1xx', 'youtube', 5), '')
  assert.equal(buildTimeLink('https://www.youtube.com/watch?v=abc', 'douyin', 5), '')
  assert.equal(buildTimeLink('', 'youtube', 5), '')
})

test('YouTube cache v3 with Music category still skips automatic mode', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-youtube-cache-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const id = 'MusicCach01'
  writeFileSync(join(dir, id + '.json'), JSON.stringify({
    version: 3,
    content: {
      source: 'youtube',
      videoId: id,
      title: 'Official MV',
      desc: 'New single',
      tags: [],
      categories: ['Music'],
      url: youtubeWatchUrl(id),
      transcript: '',
      timedTranscript: '',
    },
  }))
  const result = await fetchYoutubeContent({
    url: youtubeWatchUrl(id),
    config: { youtubeCacheDir: dir, fetchTranscript: false },
    automatic: true,
  })
  assert.equal(result.knowledgeGate, 'skip')
  assert.equal(result.transcript, '')
})

function youtubeTracks(...langs) {
  return Object.fromEntries(langs.map((lang) => [lang, [{ ext: 'vtt' }]]))
}

test('pickYoutubeSubtitle keeps manual first and uses the strict automatic priority', () => {
  const pick = (language, subtitles, automaticCaptions) => pickYoutubeSubtitle({ language, subtitles, automaticCaptions })
  assert.deepEqual(pick('en', {}, youtubeTracks('en', 'en-orig', 'zh-Hans')), { lang: 'en-orig', auto: true })
  assert.deepEqual(pick('en', {}, youtubeTracks('en', 'zh-Hans')), { lang: 'en', auto: true })
  assert.deepEqual(pick('', {}, youtubeTracks('en-orig', 'zh-Hans')), { lang: 'en-orig', auto: true })
  assert.deepEqual(pick('', {}, youtubeTracks('zh-Hans', 'en')), { lang: 'zh-Hans', auto: true })
  assert.deepEqual(pick('en', youtubeTracks('zh-Hans', 'en'), youtubeTracks('en-orig')), { lang: 'en', auto: false })
  assert.equal(pick('', {}, youtubeTracks('ab', 'af')), null)
  assert.equal(pick('en', {}, youtubeTracks('ab', 'af')), null)
})

function writeYoutubeFakeTool(dir, id, meta, subtitleText = '') {
  const metaFile = join(dir, 'meta.json')
  const vttFile = join(dir, 'fixture.vtt')
  const log = join(dir, 'args.log')
  const script = join(dir, 'fake-yt-dlp.sh')
  writeFileSync(metaFile, JSON.stringify(meta), 'utf8')
  writeFileSync(vttFile, subtitleText, 'utf8')
  writeFileSync(script, [
    '#!/bin/sh',
    'printf "%s\\n" "$@" > "' + log + '"',
    'for arg in "$@"; do if [ "$arg" = "-J" ]; then cat "' + metaFile + '"; exit 0; fi; done',
    'out=""; prev=""',
    'for arg in "$@"; do if [ "$prev" = "-o" ]; then out="$arg"; fi; prev="$arg"; done',
    'dir=$(dirname "$out")',
    'writes=0',
    'for arg in "$@"; do case "$arg" in --write-subs|--write-auto-subs) writes=1;; esac; done',
    'if [ "$writes" = "1" ]; then cp "' + vttFile + '" "$dir/' + id + '.en-orig.vtt"; else : > "$dir/audio.webm"; fi',
  ].join('\n') + '\n', 'utf8')
  chmodSync(script, 0o755)
  return { script, log }
}

test('fetchYoutubeContent refreshes an old empty cache from a direct .vtt subtitle', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-youtube-vtt-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cacheDir = join(dir, 'cache')
  mkdirSync(cacheDir, { recursive: true })
  const id = 'VttCache001'
  writeFileSync(join(cacheDir, id + '.json'), JSON.stringify({
    version: 3,
    content: { source: 'youtube', videoId: id, title: 'VTT 字幕测试', desc: '', tags: [], categories: ['Education'], url: youtubeWatchUrl(id), transcript: '', timedTranscript: '' },
  }))
  const meta = { id, title: 'VTT 字幕测试', uploader: '测试频道', duration: 12, upload_date: '20260101', description: 'test', tags: [], categories: ['Education'], language: 'en', subtitles: {}, automatic_captions: { en: [{ ext: 'vtt' }], 'en-orig': [{ ext: 'vtt' }], 'zh-Hans': [{ ext: 'vtt' }] } }
  const vtt = ['WEBVTT', '', 'NOTE fixture', '', '00:00:00.000 --> 00:00:02.000 align:start position:0%', 'Hello <00:00:01.000>world', '', '00:00:02.000 --> 00:00:04.000', 'Hello world', 'Second line'].join('\n')
  const tool = writeYoutubeFakeTool(dir, id, meta, vtt)
  const result = await fetchYoutubeContent({ url: youtubeWatchUrl(id), config: { youtubeCacheDir: cacheDir, ytdlpBin: tool.script } })
  assert.equal(result.transcript, 'Hello world Second line')
  assert.equal(result.transcriptSource, 'auto-subtitle')
  assert.ok(result.timedTranscript.includes('[00:00]'))
  const args = readFileSync(tool.log, 'utf8').split('\n')
  assert.equal(args[args.indexOf('--convert-subs') + 1], 'srt')
  assert.ok(args.includes('--write-auto-subs'))
  assert.equal(args[args.indexOf('--sub-langs') + 1], 'en-orig')
  const saved = JSON.parse(readFileSync(join(cacheDir, id + '.json'), 'utf8'))
  assert.equal(saved.version, 3)
  assert.equal(saved.content.transcript, 'Hello world Second line')
})

test('fetchYoutubeContent does not write a 30-day cache when Whisper transcription fails', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-youtube-fail-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cacheDir = join(dir, 'cache')
  const id = 'BadWhisp001'
  const meta = { id, title: 'No subtitles here', uploader: 'Channel', duration: 8, upload_date: '20260101', description: 'English only', tags: [], categories: ['Education'], language: 'en', subtitles: {}, automatic_captions: {} }
  const tool = writeYoutubeFakeTool(dir, id, meta)
  const ffmpeg = join(dir, 'fake-ffmpeg.sh')
  writeFileSync(ffmpeg, ['#!/bin/sh', 'for last in "$@"; do :; done', 'printf "RIFF" > "$last"', 'dd if=/dev/zero bs=1024 count=2 >> "$last" 2>/dev/null'].join('\n') + '\n')
  chmodSync(ffmpeg, 0o755)
  const whisperLog = join(dir, 'whisper-args.log')
  const whisper = join(dir, 'fake-whisper.sh')
  writeFileSync(whisper, ['#!/bin/sh', 'printf "%s\\n" "$@" > "' + whisperLog + '"', 'exit 1'].join('\n') + '\n')
  chmodSync(whisper, 0o755)
  const model = join(dir, 'model.bin')
  writeFileSync(model, 'model')
  const progress = []
  const result = await fetchYoutubeContent({ url: youtubeWatchUrl(id), config: { youtubeCacheDir: cacheDir, ytdlpBin: tool.script, ffmpegBin: ffmpeg, whisperBin: whisper, whisperModel: model }, onProgress: (event) => progress.push(event.stage) })
  assert.equal(result.transcript, '')
  assert.equal(result.contentSource, 'metadata')
  assert.ok(progress.includes('transcribe-failed'))
  assert.equal(existsSync(join(cacheDir, id + '.json')), false)
  const wargs = readFileSync(whisperLog, 'utf8').split('\n')
  assert.equal(wargs[wargs.indexOf('-l') + 1], 'auto')
})
function installYoutubeCallLog(tool) {
  const calls = tool.log.replace(/args\.log$/, 'calls.log')
  const source = readFileSync(tool.script, 'utf8')
  writeFileSync(tool.script, source.replace('#!/bin/sh\n', '#!/bin/sh\nprintf "%s\\n" "$*" >> "' + calls + '"\n'), 'utf8')
  return calls
}

function readYoutubeCalls(file) {
  try { return readFileSync(file, 'utf8').split('\n').filter(Boolean) } catch { return [] }
}

function writeYoutubeCallFakes(dir) {
  const ffmpegFlag = join(dir, 'ffmpeg.called')
  const whisperFlag = join(dir, 'whisper.called')
  const ffmpeg = join(dir, 'fake-ffmpeg.sh')
  const whisper = join(dir, 'fake-whisper.sh')
  writeFileSync(ffmpeg, ['#!/bin/sh', 'touch "' + ffmpegFlag + '"', 'exit 1'].join('\n') + '\n')
  writeFileSync(whisper, ['#!/bin/sh', 'touch "' + whisperFlag + '"', 'exit 1'].join('\n') + '\n')
  chmodSync(ffmpeg, 0o755)
  chmodSync(whisper, 0o755)
  const whisperModel = join(dir, 'model.bin')
  writeFileSync(whisperModel, 'model')
  return { ffmpegBin: ffmpeg, whisperBin: whisper, whisperModel, ffmpegFlag, whisperFlag }
}

test('W2.4 automatic YouTube metadata gate skips non-knowledge videos with zero audio or Whisper calls', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-youtube-skip-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cacheDir = join(dir, 'cache')
  mkdirSync(cacheDir, { recursive: true })
  const id = 'SkipWave2001'
  const meta = { id, title: 'Official MV', uploader: 'Channel', duration: 180, upload_date: '20260101', description: 'New single', tags: [], categories: ['Music'], language: 'en', subtitles: {}, automatic_captions: {} }
  const tool = writeYoutubeFakeTool(dir, id, meta)
  const callLog = installYoutubeCallLog(tool)
  const fakes = writeYoutubeCallFakes(dir)
  const result = await fetchYoutubeContent({
    url: youtubeWatchUrl(id), automatic: true,
    config: { youtubeCacheDir: cacheDir, ytdlpBin: tool.script, ffmpegBin: fakes.ffmpegBin, whisperBin: fakes.whisperBin, whisperModel: fakes.whisperModel },
  })
  assert.equal(result.knowledgeGate, 'skip')
  assert.equal(result.transcript, '')
  const calls = readYoutubeCalls(callLog)
  assert.equal(calls.length, 1)
  assert.match(calls[0], /(^| )-J( |$)/)
  assert.ok(!calls.some((line) => line.includes('--write-subs') || line.includes('--write-auto-subs')))
  assert.equal(existsSync(fakes.ffmpegFlag), false)
  assert.equal(existsSync(fakes.whisperFlag), false)
})

test('W2.4 automatic YouTube review without subtitles returns pending without audio or Whisper calls', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-youtube-review-none-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cacheDir = join(dir, 'cache')
  mkdirSync(cacheDir, { recursive: true })
  const id = 'ReviewNone01'
  const meta = { id, title: 'Music theory tutorial', uploader: 'Channel', duration: 180, upload_date: '20260101', description: 'Learn chords', tags: [], categories: ['Music'], language: 'en', subtitles: {}, automatic_captions: {} }
  const tool = writeYoutubeFakeTool(dir, id, meta)
  const callLog = installYoutubeCallLog(tool)
  const fakes = writeYoutubeCallFakes(dir)
  const config = { youtubeCacheDir: cacheDir, ytdlpBin: tool.script, ffmpegBin: fakes.ffmpegBin, whisperBin: fakes.whisperBin, whisperModel: fakes.whisperModel }
  const metadata = await fetchYoutubeMetadata({ url: youtubeWatchUrl(id), config })
  assert.equal(metadata.metadataGate.decision, 'review')
  const result = await fetchYoutubeTranscript(metadata, { config, mode: 'review' })
  assert.equal(result.pending, true)
  assert.equal(result.pendingReason, 'review-no-transcript')
  assert.equal(result.transcriptSample, '')
  assert.equal(result.content.transcript, '')
  assert.equal(result.transcriptionFailed, false)
  const calls = readYoutubeCalls(callLog)
  assert.equal(calls.length, 1)
  assert.ok(!calls.some((line) => line.includes('--write-subs') || line.includes('--write-auto-subs')))
  assert.equal(existsSync(fakes.ffmpegFlag), false)
  assert.equal(existsSync(fakes.whisperFlag), false)
})

test('W2.4 YouTube review branch caps the classification sample at 1500 chars and never calls Whisper when subtitles exist', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-youtube-review-sub-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cacheDir = join(dir, 'cache')
  mkdirSync(cacheDir, { recursive: true })
  const id = 'ReviewSub01'
  const words = Array.from({ length: 400 }, (_, i) => 'word' + i).join(' ')
  const vtt = ['WEBVTT', '', '00:00:00.000 --> 00:00:05.000', words].join('\n')
  const meta = { id, title: 'Music theory tutorial', uploader: 'Channel', duration: 180, upload_date: '20260101', description: 'Learn chords', tags: [], categories: ['Music'], language: 'en', subtitles: { en: [{ ext: 'vtt' }] }, automatic_captions: {} }
  const tool = writeYoutubeFakeTool(dir, id, meta, vtt)
  const callLog = installYoutubeCallLog(tool)
  const fakes = writeYoutubeCallFakes(dir)
  const config = { youtubeCacheDir: cacheDir, ytdlpBin: tool.script, ffmpegBin: fakes.ffmpegBin, whisperBin: fakes.whisperBin, whisperModel: fakes.whisperModel }
  const metadata = await fetchYoutubeMetadata({ url: youtubeWatchUrl(id), config })
  const result = await fetchYoutubeTranscript(metadata, { config, mode: 'review' })
  assert.equal(result.pending, false)
  assert.equal(result.transcriptSample.length, 1500)
  assert.ok(result.content.transcript.length > 1500)
  assert.equal(result.content.transcriptSource, 'youtube-subtitle')
  assert.equal(existsSync(fakes.whisperFlag), false)
  assert.ok(readYoutubeCalls(callLog).some((line) => line.includes('--write-subs')))
})
