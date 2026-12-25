# 验收清单

> 实施记录（2026-11-12 起按时间追加）。以下为历史验收记录，当前状态以文末最新版本为准；早期测试数字不再更新。

## 自动化

- [x] `cd core && node --test`：38 tests / 38 pass / 0 fail
- [x] 所有 lib 文件 `node --check` 通过
- [x] 实际自动检测：2026-11-12 08:57 检测到 Chrome 中的 B 站视频，08:58 生成笔记

## 本地集成测试（mock LLM + 真实 B 站接口）

- [x] `course_map_scan({ url: "https://www.bilibili.com/video/BV..." })` 生成视频笔记
- [x] 生成学科学习手册 + 课程总览
- [x] 同 bvid 第二次扫描返回 `skipped: true`，不重复生成
- [x] 先按标题扫描、再按 URL 扫描，第二次正确按 bvid 去重
- [x] 视频笔记 frontmatter 含 title/subject/source/bvid/url/author/created/updated/tags
- [x] 学习手册含 `<!-- AUTO:START -->` 与「我的补充」区
- [x] mnemon 临时数据目录写入 + `mnemon recall` 可召回
- [x] AI 字幕抓取：通过 yt-dlp + Chrome Cookie 获取 `ai-zh`，该视频字幕 18,954 字
- [x] 登录态评论：抓取 50 条，`view.stat.reply` 显示全站 12,518 条
- [x] 章节：从 `player/v2` 的 `view_points` 提取 6 个章节
- [x] 长字幕分块压缩：18,954 字字幕经过分块摘要后再生成最终总结
- [x] AI 字幕缓存：同一 bvid 第二次抓取命中 `~/.seen/cache/transcripts`，返回 18,954 字

## 抖音精选

- [x] 识别 `https://www.douyin.com/jingxuan?modal_id=...` 链接（2026-11-17 起普通 `/video/<id>` 不再处理）
- [x] 无头 Chrome 读取 SSR `RENDER_DATA`：标题、作者、标签、播放地址、评论/弹幕总数
- [x] ffmpeg 抽取音频，本地 whisper.cpp `ggml-small` 转写（48 分钟视频约 14,099 字）
- [x] 真实抖音长视频生成笔记：`source: douyin`、`videoId`、`contentSource: whisper`
- [x] 抖音视频笔记包含核心知识点、来源统计、Obsidian 链接
- [x] 字幕/转写缓存命中，第二次扫描不重复下载/转写
- [x] 「诊断」包含 douyin-chrome / douyin-ffmpeg / douyin-whisper 检查，全部通过
- [ ] 抖音评论/弹幕正文尚未抓取，仅显示总数（下一步）
- [ ] 抖音标题/音频路径在不同视频上的稳定性待更多样本验证

## YouTube（2026-11-14）

- [x] `extractYoutubeId` 覆盖 watch / youtu.be / shorts / embed / live / 裸 ID
- [x] `detectSource` 识别 YouTube URL 与「 - YouTube」标题，B站 / 抖音判定不变
- [x] yt-dlp `-J` 取元数据：标题、频道、时长、简介、12 个章节、字幕轨道清单
- [x] 人工字幕：`--sub-langs zh` 精确单条下载 SRT，19 分钟视频 6.5 秒拿到 5,417 字
- [x] 自动字幕：实测 HTTP 429（tv / web_embedded / web_safari 三种 client 均失败），按预期降级
- [x] 音频兜底：`-f bestaudio` + tv client 下载成功，ffmpeg 转 16kHz 单声道，whisper 转写 9 分钟视频 6,178 字（44.5 秒）
- [x] 端到端：`POST /api/scan` 32.6 秒生成 `source: youtube` 笔记，学科自动归到「深度学习」，含 12 个带 `&t=秒s` 的章节链接
- [x] 索引表「来源」列显示 YouTube；笔记含「YouTube 不提供弹幕」提示与 YouTube 来源统计
- [x] 「诊断」新增 yt-dlp / YouTube 网络检查（改用 yt-dlp 真实探测，规避 Node fetch 在本机 TLS 中间人代理下的证书链失败）
- [x] `cd core && node --test`：69 tests / 69 pass
- [x] yt-dlp 自动安装：`node scripts/install-yt-dlp.mjs --force` 下载官方二进制到 `~/.seen/bin/yt-dlp`（37.4MB，2026.10.26），`--version` 校验通过
- [x] 已安装的系统版本优先：机器上有 brew 版时 `findYtDlp` 返回 `/opt/homebrew/bin/yt-dlp`，不会被自动下载的副本覆盖
- [x] 自动安装接入后重跑真实抓取：9.7 秒拿到 5,417 字字幕，行为不变
- [x] `cd core && node --test`：74 tests / 74 pass
- [ ] 会员 / 年龄限制 / 直播视频的失败提示待真实样本验证
- [x] YouTube 评论一期按成本取舍不做：公开评论可用 Data API key 或 yt-dlp --write-comments，但会带限流、超时与输出膨胀，不是技术必须；抖音评论正文同理一期不做（B 站评论保持现状）

## 自动安装（2026-11-14）

- [x] yt-dlp：缺失时从 GitHub releases 下载到 `~/.seen/bin/yt-dlp`（37.4MB），`--version` 校验通过
- [x] ffmpeg：缺失时下载 ffmpeg-static 静态二进制到 `~/.seen/bin/ffmpeg`（45.5MB，arm64），`ffmpeg -version` 输出 6.0
- [x] Whisper 模型下载链路：HF_ENDPOINT → huggingface → hf-mirror 三源实测可用（base 模型 141MB 从 huggingface 直连成功）；后来改为面板选项下载，见下条
- [x] 系统里已装的优先：brew 的 `/opt/homebrew/bin/yt-dlp`、`/opt/homebrew/bin/ffmpeg` 仍被选中，自动下载的副本不覆盖
- [x] whisper-cli 官方无预编译包：诊断面板提供「安装」按钮，服务端代为执行 `brew install whisper.cpp`，进度走 SSE；接口实测返回 202，已装时直接跳过
- [x] Web 诊断从 toast 改为可交互面板：逐项显示 ✓/✕ 与详情，缺 whisper-cli 时出现安装按钮
- [x] 缺转写模型时不再静默下载：面板按推荐力度列出 turbo / small / medium / base，每项带体积与说明，点了才下载（`GET /api/whisper-models`、`POST /api/install/whisper-model`）
- [x] 默认推荐模型改为 large-v3-turbo（1.6GB），`findWhisperModel` 按 turbo → medium → small → base 优先级选已装的最准模型
- [x] 实测 turbo：同一段 9 分钟英文视频，small 44.5 秒 / 6,178 字 → turbo 84.6 秒 / 6,926 字（多 12%，含 `*music*` 段落标记）
- [x] 国内下载通道：GitHub 直连失败自动换镜像（`ghproxy.net` / `gh-proxy.com`，可用 `SEEN_GH_MIRROR` 覆盖，实测两个镜像均可取到 release 文件）；模型走 HF_ENDPOINT → huggingface → hf-mirror
- [x] yt-dlp 下载后 SHA256 校验：实测安装文件 hash 为 `0f922c15…`，与官方 `SHA2-256SUMS` 中 `yt-dlp_macos` 一致；镜像来源校验不通即中止
- [x] 直播聊天回放（`live_chat`）不再被当字幕轨道：真实视频 X3aq_g78tWg 只带 live_chat，修复后直接降级音频
- [x] 分阶段通知：开始整理 / 本地转写（含预计耗时）/ 笔记已生成 / 处理失败四个节点，中间步骤不弹
- [x] 转写进度实测：80 秒音频依次上报 45% → 93% → 99%，面板显示百分比；45 分钟视频预估 15 分钟
- [x] `cd core && node --test`：93 tests / 93 pass

## 独立服务与前端

- [x] `node server/index.js` 启动，默认 `http://127.0.0.1:4780`
- [x] `GET /api/status` 返回状态、前台、历史、LLM 健康
- [x] `POST /api/config` 可启动/暂停轮询、修改轮询间隔（测试 20 秒）
- [x] `GET /api/events` SSE 初始 snapshot 与实时事件正常
- [x] `POST /api/scan` 通过独立服务 + 真实 Magpie LLM + 真实 B 站视频生成笔记（约 3 分钟，含 18,954 字 AI 字幕分块总结）
- [x] 前端页面在 Chrome 加载，无 console 错误；启动/暂停按钮可切换
- [x] 前端页面布局、固定高度滚动、历史总结回显正常
- [x] 界面截图：[docs/ui-preview.jpg](ui-preview.jpg)
- [x] 处理阶段显示实时计时（`已处理 00:45` 样式）
- [x] favicon 已补齐，页面无 404 console 错误
- [x] 实例锁：同时启动两个 Seen 时，后启动的为 `readOnly: true`，不会抢占轮询
- [ ] `scripts/install-launchd.mjs` 未实际安装（避免修改系统登录项，待用户确认）


## Obsidian

- [x] `obsidian-cli list --vault "Obsidian Vault" "课程知识地图"` 能看到学科目录与笔记
- [x] 视频笔记 frontmatter 正确
- [x] 学科学习手册链接到视频笔记
- [x] 课程总览列出学科与视频数
- [ ] Mermaid mindmap 正常渲染（需在 Obsidian 中肉眼确认）

## 行为

- [ ] 重复停留同一视频 2 分钟：无新增笔记、无 LLM 调用
- [ ] 同学科第二个视频：学习手册视频数 +1
- [ ] 新学科视频：新学科目录与学习手册生成
- [x] 前台非浏览器：无动作（未触发处理）
- [x] mnemon：`mnemon recall "视频课程"` 能查到记录
- [ ] 无 mnemon CLI 时笔记仍生成（降级）— 代码路径已实现，待实际拔除 CLI 验证

## 2026-11-13 新增功能验收

- [x] 模型设置：供应商分组（国内/国际/本地/自定义），选预设只填 API Key，自动拉取模型列表，测试连接，保存后立即生效
- [x] Magpie 自动探测：本机有 Magpie 时零配置可用，面板显示来源 magpie
- [x] mnemon 开关：检测到 CLI 自动开、缺失时禁用；默认关闭策略下笔记仍生成
- [x] 知识索引：每次生成笔记后重建 索引.md，AUTO 区外内容不被覆盖
- [x] 每周回顾：手动触发/启动补生成，重复触发返回 skipped，空周不生成
- [x] 完成通知：生成笔记后发 macOS 通知，5 秒去重
- [x] 章节与知识点时间戳：B站笔记带 t= 链接，点击跳回视频
- [x] 设置入口：菜单栏「设置」、模型徽章、#settings 直达三条路径都能打开同一弹窗
- [x] 诊断：全部正常只显示「一切正常」，异常时只列失败项

## 2026-11-15 加工、版式与关联改造验收

- [x] 笔记版式：callout 分区（内容来源 / 一句话总结 / 想回答 / 答案）、视频信息表 + 封面、关键数字表、章节、核心知识点标所属章节、核心概念带 `^concept-xxx`、相关笔记双链带理由、我的补充保护区、抓取统计折叠在 `<details>` 里（真实笔记 290 行全项命中）
- [x] 无章节视频自动切章节：B 站 12 分钟视频切 4 段带 `t=` 链接；YouTube 5:52 无原生章节视频切 4 段带 `t=` 链接；抖音 29.5 分钟视频切 5 段（无时间链接，抖音链接不支持 `t=`）
- [x] 短于 4 分钟不切章节：抖音 3:58 视频实测无「章节」块，符合设计
- [x] 本地转写产出时间戳：whisper `-osrt` 生成 srt，`parseSrtTimed` 还原「[mm:ss] 一句」；`say` 合成音频实测 2.6 秒转完、srt 格式正确
- [x] 概念归一与跨笔记双链：conceptKey 去标点归一 + 别名命中，按「共享概念×2 + 共享关键词」打分取前 5
- [x] 概念索引页与面板概念浏览：`GET /api/concepts` 返回 3 个概念（双向链接 4 / 知识管理 3 / 卡片笔记 1），面板点概念列出跨学科笔记
- [x] 学科手册核心概念门槛：只收出现在 ≥2 篇笔记里的概念，单篇概念不再刷屏
- [x] 知识库按学科分组展示；全文搜索 `GET /api/search` 命中文件名权重 3、正文权重 1
- [x] 两种目录布局与迁移脚本：`flat`（默认）/`structured`，`scripts/migrate-vault.mjs` 默认预演、`--apply` 先备份再移动，并重写笔记里的手册双链与 state.json 里的 notePath（路径不同步会让索引、概念索引、相关笔记全指到旧位置）；假库实测 2 个文件迁移、1 处链接、1 条状态路径全部正确
- [x] 服务自检十二项全绿（平台 / 前台 / vault / state / mnemon / yt-dlp / 抖音 Chrome / ffmpeg / whisper-cli / 模型 / B 站 / YouTube）
- [x] 阶段 5 真实 vault 迁移（用户授权后执行）：17 个文件迁移（12 篇笔记进 `视频笔记/<学科>/`，5 个手册进 `手册/<学科>.md`），备份写入 `_备份/迁移-2026-11-15T00-22-48`，重写笔记内链接 12 个、同步 state 里的 notePath 11 条；面板切到 structured 后索引 11 条链接全部指向新路径；原学科空目录已清理，历史 `.bak` 移入 `_备份/历史副本`

## 2026-11-15 目录结构改为定稿方案

上一节记录的是中间态（根仍叫「课程知识地图」、子目录叫「视频笔记」），按定稿方案再改一次：

- [x] 根目录改名 `课程知识地图` → `视频笔记`；子目录 `视频笔记/` → `笔记/`；手册统一进 `手册/<学科>.md`；`每周回顾/` → `回顾/`
- [x] 根下文件改名：`课程总览.md` → `总览.md`，`索引.md` → `视频索引.md`（避免和 `概念索引.md` 混淆）
- [x] 默认布局改为 structured（`noteRoot: '视频笔记'`、`noteLayout: 'structured'`），`normalizeNoteLayout` 只有显式写 `flat` 才走平铺
- [x] `migrate-vault.mjs` 适配旧结构：识别旧根、旧 `视频笔记/` 内容、扁平学科目录、旧手册名、`每周回顾`；链接替换表同时覆盖双链与路径引用
- [x] 真实 vault 迁移：14 个文件、备份在 `视频笔记/_备份/迁移-2026-11-15T01-06-33`、重写 21 处链接、同步 state 里 11 条 notePath；迁移后结构为 `视频笔记/{总览.md, 视频索引.md, 概念索引.md, 笔记/<学科>/, 手册/, 回顾/, _备份/}`
- [x] 测试 148 项全绿，`npm run check` 通过

## 2026-11-15 标签体系重构

- [x] 四层结构：学科（裸标签）→ 主题（裸标签 2~6 字，上限 4）→ `类型/<8 选 0~2>` → `概念/xxx`；不再拼「视频课程」、平台名、与学科重复的值（平台看 frontmatter 的 `source`）
- [x] 主题由 LLM 在总结那次调用里一并给出（零额外 API 调用），本地只做清洗、去泛化、同篇包含合并（长度差 ≤2 留更长者）、按 conceptKey 去重
- [x] 词表约束：`state.tagVocabulary` 记录主题词出现次数，`buildTagVocabulary` 取前 40 注入提示词，措辞为「能准确概括才复用，不相关不要硬套」
- [x] 真实 vault 12 篇全量 dry-run（0 失败）：`视频课程`/`B站`/`抖音精选`/UP 主名/`全网最全` 等脏值全部消失；Obsidian 三篇收敛到同一组主题（知识管理 · 笔记工具 · 个人知识库 · 效率软件 · 类型/教程）；播客类出现 `类型/播客`，观点类出现 `类型/观点`
- [x] 概念名约束：2~8 字、带括号直接丢弃、单篇上限 6（`概念/仓库（Vault）` 这类值不再出现）
- [x] `标签索引.md` 与视频索引、概念索引一起在每次生成笔记后重建，按学科/主题/类型/概念四类分区列出各自挂载的笔记
- [x] 回填脚本 `node scripts/retag-notes.mjs`：默认预演，预演时同样累加词表（保证预演结果即 apply 结果）；`--apply` 先备份到 `_备份/重打标签-<时间>/` 再写回并重建三篇索引
- [x] 测试 168 项全绿，`npm run check` 通过

## 2026-11-15 历史笔记回填与洁癖收尾

- [x] 真实 vault 12 篇全部回填（备份 `视频笔记/_备份/重打标签-2026-11-15T04-13-38`），脏值清空，每篇 3~5 个主题 + 0~2 个类型
- [x] 发现并补上概念缺口：早期 10 篇的 state 里没有 `concepts` 字段，回填会把 `概念/xxx` 标签一起丢掉；脚本改为「旧标签的 `概念/` 兜底 → 让模型从正文抽 3~6 个概念」（`normalizeConcepts` 过滤泛化词和带括号的值），并把结果写回 `video.concepts`
- [x] 回填结果：12 篇全部有概念，概念索引从 6 个增至 66 个，标签索引 98 个标签且学科/主题/类型/概念四类分区齐全
- [x] 顺手修掉过期表述：`rememberVideo` 改用笔记的四层标签写入记忆库（不再拼「视频课程」）、记忆库内容标题前缀改为【视频笔记】、contracts 的抖音依赖改 `ggml-<model>.bin`、core/README 模块表补 tags/concept/paths/vault-search、空状态文案与 paths/review 注释去掉「课程」「每周回顾」的旧说法
- [x] 测试 168 项全绿，`npm run check` 通过

## 2026-11-15 笔记库权限健壮性（0.3.2）

背景：0.3.1 换包装后菜单栏 app 拉起的服务在 4780 端口 listen 但不 accept，sample 显示主线程 1553/1553 个采样卡在 libsystem_kernel __open（uv_run → uv_fs_open），根因是 vault 在「文稿」文件夹、TCC 未授权时同步 open 永久挂起，把整个事件循环堵死。

- [x] 权限探测放在子进程：probeVaultAccess 用 process.execPath 跑探针脚本做 readdirSync，主进程只读结果，返回 ok / missing / denied / timeout；子进程 8 秒不返回才 SIGKILL（首次访问时 tccd 要现拉授权状态，2.5 秒会误报 timeout；启动探到 timeout 时 4 秒后自动复查一次）
- [x] 熔断守卫：未授权时所有 vault 读写立即抛 VaultBlockedError，保存流程 emit vault-blocked 并返回「笔记没有写入」，不再挂死、也不记入 state.failures
- [x] 全部 vault IO 异步化：obsidian.js 改 node:fs/promises，每个写操作过 runVaultTask（守卫 → 串行队列 → 10 秒超时熔断）；vault-search.js 同步改 async
- [x] 面板提示条 + 一键恢复：顶部红条说明原因和授权路径，点「重新检测」走 POST /api/vault/probe，授权后无需重启；SSE 的 vault / vault-blocked 事件同步更新
- [x] 缺权限时不阻塞其他功能：/api/search 返回 { results: [], blocked: true, hint }，索引与周回顾跳过，/api/status 与 /api/check 照常返回（实测 missing vault 下 status 立即 200、check 11.5 秒完成）
- [x] 队列内不得再调 runVaultTask（会死锁），内部实现全部用裸 fs 版本；测试覆盖守卫状态机、超时熔断、串行队列
- [x] 真实链路 E2E（临时 vault）：B 站 129 秒生成笔记，总览/视频索引/概念索引/标签索引四篇索引与学科手册全部写成功，标签三层结构正常
- [x] 测试 174 项全绿，npm run check 通过


## 2026-11-15 离线自检（note-check + 缓存回放）

背景：模型偶发不稳定（分段回解释文字、正文空串）此前只能靠人工看笔记发现。现在把「笔记该长什么样」变成可执行断言，并用本机缓存离线回放模型用例。

- [x] 新增 `core/lib/note-check.js`：纯函数、不碰文件系统，解析 markdown 后检查版式区块与顺序、四层标签（学科首个、无脏值、主题 2–6 字上限 4、类型枚举、概念 2–8 字上限 6 且与「核心概念」同名并带 `^concept-` 块引用）、章节时间轴（递增、不超时长、B 站/YouTube 带 `t=`、抖音不带）、双链目标、总结与切段结构
- [x] frontmatter 新增 `format: 2` 标记版式版本：旧笔记结构缺失与概念漂移降级为警告，当前格式才算错误（否则历史笔记永远红）
- [x] 新增 `scripts/self-check.mjs`（`npm run self-check`）：只读体检笔记库 + 四篇索引 + 手册 AUTO 区块 + state 的 notePath/标签/学科一致性；真实 vault 实测 12 篇（当前格式 0 / 旧格式 12）、210 条索引双链、6 篇手册、12 条状态，错误 0、警告 22（20 条旧格式缺区块 + 1 条旧笔记概念数超限 + 1 条旧笔记概念与标签不同步）
- [x] `npm run self-check:llm`：用 `~/.seen/cache/` 的分段与总结缓存离线回放，不联网、不写笔记；每个用例跑 3 次，通过率低于 2/3 或出现空结果判失败
- [x] 回放实测（magpie / auto/deepseek-v4.1-flash）：YouTube 分段 3/3（段数 4,5,4，平均 17.7s）、抖音分段 3/3（4,5,5，平均 51.9s）、YouTube 总结 3/3（知识点 9,12,11，平均 122.0s）、抖音总结 3/3（7,5,6，平均 29.4s），合计 12 次 0 失败
- [x] 断言按提示词校正过：keyPoints 上限从 8 改为 20（提示词允许 3~20），question/answer 允许同时为空（纯知识罗列的视频），只查「只填一边」
- [x] 测试 190 项全绿（新增 note-check 15 项、format 1 项），`npm run check` 通过

## 2026-11-16 批次 1：去封面、去思维导图与 format 3

背景：封面图和思维导图占了版式却几乎不产出信息——封面就是视频缩略图，思维导图是把概念再画一遍。视频本身的内容才值得占位置。同时关键数字里混入了「视频总时长 12:19」「弹幕 150 条」这类视频自身参数。

- [x] 视频笔记不再抓封面：删除 bilibili / youtube / douyin 内容对象的 cover 字段（含 B 站 `pic`），渲染层不再写 frontmatter `cover:` 与正文 `![封面]`；手册与总览的 mindmap 保留，视频笔记的 mermaid 思维导图整块删除
- [x] 核心知识点不再标「所属章节」：标题只留 `### 标题 [mm:ss](t=链接)`，章节信息已经在「## 章节」里
- [x] 关键数字精准化：normalizeNumbers 加 META_NUMBER_PATTERN 过滤视频自身参数（时长/体积/分辨率/播放点赞投币收藏/弹幕评论条数/界面分区数），提示词规则同步改为「3~6 个能支撑结论或可直接行动的量化信息，没有合适的给空数组」
- [x] 仅元数据（没有字幕）的视频降级：`contentQuality: "metadata-only"` 时 concepts 与 numbers 一律按空数组处理，笔记不出现「## 关键数字」「## 核心概念」，相关笔记与标签也不再引用编造的概念
- [x] `format: 3`：note-check 的 SECTION_ORDER / REQUIRED_ALWAYS 去掉思维导图，并新增三条回归反查——`legacy-cover`（frontmatter cover 或正文封面图）、`legacy-mindmap`（出现「## 思维导图」）、`legacy-chapter-tag`（出现「所属章节：」），只在当前格式判错，旧笔记不误报
- [x] 旧笔记清理：新增 `core/lib/note-clean.js` 的 stripCover 与 `scripts/strip-cover.mjs`（默认预演，`--apply` 才写并先备份）；真实 vault 预演 23 个 markdown、命中 2 篇，`--apply` 后清理 2 篇（备份 `视频笔记/_备份/去封面-2026-11-15T16-08-05`），全库复查已无 `cover:` 与封面图
- [x] 临时实例 E2E（B 站 BV1qqEj6oEEk，130 秒）：笔记 `format: 3`、无封面/思维导图/所属章节，区块为 视频信息 → 关键数字 → 章节 → 核心知识点 → 核心概念 → 讨论焦点 → 我的补充 → 来源统计；关键数字只剩「1 天左右」「6 级」这类真正有用的量化信息；知识点标题形如 `### 为什么适合 AI 时代 [01:05](…?t=65)`
- [x] 同一实例验元数据版（B 站 BV11RWR64EYy 无字幕）：`contentQuality: "metadata-only"`，笔记里没有「## 关键数字」「## 核心概念」，标签只剩学科 + 3 个主题 + `类型/观点`，没有概念标签
- [x] 测试 195 项全绿（新增 note-clean 3 项、format 3 回归 1 项、元数据降级 1 项），`npm run check` 通过

## 2026-11-16 批次 2：类型模板、要点时间戳、原话/术语/资源与 format 4

背景：不同内容的视频不该套同一张版式。教程需要操作步骤，观点需要论证结构，科普需要机制与证据；同时知识点只有标题带时间不够，具体要点也应能跳回原片。

- [x] 新增 core/lib/note-content.js：8 类 contentType（教程/观点/科普/评测/访谈/播客/纪录/课程/其他），按类型给出模板区块与条数上限；normalizeQuotes 与 normalizeKeyPointPoints 只接受数组，normalizeTerms 按 Unicode 字符数判 2~12 字，超长直接丢弃
- [x] 总结结构升级：SummaryResult 增加 contentType/template/quotes/terms/resources；核心知识点要点从字符串升级为 {text,time}；提示词规则覆盖新字段；contentType 与模板只在有字幕时使用
- [x] 渲染升级：格式 4 按类型渲染 前置条件/操作步骤/课程脉络/练习/论证结构/可质疑之处/机制与证据/常见误解/对比/人物观点/事件时间线；要点与步骤带 t= 时间链接；新增 原话摘录（≤3 条、≤80 字）、术语表（≤8 个）、提到的资源（≤6 个）；frontmatter 增加 contentType 与 quality 1~5
- [x] 编辑润色：config.editorPass（默认关闭，面板「发布前润色」）在总结后多调一次模型，只改表达不新增事实；失败时保留原总结
- [x] 重刷历史：engine.refreshHistory 按 createdAt 倒序用缓存重跑 state 里的视频，跳过去重与失败冷却；POST /api/reprocess 后台执行并广播 refresh-done；工作台「重刷历史」按钮
- [x] note-check 升级为 format 4：SECTION_ORDER 增加模板区块/原话摘录/术语表/提到的资源，parse 返回 contentType/quality，checkSummaryShape 校验 points {text,time}、quotes/terms/resources 上限与术语长度
- [x] 临时实例 E2E（B 站 BV1qqEj6oEEk，约 110 秒）：笔记 `format: 4`、`contentType: "tutorial"`、`quality: 5`，前置条件/操作步骤（8 步均带 t=）/核心知识点（要点带 t=）/原话摘录/术语表/提到的资源全部出现；self-check 该库 1 篇当前格式、错误 0、警告 0
- [x] 测试 208 项全绿（新增 note-content 测试），`npm run check` 通过

