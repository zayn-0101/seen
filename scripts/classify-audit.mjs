#!/usr/bin/env node
/**
 * 类型判定审计：用固定标签回放字幕存档，检查 summarize 的 contentType。
 * 默认只列出用例；--run 才真实调用模型。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { summarize } from '../core/lib/analyze.js'
import { extractBangumiEpId, resolveBangumiEpisode } from '../core/lib/bilibili.js'
import { defaultStateDir, resolveConfig } from '../core/lib/config.js'
import { readVaultText } from '../core/lib/obsidian.js'
import { parseTranscriptNote } from '../core/lib/transcript-note.js'
import { createLlmClient, loadLlmConfig } from '../server/llm.js'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const args = process.argv.slice(2)

function flag(name) {
  return args.includes(name)
}

function option(name, fallback) {
  const index = args.indexOf(name)
  if (index < 0 || index + 1 >= args.length) return fallback
  return args[index + 1]
}

const run = flag('--run')
const strict = flag('--strict')
const limit = Number(option('--limit', '0')) || 0
const maxChars = Number(option('--chars', '6000')) || 0
const only = option('--only', '').trim()
const labelsPath = option('--labels', join(root, 'docs/audit/type-labels.json'))
const statePath = option('--state', join(defaultStateDir(), 'state.json'))
const vaultPath = option('--vault', resolveConfig({}).vaultPath || '')

function loadJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function pickCases(labels, state) {
  const records = new Map()
  for (const data of Object.values(state.subjects || {})) {
    for (const video of data.videos || []) {
      if (video?.notePath) records.set(video.notePath, video)
    }
  }
  const cases = []
  for (const label of labels) {
    if (!label?.notePath || !label?.expected) continue
    if (only && !label.notePath.includes(only) && !(label.title || '').includes(only)) continue
    const video = records.get(label.notePath)
    if (!video) {
      cases.push({ ...label, missing: true })
      continue
    }
    cases.push({ ...label, video })
  }
  return limit > 0 ? cases.slice(0, limit) : cases
}

async function main() {
  if (!vaultPath) throw new Error('找不到 Obsidian vault，请用 --vault 指定')
  const labels = loadJson(labelsPath)
  if (!Array.isArray(labels)) throw new Error('标签文件必须是数组')
  const state = loadJson(statePath)
  const cases = pickCases(labels, state)
  if (!cases.length) throw new Error('没有匹配的审计用例')
  console.log('类型审计：' + cases.length + ' 个用例' + (run ? '（真实调用模型）' : '（预演，不调用模型）'))

  let ctx = null
  if (run) {
    const config = loadLlmConfig()
    if (!config?.baseURL || !config?.model) throw new Error('模型未配置，无法运行审计')
    ctx = { llm: createLlmClient(config) }
  }

  const concurrency = Math.max(1, Number(option('--concurrency', '1')) || 1)
  if (run && concurrency > 1) console.log('并发：' + concurrency)

  async function auditCase(item) {
    const title = item.title || item.video?.title || item.notePath
    if (item.missing) {
      return { status: 'skip', lines: ['MISS  ' + title + '（状态里找不到这条笔记）'] }
    }
    if (!run) {
      return { status: 'case', lines: ['CASE  ' + item.expected + '  ' + title] }
    }
    try {
      const transcriptPath = item.video.transcriptPath
      if (!transcriptPath) {
        return { status: 'skip', lines: ['SKIP  ' + title + '（没有字幕存档）'] }
      }
      const read = await readVaultText({ vaultPath, relPath: transcriptPath })
      if (!read.ok) {
        return { status: 'skip', lines: ['SKIP  ' + title + '（字幕读取失败：' + (read.error || 'unknown') + '）'] }
      }
      const parsed = parseTranscriptNote(read.text)
      if (!parsed.text && !parsed.timed) {
        return { status: 'skip', lines: ['SKIP  ' + title + '（字幕存档为空）'] }
      }
      const fullText = parsed.text || parsed.timed || ''
      const sample = maxChars > 0 && fullText.length > maxChars
        ? fullText.slice(0, maxChars - 1200) + '\n……（中间省略）……\n' + fullText.slice(-1200)
        : fullText
      let genre = String(item.video.genre || item.genre || '').trim()
      let category = String(item.video.category || item.category || '').trim()
      const url = item.video.url || item.url || ''
      if (!genre && url) {
        const epId = extractBangumiEpId(url)
        if (epId) {
          const episode = await resolveBangumiEpisode(epId).catch(() => null)
          genre = episode?.genre || ''
          category = category || episode?.category || ''
        }
      }
      const content = {
        transcript: sample,
        timedTranscript: '',
        url,
        source: item.video.source || '',
        bvid: item.video.bvid || '',
        genre,
        category,
      }
      let result = null
      // 模型偶发超时/限流时 summarize 会返回 fallback（other 且无置信度和依据），重试一次再判失败。
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        result = await summarize(ctx, {}, { title: item.video.title || title, content })
        const fallback = result.contentType === 'other' && !result.typeReason && (result.typeConfidence === null || result.typeConfidence === undefined)
        if (!fallback || attempt === 2) break
      }
      const actual = result.contentType || 'other'
      const ok = actual === item.expected
      const confidence = result.typeConfidence === null || result.typeConfidence === undefined ? '-' : result.typeConfidence
      const lines = [
        (ok ? 'PASS  ' : 'FAIL  ') + item.expected + ' -> ' + actual + '  conf=' + confidence + '  chars=' + sample.length + '  ' + title,
      ]
      if (result.typeReason) lines.push('      reason: ' + result.typeReason)
      return { status: ok ? 'pass' : 'fail', lines }
    } catch (error) {
      return { status: 'fail', lines: ['FAIL  ' + item.expected + ' -> error  ' + title, '      ' + (error?.message || error)] }
    }
  }

  const results = new Array(cases.length)
  let cursor = 0
  async function worker() {
    while (true) {
      const index = cursor
      cursor += 1
      if (index >= cases.length) return
      results[index] = await auditCase(cases[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, cases.length) }, () => worker()))
  for (const item of results) {
    if (!item) continue
    for (const line of item.lines) console.log(line)
  }
  const pass = results.filter((item) => item?.status === 'pass').length
  const fail = results.filter((item) => item?.status === 'fail').length
  const skipped = results.filter((item) => item?.status === 'skip').length

  if (run) {
    const total = pass + fail
    console.log('结果：通过 ' + pass + ' / ' + total + '，失败 ' + fail + '，跳过 ' + skipped)
    if (strict && fail > 0) process.exitCode = 1
  }
}

main().catch((error) => {
  console.error('审计失败：' + (error?.message || error))
  process.exitCode = 1
})
