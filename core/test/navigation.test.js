import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setupNavigation } from '../../web/navigation.js'
import { evidenceSupplementText, findTranscriptMatches, normalizeRetestState, ratingNeedsEvidence, shouldRefreshOnVisible, transcriptTimeUrl } from '../../web/study.js'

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

test('回到前台只在今天页且无弹窗、无输入焦点、无草稿时刷新', () => {
  const safe = { visibilityState: 'visible', dialogOpen: false, view: 'today', editing: false, hasDraft: false }
  assert.equal(shouldRefreshOnVisible(safe), true)
  for (const change of [
    { visibilityState: 'hidden' }, { dialogOpen: true }, { view: 'cards' }, { editing: true }, { hasDraft: true },
  ]) assert.equal(shouldRefreshOnVisible({ ...safe, ...change }), false, JSON.stringify(change))
})

test('字幕搜索返回每一处命中，时间链接按平台生成且抖音不伪造跳转', () => {
  const text = '[00:10] 经度与经度\n[01:05] 没有关键词\n[02:00] 经度再次出现'
  const matches = findTranscriptMatches(text, '经度')
  assert.deepEqual(matches.map(m => [m.lineIndex, m.index, m.stamp, m.length]), [[0, 8, '00:10', 2], [0, 11, '00:10', 2], [2, 8, '02:00', 2]])
  assert.deepEqual(findTranscriptMatches(text, '   '), [])
  const bili = 'https://www.bilibili.com/video/BV1xx411c7mD'
  assert.equal(transcriptTimeUrl({ source: 'bilibili', url: bili }, '01:05'), bili + '?t=65')
  assert.equal(transcriptTimeUrl({ source: 'youtube', url: 'https://youtu.be/Journey0000' }, '00:10'), 'https://youtu.be/Journey0000?t=10s')
  assert.equal(transcriptTimeUrl({ source: 'douyin', url: 'https://www.douyin.com/jingxuan?modal_id=1' }, '00:10'), '')
  assert.equal(transcriptTimeUrl({ source: 'bilibili', url: bili }, ''), '')
  const supplement = evidenceSupplementText({ text: '  一句证据  ', url: bili + '?t=65' })
  assert.equal(supplement, '一句证据（原片：' + bili + '?t=65）')
  assert.equal(supplement.includes('\n'), false)
  assert.equal(evidenceSupplementText({ text: 'x'.repeat(3000), url: bili }).length, 2000)
})

test('只有忘了和模糊需要原片证据，临时复测空数据有稳定形状', () => {
  assert.equal(ratingNeedsEvidence('again'), true)
  assert.equal(ratingNeedsEvidence('hard'), true)
  for (const rating of ['easy', 'skip', 'pause', '', null]) assert.equal(ratingNeedsEvidence(rating), false)
  assert.deepEqual(normalizeRetestState(null), { count: 0, total: 0, items: [] })
  const items = [{ cardId: 'c1', rating: 'hard' }]
  assert.deepEqual(normalizeRetestState({ count: 1, total: 2, items }), { count: 1, total: 2, items })
})

test('知识库概念条目可点击，Web 打开 Obsidian 全部经 notes/open 而不生成协议直链', () => {
  const app = readFileSync(new URL('../../web/app.js', import.meta.url), 'utf8')
  const study = readFileSync(new URL('../../web/study.js', import.meta.url), 'utf8')
  const markdown = readFileSync(new URL('../../web/markdown.js', import.meta.url), 'utf8')
  assert.match(app, /el\('button', 'concept-video'/)
  assert.match(app, /const openNoteInObsidian = async|async function openNoteInObsidian/)
  assert.match(app, /api\('\/api\/notes\/open', \{ method: 'POST'/, '打开笔记应调用服务端校验接口')
  assert.match(app, /openNote: openNoteInObsidian/)
  assert.match(study, /post\('notes\/open', \{ notePath \}\)/)
  assert.doesNotMatch(app, /obsidianUrl\(|href=['\"]obsidian:\/\//)
  assert.doesNotMatch(study, /href\s*=\s*['\"]obsidian:\/\//)
  assert.doesNotMatch(markdown, /href\s*=\s*['\"]obsidian:\/\//)
  assert.match(markdown, /note-wiki/)
})
