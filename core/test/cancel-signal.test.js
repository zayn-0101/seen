import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileWithSignal, isCancelledError } from '../lib/whisper.js'
import { fetchYoutubeMetadata, fetchYoutubeTranscript, youtubeWatchUrl } from '../lib/youtube.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(predicate, timeoutMs = 3000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await sleep(20)
  }
  throw new Error('waitFor timed out')
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true } catch { return false }
}

test('W2.4 execFileWithSignal escalates SIGTERM to SIGKILL and rejects with the cancelled code', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-w2-cancel-exec-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pidFile = join(dir, 'child.pid')
  const script = join(dir, 'ignore-term.mjs')
  writeFileSync(script, [
    'import { writeFileSync } from "node:fs"',
    'writeFileSync(process.argv[2], String(process.pid))',
    'process.on("SIGTERM", () => {})',
    'setInterval(() => {}, 1000)',
  ].join('\n'))
  const controller = new AbortController()
  const pending = execFileWithSignal(process.execPath, [script, pidFile], { signal: controller.signal, killGraceMs: 150, timeout: 30000 })
  await waitFor(() => existsSync(pidFile))
  const pid = Number(readFileSync(pidFile, 'utf8'))
  const abortAt = Date.now()
  controller.abort()
  await assert.rejects(pending, (error) => isCancelledError(error) && error.code === 'cancelled' && error.name === 'AbortError')
  await waitFor(() => !isAlive(pid))
  assert.ok(Date.now() - abortAt < 5000)
})

test('W2.4 cancelling a YouTube subtitle child process terminates it and cleans the temporary directory', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'seen-w2-cancel-youtube-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const id = 'CancelYt001'
  const pidFile = join(dir, 'child.pid')
  const callsFile = join(dir, 'calls.log')
  const meta = { id, title: 'Cancel test video', uploader: 'Channel', duration: 120, upload_date: '20260101', description: 'cancel test', tags: [], categories: ['Education'], language: 'en', subtitles: {}, automatic_captions: { 'en-orig': [{ ext: 'vtt' }] } }
  const script = join(dir, 'fake-yt-dlp.mjs')
  writeFileSync(script, [
    'import { appendFileSync, writeFileSync } from "node:fs"',
    'const args = process.argv.slice(2)',
    'appendFileSync(' + JSON.stringify(callsFile) + ', args.join(" ") + "\\n")',
    'if (args.includes("-J")) { process.stdout.write(' + JSON.stringify(JSON.stringify(meta)) + '); process.exit(0) }',
    'writeFileSync(' + JSON.stringify(pidFile) + ', String(process.pid))',
    'process.on("SIGTERM", () => {})',
    'setInterval(() => {}, 1000)',
  ].join('\n'))
  const wrapper = join(dir, 'fake-yt-dlp.sh')
  writeFileSync(wrapper, ['#!/bin/sh', 'exec ' + JSON.stringify(process.execPath) + ' ' + JSON.stringify(script) + ' "$@"'].join('\n') + '\n')
  chmodSync(wrapper, 0o755)
  const cacheDir = join(dir, 'cache')
  mkdirSync(cacheDir, { recursive: true })
  const config = { youtubeCacheDir: cacheDir, ytdlpBin: wrapper }
  const metadata = await fetchYoutubeMetadata({ url: youtubeWatchUrl(id), config })
  const before = new Set(readdirSync(tmpdir()).filter((name) => name.startsWith('seen-youtube-sub-')))
  const controller = new AbortController()
  const pending = fetchYoutubeTranscript(metadata, { config, mode: 'review', signal: controller.signal })
  await waitFor(() => existsSync(pidFile))
  const during = readdirSync(tmpdir()).filter((name) => name.startsWith('seen-youtube-sub-') && !before.has(name))
  assert.ok(during.length >= 1)
  const pid = Number(readFileSync(pidFile, 'utf8'))
  const abortAt = Date.now()
  controller.abort()
  await assert.rejects(pending, (error) => isCancelledError(error) && error.code === 'cancelled')
  await waitFor(() => !isAlive(pid))
  assert.ok(Date.now() - abortAt < 5000)
  assert.equal(readdirSync(tmpdir()).filter((name) => name.startsWith('seen-youtube-sub-') && !before.has(name)).length, 0)
  const calls = readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean)
  assert.equal(calls.filter((line) => !/(^| )-J( |$)/.test(line)).length, 1)
})

test('W2.4 fetchYoutubeMetadata rejects a pre-aborted signal with the cancelled code', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(fetchYoutubeMetadata({ url: youtubeWatchUrl('CancelPre01'), signal: controller.signal }), (error) => isCancelledError(error) && error.code === 'cancelled')
})
