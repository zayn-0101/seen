# 拾影 Seen 演进与重构最终执行方案（双模型共识 · DSH 多智能体交付版）

> **基线版本**：`main` @ `32be22a`（`v0.9.1`，基线测试 `589/589`，169 个 JS 文件语法通过）  
> **当前执行状态（2026-12-16）**：
> - **Track A（W1.1–W4.1 全部 18 个 WP）**：已完成、通过九道硬门槛并合入 `main`（验收记录见 `docs/acceptance.md`）；
> - **Track B · E4（Knowledge Diff 知识对照）& E5（合集分批导入）**：已完成协议评审、实现、验收并合入 `main`（全套 `867/867` 测试通过，196 个 JS 文件语法通过）；
> - **Track B · E3（外部改名恢复）**：协议迭代至 v16（`docs/note-recovery-protocol.md`），于 2026-12-16 暂停评审并暂缓实施（零生产代码变更）；
> - **Track B · E1 / E6 / E2**：尚未启动，维持门控冻结。
> **评审共识**：经独立代码审计 + Codex（`codex/gpt-6.3-astra` · `max`）两轮源码级与纯内存探针复核，所有架构、数据兼容、并发安全与隐私分歧已完全收敛。  
> **文档用途**：面向 DSH（单 Agent 或 `1+4+1` 多智能体团队）的**正式实施合同**。执行前请先将本文件提交到 Git，确保所有独立 worktree 读取同一冻结版本。

---

## 0. 全局工程红线与强制纪律（DSH 执行前必读）

### 0.1 强制前置阅读（缺一不可）
开始任何工作包前，所有角色必须先阅读：
1. `CLAUDE.md`（项目全局规则）
2. `docs/contracts.md`（模块接口契约）
3. `docs/obsidian-storage-plan.md`（存储改造、恢复与性能契约，`CLAUDE.md:11` 强制指定）
4. 本方案第 0 节、第 2 节（共享契约 F01–F05 + 附表 S1–S2）及自己负责的 WP。

### 0.2 不可违背的工程红线
1. **零运行时 npm 依赖**：`core/`、`server/`、`web/` 保持纯 ESM JavaScript，仅使用 Node 20+ 内置模块，不引入构建工具或第三方依赖。
2. **全量测试与环境隔离**：严禁触碰真实用户 Obsidian vault、`~/.seen/` 或触发真实外部下载/模型/通知。每个 Agent 的验证进程必须独立隔离以下全部维度：
   - `HOME`、`TMPDIR`（覆盖 `youtube.js`、`douyin.js`、`transcript.js`、`whisper.js`、`ytdlp.js` 默认路径）
   - `SEEN_VAULT`、`SEEN_NOTE_ROOT`、`SEEN_STATE_DIR`（注意 `note-versions.js:91-92` 备份目录位于 `stateDir` 上一级，各 Agent 不可共用同一父目录）
   - 服务端口 `SEEN_PORT`、Swift 构建输出 `SEEN_BUILD_DIR` / `SEEN_DIST_DIR`
   - 设置 `SEEN_DISABLE_NOTIFY=1`、`SEEN_DISABLE_MNEMON=1`、`SEEN_DISABLE_UPDATE_CHECK=1`，并使用模拟模型与媒体替身。
3. **Vault 唯一异步通道**：所有 vault 读写必须经过 `core/lib/obsidian.js` 的异步导出，严禁新增同步 `node:fs` 操作 vault。
4. **手写区与隐私红线**：`<!-- MANUAL:START -->` … `<!-- MANUAL:END -->` 逐字节保护；**个人手写补充、学习记录与含个人想法的回顾严禁发送给任何模型**（`CLAUDE.md:9,15`、`docs/obsidian-storage-plan.md:107`）。日志严禁记录 Cookie、API Key、完整弹幕/评论全文。
5. **兼容与回滚纪律**：严禁自动迁移存量笔记或学习档案；严禁在未完成旧读取器兼容验证前变更持久化格式。回滚必须区分「纯代码回退」与「数据格式不可逆变更」。
6. **统一验证门禁**：每完成 1 个 WP 必须跑 `npm run check && npm test`（涉及 `menubar/` 加跑 `(cd menubar && ./build.sh)`，不自动 `--install`），且不得删除、跳过或弱化任何既有测试。

### 0.3 明确禁止的反模式清单（双模型一致否决，DSH 严禁采用）
1. 禁止使用 `opId + '#part-' + i` 等非 64 位十六进制字符串作为档案事件 `id`。
2. 禁止把普通档案字符串校验放宽到“仅拒绝 `\0`”（必须按字段语义分级校验，防绝对路径/个人数据漏入档案）。
3. 禁止提供笼统的“孤儿历史一键删除”。
4. 禁止在磁盘与内存比对时无条件剥离 `lastTitle`、`lastRunAt`（仅分离纯运行态 `lastForeground`）。
5. 禁止在启动恢复尚未完成前解除外部写入保护。
6. 禁止用 `open(target, 'wx')` 替代原子文件发布。
7. 禁止把 `dirtyPaths` 当作外部文件变化的唯一依据（必须保留同步冲突与外部篡改拦截）。
8. 禁止把校对模型修改后的数字当作接地原始证据（防模型自证）。
9. 禁止在长视频分块总结失败时用采样句冒充完整稿（违反 `CLAUDE.md:13`、`docs/contracts.md:391`）。
10. 禁止在公共 `buildHistoryFromState()` 中全局过滤 `failed` 笔记（会导致材料补全与去重失效）。
11. 禁止在每次渲染时重新随机生成卡片 ID，或用 `noteKey + ':cid:' + cid` 破坏 `/^[a-f0-9]{64}$/` 校验。
12. 禁止让实质性改题/改答案默认继承旧成绩（遵守 `docs/obsidian-storage-plan.md:95-101`、`storage.test.js:560`）。
13. 禁止在当前视频主总结前把旧笔记注入提示词（防错误观点回流污染原始总结）。
14. 禁止本轮加入“允许手写内容发给模型”的开关（`includeManualInAsk` 已彻底移除）。
15. 禁止用“单文件 ≤ 800 行”作为硬性重构验收指标。

---

## 1. 架构交付分层（Track A 主线 vs Track B 门控扩展包）

### 1.1 Track A · v1.0 核心可靠性与学习闭环（本轮正式执行范围）
严格收敛在 **5 条核心主线 + 2 项低风险受限增强**，共 **4 个 Wave、18 个单拥有者 WP**：
1. 采集正确性与多媒体处理可靠性
2. 学习档案 v2 完整性、幂等与故障恢复
3. 处理管线准备/提交解耦、任务取消与交互响应
4. 总结可信度、三层接地证据与长视频完整性
5. 本地检索、复习证据与纯本地个人学习闭环
6. *受限增强①*：菜单栏主动点击触发「剪贴板快捕」（仅点击后读取剪贴板，走异步受理）
7. *受限增强②*：O05 本机阶段耗时与实际调用/Token 统计（无 usage 标未知、写入失败不影响主流程）

### 1.2 Track B · v1.1+ 门控扩展包（仅设计蓝图，本轮禁止提前实施）
收容 6 项高价值但需独立协议评审的演进能力（建议后续探索序：**E4 → E5 → E3 → E1 → E6 → E2**）：
- **E1**：FSRS-5 排期算法升级
- **E2**：本地关键帧抽取 → 多模态视觉辅助
- **E3**：Obsidian 外部重命名/移动安全恢复
- **E4**：后置独立双源 Knowledge Diff 对照
- **E5**：B 站多 P / YouTube 合集分页批量导入
- **E6**：本地音视频与播客单集接入

> **Track B 统一禁止声明**：Track B 各包仅为后续设计蓝图。未经独立协议评审、前置验收及用户明确授权，不得进入 Track A，不得提前修改持久化格式、增加运行时依赖或为未来 FSRS/多模态预埋不可逆字段。

---

## 2. 共享契约与附表（Tech Lead 先冻结，再放行并行）

**冻结时间表**：
- **F04、F05 的向后兼容部分**必须在 Wave 1 的 `W1.3` / `W1.4` 启动前冻结；
- **F01–F05 全部与附表 S1–S2** 最迟在 Wave 2 启动前冻结，作为 `docs/contracts.md` 同步更新依据。

