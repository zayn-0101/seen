import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ensureVaultDirs, writeVideoNote, writeTranscriptNote, updateSubjectManual, updateOverview, readFrontmatterBvid, readVaultText, updateNoteTags, updateNoteType, writeVaultText,
} from '../lib/obsidian.js'
import { renderTranscriptNote } from '../lib/transcript-note.js'

async function setup() {
  const vault = mkdtempSync(join(tmpdir(), 'seen-vault-'))
  await ensureVaultDirs({ vaultPath: vault, noteRoot: '视频笔记', stateDir: null })
  return vault
}

test('writeVaultText replaces a note through the vault layer', async () => {
  const vault = await setup()
  try {
    const relPath = '视频笔记/笔记/示例/覆盖写入.md'
    const first = await writeVaultText({ vaultPath: vault, relPath, content: '第一版' })
    assert.equal(first.ok, true)
    assert.equal(await readVaultText({ vaultPath: vault, relPath }).then((result) => result.text), '第一版')
    await writeVaultText({ vaultPath: vault, relPath, content: '第二版' })
    assert.equal(await readVaultText({ vaultPath: vault, relPath }).then((result) => result.text), '第二版')
    assert.equal((await writeVaultText({ vaultPath: vault, relPath: '', content: 'x' })).ok, false)
  } finally {
    rmSync(vault, { recursive: true, force: true })
  }
})

test('updateNoteType only patches type fields and keeps body', async () => {
  const vault = await setup()
  try {
    const relPath = '视频笔记/笔记/示例/类型补丁.md'
    const markdown = [
      '---',
      'title: "类型补丁"',
      '类型: "教程"',
      '---',
      '',
      '正文第一段',
      '',
      '## 我的补充',
      '',
      '<!-- MANUAL:START -->',
      '手写内容',
      '<!-- MANUAL:END -->',
      '',
      '<!-- seen-meta',
      '{',
      '  "title": "类型补丁",',
      '  "contentType": "tutorial",',
      '  "contentTypeLocked": false,',
      '  "contentTypeConfidence": 0.8,',
      '  "quality": 3,',
      '  "type": "video-note",',
      '  "format": 5',
      '}',
      '-->',
      '',
    ].join('\n')
    await writeVaultText({ vaultPath: vault, relPath, content: markdown })
    const result = await updateNoteType({ vaultPath: vault, notePath: relPath, contentType: 'science', locked: true, reason: '用户手动指定' })
    assert.equal(result.ok, true)
    assert.equal(result.contentType, 'science')
    assert.equal(result.contentTypeLocked, true)
    const next = readFileSync(join(vault, relPath), 'utf8')
    assert.match(next, /类型: "科普"/)
    assert.match(next, /正文第一段/)
    assert.match(next, /手写内容/)
    assert.match(next, /"contentType": "science"/)
    assert.match(next, /"contentTypeLocked": true/)
    assert.match(next, /"contentTypeReason": "用户手动指定"/)
    assert.doesNotMatch(next, /contentTypeConfidence/)
    const unlocked = await updateNoteType({ vaultPath: vault, notePath: relPath, contentType: 'science', locked: false })
    assert.equal(unlocked.ok, true)
    assert.equal(unlocked.contentTypeLocked, false)
    assert.match(readFileSync(join(vault, relPath), 'utf8'), /"contentTypeLocked": false/)
  } finally {
    rmSync(vault, { recursive: true, force: true })
  }
})

test('updateNoteType rejects old format notes', async () => {
  const vault = await setup()
  try {
    const relPath = '视频笔记/笔记/示例/旧版.md'
    await writeVaultText({
      vaultPath: vault,
      relPath,
      content: ['---', 'title: "旧版"', '---', '', '旧正文', ''].join('\n'),
    })
    const result = await updateNoteType({ vaultPath: vault, notePath: relPath, contentType: 'science' })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'note-format-unsupported')
  } finally {
    rmSync(vault, { recursive: true, force: true })
  }
})

