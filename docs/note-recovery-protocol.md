# E3 · Obsidian 外部重命名/移动安全恢复协议

状态：草案 v16（2026-12-16 暂停第 12 轮评审并暂缓实施；零生产代码变更，保留全部 11 轮评审结论备后续重启）。已按第 1 轮 LV-E3-01～11、第 2 轮 LV-E3-21～31、第 3 轮 LV-E3-32～41、第 4 轮 LV-E3-42～49、第 5 轮 LV-E3-50～58、第 6 轮 LV-E3-59～68、第 7 轮 LV-E3-69～77、第 8 轮 LV-E3-79～84、第 9 轮 LV-E3-85～92、第 10 轮 LV-E3-93～96、第 11 轮 LV-E3-97～101 修订。评审通过前不得实现、不得改动任何持久化字节。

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
- **不处理「笔记被删除」**：如果某篇已登记笔记在笔记库里彻底不存在、也没有任何未登记文件对应它，本协议不能把它「恢复」回去。预览会把它列为缺失行，提交时按第 6 节第 7 步标记 `reason: "deleted"` 并整体拒绝（零写入）；用户需要先从 Obsidian 回收站、备份或历史版本把文件放回笔记库，再重新预览。本协议不提供「标记为丢失」的删除语义，也不会因此清掉该笔记的卡片与历史进度。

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
  1. 以**计划路径**（调用 `writeVideoNote` 之前算出的目标 `relPath`，不含重名消解后缀）计算 `legacyKey = digest(JSON.stringify([videoIdentity(row), plannedNotePath]))`；
  2. 若该值已被**另一篇逻辑笔记**或档案里的 `note:<key>` 占用（判定见 2.4 末尾），改用 `randomBytes(32).toString("hex")`；
  3. 否则直接使用该 `legacyKey`。
- 写入顺序固定为**一遍**（关闭 LV-E3-36）：渲染前算出 `noteId` → 写进本次渲染的 `seen-meta` → `writeVideoNote` 落盘 → 同一事务里把同一个值写入 `state.json` 行。**不得**为了拿到最终路径而先落盘再二次改写笔记补 `noteId`；也**不得**要求 `noteId` 等于最终路径算出的 `legacyKey`。
- 目标路径因重名被消解成 ` (tag)` 时，实际落盘路径与计划路径不同，`noteId` 仍是第 1 步算出的值。这是允许的：`noteId` 只是稳定标识，与路径解耦；只有**旧笔记**首次恢复才要求 `noteId === legacyKey(旧路径)`（见 2.2），用来保住旧卡片与版本目录键。
- 后续重写、重整理、改题、移动都沿用同一个 `noteId`，不得重新生成。

优先用 `legacyKey` 的理由：`state.json` 侧旧代码仍按 `digest([videoIdentity, notePath])` 计算 `noteKey`，笔记未被重命名、且没有触发重名消解时新旧版本得到同一个键，卡片与版本目录不漂移。注意这个收益**只覆盖 `state.json`**：学习档案里出现 `noteId` 字段后，旧版本一律 fail-closed（见 8.1），与是否改名无关。

### 2.2 旧笔记

- 没有 `noteId` 的旧笔记不自动批量补写。
- 第一次被本协议确认恢复时，把旧身份键 `legacyKey = digest(JSON.stringify([videoIdentity(row), row.notePath]))` 作为该笔记的 `noteId`。这样 `noteKey`、`cardId`、版本目录键和已有学习进度全部保持不变。
- **不做随机回退**（关闭 LV-E3-39）：旧笔记的 `legacyKey` 若已被另一篇逻辑笔记或档案 `note:<key>` 占用，直接返回 `recovery-note-id-conflict`，不得悄悄换成随机值——那会让旧进度与新身份永久对不上，且用户看不到原因。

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

占用域必须同时覆盖两处（关闭 LV-E3-38）：`state.subjects` 的登记行，以及学习档案里的 `note:<key>` 记录。只看 `state.json` 会漏掉「档案已前进、本机状态还没写」的半提交状态；此时若放行同一个 `noteId`，下一次 `append` 会用新行覆盖旧的 `note:<key>` 进度。

### 2.5 路径历史 `pathHistory`（v3 新增，修正 v2 的弱化风险）

学习档案的历史 session 必须保留当时的 `notePath`，不能改写；但校验又必须能区分“合法的旧路径”和“写错的路径”。因此 note 记录新增可选字段 `pathHistory`：

- 类型为字符串数组，元素必须是笔记根下的安全相对路径（与 `notePath` 同规则），去重、按时间顺序追加；
- **保留规则 = 当前路径 + 所有被 session 引用的历史路径**（关闭 LV-E3-21、LV-E3-34）：`pathHistory` 保留「当前 `notePath`」与「该笔记任意卡片在 `learning.sessions` 里出现过的 `notePath`」的并集。被 session 引用的元素**永不删除**，否则 `membership`（`learning-archive.js:234-235`）会失败、整份档案不可读；未被任何 session 引用且不等于当前路径的旧路径可以裁掉，避免无限增长。这不是「淘汰最近 N 条」，因此与第 21 次移动无关。
- note 记录随事件行写进分卷，真正触发 `archive-record-too-large` 的条件是「**新分卷卷头 + 单条事件行**放不下」（`learning-journal.js:163`、`:176`、`:179-184`），不是「并集本身超过 262144」。判据与预检口径见 9.2 第 0 步（关闭 LV-E3-60）；命中时返回既有的 `archive-record-too-large`（409，字段见 12 节），**不得**截断历史，也不得改写 session 来凑长度；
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
  "mode": "legacy" | "archive" | "recovery",
  "writable": true,
  "recoverable": true,
  "reason": null | "deleted-only" | "stale-files" | "unregistered-only" | "card-mismatch" | "nothing-to-do",
  "issues": [
    { "kind": "card-mismatch", "cardId": "<64位hex>", "reason": "missing" | "extra" | "progress" }
  ],
  "staleFiles": [
    { "path": "视频笔记/笔记/地理/随手记.md", "hash": "<64位小写hex>" }
  ],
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
- `mode` 必须能返回 `"recovery"`（关闭 LV-E3-64）：`status().mode` 是 `legacy | writer | reader | blocked` 一套，`archive` 是预览自己的字段，两者不能混写（关闭 LV-E3-65）。预览输出 `mode` 的取值为：`legacy`（未启用档案）、`archive`（已启用档案，含 `writer` / `reader`）、`recovery`（8.4 的恢复模式）。写入权单独由 `writable` 表达。
- `recoverable` 与 `reason`（关闭 LV-E3-61、LV-E3-67）：`recoverable` 表示「这次预览是否有可提交的动作」。
  - **`card-mismatch` 优先级最高**（关闭 LV-E3-82）：在场笔记的 `card:` 记录与用受限 `documents` 重算的结果不一致（见 8.4 第 3 条），说明档案卡片层与当前正文/状态不符，任何提交都会失败 → `recoverable: false`、`reason: "card-mismatch"`，并在 `issues` 里列出 `cardId` 与原因（`missing` / `extra` / `progress`）。
    - **`issues` 是本协议新定义的形状，与 `storage-preview.js` 的 `issues` 不同**（关闭 LV-E3-91）：本协议的预览 `issues` 只描述卡片层差异，元素是 `{ kind, cardId, reason }`；`core/lib/storage-preview.js:187` 的 `issues` 是脱敏盘点用的 `{ code, count, message }`，两者不得混用同一个渲染分支。8.4 第 9 条新增的 `report.recovery.cardsMismatch` 复用**本协议**的 `{ kind, cardId, reason }` 形状（它是恢复流程的诊断输出，不是盘点汇总）。
  - `missing` 非空且至少一条不是 `deleted` → `recoverable: true`、`reason: null`；
  - `missing` 非空但全部 `deleted` → `recoverable: false`、`reason: "deleted-only"`；
  - `missing` 为空且 `staleFiles` 非空 → `recoverable: true`、`reason: "stale-files"`（走 8.5 的 resync）；
  - `missing` 为空且 `staleFiles` 为空、但有未登记文件 → `recoverable: false`、`reason: "unregistered-only"`；
  - 以上都不是 → `recoverable: false`、`reason: "nothing-to-do"`。
  - 界面按 `recoverable` 决定「导入/提交」按钮是否可用，并直接展示 `reason` 对应的固定文案，不再靠「有没有 missing」猜测。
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

- `decisions` 最多 50 条；每条必须显式 `confirmed: true`。**允许为空数组，但只有两种合法情况**（关闭 LV-E3-52、LV-E3-61）：
  - **(a) `missing` 非空、且每一条都被判定为 `deleted`**：返回 409 `recovery-incomplete-scan` 与 `blocked: [{ previousPath, reason: "deleted" }]`，零写入。请求只用来取得「不可恢复」的明确结论。
  - **(b) `missing` 为空、`staleFiles` 非空、且请求带 `resync: true`**：走 8.5 的只删记录提交。
  - **`missing` 为空、`staleFiles` 也为空**时，空 `decisions` 不是「真空成立的全 deleted」：返回 409 `recovery-nothing-to-apply`（message「没有可恢复的内容」），零写入。`resync: true` 但 `staleFiles` 为空同样返回该 code。
- `resync: true` 与带 `nextPath` 的 `decisions` 互斥：同时出现返回 400 `invalid-decision`；`resync` 只接受 `decisions: []`。
- 空数组且存在**可恢复**缺失时返回 400 `invalid-decision`。这条**优先于**第 6 节第 8 步的 `uncovered` 409（关闭 LV-E3-62）：请求形态错误（400）先于资源级未覆盖（409），否则同一输入会有两个 code。
- `previousPath` 必须仍属于预览中的缺失登记；`nextPath` 必须属于预览中的未登记文件；不得新增预览外的路径。
- 同一 `previousPath` 或 `nextPath` 只能出现一次；目标不得已被登记。
- 提交接口不在 `READ_ONLY_POSTS` 中，必须在通用只读闸前走专用分支并返回完整四字段错误。
- **必须一次覆盖全部可恢复的缺失行**（关闭 LV-E3-40、LV-E3-52）：`decisions` 的 `previousPath` 集合必须等于预览里的 `missing` **减去被判定为 `deleted` 的行**。档案提交走 `append` → `records()`，而 `records()` 要求每篇登记笔记的正文都在场（`learning-archive.js:250-256`）；只要还有一篇**可恢复**的登记笔记缺失，整份档案就无法提交。因此只能全量恢复：未覆盖全部可恢复缺失行时返回 `recovery-incomplete-scan`，响应里的 `blocked` 列出未覆盖的 `previousPath`（`reason: "uncovered"`）。不提供「先恢复一部分、下次再恢复其余」的分批语义。

### 5.1 稳定操作编号（关闭 LV-E3-09）

`operationId = digest(previewId + ":" + JSON.stringify(规范化 decisions))`，其中规范化 decisions 为按 `previousPath` 升序排列的 `[previousPath, nextPath]` 数组。

- `relocate` 必须把该 `operationId` 传给 `storage-session.js` 的 `relocate` 专用路径，并在 `learning-journal.js` 的 `requestFor` 中增加 `relocate` 分支，返回 `hash(["relocate", operationId])`。
- 注意 `operation()` 会对传入值再做一次 `digest`（`learning-journal.js:117`），因此「档案里已存在该 `operationId`」必须按 `digest(operationId)` 查 `journal.operations`，不能按原字符串查（关闭 LV-E3-27）。
- 同一 `previewId` + 同一 decisions 重复提交：档案里已存在该 `operationId` 时返回 `{ ok: true, repeated: true, applied: [] }`，不重复写。
- **固定检查顺序**（关闭 LV-E3-24、LV-E3-35）：① 解析 `previewId`/`decisions` 形态 → ② 实例锁、TCC、只读/模式、写入权（第 10 节）→ ③ 队列与 pending（`recovery-busy`）→ ④ 查档案 `digest(operationId)`，命中即返回 `repeated` → ⑤ 预览指纹 → ⑥ 第 6 节其余资源级预检。
  - 环境级检查（②③）必须在幂等之前：否则「先成功一次，再锁住实例/撤销写入权/塞满队列」会返回一个假的 `repeated`，绕过全部保护。
  - 资源级检查（⑤⑥）必须在幂等之后：第 6 节要求 `previousPath` 仍缺失，而首次成功后它已不缺失，放前面会把重复提交判成 `recovery-not-missing`，使 `repeated` 永远不可达。
- `repeated` 响应形状固定为 `{ ok: true, repeated: true, applied: [], backupPath: null, warnings: [], remaining: { missing: <当前扫描计数>, unregistered: <当前扫描计数> } }`；不写任何字节，不重新备份。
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

按顺序执行，任一失败立即中止且不写状态（顺序与 5.1 一致：环境 → 幂等 → 资源）：