### F01 · 准备与提交契约（三段式管线）
将重型采集/转写/模型计算与持久化提交彻底解耦：
```text
收录请求 ──► [慢任务准备队列（可并发/可取消，不持存储锁）] ──► 候选产物 + base 指纹
                                                                      │
评分 / 反思 / 局部编辑 ──────────────────────────────────────────────┼──► [统一串行提交器（短锁）]
                                                                      │       ├─ 重读当前原文/身份/手写/评分/类型锁
                                                                      │       ├─ 校验冲突与修订号
                                                                      │       ├─ 写原文 + 档案 + 清单最后确认
                                                                      │       ▼
                                                              [提交后副作用]：SSE saved 通知 / 派生页 / mnemon / 打开 Obsidian
```
- **准备产物结构**：`{ jobId, identity, intent, base: { libraryId, generation, noteId, notePath, sourceHash, transcriptHash, preferenceRevision }, candidate: { summary, concepts, reviewCards, transcript, grounding } }`（禁止在准备阶段生成直接覆盖磁盘的最终 Markdown）。
- **提交冲突原则**：准备期间发生无关卡片评分允许保留最新评分后继续提交；若目标正文、手写区、视频身份或写入权代次发生冲突，停止覆盖并返回明确冲突状态。
- **四态提交结果**：`{ outcome: 'committed' | 'partial' | 'unchanged' | 'recovery-required', operationId, notePath, persisted, warnings }`。
  - **仅 `committed`** 允许发出最终 `saved` 通知、调用 `mnemon` 或打开 Obsidian（彻底消除当前“档案提交失败但用户已收到保存成功”的漏洞）。
  - `writer` 模式下以**档案清单确认**为最终成功依据；清单已确认但本机缓存写入失败时，走缓存恢复，禁止重跑原操作。

### F02 · 学习档案 v2 分片、幂等与超限契约
- **保留 v2 格式不升版本**：大变更（>256 KiB）拆分为连续 v2 事件，严禁新增 `partIndex`/`partCount` 等未定义字段。
  - 事件 ID：`partId = i === 0 ? op.id : digest(op.id + ':part:' + i)`（全为合法 64 位十六进制）。
  - 命名空间隔离：拒绝新外部请求占用内部派生保留模式，构造前校验全批 ID 无冲突。
  - 按完整 `put`/`remove` 条目切分，每片连续推进 `seq`/`prev`/`head`，保持相同 `action`/`request`/`at`/`day`/`zone`；首片必须保留幂等重放所需的关键条目（如 `grade` 的目标卡片进度，满足 `storage-session.js:169-173`）。
  - 所有分片在内存中完整构造并通过校验后，仅调用一次 `io.commit()`；`history` 记录每片 `head`，`operations` 记录每片 `id`。
- **多卷提交安全与崩溃恢复契约（修正假设）**：
  - **清单切换前全卷复核**：写完所有数据卷并逐卷读回后，在写入新清单前必须重新核验本次涉及的全部卷、旧清单与设备身份；清单切换后再复核提交结果，异常则保留 `storage-pending.json` 进入保护态。
  - **清单确认前崩溃语义**：由于 `learning-journal.js:57,65` 执行文件数与完整卷哈希校验，清单确认前崩溃后直接调用 `readJournal()` 会校验失败；正确恢复路径为「存在合法 `storage-pending.json` 时优先续写完成 → 成功后读完整新进度；缺少 pending 或遇外部篡改则进入只读核对，严禁忽略多余卷或截断尾部」。
- **按操作类型的请求摘要兼容**：
  - 保留旧 6 元素数组摘要作为历史操作兼容匹配规则（绝不直接往旧数组追加 `undefined` 破坏旧重试）；
  - 新操作按类型计算规范化摘要：`grade(notePath, cardId, revision, rating)`、`feedback(notePath, action)`、`alias(from, to)`、`subject-merge(from, to, undo, previewHash)`、`reflection(notePath, beforeHash, digest)`、`card-edit(noteId, cardId, revision, digest)`、`capture(videoIdentity, targetNotePath, intent)`；相同 `operationId` 不同摘要明确拒绝。
- **单条记录超过 256 KiB 错误契约**（同时覆盖 `baseline` 与 `append`）：
  ```json
  {
    "ok": false,
    "code": "archive-record-too-large",
    "recordType": "library",
    "phase": "append",
    "limitBytes": 262144,
    "requiredBytes": 284391,
    "retryable": false,
    "message": "单条学习记录超过档案容量限制，本次变更未提交。"
  }
  ```
  - `requiredBytes` 按 UTF-8 实际编码 + 最小卷封装计算；HTTP 返回 `409`。
  - 能预检的必须在写入原文前拒绝并保持可写；若原文已写则保留恢复意图并返回 `recovery-required`。

### F03 · 任务取消、异步受理与终态契约
- **统一任务状态机**：`queued → preparing → ready-to-commit → committing → committed | cancelled | failed | recovery-required`。
- **各时机取消行为**：
  - `queued`：从队列移除并立即完结调用方 Promise；
  - `preparing`：通过 `AbortSignal` 穿透平台请求、`yt-dlp`/`ffmpeg`/`whisper-cli` 子进程（`SIGTERM` + 临时目录清理）、`proofread`/`summarize`/`callLlm`（取消后禁止触发重试或备用模型）；
  - `ready-to-commit`：丢弃未提交候选；
  - `committing`：拒绝中途打断或等待本次短提交完成；`committed`：返回已完成；批量任务取消后停止后续项、保留已完成项。
- **异步受理与终态事件**：
  - 保留现有 `POST /api/scan` 同步等待语义以兼容调用方；新增异步受理模式/端点返回 `202 + { ok: true, accepted: true, taskId, state: 'queued' }`，通过 SSE 推送结构化状态与终态；
  - 依赖安装/下载统一使用结构化 SSE 事件 `{ type: 'install', data: { jobId, kind, model, state: 'running'|'succeeded'|'failed'|'cancelled', percent, message } }`，不再靠匹配中文文案判断状态。

### F04 · LLM 传输、健康分离、错误与统计契约
- **显式配置来源**：由 `resolveLlmConfig()` 统一完成来源决策与默认值解析；LLM 客户端严格使用解析后的显式配置，未配置时严禁悄悄回退探测 Magpie（同时保留 `CLAUDE.md:108` 的启动探测行为）。`llm.json` 路径遵循 `SEEN_STATE_DIR` 隔离。
- **参数与校验**：通过供应商能力表 + 模型名识别（覆盖带前缀如 `openai/gpt-5`、`o1`/`o3`/`o4`）统一构造 `testLlmConfig()` 与正式请求的 token 上限参数（`max_completion_tokens` vs `max_tokens`）；`testLlmConfig()` 校验响应 JSON 结构合法且包含有效完成字段（拒绝 HTTP 200 HTML/`{}`/`{"error":...}`）；`streamDeltas()` 与非流式分支捕获并抛出 `data.error`；`AbortSignal.reason` 原样透传，流读取设 60 秒空闲超时并在 `finally` 取消 `reader`。
- **健康状态四维拆分**（保留 `ok/detail` 向后兼容）：`{ configured, reachable, modelUsable, modelsEndpointAvailable, checkedAt, detail }`。真实 chat 测试通过即 `modelUsable: true`，不受 `/models` 返回 404/403 误伤。
- **O05 统计回调预留**：区分「一次业务调用」与「实际底层请求次数（含空答重试与备用模型）」，记录 `{ stage, provider, model, startedAt, elapsedMs, attempts, inputTokens, outputTokens, usageAvailable, outcome }`；无 `usage` 标 `usageAvailable: false` 绝不伪造，绝不为了拿 usage 重放收费请求，落盘失败仅丢统计不影响主流程。

### F05 · 卡片身份、内容版本与解析兼容契约
- **四概念分离**：`noteId`（独立笔记身份）、`cardId`（独立卡片身份，对外保持 64 位十六进制兼容映射）、`contentRevision`（题目/答案内容版本）、`revision`（评分并发控制令牌，不兼任题目版本）。
- **旧卡与改题规则**（严格遵守 `docs/obsidian-storage-plan.md:95-101` 与 `storage.test.js:560`）：
  - 调整顺序或排版空白 → 保留旧成绩；
  - 实质改题/改答案 → 默认视为新题独立排期，保留旧卡历史退出活动牌组（仅用户明确选择承接时关联）；
  - **解析器升级兼容**：修复 `std::vector`（`indexOf('::')`）与多行 `?` 卡片解析时，必须保留旧解析器对照读取；当同一原文仅因解析器修复产生唯一确定映射时建立旧键关联，不自动改写原件，不让存量成绩失配。

### 附表 S1 · 数据来源与允许流向矩阵

| 数据来源 | 进总结模型 | 进接地核验 | 进本地通用搜索 | 进问答模型材料 | 进学习档案 | 进运行日志 |
|---|---|---|---|---|---|---|
| 原始字幕 / 转写原文 | 仅兜底/无校对时 | **是（数字/原话唯一依据）** | 是 | 核对归属后是 | 否（仅文件哈希） | 禁全文 |
| 校对后字幕副本 | 是 | 仅专名/术语（带 span） | 否 | 否 | 否 | 仅统计数 |
| 弹幕 / 评论 | 限额进入 | 仅定性讨论，禁当事实数字 | 是（正文附录） | 受限 | 否 | 禁全文 |
| 笔记自动区（`AUTO` / `managedText`） | 仅对照/重整 | 是 | 是 | 核对身份后是 | 否（仅结构字段） | 禁正文 |
| **用户手写区（`MANUAL` / 我的补充）** | **严禁** | **严禁** | 仅纯本地浏览 | **严禁** | **严禁** | **严禁** |
| **含个人想法的回顾报告** | **严禁** | **严禁** | 仅纯本地浏览 | **严禁** | 否（仅文件哈希） | **严禁** |
| 旧卡与历史 session | 否 | 否 | 否 | 否 | 是（白名单字段） | 仅计数 |