test('writeVideoNote handles same/different bvid', async () => {
  const vault = await setup()
  try {
    const base = {
      vaultPath: vault,
      noteRoot: '视频笔记',
      subject: '机器学习',
      title: '梯度下降详解',
      bvid: 'BV1GJ411x7h7',
      content: '---\ntitle: "梯度下降详解"\nbvid: "BV1GJ411x7h7"\n---\n\nbody',
    }
    const first = await writeVideoNote(base)
    assert.equal(first.skipped, false)
    assert.equal(first.relPath, '视频笔记/笔记/机器学习/梯度下降详解.md')
    assert.equal(await readFrontmatterBvid({ vaultPath: vault, relPath: first.relPath }), 'BV1GJ411x7h7')
    const second = await writeVideoNote(base)
    assert.equal(second.skipped, true)
    const other = await writeVideoNote({ ...base, bvid: 'BV1aaaaaaaaa', content: '---\nbvid: "BV1aaaaaaaaa"\n---\n' })
    assert.notEqual(other.relPath, first.relPath)
    assert.ok(other.relPath.includes('(BV1aaaaaaaaa)'))
  } finally {
    rmSync(vault, { recursive: true, force: true })
  }
})

test('强制重生成只更新同一视频的同名副本，保留其他视频和手写内容', async () => {
  const vault = await setup()
  try {
    const common = { vaultPath: vault, noteRoot: '视频笔记', subject: '示例', title: '同名视频', source: 'bilibili' }
    const a = await writeVideoNote({ ...common, bvid: 'BV1aaaaaaaaa', content: '---\nbvid: "BV1aaaaaaaaa"\n---\n视频 A' })
    const b = await writeVideoNote({ ...common, bvid: 'BV1bbbbbbbbb', content: '---\nbvid: "BV1bbbbbbbbb"\n---\n视频 B\n\n## 我的补充\n<!-- MANUAL:START -->\n手写内容\n<!-- MANUAL:END -->\n' })
    const refreshed = await writeVideoNote({ ...common, bvid: 'BV1bbbbbbbbb', force: true, content: '---\nbvid: "BV1bbbbbbbbb"\n---\n更新的视频 B\n\n## 我的补充\n<!-- MANUAL:START -->\n<!-- MANUAL:END -->\n' })
    assert.equal(refreshed.relPath, b.relPath)
    assert.match(readFileSync(a.absPath, 'utf8'), /视频 A/)
    assert.match(readFileSync(b.absPath, 'utf8'), /更新的视频 B/)
    assert.match(readFileSync(b.absPath, 'utf8'), /手写内容/)
  } finally {
    rmSync(vault, { recursive: true, force: true })
  }
})

test('不同分 P、其他平台视频或身份不明的同名文件不会被强制覆盖', async () => {
  const vault = await setup()
  try {
    const common = { vaultPath: vault, noteRoot: '视频笔记', subject: '示例', title: '同名视频' }
    const p1 = await writeVideoNote({ ...common, source: 'bilibili', bvid: 'BV1aaaaaaaaa', page: 1, content: '---\nbvid: "BV1aaaaaaaaa"\nurl: "https://www.bilibili.com/video/BV1aaaaaaaaa"\n---\n第一集' })
    const p2 = await writeVideoNote({ ...common, source: 'bilibili', bvid: 'BV1aaaaaaaaa', page: 2, force: true, content: '---\nbvid: "BV1aaaaaaaaa"\nurl: "https://www.bilibili.com/video/BV1aaaaaaaaa?p=2"\n---\n第二集' })
    assert.notEqual(p2.relPath, p1.relPath)
    assert.match(readFileSync(p1.absPath, 'utf8'), /第一集/)

    const yt = await writeVideoNote({ ...common, source: 'youtube', videoId: 'ExampleId01', force: true, content: '---\nsource: "youtube"\nvideoId: "ExampleId01"\n---\nYouTube 内容' })
    assert.notEqual(yt.relPath, p1.relPath)
    const ytAgain = await writeVideoNote({ ...common, source: 'youtube', videoId: 'ExampleId01', force: true, content: '---\nsource: "youtube"\nvideoId: "ExampleId01"\n---\nYouTube 更新' })
    assert.equal(ytAgain.relPath, yt.relPath)
    assert.match(readFileSync(yt.absPath, 'utf8'), /YouTube 更新/)

    const manual = await writeVideoNote({ ...common, title: '手写文件', content: '用户原文' })
    const unknown = await writeVideoNote({ ...common, title: '手写文件', source: 'youtube', videoId: 'ExampleId02', force: true, content: '---\nsource: "youtube"\nvideoId: "ExampleId02"\n---\n新视频' })
    assert.notEqual(manual.relPath, unknown.relPath)
    assert.equal(readFileSync(manual.absPath, 'utf8'), '用户原文')
  } finally {
    rmSync(vault, { recursive: true, force: true })
  }
})

