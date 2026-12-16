import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { detectSource, extractDouyinId, isDouyinJingxuanUrl } from '../lib/source.js'
import { buildDouyinContent, fetchDouyinContent, fetchDouyinMetadata, fetchDouyinTranscript, parseRenderData, buildDouyinChromeArgs, classifyDouyinPage } from '../lib/douyin.js'
import { seenKey } from '../lib/state.js'
import { renderVideoNote } from '../lib/render.js'
import { classifyNoteDecision } from '../lib/note-gate.js'

test('detectSource and Douyin ID parsing', () => {
  assert.equal(detectSource({ url: 'https://www.bilibili.com/video/BV1REx46NEc4' }), 'bilibili')
  assert.equal(detectSource({ url: 'https://www.douyin.com/jingxuan?modal_id=7699902138868059392' }), 'douyin')
  assert.equal(detectSource({ title: '某个长视频 - 抖音' }), 'douyin')
  assert.equal(extractDouyinId('https://www.douyin.com/jingxuan?modal_id=7699902138868059392'), '7699902138868059392')
  assert.equal(extractDouyinId('https://www.douyin.com/video/7699902138868059392'), '7699902138868059392')
})

test('isDouyinJingxuanUrl only accepts Douyin jingxuan pages', () => {
  const accepted = [
    'https://www.douyin.com/jingxuan?modal_id=7699902138868059392',
    'https://www.douyin.com/jingxuan/',
    'https://www.douyin.com/jingxuan/knowledge?modal_id=7699902138868059392',
    'https://m.douyin.com/jingxuan?modal_id=7699902138868059392',
    'https://iesdouyin.com/jingxuan?modal_id=7699902138868059392',
    'www.douyin.com/jingxuan?modal_id=7699902138868059392',
  ]
  for (const url of accepted) assert.equal(isDouyinJingxuanUrl(url), true, url)

  const rejected = [
    'https://www.douyin.com/video/7699902138868059392',
    'https://www.douyin.com/video/7699902138868059392?modal_id=7699902138868059392',
    'https://www.douyin.com/user/7f2d8f8e',
    'https://www.douyin.com/',
    'https://www.douyin.com/jingxuanx?modal_id=7699902138868059392',
    'https://example.com/jingxuan?modal_id=7699902138868059392',
    '',
  ]
  for (const url of rejected) assert.equal(isDouyinJingxuanUrl(url), false, url)
})

test('seenKey prefers platform video id', () => {
  assert.equal(seenKey({ videoId: '7699902138868059392', source: 'douyin', title: 'x' }), 'douyin:7699902138868059392')
  assert.equal(seenKey({ bvid: 'BV1REx46NEc4', title: 'x' }), 'bvid:BV1REx46NEc4')
})

test('parseRenderData extracts videoDetail', () => {
  const detail = { awemeId: '1234567890123', itemTitle: '标题', desc: '描述', video: { duration: 2868245, playAddr: [{ src: 'https://example.com/v.mp4' }] }, authorInfo: { nickname: '作者' }, stats: { commentCount: 10 }, danmakuControl: { danmakuCnt: 20 }, textExtra: [{ hashtagName: '标签' }] }
  const data = { app: { videoDetail: detail } }
  const html = '<script id="RENDER_DATA">' + encodeURIComponent(JSON.stringify(data)) + '</script>'
  const parsed = parseRenderData(html)
  assert.equal(parsed.awemeId, '1234567890123')
  assert.equal(parsed.itemTitle, '标题')
})

test('renderVideoNote marks Douyin source and stats', () => {
  const note = renderVideoNote({
    title: '抖音长视频',
    subject: '历史',
    source: 'douyin',
    videoId: '7699902138868059392',
    url: 'https://www.douyin.com/jingxuan?modal_id=7699902138868059392',
    author: '易中天',
    summary: '总结',
    keyPoints: [],
    discussion: [],
    fetchStats: { transcript: 100, totalComments: 10, totalDanmaku: 20, comments: 0, danmaku: 0, desc: 3, tags: 1 },
    contentSource: 'whisper',
    contentQuality: 'full',
    tags: ['视频课程', '抖音精选', '历史'],
  })
  assert.match(note, /source: "douyin"/)
  assert.match(note, /videoId: "7699902138868059392"/)
  assert.match(note, /Whisper/)
  assert.match(note, /抖音精选/)
})

