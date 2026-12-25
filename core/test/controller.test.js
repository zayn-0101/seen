import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, resolveLastForeground } from '../lib/index.js'
import { resolveConfig } from '../lib/config.js'
import { writeTranscriptNote, writeVideoNote } from '../lib/obsidian.js'
import { renderTranscriptNote } from '../lib/transcript-note.js'

function fakeCtx(tools) {
  return {
    get: () => undefined,
    effect: (fn) => fn(),
    tools: { register: (def) => { tools.set(def.name, def); return () => {} } },
    llm: {
      listProviders: () => [{ id: 'fake', models: [{ id: 'fake-model' }] }],
      stream: async function* () { yield { type: 'text-delta', text: '{}' } },
    },
  }
}

test('standalone controller exposes start/stop/interval/scan', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  const tools = new Map()
  try {
    const api = apply(fakeCtx(tools), {
      vaultPath: vault,
      stateDir: state,
      autoStart: false,
      exposeController: true,
      provider: 'fake',
      model: 'fake-model',
      enableMnemon: false,
      pollIntervalMs: 5000,
    })
    await api.ready
    assert.equal(typeof api.start, 'function')
    assert.equal(typeof api.scan, 'function')
    assert.equal((await api.getStatus()).polling, false)
    assert.equal(api.start().ok, true)
    assert.equal((await api.getStatus()).polling, true)
    assert.equal(api.setPollInterval(9000).ok, true)
    assert.equal(api.getConfig().pollIntervalMs, 9000)
    assert.equal(api.stop().ok, true)
    assert.equal((await api.getStatus()).polling, false)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('YouTube Shorts 链接在识别阶段被拒绝，不进入抓取', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const api = apply(fakeCtx(new Map()), {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false,
      fetchContent: false, fetchTranscript: false,
    })
    await api.ready
    const result = await api.scan({ title: 'YouTube Shorts 测试', url: 'https://www.youtube.com/shorts/abc123XYZ_-' })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'youtube-shorts')
    assert.match(result.message, /Shorts/)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('另一个实例持有锁时进入只读状态并说明原因', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    writeFileSync(join(state, 'instance.lock'), String(process.ppid))
    const api = apply(fakeCtx(new Map()), {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false,
    })
    await api.ready
    const status = await api.getStatus()
    assert.equal(status.readOnly, true)
    assert.equal(status.readOnlyReason, 'locked-by-other')
    assert.match(status.message, /只读（另一个实例持有锁）/)
    assert.equal(api.getConfig().readOnlyReason, 'locked-by-other')
    const result = await api.scan({ title: '测试视频' })
    assert.equal(result.ok, false)
    assert.match(result.message, /只读模式/)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('setNoteType only rewrites type fields and can unlock', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-note-type-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  const ctx = fakeCtx(new Map())
  ctx.llm.stream = async function* ({ system }) {
    const reply = system.includes('分类助手')
      ? { isCourse: true, subject: '示例学科', title: '类型测试视频' }
      : { summary: '摘要', keyPoints: ['知识点一'] }
    yield { type: 'text-delta', text: JSON.stringify(reply) }
  }
  const api = apply(ctx, { vaultPath, stateDir, autoStart: false, exposeController: true,
    fetchContent: false, fetchTranscript: false, openInObsidian: false, enableMnemon: false })
  await api.ready
  const scan = await api.scan({ title: '类型测试视频', url: 'https://youtu.be/ExampleType01', transcript: '本地字幕。' })
  assert.equal(scan.ok, true, scan.message)
  const notePath = scan.notePath
  const filePath = join(vaultPath, notePath)
  const before = readFileSync(filePath, 'utf8')
  const bodyOf = (markdown) => markdown.slice(markdown.indexOf('\n---\n', 4) + 5, markdown.indexOf('\n<!-- seen-meta'))
  const beforeBody = bodyOf(before)

  const locked = await api.setNoteType({ notePath, contentType: 'science' })
  assert.equal(locked.ok, true, locked.message)
  assert.equal(locked.contentType, 'science')
  assert.equal(locked.contentTypeLocked, true)
  const afterLocked = readFileSync(filePath, 'utf8')
  assert.match(afterLocked, /类型: "科普"/)
  assert.equal(bodyOf(afterLocked), beforeBody)
  const meta = JSON.parse(afterLocked.match(/<!-- seen-meta\n([\s\S]*?)\n-->/)[1])
  assert.equal(meta.contentType, 'science')
  assert.equal(meta.contentTypeLocked, true)

  const auto = await api.setNoteType({ notePath, contentType: 'auto' })
  assert.equal(auto.ok, true, auto.message)
  assert.equal(auto.contentType, 'science')
  assert.equal(auto.contentTypeLocked, false)
  const afterAuto = readFileSync(filePath, 'utf8')
  assert.equal(bodyOf(afterAuto), beforeBody)
  const autoMeta = JSON.parse(afterAuto.match(/<!-- seen-meta\n([\s\S]*?)\n-->/)[1])
  assert.equal(autoMeta.contentTypeLocked, false)
  assert.equal(api.getHistory()[0].contentTypeLocked, false)
})

test('状态保存失败时在写笔记前中止并带警告', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const ctx = fakeCtx(new Map())
    ctx.llm.stream = async function* ({ system }) {
      const response = system.includes('分类助手')
        ? { isCourse: true, subject: '示例', title: '测试视频', keywords: [] }
        : { summary: '示例摘要', keyPoints: [{title:'示例主题',points:['已核对的示例要点']}] }
      yield { type: 'text-delta', text: JSON.stringify(response) }
    }
    const api = apply(ctx, {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false, fetchContent: false, fetchTranscript: false,
    })
    await api.ready
    mkdirSync(join(state, 'state.json'))
    const result = await api.scan({ title: '测试视频', url: 'https://www.youtube.com/watch?v=ExampleId01' })
    assert.equal(result.ok, false, result.message)
    assert.equal(result.stateSaved, false)
    assert.ok(result.warnings.some((item) => item.includes('状态保存失败')))
    assert.equal(existsSync(join(vault, '视频笔记', '笔记')), false)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('重刷历史视频保留最初的创建时间与复习进度', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const originalCreated = Date.UTC(2025, 0, 15)
    const originalReview = { due: '2026-01-01', interval: 7, ease: 2.5, reps: 3 }
    const note = await writeVideoNote({ vaultPath: vault, noteRoot: '视频笔记', subject: '示例', title: '测试视频', source: 'youtube', videoId: 'ExampleId01', content: '---\nsource: "youtube"\nvideoId: "ExampleId01"\n---\n原笔记' })
    writeFileSync(join(state, 'state.json'), JSON.stringify({ subjects: { 示例: { videos: [{
      title: '测试视频', source: 'youtube', videoId: 'ExampleId01', url: 'https://www.youtube.com/watch?v=ExampleId01',
      notePath: note.relPath, createdAt: originalCreated, review: originalReview,
    }] } } }))
    const ctx = fakeCtx(new Map())
    ctx.llm.stream = async function* ({ system }) {
      const result = system.includes('分类助手')
        ? { isCourse: true, subject: '示例', title: '测试视频', keywords: ['测试'] }
        : { summary: '一条示例摘要', keyPoints: [{title:'示例主题',points:['已核对的示例要点']}] }
      yield { type: 'text-delta', text: JSON.stringify(result) }
    }
    const api = apply(ctx, {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false, fetchContent: false, fetchTranscript: false,
    })
    await api.ready
    const result = await api.refreshHistory({ limit: 1 })
    assert.equal(result.failed, 0)
    const [video] = api.getHistory()
    assert.equal(video.createdAt, originalCreated)
    assert.deepEqual(video.review, originalReview)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('字幕存档属于另一篇同名笔记时拒绝重整理', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const notePath = '视频笔记/笔记/学科甲/同名.md'
    await writeTranscriptNote({ vaultPath: vault, noteRoot: '视频笔记', noteName: '同名', content: renderTranscriptNote({
      title: '同名', transcript: '另一篇视频的字幕', notePath: '视频笔记/笔记/学科乙/同名.md',
    }) })
    writeFileSync(join(state, 'state.json'), JSON.stringify({ subjects: { 学科甲: { videos: [{
      title: '同名', source: 'youtube', videoId: 'ExampleId01', url: 'https://www.youtube.com/watch?v=ExampleId01', notePath,
    }] } } }))
    const api = apply(fakeCtx(new Map()), {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false, fetchContent: false, fetchTranscript: false,
    })
    await api.ready
    const result = await api.resummarizeNote({ notePath })
    assert.equal(result.ok, false)
    assert.match(result.message, /字幕存档属于另一篇笔记/)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('旧字幕缺少所属路径且存在同名笔记时拒绝猜测归属', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const notePath = '视频笔记/笔记/学科甲/同名.md'
    await writeTranscriptNote({ vaultPath: vault, noteRoot: '视频笔记', noteName: '同名', content: '---\ntype: "transcript"\n---\n\n## 纯文本\n\n未知归属的旧字幕' })
    writeFileSync(join(state, 'state.json'), JSON.stringify({ subjects: {
      学科甲: { videos: [{ title: '同名', notePath }] },
      学科乙: { videos: [{ title: '同名', notePath: '视频笔记/笔记/学科乙/同名.md' }] },
    } }))
    const api = apply(fakeCtx(new Map()), {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false, fetchContent: false, fetchTranscript: false,
    })
    await api.ready
    const result = await api.resummarizeNote({ notePath })
    assert.equal(result.ok, false)
    assert.match(result.message, /没有所属笔记信息/)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('重整理优先使用状态中记录的同名字幕副本', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const note = await writeVideoNote({ vaultPath: vault, noteRoot: '视频笔记', subject: '学科乙', title: '同名视频', source: 'youtube', videoId: 'ExampleId01', content: '---\nsource: "youtube"\nvideoId: "ExampleId01"\n---\n原笔记' })
    const archive = (notePath, transcript) => renderTranscriptNote({ title: '同名视频', notePath, transcript })
    const common = { vaultPath: vault, noteRoot: '视频笔记', noteName: '同名视频' }
    await writeTranscriptNote({ ...common, content: archive('视频笔记/笔记/学科甲/同名视频.md', '甲的字幕') })
    const second = await writeTranscriptNote({ ...common, content: archive(note.relPath, '乙的字幕') })
    writeFileSync(join(state, 'state.json'), JSON.stringify({ subjects: { 学科乙: { videos: [{
      title: '同名视频', source: 'youtube', videoId: 'ExampleId01', url: 'https://www.youtube.com/watch?v=ExampleId01',
      notePath: note.relPath, transcriptPath: second.relPath, createdAt: Date.now(),
    }] } } }))
    const ctx = fakeCtx(new Map())
    ctx.llm.stream = async function* ({ system }) {
      const response = system.includes('分类助手')
        ? { isCourse: true, subject: '学科乙', title: '同名视频', keywords: [] }
        : { summary: '示例摘要', keyPoints: [{title:'示例主题',points:['已核对的示例要点']}] }
      yield { type: 'text-delta', text: JSON.stringify(response) }
    }
    const api = apply(ctx, {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false, fetchContent: false, fetchTranscript: false,
    })
    await api.ready
    const result = await api.resummarizeNote({ notePath: note.relPath })
    assert.equal(result.ok, true, result.message)
    assert.equal(api.getHistory()[0].transcriptPath, second.relPath)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('重整理时从原笔记补齐状态缺失的来源元数据', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const note = await writeVideoNote({
      vaultPath: vault, noteRoot: '视频笔记', subject: '学科甲', title: '旧视频', source: 'youtube', videoId: 'ExampleId01',
      content: `---
title: "旧视频"
subject: "学科甲"
source: "youtube"
url: "https://www.youtube.com/watch?v=ExampleId01"
videoId: "ExampleId01"
type: "video"
---

## 视频信息

## 核心知识点

## 来源统计
`,
    })
    await writeTranscriptNote({
      vaultPath: vault, noteRoot: '视频笔记', noteName: '旧视频',
      content: renderTranscriptNote({ title: '旧视频', notePath: note.relPath, transcript: '这是旧视频的字幕存档，用来验证重整理时能够从原笔记补齐来源元数据。' }),
    })
    writeFileSync(join(state, 'state.json'), JSON.stringify({ subjects: { 学科甲: { videos: [{
      title: '旧视频', notePath: note.relPath,
    }] } } }))
    const ctx = fakeCtx(new Map())
    ctx.llm.stream = async function* ({ system }) {
      const response = system.includes('分类助手')
        ? { isCourse: true, subject: '学科甲', title: '旧视频', keywords: [] }
        : { summary: '示例摘要', keyPoints: [{title:'示例主题',points:['已核对的示例要点']}] }
      yield { type: 'text-delta', text: JSON.stringify(response) }
    }
    const api = apply(ctx, {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false, fetchContent: false, fetchTranscript: false,
    })
    await api.ready
    const result = await api.resummarizeNote({ notePath: note.relPath })
    assert.equal(result.ok, true, result.message)
    assert.equal(api.getHistory()[0].source, 'youtube')
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('重整理保留原始字幕来源，不因 archive 掉分', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const note = await writeVideoNote({
      vaultPath: vault, noteRoot: '视频笔记', subject: '学科甲', title: '人工字幕视频', source: 'bilibili', bvid: 'BV1Archive01',
      content: `---
title: "人工字幕视频"
subject: "学科甲"
source: "bilibili"
bvid: "BV1Archive01"
url: "https://www.bilibili.com/video/BV1Archive01"
contentSource: "up-subtitle"
type: "video"
---

## 视频信息

## 核心知识点

## 来源统计
`,
    })
    await writeTranscriptNote({
      vaultPath: vault, noteRoot: '视频笔记', noteName: '人工字幕视频',
      content: renderTranscriptNote({ title: '人工字幕视频', notePath: note.relPath, transcript: '这是 UP 主提供的字幕存档，涉及概念0、概念1、概念2、概念3，用于验证重整理不会因为来源变成 archive 而丢掉人工字幕的评分。' }),
    })
    writeFileSync(join(state, 'state.json'), JSON.stringify({ subjects: { 学科甲: { videos: [{
      title: '人工字幕视频', source: 'bilibili', bvid: 'BV1Archive01', url: 'https://www.bilibili.com/video/BV1Archive01', notePath: note.relPath,
    }] } } }))
    const ctx = fakeCtx(new Map())
    ctx.llm.stream = async function* ({ system }) {
      const response = system.includes('分类助手')
        ? { isCourse: true, subject: '学科甲', title: '人工字幕视频', keywords: [] }
        : {
            summary: '示例摘要',
            keyPoints: Array.from({ length: 6 }, (_, index) => ({ title: '主题' + '甲乙丙丁戊己'[index], points: ['要点'] })),
            concepts: Array.from({ length: 4 }, (_, index) => ({ name: '概念' + index, brief: '说明' })),
          }
      yield { type: 'text-delta', text: JSON.stringify(response) }
    }
    const api = apply(ctx, {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false, fetchContent: false, fetchTranscript: false,
    })
    await api.ready
    const result = await api.resummarizeNote({ notePath: note.relPath })
    assert.equal(result.ok, true, result.message)
    const saved = readFileSync(join(vault, note.relPath), 'utf8')
    assert.ok(saved.includes('"contentSource": "archive"'))
    assert.ok(saved.includes('"transcriptOrigin": "up-subtitle"'))
    // 重复的六条同名要点没有提供问答和原文依据，人工字幕本身不再加分。
    assert.ok(saved.includes('"quality": 2'))
    assert.ok(saved.includes('可用要点不足三条'))
    assert.ok(saved.includes('字幕: "本地字幕存档（原文：UP 主字幕）"'))
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('重整理 B 站多 P 旧笔记时按原 URL 的 p 参数匹配，不生成重复副本', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const note = await writeVideoNote({
      vaultPath: vault, noteRoot: '视频笔记', subject: '学科甲', title: '多P视频 - P2 第二集', bvid: 'BV1aaaaaaaaa', page: 2,
      content: `---
title: "多P视频 - P2 第二集"
subject: "学科甲"
source: "bilibili"
bvid: "BV1aaaaaaaaa"
url: "https://www.bilibili.com/video/BV1aaaaaaaaa?p=2"
type: "video"
---

## 视频信息

## 核心知识点

## 来源统计
`,
    })
    await writeTranscriptNote({
      vaultPath: vault, noteRoot: '视频笔记', noteName: '多P视频 - P2 第二集',
      content: renderTranscriptNote({ title: '多P视频 - P2 第二集', notePath: note.relPath, transcript: '这是多 P 视频第二集的字幕存档，用来验证重整理不会生成重复副本。' }),
    })
    writeFileSync(join(state, 'state.json'), JSON.stringify({ subjects: { 学科甲: { videos: [{
      title: '多P视频 - P2 第二集', notePath: note.relPath,
    }] } } }))
    const ctx = fakeCtx(new Map())
    ctx.llm.stream = async function* ({ system }) {
      const response = system.includes('分类助手')
        ? { isCourse: true, subject: '学科甲', title: '多P视频 - P2 第二集', keywords: [] }
        : { summary: '示例摘要', keyPoints: [{title:'示例主题',points:['已核对的示例要点']}] }
      yield { type: 'text-delta', text: JSON.stringify(response) }
    }
    const api = apply(ctx, {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false, fetchContent: false, fetchTranscript: false,
    })
    await api.ready
    const result = await api.resummarizeNote({ notePath: note.relPath })
    assert.equal(result.ok, true, result.message)
    const history = api.getHistory()
    assert.equal(history.length, 1)
    assert.equal(history[0].notePath, note.relPath)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('启动时按视频身份恢复已写笔记的待处理记录', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const note = await writeVideoNote({ vaultPath: vault, noteRoot: '视频笔记', subject: '示例', title: '崩溃恢复', bvid: 'BV1ddddddddd', content: '---\nbvid: "BV1ddddddddd"\n---\n正文' })
    writeFileSync(join(state, 'state.json'), JSON.stringify({
      subjects: {},
      pendingVideos: {
        'bilibili:BV1ddddddddd:p1': {
          key: 'bilibili:BV1ddddddddd:p1',
          activeKey: 'bilibili:BV1ddddddddd:p1',
          title: '崩溃恢复', subject: '示例', source: 'bilibili', bvid: 'BV1ddddddddd', page: 1,
          url: 'https://www.bilibili.com/video/BV1ddddddddd', author: '', notePath: '', transcriptPath: '', createdAt: 1,
        },
      },
    }))
    const api = apply(fakeCtx(new Map()), {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false,
    })
    await api.ready
    const history = api.getHistory()
    assert.equal(history.length, 1)
    assert.equal(history[0].notePath, note.relPath)
    const saved = JSON.parse(readFileSync(join(state, 'state.json'), 'utf8'))
    assert.deepEqual(saved.pendingVideos, {})
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('启动恢复时从笔记回填摘要、标签、概念与复习进度', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const review = { due: '2026-12-02', interval: 3, ease: 2.5, reps: 1 }
    const note = await writeVideoNote({
      vaultPath: vault, noteRoot: '视频笔记', subject: '示例', title: '字段恢复', bvid: 'BV1fields0001',
      content: '---\ntitle: "字段恢复"\nbvid: "BV1fields0001"\nsource: "bilibili"\ntags: ["示例","类型/教程","概念/恢复概念"]\nquality: 4\ncontentType: "tutorial"\ncontentQuality: "full"\nreview: ' + JSON.stringify(review) + '\n---\n\n# 字段恢复\n\n> [!abstract] 一句话总结\n> 恢复后的摘要\n\n> [!question] 这期想回答\n> 视频到底讲了什么？\n\n> [!success] 给出的答案\n> 讲清楚了恢复逻辑。\n\n## 视频信息\n',
    })
    writeFileSync(join(state, 'state.json'), JSON.stringify({
      subjects: {},
      pendingVideos: {
        'bilibili:BV1fields0001:p1': {
          key: 'bilibili:BV1fields0001:p1', activeKey: 'bilibili:BV1fields0001:p1',
          title: '字段恢复', subject: '示例', source: 'bilibili', bvid: 'BV1fields0001', page: 1,
          url: 'https://www.bilibili.com/video/BV1fields0001', author: '', notePath: '', transcriptPath: '', createdAt: 1,
        },
      },
    }))
    const api = apply(fakeCtx(new Map()), {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false,
    })
    await api.ready
    const history = api.getHistory()
    assert.equal(history.length, 1)
    assert.equal(history[0].notePath, note.relPath)
    assert.equal(history[0].summary, '恢复后的摘要')
    assert.equal(history[0].question, '视频到底讲了什么？')
    assert.equal(history[0].answer, '讲清楚了恢复逻辑。')
    assert.deepEqual(history[0].concepts, ['恢复概念'])
    assert.equal(history[0].quality, 4)
    assert.deepEqual(history[0].review, review)
    const index = readFileSync(join(vault, '视频笔记', '视频索引.md'), 'utf8')
    assert.match(index, /字段恢复/)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('flat 布局也能按身份恢复待处理记录', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const note = await writeVideoNote({
      vaultPath: vault, noteRoot: '视频笔记', subject: '示例', title: '扁平恢复',
      layout: 'flat', bvid: 'BV1flat000001', content: '---\nbvid: "BV1flat000001"\n---\n正文',
    })
    writeFileSync(join(state, 'state.json'), JSON.stringify({
      subjects: {},
      pendingVideos: {
        'bilibili:BV1flat000001:p1': {
          key: 'bilibili:BV1flat000001:p1', activeKey: 'bilibili:BV1flat000001:p1',
          title: '扁平恢复', subject: '示例', source: 'bilibili', bvid: 'BV1flat000001', page: 1,
          url: 'https://www.bilibili.com/video/BV1flat000001', author: '', notePath: '', transcriptPath: '', createdAt: 1,
        },
      },
    }))
    const api = apply(fakeCtx(new Map()), {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      noteLayout: 'flat', provider: 'fake', model: 'fake-model', enableMnemon: false,
    })
    await api.ready
    const history = api.getHistory()
    assert.equal(history.length, 1)
    assert.equal(history[0].notePath, note.relPath)
    assert.equal(JSON.parse(readFileSync(join(state, 'state.json'), 'utf8')).pendingVideos['bilibili:BV1flat000001:p1'], undefined)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('noteRoot 带 ./ 前缀时也能恢复待处理记录', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const note = await writeVideoNote({ vaultPath: vault, noteRoot: '视频笔记', subject: '示例', title: '根路径恢复', bvid: 'BV1root000001', content: '---\nbvid: "BV1root000001"\n---\n正文' })
    writeFileSync(join(state, 'state.json'), JSON.stringify({
      subjects: {},
      pendingVideos: {
        'bilibili:BV1root000001:p1': {
          key: 'bilibili:BV1root000001:p1', activeKey: 'bilibili:BV1root000001:p1',
          title: '根路径恢复', subject: '示例', source: 'bilibili', bvid: 'BV1root000001', page: 1,
          url: 'https://www.bilibili.com/video/BV1root000001', author: '', notePath: '', transcriptPath: '', createdAt: 1,
        },
      },
    }))
    const api = apply(fakeCtx(new Map()), {
      vaultPath: vault, noteRoot: './视频笔记', stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false,
    })
    await api.ready
    assert.equal(api.getHistory().length, 1)
    assert.equal(api.getHistory()[0].notePath, note.relPath)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('切换布局后仍能恢复另一种布局写入的笔记', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const note = await writeVideoNote({ vaultPath: vault, noteRoot: '视频笔记', subject: '示例', title: '布局切换恢复', bvid: 'BV1layout0001', content: '---\nbvid: "BV1layout0001"\n---\n正文' })
    writeFileSync(join(state, 'state.json'), JSON.stringify({
      subjects: {},
      pendingVideos: {
        'bilibili:BV1layout0001:p1': {
          key: 'bilibili:BV1layout0001:p1', activeKey: 'bilibili:BV1layout0001:p1',
          title: '布局切换恢复', subject: '示例', source: 'bilibili', bvid: 'BV1layout0001', page: 1,
          url: 'https://www.bilibili.com/video/BV1layout0001', author: '', notePath: '', transcriptPath: '', createdAt: 1,
        },
      },
    }))
    const api = apply(fakeCtx(new Map()), {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true, noteLayout: 'flat',
      provider: 'fake', model: 'fake-model', enableMnemon: false,
    })
    await api.ready
    assert.equal(api.getHistory().length, 1)
    assert.equal(api.getHistory()[0].notePath, note.relPath)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('待处理记录指向别的笔记时按 bvid 找回正确笔记', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const target = await writeVideoNote({ vaultPath: vault, noteRoot: '视频笔记', subject: '示例', title: '目标视频', bvid: 'BV1right00001', content: '---\nbvid: "BV1right00001"\n---\n目标' })
    const other = await writeVideoNote({ vaultPath: vault, noteRoot: '视频笔记', subject: '示例', title: '别的视频', bvid: 'BV1other00001', content: '---\nbvid: "BV1other00001"\n---\n别的' })
    writeFileSync(join(state, 'state.json'), JSON.stringify({
      subjects: {},
      pendingVideos: {
        'bilibili:BV1right00001:p1': {
          key: 'bilibili:BV1right00001:p1', activeKey: 'bilibili:BV1right00001:p1',
          title: '目标视频', subject: '示例', source: 'bilibili', bvid: 'BV1right00001', page: 1,
          url: 'https://www.bilibili.com/video/BV1right00001', author: '', notePath: other.relPath, transcriptPath: '', createdAt: 1,
        },
      },
    }))
    const api = apply(fakeCtx(new Map()), {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false,
    })
    await api.ready
    const history = api.getHistory()
    assert.equal(history.length, 1)
    assert.equal(history[0].notePath, target.relPath)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('启动时恢复已写入笔记的复习进度', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const review = { due: '2026-12-01', interval: 3, ease: 2.5, reps: 1 }
    const note = await writeVideoNote({ vaultPath: vault, noteRoot: '视频笔记', subject: '示例', title: '复习恢复', bvid: 'BV1eeeeeeeee', content: '---\nbvid: "BV1eeeeeeeee"\nreview: ' + JSON.stringify(review) + '\n---\n正文' })
    writeFileSync(join(state, 'state.json'), JSON.stringify({
      subjects: { 示例: { videos: [{ title: '复习恢复', notePath: note.relPath, tags: [] }] } },
      pendingReviews: { [note.relPath]: { review, at: 1 } },
    }))
    const api = apply(fakeCtx(new Map()), {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false,
    })
    await api.ready
    assert.deepEqual(api.getHistory()[0].review, review)
    const saved = JSON.parse(readFileSync(join(state, 'state.json'), 'utf8'))
    assert.deepEqual(saved.pendingReviews, {})
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('标签合并中途失败时，已写入的笔记与状态仍保持一致', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const note = await writeVideoNote({ vaultPath: vault, noteRoot: '视频笔记', subject: '示例', title: '存在的笔记', bvid: 'BV1aaaaaaaaa', content: '---\nbvid: "BV1aaaaaaaaa"\ntags: ["示例","旧主题"]\n---\n正文' })
    writeFileSync(join(state, 'state.json'), JSON.stringify({ subjects: { 示例: { videos: [
      { title: '存在的笔记', notePath: note.relPath, tags: ['示例', '旧主题'], createdAt: 2 },
      { title: '缺失的笔记', notePath: '视频笔记/笔记/示例/不存在.md', tags: ['示例', '旧主题'], createdAt: 1 },
    ] } } }))
    const api = apply(fakeCtx(new Map()), {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false,
    })
    await api.ready
    const result = await api.renameTag({ from: '旧主题', to: '新主题' })
    assert.equal(result.ok, false)
    assert.equal(result.partial, true)
    assert.equal(result.changed, 1)
    assert.equal(result.remaining, 1)
    assert.equal(result.retryable, true)
    const saved = JSON.parse(readFileSync(join(state, 'state.json'), 'utf8'))
    assert.deepEqual(saved.subjects.示例.videos[0].tags, ['示例', '新主题'])
    assert.deepEqual(saved.subjects.示例.videos[1].tags, ['示例', '旧主题'])
    assert.match(readFileSync(note.absPath, 'utf8'), /新主题/)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})


test('复习进度首次落盘失败时不修改笔记', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const note = await writeVideoNote({ vaultPath: vault, noteRoot: '视频笔记', subject: '示例', title: '复习失败', bvid: 'BV1fffffffff', content: '---\nbvid: "BV1fffffffff"\n---\n正文' })
    writeFileSync(join(state, 'state.json'), JSON.stringify({ subjects: { 示例: { videos: [{ title: '复习失败', notePath: note.relPath }] } } }))
    const api = apply(fakeCtx(new Map()), {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false,
    })
    await api.ready
    rmSync(join(state, 'state.json'))
    mkdirSync(join(state, 'state.json'))
    const result = await api.recordReview({ notePath: note.relPath, rating: 'easy' })
    assert.equal(result.ok, false)
    assert.equal(result.partial, undefined)
    assert.equal(result.stateSaved, false)
    assert.equal(result.retryable, true)
    assert.match(result.message, /状态保存失败/)
    assert.doesNotMatch(readFileSync(note.absPath, 'utf8'), /^review:/m)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('复习进度末次保存失败后重试不会跳级', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const note = await writeVideoNote({ vaultPath: vault, noteRoot: '视频笔记', subject: '示例', title: '复习重试', bvid: 'BV1ggggggggg', content: '---\nbvid: "BV1ggggggggg"\n---\n正文' })
    writeFileSync(join(state, 'state.json'), JSON.stringify({ subjects: { 示例: { videos: [{ title: '复习重试', notePath: note.relPath }] } } }))
    const api = apply(fakeCtx(new Map()), {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false,
    })
    await api.ready
    const before = readFileSync(join(state, 'state.json'), 'utf8')
    const firstRun = api.recordReview({ notePath: note.relPath, rating: 'easy' })
    // 首次 pending 已同步落盘，随后把 state.json 换成目录，让末次保存失败。
    rmSync(join(state, 'state.json'))
    mkdirSync(join(state, 'state.json'))
    const first = await firstRun
    assert.equal(first.ok, false)
    assert.equal(first.partial, true)
    assert.match(readFileSync(note.absPath, 'utf8'), /^review:/m)
    rmSync(join(state, 'state.json'), { recursive: true, force: true })
    writeFileSync(join(state, 'state.json'), before)
    const second = await api.recordReview({ notePath: note.relPath, rating: 'easy' })
    assert.equal(second.ok, true, second.message)
    assert.equal(second.review.interval, 1)
    assert.equal(JSON.parse(readFileSync(note.absPath, 'utf8').match(/^review: (.*)$/m)[1]).interval, 1)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('笔记写入抛错时保留复习待处理记录', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const note = await writeVideoNote({ vaultPath: vault, noteRoot: '视频笔记', subject: '示例', title: '复习写入异常', bvid: 'BV1throw0001', content: '---\nbvid: "BV1throw0001"\n---\n正文' })
    writeFileSync(join(state, 'state.json'), JSON.stringify({ subjects: { 示例: { videos: [{ title: '复习写入异常', notePath: note.relPath }] } } }))
    const api = apply(fakeCtx(new Map()), {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false,
    })
    await api.ready
    // 把笔记换成目录，让 updateNoteReview 在读取时抛错，模拟超时/权限失败。
    rmSync(note.absPath)
    mkdirSync(note.absPath)
    const result = await api.recordReview({ notePath: note.relPath, rating: 'easy' })
    assert.equal(result.ok, false)
    assert.equal(result.pendingSaved, true)
    const saved = JSON.parse(readFileSync(join(state, 'state.json'), 'utf8'))
    assert.ok(saved.pendingReviews[note.relPath])
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('重整理时状态指向别的笔记同名存档，改用属于本篇的副本', async () => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-controller-'))
  const state = mkdtempSync(join(tmpdir(), 'seen-controller-state-'))
  try {
    const note = await writeVideoNote({ vaultPath: vault, noteRoot: '视频笔记', subject: '学科乙', title: '同名视频', source: 'youtube', videoId: 'ExampleId01', content: '---\nsource: "youtube"\nvideoId: "ExampleId01"\n---\n原笔记' })
    const archive = (notePath, transcript) => renderTranscriptNote({ title: '同名视频', notePath, transcript })
    const common = { vaultPath: vault, noteRoot: '视频笔记', noteName: '同名视频' }
    const first = await writeTranscriptNote({ ...common, content: archive('视频笔记/笔记/学科甲/同名视频.md', '甲的字幕') })
    const second = await writeTranscriptNote({ ...common, content: archive(note.relPath, '乙的字幕') })
    assert.notEqual(second.relPath, first.relPath)
    writeFileSync(join(state, 'state.json'), JSON.stringify({ subjects: { 学科乙: { videos: [{
      title: '同名视频', source: 'youtube', videoId: 'ExampleId01', url: 'https://www.youtube.com/watch?v=ExampleId01',
      notePath: note.relPath, transcriptPath: first.relPath, createdAt: Date.now(),
    }] } } }))
    const ctx = fakeCtx(new Map())
    ctx.llm.stream = async function* ({ system }) {
      const response = system.includes('分类助手')
        ? { isCourse: true, subject: '学科乙', title: '同名视频', keywords: [] }
        : { summary: '示例摘要', keyPoints: [{title:'示例主题',points:['已核对的示例要点']}] }
      yield { type: 'text-delta', text: JSON.stringify(response) }
    }
    const api = apply(ctx, {
      vaultPath: vault, stateDir: state, autoStart: false, exposeController: true,
      provider: 'fake', model: 'fake-model', enableMnemon: false, fetchContent: false, fetchTranscript: false,
    })
    await api.ready
    const result = await api.resummarizeNote({ notePath: note.relPath })
    assert.equal(result.ok, true, result.message)
    assert.equal(api.getHistory()[0].transcriptPath, second.relPath)
  } finally {
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
  }
})

test('只粘贴链接时，手动排队事件仍能区分抖音精选与 YouTube', async () => {
  const root = mkdtempSync(join(tmpdir(), 'seen-queue-source-'))
  const ctx = fakeCtx(new Map())
  ctx.llm.stream = async function* () {
    yield { type: 'text-delta', text: '{"isCourse":false,"confidence":1}' }
  }
  const api = apply(ctx, {
    vaultPath: join(root, 'vault'), stateDir: join(root, 'state'), exposeController: true,
    autoStart: false, fetchContent: false, fetchTranscript: false,
  })
  await api.ready
  const events = []
  api.onEvent(({ type, data }) => { if (type === 'stable') events.push(data) })
  await Promise.all([
    api.scan({ url: 'https://youtu.be/ExampleId01' }),
    api.scan({ url: 'https://www.douyin.com/jingxuan?modal_id=7345678901234567890' }),
    api.scan({ url: 'https://youtu.be/ExampleId02' }),
  ])
  assert.deepEqual(events.map(e => [e.source, e.automatic, e.queueSize]), [
    ['douyin', false, 2], ['youtube', false, 3],
  ])
})

test('繁忙时接受失败重试，排队期间保留记录，停止轮询后仍会实际执行', { timeout: 4000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-queued-retry-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const vault = join(root, 'vault')
  const stateDir = join(root, 'state')
  mkdirSync(vault)
  mkdirSync(stateDir)
  const key = 'youtube:ExampleId02'
  writeFileSync(join(stateDir, 'state.json'), JSON.stringify({ failures: {
    [key]: { count: 3, at: Date.now(), meta: { source: 'youtube', videoId: 'ExampleId02', title: '示例二' } },
  } }))
  let begin, resume
  const entered = new Promise(resolve => { begin = resolve })
  const firstCanFinish = new Promise(resolve => { resume = resolve })
  t.after(resume)
  let calls = 0
  const tools = new Map()
  const ctx = fakeCtx(tools)
  ctx.llm.stream = async function* () {
    if (++calls === 1) { begin(); await firstCanFinish }
    yield { type: 'text-delta', text: '{"isCourse":false,"confidence":1}' }
  }
  const api = apply(ctx, { vaultPath: vault, stateDir, exposeController: true, autoStart: false,
    fetchContent: false, fetchTranscript: false, openInObsidian: false, enableMnemon: false })
  await api.ready
  api.start()
  const scan = tools.get('course_map_scan').execute({ title: '示例一', url: 'https://youtu.be/ExampleId01' })
  await entered
  const retry = api.retryFailure(key)
  assert.equal(api.getFailures()[0]?.count, 3)
  api.stop()
  resume()
  assert.equal((await scan).ok, true)
  const result = await retry
  assert.equal(result.ok, true)
  assert.match(result.message, /非知识内容/)
  assert.equal(calls, 2)
  assert.deepEqual(api.getFailures(), [])
  assert.deepEqual(JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8')).failures, {})
})

test('强制重生成沿用原学科和路径，保留手写补充、复习和字幕存档', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-regenerate-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const vaultPath = join(root, 'vault')
  let classification = { subject: '物理学', title: '偏振的原始标题' }
  const ctx = fakeCtx(new Map())
  ctx.llm.stream = async function* ({ system }) {
    const reply = system.includes('分类助手')
      ? { isCourse: true, ...classification }
      : { summary: '摘要 · ' + classification.title, keyPoints: ['知识点'] }
    yield { type: 'text-delta', text: JSON.stringify(reply) }
  }
  const api = apply(ctx, { vaultPath, stateDir: join(root, 'state'), autoStart: false, exposeController: true,
    fetchContent: false, fetchTranscript: false, openInObsidian: false, enableMnemon: false })
  const input = { title: '偏振的原始标题', url: 'https://youtu.be/ExampleId08' }
  await api.ready
  const first = await api.scan({ ...input, transcript: '本地原声字幕存档。' })
  assert.equal(first.ok, true, first.message)
  const note = join(vaultPath, first.notePath)
  writeFileSync(note, readFileSync(note, 'utf8').replace('<!-- MANUAL:END -->', '自写实验记录\n<!-- MANUAL:END -->'))
  assert.equal((await api.recordReview({ notePath: first.notePath, rating: 'easy' })).ok, true)
  const before = api.getHistory()[0]
  assert.ok(before.transcriptPath)

  const classifications = []
  api.onEvent(event => {
    if (event.type === 'classified') classifications.push(event.data.subject)
  })
  classification = { subject: '实验方法', title: '新标题：偏振实验' }
  const result = await api.scan({ ...input, force: true })
  assert.equal(result.ok, true, result.message)
  assert.equal(result.subject, '物理学')
  assert.deepEqual(classifications, ['物理学'])
  assert.equal(result.notePath, first.notePath)
  const [after, duplicate] = api.getHistory()
  assert.equal(duplicate, undefined)
  assert.equal(after.createdAt, before.createdAt)
  assert.deepEqual(after.review, before.review)
  assert.equal(after.transcriptPath, before.transcriptPath)
  assert.match(readFileSync(note, 'utf8'), /自写实验记录/)
  assert.match(readFileSync(note, 'utf8'), /新标题：偏振实验/)
})

test('批量视频与历史重刷每批各重建一次索引，只更新受影响的学科手册', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-batched-pages-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const stateDir = join(root, 'state')
  const vaultPath = join(root, 'vault')
  mkdirSync(stateDir)
  writeFileSync(join(stateDir, 'state.json'), JSON.stringify({ subjects: { 其他学科: { videos: [] } } }))
  const ctx = fakeCtx(new Map())
  let title = ''
  ctx.llm.stream = async function* ({ system }) {
    const response = system.includes('分类助手')
      ? { isCourse: true, subject: '课程示例', title: '视频 ' + ++title }
      : { summary: '学习摘要',keyPoints:['示例主题'] }
    yield { type: 'text-delta', text: JSON.stringify(response) }
  }
  const api = apply(ctx, { vaultPath, stateDir, autoStart: false, exposeController: true, fetchContent: false,
    fetchTranscript: false, openInObsidian: false, enableMnemon: false })
  await api.ready
  const result = await api.scanBatch([
    { title: '示例课程一', url: 'https://youtu.be/ExampleId01' },
    { title: '示例课程二', url: 'https://youtu.be/ExampleId02' },
  ])
  assert.equal(result.succeeded, 2)
  const log = () => readFileSync(join(stateDir, 'poll.log'), 'utf8').match(/rebuild\.pages .* manuals=\d+/g)
  assert.deepEqual(log(), ['rebuild.pages videos=2 concepts=0 topics=0 manuals=1'])
  assert.match(readFileSync(join(vaultPath, '视频笔记', '视频索引.md'), 'utf8'), /视频 1[\s\S]*视频 2|视频 2[\s\S]*视频 1/)
  const refreshed = await api.refreshHistory()
  assert.equal(refreshed.failed, 0, JSON.stringify(refreshed.warnings))
  assert.equal(refreshed.done, 2)
  assert.equal(log().length, 2)
  assert.equal(api.getHistory().length, 2)
})

function w15Json(body) {
  return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => JSON.stringify(body) }
}

function w15Text(body, contentType = 'text/xml') {
  return { ok: true, status: 200, headers: { get: () => contentType }, text: async () => body }
}

function w15BiliMock(t) {
  const originalFetch = globalThis.fetch
  let viewCalls = 0
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async (url) => {
    const text = String(url)
    if (text.includes('b23.tv/ShortAbc123')) {
      return { ok: true, status: 200, url: 'https://www.bilibili.com/video/BV1Test00001', headers: { get: () => 'text/html' }, text: async () => '' }
    }
    if (text.includes('/x/frontend/finger/spi')) return w15Json({ code: 0, data: { b_3: 'test-buvid3' } })
    if (text.includes('/x/web-interface/view')) {
      viewCalls += 1
      return w15Json({ code: 0, data: {
        bvid: 'BV1Test00001', aid: 456, cid: 789, title: '-bilibili', desc: '', duration: 600,
        pubdate: 1760000000, owner: { name: '测试 UP' }, tname: '科学科普', tid: 201,
        stat: { view: 1000, danmaku: 10, reply: 5 },
        pages: [{ cid: 789, page: 1, part: '', duration: 600 }], subtitle: [],
      } })
    }
    if (text.includes('/x/tag/archive/tags')) return w15Json({ code: 0, data: [] })
    if (text.includes('/x/player/')) return w15Json({ code: 0, data: { subtitle: { subtitles: [] }, view_points: [] } })
    if (text.includes('comment.bilibili.com')) return w15Text('<i></i>')
    if (text.includes('/x/v2/reply')) return w15Json({ code: 0, data: { replies: [], page: { count: 0 } } })
    throw new Error('unexpected fetch: ' + text)
  }
  return { viewCalls: () => viewCalls }
}

test('W1.5：ytdlpBin 和旧别名归一化，ytdlpBin 优先', () => {
  const base = { vaultPath: join(tmpdir(), 'seen-w15-config-vault'), stateDir: join(tmpdir(), 'seen-w15-config-state') }
  const canonical = resolveConfig({ ...base, ytdlpBin: '/custom/yt-dlp' })
  assert.equal(canonical.ytdlpBin, '/custom/yt-dlp')
  assert.equal(canonical.ytDlpBin, '/custom/yt-dlp')
  const legacy = resolveConfig({ ...base, ytDlpBin: '/legacy/yt-dlp' })
  assert.equal(legacy.ytdlpBin, '/legacy/yt-dlp')
  assert.equal(legacy.ytDlpBin, '/legacy/yt-dlp')
  const conflict = resolveConfig({ ...base, ytdlpBin: '/winner/yt-dlp', ytDlpBin: '/loser/yt-dlp' })
  assert.equal(conflict.ytdlpBin, '/winner/yt-dlp')
  assert.equal(conflict.ytDlpBin, '/winner/yt-dlp')
})

test('W1.5：前台探针出错或权限被拒时保留上次前景并记录 permission', () => {
  const previous = { at: 100, app: 'Google Chrome', title: '旧视频标题', url: 'https://www.bilibili.com/video/BV1keep00001', source: 'ax-snapshot', permission: 'ok', error: '' }
  const normal = resolveLastForeground(previous, { app: 'Google Chrome', title: '新视频标题', url: 'https://www.bilibili.com/video/BV1keep00002', source: 'ax-snapshot', permission: 'ok' }, 200)
  assert.deepEqual(normal, { at: 200, app: 'Google Chrome', title: '新视频标题', url: 'https://www.bilibili.com/video/BV1keep00002', source: 'ax-snapshot', permission: 'ok', error: '' })
  const errored = resolveLastForeground(previous, { app: '', title: '', url: '', source: 'none', permission: 'unknown', error: '前台窗口读取超时' }, 300)
  assert.equal(errored.app, 'Google Chrome')
  assert.equal(errored.title, '旧视频标题')
  assert.equal(errored.url, previous.url)
  assert.equal(errored.source, 'ax-snapshot')
  assert.equal(errored.permission, 'unknown')
  assert.equal(errored.error, '前台窗口读取超时')
  const denied = resolveLastForeground(previous, { app: 'Google Chrome', title: '', url: '', source: 'none', permission: 'denied', error: '辅助功能未授权' }, 400)
  assert.equal(denied.title, '旧视频标题')
  assert.equal(denied.permission, 'denied')
  assert.equal(denied.error, '辅助功能未授权')
})

test('W1.5：postFetchDuplicate 三分支在 content.title 为空时不再 TDZ', async t => {
  const scenarios = [
    { name: '已有笔记', seen: { notePath: '已有.md' }, code: 'note-exists' },
    { name: '手动覆盖', seen: { isCourse: false, ignored: true, at: Date.now() }, code: 'manual-override-required' },
    { name: '已处理静默', seen: { isCourse: true, at: Date.now() }, code: undefined },
  ]
  for (const scenario of scenarios) {
    const root = mkdtempSync(join(tmpdir(), 'seen-w15-tdz-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    mkdirSync(join(root, 'state'), { recursive: true })
    writeFileSync(join(root, 'state', 'state.json'), JSON.stringify({ seen: { 'bvid:BV1Test00001': scenario.seen } }))
    w15BiliMock(t)
    const api = apply(fakeCtx(new Map()), {
      vaultPath: join(root, 'vault'), stateDir: join(root, 'state'), autoStart: false,
      exposeController: true, provider: 'fake', model: 'fake-model', enableMnemon: false,
      fetchContent: true, fetchTranscript: false, openInObsidian: false,
    })
    await api.ready
    const result = await api.scan({ url: 'https://b23.tv/ShortAbc123', title: '-bilibili' })
    assert.equal(result.ok, true, scenario.name + ': ' + result.message)
    assert.equal(result.skipped, true, scenario.name)
    assert.equal(result.code, scenario.code, scenario.name)
    assert.equal(result.title, '', scenario.name)
  }
})

test('W1.5：作者过滤用可失效临时抑制，改偏好后恢复；手动扫描不受影响', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-w15-author-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  const ctx = fakeCtx(new Map())
  ctx.llm.stream = async function* ({ system }) {
    const reply = system.includes('分类助手')
      ? { isCourse: true, subject: '测试学科', title: '作者过滤测试' }
      : { summary: '摘要', keyPoints: ['要点'] }
    yield { type: 'text-delta', text: JSON.stringify(reply) }
  }
  const api = apply(ctx, { vaultPath, stateDir, autoStart: false, exposeController: true,
    fetchContent: false, fetchTranscript: false, openInObsidian: false, enableMnemon: false })
  await api.ready
  await api.study.write('preferences', { mode: 'authors', authors: ['允许的作者'], muted: [] })
  const first = await api.scan({ title: '作者过滤测试', url: 'https://youtu.be/AuthorVid01', automatic: true,
    prefetchedContent: { owner: '别的作者', transcript: '本地字幕文本。' } })
  assert.equal(first.ok, true)
  assert.equal(first.skipped, true)
  assert.equal(first.code, 'author-filtered')
  const saved1 = JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8'))
  assert.equal(saved1.seen['youtube:AuthorVid01'], undefined)
  const second = await api.scan({ title: '作者过滤测试', url: 'https://youtu.be/AuthorVid01', automatic: true,
    prefetchedContent: { owner: '别的作者', transcript: '本地字幕文本。' } })
  assert.equal(second.code, 'author-filtered')
  await api.study.write('preferences', { mode: 'authors', authors: ['别的作者'], muted: [] })
  const restored = await api.scan({ title: '作者过滤测试', url: 'https://youtu.be/AuthorVid01', automatic: true,
    prefetchedContent: { owner: '别的作者', transcript: '本地字幕文本。' } })
  assert.equal(restored.ok, true, restored.message)
  assert.equal(restored.skipped, undefined)
  assert.equal(api.getHistory().length, 1)

  const manual = await api.scan({ title: '手动作者测试', url: 'https://youtu.be/AuthorVid02', automatic: false,
    prefetchedContent: { owner: '不在名单的作者', transcript: '本地字幕文本。' } })
  assert.equal(manual.ok, true, manual.message)
  assert.equal(manual.code, undefined)
  assert.equal(api.getHistory().length, 2)
})

test('W1.5：fallback 记 failed 不计 processed，候选已删后 confirmPending 不报 pending-failed', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-w15-fallback-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  const ctx = fakeCtx(new Map())
  ctx.llm.stream = async function* ({ system }) {
    if (system.includes('分类助手')) {
      yield { type: 'text-delta', text: JSON.stringify({ isCourse: true, subject: '测试学科', title: '回退状态测试' }) }
      return
    }
    throw new Error('模拟总结失败')
  }
  const api = apply(ctx, { vaultPath, stateDir, autoStart: false, exposeController: true,
    fetchContent: false, fetchTranscript: false, openInObsidian: false, enableMnemon: false })
  await api.ready
  const result = await api.scan({ title: '回退状态测试', url: 'https://youtu.be/Fallback001', transcript: '本地字幕文本。' })
  assert.equal(result.ok, false)
  assert.equal(result.status, 'failed')
  assert.ok(result.notePath)
  const saved = JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8'))
  assert.equal(saved.stats.failed, 1)
  assert.equal(saved.stats.processed, 0)
  assert.equal(api.getHistory()[0].status, 'failed')
  assert.match(result.message, /基础材料/)
})

test('W1.5：confirmPending 成功后候选已删，不再发 pending-failed', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-w15-confirm-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true })
  const key = 'youtube:ConfirmVid01'
  const candidate = {
    key, activeKey: key, observedKey: key, title: '确认候选测试',
    url: 'https://www.youtube.com/watch?v=ConfirmVid01', source: 'youtube',
    bvid: null, videoId: 'ConfirmVid01', page: 1, author: '', duration: 0,
    subject: '测试学科', keywords: [], confidence: 0.4, reason: 'uncertain', createdAt: Date.now(),
  }
  writeFileSync(join(stateDir, 'state.json'), JSON.stringify({ pendingCandidates: { [key]: candidate } }))
  const ctx = fakeCtx(new Map())
  ctx.llm.stream = async function* ({ system }) {
    const reply = system.includes('分类助手')
      ? { isCourse: true, subject: '测试学科', title: '确认候选测试' }
      : { summary: '摘要', keyPoints: ['要点'] }
    yield { type: 'text-delta', text: JSON.stringify(reply) }
  }
  const api = apply(ctx, { vaultPath, stateDir, autoStart: false, exposeController: true,
    fetchContent: false, fetchTranscript: false, openInObsidian: false, enableMnemon: false })
  await api.ready
  assert.equal(api.listPendingCandidates().count, 1)
  const resolved = new Promise(resolve => {
    const off = api.onEvent(event => {
      if (event.type === 'pending-resolved' && event.data?.key === key) { off(); resolve(event) }
    })
  })
  const queued = api.confirmPending(key)
  assert.equal(queued.ok, true)
  assert.equal(queued.queued, true)
  await resolved
  assert.equal(api.listPendingCandidates().count, 0)
  assert.equal(api.getHistory().length, 1)
  assert.equal(api.getEvents().filter(event => event.type === 'pending-failed').length, 0)
  const saved = JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8'))
  assert.deepEqual(saved.pendingCandidates, {})
})

test('W1.5：incomplete 状态仍 ok，tagVocabulary 只累计主题词', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-w15-incomplete-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  const ctx = fakeCtx(new Map())
  ctx.llm.stream = async function* ({ system }) {
    const reply = system.includes('分类助手')
      ? { isCourse: true, subject: '主题学科示例', title: '主题词汇测试' }
      : { summary: '摘要', keyPoints: ['要点'], tags: { themes: ['量子计算'] } }
    yield { type: 'text-delta', text: JSON.stringify(reply) }
  }
  const api = apply(ctx, { vaultPath, stateDir, autoStart: false, exposeController: true,
    fetchContent: false, fetchTranscript: false, openInObsidian: false, enableMnemon: false })
  await api.ready
  const result = await api.scan({ title: '主题词汇测试', url: 'https://youtu.be/ThemeVocab01' })
  assert.equal(result.ok, true, result.message)
  assert.equal(result.status, 'incomplete')
  const saved = JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8'))
  assert.equal(saved.stats.processed, 1)
  assert.deepEqual(saved.tagVocabulary, { '量子计算': 1 })
  assert.equal(saved.tagVocabulary['主题学科示例'], undefined)
})

test('W1.5：setProtection 状态切换广播 status 事件', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-w15-status-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const api = apply(fakeCtx(new Map()), { vaultPath: join(root, 'vault'), stateDir: join(root, 'state'), autoStart: false, exposeController: true })
  await api.ready
  const statuses = api.getEvents().filter(e => e.type === 'status')
  assert.ok(statuses.length >= 2, JSON.stringify(statuses))
  assert.ok(statuses.some(e => e.data.readOnlyReason === 'storage-checking'))
  assert.equal(statuses[statuses.length - 1].data.readOnly, false)
  assert.equal(statuses[statuses.length - 1].data.polling, false)
  assert.equal(typeof statuses[statuses.length - 1].data.pollIntervalMs, 'number')
})

test('仅手动停止定时器，切回自动后不沿用前一次观察', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-verify-'))
  const stateDir = join(root, 'state')
  const api = apply(fakeCtx(new Map()), { vaultPath: join(root, 'vault'), stateDir, autoStart: false,
    exposeController: true, enableMnemon: false, fetchContent: false, fetchTranscript: false,
    pollIntervalMs: 51000, stablePolls: 2 })
  t.after(() => api.stop())
  await api.ready
  // 只接管轮询的时钟，目录读写及超时仍使用系统计时器。
  const set = globalThis.setTimeout, clear = globalThis.clearTimeout
  const timers = new Map()
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    if (ms !== 51000 && ms !== 52000) return set(fn, ms, ...args)
    const id = {}
    timers.set(id, fn)
    return id
  })
  t.mock.method(globalThis, 'clearTimeout', id => { if (!timers.delete(id)) clear(id) })
  const observe = async () => {
    assert.equal(timers.size, 1)
    const [[id, run]] = timers
    timers.delete(id)
    writeFileSync(join(stateDir, 'foreground.json'), JSON.stringify({ ok: true, app: 'Google Chrome',
      title: '采样切换测试', url: 'https://youtu.be/ManualTest1', updatedAt: Date.now() }))
    await run()
  }
  api.start()
  await observe()
  // 第二次观察已经发出。即使切回智能时返回，也不能和暂停前的观察拼在一起。
  const stale = observe()
  await api.study.write('preferences', { mode: 'manual' })
  api.setPollInterval(52000)
  assert.equal(timers.size, 0)
  await api.study.write('preferences', { mode: 'smart' })
  await stale
  await observe()
  assert.equal(api.getEvents().filter(e => e.type === 'foreground').length, 2)
  assert.equal(api.getEvents().some(e => e.type === 'stable'), false)
  api.stop()
  assert.equal(timers.size, 0)
})

test('W1.5：番剧 bvid 解析返回时轮询已停止，不再入队', { timeout: 8000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-w15-bangumi-race-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(join(stateDir, 'foreground.json'), JSON.stringify({ ok: true, app: 'Google Chrome', title: '番剧竞态测试', url: 'https://www.bilibili.com/bangumi/play/ep7654321', updatedAt: Date.now() }))
  let startedResolve
  const started = new Promise(resolve => { startedResolve = resolve })
  let releaseResolve
  const gate = new Promise(resolve => { releaseResolve = resolve })
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  globalThis.fetch = async (url) => {
    const text = String(url)
    if (text.includes('/pgc/view/web/season')) {
      startedResolve()
      await gate
      return w15Json({ code: 0, result: { title: '测试番剧', type: 1, episodes: [{ ep_id: '7654321', bvid: 'BV1W15Race01', title: '第1话' }] } })
    }
    throw new Error('unexpected fetch: ' + text)
  }
  const api = apply(fakeCtx(new Map()), { vaultPath, stateDir, autoStart: false, exposeController: true,
    provider: 'fake', model: 'fake-model', enableMnemon: false, fetchContent: false, fetchTranscript: false,
    pollIntervalMs: 1000, stablePolls: 1 })
  await api.ready
  api.start()
  await started
  api.stop()
  releaseResolve()
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(api.getHistory().length, 0)
  assert.equal(api.getEvents().filter(e => e.type === 'stable' || e.type === 'detected').length, 0)
})



test('W2.6：任务结果带 F01 四态字段，并汇总带阶段的 O05 统计事件', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-w26-fields-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const ctx = fakeCtx(new Map())
  ctx.llm.stream = async function* ({ system }) {
    const reply = system.includes('分类助手')
      ? { isCourse: true, subject: '测试学科', title: '四态字段测试' }
      : { summary: '摘要', keyPoints: ['要点'] }
    yield { type: 'text-delta', text: JSON.stringify(reply) }
  }
  const api = apply(ctx, { vaultPath: join(root, 'vault'), stateDir: join(root, 'state'), autoStart: false,
    exposeController: true, provider: 'fake', model: 'fake-model', enableMnemon: false,
    fetchContent: false, fetchTranscript: false, openInObsidian: false })
  await api.ready
  const result = await api.scan({ title: '四态字段测试', url: 'https://youtu.be/W26Field01', transcript: '足够长的本地字幕文本，用于完成这次总结。' })
  assert.equal(result.ok, true, result.message)
  assert.equal(result.outcome, 'committed')
  assert.equal(typeof result.operationId, 'string')
  assert.equal(result.persisted, true)
  assert.ok(Array.isArray(result.warnings))
  const task = api.listTasks().find(item => item.taskId === result.operationId)
  assert.equal(task.state, 'committed')
  assert.equal(task.outcome, 'committed')
  const stats = api.getStatsEvents()
  assert.ok(stats.length > 0)
  for (const item of stats) {
    for (const key of ['stage', 'provider', 'model', 'startedAt', 'elapsedMs', 'attempts', 'inputTokens', 'outputTokens', 'usageAvailable', 'outcome', 'taskId', 'at']) {
      assert.ok(Object.prototype.hasOwnProperty.call(item, key), '缺统计字段 ' + key)
    }
    assert.equal(item.usageAvailable, false)
  }
  assert.ok(stats.some(item => item.stage === 'classify'))
})

test('W2.6：慢准备阻塞期间评分与反思先落盘，随后提交保留最新评分和手写区', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-w26-slow-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  let blocked = false
  let reachedResolve
  const reached = new Promise(resolve => { reachedResolve = resolve })
  let releaseResolve
  const gate = new Promise(resolve => { releaseResolve = resolve })
  const ctx = fakeCtx(new Map())
  ctx.llm.stream = async function* ({ system }) {
    if (blocked) { reachedResolve(); await gate }
    const reply = system.includes('分类助手')
      ? { isCourse: true, subject: '测试学科', title: '慢准备测试' }
      : { summary: '摘要', keyPoints: [{ title: '要点', points: ['内容'] }], reviewCards: [{ question: '问?', answer: '答' }] }
    yield { type: 'text-delta', text: JSON.stringify(reply) }
  }
  const api = apply(ctx, { vaultPath, stateDir, autoStart: false, exposeController: true,
    provider: 'fake', model: 'fake-model', enableMnemon: false, fetchContent: false, fetchTranscript: false, openInObsidian: false })
  await api.ready
  const first = await api.scan({ title: '慢准备测试', url: 'https://youtu.be/W26Slow0001', transcript: '这是一段用于测试的本地字幕文本，包含足够多文字。'.repeat(20) })
  assert.equal(first.ok, true, first.message)
  const offer = await api.storage.prepare('enable')
  const confirmed = await api.storage.confirm(offer.token)
  assert.equal(confirmed.mode, 'writer')
  blocked = true
  const slowPromise = api.resummarizeNote({ notePath: first.notePath })
  await reached
  const cards = await api.study.read('cards')
  assert.equal(cards.total, 1)
  await api.study.write('grade', { ...cards.cards[0], rating: 'hard' })
  const refl = await api.study.write('reflection', { notePath: first.notePath, text: '慢任务期间的补充' })
  assert.equal(refl.ok, true)
  assert.equal((await api.study.read('cards')).done, 1)
  assert.ok(readFileSync(join(vaultPath, first.notePath), 'utf8').includes('慢任务期间的补充'))
  releaseResolve()
  const result = await slowPromise
  assert.equal(result.ok, true, result.message)
  assert.equal(result.outcome, 'committed')
  assert.equal((await api.study.read('cards')).done, 1)
  assert.ok(readFileSync(join(vaultPath, first.notePath), 'utf8').includes('慢任务期间的补充'))
  assert.ok(readFileSync(join(stateDir, 'state.json'), 'utf8').includes('"hard"'))
})

test('W2.6：档案提交失败不发 saved、不写 mnemon，返回 recovery-required', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-w26-fault-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  const marker = join(root, 'mnemon-called')
  const bin = join(root, 'mnemon-stub.cjs')
  writeFileSync(bin, '#!/usr/bin/env node\nrequire("node:fs").writeFileSync(' + JSON.stringify(marker) + ', "called")\n')
  chmodSync(bin, 0o755)
  let failNow = false
  const ctx = fakeCtx(new Map())
  ctx.llm.stream = async function* ({ system }) {
    const reply = system.includes('分类助手')
      ? { isCourse: true, subject: '测试学科', title: '故障注入测试' }
      : { summary: '摘要', keyPoints: ['要点'] }
    yield { type: 'text-delta', text: JSON.stringify(reply) }
  }
  const raw = { vaultPath, stateDir, autoStart: false, exposeController: true, provider: 'fake', model: 'fake-model',
    enableMnemon: true, mnemonBin: bin, fetchContent: false, fetchTranscript: false, openInObsidian: false }
  raw[Symbol.for('seen.test.fault')] = (stage) => { if (failNow && stage === 'after-manifest') throw new Error('模拟档案提交失败') }
  const api = apply(ctx, raw)
  await api.ready
  const initial = await api.scan({ title: '正常初始', url: 'https://youtu.be/W26Fault001', transcript: '本地字幕文本。' })
  assert.equal(initial.outcome, 'committed')
  assert.equal(existsSync(marker), true)
  const offer = await api.storage.prepare('enable')
  await api.storage.confirm(offer.token)
  rmSync(marker, { force: true })
  const seenEvents = []
  api.onEvent(event => seenEvents.push(event))
  failNow = true
  const result = await api.scan({ title: '故障注入测试', url: 'https://youtu.be/W26Fault002', transcript: '另一段本地字幕文本。' })
  assert.equal(result.ok, false)
  assert.equal(result.outcome, 'recovery-required')
  assert.equal(result.persisted, true)
  assert.ok(result.warnings.some(text => text.includes('学习档案提交失败')))
  assert.equal(seenEvents.filter(event => event.type === 'saved').length, 0)
  assert.equal(existsSync(marker), false)
  assert.equal(api.listTasks().slice(-1)[0].state, 'recovery-required')
})

test('W2.6：queued 与 preparing 阶段可取消，AbortSignal 穿透准备调用且不重试', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-w26-cancel-prep-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let block = true
  let startedResolve
  const started = new Promise(resolve => { startedResolve = resolve })
  let sawAbort = false
  let calls = 0
  const ctx = fakeCtx(new Map())
  ctx.llm.stream = async function* ({ system, signal }) {
    calls += 1
    if (block) {
      startedResolve()
      await new Promise((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason)
        signal.addEventListener('abort', () => { sawAbort = true; reject(signal.reason) }, { once: true })
      })
      return
    }
    const reply = system.includes('分类助手') ? { isCourse: true, subject: '测试学科', title: '取消测试' } : { summary: '摘要', keyPoints: ['要点'] }
    yield { type: 'text-delta', text: JSON.stringify(reply) }
  }
  const api = apply(ctx, { vaultPath: join(root, 'vault'), stateDir: join(root, 'state'), autoStart: false,
    exposeController: true, provider: 'fake', model: 'fake-model', enableMnemon: false, fetchContent: false, fetchTranscript: false, openInObsidian: false })
  await api.ready
  const first = api.enqueueTask({ title: '准备中取消', url: 'https://youtu.be/W26Cancel01', transcript: '足够长的本地字幕文本。' })
  assert.equal(first.ok, true)
  await started
  assert.equal(api.getTask(first.taskId).state, 'preparing')
  const second = api.enqueueTask({ title: '排队中取消', url: 'https://youtu.be/W26Cancel02', transcript: '足够长的本地字幕文本。' })
  assert.equal(api.getTask(second.taskId).state, 'queued')
  const cancelSecond = api.cancelTask(second.taskId)
  assert.equal(cancelSecond.ok, true)
  assert.equal(api.getTask(second.taskId).state, 'cancelled')
  const cancelFirst = api.cancelTask(first.taskId)
  assert.equal(cancelFirst.ok, true)
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(sawAbort, true)
  assert.equal(api.getTask(first.taskId).state, 'cancelled')
  assert.equal(calls, 1)
  assert.equal(api.getHistory().length, 0)
  assert.equal(api.getEvents().filter(event => event.type === 'saved').length, 0)
})

test('W2.6：ready-to-commit 可取消丢弃候选，committing 不可取消且正常提交', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-w26-cancel-ready-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const ctx = fakeCtx(new Map())
  ctx.llm.stream = async function* ({ system }) {
    const reply = system.includes('分类助手') ? { isCourse: true, subject: '测试学科', title: '就绪取消测试' } : { summary: '摘要', keyPoints: ['要点'] }
    yield { type: 'text-delta', text: JSON.stringify(reply) }
  }
  const api = apply(ctx, { vaultPath: join(root, 'vault'), stateDir: join(root, 'state'), autoStart: false,
    exposeController: true, provider: 'fake', model: 'fake-model', enableMnemon: false, fetchContent: false, fetchTranscript: false, openInObsidian: false })
  await api.ready
  const ready = new Promise(resolve => {
    const off = api.onEvent(event => {
      if (event.type === 'task' && event.data?.state === 'ready-to-commit') { off(); resolve(event.data.taskId) }
    })
    const queued = api.enqueueTask({ title: '就绪取消测试', url: 'https://youtu.be/W26Cancel03', transcript: '足够长的本地字幕文本。' })
    assert.equal(queued.ok, true)
  })
  const taskId = await ready
  assert.equal(api.getTask(taskId).state, 'ready-to-commit')
  const cancelled = api.cancelTask(taskId)
  assert.equal(cancelled.ok, true)
  assert.equal(api.getTask(taskId).state, 'cancelled')
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(api.getHistory().length, 0)

  let committingCancel = null
  const offCommit = api.onEvent(event => {
    if (event.type === 'task' && event.data?.state === 'committing' && committingCancel === null) {
      committingCancel = api.cancelTask(event.data.taskId)
    }
  })
  const result = await api.scan({ title: '提交中不可取消', url: 'https://youtu.be/W26Cancel04', transcript: '足够长的本地字幕文本。' })
  offCommit()
  assert.equal(result.outcome, 'committed')
  assert.equal(committingCancel.ok, false)
  assert.equal(committingCancel.code, 'committing')
})


test('W2.2 修复：storage-checking 保护期内启动重建真实执行并恢复派生页（LV-W2-01）', async t => {
  const root = mkdtempSync(join(tmpdir(), 'seen-w2-startup-rebuild-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const vaultPath = join(root, 'vault')
  const stateDir = join(root, 'state')
  const makeCtx = () => {
    const disposers = []
    const base = fakeCtx(new Map())
    const ctx = {
      ...base,
      effect: (fn) => { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return dispose },
      llm: { ...base.llm, stream: async function* ({ system }) {
        const reply = system.includes('分类助手')
          ? { isCourse: true, subject: '测试学科', title: '启动重建' }
          : { summary: '摘要', keyPoints: ['要点'] }
        yield { type: 'text-delta', text: JSON.stringify(reply) }
      } },
    }
    return { ctx, disposers }
  }
  const first = makeCtx()
  const a = apply(first.ctx, { vaultPath, stateDir, autoStart: false, exposeController: true,
    provider: 'fake', model: 'fake-model', enableMnemon: false, fetchContent: false, fetchTranscript: false, openInObsidian: false })
  await a.ready
  const scanned = await a.scan({ title: '启动重建', url: 'https://youtu.be/W2StartUp01', transcript: '本地测试字幕文本。' })
  assert.equal(scanned.ok, true)
  assert.equal(scanned.outcome, 'committed')
  const index = join(vaultPath, '视频笔记', '视频索引.md')
  assert.equal(existsSync(index), true)
  const offer = await a.storage.prepare('enable')
  await a.storage.confirm(offer.token)
  assert.equal(a.storage.status().mode, 'writer')
  assert.equal(existsSync(index), true)
  const pollLog = join(stateDir, 'poll.log')
  const before = (readFileSync(pollLog, 'utf8').match(/rebuild\.pages/g) || []).length
  for (const dispose of first.disposers) dispose()
  const second = makeCtx()
  const b = apply(second.ctx, { vaultPath, stateDir, autoStart: false, exposeController: true,
    provider: 'fake', model: 'fake-model', enableMnemon: false, fetchContent: false, fetchTranscript: false, openInObsidian: false })
  await b.ready
  const status = await b.getStatus()
  assert.equal(status.readOnly, false)
  assert.equal(b.storage.status().mode, 'writer')
  assert.equal(b.storage.status().lastError, null)
  assert.equal(existsSync(index), true)
  assert.ok((readFileSync(pollLog, 'utf8').match(/rebuild\.pages/g) || []).length > before, 'storage-checking 保护期内的启动重建应实际执行')
})
