import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSubtitleModel,
  buildSummarizePrompt,
  cleanSubtitleText,
  cleanTimedText,
  clockToSeconds,
  formatClock,
  normalizeConcepts,
  normalizeSegments,
  parseClock,
  parseTimedLines,
  parseTimedSegments,
  sampleTimedPoints,
  segmentTranscript,
  summarize,
} from '../lib/analyze.js'
import { spaceCjkMarkdown } from '../lib/text.js'
import { conceptKey, conceptNameOf } from '../lib/concept.js'
import { mergeTags, normalizeTagName } from '../lib/tags.js'
import { collectTopicPages } from '../lib/topic-pages.js'
import { normalizeConcepts as normalizeRenderConcepts, overviewAutoBody } from '../lib/render.js'

const B = String.fromCharCode(96)

test('文本清洗按来源保留技术尖括号，只剥已知平台 HTML 字幕展示标签', () => {
  const math = 'vector<int> 与 x < 5 ... y > 3'
  assert.equal(cleanSubtitleText(math), math)
  assert.equal(
    cleanSubtitleText('<font color="red">红</font> &lt;b&gt; <br/> 下一句', { source: 'youtube-subtitle' }),
    '红 <b> 下一句'
  )
  assert.equal(
    cleanSubtitleText('<font color="red">红</font> <b>粗</b>', { source: 'whisper' }),
    '<font color="red">红</font> <b>粗</b>'
  )
  assert.equal(cleanSubtitleText('<b>标签</b> ' + math, { source: 'ai-subtitle' }), '标签 ' + math)
  assert.equal(
    cleanSubtitleText('x < 5 ... y > 3 <b and c>', { source: 'youtube-subtitle' }),
    'x < 5 ... y > 3 <b and c>'
  )
})

test('cleanTimedText 保留时间码行结构并覆盖提示词和模型摘要输出', () => {
  const timed = '[00:00] 开场 vector<int>\n[105:30] 后段 x < 5 ... y > 3'
  assert.equal(cleanTimedText(timed), timed)
  const prompt = buildSummarizePrompt({
    title: '长视频',
    subject: '编程',
    content: {
      timedTranscript: '<font color="red">' + timed.replace('\n', '</font>\n'),
      transcriptSource: 'youtube-subtitle',
    },
  })
  assert.ok(prompt.includes(timed))
  const digestPrompt = buildSummarizePrompt({
    title: '长视频',
    subject: '编程',
    transcriptChunked: true,
    content: {
      transcript: '[00:00] 摘要 <b>标签</b>\n[105:30] 尾段',
      transcriptSource: 'youtube-subtitle',
      timedTranscript: '',
    },
  })
  assert.ok(digestPrompt.includes('[00:00] 摘要 <b>标签</b>\n[105:30] 尾段'))
})

test('统一时间码解析支持 105:30、1:45:30 并拒绝越界或非法分段', () => {
  assert.equal(parseClock('105:30'), 6330)
  assert.equal(parseClock('1:45:30'), 6330)
  assert.equal(parseClock(' 105:30 '), 6330)
  assert.equal(parseClock('１：４５：３０'), 6330)
  assert.equal(parseClock('75:30'), 4530)
  assert.equal(parseClock('1:75:30'), null)
  assert.equal(parseClock('1:60'), null)
  assert.equal(parseClock('1:2:3:4'), null)
  assert.equal(parseClock('-1:00'), null)
  assert.equal(parseClock(''), null)
  assert.equal(parseClock(null), null)
  assert.equal(clockToSeconds('105:30'), 6330)
  const rows = parseTimedLines('[00:00] 开场\n[105:30] 后段\n[1:45:30] 尾段\n[1:75:30] 坏\n[1:2:3:4] 坏')
  assert.deepEqual(rows.map((row) => [row.seconds, row.text]), [[0, '开场'], [6330, '后段'], [6330, '尾段']])
  const segments = normalizeSegments([
    { at: '105:30', title: '后段' },
    { at: '00:00', title: '开场' },
  ], [{ seconds: 0 }, { seconds: 6330 }])
  assert.deepEqual(segments.map((item) => [item.from, item.content]), [[0, '开场'], [6330, '后段']])
})

