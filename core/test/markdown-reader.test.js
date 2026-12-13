import test from 'node:test'
import assert from 'node:assert/strict'
import { renderMarkdown } from '../../web/markdown.js'
import { renderVideoNoteV5 } from '../lib/render.js'
import { managedText } from '../lib/note-versions.js'

// 和网页一样，只允许文本和显式创建的元素进入阅读器。
function el(tag, className = '', value = '') {
  const children = []
  return {
    tag, className, children,
    append(...nodes) { children.push(...nodes) },
    get textContent() { return value + children.map(c => typeof c === 'string' ? c : c.textContent).join('') },
  }
}
const options = { el, obsidianUrl: path => 'obsidian://open?vault=Vault&file=' + encodeURIComponent(path) }
const render = (text, extra) => renderMarkdown(text, { ...options, ...extra })
const all = (node, tag) => [
  ...(node.tag === tag ? [node] : []),
  ...node.children.flatMap(c => typeof c === 'string' ? [] : all(c, tag)),
]

test('真实格式 5 的笔记直接呈现摘要、章节、时间链接、概念表、双链和折叠问答', () => {
  const source = renderVideoNoteV5({
    title: '一只航海钟', subject: '航海史', contentQuality: 'full',
    source: 'youtube', videoId: 'Journey1234', url: 'https://www.youtube.com/watch?v=Journey1234',
    summary: '钟表可以帮助定位。', question: '如何定位？', answer: '对比两个时刻。',
    keyPoints: [{ title: '地方时', time: 62, points: ['一小时相差十五度。'] }],
    concepts: [{ name: '经度', brief: '东西向的角距离' }],
    reviewCards: [{ question: '要比较什么？', answer: '两个时刻。' }],
  })
  const body = render(managedText(source), { frontmatter: true })
  assert.match(body.textContent, /钟表可以帮助定位/)
  assert.doesNotMatch(body.textContent, /\[!|\*\*|\[\[|##|cssclasses|seen-meta|\| ---|我的补充/)
  assert.ok(all(body,'strong').some(n => n.textContent === '核心结论'))
  assert.ok(all(body,'h2').some(n => n.textContent.includes('核心知识点')))
  assert.ok(all(body,'h3').some(n => n.textContent.includes('地方时')))
  assert.ok(all(body,'li').some(n => n.textContent.includes('十五度')))
  assert.ok(all(body,'td').some(n => n.textContent.includes('经度')))
  assert.ok(all(body,'a').some(n => n.href.includes('t=62')))
  assert.ok(all(body,'a').some(n => n.href.startsWith('obsidian://open') && n.textContent.includes('学习手册')))
  const cards = all(body,'details').find(n => n.textContent.includes('要比较什么'))
  assert.ok(cards && !cards.open)
  assert.doesNotMatch(cards.textContent, /\?/)
})
test('手写 Markdown 支持引文、强调、编号、转义竖线、双链别名和代码', () => {
  const body = render([
    '> 手写的 **粗体** 和 *斜体*', '', '1. 第一条', '2. 第二条', '',
    '| 词语 | 说明 |', '| :--- | ---: |', '| 甲\\|乙 | [[手册/中文 A&B|手册]] |', '',
    '`**不是粗体**`', '~~~js', '<b>保留代码</b>', '~~~',
  ].join('\r\n'))
  assert.equal(all(body,'blockquote').length,1)
  assert.equal(all(body,'strong')[0].textContent,'粗体')
  assert.equal(all(body,'em')[0].textContent,'斜体')
  assert.equal(all(body,'ol')[0].children.length,2)
  assert.deepEqual(all(body,'td').map(n=>n.textContent),['甲|乙','手册'])
  assert.equal(new URL(all(body,'a')[0].href).searchParams.get('file'),'手册/中文 A&B')
  assert.deepEqual(all(body,'code').map(n=>n.textContent),['**不是粗体**','<b>保留代码</b>'])
})
test('原始 HTML 和外部图片不会被执行或加载，限制链接类型，代码里的语法按原样读', () => {
  const body = render([
    '<img src=x onerror=alert(1)><script>text</script>',
    '[危险](javascript:alert(1)) ![远程图](https://example.net/track) [本机](file:///tmp/a)',
    '[指令](obsidian://command?id=anything) [[../越界|越界]]',
    '[原片](https://example.org/watch?a=1&b=2) `[[纯文本]]`',
  ].join('\n'))
  for (const tag of ['script','img','iframe','object']) assert.equal(all(body,tag).length,0)
  assert.deepEqual(all(body,'a').map(n=>n.href),['https://example.org/watch?a=1&b=2'])
  assert.match(all(body,'a')[0].rel,/noreferrer/)
  assert.match(body.textContent,/\[\[纯文本\]\]/)
})

test('标题内的单方括号属于双链名称，空双括号保留为语法示例', () => {
  const body = render('用 [[]] 建立联系。[[旅行/地图 [上集]|地图 [上集]]]，另见 [[年表]]。')
  const links = all(body, 'a')
  assert.equal(links.length, 2)
  assert.equal(new URL(links[0].href).searchParams.get('file'), '旅行/地图 [上集]')
  assert.equal(links[0].textContent, '地图 [上集]')
  assert.equal(body.textContent, '用 [[]] 建立联系。地图 [上集]，另见 年表。')
})

test('知识库回答中的双链沿用已核对的引用标题和原路径', () => {
  const path = '视频笔记/航海钟.md'
  const body = render('参见 [[视频笔记/航海钟.md|简写]]。', { citations: new Map([[path, '航海家的钟表']]) })
  const [link] = all(body, 'a')
  assert.equal(link.textContent, '航海家的钟表')
  assert.equal(new URL(link.href).searchParams.get('file'), path)
})
