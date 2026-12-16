# E3 · Obsidian 外部重命名/移动安全恢复协议（v1 草案）

状态：草案 v1，待第 1 轮独立只读评审。评审通过前不得实现、不得修改持久化格式。

## 0. 范围与非目标

本协议只处理一种情况：用户在 Obsidian 外部把已登记的视频笔记**重命名或移动到笔记库内的另一个路径**，导致 Seen 的 `state.json` / 学习档案仍指向旧路径。

必须满足：

- 必须由用户主动触发，先只读预览，再显式确认；不得在启动、轮询或后台任务中自动改路径。
- 严禁仅凭 `bvid` / `videoId` / 标题自动改路径；同源多篇、复制副本、标题相同都必须进入人工选择。
- 匹配优先级固定为：`noteId + 来源身份` → `唯一来源 + 分P + 摘要` → `人工选择`。前两级只能作为预览建议，实际提交仍必须逐条显式确认。
- 确认后同步笔记路径、笔记内稳定身份、字幕归属、学习档案、卡片/历史 session 引用、索引和派生页。
- 预览不写盘、不调用模型、不把笔记正文或手写区放进响应或日志。
- 不做批量自动迁移；不处理用户没有确认的笔记；不清理旧版本、旧字幕或旧文件。

非目标：

- 不替用户在 Obsidian 里移动文件；用户先移动，Seen 只恢复登记。
- 不自动重写用户手写的 `[[旧标题]]` 双链；只重建生成页、索引和登记路径。
- 不把旧格式（没有 `seen-meta`）的笔记自动升级；这类笔记在 v1 中只能预览，不能提交恢复。
- 不恢复跨笔记库移动；`vaultPath` 变化不属于本协议。
- 不替代学习档案的换机接管、回退演练或版本恢复。

## 1. 必须保持的不变量

1. **用户原文不被覆盖**：只允许在 `seen-meta` 中补 `noteId`，以及同步字幕 frontmatter 的 `notePath`。正文、手写区、个人回顾必须逐字节保持不变；写入前后比较 `manualStart()` 切出的手写区，任何差异都中止。
2. **历史事件不被改写**：卡片评分、复习 session 的 `at` / `rating` / `cardId` 内容不变；恢复只更新路径引用，不重排、不重算、不补写事件。
3. **身份稳定**：有合法 `noteId` 的笔记在移动前后必须得到同一个 `noteKey`、同一组 `cardId`、同一个版本目录键。
4. **无自动选择**：即使预览命中 `noteId + 来源身份`，提交请求仍必须携带该条 decision 和 `confirmed: true`。
5. **先备份后写入**：备份失败时不写任何笔记、字幕、状态或档案。
6. **预览结果可失效**：预览后状态或文件发生变化，提交必须拒绝并要求重新预览。
7. **单实例、单写入者**：恢复不绕过实例锁、学习档案写入权或 TCC 访问保护。

## 2. 稳定身份 `noteId`

`noteId` 为 64 位小写十六进制字符串，与 `cardId` 长度相同，但语义独立。

### 2.1 新笔记

- 首次生成笔记时生成一次：`randomBytes(32).toString("hex")`，不得由 `bvid`、标题或路径单独推导。
- 同时写入两处：文末 `seen-meta` 的 `noteId`，以及 `state.json` 中该视频行的 `noteId`。
- 后续重写、重整理、改题、移动都沿用同一个 `noteId`，不得重新生成。

### 2.2 旧笔记

- 没有 `noteId` 的旧笔记不自动批量补写。
- 第一次被本协议确认恢复时，把旧身份键 `legacyKey = digest(JSON.stringify([videoIdentity(row), row.notePath]))` 作为该笔记的 `noteId`。这样 `noteKey`、`cardId`、版本目录键和已有学习进度全部保持不变。
- 若旧笔记的 `seen-meta` 已经带了 `noteId`，但状态行没有：只有在该 `noteId` 恰好等于 `legacyKey` 时才接受；否则报 `recovery-note-id-conflict`，避免悄悄换掉卡片身份。