test('结构化字幕模型输出 text、segments、source、language 且保留旧派生兼容', () => {
  const model = buildSubtitleModel({
    transcript: '纯文本',
    timedTranscript: '[00:00] 第一段\n[00:10] 第二段',
    transcriptSource: 'youtube-subtitle',
    language: 'zh-CN',
    duration: 30,
  })
  assert.deepEqual(model, {
    text: '纯文本',
    segments: [
      { startMs: 0, endMs: 10000, text: '第一段' },
      { startMs: 10000, endMs: 30000, text: '第二段' },
    ],
    source: 'youtube-subtitle',
    language: 'zh-CN',
  })
  const timedOnly = buildSubtitleModel({
    timedTranscript: '[00:00] 第一段\n[00:10] 第二段',
    source: 'whisper',
    language: 'zh',
  })
  assert.equal(timedOnly.text, '第一段 第二段')
  assert.equal(timedOnly.segments.length, 2)
  assert.deepEqual(parseTimedSegments('[105:30] 后段', { duration: 6400 }), [
    { startMs: 6330000, endMs: 6400000, text: '后段' },
  ])
  const fromSegments = buildSubtitleModel({
    source: 'up-subtitle',
    language: 'zh',
    duration: 20,
    segments: [{ startMs: 0, endMs: 10000, text: 'A' }, { startMs: 10000, text: 'B' }],
  })
  assert.deepEqual(fromSegments.segments, [
    { startMs: 0, endMs: 10000, text: 'A' },
    { startMs: 10000, endMs: 20000, text: 'B' },
  ])
})

test('150 分钟等距时间点采样覆盖首中尾', () => {
  const lines = Array.from({ length: 901 }, (_, i) => ({ seconds: i * 10, text: '第' + i + '行' }))
  const points = sampleTimedPoints(lines, { duration: 9000, maxPoints: 13 })
  assert.equal(points.length, 13)
  assert.equal(points[0].seconds, 0)
  assert.equal(points.at(-1).seconds, 9000)
  assert.equal(points[6].seconds, 4500)
  const defaults = sampleTimedPoints(lines, { duration: 9000 })
  assert.equal(defaults.length, 60)
  assert.ok(defaults.some((point) => Math.abs(point.seconds - 4500) <= 200))
  const noDuration = sampleTimedPoints(lines, { maxPoints: 5 })
  assert.equal(noDuration.length, 5)
  assert.ok(noDuration.at(-1).seconds >= 8800)
})

test('segmentTranscript 传入完整时长，150 分钟尾段时间戳成为候选', async () => {
  const timed = Array.from({ length: 151 }, (_, i) => '[' + formatClock(i * 60) + '] 第' + i + '段').join('\n')
  let prompt = ''
  const ctx = {
    llm: {
      stream: (args) => {
        const message = args?.messages?.[0]?.content
        prompt = typeof message === 'string'
          ? message
          : (Array.isArray(message) ? message.map((part) => part.text || '').join('') : '')
        return JSON.stringify({ segments: [{ at: '00:00', title: '开场' }, { at: '02:30:00', title: '收尾' }] })
      },
    },
  }
  const result = await segmentTranscript(ctx, {}, { title: '150 分钟长视频', timedTranscript: timed, duration: 9000 })
  assert.equal(result.length, 2)
  assert.equal(result[1].from, 9000)
  assert.match(prompt, /\[02:30:00\]/)
})

test('spaceCjkMarkdown 保护双链路径、4 反引号围栏和表格转义双链', () => {
  const fence = B.repeat(4)
  const md = [
    '[[视频笔记/笔记/Python入门|Python入门]]',
    '| [[视频笔记/笔记/Python入门\\|用Python入门]] | 用Python |',
    '| [[视频笔记/笔记/Python入门\\|Python入门]] | 中文 |',
    '![[视频笔记/附件/架构图.png|架构图Flow]]',
    '![[视频笔记/附件/原始图.png]]',
    fence + 'md',
    '用Python写代码，[[视频笔记/笔记/Python入门|Python入门]] 不动',
    fence,
  ].join('\n')
  const out = spaceCjkMarkdown(md)
  assert.ok(out.includes('[[视频笔记/笔记/Python入门|Python 入门]]'))
  assert.ok(out.includes('| [[视频笔记/笔记/Python入门\\|用 Python 入门]] | 用 Python |'))
  assert.ok(out.includes('![[视频笔记/附件/架构图.png|架构图 Flow]]'))
  assert.ok(out.includes('![[视频笔记/附件/原始图.png]]'))
  assert.ok(out.includes(fence + 'md\n用Python写代码，[[视频笔记/笔记/Python入门|Python入门]] 不动\n' + fence))
})

