import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildWhisperArgs,
  ensureFfmpeg,
  estimateTranscribeMinutes,
  findHomebrew,
  WHISPER_MODELS,
  installWhisperCli,
  parseSrtTimed,
  parseWhisperProgress,
  FFMPEG_STATIC_VERSION,
  ffmpegAssetName,
  ffmpegAssetSha256,
  ffmpegInstallPath,
  ffmpegReleaseUrl,
  findFfmpeg,
  guessWhisperLanguage,
  installFfmpeg,
  whisperModelPath,
  whisperModelUrls,
} from '../lib/whisper.js'

test('buildWhisperArgs produces whisper-cli argv with language', () => {
  const argv = buildWhisperArgs({ bin: '/opt/homebrew/bin/whisper-cli', model: '/models/ggml-small.bin', wav: '/tmp/a.wav', language: 'zh' })
  assert.equal(argv[0], '/opt/homebrew/bin/whisper-cli')
  assert.equal(argv[argv.indexOf('-m') + 1], '/models/ggml-small.bin')
  assert.equal(argv[argv.indexOf('-f') + 1], '/tmp/a.wav')
  assert.equal(argv[argv.indexOf('-l') + 1], 'zh')
  assert.equal(argv[argv.indexOf('-of') + 1], '/tmp/a')
  assert.ok(argv.includes('-otxt'))
  assert.ok(!argv.includes('-np'), '不能再传 -np：需要保留分段输出用于计算转写进度')
  assert.ok(argv.includes('-osrt'), '同时要出 srt，无章节视频要靠它还原时间戳')
  assert.ok(!argv.includes('--prompt'))
})

test('guessWhisperLanguage matches the YouTube guessLanguage convention', () => {
  assert.equal(guessWhisperLanguage({ title: '中文标题' }), 'zh')
  assert.equal(guessWhisperLanguage({ title: 'English title', desc: '中文简介' }), 'zh')
  assert.equal(guessWhisperLanguage({ title: 'English only' }), 'auto')
  assert.equal(guessWhisperLanguage({}), 'auto')
})

test('parseSrtTimed turns srt cues into [mm:ss] lines', async () => {
  const { writeFileSync, mkdtempSync, rmSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(tmpdir(), 'seen-srt-'))
  const file = join(dir, 'a.srt')
  writeFileSync(file, '1\n00:00:00,000 --> 00:00:05,000\n第一句\n\n2\n00:01:05,000 --> 00:01:09,000\n第二句\n换行的一句\n')
  const timed = parseSrtTimed(file)
  assert.equal(timed, '[00:00] 第一句\n[01:05] 第二句 换行的一句')
  assert.equal(parseSrtTimed(join(dir, 'missing.srt')), '')
  rmSync(dir, { recursive: true, force: true })
})

test('buildWhisperArgs passes prompt only when present', () => {
  const withPrompt = buildWhisperArgs({ bin: 'w', model: 'm', wav: '/tmp/a.wav', prompt: '  标题  ', language: 'auto' })
  assert.equal(withPrompt[withPrompt.indexOf('-l') + 1], 'auto')
  assert.equal(withPrompt[withPrompt.indexOf('--prompt') + 1], '标题')

  const long = buildWhisperArgs({ bin: 'w', model: 'm', wav: '/tmp/a.wav', prompt: 'x'.repeat(900) })
  assert.equal(long[long.indexOf('--prompt') + 1].length, 500)
  assert.equal(long[long.indexOf('-l') + 1], 'zh')
})

test('buildWhisperArgs tolerates missing values', () => {
  const argv = buildWhisperArgs({})
  assert.equal(argv[0], '')
  assert.equal(argv[argv.indexOf('-m') + 1], '')
  assert.equal(argv[argv.indexOf('-f') + 1], '')
  assert.equal(argv[argv.indexOf('-of') + 1], '')
})