### 附表 S2 · 统一状态、错误码与事件契约
- **全链路状态枚举**：`accepted`、`running`、`committing`、`committed`、`unchanged`、`cancelled`、`failed`、`partial`（已有可观察部分副作用）、`recovery-required`（恢复完成前限制后续写入，客户端严禁当普通失败自动重试）。
- **SSE 广播签名**：统一保持 `server/index.js:202-205` 单对象形态 `broadcast({ type, data, at })`；新增 `llm`、`install`、`task` 事件需同时实现服务端广播与 Web/Swift 消费。

---

## 3. DSH 多智能体组队与并行编排规范（`1 + 4 + 1` · 4 Wave）

### 3.1 六角色分工与独占文件所有权（严格单一写入者）

| 角色 | 核心职责 | 独占可写文件域（严禁跨界） |
|---|---|---|
| **T · Tech Lead（主编排/合流官）** | 冻结 F01–F05 与 S1–S2、管理 worktree、业务编排与集成合流、冻结 `videoIdentity`、维护共享契约与文档 | `core/lib/index.js`、`core/lib/config.js`、`core/lib/source.js`、`core/lib/process-queue.js`、`docs/contracts.md`、`docs/architecture.md`、`docs/acceptance.md`、`docs/evolution-execution-plan.md`、`core/test/controller.test.js` |
| **Lane A · 采集与多媒体** | 平台抓取、字幕解析、转写、下载、前台探测与取消信号穿透 | `core/lib/bilibili.js`、`core/lib/douyin.js`、`core/lib/youtube.js`、`core/lib/transcript.js`、`core/lib/whisper.js`、`core/lib/ytdlp.js`、`core/lib/download.js`、`core/lib/foreground*.js` 及对应平台测试 |
| **Lane B · AI、接地与检索** | 清洗、分段、校对、接地、总结、检索、问答、图谱、标签与渲染 | `core/lib/analyze.js`、`core/lib/proofread.js`、`core/lib/grounding.js`、`core/lib/ask.js`、`core/lib/retrieval.js`、`core/lib/vault-search.js`、`core/lib/search-index.js`、`core/lib/concept.js`、`core/lib/topic-pages.js`、`core/lib/note-content.js`、`core/lib/classify-type.js`、`core/lib/tags.js`、`core/lib/text.js`、`core/lib/render.js` 及对应测试；维护脚本 `scripts/retag-notes.mjs`、`scripts/self-check.mjs` |
| **Lane C · 存储、解析与学习** | 纯解析基线、档案 v2、事务恢复、Vault 安全、卡片/版本/编辑、重建与学习引擎 | `core/lib/note-meta.js`、`core/lib/note-sections.js`、`core/lib/card-parser.js`、`core/lib/timestamps.js`、`core/lib/state.js`、`core/lib/storage-*.js`、`core/lib/learning*.js`、`core/lib/study.js`、`core/lib/note-versions.js`、`core/lib/note-edits.js`、`core/lib/note-check.js`、`core/lib/obsidian.js`、`core/lib/vault-access.js`、`core/lib/vault-path.js`、`core/lib/paths.js`、`core/lib/rebuild.js` 及对应测试；维护脚本 `scripts/migrate-note-format-v5.mjs`、`scripts/refill-review-cards.mjs`、`scripts/storage-preview.mjs`、`scripts/check-learning.mjs` |
| **Lane D · 服务、Web 与 Swift** | HTTP/SSE 路由、LLM 客户端、Web 面板与 macOS 菜单栏 | `server/index.js`、`server/llm.js`、`server/notification.js`、`web/*`、`menubar/Sources/*`、`core/test/server-integration.test.js`、`core/test/llm-client.test.js` |
| **Lane V · 只读独立验收官** | 独立核查 diff、契约、红线、隔离故障注入产物，出具 `PASS / REJECT / PARTIAL` 签收 | **严格只读**，不拥有生产代码，不替开发者改代码 |

> **关键职责切分说明**：`core/lib/index.js` 归 Tech Lead，`server/index.js` 归 Lane D（HTTP/SSE 契约由 Tech Lead 审核），避免 Tech Lead 同时卡死两个入口成为全队瓶颈；`render.js` 归 Lane B 但 `seen-meta`/卡片磁盘格式/`AUTO`/`MANUAL` 必须调用 Lane C 的纯解析序列化模块并共用往返黄金测试样本。

### 3.2 六大跨 Lane 隐蔽冲突防撞规则
1. `render.js`（B） ↔ `note-check.js`（C）：共享 `note-meta.js` / `note-sections.js` / `card-parser.js` 纯函数模块与黄金往返样本，禁止各自手写正则。
2. `analyze.js`（B） ↔ `server/llm.js`（D）：严格按 F04 先行对齐取消、流式错误、重试与 O05 统计回调，禁止两侧重试相乘。
3. `study.js`（C） ↔ `retrieval.js`（B）：错题取证只能通过限定材料白名单的公开接口调用，严禁绕过归属核验。
4. `storage-session.js`（C） ↔ `index.js`（T）：C 管事务提交与恢复，T 管业务编排与提交后通知/副作用。
5. `server/index.js`（D） ↔ 控制器（T）：D 只做路由、校验与 SSE 转发，不绕过控制器直接调 `writeWeeklyReview` 等底层写盘。
6. 共享文档与集成测试：各 Lane 只提交模块测试与变更说明，由 Tech Lead 统一合入 `docs/contracts.md`、`controller.test.js`。

### 3.3 四波次（Wave）并行排程与合流门

```mermaid
flowchart TD
    PRE["Step 0 · Tech Lead：提交本方案进 Git + 冻结 F04/F05 兼容契约 + 创建独立 worktree"] --> W1
    W1["Wave 1 · 缺陷止血与纯解析基线（5 路并行）<br/>W1.1(A) | W1.2(B) | W1.3(C) | W1.4(D) | W1.5(T)"] --> G1["Wave 1 放行门（Lane V 签收）<br/>旧格式全可读 · 卡ID/排期/档案格式零变化"]
    G1 --> F2["Tech Lead 冻结全部 F01–F05 + S1–S2"]
    F2 --> W2G1["Wave 2 · 合流门 1：W2.1(C) + W2.2(C) + W2.3(C) 档案/事务/Vault<br/>（同期并行准备：W2.4(A) + W2.5(B)）"]
    W2G1 --> W2G2["Wave 2 · 合流门 2：W2.6(T) 三段式准备/提交编排与取消接入"]
    W2G2 --> W2G3["Wave 2 · 合流门 3：W2.7(D) 异步受理/取消/终态 API 与 UI + Lane V 签收"]
    W2G3 --> W3["Wave 3 · 检索与学习闭环（并行）<br/>W3.1(B) | W3.2(C) | W3.3(D) + W3.4(D) + W3.5(D)"]
    W3 --> G3["Wave 3 放行门（Lane V 签收）"]
    G3 --> W4["Wave 4 · W4.1(T) 端到端故障注入/A→B→C恢复/性能/隐私/构建/文档终审 + Lane V 签收"]
```

### 3.4 每个 WP 的标准交付物（提交给 Tech Lead 合流前必填）
```text
1. 实际修改文件清单（核对未越界）
2. 新增或变更的接口签名与错误码
3. 下游调用方需适配清单
4. 旧数据/旧格式向后兼容验证结论
5. 执行的隔离测试命令、新增用例数与原始结果
6. 暂未覆盖的风险或残留待决项
7. 需 Tech Lead 合入的总线接线点
```

---

## 4. Track A 详细工作包规格（18 个单拥有者 WP）

> **模型分层建议**：Tech Lead（T）与验收官（Lane V）使用强推理模型；Lane A/B/C/D 按下方精确规格执行，兼顾速度与成本。

---

### Wave 1：现有缺陷止血与纯解析基线（5 个 WP）

**Wave 1 统一放行条件**：所有旧格式笔记与档案均可读；未改变既有卡片 ID、学习排期算法或档案格式；无自动迁移；未放宽隐私边界；全量测试 + Swift 构建全绿；Lane V 签收 `PASS`。

