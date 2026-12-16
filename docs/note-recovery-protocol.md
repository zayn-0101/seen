# E3 · Obsidian 外部重命名/移动安全恢复协议

状态：草案 v7，已按第 1 轮评审 LV-E3-01～LV-E3-11 与第 2 轮评审 LV-E3-21～LV-E3-31 修订，待第 3 轮独立只读评审。评审通过前不得实现、不得改动任何持久化字节。

## 0. 范围与非目标

本协议只处理一种情况：用户在 Obsidian 外部把已登记的视频笔记**重命名或移动到笔记库内的另一个路径**，导致 Seen 的 `state.json` / 学习档案仍指向旧路径。

必须满足：

- 必须由用户主动触发，先只读预览，再逐条显式确认；不得在启动、轮询或后台任务中自动改路径。
- 严禁仅凭 `bvid` / `videoId` / 标题自动改路径；同源多篇、复制副本、标题相同都必须进入人工选择。
- 匹配优先级固定为：`noteId + 来源身份` → `唯一来源 + 分P + 摘要` → `人工选择`。前两级只是预览建议，提交仍必须逐条确认。
- 确认后同步笔记路径、笔记内稳定身份、字幕归属、学习档案、卡片引用、索引和派生页。
- 预览不写盘、不调用模型、不把笔记正文或手写区放进响应或日志。
- 不做批量自动迁移；不清理旧版本、旧字幕或旧文件。

非目标：

- 不替用户在 Obsidian 里移动文件；用户先移动，Seen 只恢复登记。
- 不自动重写用户手写的 `[[旧标题]]` 双链；只重建生成页、索引和登记路径。
- 不把旧格式（无 `seen-meta` 或 `format < 5`）的笔记升级；这类笔记只能预览，提交返回 `recovery-unsupported-note`。
- 不恢复跨笔记库移动；`vaultPath` 变化不属于本协议。
- 不替代换机接管、回退演练或版本恢复。

## 1. 必须保持的不变量

1. **用户原文不被覆盖**：只允许在 `seen-meta` 中补 `noteId`，以及同步字幕 frontmatter 的 `notePath`。正文、手写区、个人回顾必须逐字节不变；写入前后比较手写区，任何差异都中止。
2. **历史事件不被改写**：卡片评分与复习 session 的 `cardId` / `notePath` / `at` / `rating` 字节不变；不重排、不重算、不补写事件、不改写历史路径。
3. **身份稳定**：有合法 `noteId` 的笔记在移动前后得到同一个 `noteKey`、同一组 `cardId`、同一个版本目录键。
4. **无自动选择**：即使预览命中 `noteId + 来源身份`，提交请求仍必须携带该条 decision 和 `confirmed: true`。
5. **先备份后写入**：备份失败时不写任何笔记、字幕、状态或档案。
6. **预览结果可失效**：预览后状态或文件发生变化，提交必须拒绝并要求重新预览。
7. **单实例、单写入者**：恢复不绕过实例锁、学习档案写入权或 TCC 访问保护。
8. **不升档案版本**：本协议不修改 `清单.md` 的版本号，不新增记录类型；只允许在 note 记录中新增两个可选字段（见第 8 节）。

## 2. 稳定身份 `noteId`

`noteId` 为 64 位小写十六进制字符串，与 `cardId` 等长但语义独立。

### 2.1 新笔记

- 首次生成笔记时确定一次，取值规则：
  1. 先算 `legacyKey = digest(JSON.stringify([videoIdentity(row), finalNotePath]))`，其中 `finalNotePath` 必须是 `writeVideoNote` 完成重名冲突消解后返回的最终 `relPath`（`core/lib/obsidian.js:342-360` 可能追加 ` (tag)` / ` (tag-index)`），不得使用调用前的计划路径；
  2. 若该值已被**另一篇逻辑笔记**占用（判定见 2.4 末尾），改用 `randomBytes(32).toString("hex")`；
  3. 否则直接使用该 `legacyKey`。
