// 视频笔记的内容形态：内容类型、类型模板、复习准备度。
// 纯函数、无 IO，供 analyze / render / note-check / index 共用，避免三处各写一套上限。

export const CONTENT_TYPES = Object.freeze([
  { id: 'tutorial', label: '教程' },
  { id: 'opinion', label: '观点' },
  { id: 'science', label: '科普' },
  { id: 'review', label: '评测' },
  { id: 'interview', label: '访谈' },
  { id: 'documentary', label: '纪录' },
  { id: 'course', label: '课程' },
  { id: 'other', label: '其他' }
]);

export const TEMPLATE_FIELDS = Object.freeze([
  'prerequisites',
  'steps',
  'arguments',
  'doubts',
  'mechanisms',
  'misconceptions',
  'comparisons',
  'people',
  'timeline',
  'exercises'
])

// 正文里能直接渲染成结构块、且不依赖内容类型的 key；顺序固定，最多取 3 个。
export const TEMPLATE_RENDER_ORDER = Object.freeze([
  'timeline',
  'people',
  'comparisons',
  'prerequisites',
  'steps',
  'exercises'
])

export const TEMPLATE_LIMITS = Object.freeze({
  prerequisites: 4,
  steps: 8,
  arguments: 5,
  doubts: 3,
  mechanisms: 4,
  misconceptions: 3,
  comparisons: 6,
  people: 6,
  timeline: 8,
  exercises: 4,
  quotes: 3,
  terms: 8,
  resources: 6
});

const CONTENT_TYPE_ALIASES = new Map([
  ['tutorial', 'tutorial'],
  ['guide', 'tutorial'],
  ['howto', 'tutorial'],
  ['how-to', 'tutorial'],
  ['教程', 'tutorial'],
  ['教学', 'tutorial'],
  ['入门', 'tutorial'],
  ['操作指南', 'tutorial'],
  ['opinion', 'opinion'],
  ['commentary', 'opinion'],
  ['观点', 'opinion'],
  ['评论', 'opinion'],
  ['时评', 'opinion'],
  ['杂谈', 'opinion'],
  ['science', 'science'],
  ['explainer', 'science'],
  ['科普', 'science'],
  ['知识', 'science'],
  ['review', 'review'],
  ['评测', 'review'],
  ['测评', 'review'],
  ['interview', 'interview'],
  ['访谈', 'interview'],
  ['对话', 'interview'],
  ['documentary', 'documentary'],
  ['纪录', 'documentary'],
  ['纪录片', 'documentary'],
  ['纪实', 'documentary'],
  ['course', 'course'],
  ['lecture', 'course'],
  ['课程', 'course'],
  ['课堂', 'course'],
  ['系列课', 'course']
]);

const TEMPLATE_KEYS_BY_TYPE = Object.freeze({
  tutorial: ['prerequisites', 'steps'],
  course: ['prerequisites', 'steps', 'exercises'],
  opinion: ['arguments', 'doubts'],
  science: ['mechanisms', 'misconceptions'],
  review: ['comparisons'],
  interview: ['people'],
  documentary: ['timeline', 'doubts'],
  other: []
});

const HUMAN_SUBTITLE_SOURCES = new Set(['up-subtitle', 'youtube-subtitle', 'user-subtitle', 'manual']);

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined || value === '') return [];
  return [value];
}

function cleanText(value, max) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanTime(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  return Math.round(number);
}