1. 实例锁仍在；TCC 访问正常；模式与写入权已由第 10 节的专用分支判定；
2. 队列为空，没有 `pendingVideos`、`pendingReviews`、`pendingEdit`、未完成 `pendingBatch` 或正在进行的批次；否则 `recovery-busy`；
3. 档案 `digest(operationId)` 幂等命中 → 直接返回 5.1 的 `repeated` 形状；
4. `previewId` 存在且未过期；
5. 当前状态指纹与预览时一致；
6. **`missing` 为空的分支**（关闭 LV-E3-61）：`staleFiles` 非空时，只接受 `resync: true` + `decisions: []`，走 8.5 只删记录，跳过第 7～15 步；`staleFiles` 也为空时返回 409 `recovery-nothing-to-apply`，零写入。
7. **先判定「被删除」**（关闭 LV-E3-43）：重新扫描后，如果某条缺失登记在预览的未登记候选里已经没有任何现存文件可对应（候选文件在预览后被删掉，或本来就没有），该行标记为 `deleted`。`deleted` **优先于** `uncovered`：它是不可恢复项，不是用户漏选。存在任何 `deleted` 行时，提交直接返回 `recovery-incomplete-scan`，`blocked` 项 `reason: "deleted"`，提示先从回收站、备份或历史版本把文件放回笔记库再重新预览；零写入。这样 `deleted` 不会因为「必须先覆盖全部缺失」而永远不可达。
8. `decisions` 覆盖剩余全部缺失行（第 5 节）；否则 `recovery-incomplete-scan`，`blocked` 项 `reason: "uncovered"`；
9. 每条 decision 的 `nextPath` 必须真实存在；预览后消失的按第 7 步 `deleted` 处理；
10. 每条 decision 的 `previousPath` 仍缺失、`nextPath` 仍未登记；
11. 候选仍满足预览时的身份约束；`conflict` 一律拒绝；
12. 目标路径通过相对路径、`..`、绝对路径、盘符、URL scheme、控制字符、符号链接校验；
13. 目标路径的 `seen-meta` 可解析且 `format === 5`；否则 `recovery-unsupported-note`；
14. 按 2.4 身份接管矩阵判定，组合 B 的 `N` 必须等于 `L`，组合 D 必须 `R === N`；
15. 字幕候选唯一且归属可核对；否则 `recovery-transcript-conflict`；跨卷返回 `recovery-transcript-cross-device`。

## 7. 同步映射

每条确认的 `oldPath -> newPath` 同步以下内容（关闭 LV-E3-03、LV-E3-06）：

| 位置 | 变更 |
|---|---|
| `state.subjects[subject].videos[]` | `notePath = newPath`；写入 `noteId`；`pathHistory` 追加 `oldPath`；`transcriptPath` 如字幕同步则更新，**字幕文件缺失时置空**并在 `warnings` 记一条（关闭 LV-E3-51） |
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
- **字幕缺失是合法可提交状态**（关闭 LV-E3-51）：容忍读取放行了「登记的字幕文件不存在」，但 `records()`（`learning-archive.js:254-256`）仍要求 `row.transcriptPath` 指向的字幕在场且 owner/name 匹配。因此提交时必须把这类行的 `transcriptPath` 置空（与 removed 行同规则），否则 `append` 必抛「学习档案内容或归属校验失败」，实例永久卡在 `recovery-write-failed`。置空只影响字幕引用，不删除任何文件、不影响笔记正文与卡片；`warnings` 追加「N 篇笔记的字幕文件已不在笔记库中，已解除字幕关联」。若预览发现 `资料/字幕/` 下有归属该笔记的未登记字幕，优先按 frontmatter 接管为新 `transcriptPath`，接管失败再置空。

## 8. 学习档案兼容（保持 v2，不升版本）

### 8.1 为什么只加可选字段（关闭 LV-E3-08）

`docs/contracts.md` 的 F02 冻结了“保留 v2 格式不升版本”，`docs/obsidian-storage-plan.md:84` 也要求旧文件首次迁移逐字节不变。因此本协议**不升 `清单.md` 版本、不新增记录类型**，只做两处 v2 内允许的扩展：

1. `rowFields` 增加可选 `noteId`（64 位小写 hex）与 `pathHistory`（安全相对路径数组，去重；保留规则见 2.5，不设固定条数上限）；`validateField` 增加对应校验；旧记录没有这两个字段仍可读取（关闭 LV-E3-33：v7 这里残留的「≤20」与 2.5 冲突，已删）。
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
- **`recovery` 模式必须豁免 `disabled()`**（关闭 LV-E3-44）：`index.js:247-248` 的 `disabled()` 为 `… || (readOnly && readOnlyReason !== 'storage-archive')`，而 `recovery` 模式的 `readOnlyReason` 是 `storage-recovery`，按字面实现会恒为 true，`storage-session.js:216` 直接 `taskReadOnly()`，10.2 第 3 条允许的唯一写动作永远被拒。实现时把该表达式改为豁免 `storage-recovery`（或给 `relocate` 单独守卫），并只在 `relocate` 的串行段内放行；其他写动作在 `recovery` 模式下仍必须被拒。
- `storage-guard.js:13-20` 的 `storageReasons` 必须新增 `'storage-recovery': '检测到笔记被移动或重命名，可在数据与恢复中确认'`，否则 `index.js:196` 会回退成「另一个实例持有锁」，误导用户（关闭 LV-E3-44）。
- 写入只经 `storage-session.js` 的 `relocate` 专用短提交段（不得复用要求 `parts` 不变的 `save()`）；`reader` 或无写入权时提交返回 `recovery-writer-required`；真正的 `blocked`（见 8.4 的区分）返回 `recovery-read-only`。
- **`relocate` 必须是 `storageSession` 返回的独立方法，不能挂在 `run()` 上**（关闭 LV-E3-56）：`run()` 在 `storage-session.js:214` 先执行 `if (mode !== 'writer') return taskReadOnly()`，`recovery` 模式下 `mode` 不是 `writer`，会在走到 `:216` 的 `disabled()` 之前就被拒。因此新增 `relocate: args => serial(() => relocate(args))`，与 `open` 同层导出，并在其中单独判定：`mode === 'recovery'` 且本机是档案 `writer` 才继续，否则按 10.2 返回对应 code。
- `storageSession.api.status()` 的 `mode` 必须能返回 `"recovery"`（关闭 LV-E3-65：现有取值为 `legacy | writer | reader | blocked`，见 `storage-session.js:49-53`；`archive` 是 `storage-preview` 自己的模式字段，不属于这里，两者不能混写）。界面与测试都依赖它区分「真的损坏」与「只是被移动」。
- 空设备恢复只依赖档案：`noteId` 与 `pathHistory` 来自 note 记录，卡片归属按 8.2 解析，不需要旧 `state.json`。

### 8.4 恢复模式与启动容忍读取（关闭 LV-E3-32）

**问题**：外部改名后，档案里登记的旧路径文件已经不存在。`storage.open()` 调 `readJournal` → `records()` 时 `learning-archive.js:250-256` 要求每篇登记笔记正文在场，抛错后 `storage-session.js:127-130` 直接 `block()`。于是恢复入口自身不可达：`blocked` 既不在 10.1 的预览白名单里，10.2 也拒绝提交。`relocate` 在 `io.commit` 之前崩溃同样落到这个状态。v7 的「重启后重新预览」路径实际不存在。

**方案**：新增一个显式的第三种模式 `recovery`，与 `blocked` 严格区分。

1. `open()` 先走现有严格路径；失败时再尝试一次**容忍读取**。
   - **不能复用现有 `recovering` 参数**（关闭 LV-E3-83）：`readJournal(data, recovering)` 是位置布尔（`learning-journal.js:45`），现有 `recovering=true` 只放宽 `learning-archive.js:443` 的「受管目录出现未登记文件」，**不放宽 `:409` 的 `check(documents.has(path) && …)`**。实测：外部改名后只重扫（旧文件消失、新文件在），`recovering=false` 与 `recovering=true` 都失败；只有新旧两份文件同时在时 `recovering=true` 才通过。因此实现必须新增独立的容忍读取入口（例如 `readTolerantJournal(data)`，或给 `readJournal` 增加第三个模式参数），在 `restoreEntries` 里同时放宽这两处拦截；只改 `:443` 时 `recovery` 模式永远不可达。
   - 协议只要求语义，不锁定函数名；但**必须**在实现阶段补一条回归测试，证明「只放宽 `:443`」的版本会让改名后的库停在 `blocked`（验收 20 已覆盖）。
2. 容忍读取与严格读取共用同一套清单/分卷/事件校验：版本、字段集合、`seq`/`head` 哈希链、分卷大小、`operation` 唯一性、记录键唯一性全部照旧；只额外允许**外部移动必然同时产生的两类差异**（关闭 LV-E3-42）：
   - (a) **已登记笔记或字幕文件在磁盘上不存在**（旧路径消失）；
   - (b) **受管目录里出现未登记的文件**（新路径出现在 `笔记/` 或 `资料/字幕/` 下）。
   只放宽 (a) 不够：`learning-archive.js:443` 在 `recovering=false` 时拒绝任何不在 `file:` 记录里的受管目录文件；实测「旧+新」两份文档在严格读取下抛「学习档案内容或归属校验失败」，只放开缺失仍会失败。必须同时放宽这两类，外部改名后 `open()` 才可能进入 `recovery` 模式。
