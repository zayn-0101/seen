# Seen Core · 视频知识引擎

拾影（Seen）的应用核心：检测前台浏览器视频 → 学科分类 → 抓取字幕/弹幕/评论 → LLM 总结 → 渲染 Obsidian Markdown。

纯 ESM、零 npm 依赖，可单独 import 和测试；外部可执行文件（yt-dlp、ffmpeg、whisper-cli）按需探测，yt-dlp 与 ffmpeg 缺失时会自动下载并校验，whisper-cli 与本地模型由面板引导安装。

## 作为库使用

由 `server/` 构造 `ctx`（提供 `llm`、`logger`、`tools` 等）后调用：

```js
import { apply } from '../core/lib/index.js'

const controller = apply(ctx, { autoStart: false, exposeController: true })
await controller.ready // 等待笔记目录准备完成
```

`apply` 返回控制器：

```
start() / stop() / setPollInterval(ms) / setNoteLayout(layout) / setEditorPass(enabled) / setModel({ provider, model }) / setMnemonEnabled(enabled)
scan({ url, force }) / scanBatch(inputs) / refreshHistory({ limit, onProgress }) / retryFailure(key)
rebuildKnowledgePages() / resummarizeNote({ notePath }) / reprobeVault()
getReviews() / recordReview({ notePath, rating }) / askLibrary({ question }) / setNoteType({ notePath, contentType })
renameTag({ from, to }) / getStatus() / getSnapshot() / getHistory() / getConfig() / getEvents()
onEvent(fn) / isReadOnly() / isStarted()
```

事件类型：`foreground / stable / detected / fetching / progress / content / classified / transcript / summarizing / summarized / saved / skipped / pending / pending-resolved / pending-failed / pending-full / refresh / error / status`。

## 主要模块（节选）

| 目录 | 职责 |
|---|---|
| `lib/index.js` | 编排：轮询、去重、分类、gate、待确认、总结、写入 |
| `lib/note-gate.js` | 平台娱乐分区 gate 与知识/娱乐/不确定三态判定 |
| `lib/source.js` `douyin.js` `bilibili.js` `youtube.js` | 平台识别与内容抓取 |
| `lib/transcript.js` | 字幕获取、SRT 解析、时间轴 |
| `lib/proofread.js` | 自动字幕专名校对：分块、置信度、缓存、失败回退原文 |
| `lib/analyze.js` | 提示词与 LLM 输出解析 |
| `lib/grounding.js` | 概念/术语/资源/原话/数字的字幕接地检查 |
| `lib/render.js` | Markdown 渲染（笔记、手册、总览） |
| `lib/note-content.js` | 内容类型、类型模板字段、术语与质量分标准化 |
| `lib/review-schedule.js` | 间隔复习调度与到期队列 |
| `lib/note-check.js` | 笔记结构的离线解析与校验 |
| `lib/topic-pages.js` `rebuild.js` | 概念页/主题页与知识库全量重建 |
| `lib/ask.js` | 问笔记库的检索、回答与引用 |
| `lib/transcript-note.js` | 字幕存档读写 |
| `lib/obsidian.js` | vault 写入与 AUTO 区块更新 |
| `lib/vault-path.js` `vault-access.js` | vault 路径边界校验、权限守卫与串行队列 |
| `lib/transcript-audit.js` | 字幕存档只读审计（owner、重复、旧路径） |
| `lib/session.js` `ytdlp.js` | B 站登录态、yt-dlp 定位与自动安装 |
| `lib/whisper.js` | 音频工具与本地转写：ffmpeg 缺失自动下载、Whisper 模型由面板按推荐安装，调 whisper.cpp 转写 |
| `lib/download.js` | 下载候选地址：官方优先，GitHub release 追加镜像兜底 |
| `lib/foreground*.js` | 前台窗口检测（优先读菜单栏应用的 AX 快照；空白页时扫描同浏览器其他窗口；多 Chrome 实例按 PID 回退 System Events） |
| `lib/state.js` | 状态持久化与去重记录 |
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