- 写入顺序固定：先按 2.1 算出 `noteId`，把它写进本次渲染的 `seen-meta` 再落盘，随后在同一事务内把同一个值写入 `state.json` 行；不允许先落盘再二次改写笔记来补 `noteId`。若渲染时拿不到最终路径（例如 `writeVideoNote` 尚未返回），必须先完成落盘再在同一次提交里补写一次 `seen-meta`，并把该次补写计入备份范围。
- 后续重写、重整理、改题、移动都沿用同一个 `noteId`，不得重新生成。

优先用 `legacyKey` 的理由：`state.json` 侧旧代码仍按 `digest([videoIdentity, notePath])` 计算 `noteKey`，笔记未被重命名时新旧版本得到同一个键，卡片与版本目录不漂移。注意这个收益**只覆盖 `state.json`**：学习档案里出现 `noteId` 字段后，旧版本一律 fail-closed（见 8.1），与是否改名无关。

### 2.2 旧笔记

- 没有 `noteId` 的旧笔记不自动批量补写。
- 第一次被本协议确认恢复时，把旧身份键 `legacyKey = digest(JSON.stringify([videoIdentity(row), row.notePath]))` 作为该笔记的 `noteId`。这样 `noteKey`、`cardId`、版本目录键和已有学习进度全部保持不变。

### 2.3 `noteKey` 解析顺序

`noteKey(row)` 固定为：

1. `row.noteId` 是合法 64 位小写十六进制时，直接返回它；
2. 否则回退到旧算法 `digest(JSON.stringify([videoIdentity(row), row.notePath]))`。

旧笔记恢复前行为不变；恢复时写入 `noteId = legacyKey`，行为也不变；新笔记从生成起与路径解耦。

### 2.4 身份接管矩阵（关闭 LV-E3-02）

提交前对每条 decision 计算：`L = legacyKey(旧登记行)`；`R = 登记行现有 noteId`（可空）；`N = 目标笔记现有 noteId`（可空）。只接受下表四种组合：

| 组合 | 条件 | 动作 |
|---|---|---|
| A | `R` 空、`N` 空 | 写入 `noteId = L` 到目标笔记与登记行 |
| B | `R` 空、`N` 有值 | 仅当 `N === L` 时接管：把 `N` 写入登记行；否则 `recovery-note-id-conflict` |
| C | `R` 有值、`N` 空 | 把 `R` 写入目标笔记 |
| D | `R` 有值、`N` 有值 | 仅当 `R === N` 时通过；否则 `recovery-note-id-conflict` |

组合 B/C 正是“上一次提交只完成了一半”的可重入路径：无论先写笔记还是先写状态，下一次预览都会落到 B 或 C 并继续，不会因为“双方必须都为空”而卡死。

`noteId` 唯一性只约束**不同逻辑笔记**：允许登记行与它自己的 `state.removed` 副本、以及本次配对的目标笔记共享同一 `noteId`；只有多个独立文件或多个独立登记行主张同一 `noteId` 时才报 `recovery-note-id-conflict`（关闭 LV-E3-07）。

判定「同一逻辑笔记」的规则（关闭 LV-E3-25）：`state.removed` 的副本由 `study.js:504-514` 用 `{...row, removedAt}` 整行复制而来，因此它的 `videoIdentity` 与 `notePath` 必然与登记行相同。占用检查必须先按 `videoIdentity + notePath` 把这类自身副本剔除，再判断是否与其他逻辑笔记冲突；不得把自身 `state.removed` 副本当作占用而回退随机值或报冲突。

### 2.5 路径历史 `pathHistory`（v3 新增，修正 v2 的弱化风险）

学习档案的历史 session 必须保留当时的 `notePath`，不能改写；但校验又必须能区分“合法的旧路径”和“写错的路径”。因此 note 记录新增可选字段 `pathHistory`：

- 类型为字符串数组，元素必须是笔记根下的安全相对路径（与 `notePath` 同规则），去重、按时间顺序追加；
- **不淘汰**（关闭 LV-E3-21）：历史 session 永不改写，任何被 session 引用过的旧路径都必须长期可校验；因此 `pathHistory` 不设淘汰上限，也不允许为了控制长度删除旧元素。条数超过 50 时仅在预览 `warnings` 追加「这篇笔记的移动历史较长」提示，不影响校验与提交；
- 新笔记初始为空数组或不写该字段；
- 每次确认恢复时，把 `previousPath` 追加到 `pathHistory`（若已存在则移到末尾），并随 note 记录一起提交；
- 旧记录没有该字段时按空数组处理。

