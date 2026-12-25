# 拾影 Seen · 视频知识笔记

---
# Pirten 会话自动交接规则（Codex CLI / AGENTS.md）

## 78~80 轮自动交接硬规则

为避免触发单会话 100 次调用上限或 250K 输入上下文上限（本站不启用上下文压缩），请在长任务中严格执行以下交接流程：

1. **主动计数与预警**：
   - 在连续开发与工具调用过程中，持续关注当前会话累计工具/助手轮次与上下文体积。
   - 正常阶段专注于端到端代码修改、命令验证与排查，无需提前打断任务。

2. **触发交接时机（满足任一条件即执行）**：
   - 当前会话助手/工具轮次达到 **78~80 轮**；
   - 或自估当前上下文输入已接近 **180K~200K tokens**（长日志、大文件较多时提前触发）。

3. **交接动作（写入 `HANDOFF.md` 后停下）**：
   - 立刻将当前进行中的最小改动收尾到可编译/可定位状态，不要在临近上限时开启新的大重构。
   - 在项目根目录创建或覆盖写入 `HANDOFF.md`，必须包含以下 5 节：
     1. **当前总目标与验收标准**（一句话说明最终要做成什么、怎么算通过）
     2. **已完成改动清单**（精确列出改过的文件路径、关键函数/符号与改动要点）
     3. **已运行验证与真实结果**（命令、通过项、当前仍存在的失败点与原样报错摘要）
     4. **未完成事项与下一步第一条指令**（按顺序写明新会话接手后立刻要做的 1~3 步）
     5. **关键约束与已排雷结论**（明确不能碰的边界、已经试过但行不通的方案）
   - 写完 `HANDOFF.md` 后，在回复中明确提醒用户：
     > 「当前会话已接近 80 轮安全交接点，我已把完整进度、文件清单与下一步指令写入 `HANDOFF.md`。请新开一个会话，首句直接发送：`阅读 HANDOFF.md 继续执行`，即可无缝续接。」

4. **新会话接手规则**：
   - 当用户要求阅读 `HANDOFF.md` 继续时，先完整读取 `HANDOFF.md` 与其中提到的关键文件，再从「下一步第一条指令」继续推进，不要重复做已完成的改动。
   - 全部任务验收完成后，可按需更新或清理 `HANDOFF.md`。

---

## 当前约定 · 个人学习版

服务于兴趣、见闻和自然复习。先保护旧笔记与用户理解，再提升知识找回能力。下列规则优先于早期实现说明。

- core/lib 下按学习排期、原文核对、版本与提交、检索分模块，server 只处理本机 HTTP，web 按页面分 ESM，测试放 core/test，文档在 docs。保持零运行时依赖。沿用现有目录，不自动清理用户笔记或版本。
- 自动收录覆盖旅行、经验、访谈等有具体收获的内容。弱相似仅建议，默认不限制学科数。移出只隐藏。暂停后停止采样。
- 本轮复测仅在内存保存卡片身份和临时结果。加入、读取、揭晓、切题与作答均核对可见登记和原题版本；评分还须对应本次加入。移出、删除、清理和换题后旧项失效，不自动恢复。登记仍在但暂时无法读取时隐藏题文并可重试。复测不写正式进度或档案。
- 菜单栏轻复习显示当天默认一轮可答题数。状态请求不等待读盘，持续查询时每 30 秒后台核对符合条件的登记原文，只重读变化或失败的篇目，含上次零题的文件。主动取题仍读原文。权限受阻、结果不完整或超过 60 秒未核实时省略数字，恢复后重核。缓存只驻内存，不写学习记录。
- 旧版整篇评分继续可读写。未启用学习档案的库按 v2 保存，启用后卡片与重温以库内已提交记录为准。个人补充不送模型。自检和维护清点默认离线。在线模型回归需 `--llm --online`，重打标签和补卡的模型预演需 `--online`，补卡 `--refresh` 和维护 `--apply` 也可能调用模型。
- 先固定验收样本，生成候选并核验再写。写入型维护先拿锁再读。版本回退保留最新手写区和复习进度。禁止自动迁移存量。
- 删除和缺失核对沿用 `docs/contracts.md` 的保护规则。只有用户主动核对缺失原文时才扩展到同库其他位置，启动与日常任务不扩大扫描。外部清理须绑定本次检查结果，在同一写入队列内复核、备份和提交。
- 逐题操作都从已核对的卡片记录所属笔记路径。重点、取消重点、跳过、暂停和恢复不计为答题。旧库清理前先在内存核对卡片归属，无法证明归属或证据矛盾时保留原件、字幕、登记和进度，提示恢复原文再检查。禁止按缺失数量猜测、自动补写历史记录或放宽恢复预演。
- 存储改造按 `docs/obsidian-storage-plan.md` 分段交付。启动保护和只读预演通过后接入日常写入与换机恢复。正式启用须重新核对预览、独立备份并经明确确认。跨设备仅允许一台写入。无登记的旧库、未支持或残缺的学习档案不得按空库自动重建。预览只返回汇总，禁止对真实库或本机状态写入演练数据。测试库放在下述临时验证目录的独立子目录中。
- 笔记评分表示材料和复习准备度，不能宣称已核实事实。未生成正文、缺字幕、校对不全分别提示。批量修复先预览后确认，串行按篇处理，可停止后续任务。每步重新读取并核对。字幕归属异常或读取失败时暂停该篇，保留旧稿和已取得的字幕。
- 本机状态目录下 summary-cache 只保存可重建的分段及合并结果，按提示、输入和模型散列寻址，缺段不冒充完整结果。备用模型须由用户显式指定，只用同一服务，默认关闭。
- 网页侧栏按日常学习（今天、轻复习、回顾）和我的笔记（知识库、收录）分组。探索、已移出归知识库，待确认、材料补全归收录。保留既有页面锚点和菜单栏直达链接。
- 仅手动收录时，网页和菜单栏的轮询入口直接打开收录偏好。重温与答题分开记录。模型检索只取已登记的视频正文、对应字幕和生成页的自动段。
- 轮询开关记录用户的启停选择。进入仅手动时停止定时采样，丢弃未完成的连续观察和等待中的自动任务，保留手动任务。切回自动收录按原开关重新计数。核对缺失笔记和切换学习档案写入权时，检查实际采样和未完成的写入任务。知识对照等模型时不持提交锁，写报告前在串行队列中复核写入权。
- 阅读器每次打开或重新读取时，从 Obsidian 库核对并读取已登记的原笔记。网页用 `web/markdown.js` 在本地构造 DOM，保留手写区与正文的区分。禁止执行笔记里的 HTML、自动加载外部资源或另存渲染副本。仅在用户明确点击打开时调用本机 Obsidian，服务端须验证登记路径和视频身份。
- 每次打包用 `menubar/build/release-<版本>.<随机串>/`，下设 `image/` 只放签名应用和 Applications 链接。候选镜像放在 `image/` 外，验证通过后再写入根目录 `dist/`，同名旧包先备份到本轮暂存目录。临时验证使用系统临时目录 `seen-verify-<随机串>/`，存放脚本、隔离库、验收记录和发布说明草稿。保留旧构建和验证目录，不自动清理。

