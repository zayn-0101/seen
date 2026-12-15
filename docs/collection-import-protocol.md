# E5 · B 站多 P / YouTube 合集分批导入协议（v2 草案）

状态：草案 v2，已通过 2026-12-16 第 2 轮独立只读评审（E5-01～E5-06 全部关闭）。本协议只定义 Track B E5，不授权 E5 之外的任何改动。

## 1. 目标与硬边界

E5 在现有「单条链接进同一个整理队列」的基础上，为 B 站同一 BV 的多个分 P、YouTube 的播放列表提供**先预览、后选择、分批入队**的入口。它不改变现有 `/api/scan` 的同步语义，也不替代单条链接的 `/api/queue/accept`、`/api/queue/cancel` 和 `/api/tasks`。

- 预览必须先于入队；用户主动选择条目并发起入队前，不产生任何任务或状态变化。
- 条目必须保留平台原始顺序和各自的独立身份：B 站沿用 `bilibili:<BV>:p<n>`，YouTube 沿用 `youtube:<videoId>`；同一 BV 的 P1 = `p1`，不再因只比 BV 而互相覆盖或误判已收录。
- 预览逐条标注 `new`（可导入）、`queued`（已在整理队列的非终态任务）、`collected`（已收录）、`removed`（已移出）等状态；已收录、已移出或在队列中的条目不能再次入队。
- 一次 `POST /api/collection/enqueue` 最多 20 个索引；队列本身继续使用 `createTaskQueue` 的 `maxPending=8`、`maxPreparing=1`。**不修改队列参数，不以内部 `size()` 推算空位**，以 `enqueueTask` 的实际返回 `queue-full` 为唯一满队信号。注意 `maxPending=8` 只是等待位而非总容量：`maxPreparing=1` 时空队列的首项立刻转 preparing，还能接 8 条 pending（满前可连续接受 9 条活任务），第 10 条才 queue-full；不得写死 8 或 9。
- 队满时不得回滚已经成功入队的任务，也不得跳过队满项继续处理后面的条目。响应返回 `remainingIndexes`，稍后可用同一个 preview 再次提交这些索引（队满恢复）。
- 服务端没有任何自动重试、定时补队或自动“下一批”：停止后续项就是不再提交 `remainingIndexes`。已经入队/在跑的任务不因“停止后续”而被取消；需要时使用现有 `POST /api/queue/cancel` 逐个取消（`committing` 仍不可取消）。
- 不新增运行时依赖，不新增持久化字段，不自动迁移存量，不改 `/api/scan` 同步语义，不改既有单条入队/任务快照/取消状态机。

## 2. 合集、顺序与条目身份

只有下面两类输入是可预览合集：

1. **B 站多 P**：链接含可识别的 BV 号（大小写归一为 `BV` 开头），`GET` 现有 `fetchView(bvid, 1, { signal })` 返回的 `pages` 长度 ≥ 2。链接自带的 `?p=N` 不缩小范围：预览总是从 `pages` 的第一项到最后一项的完整原顺序。每一项的 `index` 是 `pages` 数组位置（从 1 起），`page` 是原 `page.page`，`part` 是原 `page.part`，`durationSec` 是 `page.duration`，`identity` 是 `videoIdentity({ source: "bilibili", bvid, page: page.page })`，标题用现有 `buildBiliDisplayTitle({ seriesTitle: view.title, part: page.part, page: page.page })`。条目规范 URL 为 `https://www.bilibili.com/video/<BV>?p=<page.page>`。
2. **YouTube 播放列表**：必须用 `new URL(url)` 解析后校验，不能用 `isYoutubeUrl`（它是子串检查，`https://evil.example/youtube.com/playlist?list=x` 也会为真）：只接受 `http:`/`https:`、username 与 password 字段为空，hostname（小写）为 `youtube.com` 或 `*.youtube.com`，也可 `youtube-nocookie.com` 或 `*.youtube-nocookie.com`；再要求 URL 的 `list` 参数为非空、长度 1–128、只含 `[A-Za-z0-9_-]`。服务端只把规范化后的 `https://www.youtube.com/playlist?list=<id>` 交给 yt-dlp 的播放列表枚举（不得用原始用户字符串拼命令）。以 yt-dlp 返回的 `entries` 数组原顺序为准，`index` 为数组位置（从 1 起）；`identity` 为 `youtube:<11 位 videoId>`，`url` 为 `https://www.youtube.com/watch?v=<videoId>`，`title` 为条目标题，`durationSec` 为数值或 `null`。`page`、`part` 为 `null`。