`pathHistory` 是**校验白名单**，不是显示数据：它只用于证明某条历史 session 的旧路径确实属于这篇笔记，不参与搜索、索引或 UI。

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
- 通过 `core/lib/vault-path.js` 的 `resolveVaultPath`（真实路径）校验，不是符号链接。

逐条返回 `notePath`、`subjectHint`、`noteId`、`identity`、`title`、`summary`、`format`、`hasSeenMeta`、`hasTranscript`。

### 3.3 建议匹配

对每个缺失登记，按以下顺序给候选：

1. **high · `noteId+source`**：候选的 `noteId` 与登记行 `noteId` 相同，且 `videoIdentity` 完全一致。若同一 `noteId` 出现在多个**独立**未登记文件，全部降为 `conflict`。
2. **likely · `source+page+summary`**：登记行与候选都没有 `noteId`；`videoIdentity` 完全一致；该身份在缺失行中只出现一次、在未登记文件中只出现一次；且归一化标题完全一致，或受管摘要前 120 字完全一致。
3. **manual**：其余可展示候选。同源多篇、标题/摘要不一致、复制副本、多个候选，一律只能 manual。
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
  "mode": "legacy" | "archive",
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

### 5.1 稳定操作编号（关闭 LV-E3-09）

`operationId = digest(previewId + ":" + JSON.stringify(规范化 decisions))`，其中规范化 decisions 为按 `previousPath` 升序排列的 `[previousPath, nextPath]` 数组。

- `relocate` 必须把该 `operationId` 传给 `storage-session.js` 的 `relocate` 专用路径，并在 `learning-journal.js` 的 `requestFor` 中增加 `relocate` 分支，返回 `hash(["relocate", operationId])`。
- 注意 `operation()` 会对传入值再做一次 `digest`（`learning-journal.js:117`），因此「档案里已存在该 `operationId`」必须按 `digest(operationId)` 查 `journal.operations`，不能按原字符串查（关闭 LV-E3-27）。
- 同一 `previewId` + 同一 decisions 重复提交：档案里已存在该 `operationId` 时返回 `{ ok: true, repeated: true, applied: [] }`，不重复写。
- **幂等查询必须先于第 6 节的预检**（关闭 LV-E3-24）：第 6 节第 5 条要求 `previousPath` 仍缺失，而首次成功后它已不再缺失，按原顺序会先返回 `recovery-not-missing`，使 `repeated` 永远不可达。固定顺序为：解析 `previewId`/`decisions` → 计算 `operationId` → 查档案 `operation` → 命中即 `repeated` → 未命中才执行第 6 节全部预检。
- 因此「重放旧 decisions」有两种结果，互斥且可判定：档案已有该 `operationId` 返回 `repeated`；档案没有（例如换了 `previewId` 重新预览）返回 `recovery-not-missing`。
- 同一 `previewId` + 不同 decisions：`operationId` 不同，但预览已被消费，返回 `recovery-preview-expired`，要求重新扫描。
- 两个并发请求：先到者持有实例锁并提交；后到者要么命中 `repeated`，要么因指纹变化返回 `recovery-conflict`。

### 5.2 成功响应