function stringList(value, limit, maxLength = 80) {
  const out = [];
  for (const item of asArray(value)) {
    const text = cleanText(typeof item === 'object' && item !== null ? item.text ?? item.content : item, maxLength);
    if (!text) continue;
    out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}

function stepList(value) {
  const out = [];
  for (const item of asArray(value)) {
    let text = '';
    let time = null;
    if (typeof item === 'string') {
      text = item;
    } else if (item && typeof item === 'object') {
      text = item.text ?? item.content ?? item.point ?? item.title ?? '';
      time = cleanTime(item.time ?? item.start ?? item.at);
    }
    text = cleanText(text, 120);
    if (!text) continue;
    const step = { text };
    if (time !== null) step.time = time;
    out.push(step);
    if (out.length >= TEMPLATE_LIMITS.steps) break;
  }
  return out;
}

function objectList(value, limit, fields) {
  const out = [];
  for (const item of asArray(value)) {
    if (typeof item === 'string') {
      const [first, max] = fields[0];
      const entry = {};
      entry[first] = cleanText(item, max);
      if (Object.values(entry).some(Boolean)) out.push(entry);
      if (out.length >= limit) break;
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const entry = {};
    for (const [key, max] of fields) {
      const text = cleanText(item[key], max);
      if (text) entry[key] = text;
    }
    if (Object.keys(entry).length === 0) continue;
    out.push(entry);
    if (out.length >= limit) break;
  }
  return out;
}

function timelineList(value) {
  const out = [];
  for (const item of asArray(value)) {
    if (typeof item === 'string') {
      const text = cleanText(item, 120);
      if (!text) continue;
      out.push({ label: '', event: text });
      if (out.length >= TEMPLATE_LIMITS.timeline) break;
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const event = cleanText(item.event ?? item.text ?? item.description, 160);
    if (!event) continue;
    const entry = { label: cleanText(item.label ?? item.timeLabel ?? item.date, 40), event };
    const time = cleanTime(item.time);
    if (time !== null) entry.time = time;
    out.push(entry);
    if (out.length >= TEMPLATE_LIMITS.timeline) break;
  }
  return out;
}

export function normalizeContentType(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return 'other';
  const lower = raw.toLowerCase();
  if (CONTENT_TYPES.some((item) => item.id === lower)) return lower;
  return CONTENT_TYPE_ALIASES.get(raw) || CONTENT_TYPE_ALIASES.get(lower) || 'other';
}

/** 模型对内容类型的置信度；无效或缺失返回 null，旧结果不会被误判成低置信。 */
export function normalizeTypeConfidence(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.round(Math.min(1, Math.max(0, number)) * 100) / 100;
}

/** 类型判定依据，只给状态和隐藏元数据用，不进正文。 */
export function normalizeTypeReason(value, max = 60) {
  return cleanText(value, max);
}

/** 严格匹配 8 个类型 id；不把未知值归到 other。 */
export function isContentType(value) {
  const raw = String(value ?? '').trim();
  return CONTENT_TYPES.some((item) => item.id === raw);
}

export function contentTypeLabel(value) {
  const type = normalizeContentType(value);
  return CONTENT_TYPES.find((item) => item.id === type)?.label || '其他';
}

/** 面板和正文用“纪录片”，标签仍沿用“纪录”。 */
export function contentTypeDisplayLabel(value) {
  const type = normalizeContentType(value);
  return type === 'documentary' ? '纪录片' : contentTypeLabel(type);
}

export function normalizeKeyPointPoints(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    let text = '';
    let time = null;
    if (typeof item === 'string') {
      text = item;
    } else if (item && typeof item === 'object') {
      text = item.text ?? item.content ?? item.point ?? item.title ?? '';
      time = cleanTime(item.time ?? item.start ?? item.at);
    }
    text = cleanText(text, 120);
    if (!text) continue;
    const point = { text };
    if (time !== null) point.time = time;
    out.push(point);
    if (out.length >= 5) break;
  }
  return out;
}

/** 归一所有结构字段，不按类型裁剪；用于 evidence 判定后仍能保留模型给的结构。 */
export function normalizeTemplateAll(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    prerequisites: stringList(source.prerequisites, TEMPLATE_LIMITS.prerequisites),
    steps: stepList(source.steps),
    arguments: objectList(source.arguments, TEMPLATE_LIMITS.arguments, [['claim', 80], ['basis', 120]]),
    doubts: stringList(source.doubts, TEMPLATE_LIMITS.doubts),
    mechanisms: objectList(source.mechanisms, TEMPLATE_LIMITS.mechanisms, [['point', 80], ['evidence', 120]]),
    misconceptions: stringList(source.misconceptions, TEMPLATE_LIMITS.misconceptions),
    comparisons: objectList(source.comparisons, TEMPLATE_LIMITS.comparisons, [['item', 60], ['verdict', 80], ['basis', 120]]),
    people: objectList(source.people, TEMPLATE_LIMITS.people, [['name', 40], ['view', 160]]),
    timeline: timelineList(source.timeline),
    exercises: stringList(source.exercises, TEMPLATE_LIMITS.exercises)
  };
}

export function normalizeTemplate(value, contentType) {
  const type = normalizeContentType(contentType);
  const all = normalizeTemplateAll(value);
  const template = {};
  for (const key of TEMPLATE_KEYS_BY_TYPE[type]) template[key] = all[key];
  return template;
}

export function normalizeQuotes(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value) {
    let text = '';
    let time = null;
    if (typeof item === 'string') {
      text = item;
    } else if (item && typeof item === 'object') {
      text = item.text ?? item.quote ?? item.content ?? '';
      time = cleanTime(item.time ?? item.start ?? item.at);
    }
    text = cleanText(text, 80);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const quote = { text };
    // time 0 多半是模型没拿到时间时的占位，不如不显示假时间链接。
    if (time !== null && time > 0) quote.time = time;
    out.push(quote);
    if (out.length >= TEMPLATE_LIMITS.quotes) break;
  }
  return out;
}

