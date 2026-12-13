// 数据与恢复独立于模型表单。用户进入本页才盘点，关闭后丢弃过期响应。
export function setupStorage({ $, api, el, closeSettingsDialog }) {
  function renderStorageReport({ mode, counts, issues, rehearsal }) {
    const result = $('storageResult')
    const stored = mode === 'archive'
    const summary = rehearsal.ok ? (stored ? '学习档案校验通过' : '恢复预演通过')
      : mode === 'empty' && !issues.length ? '这里还没有学习资料' : '暂时无法完整恢复'
    const banner = el('div', 'storage-summary' + (rehearsal.ok ? ' passed' : ''))
    banner.append(el('strong', '', summary))
    if (rehearsal.ok) {
      const size = Math.ceil(rehearsal.bytes / 1024) + ' KiB'
      banner.append(el('p', '', stored
        ? '已从库内档案读回记录。当前保持只读，尚未接管这个库。'
        : '原文与本机进度核对一致。预计新增 ' + size + '，尚未写入笔记库。'))
    }
    for (const item of issues) {
      banner.append(el('p', '', item.message + (item.count > 1 ? '（' + item.count + ' 处）' : '')))
    }
    result.replaceChildren(banner)
    function group(title, entries) {
      const items = el('dl', 'storage-counts')
      for (const [label, value] of entries) {
        if (value === undefined) continue
        const item = el('div')
        item.append(el('dt', '', label), el('dd', '', value))
        items.append(item)
      }
      if (items.childElementCount) result.append(el('h3', '', title), items)
    }
    if (mode !== 'unavailable' || counts.files) {
      group('Obsidian 笔记库', [['视频笔记', counts.notes], ['字幕', counts.transcripts],
        ['已存回顾', counts.recaps], ['全部 Markdown', counts.files]])
    }
    if (mode === 'legacy' || stored) {
      group(stored ? '库内学习记录' : '仅本机保存的进度', [
        ['重温记录', counts.revisits], ['逐题评分', counts.sessions], ['整篇评分', counts.scheduled],
        ['已移出', counts.removed],
      ])
      if (counts.registered !== undefined && !issues.length) {
        result.append(el('p', 'storage-note', '已登记 ' + counts.registered + ' 篇，涉及 ' + counts.subjects +
          ' 个学科。可复习的 ' + counts.cards + ' 张卡片来自笔记原文。'))
      }
    }
    if (counts.matchingBackups !== undefined) {
      group('本机保留', [['可读备份', counts.backups], ['匹配本库', counts.matchingBackups],
        ['笔记旧版本', counts.versions], ['待确认材料', counts.candidates]])
    }
    const hint = mode === 'legacy' && rehearsal.ok ? '换机前请同时备份完整笔记库和本机状态目录。只复制笔记库会遗漏学习进度。'
      : '本次检查只读取资料，不会改写文件，也不会调用模型。'
    result.append(el('p', 'storage-footnote', hint))
  }

  let storageRequest = 0
  async function checkStorage() {
    const request = ++storageRequest
    $('checkStorage').disabled = true
    $('storageResult').textContent = '正在核对笔记、字幕和学习记录…'
    try {
      const report = await api('/api/storage/preview')
      if (storageRequest === request) renderStorageReport(report)
    } catch {
      if (storageRequest === request) $('storageResult').textContent = '暂时无法检查，请确认本地服务已连接后重试。'
    } finally {
      if (storageRequest === request) $('checkStorage').disabled = false
    }
  }

  function showSettingsSection(storage) {
    $('settingsForm').hidden = storage
    $('storagePanel').hidden = !storage
    $('showStorage').setAttribute('aria-pressed', String(storage))
    $('showModel').setAttribute('aria-pressed', String(!storage))
    $('settingsDialog').scrollTop = 0
    if (storage) checkStorage()
  }

  $('closeStorage').addEventListener('click', closeSettingsDialog)
  $('showStorage').addEventListener('click', () => showSettingsSection(true))
  $('showModel').addEventListener('click', () => showSettingsSection(false))
  $('checkStorage').addEventListener('click', checkStorage)
  $('settingsDialog').addEventListener('close', () => {
    storageRequest++
    $('storageResult').replaceChildren()
  })
  return showSettingsSection
}
