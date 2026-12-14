import test from 'node:test'
import assert from 'node:assert/strict'
import { appearanceController } from '../../web/appearance.js'
import { appearanceCss, colorWoodland, defaultAppearance, menuAppearance, parseAppearance, themes } from '../../web/themes.js'

function luminance(hex) {
  const [r, g, b] = hex.slice(1).match(/../g).map(channel => {
    const n = parseInt(channel, 16) / 255
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a, b) {
  const x = luminance(a), y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

test('内置主题具有完整的浅深色，正文、辅助文字、操作和主要边界保持对比度', () => {
  assert.equal(new Set(themes.map(item => item.id)).size, themes.length)
  assert.deepEqual(parseAppearance(defaultAppearance), { theme: 'grove', mode: 'system' })
  for (const theme of themes) for (const mode of ['light', 'dark']) {
    const colors = theme[mode]
    assert.deepEqual(Object.keys(colors).sort(), Object.keys(themes[0].light).sort())
    for (const color of Object.values(colors)) assert.match(color, /^#[0-9a-f]{6}$/i)
    function check(text, surfaces, minimum = 4.5) {
      for (const surface of surfaces) {
        const ratio = contrast(colors[text], colors[surface])
        assert.ok(ratio >= minimum, [theme.id, mode, text, surface, ratio].join(' '))
      }
    }
    for (const name of ['ink', 'muted', 'faint', 'accentInk']) check(name, ['bg', 'surface', 'surfaceSoft'])
    check('sidebarInk', ['sidebar'])
    check('sidebarMuted', ['sidebar'])
    check('pickedInk', ['picked'])
    check('skyInk', ['sky'])
    check('skyMuted', ['sky'])
    check('onAccent', ['accent'])
    check('lineStrong', ['surface', 'bg'], 3)
    check('mark', ['picked'], 3)
    check('accent', ['sky', 'surface', 'bg'], 3)
  }
})

test('明暗模式独立于主题，网页首屏、插画和菜单栏使用同一组颜色', () => {
  for (const { id: theme, light, dark } of themes) {
    const system = { theme, mode: 'system' }
    const css = appearanceCss(system)
    assert.ok(css.includes('@media (prefers-color-scheme: dark)'))
    const menu = menuAppearance(system)
    for (const [mode, colors] of Object.entries({ light, dark })) {
      const choice = { theme, mode }
      const forced = appearanceCss(choice)
      assert.ok(css.includes(forced))
      assert.ok(forced.includes('color-scheme:' + mode))
      assert.ok(forced.includes('--bg:' + colors.bg))
      assert.ok(forced.includes('woodland.svg?theme=' + theme + '&mode=' + mode))
      assert.ok(!forced.includes('@media'))
      assert.ok(colorWoodland('<svg />', choice).includes('--sun:' + colors.sun))
      for (const [key, value] of Object.entries(menu[mode])) assert.equal(value, colors[key])
    }
  }
})

test('未知主题、异常明暗值和额外字段不会拼进页面和 SVG', () => {
  for (const value of [null, {}, { theme: 'grove', mode: 'toString' }, { theme: 'grove', mode: ['dark'] },
    { theme: '"><style>', mode: 'light' }, { theme: 'indigo', mode: '</style>' }]) {
    assert.equal(parseAppearance(value), null)
    assert.equal(appearanceCss(value), appearanceCss(defaultAppearance))
    assert.equal(colorWoodland('<svg />', value), '<svg />')
  }
  assert.deepEqual(parseAppearance({ ...defaultAppearance, started: true }), defaultAppearance)
})

function controller() {
  const requests = []
  let displayed, message
  const control = appearanceController({
    initial: defaultAppearance,
    apply: choice => { displayed = choice },
    report: text => { message = text },
    save: choice => new Promise((resolve, reject) => requests.push({ choice, resolve, reject })),
  })
  return { ...control, requests, current: () => displayed, message: () => message }
}

test('外观先预览，连选只补存最后一项，迟到的本地响应不能压过另一窗口的新选择', async () => {
  const c = controller()
  const first = { theme: 'pine', mode: 'system' }
  const last = { theme: 'plum', mode: 'dark' }
  const other = { theme: 'walnut', mode: 'light' }
  const finished = c.select(first)
  c.select({ ...first, mode: 'dark' })
  c.select(last)
  assert.deepEqual(c.current(), last)
  assert.equal(c.requests.length, 1)
  c.requests[0].resolve({ appearance: first, revision: 1 })
  await Promise.resolve()
  assert.deepEqual(c.requests.map(item => item.choice), [first, last])
  c.sync(other, 3)
  c.requests[1].resolve({ appearance: last, revision: 2 })
  await finished
  c.sync(first, 1)
  assert.deepEqual(c.current(), other)
  c.beginStream()
  c.sync(first, 0)
  assert.deepEqual(c.current(), first)
})

test('只读时只预览，保存失败时恢复最后保存的选择', async () => {
  const c = controller()
  const preview = { theme: 'indigo', mode: 'dark' }
  c.setReadOnly(true)
  await c.select(preview)
  assert.deepEqual(c.current(), preview)
  assert.equal(c.requests.length, 0)
  c.setReadOnly(false)
  assert.deepEqual(c.current(), defaultAppearance)
  const finished = c.select(preview)
  c.requests[0].reject(new Error('写入失败'))
  await finished
  assert.deepEqual(c.current(), defaultAppearance)
  assert.match(c.message(), /失败/)
})
