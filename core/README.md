# Seen Core · 视频知识引擎

拾影（Seen）从浏览器识别视频，按收录偏好筛选，获取字幕并生成 Obsidian 笔记。今天、轻复习、探索与回顾共用学习记录。旧库默认保留本机进度，启用档案后从 Obsidian 恢复。

纯 ESM、零 npm 依赖，可单独 import 和测试；外部可执行文件（yt-dlp、ffmpeg、whisper-cli）按需探测，yt-dlp 与 ffmpeg 缺失时会自动下载并校验，whisper-cli 与本地模型由面板引导安装。

## 作为库使用

由 `server/` 构造 `ctx`（提供 `llm`、`logger`、`tools` 等）后调用：

```js
import { apply } from '../core/lib/index.js'

const controller = apply(ctx, { autoStart: false, exposeController: true })
await controller.ready // 等待权限、存储归属和未完成操作检查
if (controller.isReadOnly()) console.warn(controller.getConfig().readOnlyMessage)
```

传入 `exposeController: true` 后可以调用以下常用接口。完整清单见[控制器契约](../docs/contracts.md#libindexjs)。

```
start() / stop() / setPollInterval(ms) / setNoteLayout(layout) / setEditorPass(enabled) / setModel({ provider, model }) / setMnemonEnabled(enabled)
scan({ url, force }) / scanBatch(inputs) / refreshHistory({ limit, onProgress }) / retryFailure(key)
rebuildKnowledgePages() / resummarizeNote({ notePath }) / reprobeVault()
study.read(action, args) / study.write(action, args) / study.menu() / study.prefs()
getReviews() / recordReview({ notePath, rating }) / askLibrary({ question, notePaths, mode }) / setNoteType({ notePath, contentType })
renameTag({ from, to }) / getStatus() / getSnapshot() / getHistory() / getConfig() / getEvents()
storage.status() / storage.prepare(action) / storage.confirm(token)
onEvent(fn) / isReadOnly() / isStarted()
```

`study.read('today')` 读取当天推荐，`study.read('cards')` 获取逐题队列。`getReviews()` 与 `recordReview()` 兼容旧版整篇评分。

## 主要模块（节选）

| 目录 | 职责 |
|---|---|
| `lib/index.js` | 编排：轮询、去重、分类、gate、待确认、总结、写入 |
| `lib/note-gate.js` | 平台娱乐分区 gate 与知识/娱乐/不确定三态判定 |
| `lib/source.js` `douyin.js` `bilibili.js` `youtube.js` | 平台识别与内容抓取 |
| `lib/transcript.js` | 字幕获取、SRT 解析、时间轴 |
| `lib/summary-cache.js` | 分段压缩与合并结果缓存，供失败后续作 |
| `lib/proofread.js` | 自动字幕专名校对：分块、置信度、缓存、失败回退原文 |
| `lib/analyze.js` | 提示词与 LLM 输出解析 |
| `lib/grounding.js` | 概念/术语/资源/原话/数字的字幕接地检查 |
| `lib/render.js` | Markdown 渲染（笔记、手册、总览） |
| `lib/note-content.js` | 内容类型、类型模板字段、术语与复习准备度评估 |
| `lib/study.js` `learning.js` | 今日重温、逐题排期、回顾、收录偏好和材料补全 |
| `lib/note-versions.js` `note-edits.js` | 校验笔记归属、保护手写内容、版本回退与学科调整 |
| `lib/review-schedule.js` | 本地日期与旧版整篇复习 |
| `lib/note-check.js` | 笔记结构的离线解析与校验 |
| `lib/topic-pages.js` `rebuild.js` | 概念页/主题页与知识库全量重建 |
| `lib/retrieval.js` `ask.js` | 从登记的视频和字幕、概念与主题自动区选段，生成问答、对照与深入回顾，核对引用 |
| `lib/transcript-note.js` | 字幕存档读写 |
| `lib/obsidian.js` | vault 写入与 AUTO 区块更新 |
| `lib/vault-path.js` `vault-access.js` | vault 路径边界校验、权限守卫与串行队列 |
| `lib/transcript-audit.js` | 字幕存档只读审计（owner、重复、旧路径） |
| `lib/session.js` `ytdlp.js` | B 站登录态、yt-dlp 定位与自动安装 |
| `lib/whisper.js` | 音频工具与本地转写：ffmpeg 缺失自动下载、Whisper 模型由面板按推荐安装，调 whisper.cpp 转写 |
| `lib/download.js` | 下载候选地址：官方优先，GitHub release 追加镜像兜底 |
| `lib/foreground*.js` | 前台窗口检测（优先读菜单栏应用的 AX 快照；空白页时扫描同浏览器其他窗口；多 Chrome 实例按 PID 回退 System Events） |
| `lib/storage-guard.js` `storage-preview.js` `learning-archive.js` | 启动写保护、库内文件盘点和分卷恢复核对。详见[数据与恢复](../docs/contracts.md#数据与恢复预览) |
| `lib/learning-journal.js` `storage-io.js` `storage-session.js` | 学习进度分卷、写入事务、备份、设备交接和只读恢复 |
| `lib/state.js` `instance-lock.js` | 状态快照、去重和服务与维护脚本共享的写锁 |
| `lib/mnemon.js` | 可选的本地记忆库写入 |
| `lib/index-note.js` `review.js` `notify.js` | 视频/概念/标签索引、每周回顾、系统通知 |
| `lib/classify-type.js` | 结构证据、固定决策表、模板 traits 与补充 H2（纯函数） |
| `lib/tags.js` `concept.js` | 标签组装（学科/主题/概念，类型按 contentType 派生）、概念归一与跨笔记关联 |
| `lib/paths.js` `vault-search.js` | 目录布局与路径映射、vault 全文搜索 |
| `lib/config.js` | 配置解析与默认值 |

## 开发

```bash
node --test
```

接口契约见 [../docs/contracts.md](../docs/contracts.md)，架构见 [../docs/architecture.md](../docs/architecture.md)。
