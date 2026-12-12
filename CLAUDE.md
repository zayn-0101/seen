# 拾影 Seen · 视频知识笔记

## 当前约定 · 个人学习版

服务于兴趣、见闻和自然复习。先保护旧笔记与用户理解，再提升知识找回能力。下列规则优先于早期实现说明。

- core/lib 下按学习排期、原文核对、版本与提交、检索分模块，server 只处理本机 HTTP，web 按页面分 ESM，测试放 core/test，文档在 docs。保持零运行时依赖。沿用现有目录，不自动清理用户笔记或版本。
- 自动收录覆盖旅行、经验、访谈等有具体收获的内容。弱相似仅建议，默认不限制学科数。移出只隐藏。暂停后停止采样。
- 旧版整篇评分继续可读写，新版独立卡片与重温只记本地状态。个人补充不送模型。自检和维护清点默认离线。在线模型回归需 `--llm --online`，重打标签和补卡的模型预演需 `--online`，补卡 `--refresh` 和维护 `--apply` 也可能调用模型。
- 先固定验收样本，生成候选并核验再写。写入型维护先拿锁再读。版本回退保留最新手写区和复习进度。禁止自动迁移存量。
- 仅手动收录时，网页和菜单栏的轮询入口直接打开收录偏好。重温与答题分开记录。模型检索只取已登记的视频正文、对应字幕和生成页的自动段。
- 本地镜像暂存在 `menubar/build/release-<版本>.<随机串>/`，只放本轮签名应用和 Applications 链接。临时验证使用系统临时目录 `seen-verify-<随机串>/`，内含测试脚本、隔离库和测试配置。保留旧构建和验证目录，不自动清理。

## 项目目标

把 B 站 / 抖音精选 / YouTube 网页课程长视频自动转化为 Obsidian 知识笔记：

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
│   ├── brand/                松鼠品牌规范与预览图
├── server/                   本地服务（HTTP API + SSE + 静态页面）
│   ├── index.js              路由、SSE、静态资源、通知
│   └── llm.js                供应商预设与 OpenAI-compatible 适配
├── web/                      前端（原生 HTML/CSS/JS，无构建）
├── scripts/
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
│   ├── refill-review-cards.mjs    旧笔记补 3~5 张真复习卡（默认预演，备份后写入）
│   ├── retag-notes.mjs           重打历史笔记的标签
│   ├── restore-state.mjs        核验或恢复最近两份状态备份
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
- 不覆盖用户手写内容：学习手册/总览只更新 `<!-- AUTO:START -->` 与 `<!-- AUTO:END -->` 之间。
- vault 读写全部走 `core/lib/obsidian.js` 的异步导出（内部依次过权限守卫、串行队列、10 秒超时熔断）；不要在别处对 vault 直接用 `node:fs` 同步 API——TCC 未授权时同步 `open` 会永久挂起，把整个事件循环（含 HTTP 服务）堵死。

## 验证命令

```bash
cd core && node --test          # 引擎测试
cd menubar && ./build.sh        # 编译菜单栏应用 → menubar/dist/Seen.app
npm run check                   # 语法检查
npm run self-check              # 体检笔记库（结构/标签/双链/状态），只读
node scripts/check-learning.mjs --terms  # 离线检查本地材料覆盖
npm run self-check:llm -- --online       # 显式联网，将缓存样本发送给已配置的模型
./scripts/make-release.sh       # 构建内嵌 Node 运行时的 app 并打 dmg → dist/
node server/index.js            # 独立服务，默认 http://127.0.0.1:4780
```

## 重要事实