若可读出的合集条目总数少于 2（单个视频、单 P）→ 409 `not-a-collection`。若总条目 > `COLLECTION_MAX_ITEMS = 200` → 409 `collection-too-large`，**不得静默截断**。除“每页的分页切分”外，绝不重排、不按标题排序、不去重后改变原位置。

同一合集里若出现相同的规范化身份：位置全部保留，最早出现的那个按通常状态计算，其余状态为 `duplicate` 并带 `duplicateOf: <最早 index>`，均不可入队。没有可用 11 位 videoId 或条目不可用的位置状态为 `unavailable`，也不可入队；这些位置仍占原 `index`。

## 3. 预览与分页（只读、内存态）

`POST /api/collection/preview`

请求 `{"url": "<合集链接>"}`。成功 200：

```json
{ "ok": true, "previewId": "<随机 128 位十六进制>", "source": "bilibili" | "youtube", "title": "<合集标题>", "sourceUrl": "<规范化地址>", "total": 42, "page": 1, "pageSize": 20, "totalPages": 3, "hasMore": true, "expiresAt": 1760000000000, "items": [ /* 第 1 页 */ ] }
```

分页：`GET /api/collection/preview/<previewId>?page=1&pageSize=20`。`page` 默认 1，必须是 ≥1 且 ≤ `totalPages` 的整数；`pageSize` 默认 `COLLECTION_PAGE_SIZE_DEFAULT = 20`，允许 1–`COLLECTION_PAGE_SIZE_MAX = 50` 的整数。非法 → 400 `invalid-page`。成功返回 §3 同样字段与**该页**的 `items`，无 `previewId` 生成副作用。

`items` 的每项字段：

`{ "index": 1, "identity": "bilibili:BV...:p1", "source": "bilibili", "status": "new", "title": "...", "durationSec": 123, "page": 1, "part": "...", "url": "https://..." }`；每项都带与 preview 相同的 `source`（`bilibili | youtube`，后续用它组成 `enqueueTask` 入参）；`duplicate` 项另带 `duplicateOf`。`status` 只取 `new | queued | collected | removed | duplicate | unavailable`。

**状态判定（每次读预览页时现算，不写回缓存）**：

- `collected`：`getHistory()` 中存在 `videoIdentity(row) === identity` 的**可用已收录行**：`row.notePath` 为真且 `row.status` 不是 `failed`/`incomplete`（没有 `status` 的旧行视为正常）。`buildHistoryFromState` 会把失败/不完整行也留在历史里，不能把这些行误判成已收录而阻止重试——它们在预览应为 `new`（或 queued）。
- `removed`：没有活跃笔记，且 `Object.values(state.removed || {})` 中存在 `videoIdentity(row) === identity`。
- `queued`：`getHistory()` 与 `removed` 都不匹配，且 `engine.listTasks()` 中存在同队列键且状态为 `queued | preparing | ready-to-commit | committing` 的任务。队列键用现有 `identifyInput({ url: item.url, source: item.source }).key`（即 `seenKey`）规则：B 站 P1 为 `bvid:<BV>`，p>1 才为 `bvid:<BV>:p<n>`；YouTube 为 `youtube:<id>`；终态任务的残留快照不算，已失败/已取消且无新记录者为 `new`。
- `new`：以上都不是，且不是重复/不可用。判定优先级：活跃 `collected` > `removed` > `queued` > `new`；同身份后项 `duplicate` 不参与上述状态；无效项 `unavailable`。

**预览存储**：仅进程内 Map，不写 state、不写文件、不发 `saved`、不建任务、不调用重建、不写日志内容。`COLLECTION_PREVIEW_TTL_MS = 10 * 60 * 1000`，`previewId` 随机不可猜；`COLLECTION_PREVIEW_MAX = 20`，超过时逐出最旧。过期/未知统一 409 `collection-preview-expired`，清除旧项，要求重新预览。重启后全部消失是预期行为（无持久化）。

## 4. 受控分批入队（唯一写入口）

`POST /api/collection/enqueue`，请求体 `{"previewId": "...", "indexes": [1, 2, 3]}`。

