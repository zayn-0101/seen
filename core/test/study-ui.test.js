import test from 'node:test'
import assert from 'node:assert/strict'

// 只模拟 study.js 用到的 DOM 节点。所有交互都直接走真实 mount() 和事件处理。
class FakeText {
  constructor(text) { this.tag = '#text'; this._text = String(text); this.children = []; this.parent = null }
  get textContent() { return this._text }
  set textContent(value) { this._text = String(value) }
  remove() { if (this.parent) { const i = this.parent.children.indexOf(this); if (i >= 0) this.parent.children.splice(i, 1); this.parent = null } }
  closest() { return null }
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
    if (part.includes('.')) {
      const [tag, ...classes] = part.split('.')
      return (!tag || node.tag === tag) && classes.every(cls => String(node.className || '').split(/\s+/).includes(cls))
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
    this.dataset = {}
    this.listeners = new Map()
    this.ownerDocument = doc
    this.hidden = false
    this.disabled = false
    this.open = false
    this.value = ''
    this.type = ''
    this.tabIndex = 0
    this.ariaBusy = 'false'
    const node = this
    this.classList = {
      add(...names) { const set = new Set(node.className.split(/\s+/).filter(Boolean)); names.forEach(n => set.add(n)); node.className = [...set].join(' ') },
      remove(...names) { const set = new Set(node.className.split(/\s+/).filter(Boolean)); names.forEach(n => set.delete(n)); node.className = [...set].join(' ') },
      contains(name) { return node.className.split(/\s+/).includes(name) },
    }
  }
  get textContent() { return this.children.length ? this.children.map(c => c.textContent).join('') : this._text }
  set textContent(value) { this.children.forEach(c => { c.parent = null }); this.children = []; this._text = String(value ?? '') }
  get childElementCount() { return this.children.filter(c => c.tag !== '#text').length }
  setAttribute(key, value) {
    this.attributes.set(key, String(value))
    if (key === 'id') this.id = String(value)
    if (key === 'class') this.className = String(value)
    if (key === 'role') this.role = String(value)
    if (key.startsWith('aria-')) this[key] = String(value)
  }
  removeAttribute(key) { this.attributes.delete(key); if (key.startsWith('aria-')) delete this[key] }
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
  add(node) { this.append(node) }
  prepend(...nodes) {
    const existing = [...this.children]
    this.children = []
    const hadText = this._text
    this._text = ''
    this.append(...nodes)
    this.append(...existing)
    if (hadText && !this.textContent) this._text = hadText
  }
  replaceChildren(...nodes) { this.children.forEach(c => { c.parent = null }); this.children = []; this._text = ''; this.append(...nodes) }
  remove() { if (this.parent) { const i = this.parent.children.indexOf(this); if (i >= 0) this.parent.children.splice(i, 1); this.parent = null } }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn) }
  removeEventListener(type, fn) { const list = this.listeners.get(type) || []; const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1) }
  dispatchEvent(event) {
    event.target ||= this
    for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event)
    if (event.type === 'click' && typeof this.onclick === 'function') this.onclick(event)
    return !event.defaultPrevented
  }
  click() {
    if (this.disabled) return Promise.resolve()
    let out
    for (const fn of [...(this.listeners.get('click') || [])]) out = fn({ target: this, preventDefault() {}, stopPropagation() {} })
    if (typeof this.onclick === 'function') out = this.onclick({ target: this, preventDefault() {}, stopPropagation() {} })
    return Promise.resolve(out)
  }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; this.focused = true }
  scrollIntoView() {}
  closest(selector) {
    for (let node = this; node; node = node.parent) if (matches(node, selector)) return node
    return null
  }
  querySelectorAll(selector) {
    const out = []
    const walk = (node) => { for (const child of node.children || []) { if (matches(child, selector)) out.push(child); walk(child) } }
    walk(this)
    return out
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
}

function createDocument(hash) {
  const doc = { activeElement: null, visibilityState: 'visible', listeners: new Map() }
  const byId = new Map()
  const add = (id, tag = 'div', className = '', text = '') => { const node = new FakeNode(tag, className, text, doc); node.id = id; byId.set(id, node); return node }
  doc.createElement = (tag, className = '', text = '') => new FakeNode(tag, className, text, doc)
  doc.getElementById = (id) => byId.get(id) || null
  doc.body = new FakeNode('body', '', '', doc)
  doc.body.dataset.view = 'today'
  doc.study = add('study')
  doc.dialog = add('reading', 'dialog')
  doc.dialog.showModal = () => { doc.dialog.open = true }
  doc.dialog.close = () => { doc.dialog.open = false; doc.dialog.dispatchEvent({ type: 'close' }) }
  doc.reader = add('reader')
  add('readerNotice')
  add('readerControls')
  add('historySearch', 'input')
  add('pendingView')
  add('captureView')
  add('libraryView')
  add('preferences')
  const crumb = new FakeNode('div', 'breadcrumb', '', doc)
  crumb.hidden = true
  const crumbStrong = new FakeNode('strong', '', '今日', doc)
  crumb.querySelector = (selector) => selector === 'strong' ? crumbStrong : null
  const navKeys = ['today', 'cards', 'recaps', 'knowledge', 'workspace']
  const navLinks = navKeys.map(key => { const a = new FakeNode('a', 'nav-link', key, doc); a.hash = '#' + key; return a })
  doc.querySelectorAll = (selector) => {
    if (selector === '.sidebar-nav a.nav-link') return navLinks
    if (selector === '.section-nav') return []
    return doc.body.querySelectorAll(selector)
  }
  doc.querySelector = (selector) => {
    if (selector === '.breadcrumb') return crumb
    if (selector === 'dialog[open]') return doc.dialog.open ? doc.dialog : null
    if (selector === '.section-nav') return null
    if (selector === '.sidebar-nav a.nav-link') return navLinks[0] || null
    return doc.body.querySelector(selector)
  }
  doc.addEventListener = (type, fn) => { if (!doc.listeners.has(type)) doc.listeners.set(type, []); doc.listeners.get(type).push(fn) }
  doc.dispatchEvent = (event) => {
    event.target ||= doc.activeElement || doc.body
    for (const fn of [...(doc.listeners.get(event.type) || [])]) fn(event)
    return !event.defaultPrevented
  }
  doc.hash = hash
  return doc
}