3. 容忍读取仍然从事件里解析出 `map` 与 `ids`（`noteIds` / `cardIds` / `owned`），**不**返回可 adopt 的 `state`，但**按记录逐条分级校验，不能一律跳过**（关闭 LV-E3-58、LV-E3-59、LV-E3-66）。具体放宽点只有两处：`file:` 记录对应的文档可以不在 `documents` 里（`:409`），受管目录可以出现未登记文件（`:443`）；其余校验照旧：
   - **不依赖文件的结构校验对每条记录都执行**：`exactKeys`、note 的 `select(entry.fields, rowFields)` + `validateField`、`noteId`/`pathHistory` 格式（8.1）、`noteKey(fields) === entry.key`、`videoIdentity(fields) === entry.sourceId`、`id` 为 UUID、`card.noteId` 指向已见 note、`card.key` 为 64 位 hex、`Object.hasOwn(state.subjects, row.subject)` 为真、同一 `noteId` 只对应一个 note 记录（`learning-archive.js:416` 的两项检查，均不需要读文件，关闭 LV-E3-76）。最后两项不需要读文件即可算，被篡改的 note 记录会当场被拒，而不是拖到 commit 才 `recovery-write-failed`。
   - **文件在场的 note 仍然走 `readRow` + `matchesNote(text, row, { strict: true })` + 格式检查**（`parsed.format <= NOTE_FORMAT_V5`、v5 必须有手写区标记）：文件在场说明这篇笔记没有被移动，它的 `seen-meta` 与记录不一致就是**真实损坏**，必须 `block()`，不得降级成 `recovery`。只有 `file:<path>` 缺失的 note 才跳过这两步（关闭 LV-E3-59）。
   - **`membership` 必须跑，且用 shell row**：`membership(state, rows, cards)`（`learning-archive.js:223-236`）只需要 `notePath` 与 `cards` 映射，不需要文件。容忍读取用「在场笔记的 `readRow` 结果 + 缺失笔记由 `fields` 重建的 shell row」拼出 `rows`，照常校验每条 session 的 `cardId` 与 `notePath`（含 8.2 的 `pathHistory` 规则）。这一步能抓住「session 指向不存在的卡片」这类真实损坏。
   - **跳过的只有「对全量登记笔记的 `records()` 深比较」，不是整个比对**：全量版本要求所有登记文件在场（`:250-256`）并与重算结果逐项相等，外部移动后必然不等。跳过它，改用下面这条**受限 `records()` 比较**代替；`lastError` 里要写明「缺失文件未纳入一致性比对」，让用户知道结论覆盖的是在场部分。
   - **比较调用必须用「不含 `ids.owned` 的 ids 副本」**（关闭 LV-E3-95）：`restoreEntries` 在 `learning-archive.js:419`/`:429` 会把档案里已有的 `card:` 按 `noteId` 回填进 `ids.owned`，而 `records()` 在 `:269` 又把 `ids.owned` 并回该笔记的 card 键集合。若比较时直接传原 `ids`，「档案多出的 `card:`」永远能被重算出来，`card-mismatch`（`:376`、验收 40 第二条、验收 46）就成了不可达分支。因此比较用的 ids 必须是 `{ ...ids, owned: undefined }`（或等价的不带 owned 的副本）；`ids.owned` 只在真正做 `restoreEntries` 复原时使用。
   - **在场笔记改用同一套 `records()` 做逐条比较，不另造第二套规则**（关闭 LV-E3-71、LV-E3-80、LV-E3-85）：用**受限 `documents`**（只含在场文件）跑一次 `records()`，把产出与档案 `map` 按 key 逐条比较：
        - **比较前必须先按「字幕文件不在盘」把 `transcriptPath` 在内存态置空**（关闭 LV-E3-98）：`records()` 在 `learning-archive.js:254-256` 对 `row.transcriptPath` 非空的行硬要求字幕在场、owner 与文件名都匹配，而容忍读取用的正是 `state` 里的原始行（`transcriptPath` 仍指向已删字幕）。§7 的「字幕缺失合法、置空 `transcriptPath`」是**提交第 3 步**才做的，预览阶段的比较如果不先做同样的内存态置空，删一份字幕就必然抛「学习档案内容或归属校验失败」，验收 21.2「预览→提交必须成功」不可实现（实测：容忍读取 ok → 直接比较 FAIL @ `:256` → 先置空再比较 ok）。置空只发生在本次比较的内存副本上，不改 `state`、不落盘，并计入 `warnings`；提交时按 §7 落盘。`file:` 只比 `type`/`path`/`hash`；`note:`、`card:`、`session:` 用 `isDeepStrictEqual`。这样 `note:` 的 `progress`/`review`/`removedAt`、`card:` 的 `progress`、`session:` 的 `cardId`/`at`/`rating` 全部自动覆盖，不需要手写字段清单。
     - **`records()` 必须加显式参数，不能靠剪 `state` 过滤**（关闭 LV-E3-85）：`records()` 在 `learning-archive.js:247` 内部自己调 `registeredNotes(state)`，没有 rows 参数；如果为了「只算在场笔记」去删 `state.subjects` 的条目，末尾的 `membership(state, rows, cardPaths)` 会在 `learning-archive.js:227`（`keys.size` 与 `paths.size` 的唯一性）、`:228`（`learning.current` 必须在 rows 里）、`:229`（`learning.notes` 的键必须都在 rows 里）、`:231`（`state.removed` 的路径必须都在 rows 里）四处失败，`learning.current` 与 `learning.cards` 也会失配；而清空 `learning` 又会把本条要检查的 card/session 一起丢掉。因此实现必须给 `records()` 增加一个选项参数，例如 `records(state, documents, root, ids, { noteRows, membershipRows })`：`noteRows` 只含「`file:` 记录在场的登记笔记」，用于产出 `file:`/`note:`/`card:`；`membershipRows` 用「在场 `readRow` 结果 + 缺失笔记由 `fields` 重建的 shell row」的**完整**集合，只供末尾的 `membership(state, membershipRows, cardPaths)` 使用。两个集合都不改 `state`，只影响本次重算。
       - **`cardPaths` 必须补种缺失笔记的卡，否则「改名 + 复习过」必失败**（关闭 LV-E3-93）：`records()` 只在 `noteRows` 循环里填 `cardPaths`（`learning-archive.js:270-271`），缺失笔记没有 `text`，它的卡一张也进不去；而 `membership` 在 `:232-233` 要求 `learning.cards` 的每个 id、在 `:234-235` 要求每条 session 的 `cardId` 都在 `cardPaths` 里。复习过任意一张卡必然同时留下 `learning.cards` 键与一条 session，因此最常见的「改名 + 用户复习过」场景按字面实现会直接抛「学习档案内容或归属校验失败」→ `block()`，`recovery` 根本进不去。实现必须给 `records()` 再传 `extraCardPaths`（或等价地给 `membership` 传显式 cards map）：**把档案里所有 `card:` 记录都补进 `cardPaths`**，按 `noteId → notePath` 归属，缺失笔记与在场笔记一视同仁（关闭 LV-E3-97）。只补「缺失笔记」是不够的：改题后旧卡按设计继续留在档案里（`learning-archive.js:267-269`），而 `learning.cards` 的键在全仓没有任何删除代码（`core/lib/learning.js:140` 只做 `||=` 新增），所以**在场笔记**的退役已评分卡同样不在「当前正文重算」的集合里；比较又已剥离 `ids.owned`，该 `cardId` 就进不了 `cardPaths`，`membership` 在 `:232-233` 抛「学习档案内容或归属校验失败」——健康库（严格读取正常）的恢复预览会直接失败，验收 49 也就不可实现。补种只写 `cardPaths`、不 `yield` `card:` 记录，因此不会把退役卡重新算成「重算得出」，`card-mismatch` 仍然可达。实测（`/tmp/e3-v14-archive.mjs`，真实 `buildBaseline` + `readRecords` + `restoreEntries` + 真实 `grade()`）：不补种 → FAIL；补种 → ok，`entries` 为 `[library,file,note,card,session]` 五条；从未复习过的改名笔记 → ok，四条。
     - **比较方向必须写死为「只遍历重算产出的键」**（关闭 LV-E3-85 的第二处）：对重算得到的每个 `file:`/`note:`/`card:`，去档案 `map` 找同名键，找不到或值不等即「档案缺少」→ `block()`。档案里**多出来**的键不能一律当「多出」：先按归属判定——若该键属于某条「`file:` 记录缺失」的登记笔记（`file:<旧路径>`、`note:<该笔记的 key>`、`card:<该笔记的卡>`），一律跳过，它们本来就要在提交时由 `remove` 清掉；只有归属一篇**在场**笔记的独有 `card:` 才算 8.4 第 3 条末的 `card-mismatch`。**还有第三桶**（关闭 LV-E3-94、LV-E3-99）：磁盘上已不存在的 `file:` 记录，包括「不属于任何登记笔记或字幕的陈旧记录」**以及「属于在场笔记、但字幕文件已被删除的那条字幕 `file:`」**，既不算「档案缺少」也不算「多出」，一律记入预览的 `staleFiles`（§4.2、§8.5），不参与本次比较、不 `block()`；字幕那条记录随 §7 的置空在提交时由 `remove` 清掉；否则 `missing: []` + `staleFiles` 非空的场景（§8.5、验收 36）会被这条判成 `block()`，resync 入口自相矛盾。实测对照（`/tmp/e3-v13-cards3.mjs`）：普通外部改名后，档案独有键恰好是 `file:旧路径` + `note:<key>` + `card:×2`，全部属于缺失笔记；不写死这条跳过规则，最常见的改名场景会被判成 `block()`/`card-mismatch`，验收 20 直接不成立。
     - **`session:` 与 `ignore:` 档案独有键一律 `block()`，不参与上面三类分桶**（关闭 LV-E3-100）：这两类记录由 `state` 推导（`learning-archive.js:279-288`，session 用 ordinal 键），重算不出来就意味着 `state` 落后或丢失，属于真实损坏，不能当作「多出」跳过或降级。
     - 早期草稿在这里写过「`note:` 进度与 `state.learning.cards` 比对」「`card:` 键集合按当前 `state` 重算」——两处都是错的：note 进度在 `state.learning.notes[key]`（`learning-archive.js:425`），card 进度才在 `learning.cards`（`:430`）；而 card 键来自 `readCards(text, row)` ∪ `ids.owned`（`:268-269`），**必须读正文**，与「不依赖文件」矛盾。以上写法全部作废，只保留本条的 `records()` 比较。
     - 唯一的例外是**档案里多出的 `card:`**（重算得不出来）：改题后旧卡按设计继续保留在档案里用于核对历史（`:267-269`），这是合法状态，不 `block()`，而是给预览 `recoverable: false`、`reason: "card-mismatch"`，并在 `issues` 里列出 `cardId`。反过来，重算得出、档案却缺少的 `card:` 或任何 `note:` 不一致，都是真实损坏，`block()`。**不得**因为「`learning.cards` 里没有该 `cardId`」就判成多出：未评分卡没有 progress 是常态。
   - 缺失文件对应的 `file:<path>`、`note:<key>`、`card:<cardId>` 条目必须原样保留在 `map` 里，否则提交时无法为旧路径生成 `remove`，旧条目会永久留在分卷中；新增的未登记文件不进入 `map`，由预览作为候选返回，提交时作为新的 `file:<path>` 写入。
4. 进入条件是**「容忍读取成功，但严格读取失败」**，加上「没有 `storage-edit.json` 编辑意图」「不是 `pending` 续写」（关闭 LV-E3-50）。满足时进入 `mode = "recovery"`：`readOnly = true`、`readOnlyReason = "storage-recovery"`，`status().mode` 取值为 `"recovery"`，并记录 `lastError` 说明缺了几篇笔记、几份字幕、几份档案里登记但磁盘上没有的文件。
   - 不再用「是否存在缺失的登记笔记」作为唯一条件。实测：archive 库只往 `笔记/` 里加一篇合法 v5 未登记笔记，`storage-guard.js:55` 仍返回 `storage-archive` → `index.js:260` 走 `open(true)` → 严格读取被 `learning-archive.js:443` 拒绝 → `block()`，而 `blocked` 不在 10.1 白名单里，用户连预览都看不到。条件改成「严格失败、容忍成功」后，这类情况至少能看到发生了什么。
   - **多余文件分两种，处置方式不同**（关闭 LV-E3-50、LV-E3-61、LV-E3-67）：
     - **只是磁盘上多出未登记文件**（`笔记/` 或 `资料/字幕/` 里有 `file:` 记录之外的文件）：预览返回 `missing: []`、`recoverable: false`、`reason: "unregistered-only"`，并把多余文件列在 `unregistered` 里。本协议**不**替用户决定如何处置：不把它们登记成笔记、不删除、不写档案。用户自己把文件移出 `笔记/` / `资料/字幕/` 后重启即可恢复。**`recovery` 模式下没有「重新收录」这个动作**（所有写路由只读），旧版本文里「或把它们当作新笔记重新收录」的说法作废。
     - **档案里有陈旧的 `file:` 记录、磁盘上已无该文件，但笔记与字幕都还在**（典型来源：`append` 曾把 `io.scan()` 看到的无关文件写成 `file:` 记录，之后该文件被删）：这不是死路，走 8.5 的 resync 出口。预览返回 `missing: []`、`recoverable: true`、`staleFiles: [...]`，用户可提交 `decisions: []` + `resync: true`，只删除陈旧 `file:` 记录。
   - 两类都不是时（`missing` 为空且没有陈旧 `file:` 记录）保持 `recovery` 只读（不是 `blocked`），错误文案写「档案与磁盘不一致」而不是「另一个实例持有锁」。
5. 其余任何失败（清单损坏、哈希链断裂、分卷缺卷、事件非法、`map` 键冲突、存在编辑意图、**文件在场的笔记 `seen-meta` 与记录不一致**）仍然 `block()`，行为与现在一致——容忍读取不得把真实损坏伪装成可恢复（关闭 LV-E3-59）。
6. `recovery` 模式下：除 `/api/notes/recovery/*` 外所有写路由保持只读；不 adopt、不 `persistState`、不重建派生页、不跑自动收录；预览可读 `state.json`（它仍指向旧路径，正好是缺失登记的来源）。
7. `recovery` 模式不改变 `state.json` 与档案的任何字节，直到 apply 成功。
8. **提交后的重新打开分两级，不得因为库里仍有未登记文件就把实例 brick**（关闭 LV-E3-79）：先试严格 `readJournal` 并 `adopt`，把模式从 `recovery` 恢复成 `archive` / `reader`；严格失败时**再试一次容忍读取**——提交只把「`records()` 需要的受限文档」写成 `file:` 记录（见 9.2 第 5 步），`笔记/` 下原有的无关草稿仍然不在 `file:` 记录里，所以严格读取必然继续在 `learning-archive.js:443` 失败。此时：
   - 容忍读取成功 → **不 block**，实例留在 `recovery` 模式，按 8.4 第 4 条重新计算状态（`missing` 已为 0，通常得到 `recoverable: false` / `reason: "unregistered-only"`），`warnings` 追加「恢复已提交；笔记库里仍有未登记文件，移出后重启即可退出恢复模式」。用户移走文件并重启后，严格读取自然通过。
   - 严格与容忍**都**失败 → 说明恢复结果自身不自洽，按 `recovery-state-save-failed` 处理并 `block()`。
   - 与 9.2 失败语义一致：这一步失败不撤销已提交的档案，也不回滚已写入的 `noteId`/字幕。
9. **既有严格读取的消费者必须识别 `recovery`**（关闭 LV-E3-68）：`core/lib/storage-preview.js:217`、`:235` 直接调严格 `readJournal`，`npm run storage:preview` 在合法 `recovery` 档案上会报「学习档案内容或归属校验失败」，把一个正常状态说成损坏。实现时该脚本先试严格读取，失败再试容忍读取：成功则输出 `mode: "recovery"`、`issues` 里一条 `recovery`（附缺失笔记数、缺失字幕数、陈旧 `file:` 记录数、未登记文件数），并跳过依赖全量一致的 `rehearsal.v2Compatible` 判定（置 `null` 并注明原因）；容忍读取也失败才报原错误。其他调用方（`storage-session.open`、维护脚本）按同一规则处理。
   - **退出码必须区分「可恢复」与「真损坏」**（关闭 LV-E3-72）：`storage-preview.js:247` 的 `rehearsal.ok = issues.length === 0` 与 `scripts/storage-preview.mjs:19` 的 `if (!report.rehearsal.ok) process.exitCode = 1` 会让健康的 `recovery` 库固定 exit 1（`recovery` issue 必然存在），CI 与自检会误判成损坏。实现时：`recovery` issue 不参与 `rehearsal.ok` 的计算，改为新增 `report.recovery = { mode: "recovery", recoverable: <boolean>, missing, staleFiles, unregistered, cardsMismatch }`；脚本只在 `recoverable === false` 或容忍读取也失败时 exit 1，`recoverable === true` 时 exit 0 并在输出里提示「可用恢复流程处理」。

### 8.5 resync：只清理陈旧 `file:` 记录（关闭 LV-E3-50 的死路 (a)）

