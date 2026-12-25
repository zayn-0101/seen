// 数据与恢复独立于模型表单。用户进入本页才盘点，关闭后丢弃过期响应。
export function setupStorage({ $, api, el, closeSettingsDialog }) {
  const post = (action, body) => api('/api/storage/' + action, { method: 'POST', body: JSON.stringify(body) })

  function actionPanel(action) {
    const panel = el('div', 'storage-confirm')
    const title = { enable: '启用学习档案', takeover: '在本机接管写入', handoff: '交接给其他设备' }[action]
    const start = el('button', 'button ghost', '准备' + title)
    start.type = 'button'
    const message = el('p', 'storage-note')
    panel.append(start, message)
    start.onclick = async () => {
      start.disabled = true
      message.textContent = '正在重新核对资料…'
      let offer
      try {
        offer = await post('prepare', { action })
      } catch (error) {
        start.disabled = false
        message.textContent = error.message
        return
      }
      if (!panel.isConnected) return
      const summary = el('p', '', '会先在本机独立备份并逐项校验 ' + offer.files + ' 个文件。')
      const description = {
        enable: '将在笔记库的「资料/学习记录」中新增说明、初始记录和清单。评分、重温、标记和移出记录会随库同步。原笔记和字幕保持原样。待确认材料和私密旧稿留在本机。',
        takeover: '请等全库同步完成，并核对最后记录和校验码。较旧的副本无法显示尚未同步的进度。两台离线设备的答题记录无法自动合并。',
        handoff: '交接后本机只读。等待整个笔记库同步完成后，在新设备核对校验码并接管。',
      }
      const agree = el('label', 'storage-agree')
      const check = el('input')
      check.type = 'checkbox'
      agree.append(check, el('span', '', action === 'takeover' ? '我已停用原设备的写入，确认这是最新完整副本'
        : action === 'handoff' ? '我已完成本机操作，确认停止在本机写入' : '我同意将学习进度保存到这个 Obsidian 库'))
      const submit = el('button', 'button primary', '确认' + title)
      const cancel = el('button', 'button quiet', '取消')
      submit.type = cancel.type = 'button'
      submit.disabled = true
      check.onchange = () => { submit.disabled = !check.checked }
      cancel.onclick = checkStorage
      submit.onclick = async () => {
        if (!check.checked || submit.disabled) return
        submit.disabled = cancel.disabled = check.disabled = $('checkStorage').disabled = true
        message.textContent = '正在备份、写入并校验，请保持应用运行。'
        try {
          const result = await post('confirm', { token: offer.token, confirmed: true })
          panel.replaceChildren(el('strong', '', result.mode === 'writer' ? '本机已接管写入' : '已交接，本机只读'),
            el('p', 'storage-note', '记录 ' + result.lastSeq + ' · 校验码 ' + result.code),
            el('p', 'storage-note', '本机备份保存在状态目录同级的 backups/' + result.backup))
          const refresh = el('button', 'button primary', '刷新页面')
          refresh.type = 'button'
          refresh.onclick = () => location.reload()
          panel.append(refresh)
          if (!panel.isConnected) location.reload()
        } catch (error) {
          message.textContent = error.message
          cancel.disabled = false
          cancel.textContent = '重新检查'
        } finally {
          $('checkStorage').disabled = false
        }
      }
      message.textContent = ''
      panel.replaceChildren(el('strong', '', title), summary, el('p', '', description[action]), agree, submit, cancel, message)
      panel.scrollIntoView({ block: 'nearest' })
    }
    return panel
  }

  function missingNotesPanel(missingReport) {
    const items = Array.isArray(missingReport?.missing) ? missingReport.missing : []
    const hints = {
      busy: missingReport.message || '请等当前任务完成后重新检查。',
      'note-moved': '原文可能改过名字或位置。请核对下方路径，把原文放回登记位置后重新检查。',
      'multiple-candidates': '有多份文件可能是原文，请先核对这些路径。拾影会保留登记和字幕。',
      'scan-incomplete': '暂时无法完整核对。请检查访问权限、同步状态和符号链接后重新检查。',
      'transcript-conflict': '无法确认字幕归属。请检查字幕是否被改动或替换。',
      'present-note-conflict': '笔记与登记的视频身份不一致，请核对原文和视频链接。',
      'note-has-sessions': '已有答题历史的笔记需要保留。请先从回收站或备份恢复原文。',
      'card-progress-conflict': '有些复习进度无法确认归属，登记和字幕都已保留。请从回收站或备份把含原题的笔记放回登记位置，再重新检查。',
      unregistered: '发现未登记的笔记，请先确认是否改过文件名或移动过原文。',
      'not-writer': '请在有学习档案写入权的设备上核对。',
      'pending-transaction': '上次写入尚未完成，请重启拾影恢复后再检查。',
      'read-only': '当前无法写入，请检查权限和其他正在运行的拾影实例。',
    }
    const hint = hints[missingReport?.reason] || missingReport?.message
    if (!items.length) return hint ? el('p', 'storage-note', hint) : null
    const panel = el('div', 'storage-confirm storage-missing')
    panel.append(el('strong', '', '有 ' + items.length + ' 篇登记笔记暂时找不到'))
    panel.append(el('p', 'storage-note', hint || '请先确认同步已经完成，原文也没有移到库外。只有你确实删除了原文，才需要清理登记。'))
    const ul = el('ul', 'storage-missing-list')
    for (const item of items) {
      const li = el('li', '')
      const status = item.sessionCount ? '已有 ' + item.sessionCount + ' 条答题记录'
        : item.scanComplete === false ? '核对未完成'
        : item.reason === 'transcript-conflict' ? '字幕归属待核对'
        : item.reason === 'card-progress-conflict' ? '进度待核对'
        : item.candidates?.length > 1 ? '找到多份可能的原文'
        : item.candidates?.length ? '可能已改名或移动'
        : item.canClean ? '待你确认' : '已保留'
      const trans = item.transcriptExists ? '（含对应字幕）' : ''
      li.append(el('span', 'storage-missing-title', (item.title || item.notePath) + trans),
        el('span', 'storage-missing-badge' + (item.canClean ? '' : ' warn'), status),
        el('small', 'storage-note', '登记位置　' + item.notePath))
      for (const candidate of item.candidates || []) li.append(el('small', 'storage-note', '可能位置　' + candidate))
      ul.append(li)
    }
    panel.append(ul)
    if (!missingReport.canReconcile || !missingReport.token || items.some(item => !item.canClean)) return panel
    const agree = el('label', 'storage-agree')
    const check = el('input')
    check.type = 'checkbox'
    agree.append(check, el('span', '', '我确认这 ' + items.length + ' 篇笔记已在 Obsidian 中删除，同意清理对应登记、复习标记和字幕。拾影会先备份登记和剩余字幕。'))
    const submit = el('button', 'button primary', '确认已删除，同步清理记录')
    submit.type = 'button'
    submit.disabled = true
    const message = el('p', 'storage-note')
    check.onchange = () => { submit.disabled = !check.checked }
    submit.onclick = async () => {
      if (!check.checked || submit.disabled) return
      submit.disabled = check.disabled = $('checkStorage').disabled = true
      message.textContent = '正在备份残留字幕、同步清理学习档案并重建索引…'
      try {
        const res = await post('reconcile-deleted', {
          notePaths: items.map((item) => item.notePath),
          token: missingReport.token,
          confirmed: true,
        })
        panel.replaceChildren(
          el('strong', '', '已清理 ' + (res.cleaned?.length || items.length) + ' 篇已删笔记的登记，笔记库已恢复可写'),
          el('p', 'storage-note', '清理前的登记和对应字幕已备份到本机 backups/deleted/。')
        )
        const refresh = el('button', 'button primary', '刷新页面')
        refresh.type = 'button'
        refresh.onclick = () => location.reload()
        panel.append(refresh)
      } catch (error) {
        message.textContent = error.message || '清理未完成，请重新检查。'
        agree.remove()
        submit.remove()
        const retry = el('button', 'button quiet', '重新检查')
        retry.type = 'button'
        retry.onclick = checkStorage
        panel.append(retry)
      } finally {
        $('checkStorage').disabled = false
      }
    }
    panel.append(agree, submit, message)
    return panel
  }

  function renderStorageReport({ mode, counts, issues, rehearsal, device }, missingReport = null) {
    const result = $('storageResult')
    const stored = mode === 'archive'
    const summary = rehearsal.ok ? (stored ? '学习档案校验通过' : '恢复预演通过')
      : mode === 'empty' && !issues.length ? '这里还没有学习资料' : '暂时无法完整恢复'
    const banner = el('div', 'storage-summary' + (rehearsal.ok ? ' passed' : ''))
    banner.append(el('strong', '', summary))
    if (rehearsal.ok) {
      const size = Math.ceil(rehearsal.bytes / 1024) + ' KiB'
      banner.append(el('p', '', stored
        ? device?.mode === 'writer' ? '本机可写。学习进度已保存到笔记库。' :
          device?.mode === 'reader' ? '已读回学习记录。本机只读，尚未接管写入。' : '本机暂停写入，请核对档案与设备状态。'
        : '原文与本机进度核对一致。预计新增 ' + size + '，尚未写入笔记库。'))
    }
    for (const item of issues) {
      banner.append(el('p', '', item.message + (item.count > 1 ? '（' + item.count + ' 处）' : '')))
    }
    result.replaceChildren(banner)
    const missingBox = missingNotesPanel(missingReport)
    if (missingBox) result.append(missingBox)
    if (stored && device?.code) {
      banner.append(el('p', '', '记录 ' + device.lastSeq + ' · 校验码 ' + device.code + ' · ' +
        new Date(device.updatedAt).toLocaleString('zh-CN')))
    }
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
    const download = el('button', 'button quiet', '导出核对报告')
    download.type = 'button'
    download.onclick = () => {
      const data = JSON.stringify({ mode, counts, issues, rehearsal, device }, null, 2)
      const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }))
      const link = el('a')
      link.download = '拾影-核对报告-' + Date.now() + '.json'
      link.href = url
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 10000)
    }
    result.append(download)
    if (rehearsal.ok && missingReport?.reason !== 'busy') {
      const action = { legacy: 'enable', writer: 'handoff', reader: 'takeover' }[device?.mode]
      if (action) result.append(actionPanel(action))
    }
  }

  let storageRequest = 0
  async function checkStorage() {
    const request = ++storageRequest
    $('checkStorage').disabled = true
    $('storageResult').textContent = '正在核对笔记、字幕和学习记录…'
    try {
      const [report, missingReport] = await Promise.all([
        api('/api/storage/preview'),
        api('/api/storage/missing-notes').catch(() => ({ reason: 'scan-incomplete' })),
      ])
      if (storageRequest === request) renderStorageReport(report, missingReport)
    } catch {
      if (storageRequest === request) $('storageResult').textContent = '暂时无法检查，请确认本地服务已连接后重试。'
    } finally {
      if (storageRequest === request) $('checkStorage').disabled = false
    }
  }

  $('closeStorage').addEventListener('click', closeSettingsDialog)
  $('checkStorage').addEventListener('click', checkStorage)
  $('settingsDialog').addEventListener('close', () => {
    storageRequest++
    $('storageResult').replaceChildren()
  })
  return checkStorage
}