```json
{
  "ok": true,
  "repeated": false,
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
7. 目标路径通过相对路径、`..`、绝对路径、盘符、URL scheme、控制字符、符号链接校验；
8. 目标路径的 `seen-meta` 可解析且 `format === 5`；否则 `recovery-unsupported-note`；
9. 按 2.4 身份接管矩阵判定，组合 B 的 `N` 必须等于 `L`，组合 D 必须 `R === N`；
10. 字幕候选唯一且归属可核对；否则 `recovery-transcript-conflict`。

## 7. 同步映射

每条确认的 `oldPath -> newPath` 同步以下内容（关闭 LV-E3-03、LV-E3-06）：

| 位置 | 变更 |
|---|---|
| `state.subjects[subject].videos[]` | `notePath = newPath`；写入 `noteId`；`pathHistory` 追加 `oldPath`；`transcriptPath` 如字幕同步则更新 |
| `state.removed` | 键从 `oldPath` 移到 `newPath`；对象内 `notePath`、`pathHistory`、`transcriptPath` 同步更新，无字幕时 `transcriptPath` 置空 |
| `state.seen` | 所有 `entry.notePath === oldPath` 的条目更新为 `newPath` |
| `state.kept` | 键从 `oldPath` 移到 `newPath` |
| `state.learning.current` | 等于 `oldPath` 时更新为 `newPath`；不再存在时清空 |
| `state.learning.notes` | 键与内容均不变：`noteFields`（`learning-archive.js:19`）不含 `notePath`，此行为空操作（关闭 LV-E3-30） |
| `state.learning.cards` | 所有 `notePath === oldPath` 的卡片条目更新为 `newPath`；`cardId` 不变 |
| `state.learning.sessions` | **不改写**：`cardId` / `notePath` / `at` / `rating` 全部保持原字节 |
| 字幕 frontmatter | `notePath` 更新为 `newPath`；文件名与笔记名不一致时用 `safeRename({ exclusive: true })` 移到匹配名 |
| 笔记 `seen-meta` | 按 2.4 补 `noteId`，不碰正文与手写区 |
| 学习档案 note 记录 | 键（`noteKey`）不变；`fields` 增加 `noteId` 与 `pathHistory`，`notePath` 更新为 `newPath` |
| 学习档案 file 记录 | 由同一次 `io.scan()` 比对自然生成：旧路径 `remove`，新路径 `put`（哈希为新内容）；不得手工改写 |
| 学习档案 card 记录 | 键（`cardId`）不变；`progress.notePath` 更新为 `newPath` |
| 学习档案 session 记录 | **不写、不删、不改** |
| 版本目录 | `noteKey` 不变，因此不迁移、不重命名 |
| 生成页/索引 | 提交成功后调用 `rebuildKnowledgePages` 重建 |

明确不做：

- 不删除旧字幕、旧版本或旧备份；
- 不自动改写正文里的 `[[旧标题]]`；
- 不移动笔记文件本身；
- 不修改学科、别名、`subjectMerge` 或已移出笔记的 `removedAt`；
- 不覆盖已存在的目标字幕（`safeRename` 必须 `exclusive: true`，冲突即 `recovery-transcript-conflict`，关闭 LV-E3-05）。

## 8. 学习档案兼容（保持 v2，不升版本）

### 8.1 为什么只加可选字段（关闭 LV-E3-08）

`docs/contracts.md` 的 F02 冻结了“保留 v2 格式不升版本”，`docs/obsidian-storage-plan.md:84` 也要求旧文件首次迁移逐字节不变。因此本协议**不升 `清单.md` 版本、不新增记录类型**，只做两处 v2 内允许的扩展：

1. `rowFields` 增加可选 `noteId`（64 位小写 hex）与 `pathHistory`（安全相对路径数组，≤20，去重）；`validateField` 增加对应校验；旧记录没有这两个字段仍可读取。
2. session 记录保持原字节，只把“校验依据”从“必须等于当前路径”改为“等于当前路径，或属于该笔记的 `pathHistory`”。

契约补充在实现阶段写入 `docs/contracts.md` 的 F06（E3 追加条款），内容为：`noteId` 与 `pathHistory` 为可选字段；session 的 `notePath` 为历史值，永不改写；校验按 8.2；旧版本读取含 `noteId` 的新档案时必须以校验失败安全退出，不得静默改写或降级。

**旧版本一律 fail-closed，与是否改名无关**（关闭 LV-E3-22）。已实测：note 记录一旦含 `noteId`，旧代码的 `select(entry.fields, rowFields)`（`learning-archive.js:351`，`rowFields` 在 `:18`）会把未知字段丢弃，再与 `records()` 重算结果深比较（`:446-457`）必然不等，立即抛「学习档案内容或归属校验失败」。因此：

- 不存在「旧版本在笔记未重命名前能读新档案」这种情况，2.1 的 `legacyKey` 收益只在 `state.json` 侧（`noteKey`/`cardId`/版本目录键稳定），不得用来承诺档案层兼容；
- 反过来，旧版本若强行重写档案会丢掉 `noteId`，新代码再按新路径重算 `legacyKey` 就会键不匹配，属于数据损坏；
- 发布说明必须写明：含 `noteId` 的档案只能由新版本读取，降级前先备份，禁止旧版本写入。

### 8.2 session 校验与统计（关闭 LV-E3-01，且不弱化既有测试）

**不采用**“session 只校验 `cards.has(cardId)`”或“恢复时把 session.notePath 改写成当前路径”的方案：前者会让 `core/test/storage.test.js:185`（把 `sessions[0].notePath` 改成「别的笔记」应被拒绝）失效，属于弱化测试；后者会改写历史事件字节，违反不变量 2。

固定方案：

- 存档中的 `session:<ordinal>` 记录保持 `{ cardId, notePath, at, rating }` 原样，永不 replace、永不 remove、永不派生改写。
- `membership` 对每条 session：先要求 `cards.has(session.cardId)`；再要求 `session.notePath === cards.get(session.cardId)` **或** `session.notePath` 属于该卡片所属笔记的 `pathHistory`。
- `pathHistory` 从当前 `rows` 的 note 字段读取，因此空设备只复制 vault 时同样可用。
- `storage.test.js:185` 的「别的笔记」既不是当前路径也不在历史中，仍然失败。
- `learning.js` 的周/月/年统计（`recap` 的 `attempts` 过滤）改为：优先用 `learning.cards[cardId].notePath` 解析当前归属，缺失时回退 `session.notePath`；不再直接用 session 路径与历史行全等匹配。
- `storage-preview` 的归属矛盾判定同样改为按 `cardId` + `pathHistory` 判定；合法历史路径不再报 orphan。

因此移动后：存档零写入即可继续读取；`state.learning.sessions` 保留历史路径；统计、预览、空设备恢复都按卡片归属解析，不丢数据、不误报。

### 8.3 写入与写入权

- `relocate` 是新的 action，但只产生现有 v2 记录类型的 `put`/`remove`：`note:<key>` 的 `noteId` / `pathHistory` / `notePath`，`card:<cardId>` 的 `notePath`，`library:` 的 `current`，以及 `file:<path>` 的旧路径 `remove` 与新路径 `put`。
- 写入只经 `storage-session.js` 的 `relocate` 专用短提交段（不得复用要求 `parts` 不变的 `save()`）；`reader`、`blocked` 或无写入权时提交返回 `recovery-writer-required` 或 `recovery-read-only`。
- 空设备恢复只依赖档案：`noteId` 与 `pathHistory` 来自 note 记录，卡片归属按 8.2 解析，不需要旧 `state.json`。

## 9. 备份、写入顺序与幂等

### 9.1 独立备份

提交前创建：`<stateDir>/../backups/recovery/<YYYYMMDD-HHmmss>-<8位hex>/`，内含：

- `state.json`；
- `notes/<相对路径>`：每条受影响笔记的原文；
- `transcripts/<相对路径>`：每条受影响字幕的原文；
- 若启用学习档案，复制 `资料/学习记录/` 下清单与全部分卷（关闭 LV-E3-11 的第三问）；
- `manifest.json`：时间、vaultPath、noteRoot、每条文件 SHA-256、原因「E3 recovery」。

备份目录不得覆盖已有目录；写入失败返回 `recovery-backup-failed`，此时尚未改任何文件。备份不自动清理。

### 9.2 写入顺序与失败语义（关闭 LV-E3-04）

1. 备份；
2. 进入写入事务：legacy 直接执行；archive 走 `storage-session.js` 新增的专用 `relocate` 分支（见下）；
3. 在事务内给受影响笔记补 `noteId`（只改 `seen-meta`）、同步字幕 frontmatter、必要时 `safeRename({ exclusive: true })`，并更新 `state` 行与 `state.learning` 映射，返回 draft；
4. 同一事务提交：archive 由 `io.scan()` → `append()` → `io.commit()` → `persistState()` 生成 file/note/card 记录差异；legacy 走 `saveState`；
5. 重建索引与派生页。

**不能复用 `save()`**。`storage-session.js:202-203` 在普通保存里要求 `io.scan()` 得到的 `parts` 与 `journal.parts` 完全相等，否则抛「学习档案已变化，已暂停写入」；而恢复的目的正是让笔记路径与文件哈希改变。因此 `storage-session.js` 必须新增 `relocate` 专用路径：

1. `serial` 串行段内检查 writer 与 `disabled()`，执行 `io.verify(journal)`（此时尚未改动任何文件）；
2. `operation("relocate", args)` 幂等检查，命中同一 `operationId` 返回 `{ ok: true, repeated: true }`；
3. 执行 `task(draft)`：改笔记/字幕、改 `state`、写入 `draft`；
4. `io.scan()` → `append(journal, updated, data.documents, "relocate", op)` → `io.commit(data, next)`；
5. `Object.assign(state, draft)` → `persistState()` → `io.finish()`；
6. `io.commit` 之前失败不改档案；`io.commit` 之后 `persistState()` 失败按第 4 步失败语义 `block()`。
7. **`relocate` 不得调用 `io.beginEdit`**（关闭 LV-E3-23）。`run()` 在 `storage-session.js:227` 为非草稿动作写 `storage-edit.json` 意图，重启时 `open()` 在 `:94-106` 会用 `save(edit.action, {}, edit.op)` 重放；`save()` 在 `:202-203` 要求 `io.scan()` 的 `parts` 与 `journal.parts` 完全相等，而恢复后 `documents` 已是新路径与新哈希，重放必然抛错并 `block()`，实例永久只读。因此 `relocate` 不写编辑意图；若在 `io.commit` 之前崩溃，文件可能已改而档案未前进，重启后按 2.4 的 B/C 组合重新预览接管即可。

**不得在进入该事务之前修改任何会进入档案的 vault 文件**（笔记、字幕）。真实理由不是 `io.verify`（`storage-io.js:98-107` 只清点 `资料/学习记录` 的清单与分卷，不读笔记），而是 `io.scan()` 之后 `append()` 需要看到**最终**文件路径与哈希：提前改文件不会报错，但会让本次提交用旧内容生成 `file:` 记录，导致档案与磁盘不一致（关闭 LV-E3-28）。

失败语义固定为：

- 第 1 步失败：`recovery-backup-failed`，零写入。
- 事务内改文件失败：`recovery-write-failed`，档案与 state 未前进；已写入的 `noteId` 幂等，下一次预览落到 2.4 的 B/C 组合继续。
- 事务提交失败：`recovery-state-save-failed`。档案与 state 的权威顺序是**档案清单优先**（与 `storage-session.js` 一致）：若档案已提交而 `persistState` 失败，实例进入 blocked；恢复方式是重启，由 `storage.open()` 的 adopt 用档案覆盖本机状态，然后重新预览（此时该行已不再 missing）。协议不得建议“直接重试同一提交”。
- 第 5 步失败：恢复已提交，只在 `warnings` 提示，不撤销。

### 9.3 幂等

- 同一 `operationId` 重复提交：返回 `{ ok: true, repeated: true, applied: [] }`。
- 已恢复的 `previousPath` 不再缺失：重新预览后该行消失；直接重放旧 decisions 返回 `recovery-not-missing`。
- 不允许通过重试把 `conflict` 变成成功。

## 10. 只读状态与路由白名单

### 10.1 预览

预览允许在以下状态运行：`legacy` 未登记保护、`storage-unregistered`、`archive` 的 `writer` 或 `reader`，只要 `state.json` 可读且 vault 可访问。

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

所有 `/api/notes/recovery/*` 错误统一为 `{ ok: false, code, message, error }`，且 `error === message`。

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
| 409 | recovery-transcript-conflict（跨盘） | 字幕与笔记不在同一卷，无法安全改名；保留字幕原名，只同步归属 |
| 413 | request-too-large | 请求体过大 |
| 415 | unsupported-media-type | 请求必须使用 application/json |
| 500 | recovery-backup-failed | 恢复备份失败，未写入任何更改 |
| 500 | recovery-write-failed | 恢复写入失败，请查看备份和日志 |
| 500 | recovery-state-save-failed | 恢复状态保存失败，请重启后重新扫描 |

## 13. UI 最低语义

- 入口在「设置 → 数据与恢复」；名称为「外部移动恢复」。
- 只有用户点击「扫描缺失笔记」才请求预览；不自动轮询、不自动提交。
- 显示缺失登记、未登记文件、建议候选与置信度；`conflict` 标红且不可选。
- 每条缺失必须由用户选择目标并勾选「我确认这是同一篇笔记」；不能一键全部恢复。
- 提交前显示备份位置；成功后显示已恢复条数、备份路径和剩余条数。
- 只读、忙、写入权不足时显示具体原因，不显示误导性的成功提示。

## 14. 验收清单

1. 新笔记生成后 `seen-meta.noteId` 与 `state` 行一致，且默认等于创建时的 `legacyKey`；`legacyKey` 已占用时改为随机值；重写/重整理不改变 `noteId`。
2. 旧笔记恢复时 `noteId = legacyKey`；恢复前后 `noteKey`、`cardId`、版本目录键完全不变。
3. `noteId + 来源` 命中只作为 high 建议；缺少 `confirmed: true` 时提交 400。
4. 同源多篇、复制副本、标题相同、摘要不同时只能 manual，不能自动建议为 high/likely。
5. 身份接管矩阵 A/B/C/D 各有测试；B 的 `N !== L` 与 D 的 `R !== N` 返回 `recovery-note-id-conflict`；removed 副本不触发重复冲突。
6. 预览在 `storage-unregistered` 只读状态可用，且不写 state、不写档案、不写日志内容、不调用模型。
7. 提交后 `state.subjects`、`removed`（含 `transcriptPath`）、`seen`、`kept`、`learning.current`、`learning.notes/cards`、字幕 frontmatter 全部同步；session 存档字节不变，`at`/`rating`/`cardId`/`notePath` 不变。
8. 恢复后 `membership` 通过：历史 session 路径属于 `pathHistory`；把任意 session 的 `notePath` 改成既非当前路径也不在历史中的值仍被拒绝（保持 `core/test/storage.test.js:185` 语义）。
9. 恢复后重启：不重复恢复、不重复计分、索引与手册重建；再次预览 remaining 为 0。
10. 空设备只复制 vault：从学习档案恢复后 `noteId`、`pathHistory`、卡片归属、历史 session 校验与当前路径一致。
11. 学习档案保持 v2 版本号与记录类型；含 `noteId` / `pathHistory` 的记录可被新代码读写。旧版本代码读取含 `noteId` 的档案必须 fail-closed（抛「学习档案内容或归属校验失败」且不写盘），与是否改名无关；`legacyKey` 的兼容收益只验证 `state.json` 侧 `noteKey`/`cardId`/版本目录键不变。
12. 备份存在且包含 state、受影响笔记/字幕、档案清单与全部分卷；备份失败时没有任何写入。
13. 第 2/3 步失败后重试落到矩阵 B/C 并成功；第 4 步失败进入 blocked，重启 adopt 后可重新扫描并完成，不重复计分。
14. 预览/提交响应、日志、`usage.json` 不含手写区、个人回顾、Cookie、API Key。
15. 恶意路径、符号链接、超出 preview 的 decision、重复目标全部拒绝；旧 `/api/notes/open`、`/api/queue/*`、`/api/scan` 不回归。
16. `npm run check && npm test`、menubar 构建、隔离 `storage:preview` / `self-check` / `check-learning` 全过。
17. 同一篇笔记连续移动 21 次以上：`pathHistory` 保留全部历史路径，第 1 次的 session 仍通过 `membership`，档案可正常读取与恢复（关闭 LV-E3-21）。
18. `relocate` 不产生 `storage-edit.json`；在 `io.commit` 之前中断后重启，`open()` 不进入 blocked，重新预览落到矩阵 B/C 并完成（关闭 LV-E3-23）。
19. 档案里已存在 `digest(operationId)` 时重复提交返回 `repeated`；换 `previewId` 重放同一 decisions 返回 `recovery-not-missing`（关闭 LV-E3-24、LV-E3-27）。

## 15. 评审记录

| 轮次 | 日期 | 评审人 | 对象 | 结论 | 阻断项 |
|---|---|---|---|---|---|
| 第 1 轮 | 2026-12-16 | Lane V | 本文件 v1 @ `d3de2c7` | NEEDS_REVISION | LV-E3-01～03（blocker）、04～08（high）、09～11（low/medium） |
| — | 2026-12-16 | 自查 | 本文件 v2 @ `0e32a3b` | 未出 verdict，被 v3 取代 | v2 的 8.2 会弱化 `storage.test.js:185`，改为 `pathHistory` 白名单 |
| — | 2026-12-16 | 自查 | 本文件 v3 @ `1a4a898` | 未出 verdict，被 v4 取代 | v3 的 2.1 用随机 noteId，会让旧版本升级后立刻读不到新笔记；改为默认 `legacyKey` |
| — | 2026-12-16 | 自查 | 本文件 v4 @ `9c791c9` | 未出 verdict，被 v5 取代 | v4 的 9.2 先改笔记再进 `storageSession.run`，会被 `io.verify(journal)` 拒绝；改为文件改动必须在事务 `task` 内 |
| — | 2026-12-16 | 自查 | 本文件 v5 @ `3ed18eb` | 未出 verdict，被 v6 取代 | 普通 `save()` 在 `:202-203` 要求扫描结果与清单完全相等，恢复必然不相等；改为专用 `relocate` 分支 |
| 第 2 轮 | 2026-12-16 | Lane V | 本文件 v6 @ `3d9faaf` | NEEDS_REVISION | LV-E3-21～22（high）、23～26（medium）、27～31（low）；无 blocker |
| 第 3 轮 | 待填 | Lane V | 本文件 v7 | 待评审 | — |

第 1 轮 11 条已全部处理：

- LV-E3-01 → 8.2 改为 `pathHistory` 白名单校验，session 原字节保留，不改写也不放宽为仅 `cardId`。
- LV-E3-02 → 2.4 身份接管矩阵 A/B/C/D，补可重入路径。
- LV-E3-03 → 7 同步表补 `learning.current`。
- LV-E3-04 → 9.2 明确档案优先、失败后重启 adopt，禁止直接重试。
- LV-E3-05 → 7 与 9.2 要求 `safeRename({ exclusive: true })`。
- LV-E3-06 → 7 同步 `removed.transcriptPath`。
- LV-E3-07 → 2.4 唯一性只约束不同逻辑笔记。
- LV-E3-08 → 8.1 不升版本，仅加 `noteId` / `pathHistory` 两个可选字段，并追加 F06 契约条款。
- LV-E3-09 → 5.1 定义 `operationId` 与 `requestFor("relocate")`。
- LV-E3-10 → 3.2 改为 `resolveVaultPath`。
- LV-E3-11 → 删除开放问题；旧格式不支持、备份含学习记录、不升 v3 均已定稿。

## 16. 已定决策

- 采用稳定 `noteId` 作为 `noteKey` 首选；新笔记默认取创建时的 `legacyKey`（被占用才随机），旧笔记首次恢复时固化 `legacyKey`，不做批量迁移。
- 预览只读，提交必须逐条显式确认；不提供一键恢复。
- 学习档案保持 v2：新增可选 `noteId` / `pathHistory` 字段；session 字节不改写，校验按历史白名单；不升版本、不改记录类型。
- 旧格式笔记只预览不提交；提交返回 `recovery-unsupported-note`。
- 独立备份包含 `资料/学习记录/` 清单与全部分卷。
- 字幕只同步归属与匹配文件名，`exclusive: true` 不覆盖；不删除旧字幕，不改写用户正文双链。
- 旧版本读取含 `noteId` 的新档案必须 fail-closed，且与是否改名无关；`legacyKey` 只保证 `state.json` 侧 `noteKey`/`cardId` 稳定；发布说明需提示先升级再读、降级前先备份。
- `pathHistory` 不淘汰，不设硬上限；`relocate` 不写 `storage-edit.json`，崩溃后重新预览接管。
