import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseJson, normalizeClassify, normalizeSummary, summarize, buildSummarizePrompt } from '../lib/analyze.js'

test('parseJson handles fences, trailing commas and prose', () => {
  assert.deepEqual(parseJson('\u0060\u0060\u0060json\n{"a":1,}\n\u0060\u0060\u0060'), { a: 1 })
  assert.deepEqual(parseJson('prefix {"b":"x","c":[1,2]} suffix'), { b: 'x', c: [1, 2] })
  assert.equal(parseJson('not json at all'), null)
})

test('normalizeClassify', () => {
  const result = normalizeClassify({ isCourse: true, subject: '机器学习', title: '标题', keywords: ['a', 'b'], confidence: 0.9 }, 'fallback')
  assert.equal(result.isCourse, true)
  assert.equal(result.subject, '机器学习')
  assert.deepEqual(result.keywords, ['a', 'b'])
  assert.equal(normalizeClassify(null, 'x'), null)
  assert.equal(normalizeClassify({ isCourse: 'false', subject: '娱乐' }, 'x').isCourse, false)
  assert.equal(normalizeClassify({ subject: '音乐' }, 'x').isCourse, null)
  assert.equal(normalizeClassify({ isCourse: 'maybe', subject: '音乐' }, 'x').isCourse, null)
})

test('normalizeSummary', () => {
  const result = normalizeSummary({
    summary: '摘要',
    keyPoints: [{ title: '主题', points: ['要点'] }],
    discussion: ['讨论'],
    mnemonSummary: '记忆摘要',
  }, '标题')
  assert.equal(result.summary, '摘要')
  assert.equal(result.keyPoints[0].title, '主题')
  assert.equal(result.mnemonSummary, '记忆摘要')
  const fallback = normalizeSummary(null, '标题')
  assert.equal(fallback.summary, '标题')
  assert.deepEqual(fallback.keyPoints, [])
})

test('normalizeSummary keeps template fields when the type is locked', () => {
  const result = normalizeSummary({
    summary: '摘要',
    contentType: 'opinion',
    template: {
      arguments: [{ claim: '作者判断', basis: '证据' }],
      steps: [{ text: '先做这一步' }],
    },
  }, '标题', { contentTypeOverride: 'tutorial' })
  assert.equal(result.contentType, 'tutorial')
  assert.deepEqual(result.template.steps, [{ text: '先做这一步' }])
  assert.deepEqual(result.template.arguments, [{ claim: '作者判断', basis: '证据' }])
})

test('buildSummarizePrompt requires denser key points for long videos', () => {
  const long = buildSummarizePrompt({
    title: '长视频',
    subject: '测试',
    content: { transcript: '一段讲解。' },
    longTranscript: true,
  })
  assert.match(long, /8~15 个主题/)
  assert.match(long, /覆盖全片/)

  const short = buildSummarizePrompt({
    title: '短视频',
    subject: '测试',
    content: { transcript: '一段讲解。' },
    longTranscript: false,
  })
  assert.match(short, /3~12 个主题/)
  assert.doesNotMatch(short, /8~15 个主题/)
})

test('buildSummarizePrompt separates documentary, interview, review and opinion', () => {
  const prompt = buildSummarizePrompt({
    title: '手机壳的灰色帝国',
    subject: '社会学',
    content: { transcript: '一段跟拍记录。' },
  })
  assert.match(prompt, /单人播客不算/)
  assert.match(prompt, /影视\/作品评论归 opinion/)
  assert.match(prompt, /documentary 填 timeline（label\/time\/event）与 doubts/)
  assert.match(prompt, /这个说法是否成立/)
  assert.match(prompt, /某公司或行业为什么成功或失败/)
  assert.match(prompt, /批判某种社会现象/)
  assert.match(prompt, /事实性流传说法/)
})

test('buildSummarizePrompt marks platform documentary content', () => {
  const prompt = buildSummarizePrompt({
    title: '手机壳的灰色帝国',
    subject: '社会学',
    content: { desc: '一部纪录片。', genre: 'documentary', transcript: '一段跟拍记录。' },
  })
  assert.match(prompt, /【内容类型提示】纪录片/)
  assert.match(prompt, /必须选 documentary/)
})

