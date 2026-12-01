# 拾影 Seen 类型判定优化实施计划（三方评审统一版）

> 状态（2026-11-30）：阶段一、二、三已完成，随 v0.5.16 发布（<https://github.com/zayn-0101/seen/releases/tag/v0.5.16>）；evidence 分类器训练集 12/18、holdout 6/8，未达 gate，`config.typeClassifier` 默认保持 `model`。模板解耦、用户改类型/锁定、类型标签单源已生效。用户 10 篇抽查全部认可，观点类偏多属内容分布而非分类错误，目标定为「稳定 + 可改」，不再追分类准确率；evidence 模式保留为关闭的实验选项。

> 以下正文是 2026-11-30 实施前的计划，保留当时的判断、验收口径与风险分析；文中「当前」与发布步骤均指当时状态，落地结果与差异以状态行、代码和 docs/acceptance.md 为准。

## 评审结论

三个子代理分别从架构、实现测试、产品体验审查后，达成以下统一意见：

- 保留「类型与模板解耦 + 用户可改类型/锁定 + 改类型不重写正文」这条主线。
- 放弃加权评分和 0.08/0.30 这类阈值，改成固定决策表；权重无法解释，也会制造新的碰撞。
- 放弃 contentTraits 持久化。它只是 template 的派生视图，存到 state/笔记/历史只会漂移。
- 放弃 secondaryType。一个主类型 + 正文结构块足以表达「既像纪录又像访谈」，不再引入只显示不行动的次类型。
- 类型标签只保留 contentType 一个来源。模型不再输出 tags.types，标签索引按 contentType 派生。
- setNoteType 不再走 writeVideoNote，改成读文件 → patch → 备份 → atomicWrite；锁的权威来源是笔记 seen-meta，state 是缓存。
- 审计不再用同一批 26 条既调参又验收。先跑当前代码基线，标签冻结，分 18 训练 / 8 holdout；不达标就不默认启用 evidence 分类器。
- 加一个阶段 0：用 10 行勾选表确认「13/26 观点」是误判还是内容本身；用户不做，就把目标降为稳定 + 可改，不承诺减少观点。

---

## 一、目标与总验收

### 目标

1. 新笔记的类型由「平台信号 + 字幕结构证据 + 固定决策表」判定，不再由模型自由选。
2. 类型只作标签；正文模板由 template 里真实存在的结构字段决定，不再按类型白名单过滤。
3. 用户可以在面板改类型、锁定类型；锁定后重新生成仍沿用。
4. 改类型只改标记，不重写正文、不丢知识点、不丢概念、不丢复习卡。
5. 旧笔记完全兼容：渲染结果与当前一致，不强制重刷。

### 总验收标准

- `cd core && node --test` 全部通过，测试数 450 以上。
- `npm run check` 通过（预计 125+ 个文件）。
- `npm run self-check`：当前笔记 0 错误、0 警告。
- 旧笔记快照：当前库全部 format 5 笔记，改造前后 H2/H3 标题数组完全一致，frontmatter/seen-meta 除新增可选字段外无差异。
- 审计：训练集 ≥17/18，holdout ≥7/8，5 个陷阱 3/3 稳定；不达标则 evidence 分类器不默认启用。
- 手动验收：改类型后 frontmatter、seen-meta、state、标签索引、面板筛选五处一致；正文其他内容不变；Obsidian 正常；重整理时锁定不丢。

### 本轮不做

- 不加第 9 个类型；8 类够用。
- 不做 contentTraits 持久化，不做 secondaryType。
- 不做完整 summary payload，不做「改类型自动重排正文」。
- 不全量重刷旧笔记。
- 不做 type-feedback.json、不做复杂混淆矩阵、不做 100 条假样本。
- 不引入 temperature/seed；当前 callLlm 不支持，也不假设供应商支持。

---

## 二、统一设计

### 2.1 数据流

```
字幕 + 简介 + 平台分区/番剧类型
        ↓
模型：summary / structureEvidence / template
        ↓
classify-type.js：固定决策表 → 主类型 + 判定档位 + 依据
        ↓
render.js：类型写属性；正文按 template 结构字段渲染；补充 H2 独立
        ↓
state / 历史面板 / 标签索引 / 审计
```