## 2026-11-16 批次 3：字幕存档、重整理与搜索来源

背景：重做笔记时不该重新下载/转写；字幕缓存 7 天也太短。字幕原文本身值得留一份，但不应混进索引。

- [x] 字幕存档：有字幕或转写的视频生成笔记时，同时写 `<noteRoot>/资料/字幕/<笔记名>.md`（frontmatter `type: transcript`、`format: 1`、`notePath`；正文「## 带时间戳字幕」「## 纯文本」），不参与视频/概念/标签索引
- [x] 重整理：面板「用存档字幕重新整理」→ `POST /api/resummarize` → `engine.resummarizeNote({ notePath })` 读存档后按 `refresh: true` 重跑；无存档时提示先重刷一次。存档模式只读本地字幕，不重新抓取平台内容、不下载音频、不转写。
- [x] 缓存 30 天：`transcriptCacheDays` 默认从 7 改 30
- [x] 搜索标注来源：`searchVault` 返回 `kind`（视频笔记/字幕/学科手册/概念页/主题综述/周回顾/索引）与 `match`（title/content），面板列出「[kind · 命中文件名/命中正文] 路径」
- [x] 临时实例 E2E（B 站 BV1qqEj6oEEk）：字幕存档生成、frontmatter 与两段正文齐全；历史接口返回 transcriptPath

## 2026-11-16 批次 4：概念页、主题综述、手册与总览升级

背景：概念索引只有一行链接，手册和总览也缺少「怎么学、还缺什么」的视角；重建逻辑散在服务里。

- [x] 概念页：同一概念出现 ≥2 篇时建 `概念/<概念名>.md`（概念释义 / 出现笔记 / 相关概念），只维护 AUTO 区
- [x] 主题综述：同一主题标签出现 ≥3 篇时建 `主题/<主题名>.md`（主题概览 / 视频笔记 / 相关概念）；相关概念只链接真实存在的概念页，避免断链
- [x] 学科手册升级：新增学习路径（按时间顺序）、术语表（跨视频汇总，≤30）、常见对比（≤12）、待解问题（≤12）
- [x] 总览升级：新增最近更新（5 篇）与知识库概况（视频数/学科数/概念数/本周新增）
- [x] 全量重建：新增 core/lib/rebuild.js 的 rebuildKnowledgePages（索引 → 概念页 → 主题页 → 手册 → 总览）与 scripts/maintain-vault.mjs（`--dry-run` 只统计）；engine 暴露 rebuildKnowledgePages，服务每次保存后调用
- [x] 质量可见：`GET /api/quality` 汇总 {total, scored, low}，知识库对 quality ≤2 的笔记出提示，历史卡片显示「质量 N/5」
- [x] 临时实例 E2E（复制真实 vault）：重扫 B 站视频生成 format 4 笔记 + 字幕存档；全量重建生成 6 份手册、3 个主题页、总览与三篇索引；概念页 0（真实历史概念都只出现 1 次，符合 ≥2 门槛）；`GET /api/quality` 返回 {total:12, scored:1, low:[]}
- [x] 测试 219 项全绿（新增 topic-pages 5 项、rebuild 2 项），`npm run check` 通过

## 2026-11-16 批次 5：复习卡片与间隔重复

背景：笔记生成后缺少「什么时候该回看」的机制。把知识点变成可复习的问答，并按间隔重复安排到期日。

- [x] 新增 core/lib/review-schedule.js：REVIEW_RATINGS（again/hard/easy）、LADDER 1/3/7/16/35；initialReview 当天到期；nextReview 实现 again 明天重来并清零、hard 间隔 ×1.5、easy 逐级拉长；collectReviews 返回到期队列与 {total,reviewed,due,averageQuality,subjects} 统计
- [x] 视频笔记新增「## 复习卡片」：一句话问答 + 每个核心知识点的标题与首条要点，格式为 `问题::答案`（兼容 Obsidian Spaced Repetition），最多 5 条；frontmatter 增加 `review` 进度
- [x] 面板「今日复习」卡片：列到期笔记（学科/质量/到期日），三键「忘了 / 模糊 / 记住了」→ `POST /api/reviews`；`GET /api/reviews` 返回队列与统计
- [x] 复习进度双写：state 的 video.review + 笔记 frontmatter 的 review（updateNoteReview 只改这一行，找不到文件返回错误）；重刷笔记时按 bvid/videoId/title 找回旧进度，不重置
- [x] 周回顾升级：新增「## 复习情况」（已复习/待复习、本周优先）与「## 学习统计」（平均质量分、内容类型分布）；只列本周新增笔记的到期项，避免把上周内容带进来
- [x] note-check 的 SECTION_ORDER 在「相关笔记」后加「复习卡片」，旧笔记没有该区块不报错
- [x] 临时实例 E2E（复制真实 vault/state，SEEN_PORT=4817）：GET /api/reviews 返回 12 篇到期（旧笔记无 review 字段，均视为今天到期）；POST /api/reviews 对 GTA6 笔记评 easy 后返回 due 2026-11-17、interval 1、ease 2.6、reps 1，剩余到期 11 篇；该笔记 frontmatter 已写入 review 行
- [x] 测试 227 项全绿（新增 review-schedule 6 项、format 复习卡片 1 项、周回顾 1 项），`npm run check` 通过


## 2026-11-16 批次 6：问笔记库与标签合并

背景：笔记库已经能搜到东西，但用户还需要自己读；标签虽由 LLM 收敛，历史里仍会留下同义写法（如「个人知识管理」和「个人知识库」）。这一批把「检索」升级为「问答」，并给标签一个可操作的合并入口。

- [x] 新增 core/lib/ask.js：buildAskPrompt（只根据笔记回答、每个结论带 `[[路径|标题]]` 引用）、extractCitations（按路径/标题映射回笔记并按出现顺序去重）、answerQuestion（callLlm 生成回答）
- [x] engine.askLibrary：searchVault 取前 8 条，只读视频笔记/概念页/主题综述，最多读 5 篇正文；无命中时返回说明而不是报错；面板「问笔记库」走 POST /api/ask
- [x] tags.js 新增 mergeTagInVideos；obsidian.js 新增 readVaultText / updateNoteTags；engine.renameTag 逐篇改 frontmatter、同步 state 的 video.tags 与 tagVocabulary，最后重建索引；类型/概念/学科标签拒绝合并；面板「标签」浏览 + 合并
- [x] 服务新增 GET /api/tags（buildTagIndex → name/type/count）、POST /api/tags/merge、POST /api/ask
- [x] 临时实例 E2E（复制真实 vault/state，SEEN_PORT=4818）：GET /api/tags 返回 98 个标签；POST /api/ask「Obsidian 的双链和反链有什么区别？」返回 200，答案带 2 条引用并映射回笔记路径；POST /api/tags/merge 把「效率工具」合并到「笔记工具」，changed=4，4 篇笔记 frontmatter 与标签索引同步更新
- [x] 浏览器实测（Playwright）：知识库「标签」展开 23 个主题标签并可选择合并目标；「问笔记库」回答按 Markdown 渲染成标题/列表/加粗，`[[路径|标题]]` 双链变成可点击的 Obsidian 链接，页面无脚本报错
- [x] 测试 233 项全绿（新增 ask 5 项、mergeTagInVideos 1 项），`npm run check` 通过

## 2026-11-16 真实笔记库全量重刷与 0.4.0

背景：批次 1–6 完成后，按用户要求把 12 篇历史笔记一次性重刷到 format 4，并清理旧版留下的重复文件。

- [x] 重刷前备份：`视频笔记/_备份/重刷-2026-11-16T06-31-06-981Z`（含笔记、手册、索引、总览与回顾）
- [x] `POST /api/reprocess` 重刷 12 篇：14:31:39 开始，14:48:29「重刷历史完成：12/12，失败 0」；全部笔记为 `format: 4`
- [x] 重刷后自检：笔记 12 篇（当前格式 12 / 旧格式 0）错误 0 警告 1（YouTube 长视频缓存里没有带时间轴的字幕，缺少章节；重新抓取时 yt-dlp 网络失败，保留原缓存）；索引 201 条双链 / 手册 6 篇 / 状态 12 条 / 路径缺失 0
- [x] 清理旧文件：把旧版同名笔记 `英语播客：我为什么不回美国.md` 与 11 个 `.md.bak-*` 写入操作备份移到 `_备份/重刷-2026-11-16T06-31-06-981Z/旧文件/`，没有删除用户数据
- [x] 字幕存档 11 篇（GTA6 为 metadata-only，无字幕）；`GET /api/quality` 12 篇全部有评分，`GET /api/reviews` 12 篇到期，`GET /api/tags` 93 个标签
- [x] `package.json` 升到 0.4.0，`./scripts/make-release.sh` 产出 `dist/Seen-v0.4.0.dmg`（85M，universal）；安装到 `~/Applications/Seen.app` 后 `/api/status` 返回 200、vault ok、12 篇历史
- [x] 测试 233 项全绿，`npm run check` 通过；修复 `processTitle` 失败分支变量作用域，避免真实错误被 `rawTitle is not defined` 覆盖

## 2026-11-16 平台内容提取改进（B站音频兜底、多P、YouTube 原声、抖音重试）

- [x] B 站无字幕音频兜底：`fetchTranscript` 在字幕为空且未关闭转写时，用 yt-dlp `-f bestaudio` 下载音频、ffmpeg 转 16kHz 单声道、Whisper 转写；失败只返回空并记录 detail，不阻断仅元数据笔记。真实视频 `BV11RWR64EYy`（915 秒、无字幕）直测 230 秒拿到 4,608 字 / 8,024 字带时间轴文本，source=whisper
- [x] B 站多 P 隔离：`fetchContent` 返回 page/part，P2 起标题自动拼「- Pn 分P名」；`seenKey` 用 `bvid:<BV>:p<n>` 去重（前台检测也按 URL 的 p 参数算键），字幕缓存按 `<bvid>__<cid>.json`，state 记录 page/cid。多 P 样本「新概念英语 第一册」的 P2（369 秒）直测 99 秒完成转写；临时库扫描 P2/P3 各生成独立笔记
- [x] 多 P 状态覆盖 bug：`processTitle` 的 `existed` 匹配只比 bvid，P3 会覆盖 P2 的 history 记录；已加 page 比较（`(Number(v.page) || 1) === videoPage`），重扫 P2 后 state 恢复 P2+P3 两条
- [x] YouTube 字幕语言：`parseYoutubeJson` 保留 `language`，`pickYoutubeSubtitle` 先原声语言（自动字幕先找 `<lang>-orig`），人工字幕仍优先自动；单元测试覆盖 ja 原声优先于 en/zh 机翻
- [x] YouTube / 抖音缓存升到 version 2、默认 30 天；YouTube 旧缓存缺 `timedTranscript` 会重建，元数据/字幕刷新失败时可沿用旧转写
- [x] 抖音页面解析加 UA、中文 locale、反自动化参数；首次失败等 800ms 重试一次（第二次 virtual-time-budget 35 秒），验证页 / 作品不存在 / 无可解析数据分别给 captcha / missing / empty 提示；历史抖音链接 E2E 成功生成 format 4 笔记（contentSource whisper、quality 4）
- [x] 临时库 E2E（SEEN_PORT=4821、/tmp/seen-p0-vault、/tmp/seen-p0-state）：B站 GTA6、B站多P P2/P3、抖音各一篇笔记均生成，frontmatter 均为 `format: 4`；自检 4 篇（当前 4 / 旧 0）错误 0 警告 0，索引 73 条双链 / 手册 2 篇 / 状态 4 条 / 路径缺失 0
- [x] 新增 9 项单元测试（transcriptCacheName、buildBilibiliAudioArgs、seenKey 多P、YouTube language/原声优先、Douyin classify/buildChromeArgs、缓存 30 天、buildBiliDisplayTitle），`cd core && node --test` 242 项全绿，`npm run check` 通过
- [x] 一期不抓 YouTube / 抖音评论正文（按成本取舍，非技术必须）；B 站评论保持现状；未改动真实笔记库


## 2026-11-16 服务启动健壮性：Magpie 未就绪不再导致服务退出

背景：重启电脑后菜单栏应用先于 Magpie 网关启动，`resolveLlmConfig` 返回空 model，`resolveConfig` 校验 `model` 必须为 null 或非空字符串时抛错，服务进程直接退出，页面打不开。

- [x] server/index.js 新增 `resolveStartupLlm`：启动时探测不到模型会重试 4 次（每次间隔 1.5 秒），给 Magpie 留出启动时间
- [x] 重试后仍没有模型时，`provider`/`model` 以 null 传给 `resolveConfig`，服务先启动；控制台打印「未检测到可用模型，服务先启动；请在面板「模型」里配置后再使用整理功能」，面板可正常打开并配置模型
- [x] 验证：用 `SEEN_LLM_BASE_URL=http://127.0.0.1:9/v1` 起临时服务（不可达的模型地址），服务正常监听、`GET /api/status` 返回 200、provider/model 均为 null；正常环境启动仍探测到 magpie / auto/deepseek-v4.1-flash
- [x] `cd core && node --test` 242 项全绿，`npm run check` 通过
- [x] `./scripts/make-release.sh` 产出 `dist/Seen-v0.5.1.dmg`（85M，universal）；bundle 内 `server/index.js` 含 `resolveStartupLlm`。安装待用户确认（重装会重置「文稿文件夹」授权）

## 2026-11-16 45 分钟 YouTube 笔记补章节

背景：0.5.0 重刷时《黄仁勋困在网中央｜中美AI的鬼故事讲不下去了》因 yt-dlp 临时断连沿用旧缓存（无 timedTranscript），是唯一一条自检警告。

- [x] 网络恢复后 `POST /api/scan { url, force: true }` 重抓：YouTube 无字幕 → 下载音频 + Whisper 转写，21:04–21:15 完成（约 11 分钟），生成 `format: 4`、`contentSource: "whisper"`、`contentType: "opinion"`、`quality: 5`
- [x] 笔记补上 `## 章节` 5 段（00:00 / 03:09 / 14:34 / 25:56 / 38:10，均带 `t=` 链接）
- [x] 真实库自检：12 篇（当前格式 12 / 旧格式 0）错误 0 警告 0；索引 217 条双链 / 手册 6 篇 / 状态 12 条 / 路径缺失 0

## 2026-11-16 固定代码签名（TCC 授权跨版本保留）

背景：每次重打包 ad-hoc 签名的 cdhash 都会变，macOS TCC 把新包当成新应用，导致「文稿文件夹」权限反复失效。

- [x] 在登录钥匙串创建自签名证书 `Seen Local Signing`（证书类型「代码签名」，2026-11-16 至 2027-11-16）
- [x] `menubar/build.sh` 优先用 `Seen Local Signing` 签名（可用 `SEEN_SIGN_IDENTITY` 覆盖），证书缺失或签名失败时回退 ad-hoc 并打印警告
- [x] 签名验证：`codesign -d -r- menubar/dist/Seen.app` → `designated => identifier "com.zayn0101.seen" and certificate leaf = H"61dd4d0d29a732f49419f2f79df3f0e67713fd7a"`；`codesign --verify --deep --strict` 通过
- [x] 构建验证：`cd menubar && ./build.sh` 输出「已用固定证书签名：Seen Local Signing」
- [x] `package.json` 升到 0.5.2；README/CLAUDE 说明固定签名、首次授权与证书缺失回退
- [x] 安装验证：`dist/Seen-v0.5.2.dmg`（86M）内 app 版本 0.5.2、Authority=Seen Local Signing、DR 为 `identifier "com.zayn0101.seen" and certificate leaf = H"61dd4d0d29a732f49419f2f79df3f0e67713fd7a"`；`codesign --verify --deep --strict` 通过
- [x] 安装到 `~/Applications/Seen.app` 并重启：`GET /api/status` 返回 200，`vault.ok=true`（「文稿文件夹」权限保留），历史笔记 12 篇正常载入

## 2026-11-17 抖音只识别精选

背景：普通抖音视频此前也会进入候选，可能先解析/转写后才判定非课程；产品口径改为只处理抖音精选。

- [x] `isDouyinJingxuanUrl` 只接受 douyin.com / iesdouyin.com 及其子域的 `/jingxuan[/...]`；`/video/<id>`（即使带 `modal_id`）、用户页、搜索页、首页均为 false
- [x] `observeOnce` 对普通抖音视频记录 skip 日志并跳过，不进入 pending；`processTitle` 对非精选链接返回 `code: douyin-not-jingxuan`
- [x] `detectSource` 仍识别抖音平台（用于历史重刷与手动入口），无法识别来源时不再默认当 B 站
- [x] `POST /api/scan` 对 `douyin-not-jingxuan` / `unsupported-source` 返回 400 并带 error；前端普通抖音前台显示「抖音普通视频（不处理）」
- [x] `cd core && node --test`：243 tests / 243 pass（含 URL 真值表）

## 2026-11-17 笔记 + 资料新编排（0.5.3）

背景：用户反馈 vault 顶层目录太多、找不到笔记入口。确定「笔记只放视频笔记，手册/概念/主题/字幕/回顾统一收进资料」；所有写入备份移出 vault 到 `~/.seen/backups`。

- [x] `core/lib/paths.js` 增加 `AUX_DIR='资料'`、`auxRelPath`、`weeklyReviewRelPath`；structured 布局改为 `笔记/<学科>/` + `资料/{手册,概念,主题,字幕,回顾}/`，flat 布局的学科目录与手册保持不变，辅助资料仍在 `资料/`
- [x] `core/lib/obsidian.js` 的 `writeVideoNote` 接受 `backupDir`，重写备份写到 `~/.seen/backups`；`writeWeeklyReview` 走 `weeklyReviewRelPath`
- [x] `core/lib/legacy-refs.js` 把旧 `视频笔记/{手册,回顾,字幕,概念,主题}/…` 与裸 `[[手册/…]]` 引用统一改写到 `视频笔记/资料/…`；`vault-search.js` 识别 `资料/{字幕,手册,概念,主题,回顾}`
- [x] `scripts/migrate-vault.mjs` 支持旧根改名、旧 `视频笔记/<学科>/`、扁平学科目录、根级辅助目录和旧 `每周回顾/`；旧 `_备份/` 整体移到 `~/.seen/backups/旧备份-<时间>/`，旧 `.md.bak-*` 移到 `~/.seen/backups/旧笔记文件-<时间>/`
- [x] 真实 vault 迁移（2026-11-17 18:46–18:47）：25 个辅助文件迁移；27 个旧 `.bak` 与 9 个旧备份快照移出 vault；重写笔记内链接 16 个；迁移后为 `视频笔记/{总览.md,视频索引.md,概念索引.md,标签索引.md,笔记/<6 学科>/,资料/{手册 6,回顾 1,字幕 13,概念 1,主题 4}}`，根下无 `_备份`、无 `.bak`
- [x] 迁移脚本首次执行在 `_备份/历史副本` 的某个 `.bak` 上报 `ENOENT`（该目录已被整体移走）；修复为 `.bak` 扫描跳过 `_备份/` 后重跑成功。再次 dry-run 输出「已经是当前结构，无需迁移」
- [x] `npm run self-check`：笔记 13 篇（当前格式 13 / 旧格式 0）错误 0 警告 0；索引 235 条双链 / 手册 6 篇；状态 13 条 / 路径缺失 0。自检脚本的学科手册识别同步改为 `资料/手册/<学科>.md`（flat 布局按学科路径）
- [x] `node scripts/maintain-vault.mjs`：视频 13 篇、学科 6 个、概念页 1 个、主题页 2 个
- [x] `cd core && node --test`：244 tests / 244 pass；`npm run check` 通过
- [x] `package.json` 升到 0.5.3；`cd menubar && ./build.sh --bundle --arch=universal` 产出 universal app（232M），固定证书 `Seen Local Signing` 签名验证通过；安装到 `~/Applications/Seen.app`（旧 0.5.2 保留备份），启动后 `GET /api/status` 返回 200、vault ok、历史 13 篇，搜索返回新 `笔记/…` 与 `资料/…` 路径

## 2026-11-17 审计修复（codex/project-audit-20261117 → main）

背景：基于 `main` 的 `916b977` 做只读审计，修复有把握的问题，其余列入 `docs/audit-2026-11-17.md` 待审查。

- [x] 实例锁原子化：`core/lib/index.js` 先把 owner 写入唯一临时目录，再用 `renameSync` 原子替换/创建 `instance.lock` 目录；清理陈旧锁前核对目录 inode/dev，只删除自己的 owner 文件再 `rmdir`，非空目录不删，避免误删其他进程刚创建的新锁；同 PID 重复启动按占用处理。拿不到锁进入只读，`getStatus()`/`getConfig()` 带 `readOnlyReason`，状态消息说明原因；新增并发创建、空锁、陈旧 PID、同进程重复获取、inode 竞态与 8 进程跨进程抢锁测试
- [x] 存档重整理离线化：`resummarizeNote` 读 `资料/字幕` 存档后传 `archiveOnly:true` + `prefetchedContent`，不重新抓平台、不下载音频、不转写
- [x] 状态辅助路径归一化：`paths.js` 的 `normalizeAuxRelPath` / `normalizeStateAuxPaths` 在启动时修正旧字幕路径；`scripts/migrate-vault.mjs --state-only` 可单独修状态；`self-check.mjs` 报告字幕路径缺失/遗留
- [x] 保存失败可见：`save()` 返回布尔值，状态保存失败时笔记仍返回但带 `warnings` / `stateSaved:false`；手册、总览、字幕存档失败也收集警告
- [x] 无身份笔记覆盖防护：`writeVideoNote` 的 `trustedLegacy` 只在目标视频身份明确时信任同路径旧笔记；`previousNotePath` 只来自身份匹配的历史记录，避免重刷另一条无身份视频覆盖同名手写笔记；新增回归测试
- [x] 供应链校验：ffmpeg-static 固定 `b6.1.1` 并内置各平台 SHA256；yt-dlp `SHA2-256SUMS` 只从官方取得，任何来源取不到校验值或校验不符都中止；yt-dlp 下载 asset 按平台和 CPU 架构选择（linux arm64 / win32 arm64 / ia32），官方没有可直接安装二进制的平台明确报错；`menubar/build.sh` 用 `SHASUMS256.txt` 校验 Node 运行时
- [x] 搜索可见性：`searchVaultDetailed` 返回 `{results,scanned,skipped,truncated}`；中文用 `Intl.Segmenter('zh')` 分词；`/api/search` 和面板显示截断/跳过提示
- [x] 学科上限：达到 12 个学科且无相似学科归入「未分类」；`resolveSubjectName` 支持 `maxSubjects`
- [x] 本机 API 防护：所有 API 请求始终校验 Host / Origin / Sec-Fetch-Site，POST 还要求 JSON Content-Type；服务只允许绑定本机回环地址，非回环 `SEEN_HOST` 直接拒绝启动；删除 `GET /api/llm/models`，只保留 POST
- [x] `cd core && node --test`：283 tests / 283 pass / 0 fail；`npm run check` 通过
- [x] 未迁移或改写真实笔记与历史字幕，未执行安装或发布

## 2026-11-18 四项待审查事项修复

背景：对 `docs/audit-2026-11-17.md` 的四项待审查事项做只读复核，确认问题后按 v3.4 计划分阶段修复；每个阶段由三个只读子代理对抗审查，意见统一后再进入下一阶段。

- [x] 阶段 1a 路径隔离：新增 `core/lib/vault-path.js`，对最深已存在祖先做 realpath、对最终项做 lstat；写操作拒绝符号链接，读允许 vault 内部链接；`obsidian.js`、`vault-search.js` 的 vault I/O 全部接入；`readTranscriptNote` 支持按 owner 读取 `(字幕-hash)` 副本；`readFrontmatterBvid` 改安全签名
- [x] 阶段 1b 队列超时：`withVaultTimeout` 移到队列外层，队列 tail 等底层任务真正 settle；新增 `drainVaultQueue`，`reprobeVault` 先排空，超时保持只读并返回 `vault-queue-stuck`
- [x] 阶段 2 批量写入：`defaultState` 增加 `pendingVideos` / `pendingReviews`；`processTitle` 写笔记前先落盘 pending，失败即中止；启动按 bvid/page、videoId/source 或 notePath 跨学科恢复，同一身份只保留一条并合并旧记录，歧义保留 pending；`ready` 与 `reprobeVault()` 共用恢复任务，首次权限不足后重新探测成功会补跑；`recordReview` pending 先行并在末次保存失败时恢复；`renameTag` 返回 `partial / changed / remaining / retryable`，`/api/tags/merge` 与 `/api/reviews` 对 partial 返回 200，面板显示警告
- [x] 阶段 3 字幕审计：新增只读 `core/lib/transcript-audit.js` 与 `scripts/audit-transcripts.mjs`（JSON v1），扫描新旧字幕目录，旧路径和无主存档只告警，owner 不匹配/重复/不可读为错误；`self-check` 分级接入；`resummarizeNote` 在新路径缺失时回退旧目录并按 owner 校验
- [x] 阶段 4 构建与安装：`scripts/prune-build-backups.mjs` 默认 dry-run，`--apply --keep N` 才删，拒绝符号链接、目录外路径和非法 keep；`npm run prune:build` 提供入口；`menubar/build.sh` 支持 `SEEN_BUILD_DIR` / `SEEN_DIST_DIR`；`menubar/install-app.sh` 同目录 staging、旧版本备份、普通失败或 INT/TERM/HUP 回滚（SIGKILL/断电不保证）、跨磁盘拒绝；`--install` 改走该脚本；安装备份用 `scripts/prune-install-backups.mjs`（`npm run prune:install`，默认 dry-run，`--apply --keep N` 才删，只处理 `Seen.app.*`，拒绝符号链接和目录外路径）
- [x] `cd core && node --test`：326 tests / 326 pass / 0 fail；`npm run check` 106 个文件通过；`bash -n menubar/build.sh menubar/install-app.sh scripts/make-release.sh` 通过；临时目录实跑 `menubar/build.sh` 成功且真实构建目录未变化
- [x] `node scripts/audit-transcripts.mjs`：真实库 12 条状态、12 份存档，错误 0、警告 12（全部旧字幕路径）；`npm run self-check` 仍因既有内容级 `theme-empty` 退出 1
- [x] 复审追加：`reconcilePendingState` 从笔记回填 summary/question/answer/tags/concepts/quality/review 并重建索引；`normalizeNoteRoot` 统一 `./视频笔记` 等写法，恢复扫描同时支持 structured 与 flat，扫描不完整时保留 pending；`transcript-audit` 交叉核对 state.transcriptPath 与存档 owner（`state-transcript-owner-mismatch`），路径非法或指向字幕目录外报 `state-transcript-invalid` / `state-transcript-outside-archive`，直接读取字幕目录并把外指符号链接报 `archive-dir-unreadable`；`readVaultText` 区分 `vault-unavailable` 与 `not-found`；无 owner 读存档必须 `allowUnowned:true`；`recordReview` 在写入抛错时保留 pending
- [x] 复审追加（audit2-core）：崩溃恢复按身份跨学科合并同一笔记的旧状态记录，优先使用新路径，删除重复并把记录迁到新学科；`ready` 与 `reprobeVault()` 共用恢复任务，首次 `vaultAccess` 超时、重新探测成功后补跑待处理视频；新增 `core/test/reconcile-pending.test.js` 3 项覆盖同路径旧记录、标题/学科变化和 reprobe 补跑
- [x] `cd core && node --test`：348 tests / 348 pass / 0 fail；`npm run check` 109 个文件通过；`git diff --check` 无输出
- [x] 真实库只读验证：`npm run self-check` 13 篇、错误 1（既有 `theme-empty`）、警告 13（12 条旧字幕路径 + 1 条 `chapters-missing`），退出 1；`node scripts/audit-transcripts.mjs` 13 条状态、12 份存档、错误 0、警告 12（全部旧字幕路径）
- [x] 未删除真实构建备份、未安装新 app、未迁移或改写真实笔记