**问题**：`append` 会把 `io.scan()` 看到的全部文档写成 `file:` 记录（`learning-archive.js:247-248`）。若其中有与笔记无关的文件（用户自己放进 `笔记/` 的草稿），它也会被登记；之后用户删掉它，档案里就留下一条指向不存在文件的 `file:` 记录。严格读取因缺文件失败、容忍读取成功，但 `missing`（缺失的**登记笔记**）为 0，任何 `relocate` 决策都无从下手，用户只能把原文件原样放回——这是真实困死。

**方案**：新增只删记录的 resync 提交，不改任何文件、不改 `state.json` 的业务字段。

- 预览额外返回 `staleFiles`（item 结构见 4.2 的 `{ path, hash }`，此处不重复定义）：`file:` 记录中磁盘上已不存在的条目，包含两类——(a) 不对应任何登记笔记或登记字幕的陈旧记录；(b) 属于一篇**在场**笔记、但字幕文件已被删除的那条字幕 `file:`（关闭 LV-E3-99）。只有「整篇登记笔记连文件都不在」的条目才走 3.1 的 `missing`；「笔记在场、只有字幕缺失」不是笔记级缺失，`missing` 表达不了，只能进 `staleFiles`。
- 提交 `POST /api/notes/recovery/apply`，body `{ previewId, decisions: [], resync: true }`。仅当 `missing` 为空且 `staleFiles` 非空时合法。
- 该请求**不进入** `relocate` 的笔记/字幕写入路径，只做一件事：构造受限 `documents` → `append(journal, state, documents, "relocate", op)` → `io.commit(data, next, false, candidate)`。**第四参数 `candidate` 必须传**（关闭 LV-E3-86）：省略时 `storage-io.js:167` 会回落到 `data.documents`（`io.scan()` 全量），只要库里还有未登记草稿，`learning-archive.js:443` 在 `recovering=false` 下必抛「学习档案内容或归属校验失败」——而「草稿在场」正是 resync 唯一有意义的场景（验收 45）。`candidate` 用本节「前置条件」同一份受限 `documents` 跑 `readJournal({ ...data, documents, parts: next })` 产出，与 9.2 第 5 步同口径。`records()` 只遍历传入的 `documents`，陈旧 `file:` 记录不会被重算出来，`indexRecords` 比对自然产生 `remove`；`state` 与 `documents` 都不变，因此 `note:` / `card:` / `session:` 记录零变化。
- **`documents` 必须是受限集合，不能是 `io.scan()` 全量**（关闭 LV-E3-81）：`records()` 在 `learning-archive.js:244-245` 会把传入的**每个**文档写成 `file:` 记录，用全量扫描会把磁盘上多出的未登记草稿一并吸收，既违反 8.4 第 4 条「不把它们登记成笔记」，也会重现本节的死循环。构造规则与 `relocate` 相同：只取「`journal` 现有 `file:` 记录中磁盘仍存在的文档」+「登记笔记与登记字幕的在场文档」，并按 `pathInRoot` 归一；不在 `file:` 记录里、也不是登记笔记/字幕的文件一律不进 `documents`。`io.scan()` 只用于判断哪些 `file:` 记录已失效，不直接当作 `append` 的输入。
- **前置条件**（关闭 LV-E3-73）：resync 隐含假设 `state.subjects` 仍能重现档案里的 `note:` / `card:` / `session:` 记录。提交前必须先跑一次「按当前 `state` 与**同一份受限 `documents`** 重算 `records()`」；若重算结果与档案的 `note:`/`card:`/`session:` 不一致（例如 `state` 落后于档案、或笔记正文已改），`append` 会抛「学习档案缺失、冲突或校验失败」。此时返回专用 code **409 `recovery-state-mismatch`**（message「本机状态与学习档案不一致，请先恢复备份或重新启动以同步」），零写入；不要把它混进 `recovery-write-failed`。
- 仍走 5.1 的固定检查顺序（环境 → 幂等 → 指纹 → 前置条件），仍写备份（只含 `state.json` 与档案清单/分卷），仍要求一次覆盖全部 `staleFiles`（不接受只清一部分，避免用户误以为已修好）。
- 成功响应 `{ ok: true, resync: true, applied: [], removedFiles: <n>, backupPath, warnings, remaining }`；`operationId = digest(previewId + ":resync:" + JSON.stringify(排序后的 staleFiles 路径))`。
- 若 `staleFiles` 里混有**整篇登记笔记**的 `file:` 记录，不能走 resync：它们必须由 `relocate` 的 `missing` 决策处理，预览会把它们归入 `missing` 而不是 `staleFiles`。相反，「笔记在场、只有字幕缺失」的那条字幕 `file:` 不是笔记级缺失，走 `staleFiles` + resync 清理，并由提交时 §7 的 `transcriptPath` 置空配合（关闭 LV-E3-99）。
- resync 不改变任何笔记正文、字幕、`noteId`、`pathHistory`、卡片与 session；它只是让档案与磁盘重新对齐。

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

0. **事件行体积预检（按卷滚动判据，不是按记录大小）**（关闭 LV-E3-46、LV-E3-53、LV-E3-60）：`changes()` 的抛错条件是「**新分卷卷头 + 单条事件行**都放不下」（`learning-journal.js:163` 的卷头、`:176` 的 `content + candidate.line <= LIMIT`、`:179-184` 的 `archiveRecordTooLargeError`），不是「note 记录本身超过 262144」。因此预检必须**复刻卷滚动**，而不是把当前卷剩余空间当成硬约束：
   1. 在内存里按 `changes()` 的同一规则模拟：当前卷放不下就滚到新卷（新卷先算卷头），只有「新卷卷头 + 该事件行」仍超 262144 才算超限；
   2. 事件行用真实序列化：`'- ' + JSON.stringify(event) + '\n'`，`event` 含 `id`/`request`/`seq`/`libraryId`/`prev`/`at`/`day`/`zone`/`put`/`remove` 全部包装字段（`learning-journal.js:167-170`）；
   3. 超限时直接返回 `archive-record-too-large`（409，字段同 F02），**零写入**——此时还没有改笔记、没有改字幕、没有改名。
   4. **两条边界必须写死**（关闭 LV-E3-74）：`learning-journal.js:176` 用的是 `<=`，所以 `content + candidate.line === 262144` 算**放得下**，预检写成 `>=` 会误报 409；`learning-journal.js:155-159` 只在「末卷文件名以当月 base 开头」时复用末卷，**跨月必须新建卷**，预检不得跨月复用旧卷头。
   当前卷接近满、但单条事件行能滚到新卷时**不得**误报 409：那是正常滚动，`changes()` 会成功。`at`/`seq`/`prev` 在预检时只能取上界，最终以 `changes()` 重算为准；预检是「提前判定必然失败」，不是「替代最终计算」。
1. 备份；
2. 进入写入事务：legacy 直接执行；archive 走 `storage-session.js` 新增的专用 `relocate` 分支（见下）；
3. 在事务内给受影响笔记补 `noteId`（只改 `seen-meta`）、同步字幕 frontmatter、必要时 `safeRename({ exclusive: true })`，并更新 `state` 行与 `state.learning` 映射，返回 draft；
4. **写盘后重扫并对账**（关闭 LV-E3-53 的顺序条件、LV-E3-69）：`io.scan()` 重新读取磁盘，与**本次要提交的受限 `documents` 子集**逐字节比对（子集内不一致 → `recovery-write-failed`，不进入 `append`/`commit`）。子集外多出的未登记文件只记 `warnings`，不参与对账：它们本来就不该被这次提交吸收（见 relocate 第 4 步），而全量对账会与「受限 documents」自相矛盾。`append` 与自检必须基于**写后**文档（`noteId` 已进 `seen-meta`、字幕已改名），否则 `file:` 哈希与磁盘不符、`commit` 必失败。
5. **提交前先在内存里自检，并产出 candidate**：对 `append()` 产出的 `next.parts` 与写后 `documents` 跑 `readJournal({ ...data, documents, parts: next })`，**`documents` 必须是第 4 步的受限子集**，不传 `recovering`。这个返回值就是 `candidate`，必须原样交给第 6 步的 `io.commit`。
   - **必须传 `candidate`**（关闭 LV-E3-70）：`storage-io.js:167` 的 `candidate ||= readJournal({ ...data, parts: next })` 在缺省时用 `data.documents`（通常是 `io.scan()` 全量）重读，而 `learning-archive.js:443` 在 `recovering=false` 下拒绝任何不在 `file:` 记录里的受管目录文件——「旧路径消失 + 新路径出现」或「`笔记/` 下多出草稿」正是进入 `recovery` 的典型场景，不传 candidate 会让提交必然抛「学习档案内容或归属校验失败」，并被误标成 `recovery-state-save-failed`。
   - 实测对照（`/tmp/e3-v11-commit2.mjs`）：受限 documents 的 `append` 与严格 `readJournal` 都通过；换成 `io.scan()` 全量（含无关 `笔记/地理/草稿.md`）立刻失败，`tolerant` 全量才通过。
   - 自检不通过返回 `recovery-write-failed`，此时尚未写档案。
6. 同一事务提交：archive 由 `append()` → `io.commit(data, next, false, candidate)` → `persistState()` 生成 file/note/card 记录差异（**第四参数必须传**，见第 5 步）；legacy 走 `saveState`；
7. 按 8.4 第 8 条的两级规则重新打开：先严格 `readJournal` 并 adopt（成功则退出 `recovery`、重建索引与派生页）；严格失败再试容忍读取，成功则**留在 `recovery`**、只记 `warnings`，**不 block**；两者都失败才 `recovery-state-save-failed` + `block()`。不得在这里用 `io.scan()` 全量重读（关闭 LV-E3-79）。

**不能复用 `save()`**。`storage-session.js:202-203` 在普通保存里要求 `io.scan()` 得到的 `parts` 与 `journal.parts` 完全相等，否则抛「学习档案已变化，已暂停写入」；而恢复的目的正是让笔记路径与文件哈希改变。因此 `storage-session.js` 必须新增 `relocate` 专用路径：

1. `serial` 串行段内检查 writer 与 `disabled()`，执行 `io.verify(journal)`（此时尚未改动任何文件）；
2. `operation("relocate", args)` 幂等检查，命中同一 `operationId` 返回 `{ ok: true, repeated: true }`；
3. 执行 `task(draft)`：改笔记/字幕、改 `state`、写入 `draft`；
4. 构造 `documents` 时**不得 blanket 使用 `io.scan()` 的全量结果**（关闭 LV-E3-59 的衍生问题）：`append` 会把传入的每个文档写成 `file:` 记录，如果直接把 `笔记/`、`资料/字幕/` 下的无关文件一起喂进去，它们会被永久吸收成 `file:` 记录，之后删掉就变成无法清理的陈旧记录（只能把原文件放回原路径）。正确做法是取「journal 现有的 `file:` 记录对应文档 + 本次 decisions 的 `nextPath` 文档 + 其它登记笔记/字幕」，即 `records()` 实际需要的集合；`io.scan()` 只用于第 4 步对账与校验，不直接当作 `append` 的输入；
5. `append(journal, updated, documents, "relocate", op)` → `io.commit(data, next, false, candidate)`；`candidate` 必须是第 9.2 第 5 步用**同一份受限 `documents`** 算出的 `readJournal` 结果，不得省略（关闭 LV-E3-70）：省略时 `storage-io.js:167` 会用 `io.scan()` 全量重读，只要 `笔记/` 下有任一未登记文件就抛「学习档案内容或归属校验失败」，而这类文件恰恰是进入 `recovery` 的常见原因；
6. `Object.assign(state, draft)` → `persistState()` → `io.finish()`；
7. `io.commit` 之前失败不改档案；`io.commit` 之后 `persistState()` 失败按 9.2 的失败语义 `block()`；
8. `relocate` 可在 `mode === "recovery"` 下执行，这是它唯一能写的场景；其余模式按 10.2。
9. **`relocate` 不得调用 `io.beginEdit`**（关闭 LV-E3-23）。`run()` 在 `storage-session.js:227` 为非草稿动作写 `storage-edit.json` 意图，重启时 `open()` 在 `:94-106` 会用 `save(edit.action, {}, edit.op)` 重放；`save()` 在 `:202-203` 要求 `io.scan()` 的 `parts` 与 `journal.parts` 完全相等，而恢复后 `documents` 已是新路径与新哈希，重放必然抛错并 `block()`，实例永久只读。因此 `relocate` 不写编辑意图；若在 `io.commit` 之前崩溃，文件可能已改而档案未前进，重启按 8.4 进入 `recovery` 模式（不是 `blocked`），重新预览后按 2.4 的 B/C 组合接管。

**不得在进入该事务之前修改任何会进入档案的 vault 文件**（笔记、字幕）。真实理由不是 `io.verify`（`storage-io.js:98-107` 只清点 `资料/学习记录` 的清单与分卷，不读笔记），而是 `io.scan()` 之后 `append()` 需要看到**最终**文件路径与哈希：提前改文件不会报错，但会让本次提交用旧内容生成 `file:` 记录，导致档案与磁盘不一致（关闭 LV-E3-28）。