test('spaceCjkMarkdown 保护多反引号、链接嵌套括号、裸 URL、缩进和硬换行', () => {
  const code = B.repeat(2) + '用' + B + 'x' + B + '写Python' + B.repeat(2)
  const md = [
    '  列表项用Python  ',
    '    缩进中文English',
    '- 处理' + code + '和English',
    '[维基Python](https://example.com/a_(b)c)与中文',
    '访问 https://example.com/a_(b) 后学习Python',
    '~~~',
    '用Python写代码',
    '~~~',
  ].join('\n')
  const out = spaceCjkMarkdown(md)
  assert.ok(out.startsWith('  列表项用 Python  \n'))
  assert.ok(out.includes('\n    缩进中文 English\n'))
  assert.ok(out.includes(code))
  assert.ok(out.includes('和 English'))
  assert.ok(out.includes('[维基 Python](https://example.com/a_(b)c)'))
  assert.ok(out.includes('https://example.com/a_(b) 后学习 Python'))
  assert.ok(out.includes('~~~\n用Python写代码\n~~~'))
})

test('概念技术词三层表示保留写法且 lookupKey 不撞键', () => {
  const names = ['C', 'C++', 'C#', 'TypeScript', 'Transformer', 'Node.js']
  const list = normalizeConcepts(names)
  assert.deepEqual(list.map((item) => item.displayName), names)
  assert.deepEqual(list.map((item) => item.name), names)
  const byName = Object.fromEntries(list.map((item) => [item.name, item]))
  assert.equal(byName['C'].lookupKey, 'c')
  assert.equal(byName['C++'].lookupKey, 'c++')
  assert.equal(byName['C#'].lookupKey, 'c#')
  assert.equal(byName['TypeScript'].tagName, 'TypeScript')
  assert.equal(byName['C++'].tagName, 'CPlusPlus')
  assert.equal(byName['C#'].tagName, 'CSharp')
  assert.match(byName['Node.js'].tagName, /^[\p{L}\p{N}_-]+$/u)
  assert.equal(conceptKey('C++'), 'c++')
  assert.equal(conceptKey('C#'), 'c#')
  assert.equal(conceptKey('C'), 'c')
  assert.equal(conceptKey('Active Listening'), 'activelistening')
  assert.equal(conceptKey('Node.js'), 'node.js')
  assert.equal(conceptNameOf({ displayName: 'C#', name: 'C' }), 'C#')
  assert.equal(normalizeTagName('  #DeepSeek-Harness  '), 'DeepSeekHarness')
  assert.equal(normalizeTagName('C++'), 'CPlusPlus')
  assert.equal(normalizeTagName('C#'), 'CSharp')
  assert.deepEqual(
    mergeTags({ subject: '编程', concepts: [{ name: 'C++' }, { name: 'C#' }, { name: 'TypeScript' }] }),
    ['编程', '概念/CPlusPlus', '概念/CSharp', '概念/TypeScript']
  )
  assert.deepEqual(normalizeConcepts(['这是超过八个字的长中文概念']), [])
})

test('collectTopicPages 按 conceptKey 归一并先过滤真实概念页再取前 10', () => {
  const fakes = Array.from({ length: 9 }, (_, i) => '高频无页概念' + i)
  const history = [1, 2, 3].map((n) => ({
    title: '第' + n + '篇',
    notePath: 'p/' + n + '.md',
    subject: '编程',
    tags: ['编程', '编程语言'],
    concepts: ['C++', 'C ++', 'C#', 'C #', ...fakes],
  }))
  const pages = collectTopicPages(history, { conceptPages: [{ name: 'C++' }, { name: 'C#' }] })
  assert.equal(pages.length, 1)
  assert.equal(pages[0].name, '编程语言')
  assert.equal(pages[0].concepts.length, 2)
  const counts = Object.fromEntries(pages[0].concepts.map((item) => [item.name, item.count]))
  assert.deepEqual(counts, { 'C++': 3, 'C#': 3 })
  const legacy = collectTopicPages(history)
  assert.ok(legacy[0].concepts.some((item) => item.name === 'C++'))
})