## 2026-11-18 B站字幕/转写与通知修复

背景：40 分钟 B站视频无 UP 主字幕，旧实现仅 46 秒就生成 metadata-only 笔记（简介 0 字、字幕 0 字、quality 1），且用户没有收到任何处理节点通知。

- [x] B站播放器接口改为优先 /x/player/wbi/v2：AI 字幕 URL 必须包含当前 aid + cid，避免部分登录态下 /x/player/v2 返回最近观看视频的字幕地址；字幕 URL 统一补全协议并只接受 https；优先级 ai-zh → zh-Hans/zh-CN/zh → ai-en/en
- [x] B站字幕抓取带 Cookie，失败后 yt-dlp 自动无 Cookie 重试；仍无字幕则下载 bestaudio + ffmpeg + Whisper 本地转写。每一步失败写入 transcript 的 detail/attempts，日志不再静默
- [x] processTitle 记录 bili cookie=ok/none 与 transcript source/detail/length/attempts；transcript 事件带 detail，面板可看出当前来源
- [x] 总结可靠性：LLM 单次超时从 120 秒提高到 300 秒（server/llm.js 同步）；校验要求 summary 非空且不等于标题、keyPoints 至少一项非空；两轮都失败时用字幕 digest 的句子构造 summary 与「内容要点」，不再退化成标题
- [x] 重复笔记防护：writeVideoNote 在 previousNotePath 存在且笔记身份与目标完全一致时沿用旧路径，标题变化不再生成第二篇笔记，也不覆盖身份不明的手写文件
- [x] 通知：菜单栏应用新增 SeenLog，Notifier/EventStream 记录权限状态、SSE 连接、收到 notification 事件、通知投递成功/失败；应用运行时由 UNUserNotificationCenter 投递，独立服务仍用 osascript 兜底
- [x] 临时库端到端：4 万字级 B站音频转写经 POST /api/resummarize 重新总结，5 分 08 秒完成，quality 从 3 升到 5，contentSource=archive、contentType=opinion，含完整 summary/question/answer/关键数字/论证结构/10 个知识点/6 个概念
- [x] 真实库复跑：同一篇 14,437 字字幕存档重新总结，15:44–15:51 完成，笔记 15,990 bytes、quality 5、warnings 空、stateSaved true；未产生第三篇重复笔记
- [x] cd core && node --test：354 tests / 354 pass / 0 fail；npm run check 109 个文件通过
- [x] 删除旧 metadata 孤立笔记后复检：npm run self-check 13 篇（当前格式 13 / 旧格式 0），错误 0、警告 0；索引 239 条双链 / 手册 6 篇，状态 13 条 / 笔记缺失 0 / 字幕缺失 0
- [x] 0.5.3 universal app 重新构建、固定证书签名并安装到 ~/Applications/Seen.app；启动日志显示通知权限 authorized、SSE HTTP 200
- [x] `./scripts/make-release.sh` 产出 `dist/Seen-v0.5.3.dmg`（85M，universal）：挂载校验 app 版本 0.5.3、固定证书签名通过、lipo 为 x86_64 + arm64，bundle 内含 `player/wbi/v2`、`LLM_TIMEOUT_MS = 300000`、`通知：` 日志与 `previousNotePath` 复用逻辑

## 2026-11-18 重整理来源语义修复

背景：用存档字幕重整理后，frontmatter 的 `contentSource` 变成 `archive`，评分与来源提示只认这个字段，导致短人工字幕笔记重整理掉分、来源统计显示「音频转写 0 字」、正文没有来源说明。

- [x] 重整理仍写 `contentSource: "archive"`，同时新增 frontmatter `transcriptOrigin` 保存原始字幕来源（旧笔记没有 `transcriptOrigin` 时从原 `contentSource` 回退；已经是 `archive` 且未记录原始来源的只能标为「更早的字幕存档」）
- [x] 质量分与来源统计标签改用 `transcriptOrigin`；短人工字幕重整理后不会再因为 `archive` 掉 1 分
- [x] 正文新增「内容来源：本地字幕存档（重整理，原文来自 UP 主字幕 / B站 AI 字幕 / YouTube 字幕 / 本地 Whisper 转写）」；抖音、YouTube、B站的来源统计都显示存档字数，不再是 0 字
- [x] 新增回归：`renderVideoNote` 的 archive + up-subtitle 场景（quality 5、frontmatter `transcriptOrigin`、来源提示）；`resummarizeNote` 从旧笔记回填原始来源并保留 5 分
- [x] `cd core && node --test`：356 tests / 356 pass / 0 fail；`npm run check` 109 个文件通过
- [x] README / CLAUDE.md / docs/contracts.md / docs/architecture.md 同步 `transcriptOrigin` 与 archive 评分说明

## 2026-11-18 v0.5.4 发布

- [x] `cd core && node --test`：356 tests / 356 pass / 0 fail；`npm run check` 109 个文件通过；`npm run self-check` 14 篇（当前格式 14 / 旧格式 0），错误 0、警告 0
- [x] 0.5.4 universal app 构建、固定证书签名并安装到 `~/Applications/Seen.app`；启动后 `GET /api/status` 返回 ok、只读关闭、vault ok，菜单栏日志显示通知权限 authorized、SSE HTTP 200
- [x] `./scripts/make-release.sh` 产出 `dist/Seen-v0.5.4.dmg`（85M，universal）：挂载校验 app 版本 0.5.4、固定证书签名通过、lipo 为 x86_64 + arm64，bundle 内含 `transcriptOrigin`
- [x] DMG SHA256：`3aefe14a64d5c4d90772c57c67f555f44cf5bbc8f4c7efa3ef88fbe947965f3d`（`dist/Seen-v0.5.4.dmg.sha256`）

## 2026-11-18 通知排版与串行队列

背景：抖音精选的通知标题是标签页口号「抖音精选电脑版 - 抖音旗下优质视频平台」，平台还单独占一行；另外第一条视频转写期间打开第二条，轮询在等 `processTitle`，第二条不会被观察。

- [x] 通知标题固定为视频标题，副标题为「拾影 · 平台 · 阶段」，平台不再单独占一行；四个节点（开始整理 / 本地转写中 / 笔记已生成 / 处理失败）统一由 `server/notification.js` 的 builder 生成
- [x] 抖音的「开始整理」等 `fetchDouyinContent` 抛出 metadata 事件（缓存命中也发）后再通知，使用页面解析出的真实标题；转写与转写进度事件带 title/author，B站与 YouTube 同步补齐
- [x] 失败与 vault-blocked 事件带 title/source，处理失败通知也能显示视频名而不是「新视频」
- [x] 前台轮询与处理解耦：`core/lib/process-queue.js` 串行队列（同 key 去重、最多 8 条、单条失败不阻断后续、`clear()` 返回清空数量）
- [x] `observeOnce` 只入队不 await `processTitle`；第一条转写时第二条进入队列，前一条结束后自动处理；`stop()` 清空等待队列
- [x] 新增 `core/test/process-queue.test.js`（串行顺序、运行中/等待中去重、失败继续、clear、上限、whenIdle）与 `core/test/notification.test.js`（平台标签、副标题、四个 builder、标题去站点后缀/话题标签）
- [x] 临时服务端到端：用真实抖音缓存重新总结，`server.log` 记录「通知：<视频标题> | 作者：<作者>」与「通知：<视频标题> | 已归入「语言学」」；笔记写入临时库，未碰真实 vault
- [x] `cd core && node --test`：369 tests / 369 pass / 0 fail；`npm run check` 113 个文件通过
- [x] README / CLAUDE.md / docs/architecture.md / docs/contracts.md 同步通知文案与串行队列


## 2026-11-18 v0.5.5 发布

- [x] `cd core && node --test`：369 tests / 369 pass / 0 fail；`npm run check` 113 个文件通过
- [x] 0.5.5 universal app 构建、固定证书签名并安装到 `~/Applications/Seen.app`；`GET /api/status` 返回 ok、只读关闭、vault ok，菜单栏日志显示通知权限 authorized、SSE HTTP 200
- [x] `./scripts/make-release.sh` 产出 `dist/Seen-v0.5.5.dmg`（85M，universal）：挂载校验 app 版本 0.5.5、固定证书签名通过、lipo 为 x86_64 + arm64，bundle 内含 `cleanNotificationTitle` 与 `processQueue`
- [x] DMG SHA256：`88f4d0e80ae01fc82b375f1f83cd5faa1b64d009e762b33abb7f79c150e12feb`（`dist/Seen-v0.5.5.dmg.sha256`）
- [x] 安装备份清理：`npm run prune:install -- --apply --keep 1` 删除两份较旧备份 `Seen.app.20261118-183830`、`Seen.app.20261118-193741`，共释放约 467 MB；保留最新的 0.5.4 安装备份用于回滚


## 2026-11-18 手动检查更新

背景：此前只有启动时被动检查，面板顶部横幅关闭后没有任何入口；用户按提示去找「检查更新」却找不到。

- [x] 服务端新增 `GET /api/update`，支持 `?force=1` 绕过 24 小时缓存；返回当前版本、最新版本、是否有更新、发布页、检查时间与是否禁用
- [x] 侧栏「设置」下新增「更新」按钮（带未读圆点），点击调用 `/api/update?force=1`，按钮显示「检查中」并禁用，结果用 toast 提示；发现新版本时强制重新打开被关闭的顶部提示条
- [x] 临时服务验证：`SEEN_DISABLE_UPDATE_CHECK=1` 时返回 disabled 且 toast 明确提示；正常模式返回 current/latest 0.5.5（当时最新）并提示「已是最新版本」
- [x] 新增 `core/test/server-integration.test.js` 的更新接口测试
- [x] `cd core && node --test`：370 tests / 370 pass / 0 fail；`npm run check` 113 个文件通过
- [x] README / CLAUDE.md 同步手动检查入口


## 2026-11-18 输入框占位居中

背景：添加视频的输入框用 `rows="2"` 的 textarea 撑两行，单行占位文字落在第一行顶部，看起来偏上。

- [x] `#manualUrl` 改为 `rows="1"`，CSS 高度固定为一行（`height: 21px`，与 `line-height: 1.5` × 14px 一致），由外层 flex 垂直居中
- [x] 粘贴多行内容时按 `scrollHeight` 自动增高，最高 96px；清空后回到一行
- [x] Playwright 实测：外框高 50px，输入框高 21px，上下各 14.5px；三行内容增高到 63px
- [x] `cd core && node --test`：370 tests / 370 pass / 0 fail；`npm run check` 113 个文件通过

## 2026-11-25 Codex 分支审查与合并前复验

背景：审查 `codex/project-audit-20261118` 相对 `main` 的三个提交，确认后再合并。

- [x] 复核队列、状态备份/恢复、维护实例锁、迁移/重打标签、菜单栏自检、网页批量与重复笔记交互
- [x] 修复迁移脚本在旧辅助目录为符号链接时越界移动外部文件的问题；迁移前拒绝符号链接并新增回归测试
- [x] 修复用户重命名概念/主题页后被误判退出收录的问题；按 frontmatter 标题识别受管页面，并新增回归测试
- [x] 批量粘贴限制为最多 20 个链接，避免单请求长时间占用
- [x] `cd core && node --test`：391 tests / 391 pass / 0 fail；`npm run check`：117 个文件通过
- [x] `npm run self-check`：14 篇笔记、错误 0、警告 0

## 2026-11-25 v0.5.6 发布

- [x] `cd core && node --test`：391 tests / 391 pass / 0 fail；`npm run check`：117 个文件通过；`npm run self-check`：14 篇笔记、错误 0、警告 0
- [x] 0.5.6 universal app 构建、固定证书签名并安装到 `~/Applications/Seen.app`
- [x] `./scripts/make-release.sh` 产出 `dist/Seen-v0.5.6.dmg`（86M，universal）：挂载校验版本 0.5.6、签名通过、lipo 为 x86_64 + arm64
- [x] DMG SHA256：`521cdf0c5c309bde68038b273857985b2c6d641a9ae1f66223f61a27314a7304`
- [x] GitHub Release 已发布并设为 latest：https://github.com/zayn-0101/seen/releases/tag/v0.5.6

## 2026-11-26 视频笔记 v5 模板

背景：format 4 的模板存在标题重复、属性过多、颜色无层级、概念与术语重复、复习卡片凑数、折叠在 Live Preview 失效等问题。用户在示例笔记上逐项确认后，按 `docs/note-template-v5-plan.md` 分阶段实施，旧 format 4 笔记不自动改写。本节记录 2026-11-26 当时的实施状态；附录在 2026-11-27 改为独立编号并默认展开，见文末两节。

- [x] Phase 1 数据与标题：新增 `core/lib/text.js`（`spaceCjk` / `cleanDisplayTitle`），生成时保留 `originalTitle`、用清洗后的 `displayTitle` 作为文件名与笔记标题；`created` 与 `updated` 分开；新增 `noteTags`（学科 + 主题，写进笔记）与 `allTags`（含类型/概念，供索引与筛选）
- [x] Phase 2 渲染：新增 `renderVideoNoteV5`，可见中文属性 + 文末 `seen-meta`、正文无 H1、`[!abstract] 摘要`（概述/核心问题/核心结论）、动态编号的 `01 速览`～`07 我的补充`、概念与术语合并为两列表格、复习卡片改为 `[!summary]-` 多行卡（问题 / `?` / 答案）、附录统一为可折叠 callout
- [x] Phase 4 校验：`NOTE_FORMAT` 保持 4 供旧版使用，新增 `NOTE_FORMAT_V5 = 5`；`parseNoteMarkdown` 支持中文属性、`seen-meta`、编号 H2/H3、概念表；`checkNoteShape` 对 v5 使用独立区块顺序并跳过 `flashcards`/`review` 控制标签
- [x] 示例 `docs/examples/note-format-v5-sample.md` 通过 v5 解析与结构检查：format 5、7 个主区块、概念表 8 项、结构错误 0
- [x] `core/test/render.test.js` 8 项、`core/test/note-check.test.js` 18 项通过；新增 `core/test/text.test.js` 覆盖标题清洗与中英文空格
- [x] 修复 `checkIndexLinks` 不识别表格中 `\\|` 转义竖线、把路径末尾反斜杠当成目录的问题；新增回归测试
- [x] `cd core && node --test`：403 tests / 402 pass / 1 skipped / 0 fail
- [x] `npm run check`：语法检查通过 121 个文件
- [x] `npm run self-check`：真实库 22 篇，错误 0、警告 3（既有 `chapters-missing`）；索引 395 条双链、状态 22 条
- [x] 文档同步：README、docs/contracts.md、docs/architecture.md、CLAUDE.md、`docs/note-template-v5-plan.md` 已更新为 format 5 口径
- [x] 可选样式 `docs/examples/seen-note.css` 入库，README 说明复制到 vault 后启用；没有 CSS 时正文仍可读
- [ ] 真实 B 站/抖音/YouTube 端到端生成 v5 笔记（需要真实抓取与模型调用）
- [ ] 旧 format 4 笔记迁移脚本（默认预演、`--apply` 才写、写前备份）
- [x] 发布时间已接入：新增 `core/lib/dates.js` 统一归一为 `YYYY-MM-DD`；B 站取 `pubdate`、YouTube 取 `upload_date`/`release_date`/`timestamp`、抖音取 `createTime`；`renderVideoNoteV5` 写入「发布时间」属性与 `seen-meta.publishedAt`；旧缓存缺该字段时保持为空
- [x] 新增 `core/test/dates.test.js` 覆盖 Unix 秒/毫秒、`YYYYMMDD`、ISO 与非法日期；YouTube 与 v5 渲染测试补充 `publishedAt` 断言
- [x] 未改写真实笔记库、未安装应用、未 commit/push

## 2026-11-26 v5 真实 B 站端到端

背景：用真实 B 站视频、真实模型和临时 vault 跑一遍 format 5 生成链路，不写用户正式笔记库、不改 state，验证模板在真实字幕和模型输出下的表现。

- [x] 临时 vault 生成《我们熟悉的那个 3A 游戏时代，可能真的结束了。》：format 5、中文属性、摘要三段、01–06 动态编号、5 张真问答复习卡、附录 callout、我的补充最后、seen-meta 完整
- [x] 发布时间取真实 pubdate 为 2026-11-17；复习卡 callout 与多行卡格式可被 Spaced Repetition 识别
- [x] 结构校验：parseNoteMarkdown + checkNoteShape 返回 0 findings；概念表 11 项，无 3A / DEI 指标之类的重复行
- [x] 端到端暴露并修复：复习卡只有 1 张（提示词新增 3~5 组 reviewCards）、原话全为 00:00（time=0 不再显示假链接）、概念/术语重复（按别名和包含关系去重）、文件名结尾多句号（标题去尾句读）、可质疑之处照抄观众评论（提示词要求针对论证本身）
- [x] 新增 normalizeReviewCards 并兼容旧「问题::答案」；normalizeQuotes 丢弃零时间；cleanDisplayTitle 保留问号/感叹号、只去句读
- [x] cd core && node --test：405 tests / 0 fail（Swift 环境不可用时跳过 1 项菜单栏进程测试）；npm run check：121 个文件通过
- [x] 未写真实笔记库、未迁移旧 format 4、未 commit/push

## 2026-11-26 v5 真实抖音端到端

背景：用真实抖音精选视频（蒙曼《山河表里潼关路》，4:25）在临时 vault 跑 format 5，不写正式库、不改 state。抖音依赖无头 Chrome、ffmpeg、whisper 和本地模型，重点验证平台标题、发布时间与本地转写。

- [x] 生成 `视频笔记/笔记/历史/山河表里潼关路.md`：format 5、中文属性、摘要三段、`01 速览`（6 个带时间关键数字 + 章节）、`02 核心知识点`、`03 常见误解`、`04 核心概念与术语`、`05 复习卡片`（4 张真问答）、`06 我的补充`、附录 callout
- [x] 发布时间取真实 `createTime` 为 `2026-11-05`；字幕为本地 Whisper 转写，抓取统计 1,014 字
- [x] `parseNoteMarkdown` + `checkNoteShape` 返回 0 findings；标题与 displayTitle 均为 `山河表里潼关路`
- [x] 端到端暴露并修复：抖音抓取标题带长简介、分类标题又覆盖一次，导致文件名变成「山河表里潼关路 潼关为关中锁钥……」。新增 `pickOriginalTitle`，优先使用抓取/输入的真实标题，分类标题只兜底，并拦截「原题 + 大段补充」的覆盖；分类提示词禁止补副标题/总结
- [x] `cd core && node --test`：406 tests / 406 pass / 0 fail；`npm run check`：121 个文件通过
- [x] 未写真实笔记库、未迁移旧 format 4、未 commit/push

## 2026-11-26 v5 真实 YouTube 端到端

背景：用真实 YouTube 缓存（TEDx `8S0FDjFBj8o`，5:56，人工字幕）和仅元数据视频（`z4AbijUCoKU`，无字幕）在临时 vault 跑 format 5，验证英文字幕、发布时间和无字幕边界。

- [x] 完整字幕视频生成 `视频笔记/笔记/演讲/How to sound smart in your TEDx Talk.md`：format 5、发布时间 2015-01-15、YouTube 字幕、12 条概念、0 findings；章节、关键数字、操作步骤、核心知识点、复习卡片均带 `t=` 时间链接
- [x] 仅元数据视频只保留 `[!warning] 内容依据有限`、摘要、`01 速览`、`延伸思考`、抓取统计和 `02 我的补充`；不再输出核心知识点、复习卡片、关键数字和概念表
- [x] 修复仅元数据时模型从简介编知识点/复习卡的问题；`<Untitled Chapter 1>` 占位章节在 YouTube 解析和渲染两处都过滤；没有真实评论时讨论区标签从「YouTube 评论」改为「延伸思考」
- [x] 英文长标题截断不再只留第一句：按标点截断过短时退回最近空格，`Give Me 15 Minutes. I'll Teach You 80% of Obsidian` 生成 `Give Me 15 Minutes. I'll Teach You 80%`
- [x] `cd core && node --test`：407 tests / 407 pass / 0 fail；`npm run check`：121 个文件通过；`npm run self-check`：22 篇 0 错误（3 条既有章节警告）
- [x] 未写真实笔记库、未迁移旧 format 4、未 commit/push

## 2026-11-26 v5 正式库迁移

背景：用户确认直接迁移，把正式库 22 篇 format 4 笔记升级为 format 5。迁移前用 `osascript` 退出 Seen，确认实例锁释放；迁移后重启 Seen。原文件与 state 备份在 `~/.seen/backups/v5-2026-11-26T16-23-02`。

- [x] 正式库迁移：22 篇笔记、13 篇改名、40 个文件引用改写；state 的 notePath、transcriptPath、title、originalTitle、displayTitle、noteTags、duration 同步
- [x] 生成 v5 版式：中文属性、文末 seen-meta、无正文 H1、摘要三段、动态编号、概念表、多行复习卡、可折叠附录、我的补充最后
- [x] 修复迁移中暴露的 5 个问题：改名后旧文件未移除（13 组重复）、索引写到 vault 根、字幕存档 owner 未更新、先加空格导致双链无法匹配、self-check 只认可见 type 且把资料页算作笔记
- [x] 正式库校验：`/tmp/verify-migrated-real2-54.mjs` 返回 files 82、videos 22、missing 0、structural 0、linkErrors 0、numbering 0
- [x] 迁移后 `cd core && node --test`：407 tests / 407 pass / 0 fail；`npm run check`：122 个文件通过；`npm run self-check`：22 篇（当前格式 22 / 旧格式 0）错误 0 警告 0
- [x] 用迁移前备份重建临时副本复验：22 篇、22 份字幕、vault 根无 .md、索引旧链接 0，self-check 通过
- [x] Seen 已重启：PID 91739 / 服务 91742，`/api/status` 返回权限正常、轮询运行中、8 个学科
- [x] 未 commit/push

已知小问题：旧笔记迁移后每篇只有 1 张真问答卡（旧的 `H3标题::首条要点` 假卡已过滤）；抓取统计数字没有千分位；少数旧文保留繁体字。
## 2026-11-27 旧笔记补真复习卡

背景：22 篇旧 format 4 笔记迁移到 format 5 后，每篇只剩 1 张真问答卡（旧的 `H3 标题::首条要点` 假卡已过滤）。用户选择批量补卡，不重新下载视频，只基于现有笔记正文生成。

- [x] 新增 `scripts/refill-review-cards.mjs`：默认预演，`--apply` 才写；支持 `--limit` / `--only` / `--cache` / `--refresh`；只替换 `## 0X 复习卡片` 的 `[!summary]-` callout，保留四个附录 callout 和 `## 07 我的补充`
- [x] `core/lib/obsidian.js` 增加 `writeVaultText`，通过 vault 队列原子覆盖写；`core/test/obsidian.test.js` 增加创建、覆盖、读回与空路径测试
- [x] 提示词要求 3~5 组真问答，问题以问号结尾，答案不超过 60 个汉字；过滤「笔记/视频/作者/主播/文中/片中」这类指代材料的元问题
- [x] 卡片正文统一走 `spaceCjk`，与笔记正文的中英文、数字空格保持一致
- [x] 生成结果：22 篇，每篇 4~5 张；问题均为完整问句，答案分别为独立行
- [x] 写前备份：`~/.seen/backups/review-cards-20261127-084019/manifest.json`（首次生成备份在 `review-cards-20261127-083854`）
- [x] 校验：22 篇 format 5、`checkNoteShape` findings 0、每篇 4~5 张卡、`我的补充` 仍是最后一节、四个附录 callout 仍在
- [x] `cd core && node --test`：408 tests / 408 pass / 0 fail；`npm run check`：123 个文件通过；`npm run self-check`：22 篇（当前格式 22 / 旧格式 0）错误 0 警告 0
- [x] 本次补卡改动已本地提交，未 push

已知小问题：部分卡片偏数字型事实；两篇只有 4 张卡（生成时被元问题过滤）；没有把 `reviewCards` 写回 state，刷新或重整理如果不走模型，无法从 state 恢复这些卡。

## 2026-11-27 v0.5.7 发布