export function normalizeReviewCards(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value) {
    let question = '';
    let answer = '';
    if (typeof item === 'string') {
      const index = item.indexOf('::');
      if (index <= 0) continue;
      question = item.slice(0, index);
      answer = item.slice(index + 2);
    } else if (item && typeof item === 'object') {
      question = item.question ?? item.q ?? '';
      answer = item.answer ?? item.a ?? '';
    } else {
      continue;
    }
    question = cleanText(question, 80);
    answer = cleanText(answer, 60);
    if (!question || !answer) continue;
    if (!/[?？]$/.test(question)) {
      question = question.replace(/[\s，,。．.；;：:、]+$/u, '') + '？';
    }
    const key = question.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ question, answer });
    if (out.length >= 5) break;
  }
  return out;
}

export function normalizeTerms(value) {
  const out = [];
  const seen = new Set();
  for (const item of asArray(value)) {
    if (!item || typeof item !== 'object') continue;
    const name = cleanText(item.name ?? item.term, 80);
    const definition = cleanText(item.definition ?? item.brief ?? item.desc, 80);
    const nameLength = [...name].length;
    if (nameLength < 2 || nameLength > 12 || !definition || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, definition });
    if (out.length >= TEMPLATE_LIMITS.terms) break;
  }
  return out;
}

export function normalizeResources(value) {
  const out = [];
  for (const item of asArray(value)) {
    if (!item || typeof item !== 'object') continue;
    const name = cleanText(item.name ?? item.title, 40);
    if (!name) continue;
    const resource = { name };
    const note = cleanText(item.note ?? item.desc ?? item.description, 80);
    if (note) resource.note = note;
    out.push(resource);
    if (out.length >= TEMPLATE_LIMITS.resources) break;
  }
  return out;
}

export function templateSections(contentType, traits) {
  const type = normalizeContentType(contentType);
  const keys = Array.isArray(traits)
    ? TEMPLATE_RENDER_ORDER.filter((key) => traits.includes(key)).slice(0, 3)
    : TEMPLATE_KEYS_BY_TYPE[type];
  return keys.map((key) => {
    if (key === 'prerequisites') return { key, title: '前置条件', kind: 'list' };
    if (key === 'steps') return { key, title: type === 'course' ? '课程脉络' : '操作步骤', kind: 'ordered' };
    if (key === 'exercises') return { key, title: '练习', kind: 'list' };
    if (key === 'arguments') return { key, title: '论证结构', kind: 'table' };
    if (key === 'doubts') return { key, title: '可质疑之处', kind: 'list' };
    if (key === 'mechanisms') return { key, title: '机制与证据', kind: 'table' };
    if (key === 'misconceptions') return { key, title: '常见误解', kind: 'list' };
    if (key === 'comparisons') return { key, title: '对比', kind: 'table' };
    if (key === 'people') return { key, title: '人物观点', kind: 'table' };
    if (key === 'timeline') return { key, title: '事件时间线', kind: 'table' };
    return null;
  }).filter(Boolean);
}

