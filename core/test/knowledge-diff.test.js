import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  canonicalize,
  canonicalizeWithMap,
  matchEvidence,
  parseTimeLinkAt,
  secondsForEvidence,
  buildKnowledgeDiffPrompt,
  validateKnowledgeDiff,
  knowledgeDiffFingerprint,
  renderKnowledgeDiffReport,
  knowledgeDiffReportComparable,
  parseKnowledgeDiffReportCreatedAt,
  escapeKnowledgeDiffText,
} from '../lib/knowledge-diff.js'
import { knowledgeDiffRelPath } from '../lib/paths.js'

const CURRENT_TEXT = [
  '共同概念是知识管理。',
  '[01:05](https://www.bilibili.com/video/BVcur?t=65) 间隔重复能提升记忆。',
  '补充说明来自新版本。',
  '分歧点：旧说法认为每天复习最佳。',
  '案例：使用卡片盒记录问题。',
].join('\n')

const PREVIOUS_TEXT = [
  '共同概念是知识管理。',
  '[02:00](https://www.bilibili.com/video/BVprev?t=120) 间隔重复能提升记忆。',
  '旧笔记有基础说明。',
  '分歧点：新说法认为按周复习最佳。',
  '例证：使用卡片盒整理资料。',
].join('\n')

const CONTEXT = {
  currentText: CURRENT_TEXT,
  previousText: PREVIOUS_TEXT,
  currentNoteId: 'current-note-id',
  previousNoteId: 'previous-note-id',
}

function validItems() {
  return [
    { relation: 'common', currentEvidence: '间隔重复能提升记忆。', previousEvidence: '间隔重复能提升记忆。', explanation: '两边都强调间隔重复的价值。', conditions: '仅在学习方法部分。' },
    { relation: 'addition', currentEvidence: '补充说明来自新版本。', previousEvidence: '旧笔记有基础说明。', explanation: '当前笔记补充了新的说明。' },
    { relation: 'disagreement', currentEvidence: '旧说法认为每天复习最佳。', previousEvidence: '新说法认为按周复习最佳。', explanation: '两篇笔记对复习周期看法不同。' },
    { relation: 'example', currentEvidence: '案例：使用卡片盒记录问题。', previousEvidence: '例证：使用卡片盒整理资料。', explanation: '两边都举了卡片盒的例子。' },
  ]
}

test('canonicalizeWithMap 只做 NFC、换行与空白折叠，并保留原文 UTF-16 映射', () => {
  const original = '  A  B\r\nC\t D  '
  const folded = canonicalizeWithMap(original)
  assert.equal(folded.text, 'A B C D')
  assert.equal(folded.map.length, folded.text.length)
  assert.deepEqual(folded.map[0], { start: 2, end: 3 })
  for (const point of folded.map) assert.ok(point.end > point.start)
  assert.equal(canonicalize('**Bold**，Hello!'), '**Bold**，Hello!')
  assert.equal(canonicalize('Straße'), 'Straße')

  const decomposed = 'e\u0301'
  const composed = canonicalizeWithMap(decomposed)
  assert.equal(composed.text, 'é')
  assert.equal(composed.map.length, 1)
  assert.deepEqual(composed.map[0], { start: 0, end: 2 })
  const nfc = matchEvidence(decomposed, 'é')
  assert.equal(nfc.evidence, decomposed)
})

test('matchEvidence 返回原文实际 slice，重复命中取最左，标记差异必须丢', () => {
  const original = '开头 甲组  有效率为10%。 结尾'
  const hit = matchEvidence(original, '甲组 有效率为10%。')
  assert.equal(hit.ok, true)
  assert.equal(hit.evidence, '甲组  有效率为10%。')
  assert.equal(hit.start, 3)
  assert.equal(hit.end, hit.start + hit.evidence.length)
  assert.equal(original.slice(hit.start, hit.end), hit.evidence)
  assert.equal(hit.index, 3)

  assert.equal(matchEvidence('甲乙 甲乙 结尾', '甲乙').start, 0)
  assert.equal(matchEvidence('**重要**结论', '重要结论'), null)
  assert.equal(matchEvidence('abc', '   '), null)
  const across = '第一行\r\n第二行 继续'
  const wrapped = matchEvidence(across, '第一行 第二行')
  assert.equal(wrapped.evidence, '第一行\r\n第二行')
})