- [x] `package.json` 从 0.5.6 升到 0.5.7，提交 `a1ac63e chore: 升版本到 0.5.7`
- [x] `cd core && node --test`：408 项通过，0 失败；`npm run check`：123 个文件通过；`npm run self-check`：22 篇笔记，错误 0，警告 0
- [x] `./scripts/make-release.sh` 产出 `dist/Seen-v0.5.7.dmg`（85M，universal）：版本 0.5.7、固定证书签名通过、内嵌代码含 `renderVideoNoteV5`
- [x] SHA256：`d7d0a6c6de1206c28527f37edd4fc3be6959a23fc8e4d5af15d4c665fea222a3`
- [x] 安装到 `/Applications/Seen.app`，旧版本备份在 `~/.seen/install-backups/Seen.app.20261127-095817`；安装后进程 PID 55884、服务 PID 55901，vault 权限正常
- [x] `git push origin main` 与 tag `v0.5.7` 已推送；GitHub Release 已发布并设为 latest：https://github.com/zayn-0101/seen/releases/tag/v0.5.7
- [x] 本机 `/Applications/Seen.app` 已是 0.5.7，新视频自动整理使用 format 5

## 2026-11-27 附录独立成节

背景：用户发现 `## 06 复习卡片` 下还包含原话摘录、提到的资源、观众讨论、抓取统计四个 callout，而且全部默认折叠。原因是四个 callout 与 `## 07 我的补充` 之间没有新的二级标题，Obsidian 按标题层级把它们归到 06 下。

- [x] `renderVideoNoteV5` 在第一个附录 callout 前输出不编号的 `## 附录`，`我的补充` 仍是最后一个编号区块
- [x] `scripts/migrate-note-format-v5.mjs` 同步输出 `## 附录`，迁移后的旧笔记不再把附录挂在复习卡片下
- [x] `SECTION_ORDER_V5` 在 `复习卡片` 与 `我的补充` 之间加入 `附录`，v5 自检按新区块顺序校验
- [x] `core/test/render.test.js` 与 `core/test/note-check.test.js` 补断言：`## 附录` 位于复习卡片之后、第一个附录 callout 之前；聚焦测试 27/27 通过
- [x] `docs/examples/note-format-v5-sample.md` 加入 `## 附录`
- [x] 正式库 22 篇笔记全部补 `## 附录`，原文备份在 `~/.seen/backups/appendix-heading-2026-11-27T03-36-18-524Z`
- [x] `cd core && node --test`：408 tests / 408 pass / 0 fail；`npm run check`：123 个文件通过；`npm run self-check`：22 篇（当前格式 22 / 旧格式 0）错误 0 警告 0
- [x] 0.5.8 已构建、安装、push 并发布，见下一节

已知取舍（v0.5.8 当时；v0.5.9 已改为参与编号并默认展开，完整结构下为 `07 附录`）：`## 附录` 不参与 01~07 编号，避免附录变成第八个主区块；四个 callout 仍默认折叠，需要展开时点标题。

## 2026-11-27 v0.5.8 发布

背景：附录独立成节完成后，按用户已授权的完整流程升版本、构建、安装、推送并发布。

- [x] `package.json` 升到 0.5.8，与附录修复一起提交 `24fbe70 fix: 附录独立成节`
- [x] 发布前验证：`cd core && node --test` 408 tests / 408 pass / 0 fail；`npm run check` 123 个文件通过；`npm run self-check` 22 篇错误 0 警告 0
- [x] `./scripts/make-release.sh` 产出 `dist/Seen-v0.5.8.dmg`（85M，universal）：版本 0.5.8、固定证书签名通过、内嵌代码含附录渲染逻辑
- [x] DMG SHA256：`e3a1cafe7b0877f1414b6e7ecb5ad7fadce233facfe4dcfcda6be350febd0d36`
- [x] 安装到 `/Applications/Seen.app`，旧版本备份在 `~/.seen/install-backups/Seen.app.20261127-114218`；安装后进程 PID 87801、服务 PID 87817，vault 权限正常、轮询运行中
- [x] `git push origin main`（`4d27475..24fbe70`）与 tag `v0.5.8` 已推送
- [x] GitHub Release 已发布并设为 latest：https://github.com/zayn-0101/seen/releases/tag/v0.5.8 ，资产 `Seen-v0.5.8.dmg` 89,261,194 bytes
- [x] 本机 `/Applications/Seen.app` 已是 0.5.8，新视频自动整理使用带 `## 附录` 的 format 5

## 2026-11-27 附录重编号与展开

背景：用户认为 `06 复习卡片 → 附录 → 07 我的补充` 的结构很怪，附录是正文内容，不需要默认折叠。推荐方案是附录参与编号（完整结构下为 `07 附录`），我的补充顺延为最后一节（完整结构下为 `08`），四个附录 callout 全部展开；用户确认「按你推荐的来」。

- [x] `renderVideoNoteV5` 把附录加入动态编号（完整结构下为 `07 附录`，无相关笔记时为 `06`，再少一个区块时为 `05`）；`我的补充` 顺延为最后一节，仍是最后一块
- [x] 原话摘录、提到的资源、观众讨论/延伸思考、抓取统计四个附录 callout 去掉折叠标记 `-`，默认展开；复习卡片的 `[!summary]-` 仍保持折叠
- [x] 抓取统计只保留字幕、弹幕、评论；YouTube 去掉「章节」统计行，B 站/抖音仍为三行；迁移后又清掉 3 篇 YouTube 笔记里残留的 `> - 章节：N 个`，清理后备份在 `~/.seen/backups/stats-v059-20261127-122605/video-notes.tgz`
- [x] `scripts/migrate-note-format-v5.mjs` 同步把附录改为编号区块、我的补充放在最后并顺延，附录 callout 默认展开，`parseStats` 不再接受「章节」
- [x] `core/test/render.test.js` 更新编号、展开 callout 和顺序断言；聚焦测试 27/27 通过
- [x] 正式库 22 篇笔记按实际区块重编，附录不再无编号：3 篇完整结构为 `07 附录` / `08 我的补充`，13 篇为 `06 附录` / `07 我的补充`，6 篇为 `05 附录` / `06 我的补充`；四个附录 callout 展开；原文备份在 `~/.seen/backups/appendix-v059-20261127-120407/video-notes.tgz`
- [x] `docs/examples/note-format-v5-sample.md` 与 Obsidian 预览副本同步为 07/08 和展开 callout
- [x] README、CLAUDE.md、docs/contracts.md、docs/architecture.md、docs/note-template-v5-plan.md 已改为「附录参与动态编号、默认展开，我的补充最后顺延」
- [x] `cd core && node --test`：408 tests / 408 pass / 0 fail；`npm run check`：123 个文件通过；`npm run self-check`：22 篇（当前格式 22 / 旧格式 0）错误 0 警告 0

已知取舍：复习卡片仍默认折叠，因为卡片是先自测再展开的内容；附录是资料，默认展开。

## 2026-11-27 v0.5.9 发布

背景：附录重编号与展开完成后，按用户「按你推荐的来」和既有完整发布流程升版本、构建、安装、推送并发布。

- [x] `package.json` 升到 0.5.9，与代码、迁移脚本、测试、示例和文档一起提交 `8c7b25f fix: 附录改为 07 并默认展开`
- [x] 发布前验证：`cd core && node --test` 408/408；`npm run check` 123 个文件通过；`npm run self-check` 22 篇（当前格式 22 / 旧格式 0）错误 0 警告 0
- [x] `./scripts/make-release.sh` 产出 `dist/Seen-v0.5.9.dmg`（85M，universal，版本 0.5.9，固定证书签名）
- [x] DMG SHA256：`147d2ef8c69c7718737f5ef1bdfe7f4ea0d7eb6d014cb76441f0dec3bee42772`
- [x] 安装到 `/Applications/Seen.app`，旧版本备份在 `~/.seen/install-backups/Seen.app.20261127-121237`；安装后进程 PID 99884、服务 PID 99913，`/api/status` 返回 ok、vault 正常、8 个学科
- [x] `git push origin main`（`76ee91d..8c7b25f`）与 tag `v0.5.9` 已推送，tag 指向 `8c7b25f`
- [x] GitHub Release 已发布并设为 latest：https://github.com/zayn-0101/seen/releases/tag/v0.5.9 ，资产 `Seen-v0.5.9.dmg` 89,261,206 bytes
- [x] 本机 `/Applications/Seen.app` 已是 0.5.9，后续生成的 format 5 笔记使用动态编号的附录（完整结构下 07）、最后一节我的补充和默认展开的附录 callout

## 2026-11-27 学科手册术语表修复

背景：学科手册的术语表读取 state 里 `video.terms` 的 `brief` 字段，但 state 实际存的是 `definition`，导致术语只有名称、没有解释。

- [x] `core/lib/render.js` 的术语表改为优先读取 `definition`，旧数据没有 `definition` 时回退 `brief`
- [x] `core/test/render.test.js` 增加回归测试，覆盖 `definition` 和 `brief` 回退
- [x] `cd core && node --test`：409 tests / 409 pass / 0 fail；`npm run check`：123 个文件通过；`npm run self-check`：22 篇（当前格式 22 / 旧格式 0）错误 0 警告 0

## 2026-11-27 v0.5.10 发布

背景：术语表修复只在仓库代码里，已安装的 0.5.9 仍用旧渲染器，8 篇学科手册的 119 个术语仍只有名称。按用户确认，升版本、构建、安装、重启重建知识库并发布。

- [x] `package.json` 升到 0.5.10，提交 `f5905b4 chore: release v0.5.10`
- [x] 发布前验证：`cd core && node --test` 409/409；`npm run check` 123 个文件通过；`npm run self-check` 22 篇（当前格式 22 / 旧格式 0）错误 0 警告 0
- [x] `./scripts/make-release.sh` 产出 `dist/Seen-v0.5.10.dmg`（85M，universal，版本 0.5.10，固定证书签名 `Seen Local Signing`）
- [x] DMG SHA256：`b311d39fc3a80b3d616492e2fb44b27a9743ac0691e013c8e816e273259b8d23`
- [x] 安装到 `/Applications/Seen.app`，旧版本备份在 `~/.seen/install-backups/Seen.app.20261127-175826`；安装后进程 PID 6762、服务 PID 6784，`/api/status` 返回 ok、vault 正常、8 个学科
- [x] 重启后启动重建完成：8 篇学科手册共 119 个术语全部补齐解释，`no_explanation=0`；抽样「人工智能」手册首条为 `- **Harness** — 原意「马具」，指把模型与工具连接起来、让模型听懂指令的工作环境。`
- [x] `git push origin main`（`82cc71e..f5905b4`）与 tag `v0.5.10` 已推送，tag 指向 `f5905b4`
- [x] GitHub Release 已发布并设为 latest：https://github.com/zayn-0101/seen/releases/tag/v0.5.10 ，资产 `Seen-v0.5.10.dmg` 89,218,847 bytes

## 2026-11-28 长视频总结密度调整

背景：3A 笔记按旧逻辑重生成后，核心知识点从 12 个主题 / 48 条要点降到 6 个主题 / 14 条要点（核心区 695 字），结构合规但内容明显变薄。原因是 `summarize` 在字幕超过 8,000 字时先压成 8~20 条短句，论证分支被丢掉。用户选择先调提示词密度、只重跑 3A，确认后再批量。

- [x] `core/lib/analyze.js`：长视频（字幕 >8,000 字）总结要求 8~15 个主题、每主题 2~5 条要点，覆盖全片论证、案例和转折；分块阈值从 8,000 字调到 15,000 字，分块 7,000 字、每块 8~16 条并保留 `[mm:ss]`，合并后 20~40 条
- [x] `core/test/analyze.test.js` 新增长/短视频提示词密度断言
- [x] 3A 最终样张：11,096 字、14 个核心主题、61 条要点、79 个时间链接；核心区 6,984 字，旧笔记为 5,936 字 / 核心 2,678 字
- [x] 为恢复时间链接，从缓存重建 4 篇 B 站笔记的带时间戳字幕：DSH 21,730 字、GTA 千亿豪赌 9,395 字、鹤岗 7,614 字、Obsidian 入门 11,035 字
- [x] 批量重生成剩余 21 篇，0 失败；正文 109,997 → 128,752 字（+17%），核心知识点 41,827 → 54,703 字（+31%），时间链接 221 → 463；13 篇变长、8 篇变短
- [x] 2 篇 YouTube 笔记（第二大脑、Give Me 15 Minutes）因缓存无时间轴，重生成后补回旧章节块（9 条 / 8 条）
- [x] 连同 3A，22 篇正文约 139,848 字，核心知识点约 61,687 字
- [x] 22 篇复习进度、笔记创建日期与「我的补充」正文全部保留；22 篇仍为 format 5，旧标记 0
- [x] 备份：`~/.seen/backups/3a-timed-20261128-002648`（3A 笔记与字幕）、`~/.seen/backups/batch-regen-20261128-011110`（全库笔记与 state）
- [x] `cd core && node --test`：410 tests / 410 pass / 0 fail；`npm run check`：123 个文件通过；`npm run self-check`：22 篇（当前格式 22 / 旧格式 0）错误 0 警告 0

已知取舍（v0.5.11 当时）：北京外卖、第二大脑、割裂的 30 帧、中国人不知道「司机」4 篇重生成后正文变短；逐篇读过，主要是旧版过细分支被合并，主要结论和信息点仍在。当时代码仍把带时间轴字幕截到 14,000 字，DSH 这类 20k+ 字长视频的尾部可能没有送入模型；2026-11-28 已修复，见下一节。

## 2026-11-28 v0.5.11 发布

背景：密度调整在仓库代码中完成，正式库 22 篇已重生成；按用户「走」执行完整发布流程。

- [x] `package.json` 升到 0.5.11，与 `analyze.js`、测试、README、CLAUDE.md、模板方案提交 `18072be feat: 提高长视频总结信息密度`
- [x] 发布前验证：`cd core && node --test` 410/410；`npm run check` 123 个文件通过；`npm run self-check` 22 篇 0 错误 0 警告
- [x] `./scripts/make-release.sh` 产出 `dist/Seen-v0.5.11.dmg`（85M，universal，版本 0.5.11，固定证书 `Seen Local Signing`）
- [x] DMG SHA256：`2865be0366a15750730cfb4e4a9bbc26afeef2bc4f00cc09da6a441e6655e52d`
- [x] 安装到 `/Applications/Seen.app`，旧版本备份在 `~/.seen/install-backups/Seen.app.20261128-101345`；安装后进程 PID 40667、服务 PID 40670，`/api/status` 返回 ok、polling true、vault 正常、8 个学科
- [x] 已确认安装包内 `analyze.js` 含新密度规则（`8~15 个主题`）
- [x] `git push origin main` 与 tag `v0.5.11` 已推送，tag 指向 `18072be`
- [x] GitHub Release 已发布并设为 latest：https://github.com/zayn-0101/seen/releases/tag/v0.5.11 ，资产 `Seen-v0.5.11.dmg` 89,262,779 bytes

## 2026-11-28 长字幕完整送入与四篇长笔记重跑

背景：v0.5.11 仍有两条遗留。一是 4 篇笔记重生成后变短；二是 `buildMaterialBlock` 把带时间轴字幕截到 14,000 字，且带时间轴字幕存在时 `summarize` 会绕过 `digestTranscript`，20k+ 字长视频的尾部可能一直没有送进模型。用户要求把遗留一起解决。

- [x] `core/lib/analyze.js` 新增 `MAX_MATERIAL_TRANSCRIPT_CHARS = 28000`，`buildMaterialBlock` 改为按 28,000 字截断；有效字幕不超过 28,000 字时完整送入，超过才分块
- [x] `summarize` 改为用 `timedTranscript || transcript` 判断长视频与分块阈值；分块输入改用带时间轴原文，保留 `[mm:ss]`；分块后清空原始 `timedTranscript`，避免 `buildMaterialBlock` 二次截断
- [x] `digestTranscript` 不再限制 12 块，fallback 上限也提高到 28,000 字，避免超长字幕尾部被静默丢弃
- [x] `core/test/analyze.test.js` 新增两条回归测试：超过 14,000 字但未超过 28,000 字的带时间轴字幕必须完整进入 prompt；超过 28,000 字必须分块并清空原文
- [x] 4 篇带时间轴长笔记用存档字幕重跑：3A 11,096 → 11,454 字（核心 6,969 → 7,488，时间链接 79 → 83，最晚 39:56 / 时长 40:14）；DSH 10,567 → 11,486（核心 5,795 → 7,078，链接 78 → 95，最晚 48:23 / 50:41）；硅谷困在网中央 9,552 → 9,193（核心 5,828 → 5,629，最晚 43:53 / 44:47）；英语播客 4,097 → 4,486（核心 1,242 → 1,623，时长 29:33）
- [x] 4 篇变短笔记（北京外卖、第二大脑、割裂的 30 帧、中国人不知道「司机」）逐篇复核，确认是旧版过细分支被合并，主要结论和信息点仍在，本次不重跑
- [x] `cd core && node --test`：412 tests / 412 pass / 0 fail；`npm run check`：123 个文件通过；`npm run self-check`：22 篇（当前格式 22 / 旧格式 0）错误 0 警告 0；索引 382 条双链
- [x] 备份：`~/.seen/backups/longfix-20261128-105733/`（`video-notes.tgz`、`state.tgz`）
- [x] 2026-11-28 已升版本 0.5.12 并完成发布，见下一节

## 2026-11-28 v0.5.12 发布

背景：长字幕完整送入与 4 篇长笔记重跑已在仓库完成，按用户要求先做文档收尾，再走完整发布流程。

- [x] `package.json` 升到 0.5.12；修复提交 `8cc35de fix: 长字幕完整送入模型`，版本提交 `648eac1 chore: release v0.5.12`
- [x] 发布前验证：`cd core && node --test` 412/412；`npm run check` 123 个文件；`npm run self-check` 22 篇 0 错误 0 警告
- [x] `./scripts/make-release.sh` 产出 `dist/Seen-v0.5.12.dmg`（85M，universal，版本 0.5.12，固定证书 `Seen Local Signing`）
- [x] DMG SHA256：`a77a1ac24d4da30b7246270194a824234ae003797c1dc7810e6959d060cd163b`
- [x] 安装到 `/Applications/Seen.app`，旧版本备份在 `~/.seen/install-backups/Seen.app.20261128-131503`；安装后进程 PID 2074、服务 PID 2107，`/api/status` 返回 ok、polling true、vault 正常、8 个学科
- [x] 已确认安装包内 `analyze.js` 含 `MAX_MATERIAL_TRANSCRIPT_CHARS = 28000`
- [x] `git push origin main`（`9c8311a..648eac1`）与 tag `v0.5.12` 已推送，tag 指向 `648eac1`
- [x] GitHub Release 已发布并设为 latest：https://github.com/zayn-0101/seen/releases/tag/v0.5.12 ，资产 `Seen-v0.5.12.dmg` 89,219,418 bytes

## 2026-11-29 v0.5.13 发布：B 站番剧 ep 单集链接

背景：用户反馈 `https://www.bilibili.com/bangumi/play/ep737919?trackid=...` 没有被识别。平台识别本身正常，问题在 `extractBvid` 只认 BV 号，番剧链接没有 BV，最终 `fetchContent` 返回 `matched:false`，标题回退成 URL。

- [x] 修复提交 `2be2880 fix: 支持 B 站番剧 ep 单集链接`，版本提交 `6806b22 chore: release v0.5.13`
- [x] `core/lib/bilibili.js` 新增 `canonicalBangumiUrl`、`extractBangumiEpId`、`findBangumiEpisode`、`normalizeBangumiEpisode`、`resolveBangumiEpisode`；支持 `/bangumi/play/ep...`、`b23.tv/ep...`、`?ep_id=...` 和裸 `ep...`
- [x] `pickUrl`、`expandShortUrl`、`resolveVideoInput`、`fetchContent` 接入番剧分支：ep → PGC season → bvid/aid/cid，再复用普通视频的字幕、弹幕、评论与转写链路
- [x] 笔记的 `content.url` 保留 bangumi 播放页（去掉 tracking 参数），不改写成 `/video/BV...`；标题、时长、日期、统计优先 `fetchView`，失败时用 PGC 元数据兜底
- [x] 只支持单集 ep；`/bangumi/play/ss...` 季页面包含多集，不猜第一集
- [x] 测试：`core/test/bilibili-url.test.js` 新增 3 条用例；`cd core && node --test` 415/415；`npm run check` 123 个文件；`npm run self-check` 23 篇（当前格式 23 / 旧格式 0）错误 0 警告 0
- [x] 真实链接验证：`matched:true`、`bvid:BV1Xs4y1j76s`、`aid:950151841`、`cid:1030766111`、`title:手机壳的灰色帝国，与背后产业链里的那些小生意人`、`url:https://www.bilibili.com/bangumi/play/ep737919`、时长 598 秒；`b23.tv/ep737919` 同样解析
- [x] `./scripts/make-release.sh` 产出 `dist/Seen-v0.5.13.dmg`（85M，universal，版本 0.5.13，固定证书 `Seen Local Signing`）
- [x] DMG SHA256：`99f14e725c0b33e12a9eeddae5e24b10e5196d36a8055c3f5a82578a61a9e3d2`
- [x] 安装到 `/Applications/Seen.app`，旧版本备份在 `~/.seen/install-backups/Seen.app.20261129-003205`；安装后进程 PID 49307、服务 PID 49315，`codesign --verify --deep --strict` 通过，`/api/status` 返回 ok、polling true、vault 正常
- [x] 安装包内 `fetchContent` 复测 ep737919 返回 `matched:true`、`BV1Xs4y1j76s`、bangumi URL
- [x] `git push origin main`（`ded0a44..6806b22`）与 tag `v0.5.13` 已推送，tag 指向版本提交 `6806b22`
- [x] GitHub Release 已发布并设为 latest：https://github.com/zayn-0101/seen/releases/tag/v0.5.13 ，资产 `Seen-v0.5.13.dmg` 89,221,559 bytes

## 2026-11-29 v0.5.14 发布：B 站番剧 ep 自动检测修复

背景：v0.5.13 只修了手动抓取链路；用户在实际使用中反馈番剧 ep 链接「还是有问题」。排查发现自动检测（前台轮询）仍只认 BV 号，`/bangumi/play/ep...` 页面在 `onBilibili` 分支被静默 return，永远不会进入队列。

- [x] 根因：`core/lib/index.js` 自动检测只调用 `extractBvid`；番剧 ep 没有 BV，随后被「B 站非视频页」判断拦截。
- [x] 修复提交 `7933730 fix: 自动识别 B 站番剧 ep 单集`，版本提交 `36d31de chore: release v0.5.14`
- [x] `core/lib/bilibili.js` 新增 `isBilibiliVideoUrl`：普通 BV 视频或番剧 ep 单集返回 true，`ss` 季页、首页等非视频页返回 false
- [x] `core/lib/index.js` 新增 `resolveBangumiBvid`：自动检测先经 PGC 解析 ep→bvid，成功缓存 10 分钟、失败缓存 60 秒；解析失败时 ep 仍可进入队列，由 `fetchContent` 兜底
- [x] `web/app.js` 前台面板增加 `ep<id>` 标签；README、CLAUDE.md、contracts、architecture、模板方案同步
- [x] 测试：`core/test/bilibili-url.test.js` 新增 `isBilibiliVideoUrl` 用例；`cd core && node --test` 416/416；`npm run check` 123 个文件；`npm run self-check` 23 篇（当前格式 23 / 旧格式 0）错误 0 警告 0
- [x] 真实检测：Chrome 打开 ep 页面并前台停留，`~/.seen/state/poll.log` 出现 `foreground.browser ... id=BV1Xs4y1j76s`；关闭标签后未触发处理
- [x] `./scripts/make-release.sh` 产出 `dist/Seen-v0.5.14.dmg`（85M，universal，版本 0.5.14，固定证书 `Seen Local Signing`）
- [x] DMG SHA256：`4b16735765193161f2740d08f4f9dd8e82b3e4bc894d1111febcd93f64ab1e3b`；大小 89,266,186 bytes
- [x] 安装到 `/Applications/Seen.app`，旧版本备份在 `~/.seen/install-backups/Seen.app.20261129-095317`；安装后进程 PID 72335、服务 PID 72352，`codesign --verify --deep --strict` 通过，`/api/status` 返回 ok、polling true、vault 正常
- [x] 安装包内 `fetchContent` 复测 ep737919：`matched:true`、`BV1Xs4y1j76s`、保留 bangumi 播放页 URL、时长 598 秒
- [x] `git push origin main`（`1355ced..36d31de`）与 tag `v0.5.14` 已推送，tag 指向版本提交 `36d31de`
- [x] GitHub Release 已发布并设为 latest：https://github.com/zayn-0101/seen/releases/tag/v0.5.14 ，资产 `Seen-v0.5.14.dmg` 89,266,186 bytes
## 2026-11-30 v0.5.15 发布：分类判定决策树与置信度

背景：用户反馈笔记「类型」有的不准。原实现由模型在 summarize 时从 8 类里自由选一个，提示词只写「观点评论选 opinion」，没有平台证据、没有置信度、没有回归检查；26 篇里 14 篇被归为观点。手机壳那篇经用户指出后，已按 B 站 PGC 纪录片标记改为纪录。