- 模型配置在网页「模型」弹窗（23 个内置供应商预设 + 自定义），优先级：设置 → 环境变量 → 自动探测 Magpie；apiKey 存 `~/.seen/llm.json`（600）。
- 服务启动时 Magpie 可能还没就绪：模型解析会重试几次；仍没有模型就先用 null 启动（面板提示「模型未配置」），不能让空字符串让 resolveConfig 抛错退出。
- macOS 通知分四个主节点（开始整理 / 本地转写含预计耗时 / 笔记已生成 / 处理失败），队列前面还有任务时额外补一条「已加入队列」（仅非抖音：抖音前台标题是站点口号，等开始整理时才有真实标题）；中间步骤只在面板显示。通知标题固定是视频标题，副标题是「拾影 · 平台 · 阶段」，平台不再单独占一行；抖音标签页标题是站点口号，所以「开始整理」等 `onProgress` 的 metadata 事件拿到真实标题后再发。菜单栏应用运行时由 app 自己的 `UNUserNotificationCenter` 投递（服务端通过 SSE `notification` 事件转发，并设 `SEEN_DISABLE_NOTIFY=1` 关闭 osascript 兜底）；独立运行服务时仍用 osascript，`SEEN_DISABLE_NOTIFY=1` 可关。
- 自动识别、手动扫描、失败重试、历史重刷与字幕重整共用串行队列，最多等待 8 条。自动识别按视频去重。停止轮询会清空等待中的自动任务，已提交的手动操作继续执行。
- 非知识视频 gate（format 5 一期）：自动识别先按平台元数据判断。YouTube `categories` 含 `Music`、B 站叶子 `categoryId`/`tname` 命中音乐/娱乐/鬼畜分区时，若标题/简介/标签没有中英知识标记（教学、讲解、乐理、theory、tutorial 等）则直接 skip，不抓字幕/弹幕/评论、不写笔记；有标记则进入 review。`core/lib/note-gate.js` 的 `classifyNoteDecision` 把分类结果分为 auto/skip/pending：`isCourse=true` 才 auto；`false` skip；`null`/缺失 pending；confidence 只记录，不设阈值。pending 候选存 state.pendingCandidates（独立于 pendingVideos/pendingReviews），上限 200，面板第一页 20 条、`pendingCount`/`pendingHasMore` 进快照；菜单栏显示待确认数量。自动任务只在 `classified.decision=auto` 后发「开始整理」，skip/pending 不发通知。手动 scan 命中 ignored/isCourse:false/removed 先返回 `manual-override-required`，用户确认后再用 `userConfirmed` 重跑；confirm 用 202 入队，成功后清候选。已生成的笔记可移出和恢复，原文件不动，保留本地排期。
- B 站番剧 ep 单集没有 BV 号：自动识别阶段先经 PGC 接口解析为 bvid（成功缓存 10 分钟、失败缓存 60 秒）再按视频去重；`ss` 季页面不处理，解析失败时仍可由 fetchContent 兜底。
- 写入型维护命令复用与服务相同的 `instance.lock`。取得锁后再读状态或笔记，预演可以在服务运行时执行。状态保存保留最近两份已确认的快照，恢复命令默认预览。
- 重生成、历史重刷与字幕重整沿用已有笔记的学科和路径。历史重复项可以按视频身份查看，链接处理由用户决定。
- 自动整理结束时更新派生页面。待处理队列与批次合并重建，学科手册只更新受影响的学科。降出建页范围的概念页和主题页只替换 AUTO 区，原文件与手写内容继续保留。每周回顾由 review.js 生成。
- 视频笔记版式（format 5，不抓封面、不画思维导图）：可见中文属性（平台/类型/UP 主或频道或作者/时长/发布时间/字幕/视频链接/学科/笔记创建/笔记更新/tags/cssclasses）+ 文末隐藏 `seen-meta`（title/displayTitle/format/review/bvid 等机器字段）→ 正文无 H1，文件名即标题 → `[!abstract] 摘要`（概述/核心问题/核心结论）→ 学科手册链接 → 动态编号区块（以下为完整结构；可选区块缺失时后续编号顺延）：`01 速览`（关键数字带 `t=` 时间列、章节、类型骨架）、`02 核心知识点`（H3 主题 + 要点时间链接）、`03 可质疑之处/常见误解`、`04 核心概念与术语`（两列表格，不再用 `^concept-`）、`05 相关笔记`、`06 复习卡片`（`[!summary]-` + 多行卡：问题 / `?` / 答案）→ `07 附录`（原话≤3、资源≤6、观众讨论、抓取统计，默认展开；无相关笔记时为 06，再少一个区块时为 05）→ 我的补充（顺延，永远是最后一节）。旧 `renderVideoNote` 保留输出 format 4，旧笔记不自动改写；2026-11-26 已按用户确认用 `scripts/migrate-note-format-v5.mjs` 迁移正式库 22 篇。frontmatter 不再写 title/type/contentType/quality，机器字段在 `seen-meta`；关键数字只收能支撑结论或可直接行动的量化信息，normalizeNumbers 会过滤时长、体积、播放/点赞数、弹幕评论条数这类视频自身元数据；仅元数据（没有字幕）的视频不写核心知识点、复习卡片、关键数字、核心概念、模板、原话、术语与资源。重写笔记时 mergeManualSection 保留「我的补充」。
- 内容类型与结构化字段由 note-content.js 负责：CONTENT_TYPES 8 类（tutorial/opinion/science/review/interview/documentary/course/other），TEMPLATE_FIELDS 10 个结构字段，TEMPLATE_RENDER_ORDER 6 个可渲染字段（timeline/people/comparisons/prerequisites/steps/exercises），normalizeTemplateAll 归一全部结构字段（总结与 v5 渲染用），normalizeTemplate 仅保留给旧 format 4 按类型裁剪，TEMPLATE_LIMITS 卡上限（steps 8、quotes 3、terms 8、resources 6 等）；normalizeQuotes 只接受数组且每条 ≤80 字，normalizeTerms 名称 2~12 字（超长直接丢，不截断），normalizeTypeConfidence 把置信度夹到 0~1、normalizeTypeReason 截到 60 字，scoreNoteQuality 算 1~5 分（仅元数据固定 1）。类型判定的固定决策表在 classify-type.js：用户锁定与平台 genre=documentary 始终优先；其余在 `config.typeClassifier='evidence'` 时按结构证据走表（课程 → 评测 → 教程 → 访谈 → 纪录 → 科普 → 观点 → 其他，科普和观点同时有证据时优先科普）。默认 `model` 模式沿用模型判定并忽略自填 structureEvidence；evidence 缺失回退模型结果；低置信度只改类型与依据，不清空 template。
- B 站普通视频的 tname 分区在 fetchContent 里带 category，只作类型判断的弱提示；PGC 纪录片（season type=3）带 genre=documentary，决策表据此优先判 documentary；template 不再二次按类型裁剪，v5 由 templateTraits 从真实结构字段派生速览 H3。seen-meta 记住 genre 与 contentTypeLocked，存档重整理会从 bangumi URL 重新解析。事件时间线首列表头是「节点」，时间仍存在条目里。
- 自动字幕校对与接地（config.transcriptProofread 默认开启）：B 站 AI 字幕、YouTube 自动字幕和 Whisper 转写在进入总结前先过 proofread.js，只改人名/地名/作品/机构/历史事件/术语/数字，before 必须逐字命中原文、长度 2~80、长度差 ≤12、不含换行；默认只应用 high 置信度，medium 只留在 corrections 里供审计。长字幕按 2500 字切块（重叠 200、默认 3 块并发），覆盖到结尾。每块单独请求，失败块保留原文，相同输入只重试未成功的块。校对结果缓存 <stateDir>/proofread/<sha256>.json（标题+来源+纯文本+带时间轴，缓存版本 3），原始字幕存档仍写自动识别原文；人工字幕与存档重整理按 transcriptOrigin 判断，不校对。总结后用 grounding.js 检查 concepts/terms/resources/quotes/numbers 能否在标题、简介、校对后字幕中找到依据，找不到的不进笔记，dropped 写日志与 state 的 video.grounding（仅非空时）。
- 发布前润色（editorPass）默认关闭，开启后 summarize 末尾调 editSummary 多跑一次模型只顺摘要/问答的表达、不新增事实，失败保留原文；面板「重刷历史」走 POST /api/reprocess → engine.refreshHistory，processTitle 的 refresh:true 会覆盖笔记但内容与字幕抓取仍 force=false，复用缓存不重转写。
- 总结提示词按字幕长度分层：有效字幕（优先带时间轴版本）超过 8000 字视为长视频，要求 8~15 个主题、每主题 2~5 条要点并覆盖全片的主要论证、案例和转折，并列分支各自成主题；不超过 28000 字时完整送入，超过 28000 字才从带时间轴原文分块摘要（7000 字/块，保留论证分支与 `[mm:ss]`，合并后 20~40 条），分块后清空原始字幕，避免 `buildMaterialBlock` 二次截断丢掉尾部。
- `learning.js` 管理逐题进度。format 5 有依据时给 1～5 张多行问答卡，旧 format 4 兼容带问号的 `问题::答案`。`GET /api/reviews?scope=card` 读取，`POST /api/reviews` 带 cardId 和 revision 更新本地状态。忘了隔 1 天，模糊隔 2 天，连续记住隔 3/7/16/35 天。旧整篇接口仍按 `review-schedule.js` 与 `seen-meta.review` 或 frontmatter 工作。
- `subject.js` 的 `alignSubject` 优先使用已确认的别名，再精确匹配。名称相似仅提示，默认不限总数，显式设 `maxSubjects` 才封顶。
- 推理型模型（如 magpie 的 deepseek）会把 maxTokens 全花在思考上、正文返回空串。callLlm 在拿到空正文时自动翻倍预算重试一次；分段这类短输出场景也别把预算压到 800 以下。
- 无章节视频（B 站没设分 P 章节、抖音、YouTube 无原生章节）由 analyze.segmentTranscript 按时间轴采样让模型切 3~5 段；模型若回解释文字而不是 JSON，会再要一次；模型抄错几秒的起始时间会就近吸附到候选点（±8 秒），偏太远视为编造丢弃。B 站内容必须带 duration 才会触发（≥4 分钟）。
- 跨笔记关联由 concept.js 负责：conceptKey 去标点空白归一概念名，findRelatedVideos 按「共享概念×2 + 共享关键词」打分取前 5，buildConceptIndex 供概念索引页与 `GET /api/concepts`（面板概念浏览）使用。学科手册的「本学科核心概念」只收出现在 ≥2 篇笔记里的概念。
- 标签由 tags.js 负责：mergeTags 固定顺序 学科 → 主题（裸标签）→ `概念/xxx`；类型不再写标签，统一由 `video.contentType` 派生。主题由 LLM 在总结那次调用里一并给出（2~6 字，去泛化词，同篇包含合并保留更长者，上限 4）；概念名限 2~8 字、带括号直接丢弃、上限 6。不再拼「视频课程」/平台名/学科进 tags（平台看 source 字段）。主题词表存在 state.tagVocabulary，buildTagVocabulary 取前 40 个注入提示词（只要求「能准确概括才复用，不相关不要硬套」），rememberTags 只累加裸主题词、超 500 按次数淘汰。format 5 笔记只把学科、主题和 `flashcards` 写进 tags，概念标签保留在 state；旧 `类型/` 标签读取时丢弃，`buildTagIndex` 按 contentType 建类型分区。历史笔记回填用 `node scripts/retag-notes.mjs`（默认预演，`--apply` 才写并先备份）；状态里没有概念的早期笔记，脚本会先看旧标签的 `概念/`，再让模型从正文抽一批并写回 `video.concepts`，否则概念索引会缺这些篇。
- 问笔记库由 ask.js 负责：`searchVault` 取前 8 条（只读视频笔记/概念页/主题综述），最多读 5 篇正文交给 `answerQuestion`；回答要求 `[[路径|标题]]` 引用，`extractCitations` 映射回笔记。面板「问笔记库」走 `POST /api/ask`。主题标签合并走 `POST /api/tags/merge` → `engine.renameTag`（`mergeTagInVideos` 替换、逐篇 `updateNoteTags`、同步 `tagVocabulary` 后重建索引），类型/概念标签不允许合并。
- 笔记结构（paths.js）：根目录默认「视频笔记」，`structured`（默认）= `视频笔记/笔记/<学科>/<标题>.md` + `视频笔记/资料/手册/<学科>.md` + `视频笔记/资料/回顾/<周>.md`，根下放 `总览.md`、`视频索引.md`、`概念索引.md`、`标签索引.md`；`flat` = `视频笔记/<学科>/<标题>.md`（手册与笔记同学科目录）。布局可在面板工作台「目录」里切换（写 `~/.seen/ui.json` 的 `noteLayout`，`SEEN_NOTE_LAYOUT` 可覆盖），引擎的 `setNoteLayout` 只改运行中的配置、不搬文件；迁移用 `node scripts/migrate-vault.mjs`（默认预演，`--apply` 才动并先备份到 `~/.seen/backups/`）；迁移会同时改写笔记里的手册双链和 state.json 里的 notePath（索引、概念索引、相关笔记都从 state 的路径生成，不同步会全指到旧位置）。旧路径引用（含没有前导斜杠的 `[[视频笔记/学科/…]]`、行首写法）统一由 `core/lib/legacy-refs.js` 的 `rewriteLegacyRefs` 重写，迁移脚本和事后修补共用同一套规则。
- 字幕存档与重整理：有字幕或转写的视频，生成笔记时会把原文另存到 `<noteRoot>/资料/字幕/<笔记名>.md`，同名冲突时使用带标识的副本并记录实际路径（frontmatter `type: transcript`、`format: 1`，不参与索引/概念/标签）；`transcript-note.js` 的 `renderTranscriptNote` / `parseTranscriptNote` 负责读写。面板「用存档字幕重新整理」走 `POST /api/resummarize` → `engine.resummarizeNote({notePath})`，读存档后按 `refresh: true` 重跑 `processTitle`；存档模式不重新抓平台、不下载音频、不转写，缺元数据时从原笔记和状态补齐。重整理笔记的 `contentSource` 写 `archive`，同时用 `transcriptOrigin` 保留原始字幕来源；评分按 `transcriptOrigin` 计算，来源统计显示存档字数。字幕缓存 `transcriptCacheDays` 默认 30 天。
- 概念页与主题页：`topic-pages.js` 的 `collectConceptPages` 只给出现 ≥2 篇笔记的概念建页，`collectTopicPages` 只给出现 ≥3 篇的主题标签建页，路径分别是 `<noteRoot>/资料/概念/<名字>.md`、`<noteRoot>/资料/主题/<名字>.md`；主题页的「相关概念」只链接真实存在的概念页。全量重建由 `rebuild.js` 的 `rebuildKnowledgePages` 完成（索引 → 概念页 → 主题页 → 手册 → 总览），`engine.rebuildKnowledgePages` 暴露给服务，`scripts/maintain-vault.mjs` 可直接按 state 重建（`--dry-run` 只统计）。`GET /api/quality` 汇总 history 的 quality：`{total, scored, low}`，面板知识库对 quality ≤2 的笔记出提示。
- 笔记自检（离线）：core/lib/note-check.js 是纯函数、不碰文件系统，解析 markdown 后断版式区块与顺序、标签层级、章节时间轴、概念内容；v5 会额外解析中文属性、文末 `seen-meta`、编号 H2/H3 与概念表，控制标签 `flashcards`/`review` 不参与层级检查；旧 `类型/` 标签仍按旧规则兼容，不因新流程报错。scripts/self-check.mjs 负责读库与汇总。frontmatter 的 `format` 标记版式：当前生成 `format: 5`（`NOTE_FORMAT_V5 = 5`），旧 `renderVideoNote` 仍输出 `format: 4`；低于当前版本的旧笔记只按旧规则告警，没有该字段的旧笔记结构缺失降级为警告。当前格式还会反查封面、思维导图、「所属章节」是否回潮。旧笔记清理（去封面）用 core/lib/note-clean.js 的 `stripCover` 与 `scripts/strip-cover.mjs`（默认预演，`--apply` 才写并先备份）。`npm run self-check` 只读体检（笔记 + 四篇索引 + 手册 AUTO 区块 + state 的 notePath/标签/学科一致性）；`npm run self-check:llm -- --online` 会把 `~/.seen/cache/` 的样本发给配置的模型来测试分段与总结，不写笔记，每个用例跑 3 次（`--runs`），通过率低于 2/3 或出现空结果判失败。
- 启动时查 GitHub Releases 最新 tag 比对版本（每天最多一次，只带 User-Agent；`SEEN_DISABLE_UPDATE_CHECK=1` 可关），落后时面板顶部显示提示条；侧栏「更新」走 `GET /api/update?force=1` 手动检查，`ignoreDismissed` 会重新打开被关闭的提示条。
- 处理失败会记入 state.failures（含 title/url/source/bvid/videoId），面板「失败记录」可一键重试；`/api/retry` 先用保存的链接重跑，成功后清空记录。
- B 站与 YouTube 的原生章节和知识点带 `t=` 时间链接；抖音没有原生章节，只有 AI 切出来的逻辑段。本地转写（whisper `-osrt`）会产出带时间戳的 `timedTranscript`，所以抖音/YouTube 的长视频同样能切段。
- 菜单栏应用是独立 Swift 客户端，只通过 HTTP 调服务；登录自启优先 SMAppService，不可用时回退 LaunchAgent。
- 远程仓库：`https://github.com/zayn-0101/seen`（公开，默认分支 `main`）。改动完成后记得提交并推送。
- 应用是独立桌面程序，`core/` 是本机引擎，不做网络服务依赖。
- 发版步骤：改 `package.json` 的 version → `./scripts/make-release.sh` 出 `dist/Seen-v<版本>.dmg` → 打 tag `v<版本>` 并推送。安装包内嵌服务代码，所以用户升级必须重装 dmg；仓库代码改了不重新打包，菜单栏 app 里跑的还是旧代码。
- 分发形态：`menubar/build.sh --bundle` 编译通用二进制（arm64 + x86_64，lipo 合并）并把两份 Node 运行时与服务代码塞进 app（约 233MB），`scripts/make-release.sh` 打成 dmg（约 85MB）；启动时按 CPU 架构选 `runtime/node-arm64` 或 `node-x64`，开发版回退系统 node。可用 `--arch=arm64|x64` 单独出包。构建时优先用钥匙串里的 `Seen Local Signing` 自签名证书（可用 `SEEN_SIGN_IDENTITY` 覆盖），证书缺失才回退 ad-hoc；分发出去仍非 Apple 开发者签名，首次打开需右键或去 quarantine。
- 上游参考：`linner1224/dsh-video-coursemap` 2.0.0（MIT）；保留其 B 站抓取思路，已独立演进为 macOS / Obsidian 方向。
- 笔记库权限（macOS TCC）：服务启动时用子进程探针（`core/lib/vault-access.js` 的 `probeVaultAccess`）判断 `ok / missing / denied / timeout`，结果进 `status.vault`；未授权时所有 vault 读写立即抛 `VaultBlockedError`（不再挂死），面板顶部红条提示并带「重新检测」（`POST /api/vault/probe`，不用重启），`/api/search` 返回 `blocked:true`，索引与周回顾跳过，失败不记入 state.failures。obsidian.js 的每个写操作都过 `runVaultTask`（守卫 → 串行队列 → 10 秒超时熔断）。构建脚本优先用 `Seen Local Signing` 固定证书签名（DR = identifier + certificate leaf），同证书重装不会改变 designated requirement，系统「文稿文件夹」授权可保留；证书丢失或回退 ad-hoc 时仍需用户重新授权。第一次安装仍要在「系统设置 → 隐私与安全性 → 文件与文件夹」给 Seen 打开「文稿文件夹」。
- macOS 前台窗口优先由菜单栏主程序读取：`AXReader.swift` 仅在轮询、允许自动收录且有写权限时每秒用原生 AX 检查前台应用，匹配浏览器名单后读取窗口标题和 `AXDocument`，原子写 `~/.seen/state/foreground.json`；服务只读该快照（5 秒过期），`source:'ax-snapshot'`。不要改成让内嵌 node 自己申请辅助功能：macOS 把 AX 权限记在 node 上，Seen.app 的开关不覆盖它。快照不可用时 `foreground-darwin.js` 回退 `Seen --ax-front`，再回退 `Seen --applescript`/`osascript` 与 System Events。macOS 27 的「辅助功能」在「隐私与安全性」下，不是顶层分类；诊断要按实际读取能力判断，不能查 UI elements enabled 标志。多个 Chrome 实例并存时，AppleScript 可能绑定到没有窗口的实例并返回 0 个窗口；回退路径按 `lsappinfo` 的前台 PID 用 System Events 定位窗口并读 `AXDocument`，避免读错实例。
- 前台窗口读到空白页（about:blank）时，macOS 会再扫描同一浏览器所有窗口的活动标签，优先视频 URL；Chrome 可能保留用户看不见的空白窗口，不能只信 front window。
- B 站优先从 `/x/player/wbi/v2` 取 UP 主/AI 字幕（AI 字幕 URL 必须含当前 aid+cid；`/x/player/v2` 在部分登录态会返回最近观看视频的 URL，不能直接采信）；取不到再用 yt-dlp 下载字幕，带 Cookie 失败会自动无 Cookie 重试；仍没有则用 yt-dlp 下载 bestaudio、ffmpeg 转 16kHz 单声道 wav、本地 Whisper 转写，失败仍出仅元数据笔记。每一步失败写进 transcript detail/attempts，日志不再静默。多 P 视频的去重键是 `bvid:<BV>:p<n>`（P1 仍是 `bvid:<BV>`），字幕缓存按 `<bvid>__<cid>.json`，P2 起的笔记标题带「- Pn 分P名」，状态里记录 page/cid，避免分P互相覆盖。
- YouTube Shorts（`youtube.com/shorts/<id>`）不处理：前台识别直接跳过，手动粘贴返回 `youtube-shorts`；历史重刷和存档重整仍允许维护已有笔记。`youtu.be` 和 `watch?v=` 无法仅凭 URL 区分 Shorts，这类链接仍按普通视频处理。
- 抖音精选依赖无头 Chrome（解析 SSR `RENDER_DATA`，带 UA/中文 locale/反自动化参数，首次失败等 800ms 重试一次，验证页与作品不存在分别给明确提示）、ffmpeg、whisper-cli 和本地模型；不保存抖音 Cookie；只取评论/弹幕总数，不抓正文。只处理 `/jingxuan` 精选页；普通 `/video/<id>` 在自动检测与手动粘贴时都拒绝，历史重刷（refresh）例外。
- YouTube 走本机 yt-dlp：`-J` 取元数据；字幕按「人工优先自动」且先原声语言（`parseYoutubeJson` 的 `language`，自动字幕先找 `<lang>-orig`），再按中英日韩兜底；都没有则下载音频本地转写（下载音频必须加 `--extractor-args "youtube:player_client=tv,web_embedded"`，默认 client 常 403）；不读取浏览器 Cookie，不用 YouTube Data API。
- YouTube 自动字幕接口限制严格（实测多为 429），实际常落到本地转写；结果缓存 `~/.seen/cache/youtube/<id>.json`（`youtubeCacheDays`，默认 30 天，缓存带 version 3 与 `categories`；version 2 旧缓存会重取元数据，缺 `timedTranscript` 的旧缓存会重建并沿用旧转写）。非知识 gate 在缓存命中时也会用缓存的 `categories` + 标题/简介/标签重算；旧缓存缺 `categories` 时不能当成 allow。抖音缓存同样 30 天（`douyinCacheDays`）。
- 外部工具统一策略：「配置 → PATH → `~/.seen/bin` → 常见路径」，系统已装的优先、不会被覆盖：
  - yt-dlp：GitHub releases 官方二进制（37MB），fetch 失败回退 curl；官方失败按 `SEEN_GH_MIRROR`（默认 ghproxy.net / gh-proxy.com）镜像重试；下载后必须用官方 `SHA2-256SUMS` 校验，任何来源取不到校验值或校验不通都中止；
  - ffmpeg：ffmpeg-static 静态二进制（45MB，固定 `b6.1.1`），同样官方 → 镜像；下载后必须匹配内置 SHA256，不匹配中止；
  - Whisper 模型：不静默下载，面板按推荐列出 turbo / small / medium / base，源按 HF_ENDPOINT → huggingface → hf-mirror；
  - whisper-cli：无免安装包，面板按钮代跑 `brew install whisper.cpp`。