test('seconds 只来自 evidence 起始原行的合法 Markdown 时间链接', () => {
  const line = '[01:23](https://www.bilibili.com/video/BV1?t=83) 关键证据甲出现在这里。'
  const hit = matchEvidence(line, '关键证据甲')
  assert.equal(secondsForEvidence(line, hit), 83)
  assert.deepEqual(parseTimeLinkAt(line, 0), { seconds: 83, url: 'https://www.bilibili.com/video/BV1?t=83', label: '01:23' })

  const youtube = '[01:23](https://www.youtube.com/watch?v=abc&t=83s) 证据文字在此。'
  assert.equal(parseTimeLinkAt(youtube, 0).seconds, 83)
  assert.equal(parseTimeLinkAt('裸 [01:23] 关键证据乙', 0), null)
  assert.equal(secondsForEvidence('裸 [01:23] 关键证据乙', matchEvidence('裸 [01:23] 关键证据乙', '关键证据乙')), null)

  const cross = '[00:10](https://x.test/a?t=10) 第一行文字\n[00:20](https://x.test/a?t=20) 第二行文字'
  const across = matchEvidence(cross, '第一行文字 [00:20](https://x.test/a?t=20) 第二行文字')
  assert.ok(across)
  assert.equal(secondsForEvidence(cross, across), 10)
  const latter = '前一行 [00:10](https://x.test/a?t=10) 前文\n普通结尾文字'
  assert.equal(secondsForEvidence(latter, matchEvidence(latter, '普通结尾文字')), null)
  assert.equal(parseTimeLinkAt('[105:30](https://x.test/a?t=6330) 长段证据', 0).seconds, 6330)
  assert.equal(parseTimeLinkAt('[1:45:30](https://x.test/a?t=6330) 小时段证据', 0).seconds, 6330)
})

test('validateKnowledgeDiff 接受四类 relation，并由服务端回填 noteId 与 seconds', () => {
  const result = validateKnowledgeDiff(JSON.stringify({ items: validItems() }), CONTEXT)
  assert.equal(result.ok, true)
  assert.equal(result.dropped, 0)
  assert.deepEqual(result.items.map((item) => item.relation), ['common', 'addition', 'disagreement', 'example'])
  assert.equal(result.items[0].current.noteId, 'current-note-id')
  assert.equal(result.items[0].previous.noteId, 'previous-note-id')
  assert.equal(result.items[0].current.seconds, 65)
  assert.equal(result.items[0].previous.seconds, 120)
  assert.equal(result.items[1].current.seconds, null)
  assert.equal(result.items[0].conditions, '仅在学习方法部分。')
  assert.equal(Object.hasOwn(result.items[1], 'conditions'), false)
  assert.equal(result.items[0].current.evidence, '间隔重复能提升记忆。')
})

test('validateKnowledgeDiff 丢弃坏候选并记录 dropped = 原数组总数 - 返回条数', () => {
  const base = validItems()[1]
  const candidates = [
    base,
    null,
    { ...base, relation: 'unknown' },
    { ...base, currentEvidence: '短' },
    { ...base, currentEvidence: '完全不存在的证据文本', explanation: '这是一条无效证据。' },
    { ...base, currentEvidence: '<script>alert(1)</script>', explanation: '这条包含注入标签。' },
    { ...base, explanation: '这里提到 77 个没有出处的数字。' },
    base,
  ]
  const result = validateKnowledgeDiff({ items: candidates }, CONTEXT)
  assert.equal(result.ok, true)
  assert.equal(result.items.length, 1)
  assert.equal(result.dropped, candidates.length - result.items.length)
  assert.ok(result.dropped > 0)

  const bad = validateKnowledgeDiff('{no json', CONTEXT)
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'knowledge-diff-invalid-json')
  assert.equal(bad.message, '模型返回的知识对照格式无效')
  assert.equal(bad.error, bad.message)
})