- [x] 修复提交 `ce88154 fix: 分类按主体判定并记录置信度`，版本提交 `ff3b4ed chore: release v0.5.15`
- [x] `core/lib/analyze.js`：类型判定改成按视频主体走决策树（纪录→教程→访谈→评测→观点→科普→课程→其他）；补充单人播客、影视/作品评论、商业分析、文化评论、事实性辟谣等边界；输出 `contentTypeConfidence` 与 `contentTypeReason`；低于 0.5 归 other；PGC 纪录片强制 documentary
- [x] `core/lib/bilibili.js`：PGC `season type=3` 映射 `genre=documentary`、`category=纪录片`；普通视频 `fetchView` 带 `tname` 分区与 `tid`
- [x] `core/lib/index.js`：类型置信度/依据写入 state 与 v5 seen-meta；存档重整理从笔记元数据或 bangumi URL 补 `genre/category`
- [x] `core/lib/note-content.js`：移除 `盘点→review`、`podcast/播客→interview` 三个宽松别名；纪录片模板保留 `timeline + doubts`；新增置信度/依据归一
- [x] `core/lib/render.js`：v5 seen-meta 记 `genre/contentTypeConfidence/contentTypeReason`；时间线表头改为「节点 / 事件」
- [x] 新增 `scripts/classify-audit.mjs` 与 `docs/audit/type-labels.json`：26 篇固定标签回放字幕存档，支持 `--chars` 采样、`--concurrency` 并发、模型偶发 fallback 重试一次；输出类型、置信度与判定依据
- [x] 全量审计：`node scripts/classify-audit.mjs --run --strict --chars 6000 --concurrency 3`，26 / 26 通过，失败 0，跳过 0
- [x] 测试：`cd core && node --test` 430 tests / 430 pass / 0 fail；`npm run check` 124 个文件通过；`npm run self-check` 26 篇（当前格式 26 / 旧格式 0）错误 0 警告 0，索引 446 条双链、手册 8 篇、状态 26 条无缺失
- [x] `./scripts/make-release.sh` 产出 `dist/Seen-v0.5.15.dmg`（85M，universal，版本 0.5.15，固定证书 `Seen Local Signing`）
- [x] DMG SHA256：`411b7ef2aa21d44b3973c3b6d8c3c6e8979b418c537f53b28dfb41dd36af52dc`；大小 89,244,113 bytes
- [x] 安装到 `/Applications/Seen.app`，旧版本备份在 `~/.seen/install-backups/Seen.app.20261130-014008`；安装后进程 PID 11401、服务 PID 11424，`codesign --verify --deep --strict` 通过，`/api/status` 返回 ok、polling true、vault 正常、8 个学科
- [x] 安装包内 `core/lib/analyze.js` 已确认包含新的决策树、置信度字段与纪录片强制逻辑
- [x] `git push origin main`（`abf8163..ff3b4ed`）与 tag `v0.5.15` 已推送，tag 指向版本提交 `ff3b4ed`
- [x] GitHub Release 已发布并设为 latest：https://github.com/zayn-0101/seen/releases/tag/v0.5.15 ，资产 `Seen-v0.5.15.dmg` 89,244,113 bytes

已知边界：本轮没有做面板里的类型手动下拉，也没有批量重刷旧笔记；北京外卖仍是访谈、司机仍是观点，需要时可用存档字幕单独重整理。审计脚本是开发期回归工具，不参与运行时。

## 2026-11-30 类型判定 v2：模板解耦、可改类型、标签单源

背景：v0.5.15 的类型决策树仍由模型自由判断，26 篇里 14 篇归观点；模板字段又按类型裁剪，类型改错会连带正文结构。本轮把类型判定拆成「结构证据 + 固定决策表」，模板只按真实结构字段渲染，并允许用户在面板改类型、锁定类型。

- [x] 新增 `core/lib/classify-type.js`：8 项结构证据归一、固定决策表、置信度档位、`templateTraits`、`pickSupplement`；纯函数、无 IO
- [x] `core/lib/note-content.js`：新增 `TEMPLATE_FIELDS`（10）、`TEMPLATE_RENDER_ORDER`（6）、`normalizeTemplateAll`、`isContentType`、`contentTypeLabel/DisplayLabel`；`templateSections` 支持 traits，最多 3 个
- [x] `core/lib/analyze.js`：`config.typeClassifier` 支持 `model` / `evidence` 双模式；evidence 模式提示词输出 `structureEvidence`，代码决策表覆盖模型结果；锁定类型优先；model 模式忽略模型自填的 `structureEvidence`，避免它反过来覆盖模型自己的类型；低置信度只改类型与依据，不再清空 template
- [x] `core/lib/render.js`：v5 用 `normalizeTemplateAll` + `templateTraits` 渲染速览，补充 H2 由 `pickSupplement` 独立选择；seen-meta 写 `contentTypeLocked`；新增 `patchNoteTypeMarkdown`
- [x] 类型标签单源：`mergeTags` 不再写 `类型/`，`buildTagIndex` 按 `video.contentType` 建类型分区，`buildHistoryFromState` 读取时丢弃旧类型标签；`retag-notes` 不再请求/写入类型
- [x] 改类型链路：`obsidian.updateNoteType` 只改 frontmatter 类型行与 seen-meta 类型字段（备份、原子写，不碰正文/MANUAL/路径）；`index.setNoteType` 处理 auto/锁定、同篇忙 409、state 保存失败不回滚；`POST /api/note-type`
- [x] 面板：摘要顶部类型下拉（自动 + 8 类），显示「已锁定 · X」/「自动判定 · X」，不显示置信度小数；改类型只更新当前摘要与历史列表，不跳篇；历史列表加类型筛选与 chip
- [x] 锁权威在笔记 seen-meta：重整理/重刷/崩溃恢复都优先读 `contentTypeLocked`，state 只是缓存
- [x] 旧笔记兼容：模板 traits 只从真实结构字段派生，旧笔记可渲染 H3 与现在一致（`docs/audit/note-headings-v0.5.15.json`，35 篇 `h3Diff=0`）；`h2Diff=4` 均为修复空补充区标题，不是回归
- [x] 修复补充区空标题：`pickSupplement` 返回空数组时不再 push 空 H2
- [x] 测试：`cd core && node --test` 446 tests / 446 pass / 0 fail；`npm run check` 126 个文件；`npm run self-check` 35 篇（当前格式 35 / 旧格式 0）错误 0 警告 0，索引 605 条双链 / 手册 10 篇，状态 35 条无缺失
- [x] 阶段 0 基线：v0.5.15 model 分类器 26 条 ×3 轮，26/26、25/26、25/26；失败分别是北京外卖（interview）与汉字文化圈（other），已写入 `docs/audit/baseline-v0.5.15.json`
- [x] 标签冻结：26 条拆 18 train / 8 holdout，5 个陷阱单独标记；北京外卖 expected 放宽为 `documentary|interview`
- [x] evidence 训练集审计：18 条 12 通过 / 6 失败，6 条均为 opinion 被判 science（`explainsMechanism` 过宽）；未达到 17/18 gate，`config.typeClassifier` 默认保持 `model`，evidence 只作为可选实验模式
- [x] 用户 10 行类型抽查（2026-11-30）：10 篇判定全部认可；结论是观点类偏多属于内容分布，不是分类错误，目标定为「稳定 + 可改」，不再追分类准确率；evidence 模式保持关闭的实验选项
- [x] evidence holdout 审计：8 条 6 通过 / 2 失败（汉字文化圈被判课程、3A 被判科普）；训练集与 holdout 均未达 gate，`typeClassifier` 默认保持 `model`，evidence 仅作为可选实验模式，release note 不写「分类变准」

已知边界：改类型不会重写正文；旧 format 4 笔记不支持改类型，返回 `note-format-unsupported`。evidence 分类器当前未达 gate，默认不启用。

## 2026-11-30 v0.5.16 发布：类型判定 v2 与可改类型

- 功能提交 `f831697`，版本提交 `6e917a4`；`main` 推送 `a00a374..6e917a4`，tag `v0.5.16` 已推送。
- 安装包：`dist/Seen-v0.5.16.dmg`（89,225,909 bytes），SHA256 `f960d5e5f65145a38c3508123df14be9148bcc6dfdba8c28997b9b46f4e7b793`。
- 安装：`/Applications/Seen.app` 版本 0.5.16，旧版备份 `~/.seen/install-backups/Seen.app.20261130-124707`；进程 PID 29988 / 服务 30006；`codesign --verify --deep --strict` 通过；`/api/status` ok、polling true、vault ok；`POST /api/note-type` 返回 400（路由存在，空 body 预期）。
- GitHub Release：<https://github.com/zayn-0101/seen/releases/tag/v0.5.16>，资产 `Seen-v0.5.16.dmg` 已上传（state uploaded，digest 与本地 SHA256 一致），已确认为 Latest。
- 发布前验证：`cd core && node --test` 447 tests / 447 pass；`npm run check` 126 个文件；`npm run self-check` 35 篇 0 错误 0 警告。
- 本版不改变默认分类方式（`typeClassifier=model`）；证据模式仍未达 gate，release note 未宣称「分类变准」。

## 2026-11-30 排队通知：前面还有任务时补一条提醒

背景：第一条视频还在转写/总结时打开第二条，第二条会正常入队，但要等第一条结束后才开始处理，期间只有面板事件、没有系统通知，容易以为没识别到。

- [x] `stable` 事件 payload 增加 `queueSize`（含正在处理项）；`processQueue.push` 已有的 `size` 直接透出，不改队列语义
- [x] `server/notification.js` 新增 `buildQueuedNotification`：副标题「拾影 · 平台 · 已加入队列」，正文「前面还有 N 条，处理完会自动开始 / 会按顺序处理」
- [x] `server/index.js` 在 `stable` 且 `queueSize > 1` 时发通知；抖音跳过（前台标题是站点口号，等「开始整理」时才有真实标题）
- [x] 测试：`cd core && node --test` 449 tests / 449 pass / 0 fail；`npm run check` 126 个文件
- [x] 文档：README 通知表新增「已加入队列」行并说明抖音例外；CLAUDE.md 通知节点说明同步

## 2026-11-30 v0.5.17 发布：队列等待通知与文档收尾

- 功能提交 `ef6476c`，文档同步提交 `8c68695`，版本提交 `d2e2430`；`main` 推送 `1004690..d2e2430`，tag `v0.5.17` 已推送。
- 安装包：`dist/Seen-v0.5.17.dmg`（89,274,144 bytes），SHA256 `b72103afcb950226919c325fd6dba28c3f7af16e39122febc9e0912486877860`。
- 安装：`/Applications/Seen.app` 版本 0.5.17，旧版备份 `~/.seen/install-backups/Seen.app.20261130-234617`；主进程 PID 86352；`codesign --verify --deep --strict` 通过；`/api/status` ok、polling true、vault ok；安装包内确认存在 `buildQueuedNotification` 与 `queueSize`。
- GitHub Release：<https://github.com/zayn-0101/seen/releases/tag/v0.5.17>，资产 `Seen-v0.5.17.dmg` 已上传（state uploaded，digest 与本地 SHA256 一致），已确认为 Latest。
- 发布前验证：`cd core && node --test` 449 tests / 449 pass；`npm run check` 126 个文件；`npm run self-check` 37 篇 0 错误 0 警告。
- 文档收尾：修正 README 类型判定默认方式、面板不显示置信度、补 `SEEN_TYPE_CLASSIFIER` 与类型筛选；CLAUDE.md 决策表仅 evidence 生效；CLAUDE.local.md 安装路径改为 `/Applications/Seen.app`；core/README.md 补 `setNoteType`；contracts 修正 template 归一说明；v5 计划与类型判定计划状态行收敛到已完成；architecture 补队列通知与 `structureEvidence`。

## 2026-12-01 自检修正：仅元数据笔记不再判缺核心知识点

背景：v0.5.17 后新增的仅元数据视频笔记（`contentQuality: metadata-only`）按设计不写「## 核心知识点」，但 `note-check.js` 对所有 v5 笔记都要求这一节，导致 `npm run self-check` 在 45 篇上报 4 个 `missing-section` 错误。

- [x] `core/lib/note-check.js`：`contentQuality === 'metadata-only'` 的 v5 笔记只要求「我的补充」，不再要求「核心知识点」；完整笔记的必需区块不变
- [x] `core/test/note-check.test.js`：新增 `v5 metadata-only notes may omit 核心知识点`，确认渲染出的仅元数据笔记通过 `checkNoteShape`
- [x] 文档：`docs/contracts.md` 的 note-check 契约补充同一规则
- [x] 验证：`node --test test/note-check.test.js` 19/19；`npm run self-check` 45 篇（当前格式 45 / 旧格式 0）错误 0 警告 0，索引 710 条双链 / 手册 10 篇，状态 45 条无缺失

## 2026-12-01 v0.5.18 发布：自检修正与清理

- 功能提交 `5edcc6a fix: 自检不再误判仅元数据笔记`，样例清理 `382bcef docs: 删除 v5 示例文件`，版本提交 `eee5129 chore: release v0.5.18`；`main` 推送 `cdb7153..eee5129`，tag `v0.5.18` 已推送。
- 安装包：`dist/Seen-v0.5.18.dmg`（89,293,833 bytes），SHA256 `12cc3a193ef1bfe71c8302e3a512f324e93fa4f8f06695e532ac2e54e2c14263`。
- 安装：`/Applications/Seen.app` 版本 0.5.18，旧版备份 `~/.seen/install-backups/Seen.app.20261201-232337`；主进程 PID 20171 / 服务 20186；`codesign --verify --deep --strict` 通过；安装包 `core/lib/note-check.js` 已含 `metadata-only` 分支；`/api/status` ok、polling true、vault ok。
- GitHub Release：<https://github.com/zayn-0101/seen/releases/tag/v0.5.18>，资产 `Seen-v0.5.18.dmg` 已上传（state uploaded，digest 与本地 SHA256 一致），已确认为 Latest。
- 发布前验证：`cd core && node --test` 450 tests / 450 pass；`npm run check` 126 个文件；`npm run self-check` 48 篇 0 错误 0 警告，索引 740 条双链 / 手册 11 篇。
- 清理：删除 `docs/examples/note-format-v5-sample.md`、Obsidian 预览 `视频笔记/资料/示例/【预览】手机壳的灰色帝国-1129.md`（空目录一并删除），以及本地旧安装包 `Seen-v0.5.15.dmg`、`Seen-v0.5.16.dmg`、`Seen-v0.5.17.dmg`；构建与安装备份各保留 2 份。

## 2026-12-01 重跑 4 篇偏短笔记

- 用已安装的 0.5.18 通过 `POST /api/resummarize` 按字幕存档依次重跑，4 篇均返回 200：北京外卖、Obsidian+AI、割裂的 30 帧、司机。
- 重跑后大小：北京外卖 12,118 字节、Obsidian+AI 9,977 字节、割裂的 30 帧 9,994 字节、司机 9,264 字节；回跑前备份在 `~/.seen/backups/rerun-20261201/`。
- 3A 笔记 `## 05 相关笔记` 与 `[[视频笔记/笔记/游戏产业/GTA 背后的千亿豪赌|GTA 背后的千亿豪赌]]` 仍在；本轮没有重跑 3A，无需再次补回。

## 2026-12-02 v0.5.19 发布：前台空白页多窗口兜底

- 修复提交 `639844c fix: 前台空白页时扫描浏览器其他窗口`，补充提交 `0b4be7d fix: 前台多窗口优先识别番剧并补齐说明`，版本提交 `e342d09 chore: release v0.5.19`；`main` 推送 `e59e437..e342d09`，tag `v0.5.19` 已推送。
- 行为：前台窗口是 `about:blank` 或读不到 active tab 时，AppleScript 扫描同一浏览器所有窗口的 active tab，优先选 B 站普通/番剧、YouTube、抖音视频页；仍没有才回退 System Events。新增 `parseAppleScriptTabs`、`pickAppleScriptTab` 与测试。
- 文档：README 自动检测段、CLAUDE.md 前台窗口规则、docs/contracts.md 的 foreground 契约与说明、docs/architecture.md 模块表、core/README.md 同步。
- 安装包：`dist/Seen-v0.5.19.dmg`（89,270,973 bytes），SHA256 `fca5f8bdfff28a5d7580dcad4c61db53d066087b6e85069921e2b1209c470e79`。
- 安装：`/Applications/Seen.app` 版本 0.5.19，旧版备份 `~/.seen/install-backups/Seen.app.20261202-132652`；主进程 PID 57366 / 服务 57384；`codesign --verify --deep --strict` 通过；安装包 `core/lib/foreground-darwin.js` 已含多窗口函数；`/api/status` 的 `status.ok`、`status.polling`、`status.vault.ok` 均为 true。
- GitHub Release：<https://github.com/zayn-0101/seen/releases/tag/v0.5.19>，资产 `Seen-v0.5.19.dmg` 已上传（state uploaded，digest 与本地 SHA256 一致），已确认为 Latest。
- 发布前验证：`cd core && node --test` 452 tests / 452 pass；`npm run check` 126 个文件；`npm run self-check` 49 篇 0 错误 0 警告。
- 备注：安装前约 13:24 开始的一条「这编剧的逻辑思维是不是有什么毛病？」识别事件因重启中断，重启后 state 无 pending/failures，未生成笔记；没有自动补跑，避免误处理用户未确认的视频。

## 2026-12-02 v0.5.20 发布：排除 YouTube Shorts 与删除笔记残留清理

- 功能提交 98f55f3 feat: 排除 YouTube Shorts 识别，文档提交 b579146 docs: 补充 YouTube Shorts 自动检测说明，版本提交 6bd3b3a chore: release v0.5.20；main 推送 6d02c37..6bd3b3a，tag v0.5.20 已推送。
- 行为：前台识别到 youtube.com/shorts/<id> 直接 skip；手动粘贴返回 400，code youtube-shorts；历史重刷和存档重整仍允许维护已有笔记；watch?v= 与 youtu.be 无法仅凭 URL 区分 Shorts，仍按普通视频处理。
- 清理：用户手动删除的「喬丹同樣的動作放到普通人身上，為什麼完全做不到？」残留已清掉。按用户要求不保留删除备份；state 删除 1 条视频记录、1 个 seen 键和空的体育学科桶；重建索引、概念页、主题页、手册与总览；删除已无笔记的 体育 手册和空目录。清理后 self-check 49 篇 0 错误 0 警告。
- 安装包：dist/Seen-v0.5.20.dmg（89,999,217 bytes），SHA256 0642529f5220a7666c06d271c287e7d7896d39e4b8d36b9632ae53abfae4ff73。
- 安装：/Applications/Seen.app 版本 0.5.20，旧版备份 ~/.seen/install-backups/Seen.app.20261202-185546；主进程 PID 49756 / 服务 49776；codesign --verify --deep --strict 通过；安装后实际 POST /api/scan 传 Shorts 链接返回 HTTP 400，code youtube-shorts。
- GitHub Release：<https://github.com/zayn-0101/seen/releases/tag/v0.5.20>，资产 Seen-v0.5.20.dmg 已上传（state uploaded，digest 与本地 SHA256 一致），已确认为 Latest。
- 发布前验证：cd core && node --test 453 tests / 453 pass；npm run check 126 个文件；npm run self-check 49 篇 0 错误 0 警告。

## 2026-12-04 v0.5.21 发布：轮询按钮状态配色

- 样式提交 `3bae1ac style: 区分轮询中与已暂停按钮配色`（网页端）、`8ded557 style: 菜单栏轮询按钮按状态配色`（菜单栏面板），版本提交 `022e23d chore: release v0.5.21`；`main` 推送 `096b124..022e23d`，tag `v0.5.21` 已推送。
- 行为：网页工作台轮询中为浅绿底、绿边框、绿字、实心圆点，已暂停为灰底、灰边框、灰字、空心圆点；菜单栏弹窗轮询中为深绿主按钮，已暂停为琥珀色，只读保持灰色禁用。不改变轮询、队列或笔记生成逻辑。
- 安装包：`dist/Seen-v0.5.21.dmg`（89,246,251 bytes），SHA256 `0e8b49af85c65374e46a01c3f62a76b4631f76ee4e3cd83beba25f9f0ea03fea`。
- 安装：`/Applications/Seen.app` 版本 0.5.21，旧版备份 `~/.seen/install-backups/Seen.app.20261204-135030`；主进程 PID 51366；`codesign --verify --deep --strict` 通过；`/api/status` ok、polling true、vault ok、history 51；安装包 `web/style.css` 已含 `aria-pressed="true"` 状态规则。
- GitHub Release：<https://github.com/zayn-0101/seen/releases/tag/v0.5.21>，资产 `Seen-v0.5.21.dmg` 已上传（state uploaded，digest 与本地 SHA256 一致），已确认为 Latest。
- 发布前验证：`cd core && node --test` 453 tests / 453 pass；`npm run check` 126 个文件；`npm run self-check` 51 篇（当前格式 51 / 旧格式 0）错误 0 警告 0，索引 791 条双链 / 手册 11 篇。
- 清理：删除 `build/release` 与旧安装包 `dist/Seen-v0.5.20.dmg`；构建备份保留最新 2 份（删除 4 份，约 935.2 MB），安装备份保留最新 2 份（删除 3 份，约 701.4 MB）。

## 2026-12-04 v0.5.22 发布：轮询按钮改用品牌主色与中性暂停态

- 样式提交 `bedfc05 style: 轮询按钮改用品牌主色与中性暂停态`，版本提交 `732646f chore: release v0.5.22`；`main` 推送 `67af8f4..732646f`，tag `v0.5.22` 已推送。
- 行为：网页端与菜单栏面板统一为——轮询中品牌锈红实心按钮、白字、白色实心点；已暂停中性浅灰底、灰字、空心点；只读灰色禁用。去掉原来的绿色/琥珀色方案，绿色只保留给成功/状态提示。不改变轮询、队列或笔记生成逻辑。
- 安装包：`dist/Seen-v0.5.22.dmg`（89,228,366 bytes），SHA256 `d1c322ab0706b0506cf3efd57074377d8aaad5f6ae48bdc0ac4627b9c3bdb97e`。
- 安装：`/Applications/Seen.app` 版本 0.5.22，旧版备份 `~/.seen/install-backups/Seen.app.20261204-144708`；主进程 PID 69878 / 服务 69898；`codesign --verify --deep --strict` 通过；`/api/status` 的 `status.ok`、`status.polling`、`status.vault.ok` 均为 true，history 51；安装包 `web/style.css` 已含 `aria-pressed="true"` 规则，实测轮询中按钮 `rgb(200, 75, 28)` 实心、白字。
- GitHub Release：<https://github.com/zayn-0101/seen/releases/tag/v0.5.22>，资产 `Seen-v0.5.22.dmg` 已上传（state uploaded，digest 与本地 SHA256 一致），已确认为 Latest。
- 发布前验证：`cd core && node --test` 453 tests / 453 pass；`npm run check` 126 个文件；`npm run self-check` 51 篇（当前格式 51 / 旧格式 0）错误 0 警告 0，索引 791 条双链 / 手册 11 篇。
- 清理：删除 `build/release` 与旧安装包 `dist/Seen-v0.5.21.dmg`；构建备份保留最新 2 份（删除 2 份，约 234.8 MB），安装备份保留最新 2 份（删除 1 份，约 233.8 MB）。

## 2026-12-08 v0.5.23 发布：前台检测按 PID 回退 System Events

- 修复提交 `7b220bf fix: 前台检测按 PID 回退 System Events 读取 AXDocument`，版本提交 `9662274 chore: release v0.5.23`；`main` 推送 `b3299ad..9662274`，tag `v0.5.23` 已推送。
- 背景：B 站自动识别失效。根因是两项叠加：macOS「辅助功能」权限被拒（`-25211`），以及本机同时存在正常 Chrome 与 ego-lite Chrome 两个实例；AppleScript 绑定到没有窗口的实例，返回 0 个窗口。旧诊断只测前台 App 名，误报「前台可用」。
- 行为：`foreground-darwin.js` 从 `lsappinfo info` 解析前台 PID；AppleScript 返回 0 个窗口时，用 System Events 按 PID 定位窗口，读取标题和 `AXDocument` URL；诊断实际读取窗口，缺少辅助功能权限时明确报错；`-1728`（无可读窗口）不误判为权限不足。新增 `parseLsappinfoPid` 与测试。
- 文档：README 自动检测与权限排障、CLAUDE.md、docs/architecture.md、docs/contracts.md、core/README.md 同步。
- 发布前验证：`cd core && node --test` 453 tests / 453 pass；`npm run check` 126 个文件；`npm run self-check` 51 篇（当前格式 51 / 旧格式 0）错误 0 警告 0，索引 791 条双链 / 手册 11 篇；`git diff --check` 通过。
- 安装包：`dist/Seen-v0.5.23.dmg`（89,247,100 bytes），SHA256 `ad13af26526b2e11fead8a761073a2a1d5989fb6d7cbf44ccdf59613ba57c386`。
- 安装：`/Applications/Seen.app` 版本 0.5.23，旧版备份 `~/.seen/install-backups/Seen.app.20261208-101117`；主进程 PID 25712 / 服务 25741；`codesign --verify --deep --strict` 通过；`/api/status` 的 `status.ok`、`status.polling`、`status.vault.ok` 均为 true，history 51。
- GitHub Release：<https://github.com/zayn-0101/seen/releases/tag/v0.5.23>，资产 `Seen-v0.5.23.dmg` 已上传（state uploaded，digest 与本地 SHA256 一致），已确认为 Latest。
- 权限状态：安装后 `POST /api/check` 的 `foreground` 仍为 `denied`（`osascript` 不允许辅助访问 -25211），需要在「系统设置 → 隐私与安全性 → 辅助功能」允许 Seen 读取窗口；授权后复测自动识别。修复代码已包含在安装包中，但在授权前未完成端到端验证。

## 2026-12-08 v0.5.24 发布：菜单栏应用写 AX 快照，修复内嵌服务辅助功能权限

- 修复提交 `d0e2779 fix: 菜单栏应用写前台快照，修复内嵌服务辅助功能权限`，版本提交 `d64e1f6 chore: release v0.5.24`；`main` 推送 `43faf9f..d64e1f6`，tag `v0.5.24` 已推送。
- 背景：0.5.23 安装后自动识别仍失败。`/usr/bin/osascript` 被 macOS 27 单独判定，Seen.app 的辅助功能开关覆盖不到；服务实际是 Seen 启动的内嵌 node 子进程，TCC 把 AX 权限记在 node 上，因此 `AXIsProcessTrusted=false` / `AXFocusedWindow error -25211`。直接以 Seen 身份运行 `Seen --ax-front` 返回 trusted:true，证明 app 二进制有权限。
- 行为：`menubar/Sources/AXReader.swift` 每秒用原生 AX 读前台 App/窗口标题/`AXDocument`，原子写 `~/.seen/state/foreground.json`；`AppDelegate.swift` 启动时立即写一次并启动 1 秒 Timer，退出时 invalidate。`core/lib/foreground-darwin.js` 的 `observeDarwin` 优先读该快照（`FOREGROUND_SNAPSHOT_MAX_AGE_MS=5000`，`ok:true`，`source:'ax-snapshot'`）；快照不可用回退 `Seen --ax-front`（`source:'ax'`），再回退 `Seen --applescript`/`osascript` 与 System Events。新增 `foregroundSnapshotPath`、`readForegroundSnapshot`、`appBinaryFromExecPath`、`resolveAppleScriptHelper`、`parseAppleScriptHelperOutput`、`parseAXHelperOutput`；新增 `--ax-front`/`--ax-trusted`/`--applescript` 入口。
- 文档：CLAUDE.md、README 自动检测与权限排障、docs/architecture.md、docs/contracts.md、core/README.md 同步；明确主路径只需「辅助功能」，不需要「自动化」。
- 发布前验证：`cd core && node --test` 458 tests / 458 pass；`npm run check` 126 个文件；`npm run self-check` 52 篇（当前格式 52 / 旧格式 0）错误 0 警告 0，索引 810 条双链 / 手册 11 篇；`git diff --check` 通过。
- 安装包：`dist/Seen-v0.5.24.dmg`（89,314,108 bytes），SHA256 `bdf6ca7586bb562016c4e3cb227006c9809040dcd7ed585e3eafd79d91be3a13`。
- 安装：`/Applications/Seen.app` 版本 0.5.24，旧版备份 `~/.seen/install-backups/Seen.app.20261208-115007`；主进程 PID 64073 / 服务 64112；`codesign --verify --deep --strict` 通过；`POST /api/check` 全 13 项 ok，foreground 为「前台检测可用（原生 AX，当前前台：Google Chrome）」。
- 自动识别实测：Chrome 播放 B 站 `BV1ezkhzKECA`，`poll.log` 记录 `foreground.browser ... source=bilibili id=BV1ezkhzKECA`，生成 `视频笔记/笔记/语言文化/我去了趟琉球，怎么到处都是汉字啊？？.md`，`videos=52`。
- GitHub Release：<https://github.com/zayn-0101/seen/releases/tag/v0.5.24>，资产 `Seen-v0.5.24.dmg` 已上传（state uploaded，digest `sha256:bdf6ca7586bb562016c4e3cb227006c9809040dcd7ed585e3eafd79d91be3a13`，size 89,314,108，与本地一致），已确认为 Latest。
- 权限状态：安装后不需要再给 node 单独授权；只要 Seen.app 在「辅助功能」里被允许，快照即可工作。若从源码直接跑 `node server/index.js`，权限仍会算在终端/Node 上。

