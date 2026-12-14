import test from 'node:test'
import assert from 'node:assert/strict'
import { setupNavigation } from '../../web/navigation.js'

function link(key) {
  return {
    hash: '#' + key, textContent: key,
    setAttribute(name, value) { this[name] = value },
    removeAttribute(name) { delete this[name] },
  }
}

function navigation() {
  const main = ['today', 'cards', 'recaps', 'knowledge', 'workspace'].map(link)
  const crumb = { querySelector: () => crumb }
  const groups = [
    ['knowledge', 'explore', 'removed'],
    ['workspace', 'pending', 'repair'],
  ].map(keys => {
    const links = keys.map(link)
    return { dataset: { section: keys[0] }, querySelectorAll: () => links }
  })
  const navigate = setupNavigation({
    querySelectorAll: selector => selector === '.section-nav' ? groups : main,
    querySelector: () => crumb,
  })
  const current = links => links.filter(a => a['aria-current']).map(a => a.hash)
  return hash => {
    const route = navigate(hash)
    const visible = groups.filter(group => !group.hidden)
    return {
      route, main: current(main), crumb: crumb.hidden ? null : crumb.textContent,
      sections: visible.map(group => group.dataset.section),
      tabs: current(groups.flatMap(group => group.querySelectorAll('a'))),
    }
  }
}

test('子页面直达与组间切换只选中所属的一个主入口和一个子页', () => {
  const visit = navigation()
  for (const [key, section] of [
    ['explore', 'knowledge'], ['pending', 'workspace'], ['removed', 'knowledge'],
    ['repair', 'workspace'], ['knowledge', 'knowledge'], ['workspace', 'workspace'],
  ]) {
    assert.deepEqual(visit('#' + key), {
      route: { key, preferences: false }, main: ['#' + section], crumb: null,
      sections: [section], tabs: ['#' + key],
    })
  }
})

test('收录偏好旧链接保留自动展开，返回学习页后清除上次的子导航', () => {
  const visit = navigation()
  assert.deepEqual(visit('#preferences'), {
    route: { key: 'workspace', preferences: true }, main: ['#workspace'], crumb: null,
    sections: ['workspace'], tabs: ['#workspace'],
  })
  for (const hash of ['#cards', '#recaps', '#today', '', '#unknown', '#settings']) {
    const key = ['#cards', '#recaps'].includes(hash) ? hash.slice(1) : 'today'
    assert.deepEqual(visit(hash), {
      route: { key, preferences: false }, main: ['#' + key], crumb: key,
      sections: [], tabs: [],
    })
  }
})