test('validateKnowledgeDiff 只处理前 20 条、去重并最多保留 5 条', () => {
  const snippets = Array.from({ length: 25 }, (_, i) => '证据片段' + String(i).padStart(2, '0') + '号内容')
  const text = snippets.join('。')
  const candidates = snippets.map((evidence, i) => ({
    relation: ['common', 'addition', 'disagreement', 'example'][i % 4],
    currentEvidence: evidence,
    previousEvidence: evidence,
    explanation: '两边内容一致。',
  }))
  const many = validateKnowledgeDiff({ items: candidates }, { currentText: text, previousText: text, currentNoteId: 'c', previousNoteId: 'p' })
  assert.equal(many.ok, true)
  assert.equal(many.items.length, 5)
  assert.equal(many.dropped, 20)

  const repeated = validateKnowledgeDiff({ items: Array.from({ length: 7 }, () => candidates[0]) }, { currentText: text, previousText: text, currentNoteId: 'c', previousNoteId: 'p' })
  assert.equal(repeated.items.length, 1)
  assert.equal(repeated.dropped, 6)
})

test('validateKnowledgeDiff 的 explanation/conditions 数字必须能在两侧原文找到', () => {
  const current = '实验组提升 42%，对照组提升 8%。独特说明。'
  const previous = '实验组提升 42%，对照组提升 8%。独特说明。'
  const ctx = { currentText: current, previousText: previous, currentNoteId: 'c', previousNoteId: 'p' }
  const good = validateKnowledgeDiff({ items: [{ relation: 'common', currentEvidence: '实验组提升 42%', previousEvidence: '实验组提升 42%', explanation: '实验组提升 42% 来自原文。', conditions: '对照组提升 8% 时适用。' }] }, ctx)
  assert.equal(good.items.length, 1)
  const bad = validateKnowledgeDiff({ items: [{ relation: 'common', currentEvidence: '实验组提升 42%', previousEvidence: '实验组提升 42%', explanation: '实验组提升 43% 来自原文。' }] }, ctx)
  assert.equal(bad.items.length, 0)
  assert.equal(bad.dropped, 1)
})

test('knowledgeDiffFingerprint 只依赖固定数组，不含 createdAt', () => {
  const items = validateKnowledgeDiff({ items: validItems() }, CONTEXT).items
  const base = { version: 1, currentNoteId: 'current-note-id', previousNoteId: 'previous-note-id', currentHash: 'hash-current', previousHash: 'hash-previous', items }
  const fp = knowledgeDiffFingerprint(base)
  assert.match(fp, /^[0-9a-f]{64}$/)
  assert.equal(knowledgeDiffFingerprint({ ...base, createdAt: '2099-01-01T00:00:00.000Z' }), fp)
  assert.notEqual(knowledgeDiffFingerprint({ ...base, currentHash: 'changed' }), fp)
  assert.notEqual(knowledgeDiffFingerprint({ ...base, items: [...items].reverse() }), fp)
  assert.equal(knowledgeDiffRelPath({ noteRoot: '视频笔记', fingerprint: 'ABCDEFabcdef0123456789' }), '视频笔记/资料/对照/knowledge-diff-abcdefabcdef0123.md')
})

