#!/usr/bin/env node
// 只读输出汇总，不接受执行参数或输出档案的位置。
import { resolveConfig } from '../core/lib/config.js'
import { resolveVaultPath } from '../core/lib/obsidian.js'
import { previewStorage } from '../core/lib/storage-preview.js'

if (process.argv.length !== 2) {
  console.error('用法：node scripts/storage-preview.mjs（只读，不接受参数）')
  process.exitCode = 2
} else {
  try {
    const config = resolveConfig({
      ...(process.env.SEEN_VAULT ? { vaultPath: process.env.SEEN_VAULT } : {}),
      ...(process.env.SEEN_STATE_DIR ? { stateDir: process.env.SEEN_STATE_DIR } : {}),
      ...(process.env.SEEN_NOTE_ROOT ? { noteRoot: process.env.SEEN_NOTE_ROOT } : {}),
    })
    const report = await previewStorage({ ...config, vaultPath: resolveVaultPath(config) })
    console.log(JSON.stringify(report, null, 2))
    if (!report.rehearsal.ok) process.exitCode = 1
  } catch {
    console.error('无法核对本机配置，请检查笔记库和状态目录。')
    process.exitCode = 1
  }
}
