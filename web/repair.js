// 每篇都重新读当前状态。补到字幕后，只有仍缺正文时才会继续调用模型。
export function repairSteps(item) {
  if (item.kind === 'transcript') return item.needsSummary ? ['transcript', 'summary'] : ['transcript']
  if (['summary', 'proofread', 'quality'].includes(item.kind)) return ['summary']
  return []
}

export async function repairBatch(items, { inspect, apply, stopped, progress }) {
  const results = []
  for (const item of items) {
    if (stopped()) break
    const { notePath, title } = item
    progress(title, results.length)
    try {
      let current = await inspect(notePath)
      for (const part of repairSteps(item)) {
        if (!current || !repairSteps(current).includes(part)) break
        if (part === 'summary' && current.kind === 'transcript') break
        const result = await apply(notePath, part)
        if (!result.ok) throw new Error(result.message || '未完成')
        current = await inspect(notePath)
      }
      const remaining = current && (current.kind === 'blocked' || repairSteps(current).length)
      results.push({ title, ok: !remaining, message: remaining ? current.reasons.join('、') : '已复核' })
    } catch (error) {
      results.push({ title, ok: false, message: error.message })
    }
  }
  return results
}
