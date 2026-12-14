import { appearanceCss, defaultAppearance, modes, parseAppearance, themes, woodlandUrl } from './themes.js'

export function setupAppearance({ $, el, api, showToast }) {
  // 开发时旧服务可能还在提供新静态文件，缺少首屏样式时先绘制默认主题。
  const style = $('appearance') || document.head.appendChild(el('style'))
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)')
  const result = $('appearanceResult')
  const panel = $('appearancePanel')
  let current = parseAppearance(style.dataset) || defaultAppearance

  function option(group, value, name) {
    const label = el('label')
    const radio = el('input')
    radio.type = 'radio'
    radio.name = group
    radio.value = value
    label.append(radio, el('span', 'option-name', name))
    return label
  }

  const modeSwitch = panel.querySelector('.mode-switch')
  for (const [id, name] of Object.entries(modes)) modeSwitch.append(option('mode', id, name))

  const list = panel.querySelector('.theme-list')
  const samples = themes.map(theme => {
    const label = option('theme', theme.id, theme.name)
    const sample = el('span', 'theme-sample')
    sample.setAttribute('aria-hidden', 'true')
    label.querySelector('.option-name').before(sample)
    if (theme.id === defaultAppearance.theme) label.append(el('span', 'default-theme', '默认'))
    const check = el('span', 'theme-check')
    check.setAttribute('aria-hidden', 'true')
    label.append(check)
    list.append(label)
    return { theme, sample }
  })

  function previewSamples() {
    const mode = current.mode === 'system' ? (systemDark.matches ? 'dark' : 'light') : current.mode
    for (const { theme, sample } of samples) {
      const palette = theme[mode]
      sample.style.setProperty('--sample-nav', palette.sidebar)
      sample.style.setProperty('--sample-text', palette.skyInk)
      sample.style.setProperty('--sample-action', palette.accent)
      sample.style.backgroundColor = palette.sky
      sample.style.backgroundImage = 'url("' + woodlandUrl(theme.id, mode) + '")'
    }
  }

  function apply(choice) {
    current = choice
    if (choice.theme !== style.dataset.theme || choice.mode !== style.dataset.mode) {
      style.textContent = appearanceCss(choice)
      Object.assign(style.dataset, choice)
    }
    for (const input of panel.querySelectorAll('input')) input.checked = choice[input.name] === input.value
    previewSamples()
  }

  const controller = appearanceController({
    initial: current,
    apply,
    save: choice => api('/api/appearance', { method: 'POST', body: JSON.stringify(choice), keepalive: true }),
    report(text, error = false) {
      result.textContent = text
      result.classList.toggle('error', error)
      if (error && (!$('settingsDialog').open || panel.hidden)) showToast('外观未能保存，已恢复上次的选择。')
    },
  })
  panel.addEventListener('change', event => {
    const { name, value } = event.target
    const choice = parseAppearance({ ...current, [name]: value })
    if (choice) controller.select(choice)
  })
  $('resetAppearance').addEventListener('click', () => controller.select(defaultAppearance))
  systemDark.addEventListener('change', previewSamples)
  return controller
}

// 页面先预览，写入串行执行。不同窗口的保存响应与事件可能乱序，只认服务端较新的选择。
export function appearanceController({ initial, apply, save, report }) {
  let saved = initial
  let revision = -1
  let readOnly = false
  let saving = false
  let pending = null
  apply(saved)
  report('自动保存到本机')

  function sync(data, version) {
    const choice = parseAppearance(data)
    if (!choice || !Number.isSafeInteger(version) || version <= revision) return
    revision = version
    const changed = choice.theme !== saved.theme || choice.mode !== saved.mode
    saved = choice
    if (changed && !saving && !readOnly) {
      apply(saved)
      report('已同步本机外观')
    }
  }

  async function select(choice) {
    apply(choice)
    if (readOnly) return
    pending = choice
    if (saving) return
    saving = true
    report('正在保存…')
    while (pending) {
      const next = pending
      pending = null
      try {
        const response = await save(next)
        sync(response.appearance, response.revision)
        if (!pending && !readOnly) {
          const newer = response.revision < revision
          if (newer) apply(saved)
          report(newer ? '已同步本机外观' : '已保存到本机')
        }
      } catch {
        if (!pending && !readOnly) {
          apply(saved)
          report('保存失败，已还原', true)
        }
      }
    }
    saving = false
  }

  return {
    select,
    sync,
    beginStream() { revision = -1 },
    setReadOnly(value) {
      if (readOnly === value) return
      readOnly = value
      pending = null
      if (!value) apply(saved)
      report(value ? '只读 · 临时预览' : '自动保存到本机')
    },
  }
}
