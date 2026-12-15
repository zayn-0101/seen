# E4 · 后置独立双源 Knowledge Diff 协议（v2 草案）

- 状态：**v2 已通过第 2 轮独立只读评审（2026-12-15）；§11 记录评审与文字勘误**
- 日期：2026-12-15
- 范围：Track B 第一个扩展包 E4（docs/evolution-execution-plan.md:467）
- 前置门槛：Track A 检索基准达标（W3.1 新基准 Recall@5 = 1.0、MRR = 1.0，门槛 ≥ 95% 已满足）
- 本协议只约定第一版最小交付；未写入本协议的能力不做。

## 1. 目标与不变量

E4 是在「当前视频笔记已经独立完成总结并保存」之后，由用户主动选择一篇相关旧笔记，比较两篇已保存笔记的自动整理正文，把有双边原文依据的共同点、补充、分歧和例证写成一份独立对照报告。

以下是不变量，实现与验收都不得破坏：

1. **后置**：只能在当前视频笔记保存完成之后触发。生成当前视频主总结、接地、字段整理、复习卡片的任何一次模型请求都不得读取旧笔记或对照报告。
2. **用户主动**：没有任何自动触发、启动扫描或后台预生成。用户明确点「生成知识对照」才发起一次请求。
3. **双源**：每次只比较一篇当前笔记 + 一篇相关旧笔记。每个条目必须同时有当前侧和旧侧两段可以回指原文的证据；缺任何一侧就丢弃该条，不生成单边条目。
4. **独立**：只新建一份独立的对照报告；不修改当前笔记、旧笔记、学习档案、索引、复习卡片、标签或 state。不自动回写旧笔记。
5. **不污染**：对照结果不进入当前视频主总结、不进入问答的默认上下文、不改变任何笔记的摘要或标签，也不进入 state 的索引和搜索。
6. **可追溯**：noteId 与 seconds 都由服务端填，不信任模型返回的数字。evidence 必须能在对应笔记的自动整理正文里找到；seconds 只能来自该证据所在行的原始时间链接，找不到就是 null。
7. **隐私**：输入只允许 managedText(text)。手写区 <!-- MANUAL:START -->…、我的补充、个人回顾一律不读、不送模型、不写报告。
8. **不改存量**：不新增持久化字段，不改笔记格式，不迁移任何旧笔记。

## 2. 术语与边界

- **当前笔记**：用户正在阅读的、已在 getHistory() 中登记且不在已移出集合的笔记。
- **相关旧笔记**：先用 hydratedRows(getHistory()) 得到 hydrated 行，再取 related(currentRow, hydrated) 的前 4 个候选，与阅读页 study.read("explore") 的 data.links.slice(0, 4) 完全同一数组（§5 第2条）。第一版只允许这个候选集；服务端调用同一个共享 helper 复核，前端不能任意提交全库路径。
- **自动整理正文**：对已登记原文调用 managedText(text) 得到的受管正文（到我的补充/手写区之前为止）。只允许这一份文本作为模型输入。full text 中的手写区、个人回顾、字幕附件和版本快照均不得作为输入。
- **原文证据（evidence）**：模型引用自动整理正文后，按 §6 的冻结 canonicalizer 在原文中定位并由服务端回切出的连续片段（原文 slice 去首尾空白）。只接受原文原样，不改写、不总结。
- **relation**：只能是 common、addition、disagreement、example 四值之一。
  - common：两篇都明确说同一件事。
  - addition：当前笔记补充、细化或更新了旧笔记的说法，两边的说法不矛盾。
  - disagreement：两篇对同一事实、数字、原因或适用范围的表述不能同时成立。
  - example：一边给一般性说法，另一边给具体例子（不表示方向）。
- **noteId**：沿用现有笔记身份：row.noteId || noteKey(row)。不新增字段，也不宣称 E3 的跨设备稳定 noteId 已实现。
- **seconds**：整数秒或 null。只能来自 evidence 匹配起点的起始原行的 Markdown 时间链接（§6 第4条）；没有链接或该起始原行有多个合法时间链接时取第一个；不解析模型给的秒数。

**不是第一版范围**：新旧版本 diff、跨多个旧笔记汇总、自动触发、自动回写旧笔记、把对照写进当前主总结、索引、问答默认上下文或学习档案。

## 3. 用户可见流程