test('buildDouyinChromeArgs hardens the headless browser and extends retry time', () => {
  const first = buildDouyinChromeArgs({ profile: '/tmp/p', url: 'https://www.douyin.com/video/1' })
  assert.ok(first.includes('--headless=new'))
  assert.ok(first.some((arg) => arg.startsWith('--user-agent=Mozilla/5.0')))
  assert.ok(first.includes('--lang=zh-CN'))
  assert.ok(first.includes('--disable-blink-features=AutomationControlled'))
  assert.ok(first.includes('--virtual-time-budget=25000'))
  const second = buildDouyinChromeArgs({ profile: '/tmp/p', url: 'https://www.douyin.com/video/1', attempt: 2 })
  assert.ok(second.includes('--virtual-time-budget=35000'))
  assert.equal(second.at(-1), 'https://www.douyin.com/video/1')
})

test('classifyDouyinPage separates captcha and missing pages from empty ones', () => {
  assert.equal(classifyDouyinPage('<html>请完成安全验证</html>').reason, 'captcha')
  assert.equal(classifyDouyinPage('<html>作品不存在</html>').reason, 'missing')
  const empty = classifyDouyinPage('<html>nothing here</html>')
  assert.equal(empty.ok, false)
  assert.equal(empty.reason, 'empty')
})

test('buildDouyinContent converts millisecond durations directly to seconds', () => {
  const detail = { awemeId: '7300000000000000001', itemTitle: '时长测试', desc: '描述', video: { duration: 60000 }, authorInfo: { nickname: '作者' }, stats: { commentCount: 1 }, textExtra: [{ hashtagName: '知识' }] }
  const content = buildDouyinContent(detail, { url: 'https://www.douyin.com/jingxuan?modal_id=7300000000000000001', id: '7300000000000000001' })
  assert.equal(content.duration, 60)
  assert.equal(buildDouyinContent({ ...detail, video: { duration: 2868245 } }).duration, 2868)
  assert.equal(buildDouyinContent({ ...detail, video: { duration: 1000 } }).duration, 1)
})

test('fetchDouyinContent corrects a legacy dirty duration cache by refetching metadata', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-douyin-cache-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const cacheDir = join(dir, 'cache')
  mkdirSync(cacheDir, { recursive: true })
  const id = '7300000000000000001'
  const old = { source: 'douyin', platform: 'douyin', videoId: id, title: '旧标题', author: '作者', desc: '旧描述', tags: [], duration: 60000, transcript: '旧转写文本', timedTranscript: '[00:00] 旧转写文本', transcriptSource: 'whisper', contentSource: 'whisper' }
  writeFileSync(join(cacheDir, id + '.json'), JSON.stringify({ version: 2, content: old }))
  const detail = { awemeId: id, itemTitle: '新标题', desc: '新描述', video: { duration: 60000 }, authorInfo: { nickname: '作者' }, stats: { commentCount: 1 }, textExtra: [{ hashtagName: '知识' }] }
  const html = '<script id="RENDER_DATA">' + encodeURIComponent(JSON.stringify({ app: { videoDetail: detail } })) + '</script>'
  const htmlFile = join(dir, 'page.html')
  writeFileSync(htmlFile, html)
  const chrome = join(dir, 'fake-chrome.sh')
  writeFileSync(chrome, ['#!/bin/sh', 'cat "' + htmlFile + '"'].join('\n') + '\n')
  chmodSync(chrome, 0o755)
  const chromeKey = 'chromePath'
  const result = await fetchDouyinContent({ url: 'https://www.douyin.com/jingxuan?modal_id=' + id, config: { douyinCacheDir: cacheDir, [chromeKey]: chrome } })
  assert.equal(result.duration, 60)
  assert.equal(result.title, '新标题')
  assert.equal(result.transcript, '旧转写文本')
  assert.equal(result.transcriptSource, 'whisper')
  const saved = JSON.parse(readFileSync(join(cacheDir, id + '.json'), 'utf8'))
  assert.equal(saved.version, 3)
  assert.equal(saved.content.duration, 60)
  assert.equal(saved.content.transcript, '旧转写文本')
})
function writeDouyinMetadataFixture(dir, detail) {
  const html = '<script id="RENDER_DATA" type="application/json">' + encodeURIComponent(JSON.stringify({ app: { videoDetail: detail } })) + '</script>'
  const htmlFile = join(dir, 'page-' + detail.awemeId + '.html')
  writeFileSync(htmlFile, html)
  const chrome = join(dir, 'fake-chrome-' + detail.awemeId + '.sh')
  writeFileSync(chrome, ['#!/bin/sh', 'cat "' + htmlFile + '"'].join('\n') + '\n')
  chmodSync(chrome, 0o755)
  const chromeKey = 'chromePath'
  const cacheDir = join(dir, 'cache-' + detail.awemeId)
  mkdirSync(cacheDir, { recursive: true })
  return { douyinCacheDir: cacheDir, [chromeKey]: chrome }
}