只调用一次模型，不增加调用次数。

### 2.2 类型定义（写进提示词和文档）

- 观点：作者的判断、论证、评论是内容主体。
- 科普：解释知识、机制、原理，或纠正事实性误解；即使作者有立场，只要主体是解释/辟谣，也归科普。
- 纪录：镜头持续跟拍真实人物、事件或行业，作者以记录者身份出现；UP 主出镜讲解不算。
- 访谈：两人以上有明确提问—回答。
- 教程：手把手教观众完成操作，有可复述的步骤或指令。
- 评测：只评具体产品、服务或工具，以选购结论为目的。
- 课程：系列课程、成套教学。
- 其他：都不符合。

### 2.3 结构证据

8 项：

| key | 含义 |
|---|---|
| followsRealPeople | 持续跟拍真实人物/事件，作者是记录者 |
| interviewQA | 有明显提问—回答 |
| stepByStep | 教观众完成操作，有步骤/指令 |
| productEvaluation | 只评具体产品/服务/工具 |
| authorArgument | 作者判断/论证/评论是主体 |
| explainsMechanism | 解释知识/机制/原理或纠正事实性误解 |
| chronologicalEvents | 有真实时间顺序事件 |
| courseSeries | 系列课程/成套教学 |

规则：

- 只有 `present === true` 且 `evidence` 非空，才算这一项存在；避免模型八项全填 true。
- `normalizeStructureEvidence(raw)`：
  - raw 缺失、null、非对象、空对象 → 返回 `null`；
  - 非空对象 → 返回 8 项完整对象，缺项 `{present:false,evidence:''}`；
  - evidence 压成单行，截 30 字。
- 「没有 evidence」和「evidence 全 false」必须是两个值：前者 `null`，后者是 8 项全 false 的对象。
- evidence 只进 state，不进 seen-meta、不进历史列表，避免每篇笔记塞 8 条内部数据。

### 2.4 固定决策表

按顺序，第一条命中即返回：

1. 用户锁定 → 锁定类型，`contentTypeSource='user'`，`typeConfidence=null`。
2. 平台 PGC `genre='documentary'` → documentary，source `platform`，strength 0.95。
3. `courseSeries` → course。
4. `productEvaluation` → review。
5. `stepByStep` → tutorial。
6. `interviewQA && !chronologicalEvents` → interview。
7. `followsRealPeople && chronologicalEvents` → documentary。
8. `interviewQA` → interview。
9. `followsRealPeople` → documentary。
10. `explainsMechanism` → science。
11. `authorArgument` → opinion。
12. 否则 → other。

说明：

- 纯访谈先命中 interview，不会被纪录片条件拦截。
- 跟拍 + 时间线 → documentary；跟拍 + 访谈 + 时间线 → documentary（北京外卖）。
- 跟拍但没有时间线、没有问答 → documentary（人物群像/行业观察）。
- 教程/评测/课程必须靠各自的强证据先命中，不能被「真人出镜」抢走。
- 科普与观点同时有证据时，science 在 opinion 前，解决原来的平局。
- 平台分区 category 只作为提示词上下文，不参与决策表，避免分区误判。
- `typeConfidence` 只保留档位，不是概率：
  - 平台 0.95；
  - 两条以上证据支撑 0.8；
  - 单条证据 0.6；
  - other 0.4；
  - 用户锁定 null。
- 面板不显示数字；只在 state/审计使用。低于 0.6 时显示「不太确定，可以手动改」。
- `typeReason` 用一句人话，例如「持续跟拍真实人物与事件」「两人以上提问回答」「手把手操作步骤」，≤60 字。

### 2.5 模板解耦

- 新增 `normalizeTemplateAll(value)`，只遍历 10 个 template key：
  `prerequisites, steps, arguments, doubts, mechanisms, misconceptions, comparisons, people, timeline, exercises`。
  不把 quotes/terms/resources 拷进 template。