失败语义固定为：

- 第 1 步（备份）失败：`recovery-backup-failed`，零写入。
- 事务内改文件失败、写后对账失败（第 4 步）或内存严格自检失败（第 5 步）：`recovery-write-failed`，档案与 state 未前进；已写入的 `noteId` 幂等，重启进入 `recovery` 模式，下一次预览落到 2.4 的 B/C 组合继续。
- **`archive-record-too-large` 不 block、可重入**（关闭 LV-E3-46、LV-E3-57）：预检（第 0 步）命中时零写入；即使漏到事务内（`append` → `changes` 的 `learning-journal.js:179-184`）才抛出，也按「未提交」处理——不 `block()`，原样重抛（与 `storage-session.js:244-247` 对 `archive-record-too-large` 的既有处理一致）。此时**已经写入的 `noteId` 与字幕改名不回滚**，它们幂等，下一次预览按 2.4 的 B/C 组合继续；因此这条路径不是「零写入」，只有第 0 步预检命中才是。`relocate` 不调用 `io.beginEdit`（见下），所以**没有 `endEdit` 可调**——旧版本文里「`io.endEdit()` 后原样重抛」的写法在这里不成立，改为直接重抛。映射见第 12 节。
- 第 6 步（`io.commit`）失败：`recovery-write-failed`，档案未前进（`storage-io.js` 的 `commit` 要么写完清单、要么抛错；`pending` 续写由重启接管）。
- 第 6 步成功但 `persistState` 失败：`recovery-state-save-failed`。档案与 state 的权威顺序是**档案清单优先**（与 `storage-session.js` 一致）：档案已提交而本机状态未写，实例进入 blocked；恢复方式是重启，由 `storage.open()` 的 adopt 用档案覆盖本机状态，然后重新预览（此时该行已不再 missing）。协议不得建议“直接重试同一提交”。
- 第 7 步（重新打开/重建）分两级（关闭 LV-E3-87，与 8.4 第 8 条一致）：
  - 严格 `readJournal` 失败但容忍读取成功：恢复已提交，实例留在 `recovery` 只读模式，`warnings` 追加提示，**不 block**、不撤销已提交档案、不回滚已写入的 `noteId`/字幕。
  - 严格与容忍**都**失败：说明恢复结果自身不自洽，返回 `recovery-state-save-failed` 并 `block()`。
  - 旧版本文里「第 7 步失败只记 warnings」的单句写法作废。

### 9.3 幂等

- 同一 `operationId` 重复提交：返回 `{ ok: true, repeated: true, applied: [] }`。
- 已恢复的 `previousPath` 不再缺失：重新预览后该行消失；直接重放旧 decisions 返回 `recovery-not-missing`。
- 不允许通过重试把 `conflict` 变成成功。

## 10. 只读状态与路由白名单

### 10.1 预览

预览允许在以下状态运行：`legacy` 且没有只读保护（`readOnlyReason === ""`）、`storage-unregistered`、`archive` 的 `writer` 或 `reader`、以及 8.4 新增的 `recovery` 模式（`readOnlyReason === "storage-recovery"`），只要 `state.json` 可读且 vault 可访问。**`recovery` 模式必须可预览**，否则 8.4 的入口仍然不可达（关闭 LV-E3-32）。**`legacy` 空保护也必须可预览**（关闭 LV-E3-55）：10.2 第 1 条与验收 30 允许它提交，预览若把它排除就会出现「能提交但不能预览」的死角；`storage-guard.js:54-67` 在全部登记路径都在、仅剩字幕、或登记笔记被移到 `笔记/` 之外时都会返回 `''`。

以下状态返回 `recovery-not-allowed`：`state-unreadable`、`storage-conflict`、`storage-symlink`、`storage-unavailable`、真正的 `blocked`（不是 `storage-recovery`）。

### 10.2 提交

允许提交的状态只有：

1. `legacy` 模式，且没有其他保护项：只读原因为 `storage-unregistered`，或为空字符串（关闭 LV-E3-48）。`storage-guard.js:54-67` 在「全部登记路径都在」「仅剩字幕」或「登记笔记被移到 `笔记/` 之外」时返回 `''`，这类库同样可能有缺失登记，必须允许提交；只要出现 `storage-conflict` / `storage-symlink` / `storage-unavailable` / `state-unreadable` 等任何其他保护项，仍按 10.2 下方表格拒绝。
2. 学习档案 `writer` 模式，且没有 pending/批次/队列；
3. `recovery` 模式（`readOnlyReason === "storage-recovery"`）：这是外部改名后的**常规路径**。提交不需要先解除只读，但必须持有实例锁、vault 可访问，且**本机必须是学习档案的写入者**（`writer`）；否则返回 `recovery-writer-required`（关闭 LV-E3-49，与 8.3、9.2 的 writer 要求一致）。`relocate` 是该模式下唯一允许的写动作。

以下情况拒绝，且每类只有一个固定 code（关闭 LV-E3-41，正文与矩阵必须一致）：

| 情况 | code |
|---|---|
| `reader`、没有学习档案写入权 | `recovery-writer-required` |
| 真正的 `blocked`、其他只读保护（非 `storage-recovery`） | `recovery-read-only` |
| 实例锁被其他进程持有 | `recovery-locked` |
| vault 被 TCC / 权限阻断 | `recovery-vault-blocked` |
| 队列/批次/待提交 | `recovery-busy` |
| `storage-conflict` / `storage-symlink` / `state-unreadable` | `recovery-not-allowed` |

顺序固定为：实例锁 → TCC → 模式与写入权 → 队列/pending，与 5.1 的 ②③ 对齐；四类失败不得混用同一个 code。

`/api/notes/recovery/preview` 加入 `READ_ONLY_POSTS`；`/api/notes/recovery/apply` 不加，必须在通用只读闸前由专用分支处理并返回四字段。

## 11. 隐私与安全

- 预览只读 `seen-meta`、受管正文摘要、路径与状态索引；不读手写区、个人回顾、历史版本、字幕正文。
- 预览/提交都不调用 `ctx.llm`、不写 `usage.json`、不记录笔记正文或标题列表到 `poll.log`；日志只留计数、错误码和路径哈希。
- 不读取、不记录 Cookie、API Key、请求头。
- 所有路径只来自服务端扫描结果；客户端不能指定任意系统路径。
- 目标文件必须是普通文件，拒绝符号链接、`..`、绝对路径、盘符、URL scheme、控制字符。
- 手写区在笔记补 `noteId` 前后必须逐字节一致；不一致立即中止。

## 12. 错误矩阵

所有 `/api/notes/recovery/*` 错误统一为 `{ ok: false, code, message, error }`，且 `error === message`。**HTTP 边界必须补齐 `error`**（关闭 LV-E3-47）：`learning-archive.js:28-36` 的 `archiveRecordTooLargeError` 只带 `message`，没有 `error` 字段；复用时在响应层追加 `error: message`，同时保留 F02 的 `recordType` / `phase` / `limitBytes` / `requiredBytes` / `retryable` 字段，不修改档案层错误对象。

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
| 409 | recovery-transcript-cross-device | 字幕与笔记不在同一卷，无法安全改名；保留字幕原名，只同步归属 |
| 409 | recovery-incomplete-scan | 必须一次恢复全部缺失笔记，未覆盖的见 `blocked` |
| 409 | recovery-nothing-to-apply | 没有可恢复的内容 |
| 409 | recovery-state-mismatch | 本机状态与学习档案不一致，请先恢复备份或重新启动以同步 |
| 409 | recovery-card-mismatch | 学习档案里的卡片与当前笔记不一致，请先恢复备份 |
| 409 | archive-record-too-large | 沿用既有结构，见下 |
| 413 | request-too-large | 请求体过大 |
| 415 | unsupported-media-type | 请求必须使用 application/json |
| 500 | recovery-backup-failed | 恢复备份失败，未写入任何更改 |
| 500 | recovery-write-failed | 恢复写入失败，请查看备份和日志 |
| 500 | recovery-state-save-failed | 恢复状态保存失败，请重启后重新扫描 |

`recovery-incomplete-scan` 额外带 `blocked: [{ previousPath, reason }]`（按路径升序），`reason` 取 `"uncovered"`（用户未选择）或 `"deleted"`（对应文件已不存在，需先从回收站/备份恢复）。`deleted` 优先于 `uncovered`（见第 6 节第 7 步）；只要存在 `deleted` 项，即使其余缺失行都已选择，也整体拒绝。与 E5 的 `blocked` 同构。

`recovery-nothing-to-apply`（关闭 LV-E3-61、LV-E3-67）：`missing` 为空且 `staleFiles` 也为空时，空 `decisions` 不构成「全部 deleted」，返回该 code，零写入；`resync: true` 但 `staleFiles` 为空同样返回它。它与 `recovery-incomplete-scan` 的区别是：前者是「本来就没有可做的事」，后者是「有事没做完」。

`archive-record-too-large` 不是恢复专用 code：直接复用 `core/lib/learning-archive.js` 的既有错误对象与 `docs/contracts.md` 的 F02 结构（`{ ok: false, code: "archive-record-too-large", recordType, phase, limitBytes: 262144, requiredBytes, retryable: false }`，HTTP 409），不另造一套字段，仅在 HTTP 边界补 `error === message`。它**不进入 blocked**：预检命中时零写入；漏到事务内时按 9.2 失败语义**原样重抛**（`relocate` 不调 `io.beginEdit`，所以没有 `endEdit` 可调，关闭 LV-E3-63），实例保持 `recovery` 模式。

## 13. UI 最低语义