1. `previewId` 必须命中未过期预览；`indexes` 必须是非空、元素是 1..`total` 的整数、无重复、长度 ≤ `COLLECTION_ENQUEUE_BATCH_MAX = 20`。否则 400 `invalid-index`（`previewId` 不合法用 `collection-preview-expired`）。服务端把索引按升序处理（与页面顺序一致），无论请求数组原顺序如何。
2. **先整批预检，再入队；预检失败不产生任何任务**：用 §3 现算每个所选项的状态。只要有一个不是 `new`（`queued`/`collected`/`removed`/`duplicate`/`unavailable`），返回 409 `collection-entry-unavailable`，附 `blocked: [{index,status}]`（按 index 排序）。不做“部分跳过”。
3. 预检通过后按 index 升序逐个调用现有 `engine.enqueueTask({ url: item.url, title: item.title, source: item.source })`。同一个 JS 轮次内完成“状态检查 → 入队”，不得在二者之间 await 其它用户请求。任何 `enqueueTask` 返回 `{ok:false, code:"queue-full"}` 时，**立即停止，当前项与之后所有未处理项都留在 `remainingIndexes`**；此前成功入队的任务保留，不回滚。
4. 合法预览+合法选择一律返回 **202**（即便 acceptedCount 为 0，也是可恢复的队满结果）：

```json
{ "ok": true, "acceptedCount": 2, "accepted": [ {"index": 1, "identity": "...", "title": "...", "taskId": "task-..."}, {"index": 2, "identity": "...", "title": "...", "taskId": "task-..."} ], "remainingIndexes": [3,4], "stopped": "queue-full" }
```

   - 全部接受：`acceptedCount === indexes.length`、`remainingIndexes: []`、`stopped: null`。
   - 队满：`stopped: "queue-full"`；`accepted` 只含已取得 taskId 的项（可 0 个）。`remainingIndexes` 是选中索引中未成功入队者，升序、无重。客户端显示「稍后继续」：可拿原始 `indexes` 的 `remainingIndexes` 再次调用同一接口；成功接受的那部分已变 `queued`，不会重复入队。
   - `accepted[].taskId` 是唯一到现有任务快照的关联；后续以 `GET /api/tasks/:id` 或 SSE `task` 的 `state`、`message`、`notePath` 看每条的最终结果与失败原因。终态沿用既有：`committed | unchanged | partial | cancelled | failed | recovery-required`。不另建 batch 记录，不复制失败文本。
5. **停止后续项**：服务端只处理这一笔 20 以内的数组，不会自动追加、不设 timer、不重排。客户端不清空 `remainingIndexes` 不再调用即停止；已接受任务保持原样（要停掉用现有取消）。`GET /api/tasks` 的 `activeCount` 可用于提示仍在整理的数量。
6. 既有 `POST /api/queue/accept` 的行为（1–20 条、整批 all-or-nothing）不变；E5 不调用它入队。`POST /api/scan` 不变。

## 5. HTTP 状态与错误矩阵（E5 路由全部统一四字段）

E5 的 `/api/collection/*` 专属分发必须把**本协议路由可达的所有错误**统一为 `{ok:false, code, message, error}` 且 `error === message`；不得只覆盖业务校验而漏掉共享前置校验。其他路由的错误形状保持不变。

共享前置必须特别包装（现有 server 的 `validateApiRequest` 403/415 只有 `{ok:false,error}`，`readBody` 的 400/413 落到顶层 catch 也只有 `{error}`）：在 `server/index.js` 的 `/api/` 入口，对 `pathname.startsWith("/api/collection/")` 先按本表把 `validateApiRequest` 的 problem 转四字段、把 E5 自己 `readBody` 抛出的状态转四字段；E5 的路由分发和 catch 全部走同一个 error helper 并放在通用只读闸之前。`readBody` 上限是 1 MiB（超则 413）。矩阵漏项一律不得以裸 `{error}` 出场。