const tick = () => new Promise(resolve => setImmediate(resolve))
async function settle(n = 3) { for (let i = 0; i < n; i++) await tick() }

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
const link = (root, text) => {
  const found = walk(root, node => node.tag === 'a' && node.textContent.includes(text))
  assert.ok(found.length, '找不到链接：' + text)
  return found[0]
}

const card1 = {
  notePath: '视频笔记/笔记/地理/经度.md', cardId: 'c1', revision: 1, contentRevision: 'version1',
  question: '经度是什么？', answer: '地球表面上某点的东西位置。', title: '经度', subject: '地理',
  source: 'youtube', url: 'https://www.youtube.com/watch?v=Journey0000',
}
const card2 = { ...card1, cardId: 'c2', question: '第二题：本初子午线经过哪里？', answer: '格林尼治。' }
const evidenceText = '<img src=x onerror=alert(1)> 经度用来表示东西方向的位置'
const evidence1 = { text: evidenceText, seconds: 75, url: 'https://www.youtube.com/watch?v=Journey0000&t=75s', term: '经度' }
const evidence2 = { text: '第二题的原片证据', seconds: 9, url: 'https://www.youtube.com/watch?v=Journey0000&t=9s', term: '本初子午线' }

function makeBackend(overrides = {}) {
  const state = { cards: [{ ...card1 }, { ...card2 }], retest: [], reviewCalls: [], evidenceCalls: [], reflectionCalls: [], retestCalls: [], today: null, reviewFailure: 0, reviewPending: null }
  state.handler = async (call) => {
    const { path, method, query, body } = call
    if (method === 'GET' && path === '/api/reviews') {
      return { ok: true, cards: state.cards, total: state.cards.length, more: false, retest: { ok: true, count: state.retest.length, total: state.cards.length, items: state.retest } }
    }
    if (method === 'GET' && path === '/api/retest') {
      if (overrides.onRetest) return overrides.onRetest(state)
      return { ok: true, items: structuredClone(state.retest) }
    }
    if (method === 'GET' && path === '/api/card-evidence') {
      state.evidenceCalls.push(call)
      if (overrides.onEvidence) return overrides.onEvidence(call, state)
      return { ok: true, notePath: query.notePath, cardId: query.cardId, question: '', evidence: query.cardId === 'c2' ? [evidence2] : [evidence1], reason: null }
    }
    if (method === 'POST' && path === '/api/reviews') {
      state.reviewCalls.push(call)
      if (state.reviewFailure > 0) { state.reviewFailure--; throw new Error('网络暂时断开') }
      if (state.reviewPending) return state.reviewPending
      return { ok: true, result: { revision: 2 } }
    }
    if (method === 'POST' && path === '/api/notes/reflection') { state.reflectionCalls.push(call); return { ok: true } }
    if (method === 'POST' && path === '/api/retest/add') {
      state.retestCalls.push(call)
      const card = state.cards.find(item => item.notePath === body.notePath && item.cardId === body.cardId)
      const exists = state.retest.some(item => item.notePath === body.notePath && item.cardId === body.cardId)
      if (!exists) state.retest.push({ ...card, rating: null, addedAt: 1, entryId: 'entry-' + card.cardId })
      return { ok: true, added: !exists, count: state.retest.length, total: state.cards.length, items: state.retest }
    }
    if (method === 'POST' && path === '/api/retest/answer') {
      state.retestCalls.push(call)
      const item = state.retest.find(entry => entry.notePath === body.notePath && entry.cardId === body.cardId)
      if (item) item.rating = body.rating
      return { ok: true, count: state.retest.length, total: state.cards.length, items: state.retest }
    }
    if (method === 'POST' && path === '/api/retest/clear') {
      state.retestCalls.push(call)
      state.retest.splice(0, state.retest.length)
      return { ok: true, count: 0, total: state.cards.length, items: [] }
    }
    if (method === 'GET' && path === '/api/today') {
      return state.today || { item: null, reflections: [], reflectionHint: 0, links: [], prompt: '' }
    }
    if (method === 'GET' && path === '/api/explore') {
      return {
        row: { subject: '地理', createdAt: 1700000000000, title: '经度', url: card1.url, star: false, quality: 4, qualityReasons: [], source: 'youtube', contentType: 'science' },
        readingTitle: '经度', manual: '我之前的想法', evidence: null, text: '这是正文。', transcript: '', links: [], hash: 'h1',
      }
    }
    throw new Error('unexpected api ' + method + ' ' + path)
  }
  return state
}