- 保留旧 `normalizeTemplate(value, contentType)` 行为，兼容旧测试/旧数据。
- `renderVideoNoteV5` 不再按类型过滤 template，改用 `normalizeTemplateAll`。
- 渲染时由 `templateTraits(template)` 派生，不持久化：
  - 只取 6 个可渲染 key；
  - 固定顺序：`timeline → people → comparisons → prerequisites → steps → exercises`；
  - 最多 3 个；timeline 和 people 同时存在时一定排在最前，保证「纪录片兼访谈」正文能同时看到。
- `templateSections(contentType, traits)` 只按 traits 返回 section；traits 为空就返回空，不再按类型回退。
  - course 的 steps 标题仍是「课程脉络」，其他类型是「操作步骤」。
- `pickSupplement(template, contentType)` 独立于 traits：
  - science 优先 misconceptions；
  - opinion/documentary 优先 doubts；
  - 其他类型先 doubts 再 misconceptions；
  - 只显示一个 H2，另一个保留在 state。
- `arguments` / `mechanisms` 在 v5 本来就不渲染，继续不渲染；旧 opinion/science 正文只有「可质疑之处/常见误解」补充 H2，快照应证明这一点。
- 旧笔记：template 里本来只有当时类型允许的 key，traits 派生后与当前 H2/H3 一致，不需要旧/新哨兵字段。

### 2.6 类型标签单源

- 提示词删除 `tags.types`；模型不再输出类型标签。
- `mergeTags` 不再接收 types；`processTitle` 不再把 `summary.tags.types` 传进去。
- `buildHistoryFromState` 过滤旧 `类型/` 标签。
- `buildTagIndex`、`标签索引.md`、`index-note` 的「类型」区块、面板筛选，全部按 `video.contentType` 派生。
- 旧 `类型/播客` 等历史标签在读取时丢弃，不再写回。
- `retag-notes.mjs` 确认不会重新写入类型标签。
- 类型只在 frontmatter、seen-meta、state 三处；标签索引是派生视图，不是第四份事实。

### 2.7 锁定与恢复

- 锁的权威来源：笔记 seen-meta 的 `contentTypeLocked` + `contentType`。
- state 里的 `contentTypeLocked/contentTypeSource/typeConfidence/typeReason` 是缓存。
- `processTitle` 取锁顺序：
  1. `prefetchedContent.lockedContentType`（resummarize 传入）；
  2. `previousRecord.contentTypeLocked`；
  3. 有 previousNotePath 但 state 缺锁时，读一次笔记 seen-meta；
  4. 都没有 → 不锁定。
- `resummarizeNote` 把 `contentTypeLocked/contentType` 放进 `prefetchedContent`。
- `recoverVideoFields`、`reconcilePendingState` 补充 locked/source，崩溃恢复后锁不丢。
- `videoRecord` 合并时继承 previousRecord 的锁，不无条件写 false。

### 2.8 分类器开关

- 新增 `config.typeClassifier: 'model' | 'evidence'`，默认 `'model'`。
- model 模式：提示词不输出 evidence，沿用现有 contentType/置信度；平台 genre 仍强制 documentary。
- evidence 模式：提示词输出 structureEvidence，代码决策表判定；evidence 为 null 时回退模型结果。
- 审计通过后，把默认值改为 `'evidence'`；不通过则保持 model。
- 开关状态写入 `/api/status` 和日志，不能暗中切换。
- model 模式下不要求 evidence，避免浪费输出预算和让模型继续「先判类型再找证据」。

---

## 三、阶段 0：验证与基线（0.5 天，不改代码）

1. 用当时 v0.5.15 的代码跑 26 条审计 ×3 次，保存 `docs/audit/baseline-v0.5.15.json`：通过率、每类分布、翻转、5 个陷阱结果。
2. 冻结 `docs/audit/type-labels.json`：26 条，分 18 训练 / 8 holdout；holdout 在调决策表前固定，不参与调参。
3. 给用户一张 10 行勾选表：标题、当前类型、一句依据，用户勾「同意/不同意/不确定」。至少 5 篇 opinion，5 分钟内完成。
4. 判定：
   - ≥7/10 同意：13/26 观点是内容分布，不是误判。目标改为「稳定 + 可改」，不再承诺减少观点；evidence 分类器只有审计通过才默认启用。
   - ≥4/10 不同意：evidence 分类器目标成立，按训练集调决策表，holdout 验收。
   - 用户不愿做：直接按「稳定 + 可改」执行，evidence 默认保持 model，不宣称分类变准。