| HTTP | code | 触发 | message（固定） |
|---|---|---|---|
| 400 | `invalid-input` | 预览请求 url 不是非空字符串、超 2048 或含控制字符 | `请输入要预览的合集链接` |
| 400 | `invalid-page` | page/pageSize 解析失败或越界 | `分页参数无效` |
| 400 | `invalid-index` | indexes 非法（空、重复、越界、超过 20） | `所选条目无效，请重新选择` |
| 400 | `invalid-json` | 请求体不是有效 JSON | `请求内容不是有效的 JSON` |
| 400 | `invalid-json-object` | JSON 顶层不是对象（数组/null/标量） | `请求内容必须是 JSON 对象` |
| 403 | `invalid-request-host` | 请求 Host 无法解析 | `无效的请求地址` |
| 403 | `untrusted-request-host` | 请求 Host 不在本机白名单 | `请求地址不受信任` |
| 403 | `cross-site-request` | Origin/Sec-Fetch-Site 跨站 | `不允许跨站访问` |
| 409 | `not-a-collection` | 可读条目 < 2 | `这不是可以分批导入的合集` |
| 409 | `collection-too-large` | 可读条目 > 200 | `合集条目超过 200 条，暂不支持分批导入` |
| 409 | `collection-preview-expired` | previewId 未知/已过期/服务重启 | `预览已过期，请重新获取合集信息` |
| 409 | `collection-entry-unavailable` | 任一选中项不是 new（带 `blocked`） | `所选条目已收录、已移出或在队列中，请重新预览后再选` |
| 409 | `read-only` | 只读状态调用 enqueue | `engine.getConfig().readOnlyMessage` |
| 413 | `request-too-large` | 请求体 > 1 MiB | `请求体过大` |
| 415 | `unsupported-media-type` | POST 的 Content-Type 不是 application/json | `请求必须使用 application/json` |
| 404 | `collection-not-found` | `/api/collection/` 下未知子路或错误方法 | `没有这个合集接口` |
| 502 | `collection-fetch-failed` | 平台枚举失败/yt-dlp 不可用 | `暂时无法读取合集信息，请稍后重试` |
| 500 | `collection-internal` | 未预期内部错误 | `合集导入暂时不可用，请稍后重试` |

- `POST /api/collection/preview` 和预览分页不写任何持久状态，只读模式也允许；`POST /api/collection/enqueue` 的 `read-only` 必须由专用路由在 server 通用只读闸前返回上面完整四字段（不能只返回旧的 `{ok:false,error}`）。
- 只有 `POST /api/collection/preview`、`GET /api/collection/preview/:id`、`POST /api/collection/enqueue` 是 E5 新路由。不可添加隐藏的定时重试或后台任务。
- 所有 E5 错误响应都必须有 `ok:false`、`code`、`message`、`error`（`error===message`）；`collection-entry-unavailable` 另带 `blocked`。

## 6. 隐私、安全与一致性

- 预览只读平台公开元数据和内存中的 `state` 索引（`getHistory`/`state.removed`/`listTasks` 的键与状态）；绝不读笔记正文、字幕、手写区、个人回顾，也不把这些内容送模型或日志。
- 不记录 Cookie 值、API Key、原始请求头；B 站请求走现有 `fetchView` 的合法路径；YouTube 的 list id 经上述字符白名单后只拼固定的 `https://www.youtube.com/playlist?list=`，用参数数组执行 yt-dlp，不得 shell 拼接。
- preview 缓存只含平台元数据及规范 URL，不得包含 Cookie、鉴权或用户笔记正文。预览不会改变 `state.seen`，不触发 `markSeen`；是否已收录只能由 active history / removed 判定。
- 无新格式、无 schema 变更、无迁移、无新的 npm 依赖：只新增 HTTP 路由、控制器内存方法、`core/lib/collection-import.js` 纯函数（验证/映射/分页/状态）、对 `core/lib/youtube.js` 的 playlist 枚举 helper，以及对 `server/index.js` 的接线。不得改 `process-queue.js` 的限额与状态机。

## 7. 验收清单（实现后必须逐项有测试）