## 2026-12-08 v0.5.25 发布：自动字幕校对与笔记接地

- 背景：B 站 AI 字幕、YouTube 自动字幕和 Whisper 转写存在同音错字；用户明确要求系统性解决，不在笔记正文加提示。
- 新增 `core/lib/proofread.js`：只对自动字幕来源做专名校对，只改人名/地名/作品/机构/历史事件/术语/数字；`before` 必须逐字命中、长度 2~80、长度差 ≤12、不含换行；默认只应用 high，medium 留审计；长字幕按 2500 字切块、200 字重叠、最多 12 块、默认 3 块并发；失败块保留原文、其他块照常应用；缓存 `<stateDir>/proofread/<sha256>.json`（版本 2）；原始字幕存档仍写自动识别原文。
- 新增 `core/lib/grounding.js`：总结后过滤 concepts/terms/resources/quotes/numbers 中无法在标题、简介或校对后字幕找到依据的实体；概念和术语用较宽松的实体判断（两字词 4 字窗口、三字以上部分汉字、定义中 4 字以上原文片段可放行），alias 仍要求精确命中；dropped 写日志与 state 的 `video.grounding`。
- 接入：`core/lib/config.js` 新增 `transcriptProofread: true` 与 `BOOLEAN_KEYS`；`core/lib/index.js` 在字幕进入总结前调用 `proofreadTranscript`，总结后调用 `groundSummary`；`getSafeConfig` 暴露开关；`videoRecord` 记录 `proofread` 与 `grounding`。
- 真实校对：琉球 7,698 字字幕按 2500 字块/并发 3 运行约 414 秒，27 条 corrections（17 high 应用、10 medium 跳过），包括 `与那国岛`、`方言札`、`石敢当`、`珊瑚`、`守礼之邦`、`二战`、`悬而未决`；此前 7000 字块仅 3 条，已确认召回明显下降并改为 2500 字块。
- 旧笔记只读审计：54 篇中 48 篇有字幕存档，6 篇无；严格 exact/fuzzy 会误杀 73 terms / 76 concepts（英文播客中文译名、缩写等）；采用实体规则后剩 5 terms / 1 concept，包括已知样本「泡盛」（字幕出现 0 次）。未自动修改任何旧笔记。
- 验证：`cd core && node --test` **471 tests / 471 pass / 0 fail**；`npm run check` **130 个文件**；`npm run self-check` **54 篇（当前格式 54 / 旧格式 0）错误 0 警告 0**，索引 847 条双链 / 手册 11 篇；`git diff --check` 通过。
- 校对缓存只在整个字幕全部块成功时写入；空输出或网络失败不写缓存，下次会重试，避免一次失败永久锁死该视频。
- 发布提交 `13a4453 feat: 自动字幕校对与笔记接地`，版本提交 `05a1101 chore: release v0.5.25`；`main` 推送 `53f2853..05a1101`，tag `v0.5.25` 已推送。
- 安装包：`dist/Seen-v0.5.25.dmg`（89,305,900 bytes），SHA256 `e51397b2d711333043b25e42627ad01469343808b22ed8780c58161c5dd6c892`；`codesign --verify --deep --strict` 通过。
- 安装：`/Applications/Seen.app` 版本 0.5.25，旧版备份 `~/.seen/install-backups/Seen.app.20261208-134728`；重启后主进程 PID 35429 / 服务 35441；`POST /api/check` 13 项全 ok，foreground 为「前台检测可用（原生 AX，当前前台：微信）」；快照来源 `ax-snapshot`。
- GitHub Release：<https://github.com/zayn-0101/seen/releases/tag/v0.5.25>，资产 `Seen-v0.5.25.dmg` 已上传（state uploaded，digest `sha256:e51397b2d711333043b25e42627ad01469343808b22ed8780c58161c5dd6c892`，size 89,305,900，与本地一致），已确认为 Latest。
- 已知限制：medium 修正（如 `古代日本朝 安南→古代日本朝鲜 安南`）默认不应用；带时间轴字幕的修正若跨行可能命不中；接地规则仍可能丢弃少数合法但未在字幕中逐字出现的短词。

## 2026-12-11 非知识视频 gate 一期实现（未发布）

- 背景：自动轮询会把 YouTube 唱歌视频等非知识内容写成笔记；三方对抗审计后确定「平台元数据 gate + 模型三态 + 待确认 + 菜单栏可见」一期方案。
- 新增 `core/lib/note-gate.js`：YouTube Music、B 站音乐/娱乐/鬼畜叶子分区（tid/tname 双轨）在无中英知识标记时硬跳过；有标记进入 review。B 站 `96`（星海）和 `217`（动物圈父区）不按娱乐处理；补 `71/262/263/264/266/267`；`127`（鬼畜教程演示）和 `244`（音乐教学）始终 review。`classifyNoteDecision` 只把 isCourse=true 视为知识，false 跳过，null/缺失进 pending；不设 confidence 阈值。
- B 站：`fetchContent` 透传叶子 `categoryId`，在抓字幕/弹幕/评论前执行 gate；自动模式 skip 时返回 metadata-only content，不写笔记。view 取不到分区时回退 search 的 category/categoryId（searchVideo 解析 `typeid`/`typename`），两者都缺时按 review 并记 `gate.category.missing`，不再静默 allow；手动/force/confirmed 不被 gate 截断；`confirmed` 走 `automatic && !force && !confirmed` 三条件。
- YouTube：`YOUTUBE_CACHE_VERSION=3`，缓存保存 categories/knowledgeGate；缓存命中也重新跑 gate，旧 v2 缓存重取元数据；review 不自动 Whisper、不写完整缓存；confirmed 且缓存缺 transcript 时重取元数据。review 是单次带字幕证据分类，不实现“先分类再抓字幕后二次分类”。
- 分类：`normalizeClassify` 的 isCourse 改为 true/false/null，缺失不再默认 true；`buildClassifyPrompt` 注入 categories 与最多 1500 字字幕片段，并标注为素材而非指令。
- pending：state 增加 `pendingCandidates`（200 是新增硬上限，旧状态超过 200 全部保留，不静默删除）与 `removed` 占位；候选按 key/activeKey/observedKey 三键，写笔记成功、忽略、跳过时清理。短链没有 bvid/videoId 时 seenKey 回退规范化 URL，抓取后 bvid 复查不再静默跳过 `userConfirmed` 的手动确认（有笔记返回 note-exists，忽略/移出允许继续；命中时写 URL 别名，避免下一轮重复抓取）。启动 reconcile 清理与 seen/subjects 冲突的候选并重建 `pendingFullKeys`/`pendingFullAtBoot`；达到 200 后只按已登记的候选 key 抑制重复轮询，新视频仍会正常抓取和分类：明确知识视频照常生成笔记，只有需要新增候选时才返回 `pending-full`，同一 key 下一次轮询起以 `pending-full-suppressed` 抑制。手动/确认路径仍可触发 `pending-full`。`getSnapshot` 返回第一页 20 条 + `pendingCount` + `pendingHasMore`。
- state 是笔记存在性的权威来源：`findExistingNoteForCandidate` 不读 vault；笔记被外部删除时由 `npm run self-check` 报 `state-note-missing` 提示修复，不在 gate 中同步扫描 vault。
- 面板：新增「待确认」卡片，支持整理/以后都不自动整理、加载更多、processing 状态；时间线显示跳过原因。手动 scan 命中 ignored/isCourse:false 时显示「仍要整理」按钮，二次调用带 `userConfirmed`；手动 scan 命中 pending 直接按已确认继续；批量结果分开显示笔记/待确认/跳过/失败四类；批量命中手动 override 时逐条显示标题与 checkbox，默认不勾选，可单条确认或只整理勾选项。菜单栏 status 增加 `pendingCount`，badge 显示待确认数量，状态卡可点击打开面板。
- 通知：自动任务等 `classified.decision=auto` 后才发「开始整理」；skip/pending 不发开始/排队通知。自动任务不承诺「本地转写中」通知（B 站图文抓取拿不到可对齐的转写键，YouTube/抖音转写又早于分类），手动 scan/force/refresh/archiveOnly 仍即时发转写通知。
- 手动路径：seen 命中 isCourse:false/ignored/removed 且非 userConfirmed 时返回 `manual-override-required`；确认后用 userConfirmed 重跑。confirm 通过 202 入队，失败保留候选并记录 lastError；已有笔记时返回 409 note-exists + notePath，前端用返回快照刷新；ignore 候选不存在但已有 notePath 时返回 200 alreadyResolved/generated；ignore/confirm 都先 save 成功再发 resolved，失败恢复候选。
- 验证：`cd core && node --test` **509 tests / 509 pass**；`npm run check` **136 个文件通过**；`npm run self-check` **63 篇错误 0 警告 0**，索引 992 条双链 / 手册 12 篇；`cd menubar && ./build.sh` 通过。
- 新增测试：`core/test/note-gate.test.js`（20 项，含 96/217 allow、新补娱乐叶子 skip、127/244 review、category marker、未知分区 review、空 tname 叶子 tid）、`core/test/pending-gate.test.js`（9 项：自动 pending/confirm/ignore/手动确认/忽略后二次确认/手动 override 重新分类/200 上限与重复抑制/重启满 200 抑制/满 200 时明确知识视频仍生成）、`core/test/b23-postfetch.test.js`（b23 抓取后 manual-override-required、userConfirmed 继续、URL 别名去重）、`core/test/bilibili-skip.test.js`（B 站自动 skip 不抓评论/播放器）、`core/test/bilibili-search.test.js`（search typeid/typename）、`core/test/server-integration.test.js`（批量标题回退、/api/pending 列表与错误码）、`core/test/reconcile-pending.test.js`（崩溃恢复）；state、analyze、youtube 测试补充 URL seenKey、旧 pending >200 保留、isCourse null、categories 与 cache v3。
- 浏览器 UI 手工验收（临时服务，端口 4781）：将已忽略的 `youtu.be/IgnoredUI01` 手动粘贴后，页面返回「需要确认」并显示「仍要整理」按钮；截图 `/tmp/seen-manual-override-ui.png`。
- 未完成：移出笔记/回收站/恢复/相关链接（二期）；真实 B 站/YouTube 端到端样本。一期代码已提交 `d16ad84 feat: 阻止非知识视频自动生成笔记（一期）`；2026-12-11 以 `v0.5.26` 发布（tag `v0.5.26`），安装包 `dist/Seen-v0.5.26.dmg`，GitHub Release https://github.com/zayn-0101/seen/releases/tag/v0.5.26 。
- 三方终局复核：arch（t41）、impl（t42）、ux（t43）均 `accept-with-changes`（无 blocker）；moderator 汇总 `/tmp/seen-phase1-freeze-consensus.md`。未统一项仅剩发布前测试门槛的严重度划分（impl 的 F1/F3–F6、arch 的 M4），以及 `findExistingNoteForCandidate` 只查 state、待确认无批量清理等非阻塞遗留；发布说明已写明二期未实现。


## 个人学习版验收边界

- 引擎公开操作与隔离 vault 检查失败保留、身份冲突、手写内容、版本恢复及派生一致性，不改正式库。
- 本机 HTTP 与卡片排期检查新旧交替、按题独立、重复提交、移出恢复和检索选段。模型与平台用替身，真实答复需另验。
- 面板验证 390/768/1280/1440 像素和键盘交互，菜单栏做本地编译验证。真实系统权限和安装升级单独验收。

## 2026-12-12 · 个人学习版 0.6.0 本地验收

本轮使用「Seen 2.0」产品方案，源码及本地构建版本为 `0.6.0`。从 `cdb0b41` 开始修改。只读核对现有库，所有写入演练都使用隔离样本。本节只记录本地验收。未替换已安装的 0.5.26，未迁移、重刷或修补正式笔记。

### 自动化和安装包

| 范围 | 方法和结果 |
|---|---|
| 引擎、脚本与服务 | `cd core && node --test` 在开发环境 Node 22.23.1 和只读挂载镜像内的 Node 24.15.0 arm64 各执行一次。两次均为 526/526，失败、取消、跳过均为 0 |
| 语法和格式 | `npm run check` 通过 148 个文件。四个构建和安装相关脚本通过 `bash -n`。`git diff --check` 通过 |
| 构建 | `./scripts/make-release.sh` 生成通用应用和安装镜像，保留同名旧包。`lipo` 确认 x86_64 和 arm64。只读挂载后用 `otool` 确认两个主程序切片及两份 Node 的 `minos` 均为 13.5，与 `LSMinimumSystemVersion` 一致 |
| 镜像 | `dist/Seen-v0.6.0.dmg` 大小 89,432,332 字节。`hdiutil verify` 通过。只读挂载后确认 Applications 链接和主程序，应用版本与构建号均为 `0.6.0`，`codesign --verify --deep --strict` 通过。签名为 `Seen Local Signing` |
| 一致性 | 镜像内 `core/lib`、`server`、`web` 和两份 `package.json` 与本次工作区逐文件一致。整个应用包与本次构建逐文件一致。应用内的 80 个源码和说明文件与 Git 暂存区一致。镜像已卸载 |
| 源码与文档 | 解出待发版的 Git 快照，独立运行语法检查和测试。14 份 Markdown 的 64 个本地链接（含 19 个锚点）均有效，契约中声明的 272 个导出名均可导入 |

镜像 SHA-256 为 `bfab8b85f08f85707e19fd930458a18a9f2e6baa70d9490094a2826fa69d1d27`。

### 旧版兼容与收尾回归

- 用已安装的 0.5.26 模块在隔离目录生成状态 v2、格式 5 笔记、手写补充、两张卡片、整篇排期、带时间轴的字幕和一条待确认候选。旧版版本比较器将 0.6.0 识别为更新。
- 用新版内嵌 Node 和引擎读取旧样本。第一题连续提交两次相同评分，再用独立进程重开。只计一次答题，第二题和整篇的排期保持原样。待确认条目仍在，笔记与字幕逐字节未变。全程未请求网络或模型。
- 本轮新增六项自动化测试。三项检查批量补卡与单篇补卡保护手写区、识别真实题目和遇损坏标记停止。一项检查只粘贴链接排队时按平台发送提醒。两项检查打包参数、签名、版本、最低系统要求、镜像校验和同名旧包保留。

### 本地材料覆盖

| 只读检查 | 结果 |
|---|---|
| `npm run self-check` | 63 篇格式 5 笔记、992 条索引双链、12 本手册。错误 0，警告 0 |
| `node scripts/audit-transcripts.mjs` | 63 条状态、56 份字幕存档。已登记的字幕没有缺失、错配或归属异常。7 篇尚无字幕，另有 30 份字幕缺少时间轴 |
| `node scripts/check-learning.mjs --terms` | 280 张卡片，可推荐一篇和三题。抽取库内已有问答 20 道，20 道找回原篇、答案进入材料并附字幕片段，检测到手写区或隐藏元数据标记 0 道 |
| 同库关键词回归 | 497 个概念和术语中，命中片段由 445 个增至 489 个，其中 487 个命中原篇。首次出现在正文 5000 字之后的 44 个词由 2 个增至 43 个。末次检索耗时中位数 17.4 毫秒 |

抽样题目来自现有笔记，含义是材料可被找回。检索测试禁止联网，由内存替身检查请求中的证据。真实模型答复、引文是否充分以及新问题的准确率均需另验。

### 隔离浏览器验收

直接运行只读镜像里的服务和内嵌运行时，使用随机本机端口、独立主目录及笔记库。创建 26 篇虚构笔记、25 份字幕、50 张问答卡和 26 条候选。用本地替身代替模型，阻断外部请求。菜单栏程序 `Seen --self-check` 连接该隔离服务，状态正常，笔记库可写，读到三个学科。

- Chrome 以 1440、1280、960、768、390 像素分别检查九个页面。45 组均未发现页面、摘要栏或关键操作区横向溢出，未捕获页面错误和外部请求。
- 展开今日条目，写入一条个人补充。搜索字幕定位到 62 秒链接，查看版本差异并回退，原补充仍在。移出后恢复，卡片总量恢复为 50。未访问真实视频网站。
- 空格翻面，数字键评分，跳过、暂停和加练。三次操作只记一次答题。展开第二页待确认并处理候选。仅手动模式下点击顶栏直接进入偏好，原轮询开关保持不变。
- 从问答材料打开笔记，搜索概念，选择两篇对照并保存。月回顾显示个人补充，本地回顾、深入回顾和对照分别保存。替身未收到私人标记。学科预览、合并和撤销涉及 9 篇，撤销后学科分布及补充保持原样。

### 独立审查样本与边界

- 原始维护检查 4/4 通过，覆盖缺索引、未授权联网时停止、写锁冲突与指定模型路由。
- 初次审查使用的独立反例脚本原样复跑 13/16。三项旧断言与现行规则不符。一项假定重刷丢失字幕后降为仅元数据，实际成功复用了有效存档。另两项将未登记的 Markdown 直接作为问答来源，现有隐私规则会排除这些文件。保留原检查结果，不将三项计入通过。
- `core/test/learning-safety.test.js` 另用真正无字幕的记录检查手册，验证同路径内容被替换、未登记的私人随笔被排除。已登记的笔记即使受到 50 份干扰材料影响，仍能检出第 5200 字之后的原句。模型离线时保留本地出处。以上回归测试已计入 526 项。
- 本轮未跑真实平台抓取、在线模型质量、辅助功能或文稿文件夹授权、升级安装和 Intel 实机启动。链接器提示 Swift 兼容库缺 x86_64 切片，主程序双架构和本地签名检查均通过。该镜像使用本地证书，未做 Apple 公证。

## 2026-12-12 · v0.6.0 正式发布