## 项目目标

将 B 站、抖音精选、YouTube 中值得记住的内容整理为 Obsidian 笔记，供个人日常重温、逐题复习和按期回顾。

1. 按前台浏览器页面停留识别视频，无法确认实际播放时长。
2. 去重后按学科分类：旧学科更新学习手册，新学科新建学习手册；
3. 抓取视频简介/标签/字幕/弹幕/评论，LLM 生成知识总结；
4. 输出到 Obsidian（视频原子笔记 + 学科学习手册 + 总览）；
5. 可选：检测到本机 mnemon CLI 时把每条总结写入本地记忆库（默认关闭）。

## 目录约定

```
seen/
├── CLAUDE.md                 本文件：项目规则
├── CLAUDE.local.md           本机环境（不入库，见 .gitignore）
├── README.md                 用户手册
├── docs/
│   ├── contracts.md          模块接口契约（所有实现必须遵守）
│   ├── architecture.md       架构与数据流
│   ├── acceptance.md         验收清单与记录
│   ├── seen-*.png            手册配图，界面截图只用虚构样本，不能含本机路径
│   ├── brand/                松鼠品牌规范与预览图
├── server/                   本地服务（HTTP API + SSE + 静态页面）
│   ├── index.js              路由、SSE、静态资源、通知
│   └── llm.js                供应商预设与 OpenAI-compatible 适配
├── web/                      前端（原生 HTML/CSS/JS，无构建）
├── scripts/
│   ├── audit-transcripts.mjs     只读核对 state 与字幕存档的归属/重复/缺失
│   ├── benchmark-storage.mjs     隔离合成库评分性能基准（1x/10x，P95 ≤ 500ms）
│   ├── storage-preview.mjs       只读盘点与离线恢复预演
│   ├── check-learning.mjs        只读检查字幕、复习题和离线检索覆盖
│   ├── check-syntax.mjs          全仓 JavaScript 语法检查
│   ├── export-icons.mjs          图标导出
│   ├── install-ffmpeg.mjs        下载 ffmpeg 到 ~/.seen/bin
│   ├── install-launchd.mjs       服务开机自启
│   ├── install-whisper-model.mjs 下载 Whisper 模型
│   ├── install-yt-dlp.mjs        下载 yt-dlp 到 ~/.seen/bin
│   ├── make-release.sh           构建内嵌运行时的 app 并打 dmg
│   ├── maintain-vault.mjs        按 state 重建索引、概念页、主题页、手册与总览
│   ├── migrate-vault.mjs         笔记目录迁移（含备份与路径重写）
│   ├── migrate-note-format-v5.mjs 旧笔记迁移到 format 5（默认预演，备份后写入）
│   ├── prune-build-backups.mjs   预览/清理 menubar/build 构建备份
│   ├── prune-install-backups.mjs 预览/清理 ~/.seen/install-backups 安装备份
│   ├── refill-review-cards.mjs   旧笔记补问答（默认离线清点，备份后写入）
│   ├── retag-notes.mjs           重打历史笔记的标签
│   ├── restore-state.mjs         核验或恢复最近两份状态备份
│   ├── strip-cover.mjs           清掉旧笔记里的封面
│   └── uninstall-launchd.mjs
├── seen.command              双击启动服务
├── menubar/                  菜单栏应用（Swift，只调本地服务 HTTP）
└── core/                     视频引擎（包名 seen-core）
    ├── lib/                  index(编排) / source+douyin+bilibili+youtube(平台)
    │                         transcript+session+ytdlp+download(字幕与下载)
    │                         analyze(总结) / render+obsidian+index-note+review(输出)
    │                         config+state+foreground*+notify+mnemon / whisper(本地转写)
    └── test/
```