1. B 站多 P：`fetchView.pages` 全部按原序生成 index/identity/page/part/title；P1 与 P2/P3 身份不同且复用 `videoIdentity`；带 `?p=2` 的输入仍预览全组；`buildBiliDisplayTitle` 的 P1 与 P2+ 标题规则正确。
2. YouTube playlist：只接受合法 `list` 的 YouTube URL；只把规范化 playlist URL 交给 yt-dlp；entries 原顺序生成，缺失/非法 videoId 为 `unavailable` 不崩；同集合重复 videoId 保留位置并标 `duplicate` + `duplicateOf`；`total<2` / `>200` 分别 409。
3. 分页：默认/自定义 pageSize、首末页、越界与非数字、total/totalPages/hasMore；全页拼起来 index 1..total 不重不漏；preview 过期→409；最多 20 个缓存（最旧被逐）且不写 state/文件/任务。
4. 状态：新建为 new；有可用已收录行→collected；failed/incomplete 行即使还有 notePath 也不得算 collected（应为 new）；无 notePath 的行不算；在 state.removed→removed；队列有同键非终态→queued；终态失败/取消回到 new（无历史）；同身份 active 优先；重复/不可用不可入队；每次翻页现算，状态变更后会更新。
5. 入队守卫：空、非整数、重复、越界、>20 → 400 invalid-index 且 0 任务；任一选中项 collected/removed/queued/duplicate/unavailable → 409 collection-entry-unavailable 且整批 0 任务（blocked 列全）；所选全 new 才入队；输入索引乱序仍按原 index 升序入队且返回的 accepted 绑定正确 taskId；同一 preview 的并发 enqueue 只有一个请求能接受这些条目，另一个得到 collection-entry-unavailable，不产生重复 taskId。
6. 队满与恢复：按 `enqueueTask` 的实际 `queue-full` 首个失败即停止（不靠 `size()` 猜），此前任务保留、当前与后面全在 remainingIndexes；acceptedCount 0 也是 202 同形；等队列排出空位后只用 remainingIndexes 再次提交，所有未成功项最终都能被接受，无重复 taskId、无重复身份；停止后不自动再提交任何批次（无 timer/后台）。
7. 逐条结果：accepted[].taskId 在 `GET /api/tasks/:id` 可取到该条 task 的快照/状态/结果/失败原因；现有 SSE `task` 照常更新；不新增 batch 持久记录。
8. 只读与错误：readOnly 下 preview 与 page 仍可读；enqueue → 409 `read-only` 四字段（`error===message`）；全部错误码按 §5 的 HTTP/code/message 匹配；必须有 HTTP 测试覆盖 malformed JSON、超 1 MiB 请求体、错误 Content-Type、无效 Host/跨站（都四字段）、恶意 previewId/未知 id 不崩不露堆栈；旧 `/api/queue/accept` all-or-nothing、`/api/scan` 同步不受影响。
9. 安全与隐私：list id 白名单、URL 规范化、无 shell 注入（恶意 list 被 400）；`poll.log`/usage.json/state 不出现 Cookie、API Key、手写区或笔记正文；preview 不读任何笔记文件；不写 state.seen/removed/learning。
10. 回归：`npm run check && npm test` 原 810 项加新测全通过；`(cd menubar && ./build.sh)` 通过（如未改 menubar 以现有状态记）；隔离 `storage:preview`/`self-check`/`check-learning`；文档同步（protocol 评审记录、contracts、architecture、README、acceptance）。

## 8. 待评审确认 / 开放问题（初稿）

- 以上预览仅为内存态而非跨重启保存：是否符合“分页预览”的预期？是否需要在响应中把过期时间压成固定 TTL 就够？

## 9. 最低 UI 语义（`web`）

手动输入区提供「合集导入」入口；只有用户点击后才调用 preview，不随输入自动抓取。面板显示合集标题、total、分页（上一页/下一页）、每项原 index、标题、状态、时长；只允许勾选 `new`，本批勾选超过 20 条要阻止提交。点击「导入所选」才调用 enqueue；显示 accepted 的每条 taskId 及任务状态入口，以及 `remainingIndexes` 的「继续导入剩余（M）」按钮；队满时展示「队列已满，已入队 N 条，可稍后继续」并保留剩余。用户可点「停止继续」，只丢弃本地剩余列表、不发请求、不取消已接受任务。页面不自动轮询、不自动提交下一批；任务进度与失败原因沿用现有 `GET /api/tasks` / SSE `task` 的 state + message。

## 10. 评审记录

- 2026-12-16：v1（commit dfe781f，sha256 c23dee42…f0b5）Lane V 独立只读评审 **NEEDS_REVISION**：E5-01～E5-06（2 blocker、2 high、2 low），未进入实现。
- 2026-12-16：v2（commit 85cb5b8，sha256 8ef6a6a0…e239）Lane V 第 2 轮独立只读评审 **PASS**（0 blocker / 0 high / 0 medium findings）；E5-01～E5-06 全部 CLOSED，无新矛盾或遗漏。