test('标题变化时强制重写沿用 previousNotePath，不生成重复笔记', async () => {
  const vault = await setup()
  try {
    const common = { vaultPath: vault, noteRoot: '视频笔记', subject: '示例', source: 'bilibili', bvid: 'BV1title00001' }
    const old = await writeVideoNote({
      ...common,
      title: '旧标题',
      content: '---\ntitle: "旧标题"\nbvid: "BV1title00001"\n---\n旧内容',
    })
    const updated = await writeVideoNote({
      ...common,
      title: '旧标题【栏目】',
      previousNotePath: old.relPath,
      force: true,
      content: '---\ntitle: "旧标题【栏目】"\nbvid: "BV1title00001"\n---\n新内容',
    })
    assert.equal(updated.relPath, old.relPath)
    assert.match(readFileSync(old.absPath, 'utf8'), /新内容/)
  } finally {
    rmSync(vault, { recursive: true, force: true })
  }
})

test('previousNotePath 不能在没有目标身份时覆盖无身份同名笔记', async () => {
  const vault = await setup()
  try {
    const common = { vaultPath: vault, noteRoot: '视频笔记', subject: '示例', title: '手写文件' }
    const manual = await writeVideoNote({ ...common, content: '用户原始手写内容' })
    const unknown = await writeVideoNote({
      ...common,
      previousNotePath: manual.relPath,
      force: true,
      content: '新的未知身份内容',
    })
    assert.notEqual(unknown.relPath, manual.relPath)
    assert.equal(readFileSync(manual.absPath, 'utf8'), '用户原始手写内容')
  } finally {
    rmSync(vault, { recursive: true, force: true })
  }
})

test('subject manual preserves user content', async () => {
  const vault = await setup()
  try {
    const first = await updateSubjectManual({
      vaultPath: vault,
      noteRoot: '视频笔记',
      subject: '机器学习',
      videos: [{ title: 'A', notePath: '视频笔记/机器学习/A', summary: 'a', createdAt: Date.now() }],
    })
    const original = readFileSync(first.absPath, 'utf8') + '\nUSER CONTENT\n'
    writeFileSync(first.absPath, original, 'utf8')
    await updateSubjectManual({
      vaultPath: vault,
      noteRoot: '视频笔记',
      subject: '机器学习',
      videos: [
        { title: 'A', notePath: '视频笔记/机器学习/A', summary: 'a', createdAt: Date.now() },
        { title: 'B', notePath: '视频笔记/机器学习/B', summary: 'b', createdAt: Date.now() },
      ],
    })
    const updated = readFileSync(first.absPath, 'utf8')
    assert.ok(updated.includes('USER CONTENT'))
    assert.ok(updated.includes('[[视频笔记/机器学习/B|B]]'))
  } finally {
    rmSync(vault, { recursive: true, force: true })
  }
})

test('overview is created', async () => {
  const vault = await setup()
  try {
    const out = await updateOverview({ vaultPath: vault, noteRoot: '视频笔记', subjects: ['机器学习'] })
    assert.ok(readFileSync(out.absPath, 'utf8').includes('机器学习'))
  } finally {
    rmSync(vault, { recursive: true, force: true })
  }
})