### 2.3 `noteKey` 解析顺序

`noteKey(row)` 固定为：

1. `row.noteId` 是合法 64 位小写十六进制时，直接返回它；
2. 否则回退到旧算法 `digest(JSON.stringify([videoIdentity(row), row.notePath]))`。

因此：旧笔记在恢复前行为完全不变；旧笔记恢复时写入 `noteId = legacyKey`，行为也不变；新笔记从生成开始就与路径解耦。

`noteId` 不得重复。预览和提交都必须检查所有已登记行、`state.removed` 与候选笔记，发现重复即 `recovery-note-id-conflict`。

## 3. 候选发现

### 3.1 缺失登记

从当前 `state.subjects` 中取出有 `notePath`、但该路径在笔记库中不存在的行。逐行返回：

- `noteId`（可能为空）、`notePath`、`legacyKey`；
- `subject`、`identity`（`videoIdentity(row)`）、`title`、`summary`；
- `transcriptPath`、`removed`（是否在 `state.removed` 中）；
- `candidates`（见 3.3）。

`summary` 只从受管正文的 `> [!abstract]` 段取前 160 个字符；不返回正文、手写区或个人回顾。

### 3.2 未登记文件

只扫描 `noteRoot` 下满足以下全部条件的 Markdown 文件：

- 不是已登记 `notePath`；
- 不在 `资料/`、`_备份/`、`资料/学习记录/` 下；
- 不是根目录生成页（`总览.md`、`视频索引.md`、`概念索引.md`、`标签索引.md`）；
- 能解析出 `seen-meta`，且 `type === "video-note"`、`format === 5`；
- 通过 `resolveSafeVaultPath` 的真实路径校验，不是符号链接。

逐条返回 `notePath`、`subjectHint`、`noteId`、`identity`、`title`、`summary`、`format`、`hasSeenMeta`、`hasTranscript`。

### 3.3 建议匹配

对每个缺失登记，按以下顺序给候选：

1. **high · `noteId+source`**：候选的 `noteId` 与登记行 `noteId` 相同，且 `videoIdentity` 完全一致。若同一 `noteId` 出现在多个未登记文件，全部降为 `conflict`。
2. **likely · `source+page+summary`**：登记行没有 `noteId`，候选也没有 `noteId`；`videoIdentity` 完全一致；该身份在缺失行中只出现一次、在未登记文件中只出现一次；且归一化标题完全一致，或受管摘要前 120 字完全一致。
3. **manual**：其余能展示给用户的候选。同源多篇、标题/摘要不一致、复制副本、多个候选，一律只能 manual。
4. **conflict**：`noteId` 或来源身份明确矛盾的候选。conflict 不可提交。

归一化只做：Unicode NFC、CRLF/CR 转 LF、连续空白折叠为单个空格、首尾 trim。不做大小写、标点、Markdown 或同义词归一。

预览可以给出建议，但不得自动勾选；前端必须让用户逐条选择并再次确认。

## 4. 只读预览接口

### 4.1 路由

`POST /api/notes/recovery/preview`

- 请求体必须是 JSON 对象，且只允许空对象 `{}`；不接受客户端传入任意路径。
- 该路由加入 `READ_ONLY_POSTS`，在通用只读闸之前走专用分支；只读模式允许预览。
- 不写 `state.json`、不写档案、不写日志内容、不调用模型、不写 `usage.json`。

### 4.2 成功响应

```json
{
  "ok": true,
  "previewId": "<64位小写hex>",
  "expiresAt": 1760000000000,
  "mode": "legacy" | "archive-v2" | "archive-v3",
  "writable": true,
  "missing": [
    {
      "noteId": "<64位hex或null>",
      "notePath": "视频笔记/笔记/地理/某篇.md",
      "legacyKey": "<64位hex>",
      "subject": "地理",
      "identity": "bilibili:BV1xxxxxxxxx:p2",
      "title": "某篇",
      "summary": "受管摘要前160字",
      "transcriptPath": "视频笔记/资料/字幕/某篇.md",
      "removed": false,
      "candidates": [
        { "nextPath": "视频笔记/笔记/地理/新名字.md", "confidence": "high", "reason": "noteId+source", "warnings": [] }
      ]
    }
  ],
  "unregistered": [
    { "notePath": "视频笔记/笔记/地理/新名字.md", "subjectHint": "地理", "noteId": "<64位hex或null>", "identity": "bilibili:BV1xxxxxxxxx:p2", "title": "新名字", "summary": "受管摘要前160字", "format": 5, "hasSeenMeta": true, "hasTranscript": true }
  ],
  "warnings": []
}
```