5. 产出：冻结标签、基线报告、用户确认记录（写入 `docs/acceptance.md` 草稿）。

---

## 四、阶段一：分类器、模板解耦、标签单源

### 1. 新增 `core/lib/classify-type.js`

纯函数，不碰文件系统、不调模型。

导出：

- `STRUCTURE_EVIDENCE_KEYS`
- `normalizeStructureEvidence(raw)`：缺失返回 null；非空对象返回 8 项；present 必须有非空 evidence。
- `decideContentType({ evidence, genre, lockedContentType })`：按固定决策表返回 `{contentType, typeConfidence, typeReason, contentTypeSource}`。
- `templateTraits(template)`：6 个可渲染 key，固定顺序，最多 3 个。
- `normalizeTraits(value)`：过滤非法 key、去重、排序、截断。
- `pickSupplement(template, contentType)`：返回一个 doubts 或 misconceptions section。

测试 `core/test/classify-type.test.js`：

- undefined/null/空对象 → null；
- 非空对象 → 8 项补齐；
- present 无 evidence → false；
- 决策表每个分支至少一条；
- 纯访谈不被纪录片抢；
- 科普/观点双证据 → science；
- 课程/教程/评测不被真人出镜抢；
- other 档位 0.4；
- 同一输入重复 100 次结果一致。

### 2. 改 `core/lib/note-content.js`

- 新增 `TEMPLATE_FIELDS`（10 个）与 `TEMPLATE_RENDER_ORDER`（6 个）。
- 新增 `normalizeTemplateAll`。
- `templateSections(contentType, traits = [])`：只按 traits；traits 为空返回 []；course steps 标题保持「课程脉络」。
- 新增 `contentTypeLabel`（存储用「纪录」）和 `contentTypeDisplayLabel`（UI 用「纪录片」）。
- 新增 `isContentType`，只认 8 个 id。
- 保留 `normalizeTemplate`、`normalizeContentType`、`normalizeTypeConfidence`、`normalizeTypeReason` 兼容。

### 3. 改 `core/lib/analyze.js`

- `buildSummarizePrompt` 增加 mode 参数：
  - model 模式：提示词保持现有 contentType 输出，不要求 evidence；
  - evidence 模式：输出 JSON 增加 structureEvidence，规则 12/13 改为抽证据，删除「必须选 documentary」；
  - 两种模式都删除 `tags.types`；
  - 明确 followsRealPeople 的正反例：跟拍才算，UP 主出镜讲解不算；
  - 明确 stepByStep 只指「教观众操作」，展示流程不算；
  - 明确 explainsMechanism 与 authorArgument 同时为真时，代码会判 science。
- `normalizeSummary`：
  - `structureEvidence = normalizeStructureEvidence(raw...)`，缺失为 null；
  - `template = normalizeTemplateAll(raw.template)`；
  - 不再要求 `secondaryType/contentTraits`。
- `summarize`：
  - model 模式：沿用旧 contentType/置信度；genre documentary 仍强制；
  - evidence 模式：有 evidence 走决策表；null 回退模型结果；source 分别 `structure`/`model`；
  - 删除旧的 forcedDocumentary 二次 `normalizeTemplate(...,'documentary')`；
  - 删除旧的低置信度清空 template；只改 contentType/typeReason，不清 template；
  - 写入 `structureEvidence`（state 用）、`contentTypeSource`、`typeConfidence`、`typeReason`。

### 4. 改 `core/lib/render.js`