#### W1.1 · 平台抓取、字幕解析、转写与下载可靠性
- **拥有者**：Lane A ｜ **前置**：无
- **可写文件**：`core/lib/bilibili.js`、`core/lib/douyin.js`、`core/lib/youtube.js`、`core/lib/transcript.js`、`core/lib/whisper.js`、`core/lib/ytdlp.js`、`core/lib/foreground-darwin.js`、新建共用纯模块 `core/lib/subtitle-parse.js`（或放入 `transcript.js` 导出，避免双份 VTT 实现）
- **核心改动**：
  1. `bilibili.js:984-986`：移除未定义 `logger.log(...)`，改为将 `gateCategoryMissing: true` 附到返回元数据中，**完整保留**已解析的 `bvid`/`desc`/`tags`/`bangumi`。
  2. `bilibili.js:422-454`：`getBuvid3()` 失败改为 5 分钟短 TTL 缓存（含并发去重），不再进程级永久缓存空串。
  3. `douyin.js:183-184` & `222-243`：按抖音毫秒字段单位直接 `Math.round(durationMs / 1000)` 转换（不靠 1000 魔数猜单位），为缓存记录增加版本标识，命中旧错误时长缓存时按需修正/重取元数据。
  4. `youtube.js:36,115-144`：`pickTrack` 保持人工字幕优先（`docs/contracts.md:924`）；自动字幕优先匹配 `<meta.language>-orig` → 任意 `-orig` → `<meta.language>` → 语言兜底列表，删除会误选 `ab`/`af` 的错误取反正则。
  5. 共用 VTT/SRT 解析器：`youtube.js:204-219` 与 `transcript.js:218-249` 增加 `--convert-subs srt` 并在 `ffmpeg` 缺失或直接产出 `.vtt` 时由共用解析器处理（覆盖 `WEBVTT` 头、`NOTE/STYLE/REGION`、cue ID、位置参数、多行、滚动去重、内嵌时间戳、`mm:ss.mmm`/`hh:mm:ss.mmm`）。
  6. `youtube.js:465-480`：音频下载或 Whisper 瞬时失败降级为 `metadata-only` 时**禁止写入 30 天缓存**；对已存在的旧空字幕缓存提供重拉刷新判断。
  7. `transcript.js`：`fetchSubtitleText`（L196）加 `AbortSignal.timeout(30000)`；`downloadViaYtDlp`（L253）仅对 `ai-` 前缀标 `ai-subtitle`；音频转码输出改为 `audio-16k.wav`（`transcript.js:299-303` 补 `-vn`，`youtube.js` 已有 `-vn` 保持）；Whisper 语言与 YouTube `guessLanguage` 统一，不再硬编码 `'zh'`。
  8. `whisper.js:214-253,286-305`：`downloadTo()` 处理 `out.write` 背压与 `out.on('error')`；**先在独立临时文件完成长度、SHA256 与可执行性校验，再 `renameSync` 原子替换目标**，失败保留原可用二进制。
  9. `foreground-darwin.js:439-449`：新鲜 `snapshot.ok === true` 时区分「明确非浏览器（`app === ''`，直接返回 `ax-snapshot` 不起 `lsappinfo`）」与「浏览器但窗口读空（`app !== '' && !title && !url`，继续走安全回退）」。
  10. `ytdlp.js:58`：支持 `config.ytDlpBin || config.ytdlpBin`（保留 `docs/contracts.md:931` 已公开的 `ytdlpBin` 兼容）。
- **非目标**：不改 `videoIdentity`（禁止碰 `source.js`）；不改进程内单次自动安装策略（保留 `contracts.md:932`）。
- **必补测试**：
  - `bilibili` 缺分区时断言 `bvid`/`desc`/`tags` 全部保留（非仅“不抛错”）；
  - `douyin` `duration: 60000` → `60`，旧脏缓存处理测试；
  - `youtube` 覆盖 `language=en` + `en`/`en-orig`/`zh-Hans`、无 `language` + `en-orig`/`zh-Hans`、`.vtt` 解析、Whisper 失败不落脏缓存；
  - `ytdlp` 用 `process.execPath` 测 `ytDlpBin` 与 `ytdlpBin`；
  - `whisper` 下载校验失败不覆盖已有目标文件；
  - `foreground-darwin` 区分非浏览器空快照 vs 浏览器空窗口快照。

#### W1.2 · 文本清洗、时间码、长视频采样、概念与标签基线
- **拥有者**：Lane B ｜ **前置**：与 W1.3 对齐 `timestamps.js` 纯时间码解析接口
- **可写文件**：`core/lib/analyze.js`、`core/lib/text.js`、`core/lib/tags.js`、`core/lib/concept.js`、`core/lib/topic-pages.js`、`core/lib/render.js`（仅总览与 Mermaid 安全部分）
- **核心改动**：
  1. `analyze.js` 文本清洗分源处理：不再用全局 `/<[^>]*>/g` 剥离尖括号（避免吞掉 `x < 5 ... y > 3` 或 `vector<int>`）；仅对已知平台 HTML 字幕剥离明确展示标签，普通技术文本与模型输出保留尖括号；提取结构化字幕表示 `{ text, segments: [{ startMs, endMs, text }], source, language }`（保持既有 `transcript`/`timedTranscript` 派生兼容），并确保 `cleanTimedText()` 覆盖 `truncateText()`（L531–541）、`buildMaterialBlock()`（L1010–1021）、`digestStep()`（L922）、`buildDigestFallback()`（L1149）与 `summarize()`（L1215），不再拍平 `[mm:ss]` 换行。
  2. `analyze.js:1353-1365` 长视频逻辑章节采样：改为按全时长等距目标点在各区间挑选最近真实字幕行（确保首段与尾段均有候选），解决长视频后段无候选问题；复用 W1.3 统一时间码解析函数支持 `105:30` 与 `1:45:30`。
  3. `text.js:38-59` `spaceCjkMarkdown()`：替换为轻量逐行状态机扫描器（处理 3+ 反引号/`~~~` 围栏、多反引号行内代码、`[[path|alias]]`、`[[path\|alias]]`、`![[embed]]`、`[label](url)` 含嵌套括号、裸 URL、行首缩进与双空格硬换行），严禁向任何双链路径或代码块插空格。
  4. 概念技术词三层表示（`analyze.js:758-768`、`concept.js:10-15`、`tags.js:41-45`）：区分 `displayName`（中文 ≤8 字，纯英文/技术词 ≤24 字符，保留 `TypeScript`/`Transformer`/`C++`/`C#`/`Node.js`）、`lookupKey`（保留有意义技术符号，防 `C#` 与 `C` 撞键）、`tagName`（满足 Obsidian 标签规则）。
  5. `topic-pages.js:118-125`：先按 `conceptKey` 归一并过滤真实存在的概念页，再取前 10。
  6. `render.js:331-357,1286-1309`：`normalizeVideos()` 保留 `subject` 字段；`overviewAutoBody` 用 `mermaidSafe()` 转义 `noteRoot`；支持展示学科视频数（配合 Lane C `rebuild.js`）。
- **非目标**：不放宽 `note-check.js` 的 3–5 段自检目标；不提前开放 `arguments`/`mechanisms` v5 渲染（留待 W2.5 补齐模板核验后评估）；不删公共 `history` 中的 `failed` 笔记。
- **必补测试**：`vector<int>` 与 `x < 5 ... y > 3` 零丢失；`spaceCjkMarkdown` 覆盖 `[[视频笔记/笔记/Python入门|Python入门]]`、4 反引号代码块、表格 `\|` 双链；`C++`/`C#`/`TypeScript` 独立保真；150 分钟等距时间点采样覆盖首中尾。

#### W1.3 · 纯解析基线、元数据统一、双链自检与档案安全分类
- **拥有者**：Lane C ｜ **前置**：Tech Lead 冻结 F05 兼容部分
- **可写文件**：新建 `core/lib/note-meta.js`、`core/lib/note-sections.js`、`core/lib/card-parser.js`、`core/lib/timestamps.js`；修改 `core/lib/note-check.js`、`core/lib/note-versions.js`、`core/lib/note-edits.js`、`core/lib/obsidian.js`、`core/lib/learning-archive.js`、`core/lib/storage-preview.js`、`core/lib/storage-session.js`、`core/lib/rebuild.js`、`scripts/migrate-note-format-v5.mjs`
- **依赖方向硬约束**：4 个新纯解析模块不得读取磁盘、不得调用模型、不得依赖 `obsidian.js`/`render.js`/`index.js`（零循环依赖）。
- **核心改动**：
  1. `note-meta.js`：统一 `parseSeenMeta()` 与 `serializeSeenMeta()`（序列化时必须执行 `.replaceAll('-->', '--\\u003e')` 输出字面转义序列，兼容 `\r?\n`），全仓 8 处入口（`note-check.js:130`、`note-edits.js:8-13`、`obsidian.js:60,602-609`、`render.js:782,853,872`（由 B 对接调用）、`index.js:297`（由 T 对接）、`scripts/migrate-note-format-v5.mjs:417`）全部收口。
  2. `obsidian.js:602-625`：把 `JSON.parse` 与文件写入从同一个 `try` 拆开，已识别 v5 格式发生写盘 I/O 失败时直接传播错误，严禁降级写回旧 frontmatter。
  3. `timestamps.js`：统一两段式（允许分钟 >59，如 `105:30`）与三段式（`hh:mm:ss`，分秒限 0–59）解析，拒绝非法时间。
  4. `card-parser.js`（按 F05 兼容）：修复 `indexOf('::')`（保留 `std::vector`）与多行 `?` 答案解析（先保留空行边界再分段，不再在解析前 `.filter(Boolean)`）；**同时提供旧解析器对照读取与唯一匹配映射**，保证旧卡成绩在 Wave 1 零变化、零失配。
  5. `note-check.js:451`：`checkIndexLinks` 支持表格转义 `\|`，使 `视频索引.md` 链接真正受检；补断言验证 `exists` 被调用次数与无别名路径。
  6. `learning-archive.js:66-86`：按字段语义分级校验（对象键防原型污染 + 用 `Map`/`Object.create(null)`；库内路径严格校验；平台身份定格式；概念/关键词允许 `prototype`/`constructor`/`/api/v1`/`\frac` 等技术词但限长且禁控制字符；绝不放松个人数据准入），读写两端同步。
  7. 本机 `title:` 忽略键分离：保留在独立本机状态中（不进可移植档案、不影响恢复预演、不因 `storage-session.js:38-40` `adopt` 丢失）；对未知非 `title:` 损坏键继续报错不静默 `continue`。
  8. `storage-preview.js:101-117` 孤儿分项诊断：拆分为「改题有归属 / 删题保留历史 / 原笔记失联 / 归属矛盾 / 无证据」五类**汇总计数**（严守 `GET /api/storage/preview` 隐私汇总契约，不输出卡片原文或绝对路径，不提供一键删除）。
  9. `storage-session.js:100-102`：仅把纯运行态前台采样状态与持久化业务状态分离（保留 `lastTitle`/`lastRunAt`/学习进度/候选/编辑的严格比较）。
  10. `rebuild.js:26-75,142-143`：保留 `buildHistoryFromState()` 全量登记视图，在索引/概念/主题/总览等派生消费者处显式过滤 `failed`；向 `updateOverview` 传带视频数的学科对象。
  11. 保持个人回顾历史不静默覆盖（`obsidian.js:747-756`、`docs/obsidian-storage-plan.md:108`），重保存时返回明确 `exists` 状态提示用户打开原件或另存新版本。