test('笔记相对路径不能通过 .. 访问 vault 外部', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'seen-path-'))
  const vault = join(parent, 'vault')
  const outside = join(parent, 'outside.md')
  try {
    await ensureVaultDirs({ vaultPath: vault, noteRoot: '视频笔记' })
    writeFileSync(outside, '---\ntags: ["原文"]\n---\n不能改写', 'utf8')
    const blockedRead = await readVaultText({ vaultPath: vault, relPath: '../outside.md' })
    assert.equal(blockedRead.ok, false)
    assert.match(blockedRead.error, /路径/)
    await assert.rejects(async () => updateNoteTags({ vaultPath: vault, notePath: '../outside.md', tags: ['修改'] }), /路径/)
    assert.match(readFileSync(outside, 'utf8'), /不能改写/)
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})

test('vault 目录不存在时保留可恢复语义，不当作笔记不存在', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'seen-missing-'))
  try {
    const result = await readVaultText({ vaultPath: join(parent, 'not-created'), relPath: '视频笔记/示例/笔记.md' })
    assert.equal(result.ok, false)
    assert.equal(result.code, 'vault-unavailable')
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})

test('不同笔记的同名字幕及归属不明的旧存档不会被覆盖', async () => {
  const vault = await setup()
  try {
    const common = { vaultPath: vault, noteRoot: '视频笔记', noteName: '同名视频' }
    const ownerA = '视频笔记/笔记/学科甲/同名视频.md'
    const ownerB = '视频笔记/笔记/学科乙/同名视频.md'
    const archive = (owner, transcript) => renderTranscriptNote({ title: '同名视频', notePath: owner, transcript })
    const first = await writeTranscriptNote({ ...common, content: archive(ownerA, '甲的原文') })
    const second = await writeTranscriptNote({ ...common, content: archive(ownerB, '乙的原文') })
    assert.notEqual(first.relPath, second.relPath)
    const updated = await writeTranscriptNote({ ...common, content: archive(ownerB, '乙的更新') })
    assert.equal(updated.relPath, second.relPath)
    assert.match(readFileSync(first.absPath, 'utf8'), /甲的原文/)
    assert.match(readFileSync(second.absPath, 'utf8'), /乙的更新/)

    const legacy = await writeTranscriptNote({ ...common, noteName: '旧存档', content: '旧存档没有所属路径' })
    const fresh = await writeTranscriptNote({ ...common, noteName: '旧存档', content: archive(ownerA, '新的原文') })
    assert.notEqual(legacy.relPath, fresh.relPath)
    assert.equal(readFileSync(legacy.absPath, 'utf8'), '旧存档没有所属路径')
  } finally {
    rmSync(vault, { recursive: true, force: true })
  }
})

test('同一标题且 BV 编号仅大小写不同也保留两份笔记，旧的小写 bv 前缀仍可匹配', async t => {
  const vault = mkdtempSync(join(tmpdir(), 'seen-bv-identity-'))
  t.after(() => rmSync(vault, { recursive: true, force: true }))
  const common = { vaultPath: vault, noteRoot: '笔记', subject: '示例', title: '同名课程', source: 'bilibili' }
  const first = await writeVideoNote({ ...common, bvid: 'BV1Aa0000000', content: '---\nbvid: "bv1Aa0000000"\n---\n第一篇内容' })
  const same = await writeVideoNote({ ...common, bvid: 'BV1Aa0000000', content: '原视频' })
  assert.equal(same.skipped, true)
  const second = await writeVideoNote({ ...common, bvid: 'BV1aa0000000', force: true, content: '---\nbvid: "BV1aa0000000"\n---\n第二篇内容' })
  assert.notEqual(first.relPath, second.relPath)
  assert.match(readFileSync(first.absPath, 'utf8'), /第一篇内容/)
})