test('ffmpegAssetName maps platform and arch', () => {
  assert.equal(ffmpegAssetName('darwin', 'arm64'), 'ffmpeg-darwin-arm64')
  assert.equal(ffmpegAssetName('darwin', 'x64'), 'ffmpeg-darwin-x64')
  assert.equal(ffmpegAssetName('win32', 'x64'), 'ffmpeg-win32-x64')
  assert.equal(ffmpegAssetName('linux', 'arm64'), 'ffmpeg-linux-arm64')
  assert.equal(ffmpegAssetName('linux', 'x64'), 'ffmpeg-linux-x64')
  assert.equal(ffmpegAssetName('linux', 'arm'), 'ffmpeg-linux-arm')
  assert.equal(ffmpegAssetName('freebsd', 'x64'), null)
})

test('ffmpegReleaseUrl points at the pinned ffmpeg-static release', () => {
  const url = ffmpegReleaseUrl('darwin', 'arm64')
  assert.match(url, new RegExp('^https://github\\.com/eugeneware/ffmpeg-static/releases/download/' + FFMPEG_STATIC_VERSION + '/'))
  assert.ok(url.endsWith('ffmpeg-darwin-arm64'))
  assert.equal(ffmpegReleaseUrl('freebsd', 'x64'), null)
  assert.equal(ffmpegAssetSha256('ffmpeg-darwin-arm64'), 'a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584')
  assert.equal(ffmpegAssetSha256('ffmpeg-darwin-x64'), 'ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894')
  assert.equal(ffmpegAssetSha256('ffmpeg-win32-x64'), '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00')
  assert.equal(ffmpegAssetSha256('ffmpeg-freebsd-x64'), null)
})

test('ffmpegInstallPath lives under ~/.seen/bin', () => {
  assert.match(ffmpegInstallPath('darwin'), /\/\.seen\/bin\/ffmpeg$/)
  assert.match(ffmpegInstallPath('win32'), /\/\.seen\/bin\/ffmpeg\.exe$/)
})

test('whisperModelUrls prefers HF_ENDPOINT, then official, then mirror', () => {
  const original = process.env.HF_ENDPOINT
  delete process.env.HF_ENDPOINT
  try {
    const urls = whisperModelUrls('small')
    assert.equal(urls.length, 2)
    assert.ok(urls[0].startsWith('https://huggingface.co/'))
    assert.ok(urls[1].startsWith('https://hf-mirror.com/'))
    assert.ok(urls[0].endsWith('/ggerganov/whisper.cpp/resolve/main/ggml-small.bin'))

    process.env.HF_ENDPOINT = 'https://example.com/'
    const mirrored = whisperModelUrls('base')
    assert.equal(mirrored[0], 'https://example.com/ggerganov/whisper.cpp/resolve/main/ggml-base.bin')
    assert.ok(mirrored.length >= 2)
  } finally {
    if (original === undefined) delete process.env.HF_ENDPOINT
    else process.env.HF_ENDPOINT = original
  }
})

test('whisperModelPath points at ggml-<model>.bin', () => {
  assert.match(whisperModelPath('small'), /\/\.seen\/models\/ggml-small\.bin$/)
  assert.match(whisperModelPath('base'), /ggml-base\.bin$/)
  // 默认模型是 turdo → 不传参数时指向 large-v3-turbo
  assert.match(whisperModelPath(), /ggml-large-v3-turbo\.bin$/)
})

test('WHISPER_MODELS lists models by recommendation with metadata', () => {
  assert.ok(Array.isArray(WHISPER_MODELS))
  assert.equal(WHISPER_MODELS.length, 4)
  assert.equal(WHISPER_MODELS[0].recommended, true)
  assert.equal(WHISPER_MODELS[0].id, 'large-v3-turbo')
  assert.equal(WHISPER_MODELS.filter((m) => m.recommended).length, 1)
  const ids = new Set()
  for (const model of WHISPER_MODELS) {
    assert.ok(model.id)
    assert.ok(model.label)
    assert.ok(Number(model.sizeMb) > 0)
    assert.ok(model.note && model.note.length > 8)
    assert.equal(ids.has(model.id), false)
    ids.add(model.id)
  }
})