let caseSeq = 0
async function harness({ hash = '#cards', backend = makeBackend(), readOnly = false } = {}) {
  const doc = createDocument(hash)
  globalThis.document = doc
  globalThis.location = { hash }
  globalThis.window = { scrollTo() {} }
  globalThis.Option = class Option { constructor(text, value, _defaultSelected, selected) { this.text = text; this.value = value; this.selected = selected } }
  const calls = []
  const toasts = []
  const api = async (url, options = {}) => {
    const parsed = new URL(url, 'http://seen.test')
    const call = { method: options.method || 'GET', path: parsed.pathname, query: Object.fromEntries(parsed.searchParams), body: options.body ? JSON.parse(options.body) : undefined }
    calls.push(call)
    return backend.handler(call, calls)
  }
  const module = await import('../../web/study.js?ui=' + (++caseSeq))
  const state = { snapshot: { status: { readOnly } } }
  await module.mount({
    api, el: (tag, className = '', text = '') => doc.createElement(tag, className, text),
    load: async () => {}, showToast: message => toasts.push(String(message)), openNote: async () => {},
    updateNoteType: async () => {}, resummarizeNote: async () => {}, types: [], state,
  })
  await settle()
  const page = doc.getElementById('study')
  const box = page.children[0]
  return { doc, page, box, calls, toasts, state, backend, module }
}

const findCall = (calls, path, method = 'GET') => calls.find(call => call.path === path && call.method === method)

test('W3.3：轻复习忘了/模糊就地展示证据，可跳原片并一键写入我的补充', async () => {
  const backend = makeBackend()
  const { doc, page, box, calls, toasts } = await harness({ backend })
  assert.match(page.textContent, /轻复习/)
  assert.match(page.textContent, /经度是什么/)
  await button(box, '查看答案').click()
  assert.match(page.textContent, /地球表面上某点的东西位置/)
  assert.equal(doc.activeElement, box, '查看答案后焦点回到稳定容器')

  await button(box, '忘了').click()
  await settle()
  assert.equal(backend.reviewCalls.length, 1)
  assert.equal(backend.reviewCalls[0].body.rating, 'again')
  assert.equal(backend.reviewCalls[0].body.cardId, 'c1')
  assert.equal(backend.reviewCalls[0].body.operationId.length > 0, true)
  const evidenceHost = byClass(box, 'review-evidence')[0]
  assert.ok(evidenceHost, '应就地出现证据区')
  assert.match(evidenceHost.textContent, /原片字幕证据/)
  const quote = byClass(evidenceHost, 'evidence-text')[0]
  assert.equal(quote.textContent, evidenceText, '证据按纯文本渲染，不解析 HTML')
  assert.equal(quote.children.length, 0)
  const watch = link(evidenceHost, '看原片 1:15')
  assert.match(watch.href, /[?&]t=75/)
  assert.equal(findCall(calls, '/api/ask'), undefined, '证据只读本机，不调用模型')
  assert.match(page.textContent, /已记下：忘了/)
  assert.ok(button(box, '下一题'))
  assert.ok(button(box, '加入本轮复测'))

  await button(evidenceHost, '追加到我的补充').click()
  await settle()
  assert.equal(backend.reflectionCalls.length, 1)
  assert.equal(backend.reflectionCalls[0].body.notePath, card1.notePath)
  assert.match(backend.reflectionCalls[0].body.text, /经度用来表示东西方向的位置/)
  assert.match(backend.reflectionCalls[0].body.text, /原片：https:\/\/www\.youtube\.com/)
  assert.ok(backend.reflectionCalls[0].body.text.length <= 2000)
  const added = button(evidenceHost, '已写入我的补充')
  assert.equal(added.disabled, true)
  await added.click()
  assert.equal(backend.reflectionCalls.length, 1, '写入后不能重复追加')
  assert.match(toasts.at(-1), /我的补充/)

  await button(box, '下一题').click()
  await settle()
  assert.match(page.textContent, /第二题：本初子午线/)
  assert.equal(doc.activeElement, box)
  await button(box, '查看答案').click()
  await button(box, '有点模糊').click()
  await settle()
  assert.equal(backend.reviewCalls[1].body.rating, 'hard')
  assert.equal(backend.evidenceCalls[1].query.cardId, 'c2')
  assert.match(byClass(box, 'review-evidence')[0].textContent, /第二题的原片证据/)
  assert.equal(findCall(calls, '/api/ask'), undefined)
})

test('W3.3：记住了不读取证据直接进入下一题', async () => {
  const backend = makeBackend()
  const { page, box } = await harness({ backend })
  await button(box, '查看答案').click()
  await button(box, '记住了').click()
  await settle()
  assert.equal(backend.reviewCalls[0].body.rating, 'easy')
  assert.equal(backend.evidenceCalls.length, 0)
  assert.equal(byClass(box, 'review-evidence').length, 0)
  assert.match(page.textContent, /第二题：本初子午线/)
})

test('W3.3：无字幕或无匹配时给出克制提示，不伪造证据', async () => {
  const backend = makeBackend({
    onEvidence: async (call) => ({ ok: true, notePath: call.query.notePath, cardId: call.query.cardId, question: '', evidence: [], reason: call.query.cardId === 'c2' ? 'no-match' : 'no-transcript' }),
  })
  const { box } = await harness({ backend })
  await button(box, '查看答案').click()
  await button(box, '忘了').click()
  await settle()
  assert.match(byClass(box, 'review-evidence')[0].textContent, /没有可用的字幕存档/)
  assert.equal(byClass(box, 'review-evidence')[0].querySelectorAll('blockquote').length, 0)
  assert.equal(walk(byClass(box, 'review-evidence')[0], node => node.tag === 'button' && node.textContent.includes('追加')).length, 0)
  await button(box, '下一题').click()
  await settle()
  await button(box, '查看答案').click()
  await button(box, '有点模糊').click()
  await settle()
  assert.match(byClass(box, 'review-evidence')[0].textContent, /没有找到与这道题直接对应的句子/)
})

