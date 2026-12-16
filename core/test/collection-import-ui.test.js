import test from 'node:test'
import assert from 'node:assert/strict'

// 最小 fake DOM：直接调用真实 mountCollectionImport，只模拟该组件用到的节点接口。
class FakeText {
  constructor(text) { this.tag = '#text'; this._text = String(text); this.children = []; this.parent = null }
  get textContent() { return this._text }
  set textContent(value) { this._text = String(value) }
  remove() { if (this.parent) { const i = this.parent.children.indexOf(this); if (i >= 0) this.parent.children.splice(i, 1); this.parent = null } }
  querySelector() { return null }
  querySelectorAll() { return [] }
}

function matches(node, selector) {
  if (!node || node.tag === '#text') return false
  return selector.split(',').map(part => part.trim()).filter(Boolean).some(part => {
    if (part.startsWith('.')) {
      const cls = part.slice(1).replace(/\[.*$/, '')
      return String(node.className || '').split(/\s+/).includes(cls)
    }
    if (part.includes('[')) {
      const [tag, rest] = part.split('[')
      if (tag && node.tag !== tag) return false
      const [key, raw] = rest.replace(/\]$/, '').split('=')
      return node.attributes.get(key) === String(raw || '').replace(/^['"]|['"]$/g, '')
    }
    return node.tag === part
  })
}

class FakeNode {
  constructor(tag, className = '', textContent = '', doc = null) {
    this.tag = tag
    this.tagName = String(tag).toUpperCase()
    this.className = String(className || '')
    this._text = String(textContent ?? '')
    this.children = []
    this.parent = null
    this.attributes = new Map()
    this.listeners = new Map()
    this.ownerDocument = doc
    this.hidden = false
    this.disabled = false
    this.checked = false
    this.value = ''
    this.type = ''
    const node = this
    this.classList = {
      add(...names) { const set = new Set(node.className.split(/\s+/).filter(Boolean)); names.forEach(n => set.add(n)); node.className = [...set].join(' ') },
      remove(...names) { const set = new Set(node.className.split(/\s+/).filter(Boolean)); names.forEach(n => set.delete(n)); node.className = [...set].join(' ') },
      contains(name) { return node.className.split(/\s+/).includes(name) },
    }
  }
  get textContent() { return this.children.length ? this.children.map(c => c.textContent).join('') : this._text }
  set textContent(value) { this.children.forEach(c => { c.parent = null }); this.children = []; this._text = String(value ?? '') }
  setAttribute(key, value) {
    this.attributes.set(key, String(value))
    if (key === 'id') this.id = String(value)
    if (key === 'class') this.className = String(value)
    if (key === 'role') this.role = String(value)
    if (key.startsWith('aria-')) this[key] = String(value)
  }
  _wrap(node) { return node instanceof FakeNode || node instanceof FakeText ? node : new FakeText(String(node)) }
  append(...nodes) {
    for (const raw of nodes) {
      const node = this._wrap(raw)
      if (!node) continue
      if (node.parent) node.remove()
      if (this._text && !this.children.length) { this.children.push(new FakeText(this._text)); this._text = '' }
      node.parent = this
      this.children.push(node)
    }
  }
  replaceChildren(...nodes) { this.children.forEach(c => { c.parent = null }); this.children = []; this._text = ''; this.append(...nodes) }
  remove() { if (this.parent) { const i = this.parent.children.indexOf(this); if (i >= 0) this.parent.children.splice(i, 1); this.parent = null } }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn) }
  dispatchEvent(event) {
    event.target ||= this
    for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event)
    return !event.defaultPrevented
  }
  click() {
    if (this.disabled) return Promise.resolve()
    let out
    for (const fn of [...(this.listeners.get('click') || [])]) out = fn({ target: this, preventDefault() {}, stopPropagation() {} })
    return Promise.resolve(out)
  }
  querySelectorAll(selector) {
    const out = []
    const walk = (node) => { for (const child of node.children || []) { if (matches(child, selector)) out.push(child); walk(child) } }
    walk(this)
    return out
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
}

function createDocument() {
  const doc = { activeElement: null }
  const byId = new Map()
  const add = (id, tag = 'div', className = '', text = '') => { const node = new FakeNode(tag, className, text, doc); node.id = id; byId.set(id, node); return node }
  doc.createElement = (tag, className = '', text = '') => new FakeNode(tag, className, text, doc)
  doc.getElementById = (id) => byId.get(id) || null
  doc.body = new FakeNode('body', '', '', doc)
  const root = add('collectionImport', 'section', 'collection-import')
  root.hidden = true
  const manual = add('manualUrl', 'textarea', 'url-input')
  return { doc, root, manual }
}

