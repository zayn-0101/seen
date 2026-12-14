// 每次打开笔记时创建。题目只在展开后读取，评分只更新当前题的状态。
export function readerCards({ el, loadCards, rate, readOnly }) {
  const panel = el('details', 'fold reader-cards')
  const heading = el('summary', '', '查看和管理复习卡片')
  const count = el('span', 'fold-count')
  const list = el('div', 'reader-questions')
  const message = el('p', 'label')
  message.setAttribute('role', 'status')
  heading.append(count)
  panel.append(heading, message, list)

  function question(card, index) {
    const item = el('details', 'reader-question')
    const summary = el('summary')
    const number = el('span', 'question-number', String(index + 1).padStart(2, '0'))
    const state = el('span', 'question-state')
    const text = el('span', 'question-title', card.question)
    text.append(state)
    summary.append(number, text)
    const body = el('div', 'question-body')
    const record = el('span', 'label', card.attempts
      ? '答过 ' + card.attempts + ' 次，连续记住 ' + (card.streak || 0) + ' 次'
      : '尚未答过')
    const actions = el('div', 'question-actions')
    actions.append(record)
    body.append(el('p', '', card.answer), actions)
    item.append(summary, body)

    const pin = el('button', 'quiet')
    const pause = el('button', 'quiet')
    pin.type = pause.type = 'button'
    function sync() {
      state.textContent = [card.pin && '重点', card.paused && '已暂停'].filter(Boolean).join(' · ')
      pin.textContent = card.pin ? '取消重点' : '重点复习'
      pause.textContent = card.paused ? '恢复复习' : '暂停这题'
    }
    sync()
    if (readOnly()) return item
    const error = el('p', 'reading-error')
    error.setAttribute('role', 'alert')
    actions.append(pin, pause)
    body.append(error)
    let saving = false
    async function change(rating) {
      if (saving || readOnly()) return
      saving = true
      error.textContent = ''
      // 正在操作的按钮保持焦点，防止双击或两个操作共用同一个旧 revision。
      for (const button of [pin, pause]) button.setAttribute('aria-disabled', 'true')
      try {
        const { result } = await rate(card, rating)
        Object.assign(card, result)
        sync()
      } catch (e) {
        error.textContent = e.message
      } finally {
        saving = false
        for (const button of [pin, pause]) button.removeAttribute('aria-disabled')
      }
    }
    pin.onclick = () => change(card.pin ? 'unpin' : 'pin')
    pause.onclick = () => change(card.paused ? 'resume' : 'pause')
    return item
  }

  let loaded = false
  panel.ontoggle = async () => {
    if (!panel.open || loaded) return
    loaded = true
    message.className = 'label'
    message.textContent = '正在读取复习卡片…'
    try {
      const { cards } = await loadCards()
      list.replaceChildren(...cards.map(question))
      count.textContent = cards.length + ' 张'
      message.textContent = cards.length ? (readOnly() ? '只读浏览' : '') : '还没有可用的问答。'
    } catch (e) {
      loaded = false
      message.className = 'reading-error'
      message.textContent = e.message + '。收起后再次展开可重试。'
    }
  }
  return panel
}