test('findFfmpeg honours a configured binary', () => {
  assert.equal(findFfmpeg({ ffmpegBin: process.execPath }), process.execPath)
})

test('ensureFfmpeg reuses an installed binary without downloading', async () => {
  const result = await ensureFfmpeg({ ffmpegBin: process.execPath })
  assert.equal(result.ok, true)
  assert.equal(result.path, process.execPath)
  assert.equal(result.skipped, true)
})

test('parseWhisperProgress derives percent from segment timestamps', () => {
  // 45 分钟音频，跑到 15 分钟时约 33%
  assert.equal(parseWhisperProgress('[00:14:58.000 --> 00:15:02.500]  文字', 2700), 33)
  // 同一位置重复输出不重复上报
  assert.equal(parseWhisperProgress('[00:14:58.000 --> 00:15:02.500]  文字', 2700, 33), null)
  // 无时间戳、无总长、非法输入都返回 null
  assert.equal(parseWhisperProgress('loading model', 2700), null)
  assert.equal(parseWhisperProgress('[00:00:01.000 --> 00:00:02.000]  hi', 0), null)
  assert.equal(parseWhisperProgress(null, 100), null)
  // 结束时间超过总长时封顶 99
  assert.equal(parseWhisperProgress('[00:00:10.000 --> 00:00:12.000]  hi', 5), 99)
})

test('estimateTranscribeMinutes assumes about 3x realtime', () => {
  assert.equal(estimateTranscribeMinutes(0), 0)
  assert.equal(estimateTranscribeMinutes(60), 1)
  assert.equal(estimateTranscribeMinutes(9 * 60), 3)
  assert.equal(estimateTranscribeMinutes(45 * 60), 15)
  assert.equal(estimateTranscribeMinutes(60 * 60), 20)
})

test('findHomebrew returns an absolute brew path or null', () => {
  const brew = findHomebrew()
  if (brew) {
    assert.match(brew, /\/brew$/)
    assert.ok(findHomebrew().length > 0)
  } else {
    assert.equal(brew, null)
  }
})

test('installWhisperCli 发现已有可执行文件时跳过安装', async () => {
  const original = process.env.SEEN_WHISPER_BIN
  try {
    // 使用当前 Node 路径作为隔离替身，不能让测试在缺少 Whisper 的机器上执行 brew install。
    process.env.SEEN_WHISPER_BIN = process.execPath
    const result = await installWhisperCli({ timeout: 2000 })
    assert.deepEqual(result, { ok: true, path: process.execPath, skipped: true })
  } finally {
    if (original === undefined) delete process.env.SEEN_WHISPER_BIN
    else process.env.SEEN_WHISPER_BIN = original
  }
})

test('installFfmpeg validates in a staging file and keeps the existing target on checksum failure', async () => {
  const { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'seen-ffmpeg-verify-'))
  const target = join(dir, 'ffmpeg')
  writeFileSync(target, 'OLD-GOOD-BINARY')
  const originalFetch = globalThis.fetch
  const bytes = 1024 * 1024 + 128
  globalThis.fetch = async () => new Response(Buffer.alloc(bytes, 7), {
    status: 200,
    headers: { 'content-length': String(bytes) },
  })
  try {
    const result = await installFfmpeg({ force: true, target })
    assert.equal(result.ok, false)
    assert.match(String(result.error || ''), /SHA256/)
    assert.equal(readFileSync(target, 'utf8'), 'OLD-GOOD-BINARY')
    assert.deepEqual(readdirSync(dir), ['ffmpeg'])
  } finally {
    globalThis.fetch = originalFetch
    rmSync(dir, { recursive: true, force: true })
  }
})