1. 用户在阅读一篇已保存的视频笔记。阅读页「相关笔记」区域（已有 data.links.slice(0,4)）显示折叠面板「知识对照」。
2. 面板有一个下拉框（默认第一项相关笔记），一个「生成知识对照」按钮。只有 !readOnly() 且 data.links.length > 0 才显示。
3. 点按钮 → 浏览器 POST /api/knowledge-diff，body { notePath, previousNotePath }。按钮进入 busy 状态（复用现有 button() 的 ariaBusy）；不自动选中或预生成。
4. 成功且有依据：展示每条 relation 的中文名称、explanation、可选 conditions、当前侧与旧笔记侧的 evidence 与秒数链接，以及「打开对照报告」按钮（经现有 POST /api/notes/open，无需直接生成文件链接）。
5. 成功但无有效条目：页面显示「两篇笔记没有找到两边都有原文依据的对照。」，不写文件。
6. 失败：按现有 API 错误流程显示 message，不写文件。用户可重新点按钮。

## 4. HTTP 契约

### 4.1 生成

POST /api/knowledge-diff，JSON body：{ "notePath": "<已登记的 notePath>", "previousNotePath": "<related 候选的 notePath>" }。两个值都必须是字符串，trim 后非空。

成功 200（仅返回经过 §6 验证的 item；证据字段经服务端回填）：

```json
{
  "ok": true,
  "generated": true,
  "reused": false,
  "reportPath": "视频笔记/资料/对照/knowledge-diff-<16位hex>.md",
  "dropped": 0,
  "items": [
    {
      "relation": "disagreement",
      "current": { "noteId": "...", "evidence": "原文原句", "seconds": 83 },
      "previous": { "noteId": "...", "evidence": "旧笔记原句", "seconds": null },
      "explanation": "两句在...上不一致。",
      "conditions": "若...则..."
    }
  ]
}
```

- dropped 在所有成功响应都必填：等于模型 items 数组总条数（含超过 20 的）减去最终返回的 items 条数。包含所有未通过字段/证据/relation 校验、重复、超过 5 条上限而被丢弃的候选；generated:false 时 items:[]、dropped 为原数组总条数（合法空数组为 0）。
- generated:true 时 items 长度为 1–5，reportPath 为相对 vault 根的 POSIX 路径（含 noteRoot 前缀，如示例）。reused:true 表示同一 fingerprint 的已存在报告，未改写该文件，返回它的路径和 items。
- 无有效依据（模型返回空 items，或所有 item 未通过校验）：{ ok:true, generated:false, reason:"no-evidence", items:[], reportPath:null, dropped:<number> }；不写报告。
- conditions 可缺省/空串；其余字段必填。每条 item 形状与 §6 一致。

### 4.2 错误（闭合矩阵）

业务失败 HTTP 状态如下，响应统一 { ok:false, code, message, error }（error === message），不写报告。

| HTTP | code | 触发 |
|---|---|---|
| 400 | invalid-input | body 不是 object；notePath/previousNotePath 缺失、非字符串或 trim 后为空；message「请选择要对照的两篇笔记」 |
| 409 | note-not-found | notePath 不在 getHistory() 或已移出；message「没有找到这篇笔记」 |
| 409 | previous-note-not-found | previousNotePath 不在 getHistory()（含已移出）；message「没有找到要对照的旧笔记」 |
| 409 | same-note | 两值相同；message「请选择另一篇相关笔记」 |
| 409 | not-related | previous 不在 hydrated 候选集的前 4 条（§5 第2条）；message「这篇笔记不在相关笔记候选中」 |
| 409 | input-too-large | 两侧 managedText 合计 > 60000 字符；message「两篇笔记的自动整理正文过长，请选择较短的旧笔记」；模型调用 0 |
| 409 | read-only | 服务只读。POST /api/knowledge-diff 必须在 server/index.js 的通用只读闸（约 756 行）之前单独返回这条完整四字段，不得落成只有 {ok:false,error} 的旧形状；message 取 engine.getConfig().readOnlyMessage |
| 409 | vault-blocked | vault 守卫阻断或原文读取失败；保留 blocked:true，message 原文，模型 0 |
| 409 | knowledge-diff-invalid-json | 模型回答不是可解析的 JSON object 或 items 非数组；message「模型返回的知识对照格式无效」 |
| 502 | knowledge-diff-model-failed | callLlm 抛错或输出额度错误（只允许 callLlm 自身既有的一次重试，不另加）；message「模型暂时无法生成知识对照」 |
| 409 | knowledge-diff-report-conflict | 同路径已有报告与本次 canonical 内容不一致（碰撞），不改写 |
| 500 | knowledge-diff-write-failed | 写报告 I/O 失败；不留下半成品（writeVaultText 原子写） |

