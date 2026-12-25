# 架构与数据流

## 个人学习版

视频识别 → 收录判断 → 原始字幕 → 校对分析 → 候选核验 → 版本保护与提交 → 受影响的索引。每日推荐、逐题复习、探索与回顾共享本地有效笔记视图。菜单栏只取精简状态。个人补充只在明确保存时追加，版本回退保留当前补充。

网页主入口及子页关系由 `web/index.html` 声明，`web/navigation.js` 按锚点定位，`web/study.js` 切换内容。网页和菜单栏共享[本机外观](contracts.md#本机外观)，主题选择不写入笔记库。

### 个人学习与写入保护

- 以登记路径和平台身份共同区分笔记，同一视频的不同文件保留独立历史。逐题 ID 进一步包含规范化的问答内容，卡片重排不改变 ID。打分时按修订号去重。首次排期沿用旧整篇到期日。未启用学习档案时评分写入本机状态，启用后以库内已提交的记录为准。
- 推荐以本地日历日计算，排除当天收录、仅元数据、失败稿及已移出条目。显示过的笔记参与七天去重，展开才写入重温记录。菜单栏读 `GET /api/status?view=menubar`，卡片清单异步准备，避免每次轮询都遍历文件。面板打开轻复习时重读原文。
- 菜单栏按篇缓存排期所需信息。状态请求触发后台核对，无独立定时器。每 30 秒经笔记库守卫和串行队列核对可见、可复习的登记文件，包括零题文件。比较设备与文件编号、字节数、修改时间和状态变更时间，变化或未能确认时重新读题。主动取题只更新本次读取的篇目。移出、权限变化和后发读取使相应的迟到结果失效。文件系统若未反映任何属性变化，仍可打开「今天」或轻复习重新读取。
- 本机编辑经共享队列串行执行。先读原文并检查身份，保存当前版本，再记录 `pendingEdit` 和修改前后摘要值。写入前再次比对原文。恢复时文件匹配新内容则补记状态，匹配旧内容则取消意图，两者都不匹配时报告冲突。学科合并先校验预览，逐篇保存，支持撤销最近一组，整个批次没有跨文件原子性。
- 重整保留原档和手写区。获取不到新材料时先检查旧字幕归属，摘要失败、关键区块缺失或卡片减少时保留旧稿。版本写在 `<stateDir>/../backups/versions/<库标识>/<笔记标识>/`，文件名含毫秒时间和随机 ID，文件权限 `0600`。版本包含私人内容，不自动清理。恢复前检查内容摘要、笔记身份、手写区和隐藏元数据，损坏的版本禁止回退。
- 学习页的检索与普通全文搜索分开。向模型提供材料前，先限定登记路径与页面类型，再按命中位置取片段。视频正文截到手写区之前，概念与主题页只读自动区，字幕核对所属笔记。有可用时间时返回原片定位。候选检索可使用有限、可审计的本地问法扩展，但扩展词只低权重重排含原问题锚点的篇目，字幕定位和证据接口仍只接受原问题的直接词命中。离线替代结果只展示本地匹配，不生成虚构答案。
- 访问授权、写锁与源文件校验分别处理。维护脚本写入时先取同一实例锁。`self-check`、`check-learning` 和重打标签、补卡的默认清点均离线。模型回归需要 `--llm --online`。分类、校对、总结、主动问答、对照阅读、深入回顾及使用模型的维护命令会把相应材料发送至配置的端点。
- 「移出知识库」仅隐藏并保留排期。彻底删除由 `study.js` 在写入队列内核对登记、原文和字幕，先备份到本机，再按内容比对删除。有正式答题历史的笔记只能移出。同一来源仍有其他登记时不新增整条视频的忽略记录。
- `learning.js` 为每次有效的逐题操作保存所属笔记路径。旧库清理只在内存核对进度，按卡片编号和已登记原文验证无路径的旧记录，先排除归属冲突再清理目标标记。启用档案后沿用档案内的笔记与卡片关联。两种模式都不自动迁移或重绑旧记录。
- `note-versions.js` 分别核对可见属性和隐藏元数据。`note-locator.js` 先识别文件类型，再看目录。日常盘点仅限管理目录，主动核对时按需补查同库其他 Markdown。候选位置只用于本机确认，不自动重绑，不纳入索引与问答。
- `storage-session.js` 为旧库和学习档案共用一次性确认流程。检查结果与登记、字幕、学习进度和设备状态绑定，提交时与全批备份后分别复核。首次删除前预演剩余档案归属。各文件独立比对，中断时保留本机备份和已有事务恢复机制。详见 [删除契约](contracts.md#v0101-笔记安全彻底删除与外部删除核对2026-12-25)。

### 三段式整理、证据与用量

- 自动识别、手动扫描、失败重试、重刷历史与字幕重整共用 `process-queue.js` 的 `createTaskQueue`。任务按 `queued → preparing → ready-to-commit → committing → committed | unchanged | partial | cancelled | failed | recovery-required` 流转。准备阶段不持学习档案提交锁，可在 `maxPreparing` 内并发；评分、反思和局部编辑走独立的 `studyEditQueue`，不会被慢整理或模型请求挡住。写盘只进入短串行提交段。
- 准备阶段只生成候选产物与基准指纹（原文、身份、手写区、学习档案代次、偏好修订等），不生成直接覆盖磁盘的最终 Markdown。提交前重读原文、身份和受管正文，复核手写区、修订号与写入权；外部编辑或身份冲突返回 `note-changed` / `recovery-required`，不覆盖新内容。只有 `outcome === 'committed'` 才发出 `saved` 事件、调用 mnemon、打开 Obsidian 或更新派生页。
- 每个任务有稳定 `taskId` 与 `AbortController`。取消覆盖平台请求、yt-dlp/ffmpeg/whisper-cli 子进程、校对、总结与重试；`queued`、`preparing`、`ready-to-commit` 可取消，进入 `committing` 后返回 `{ ok:false, code:'committing' }`，不打断短提交。HTTP `POST /api/queue/accept` 返回 202 与 `taskId`，`POST /api/queue/cancel` 取消，`GET /api/tasks` 与 `GET /api/tasks/:id` 查询；SSE 的 `task` 事件推送任务快照，`stats` 事件推送模型调用统计。`partial` / `recovery-required` 保留已落盘结果，客户端不得当普通失败自动重试。旧 `POST /api/scan` 的同步等待语义保留。
- 轻复习可凭稳定 `cardId` 调用 `GET /api/card-evidence`。`retrieveEvidence` 只从已登记笔记的原始字幕归档取命中句，返回 `{ text, seconds, url, term }`，不读校对副本、正文、手写区或个人回顾；无字幕、无归属或无命中时返回空证据和 `reason`。`GET /api/retest` 与 `POST /api/retest/add|answer|clear` 共用本轮内存队列，不改正式排期、连续次数或修订号。
- `retest.js` 只保存卡片定位、题目内容版本、本次加入编号与临时评分。按登记路径合并读取，核对可见性和原卡，不依赖菜单缓存或当天到期列表。移出、彻底删除与外部清理主动撤销，原题被撤掉或内容改变时在下次核对剔除。仍有登记但文件暂时读不到时，保留位置、隐藏题文并允许重试。网页进入、揭晓与切换时重读，作答时服务端再次核对，不把旧操作移交给下一张题。
- 模型调用统计写入 `<stateDir>/usage.json` v1（0600，原子写），按月份、阶段、供应商和模型汇总业务调用数、实际请求数、耗时与输入/输出 Token。没有 usage 返回时记 `usageAvailable:false`，不为拿 usage 重放请求；`GET /api/usage` 读取本月汇总，写统计失败不影响总结或问答。
- 阅读器把笔记双链在本地渲染为按钮。点击已登记笔记或白名单内的生成页时调用 `POST /api/notes/open`，服务端先验证登记路径或生成页，再启动 Obsidian；网页不另存渲染副本，不执行笔记 HTML，不自动加载外部资源。菜单栏的「收录剪贴板链接」只在用户点击时读取一次 `NSPasteboard.general`，校验单个支持的链接后提交 `POST /api/queue/accept`，不传 `force` / `userConfirmed`，不自动轮询或监听剪贴板。

### 知识对照（E4）

- 生成报告期间允许同时评分和重温。切换写入权、清理缺失登记前须等对照结束。报告写入与交接共用串行队列，轮到写入时检查本机权限和学习档案归属，不创建学习事务。

- 知识对照只在当前笔记保存后由用户从阅读页主动触发（`POST /api/knowledge-diff`，body `{ notePath, previousNotePath }`），不进入自动整理、总结提示词或主总结路径；报告是独立产物，不自动回写旧笔记。
- 候选只取同一篇当前笔记的相关笔记视图：`study.knowledgeDiffCandidates(view, hydratedRows(getHistory()))` 与阅读页 `data.links` 共用 `related(view, hydrated).slice(0, 4)`。服务端拒绝不在候选内的旧笔记；只读双方 `managedText`，不读手写区、个人回顾、版本或字幕原文；两侧 managedText 合计超过 60,000 字在调用模型前拒绝。
- 模型只返回候选 `items`。`core/lib/knowledge-diff.js` 做冻结规范化与证据校验：按 Unicode 字形簇映射回 `managedText` 的实际 slice，evidence 只取该原文片段；seconds 只从匹配起点所在原行的 Markdown 时间链接派生（`t` 为数字或数字加 `s`），不使用模型给的 noteId/seconds。relation 四值为 common（共同点）、addition（补充）、disagreement（分歧）、example（例证）。无有效条目时返回 generated:false、reason:"no-evidence" 且不写报告。
- 指纹只依赖双方 `noteId`、`digest(managedText)` 与通过校验并按模型顺序保留的 items，不含 createdAt 或手写区。独立报告写 `<noteRoot>/资料/对照/knowledge-diff-<16位小写hex>.md`（`expectedText:null` 的 create-only 原子写；已存在则读回，按排除 createdAt 的可比内容判 reused 或 409 conflict，不覆盖）。frontmatter 有 type: knowledge-diff、format: 1、createdAt、currentNote、previousNote、knowledgeDiffVersion: 1；正文带双侧 evidence、seconds、explanation、conditions 和「模型归纳，非事实核验」。不写 state、不发 saved、不重建索引、不改任一原笔记。
- `vault-search.js` 有独立的 `知识对照` kind 并在默认搜索跳过，`/api/search` 永不返回；`storage-preview` 只把合法文件名且 frontmatter `type: knowledge-diff` 的报告列入 `counts.knowledgeDiffs`。`/api/notes/open` 只额外放行该目录下文件名匹配 `knowledge-diff-[0-9a-f]{16}.md` 且 frontmatter type: knowledge-diff 的普通文件，未把 `对照` 加进通用生成页目录。阅读页仅在非只读且有相关笔记时显示「知识对照」折叠面板，点击后才请求，界面固定显示「模型归纳，非事实核验」。

### 合集导入（E5）

- B 站多 P 与 YouTube 合集是手动的先预览后入队流程：`POST /api/collection/preview`（body `{url}`）读平台公开元数据，在进程内保存 10 分钟、最多 20 个的临时预览；`GET /api/collection/preview/:id?page=&pageSize=` 分页读取（默认 20、最大 50）。预览不写 state、不调用模型，也不读取笔记正文、字幕或手写区；B 站带 `?p=N` 的输入不缩小范围，始终按 `fetchView.pages` 原序；YouTube 只接受 `new URL` 校验过的 YouTube 域名与合法 `list`，只把规范 playlist URL 交给 yt-dlp。少于 2 项或超过 200 项的合集分别返回 `not-a-collection` / `collection-too-large`，不截断。
- 每一项保留原 index、独立身份（`videoIdentity`，B 站 `bilibili:<BV>:p<n>`）、标题、时长、page/part 与规范 URL；重复身份的后项为 `duplicate` 并带 `duplicateOf`，无有效 id 的项为 `unavailable`。每次翻页现算状态：`new`、已收录的 `collected`（只计有 notePath 且不是 failed/incomplete 的活跃历史）、`removed`、队列中非终态的 `queued` 及重复/不可用；只有 `new` 可入队。队列键复用 `identifyInput` / `seenKey`：B 站 P1 是 `bvid:<BV>`，P2 起才带 `:p<n>`。
- `POST /api/collection/enqueue`（body `{previewId,indexes}`，1–20 个唯一 index）先整批预检：任何一项不是 `new` 就 409 `collection-entry-unavailable` 并列 `blocked`，整批 0 入队；通过后按 index 升序逐个 `enqueueTask`。遇到首个 `queue-full` 立即停，已接受的保留，返回 `{ok:true,acceptedCount,accepted:[{index,identity,title,taskId}],remainingIndexes,stopped}`；剩余只能在用户再次点击「继续导入剩余（M）」时提交，不自动重试或定时补队。任务结果和失败原因沿用 `GET /api/tasks/:id` 与 SSE `task`；「停止继续」只丢本地剩余，不取消已接受的任务。`/api/collection/` 的错误统一为四字段 `{ok:false,code,message,error}`，共享的 400/403/413/415 前置错误也走专用包装；只读模式可预览，enqueue 返回 409 `read-only`。现有 `/api/queue/accept` 与 `/api/scan` 的语义不变。

## 数据流

```
[定时器 15s]
  → observeForeground()
      → 暂停、只读或仅手动模式停止定时采样。进入仅手动时保留启停选择，作废旧观察并清空等待中的自动任务。切回智能或指定作者后按原开关重新开始计数。
      → 采样时菜单栏应用先过滤应用名，每秒用 AX 生成快照，服务读取 5 秒内的 foreground.json
      → 快照不可用：Seen --ax-front 原生 AX 读前台窗口
      → 再失败：Seen --applescript / osascript 读取 active tab {title, url}
      → 再失败：System Events 按前台 PID 读窗口标题与 AXDocument URL
      → 再失败：返回错误（诊断会提示缺少「辅助功能」权限）
  → cleanTitle + extractBvid / extractBangumiEpId / extractDouyinId / extractYoutubeId
  → B 站番剧 ep：resolveBangumiEpisode(ep) 换成 bvid（成功缓存 10 分钟）
  → 去重（state.seen：bvid 优先，其次 <source>:<videoId>）
  → 稳定计数（stablePolls=2）
  → 任务队列（createTaskQueue，最多等待 8 条，自动识别按视频去重）
      → queued → preparing（不持学习档案锁，可取消）；排队提醒仅用于前面有任务的手动扫描，抖音精选除外。自动任务等到分类通过才发开始提醒
  → processTitle() 准备：采集、转写、校对、总结、接地；只生成候选与基准指纹
      → ready-to-commit → committing（studyEditQueue 短串行提交）：重读原文与身份，复核手写区、修订号、写入权；冲突返回 note-changed / recovery-required
      → session.getBilibiliCookieHeader()（yt-dlp 将浏览器 Cookie 写入临时文件，读取后清理）
      → fetchContent() / fetchYoutubeContent()：
          → 先取元数据（标题/简介/标签/分区/categories）
          → 自动模式先跑 metadataNoteGate()：YouTube Music、B 站音乐/娱乐/鬼畜叶子分区无知识标记 → 返回 knowledgeGate=skip，不抓字幕；有标记 → review
          → 非 skip 才抓字幕/弹幕/评论
      → B 站 fetchTranscript() 先取匹配 aid+cid 的字幕，再尝试 yt-dlp 和 Whisper。review 在分类前抓字幕并禁用 Whisper，普通分区在分类通过后抓字幕
      → classify()：LLM JSON → {isCourse, subject, title, keywords, confidence}；isCourse 可为 null
      → classifyNoteDecision()：auto / skip / pending；pending 写入 state.pendingCandidates 并结束，不写笔记
      → 非知识：markSeen，静默
      → proofreadTranscript() 对 AI 字幕、Whisper 和自动字幕按块校对，缓存到 stateDir/proofread。失败块保留原文，相同输入只重试失败块。原始字幕存档保留原文
      → 长字幕按段压缩，再合并纪要。成功片段可复用，缺段停止生成完整正文。同服务备用模型由用户指定
      → summarize()：LLM JSON → {summary, question, answer, keyPoints, reviewCards, concepts, numbers, template, quotes, terms, resources, contentType, typeConfidence, typeReason, contentTypeSource, structureEvidence, tags, discussion, mnemonSummary}
      → groundSummary() 用原始字幕核对原话与数值，结合标题、简介核对实体。无法核对的数字也可能影响摘要、知识点和复习卡片
      → assessNoteQuality() 按核对后的要点、原文依据、问答及校对情况给出复习准备度与扣分原因
      → renderVideoNoteV5()（旧 renderVideoNote 仅保留给 format 4）
      → 检查内容是否退化，重写前保存版本和写入意图，writeVideoNote() 比对原文后写入
       → 写笔记、学习档案、清单与本机缓存；仅 committed 后发 saved、按批次重建索引/手册/总览，mnemon 按偏好启用
```

## 多平台来源

当前支持三类来源：

- **B站**：`bilibili.js` 使用公开接口 + 登录态评论；AI 字幕优先从 `/x/player/wbi/v2` 取（必须校验字幕 URL 含当前 aid+cid，避免 player/v2 在部分登录态下返回最近观看视频的字幕），取不到再用 yt-dlp 读 Chrome Cookie 下载；仍没有字幕时用 yt-dlp 下载音频 + ffmpeg 转 wav + 本地 Whisper 转写，yt-dlp 带 Cookie 失败会自动无 Cookie 重试。每一步失败原因写入 transcript detail，便于诊断。多 P 视频按 page/cid 区分，去重键带 `:p<n>`，字幕缓存按 `<bvid>__<cid>.json`。
- **抖音精选**：`douyin.js` 用无头 Chrome 打开 `douyin.com/jingxuan?modal_id=...`，读取 SSR 的 `RENDER_DATA` 获取标题/作者/标签/统计/视频直链；带 UA/中文 locale/反自动化参数，失败重试一次并区分验证页与作品不存在；ffmpeg 抽音频，本地 `whisper-cli` 转写。只识别 `/jingxuan` 精选入口；普通 `/video/<id>`、用户页不进入处理，`isDouyinJingxuanUrl` 统一判定。结果缓存到 `~/.seen/cache/douyin`（默认 30 天）。
- **YouTube**：`youtube.js` 用本机 yt-dlp `-J` 取元数据（标题/频道/时长/简介/章节/字幕轨道），逐级降级取文本：

  1. 人工字幕：`--write-subs --sub-langs <精确键>`（只请求一条轨道，避免触发 YouTube 429）；
  2. 自动字幕：`--write-auto-subs --sub-langs <精确键>`（实测常被限制，失败即降级）；
  3. 音频兜底：`-f bestaudio` 下载后 ffmpeg 转 16kHz 单声道，本地 `whisper-cli` 转写（中文 `-l zh`、外文 `-l auto`，音频下载需 `--extractor-args "youtube:player_client=tv,web_embedded"`，默认 client 常 403）；
  4. 全都失败：仅元数据，笔记标注「内容依据有限」。

  依赖的外部工具由 `ytdlp.js` / `whisper.js` 统一解析：配置 → PATH → `~/.seen/bin`（或 `~/.seen/models`）→ 常见路径，系统里已装的始终优先。缺失时 yt-dlp、ffmpeg 自动下载（GitHub 失败走镜像；yt-dlp 用官方 `SHA2-256SUMS` 校验，ffmpeg 固定 `b6.1.1` 并用内置 SHA256 校验），Whisper 模型由面板列选项让用户选，whisper-cli 由面板按钮代跑 brew；只有 Chrome 需要用户自行安装。

  结果缓存到 `~/.seen/cache/youtube`（`youtubeCacheDays`，默认 30 天，version 3 包含 `categories`）。旧缓存按需重新读取元数据或重建时间轴。

`source.js` 负责识别平台和视频 ID；`state.seenKey()` 用 `bvid:`（多 P 追加 `:p<n>`）、`douyin:<id>` 或 `youtube:<id>` 去重。B 站番剧 ep 在识别阶段先解析成 bvid，再走同一套 bvid 去重；解析失败时 ep 仍可进入处理，由 `fetchContent` 兜底。抖音只取页面评论/弹幕总数、YouTube 不抓评论，两者的笔记都会明确标注「暂未抓取」。

## 独立运行模式

`server/index.js` 把同一套引擎核心包成一个本地服务：

```
浏览器 http://127.0.0.1:4780
  ├─ GET  /api/status     状态、前台、历史、LLM 健康（?view=menubar 返回精简状态）
  ├─ GET  /api/update     先查 GitHub 发布页，再按需查 API（?force=1 跳过成功缓存）
  ├─ GET  /api/events     SSE：foreground / detected / fetching /
  │                       content / classified / transcript /
  │                       summarizing / summarized / saved / error
  ├─ POST /api/config     启动/暂停轮询、修改轮询间隔
  ├─ POST /api/scan       手动扫描 URL / BV / YouTube 链接
  └─ POST /api/check      前台权限、Obsidian、mnemon、B站、YouTube、LLM 诊断
```

- 学习接口、收录偏好、全文检索和逐题复习见[接口契约](contracts.md#个人学习接口)。完整路由见 `server/index.js`。
- `server/index.js` 构造一个最小的 Cordis Context（`llm` / `tools` / `effect`），调用引擎的 `apply()`，拿回控制器 API（完整清单见 `docs/contracts.md`）。
- `server/llm.js` 把本机 Magpie 网关（`http://127.0.0.1:3425/v1`）适配成流式接口，也支持任意 OpenAI-compatible 服务。
- 多个 Seen 实例共用同一状态目录与 `instance.lock`：启动时先把 owner 写入唯一临时目录，再用 `renameSync` 原子替换/创建锁目录；清理陈旧锁前核对目录 inode/dev，只删除自己的 owner 文件再 `rmdir`，非空目录不删，避免误删其他进程刚创建的新锁；同 PID 重复启动按占用处理。后启动的实例为只读并在状态里说明原因（锁被占用/锁写入失败/旧锁无法清理/状态文件无法读取），停掉占用者后可接管；状态文件本身损坏时需先修复或从备份恢复。
- `web/` 是原生 HTML/CSS/JS 单页，SSE 实时更新；没有构建步骤、没有前端框架。
- API 的 POST 请求使用 `application/json`；浏览器请求须与面板同源，所有 API 请求都校验 `Host` / `Origin` / `Sec-Fetch-Site`，POST 还要求 JSON content-type，防止 DNS rebinding 和跨站调用；服务只允许绑定本机回环地址。本机原生客户端可直接调用。
- B 站字幕缓存写入 `~/.seen/cache/transcripts/<bvid>__<cid>.json`，默认保留 30 天；`force` 扫描会跳过缓存。
- 开机自启用 `scripts/install-launchd.mjs`；双击 `seen.command` 可临时启动。

## 状态文件

### 迁移前的保护与核验

第一批以 [存储重构方案](obsidian-storage-plan.md) 的三个用户操作验收。启动保护覆盖旧库的后台写入和恢复权限后的重试。只读预览覆盖登记、原文、字幕、学习进度和冲突汇总。离线恢复演练覆盖初始档案在空环境的重建及逐项比对。三个步骤都不激活新库写入，不代表已经迁移或已建立跨设备同步。

当前正式格式保持 v2。应用为笔记生成索引之前须确认本机有登记或有可核对的待恢复写入。未知档案、读取不完整或原文与空登记并存时先保护资料。档案使用普通 Markdown 中的 JSON 块，位于配置根目录下的 `资料/学习记录/`，不参与常规搜索、问答或知识页重建。正式恢复在完成校验后提供只读预览，接管写入需明确确认。

#### 初始记录 v1 的范围

`storage-guard.js` 在持锁后核对目录，单独使用无搜索截断的遍历。遇到未完成收录时，检查文件与平台身份，保留已有的同源笔记，完成恢复后再次核对。原文缺失但只有已登记字幕时保留原有修复入口。服务启动时自动生成索引与周报还需要逐篇通过严格身份校验。

`storage-preview.js` 只在主动检查时读取所有原 Markdown。它跳过点开头的目录、文件和 `_备份`，拒绝符号链接和无损解码失败的文件。核对目录、原文、字幕与状态后再次读取以发现检查期间的变化。报告仅反映本机看到的文件，无法证明云端、其他设备或后续的文件变动。

`learning-archive.js` 的输入输出都是内存对象。普通 Markdown 内只放一个固定的 JSON 块。清单 `清单.md` 记录 `version=1`、随机 `libraryId`、`lastSeq=0` 和连续分卷的相对文件名及 SHA-256。初始卷从 `初始记录/001.md` 开始，按完整记录分卷，每卷不超过 256 KiB。此版拒绝未知版本、非零变更序号、多余文件、重复编号、缺卷与未解决的归属。校验摘要用于发现变化，不能证明文件来自可信作者。

| v2 或原文输入 | 演练中的归属与恢复方法 |
|---|---|
| 全部原 Markdown，包括索引、手册、回顾、字幕和手写区 | `file` 只登记库内相对路径与摘要。原文留在原文件，重新解析标题、来源链接、问答、摘要和卡片，保留手写区边界。机器生成的概念解释、章节、模板、校对细节等缓存不作为独立学习历史复制 |
| `subjects`、`videos`、`removed` | 保留组名与时间、每篇的原收录时间、学科、来源 ID 与分 P、相对路径、质量、类型和锁定、标签、概念名、关键词、整篇排期、移出时间。每个文件独立生成随机编号，保留旧 `noteKey`。移出过的条目保留原归属，排除在活动卡组之外 |
| `learning.day/current/seenDay/lastRecent`、`notes` | `library` 保存当日选择，`note` 关联展示、展开、主动重温日期、想法日期、想记住和少看截止日。想法正文只在原笔记 |
| `learning.cards`、`sessions` | `card` 保存随机编号、所属笔记编号与旧题键、排期、修订号、连续次数和标记。`session` 保留逐题评分时间、旧题键、笔记路径与评级。按原顺序还原，禁止重放评分。改题或缺题导致历史失配时阻止通过 |
| `subjectAliases`、`subjectMerge`、`seen` | 保存别名与最近一次合并成员。仅允许明确忽略的平台键或 URL 摘要键，其他浏览记录留在设备。活动笔记的去重键由原文与登记重建 |
| `pendingEdit`、`pendingVideos`、`pendingReviews` | 存在未完成操作时暂停迁移预演，交给原有恢复逻辑处理 |
| `pendingCandidates`、`preferences`、版本历史、`kept` | 待确认材料、收录偏好、过往版本与保留旧稿的原因均留在本机。预览统计当前登记的历史版本与待确认数量 |
| `version`、`tagVocabulary`、`stats`、`failures`、`lastForeground`、`lastTitle`、`lastRunAt`、凭据与设备配置 | 候选用现行 v2 解析器验证。词表、运行统计可重新生成，设备信息、抓取与失败历史不进入档案 |

每次独立预演生成临时编号，退出后丢弃。同一份模拟档案重复恢复沿用档案编号。对账固定同一时刻，比较旧笔记和卡片归属、排期、标记、逐题历史、当日推荐、卡组及周月年统计。初始卷继续使用 v1 编码，日常写入使用下述 v2 清单。

#### 学习档案 v2 与本机缓存

- `learning-journal.js` 将初始卷的校验值作为起点。清单保存库编号、写入设备随机编号、代次、序号、最近确认时间、前序摘要和卷信息。变更按月分卷，每卷至多 256 KiB。每条保存操作摘要、日期、时区与白名单字段的变更，按序核对后直接还原结果。外部改题保留旧题成绩，当前题组只取原文件内的题目。
- `storage-session.js` 串行执行准备、确认与日常写入。新设备只读。先检查当前设备看到的历史是否包含本机已确认的记录，再检查代次与清单摘要。没有分布式锁，不能自动合并两台离线设备产生的分支。笔记移动或身份不明时保留原件并停写。
- `storage-io.js` 只经库适配器操作 Markdown。日常评分核对原题和学习档案，避免扫描全部笔记与字幕。原文整理另行保留本机意图。变更卷读回一致后才更新清单，最后更新绑定与本机缓存。中断后按原值及预期新值续写，第三种内容一律暂停。进度以库内清单为准。
- 启用与交接前备份登记、两份可用快照、已登记的私密历史版本、可见 Markdown 及已有档案。备份在状态目录同级的 `backups/` 下，独立序号文件按清单逐项核验。附件、隐藏目录与 `_备份` 仍须单独保留。用户完成核验后才能接管。旧版批量维护脚本继续拒绝已启用的档案。
- 大变更按 256 KiB 拆成连续 v2 事件（`partId` 派生，保留幂等重放所需的条目），全部构造并通过校验后只调用一次 `io.commit`。写入顺序是变更卷 → 全卷读回复核 → 清单 → 设备绑定 → 本机 `state.json` → 清 pending；任一步中断由 `storage-pending.json` 与 journal 按原值或预期新值续写，出现第三种内容就停写核对。清单确认即成功；仅本机缓存写入失败时，重启从档案恢复，不重跑原操作。
- 同一 `operationId` 的重试按操作类型摘要匹配：`grade` 返回已有进度，其他操作返回 `{ ok:true, repeated:true }`；同一编号配不同摘要直接拒绝。历史 6 元素摘要保留兼容。卡片身份分离 `noteId` / `cardId` / `contentRevision` / `revision`；卡片 ID 仍为 64 位十六进制，重排或空白变化沿用旧成绩，实质改题默认新题，旧历史退出活动卡组。
- 回退没有一键降级入口。切换前失败保留旧模式原状；启用后无新增可从迁移前快照恢复本机状态并停用新写入；已有新增时必须把最新可验证进度转为 v2 可读候选、重新映射旧键并对账，不能只恢复旧 `state.json`。隔离演练用 `previewStorage.rehearsal.v2Compatible` 与 `restoreBaseline` 核对；已启用档案的库，旧版维护命令继续拒绝覆盖。

### 本机状态与缓存

默认文件为 `~/.seen/state/state.json`。未启用学习档案时，此文件保存学习进度。启用后，启动时按库内已提交记录恢复学习进度、笔记登记和移出记录。收录偏好和待确认视频仍从本机读取。

- `seen`：去重表，key 为 `bvid:BV...`（多 P 追加 `:p<n>`）、`douyin:<id>`、`youtube:<id>` 或 `title:归一化标题`
- `subjects`：学科 → { createdAt, updatedAt, videos[] }
- `learning` 保存重温记录、偏好、逐题修订号与答题记录。`preferences` 保存收录方式、作者名单和静音阶段
- `removed` 按路径隐藏笔记。`subjectAliases` 和 `subjectMerge` 记录别名和最近一次合并的原始成员。`kept` 记录保留旧稿的原因及差异。`pendingEdit` 保留未完成的笔记编辑
- `pendingCandidates` 存待确认的视频。`pendingVideos` 和 `pendingReviews` 分别用于笔记写入和旧版整篇评分中断后的恢复
- `failures`：失败计数与冷却
- `stats`：processed / skipped / failed / lastMnemon
- `lastForeground`：最近一次前台检测结果（供 status/check 展示）
- 启动时严格读取：`state.json` 无法读取或结构无效时进入只读（`readOnlyReason: state-unreadable`），保留原文件和知识库索引；写入型维护脚本取得相同目录的实例锁后再读取状态。保存已提交的状态时保留最近两份不同快照，待写入记录单独落盘。

## Obsidian 文件

```
<vault>/视频笔记/            # 根目录，SEEN_NOTE_ROOT 可改名
├── 总览.md                 # 学科维度（AUTO 区块维护）
├── 视频索引.md             # 全部视频索引表（AUTO 区块维护）
├── 概念索引.md             # 概念 → 出现过的笔记（AUTO 区块维护）
├── 标签索引.md             # 标签 → 出现过的笔记（AUTO 区块维护）
├── 笔记/<学科>/<视频标题>.md
└── 资料/
    ├── 手册/<学科>.md
    ├── 概念/<概念名>.md    # 出现 ≥2 篇才建
    ├── 主题/<主题名>.md    # 出现 ≥3 篇才建
    ├── 字幕/<笔记名>.md    # 原始字幕/转写存档，不参与索引
    ├── 回顾/               # 每周回顾、个人回顾、深入回顾及对照阅读，已有文件不覆盖
    └── 对照/               # 知识对照报告（knowledge-diff-*.md），不参与索引与搜索
```

重写笔记前的 .bak 与迁移副本放在 vault 外的 `~/.seen/backups/`。

- 视频笔记：可见中文属性 + 文末 seen-meta（含 title / displayTitle / source / url / author / contentType / quality / format 5 / review 等机器字段；重整理写 contentSource: archive，并用 transcriptOrigin 保留原始字幕来源）+ 摘要 + 动态编号的速览/核心知识点/类型补充/概念与术语表/相关笔记/复习卡片 + 动态编号的附录（完整结构下 07；原话/资源/观众讨论/抓取统计，默认展开）+ 我的补充（顺延，最后一节；不抓封面、不画思维导图）。旧 format 4 笔记不自动改写。
- 学科学习手册：AUTO 区（mindmap + 学习路径 + 视频链接 + 核心概念 + 术语表 + 常见对比 + 待解问题）+ 用户「我的补充」区。
- 手册按登记学科和本次重建范围选取，内容只取可见笔记。移出、删除、外部清理和学科合并后，空学科退出总览，两种布局下已有的对应手册显示「暂无视频」。恢复时重新填入。只核对已知路径，未登记或登记结构异常时不推测归属。空学科和非当前布局一律禁用创建，避免在检查与写入之间把已移走的旧手册建回来。
- 总览：AUTO 区（学科 mindmap + 学科列表 + 最近更新 + 知识库概况）；`flat` 布局下学科手册与笔记同级，`structured` 布局下分到 `笔记/` 与 `资料/手册/`。
- 概念页/主题页：按出现篇数阈值自动建页，只维护 AUTO 区；主题页的相关概念只链接真实存在的概念页。
- 总览、三篇索引、手册、概念页和主题综述共用 `note-sections.js` 校验自动区。初建采用同目录临时文件独占发布，更新时在原子替换之前复核磁盘原文。只替换唯一有效的自动区内部。异常页面原样保留并单独报告，问答在候选排序前和实际取材时均排除异常页。外部编辑器不受拾影队列约束，最终核对和替换之间仍存在极短的竞争窗口。
- 所有 vault 相对路径先由 `vault-path.js` 校验：词法拒绝绝对路径和 `..`，对最深已存在祖先做 realpath、对最终项做 lstat；写操作拒绝符号链接，读允许指向 vault 内部的链接。只处理符号链接，不处理硬链接。
- 服务里的 vault 读写使用 `runVaultTask`：权限守卫 → 串行队列 → 10 秒超时熔断。超时只影响调用方，底层 I/O 仍会占住队列；队列 tail 等底层任务真正 settle 后才放行，`drainVaultQueue` 用于确认排空，超时则保持只读。macOS 的 TCC 没授权「文稿文件夹」时，同步 `open` 会让内核一直挂着，整个事件循环（含 HTTP）跟着卡死——所以权限探测放在子进程里做（`probeVaultAccess`），主进程只读结果。部分独立维护脚本仍使用同步文件操作，尚待迁移。

## 模型服务

优先级：用户保存的设置（`~/.seen/llm.json`）→ 环境变量 → 自动探测本机 Magpie → 未配置。

- 设置由网页「模型」弹窗写入，支持 23 个 OpenAI 兼容供应商预设与自定义 baseURL；
- 启动时 resolveLlmConfig() 决定来源，运行时保存设置通过 updateConfig() 热更新，无需重启；
- apiKey 只存在本机文件（权限 600），接口回显脱敏，日志不记录。

## mnemon 集成（可选，默认关闭）

- 设置页检测本机 mnemon CLI。用户明确开启并保存后才写入记忆库，`SEEN_DISABLE_MNEMON=1` 可强制关闭。
- 使用 `mnemon remember --store default` 写入本地 mnemon 记忆库。
- 内容为精简版（标题/学科/摘要/前 5 条知识点/笔记路径/B站链接），≤800 字。
- 其它使用 mnemon 的工具调用同一 CLI 与 `~/.mnemon/data/default/mnemon.db`，可以检索到同一批记录。
- 写入失败不影响 Obsidian 笔记生成。

## 模块边界

| 模块 | 职责 |
|---|---|
| config.js | 默认配置、vault 自动检测、文件名清洗 |
| state.js | 状态读写、去重、失败冷却 |
| foreground*.js | 跨平台前台窗口读取（优先读菜单栏应用的 AX 快照；空白页时扫描同浏览器其他窗口；多 Chrome 实例按前台 PID 回退 System Events） |
| bilibili.js | URL/bvid/番剧 ep 解析与 B 站内容抓取（含多 P 的 page/part） |
| transcript.js | B 站字幕抓取与缓存、无字幕音频下载 + 本地转写兜底 |
| summary-cache.js | 本机分段和合并缓存，按模型、输入与提示区分，可从原始材料重建 |
| analyze.js | LLM 提示词（model / evidence 双模式）、JSON 解析、总结、发布前润色、无章节视频的时间轴切段 |
| classify-type.js | 结构证据归一、固定决策表、类型置信度档位、模板 traits 派生、补充 H2 选择（纯函数） |
| note-content.js | 内容类型（8 类）、结构字段全量归一与按类型裁剪、可渲染字段顺序、要点时间戳、原话/术语/资源归一、复习准备度 |
| learning.js | 每日重温、跨学科关联、逐题排期与分期统计 |
| study.js | 连接本地状态、卡片、偏好、修复与回顾读写 |
| note-versions.js | 身份核对、卡片解析、内容退化检查、版本存储和校验 |
| note-edits.js | 手写区追加、学科调整与合并、版本恢复、冲突检测和中断恢复 |
| retrieval.js | 本地选段、字幕证据、问答、对照与深入回顾 |
| knowledge-diff.js | 保存后主动触发的双源知识对照：冻结规范化、原文证据/秒数回填、指纹、报告渲染 |
| collection-import.js | 合集导入的纯函数：URL 校验、B 站多 P / YouTube playlist 到条目的原序映射、状态标注、分页与内存预览 |
| review-schedule.js | 兼容旧整篇复习的到期队列与统计，提供本地日期函数 |
| tags.js | 标签归一（学科/主题/概念）、主题词表与包含合并、主题标签合并；类型不写标签，按 contentType 派生索引分区 |
| concept.js | 概念归一、跨笔记关联打分、概念索引 |
| paths.js | 两种目录布局、笔记/手册/字幕/概念页/主题页/知识对照报告相对路径、状态路径重映射 |
| render.js | 三类 Markdown 渲染、结构区块与时间链接、复习卡片、类型字段补丁、Mermaid 转义 |
| vault-access.js | 笔记库权限探针（子进程）、熔断守卫、串行队列、超时保护、drain |
| vault-path.js | vault 内路径校验：realpath + lstat、写拒绝符号链接、安全读/写/列目录/重命名 |
| obsidian.js | vault 路径、原子写、AUTO 区、冲突处理；全部 async 并经 runVaultTask 过守卫 |
| transcript-audit.js | 只读核对 state 与字幕存档的归属、重复、缺失，输出稳定 JSON v1 |
| index-note.js | 视频索引 / 概念索引 / 标签索引的正文生成 |
| transcript-note.js | 字幕存档的渲染与还原（type: transcript，不参与索引） |
| topic-pages.js | 概念页（≥2 篇）与主题综述（≥3 篇）的聚合与渲染 |
| rebuild.js | 按 state 全量重建索引、概念页、主题页、手册与总览 |
| vault-search.js | 笔记库全文搜索（文件名加权 + 正文命中 + 有界问法扩展 + 命中来源）、markdown 文件枚举；`知识对照` kind 默认排除 |
| query-expansion.js | 高置信度本地问法扩展规则；只供全文候选排序，不参与字幕证据 |
| ask.js | 问笔记库：检索结果拼上下文、模型回答与 `[[路径\|标题]]` 引用提取 |
| note-check.js | 笔记结构 / 标签 / 章节时间轴 / 双链的纯函数断言（离线自检与模型回放回归） |
| note-clean.js | 旧笔记清理（去掉 format 2 时代的封面字段与封面图） |
| mnemon.js | CLI 探测与 remember 调用 |
| process-queue.js | 自动识别与显式操作共用的三段式任务队列：去重、限长、可取消、准备/提交分段与任务状态快照 |
| card-parser.js | 卡片纯解析：修复 `std::vector` 与多行 `?` 分隔，保留旧解析器对照与唯一映射 |
| note-meta.js | 文末 `seen-meta` 的纯字符串定位、解析、序列化与补丁；`-->` 安全转义 |
| note-sections.js | 笔记受管区/手写区与复习区的纯字符串切分 |
| subtitle-parse.js | 共用 VTT/SRT 字幕解析器：时间行、标签、滚动去重 |
| timestamps.js | 纯时间码解析与格式化：`mm:ss` 分钟可超过 59，`hh:mm:ss` 分秒限 0–59 |
| learning-archive.js | 学习档案记录编解码、字段白名单、对账与恢复预演（纯内存） |
| learning-journal.js | 学习档案 v2 清单、分卷、操作摘要、幂等与变更推进 |
| storage-guard.js | 启动保护、档案清单和原文登记核对 |
| storage-io.js | 档案 Markdown 适配、pending 续写、原子写与故障点 |
| storage-session.js | 学习档案准备/确认、日常提交、模式、设备与写入权 |
| storage-preview.js | 只读盘点与回退演练；不向界面或命令返回原文；`counts.knowledgeDiffs` |
| index.js | 引擎入口、轮询、编排、内部工具注册 |