function writeDouyinCounterTools(dir) {
  const ffmpegFlag = join(dir, 'dy-ffmpeg.calls')
  const whisperFlag = join(dir, 'dy-whisper.calls')
  writeFileSync(ffmpegFlag, '')
  writeFileSync(whisperFlag, '')
  const ffmpeg = join(dir, 'dy-fake-ffmpeg.sh')
  const whisper = join(dir, 'dy-fake-whisper.sh')
  writeFileSync(ffmpeg, ['#!/bin/sh', 'printf x >> "' + ffmpegFlag + '"', 'exit 1'].join('\n') + '\n')
  writeFileSync(whisper, ['#!/bin/sh', 'printf x >> "' + whisperFlag + '"', 'exit 1'].join('\n') + '\n')
  chmodSync(ffmpeg, 0o755)
  chmodSync(whisper, 0o755)
  const whisperModel = join(dir, 'dy-model.bin')
  writeFileSync(whisperModel, 'model')
  return { ffmpegBin: ffmpeg, whisperBin: whisper, whisperModel, ffmpegFlag, whisperFlag }
}

function douyinMetadataDetail(id, overrides = {}) {
  return { awemeId: id, itemTitle: '周末舞蹈现场', desc: '纯娱乐现场', video: { duration: 60000, playAddr: [{ src: 'https://example.com/v.mp4' }] }, authorInfo: { nickname: '作者' }, stats: { commentCount: 1 }, textExtra: [{ hashtagName: '日常' }], ...overrides }
}

test('W2.4 automatic mode Douyin non-knowledge decision never downloads audio or calls Whisper', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-douyin-skip-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const id = '7300000000000000101'
  const detail = douyinMetadataDetail(id)
  const config = { ...writeDouyinMetadataFixture(dir, detail), ...writeDouyinCounterTools(dir) }
  const metadata = await fetchDouyinMetadata({ url: 'https://www.douyin.com/jingxuan?modal_id=' + id, config })
  const decision = classifyNoteDecision({ isCourse: false, metadataGate: metadata.metadataGate })
  assert.equal(decision.decision, 'skip')
  const result = await fetchDouyinTranscript(metadata, { config, mode: 'skip' })
  assert.equal(result.transcriptSample, '')
  assert.equal(readFileSync(config.ffmpegFlag, 'utf8'), '')
  assert.equal(readFileSync(config.whisperFlag, 'utf8'), '')
})

test('W2.4 Douyin review branch returns review-no-transcript without audio or Whisper calls', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-douyin-review-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const id = '7300000000000000102'
  const detail = douyinMetadataDetail(id, { itemTitle: '理论讲解', desc: '知识讲解内容' })
  const config = { ...writeDouyinMetadataFixture(dir, detail), ...writeDouyinCounterTools(dir) }
  const metadata = await fetchDouyinMetadata({ url: 'https://www.douyin.com/jingxuan?modal_id=' + id, config })
  const result = await fetchDouyinTranscript(metadata, { config, mode: 'review' })
  assert.equal(result.pending, true)
  assert.equal(result.pendingReason, 'review-no-transcript')
  assert.equal(result.transcriptSample, '')
  assert.equal(result.transcriptionFailed, false)
  assert.equal(readFileSync(config.ffmpegFlag, 'utf8'), '')
  assert.equal(readFileSync(config.whisperFlag, 'utf8'), '')
})

test('W2.4 Douyin validates the Whisper model before downloading audio', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-douyin-preflight-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const id = '7300000000000000103'
  const detail = douyinMetadataDetail(id)
  const config = { ...writeDouyinMetadataFixture(dir, detail), ...writeDouyinCounterTools(dir) }
  config.whisperModel = join(dir, 'missing-model.bin')
  // 隔离模型目录：否则 findWhisperModel 会回退到本机 ~/.seen/models 里真实装着的模型，
  // 这条「没有模型」的断言在开发机上必失败。
  const previousModelDir = process.env.SEEN_WHISPER_MODEL_DIR
  process.env.SEEN_WHISPER_MODEL_DIR = join(dir, 'models')
  t.after(() => {
    if (previousModelDir === undefined) delete process.env.SEEN_WHISPER_MODEL_DIR
    else process.env.SEEN_WHISPER_MODEL_DIR = previousModelDir
  })
  const metadata = await fetchDouyinMetadata({ url: 'https://www.douyin.com/jingxuan?modal_id=' + id, config })
  await assert.rejects(fetchDouyinTranscript(metadata, { config, mode: 'allow' }), /还没有转写模型/)
  assert.equal(readFileSync(config.ffmpegFlag, 'utf8'), '')
  assert.equal(readFileSync(config.whisperFlag, 'utf8'), '')
})