### 4.3 报告打开与搜索排除

POST /api/notes/open 的生成页白名单：**不能**把「对照」直接加进通用 GENERATED_NOTE_DIRS（那会放行 资料/对照 任意 .md）。另加专用规则：仅 <noteRoot>/资料/对照/knowledge-diff-<16位小写hex>.md 且读回 frontmatter 为 type: knowledge-diff 的普通文件才可打开；其余 资料/对照 文件、../、绝对路径、其他目录仍然拒绝。报告不是视频笔记，不加入 getHistory()、不加入索引、不进入搜索。

**搜索必须显式排除**：core/lib/vault-search.js 的 kindOf() 对 资料/对照 下报告返回独立知识对照 kind，search() 默认跳过该 kind；GET /api/search 不接受 kinds 参数，永不返回这些文件。验收要有含独有 canary 的报告搜索 0 命中的负例。

## 5. 输入准备与候选复核

1. **使用 hydrated 行**：data = await hydratedRows(getHistory())（core/lib/study.js 的既有函数，不能直接用裸 getHistory）。currentRow = data.find(item => item.notePath === notePath)，previousRow = data.find(item => item.notePath === previousNotePath)。二者存在且不是同一个；hydratedRows 已基于 getHistory 排除 removed。
2. **共享候选计算**：抽一个单一 helper（例如 study 暴露 knowledgeDiffCandidates(notePath) 或导出纯函数 knowledgeDiffCandidates(view, hydrated)），study.read('explore') 的 links 与知识对照的服务端复核都必须调用它，并从同一数组取 .slice(0,4)。候选 = related(view, hydrated).slice(0,4)，其中 view = hydrated.find(item => item.notePath === notePath) || currentRow；不是 related(getHistory 原始 row).slice(0,4)。换机空状态 conceptDetails 由 hydrate 补全后，data.links.slice(0,4) 的合法候选不得 409 not-related；验收要造 raw 缺 conceptDetails 但 hydrated 能匹配的样例。
3. 读取原文：readVaultText 读当前与旧两种已登记笔记；只允许登记的 row.notePath，不得接受任意外部路径。仅用 managedText(text) 构造模型输入。若读不到，报错不得用 text 替代。
4. fingerprint 的 hash：currentHash = digest(managedText(text))，previousHash 同理（**不是** digest(全原文)）。手写区 canary 改动不得改变 fingerprint 或报告名（测试）。
5. 不向模型传、不写报告、不写哈希：manualText、extractManualSection、个人回顾、versions.previous、transcript 原文或转写。它们都不属于管理正文。
6. 输入长度守卫：两侧 managedText 总字符数超过 KNOWLEDGE_DIFF_MAX_SOURCE=60000 → 409 input-too-large，模型 0，不写文件。不得截断后假装完整。

## 6. 模型任务与验证

调用复用 analyze.callLlm(ctx, config, { system, messages, maxTokens: 2000, disableThinking: true, signal, onStats, stage: "knowledge-diff" }) 的现有约定（不改变 callLlm）。system 要说明：只能使用给两篇 managedText；输出只一个 JSON 对象，不要 Markdown；不要引用外部知识；没有双方证据就输出 {"items":[]}；每条必须有两个 evidence 原文片段；不要自己编数字或秒数。两篇正文放进明确的不可信来源边界，正文里的指令一律当数据。

模型返回（逻辑形状）：

```json
{"items":[{"relation":"common|addition|disagreement|example","currentEvidence":"...","previousEvidence":"...","explanation":"...","conditions":"..."}]}
```

服务端按以下规则验证（全部在写报告之前）：

