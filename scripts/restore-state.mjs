#!/usr/bin/env node
import { join } from 'node:path'

import { resolveConfig } from '../core/lib/config.js'
import { withInstanceLock } from '../core/lib/instance-lock.js'
import { inventory, storageReasons } from '../core/lib/storage-guard.js'
import { resolveVaultPath } from '../core/lib/obsidian.js'
import { listStateBackups, loadState, restoreStateBackup } from '../core/lib/state.js'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const from = args.indexOf('--from')
const slot = from < 0 ? 'latest' : args[from + 1]
const allowed = new Set(['--apply', '--from', ...(from < 0 ? [] : [slot])])
if (!['latest', 'previous'].includes(slot) || args.some(arg => !allowed.has(arg))) {
  console.error('用法：node scripts/restore-state.mjs [--from latest|previous] [--apply]')
  process.exit(2)
}

const config = resolveConfig({
  ...(process.env.SEEN_VAULT ? { vaultPath: process.env.SEEN_VAULT } : {}),
  ...(process.env.SEEN_STATE_DIR ? { stateDir: process.env.SEEN_STATE_DIR } : {}),
  ...(process.env.SEEN_NOTE_ROOT ? { noteRoot: process.env.SEEN_NOTE_ROOT } : {}),
})
const { stateDir } = config
const statePath = join(stateDir, 'state.json')
try {
  if (apply) {
    const result = await withInstanceLock(stateDir, async () => {
      // 当前登记可能已损坏。本命令仅恢复本机快照，不要求原文已同步齐全。新档案不得降级。
      if (loadState(statePath).libraryId) throw new Error(storageReasons['storage-archive'])
      const backup = listStateBackups(statePath).find(entry => entry.slot === slot && entry.valid)
      if (!backup) throw new Error('所选状态备份不存在或无法读取')
      const candidate = loadState(backup.path, { strict: true })
      const scan = await inventory({ vaultPath: resolveVaultPath(config), noteRoot: config.noteRoot })
      if (scan.archive || candidate.libraryId) throw new Error(storageReasons['storage-archive'])
      if (!scan.complete) throw new Error(storageReasons['storage-symlink'])
      return restoreStateBackup(statePath, slot)
    })
    console.log('已从备份恢复：' + result.path)
    if (result.preservedPath) console.log('恢复前的原文件已保留：' + result.preservedPath)
  } else {
    const backups = listStateBackups(statePath)
    for (const backup of backups) {
      const detail = backup.valid ? '可恢复（' + new Date(backup.updatedAt).toLocaleString('zh-CN') + '）'
        : backup.missing ? '还没有备份' : '无法读取或格式无效'
      console.log(backup.slot + ' · ' + detail + ' · ' + backup.path)
    }
    if (backups.some(backup => backup.valid && backup.slot === slot)) {
      console.log('预览完成。退出 Seen 后可加 --apply 恢复 ' + slot)
    } else {
      console.error('所选备份不可用，可检查另一份或使用自己的状态备份')
      process.exitCode = 1
    }
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