- 入口在「设置 → 数据与恢复」；名称为「外部移动恢复」。
- 只有用户点击「扫描缺失笔记」才请求预览；不自动轮询、不自动提交。
- 显示缺失登记、未登记文件、建议候选与置信度；`conflict` 标红且不可选。
- 按预览的 `recoverable` 决定按钮可用性（关闭 LV-E3-61、LV-E3-67）：`recoverable: false` 时「提交」按钮禁用并展示 `reason` 对应固定文案——`unregistered-only` →「笔记库里有未登记的文件，请先移出或确认来源」；`deleted-only` →「缺失的笔记已被删除，请先从回收站或备份放回」；`card-mismatch` →「学习档案里的卡片与当前笔记不一致，请先恢复备份」；`stale-files` →「档案里有已不存在的文件记录，可清理」；`nothing-to-do` →「没有需要恢复的内容」。不要只凭 `missing.length` 判断。
- `staleFiles` 非空时显示「档案里有 N 条已不存在的文件记录」，提供「清理记录」按钮；点击后提交 `decisions: []` + `resync: true`，成功后提示「已清理 N 条陈旧文件记录」。该按钮与「恢复笔记」互斥展示。
- 每条缺失必须由用户选择目标并勾选「我确认这是同一篇笔记」；不能一键全部恢复。
- 提交前必须覆盖全部**可恢复**缺失行（第 5 节）；仍有未选中的缺失时按钮禁用并提示「还有 N 篇未选择，需要一次全部恢复」。若某行被判定为 `deleted`（找不到任何现存文件），该行标红且不可选，提示「这篇笔记已被删除，请先从回收站或备份放回笔记库」；存在 `deleted` 行时提交按钮整体禁用。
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
13. 9.2 第 3 步（补 `noteId`/改字幕）失败后重试落到矩阵 B/C 并成功；第 5 步（内存自检）失败返回 `recovery-write-failed` 且不 block；第 6 步 `persistState` 失败才进入 blocked，重启 adopt 后可重新扫描并完成，不重复计分。
14. 预览/提交响应、日志、`usage.json` 不含手写区、个人回顾、Cookie、API Key。
15. 恶意路径、符号链接、超出 preview 的 decision、重复目标全部拒绝；旧 `/api/notes/open`、`/api/queue/*`、`/api/scan` 不回归。
16. `npm run check && npm test`、menubar 构建、隔离 `storage:preview` / `self-check` / `check-learning` 全过。
17. 同一篇笔记连续移动 21 次以上：`pathHistory` 保留「当前路径 + 所有被 session 引用过的路径」，第 1 次的 session 仍通过 `membership`，档案可正常读取与恢复；未被 session 引用且不等于当前路径的旧路径可被裁掉（关闭 LV-E3-21、LV-E3-34）。
18. `relocate` 不产生 `storage-edit.json`；在 `io.commit` 之前中断后重启，`open()` 进入 `recovery` 模式而**不是** `blocked`，`readOnlyReason === "storage-recovery"`，预览可用，重新预览落到矩阵 B/C 并完成（关闭 LV-E3-23、LV-E3-32）。
19. 档案里已存在 `digest(operationId)` 时重复提交返回 `repeated`；换 `previewId` 重放同一 decisions 返回 `recovery-not-missing`（关闭 LV-E3-24、LV-E3-27）。
20. **外部改名后启动（缺旧 + 多新）**：启用学习档案 → 在 Finder/Obsidian 里把一篇已登记笔记改名 → 重启服务，必须得到 `readOnly = true`、`readOnlyReason === "storage-recovery"`、`storage.status().mode === "recovery"`（**不是** `blocked`），`/api/notes/recovery/preview` 返回该缺失行；且提交必须**真的走完**（`disabled()` 豁免 `storage-recovery`、写入者为本机、返回 `applied` 非空），不能只验证「预览可用」（关闭 LV-E3-32、LV-E3-42、LV-E3-44）。
21. **容忍读取不掩盖损坏**：清单哈希链断裂、分卷缺失、事件字段非法、`map` 键冲突、存在 `storage-edit.json` 意图时，仍然 `block()`，不进入 `recovery` 模式；只有「严格读取失败、容忍读取成功」才进入（关闭 LV-E3-50）。
21.1 **只有多余文件**：archive 库只往 `笔记/` 加一篇合法 v5 未登记笔记（没有缺失登记）时，必须进入 `recovery` 而非 `blocked`；预览明确返回「没有可恢复项」并说明原因，不把多余文件登记成笔记、不删除、不写档案；用户移走文件并重启后恢复正常。
21.2 **字幕缺失可提交**：删掉一篇已登记笔记的字幕文件后重启 → `recovery` 模式 → **预览本身必须成功**（比较前在内存态把 `transcriptPath` 置空，见 8.4 第 3 条；不得因 `learning-archive.js:254-256` 抛错，关闭 LV-E3-98）→ 提交必须成功，那条字幕 `file:` 记录进 `staleFiles` 并由 resync/提交清理（关闭 LV-E3-99），`state.subjects` 该行 `transcriptPath` 被置空、`warnings` 有字幕缺失提示，`append` 不再抛「学习档案内容或归属校验失败」；若 `资料/字幕/` 下有归属该笔记的未登记字幕，优先接管为新 `transcriptPath`（关闭 LV-E3-51）。
22. **一次覆盖全部缺失**：两篇笔记都改名时可一次恢复；只提交其中一篇时返回 409 `recovery-incomplete-scan` 且 `blocked` 列出未覆盖路径，零写入（关闭 LV-E3-40）。
23. **笔记被删除**：把一篇已登记笔记直接删除（没有对应未登记文件）后，预览列出该缺失行；提交返回 `recovery-incomplete-scan`，`blocked` 项 `reason === "deleted"`（不是 `uncovered`），零写入，该笔记的卡片与历史进度不受影响；再把文件放回并重新预览后可正常恢复。**单篇删除（全部缺失都是 deleted）时允许 `decisions: []`**，仍返回 409 `recovery-incomplete-scan` 与 `reason: "deleted"`，而不是 400 `invalid-decision`（关闭 LV-E3-52）。
24. **环境检查先于幂等**：先成功提交一次，再持锁/撤销写入权/塞入队列后重放同一 `operationId`，必须分别返回 `recovery-locked` / `recovery-writer-required` / `recovery-busy`，不得返回 `repeated`（关闭 LV-E3-35）。
25. **提交自检**：构造一份恢复后仍不自洽的档案（例如漏掉某篇缺失行），提交返回 `recovery-write-failed` 且档案零写入。
26. **noteId 一遍写入**：新笔记生成后 `seen-meta.noteId` 与 `state` 行一致；目标路径发生重名消解（` (tag)`）时 `noteId` 仍等于按计划路径算出的 `legacyKey`，且不需要二次改写笔记（关闭 LV-E3-36）。
27. **旧笔记 noteId 被占用**：`legacyKey` 已被另一篇逻辑笔记或档案 `note:<key>` 占用时返回 `recovery-note-id-conflict`，不得回退随机值（关闭 LV-E3-38、LV-E3-39）。
28. **错误码唯一**：锁、TCC、只读、写入权、队列分别只对应 `recovery-locked`、`recovery-vault-blocked`、`recovery-read-only`、`recovery-writer-required`、`recovery-busy`；跨盘字幕返回 `recovery-transcript-cross-device`，与 `recovery-transcript-conflict` 不同码（关闭 LV-E3-37、LV-E3-41）。
29. **`pathHistory` 超限**：构造一条 `pathHistory` 并集超过 262144 字节的笔记，提交返回 `archive-record-too-large`（HTTP 409，带 `recordType`/`phase`/`limitBytes`/`requiredBytes`/`retryable` 与 `error === message`），**第 0 步预检命中，零写入**（笔记未补 `noteId`、字幕未改名），实例不进入 `blocked`，下一次预览仍可用。预检口径必须按完整事件行（含 `id`/`request`/`seq` 等包装与目标分卷卷头）计算，不能只估 note 记录本身（关闭 LV-E3-46、LV-E3-53）。
30. **legacy 无保护项也可提交**：`storageReason` 返回 `''` 的 legacy 库（全部登记路径都在、或登记笔记被移到 `笔记/` 之外）同样允许预览与提交；出现 `storage-conflict`/`storage-symlink`/`storage-unavailable` 时仍按 10.2 拒绝（关闭 LV-E3-48）。
31. **recovery 模式要求写入者**：`recovery` 模式下若本机不是学习档案 `writer`（`reader` 或已交接），提交返回 `recovery-writer-required`，不得写入（关闭 LV-E3-49）。`relocate` 必须是独立导出方法，不能走 `run()`（`storage-session.js:214` 会先以 `mode !== 'writer'` 拒绝）；`status().mode` 必须能返回 `"recovery"`（关闭 LV-E3-56）。
32. **提交自检与 commit 同口径**（关闭 LV-E3-88）：9.2 第 5 步内存自检必须调用 `readJournal({ ...data, documents: <第 4 步的受限子集>, parts: next })`（不传 `recovering`），与 `storage-io.js:167` 语义一致但**显式带上受限 `documents`**；写成不带 `documents` 的形式会回落到 `data.documents` 全量，与 9.2 第 4 步的受限子集互斥，验收 39 必失败；故意构造一份「自检通过但 commit 失败」的档案，必须返回 `recovery-write-failed` 而不是 `recovery-state-save-failed`（关闭 LV-E3-54）。
33. **在场笔记被篡改仍 block**（关闭 LV-E3-59）：笔记文件仍在原路径，但改掉 `seen-meta` 的 `bvid` 或 `type`（或删掉手写区标记）后重启 → 严格读取失败、容忍读取**也必须失败**，实例 `block()`，不得降级为 `recovery`，也不得出现「没有可恢复项」。容忍读取只跳过「`file:` 记录缺失」的笔记；在场笔记仍要过 `readRow`/`matchesNote`，`membership` 用 shell row 始终执行。
34. **容忍读取的结构校验**（关闭 LV-E3-66）：篡改 note 记录的 `key`（与 `noteKey(fields)` 不符）或 `sourceId`（与 `videoIdentity(fields)` 不符）、把 card 的 `noteId` 指向不存在的 note、把 `id` 改成非 UUID 后，容忍读取必须拒绝并 `block()`。这些校验不需要文件在场。
35. **`missing` 为空**（关闭 LV-E3-61、LV-E3-67）：`missing` 为空且 `staleFiles` 也为空时，`decisions: []` 返回 409 `recovery-nothing-to-apply`（不是 `recovery-incomplete-scan`、不是 `blocked: []`），零写入；预览返回 `recoverable: false`、`reason: "nothing-to-do"`。只有未登记文件时预览 `recoverable: false`、`reason: "unregistered-only"`，界面按该字段禁用提交按钮。
36. **resync 清理陈旧 file 记录**（关闭 LV-E3-59 的困死路径）：构造一份 `file:` 记录指向已删除无关文件的档案（严格读取失败、容忍读取成功、缺失登记笔记数为 0）→ 预览返回 `staleFiles` 非空 → 提交 `{ previewId, decisions: [], resync: true }` 成功，`removedFiles` 等于陈旧记录数，`note:`/`card:`/`session:` 零变化，重启后严格读取通过、不再进入 `recovery`；`staleFiles` 为空时同样请求返回 `recovery-nothing-to-apply`。
37. **卷滚动预检不误报**（关闭 LV-E3-60）：构造「当前分卷接近 262144、但单条事件行能滚到新分卷」的场景，提交必须成功；只有「新卷卷头 + 单条事件行」都放不下时才返回 `archive-record-too-large`。预检口径与 `changes()` 一致，不得把当前卷剩余空间当硬约束。
38. **recovery 下的只读消费者**（关闭 LV-E3-68）：`npm run storage:preview` 在 recovery 档案上必须输出 `mode: "recovery"` 与一条 `recovery` issue（含缺失笔记/字幕/陈旧 file 记录/未登记文件计数），`rehearsal.v2Compatible` 为 `null` 并注明原因；不得把合法 recovery 档案报成「学习档案内容或归属校验失败」。容忍读取也失败时才报原错。
39. **未登记文件存在时仍能提交**（关闭 LV-E3-69、LV-E3-70）：`笔记/` 下放一篇无关草稿（或旧路径消失 + 新路径出现）后走完恢复提交，`io.commit` 必须收到第 9.2 第 5 步算出的 `candidate`，提交成功、`applied` 非空、草稿不被吸收成 `file:` 记录；把 candidate 换成 `io.scan()` 全量时该用例必须失败（防止实现回退）。
40. **在场笔记的卡片层一致性**（关闭 LV-E3-71、LV-E3-89）：拆成两条互斥断言——
    - 删掉一条属于**在场**笔记的 `card:` 记录，或篡改该 note 的 `progress` → 重算能得出而档案缺少/不等，必须 `block()`；
    - 档案里多出一条归属**在场**笔记的 `card:`（重算得不出）→ 预览 `recoverable: false`、`reason: "card-mismatch"`、`issues` 带 `cardId`，不得 `block()`，也不得落进 `nothing-to-do`。
    - 两者不得混写：`card-mismatch` 本身就是 `recoverable: false`，不存在「必须 block 或给出 card-mismatch」的二选一。
41. **storage:preview 退出码**（关闭 LV-E3-72）：健康的 `recovery` 档案（`recoverable: true`）运行 `npm run storage:preview` 必须 exit 0 并输出 `report.recovery`；只有 `recoverable: false` 或容忍读取也失败时才 exit 1。
42. **resync 前置条件**（关闭 LV-E3-73）：`state` 落后于档案时提交 `resync` 返回 409 `recovery-state-mismatch`，零写入；`state` 一致时只删陈旧 `file:` 记录，`note:`/`card:`/`session:` 零变化。
43. **卷边界**（关闭 LV-E3-74）：`content + 单条事件行 === 262144` 必须提交成功（`<=`）；跨月提交必须新建分卷，不得复用上月卷。
44. **提交后仍有未登记文件**（关闭 LV-E3-79）：`笔记/` 下放一篇无关草稿 → 走完恢复提交 → 第 7 步严格重读必然失败，但**必须**再试容忍读取并成功，实例留在 `recovery`、`readOnly` 仍为 true、`recoverable: false` / `reason: "unregistered-only"`，**不得** `block()`、不得报 `recovery-state-save-failed`；移走草稿并重启后严格读取通过、退出 `recovery`。
45. **resync 不吸收草稿**（关闭 LV-E3-81）：`笔记/` 下有未登记草稿时提交 `resync`，草稿**不得**被写成新的 `file:` 记录；提交前后对比档案，只有目标陈旧记录被 `remove`，草稿路径从未出现。
46. **card-mismatch 专用码**（关闭 LV-E3-82）：预览返回 `reason: "card-mismatch"` 后强行提交返回 409 `recovery-card-mismatch`、零写入；`issues` 带 `cardId` 与原因。
47. **改名 + 复习过的卡**（关闭 LV-E3-93）：准备一篇已评分至少一张卡、并因此存在 `learning.cards` 键与 session 的笔记，外部改名后重启，必须进入 `recovery`（不得 `block()`）；预览与提交都要成功，`cardPaths` 由档案 `card:` 记录按 `noteId → notePath` 补种缺失笔记的卡。用真实 `buildBaseline` + `readRecords` + `restoreEntries` + 真实评分构造，不补种必须能复现「学习档案内容或归属校验失败」。**补充同源用例（关闭 LV-E3-97）**：在场笔记在改题后仍保留退役旧卡（档案有 `card:`、当前正文不生成、`learning.cards` 有该键），恢复预览必须成功——`cardPaths` 必须补种**全部**档案 `card:` 记录，不能只补缺失笔记；只补缺失笔记时该健康库的预览会直接抛 `membership` 失败。
48. **陈旧 `file:` 记录**（关闭 LV-E3-94）：档案里存在一条磁盘已删、且不属于任何登记笔记或字幕的 `file:` 记录时，容忍读取必须成功，该记录进预览 `staleFiles`，既不判「档案缺少」也不判「多出」、不 `block()`；随后走 8.5 resync 清理（与验收 36、45 衔接）。
49. **比较不带 `ids.owned`**（关闭 LV-E3-95）：档案里存在一张当前正文已不生成的 `card:`（改题后的旧卡）时，比较必须能看见它并给出 `recoverable: false` / `reason: "card-mismatch"`（验收 40 第二条、验收 46 可达）；若比较误带 `ids.owned`，该卡会被重算出来、`card-mismatch` 永不触发，此验收必须失败。
50. **字幕缺失的记录归属**（关闭 LV-E3-99）：删掉在场笔记的字幕文件后，那条字幕 `file:` 必须出现在预览 `staleFiles`（不是 `missing`、不判「档案多出」、不 `block()`），且提交后被 `remove` 清掉、`state.subjects` 该行 `transcriptPath` 置空。