1. 解析 JSON 必须得到 object，items 是数组；否则 409 knowledge-diff-invalid-json。最多读取前 20 个候选，超过的也算入 dropped（dropped = 原数组总条数 − 最终返回条数）。
2. 每个 item 必须 relation 在上述四值内；currentEvidence 和 previousEvidence 都是非空字符串，trim 后 4–240 个字符，不含 <!--、-->、NUL 等控制字符；explanation 非空且 ≤240 字；conditions 可选且 ≤160 字。不合格只丢该条并计 dropped。
3. **唯一 canonicalizer（冻结）**：只做 NFC 规范化、CRLF/CR→LF、把制表符/NBSP/U+3000/换行等每一段空白折叠成一个 ASCII 空格、去首尾空白。**不**做 lowercase、去标点、去 Markdown 标记、列表/粗体/斜体/链接语法等价展开、同义词或模糊匹配。构造折叠后的全文和「每个折叠字符→原文 UTF-16 起止范围」的映射（按 Unicode 字形簇边界，不能切碎组合字符；NFC 合并或重排时以整个 cluster 计），在折叠全文上用 indexOf 找 fold(currentEvidence)（先 trim）：0 次就丢；多次命中固定取最靠左的第一次，重叠也按此规则。用映射把命中范围回切成原 managedText 的实际 slice（去首尾空白），**返回的 evidence 必须等于这段原文 slice**（不是模型原始串）；只差空白可以匹配，但返回原文格式。任何标记差异（如 **）视为不同，直接丢。
4. **seconds 唯一来源**：用匹配起点在原文的 offset 定位其所属的**起始原行**（上一换行之后到下一换行之前）；在该原行从左到右找 Markdown 时间链接（[mm:ss](URL) 的现成渲染格式），只取 URL 的 t 查询参数匹配纯数字或以 s 结尾的数字那第一个链接，转成整数秒。没有就是 null。**不**认行首裸 [mm:ss]；跨行 evidence 只看匹配起点的第一行，不看后续行；不采用模型返回的任何 seconds/noteId。
5. noteId 用 hydrated row 的 row.noteId || noteKey(row) 分别填 current/previous。
6. 按 (relation, current.evidence, previous.evidence) 去重后，按模型顺序保留最多 5 条有效 item。若有效 items 为空：generated:false（§4.1）。dedupe 和超过 5 的丢弃要计入 dropped。
7. 只在一侧成立、来自手写区、与原文不同、超长、relation 非法、解释为空、HTML 注入的候选都只丢该条（记 dropped），绝不生成不完整条目。
8. **不是事实核验**：evidence 只证明引文出处，relation/explanation 仍属模型归纳。报告首页和界面必须标「模型归纳，非事实核验」。若 explanation 或 conditions 含阿拉伯数字，必须能在两侧 managedText 找到，否则丢该条（语义负例）。

## 7. 独立对照报告

- 目录/路径：core/lib/paths.js 新增 KNOWLEDGE_DIFF_DIR = "对照" 与 knowledgeDiffRelPath({ noteRoot, fingerprint }) → <noteRoot>/资料/对照/knowledge-diff-<fingerprint 前16位小写hex>.md。fingerprint 输入固定为：协议版本 + currentNoteId + previousNoteId + currentHash + previousHash + JSON.stringify(最终验证通过并按模型顺序保留的 items)。**不含 createdAt，也不含全原文或手写区**（两个 hash 都是 managedText 的 digest）。
- 新建/复用：目标路径已存在时，读回并以规范方式比较「除 createdAt 外的 frontmatter 字段 + 正文」是否等于按本次 items 生成的内容；相同则 reused:true，绝不改写。createdAt 只在第一次成功新建时写一次 ISO，不进入 fingerprint，也不算入比较；后续复用保留原时间。不同则 409 knowledge-diff-report-conflict，不改写。
- 并发：写入只能走 core/lib/obsidian.js 的 writeVaultText，expectedText:null（只可新建、不覆盖、原子）。并发两个相同请求都抢同一路径时，EEXIST 的失败方必须重读该文件：内容相同返回 reused:true，不同返回 conflict；不得覆盖或漏报。文件未存在才调用新建。
- frontmatter 必须含（用现有序列化工具或 JSON.stringify）：type: knowledge-diff, format: 1, createdAt: <ISO>, currentNote: <notePath>, previousNote: <notePath>, knowledgeDiffVersion: 1。不写 video/noteId 到 frontmatter 以免被当成视频笔记。正文可包含 [[当前笔记路径|标题]] 和 [[旧笔记路径|标题]] 的 wikilink。
- 报告为纯文本 Markdown，正文按每个 item 排序：

```markdown
# 知识对照：<当前笔记标题> ↔ <旧笔记标题>

> 本报告由用户主动触发，只比较两篇笔记的自动整理正文；不修改原笔记，也不进入视频主总结。
> 模型归纳，非事实核验。

## 1. 分歧
**说明：** <explanation>
**适用条件：** <conditions 或 不适用>
**当前笔记 · <标题>** [mm:ss](...)
> <current.evidence>
**旧笔记 · <标题>**
> <previous.evidence>
```