- **必补测试**：`-->` 序列化往返；v5 写盘失败不污染 frontmatter；`视频索引.md` `\|` 失效双链触发 `index-broken` 且 `exists` 调用计数 >0；`prototype`/`\frac` 关键词通过档案读写往返；本机 `title:` 忽略在 `adopt` 后仍生效；`std::vector` 与多行 `?` 卡片新旧解析对照不丢旧成绩；`failed` 笔记不进索引但仍出现在维修视图。

#### W1.4 · LLM 配置隔离与传输修复、SSE 清理、Web 状态一致性与 Swift 并发安全
- **拥有者**：Lane D ｜ **前置**：Tech Lead 冻结 F04 兼容部分
- **可写文件**：`server/llm.js`、`server/index.js`、`web/app.js`、`menubar/Sources/EventStream.swift`、`menubar/Sources/AppDelegate.swift`、`menubar/Sources/ServiceClient.swift`、`menubar/Sources/Notifier.swift`、`menubar/Sources/PanelView.swift`、`core/test/llm-client.test.js`、`core/test/server-integration.test.js`
- **核心改动**：
  1. `server/llm.js`（按 F04）：`CONFIG_PATH` 优先 `SEEN_STATE_DIR`（同步检查 `server-integration.test.js:49,111,271` 隔离兼容性）；统一 `buildTokenLimitParam` 覆盖 `testLlmConfig` 与 `stream`；`testLlmConfig` 与 `health` 校验响应 JSON 结构合法（拒绝 HTML/`{}`/`{"error":...}`）；`streamDeltas` 与非流式分支抛出 `data.error`；透传 `AbortSignal.reason` + 60s 流空闲超时 + `finally` 取消 `reader`；未配置来源由 `resolveLlmConfig()` 显式决策，不在客户端悄悄回退 Magpie。
  2. `server/index.js`：
     - `/api/llm/models` 与 `/api/llm/test` 补 `http:`/`https:` URL 校验；
     - `POST /api/llm` 实现 F04 四维健康状态（保留 `if (llmConfig === saved)` 并发保护），chat 探测成功则 `modelUsable: true`，并按单对象签名 `broadcast({ type: 'llm', data: safeHealth, at: Date.now() })`；
     - `/api/config` 先全量校验全部字段，再原子应用与 `saveUi()`，消除半成功内存漂移；
     - SSE 先注册幂等 `cleanup()` 监听 `res.close`/`res.error`，再 `await snapshot()`，返回时检查连接存活；支持 `GET /api/events?view=menubar` 精简订阅（避免大库首包超 1MB 循环断开）；
     - 依赖安装改为结构化 `install` SSE 事件（含终态 `succeeded`/`failed`/`cancelled`，覆盖 Promise reject 分支）。
  3. `web/app.js`：同步更新 `state.stageLabel` 防止 `updateStageClock` 覆盖扫描与批量确认文案；`#askInput`（L1865）与 `#interval`（L1810）补中文 IME `isComposing` 守卫；`refresh-done` 刷新知识库；消费结构化 `install` 与 `llm` 事件；统一只读与忙碌态控件刷新函数（修复 `app.js:1622-1624` `finally` 误解禁只读按钮）。
  4. `menubar/Sources/`：
     - `EventStream.swift`：私有串行 `DispatchQueue` 保护全部状态 + `connectionGeneration` / `task` 身份核验防止旧回调干扰新连接 + 校验 HTTP `200...299` + 支持 `\r\n\r\n` + 订阅 `?view=menubar` + 1MB 缓冲上限；
     - `AppDelegate.swift` & `ServiceClient.swift`：`axTimer` 移至后台串行队列（最多 1 个在途任务，写快照前复核许可与代次）；独立维护 `captureAllowed`（保留暂停即刻撤权隐私保护，不令 UI 闪烁）；`ServiceClient.swift:73-87` 超时放宽至 4 秒并连续 2 次失败才置离线；消费 `llm` 事件；
     - `Notifier.swift`：应用激活或权限变更时复查 `getNotificationSettings`；
     - `PanelView.swift`：渲染 `model.errorText`，核查离线状态按钮禁用一致性。
- **必补测试与验证**：`llm-client.test.js` 覆盖 `SEEN_STATE_DIR` 隔离、`max_completion_tokens`、HTTP 200 HTML/`{}`/`{"error":...}`、SSE error；`server-integration.test.js` 覆盖协议校验、`/models` 404 但 chat 200 判可用、`/api/config` 半成功回滚、SSE 早断无泄漏、`?view=menubar`；`(cd menubar && ./build.sh)` 编译通过。

#### W1.5 · 配置别名统一、TDZ、前台代次与控制器状态纠错
- **拥有者**：Tech Lead（T）｜ **前置**：W1.1–W1.4 合流或同步协调
- **可写文件**：`core/lib/config.js`、`core/lib/index.js`、`core/test/controller.test.js`
- **核心改动**：
  1. `config.js`：接受并归一化 `ytDlpBin` 与已公开的 `ytdlpBin` 别名（两者同传时明确优先级，不抛未知配置项错误）。
  2. `index.js:616-639`：`postFetchDuplicate` 中所有 `|| title` 改为 `|| rawTitle`（覆测已有笔记、已忽略、待确认 3 分支）。
  3. `index.js:1693-1696`：`observeOnce` 在 `fg?.error || fg?.permission === 'denied'` 时不抹除状态，并将 `permission` 持久化到 `state.lastForeground`。
  4. `index.js:1690-1749`：`await resolveBangumiBvid(...)` 返回后复核 `generation === pollGeneration && started && preferences.mode !== 'manual'`；入队前增加 `shouldSkipFailure(state, key)` 检查（保留执行前检查）。
  5. `index.js:766` 作者过滤：改为内存/本机可失效临时抑制表 `{ videoKey, preferenceHash, reason: 'author-filtered', expiresAt }`（改作者偏好立即失效，不影响手动扫描，不写永久 `markSeen`）。
  6. `index.js:1335-1377,1608-1624`：统一 `fallback` / `incomplete` / `failed` 状态机，`fallback` 不计入 `processed`，`confirmPending` 不出现已删候选却报失败的矛盾。
  7. `index.js:161-166`：`setProtection()` 广播 `status` 事件同步前端只读状态；`index.js:1340` 传给 `rememberTags` 的仅限主题数组（不含学科名）；`index.js:297` 对接 `note-meta.js`；启动自动周报统一改走 `engine.saveWeeklyReview`（不再由 `server/index.js:1052` 绕过存储事务直调 `writeWeeklyReview`）。
- **必补测试**：`controller.test.js` 覆盖 TDZ 三分支、前台 `error`/`permission` 留存、番剧解析停轮询竞态、作者过滤临时抑制及修改偏好后恢复收录、`fallback` 状态机与 `setProtection` 广播。

---

### Wave 2：存储事务、管线解耦与可信总结（7 个 WP，3 道合流门）

**前置条件**：Wave 1 经 Lane V 签收 `PASS`，且 Tech Lead 已冻结全部 **F01–F05 与 S1–S2**。  
**合流门顺序**：`门 1（W2.1+W2.2+W2.3，同期并行 W2.4+W2.5）` → `门 2（W2.6）` → `门 3（W2.7 + Lane V 签收）`。