- `previewId` 为进程内随机 64 位小写 hex，TTL 10 分钟，最多保留 1 个有效预览；新预览使旧预览失效。
- 预览同时保存内部指纹：`businessState`、`state.libraryId`、库存路径与哈希、学习档案清单哈希、模式与写入权。指纹不返回给客户端。
- 没有缺失登记或没有未登记文件时，仍返回 200 与空数组，不报错。

## 5. 提交接口

`POST /api/notes/recovery/apply`

请求体：

```json
{
  "previewId": "<64位hex>",
  "decisions": [
    { "previousPath": "视频笔记/笔记/地理/旧名字.md", "nextPath": "视频笔记/笔记/地理/新名字.md", "confirmed": true }
  ]
}
```

- `decisions` 必须非空，最多 50 条；每条必须显式 `confirmed: true`。
- `previousPath` 必须仍属于预览中的缺失登记；`nextPath` 必须属于预览中的未登记文件；不得新增预览外的路径。
- 同一 `previousPath` 或 `nextPath` 只能出现一次；目标不得已被登记。
- 提交接口不在 `READ_ONLY_POSTS` 中，必须在通用只读闸前走专用分支并返回完整四字段错误。

### 5.1 成功响应

```json
{
  "ok": true,
  "applied": [
    { "previousPath": "…", "nextPath": "…", "noteId": "<64位hex>", "subject": "地理" }
  ],
  "backupPath": "~/.seen/backups/recovery/20261216-094500-a1b2c3d4",
  "warnings": [],
  "remaining": { "missing": 0, "unregistered": 0 }
}
```

`remaining` 为恢复后重新扫描的计数；索引重建失败不撤销恢复，只在 `warnings` 中追加固定文案「索引重建失败，下次启动会重试」。

## 6. 提交前校验

按顺序执行，任一失败立即中止且不写状态：

1. `previewId` 存在且未过期；
2. 当前状态指纹与预览时一致；
3. 队列为空，没有 `pendingVideos`、`pendingReviews`、`pendingEdit`、未完成 `pendingBatch` 或正在进行的批次；否则 `recovery-busy`；
4. 实例锁仍在，TCC 访问正常；
5. 每条 decision 的 `previousPath` 仍缺失、`nextPath` 仍未登记；
6. 候选仍满足预览时的身份约束；`conflict` 一律拒绝；
7. 目标路径通过 `normalizeNoteRoot`、相对路径、`..`、绝对路径、盘符、URL scheme、控制字符、符号链接校验；
8. 目标路径的 `seen-meta` 可解析；旧格式返回 `recovery-unsupported-note`；
9. 目标笔记的 `noteId` 与登记行一致，或双方都为空、可按 2.2 写入 `legacyKey`；
10. 字幕候选唯一且归属可核对；否则 `recovery-transcript-conflict`。

## 7. 同步映射

每条确认的 `oldPath -> newPath` 同步以下内容：