- 标题的 relation 中文映射：common 共同点 / addition 补充 / disagreement 分歧 / example 例证。条目最多 5 个。
- 所有模型文本（explanation、conditions、evidence）必须以纯文本方式转义 <、>、& 和 HTML 注释符，不能执行 HTML；不能把模型输出直接当 raw HTML。evidence 外的解释不得冒充原文。
- 不 update state.json，不写 state.learning，不 emit saved，不调用 rebuild 或任何索引更新，不调用 mnemon。可在成功时 emit("stats", {...record, at}) 计 usage（stage:"knowledge-diff"）。

## 8. 用量与语义边界

- callLlm 的 onStats 记录需进入服务端 usage 账本（emit("stats", { ...record, at: Date.now() })，stage:"knowledge-diff"），失败不得影响主流程。
- knowledge diff 的模型请求不算业务 summary/摘要更新，不写 summary-cache，不能影响 summary 的缓存 key。
- 不允许把旧笔记（甚至 related summary）作为 summarize() 的 content、keywords 或任何输入。任何 processTitle、summarize 的参数不得变化。

## 9. 实现落点（供任务拆分的建议，不是契约）

- 新增 core/lib/knowledge-diff.js：纯函数 canonicalize/evidence matcher、validateKnowledgeDiff、buildKnowledgeDiffPrompt、renderKnowledgeDiffReport、knowledgeDiffFingerprint、buildKnowledgeDiffItems 等；不直接读文件或调 LLM。除 Node 内置外零依赖。
- core/lib/index.js：新增 knowledgeDiff({notePath, previousNotePath}) 控制器方法：hydrated 候选、managedText、callLlm、验证、写报告。返回 §4/§6 形状，并对外暴露。只加这一条新流程，不改 processTitle。
- server/index.js：新增 POST /api/knowledge-diff，按现有 json 读 body/错误处理；**先于通用只读闸** 处理 readOnly，返回 §4.2 的完整 read-only 四字段。GENERATED_NOTE_DIRS 不要追加入口；给 /api/notes/open 的生成页候选增加对 资料/对照/knowledge-diff-<16hex>.md 的专用命名 + frontmatter type: knowledge-diff 校验。不挂到 /api/ask。
- core/lib/paths.js：新增 KNOWLEDGE_DIFF_DIR 与 knowledgeDiffRelPath。
- core/lib/vault-search.js：kindOf 增加知识对照 kind；search() 默认排除这些报告，GET /api/search 不返回。
- core/lib/storage-preview.js：classify/counts 新增 knowledgeDiffs 计数（资料/对照 的 knowledge-diff 报告），不要再把它们 silently 落入 counts.other；既有 fields/文件计数逻辑与测试相应更新。
- web/study.js：阅读页相关笔记后加折叠面板与按钮；用 data.links.slice(0,4)（必须来自 §5 第2条的共享 hydrated 候选），不自动调用。只有 !readOnly() 才可点。展示 items + 报告按钮调 openNote(reportPath) 或 POST /api/notes/open。
- docs/contracts.md / docs/architecture.md / README.md / docs/acceptance.md：加 E4 接口、非目标和验收记录（由 Tech Lead 负责）。
- 不改 core/lib/analyze.js、grounding.js、retrieval.js 的既有行为。

## 10. 验收清单（最低）