## 开发规则

- 源码只在工作区修改；**绝不直接改**已安装的依赖副本（node_modules）。
- 零 npm 依赖：只用 Node 内置模块 + 注入的 `ctx`。外部工具按需探测，缺失时 yt-dlp / ffmpeg 自动下载并校验官方摘要，Whisper 模型与 whisper-cli 由面板引导安装。
- 纯 ESM JavaScript，不引入 TypeScript 构建。
- 所有新增/修改模块必须可被 `node:test` 直接 import。
- 改完必须运行：`cd core && node --test`。
- 自动化测试不得安装系统工具或修改真实用户数据；依赖检测和外部服务使用隔离的替身或临时目录。
- 菜单栏应用改动后运行：`cd menubar && ./build.sh`。
- 松鼠系列以 `menubar/icon/squirrel/` 母版为准，用 `node scripts/export-icons.mjs` 统一生成应用、菜单栏和网页资源；完整交付包见 `docs/brand/`。
- 图标构建使用新的临时工作目录，保留既有构建备份，不自动删除文件；清理用 `npm run prune:build -- --keep N`（默认预览，`--apply` 才删），只处理 `menubar/build/previous-app.*`。`./build.sh --install` 走 `menubar/install-app.sh`：同目录 staging、旧版本备份到 `~/.seen/install-backups/`、普通失败或 INT/TERM/HUP 回滚（SIGKILL/断电不保证），跨磁盘拒绝；安装备份用 `npm run prune:install -- --keep N` 清理（同样默认预览）。
- 日志不得记录完整弹幕/评论全文、Cookie、密钥。
- 不硬编码 vault 路径；默认自动检测，允许配置覆盖。
- 不写死绝对路径：可执行文件按「环境变量 → PATH → 常见安装位置」探测；文档和配置里的路径用 `~` 或相对仓库根。
- 总览、视频/概念/标签索引、学科手册、概念页和主题综述（含退出收录）只更新正文唯一、顺序正确且未跨入手写区的 `<!-- AUTO:START -->` 与 `<!-- AUTO:END -->` 之间。写入、问答和自检统一使用 note-sections.js 的边界判断。已有文件无标记或边界可疑时保留原件、不追加、不送模型，逐页提示。只为确实不存在的目标独占新建，写入前核验候选与区外原文。补卡与重排章节编号须保留用户手写区原文，标记异常时停止。
- vault 读写全部走 `core/lib/obsidian.js` 的异步导出（内部依次过权限守卫、串行队列、10 秒超时熔断）；不要在别处对 vault 直接用 `node:fs` 同步 API——TCC 未授权时同步 `open` 会永久挂起，把整个事件循环（含 HTTP 服务）堵死。

## 验证命令

```bash
(cd core && node --test)        # 引擎测试
(cd menubar && ./build.sh)      # 编译菜单栏应用 → menubar/dist/Seen.app
npm run check                   # 语法检查
npm run storage:preview         # 只读核对原文与学习记录，输出脱敏报告
npm run benchmark:storage       # 隔离合成库评分性能基准（1x/10x）
npm run self-check              # 体检笔记库（结构/标签/双链/状态），只读
node scripts/check-learning.mjs --terms  # 离线检查本地材料覆盖
npm run self-check:llm -- --online       # 显式联网，将缓存样本发送给已配置的模型
./scripts/make-release.sh       # 构建内嵌 Node 运行时的 app 并打 dmg → dist/
node server/index.js            # 独立服务，默认 http://127.0.0.1:4780
```

## 重要事实