test('W3.3：评分保存失败保留证据与重试入口，重试复用同一 operationId', async () => {
  const backend = makeBackend()
  backend.reviewFailure = 1
  const { box, toasts } = await harness({ backend })
  await button(box, '查看答案').click()
  await button(box, '忘了').click()
  await settle()
  assert.match(toasts.at(-1), /网络暂时断开/)
  assert.match(byClass(box, 'review-evidence')[0].textContent, /经度用来表示东西方向的位置/)
  assert.ok(button(box, '忘了'), '失败后仍保留评分按钮')
  assert.equal(backend.evidenceCalls.length, 1)
  await button(box, '忘了').click()
  await settle()
  assert.equal(backend.reviewCalls.length, 2)
  assert.equal(backend.reviewCalls[0].body.operationId, backend.reviewCalls[1].body.operationId)
  assert.equal(backend.evidenceCalls.length, 1, '重试不重复读取证据')
  assert.match(box.textContent, /已记下：忘了/)
  assert.match(byClass(box, 'review-evidence')[0].textContent, /经度用来表示东西方向的位置/)
})

test('W3.3：本轮临时复测独立作答并清空，不写正式复习记录', async () => {
  const backend = makeBackend()
  const { box, calls } = await harness({ backend })
  await button(box, '查看答案').click()
  await button(box, '忘了').click()
  await settle()
  await button(box, '加入本轮复测').click()
  await settle()
  assert.equal(backend.retestCalls.at(-1).path, '/api/retest/add')
  assert.deepEqual(backend.retestCalls.at(-1).body, { notePath: card1.notePath, cardId: 'c1', contentRevision: 'version1' })
  assert.equal(button(box, '已加入本轮复测').disabled, true)
  assert.match(box.textContent, /本轮临时复测/)
  await button(box, '开始本轮复测').click()
  await settle()
  assert.match(box.textContent, /本轮临时复测/)
  assert.match(box.textContent, /经度是什么/)
  await button(box, '查看答案').click()
  await button(box, '记住了').click()
  await settle()
  const answerCall = backend.retestCalls.filter(call => call.path === '/api/retest/answer').at(-1)
  assert.equal(answerCall.body.rating, 'easy')
  assert.equal(answerCall.body.cardId, 'c1')
  assert.equal(answerCall.body.contentRevision, 'version1')
  assert.equal(answerCall.body.entryId, 'entry-c1')
  assert.equal(calls.filter(c => c.path === '/api/retest').length, 2)
  assert.equal(backend.reviewCalls.length, 1, '复测不改正式评分')
  assert.equal(backend.reviewCalls.filter(call => call.method === 'POST').length, 1)
  assert.match(box.textContent, /本轮结果：记住了/)
  assert.equal(findCall(calls, '/api/sessions'), undefined)
  await button(box, '清空本轮').click()
  await settle()
  assert.equal(backend.retestCalls.at(-1).path, '/api/retest/clear')
  assert.deepEqual(backend.retestCalls.at(-1).body, {})
  assert.match(box.textContent, /轻复习/)
  assert.equal(backend.retest.length, 0)
})

test('复测揭晓时旧题消失，切到剩余题且不泄露答案，最后一题失效回到轻复习', async () => {
  const backend = makeBackend()
  const { box, toasts } = await harness({ backend })
  await button(box, '查看答案').click()
  await button(box, '忘了').click()
  await button(box, '加入本轮复测').click()
  backend.retest.push({ ...card2, entryId: 'second' })
  await button(box, '开始本轮复测').click()
  backend.retest.shift()
  await button(box, '查看答案').click()
  assert.match(box.textContent, /本初子午线/)
  assert.doesNotMatch(box.textContent, /经度是什么|格林尼治|东西位置/)
  assert.ok(toasts.at(-1))
  await button(box, '查看答案').click()
  assert.match(box.textContent, /格林尼治/)
  backend.retest.length = 0
  const handle = backend.handler
  backend.handler = async call => {
    if (call.path === '/api/retest/answer') throw Object.assign(new Error('已变化'), { status: 409 })
    return handle(call)
  }
  await button(box, '记住了').click()
  assert.equal(byClass(box, 'retest-card').length, 0)
  assert.doesNotMatch(box.textContent, /本轮结果|格林尼治/)
  assert.equal(backend.reviewCalls.length, 1)
})

test('复测原文暂不可读时可重新检查，切题依据本次加入编号而非旧数组位置', async () => {
  let available = false
  const backend = makeBackend({ onRetest: s => available
    ? { items: structuredClone(s.retest) } : { items: [], unavailable: 1 } })
  const { box } = await harness({ backend })
  await button(box, '查看答案').click()
  await button(box, '忘了').click()
  await button(box, '加入本轮复测').click()
  await button(box, '开始本轮复测').click()
  assert.equal(byClass(box, 'retest-card').length, 0)
  available = true
  backend.retest.push({ ...card2, entryId: 'second' })
  await button(box, '重新检查').click()
  await button(box, '开始本轮复测').click()
  backend.retest.shift()
  await button(box, '下一题').click()
  assert.match(box.textContent, /本初子午线/)
  assert.doesNotMatch(box.textContent, /格林尼治/)
})