test('buildSummarizePrompt passes platform category and asks for confidence', () => {
  const prompt = buildSummarizePrompt({
    title: '一个科普视频',
    subject: '测试',
    content: { category: '科学科普', transcript: '一段讲解。' },
  })
  assert.match(prompt, /【平台分区】科学科普（平台分类，只作参考，不能代替内容判断）/)
  assert.match(prompt, /按顺序判断/)
  assert.match(prompt, /contentTypeConfidence/)
  assert.match(prompt, /不确定时 confidence 低于 0.5/)
})

test('normalizeSummary reads type confidence and reason', () => {
  const result = normalizeSummary({
    summary: '摘要',
    keyPoints: [{ title: '主题', points: ['要点'] }],
    contentType: 'opinion',
    contentTypeConfidence: 0.73,
    contentTypeReason: '作者在论证一个判断',
  }, '标题')
  assert.equal(result.typeConfidence, 0.73)
  assert.equal(result.typeReason, '作者在论证一个判断')
  assert.equal(normalizeSummary({ summary: '摘要' }, '标题').typeConfidence, null)
})

test('summarize trusts the platform documentary hint', async () => {
  const ctx = {
    llm: {
      stream: () => JSON.stringify({
        summary: '一部关于手机壳产业的纪录片。',
        keyPoints: [{ title: '尾货生意', points: ['工厂清库存'] }],
        contentType: 'opinion',
        template: {
          arguments: [{ claim: '低价来自尾货', basis: '工厂倒贴运费' }],
          doubts: ['个案不能代表全部从业者。'],
        },
      }),
    },
  }
  const result = await summarize(ctx, {}, {
    title: '手机壳的灰色帝国',
    content: { genre: 'documentary', transcript: '一段跟拍记录。' },
  })
  assert.equal(result.contentType, 'documentary')
  assert.equal(result.contentTypeSource, 'platform')
  assert.deepEqual(result.template.timeline, [])
  assert.deepEqual(result.template.doubts, ['个案不能代表全部从业者。'])
  assert.deepEqual(result.template.arguments, [{ claim: '低价来自尾货', basis: '工厂倒贴运费' }])
})

test('summarize sends low-confidence types to other', async () => {
  const ctx = {
    llm: {
      stream: () => JSON.stringify({
        summary: '一段不太好归类的杂谈。',
        keyPoints: [{ title: '主题', points: ['要点'] }],
        contentType: 'opinion',
        contentTypeConfidence: 0.2,
        contentTypeReason: '既像评论又像记录',
        template: { arguments: [{ claim: '一个判断', basis: '一个依据' }] },
      }),
    },
  }
  const result = await summarize(ctx, {}, {
    title: '难归类的视频',
    content: { transcript: '一段杂谈。' },
  })
  assert.equal(result.contentType, 'other')
  assert.deepEqual(result.template.arguments, [{ claim: '一个判断', basis: '一个依据' }])
  assert.equal(result.typeConfidence, 0.2)
  assert.equal(result.typeReason, '既像评论又像记录')
  assert.equal(result.contentTypeSource, 'model')
})

test('summarize keeps a type when confidence is missing', async () => {
  const ctx = {
    llm: {
      stream: () => JSON.stringify({
        summary: '作者在解释一个机制。',
        keyPoints: [{ title: '主题', points: ['要点'] }],
        contentType: 'opinion',
        template: { arguments: [{ claim: '一个判断', basis: '一个依据' }] },
      }),
    },
  }
  const result = await summarize(ctx, {}, {
    title: '没有置信度的视频',
    content: { transcript: '一段论证。' },
  })
  assert.equal(result.typeConfidence, null)
  assert.equal(result.contentType, 'opinion')
  assert.equal(result.template.arguments.length, 1)
})

test('summarize keeps a confident opinion', async () => {
  const ctx = {
    llm: {
      stream: () => JSON.stringify({
        summary: '作者在论证一个判断。',
        keyPoints: [{ title: '主题', points: ['要点'] }],
        contentType: 'opinion',
        contentTypeConfidence: 0.8,
        contentTypeReason: '作者自己的判断是内容主体',
        template: { arguments: [{ claim: '一个判断', basis: '一个依据' }], doubts: ['反例？'] },
      }),
    },
  }
  const result = await summarize(ctx, {}, {
    title: '观点视频',
    content: { transcript: '一段论证。' },
  })
  assert.equal(result.contentType, 'opinion')
  assert.equal(result.typeConfidence, 0.8)
  assert.equal(result.template.arguments.length, 1)
})