#### W2.1 · Vault 队列双 Promise 超时与原子写入守卫（门 1）
- **拥有者**：Lane C ｜ **可写文件**：`core/lib/vault-access.js`、`core/lib/vault-path.js`、`core/lib/obsidian.js`、`core/test/vault-access.test.js`
- **核心改动**：
  - 按 A05 分离「底层 I/O Promise（严格决定队列 tail 释放，禁止早放行导致迟到写入覆盖）」与「调用方 Promise（从任务真正开始执行时起算 10 秒超时）」；
  - 区分排队等待超时与底层 I/O 挂死超时；超时后晚到的成功不能解除已触发熔断；`drain()` 等待真实底层任务结束；
  - 保留 `docs/contracts.md:811` 权限保护语义（仅在能可靠证明非目录级 TCC 错误时分类错误码，不裸删保护）；
  - `vault-path.js` 保留 `link()` + `unlink()` 原子独占发布（禁止回退非原子 `wx`），`EXDEV` 检查临时目录是否跨盘，不支持硬链接的文件系统返回明确不可用错误。
- **必补测试**：5 个排队任务不误触 TCC 熔断；单任务底层挂死仍触发熔断且迟到写入不覆盖新写入；`drain()` 阻塞至底层 settle。

#### W2.2 · 学习档案 v2 多卷分片、幂等协议与受控启动恢复（门 1）
- **拥有者**：Lane C ｜ **可写文件**：`core/lib/learning-journal.js`、`core/lib/learning-archive.js`、`core/lib/storage-io.js`、`core/lib/storage-session.js`、`core/test/storage.test.js`
- **核心改动**（严格按 F02）：
  - 实现 v2 分片（`partId` 首片 `op.id`、后续片 `digest(op.id + ':part:' + i)`、保留首片幂等数据、无额外字段、防外部 ID 碰撞）；
  - 实现单条记录 >256 KiB 预检拒绝（覆盖 `baseline` 与 `append`，返回冻结 `archive-record-too-large` JSON + HTTP 409 映射）；
  - 实现多卷提交前全卷/旧清单/设备身份复核 + 清单切换后二次复核（修复 A01-B 窗口）；
  - 实现按操作类型请求摘要并向后兼容旧历史 `operationId` 重试；
  - 实现受控启动恢复顺序：`外部写保护 → 核验设备与档案 → 优先按 pending 恢复事务 → 核验并提交档案 → 受控内部重建派生页（不提前解除外部保护） → 开放写入`；`storage-session.js:79-81` 记录结构化异常日志。
- **必补测试**：2,600+ 条记录多卷提交在 5 个中断点（pending 后/卷1后/卷2后/清单后/设备后）内存故障注入全部恢复成功；第二卷写入期间篡改第一卷被拦截；单条超限返回精确错误码；旧 `operationId` 重试兼容通过。

#### W2.3 · 多文件编辑事务、部分失败恢复与外部变化核验（门 1）
- **拥有者**：Lane C ｜ **可写文件**：`core/lib/note-edits.js`、`core/lib/study.js`、`core/lib/storage-session.js`、`core/test/storage.test.js`
- **核心改动**：
  - `mergeSubjects` 与多文件编辑维护本地批次操作意图 `{ operationId, action, libraryId, generation, baseHead, items: [{ noteId, path, beforeHash, afterHash, versionId, status }], completed, phase }`；
  - 恢复时按 `beforeHash`/`afterHash` 判断进度，遇到第三种内容（用户最新手写）立即停止不盲目回滚；返回结构对齐 `partial/changed/remaining/retryable`（`docs/contracts.md:997`）；
  - 修复 `reflection`（`study.js:305-311`）在写原文与保存状态间异常导致的漂移；
  - 优化原文与档案核验成本时，**必须保留** `storage.test.js:575-589` 对被替换初始卷与同步冲突副本的写前拦截，不以 `dirtyPaths` 替代外部变更检测。
- **必补测试**：第 6 篇学科合并遇正文冲突后重启恢复、不覆盖用户新增手写；同步冲突副本在下一次评分前被拦截。

#### W2.4 · 全平台元数据先行与下载/转写取消穿透（与门 1 并行）
- **拥有者**：Lane A ｜ **可写文件**：`core/lib/douyin.js`、`core/lib/youtube.js`、`core/lib/bilibili.js`、`core/lib/transcript.js`、`core/lib/whisper.js`
- **核心改动**：
  - 拆分 `douyin.js` 与 `youtube.js` 为「轻量元数据抓取」与「字幕/音频转写」两步，配合 T 接入统一 `skip / review（取已有字幕 ≤1500 字，不自动 Whisper，无字幕降 pending）/ allow` 三分支（严格遵守 `docs/contracts.md:332-337`）；
  - 抖音在下载音视频前先校验 Whisper 模型与 CLI 可用性；
  - 所有网络请求与子进程（`yt-dlp`、`ffmpeg`、`whisper-cli`、无头 Chrome）接收 `signal`（`AbortSignal`），中止时 `SIGTERM`（超时升级 `SIGKILL`）并清理临时目录，抛出标准取消错误码。
- **必补测试**：自动模式下抖音/YouTube 判非知识或 `review` 无字幕时断言音频下载与 Whisper 调用次数为 0；取消信号能终止模拟长子进程并清理临时目录。

#### W2.5 · 校对定位、三层接地证据、数值归属与长视频完整性（与门 1 并行）
- **拥有者**：Lane B ｜ **可写文件**：`core/lib/proofread.js`、`core/lib/grounding.js`、`core/lib/analyze.js`、`core/lib/note-content.js`、`core/test/proofread.test.js`、`core/test/grounding.test.js`、`core/test/analyze.test.js`
- **核心改动**：
  1. `proofread.js`：输出带定位信息的修改记录 `{ before, after, kind, confidence, sourceStart, sourceEnd, segmentIds, applied, rejectionReason }`；禁止无定位对重复词全局 `replaceAll`（仅按上下文明确位置逐处修改）；缓存键纳入服务配置身份（无密钥）、实际模型 ID、提示词与规则版本、分块参数；基于坐标映射同步更新 `timedTranscript`。
  2. `grounding.js`（三层证据规则 + 数值归属）：
     - **数字/比例/剂量/单位/日期/组别/方向**：仅认原始字幕 + 确定性等值转换（补零依赖中文数词双向解析 `百分之三十 ↔ 30%`、`两万 ↔ 20000`，修复 `1.5%` 放过 `百分之十五` 的 P1 漏检）；禁止模型校对后的数字自证；修复 `GPT-4o`/`2024-05-01` 负号误判；纳入 `title`/`desc`；**新增确定性数值归属与方向核验**（必须拦截「甲组10%/乙组20% ↔ 甲组20%/乙组10%」与「下降15% ↔ 上升15%」）；
     - **逐字引文**：仅认原始字幕（译文标 `[译]` 严禁冒充逐字引文）；
     - **专名/术语/别名**：认原始字幕、标题、简介及有定位记录的已应用校对 span；优化英文视频中文总结的多语言别名支持；
     - **结构序号豁免**：仅豁免 `1. 标题`、`第3点：`、系统生成编号与可验证列表长度计数（严禁盲目豁免模型自由生成的 `3种治疗方法`/`3期临床试验`）；
     - **摘要局部隔离**：按完整语义句隔离不可信句及明显指代依赖句（禁止按逗号切半句或让模型重改），无剩余有效句时回退固定占位；**无论删 1 句还是全删，始终保留 `dropped.claims.includes('summary')`、旧稿保护（`index.js:1158-1169`）与质量 2 分封顶（`note-content.js:414-419`）**；
     - **扩大核验覆盖**：补齐 `template`（含 `comparisons`/`arguments`/`mechanisms`）、`discussion` 事实数字、概念/术语定义数字与 `study.js:250-259` 单独补卡路径核验。
  3. `analyze.js`：长视频 `digestTranscript` 按时间轴行边界切块、并发度上限 2、每块独立缓存、设总重试预算、支持多级归并；**严格保留 `parts.length !== chunks.length` 完整性失败保护（绝不用采样句冒充完整稿）**；协调 `buildMaterialBlock` 总预算防止弹幕/评论挤压字幕；按 F04 接入 `AbortSignal` 与阶段计时/统计回调预留。
  4. `note-content.js`：拆分诊断视图 `{ materialStatus, summaryStatus, reviewReadiness }` 并保留兼容 `quality` 数值（不把完整材料笔记降为 1 分驱逐出学习池）；时间覆盖率仅作为诊断提示不粗暴一刀切扣分。
- **必补测试**：覆盖 `1.5%` vs `百分之十五`、组别交换、方向相反、校对把 `1.5%` 改 `15%` 必须被拒、`template.mechanisms` 错数被拦、摘要单句隔离后仍保留 `dropped.claims` 与旧稿保护、取消 `AbortSignal` 不触发备用模型重试。