| 位置 | 变更 |
|---|---|
| `state.subjects[subject].videos[]` | `notePath = newPath`；写入 `noteId`；`transcriptPath` 如字幕同步则更新 |
| `state.removed` | 键从 `oldPath` 移到 `newPath`；对象内 `notePath` 更新 |
| `state.seen` | 所有 `entry.notePath === oldPath` 的条目更新为 `newPath` |
| `state.kept` | 键从 `oldPath` 移到 `newPath` |
| `state.learning.notes` | 键不变（`noteKey` 稳定）；条目内 `notePath` 更新 |
| `state.learning.cards` | 所有 `notePath === oldPath` 的卡片条目更新为 `newPath`；`cardId` 不变 |
| `state.learning.sessions` | 所有 `notePath === oldPath` 且属于该笔记的 session 更新路径；`at`、`rating`、`cardId` 不变 |
| 字幕 frontmatter | `notePath` 更新为 `newPath`；文件名与笔记名不一致时用 `safeRename` 移到匹配名 |
| 笔记 `seen-meta` | 缺失时补 `noteId`，不碰正文与手写区 |
| 版本目录 | `noteKey` 不变，因此不迁移、不重命名；只允许快照记录新状态 |
| 生成页/索引 | 提交成功后调用 `rebuildKnowledgePages` 重建 |

明确不做：

- 不删除旧字幕、旧版本或旧备份；
- 不自动改写正文里的 `[[旧标题]]`；
- 不移动笔记文件本身；
- 不修改学科、别名、`subjectMerge` 或已移出笔记的 `removedAt`。

## 8. 学习档案兼容（v2 → v3）

当前学习档案的 `note` 记录按“来源 + 路径”的 `noteKey` 保存，移动后会换键并丢失卡片/历史关联，因此 E3 必须把稳定身份写入档案。

- 在 `rowFields` 中增加可选 `noteId`，校验为 64 位小写 hex；旧记录没有该字段仍可读取。
- 读取 v2 档案时，若 `note` 记录没有 `noteId`，在内存中令 `noteId = entry.key`，从而保持旧 `noteKey`、旧 `cardId` 和旧 session 归属不变。
- 新档案写入 manifest `version: 3`；新代码同时读取 v2 与 v3；旧代码看到 v3 必须安全拒绝，不得静默降级。
- v2 档案第一次产生带 `noteId` 的 `note`/`card` 记录时，在同一事务内把 manifest 升为 v3；升级前先做第 9 节的独立备份。
- v3 的 `note` 记录要求 `noteId` 合法且 `entry.key === noteId`；`cardId` 仍由 `noteId + 题目 + 答案` 派生。
- 档案写入仍只经 `storageSession.run` 的短提交段；`relocate` 是新的 action，但只产生现有 v2 记录类型的 `put`，不新增记录类型。
- 完成迁移后，旧笔记的 `noteId = legacyKey`，新笔记的 `noteId` 从创建起稳定；空设备恢复只依赖档案，不需要旧 `state.json`。

若当前处于 `reader`、`blocked` 或没有写入权：预览仍可返回，提交返回 `recovery-writer-required` 或 `recovery-read-only`，不得绕过写入权。

## 9. 备份、写入顺序与幂等

### 9.1 独立备份

提交前创建：

`<stateDir>/../backups/recovery/<YYYYMMDD-HHmmss>-<8位hex>/`

内含：

- `state.json`；
- `notes/<相对路径>`：每条受影响笔记的原文；
- `transcripts/<相对路径>`：每条受影响字幕的原文；
- 若启用学习档案，复制 `资料/学习记录/` 下清单与全部分卷；
- `manifest.json`：时间、vaultPath、noteRoot、每条文件的 SHA-256、原因「E3 recovery」。

备份目录不得覆盖已有目录；写入失败返回 `recovery-backup-failed`，此时尚未改任何文件。备份不自动清理。

### 9.2 写入顺序

1. 备份；
2. 给受影响笔记补 `noteId`（只改 `seen-meta`）；
3. 同步字幕 frontmatter，必要时 `safeRename`；
4. 提交状态/学习档案（legacy 走 `saveState`，archive 走 `storageSession.run("relocate", …)`）；
5. 重建索引与派生页。

第 2、3 步失败：状态未变，返回 `recovery-write-failed`；已写入的 `noteId` 是幂等的，下一次预览会识别并继续。

第 4 步失败：返回 `recovery-state-save-failed`，笔记的 `noteId` 和字幕可能已更新；用户可从备份恢复，或再次预览后重试。不得声称已恢复。

第 5 步失败：恢复已提交，只在 `warnings` 提示，不撤销。