test('复测加入响应晚到不重绘下一道正式题，也不丢掉本轮入口', async () => {
  const backend = makeBackend()
  const { box } = await harness({ backend })
  const original = backend.handler
  let release
  const gate = new Promise(resolve => { release = resolve })
  backend.handler = async call => {
    if (call.path === '/api/retest/add') await gate
    return original(call)
  }
  await button(box, '查看答案').click()
  await button(box, '忘了').click()
  const adding = button(box, '加入本轮复测').click()
  await button(box, '下一题').click()
  await button(box, '查看答案').click()
  assert.match(box.textContent, /格林尼治/)
  release()
  await adding
  await settle()
  assert.match(box.textContent, /格林尼治/)
  assert.ok(button(box, '开始本轮复测'))
  await button(box, '清空本轮').click()
  assert.match(box.textContent, /格林尼治/)
})

test('复测切回轻复习后慢到的揭晓不能覆盖当前题或接管快捷键', async () => {
  let release, delay = false
  const gate = new Promise(resolve => { release = resolve })
  const backend = makeBackend({ onRetest: async s => {
    if (delay) await gate
    return { items: structuredClone(s.retest) }
  } })
  const { box } = await harness({ backend })
  await button(box, '查看答案').click()
  await button(box, '忘了').click()
  await button(box, '加入本轮复测').click()
  await button(box, '开始本轮复测').click()
  delay = true
  const reveal = button(box, '查看答案').click()
  await button(box, '回到轻复习').click()
  release()
  await reveal
  await settle()
  assert.equal(byClass(box, 'retest-card').length, 0)
  assert.match(box.textContent, /本初子午线/)
  assert.doesNotMatch(box.textContent, /格林尼治|东西位置/)
})

test('复测在正式题下清空后可以重新加入，正式评价不重复提交', async () => {
  const { box, backend } = await harness()
  await button(box, '查看答案').click()
  await button(box, '忘了').click()
  await button(box, '加入本轮复测').click()
  await button(box, '清空本轮').click()
  const add = button(box, '加入本轮复测')
  assert.equal(Boolean(add.disabled), false)
  await add.click()
  assert.equal(backend.retest.length, 1)
  assert.equal(backend.reviewCalls.length, 1)
})