- `renderVideoNoteV5` 用 `normalizeTemplateAll`。
- `templateSections(contentType, templateTraits(template))`；不再按类型回退。
- `pickSupplement(template, contentType)` 输出最多一个补充 H2。
- seen-meta 保持现有字段；新增 `contentTypeLocked`；source/evidence 不写入。
- 导出 `patchNoteTypeMarkdown(markdown, { contentType, locked, reason })`：
  - 替换 frontmatter `类型:` 行，值用 YAML 字符串；
  - 解析 seen-meta，改 contentType/contentTypeLocked/contentTypeReason，删除 contentTypeConfidence；
  - 找不到 frontmatter 类型或 seen-meta 时抛明确错误。
- 旧笔记快照：当前全部 format 5 笔记，H2/H3 标题数组一致；不得多出 arguments/mechanisms 的 H3。

### 5. 改 `core/lib/index.js`、`rebuild.js`、`tags.js`、`index-note.js`

- `processTitle` 传递 `structureEvidence/contentTypeSource/typeConfidence/typeReason/contentTypeLocked`；锁按 2.7 读取。
- `videoRecord` 补 `structureEvidence/genre/contentTypeSource/contentTypeLocked`；不写 contentTraits/secondaryType。
- `resummarizeNote` 的 prefetchedContent 带 lockedContentType。
- `buildHistoryFromState` 补 contentTypeLocked/contentTypeSource/typeConfidence/typeReason/contentTypeDisplay；过滤旧 `类型/` 标签。
- `buildTagIndex`、`index-note` 按 contentType 生成类型分组。
- `mergeTags` 去掉 types 参数；`processTitle` 不再传 `summary.tags.types`。
- `recoverVideoFields`、`reconcilePendingState` 补锁/source。
- `setNoteType` 成功后调用 `writeKnowledgeIndexes` 刷新标签索引。

### 阶段一验收

- model 模式旧测试通过；evidence 模式新测试通过。
- 旧笔记 H2/H3 快照全绿。
- 类型标签索引不再出现模型给的旧类型；`/api/tags` 与 contentType 一致。
- `cd core && node --test` 通过。

---

## 五、阶段二：用户纠错、锁定与面板

### 1. `core/lib/obsidian.js` 新增 `updateNoteType`

签名：`updateNoteType({ vaultPath, notePath, contentType, locked, reason, backup })`。

- 复用 `updateNoteReview` 的 `runVault` 模式（权限守卫、串行队列、超时），不要裸 atomicWrite。
- 读文件 → `patchNoteTypeMarkdown` → 备份 → `atomicWrite`。
- 缺文件返回 `note-not-found`；缺 seen-meta/frontmatter 返回 `note-format-unsupported`。
- 正文除类型行与 seen-meta 外不变；不经过 writeVideoNote，不涉及 page/identity/MANUAL。

### 2. `core/lib/index.js` 新增 `setNoteType`

签名：`setNoteType({ notePath, contentType })`。

流程：

1. state 按 notePath 找记录；没有返回 `note-not-found`。
2. 该笔记在 processQueue/正在 resummarize 时返回 `busy`，API 映射 409「正在整理，完成后再改」。
3. `contentType === 'auto'`：读当前类型，locked=false，source `auto`，reason「已恢复自动判定，下次重新整理时重新判定」。
4. 其他值用 `isContentType` 校验；非法返回 `invalid-type`。
5. 调 `updateNoteType`；成功后更新 state：contentType/typeConfidence=null/typeReason/contentTypeSource/contentTypeLocked/updatedAt。
6. `saveState`；失败返回 `ok:true, stateSaved:false, warning:'笔记已更新，状态保存失败，重启后会从笔记恢复'`，不回滚笔记。
7. 调 `writeKnowledgeIndexes` 刷新标签索引。
8. 返回 `{ok,notePath,contentType,contentTypeDisplay,locked,stateSaved,message}`。

锁的权威仍是笔记；state 保存失败时，启动 `recoverVideoFields` 从 seen-meta 恢复。

### 3. API `POST /api/note-type`