### 9.3 幂等

- 同一条 decision 重复提交：已恢复的 `previousPath` 不再缺失，返回 `recovery-not-missing`，不重复写。
- 同一 `noteId` 已写入笔记和状态时再次提交，状态指纹会变化，必须先重新预览；重新预览后该行不再 missing。
- 不允许通过重试把 `conflict` 变成成功。

## 10. 只读状态与路由白名单

### 10.1 预览

预览允许在以下状态运行：`legacy` 未登记保护、`storage-unregistered`、`archive-v2`/`archive-v3` 的 `writer` 或 `reader`，只要 `state.json` 可读且 vault 可访问。

以下状态返回 `recovery-not-allowed`：`state-unreadable`、`storage-conflict`、`storage-symlink`、`storage-unavailable`、实例锁不持有、vault 被 TCC 阻断。

### 10.2 提交

允许提交的状态只有：

1. `legacy` 模式，且唯一的只读原因是 `storage-unregistered`（没有学习档案、没有其他保护项）；
2. 学习档案 `writer` 模式，且没有 pending/批次/队列。

以下情况拒绝：

- `reader` → `recovery-writer-required`；
- `blocked`、`storage-archive` 保护、锁、TCC → `recovery-read-only`；
- 队列/批次/待提交 → `recovery-busy`；
- 任何 `storage-conflict` / `storage-symlink` / `state-unreadable` → `recovery-not-allowed`。

`/api/notes/recovery/preview` 加入 `READ_ONLY_POSTS`；`/api/notes/recovery/apply` 不加，必须在通用只读闸前由专用分支处理并返回四字段。

## 11. 隐私与安全

- 预览只读 `seen-meta`、受管正文摘要、路径与状态索引；不读手写区、个人回顾、历史版本、字幕正文。
- 预览/提交都不调用 `ctx.llm`、不写 `usage.json`、不记录笔记正文或标题列表到 `poll.log`；日志只留计数、错误码和路径哈希。
- 不读取、不记录 Cookie、API Key、请求头。
- 所有路径只来自服务端扫描结果；客户端不能指定任意系统路径。
- 目标文件必须是普通文件，拒绝符号链接、`..`、绝对路径、盘符、URL scheme、控制字符。
- 手写区在笔记补 `noteId` 前后必须逐字节一致；不一致立即中止。

## 12. 错误矩阵

所有 `/api/notes/recovery/*` 错误统一为：

`{ ok: false, code, message, error }`，且 `error === message`。

| HTTP | code | message |
|---|---|---|
| 400 | invalid-json | 请求内容不是有效的 JSON |
| 400 | invalid-json-object | 请求内容必须是 JSON 对象 |
| 400 | invalid-input | 恢复参数无效 |
| 400 | invalid-preview-id | 恢复预览编号无效 |
| 400 | invalid-decision | 恢复选择无效 |
| 403 | invalid-request-host / untrusted-request-host / cross-site-request | 沿用共享前置文案 |
| 409 | recovery-preview-expired | 恢复预览已过期，请重新扫描 |
| 409 | recovery-conflict | 笔记库或登记在预览后发生变化，请重新扫描 |
| 409 | recovery-busy | 请暂停收录并等待当前任务结束 |
| 409 | recovery-not-allowed | 当前状态不能执行恢复，请先处理其他保护项 |
| 409 | recovery-read-only | 当前为只读模式，不能执行恢复 |
| 409 | recovery-writer-required | 当前设备没有学习档案写入权，请先交接 |
| 409 | recovery-vault-blocked | 无法访问笔记库，请先授权目录访问 |
| 409 | recovery-locked | 另一个实例正在写入 |
| 409 | recovery-not-missing | 原笔记仍然存在，不需要恢复 |
| 409 | recovery-already-registered | 目标路径已经登记 |
| 409 | recovery-note-id-conflict | 笔记身份与登记不一致 |
| 409 | recovery-ambiguous | 存在多个可能的对应笔记，请手动选择 |
| 409 | recovery-unsupported-note | 这篇笔记不是当前版式，暂不能写入稳定身份 |
| 409 | recovery-transcript-conflict | 字幕归属无法确认 |
| 413 | request-too-large | 请求体过大 |
| 415 | unsupported-media-type | 请求必须使用 application/json |
| 500 | recovery-backup-failed | 恢复备份失败，未写入任何更改 |
| 500 | recovery-write-failed | 恢复写入失败，请查看备份和日志 |
| 500 | recovery-state-save-failed | 恢复状态保存失败，请重试或从备份恢复 |