test('summarize ignores structure evidence in model mode', async () => {
  const ctx = {
    llm: {
      stream: () => JSON.stringify({
        summary: '作者在论证一个判断。',
        keyPoints: [{ title: '主题', points: ['要点'] }],
        contentType: 'opinion',
        contentTypeConfidence: 0.8,
        structureEvidence: {
          explainsMechanism: { present: true, evidence: '解释了一个机制' },
          authorArgument: { present: true, evidence: '作者给出了判断' },
        },
        template: { arguments: [{ claim: '一个判断', basis: '一个依据' }] },
      }),
    },
  }
  const result = await summarize(ctx, {}, {
    title: '模型模式下的观点视频',
    content: { transcript: '一段论证。' },
  })
  assert.equal(result.contentType, 'opinion')
  assert.equal(result.contentTypeSource, 'model')
})

test('summarize keeps timed transcript beyond 14k up to the material cap', async () => {
  const seenPrompts = []
  const ctx = {
    llm: {
      stream: (args) => {
        seenPrompts.push(JSON.stringify(args))
        return JSON.stringify({ summary: '一句真正的摘要', keyPoints: [{ title: '主题', points: ['要点'] }] })
      },
    },
  }
  const timed = '[00:00] 开头 ' + '中'.repeat(15000) + ' [20:00] 尾部标记'
  await summarize(ctx, {}, {
    title: '长视频',
    transcript: '纯文本开头。',
    content: { transcript: '纯文本开头。', timedTranscript: timed },
  })
  assert.equal(seenPrompts.length, 1)
  assert.match(seenPrompts[0], /尾部标记/)
})

test('summarize digests the timed transcript over the cap and drops the raw text', async () => {
  const prompts = []
  const ctx = {
    llm: {
      stream: (args) => {
        const prompt = args.messages
          .map((message) => (message.content || []).map((part) => part.text || '').join(''))
          .join('\n')
        prompts.push(prompt)
        if (prompt.includes('压缩成高密度的知识要点')) return '分段摘要 [00:00] 开头'
        if (prompt.includes('合并成一份不重复')) return '合并摘要 [00:00] 尾部标记'
        return JSON.stringify({ summary: '一句真正的摘要', keyPoints: [{ title: '主题', points: ['要点'] }] })
      },
    },
  }
  const longTimed = '[00:00] 开头 ' + '内容'.repeat(15000) + ' [45:00] 尾部标记'
  await summarize(ctx, {}, {
    title: '超长视频',
    transcript: '纯文本开头。',
    content: { transcript: '纯文本开头。', timedTranscript: longTimed },
  })
  assert.ok(prompts.length > 2)
  assert.ok(prompts.slice(0, -1).some((prompt) => prompt.includes('尾部标记')))
  const finalPrompt = prompts[prompts.length - 1]
  assert.match(finalPrompt, /合并摘要/)
  assert.ok(!finalPrompt.includes('内容'.repeat(100)))
})

test('summarize 拒绝只有标题的回复并重试要求 keyPoints', async () => {
  const replies = [
    JSON.stringify({ summary: '标题' }),
    JSON.stringify({ summary: '一句真正的摘要', keyPoints: [{ title: '主题', points: ['要点'] }] }),
  ]
  let calls = 0
  const ctx = { llm: { stream: () => replies[Math.min(calls++, replies.length - 1)] } }
  const result = await summarize(ctx, {}, {
    title: '标题',
    transcript: '这是视频讲解的第一段内容。这里是第二段内容。',
    content: { transcript: '这是视频讲解的第一段内容。这里是第二段内容。' },
  })
  assert.equal(calls, 2)
  assert.equal(result.summary, '一句真正的摘要')
  assert.equal(result.keyPoints[0].title, '主题')
})

test('summarize 两轮都失败时用字幕要点兜底而不是标题', async () => {
  const reply = JSON.stringify({ summary: '标题' })
  const ctx = { llm: { stream: () => reply } }
  const result = await summarize(ctx, {}, {
    title: '标题',
    transcript: '这是视频讲解的第一段内容。这里是第二段内容，包含具体结论。',
    content: { transcript: '这是视频讲解的第一段内容。这里是第二段内容，包含具体结论。' },
  })
  assert.notEqual(result.summary, '标题')
  assert.ok(result.keyPoints.length > 0)
  assert.equal(result.keyPoints[0].title, '内容要点')
})