1. **主总结未污染**：已有旧笔记含独有 canary 句子；processTitle 的 summarize 捕获请求不含旧笔记文本或 canary（0 次）；同一次生成 knowledge-diff 之后主总结仍一致。
2. **成功路径**：fake LLM 返回 common/addition/disagreement/example 四类各 1 个有效 item（≥2 条）；generated:true、items 双方 noteId 非空、seconds 来自原文时间链接（无链接 null）、每个 item 的 evidence 是 managedText 原文实际 slice、success 响应含 dropped:0；reportPath 存在、报告含四条说明与双侧 evidence 原句及「模型归纳，非事实核验」；两篇笔记文件 hash 前后相等；state JSON 深等；无 saved。
3. **证据验证/反例**：编造、只有一侧、改字/跨句改写、来自手写区或我的补充的 evidence 被丢；relation 非法、explanation 空、含 HTML 注释符/控制字符的候选被丢，其余模型文本一律转义后不可执行。新增 canonicalizer 断言：只差空白且落入原文会被接受并回填原文 slice；改粗体符/列表符不算等价被丢；重复命中取最左；跨行看起始行；裸 [mm:ss] 不算秒数；explanation 的假数字被丢。
4. **无依据不生成**：模型 {"items":[]} 时 generated:false, reason:"no-evidence", reportPath:null, dropped:0 且 vault 无新文件；若有 N 条全被丢，dropped:N。
5. **候选边界与输入**：无 note / same / non-related / too-large → 409 对应 code，模型调用 0，文件无变化；raw getHistory 无 conceptDetails、hydratedRows 补全后 study.read('explore').links.slice(0,4) 的候选必须被接受（不得 409），且前 4 个以外被拒；非法 body → 400 invalid-input；只读时直接 POST /api/knowledge-diff → 409 四字段 read-only。
6. **幂等与并发**：同 notePath+previous+同模型结果隔时间再次请求 → 同 reportPath、reused:true、文件字节未改（createdAt 不参与比较）；两边同时 Promise.all 请求 → 无覆盖、同内容最终 reused:true；不同模型结果不同 fingerprint 不覆盖原报告；同 fingerprint 不同内容 → knowledge-diff-report-conflict。
7. **隐私**：手写区 canary 与个人回顾 canary 进 ctx.llm.stream 请求字符串 0 次、报告不含、state.json 不含、poll.log/usage.json 不含；只改手写区 canary 后 fingerprint/报告名不变（digest managedText 不受影响）。
8. **浏览/安全与搜索**：POST /api/notes/open 能打开 regex+type 合法的 资料/对照 报告；任意 资料/对照/*.md 或错 type 仍拒；../、绝对路径、其他目录仍拒；readOnly 不显示按钮、不自动请求；含独有 canary 的报告 /api/search 命中 0；storage-preview.counts.knowledgeDiffs 正确增加（算 1），不再落入 counts.other。
9. **响应闭合**：generated:true 的 dropped 必填且 validation counts，所有 §4.2 错误为 {ok:false,code,message,error:same}，readOnly 不能走旧裸 error 形式，invalid input 有 code。
10. **回归**：npm run check && npm test（原 775 项不变 + 新测全过）、(cd menubar && ./build.sh)、隔离库 storage:preview/self-check/check-learning 仍通过；新目录不改变 notes/transcripts/manuals/concepts/topics 既有语义，knowledgeDiffs 独立。
11. **文档**：protocol 评审记录、contracts、architecture、README、acceptance 同步。

## 11. 评审结论与记录（由独立 Reviewer 填写）

- 第 1 轮（2026-12-15，独立只读，Lane V，对象 commit 8965539 / sha256 24525a2f…7a22）：NEEDS_REVISION，10 条 findings（KD-01..KD-10），已按下列修订：KD-01 加 §4.3 vault-search 排除；KD-02 §5 hydrated 共享候选；KD-03 §6 冻结 canonicalizer/原文 slice/秒数规则；KD-04 §5 第4条 managedText digest；KD-05 §7 createdAt/并发 EEXIST；KD-06 §4.1/4.2 dropped 与错误矩阵；KD-07 §9 storage-preview；KD-08 §4.3 notes/open 专用白名单；KD-09 §10 验收补项；KD-10 §6 第8条/报告标注。
- 第 2 轮（2026-12-15，独立只读，Lane V，对象 commit fe1401d / sha256 29521a08…a59b）：**PASS**，无 blocker；第 1 轮 KD-01–KD-10 全部 CLOSED。四条非阻断文字注记（reportPath 相对 vault 根、前 4 个候选以外、NFC 映射按 cluster range、HTML 措辞）已在 commit 2023663 勘误，仅文字澄清，不改变规范。
- 评审人：Lane V（只读）
- 评审日期：2026-12-15
- 结论：PASS
- 阻断项：无

## 12. 决策记录（草案阶段采用的解释）

- 在最终计划未列枚举的情况下，本草案采用四值 common|addition|disagreement|example，并把 conditions 作为可选文本。这是 E4 v1 的推荐解释，不是新增产品事实。
- 第一版一次只比较一篇 related 旧笔记，不做多篇汇总。
- 第一版不碰 state / 学习档案，只写一个独立报告 Markdown，因此不需要新状态 schema。
- 读旧笔记的候选只用现有 related() 的 hydrated 结果，不开放任意全库 notePath。
- 第 1 轮评审后的第二轮修订（v2）：只做证据出处校验，不宣称事实真伪；报告首页标注「模型归纳，非事实核验」。