const tick = () => new Promise(resolve => setImmediate(resolve))
async function settle(n = 4) { for (let i = 0; i < n; i++) await tick() }
function walk(root, predicate, out = []) {
  if (!root) return out
  if (predicate(root)) out.push(root)
  for (const child of root.children || []) walk(child, predicate, out)
  return out
}
const byClass = (root, cls) => walk(root, node => String(node.className || '').split(/\s+/).includes(cls))
const button = (root, text) => {
  const found = walk(root, node => node.tag === 'button' && node.textContent.includes(text))
  assert.ok(found.length, '找不到按钮：' + text)
  return found[0]
}

let seq = 0
async function harness({ readOnly = false, handler } = {}) {
  const { doc, root, manual } = createDocument()
  globalThis.document = doc
  globalThis.location = { hash: '' }
  globalThis.window = { scrollTo() {} }
  globalThis.Option = class Option {}
  const calls = []
  const api = async (url, options = {}) => {
    const parsed = new URL(url, 'http://seen.test')
    const call = { method: options.method || 'GET', path: parsed.pathname, query: Object.fromEntries(parsed.searchParams), body: options.body ? JSON.parse(options.body) : undefined }
    calls.push(call)
    if (handler) return handler(call, calls)
    throw new Error('unexpected api ' + call.method + ' ' + call.path)
  }
  const module = await import('../../web/study.js?collection-ui=' + (++seq))
  const state = { snapshot: { status: { readOnly } } }
  const ui = module.mountCollectionImport({ api, el: (tag, className = '', text = '') => doc.createElement(tag, className, text), showToast: () => {}, state })
  return { doc, root, manual, calls, state, ui, module }
}

const previewId = '0123456789abcdef0123456789abcdef'
function collectionItem(index, status = 'new', extra = {}) {
  return {
    index, identity: 'youtube:cd0000000' + String(index).padStart(2, '0'), source: 'youtube', status,
    title: '合集条目 ' + index, durationSec: 65 + index, page: null, part: null,
    url: 'https://www.youtube.com/watch?v=cd0000000' + String(index).padStart(2, '0'), ...extra,
  }
}
function previewPage(page = 1, total = 3, pageSize = 2, totalPages = 2, items = null) {
  return {
    ok: true, previewId, source: 'bilibili', title: '注意力练习合集', sourceUrl: 'https://www.bilibili.com/video/BV1xx411c7mD',
    total, page, pageSize, totalPages, hasMore: page < totalPages, expiresAt: Date.now() + 600000,
    items: items || [collectionItem(1), collectionItem(2), collectionItem(3)].slice((page - 1) * pageSize, page * pageSize),
  }
}