- 模型配置在网页「模型」弹窗（23 个内置供应商预设 + 自定义），优先级：设置 → 环境变量 → 自动探测 Magpie；apiKey 存 `~/.seen/llm.json`（指定 `SEEN_STATE_DIR` 时隔离存 `<stateDir>/llm.json`，权限 600）。模型调用统计存 `<stateDir>/usage.json`（v1，权限 600）。
- 服务启动时 Magpie 可能还没就绪：模型解析会重试几次；仍没有模型就先用 null 启动（面板提示「模型未配置」），不能让空字符串让 resolveConfig 抛错退出。
- 通知阶段可在收录偏好中逐项静音。自动识别仅在判定通过后发开始通知，省略排队与转写。手动扫描已有任务时可发排队提醒，抖音等到取得真实标题才发开始提醒。菜单栏应用通过 SSE（`?view=menubar`）接收 `notification`，独立服务用 osascript，可用 `SEEN_DISABLE_NOTIFY=1` 关闭后者。菜单栏「收录剪贴板链接」仅在用户点击时读一次剪贴板并走 `POST /api/queue/accept`。
- 自动识别、手动扫描、失败重试、历史重刷与字幕重整共用 `process-queue.js` 的三段式任务队列（`queued → preparing → ready-to-commit → committing`），最多等待 8 条，支持 `POST /api/queue/accept`（202 + `taskId`）与 `POST /api/queue/cancel`；准备阶段不持学习档案锁，评分、反思和局部编辑走独立 `studyEditQueue` 不被慢整理挡住；仅 `outcome === 'committed'` 后才发 `saved` 通知、写 mnemon 或打开 Obsidian。停止轮询会清空等待中的自动任务，已提交的手动操作继续执行。学习档案大变更（>256 KiB）自动按 v2 连续分卷提交，单条超限返回 HTTP 409 `archive-record-too-large`。
- 自动收录判定：自动识别先按平台元数据判断。YouTube `categories` 含 `Music`、B 站叶子 `categoryId`/`tname` 命中音乐/娱乐/鬼畜分区时，若标题/简介/标签没有中英知识标记（教学、讲解、乐理、theory、tutorial 等）则直接 skip，不抓字幕/弹幕/评论、不写笔记；有标记则进入 review。`core/lib/note-gate.js` 的 `classifyNoteDecision` 把分类结果分为 auto/skip/pending：`isCourse=true` 才 auto；`false` skip；`null`/缺失 pending；confidence 只记录，不设阈值。pending 候选存 state.pendingCandidates（独立于 pendingVideos/pendingReviews），上限 200，面板第一页 20 条、`pendingCount`/`pendingHasMore` 进快照；菜单栏显示待确认数量。自动任务只在 `classified.decision=auto` 后发「开始整理」，skip/pending 不发通知。手动 scan 命中 ignored/isCourse:false/removed 先返回 `manual-override-required`，用户确认后再用 `userConfirmed` 重跑；confirm 用 202 入队，成功后清候选。已生成的笔记可移出和恢复，原文件不动，保留本地排期。
- B 站番剧 ep 单集没有 BV 号：自动识别阶段先经 PGC 接口解析为 bvid（成功缓存 10 分钟、失败缓存 60 秒）再按视频去重；`ss` 季页面不处理，解析失败时仍可由 fetchContent 兜底。
- 写入型维护命令复用与服务相同的 `instance.lock`。取得锁后再读状态或笔记，预演可以在服务运行时执行。状态保存保留最近两份已确认的快照，恢复命令默认预览。
- 重生成、历史重刷与字幕重整沿用已有笔记的学科和路径。历史重复项可以按视频身份查看，链接处理由用户决定。
- 自动整理结束时更新派生页面。待处理队列与批次合并重建，学科手册只更新受影响的学科。降出建页范围的概念页和主题页只替换 AUTO 区，原文件与手写内容继续保留。每周回顾由 review.js 生成。
- 手册与总览分开计算。登记学科最后一篇可见笔记移出、删除、清理或转入其他学科后，结构化与平铺布局中已有的对应手册都只更新自动区，恢复收录时重新列出笔记。仅当前布局有可见笔记时可新建手册。归属不清或路径冲突时保留原件并提示。按登记和两种固定路径核对，不扫描全库、不迁移。
- 视频笔记版式（format 5，不抓封面、不画思维导图）：可见中文属性（平台/类型/UP 主或频道或作者/时长/发布时间/字幕/视频链接/学科/笔记创建/笔记更新/tags/cssclasses）+ 文末隐藏 `seen-meta`（title/displayTitle/format/review/bvid 等机器字段）→ 正文无 H1，文件名即标题 → `[!abstract] 摘要`（概述/核心问题/核心结论）→ 学科手册链接 → 动态编号区块（以下为完整结构；可选区块缺失时后续编号顺延）：`01 速览`（关键数字带 `t=` 时间列、章节、类型骨架）、`02 核心知识点`（H3 主题 + 要点时间链接）、`03 可质疑之处/常见误解`、`04 核心概念与术语`（两列表格，不再用 `^concept-`）、`05 相关笔记`、`06 复习卡片`（`[!summary]-` + 多行卡：问题 / `?` / 答案）→ `07 附录`（原话≤3、资源≤6、观众讨论、抓取统计，默认展开；无相关笔记时为 06，再少一个区块时为 05）→ 我的补充（顺延，永远是最后一节）。旧 `renderVideoNote` 保留输出 format 4，旧笔记不自动改写；2026-11-26 已按用户确认用 `scripts/migrate-note-format-v5.mjs` 迁移正式库 22 篇。frontmatter 不再写 title/type/contentType/quality，机器字段在 `seen-meta`；关键数字只收能支撑结论或可直接行动的量化信息，normalizeNumbers 会过滤时长、体积、播放/点赞数、弹幕评论条数这类视频自身元数据；仅元数据（没有字幕）的视频不写核心知识点、复习卡片、关键数字、核心概念、模板、原话、术语与资源。重写笔记时 mergeManualSection 保留「我的补充」。
- 内容类型与结构化字段由 note-content.js 负责：CONTENT_TYPES 8 类（tutorial/opinion/science/review/interview/documentary/course/other），TEMPLATE_FIELDS 10 个结构字段，TEMPLATE_RENDER_ORDER 6 个可渲染字段（timeline/people/comparisons/prerequisites/steps/exercises），normalizeTemplateAll 归一全部结构字段（总结与 v5 渲染用），normalizeTemplate 仅保留给旧 format 4 按类型裁剪，TEMPLATE_LIMITS 卡上限（steps 8、quotes 3、terms 8、resources 6 等）；normalizeQuotes 只接受数组且每条 ≤80 字，normalizeTerms 名称 2~12 字（超长直接丢，不截断），normalizeTypeConfidence 把置信度夹到 0~1、normalizeTypeReason 截到 60 字，scoreNoteQuality 算 1~5 分（仅元数据固定 1）。类型判定的固定决策表在 classify-type.js：用户锁定与平台 genre=documentary 始终优先；其余在 `config.typeClassifier='evidence'` 时按结构证据走表（课程 → 评测 → 教程 → 访谈 → 纪录 → 科普 → 观点 → 其他，科普和观点同时有证据时优先科普）。默认 `model` 模式沿用模型判定并忽略自填 structureEvidence；evidence 缺失回退模型结果；低置信度只改类型与依据，不清空 template。
- B 站普通视频的 tname 分区在 fetchContent 里带 category，只作类型判断的弱提示；PGC 纪录片（season type=3）带 genre=documentary，决策表据此优先判 documentary；template 不再二次按类型裁剪，v5 由 templateTraits 从真实结构字段派生速览 H3。seen-meta 记住 genre 与 contentTypeLocked，存档重整理会从 bangumi URL 重新解析。事件时间线首列表头是「节点」，时间仍存在条目里。
- 自动字幕校对默认开启，缓存格式和分块规则见 `docs/contracts.md` 的 `lib/proofread.js`。原始存档不写入校对结果。模型读取校对后的副本，`groundSummary` 采用三层证据规则：数字/比例/单位/组别/方向与逐字引文只认原始字幕（支持中文数词确定性等值核对，禁止校对改数自证），专名/术语可用带定位的已应用校对 span；覆盖摘要、问答、模板全部结构化字段及补卡路径；摘要局部隔离仍保留 `dropped.claims`、旧稿保护与质量封顶。未通过的字段记录在 `grounding.dropped` 相关日志中。
- 纯解析基线拆为 `note-meta.js`（`-->` 转义与统一 `seen-meta` 读写）、`note-sections.js`、`card-parser.js`（修复 `std::vector` 与多行 `?` 且兼容旧卡键）、`timestamps.js` 与 `subtitle-parse.js`（共用 VTT/SRT），单向依赖不碰磁盘或模型。
- 轻复习新增 `GET /api/card-evidence`（仅从原始字幕取原句与时间戳，不送模型）与 `POST /api/retest/*`（本轮内存临时复测，不改正式排期）。知识对照（E4，`POST /api/knowledge-diff`）在保存后由阅读页主动触发，仅用双方 `managedText` 生成独立报告至 `资料/对照/`；合集导入（E5，`POST /api/collection/*`）支持 B 站多 P 与 YouTube playlist 分页预览和分批入队。笔记删除支持快捷移出与安全彻底删除（`POST /api/notes/delete`，删前备份到 `~/.seen/backups/deleted/`，有历史答卡返回 409 `note-has-sessions`）以及 Obsidian 外部删除温和核对清理（`GET /api/storage/missing-notes`、`POST /api/storage/reconcile-deleted`）。v0.10.1 起，原路径失效只能标记为暂时找不到，主动核对会在同一库扫描改名/移动候选，候选、身份冲突、多个候选、扫描不完整和确认过期均停止清理并保留登记、原文、字幕和学习进度。详见 `docs/architecture.md` 与 `docs/contracts.md`。
- 外部改名恢复（E3，`docs/note-recovery-protocol.md` v16）当前暂缓实施（纯文档草案，零代码改动）；Track B 其余包（E1/E6/E2）未启动。
- 润色（`editorPass`）默认关闭，开启后只调整摘要与问答表达，失败保留原文。「重刷历史」走 `POST /api/reprocess`，默认复用有效缓存。缓存缺失或过期可能重新抓取或转写。只使用存档时走 `POST /api/resummarize`。
- 总结提示词按字幕长度分层：有效字幕（优先带时间轴版本）超过 8000 字视为长视频，要求 8~15 个主题、每主题 2~5 条要点并覆盖全片的主要论证、案例和转折，并列分支各自成主题；不超过 28000 字时完整送入，超过 28000 字才从带时间轴原文分块摘要（7000 字/块，保留论证分支与 `[mm:ss]`，合并后 20~40 条），分块后清空原始字幕，避免 `buildMaterialBlock` 二次截断丢掉尾部。
- `learning.js` 管理逐题进度。format 5 有依据时给 1～5 张多行问答卡，旧 format 4 兼容带问号的 `问题::答案`。`GET /api/reviews?scope=card` 读取，`POST /api/reviews` 带 cardId 和 revision 更新本地状态。忘了隔 1 天，模糊隔 2 天，连续记住隔 3/7/16/35 天。旧整篇接口仍按 `review-schedule.js` 与 `seen-meta.review` 或 frontmatter 工作。
- `subject.js` 的 `alignSubject` 优先使用已确认的别名，再精确匹配。名称相似仅提示，默认不限总数，显式设 `maxSubjects` 才封顶。
- 推理型模型可能耗尽输出额度。callLlm 在正文为空或服务明确报告截断时使用独立超时重新请求一次，额度翻倍，自动增长上限 32768；分段这类短输出场景也别把预算压到 800 以下。
- 无章节视频（B 站没设分 P 章节、抖音、YouTube 无原生章节）由 analyze.segmentTranscript 按时间轴采样让模型切 3~5 段；模型若回解释文字而不是 JSON，会再要一次；模型抄错几秒的起始时间会就近吸附到候选点（±8 秒），偏太远视为编造丢弃。B 站内容必须带 duration 才会触发（≥4 分钟）。
- 跨笔记关联由 concept.js 负责：conceptKey 去标点空白归一概念名，findRelatedVideos 按「共享概念×2 + 共享关键词」打分取前 5，buildConceptIndex 供概念索引页与 `GET /api/concepts`（面板概念浏览）使用。学科手册的「本学科核心概念」只收出现在 ≥2 篇笔记里的概念。
- 标签由 tags.js 负责：mergeTags 固定顺序 学科 → 主题（裸标签）→ `概念/xxx`；类型不再写标签，统一由 `video.contentType` 派生。主题由 LLM 在总结那次调用里一并给出（2~6 字，去泛化词，同篇包含合并保留更长者，上限 4）；概念名限 2~8 字、带括号直接丢弃、上限 6。不再拼「视频课程」/平台名/学科进 tags（平台看 source 字段）。主题词表存在 state.tagVocabulary，buildTagVocabulary 取前 40 个注入提示词（只要求「能准确概括才复用，不相关不要硬套」），rememberTags 只累加裸主题词、超 500 按次数淘汰。format 5 笔记只把学科、主题和 `flashcards` 写进 tags，概念标签保留在 state；旧 `类型/` 标签读取时丢弃，`buildTagIndex` 按 contentType 建类型分区。历史笔记回填用 `node scripts/retag-notes.mjs`（默认离线清点，`--online` 联网预演，`--apply` 写前备份）；状态里没有概念的早期笔记，脚本会先看旧标签的 `概念/`，再让模型从正文抽一批并写回 `video.concepts`，否则概念索引会缺这些篇。
- `POST /api/ask` 经 `retrieval.js` 在允许的来源中选取最多 5 份材料，`ask.js` 生成回答并解析引用。详情见 `docs/contracts.md`。主题标签合并走 `POST /api/tags/merge`，类型、学科、概念标签不允许合并。
- 笔记结构（paths.js）：根目录默认「视频笔记」，`structured`（默认）= `视频笔记/笔记/<学科>/<标题>.md` + `视频笔记/资料/手册/<学科>.md` + `视频笔记/资料/回顾/<周>.md`，根下放 `总览.md`、`视频索引.md`、`概念索引.md`、`标签索引.md`；`flat` = `视频笔记/<学科>/<标题>.md`（手册与笔记同学科目录）。布局可在面板「收录与处理」的「目录」里切换（写 `~/.seen/ui.json` 的 `noteLayout`，`SEEN_NOTE_LAYOUT` 可覆盖），引擎的 `setNoteLayout` 只改运行中的配置、不搬文件；迁移用 `node scripts/migrate-vault.mjs`（默认预演，`--apply` 才动并先备份到 `~/.seen/backups/`）；迁移会同时改写笔记里的手册双链和 state.json 里的 notePath（索引、概念索引、相关笔记都从 state 的路径生成，不同步会全指到旧位置）。旧路径引用（含没有前导斜杠的 `[[视频笔记/学科/…]]`、行首写法）统一由 `core/lib/legacy-refs.js` 的 `rewriteLegacyRefs` 重写，迁移脚本和事后修补共用同一套规则。
- 字幕存档与重整理：有字幕或转写的视频，生成笔记时会把原文另存到 `<noteRoot>/资料/字幕/<笔记名>.md`，同名冲突时使用带标识的副本并记录实际路径（frontmatter `type: transcript`、`format: 1`，不参与索引/概念/标签）；`transcript-note.js` 的 `renderTranscriptNote` / `parseTranscriptNote` 负责读写。面板「用存档字幕重新整理」走 `POST /api/resummarize` → `engine.resummarizeNote({notePath})`，读存档后按 `refresh: true` 重跑 `processTitle`；存档模式不重新抓平台、不下载音频、不转写，缺元数据时从原笔记和状态补齐。重整理笔记的 `contentSource` 写 `archive`，同时用 `transcriptOrigin` 保留原始字幕来源；校对按 `transcriptOrigin` 判断，评分依据核对后的正文，来源统计显示存档字数。字幕缓存 `transcriptCacheDays` 默认 30 天。
- 概念页与主题页：`topic-pages.js` 的 `collectConceptPages` 只给出现 ≥2 篇笔记的概念建页，`collectTopicPages` 只给出现 ≥3 篇的主题标签建页，路径分别是 `<noteRoot>/资料/概念/<名字>.md`、`<noteRoot>/资料/主题/<名字>.md`；主题页的「相关概念」只链接真实存在的概念页。全量重建由 `rebuild.js` 的 `rebuildKnowledgePages` 完成（索引 → 概念页 → 主题页 → 手册 → 总览），`engine.rebuildKnowledgePages` 暴露给服务，`scripts/maintain-vault.mjs` 可直接按 state 重建（`--dry-run` 只统计）。`GET /api/quality` 汇总 history 的 quality：`{total, scored, low}`，面板知识库对 quality ≤2 的笔记出提示。
- 笔记自检（离线）：core/lib/note-check.js 是纯函数、不碰文件系统，解析 markdown 后断版式区块与顺序、标签层级、章节时间轴、概念内容；v5 会额外解析中文属性、文末 `seen-meta`、编号 H2/H3 与概念表，控制标签 `flashcards`/`review` 不参与层级检查；旧 `类型/` 标签仍按旧规则兼容，不因新流程报错。scripts/self-check.mjs 负责读库与汇总。frontmatter 的 `format` 标记版式：当前生成 `format: 5`（`NOTE_FORMAT_V5 = 5`），旧 `renderVideoNote` 仍输出 `format: 4`；低于当前版本的旧笔记只按旧规则告警，没有该字段的旧笔记结构缺失降级为警告。当前格式还会反查封面、思维导图、「所属章节」是否回潮。旧笔记清理（去封面）用 core/lib/note-clean.js 的 `stripCover` 与 `scripts/strip-cover.mjs`（默认预演，`--apply` 才写并先备份）。`npm run self-check` 只读体检（笔记 + 四篇索引 + 手册 AUTO 区块 + state 的 notePath/标签/学科一致性）；`npm run self-check:llm -- --online` 会把 `~/.seen/cache/` 的样本发给配置的模型来测试分段与总结，不写笔记，每个用例跑 3 次（`--runs`），通过率低于 2/3 或出现空结果判失败。
- 启动时优先查 GitHub 最新发布页，无法确认版本才查 Releases API。仅接受本仓库的发布链接。缓存和限流规则见 `docs/contracts.md`。可用 `SEEN_DISABLE_UPDATE_CHECK=1` 关闭。「设置 → 关于 → 检查更新」走 `GET /api/update?force=1`，`ignoreDismissed` 会重新打开被关闭的提示条。
- 处理失败会记入 state.failures（含 title/url/source/bvid/videoId），面板「失败记录」可一键重试；`/api/retry` 先用保存的链接重跑，成功后清空记录。
- B 站与 YouTube 的原生章节和知识点带 `t=` 时间链接；抖音没有原生章节，只有 AI 切出来的逻辑段。本地转写（whisper `-osrt`）会产出带时间戳的 `timedTranscript`，所以抖音/YouTube 的长视频同样能切段。
- 菜单栏应用是独立 Swift 客户端，只通过 HTTP 调服务；登录自启优先 SMAppService，不可用时回退 LaunchAgent。
- 公开仓库 `https://github.com/zayn-0101/seen` 的默认分支为 `main`。用户明确要求「走完整发版流程」或「走完整后续发版流程」时，已授权本轮常规推送、公开发布和本机升级。验证通过后按下述流程执行到验收记录推送完成，无需重复确认。仅要求收尾、打包或本机升级时，不含推送和公开发布。未获本轮授权须先询问，其他须单独确认的操作仍按原约定执行。
- 应用是独立桌面程序，`core/` 是本机引擎，不做网络服务依赖。
- 发布使用根 `package.json` 的版本。运行 `./scripts/make-release.sh`，只读挂载 `dist/Seen-v<版本>.dmg` 复核签名、版本、双架构、内嵌代码及测试。推送 `main` 和对应 `v<版本>` 标签，发布 GitHub 正式 Release 并附同名镜像和 SHA-256。核对远端提交、`releases/latest` 和下载包校验值后再记入 `docs/acceptance.md`。升级需重装 DMG。
- `menubar/build.sh --bundle` 默认编译通用主程序，内置 arm64 和 x64 两份 Node。`--arch=arm64|x64` 可单独出包。开发版回退系统 Node。应用版本和构建号使用根版本号。分发版的最低系统为 macOS 13.5，须覆盖主程序和每个内嵌 Node 的 `minos`。升级内嵌 Node 时重新核对。优先用 `Seen Local Signing` 自签（`SEEN_SIGN_IDENTITY` 可覆盖），缺证书或签名失败回退 ad-hoc。核实最终签名身份，不能把本地签名称为 Apple 公证。
- 上游参考：`linner1224/dsh-video-coursemap` 2.0.0（MIT）；保留其 B 站抓取思路，已独立演进为 macOS / Obsidian 方向。
- 笔记库权限（macOS TCC）：服务启动时用子进程探针（`core/lib/vault-access.js` 的 `probeVaultAccess`）判断 `ok / missing / denied / timeout`，结果进 `status.vault`；未授权时所有 vault 读写立即抛 `VaultBlockedError`（不再挂死），面板顶部红条提示并带「重新检测」（`POST /api/vault/probe`，不用重启），`/api/search` 返回 `blocked:true`，索引与周回顾跳过，失败不记入 state.failures。obsidian.js 的每个写操作都过 `runVaultTask`（守卫 → 串行队列 → 10 秒超时熔断）。构建脚本优先用 `Seen Local Signing` 固定证书签名（DR = identifier + certificate leaf），同证书重装不会改变 designated requirement，系统「文稿文件夹」授权可保留；证书丢失或回退 ad-hoc 时仍需用户重新授权。第一次安装仍要在「系统设置 → 隐私与安全性 → 文件与文件夹」给 Seen 打开「文稿文件夹」。
- macOS 前台窗口优先由菜单栏主程序读取：`AXReader.swift` 仅在轮询、允许自动收录且有写权限时每秒用原生 AX 检查前台应用，匹配浏览器名单后读取窗口标题和 `AXDocument`，原子写 `~/.seen/state/foreground.json`；服务只读该快照（5 秒过期），`source:'ax-snapshot'`。不要改成让内嵌 node 自己申请辅助功能：macOS 把 AX 权限记在 node 上，Seen.app 的开关不覆盖它。快照不可用时 `foreground-darwin.js` 回退 `Seen --ax-front`，再回退 `Seen --applescript`/`osascript` 与 System Events。macOS 27 的「辅助功能」在「隐私与安全性」下，不是顶层分类；诊断要按实际读取能力判断，不能查 UI elements enabled 标志。多个 Chrome 实例并存时，AppleScript 可能绑定到没有窗口的实例并返回 0 个窗口；回退路径按 `lsappinfo` 的前台 PID 用 System Events 定位窗口并读 `AXDocument`，避免读错实例。
- 前台窗口读到空白页（about:blank）时，macOS 会再扫描同一浏览器所有窗口的活动标签，优先视频 URL；Chrome 可能保留用户看不见的空白窗口，不能只信 front window。
- B 站优先从 `/x/player/wbi/v2` 取 UP 主/AI 字幕（AI 字幕 URL 必须含当前 aid+cid；`/x/player/v2` 在部分登录态会返回最近观看视频的 URL，不能直接采信）；取不到再用 yt-dlp 下载字幕，带 Cookie 失败会自动无 Cookie 重试；仍没有则用 yt-dlp 下载 bestaudio、ffmpeg 转 16kHz 单声道 wav、本地 Whisper 转写，失败仍出仅元数据笔记。每一步失败写进 transcript detail/attempts，日志不再静默。多 P 视频的去重键是 `bvid:<BV>:p<n>`（P1 仍是 `bvid:<BV>`），字幕缓存按 `<bvid>__<cid>.json`，P2 起的笔记标题带「- Pn 分P名」，状态里记录 page/cid，避免分P互相覆盖。
- YouTube Shorts（`youtube.com/shorts/<id>`）不处理：前台识别直接跳过，手动粘贴返回 `youtube-shorts`；历史重刷和存档重整仍允许维护已有笔记。`youtu.be` 和 `watch?v=` 无法仅凭 URL 区分 Shorts，这类链接仍按普通视频处理。
- 抖音精选在自动模式下先抓轻量元数据过门禁/分类，通过后才检 Whisper 可用性并下载音频本地转写；依赖无头 Chrome（解析 SSR `RENDER_DATA`，带 UA/中文 locale/反自动化参数，首次失败等 800ms 重试一次，验证页与作品不存在分别给明确提示）、ffmpeg、whisper-cli 和本地模型；不保存抖音 Cookie；只取评论/弹幕总数，不抓正文。只处理 `/jingxuan` 精选页；普通 `/video/<id>` 在自动检测与手动粘贴时都拒绝，历史重刷（refresh）例外。
- YouTube 走本机 yt-dlp：`-J` 取元数据，自动模式先过门禁/分类，review 仅用最多 1500 字已有字幕判定、无字幕降 pending 不自动 Whisper；字幕按「人工优先自动」且先原声语言（`parseYoutubeJson` 的 `language`，自动字幕优先 `<lang>-orig` → 任意 `-orig`），兼容 `.vtt`/`.srt`；都没有才下载音频本地转写（加 `--extractor-args "youtube:player_client=tv,web_embedded"`）；不读取浏览器 Cookie，不用 YouTube Data API。
- YouTube 瞬时转写失败回退仅元数据时不写入 30 天缓存（`youtubeCacheDays`，默认 30 天，version 3 含 `categories`）；旧缓存按需刷新。抖音缓存同样 30 天（`douyinCacheDays`）。测试隔离 Whisper 模型目录可用 `SEEN_WHISPER_MODELS_DIR`。
- 外部工具统一策略：「配置 → PATH → `~/.seen/bin` → 常见路径」，系统已装的优先、不会被覆盖：
  - yt-dlp：GitHub releases 官方二进制（37MB），fetch 失败回退 curl；官方失败按 `SEEN_GH_MIRROR`（默认 ghproxy.net / gh-proxy.com）镜像重试；下载后必须用官方 `SHA2-256SUMS` 校验，任何来源取不到校验值或校验不通都中止；
  - ffmpeg：ffmpeg-static 静态二进制（45MB，固定 `b6.1.1`），同样官方 → 镜像；下载后必须匹配内置 SHA256，不匹配中止；
  - Whisper 模型：不静默下载，面板按推荐列出 turbo / small / medium / base，源按 HF_ENDPOINT → huggingface → hf-mirror；
  - whisper-cli：无免安装包，面板按钮代跑 `brew install whisper.cpp`。