## 13. UI 最低语义

- 入口在「设置 → 数据与恢复」；名称为「外部移动恢复」。
- 只有用户点击「扫描缺失笔记」才请求预览；不自动轮询、不自动提交。
- 显示缺失登记、未登记文件、建议候选与置信度；`conflict` 标红且不可选。
- 每条缺失必须由用户选择目标并勾选「我确认这是同一篇笔记」；不能一键全部恢复。
- 提交前显示备份位置；成功后显示已恢复条数、备份路径和剩余条数。
- 只读、忙、写入权不足时显示具体原因，不显示误导性的成功提示。

## 14. 验收清单

1. 新笔记生成后 `seen-meta.noteId` 与 `state` 行一致；重写/重整理不改变 `noteId`。
2. 旧笔记恢复时 `noteId = legacyKey`；恢复前后 `noteKey`、`cardId`、版本目录键完全不变。
3. `noteId + 来源` 命中只作为 high 建议；缺少 `confirmed: true` 时提交 400。
4. 同源多篇、复制副本、标题相同、摘要不同时只能 manual，不能自动建议为 high/likely。
5. `noteId` 或来源身份矛盾时 `conflict`，提交 409 `recovery-note-id-conflict`。
6. 预览在 `storage-unregistered` 只读状态可用，且不写 state、不写档案、不写日志内容、不调用模型。
7. 提交后 `state.subjects`、`removed`、`seen`、`kept`、`learning.notes/cards/sessions`、字幕 frontmatter 全部同步；session 的 `at`/`rating`/`cardId` 不变。
8. 提交后重启：不重复恢复、不重复计分、索引与手册重建；再次预览 remaining 为 0。
9. 空设备只复制 vault：从学习档案恢复后 `noteId`、卡片归属、session 归属与路径一致。
10. 学习档案 v2 读取兼容；第一次带 `noteId` 的提交升级为 v3；旧版本读取 v3 必须安全拒绝，不得静默改写。
11. 备份存在且包含 state、受影响笔记/字幕、档案清单与全部分卷；备份失败时没有任何写入。
12. 第 2 或第 3 步失败后重试幂等；第 4 步失败不声称成功；第 5 步失败只告警。
13. 预览/提交响应、日志、`usage.json` 不含手写区、个人回顾、Cookie、API Key。
14. 恶意路径、符号链接、超出 preview 的 decision、重复目标全部拒绝；旧 `/api/notes/open`、`/api/queue/*`、`/api/scan` 不回归。
15. `npm run check && npm test`、menubar 构建、隔离 `storage:preview` / `self-check` / `check-learning` 全过。

## 15. 评审记录

| 轮次 | 日期 | 评审人 | 对象 | 结论 | 阻断项 |
|---|---|---|---|---|---|
| 第 1 轮 | 待填 | Lane V | 本文件 v1 | 待评审 | — |

## 16. 决策与后续

- 采用稳定 `noteId` 作为 `noteKey` 首选；旧笔记首次恢复时固化 `legacyKey`，避免批量迁移。
- 预览只读，提交必须逐条显式确认；不提供一键恢复。
- 学习档案增加可选 `noteId` 并在首次写入时升级 v3；v2 继续可读，旧版本对 v3 安全拒绝。
- 字幕只同步归属与匹配文件名；不删除旧字幕，不自动改写用户正文双链。
- 待评审确认：是否在 v1 支持旧格式笔记、是否把「资料/学习记录」备份纳入独立备份、以及 v3 升级是否应要求用户额外确认。