test('W3.3：#cards 查看答案与换题后焦点留在稳定容器，快捷键不重复提交', async () => {
  const backend = makeBackend()
  const { doc, box } = await harness({ backend })
  assert.equal(doc.activeElement, box)
  const space = { type: 'keydown', key: ' ', code: 'Space', target: box, repeat: false, isComposing: false, ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
  doc.dispatchEvent(space)
  await settle()
  assert.equal(space.defaultPrevented, true)
  assert.match(box.textContent, /地球表面上某点的东西位置/)
  assert.equal(doc.activeElement, box)
  assert.equal(backend.reviewCalls.length, 0)

  let release
  backend.reviewPending = new Promise(resolve => { release = () => resolve({ ok: true, result: { revision: 2 } }) })
  const key1 = { ...space, key: '1', code: 'Digit1', preventDefault() {} }
  doc.dispatchEvent(key1)
  doc.dispatchEvent(key1)
  assert.equal(backend.reviewCalls.length, 1, '同一题提交中按两次数字键也只发一次')
  assert.equal(doc.activeElement, box)
  release()
  backend.reviewPending = null
  await settle()
  assert.match(box.textContent, /已记下：忘了/)
  assert.equal(doc.activeElement, box)
})

test('W3.3：整页刷新只清空一次本轮复测，页面内路由不重复清空', async () => {
  const backend = makeBackend()
  backend.retest.push({ ...card1, rating: 'again' })
  const first = await harness({ backend })
  assert.equal(first.backend.retestCalls.filter(call => call.path === '/api/retest/clear').length, 1)
  assert.equal(first.backend.retest.length, 0)
  first.doc.hash = '#today'
  globalThis.location.hash = '#today'
  first.doc.dispatchEvent({ type: 'seen:route' })
  await settle()
  first.doc.hash = '#cards'
  globalThis.location.hash = '#cards'
  first.doc.dispatchEvent({ type: 'seen:route' })
  await settle()
  assert.equal(first.backend.retestCalls.filter(call => call.path === '/api/retest/clear').length, 1, '页内切换不清空')
  const second = await harness({ backend: makeBackend() })
  assert.equal(second.backend.retestCalls.filter(call => call.path === '/api/retest/clear').length, 1, '新页面加载清空一次')
})

test('W3.3：今天页并置历史手写反思，可打开相关笔记；输入草稿或焦点在输入框时回前台不重绘', async () => {
  const backend = makeBackend()
  backend.today = {
    item: {
      notePath: card1.notePath, url: card1.url, subject: '地理', createdAt: 1700000000000,
      title: '经度', answer: '地球表面的东西位置。', summary: '地球表面的东西位置。', concepts: ['经度'],
    },
    star: false,
    hint: false,
    reflections: [{
      notePath: card1.notePath, title: '经度', subject: '地理', text: '我写的想法 <b>保持纯文本</b>',
      date: '2026-12-01', concepts: ['经度'], sameSubject: false, sameConcept: true, thoughtDays: 2, thoughtDay: '2026-12-01',
    }],
    reflectionHint: 1, links: [], prompt: '',
  }
  const { doc, page, box, calls, toasts } = await harness({ hash: '#today', backend })
  const related = byClass(box, 'today-reflections')[0]
  assert.ok(related)
  assert.match(related.textContent, /以前写下的想法/)
  assert.match(related.textContent, /同概念：经度/)
  assert.match(related.textContent, /我写的想法 <b>保持纯文本<\/b>/)
  assert.match(related.textContent, /本机并置，不会发给模型/)
  assert.equal(findCall(calls, '/api/ask'), undefined)
  await button(related, '打开这篇笔记').click()
  await settle()
  const explore = findCall(calls, '/api/explore')
  assert.ok(explore)
  assert.equal(explore.query.notePath, card1.notePath)
  assert.equal(doc.dialog.open, true)
  assert.match(doc.reader.textContent, /这是正文/)

  doc.dialog.close()
  globalThis.location.hash = '#today'
  doc.dispatchEvent({ type: 'seen:route' })
  await settle()
  const reviewsBefore = calls.filter(call => call.path === '/api/reviews').length
  const textarea = walk(box, node => node.tag === 'textarea')[0]
  assert.ok(textarea, '今天页有本地手写输入框')
  textarea.value = '还没写完的草稿'
  textarea.oninput()
  doc.activeElement = textarea
  doc.visibilityState = 'visible'
  doc.dispatchEvent({ type: 'visibilitychange' })
  await settle()
  assert.equal(calls.filter(call => call.path === '/api/reviews').length, reviewsBefore, '编辑中不重绘')
  assert.equal(textarea.value, '还没写完的草稿')
  assert.equal(toasts.length, 0)

  doc.activeElement = box
  textarea.value = ''
  textarea.oninput()
  doc.dispatchEvent({ type: 'visibilitychange' })
  await settle()
  assert.equal(calls.filter(call => call.path === '/api/reviews').length, reviewsBefore + 1, '无草稿回到今天页时刷新一次')
})

test('W3.3：字幕搜索返回全部命中并生成时间跳转，无字幕不提供存档重整', async () => {
  const backend = makeBackend()
  backend.exploreOverride = null
  const { doc, box, calls } = await harness({ hash: '#today', backend })
  // 直接通过阅读器打开：给 explore 提供带时间轴的字幕。
  const original = backend.handler
  backend.handler = async (call) => {
    if (call.path === '/api/explore') return {
      row: { subject: '地理', createdAt: 1700000000000, title: '经度', url: card1.url, star: false, quality: 4, qualityReasons: [], source: 'youtube', contentType: 'science' },
      readingTitle: '经度', manual: '', evidence: null, text: '正文', transcript: '[00:10] 经度在这里\n[00:20] 经度再次出现\n[01:00] 没有关键词', links: [], hash: 'h1',
    }
    return original(call)
  }
  doc.dispatchEvent({ type: 'seen:open', detail: { notePath: card1.notePath, q: '' } })
  await settle()
  assert.equal(doc.dialog.open, true)
  const search = walk(doc.reader, node => node.tag === 'input' && node.placeholder === '在字幕里找一句话')[0]
  assert.ok(search)
  search.value = '经度'
  search.oninput()
  const hits = byClass(doc.reader, 'transcript-hit')
  assert.equal(hits.length, 2, '展示全部命中')
  assert.equal(byClass(doc.reader, 'transcript-line').length, 3)
  const jumps = walk(hits[0], node => node.tag === 'a' && node.textContent.includes('跳到原片'))
  assert.equal(jumps.length, 1)
  assert.match(jumps[0].href, /[?&]t=10/)
  assert.match(doc.reader.textContent, /找到 2 处匹配/)
  assert.ok(button(hits[0], '定位字幕行'))
  const manage = byClass(doc.reader, 'fold').find(node => node.textContent.includes('整理与管理'))
  assert.ok(manage)
  assert.match(manage.textContent, /用存档重新整理/)
  // 无字幕时不显示该按钮。
  backend.handler = async (call) => {
    if (call.path === '/api/explore') return {
      row: { subject: '地理', createdAt: 1700000000000, title: '经度', url: card1.url, star: false, quality: 4, qualityReasons: [], source: 'youtube', contentType: 'science' },
      readingTitle: '经度', manual: '', evidence: null, text: '正文', transcript: '', links: [], hash: 'h1',
    }
    return original(call)
  }
  doc.dialog.close()
  doc.dispatchEvent({ type: 'seen:open', detail: { notePath: card1.notePath, q: '' } })
  await settle()
  assert.equal(walk(doc.reader, node => node.tag === 'button' && node.textContent.includes('用存档重新整理')).length, 0)
  assert.ok(walk(doc.reader, node => node.tag === 'button' && node.textContent.includes('移出知识库')).length)
})

const kdLinks = [1, 2, 3, 4, 5].map((i) => ({
  title: '相关笔记' + i,
  notePath: '视频笔记/笔记/地理/相关笔记' + i + '.md',
  subject: '地理',
  reason: '共享概念',
  url: 'https://www.youtube.com/watch?v=KdPrev0000' + i,
}))

function kdAnswer() {
  return {
    ok: true, generated: true, reused: false, dropped: 0,
    reportPath: '视频笔记/资料/对照/knowledge-diff-0123456789abcdef.md',
    items: [
      { relation: 'common', current: { noteId: 'cur-1', evidence: '当前侧的原文证据', seconds: 65 }, previous: { noteId: 'prev-1', evidence: '旧笔记的原文证据', seconds: 120 }, explanation: '两边都强调间隔重复的价值。', conditions: '仅在学习方法部分。' },
      { relation: 'addition', current: { noteId: 'cur-1', evidence: '当前侧补充', seconds: 70 }, previous: { noteId: 'prev-1', evidence: '旧笔记基础', seconds: 130 }, explanation: '当前笔记多出补充。' },
      { relation: 'disagreement', current: { noteId: 'cur-1', evidence: '当前说法', seconds: 80 }, previous: { noteId: 'prev-1', evidence: '旧说说法', seconds: 140 }, explanation: '两者说法不同。' },
      { relation: 'example', current: { noteId: 'cur-1', evidence: '当前例子', seconds: 90 }, previous: { noteId: 'prev-1', evidence: '旧例子', seconds: 150 }, explanation: '两边都举了例子。' },
    ],
  }
}

function kdBackend() {
  const backend = makeBackend()
  const original = backend.handler
  backend.kdLinks = kdLinks.map((item) => ({ ...item }))
  backend.kdResponse = kdAnswer()
  backend.kdError = ''
  backend.kdPending = null
  backend.kdCalls = 0
  backend.openCalls = 0
  backend.handler = async (call) => {
    if (call.path === '/api/explore' && call.method === 'GET') {
      return {
        row: { subject: '地理', createdAt: 1700000000000, title: '经度', url: card1.url, star: false, quality: 4, qualityReasons: [], source: 'youtube', contentType: 'science' },
        readingTitle: '经度', manual: '我之前的想法', evidence: null, text: '这是正文。', transcript: '', links: backend.kdLinks, hash: 'h1',
      }
    }
    if (call.path === '/api/knowledge-diff' && call.method === 'POST') {
      backend.kdCalls += 1
      if (backend.kdError) throw new Error(backend.kdError)
      if (backend.kdPending) return backend.kdPending
      return backend.kdResponse
    }
    if (call.path === '/api/notes/open' && call.method === 'POST') {
      backend.openCalls += 1
      return { ok: true }
    }
    return original(call)
  }
  return backend
}

async function openReader(doc) {
  doc.dispatchEvent({ type: 'seen:open', detail: { notePath: card1.notePath, q: '' } })
  await settle(6)
}

test('E4.3：知识对照面板只在可写且有相关笔记时显示，候选取前四个并默认第一篇，点击前不请求', async () => {
  const backend = kdBackend()
  const { doc, calls } = await harness({ backend })
  await openReader(doc)
  const panel = byClass(doc.reader, 'knowledge-diff-panel')[0]
  assert.ok(panel, '可写且有相关笔记时显示知识对照面板')
  assert.ok(panel.textContent.includes('知识对照'))
  assert.equal(byClass(doc.reader, 'knowledge-diff-panel').length, 1)

  const groups = doc.reader.children
  const relatedAt = groups.findIndex((node) => node.textContent.startsWith('相关笔记'))
  const panelAt = groups.indexOf(panel)
  assert.ok(relatedAt >= 0 && panelAt > relatedAt, '面板位于相关笔记之后')

  const picker = byClass(panel, 'knowledge-diff-select')[0]
  assert.ok(picker)
  assert.equal(picker.value, kdLinks[0].notePath, '下拉默认第一项相关笔记')
  assert.equal(picker.children.length, 4, '候选只取 data.links 前四个')
  assert.match(panel.textContent, /生成知识对照/)
  assert.equal(backend.kdCalls, 0, '打开阅读页不自动请求知识对照')
  assert.equal(calls.filter((call) => call.path === '/api/knowledge-diff').length, 0)

  // 只读与无相关笔记都不显示面板。
  const readOnlyRun = await harness({ backend: kdBackend(), readOnly: true })
  await openReader(readOnlyRun.doc)
  assert.equal(byClass(readOnlyRun.doc.reader, 'knowledge-diff-panel').length, 0, '只读不显示知识对照面板')

  const emptyBackend = makeBackend()
  const emptyRun = await harness({ backend: emptyBackend })
  await openReader(emptyRun.doc)
  assert.equal(byClass(emptyRun.doc.reader, 'knowledge-diff-panel').length, 0, '无相关笔记不显示知识对照面板')
})

test('E4.3：知识对照点击后请求并显示 busy，成功展示四种关系、说明、条件和双侧证据及报告按钮', async () => {
  const backend = kdBackend()
  const { doc, calls } = await harness({ backend })
  await openReader(doc)
  const panel = byClass(doc.reader, 'knowledge-diff-panel')[0]
  const picker = byClass(panel, 'knowledge-diff-select')[0]
  picker.value = kdLinks[1].notePath
  const generate = button(panel, '生成知识对照')

  let release
  backend.kdPending = new Promise((resolve) => { release = () => resolve(backend.kdResponse) })
  const pending = generate.click()
  await tick()
  assert.equal(generate.ariaBusy, 'true', '请求期间按钮 ariaBusy 为 true')
  assert.match(panel.textContent, /正在生成知识对照/)
  release()
  await pending
  await settle()

  const diffCall = findCall(calls, '/api/knowledge-diff', 'POST')
  assert.ok(diffCall)
  assert.deepEqual(diffCall.body, { notePath: card1.notePath, previousNotePath: kdLinks[1].notePath })
  assert.equal(backend.kdCalls, 1)
  assert.equal(generate.ariaBusy, 'false')
  assert.equal(calls.filter((call) => call.path === '/api/knowledge-diff').length, 1)

  const items = byClass(panel, 'knowledge-diff-item')
  assert.equal(items.length, 4)
  assert.deepEqual(items.map((item) => byClass(item, 'knowledge-diff-relation')[0].textContent), ['共同点', '补充', '分歧', '例证'])
  assert.equal(byClass(items[0], 'knowledge-diff-explanation')[0].textContent, '两边都强调间隔重复的价值。')
  assert.match(byClass(items[0], 'knowledge-diff-conditions')[0].textContent, /条件：仅在学习方法部分。/)
  assert.match(items[0].textContent, /当前侧的原文证据/)
  assert.match(items[0].textContent, /旧笔记的原文证据/)
  assert.equal(byClass(items[0], 'knowledge-diff-side').length, 2)
  const timeLinks = byClass(items[0], 'knowledge-diff-time')
  assert.equal(timeLinks.length, 2)
  assert.equal(timeLinks[0].textContent, '1:05')
  assert.equal(timeLinks[1].textContent, '2:00')
  assert.match(timeLinks[0].href, /[?&]t=65s/)
  assert.match(timeLinks[1].href, /[?&]t=120s/)

  assert.equal(backend.openCalls, 0)
  await button(panel, '打开对照报告').click()
  await settle()
  const openCall = findCall(calls, '/api/notes/open', 'POST')
  assert.ok(openCall)
  assert.deepEqual(openCall.body, { notePath: backend.kdResponse.reportPath })
  assert.equal(backend.openCalls, 1)
})

test('E4.3：知识对照无依据显示固定文案，失败显示服务端 message 并可重试', async () => {
  const backend = kdBackend()
  backend.kdResponse = { ok: true, generated: false, reason: 'no-evidence', items: [], reportPath: null, dropped: 2 }
  const { doc, calls } = await harness({ backend })
  await openReader(doc)
  let panel = byClass(doc.reader, 'knowledge-diff-panel')[0]
  await button(panel, '生成知识对照').click()
  await settle()
  assert.equal(byClass(panel, 'knowledge-diff-empty')[0].textContent, '两篇笔记没有找到两边都有原文依据的对照。')
  assert.equal(walk(panel, (node) => node.tag === 'button' && node.textContent.includes('打开对照报告')).length, 0)

  backend.kdError = '模型暂时无法生成知识对照'
  await button(panel, '生成知识对照').click()
  await settle()
  assert.equal(doc.getElementById('readerNotice').textContent, '模型暂时无法生成知识对照')
  assert.equal(byClass(panel, 'reading-error')[0].textContent, '模型暂时无法生成知识对照')
  const countAfterError = calls.filter((call) => call.path === '/api/knowledge-diff').length
  backend.kdError = ''
  backend.kdResponse = kdAnswer()
  await button(panel, '生成知识对照').click()
  await settle()
  assert.equal(calls.filter((call) => call.path === '/api/knowledge-diff').length, countAfterError + 1, '失败后可重试')
  assert.equal(byClass(panel, 'knowledge-diff-item').length, 4)
})

test('E4.3：知识对照关系中文名与秒数链接辅助函数', async () => {
  const backend = kdBackend()
  const { module } = await harness({ backend })
  assert.deepEqual(module.KNOWLEDGE_DIFF_RELATION_NAMES, { common: '共同点', addition: '补充', disagreement: '分歧', example: '例证' })
  assert.equal(module.knowledgeDiffRelationName('common'), '共同点')
  assert.equal(module.knowledgeDiffSecondsLabel(65), '1:05')
  assert.equal(module.knowledgeDiffSecondsLabel(0), '0:00')
  assert.equal(module.knowledgeDiffSecondsLabel(null), '')
  assert.match(module.knowledgeDiffTimeUrl('https://www.youtube.com/watch?v=x', 65), /[?&]t=65s$/)
  assert.match(module.knowledgeDiffTimeUrl('https://www.bilibili.com/video/BVx', 65), /[?&]t=65$/)
  assert.equal(module.knowledgeDiffTimeUrl('javascript:alert(1)', 1), '')
})

test('E4.4：知识对照面板生成前及生成后都显示「模型归纳，非事实核验」固定声明', async () => {
  const backend = kdBackend()
  const { doc } = await harness({ backend })
  await openReader(doc)
  const panel = byClass(doc.reader, 'knowledge-diff-panel')[0]
  const disclaimer = byClass(panel, 'knowledge-diff-disclaimer')[0]
  assert.ok(disclaimer, '生成前显示固定声明')
  assert.equal(disclaimer.textContent, '模型归纳，非事实核验。证据只证原文出处，不代表事实已核实。')
  assert.ok(panel.textContent.includes('模型归纳，非事实核验'))
  assert.equal(backend.kdCalls, 0, '声明不依赖生成请求')

  await button(panel, '生成知识对照').click()
  await settle()
  assert.equal(byClass(panel, 'knowledge-diff-item').length, 4)
  assert.equal(byClass(panel, 'knowledge-diff-disclaimer')[0].textContent, '模型归纳，非事实核验。证据只证原文出处，不代表事实已核实。')
  assert.ok(panel.textContent.includes('模型归纳，非事实核验'), '生成结果保留固定声明')

  const empty = kdBackend()
  empty.kdResponse = { ok: true, generated: false, reason: 'no-evidence', items: [], reportPath: null, dropped: 0 }
  const emptyRun = await harness({ backend: empty })
  await openReader(emptyRun.doc)
  const emptyPanel = byClass(emptyRun.doc.reader, 'knowledge-diff-panel')[0]
  assert.ok(emptyPanel.textContent.includes('模型归纳，非事实核验'), '无依据时也显示声明')
  await button(emptyPanel, '生成知识对照').click()
  await settle()
  assert.ok(emptyPanel.textContent.includes('模型归纳，非事实核验'), '无依据结果生成后仍保留声明')
})