- 北京时间 21:46 发布 [Seen v0.6.0](https://github.com/zayn-0101/seen/releases/tag/v0.6.0)。发布时远端 `main` 和标签 `v0.6.0` 均指向 `156b259`。GitHub 的最新正式版接口和公开发布页均指向该版本。
- 通过 GitHub CLI 和[公开下载链接](https://github.com/zayn-0101/seen/releases/download/v0.6.0/Seen-v0.6.0.dmg) 分别取回安装包。两份文件均为 89,432,332 字节，与本地发布包逐字节一致，SHA-256 与上方验收值和 GitHub 附件摘要一致。下载镜像通过完整性检查，只读挂载后复核签名、版本和应用内容，已卸载。
- 旧版隔离实例直连更新接口时，GitHub 匿名请求额度已用尽，返回 HTTP 403。将 GitHub CLI 实际取得的最新正式版响应交给两个隔离实例，`/api/update` 在 0.5.26 返回有更新，在 0.6.0 返回已是最新。验证覆盖版本判断，未验证额度恢复后的匿名联网检查。公开下载返回 HTTP 200。

## 2026-12-13 · Obsidian 阅读器本机验证（0.6.1-local.1）

- `npm run check` 通过 150 个文件。系统 Node 22.23.1 与应用内 Node 24.15.0 各跑 532 项测试，均通过。覆盖 Markdown 格式、引文、双链与代码、外部编辑重读、禁止跨站或未登记路径启动 Obsidian。
- 打包应用使用隔离库运行。9 个页面分别在 5 种宽度下检查布局，通过。阅读器在 320、390、768、1060、1440 像素宽度下无横向溢出。外部修改测试文件后点「重新读取」可见新正文和手写区，草稿保留。保存后可见渲染的新增补充，原补充保留。版本回退、字幕定位、移出恢复、复习、检索、对照与回顾流程通过。
- 本机从 0.6.0 备份升级，确认服务从安装目录启动。应用签名、辅助功能、库访问及轮询正常。63 篇笔记与 56 份字幕的全文校验值、复习进度、状态与配置在升级前后一致。逐篇核对详情返回的整篇摘要值与正文，识别出 118 张表、99 个双链、1,292 个网页链接和 349 个标注块。另有 3 处双括号教学示例按原文保留。
- 实点「在 Obsidian 中打开」，Obsidian 1.15.1 的活动文件路径与所选笔记相符，原文件、Obsidian 读取结果与网页中对应正文一致。应用内浏览器复核完整标题、摘要分段和打开入口。仅覆盖拾影常用语法，不执行插件或自动加载图片。
- 此次只更新本机，未发布。GitHub 在线更新接口返回 HTTP 403。隔离环境模拟最新版本为 0.6.0 和 0.6.1，分别得到无更新和有更新。通用包签名和两种架构检查通过。链接器提示 Swift 兼容库缺少 x86_64 切片，未在 Intel 实机验证。

## 2026-12-13 · 存储改造第一批（源码验证，尚未迁移）

- 语法检查覆盖 156 个文件。系统 Node 22.23.1 和本机应用内置的 arm64 Node 24.15.0 分别对本次源码运行 555 项测试，均通过。新增 22 项存储专项测试和 1 项服务启动保护测试。
- 只读检查在禁止文件写入、拦截联网的独立进程中执行。实际库 167 份 Markdown、63 篇视频笔记、56 份字幕、4 份回顾、280 张可复习卡片，登记与题目排期对账通过。原 Markdown、本机状态和两份备份的 SHA-256 逐一核对不变。两份备份均能匹配原文。真实样本无逐题评分历史。
- 隔离库用同源两篇、整篇评分、重点、跳过、暂停、重温、移出与学科合并验证归属。空主目录子进程禁用网络，仅提供模拟原文及分卷档案，连续两次恢复 1,802 条跨年评分，通过 v2 回退预演。旧版扁平目录原文也通过核对。
- 验证了权限失败后重试、符号链接、登记缺失、未来版本、字幕归属、多分 P、未完成收录、缺卷、原文改动、无效日期及 UTF-8 损坏。部分补记后仍有未登记原文时，原状态和索引保持不变。受保护服务未触发自动收录和模型请求，未知档案不参与普通搜索，旧版维护命令拒绝实际写入。
- 十倍规模的合成库共 1,670 份 Markdown、630 篇笔记、560 份字幕、2,800 张卡、2,800 条评分。预演生成 9 个初始卷，独立恢复核对通过。单次本地测量预演 716 毫秒，恢复检查 547 毫秒。此项没有测量正式评分写入延迟。
- 隔离库运行离线自检和字幕审计，26 篇笔记、25 份字幕均无错误或警告。学习检查抽取 20 道题，全部能在检索材料中找到答案，未发现手写区标记。样本有意重复使用相同题目，命中原篇 3 道，不能据此评价检索准确率。
- 在独立本机端口用 Chrome 验证明暗主题、正常报告与只读找回提示，320、390、1200 像素宽度下均可重新检查和关闭，检查不触发表单提交。原有 9 个页面分别在 5 种宽度下检查，无布局溢出。复习、对照、回顾、偏好及合并撤销流程通过。
- 仅验证开发分支。未启用日常档案写入，未对真实库执行迁移或故障注入，未打包、替换已安装应用或公开发布。正式切换仍需另行核对备份和变更清单。

## 2026-12-14 · 0.7.0 通用候选包与 Obsidian 学习档案

- 本轮候选包为 Seen-v0.7.0.dmg，SHA-256 为 `428b82d8208f50501d2558ed60d14df0d1a53f30a5c96b46ebad6fb25afe1839`。只读挂载后，88 份服务、引擎、说明与网页文件逐字节相符。主程序含 arm64 和 x86_64，内嵌 Node 各一份。四个切片的最低版本均为 macOS 13.5。签名严格验证通过，Seen Local Signing 与旧应用的指定要求相同，未经 Apple 公证。
- 语法检查 159 个文件。Node 22.23.1 与包内 Node 24.15.0 各通过 565 项测试。离线自检 26 篇笔记、25 份字幕，错误和警告均为零。检索材料含抽查 20 题的答案，原篇命中 3 题，手写区标记 0 处，术语 2/2。重复题材的合成样本仅验证流程。
- 网页用隔离服务和合成资料运行。9 个页面各测 5 种宽度。设置在 320、390、1200 像素下复测。覆盖准备、取消、勾选确认、交接、同源限制、陌生库保护、全新设备断网阅读、接管后评分和读回。阅读、键盘复习、手写、版本回退、移出与恢复、学科合并及撤销、对照和回顾均通过。
- 十倍合成库有 1,670 份 Markdown、630 篇笔记、2,800 张卡和初始 2,800 条逐题历史。包内运行时测量旧模式 20 次评分，P95 为 27 毫秒。启用后测量 40 次，P95 为 69 毫秒，最慢 90 毫秒。复制到空状态设备后再接管并评分，第三份仅有笔记库的副本读回 2,861 条历史，核对通过。单机本地磁盘测量不代表云盘延迟。
- 重复操作、预览后原文变化、清单提交前中断、整理中断、改题、旧副本、冲突卷与设备交接均有自动化验证。未进行真实断电、磁盘写满或两台物理机实时同步实验。
- 在独立目录中用安装脚本替换 0.6.1-local.1 副本，保留旧版本并复核签名。迁移前后 62 份模拟原文逐份相同，独立备份 65 项均校验通过。用备份恢复旧版可读回 1 条评分。新增评分后从库内档案提取兼容状态，在另一份原文副本里用旧引擎核对 2 条评分和新增手写内容，再升级预演通过。此项为隔离实验，应用未提供一键降级。
- 只在 Apple Silicon 上执行。链接器提示 Swift 兼容静态库缺少 x86_64 切片，本机不能执行 x86_64 Node，Intel 实机运行仍未验证。未进行在线模型和真实视频平台抓取。
- 本轮验收覆盖候选包。正式发布、更新日常使用的应用和真实库迁移另行记录。学习档案默认关闭，旧版本和待确认材料留在设备，未实现跨设备离线分支合并。

## 2026-12-14 · v0.7.0 正式发布

- 北京时间 10:12 发布 [拾影 v0.7.0](https://github.com/zayn-0101/seen/releases/tag/v0.7.0)。发布时远端 `main` 和标签 `v0.7.0` 均指向 `873d400`。GitHub 最新正式版接口及公开的 `releases/latest` 页面均指向该版。发布内容只有一份 [Seen-v0.7.0.dmg](https://github.com/zayn-0101/seen/releases/download/v0.7.0/Seen-v0.7.0.dmg)。
- 从公开地址重新下载安装包，HTTP 200，89,473,325 字节。下载文件、本机构建和 GitHub 附件的 SHA-256 均为 `428b82d8208f50501d2558ed60d14df0d1a53f30a5c96b46ebad6fb25afe1839`。镜像校验通过，只读挂载后应用签名验证通过。主程序与安装版本逐字节一致，服务及网页文件无差异。
- 本机从 0.6.1-local.1 升级到 0.7.0，保留旧应用及独立数据备份。先用隔离副本演练，再按确认范围启用学习档案。原有 Markdown 路径与 SHA-256 全部不变。空白状态目录断网只读启动后，笔记、卡组、学习进度和回顾核验通过。重启后网页显示本机可写，恢复原收录偏好。私人资料、备份和本机路径未纳入发布。
- 用 GitHub 最新发布接口的实际响应做隔离验证。旧版检测到 0.7.0 可用，已安装的 0.7.0 判定为最新。实际客户端第一次联网检查遇到 GitHub 匿名接口限额，返回 HTTP 403。额度恢复后，北京时间 10:23:01 从正在运行的应用强制联网检查成功，当前和最新版本均为 `0.7.0`，无需更新，返回的发布链接正确。

## 2026-12-14 · v0.8.0 正式发布

- 北京时间 23:36 发布 [拾影 v0.8.0](https://github.com/zayn-0101/seen/releases/tag/v0.8.0)。发布时远端 `main` 与标签 `v0.8.0` 均指向 `c499137`。安装包 `Seen-v0.8.0.dmg` 共 89,525,613 字节，SHA-256 为 `0f9eacfd2591b8943e572e9b02208fd77c5943e1809a56166b281981676cbc42`。
- GitHub 最新发布接口和 `releases/latest` 均指向正式版。用公开链接重新下载镜像和校验文件，两份文件均与本地原件逐字节一致。镜像校验通过，只读挂载后复核签名、版本、架构和最低系统 macOS 13.5。包内 93 份源文件与标签相同，应用内 103 份文件与本机安装版相同。
- 语法检查覆盖 166 个文件。开发环境 Node 22.23.1 与包内 Node 24.15.0 各通过 577 项测试，均无跳过。隔离测试覆盖 9 个页面和 8 种窗口尺寸，验证分组导航、旧链接、前进后退、收录提醒、五套主题、跨页同步、保存失败回退、保留阅读位置与草稿、复习卡分层及只读操作。
- 隔离副本验证安装和回退。日常使用的 Mac 在旧任务结束后备份应用和数据，从镜像升级。重启后菜单栏与网页均已连接，轮询及档案写入恢复，升级前后的文档和学习记录校验值一致，恢复预演通过。离线体检有一条缺少主题标签的记录，核实为升级前总结失败留下的材料，字幕可读。升级未执行数据迁移。
- 在隔离环境回放 GitHub 最新发布接口的实际响应，0.7.0 发现新版，0.8.0 判定已是最新。北京时间 23:36:52 从正在运行的应用强制联网检查成功，当前与最新版本均为 `0.8.0`，发布链接正确。
- 沿用本地证书签名，未经 Apple 公证。构建时链接器提示 Swift 兼容静态库缺少 x86_64 切片。已核对通用主程序和两份内嵌 Node 的架构，在 Apple Silicon 上运行通过，未在 Intel Mac 上实测。

## 2026-12-15 · v0.9.0 正式发布

- 北京时间 09:11 发布 [拾影 v0.9.0](https://github.com/zayn-0101/seen/releases/tag/v0.9.0)。发布时远端 `main` 与标签 `v0.9.0` 均指向 `2db246f`。GitHub 最新发布接口和公开的 `releases/latest` 均指向该版本。
- [安装包](https://github.com/zayn-0101/seen/releases/download/v0.9.0/Seen-v0.9.0.dmg) 共 89,478,732 字节，SHA-256 为 `5f0e71fdc06f6c5a1188bba01155882bd2a1c6ccb52116fe8ebc3a78cd3ba6d6`。从公开链接下载镜像和[校验文件](https://github.com/zayn-0101/seen/releases/download/v0.9.0/Seen-v0.9.0.dmg.sha256)，两份文件均与本地原件逐字节一致，摘要与 GitHub 附件记录相同。镜像校验通过，只读挂载后核对签名和版本，包内 95 份源码文件与标签一致，应用内 105 份文件与本机安装版一致。
- 169 个文件通过语法检查。开发环境 Node 22.23.1 和镜像内 Node 24.15.0 各通过 587 项测试，均无跳过。回归覆盖复习准备度、长视频分段续作、截断重试、批量修复和字幕归属异常保护。在隔离库以 1280 和 390 像素宽度验证材料筛选与批量预览，取消后未发出修复请求，页面无横向溢出。
- 隔离安装与回退验证通过。本机备份应用和数据后从 0.8.0 升至 0.9.0，重启后菜单栏、网页、轮询和档案写入均正常，文档和学习档案校验值不变，恢复预演通过。此次升级未执行数据迁移。
- 通用主程序和两份内嵌 Node 的架构、最低系统 macOS 13.5 均已核对。使用本地证书签名，未经 Apple 公证。构建时链接器提示 Swift 兼容静态库缺少 x86_64 切片。已在 Apple Silicon 上实测，本机无法运行 x64 运行时，尚未在 Intel Mac 上实测。
- 在隔离环境回放 GitHub 最新发布接口的实际响应，0.8.0 能发现新版，0.9.0 显示已是最新。本机首次联网检查遇到 GitHub 匿名接口限额，返回 HTTP 403。额度恢复后，北京时间 09:31:07 从正在运行的应用联网复查成功，当前版本与最新版本均为 `0.9.0`，发布链接正确。

## 2026-12-15 · v0.9.1 正式发布

- 北京时间 09:47 发布 [拾影 v0.9.1](https://github.com/zayn-0101/seen/releases/tag/v0.9.1)。发布时远端 `main` 与标签 `v0.9.1` 均指向 `975df27`。GitHub 最新发布接口与公开的 `releases/latest` 均指向该版本。
- [安装包](https://github.com/zayn-0101/seen/releases/download/v0.9.1/Seen-v0.9.1.dmg) 共 89,495,350 字节，SHA-256 为 `96dce6832e2ff303631bf8d594f04b8635962e03708847df3213ede64483f5f4`。通过公开链接下载的镜像和[校验文件](https://github.com/zayn-0101/seen/releases/download/v0.9.1/Seen-v0.9.1.dmg.sha256) 均与本地原件逐字节一致，摘要与 GitHub 附件记录相同。镜像校验通过。只读挂载后核对签名与版本，95 份源码文件与标签一致，应用内 105 份文件与本机安装版一致。
- 语法检查覆盖 169 个文件。开发环境 Node 22.23.1 和镜像内 Node 24.15.0 各通过 589 项测试，均无跳过。覆盖了异常跳转、限流后的暂停与恢复、并发检查和成功缓存。隔离浏览器测试确认，两个渠道均不可用时会提示检查失败，发布页恢复后可立即发现新版。
- 隔离安装和回退验证通过。本机备份应用与数据后从 0.9.0 升至 0.9.1，重启后菜单栏、网页、轮询和档案写入均正常，文档和学习档案校验值不变，恢复预演通过。未执行数据迁移。
- 用正式发布接口的真实响应在隔离实例验证，0.9.0 能发现更新。0.9.1 连接真实发布页时，自动和手动检查均获得正确版本与链接，未调用备用 API。北京时间 09:48:15，本机正在运行的应用联网确认当前与最新版本均为 `0.9.1`。
- 主程序和两份内嵌 Node 的架构、最低系统 macOS 13.5 均已核对。使用本地证书签名，未经 Apple 公证。链接器提示 Swift 兼容静态库缺少 x86_64 切片。已在 Apple Silicon 上验证，未在 Intel Mac 上实测。

## 2026-12-15 · Track A 第一性原理评审全链路验收

- 本轮按 `docs/evolution-execution-plan.md` 只执行 Track A，基线为 `main` 的 `32be22a`；`evolution/track-a` 共 52 个提交，92 个文件，+15,675/−1,473 行。Track B（E1–E6）未进入；未推送、未公开发版、未升级已安装应用，也未对真实库执行写入或迁移。
- Wave 1–3 依次完成契约冻结、采集/字幕/转写加固、分源文本与长视频、笔记元数据与卡片解析、存储事务与任务队列、LLM 配置与健康、检索证据与稳定卡片身份、复测与用量账本、菜单栏剪贴板快捕。测试由基线 589 项增至 775 项；Wave 1–4 各波合流后语法检查分别覆盖 178/179/180/184 个文件，`menubar/build.sh` 均通过。
- Wave 4 新增 12 项验收测试（`core/test/w4-concurrency-acceptance.test.js`、`w4-grounding-privacy.test.js`、`w4-storage-acceptance.test.js`）和隔离基准 `scripts/benchmark-storage.mjs`，并同步 `docs/architecture.md`、`docs/contracts.md`、`docs/acceptance.md` 与 `README.md`。

### 九道硬门槛

1. **跨设备恢复：通过。** `w4-storage-acceptance.test.js` 在隔离环境执行完整 A → B → C：只复制笔记库到不同绝对路径、B/C 使用空 `stateDir` 且禁用网络。`getHistory()` 的登记字段、`study.read('cards',{all:'1'})` 的整副卡组、`learning` 的 cards/sessions/notes/day/current/seenDay/lastRecent 逐项深比较一致；B 以 reader 读回、接管评分后，C 离线逐项一致，旧 A 再写入被拒。既有 `storage.test.js` 的 A→B→A 与 B→C 路径继续通过。
2. **事务故障注入：通过。** 既有 `storage.test.js` 的 2,600+ 条跨年评分在 `after-pending`、`after-volume:1/2`、`after-manifest`、`after-device` 五个断点恢复，session 不重复、pending 清空；另有缺卷、错归属、替换卷、冲突副本与单条 256 KiB 超限的冻结 409。新增用例在设备/清单已写后让 `state.json` 持久化 EACCES：进入 blocked 并保留 pending，重启后从档案恢复 writer、pending 清空、sessions 恰好加一，同 `operationId` 重试不重复计分。
3. **并发与取消：通过。** 慢整理/总结阻塞时评分 `hard` 与手写反思仍成功，释放后保留最新评分与手写区。总结阶段外部修改受管正文时返回 `ok:false`、`outcome:'recovery-required'`、`code:'note-changed'`，保留外部编辑和手写区，无新摘要、`saved` 事件或历史变化。`preparing` 与 `summarizing` 阶段取消均穿透 `AbortSignal`；取消后无迟到写入、无历史、无 `saved`，备用模型调用为 0。既有 `controller.test.js` 的排队/准备/待提交取消与 `committing` 拒绝取消也通过。
4. **向后兼容：通过。** 旧 `operationId` 的 6 元素摘要重试、旧格式笔记、旧模板与扁平目录、旧卡含 `std::vector` 和多行 `?`、改题后旧历史退出当前牌组、同源多篇归属均有回归并通过。`w1-3-hardening.test.js` 与 `storage.test.js` 覆盖，整套 775 项无跳过。
5. **接地反例：通过。** 既有 `grounding.test.js` 覆盖 `1.5%` 与 `百分之十五`、组别交换、方向相反、校对改数不能自证；`proofread.test.js` 拒绝 `1.5% → 15%` 的数字改写。新增 `w4-grounding-privacy.test.js` 验证 `reviewCards` 的错数字、错方向、错组别与校对改数卡全部被过滤并记 `dropped.claims='card'`；真实 `apply` 的 `repair(cards)` 只留好卡并保留手写区和私人回顾；模板坏项被拦截，坏模板不进入渲染。
6. **隐私零泄漏：通过（按下列已验证范围；对照模式没有专门 canary 测试，未单独验证）。** 新增 `w4-grounding-privacy.test.js` 只在真实 `apply` 的 `repair(cards)` 模型请求中埋入手写区和带个人想法的回顾 canary，断言 `ctx.llm.stream` 请求中出现次数为 0；该文件另验证学习档案白名单导出中的禁止字段、手写区、个人回顾为 0。真实 `apply` 的 `poll.log` 在 fake yt-dlp 写出 `SESSDATA` 测试 cookie、模型服务确认 Bearer 头实际发送后，仍只出现 `bili cookie=ok`，Cookie 与 API Key canary 均为 0。W3 `ask.test.js` 覆盖 `retrieve` / `ask` 的模型材料不含手写区与个人回顾；基线 `learning-safety.test.js` 覆盖分类、总结、问答与 recap 路径。本条不将新增用例计作分类、总结、问答或对照覆盖。
7. **性能基准：通过。** 隔离合成库通过真实 `apply` 与 `api.study.write('grade')` 端到端测量 40 次，阈值 500ms：
   | 规模 | 笔记/卡/字幕/Markdown | P50 | P95 | 最大 | 档案卷 | 原笔记变更 |
   |---|---|---:|---:|---:|---:|---:|
   | 当前 | 63 / 280 / 56 / 167 | 6.702ms | 7.620ms | 11.864ms | 2 | 0 |
   | 10 倍 | 630 / 2,800 / 560 / 1,670 | 19.654ms | 26.685ms | 34.560ms | 6 | 0 |
   两档均 `sessionsRecorded:40`、`storageIssues:0`、`noteFilesChanged:0`、`enableNoteFilesChanged:0`；评分走 `advance/progressChanges` 快路径，只清点档案目录、不扫描全库，原笔记哈希不变。
8. **回退演练：通过（按当前产品边界）。** 产品没有一键降级入口，未虚构该功能。a) 启用确认前资料变化：仍为 legacy，原状态和原文保留，无半成品；b) 启用后无新记录：`rehearsal.ok`、`v2Compatible:true`，v2 候选与启用前语义视图一致；c) 启用后已有新评分：候选包含最新 session 与卡片 revision，且不等于旧 pre-enable state。已有测试证明启用后旧维护命令拒绝覆盖；真实库未执行回退。
9. **全仓构建与文档：通过。** `npm run check` 覆盖 184 个文件通过；按仓库约定隔离 `HOME`/`TMPDIR`/`SEEN_*` 后 `npm test` 775/775、0 失败 0 跳过（直接使用本机 HOME 时，`douyin.test.js` 的缺模型前置校验会读到真实 `~/.seen/models`，属于本机环境干扰，不是代码回归）。`(cd menubar && ./build.sh)` 通过，产物 `menubar/dist/Seen.app` 版本 0.9.1、arm64、Seen Local Signing 签名。隔离副本 `storage:preview` 为 archive 模式、0 issue（65 笔记/320 卡/65 字幕/180 文件，`rehearsal.v2Compatible:true`）；`self-check` 65 篇、错误 0 警告 0、索引 1,054 条双链与 12 篇手册无问题；`check-learning --terms` 65 篇/65 份字幕（35 份带时间轴）异常 0，抽 20 题全部找回原篇与字幕片段，概念术语 514/541，检索中位 49.3ms。四份文档已同步：架构补三段式队列/证据/用量/档案 v2/新模块，契约补 Wave4 最终接口，README 补用户可见能力与恢复边界，本文记录九道门槛。

- **独立最终签收**：由 Lane V 对上述提交后的当前字节只读复核；签收前不得宣布 Track A 完成。未覆盖：真实 vault/TCC 授权、真实断电或写满磁盘、真实平台抓取与在线模型、物理双机实时同步、Intel Mac 和 GUI 人工走查；这些仍按已有隔离测试和本地验证边界记录。

## 2026-12-16 · Track B E4 Knowledge Diff 验收

- 范围：Track B 的第一项 E4（后置独立双源知识对照）。基线为已签收的 Track A `evolution/track-a` @ `d2574af7104dac19e8cb9992eea1d7bd745fb9f3`；在 `evolution/track-b` 上实现，未进入 E5/E3/E1/E6/E2，未 push、未公开发版、未升级已安装应用或对真实库写入/迁移。
- 协议先行：`docs/knowledge-diff-protocol.md` v1（`8965539`，sha256 `24525a2f93e8fb4cbef69b85dcec90d4e5973e5f36be464413c3d8abed4d7a22`）被 Lane V t41 判 NEEDS_REVISION（3 blocker、3 high、3 medium、1 low，KD-01–KD-10）；v2 `fe1401d`（sha256 `29521a0847752129ecfd22a7d8e915500d755dac4513be7fb2785cce6c3fa59b`）逐项关闭十条并获 t42 第 2 轮独立只读评审 PASS（无阻断项）。随后 `2023663`、`a899702` 只修四条非阻断文字注记并回填评审记录；文件 210 行，最终 sha256 `5e38772e90cd2167ac574528727a6641110afef3fe1a8a50df952917fb135123`。实现前未动生产代码或持久化格式。
- 实现：新增 `core/lib/knowledge-diff.js`（canonicalizeWithMap、matchEvidence、secondsForEvidence、validateKnowledgeDiff、knowledgeDiffFingerprint、renderKnowledgeDiffReport 等）与 controller `knowledgeDiff()`；`core/lib/study.js` 的 hydrated `knowledgeDiffCandidates(view, hydrated)` 与 `study.read('explore').links` 共用前四候选；`core/lib/paths.js` 加 `knowledgeDiffRelPath`；`core/lib/vault-search.js` 加 `知识对照` kind 并默认排除；`core/lib/storage-preview.js` 加 `counts.knowledgeDiffs`；`server/index.js` 加 `POST /api/knowledge-diff`（通用只读闸前专用四字段拒绝）与 `/api/notes/open` 报告专用白名单；`web/study.js` / `web/study.css` 加阅读页「知识对照」折叠面板（点击才请求、前四候选、四类关系中文名、双侧 evidence/seconds/说明/条件、打开报告按钮及「模型归纳，非事实核验」固定声明）。
- 集成补漏：核对 t45 后发现阅读页面板漏标协议要求的免责声明，`t46`（`1d1aa0a`）补上并在 `core/test/study-ui.test.js` 加 DOM 断言；`t47`（`31cfd3e`）新增 `core/test/knowledge-diff-acceptance.test.js` 5 项补 §10 的主总结未污染、隐私日志/指纹手写不变、全坏候选 dropped 与手写区证据过滤断言。二者只加测试/UI，无生产行为回退。
- 测试：E4 新增 `knowledge-diff.test.js` 11、`knowledge-diff-engine.test.js` 8、`knowledge-diff-search-preview.test.js` 2、`knowledge-diff-http.test.js` 4、`knowledge-diff-acceptance.test.js` 5、`study-ui.test.js` 新增 5（合计 35 项）；全套由 Track A 的 775 增至 810，810/810 pass、0 fail 0 skip（隔离 HOME/TMPDIR/SEEN_*，27.4s）。`npm run check` 通过 190 个文件。`(cd menubar && ./build.sh)` exit 0（0.9.1 arm64，隔离 HOME 用 ad-hoc 签名）。
- 隔离库只读脚本：`storage:preview` 为 archive，0 issue，65 notes / 320 cards / 180 files，`counts.knowledgeDiffs:0`、`rehearsal.ok:true`、`v2Compatible:true`；`self-check` 65 篇 0 错误 0 警告，索引 1054 条双链 12 篇手册；`check-learning --terms` 65 篇 65 份字幕 35 份时间轴异常 0，抽 20 题全部找回，概念术语 514/541。E4 后复跑 `benchmark:storage` 两档 passed。

### E4 协议 §10 验收清单

1. **主总结未污染：通过。** `knowledge-diff-acceptance.test.js` 捕获 processTitle 的 summarize 请求，旧笔记独有 canary/旧笔记文本出现次数 0，主总结前后哈希相等；knowledgeDiff 不改原笔记、不发 saved、不写 state。
2. **成功路径：通过。** `knowledge-diff-engine.test.js` 四类 relation 均出现，noteId 非空，seconds 来自时间链接否则 null，evidence 是 managedText 的实际 slice，dropped:0，报告含双侧 evidence 与「模型归纳，非事实核验」，原笔记哈希不变、state 深等、无 saved。
3. **证据反例：通过。** `knowledge-diff.test.js`/`-engine.test.js` 覆盖编造、单侧、改字、手写区/我的补充被丢；非法 relation、空 explanation、HTML 注入/控制字符被丢且其余转义；空白差回填原文 slice，粗体/列表差异丢，重复取最左，跨行看起始行，裸 `[mm:ss]` 不算秒，假数字被丢。
4. **无依据不生成：通过。** items 空 → generated:false/reason:no-evidence/reportPath:null/dropped:0 且不写文件；全坏 N 条 → dropped:N 且不写报告。
5. **候选与输入：通过。** 无 note/same/non-related/too-large 对应 409、模型 0 次、文件不变；raw getHistory 无 conceptDetails 时 hydrated 后 `study.read('explore').links.slice(0,4)` 的候选被接受、前四之外被拒；非法 body 400 invalid-input；只读 POST 409 四字段。
6. **幂等与并发：通过。** 同 notePath/previous 同结果再次请求同 reportPath、reused:true、文件字节未改；`Promise.all` 并发无覆盖；不同结果另写；同 fingerprint 不同内容 409 conflict；createdAt 不参与比较。
7. **隐私：通过。** 手写区/个人回顾 canary 在 `ctx.llm.stream` 请求 0 次、报告/state/poll.log/usage.json 不含；只改手写区 canary 不改变 fingerprint/reportPath（`knowledge-diff-acceptance.test.js`）。
8. **浏览/安全/搜索：通过。** `/api/notes/open` 只打开 regex+type 合法报告，任意 `资料/对照/*.md`、错 type、`../`、绝对路径、其他目录被拒；readOnly 不显示按钮且不自动请求；独有 canary 报告 `/api/search` 命中 0；`storage-preview.counts.knowledgeDiffs` 正确 +1、不落 `counts.other`。
9. **响应闭合：通过。** generated:true 必带 dropped；所有错误 `{ok:false,code,message,error}` 且 error===message；readOnly 非旧裸 error；invalid input 有 code（`knowledge-diff-http.test.js`）。
10. **回归：通过。** `npm run check && npm test` 810/810、menubar build、隔离 storage:preview/self-check/check-learning 全过（见上）。
11. **文档：通过。** 协议评审记录、`docs/contracts.md` E4 实现契约、`docs/architecture.md` 知识对照、README 用户说明与本文已同步。

- 未覆盖：真实 vault/TCC、真实断电、真实平台/在线模型、物理双机、Intel Mac 与人工 GUI 走查。独立最终签收由 Lane V 对上述提交后的最终字节只读复核。

## 2026-12-16 · Track B E5 合集分批导入验收

- 范围：Track B 的 E5（B 站多 P / YouTube 合集分批导入）。基线为已签收的 Track A 与已验收 E4（`ae2d157`，810/810）；在 `evolution/track-b` 实现，未进入 E3/E1/E6/E2，未 push、未公开发版、未升级已安装应用或对真实库写入/迁移。
- 协议先行：`docs/collection-import-protocol.md` v1（`dfe781f`，sha256 `c23dee4228dfd3c359384c758109bd7e933bac43ccc4a48a05b46c3a6cf3b0f5`）经 Lane V 第 1 轮独立只读评审判 NEEDS_REVISION（E5-01～E5-06）；v2（`85cb5b8`，sha256 `8ef6a6a068de0e33523c34230952e3e4eea2cced80831e286176681f2937e239`）逐项关闭并获第 2 轮独立只读评审 PASS（0 blocker / 0 high / 0 medium）；`a1a00d5` 回填评审记录，最终 sha256 `652ebabfc1874c42698aed4cc707329accc8511f5edbc38e2254e9de227568a5`。
- 实现：`core/lib/collection-import.js`（URL 校验、B 站多 P/YouTube playlist 原序映射、状态标注、分页与内存预览）、`core/lib/youtube.js` 的 playlist 枚举 helper、`core/lib/index.js` 的 `collectionPreview` / `collectionPreviewPage` / `collectionEnqueue`；`server/index.js` 三条 `/api/collection` 路由与统一四字段错误包装（含共享 400/403/413/415 前置）；`web/index.html` / `web/app.js` / `web/study.js` / `web/style.css` 的手动「合集导入」面板。不新增依赖、不改 schema、不改 `process-queue.js`、`/api/queue/accept` 与 `/api/scan`。
- 提交：E5.1 核心引擎 `9f86bf0`（t51）；E5.2 HTTP/UI `b6da57a`（t52）；E5.3 验收补测 `e274a0c`（t53，仅新增 `core/test/collection-import-acceptance.test.js`）；协议及评审记录 `dfe781f` / `85cb5b8` / `a1a00d5`；本验收章与 README、architecture、contracts 同提交。
- 测试：E5 新增 `collection-import.test.js` 20、`collection-import-engine.test.js` 20、`collection-import-http.test.js` 6、`collection-import-ui.test.js` 5、`collection-import-acceptance.test.js` 6，共 57 项；全套由 E4 的 810 增至 **867/867 pass**、0 fail 0 skip（隔离 HOME/TMPDIR/SEEN_*，45.3s）。`npm run check` 通过 **196 个文件**。`(cd menubar && ./build.sh)` exit 0（0.9.1 arm64，隔离 HOME 无固定证书回退 ad-hoc）。
- 隔离库只读脚本：`storage:preview` 为 archive、0 issue、65 notes / 320 cards / 180 files、`knowledgeDiffs:0`、`rehearsal.ok:true`、`v2Compatible:true`；`self-check` 65 篇 0 错误 0 警告、索引 1054 条双链 12 篇手册；`check-learning --terms` 65 篇 65 份字幕（35 份时间轴）异常 0、20/20 找回、概念术语 514/541。

### E5 协议 §7 验收清单

1. **B 站多 P：通过。** `collection-import.test.js` 覆盖 `fetchView.pages` 原序 index/identity/page/part/title；P1 与 P2/P3 身份彼此独立、`?p=2` 仍预览全组、`buildBiliDisplayTitle` 规则正确。
2. **YouTube playlist：通过。** 严格 `new URL` 主机名白名单与 `list` 白名单、只把规范化 playlist URL 交给 yt-dlp（参数数组）、entries 原序、无效 videoId → `unavailable`、重复 → `duplicate`+`duplicateOf`、`<2`/`>200` 409。
3. **分页：通过。** 默认/自定义 pageSize、首末页、越界/非数字、total/totalPages/hasMore 与合页不重不漏；过期 409；最多 20 个内存预览逐出最旧；不写 state、不建任务。
4. **状态：通过。** `new/collected/removed/queued/duplicate/unavailable` 每次翻页现算；`failed`/`incomplete` 不算 `collected`（可重试为 `new`），无 notePath 不计；终态失败/取消回 new；活跃行优先；同身份重复与不可用不可入队。
5. **入队守卫：通过。** 空、非整数、重复、越界、>20 → 400 `invalid-index` 且 0 任务；任一选中非 new → 409 `collection-entry-unavailable` 整批 0 入队并带 `blocked`；乱序输入按 index 升序入队；同 preview 并发只接受一次。
6. **队满与恢复：通过。** 真实收到 `enqueueTask` 的 `queue-full` 即停，已接受保留，当前与之后均在 `remainingIndexes`；可仅用 remaining 重试至全部接受且无重复；`acceptedCount` 0 也是 202 同形；无自动重试/timer/后台补队（`collection-import-acceptance.test.js` 两条 150ms 等待窗口）。
7. **逐条结果：通过。** `accepted[].taskId` 经 `GET /api/tasks/:id` 可读 task 快照/状态/失败原因；SSE `task` 沿用；无 batch 持久记录。
8. **只读与错误矩阵：通过。** readOnly preview/page 可读、enqueue 409 `read-only` 四字段；全部错误码按 §5 的 HTTP/code/message 匹配；HTTP 测试覆盖 malformed JSON、>1 MiB 413、错 Content-Type 415、无效 Host/跨站、恶意/畸形 previewId、未知子路由/方法 404 四字段；`collection-import-acceptance.test.js` 补 URL>2048/控制字符 400 与 indexes>20 400；旧 `/api/queue/accept` all-or-nothing、`/api/scan` 同步不回归。
9. **安全与隐私：通过。** 真实 `apply` 隔离库 + 已收录行 canary：`ctx.llm.stream` 0 次、`vault readFile` 0 次、state 三块不变、`state.json`/轮转日志/`usage.json` 无手写区/个人回顾/正文/API Key/Cookie canary；预览只读公开元数据与内存索引，`state.seen` 不写；`list` id 白名单与 URL 规范化阻断 shell 注入。
10. **回归与文档：通过。** `npm run check && npm test` 196 文件、867/867；menubar 构建、隔离 `storage:preview`/`self-check`/`check-learning` 全过；protocol 评审记录、`docs/contracts.md` E5 契约、`docs/architecture.md` 合集导入、`README.md` 与本章已同步。

- 未覆盖：真实 vault/TCC、真实断电/写满磁盘、真实平台/在线模型、物理双机、Intel Mac 与人工 GUI 走查。独立最终签收由 Lane V 对上述提交后的最终字节只读复核。

## 2026-12-16 · v0.10.0 正式发布

- 北京时间 15:26 发布 [拾影 v0.10.0](https://github.com/zayn-0101/seen/releases/tag/v0.10.0)。发布时远端 `main` 与标签 `v0.10.0` 均指向 `c6ded44`（合并 Track A 全部 18 个 WP、Track B E4 知识对照、E5 合集分批导入、洁癖文档对齐与 `v0.10.0` 发版提交；E3 保留为纯文档草案 `docs/note-recovery-protocol.md` v16，未进入生产代码）。GitHub 最新发布接口与公开 `releases/latest` 均指向该版本。
- [安装包](https://github.com/zayn-0101/seen/releases/download/v0.10.0/Seen-v0.10.0.dmg) 共 89,858,017 字节，SHA-256 为 `b3d1c2931c2a35e88c7587390e1943bf4d8c6c0fcb6a0ec15292e6a7760fc131`。通过公开链接下载的镜像与[校验文件](https://github.com/zayn-0101/seen/releases/download/v0.10.0/Seen-v0.10.0.dmg.sha256) 均与本地原件逐字节一致，摘要与 GitHub 附件记录相同。镜像 `hdiutil verify` 通过；只读挂载后核对签名（`Seen Local Signing`，`--deep --strict`）与版本（`0.10.0`），内嵌 102 份源码文件与 `c6ded44` 逐字节一致，应用内 112 份文件与本机安装版逐字节一致。
- 语法检查覆盖 196 个文件通过。开发环境 Node 22.23.1 与镜像内嵌 Node 24.15.0 各通过 867/867 项测试（0 失败 0 跳过）。隔离预览（`127.0.0.1:4789`）浏览器冒烟巡检覆盖全侧栏视图、合集导入与设置页，0 条 Console 报错、35 个请求 0 失败。
- 本机通过 `menubar/install-app.sh` 备份旧版至 `~/.seen/install-backups/Seen.app.20261216-152739` 并升级 `/Applications/Seen.app` 至 `0.10.0`（保留 `Seen Local Signing` 证书权限，未重置文稿文件夹授权）。旧版 `0.9.1` 在北京时间 15:28:00 联网检查正确发现新版 `0.10.0`；优雅退出旧进程并启动新版 `0.10.0` 后，服务 4 秒内就绪，轮询、文稿库权限、Magpie 模型连接与学习档案写入均正常；北京时间 15:28:25 新版联网复查确认当前与最新版本均为 `0.10.0`。升级前后只读 `npm run storage:preview` 均为 `archive` 模式、66 篇笔记 / 324 张卡片 / 182 份文件 / 0 issue、`rehearsal.ok: true`、`v2Compatible: true`，未触发数据迁移。
- 通用主程序与两份内嵌 Node（arm64 / x64）的架构及最低系统 macOS 13.5 均已核对。使用本地证书签名，未经 Apple 公证；链接器提示 Swift 兼容静态库缺少 `x86_64` 切片，已在 Apple Silicon 上验证，未在 Intel Mac 上实测。

## 2026-12-16 · v0.10.1 正式发布

- 北京时间 16:13 发布 [拾影 v0.10.1](https://github.com/zayn-0101/seen/releases/tag/v0.10.1)。发布时远端 `main` 与标签 `v0.10.1` 均指向 `ff25518`（包含快捷移出/彻底删除交互入口、`POST /api/notes/delete` 安全备份删除与学习档案 v2 答卡历史 409 保护、`GET /api/storage/missing-notes` 与 `POST /api/storage/reconcile-deleted` Obsidian 外部删除温和检测与一键清理，以及 7 项 `core/test/note-delete.test.js` 单元测试与 HTTP 集成测试）。GitHub 最新发布接口与公开 `releases/latest` 均指向该版本。
- [安装包](https://github.com/zayn-0101/seen/releases/download/v0.10.1/Seen-v0.10.1.dmg) 共 89,877,007 字节，SHA-256 为 `1e6becda60f7d860f5f33dc939f9e125dd8859c69bc296b9bd3569f552ab59ac`。通过公开链接重新下载的镜像与[校验文件](https://github.com/zayn-0101/seen/releases/download/v0.10.1/Seen-v0.10.1.dmg.sha256) 均与本地原件逐字节一致，摘要与 GitHub 附件记录相同。镜像 `hdiutil verify` 通过；只读挂载后核对签名（`Seen Local Signing`，`--deep --strict`）与版本（`0.10.1`），内嵌 102 份源码文件与 `ff25518` 逐字节一致，应用内 112 份文件与本机安装版逐字节一致。
- 语法检查覆盖 197 个文件通过。开发环境 Node 22.23.1 与镜像内嵌 Node 24.15.0 各通过 **874/874** 项测试（0 失败 0 跳过）。
- 本机通过 `menubar/install-app.sh` 备份旧版 `0.10.0` 至 `~/.seen/install-backups/Seen.app.20261216-161443` 并升级 `/Applications/Seen.app` 至 `0.10.1`（保留 `Seen Local Signing` 证书权限，未重置文稿文件夹授权）。旧版 `0.10.0` 在北京时间 16:14:09 联网检查正确发现新版 `0.10.1`；优雅退出旧进程并启动新版 `0.10.1` 后，服务约 2.5 秒就绪，文稿库权限、Magpie 模型连接与学习档案 `writer` 状态均正常；北京时间 16:14:47 新版联网复查确认当前与最新版本均为 `0.10.1`。升级前后只读 `npm run storage:preview` 均为 `archive` 模式、66 篇笔记 / 324 张卡片 / 182 份文件 / 0 issue、`rehearsal.ok: true`、`v2Compatible: true`，未触发数据迁移。
- 通用主程序与两份内嵌 Node（arm64 / x64）的架构及最低系统 macOS 13.5 均已核对。使用本地证书签名，未经 Apple 公证；链接器提示 Swift 兼容静态库缺少 `x86_64` 切片，已在 Apple Silicon 上验证，未在 Intel Mac 上实测。

## 2026-12-25　生成页手写内容保护（工作区，未发布）

- [x] 新增的首批 7 项用例在旧实现全部失败。修复后，七类生成页在平铺及分目录布局下连续重建两次，异常原件字节不变，正常文件只替换自动区。覆盖残缺、重复、顺序错误、嵌套、手写区重叠、无标记、停用与恢复、外部抢写、无效编码和生成材料夹带标记。
- [x] 旧库与学习档案库重启和重复重建测试通过。单页损坏不阻断其他更新。原复现样本在两个运行时均未丢失手写内容，问答请求手写测试标记命中 0 次。异常自检退出 1，正常对照退出 0。
- [x] Chrome 连接隔离服务及本地 HTTP 模型替身，异常时按文件显示 3 个原因，恢复后提示消失。可用问答材料由 3 份恢复到 5 份，两次请求都不包含手写测试文字。没有真实模型调用。
- [x] 开发版 Node 26.15.1 和应用内嵌 arm64 Node 24.15.0 分别执行工作区全套测试，各 885/885 通过、0 跳过。语法检查 198 个文件通过。默认库只读检查 72 篇笔记、50 个生成页，0 错误、0 警告。未修改安装包或存量笔记。

## 2026-12-25 · v0.10.1 工作区第 2 项删除与改名保护

- [x] 在临时库先复现资料区移动漏判、同源登记误判、可见视频链接冲突与预览后字幕变化。完善 30 项删除回归，覆盖自定义根目录、两种布局、三平台、分 P、未知归属、备份失败、符号链接、原路径被占、过期确认、答题历史、重启和中断。
- [x] Chrome 159.0.8154.113 配合本机 HTTP，旧库和档案库各测结构化与平铺。旧列表、已打开阅读页、已移出列表合计 12 次改名删除全部 409。原文和字幕逐字节一致，登记、移出、学习和去重状态不变。4 组候选路径均无清理入口，4 次恢复原路径后提交旧确认均 409。真正删除后重新核对，4 次清理均 200，备份字幕内容一致。
- [x] 普通删除与外部清理分别在档案事务登记、分卷、清单和设备记录写入后模拟中断。8 组重启恢复写入，恢复预演均通过。外部编辑与最后一次内容比对仍有竞争窗口，未覆盖文件删除后至事务登记前突然断电。库外移动、同步未完成仍须用户核实。
- [x] 最终在工作区依次执行 `cd core && node --test`。开发 Node 26.15.1 与应用内嵌 arm64 Node 24.15.0 分别 908/908，零失败、零跳过。并行首轮的启动和计时超时已按原门槛分开重跑。`npm run check` 通过 199 个文件。四组 Chrome 隔离库的 `npm run self-check` 均为零错误、零警告，`npm run storage:preview` 均通过。未写入真实库，未提交、推送、打包、安装或发布。

## 2026-12-25 · v0.10.1 工作区第 3 项复习标记归属保护

- [x] 临时旧库复现了重点、跳过、暂停、取消重点、恢复复习后清理成功但留下无归属进度的情况。未操作对照通过。首批 10 项新增测试在修复前均失败，第二轮追加 4 项，覆盖无关缺失、异常标记、HTTP 拦截与旧标记启用档案后的兼容性。
- [x] 开发 Node 26.15.1、内嵌 arm64 Node 24.15.0 分别运行工作区 `cd core && node --test`，各 922/922 通过，零失败、取消或跳过。两套运行时各跑 76 组临时样本，56 组清理后恢复预演通过，14 组普通删除缺失原文、6 组已有答题历史按预期拦截。
- [x] Chrome 159.0.8154.113 在结构化和平铺布局各跑新标记旧库、无路径旧标记库、已启用档案库。4 组从阅读页和轻复习完成五种操作，外部清理后逐份核对字幕备份。2 组归属不明时无清理入口，原登记、进度、字幕和去重状态不变。恢复原题后可从拾影正常删除。6 组均通过准备启用或准备交接、命令行自检（零错误、零警告）及恢复预演。
- [x] `npm run check` 通过 199 个文件。`npm run benchmark:storage` 每档 40 次，63 篇和 630 篇库的评分 P95 分别为 47.060 ms 和 77.334 ms，均通过 500 ms 门槛，启用与评分均未改变原笔记。所有样本与备份均在临时目录。未操作真实库、提交、推送、打包、安装或发布。

## 2026-12-25 · v0.10.1 工作区第 4 项仅手动收录与交接保护

- [x] 修复前，旧库与档案库的轮询开关打开后切到仅手动，采样偏好关闭、队列为 0，缺失核对仍报忙，准备启用与交接均为 409。显式停止后均可继续。两次连续观察的门槛会跨手动阶段累计。另在临时库复现知识对照在本机交接为只读后仍写入报告。
- [x] 新增 10 项回归。开发 Node 26.15.1、内嵌 arm64 Node 24.15.0 依次运行工作区 `cd core && node --test`，各 932/932，均无失败、取消或跳过。`npm run check` 通过 199 个文件。存储基准每档 40 次，63 篇和 630 篇库评分 P95 分别为 17.659 ms 和 28.825 ms，均通过 500 ms 门槛。
- [x] 两套运行时各 12 组隔离对照，涵盖启动与切换、缺失核对、整理与确认先后次序、提交时等待、对照与交接互斥、仅手动与显式暂停后的连续观察。模拟前台快照时，切回自动后首次不入队，第二次才入队。独立测试另覆盖迟到采样、设备绑定变化、旧库刚同步进档案目录和接管。
- [x] Chrome 159.0.8154.113 双窗口，使用内嵌 Node 加载工作区代码和本机离线模型替身。仅手动且保留轮询开关时可启用和交接，恢复自动收录沿用启停选择。模型等待期间新准备与旧确认均 409，界面提示等待对照。写完一份报告后交接成功，旧机只读再请求返回 409。网页错误 0。新建含完整主题标签的临时库重跑全流程，2 篇笔记、6 个生成页自检零错误零警告，恢复预演通过，报告计数 1。
- [x] 仅验证隔离库、菜单栏状态接口及合成快照。未操作已安装应用、真实库或真实模型，未进行真实设备间同步、迁移和发版。

## 2026-12-25 · v0.10.1 工作区第 5 项学科手册

- [x] 在隔离旧库和档案库分别验证结构化、平铺布局。修复前，移出、彻底删除和外部清理后，手册的「学习路径」与「视频笔记」仍各留一条链接。Chrome 切换布局后复现两份手册同时残留。第一批 8 个回归用例在原实现上全部失败。
- [x] 开发 Node 26.15.1 与内嵌 arm64 Node 24.15.0 依次在工作区运行 `cd core && node --test`，各 947/947，零失败、取消或跳过。新增 15 项，相关专项 20/20。覆盖归属缺失或矛盾、标记损坏、文件名冲突、符号链接、外部移动、空学科不补建、局部重建保留其他提醒、相同冲突只提示一次及预演统计。语法检查 199 个文件通过。合成库评分基准每档 40 次，63 篇和 630 篇的 P95 分别为 7.764 ms 和 15.571 ms。
- [x] 两个版本共 24 组移出、删除、外部清理，分别核对操作后、仅重建其他学科、仅重建目标学科、全量、重启、再次全量六个阶段，旧链接全部为 0。8 组恢复收录都重新生成两条链接。另 8 组合并及撤销、8 组切换布局、8 组单篇调整学科及转回，手册内容和恢复预演均符合预期。对照学科手册与自动区外原文逐字节核对。
- [x] 16 组删除和外部清理样本的自检、恢复预演均通过。维护预演只计 1 个可见学科。8 组旧库实际维护结果与预演一致，8 组档案库由原有写入保护拒绝命令行维护，已另经控制器验证全量重建。
- [x] Chrome 159.0.8154.113 先后通过两个 Node 版本启动的工作区服务验证，每轮 4 个独立库，每个学科都保留两种布局的手册。实测移出、恢复、一份标记破损、修好后恢复、彻底删除和库外移动后确认清理。受保护文件未变，另一份正常更新，网页提示含相对路径，不含手写文字。原文与字幕、删除备份、对照学科、总览及索引分别核对。每轮 4 份末态自检均为 2 篇笔记、8 份手册，零错误零警告，恢复预演均通过。测试服务已停止。
- [x] 另测整库最后一篇，两个版本共 24 组，操作后及重启后手册均显示「暂无视频」。其中旧库彻底删除或外部清理的 8 组重启时触发 `storage-unregistered` 只读保护。另观察到网页外部清理成功后上方仍保留上次检查摘要，点击「重新检查」才更新。这两项另记跟进，未调整写入保护或设置页。
- [x] 全部演练使用临时虚构样本。未操作正式库、已安装应用或真实模型，未迁移、提交、推送、打包、安装或发布。

## 2026-12-25 · 第 6 项 本轮复测与当前原题同步（工作区，未发布）

- [x] 修复前，两种运行时 × 两种库 × 两种布局均复现旧题可读答。Chrome 验证移出后正式题库 2 题、复测 3 题，旧页能给同号新版评分。首次专项 4/13 通过，追加测试暴露迟到响应重绘下一题、清空后不能重加、可见链接与隐藏身份冲突漏判。修复后专项 18/18，新增 13 项回归。
- [x] 开发 Node v26.15.1 及内嵌 arm64 Node v24.15.0 串行运行工作区全套，各 960/960，零失败、取消和跳过。语法检查 200 个文件通过。正式评分基准 63 篇和 630 篇各 40 次，P95 为 10.479 ms 和 18.446 ms，均在 500 ms 内。
- [x] 8 组控制器各 11 个场景。移出、删除、外部清理、撤题、改题、同号换答案、暂时找不到原文、移出后立即恢复均不能使用旧项。未变、只调空格和因正式历史被拒绝删除的题仍可复测。另测直接提交、先读再答、单篇读取、重复加入、部分清空及文件恢复，核对本地学习进度和档案文件未被复测改写。
- [x] Chrome 159.0.8154.113 使用内嵌 Node 启动工作区服务，两批各 4 库。第一批实测正式评分入队、移出、同号改答案、自动跳题不揭晓、原文暂时不可读、恢复重试、空格揭晓、正常评分及清空。第二批通过接口加入未评分题，经网页彻底删除后队列为空，备份逐字节一致。旧页给重加新版提交返回 409，新题未被评分。末题失效回到轻复习，正式答题后清空再加，临时编号变化且只记一次正式评分。
- [x] 初次多行补充脚本误写字面换行，修正后换新库完成同号场景。8 份末态原文自检均零错误零警告，恢复预演均通过。仅用临时虚构库，服务均停止。无真实库写入、迁移、提交、推送、打包、安装或发布。

## 2026-12-25 · 第 7 项 菜单栏轻复习题数（工作区，未发布）

- [x] 修复前用隔离库修改 Markdown。两种运行时各按 5 秒间隔查询精简状态，删题后 60 秒内 13 次都显示 2 题，原文读取 0 次。单篇读取已看到变化，菜单不变。全量读取才更新为 1。外部加题、等长改题、零题恢复和单篇不可读后恢复也已复现。
- [x] 新增 `core/test/menu-cards.test.js` 共 13 项。首批 7 项在修复前失败 6 项，原有评分和跨日对照通过。最终每种运行时各重复 5 次专项，全部通过。覆盖并发预热、零题、同长度和同修改时间、原地写与替换、单篇与全量读取、跳过和跨日、权限与超时恢复、移出恢复、读取中变更、迟到结果、重复登记、越界路径和多篇同时变化。
- [x] 最终在工作区串行运行 `cd core && node --test`，开发 Node v26.15.1 和内嵌 arm64 Node v24.15.0 各 973/973，零失败、取消和跳过。`npm run check` 通过 202 个文件。`npm run benchmark:storage` 每档 40 次，63/630 篇正式评分 P95 为 23.469/37.711 毫秒，均通过 500 毫秒门槛。
- [x] 两种运行时 × 旧库和档案库 × 结构化和平铺，共 8 组控制器演练。使用可控时钟，首次并发 20 次，两篇原文均只读一次，预热后 40 次请求没有原文读取或文件状态检查。每次只改一篇，到期只重读一篇，未变化时复用。单篇读取、全量读取、权限恢复、临时移走后放回、失败重试和评分符合预期。把外部编辑恢复原样后，在正式评分前比对样本目录内全部文件内容，8 组均无差异。
- [x] 独立合成库每篇 4 题。两种运行时 × 63/630 篇，每组预热后 60 次精简状态调用均未读正文。每组各 4 轮无改动和 4 轮单篇替换，分别读正文 0 和 1 次。630 篇开发版和内嵌版，无变化整轮核对中位耗时约 87/112 毫秒，单篇变化约 86/103 毫秒。两种运行时触发后台核对的状态请求均在 14 毫秒内返回。本机临时文件和模拟数据的测量，不代表云盘同步时延。
- [x] HTTP 与 Swift 客户端按真实时间验收。先预热两篇各 1 题，只轮询 `GET /api/status?view=menubar`，每 5 秒一次。开发版结构化旧库与内嵌版平铺档案库依次模拟清空其中一篇的题、原子替换为两道题、改回一道题。两套服务共 6 次外部变化，首次读到正确数字用时 35.001～35.003 秒，均在 40 秒内。每次变化只重读一篇。每个阶段主动读题前，使用项目 `ServiceClient.swift` 编译的临时命令行客户端，通过原有 `API.status()` 依次获得「轻复习 · 1 题」「轻复习 · 3 题」「轻复习 · 2 题」。另测主动读取单篇立即校正及全量读取恢复。两个服务均正常退出。
- [x] 仅模拟外部文件保存、库级权限和超时。没有操作真实库、已安装的应用、原生菜单栏窗口或真实云同步。数字按当天默认一轮计算，最多三题。文件系统若未反映任何属性变化，主动打开「今天」或轻复习仍可重读。

## 2026-12-25 · 问答检索有限本地语义层（工作区，未发布）

- [x] 新增 `core/lib/query-expansion.js`，目前只登记一条高置信度规则，将带有实质原词锚点的「缓解」问法扩展为低权重候选词「降低风险」。没有实质锚点的「怎么缓解」不扩展。
- [x] `core/lib/vault-search.js` 保留原问题词的主权重，扩展词只在含直接原词命中的篇目内参与排序。只命中扩展词的无关篇目不会进入结果。`core/lib/retrieval.js` 的 `locate` 和 `retrieveEvidence` 未接入扩展词，字幕证据继续只返回原问题直接命中的句子。
- [x] 新增回归覆盖扩展规则、低权重排序、无关篇目隔离和直接证据边界。针对“训练集和验证集变差怎么缓解”的虚构库中，含“降低过拟合风险”的《正则化》排在只含诊断句的篇目前面；仅含“降低风险”的《风险管理》不入选；字幕定位仍返回诊断句，不把“降低风险”伪装成直接原话。
- [x] 独立正负例补充受限插入表达。`降低过拟合风险` 可命中 `降低风险` 扩展并获得低权重，跨句的 `降低成本。随后讨论风险` 不命中；同样保留原词锚点门槛，独立的《风险管理》不入选。
- [x] 五轮检索专项均为 **14/14**。开发环境完整 `cd core && node --test` 在允许本机回环后为 **977/977**，0 失败、0 取消、0 跳过。`npm run check` 通过 **203 个文件**，`git diff --check` 通过。
- [x] 全程只使用 `core/test` 虚构临时库，没有读取真实笔记、调用联网模型、写入真实库或改变学习档案。未提交、推送、打包、安装或发布。

### 本项边界

- 当前词典只覆盖已经有明确反例和回归的「缓解 → 降低风险」关系，不把一个自然样本的通过率解释成开放式语义问答准确率。
- 扩展词不能单独生成字幕定位、原片链接或模型引用。后续若要扩大词典，必须为每条规则补正例、负例、排序和证据边界测试。

## 2026-12-25 · 问答检索扩展词边界加固（工作区，未发布）

- [x] `findExpandedTermMatch` 让唯一登记的「缓解 → 降低风险」规则识别 `降低过拟合风险` 这类短插入表达，只允许汉字、字母或数字插入，且最多 6 个字符，不跨标点或空白。
- [x] 独立正负例验证相关篇目得到低权重升序，无关的风险页仍因缺少原问题直接锚点被排除，跨句 `降低成本。随后讨论风险` 不命中。
- [x] `locate`、`retrieveEvidence`、模型提示词和字幕引用没有接入扩展匹配。专项 `cd core && node --test test/vault-search.test.js` 为 **15/15**，开发环境完整 `cd core && node --test` 为 **978/978**，`npm run check` 通过 **203 个文件**，`git diff --check` 通过。
- [x] 仅使用 `core/test` 虚构临时库，没有读取真实笔记、调用联网模型、写入真实库或改变学习档案。当前改动未提交、未推送、未打包、未安装、未发布。
