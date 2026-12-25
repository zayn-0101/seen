# 拾影 v0.10.1 整体审查与交接

2026-12-25 · `main` · `7da2cac7f0cb89d2ef8e54ff200b4eaf545c23db`

**2026-12-25 更新**　第 1～7 项均已在工作区实施并独立验收。下文保留历史审查记录，接手以文末为准。若继续原清单，建议下一会话只讨论问答检索优化，先核对证据、给方案、等确认。未对真实库写入、迁移存量、提交、推送、打包、安装或发布。

## 第 1 项已完成的修复和验证

- 总览、三篇索引、学科手册、概念页和主题综述共用自动区解析，包括停用和重新收录。现有无标记文件保留并提示，残缺、重复、倒序、嵌套和跨越手写区的文件停止更新。新文件独占创建。写入前校验新内容、区外原文和磁盘版本。单页保护跳过只报告 `partial` 与 `pageIssues`，学习档案仍可写。真正的权限和 I/O 故障保留原处理。
- 问答在初筛及实际取材时分别核验，异常页不占用候选名额。知识库提示和本地问答提示列出相对路径及原因。自检同时覆盖两个布局、有效生成页和退出收录的旧页。手写内容直接写在完整有效的自动区内部且没有任何手写标识时，程序无法辨别。外部编辑最后核对与原子替换之间仍有极短竞争窗口。
- 已改规范和文档：`CLAUDE.md`、`README.md`、`docs/{contracts,architecture,acceptance}.md`、本交接。核心：`core/lib/{note-sections,note-check,render,obsidian,rebuild,index,retrieval,vault-search}.js`。命令：`scripts/{self-check,maintain-vault,retag-notes}.mjs`。网页：`web/{app.js,index.html,style.css}`。测试：新增 `core/test/auto-block.test.js`，更新 `core/test/storage.test.js`。工作区包含未跟踪的测试与交接，务必保留。
- 开发 Node 26.15.1 与应用内嵌 arm64 Node 24.15.0 各自运行工作区 `cd core && node --test`，均 885/885、零跳过。沙箱内回环监听 EPERM，允许隔离本地监听后完成。语法 198 个文件通过。默认库只读 `npm run self-check` 72 篇、50 个生成页、零错误、零警告。
- 原交接 `derived.mjs` 只重跑第 1 项，两个运行时 × 两种库 × 正常/缺 END × 两次重建，均零丢字、零手写标记进入模型请求，异常自检均返回 1。Chrome + 本机 HTTP 模型替身实测 3 个异常文件准确提示，修正后警告消失，问答材料 3 → 5，手写标记始终未进入请求。证据在 `$TMPDIR/seen-verify-HGis2hxc/`，含 `final*.log`、`derived-*.log`、`bad.png`、`good.png`、`model-results`，临时目录可能被系统回收。未操作已安装应用或调用真实模型。

## 原审查记录（修复前）

- 工作区起始状态干净。本轮仅新增 `HANDOFF.md`，业务代码、测试、配置、安装包和真实笔记均未修改。未提交、推送或发布。
- 真实库只做离线只读检查。所有改名、删除、标记破损、写入中断与浏览器操作均使用临时测试库。模型请求由本地替身接收。
- 原审查阶段的授权仅限审查。后续确认进度见文首及文末清单。每个会话只做一个能独立验收的子任务。

## 结论与复现

### 1. 最高优先级　自动区标记残缺时，重建可能覆盖手写内容

**临时库已复现，正常标记的对照组通过。** 在总览、视频索引、学科手册、主题综述和概念页各保留一段手写文字，模拟 `<!-- AUTO:END -->` 丢失。旧库和启用学习档案的库结果相同。

1. 第一次重建返回成功。原起点尚在，文件末尾又追加一对标记。此时主题综述和概念页的手写文字出现在本地模拟问答请求中。
2. 第二次重建也返回成功。五类页面中的测试手写文字都被覆盖。两次重建后运行 `self-check` 均为零错误。标记正常的同组样本两次都保留原文，手写文字未进入请求。