## 15. 评审记录

| 轮次 | 日期 | 评审人 | 对象 | 结论 | 阻断项 |
|---|---|---|---|---|---|
| 第 1 轮 | 2026-12-16 | Lane V | 本文件 v1 @ `d3de2c7` | NEEDS_REVISION | LV-E3-01～03（blocker）、04～08（high）、09～11（low/medium） |
| — | 2026-12-16 | 自查 | 本文件 v2 @ `0e32a3b` | 未出 verdict，被 v3 取代 | v2 的 8.2 会弱化 `storage.test.js:185`，改为 `pathHistory` 白名单 |
| — | 2026-12-16 | 自查 | 本文件 v3 @ `1a4a898` | 未出 verdict，被 v4 取代 | v3 的 2.1 用随机 noteId，会让旧版本升级后立刻读不到新笔记；改为默认 `legacyKey` |
| — | 2026-12-16 | 自查 | 本文件 v4 @ `9c791c9` | 未出 verdict，被 v5 取代 | v4 的 9.2 先改笔记再进 `storageSession.run`，会被 `io.verify(journal)` 拒绝；改为文件改动必须在事务 `task` 内 |
| — | 2026-12-16 | 自查 | 本文件 v5 @ `3ed18eb` | 未出 verdict，被 v6 取代 | 普通 `save()` 在 `:202-203` 要求扫描结果与清单完全相等，恢复必然不相等；改为专用 `relocate` 分支 |
| 第 2 轮 | 2026-12-16 | Lane V | 本文件 v6 @ `3d9faaf` | NEEDS_REVISION | LV-E3-21～22（high）、23～26（medium）、27～31（low）；无 blocker |
| 第 3 轮 | 2026-12-16 | Lane V | 本文件 v7 @ `41f90f7` | NEEDS_REVISION | LV-E3-32（blocker）、33/40（high）、34～38/41（medium）、39（low） |
| 第 4 轮 | 2026-12-16 | Lane V | 本文件 v8 @ `f5e159b` | NEEDS_REVISION | LV-E3-42（blocker）、43/44（high）、46（medium）、47～49（low） |
| 第 5 轮 | 2026-12-16 | Lane V | 本文件 v9 @ `f69ed10` | NEEDS_REVISION | LV-E3-50/51/52（high）、53/54/55（medium）、56/57/58（low）；无 blocker |
| 第 6 轮 | 2026-12-16 | Lane V | 本文件 v10 @ `7bfec1c` | NEEDS_REVISION | LV-E3-59（high）、60/61（medium）、62～68（low）；无 blocker |
| 第 7 轮 | 2026-12-16 | Lane V | 本文件 v11 @ `6633b31` | NEEDS_REVISION | LV-E3-70（high）、69/71/72（medium）、73～77（low）；无 blocker |
| 第 8 轮 | 2026-12-16 | Lane V | 本文件 v12 @ `db7fa7f` | NEEDS_REVISION | LV-E3-79/80（high）、81/82/83（medium）、84（low）；无 blocker |
| 第 9 轮 | 2026-12-16 | Lane V | 本文件 v13 @ `9020d87` | NEEDS_REVISION | LV-E3-85（blocker）、86（high）、87/88/89（medium）、90/91/92（low） |
| 第 10 轮 | 2026-12-16 | Lane V | 本文件 v14 @ `89434ff` | NEEDS_REVISION | LV-E3-93（blocker）、94（high）、95（medium）、96（low） |
| 第 11 轮 | 2026-12-16 | Lane V | 本文件 v15 @ `25cf1af` | NEEDS_REVISION | LV-E3-97（blocker）、98（high）、99（medium）、100/101（low） |
| 第 12 轮 | 待填 | Lane V | 本文件 v16 | 待评审 | — |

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

第 3 轮 10 条处理（v8）：

- LV-E3-32 → 8.4 新增 `recovery` 模式与容忍读取，10.1/10.2 放行；补验收 20/21。
- LV-E3-33 → 8.1 删除残留的「≤20」，与 2.5 对齐。
- LV-E3-40 → 第 5 节要求一次覆盖全部缺失，新增 `recovery-incomplete-scan`；补验收 22。
- LV-E3-34 → 2.5 改为「当前路径 + 被 session 引用的路径」保留，超限走既有 `archive-record-too-large`。
- LV-E3-35 → 5.1/6 固定顺序：环境 → 幂等 → 资源；补 `repeated` 完整响应；补验收 23。
- LV-E3-36 → 2.1 改为按计划路径一遍写入，重名消解不影响 `noteId`；补验收 25。
- LV-E3-37 → 新增独立 code `recovery-transcript-cross-device`。
- LV-E3-38 → 2.4 末尾占用域扩展到档案 `note:<key>`。
- LV-E3-39 → 2.2 明确旧笔记被占用即冲突，不回退随机值。
- LV-E3-41 → 10.2 改为一张「情况 → 唯一 code」表，正文与矩阵一致。

第 4 轮 7 条处理（v9）：

- LV-E3-42（blocker）→ 8.4 容忍读取同时放宽两类差异：「登记笔记/字幕缺失」与「受管目录出现未登记文件」。只放宽前者不够：`learning-archive.js:443` 在 `recovering=false` 时拒绝任何不在 `file:` 记录里的受管文件，实测「旧+新」在严格读取下仍抛「学习档案内容或归属校验失败」。只多出新文件、没有缺失登记时仍不进 `recovery`。
- LV-E3-43（high）→ 6 第 7 步先判 `deleted`（重扫后该缺失行已无任何现存候选），`deleted` 优先于 `uncovered`，存在即整体拒绝、零写入；否则 `deleted` 会被「必须先覆盖全部缺失」挡成不可达。验收 23 同步。
- LV-E3-44（high）→ 8.3 明确 `recovery` 模式必须豁免 `index.js:247-248` 的 `disabled()`（否则恒为只读、`storage-session.js:216` 直接 `taskReadOnly()`，唯一写动作永远被拒），并要求 `storage-guard.js` 的 `storageReasons` 补 `storage-recovery` 文案，避免回退成「另一个实例持有锁」。验收 20 改为必须走到提交成功。
- LV-E3-46（medium）→ 9.2 增加第 0 步 `pathHistory` 体积预检（超 262144 直接 409、零写入），并在失败语义里写明事务内 `archive-record-too-large` 不 `block()`、`endEdit` 后原样重抛、已写 `noteId` 幂等保留；12 节同步。
- LV-E3-47（low）→ 12 节要求 HTTP 边界补 `error: message`，同时保留 F02 的 `recordType`/`phase`/`limitBytes`/`requiredBytes`/`retryable`。
- LV-E3-48（low）→ 10.2 第 1 条放宽为「legacy 且无其他保护项」，覆盖 `storageReason` 返回 `''` 的库（`storage-guard.js:54-67`）。
- LV-E3-49（low）→ 10.2 第 3 条补「本机必须是学习档案写入者」，否则 `recovery-writer-required`，与 8.3、9.2 一致。

第 5 轮 9 条处理（v10）：

- LV-E3-50（high）→ 8.4 第 4 条改为「严格读取失败、容忍读取成功」即进 `recovery`，不再要求必须有缺失登记笔记；只有多余文件时预览明确报「没有可恢复项」并说明原因，不登记、不删除、不写档案。验收 21.1 新增。
- LV-E3-51（high）→ 7 与新增说明：字幕文件缺失是合法可提交状态，提交时把 `transcriptPath` 置空并记 warning；若 `资料/字幕/` 下有归属该笔记的未登记字幕则优先接管。验收 21.2 新增。
- LV-E3-52（high）→ 5 允许「全部缺失都是 deleted」时 `decisions: []`，返回 409 与 `reason: "deleted"`；覆盖规则改为「全部**可恢复**缺失行」，排除 `deleted`。验收 23 补注。
- LV-E3-53（medium）→ 9.2 第 0 步改用真实事件行口径（含 `id`/`request`/`seq`/`prev` 等包装与目标分卷卷头，`learning-journal.js:167-176`），不再只估 note 记录字节。验收 29 同步。
- LV-E3-54（medium）→ 9.2 第 4 步自检改为与 `io.commit` 同口径 `readJournal({ ...data, parts: next })`，不传 `recovering`；新增验收 32。
- LV-E3-55（medium）→ 10.1 预览白名单补 `legacy` 空保护（`readOnlyReason === ""`），与 10.2 第 1 条、验收 30 对齐。
- LV-E3-56（low）→ 8.3 明确 `relocate` 必须是独立导出方法，不能走 `run()`（`:214` 会先拒），`status().mode` 新增 `"recovery"`。验收 31 同步。
- LV-E3-57（low）→ 9.2 失败语义改写：`relocate` 不调 `beginEdit`，故无 `endEdit`；`archive-record-too-large` 在事务内不 block、直接重抛，且已写 `noteId` 不回滚。
- LV-E3-58（low）→ 8.4 第 3 条补「记录结构仍校验」：`exactKeys`、`select(rowFields)`、`validateField`、`noteId`/`pathHistory` 格式照旧，只放宽「文件必须在场」与「记录深比较」。

第 6 轮 10 条处理（v11）：

- LV-E3-59（high）→ 8.4 第 3 条改为分级校验：只对 `file:` 记录缺失的笔记跳过 `readRow`/`matchesNote`；在场笔记仍严格校验，失败直接 `block()`，不降级为 `recovery`；`membership` 用 shell row 始终执行。9.2 第 4 步补「`append` 的 `documents` 不得 blanket 用 `io.scan()` 结果」，避免把无关文件吸收成陈旧 `file:` 记录。验收 33 新增。
- LV-E3-60（medium）→ 9.2 第 0 步改为复刻 `changes()` 卷滚动，判据是「新卷卷头 + 单条事件行」，当前卷近满但可滚动时不得误报；2.5 同步。验收 37 新增。
- LV-E3-61（medium）→ 5 与 6 补 `missing` 为空的分支：`staleFiles` 非空走 8.5 `resync`，否则 409 `recovery-nothing-to-apply`；`decisions: []` 只在「`missing` 非空且全部 `deleted`」或「`missing` 为空 + `resync`」合法。验收 35 新增。
- LV-E3-62（low）→ 5 明确「形态错误 400 先于资源级 409」，空数组且存在可恢复缺失返回 400 `invalid-decision`。
- LV-E3-63（low）→ 12 删掉 `endEdit` 表述，改为原样重抛（`relocate` 不 `beginEdit`）。
- LV-E3-64（low）→ 4.2 预览 `mode` 枚举补 `"recovery"`。
- LV-E3-65（low）→ 8.3 澄清 `status().mode`（`legacy|writer|reader|blocked` + `recovery`）与预览 `mode`（`legacy|archive` + `recovery`）是两套枚举。
- LV-E3-66（low）→ 8.4 第 3 条补 `noteKey(fields) === entry.key`、`videoIdentity(fields) === entry.sourceId`、`id` 为 UUID、`card.noteId` 指向已见 note、`card.key` 为 64 位 hex。验收 34 新增。
- LV-E3-67（low）→ 4.2 增加 `recoverable` / `reason`；删除「当作新笔记重新收录」；未登记文件只能由用户移出受管目录后重启。
- LV-E3-68（low）→ 8.4 第 9 条要求 `storage-preview.js:217/:235` 先严格、失败再容忍，输出 `mode: "recovery"` 与 `recovery` issue，`rehearsal.v2Compatible` 置 `null`。验收 38 新增。

第 7 轮 9 条处理（v12）：

- LV-E3-70（high）→ 9.2 第 5 步改为「自检并产出 `candidate`」，第 6 步与 relocate 第 5 步都显式传 `io.commit(data, next, false, candidate)`；补实测对照与验收 39。
- LV-E3-69（medium）→ 第 4 步对账限定为受限 `documents` 子集，子集外未登记文件只记 warning；验收 39 覆盖。
- LV-E3-71（medium）→ 8.4 第 3 条要求在场笔记仍做一致性校验。**v12 的自造写法（note 进度对 `learning.cards`、card 键集合按 state 重算）已被第 8 轮否决**，v13 改为用同一套 `records()` 逐条比较，见下。
- LV-E3-72（medium）→ 8.4 第 9 条补 `report.recovery` 与退出码语义：`recoverable: true` 时 exit 0，只有不可恢复或容忍读取失败才 exit 1；验收 41。
- LV-E3-73（low）→ 8.5 增前置条件与 409 `recovery-state-mismatch`；验收 42。
- LV-E3-74（low）→ 9.2 第 0 步补两条边界：`<=` 等号算放得下、跨月必须新建卷；验收 43。
- LV-E3-75（low）→ 删除 10.1 重复段。
- LV-E3-76（low）→ 8.4 结构校验补 `Object.hasOwn(state.subjects, row.subject)` 与 noteId 唯一性。
- LV-E3-77（low）→ 4.2 schema 补 `staleFiles` 的 `{ path, hash }` item 结构，8.5 改为引用。