test('E5.2：合集导入入口初始不请求、输入不触发，只有点击合集导入才预览并显示标题/总数/条目', async () => {
  const made = []
  const { doc, root, manual, calls } = await harness({
    handler: async (call) => {
      if (call.path === '/api/collection/preview' && call.method === 'POST') return previewPage(1, 3, 2, 2, [collectionItem(1), collectionItem(2)])
      throw new Error('unexpected ' + call.path)
    },
  })
  assert.equal(root.hidden, false)
  assert.match(root.textContent, /合集导入/)
  const start = byClass(root, 'collection-import-start')[0]
  assert.ok(start)
  assert.equal(calls.length, 0, '挂载时不自动请求')
  manual.value = '  https://www.bilibili.com/video/BV1xx411c7mD?p=1  '
  manual.dispatchEvent({ type: 'input' })
  await settle()
  assert.equal(calls.length, 0, '输入不自动请求')
  await start.click()
  await settle()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, '/api/collection/preview')
  assert.deepEqual(calls[0].body, { url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=1' }, 'url 先 trim 再提交')
  assert.match(root.textContent, /注意力练习合集/)
  assert.match(root.textContent, /共 3 条/)
  assert.match(root.textContent, /第 1 \/ 2 页/)
  const item = byClass(root, 'collection-import-item')[0]
  assert.match(item.textContent, /第 1 项/)
  assert.match(item.textContent, /合集条目 1/)
  assert.match(item.textContent, /待导入/)
  assert.match(item.textContent, /时长：01:06/)

  const ro = await harness({ readOnly: true })
  assert.equal(ro.root.hidden, true, '只读隐藏合集导入入口')
  assert.equal(byClass(ro.root, 'collection-import-start').length, 0)
})

test('E5.2：知识点集预览显示每项状态与时长，上一页/下一页读取 preview/<id> 的分页参数', async () => {
  const page1 = [collectionItem(1, 'new'), collectionItem(2, 'collected')]
  const page2 = [collectionItem(3, 'new'), collectionItem(4, 'removed')]
  const noAuto = []
  noAuto.push(page1, page2)
  const { root, manual, calls } = await harness({
    handler: async (call) => {
      if (call.path === '/api/collection/preview') return previewPage(1, 4, 2, 2, page1)
      if (call.path === '/api/collection/preview/' + previewId) {
        const p = Number(call.query.page || 1)
        return previewPage(p, 4, 2, 2, p === 2 ? page2 : page1)
      }
      throw new Error('unexpected ' + call.path)
    },
  })
  manual.value = 'https://www.youtube.com/playlist?list=PL123'
  await byClass(root, 'collection-import-start')[0].click()
  await settle()
  assert.equal(byClass(root, 'collection-import-prev')[0].disabled, true)
  assert.equal(byClass(root, 'collection-import-next')[0].disabled, false)
  assert.match(byClass(root, 'collection-import-item')[1].textContent, /已收录/)
  await byClass(root, 'collection-import-next')[0].click()
  await settle()
  const pageCall = calls.find((c) => c.path === '/api/collection/preview/' + previewId && c.query.page === '2')
  assert.ok(pageCall, '下一页请求 /api/collection/preview/<id>?page=2')
  assert.equal(pageCall.query.pageSize, '2')
  assert.match(root.textContent, /第 2 \/ 2 页/)
  assert.match(byClass(root, 'collection-import-item')[1].textContent, /已移出/)
  assert.equal(byClass(root, 'collection-import-next')[0].disabled, true)
  await byClass(root, 'collection-import-prev')[0].click()
  await settle()
  assert.equal(calls.filter((c) => c.path === '/api/collection/preview/' + previewId).length, 2)
  assert.match(root.textContent, /第 1 \/ 2 页/)
})

test('E5.2：只允许勾选 new；超过 20 条阻止导入所选且不发请求', async () => {
  const items = [collectionItem(1, 'new'), collectionItem(2, 'collected'), collectionItem(3, 'removed'), collectionItem(4, 'queued'), collectionItem(5, 'duplicate'), collectionItem(6, 'unavailable')]
  for (let i = 7; i <= 27; i++) items.push(collectionItem(i, 'new'))
  const { root, manual, calls } = await harness({
    handler: async (call) => {
      if (call.path === '/api/collection/preview') return previewPage(1, 27, 50, 1, items)
      throw new Error('unexpected ' + call.path)
    },
  })
  manual.value = 'https://www.youtube.com/playlist?list=PL123'
  await byClass(root, 'collection-import-start')[0].click()
  await settle()
  const checks = byClass(root, 'collection-import-check')
  assert.equal(checks.length, 27)
  assert.equal(checks.filter((c) => !c.disabled).length, 22, '只有 new 可勾选')
  assert.equal(checks.filter((c) => c.disabled).length, 5)
  assert.equal(byClass(root, 'collection-import-submit')[0].disabled, true, '未选择时不能提交')
  checks[0].checked = true
  checks[0].dispatchEvent({ type: 'change' })
  assert.match(root.textContent, /已选 1 \/ 20 条/)
  assert.equal(byClass(root, 'collection-import-submit')[0].disabled, false)
  for (let n = 1; n < 21; n++) {
    const current = byClass(root, 'collection-import-check').filter((c) => !c.disabled)[n]
    current.checked = true
    current.dispatchEvent({ type: 'change' })
  }
  assert.match(root.textContent, /已选 21 \/ 20 条/)
  assert.ok(byClass(root, 'collection-import-warning').length)
  assert.match(root.textContent, /本批最多导入 20 条/)
  assert.equal(byClass(root, 'collection-import-submit')[0].disabled, true, '超过 20 条时提交被禁用')
  const before = calls.length
  await byClass(root, 'collection-import-submit')[0].click()
  await settle()
  assert.equal(calls.length, before, '被阻止时不发 enqueue 请求')
  assert.equal(calls.filter((c) => c.path === '/api/collection/enqueue').length, 0)
})

test('E5.2：导入所选只点击后 POST enqueue，显示 taskId 状态入口；队满提示、继续剩余与无自动提交', async () => {
  let enq = 0
  const items = [collectionItem(1), collectionItem(2), collectionItem(3), collectionItem(4)]
  const { root, manual, calls } = await harness({
    handler: async (call) => {
      if (call.path === '/api/collection/preview') return previewPage(1, 4, 20, 1, items)
      if (call.path === '/api/collection/enqueue') {
        enq++
        if (enq === 1) return { ok: true, acceptedCount: 2, accepted: [{ index: 1, identity: items[0].identity, title: items[0].title, taskId: 'task-1' }, { index: 2, identity: items[1].identity, title: items[1].title, taskId: 'task-2' }], remainingIndexes: [3, 4], stopped: 'queue-full' }
        return { ok: true, acceptedCount: 2, accepted: [{ index: 3, identity: items[2].identity, title: items[2].title, taskId: 'task-3' }, { index: 4, identity: items[3].identity, title: items[3].title, taskId: 'task-4' }], remainingIndexes: [], stopped: null }
      }
      if (call.path === '/api/tasks/task-1') return { ok: true, task: { taskId: 'task-1', state: 'failed', message: '模型失败示例' } }
      throw new Error('unexpected ' + call.path)
    },
  })
  manual.value = 'https://www.youtube.com/playlist?list=PL123'
  await byClass(root, 'collection-import-start')[0].click()
  await settle()
  let checks = byClass(root, 'collection-import-check')
  checks[0].checked = true
  checks[0].dispatchEvent({ type: 'change' })
  checks = byClass(root, 'collection-import-check')
  checks[1].checked = true
  checks[1].dispatchEvent({ type: 'change' })
  await byClass(root, 'collection-import-submit')[0].click()
  await settle()
  const first = calls.filter((c) => c.path === '/api/collection/enqueue')
  assert.equal(first.length, 1)
  assert.deepEqual(first[0].body, { previewId, indexes: [1, 2] })
  assert.match(root.textContent, /队列已满，已入队 2 条，可稍后继续/)
  assert.match(root.textContent, /继续导入剩余（2）/)
  assert.ok(byClass(root, 'collection-import-stop').length)
  assert.match(root.textContent, /task-1/)
  assert.match(root.textContent, /task-2/)
  assert.equal(byClass(root, 'collection-import-task-entry').length, 2)
  const afterFirst = calls.length
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(calls.length, afterFirst, '页面不自动轮询或自动提交下一批')

  await byClass(root, 'collection-import-task-entry')[0].click()
  await settle()
  assert.equal(calls.filter((c) => c.path === '/api/tasks/task-1').length, 1)
  assert.match(root.textContent, /模型失败示例/)

  await button(root, '继续导入剩余').click()
  await settle()
  assert.equal(calls.filter((c) => c.path === '/api/collection/enqueue').length, 2)
  assert.deepEqual(calls.filter((c) => c.path === '/api/collection/enqueue')[1].body, { previewId, indexes: [3, 4] })
  assert.match(root.textContent, /task-3/)
  assert.match(root.textContent, /task-4/)
  assert.equal(byClass(root, 'collection-import-continue').length, 0)
  assert.equal(byClass(root, 'collection-import-stop').length, 0)
})

test('E5.2：停止继续只清本地剩余，不发请求、不取消已接受任务', async () => {
  const items = [collectionItem(1), collectionItem(2), collectionItem(3)]
  const { root, manual, calls } = await harness({
    handler: async (call) => {
      if (call.path === '/api/collection/preview') return previewPage(1, 3, 20, 1, items)
      if (call.path === '/api/collection/enqueue') return { ok: true, acceptedCount: 1, accepted: [{ index: 1, identity: items[0].identity, title: items[0].title, taskId: 'task-only' }], remainingIndexes: [2, 3], stopped: 'queue-full' }
      throw new Error('unexpected ' + call.path)
    },
  })
  manual.value = 'https://www.youtube.com/playlist?list=PL123'
  await byClass(root, 'collection-import-start')[0].click()
  await settle()
  const check = byClass(root, 'collection-import-check')[0]
  check.checked = true
  check.dispatchEvent({ type: 'change' })
  await byClass(root, 'collection-import-submit')[0].click()
  await settle()
  assert.match(root.textContent, /继续导入剩余（2）/)
  assert.match(root.textContent, /task-only/)
  const before = calls.length
  await byClass(root, 'collection-import-stop')[0].click()
  await settle()
  assert.equal(calls.length, before, '停止继续不发任何请求')
  assert.equal(calls.filter((c) => c.path.includes('/api/queue/cancel')).length, 0, '不取消已接受任务')
  assert.equal(byClass(root, 'collection-import-continue').length, 0)
  assert.match(root.textContent, /task-only/, '已接受任务仍在本地展示')
  assert.match(root.textContent, /已停止继续/)
})