原因见 [render.js](core/lib/render.js#L1405) 的 `upsertAutoBlock`、[retrieval.js](core/lib/retrieval.js#L10) 的 `visible` 和 [self-check.mjs](scripts/self-check.mjs#L164)。写入和读取都会把第一个开始标记与后面的结束标记配对，手册自检只检查是否各出现过一次以上。写入调用见 [obsidian.js](core/lib/obsidian.js#L392)、[总览](core/lib/obsidian.js#L667)、[索引和知识页](core/lib/obsidian.js#L783)。

**验收要求**　写入、检索和自检共用同一套边界判断。已有文件遇到缺半边、重复、嵌套或逆序时，停止改写该文件，排除其模型材料并提示具体文件。区分新建、旧版无标记与标记损坏。连续重建两次，逐字节核对手写区，检查实际模型入参。另测停用概念页、主题页时的改写。

### 2. 高优先级　笔记改名或移动后，仍可能被当作已删除

**Chrome 和控制器均已复现。** 打开知识库后，在临时库里给笔记改名，再从旧列表点「删除」。接口返回 200，网页提示已备份并彻底删除。新名字的原文仍在，原字幕被删除，登记被清掉，视频被标为不再自动收录。备份只有 `meta.json` 和 `transcript.md`。重启后恢复预演报未登记文件。

| 路径 | 旧库 | 学习档案库 |
| --- | --- | --- |
| 旧列表直接彻底删除，原路径已失效 | 仍执行 | 仍执行 |
| 外部删除核对，改名后仍在「笔记」目录 | 网页会提示，后端提交时未重新拦截 | 后端拦截成功 |
| 外部删除核对，平铺布局改名或移到库内其他目录 | 误判可清理 | 误判可清理 |

原因见 [study.js](core/lib/study.js#L570) 的缺失原文分支、[storage-session.js](core/lib/storage-session.js#L179) 和 [learning-journal.js](core/lib/learning-journal.js#L129) 的固定目录判断。现有 [storage-preview.js](core/lib/storage-preview.js#L61) 也能按笔记类型识别，可复用。网页提示不能覆盖预览与提交之间的变化。

**验收要求**　普通删除缺失原文时停止，提示重新核对。外部清理提交前重扫，兼容两种布局，核对同一视频身份的新路径，存在歧义时保留登记、原字幕和去重状态。不要自动合并同源的多篇笔记。加入预览后才改名、跨目录移动、原件真正删除和已有答题历史四类对照。

### 3. 高优先级　旧库清理后可能无法启用学习档案

只在题目上点过「重点」「跳过」或「暂停」，未正式答题。先把原文移到库外，再从拾影清理登记。三个操作分别走普通删除和外部清理，六组都留下无法归属的卡片进度。重启后预演报 `orphan`，启用学习档案被拒绝。有正式答题记录时，保护拦截正常。

[learning.js](core/lib/learning.js#L140) 只在正式评分分支写 `notePath`。原文缺失后，[旧库清理](core/lib/storage-session.js#L226) 无法从原文反查卡片。建议所有卡片操作记录归属，清理前对已有数据预演，无法证明归属时保留进度并给出恢复方法。禁止静默迁移或删除不明进度。

### 4 至 7. 日常使用问题

| 优先顺序 | 已复现的表现 | 修复与验收方向 |
| --- | --- | --- |
| 4 | 轮询开启时切到「仅手动」，队列为 0、采样已关闭，资料核对仍报忙。Chrome 点击「准备启用学习档案」返回 409，顶部按钮只会打开偏好。显式停止轮询后通过。 | [index.js](core/lib/index.js#L246) 用启动开关判断忙碌，[网页](web/app.js#L2091) 只提供偏好入口。关联实际采样和在途写入任务，测试手动模式下的核对、启用、交接与恢复自动收录。 |
| 5 | 学科最后一篇笔记被移出、彻底删除或经外部清理后，视频索引已更新，学科手册仍保留旧链接。两种库共六组，重启并全量重建后仍存在。 | [rebuild.js](core/lib/rebuild.js#L126) 跳过已无可见笔记的学科。只更新现有手册的有效自动区，保留手写区和文件。恢复收录后验证链接回归。 |
| 6 | Chrome 中答「忘了」并加入本轮复测，移出笔记后仍能复测。控制器另测未正式评分时加入后删除，题目依旧可答。刷新整页会清掉本轮。 | [study.js](core/lib/study.js#L249) 只按日清空，答题只查队列。读取和作答时校验当前可见性与卡片版本，移出、删除或换题后失效。 |
| 7 | 临时库从 Obsidian 侧去掉一张卡，菜单栏状态连续两次仍显示 2 题，进入轻复习重新读取后才变为 1 题。 | [study.js](core/lib/study.js#L114) 缓存键不含原文版本。增加有界的过期或变更检测，避免每次菜单轮询都扫描全库。此项验证到状态接口，未操作原生菜单。 |

## 两项优化

**问答检索**　用内嵌 Node 对默认库中的 586 个概念和术语逐个检索，在临时副本中让可见正文包含完整词的候选页优先。结果如下。

| 前五篇材料的命中情况 | 当前排序 | 临时试验 |
| --- | --- | --- |
| 有材料含完整词 | 555/586 | 586/586 |
| 原篇入选且含完整词 | 553/586 | 584/586 |
| 首次出现在正文第 5,000 字之后的词有命中 | 60/64 | 64/64 |

原来未命中完整词的 31 项都有返回结果。调整排序后，原先命中原篇的词全部保留。代码位置见 [vault-search.js](core/lib/vault-search.js#L291) 及 [retrieval.js](core/lib/retrieval.js#L245)。这是同库离线词条试验，不能代表开放式问题的回答质量。正式改动前固定独立自然问题集，比较原篇前五命中率、首条相关结果排名、字幕定位和耗时。

**常驻任务队列**　[process-queue.js](core/lib/process-queue.js#L145) 对已完成任务只更新状态，保留原始参数、结果及回调。[server/index.js](server/index.js#L633) 先复制全部快照，再过滤已结束项。合成执行 10,000 次后活跃数为 0，仍能列出 10,000 项。建议独立保存活跃任务，完成后仅保留有限的历史摘要。已证实条目增长，未测到真实长期内存占用或卡顿。

## 验证记录

- macOS arm64。开发环境 Node `26.15.1` 全套 `cd core && node --test` 通过 **874/874**。首轮沙箱禁止回环监听，隔离环境重跑无失败或跳过。`npm run check` 通过 197 个文件。Swift arm64、macOS 13.5 目标类型检查通过。
- 工作区 `menubar/dist/Seen.app` 标记为 `0.10.1`。其中 `core/lib`、`server` 和 `web` 的 98 个文件与工作区逐字节一致。内嵌 Node `24.15.0` 通过 78 个文件的 701 项离线测试，生成页、删除、布局、手动模式、卡片归属和恢复专项结果与开发环境一致。内嵌版全套复测的自动审批服务返回 429，未完成该版本全套 HTTP 测试。
- `npm run benchmark:storage` 每档 40 次，合成 63 篇与 630 篇库评分耗时第 95 百分位为 8.421 ms 和 21.413 ms。两档均通过项目 500 ms 门槛。普通删除、外部清理分别在事务登记、分卷、清单、设备记录写入后模拟中断，8 组重启后均为可写，恢复预演通过。未覆盖删除文件后、事务登记前突然断电。
- 默认库 `npm run self-check` 为 72 篇，零错误、零警告。独立检查 4 个索引、13 份手册、19 个主题页、14 个概念页，50/50 均有唯一且顺序正确的自动区标记。`npm run storage:preview` 显示档案预演通过。`node scripts/check-learning.mjs --terms` 核对字幕 71 份，41 份有时间轴，347 张卡，20 道抽样全部找回原篇，保留区标记命中 0。以上未做联网模型评测、真实平台采集、真实库写入或发版安装。
- 临时证据在 `$TMPDIR/seen-verify-Dzhh6HbS/`。主要复现脚本和同名日志为 `derived`、`lifecycle`、`layouts`、`orphans`、`manual`、`menu`、`recovery`、`queue`，另有 `ab.log`、`full.log`、`runtime-offline.log`、`exercise.py` 和三张 Chrome 截图。临时目录可能被系统回收。建议把关键场景转成正式回归测试，勿对真实库做破坏性演练。

## 第 2 项已确认方案

### 当前目标与通过标准

**原路径失效只能说明暂时找不到原文。** 普通删除必须核实登记原文仍在。外部清理仅在用户明确确认删除、提交前重新核对通过后执行。改名、移动、身份不明和确认过期时，保留新旧路径上的文件、原字幕、登记、学习进度、移出状态和去重记录，不新增 `user-ignored`。原文确已删除时，安全清理和正常删除仍可用。

### 已完成改动清单

- 规则与用户说明涉及 `CLAUDE.md`、`docs/contracts.md`、`docs/architecture.md`、`docs/acceptance.md`、`README.md` 和本交接。接手时 `AGENTS.md`、`HANDOFF.md`、`core/lib/note-locator.js`、`core/test/auto-block.test.js` 均为未跟踪文件，保留。第 1 项改动见文首。
- `core/lib/note-check.js` 的 `noteProperties`、`core/lib/note-versions.js` 的 `videoEvidence` 和 `matchesNote` 分别提取可见属性、隐藏元数据、平台、ID 和分 P。保留旧笔记读取与重整理兼容性，删除不靠标题或从登记补出的分 P。新模块 `core/lib/note-locator.js` 按文件类型、来源及登记区分改名、独立同源笔记、派生页和字幕。识别自定义根目录、平铺、结构化、资料目录和同库其他位置。
- `core/lib/vault-path.js`、`core/lib/obsidian.js` 增加逐级拒绝符号链接的可选校验，严格读取并逐文件比对原文。`core/lib/storage-guard.js`、`core/lib/storage-preview.js`、`core/lib/learning-journal.js` 统一未登记笔记、移出记录、档案缺失和同源忽略规则。启动只统计管理根目录内的缺失，未主动核对前可清理数为 0。
- `core/lib/study.js` 的删除分支、`backupDeletedBundle`、`purgeNoteFromState` 核对登记、内容版本、答题历史、字幕归属，读回确认备份后依次删原文、归属字幕，再清登记。同源仍有登记不设忽略。`core/lib/storage-session.js` 的 `serial`、`checkDeletion`、`inspectMissingNotes`、`reconcileDeleted` 让两种库共用串行复核。保留旧库空闲时同步返回语义。预览凭据只在内存保留 5 分钟，提交及备份后重查，清理前预演剩余档案并复核原路径与字幕。
- `server/index.js` 的外部清理接口校验确认并传递凭据，冲突返回可区分的 409。`web/app.js`、`web/study.js`、`web/study-tools.js` 和 `web/storage.js` 覆盖顶部提示、卡片、阅读页、已移出和数据与恢复。冲突只在核对页列相对路径，禁用清理。过期后引导重新检查。
- `core/test/note-delete.test.js` 含 30 项自动回归，覆盖两种库、两种布局、三平台、同源登记、资料目录、确认过期、备份和中断等。浏览器验证脚本和隔离库只放在系统临时目录。

### 已运行验证与真实结果

- 接手时 HEAD 为 `7da2cac7f0cb89d2ef8e54ff200b4eaf545c23db`。原有第 2 项 15 项测试在允许本机回环监听后全部通过。新增用例先证明了资料区移动漏判、提交未绑定预览、同源误判、可见链接冲突误删。修复后 23 项和另补的 7 项分别通过。
- 首轮开发 Node 全套 897/901，两个历史登记缺来源的重整理测试、复习重试和同步忽略接口出现兼容回归。已改为保留历史读取、空闲时立即执行旧库任务，4 项复测通过。
- Chrome 159.0.8154.113 首次完整验收通过四组库。旧列表、已打开的阅读页与已移出列表共 12 次改名后删除均返回 409，原文、字幕、登记、去重、移出和学习记录不变。4 次资料区候选均无清理入口，4 次确认后恢复原路径均 409，4 次真正删除后确认均 200，备份字幕逐字节一致。两种删除各在 after-pending、after-volume、after-manifest、after-device 中断，8 组重启均恢复 writer 并通过恢复预演。
- 临时证据在 `$TMPDIR/seen-verify-J8Mq9XMe/`，包含 `baseline.log`、`red*.log`、`progress.log`、`extra.log`、`full-first.log`、`compat.log`、`seed.mjs`、`chrome.py`、`browser.sh`、`serve.sh`、`browser2.log`、`browser3.log`、各样本 `blocked.png`、`*.self`、`*.preview`、`check.log`。临时目录可能由系统回收。

- 最终验证通过。两种运行时依次在工作区 `cd core && node --test`，开发 Node v26.15.1 为 908/908，内嵌 arm64 Node v24.15.0 为 908/908，均为 0 失败、0 取消、0 跳过。日志 `serial-v26.15.1.log`、`serial-v24.15.0.log`。语法 `npm run check` 通过 199 个文件，见 `check-final.log`。已复核 `git diff --check`。
- 过程问题已排除。两个运行时和浏览器并发时，开发版 HTTP 服务启动超时及 vault 排队计时用例失败，内嵌版打包模拟超时、两条 Swift 探测跳过。确认父进程与临时目录后，仅结束本轮卡住的隔离 HTTP 子进程。隔离测试服务改用本机离线模型地址，启动超时仍为 10 秒，增加超时子进程退出处理。先前两份并行日志 `final-node.log`、`final-runtime.log` 不是最终结果。
- 首批网页样本漏主题标签且平铺手册链接用了默认结构化路径，已修正样本生成，没有放松自检。`browser3` 新建旧库、档案库各结构化和平铺两套，Chrome 全部重跑通过。4 份 `npm run self-check` 均 2 篇笔记、错误 0、警告 0，4 份 `npm run storage:preview` 的 `rehearsal.ok` 都为 true。仅对临时测试库执行，测试服务均结束。

### 关键约束与已排雷结论

- 同库检查只在主动核对、原文缺失的删除和对应提交时进行。不能证明用户未把文件移出整个库，云同步可能未完成，仍须用户明确确认。禁止自动重绑路径。真正的备份、回收站、工具目录和学习档案不当作原文候选。
- 有整批事前校验和逐文件内容比对，没有跨文件原子性。最终核对后外部编辑、删除文件后但事务尚未登记时突然断电、跨文件中途 I/O 失败仍有风险。保留本机备份和事务线索，未验证这些极短窗口下的自动恢复。
- 不得在真实库试删、迁移或改写笔记。没有提交、推送、打包、安装、发布或删除用户文件的授权。第 3 项卡片归属、E3 自动重绑和其余问题均未并入。不得用本次修复推断历史上是否真的发生数据丢失。

### 未完成事项与下一步第一条指令

- [x] 第 1、2 项均已在当前工作区实施并验收，尚未提交、发版或安装。不要重复实现，现阶段没有待跑的本项验证。
- [x] 新会话已按上述要求对照第 2 项保护复现第 3 项，汪已确认本轮方案。第 3 项的结果见下。

## 第 3 项 · 2026-12-25 复习标记归属保护

### 当前总目标与验收标准

非评分操作有明确归属且不增加答题次数，旧库清理后剩余复习进度仍能恢复。对无法核实或互相矛盾的历史记录，清理前整批停止并提示恢复方法，保持登记、字幕、进度、移出与去重状态不变。已完成。

### 已完成改动清单

- `CLAUDE.md`、`docs/contracts.md`、`docs/architecture.md`、`README.md`、`docs/acceptance.md` 和本文件记录约定、恢复步骤和实测结果。所有第 1、2 项修改及未跟踪文件均保留。
- `core/lib/learning.js` 的 `grade` 在通过修订号检查后记录登记卡片的路径，拒绝覆盖矛盾归属。重试不补写。仅正式评分追加历史。`deck` 保留原题路径。`cardProgressIssue` 与 `canPurgeCardProgress` 核对原题、进度、答题记录和预计清理的标记。
- `core/lib/storage-preview.js` 的 `inspect` 共用归属判断，保留五类统计，补恢复提示。`core/lib/storage-session.js` 的 `checkDeletion`、`rejected` 在旧库核对、提交、备份后复查，冲突不发凭据，返回 `card-progress-conflict`。有确认后发生的变化仍按确认过期拦截。
- `core/lib/study.js` 的普通删除复核目标及进度涉及的登记原文，无路径等情况才扩大到其他已登记原文。只保留卡片编号和路径用于核对。`web/storage.js` 的 `missingNotesPanel` 提示保留原因和恢复步骤，确认文案说明会清理复习标记。
- `core/test/learning.test.js` 新增 2 项，`core/test/note-delete.test.js` 新增 12 项，含真实 HTTP、旧标记、同批保护、恢复重试、正式历史、启用和重启。

### 已运行验证与真实结果

- 修复前使用有效的本次核对凭据，临时旧库的重点、跳过、暂停、取消重点和恢复复习在两布局下均出现清理成功后 `orphan`「无证据」1 条，准备启用失败。对照组及只在样本中给进度补正确路径的组通过。首批新增 10 项测试均先失败，另补测发现无关缺失误拦与无效记录误放，均已修正。
- 最终开发 Node v26.15.1、内嵌 arm64 Node v24.15.0 依次运行工作区全套各 922/922，0 失败、取消或跳过。各 76 组独立对照中 56 组清理后恢复通过，14 组原文缺失和 6 组有答题历史按预期阻止。语法检查 199 文件通过。存储基准每档 40 次，63 篇与 630 篇评分 P95 为 47.060 ms 和 77.334 ms。详见 `docs/acceptance.md`。
- Chrome 159.0.8154.113 两种布局共 6 套临时库通过，含 4 组五种标记、外部清理和字幕备份核验，2 组历史无路径时关闭入口、还原后正常删除。6 份 `npm run self-check` 零错误零警告，6 份 `npm run storage:preview` 均通过。沙箱首次 HTTP 子进程报告 `server exited early: 1`，允许本机回环监听后 105/105 专项通过。首版浏览器脚本从题目区内寻找同级「跳过」按钮导致超时，修正脚本定位后完整重跑。最终无待处理测试失败，测试服务均已结束。
- 临时证据在 `$TMPDIR/seen-verify-7RCKk6UH/`。包含 `repro.mjs`、`baseline.jsonl`、`red*.log`、`matrix-fixed.mjs`、`matrix-v*.jsonl`、`final-v*.log`、`benchmark.log`、`check.log`、`final-web.log` 和 `final-web/*/{blocked.png,ready.png,cli.self,cli.preview}`。系统可能回收。临时脚本按隔离环境编写，后续优先运行仓库测试。

### 未完成事项与下一步第一条指令

1. 第 1～3 项已完成且未提交。新会话先读本文件和 `CLAUDE.md`，运行 `git status --short --branch`、`git rev-parse HEAD`，保留已有改动。当前 `main` HEAD 仍为 `7da2cac7f0cb89d2ef8e54ff200b4eaf545c23db`。
2. 已在新会话完成第 4 项讨论、确认、实施与验收，结果见文末。本轮不含后续发布授权。

### 关键约束与已排雷结论

- 旧库仅使用现有 v2 字段。找不到原题且没有可靠归属时不能判断是哪篇，不能从唯一缺失项、视频号或标题推断。建议从回收站或备份把含原题的文件放回登记位置并重新检查。历史上已清理的记录没有自动修复，不能保证缺少原文和备份时可恢复。
- 未执行 E3 路径重绑、真实库迁移或写入。仅在临时样本启用档案。删除跨文件的 I/O 和竞争窗口约束沿用第 2 项。禁止借本轮授权提交、推送、打包、安装、发布或删除用户文件。

## 第 4 项 · 2026-12-25 仅手动收录与知识对照交接保护

### 当前总目标与验收标准

仅手动且空闲时可核对缺失笔记、准备与确认启用或交接。恢复智能或指定作者后沿用原启停选择，停留时间从头计算。整理、编辑、批处理、恢复及知识对照未完成时保护提交，写入权转移后不得再落对照报告。已完成。

### 已完成改动清单

- 先更新 `CLAUDE.md`、`docs/contracts.md`、`docs/architecture.md`、`README.md`，验收记录在 `docs/acceptance.md` 和本文件。第 1～3 项改动均保留。
- `core/lib/index.js` 的 `samplingEnabled`、`pauseSampling`、`observeOnce`、`schedulePoll` 区分启停选择与真实采样。切到仅手动时终止定时器，作废旧观察并清空等待中的自动任务。临时写保护不改变仅手动下原有的开关，正式交接为只读后停轮询。存储的 `busy` 返回具体原因，并核对局部编辑、知识对照和原有各队列。`knowledgeDiff` 覆盖完整请求计数，`generateKnowledgeDiff` 只在落盘时进入串行队列。
- `core/lib/study.js` 仅在偏好保存成功且采样许可变化时调用 `onCaptureChange`。`server/index.js` 的偏好事件只附带采样许可，`web/app.js` 的 `handleEvent` 跨窗口同步按钮。`web/storage.js` 优先显示具体等待原因，忙时不展示准备入口，完成后可重新检查。
- `core/lib/storage-session.js` 的 `checkDeletion`、`checkIdle`、`checkAction` 复核空闲并返回 `storage-busy`。独立报告走 `writeReport` 与 `verifyWriter`，不写入学习事务。`core/lib/storage-io.js` 的 `verifyLegacy` 在旧库落盘前核对设备绑定和档案目录。档案库复用清单、设备与分卷校验。
- 10 个新增测试在 `core/test/{controller,knowledge-diff-engine,note-delete,server-integration,storage,w4-concurrency-acceptance}.test.js`。测试库、临时脚本和浏览器截图均在系统临时目录。

### 已运行验证与真实结果

- 修复前，两个运行时均复现仅手动空闲时仍被拒绝、连续观察跨暂停累计和旧对照请求在只读后落盘。Chrome 在启用和交接时均返回 409「请暂停自动收录，并等待正在处理的任务完成」。显式停轮询后两个准备请求为 200。交接后新对照请求为 409，旧请求却返回 200 且报告确实存在。
- 新增用例先失败再通过。最初对照样本有 10 位 YouTube 编号且未提供真实字幕文件，改成 11 位和成对的模拟字幕后验证。浏览器脚本先因 /var 与 /private/var 的别名断言失败，改按同一目录校验。首版浏览器样本遗漏主题标签导致 `theme-empty ×2`，补齐虚构标签后换新库重跑。未放宽业务检查。
- 最终开发 Node v26.15.1 和内嵌 arm64 Node v24.15.0 依次运行工作区 `cd core && node --test` 均 932/932，零失败、取消、跳过。专项 10/10。各运行时独立对照 12 组通过。语法检查 199 个文件。评分基准 63/630 篇 P95 为 17.659/28.825 ms。Chrome 双窗口实测与最后临时库自检和恢复结果见 `docs/acceptance.md` 文末，服务均已退出。无待处理测试失败。
- 临时证据在 `$TMPDIR/seen-verify-HVeT3kXL/`，含 `baseline.log`、`diff.log`、`samples.log`、`red*.log`、`green-final.log`、`final-v*.log`、`after-v*.log`、`syntax.log`、`benchmark.log`、`web-final.log` 和 `browser-DS9LHI/{*.png,cli.self,cli.preview}`。系统可能回收，优先使用仓库测试。

### 未完成事项与下一步第一条指令

1. 第 1～4 项已在工作区完成且未提交。先完整读本文件及 `CLAUDE.md`，运行 `git status --short --branch` 与 `git rev-parse HEAD`。截至交接，`main` 仍为 `7da2cac7f0cb89d2ef8e54ff200b4eaf545c23db`，39 份已修改，未跟踪的 `AGENTS.md`、`HANDOFF.md`、`core/lib/note-locator.js`、`core/test/auto-block.test.js` 都要保留。
2. 汪已确认第 5 项完整方案。上次会话在更新规范及新增部分回归测试后中断，本次接续实现和验收，见文末。

### 关键约束与已排雷结论

- `status.polling` 是启停选择，`today.capture` 是偏好许可。仅手动空闲时两者可以一真一假。不要把切换仅手动直接改为永久停轮询。知识对照等待模型时不持学习档案提交锁，仍能重温。准备、确认和报告写入分别核对。
- 仅验证工作区、隔离的模拟数据、本机模型替身、合成前台快照与菜单栏状态接口。未操作已安装的客户端，未实测原生 AX 或两台 Mac 间的云同步。外部设备在最后核验与文件创建之间变更仍有窗口。不得在真实库演练，未授权删除用户文件、迁移、提交、推送、打包、安装或发布。

## 第 5 项 · 2026-12-25 学科手册与可见笔记同步

### 当前总目标与验收标准

最后一篇可见笔记离开学科后，已有手册不再列出旧链接，恢复时链接回归。只写归属明确的有效自动区，保留区外原文，不为已空学科或非当前布局补建手册。两种布局、旧库与档案库、控制器及网页均已验收。

### 已完成改动清单

- 沿用上次已确认并更新的 `CLAUDE.md`、`README.md`、`docs/architecture.md`、`docs/contracts.md` 及首批 8 个测试。补充契约、`docs/acceptance.md` 和本交接。第 1～4 项已有改动保留。
- `core/lib/rebuild.js` 的 `knowledgePageSnapshot`、`planManuals`、`manualPathKey` 和 `rebuildKnowledgePages` 分开统计可见内容、选取手册。按登记和两种固定路径查冲突，局部重建也核对未选中的路径。空列表沿用「暂无视频」。`scripts/maintain-vault.mjs` 的预演共用可见统计。
- `core/lib/obsidian.js` 的 `subjectManualRelPath`、`updateSubjectManual`、`writeAutoPage` 和 `atomicWrite` 在原有串行写入内处理只更新已有手册、路径冲突、符号链接及提交前复读。`core/lib/note-check.js` 的 `matchesSubjectManual` 只接受开头唯一且一致的类型、学科、标题。`core/lib/note-sections.js` 增加两条提示。`core/lib/index.js` 的 `reportPageIssues` 保留未核对页面的提醒，同一冲突路径只报一次。
- `core/test/auto-block.test.js` 和 `core/test/note-delete.test.js` 合计新增 15 项，包含两种布局同步、恢复、学科合并与撤销、路径和登记冲突、异常标记、写入前移走、局部重建提醒和预演。未改变删除流程、学习档案格式、网页或原生客户端。

### 已运行验证与真实结果

- 修复前开发版 12/12 组清空学科后残留两条链接，4 组合并、4 组切布局同样残留。Chrome 也复现。原 8 个回归均先失败，追加测试复现预演多算学科及同路径重复提醒。最终专项 20/20，开发 Node v26.15.1 与内嵌 arm64 Node v24.15.0 串行运行工作区 `cd core && node --test`，各 947/947，零失败、取消或跳过。语法 199 文件、评分基准及 `git diff --check` 通过。
- 两种运行时共 48 组含对照学科的隔离演练、24 组整库最后一篇演练，均核对手册自动区。另有 16 组维护命令对照，档案库按设计拒绝命令行写入。两轮 Chrome 各 4 库均通过。首次脚本等待外部清理后上方摘要自动更新，实际需点「重新检查」，改按真实入口重新核对通过。附加脚本曾将 `/var` 与 `/private/var` 别名误判为越界，改用真实路径核对隔离目录后重跑。详见 `docs/acceptance.md` 文末。
- 证据在 `$TMPDIR/seen-verify-tNfOfuz3/`，含 `before*.jsonl`、`red.log`、`dry-red.log`、`warn-red.log`、`scope-done.log`、`final-v*.log`、`verified-*.jsonl`、`extra-v*.log`、`last-v*.jsonl`、`benchmark.log`、`syntax-final.log`、`web-*.log`、`finalweb/*/{*.png,cli.self,cli.preview}`。临时文件可能被系统回收。服务均已结束。

### 未完成事项与下一步第一条指令

1. 新会话先完整读本文件与 `CLAUDE.md`，执行 `git status --short --branch` 和 `git rev-parse HEAD`。交接时 `main` 仍是 `7da2cac7f0cb89d2ef8e54ff200b4eaf545c23db`，39 份已修改，未跟踪的 `AGENTS.md`、`HANDOFF.md`、`core/lib/note-locator.js`、`core/test/auto-block.test.js` 必须保留。
2. 下一项只讨论第 6 项「本轮复测」。核对 `core/lib/study.js` 的 `retestState`、`retestAdd`、`retestAnswer`、卡片读取与题目版本，`server/index.js` 的复测接口和 `web/study.js`。先在独立临时库复现加入复测后移出、删除、改题仍可读或答，加入未变更的对照组。网页避免刷新整页导致本轮主动清空。保留正式排期与答题历史。
3. 先向汪报告第 6 项证据与完整方案，得到本项确认再改。每次只做一项，独立验收后更新交接并提示新开对话。第 6～7 项和两个优化未实施，不延用第 5 项的授权。

### 关键约束与已排雷结论

- 仅处理登记学科的两条已知手册路径。改名、移到别处或无法确认归属时不扫描、不自动重绑。异常文件保留原样，故其中旧链接也可能保留。外部编辑仍可能发生在最终核对与替换之间。自检通过不能单独证明手册链接正确。
- 另记两个独立观察，未纳入本项。旧库彻底删除或外部清理整库最后一篇后，8/8 组重启进入 `storage-unregistered` 只读，见 `core/lib/storage-guard.js` 的 `storageReason`，没有放宽保护。网页清理成功后 `web/storage.js` 只替换清理面板，上方仍显示上次摘要，点「重新检查」即可核对。不要自动并入第 6 项。
- 未操作真实笔记库、已安装应用或真实模型。未授权删除用户文件、迁移、提交、推送、打包、安装和发布。

## 第 6 项 · 2026-12-25 本轮复测与当前原题同步

### 当前总目标与验收标准

汪已确认完整方案，当前会话已实施并验收。复测需有可见登记、有效原卡、相同题目内容版本和本次加入编号。移出、删除、外部清理、撤题和实质改写后旧题不可读答，恢复收录不自动恢复已失效的题。暂时读不到原文时可重试。复测不改正式排期和答题历史。

### 已完成改动清单

- 先更新 `CLAUDE.md`、`README.md`、`docs/contracts.md`、`docs/architecture.md`，验收见 `docs/acceptance.md` 和本交接。第 1～5 项保留。
- 新增 `core/lib/retest.js`，由 `createRetest` 的 `run`、`check`、`sources`、`forget` 串行核对临时队列，不缓存题文。`core/lib/study.js` 的 `pool`、`read`、`edit`、`write` 复用本次原卡读取，处理单篇核对、读取失败、身份冲突、移出和删除。`core/lib/index.js` 和 `core/lib/storage-session.js` 通过 `onReconcile` 在外部清理成功后撤销对应条目。
- `server/index.js` 增加只读 `GET /api/retest`。`web/study.js` 的 `checkRetest`、`renderRetestView`、`renderRetestSummary`、`appendRetry` 及加入按钮处理进入、切题、揭晓、冲突、重试和慢响应。自动切题保持答案收起。清空后可直接重加。
- `core/test/learning.test.js`、`core/test/server-integration.test.js`、`core/test/study-ui.test.js` 合计新增 13 项，更新原有复测契约测试。未改菜单栏和档案格式。

### 已运行验证与真实结果

- 修复前，两个运行时 × 两种库 × 两种布局均复现旧题可读答。Chrome 复现正式题库 2 题而复测 3 题，旧页可给同号新版评分。最初专项 4/13，追加用例暴露迟到响应重绘下一题、清空后不能重加和可见视频身份冲突漏判。
- 最终专项 18/18。开发 Node v26.15.1 和内嵌 arm64 Node v24.15.0 在工作区串行执行 `cd core && node --test` 各 960/960，零失败、取消或跳过。语法检查 200 个文件、正式评分基准及差异检查通过。8 组控制器各 11 个场景，Chrome 159.0.8154.113 两批共 8 套隔离库，末态自检零错误零警告，恢复预演均通过。首次多行脚本误填字面换行导致 StopIteration，纠正后使用新库重测通过。服务均已结束。
- 临时证据在 `$TMPDIR/seen-verify-t8j7z4fO/`，含修复前 `report.md`、`red.log`、`slow-red.log`、`extra-red.log`、`final-scope.log`、`final-{dev,app}.log`、`final{dev,app}.json`、`benchmark.log`、`syntax.log`、`webfinal-*/` 和 `webend-*/` 的截图与记录。系统可能回收，优先使用仓库测试。

### 未完成事项与下一步第一条指令

1. 完整读 `HANDOFF.md` 和 `CLAUDE.md`，运行 `git status --short --branch`、`git rev-parse HEAD`。交接时 main 仍为 `7da2cac7f0cb89d2ef8e54ff200b4eaf545c23db`，40 份已修改，未跟踪的 `AGENTS.md`、`HANDOFF.md`、`core/lib/note-locator.js`、`core/lib/retest.js`、`core/test/auto-block.test.js` 必须保留。第 1～6 项未提交，不重复实施。
2. **下一会话只讨论第 7 项「菜单栏轻复习题数缓存」**。核对 `core/lib/study.js` 的 `menu`、`signature`、`cachedDeck`、`preparing`、`pool`、`read('cards')`，以及 `core/lib/index.js`、`server/index.js` 的状态接口和菜单栏轮询。临时库预热后模拟 Obsidian 增删题目，先仅轮询状态，避免打开轻复习提前刷新。再做主动读取对照。记录耗时、原文读取频率和权限异常，区分状态接口与原生菜单实测。
3. 先向汪给证据与完整方案，讨论有界更新，避免每五秒扫描全库。获第 7 项单独确认再改。每次只做一项，验收后更新交接并提示新开对话。两个优化和第 5 项另记的两个观察均未并入。

### 关键约束与已排雷结论

- 正式评分 revision 不表示题目内容，旧多行卡可能保留相同 cardId。加入需 contentRevision，作答和单题清除另需 entryId。缺少必要字段的旧请求会被拒绝，网页与服务需配套使用。整页刷新清空本轮沿用原行为。
- 保留登记但暂时不可读时只隐藏，文件恢复后只接回同版题。页面在下一次取题、切换、揭晓或提交时核对，不持续监控外部编辑。最后核对之后仍可能发生外部改动。不得在真实库演练，未授权删除用户文件、迁移、提交、推送、打包、安装或发布。

## 第 7 项 · 2026-12-25 菜单栏轻复习题数

### 当前总目标与验收标准

汪已单独确认方案，实施和独立验收完成。外部增删题后不打开网页，只查询菜单栏状态，在正常 5 秒轮询且核对耗时小于 5 秒时，40 秒内更新。后台检查有间隔，变化和失败的篇目才重读，保留当天选题规则。已知结果不完整、权限受阻或超过一分钟未核实时隐藏数字。

### 已完成改动清单

- 先更新 `CLAUDE.md`、`README.md`、`docs/contracts.md`、`docs/architecture.md`，完成后记录 `docs/acceptance.md` 和本交接。第 1～6 项已有改动全部保留。
- 新增 `core/lib/menu-cards.js`。由 `createMenuCards` 的 `sync`、`update`、`prepare`、`count`、`read` 按登记和文件版本管理内存缓存。30 秒后台核对，失败篇目 5 秒后可重试。整轮一起生效，过时结果不能更新新记录。不设常驻定时器。
- `core/lib/vault-path.js` 的 `safeReadSnapshot` 在一次受保护的路径解析内比对文件编号、大小和纳秒级修改及状态变更时间。`core/lib/obsidian.js` 的 `readVaultText` 及 `core/lib/note-versions.js` 的 `readRegisteredFile` 传递条件读取结果。普通读取沿用原入口。
- `core/lib/study.js` 的 `menu`、`readRow`、`pool`、`read`、`write` 区分无法读取与确实零题。主动取题仍读原文，局部修改后作废对应缓存。`core/lib/index.js` 监听权限变化。新增 `core/test/menu-cards.test.js`。未修改 Swift、网页、服务协议格式和学习档案结构。

### 已运行验证与真实结果

- 修复前 8 组控制器复现，两个本机 HTTP 服务均在 60 秒内连续 13 次状态返回旧值。修复后，两套服务共 6 次外部变化，首次读到正确数字用时 35.001～35.003 秒，均在 40 秒内。另有 8 组控制器和 63/630 篇合成库验收。开发 Node v26.15.1 与内嵌 arm64 Node v24.15.0 串行全套各 973/973，零失败、取消、跳过。专项各重复 5 次，每次 13/13。语法 202 文件、评分基准及差异检查通过。详见 `docs/acceptance.md` 文末。
- 过程问题均已解决。首次隔离 HTTP 监听被沙箱拦截，允许本机回环后相关 119 项全通过。首版逐篇反复解析路径耗时较高，已合并核对。第一次内嵌全套 971/972，多篇未同时生效，测试在第二篇未完成时推进时钟，现已按整轮生效并增加慢读对照。测试钩子首版漏传路径，核对父进程后只结束本轮挂起的测试子进程，已改为有界等待。临时演练首次在取题后回拨时钟，触发过期隐藏，改在取题前恢复实时时钟再评分。
- 证据在 `$TMPDIR/seen-verify-GjGkyn2O/`。修复前见 `report.md`、`red.log` 和 `http-*-local.log`。最终见 `final-{dev,app}.log`、`repeat-*.log`、`post-verified.log`、`perf.log`、`check.log`、`benchmark.log`、`http-final-*.log` 和 `MenuProbe.swift`。系统可能回收。测试服务已结束。

### 未完成事项与下一步第一条指令

1. 新会话先完整阅读本文件、`CLAUDE.md`，核对 `git status --short --branch` 和 `git rev-parse HEAD`。交接时 main 仍为 `7da2cac7f0cb89d2ef8e54ff200b4eaf545c23db`，40 份已修改。未跟踪的 `AGENTS.md`、`HANDOFF.md`、`core/lib/{note-locator,retest,menu-cards}.js`、`core/test/{auto-block,menu-cards}.test.js` 全部保留。
2. 原七项均已完成且未提交，无需重新实施。若汪继续原清单，建议下一会话只讨论第一项优化「问答检索」。先读本文件「两项优化」、`core/lib/vault-search.js`、`core/lib/retrieval.js`、`scripts/check-learning.mjs` 和相关测试。先固定独立自然问题样本，复核完整词、原篇前五、首条相关结果排名、字幕定位和耗时。不以原来的 586 个词条直接代替真实问题，不向模型发送真实库内容。
3. 先报告证据和完整方案，等汪单独确认后再修改。一次只做一项，独立验收后更新交接并提示新开会话。常驻任务队列优化及第 5 项另记的两个观察未并入。尚未获得下一项实施授权。

### 关键约束与已排雷结论

- 保留每 5 秒取状态和最多 3 题的默认排期。只在状态请求到来时触发核对，不扫描未登记文件。外部文件的所有可见属性都不变时可能漏检，主动全量读取可校正。完成保存、云同步、原文可读与轮询持续是时限前提。未操作真实 Obsidian、原生窗口或已安装的应用。
- 未授权删除用户文件、真实库演练、迁移、提交、推送、打包、安装或发布。

## 第 8 项 · 2026-12-25 问答检索自然问法优化（工作区，未发布）

### 当前总目标与验收标准
在不读取真实笔记库、不引入联网或向量依赖的前提下，让中文自然问法的复合词命中和正文排序稳定，保持 W3.1 固定检索基准、字幕证据边界与既有隐私规则。自然虚构样本原篇前五和首位均应保持通过，字幕定位按直接证据至少九成在 ±15 秒内。

### 已完成改动清单
- `core/lib/vault-search.js` 新增中文复合词候选、停用边界和 `selectSpecificTerms`。搜索排序按具体正文词长度加权，包含关系中的短词不重复抬分。
- `core/lib/retrieval.js` 的 `scoreLine` 复用 `selectSpecificTerms`，字幕行定位不再让复合词的短片段重复计分。
- `core/test/fixtures/natural-retrieval.json` 固定 18 个自然问题和 10 个字幕定位样本，全部复用虚构 W3.1 临时文档。
- `core/test/vault-search.test.js` 新增复合词单测、自然问题排序基准和字幕定位基线。
- `docs/contracts.md` 更新全文检索的复合词、具体词和正文加权规则。`docs/acceptance.md` 增加本项验收记录。

### 已运行验证与真实结果
- 修复前自然问题基线为原篇前五 18/18、首位 17/18。稳定反例是「学习率太大为什么会导致训练过程来回震荡」，无关《费曼学习法》因标题含「学习」排在《梯度下降》前。
- 修复后虚构库重复 5 轮为首位 90/90、前五 90/90、MRR 1.000。进程内耗时中位数 4.7 ms、P95 5.6 ms、最大 17.7 ms。
- W3.1 固定基准仍为 Recall@5 1.000、MRR 1.000、字幕定位 12/12。自然问法字幕定位按直接证据标注为 9/10 在 ±15 秒内。
- 开发 Node 26.15.1 与内嵌 arm64 Node 24.15.0 各运行 `cd core && node --test`，均为 976/976，零失败、零跳过。`npm run check` 通过 202 个文件，`git diff --check` 通过。
- 尚未运行真实库、真实模型、应用窗口或菜单栏演练。没有提交、推送、打包、安装或发布。

### 未完成事项与下一步第一条指令
1. 语义改写边界仍保留在自然样本中。问题使用「怎么缓解」，字幕只写「降低风险」，定位到诊断句而非直接的正则化句。当前方案只保证可证明的原词证据，没有伪造语义命中。
2. 如果继续本项，先讨论是否需要单独的语义扩展方案，再决定是否新增模型调用或本地词典。不要把自然样本的 9/10 误报成开放式问题准确率。
3. 如果转向其他原清单，先读本节及顶层「两项优化」记录，保持一次只做一项。

### 关键约束与已排雷结论
- 复合词候选必须在查询原文中连续出现，停用词边界不能跨越。`selectSpecificTerms` 只排除被更长词包含的短词，不改变字幕或笔记正文。
- 现有 W3.1 夹具和全部 976 项回归均通过。完整测试首次在沙箱中因本机回环监听被 `EPERM` 拒绝，允许本机回环后两套运行时均通过 976/976。
- 自然样本仅使用 `core/test/fixtures/` 的虚构文档，未向模型发送任何材料，也未操作真实库。

## 第 9 项 · 2026-12-25 问答检索有限本地语义层（工作区，未发布）

### 当前总目标与验收标准
在不读取真实笔记库、不联网、不调用模型和不改变字幕证据边界的前提下，为已经有直接原词锚点的自然问法增加有限、可审计的本地候选排序扩展。扩展词不能单独带入篇目，也不能生成字幕引用。

### 已完成改动清单
- 新增 `core/lib/query-expansion.js`。`expandQueryTerms` 仅对带实质锚点且含「缓解」的查询追加「降低风险」，规则表通过 `LOCAL_QUERY_EXPANSION_RULES` 暴露，便于审查和后续逐条增加。
- `core/lib/vault-search.js` 在搜索入口接入扩展结果。原词保留原有权重，扩展词权重为 1，且篇目必须存在原词直接命中。未接入 `locate`、`retrieveEvidence` 或模型提示词。
- `core/test/vault-search.test.js` 新增扩展正例、无锚点不扩展、无关篇目隔离、低权重排序和直接字幕证据边界测试。
- `docs/contracts.md`、`docs/architecture.md`、`README.md` 和 `docs/acceptance.md` 记录扩展边界与本项验收。

### 已运行验证与真实结果
- 专项 `cd core && node --test test/vault-search.test.js` 连续 5 轮均为 14/14。
- 开发环境在允许本机回环后运行 `cd core && node --test` 为 977/977，0 失败、0 取消、0 跳过。沙箱内首轮失败原因为既有 HTTP 测试监听 `127.0.0.1` 被 `EPERM` 拦截，放行本机回环后全部通过。
- `npm run check` 通过 203 个文件，`git diff --check` 通过。没有真实库、真实模型、原生窗口或已安装应用演练。

### 未完成事项与下一步第一条指令
1. 第 9 项已完成，未授权提交、推送、打包、安装或发布。若继续优化，先建立新的独立正负例集，再逐条讨论是否加入词典，不能直接扩写通用同义词。
2. 扩展词仍不参与字幕定位和证据接口。若未来要覆盖“降低风险”与“正则化”的因果关系，需单独设计语义证据协议，不能在当前词典中硬编码。
3. 原七项和第 8～9 项均为工作区改动，下一会话应先读本节和 `git status --short --branch`，不要重复实施。

### 关键约束与已排雷结论
- 目前唯一登记规则是「缓解 → 降低风险」。没有实质原词锚点的查询不扩展，只有扩展词命中的篇目不入选。
- 扩展结果只影响候选排序，原词仍占主权重。`locate` 和 `retrieveEvidence` 仍只按原问题直接词命中，已有 9/10 自然问法字幕定位边界保持不变。
- 未引入联网、模型调用、向量依赖、缓存、schema 变更或真实库写入。工作树未提交，未推送，未打包，未安装，未发布。

## 第 10 项 · 2026-12-25 问答检索扩展词边界加固（工作区，未发布）

### 当前总目标与验收标准
让已经登记的「缓解 → 降低风险」候选扩展识别短插入表达，例如「降低过拟合风险」，同时拒绝跨标点或空白的拼接；扩展仍只影响全文候选排序，不进入字幕定位和证据接口。

### 已完成改动清单
- `core/lib/query-expansion.js` 新增 `findExpandedTermMatch`。连续扩展词优先，唯一规则允许固定前后词之间插入最多 6 个汉字、字母或数字，不跨标点、空白或句子边界。
- `core/lib/vault-search.js` 统一标题、正文和片段计算的扩展词命中位置，保留原词主权重和原词直接命中门槛。
- `core/test/vault-search.test.js` 新增独立正负例，验证「降低过拟合风险」升权、跨句表达不命中、无关风险页仍被排除，并保持字幕证据只按原问题词定位。
- `docs/contracts.md`、`docs/acceptance.md` 补充受限插入表达边界。

### 已运行验证与真实结果
- `cd core && node --test test/vault-search.test.js` 为 15/15。
- `npm run check` 通过 203 个文件，`git diff --check` 通过。
- 开发环境完整 `cd core && node --test` 为 978/978，0 失败、0 取消、0 跳过。新增 1 项独立回归后总数由 977 增至 978。

### 未完成事项与下一步第一条指令
1. 本项代码与回归已完成，若继续扩大词典，必须重新建立独立正负例集，不得直接添加通用同义词。
2. 检查 `git diff --stat` 与 `git status --short --branch`，确认当前改动范围后再决定是否需要单独授权提交。
3. 本项仍未提交、推送、打包、安装或发布。

### 关键约束与已排雷结论
- 目前没有新增同义词规则，仍只有「缓解 → 降低风险」一条扩展规则；短插入只是该规则的受限表面表达。
- 扩展词没有接入 `locate`、`retrieveEvidence`、模型提示词或字幕引用，不能生成语义推断证据。
- 独立负例使用跨句「降低成本。随后讨论风险」，证明匹配不会跨标点拼接；完全无原词锚点的篇目仍不能因扩展词入选。