#### W2.6 · 三段式管线编排、提交点纠偏与端到端取消（门 2）
- **拥有者**：Tech Lead（T）｜ **前置**：门 1（W2.1–W2.5）全部通过
- **可写文件**：`core/lib/index.js`、`core/lib/process-queue.js`、`docs/contracts.md`（同步修订 `439-443` 摘要局部隔离等契约）、`core/test/controller.test.js`
- **核心改动**（严格按 F01 + F03）：
  - 实现慢任务准备队列（含元数据先行三分支、不持 `storage.run` 锁）→ 统一串行提交器（短锁内重读原文/手写/评分/类型锁，合入 `study.js` 的局部编辑直达提交器，不再排在 15 分钟 Whisper 后）；
  - 彻底修正提交点（A03）：`emit('saved')`、`mnemon` 写入、`openInObsidian` 全部延后至 `outcome === 'committed'` 确认后执行；区分返回 `committed | partial | unchanged | recovery-required`；
  - 贯通 F03 完整任务生命周期与 `cancel(taskId)`，传递完整业务 `args` 给 `storage.run`（消除 A02 中传 `{}` 的漏洞）；
  - 汇总 F04/O05 阶段计时事件供 W3.5 消费。
- **必补测试**：并发正确性测试（慢准备阻塞中，评分与写反思率先完成并正确落盘，随后慢任务提交保留最新评分与手写区）；故障注入测试（档案提交失败时不发 `saved` 通知、不写 `mnemon`）；取消各阶段状态机验证。

#### W2.7 · HTTP 异步受理、取消接口、任务终态与客户端状态（门 3）
- **拥有者**：Lane D ｜ **前置**：门 2（W2.6）完成
- **可写文件**：`server/index.js`、`web/app.js`、`web/style.css`、`menubar/Sources/PanelView.swift`、`menubar/Sources/ServiceClient.swift`、`core/test/server-integration.test.js`
- **核心改动**：
  - 新增异步任务受理入口（返回 `202 + taskId`，不破坏原 `POST /api/scan` 同步语义）与 `POST /api/queue/cancel`；
  - 服务端按附表 S2 透传完整任务终态与 `partial`/`recovery-required` 状态码，严禁被客户端当普通失败自动重试；
  - Web 新增全局顶栏轻量后台任务进度条与一键「取消任务」按钮；清晰展示 `partial` 与 `recovery-required` 恢复引导。
- **必补测试**：异步提交 202 → SSE 终态 → 取消接口端到端集成测试；`partial`/`recovery-required` 不触发自动重试测试。

---

### Wave 3：本地检索、复习证据闭环与受限增强（5 个 WP）

**前置条件**：Wave 2 经 Lane V 签收 `PASS`。

#### W3.1 · 离线检索基准、混合分词、长字幕检索与时间定位
- **拥有者**：Lane B ｜ **可写文件**：`core/lib/vault-search.js`、`core/lib/retrieval.js`、`core/lib/ask.js`、可选 `core/lib/search-index.js`、`scripts/check-learning.mjs`、`core/test/vault-search.test.js`、`core/test/ask.test.js`
- **核心改动**：
  1. 先建冻结离线检索评测样本集（指标：原篇 `Recall@5 ≥ 95%` 且不低于旧版、MRR 不低于旧版、有明确证据的字幕定位 90% 在 ±15s 内、已移出/无归属/手写区泄漏为 `0`）；
  2. 修复 `vault-search.js:88-102` 带空格混合中英文分词与停用词过滤；解除 >200KB 长字幕整文件跳过（有时间轴按时间轴分块，无时间轴按纯文本分块回退，**不改坏恢复扫描器的完整/截断标志**）；
  3. 严格隔离通用本地搜索与模型材料检索（遵循附表 S1，严禁手写区与含个人想法的回顾进模型）；
  4. 修复 `retrieval.js` `recap`/`compare` 错把提示词当关键词截取的问题，改用实词匹配升级 `locate()` 时间定位；
  5. 以实测基准对照内存/增量 BM25（若未显著优于修复后的基础检索，不强行引入持久化索引；若引入，索引必须包含 `schemaVersion/tokenizerVersion/libraryId/vaultFingerprint/noteRoot/contentHash` 且损坏自动回退）；
  6. `ask.js` 透传完整模型上下文、动态读 `config.noteRoot`、修复重名标题 Map 覆盖问题、增加字幕内容边界防提示词注入（流式与多轮参数命名为 `conversationTurns`，绝不与 `libraryRows`/`history` 冲突）。
- **必补测试**：混合空格中文查询、>250KB 长字幕及无时间轴纯文本字幕检索、手写区与个人回顾零进入模型、冻结样本集基准断言。

#### W3.2 · 卡片身份基础、错题原片证据、临时复测与本地反思并置
- **拥有者**：Lane C ｜ **可写文件**：`core/lib/learning.js`、`core/lib/study.js`、`core/lib/note-versions.js`、`core/lib/concept.js`、`core/test/learning.test.js`
- **核心改动**：
  1. 落实 F05 稳定卡片身份基础与旧键兼容层，确保所有存量旧卡、重复题、改题历史和版本恢复在 legacy/writer 双模式下完全兼容（**本 Wave 不切换默认排期算法，保留 `again/hard/easy`**）；
  2. 暴露安全错题原片证据接口（经 W3.1 限定材料检索 + 字幕归属核验返回原句与 `seconds`）；
  3. 支持本轮错题临时复测状态规则（仅本轮内存临时练习队列，每张卡最多追加 1 次，**不写重复 session、不改 `due`/`streak`/`revision`**）；
  4. 本地反思并置展示：复用 `study.js:190-220` 原文手写提取逻辑（`thoughtDays` 仅作辅助提示，不作前置门禁），在「今天」纯本地展示同概念/同学科历史手写反思；
  5. 换机图谱防退化：支持从原文重建可派生的概念细节（消除 `learning-archive.js:216-235` 换机后丢失 `conceptDetails` 导致的关联退化）。
- **必补测试**：错题证据归属核验（不串片、不泄手写区）；临时复测不污染正式评分与档案；换机空状态恢复后概念关联一致。

#### W3.3 · 检索、错题证据与阅读器学习交互升级
- **拥有者**：Lane D ｜ **前置**：W3.1 + W3.2 接口稳定 ｜ **可写文件**：`web/study.js`、`web/study-tools.js`、`web/reader-cards.js`、`web/markdown.js`、`web/app.js`、`web/study.css`
- **核心改动**：
  - 轻复习答「忘了/模糊」后就地展示原片字幕证据 + `t=` 原片跳转 + 一键追加「我的补充」；支持本轮临时错题复测；
  - 「今天」页本地并置历史相关手写思考（优化 `visibilitychange` 不破坏正在输入的草稿焦点）；
  - 阅读器字幕搜索支持展示全部命中并跳转；隐藏无字幕笔记的「用存档重新整理」按钮；知识库概念列表改为可点击；统一通过 `/api/notes/open` 打开 Obsidian；修复表格后紧跟 `|` 文本误并表及 `#cards` 键盘焦点丢失。
- **必补测试**：`markdown-reader.test.js`、`reader-cards.test.js`、`navigation.test.js` 覆盖新增交互与解析边界。

#### W3.4 · 菜单栏主动点击剪贴板快捕
- **拥有者**：Lane D ｜ **前置**：W2.7 异步受理端点就绪 ｜ **可写文件**：`menubar/Sources/PanelView.swift`、`menubar/Sources/ServiceClient.swift`、`menubar/Sources/AppDelegate.swift`
- **核心改动**：
  - 在菜单栏面板提供「收录剪贴板链接」按钮：**严禁打开面板、启动或轮询时自动读取剪贴板**，仅在用户主动点击后读取 `NSPasteboard.general`；
  - 仅校验并提交现有平台支持的单个链接，调用 W2.7 异步受理端点（`202 + taskId`，不传 `force`/`userConfirmed`），在菜单栏直接反馈已入队/已存在/待确认/不支持，不开新浏览器标签页。
- **验收**：`(cd menubar && ./build.sh)` 通过 + 集成测试验证异步受理状态映射。

#### W3.5 · O05 本机阶段耗时与实际调用/Token 统计
- **拥有者**：Lane D ｜ **前置**：W2.5/W2.6 按 F04 预留统计事件就绪 ｜ **可写文件**：`server/index.js`、`server/llm.js`、`web/app.js`、`web/index.html`、`core/test/llm-client.test.js`、`core/test/server-integration.test.js`
- **核心改动**：
  - 本机落盘到 `<stateDir>/usage.json`（使用 `stateDir` 隔离，原子写防并发覆盖）；
  - 记录阶段、供应商、模型、耗时、业务调用数、实际请求数（含重试/备用）、实际返回 `usage`（无返回标 `usageAvailable: false`，绝不伪造，绝不重放收费请求，写入失败仅记录错误不影响总结/问答）；
  - 设置页展示轻量月度汇总（不建设复杂计费中心）。
- **必补测试**：无 `usage` 返回计为未知；并发记录不互相覆盖；统计写盘失败时主请求仍成功。