- body `{notePath, contentType}`。
- 先处理 `contentType === 'auto'`，再走 `isContentType` 校验。
- 缺参/未知类型 400；笔记不存在 404；忙 409；成功 200，返回 `{...snapshot, result}`。
- 模块级 `typeUpdating` Set 只防同一篇重复点击；真正的整理并发由 processQueue 检查。
- 不新增依赖，沿用 readBody/snapshot。

### 4. 面板 `web/app.js` + `web/style.css`

- `saved` 事件 payload 补 contentType/contentTypeDisplay/contentTypeLocked。
- `historyItem` 传类型字段；历史卡片加类型 chip。
- `renderSummary` 在摘要顶部、学科/平台同一行加类型行：
  - 下拉 8 类 + 自动；
  - 状态显示「自动判定 · 纪录片」/「已锁定 · 访谈」；不显示数字；
  - 低于 0.6 显示「不太确定，可以手动改」；
  - 旁边一句「类型只是标签，正文不会因此重写」；旧版式再补一句「要换正文结构请用存档字幕重新整理（会重新总结）」。
- 选择后 POST；成功后只更新当前摘要类型行 + `renderHistory`，不要调 `renderSnapshot`；`renderSnapshot` 增加 `preserveSummary`，避免后台 snapshot 把下拉清掉/跳篇。
- `filterHistory` 的 haystack 加 contentTypeDisplay；历史工具栏加类型筛选（8 类 + 全部）。
- 错误码映射中文：笔记不存在/正在整理/旧版式不支持/未知类型。
- 720px 宽度下类型行和 chip 不挤。

### 阶段二验收

- 改类型后 frontmatter、seen-meta、state、标签索引、面板筛选五处一致；正文/MANUAL/复习卡不变。
- 刚生成完立刻改类型可用；改类型时来无关 snapshot 不跳篇、不清下拉。
- 重整理进行中改类型 → 409，最终类型是用户选的那个。
- 选自动 → 提示「下次重新整理时重新判定」；重整理后类型变化符合预期。
- 旧 format 4 笔记尝试改类型 → 明确「旧版式暂不支持」，不写坏文件。

---

## 六、阶段三：审计、文档、发布

### 1. 审计脚本 `scripts/classify-audit.mjs`

- `expected` 支持字符串或数组；命中任一即通过。
- 新增 `--classifier model|evidence`；evidence 模式走新决策表。
- 新增 `--runs N`（默认 1，最大 5）；全部 run 命中才算 PASS，flaky 单独标记。
- 新增 `--json <path>`：总通过、每类命中、翻转、5 个陷阱结果；不做复杂混淆矩阵。
- `docs/audit/type-labels.json`：26 条，冻结；加 `split: train|holdout`；北京外卖接受 documentary/interview；5 个陷阱明确。
- 先跑 baseline（model 模式），再跑 evidence 模式对比；holdout 不参与调决策表。
- 平台 genre 从笔记 seen-meta 读，补 `videoRecord.genre` 后也可从 state 读。

### 2. 审计 gate

- 训练集 ≥17/18；
- holdout ≥7/8；
- 5 个陷阱每个 3/3 命中且稳定：手机壳 documentary、北京外卖 documentary/interview、司机 science、英语播客 opinion、新三国 opinion；
- 没有类型零召回（无样本的类型写「未验证」，不算 0）；
- 旧笔记快照全绿；
- evidence 模式下 `followsRealPeople=true` 的比例不超过训练集 1.5 倍，防「UP 主出镜=纪录片」漂移。

不达标：evidence 分类器保持默认 model，只发解耦 + 锁定 + 单源标签；release note 不写「分类变准」。
达标：默认切 evidence，release note 写清楚改动和仍然存在的边界。

### 3. 文档

- README：类型是标签；正文由模板结构决定；改类型不重写正文；锁定/自动；旧笔记不重排；审计命令。
- CLAUDE.md：classify-type.js；决策表；model/evidence 开关；标签单源；setNoteType/updateNoteType；锁权威；不做 payload 的理由。
- docs/contracts.md：SummaryResult 新字段；classify-type 导出；render 输入；updateNoteType/setNoteType；API；buildHistoryFromState；state 字段。
- docs/architecture.md：数据流；标签索引派生；面板纠错。
- docs/note-template-v5-plan.md：类型矩阵改为「主类型 + template 结构」。
- docs/acceptance.md：baseline、gate 结果、发布记录。