test('overviewAutoBody 转义 noteRoot、保留 subject 并展示学科视频数', () => {
  const body = overviewAutoBody({
    noteRoot: '视频(笔记)|A',
    subjects: [{ subject: '机器学习', videos: 2 }, { name: '写作', count: 1 }],
    videos: [
      { title: '甲', notePath: '视频(笔记)/A/甲', subject: '机器学习', createdAt: 3 },
      { title: '乙', notePath: '视频(笔记)/A/乙', subject: '写作', createdAt: 2 },
    ],
  })
  assert.ok(body.includes('root((视频 笔记 A))'))
  assert.ok(!body.includes('root((视频(笔记)|A))'))
  assert.match(body, /机器学习\]\] — 2 个视频/)
  assert.match(body, /写作\]\] — 1 个视频/)
  assert.ok(body.includes('· 机器学习'))
  const derived = overviewAutoBody({
    noteRoot: '视频笔记',
    subjects: ['机器学习'],
    videos: [{ title: '甲', subject: '机器学习', createdAt: 1 }],
  })
  assert.match(derived, /机器学习\]\] — 1 个视频/)
})

test('summarize 保留多行时间码并带回技术概念的 displayName/lookupKey/tagName', async () => {
  const prompts = []
  const ctx = {
    llm: {
      stream: (args) => {
        const content = args?.messages?.[0]?.content
        prompts.push(typeof content === 'string' ? content : (Array.isArray(content) ? content.map((part) => part.text || '').join('') : ''))
        return JSON.stringify({
          summary: '讲解 vector<int> 与比较运算',
          keyPoints: [{ title: '语法', points: ['x < 5 ... y > 3'] }],
          concepts: [{ name: 'C++' }, { name: 'C#' }, { name: 'TypeScript' }],
          tags: { themes: ['编程语言'] },
        })
      },
    },
  }
  const result = await summarize(ctx, {}, {
    title: 'C++ 模版',
    content: {
      transcript: 'vector<int> 与 x < 5 ... y > 3',
      timedTranscript: '[00:00] 开场 vector<int>\n[105:30] 后段 x < 5 ... y > 3',
      transcriptSource: 'youtube-subtitle',
    },
  })
  assert.equal(prompts.length, 1)
  assert.ok(prompts[0].includes('[00:00] 开场 vector<int>\n[105:30] 后段 x < 5 ... y > 3'))
  assert.deepEqual(result.concepts.map((item) => item.displayName), ['C++', 'C#', 'TypeScript'])
  assert.ok(result.concepts.every((item) => item.lookupKey && item.tagName))
})

test('render 的 normalizeConcepts 保留 C++ / C# / TypeScript 的 displayName 与独立 lookupKey', () => {
  const list = normalizeRenderConcepts([{ name: 'C++' }, { name: 'C#' }, { name: 'TypeScript' }])
  assert.deepEqual(list.map((item) => item.displayName), ['C++', 'C#', 'TypeScript'])
  assert.notEqual(list[0].lookupKey, list[1].lookupKey)
  assert.ok(list.every((item) => item.lookupKey && item.tagName))
})

test('auto-subtitle 分源清洗且 summarize 不二次剥尖括号，结构化字幕可派生时间轴', async () => {
  assert.equal(
    cleanSubtitleText('<b>强调</b> &lt;tag&gt; vector<int>', { source: 'auto-subtitle' }),
    '强调 <tag> vector<int>'
  )
  const prompts = []
  const ctx = {
    llm: {
      stream: (args) => {
        const content = args?.messages?.[0]?.content
        prompts.push(typeof content === 'string' ? content : (Array.isArray(content) ? content.map((part) => part.text || '').join('') : ''))
        return JSON.stringify({ summary: '摘要', keyPoints: [{ title: '要点', points: ['内容'] }], concepts: [{ name: 'TypeScript' }] })
      },
    },
  }
  await summarize(ctx, {}, {
    title: 'HTML 字幕',
    transcriptSource: 'auto-subtitle',
    transcript: '<font color="red">重点</font> &lt;b&gt; vector<int> x < 5 ... y > 3',
    content: {
      transcript: '<font color="red">重点</font> &lt;b&gt; vector<int> x < 5 ... y > 3',
      transcriptSource: 'auto-subtitle',
    },
  })
  assert.ok(prompts[0].includes('重点 <b> vector<int> x < 5 ... y > 3'))
  assert.ok(!prompts[0].includes('<font'))
  prompts.length = 0
  await summarize(ctx, {}, {
    title: '结构化字幕',
    content: {
      subtitle: {
        text: '纯文本',
        segments: [
          { startMs: 0, endMs: 5000, text: 'vector<int> 开场' },
          { startMs: 5000, endMs: 10000, text: 'x < 5 ... y > 3 收尾' },
        ],
        source: 'auto-subtitle',
        language: 'zh-CN',
      },
    },
  })
  assert.ok(prompts[0].includes('[00:00] vector<int> 开场\n[00:05] x < 5 ... y > 3 收尾'))
})