第 8 轮 6 条处理（v13）：

- LV-E3-79（high）→ 8.4 第 8 条与 9.2 第 7 步改为两级重开：先严格 `readJournal` + `adopt`；严格失败再试容忍读取，成功则**留在 `recovery`**、只记 warning、**不 block**；两者都失败才 `recovery-state-save-failed` + `block()`。与 9.2「第 7 步失败只记 warnings」统一。验收 44。
- LV-E3-80（high）→ 8.4 第 3 条删掉 v12 的两条自造 bullet，改为「剔除缺失 `file:` 的登记笔记后用受限 `documents` 跑 `records()`，按 key 逐条比较：`file:` 比 `type`/`path`/`hash`，`note:`/`card:`/`session:` 用 `isDeepStrictEqual`」。档案多出的 `card:` 走 `card-mismatch` 不 block；重算得出却缺失的 `card:`、任何 `note:` 不一致仍 block。并注明「未评分卡没有 progress 是常态，不得据此判多出」。
- LV-E3-81（medium）→ 8.5 resync 明确 `documents` 必须是受限集合（`journal` 现有 `file:` 记录中磁盘仍存在的 + 登记笔记/字幕），`io.scan()` 只用于判断失效记录、不直接作 `append` 输入；前置条件也必须用同一份 `documents` 重算。验收 45。
- LV-E3-82（medium）→ 4.2 增加 `issues`（`{ kind, cardId, reason }`）并把 `card-mismatch` 列入 `reason` 枚举与优先级；12 增加 409 `recovery-card-mismatch`；13 补对应固定文案；验收 46。`report.recovery` 与 `rehearsal.ok` 语义见 8.4 第 9 条（`recovery` issue 不参与 `rehearsal.ok`，消费者为 `storage-session.js:146`、`web/storage.js:73-135`、`storage-preview.js:247`、`scripts/storage-preview.mjs:19`）。
- LV-E3-83（medium）→ 8.4 第 1 条改正：`readJournal(data, recovering)` 是位置布尔；现有 `recovering=true` 只放宽 `learning-archive.js:443`，**不放宽 `:409`**，实测改名后只重扫时两种取值都失败。实现必须新增独立容忍读取入口，同时放宽两处。
- LV-E3-84（low）→ 14 把 38 移回 37 之后，验收编号恢复 1..46 连续。

第 9 轮 8 条处理（v14）：

- LV-E3-85（blocker）→ 8.4 第 3 条改写：`records()` 必须新增显式参数 `{ noteRows, membershipRows }`，不能靠删 `state.subjects` 过滤（否则 `membership` 在 `:228/:229/:233/:235` 必失败）；比较方向写死为「只遍历重算产出的键」，档案独有键若属于 `file:` 缺失的登记笔记一律跳过，只有归属在场笔记的独有 `card:` 才判 `card-mismatch`。
- LV-E3-86（high）→ 8.5 resync 的提交语句补第四参数 `candidate`（用同一份受限 `documents` 跑 `readJournal` 产出），并写明省略时必抛「学习档案内容或归属校验失败」。
- LV-E3-87（medium）→ 9.2 失败语义第 7 步改为两级：严格失败但容忍成功 → warnings + 留 `recovery`；两者都失败 → `recovery-state-save-failed` + `block()`。与 8.4 第 8 条一致。
- LV-E3-88（medium）→ 验收 32 改为 `readJournal({ ...data, documents: <受限子集>, parts: next })`，并说明缺省才回落全量。
- LV-E3-89（medium）→ 验收 40 拆成互斥两条：档案缺少/不等 → `block()`；档案多出归属在场笔记的 `card:` → `recoverable: false` + `card-mismatch`。
- LV-E3-90（low）→ 13 固定文案补 `card-mismatch` 与 `stale-files`。
- LV-E3-91（low）→ 4.2 注明本协议 `issues`（`{ kind, cardId, reason }`）与 `storage-preview.js:187` 的 `{ code, count, message }` 是两种形状；`report.recovery.cardsMismatch` 复用前者。
- LV-E3-92（low）→ 4.2 JSON 示例 `reason` 行缩进对齐。

第 10 轮 4 条处理（v15）：

- LV-E3-93（blocker）→ 8.4 第 3 条补 `cardPaths` 补种规则：缺失笔记的卡从档案 `card:` 记录按 `noteId → notePath` 归属补进 `cardPaths`（`records()` 增 `extraCardPaths`，或给 `membership` 传显式 cards map）。不补种时「改名 + 复习过」必抛「学习档案内容或归属校验失败」，`recovery` 不可达；实测 `/tmp/e3-v14-archive.mjs` 补种后 `entries` 为五条。补验收 47。
- LV-E3-94（high）→ 8.4 比较方向补第三桶：磁盘已删、不属任何登记笔记或字幕的陈旧 `file:` 记入 `staleFiles`，不参与比较、不 `block()`；否则 `missing: []` + `staleFiles` 非空的 resync 入口自相矛盾。补验收 48。
- LV-E3-95（medium）→ 8.4 新增「比较调用必须用不含 `ids.owned` 的 ids 副本」：`restoreEntries`（`learning-archive.js:419`/`:429`）把档案已有 `card:` 回填进 `owned`，`records()` 在 `:269` 又并回 card 键集合，误带会让 `card-mismatch` 永不可达。补验收 49。
- LV-E3-96（low）→ 8.4 引用的 `learning-archive.js` 行号按实测改写为 `:227`（唯一性）、`:228`（`current`）、`:229`（`notes`）、`:231`（`removed`）、`:232-233`（cards）、`:234-235`（sessions）。

第 11 轮 5 条处理（v16）：

- LV-E3-97（blocker）→ 8.4 第 3 条的 `cardPaths` 补种范围扩到**档案里所有 `card:` 记录**（缺失与在场一视同仁）：改题后旧卡留在档案、`learning.cards` 键从不删除（`core/lib/learning.js:140` 只 `||=`），剥离 `owned` 后只补缺失笔记会让**健康库**预览在 `membership` 抛错。补种只写 `cardPaths`、不 `yield` `card:`，`card-mismatch` 仍可达。验收 47 补在场笔记用例。
- LV-E3-98（high）→ 8.4 第 3 条新增「比较前按字幕不在盘把 `transcriptPath` 在内存态置空」：`learning-archive.js:254-256` 硬要求字幕在场，而置空原本是提交第 3 步才做，导致删一份字幕预览必失败。置空只作用于本次比较副本，不改 `state`、不落盘、计入 warnings。验收 21.2 改为「预览本身必须成功」。
- LV-E3-99（medium）→ 8.4 第三桶扩为「磁盘已不存在的 `file:`」，明确包含「属在场笔记、字幕已删」的字幕记录；8.5 `staleFiles` 定义与「不得走 resync」的表述同步修正；补验收 50。
- LV-E3-100（low）→ 8.4 补一句：`session:`/`ignore:` 档案独有键一律 `block()`，不参与三类分桶（由 `state` 推导，`learning-archive.js:279-288`）。
- LV-E3-101（low）→ 8.4 行号改为 `:227`（`keys.size` 与 `paths.size` 唯一性）、`:228`（`learning.current`）。

## 16. 已定决策

- 采用稳定 `noteId` 作为 `noteKey` 首选；新笔记默认取创建时的 `legacyKey`（被占用才随机），旧笔记首次恢复时固化 `legacyKey`，不做批量迁移。
- 预览只读，提交必须逐条显式确认；不提供一键恢复。
- 学习档案保持 v2：新增可选 `noteId` / `pathHistory` 字段；session 字节不改写，校验按历史白名单；不升版本、不改记录类型。
- `records()` 的受限比较必须同时补 `cardPaths`：缺失笔记的卡按档案 `card:` 的 `noteId → notePath` 归属补种，否则「改名 + 复习过」必失败；这是「改名后仍可恢复」的前提，不是可选优化。
- 比较用的 ids 必须是 `{ ...ids, owned: undefined }`；`ids.owned` 只服务于真正的 `restoreEntries` 复原，不参与一致性判定。
- 陈旧 `file:` 记录（磁盘已删，含「笔记在场、字幕已删」的字幕记录）归 `staleFiles`，不参与比较、不 `block()`，由 `resync` 清理；四类「多出」分别是：属缺失笔记（跳过）、属在场笔记的 `card:`（`card-mismatch`）、磁盘已不存在的 `file:`（`staleFiles`）、`session:`/`ignore:`（`block()`）。
- `cardPaths` 补种必须覆盖档案里所有 `card:` 记录（含在场笔记的退役已评分卡），不是只补缺失笔记；比较用的 ids 必须剥离 `owned`。两条必须同时成立，缺一就会在健康库上抛 `membership`。
- 预览比较前必须把「字幕文件不在盘」的 `transcriptPath` 在内存态置空；否则删一份字幕就无法预览，与 §7 的「字幕缺失合法」冲突。
- 旧格式笔记只预览不提交；提交返回 `recovery-unsupported-note`。
- 独立备份包含 `资料/学习记录/` 清单与全部分卷。
- 字幕只同步归属与匹配文件名，`exclusive: true` 不覆盖；不删除旧字幕，不改写用户正文双链。
- 旧版本读取含 `noteId` 的新档案必须 fail-closed，且与是否改名无关；`legacyKey` 只保证 `state.json` 侧 `noteKey`/`cardId` 稳定；发布说明需提示先升级再读、降级前先备份。
- `pathHistory` 保留「当前路径 + 所有被 session 引用过的路径」，被引用元素永不删除，其余可裁；单条超限走既有 `archive-record-too-large`。`relocate` 不写 `storage-edit.json`，崩溃后进入 `recovery` 模式重新预览接管。
- 外部改名后的常规启动状态是 `recovery` 模式（只读、可预览、可提交恢复），不是 `blocked`；`blocked` 只留给真正的档案损坏。进入条件是「严格读取失败、容忍读取成功」，因此「缺旧路径」「多新路径」「两者同时」都能进；容忍读取仍校验记录结构，只放宽文件在场与深比较。
- `relocate` 必须是 `storageSession` 的独立方法（`run()` 会先以 `mode !== 'writer'` 拒绝），且 `status().mode` 新增 `"recovery"`；`recovery` 模式下豁免 `disabled()` 并补 `storage-recovery` 文案。
- 字幕文件缺失是合法可提交状态：提交时置空 `transcriptPath` 并记 warning，或接管未登记字幕；不得因此让实例永久卡在 `recovery-write-failed`。
- 全部缺失行都是 `deleted` 时允许 `decisions: []`，返回 409 与 `reason: "deleted"`，不是 400。
- 被删除的笔记是不可恢复项：`blocked[].reason = "deleted"` 优先于 `"uncovered"`，存在即整体拒绝、零写入，要求用户先从回收站/备份放回文件。
- `pathHistory` 体积在进事务前预检；`archive-record-too-large` 零写入、不 block、可重入。
- 一次提交必须覆盖全部缺失笔记，不分批。
- `noteId` 在渲染前按计划路径算出，一遍写入，不因重名消解而改变。
- 容忍读取只跳过「`file:` 记录缺失」的笔记；在场笔记仍严格校验，失败直接 `block()`，不把真实损坏伪装成可恢复。
- `relocate` 的 `documents` 只取 `records()` 实际需要的集合（journal `file:` 记录 + 本次 `nextPath` + 其它登记笔记/字幕），不得 blanket 使用 `io.scan()` 结果，避免把无关文件吸收成无法清理的 `file:` 记录。
- 已被吸收成 `file:` 记录、之后又被删除的无关文件，由 8.5 的 `resync`（`decisions: []` + `resync: true`）清理；E3 之前遗留的同类记录同样走 resync，不放宽为删除真实笔记。
- `missing` 为空且无陈旧记录时返回 `recovery-nothing-to-apply`，不复用 `recovery-incomplete-scan`。
- 提交成功后**不得**用全量 `io.scan()` 严格重开：只要库里仍有未登记文件就必然失败。改为「严格 → 容忍」两级，容忍成功则留在 `recovery` 只读并提示，用户移走文件后重启自然恢复。
- 在场笔记的一致性校验只有一套真源：受限 `documents` + `records()` 逐条比较。不得再手写「note 进度对 learning.cards」「card 键集合按 state 重算」这类规则（字段错、且需要读正文）。
- `card-mismatch` 是独立预览状态与独立错误码（409 `recovery-card-mismatch`），不得混进 `recovery-write-failed` 或 `nothing-to-do`。
- 容忍读取必须同时放宽「登记文件缺失」（`learning-archive.js:409`）与「受管目录出现未登记文件」（`:443`），只放宽后者等于没做。
- `records()` 必须支持显式 `noteRows` / `membershipRows` 参数：过滤靠参数，不靠删 `state`；`membership` 永远用完整集合。
- 档案独有键的比较方向固定为「只遍历重算键」，属于缺失笔记的独有键一律跳过；只有归属在场笔记的独有 `card:` 才是 `card-mismatch`。
- `resync` 与 `relocate` 一样必须显式传 `candidate`，任何 `io.commit` 都不得省略第四参数。