### 4. 发布

1. `cd core && node --test`
2. `npm run check`
3. `npm run self-check`
4. `node scripts/classify-audit.mjs --classifier model --runs 3`
5. `node scripts/classify-audit.mjs --classifier evidence --runs 3`
6. 手动验收改类型/锁定/重整理/旧笔记。
7. `package.json` 0.5.16；`./scripts/make-release.sh`。
8. 安装 `/Applications/Seen.app`，验证 `/api/status`、版本、vault。
9. 提交、tag、push、GitHub Release latest。

push/公开发布前单独确认；前面步骤可先做。

---

## 七、文件级改动清单

| 文件 | 改动 | 阶段 |
|---|---|---|
| `core/lib/classify-type.js` | 新增：证据归一、决策表、档位、traits、supplement | 一 |
| `core/lib/note-content.js` | 10 个 template 字段、normalizeTemplateAll、traits 渲染、类型标签 helper | 一 |
| `core/lib/analyze.js` | model/evidence 双模式提示词、evidence 归一、决策表接入、删 tags.types | 一 |
| `core/lib/render.js` | template 全量、traits、supplement、seen-meta、patchNoteTypeMarkdown | 一/二 |
| `core/lib/index.js` | 字段传递、锁读取、setNoteType、队列忙检查、saved payload | 一/二 |
| `core/lib/obsidian.js` | updateNoteType | 二 |
| `core/lib/rebuild.js` | 历史字段、类型标签派生 | 一 |
| `core/lib/tags.js` | mergeTags 去 types、buildTagIndex 按 contentType | 一 |
| `core/lib/index-note.js` | 类型区块按 contentType | 一 |
| `server/index.js` | /api/note-type、409/400/404 | 二 |
| `web/app.js` | 类型行、筛选、历史 chip、saved 字段、不跳篇 | 二 |
| `web/style.css` | 类型行/chip 样式 | 二 |
| `scripts/classify-audit.mjs` | 数组、classifier、runs、json、baseline | 三 |
| `scripts/retag-notes.mjs` | 确认不写类型标签 | 一 |
| `docs/audit/type-labels.json` | 冻结、split、可接受多类型 | 0/三 |
| `core/test/classify-type.test.js` | 新增单测 | 一 |
| `core/test/note-content.test.js` | 10 字段、traits、标题、supplement | 一 |
| `core/test/analyze.test.js` | 双模式、evidence null、决策表、旧断言更新 | 一 |
| `core/test/render.test.js` | 旧笔记快照、traits、supplement、patch | 一/二 |
| `core/test/index/tags/rebuild` | 标签单源、历史字段、锁恢复 | 一 |
| `core/test/controller.test.js` | setNoteType、state 保存失败、忙 | 二 |
| `core/test/server-integration.test.js` | API 400/404/409/200 | 二 |
| `README/CLAUDE/docs/*` | 契约与说明 | 三 |

---

## 八、边界与失败处理

1. evidence 缺失（null）→ 回退模型结果；evidence 全 false → other；两者不能混。
2. 模型 present=true 但 evidence 空 → 视为 false。
3. 纯访谈先判 interview，再判纪录片；跟拍+时间线才 documentary。
4. UP 主出镜讲解不算 followsRealPeople；提示词给正反例，审计监控比例。
5. 科普/观点双证据 → science；评测/教程/课程强证据优先于真人出镜。
6. 旧笔记 traits 为空 → 不渲染模板 H3；补充 H2 仍由 pickSupplement 取 doubts/misconceptions。
7. 旧 format 4 → 不支持改类型，返回 note-format-unsupported。
8. 笔记被移动/改名 → updateNoteType 读不到返回 note-not-found，不新建文件。
9. 正在整理时改类型 → 409，不覆盖。
10. 笔记写成功、state 保存失败 → ok:true + warning；启动从 seen-meta 恢复锁。
11. 类型标签索引：按 contentType 派生，模型旧标签丢弃；旧「类型/播客」不再写回。
12. 面板后台 snapshot → preserveSummary，不跳篇、不清下拉。
13. 旧笔记快照任何 H2/H3 差异 → 阻止合并，先修回退。
14. evidence 分类器 gate 不过 → 默认 model，不宣称分类变准。