---

### Wave 4：端到端收敛、故障注入与正式签收（1 个总验收 WP）

#### W4.1 · Track A 全链路验收、回归文档同步与签收
- **拥有者**：Tech Lead（T）协同各 Lane 修复收尾，**Lane V 独立最终签收**
- **硬性否决门槛（任一不通过即 `REJECT`，不得宣布 Track A 完成）**：
  1. **跨设备恢复**：隔离环境 `A → B → C`（跨路径、空本机状态、离线恢复），笔记登记、卡片归属、历史 session 与排期逐条一致。
  2. **事务故障注入**：在多卷写入前后、清单切换前后、设备记录与本机缓存更新点分别注入中断，均无静默损坏或重复评分。
  3. **并发与取消**：慢整理期间评分可正常完成；外部编辑旧稿时拒绝覆盖；取消任务不产生迟到写入或备用模型二次调用。
  4. **向后兼容**：旧 `operationId` 重试、旧格式笔记、旧卡（含 `std::vector`/多行 `?`）、改题保留旧历史、同源多篇全量通过。
  5. **接地反例**：中文数词（`1.5%` vs `百分之十五`）、组别交换、方向相反、校对改数拦截、模板与补卡核验全过。
  6. **隐私零泄漏**：手写区与个人回顾进入模型次数为 `0`；禁止字段进入档案次数为 `0`；Cookie/API Key 入日志为 `0`。
  7. **性能基准**：按 `docs/obsidian-storage-plan.md:243`，正常本地磁盘评分 P95 目标 ≤ 500ms（实测当前规模与 10 倍合成库）。
  8. **回退演练**：分别验证「启用失败 / 启用后无新增 / 启用后已有新增」三种场景。
  9. **全仓构建与文档**：`npm run check && npm test`、`(cd menubar && ./build.sh)`、隔离库 `storage:preview` / `self-check` / `check-learning` 全过；同步更新 `docs/architecture.md`、`docs/contracts.md`、`docs/acceptance.md` 与 `README.md`。

---

## 5. Track B · v1.1+ 门控扩展包（独立立项蓝图）

> **统一禁止声明**：以下 E1–E6 仅为后续设计蓝图。未经独立协议评审、前置验收及用户明确授权，不得进入 Track A，不得提前修改持久化格式、增加运行时依赖或预埋不可逆字段。推荐探索顺序：**E4 → E5 → E3 → E1 → E6 → E2**。

| 编号 | 扩展包 | 解锁硬门槛（必须全部满足） | 核心设计边界 |
|---|---|---|---|
| **E4** | **后置独立双源 Knowledge Diff** | Track A 检索基准达标（Recall@5 ≥ 95%） | 严禁污染当前视频主总结；必须作为保存后用户主动触发的独立对照步骤，输出带双边原文证据 `{ relation, current: { noteId, evidence, seconds }, previous: { noteId, evidence, seconds }, explanation }` 写入独立对照报告，不自动回写旧笔记 |
| **E5** | **B 站多 P / YouTube 合集分批导入** | W2.6/W2.7 队列与取消稳定 | 分页预览、保留分 P 独立身份与原顺序、标注已收录/已移出、受控分批入队（遵守 8 队容/20 批上限）、支持队满恢复与中途停止后续项 |
| **E3** | **Obsidian 外部重命名/移动安全恢复** | 笔记内嵌稳定 `noteId` + 独立只读恢复白名单路由 | 严禁仅靠 `bvid/title` 自动改路径（尊重同源多篇规则）；按 `noteId+来源 → 唯一来源+分P+摘要 → 人工选择` 匹配，预览 + 独立备份 + 确认后同步映射笔记/字幕/版本/卡片/session/索引，重启与空设备复验 |
| **E1** | **FSRS-5 科学记忆调度** | W3.2 稳定卡片身份完成 + 真实积压/遗忘率数据验证 + 档案协议升版兼容方案 | 明确算法版本与参数来源、评级映射（兼容 `again/hard/easy`）、初学/复习/同日重学、时区与非法值守卫、旧进度无损接入、独立黄金对照测试；先实现旧/新档案兼容读取再开放写入 |
| **E6** | **本地音视频与播客单集接入** | 独立文件授权模型 + 档案平台键扩展评审 | 严禁 `/api/scan` 接受任意系统路径；须经原生文件选择器单次授权、限类型与体积、以完整内容哈希做身份锚点、绝对路径不入可移植档案、换机缺失原文件时支持只读笔记与重新关联 |
| **E2** | **本地关键帧抽取 → 多模态视觉** | 附件存储生命周期 + `server/llm.js` 多模态协议 + 阅读器安全图片代理 + 隐私授权 | 两步走：先做带字节/耗时预算的本地关键帧（按稳定 `noteId` 管理附件、纳入备份/重生成/删除清理与只读安全读取接口）；再独立评审视觉模型支持、单次隐私提示与图片降级，不入日志 |
| *(观察项)* | *浏览器轻伴侣脚本（油猴）* | 独立配对授权与播放时长算法评审 | 不得放宽本机 API 同源保护；需用累计播放时长而非进度条位置判定，且 `scripts/check-syntax.mjs` 须同步纳入 `extras/` 检查 |

---

## 6. DSH 多智能体团队直接启动指令模板

> **开跑前 1 步（用户操作）**：先在仓库执行 `git add docs/evolution-execution-plan.md && git commit -m "docs: 添加拾影演进与重构执行方案"`，再开新开发分支或交给 DSH 组建多智能体团队，保证所有 worktree 读取到同一冻结版本。

### 6.1 给 DSH 主控（Tech Lead）的启动总控指令
```text
你是本项目的 Tech Lead（T）。请先完整阅读 CLAUDE.md、docs/contracts.md、docs/obsidian-storage-plan.md 和 docs/evolution-execution-plan.md。

严格按「Track A（1+4+1 团队 · 4 个 Wave · 18 个 WP）」编排执行，禁止触碰 Track B（E1–E6）：
1. 物理隔离：为 Lane A、Lane B、Lane C、Lane D 分别创建独立 git worktree 与独立分支，所有测试必须隔离 HOME、TMPDIR、SEEN_VAULT、SEEN_NOTE_ROOT、SEEN_STATE_DIR（不同父目录）、SEEN_PORT、SEEN_BUILD_DIR、SEEN_DIST_DIR，且禁用真实通知/更新/mnemon；
2. 契约先行：Wave 1 启动前先冻结 F04、F05 向后兼容契约；Wave 2 启动前冻结全部 F01–F05 与附表 S1–S2；
3. 严守单一文件所有权（见方案第 3.1 节）：任何 Lane 需要改动他域文件时必须提变更请求，禁止越界；
4. 按波次推进：
   - 先派发 Wave 1（W1.1~W1.5），合流后交由只读验收官（Lane V）签收 PASS，然后向我汇报暂停，等我确认后再启动 Wave 2；
   - Wave 2 严格遵守三道合流门（门1 W2.1~2.3 + 并行 W2.4~2.5 → 门2 W2.6 → 门3 W2.7）；
5. 严禁修改真实用户 vault 或 ~/.seen，严禁 git push 或公开发版。
```

### 6.2 给各开发 Lane（A / B / C / D）的单 WP 派发模板
```text
你是 Lane <X>，当前执行工作包 <W?.?>，请先阅读 CLAUDE.md、docs/obsidian-storage-plan.md 及 docs/evolution-execution-plan.md 第 0 节、第 2 节（F01–F05 与 S1–S2）和 <W?.?> 完整规格。

强制约束：
- 只允许修改本 Lane 独占文件域内的文件（见第 3.1 节），绝不跨界修改共享总线文件；
- 严格遵守第 0.3 节 15 条禁止清单，不删除/弱化既有测试；
- 完成代码和必补单测后，在完全隔离的临时 HOME/TMPDIR/SEEN_* 环境下运行 `npm run check && npm test`（涉及 menubar 加跑 `(cd menubar && ./build.sh)`）；
- 完成后按第 3.4 节 7 项交付物格式向 Tech Lead 汇报，不要自行合流或推送。
```

### 6.3 给独立只读验收官（Lane V）的签收模板
```text
你是只读独立验收官（Lane V），禁止修改任何生产代码或测试文件。请针对 Tech Lead 提交的 Wave <N> 合流结果，对照 CLAUDE.md、docs/contracts.md、docs/obsidian-storage-plan.md 和 docs/evolution-execution-plan.md 执行独立审计：
1. 核查 git diff 是否越界修改非授权文件、是否触发第 0.3 节 15 条禁止反模式、是否删除/弱化了原有测试；
2. 核查隔离测试日志、旧数据/旧格式兼容性、手写区与隐私边界（零泄漏）；
3. 针对 Wave 2 / Wave 4，重点核查多卷提交复核、故障注入、并发取消与 A→B→C 恢复证据；
4. 仅输出结构化验收结论：PASS / REJECT / PARTIAL，并附精确到文件行号的阻断项清单。
```