// 诊断视图：和 quality 分数分开表达，避免把“材料完整但总结还需核对”直接判成 1 分。
export function assessNoteDiagnostics({ summary, contentQuality, proofread, dropped, timeCoverage, transcriptLength, transcriptSeconds } = {}) {
  const warnings = []
  const materialStatus = contentQuality === 'full' ? 'complete' : contentQuality === 'metadata-only' ? 'metadata-only' : 'missing'
  const summaryStatus = summary?.fallback
    ? 'fallback'
    : summary?.summary?.trim() ? 'complete' : 'missing'
  const reviewReady = Boolean(
    (summary?.reviewCards || []).some(c => c?.question?.trim() && c?.answer?.trim()) ||
    (summary?.question?.trim() && summary?.answer?.trim())
  )
  const reviewReadiness = reviewReady ? 'ready' : 'not-ready'
  if (proofread?.errors?.length) warnings.push('字幕校对未完成')
  if (dropped?.claims?.length) warnings.push('有数字未能通过原文核对')
  const coverage = Number(timeCoverage ?? transcriptSeconds)
  if (Number.isFinite(coverage) && transcriptLength && coverage >= 0 && coverage <= 1) {
    warnings.push('字幕时间覆盖 ' + Math.round(coverage * 100) + '%')
  }
  return { materialStatus, summaryStatus, reviewReadiness, warnings }
}

function withQualityDiagnostics(result, input) {
  if (!result || typeof result !== 'object') return result
  const diagnostics = assessNoteDiagnostics({ ...input, summary: input?.summary })
  Object.defineProperties(result, {
    quality: { value: result.score, enumerable: false, configurable: true },
    diagnostics: { value: diagnostics, enumerable: false, configurable: true },
    materialStatus: { value: diagnostics.materialStatus, enumerable: false, configurable: true },
    summaryStatus: { value: diagnostics.summaryStatus, enumerable: false, configurable: true },
    reviewReadiness: { value: diagnostics.reviewReadiness, enumerable: false, configurable: true },
  })
  return result
}

// 新笔记仅使用经过原文核对的输出。分数衡量可复习程度，不能证明观点真实。
export function assessNoteQuality(input = {}) {
  const { summary, contentQuality, proofread, dropped } = input
  if (contentQuality !== 'full') return withQualityDiagnostics({ score: 1, reasons: ['缺少字幕'] }, input)
  if (!summary?.summary?.trim() || summary.fallback) return withQualityDiagnostics({ score: 1, reasons: ['总结未完成'] }, input)
  const reasons = []
  const points = new Set((summary.keyPoints || []).flatMap(group =>
    (group.points || []).map(p => String(p?.text || p || '').trim()).filter(Boolean)))
  const evidence = Boolean(summary.quotes?.length || summary.numbers?.length || summary.terms?.length)
  const review = (summary.reviewCards || []).some(c => c.question?.trim() && c.answer?.trim()) ||
    Boolean(summary.question?.trim() && summary.answer?.trim())
  let score = 2
  if (points.size >= 3) score++
  else reasons.push('可用要点不足三条')
  if (evidence) score++
  else reasons.push('缺少可回查的引文、数字或术语')
  if (review) score++
  else reasons.push('缺少完整问答')
  if (proofread?.errors?.length) {
    reasons.push('字幕校对未完成')
    score--
  }
  if (dropped?.claims?.length) {
    reasons.push('有数字未能通过原文核对')
    score--
  }
  if (!points.size || dropped?.claims?.includes('summary')) score = Math.min(2, score)
  return withQualityDiagnostics({ score: Math.max(2, score), reasons }, input)
}

// 兼容旧版渲染输入，存量笔记保留已有分数。
export function scoreNoteQuality({ contentQuality, transcriptSource, transcriptLength, keyPointCount, conceptCount } = {}) {
  if (contentQuality !== 'full') return 1;
  let score = 3;
  const length = Number(transcriptLength);
  const source = String(transcriptSource ?? '');
  if (HUMAN_SUBTITLE_SOURCES.has(source) || (Number.isFinite(length) && length >= 8000)) score += 1;
  const points = Number(keyPointCount);
  const concepts = Number(conceptCount);
  if (Number.isFinite(points) && points >= 6 && Number.isFinite(concepts) && concepts >= 4) score += 1;
  if (Number.isFinite(points) && points < 3) score -= 1;
  return Math.max(1, Math.min(5, score));
}

export function normalizeQuality(value, fallback = 1) {
  const number = Number(value);
  if (Number.isInteger(number) && number >= 1 && number <= 5) return number;
  const base = Number(fallback);
  if (Number.isInteger(base) && base >= 1 && base <= 5) return base;
  return 1;
}