---

## 九、测试与验收细节

### 必改的旧测试

- `core/test/analyze.test.js` 中依赖旧规则 12/13/14 的断言（单人播客、影视评论、必须选 documentary、contentTypeConfidence、低置信度）要按双模式更新。
- 旧「platform 强制 documentary 后 arguments 被过滤」的断言改为 arguments 仍保留（因为不再按类型过滤 template）。
- `render.test.js` 旧 opinion/science 输出快照保留，证明 H2/H3 不变。

### 自动化

- classify-type：决策表全分支、null/空/全 false、present 无 evidence、重复 100 次稳定。
- note-content：10 字段、traits 顺序/上限、course 标题、supplement。
- analyze：model/evidence 双模式；genre；evidence null；旧结果 fallback。
- render：旧笔记全量快照；新笔记 traits；supplement；patch 正常/缺 meta。
- index/tags/rebuild：类型标签单源；历史字段；锁恢复。
- controller：setNoteType 成功/非法/不存在/忙/state 保存失败。
- server-integration：400/404/409/200。
- self-check：frontmatter 类型与 seen-meta contentType 一致性；旧 format 4 兼容。

### 手动

- 刚生成完立刻改类型；改类型时来无关 snapshot；刷新页面/重启服务/Obsidian 重开，五处一致。
- 重整理进行中改类型 → 409；结束后再改成功。
- 选自动 → 下次重整理按 evidence 重新判定。
- 旧笔记 3A/GTA/量子纠缠：H2/H3 逐项一致；改类型只改标签。
- 720px 宽度类型行/chip 不错位。
- 审计 baseline 与 evidence 对比报告写入 acceptance。

---

## 十、风险、回滚、假设

### 风险

| 风险 | 处理 |
|---|---|
| 决策表仍误判 | 训练/ holdout 分开；gate 不过默认 model；不宣称变准 |
| followsRealPeople 被滥用 | 提示词正反例 + 审计比例告警 |
| 旧笔记渲染回归 | 全量快照硬 gate，任何 diff 阻止合并 |
| 锁丢失 | 笔记 seen-meta 权威 + recoverVideoFields + 重整理读锁 |
| 并发覆盖 | processQueue 忙检查 409 |
| 标签索引不一致 | 类型标签按 contentType 派生；setNoteType 后刷索引 |
| 面板跳篇 | preserveSummary + 局部更新 |

### 回滚

- evidence 分类器：feature flag 切回 model，不需要回滚代码。
- 类型改动：updateNoteType 写前备份，可从 `~/.seen/backups` 恢复。
- state：saveState 有 latest/previous 检查点；笔记是锁的权威，可从 seen-meta 恢复。
- 代码：按 commit revert；新增字段可加性，旧代码忽略。

### 假设

1. B 站 PGC type=3 仍是可靠纪录片信号；普通 tname 只作提示词上下文。
2. 模型能在一次 summarize 里输出 evidence；不稳定时有 model fallback。
3. 用户接受「类型是标签，正文结构由内容决定」；旧笔记不自动重排。
4. 26 条标签在阶段 0 冻结；不拿 holdout 调决策表。
5. 本轮不做完整 payload；以后要离线重排，用笔记 sidecar，不塞 state.json。

---

## 十一、实施顺序

1. 阶段 0：基线、冻结标签、10 行用户勾选、决定目标。
2. 阶段一：classify-type → note-content → analyze → render → index/tags/rebuild → 旧笔记快照。
3. 阶段二：updateNoteType → setNoteType → API → 面板 → 并发/锁定测试。
4. 阶段三：审计 baseline/gate → 文档 → 全量验证 → 0.5.16 发布。

每阶段结束跑 `cd core && node --test`；不把问题堆到最后。