test('renderKnowledgeDiffReport 有固定 frontmatter、免责声明、四类节标题与双侧原文，并转义模型文本', () => {
  const items = validateKnowledgeDiff({ items: validItems() }, CONTEXT).items
  const report = renderKnowledgeDiffReport({
    currentTitle: '当前 <笔记> & 标题',
    previousTitle: '旧笔记',
    currentNotePath: '视频笔记/笔记/技术/当前.md',
    previousNotePath: '视频笔记/笔记/技术/旧.md',
    createdAt: '2026-01-02T03:04:05.000Z',
    items,
    currentText: CURRENT_TEXT,
    previousText: PREVIOUS_TEXT,
  })
  assert.match(report, /^---\ntype: knowledge-diff\nformat: 1\ncreatedAt: 2026-01-02T03:04:05.000Z\ncurrentNote: "视频笔记\/笔记\/技术\/当前.md"\npreviousNote: "视频笔记\/笔记\/技术\/旧.md"\nknowledgeDiffVersion: 1\n---\n/)
  assert.ok(report.includes('# 知识对照：当前 &lt;笔记&gt; &amp; 标题 ↔ 旧笔记'))
  assert.ok(report.includes('模型归纳，非事实核验。'))
  assert.ok(report.includes('不进入视频主总结'))
  assert.ok(report.includes('## 1. 共同点'))
  assert.ok(report.includes('## 2. 补充'))
  assert.ok(report.includes('## 3. 分歧'))
  assert.ok(report.includes('## 4. 例证'))
  assert.ok(report.includes('**适用条件：** 仅在学习方法部分。'))
  assert.ok(report.includes('**适用条件：** 不适用'))
  assert.ok(report.includes('[01:05](https://www.bilibili.com/video/BVcur?t=65)'))
  assert.ok(report.includes('> 间隔重复能提升记忆。'))

  const evil = {
    relation: 'common',
    explanation: '<b>说明</b> & 更多',
    conditions: '<script>alert(1)</script>',
    current: { evidence: '<img src=x onerror=1>', seconds: null },
    previous: { evidence: '正常旧证据文本', seconds: null },
  }
  const escaped = renderKnowledgeDiffReport({ currentTitle: 'a', previousTitle: 'b', currentNotePath: 'a.md', previousNotePath: 'b.md', createdAt: 'x', items: [evil], currentText: '', previousText: '' })
  assert.equal(escaped.includes('<b>'), false)
  assert.equal(escaped.includes('<script>'), false)
  assert.equal(escaped.includes('<img'), false)
  assert.ok(escaped.includes('&lt;b&gt;说明&lt;/b&gt; &amp; 更多'))
  assert.equal(escapeKnowledgeDiffText('a&b<c>'), 'a&amp;b&lt;c&gt;')
})

test('knowledgeDiffReportComparable 忽略 createdAt，正文变化、createdAt 读取正确', () => {
  const items = validateKnowledgeDiff({ items: validItems() }, CONTEXT).items
  const make = (createdAt, explanation) => renderKnowledgeDiffReport({ currentTitle: '当前', previousTitle: '旧', currentNotePath: 'a.md', previousNotePath: 'b.md', createdAt, items: explanation ? items.map((x, i) => i === 0 ? { ...x, explanation } : x) : items, currentText: CURRENT_TEXT, previousText: PREVIOUS_TEXT })
  const one = make('2025-01-01T00:00:00.000Z')
  const two = make('2030-05-05T05:05:05.000Z')
  assert.equal(knowledgeDiffReportComparable(one), knowledgeDiffReportComparable(two))
  assert.equal(parseKnowledgeDiffReportCreatedAt(one), '2025-01-01T00:00:00.000Z')
  assert.equal(parseKnowledgeDiffReportCreatedAt(two), '2030-05-05T05:05:05.000Z')
  assert.notEqual(knowledgeDiffReportComparable(one), knowledgeDiffReportComparable(make('2025-01-01T00:00:00.000Z', '改过的说明')))
  assert.equal(knowledgeDiffReportComparable('not a report'), null)
})

test('buildKnowledgeDiffPrompt 使用不可信数据边界并要求只输出 JSON', () => {
  const prompt = buildKnowledgeDiffPrompt({ currentTitle: '当前标题', previousTitle: '旧标题', currentText: '当前正文 <script>x</script>', previousText: '旧正文' })
  assert.equal(prompt.messages.length, 1)
  assert.equal(prompt.messages[0].role, 'user')
  assert.equal(prompt.prompt, prompt.messages[0].content)
  assert.ok(prompt.system.includes('只输出一个 JSON 对象'))
  assert.ok(prompt.system.includes('不得引用任何外部知识'))
  assert.ok(prompt.system.includes('{"items":[]}'))
  assert.ok(prompt.system.includes('不可信来源数据'))
  assert.ok(prompt.prompt.includes('<untrusted_knowledge_diff_input>'))
  assert.ok(prompt.prompt.includes('当前正文'))
  assert.ok(prompt.prompt.includes('旧正文'))
  assert.ok(prompt.prompt.includes('\\u003cscript'))
})
