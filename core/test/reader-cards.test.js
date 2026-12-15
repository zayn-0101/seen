import test from 'node:test'
import assert from 'node:assert/strict'
import { readerCards } from '../../web/reader-cards.js'

// 只模拟本组件用到的 DOM 操作。保留节点引用，用来检查答题时有没有重建整组卡片。
function el(tag, className = '', textContent = '') {
  const children = []
  const attributes = new Map()
  return {
    tag, className, textContent, children, attributes,
    append(...nodes) { children.push(...nodes) },
    replaceChildren(...nodes) { children.splice(0, children.length, ...nodes) },
    setAttribute(key, value) { attributes.set(key, value) },
    removeAttribute(key) { attributes.delete(key) },
  }
}

function find(root, name) {
  return [
    ...(root.tag === name || root.className === name ? [root] : []),
    ...root.children.flatMap(child => find(child, name)),
  ]
}

const card = { question: '哪一年开馆？', answer: '1985 年', revision: 1 }
function setup(options = {}) {
  return readerCards({
    el, readOnly: () => false,
    loadCards: async () => ({ cards: [{ ...card }, { ...card, question: '为什么建馆？' }] }),
    ...options,
  })
}

async function toggle(panel) {
  panel.open = !panel.open
  await panel.ontoggle()
}

test('复习区按需读取，加载中或成功后反复开合不重复请求，空列表有反馈', async () => {
  let resolve, reads = 0
  const panel = setup({ loadCards: () => new Promise(done => { reads++; resolve = done }) })
  assert.equal(reads, 0)
  const pending = toggle(panel)
  await toggle(panel)
  await toggle(panel)
  assert.equal(reads, 1)
  resolve({ cards: [] })
  await pending
  assert.equal(find(panel, 'fold-count')[0].textContent, '0 张')
  assert.match(find(panel, 'label')[0].textContent, /还没有/)
  await toggle(panel)
  await toggle(panel)
  assert.equal(reads, 1)
})

test('重点和暂停只更新本题，保留展开项、按钮和最新版本号，连点不重复提交', async () => {
  const calls = []
  const panel = setup({
    rate: async (item, rating) => {
      calls.push([item.revision, rating])
      const change = rating.endsWith('pin') ? { pin: rating === 'pin' } : { paused: rating === 'pause' }
      return { result: { revision: item.revision + 1, ...change } }
    },
  })
  await toggle(panel)
  const [first, next] = find(panel, 'reader-question')
  first.open = next.open = true
  assert.deepEqual(find(panel, 'question-number').map(n => n.textContent), ['01', '02'])
  const [pin, pause] = find(first, 'button')
  const saving = pin.onclick()
  assert.equal(pause.attributes.get('aria-disabled'), 'true')
  await pause.onclick()
  await saving
  assert.equal(pin.attributes.has('aria-disabled'), false)
  await pause.onclick()
  assert.equal(find(first, 'question-state')[0].textContent, '重点 · 已暂停')
  assert.equal(find(next, 'question-state')[0].textContent, '')
  await pause.onclick()
  await pin.onclick()
  assert.deepEqual(calls, [[1, 'pin'], [2, 'pause'], [3, 'resume'], [4, 'unpin']])
  assert.equal(find(panel, 'button')[0], pin)
  assert.equal(find(panel, 'reader-question')[1], next)
  assert.ok(first.open && next.open)
})

test('首次读取失败可以重试，写入失败保留答案和重试入口', async () => {
  let reads = 0, writes = 0
  const panel = setup({
    loadCards: async () => {
      if (++reads === 1) throw new Error('读取失败')
      return { cards: [{ ...card }] }
    },
    rate: async () => {
      if (++writes === 1) throw new Error('保存失败')
      return { result: { pin: true } }
    },
  })
  await toggle(panel)
  assert.match(find(panel, 'reading-error')[0].textContent, /重试/)
  await toggle(panel)
  await toggle(panel)
  const [first] = find(panel, 'reader-question')
  first.open = true
  const [pin] = find(first, 'button')
  await pin.onclick()
  assert.match(find(first, 'reading-error')[0].textContent, /保存失败/)
  assert.equal(pin.textContent, '重点复习')
  assert.ok(first.open)
  await pin.onclick()
  assert.equal(find(first, 'reading-error')[0].textContent, '')
  assert.equal(pin.textContent, '取消重点')
})

test('只读时能查看答案和既有标记，不提供写入操作', async () => {
  const panel = setup({
    readOnly: () => true,
    loadCards: async () => ({ cards: [{ ...card, paused: true, attempts: 2 }] }),
  })
  await toggle(panel)
  assert.equal(find(panel, 'button').length, 0)
  assert.equal(find(panel, 'question-state')[0].textContent, '已暂停')
  assert.equal(find(panel, 'question-body')[0].children[0].textContent, card.answer)
  assert.match(find(panel, 'question-actions')[0].children[0].textContent, /答过 2 次/)
})

test('保存失败重试保留同一题节点、展开状态与旧版本号，不重建整组卡片', async () => {
  const calls = []
  let fail = true
  const panel = setup({
    rate: async (item, rating) => {
      calls.push([item.revision, rating])
      if (fail) { fail = false; throw new Error('暂时离线') }
      return { result: { revision: item.revision + 1, pin: true } }
    },
  })
  await toggle(panel)
  const original = find(panel, 'reader-question')
  const [first, second] = original
  first.open = true
  const [pin] = find(first, 'button')
  await pin.onclick()
  assert.match(find(first, 'reading-error')[0].textContent, /暂时离线/)
  assert.equal(first.open, true)
  assert.equal(find(panel, 'reader-question')[0], first)
  assert.equal(find(panel, 'reader-question')[1], second)
  await pin.onclick()
  assert.deepEqual(calls, [[1, 'pin'], [1, 'pin']])
  assert.equal(pin.textContent, '取消重点')
  assert.equal(find(panel, 'reader-question')[0], first)
  assert.equal(find(panel, 'reading-error')[0].textContent, '')
  assert.equal(first.open, true)
})
