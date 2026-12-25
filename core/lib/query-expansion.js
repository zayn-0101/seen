/**
 * 只放高置信度、可审计的本地问法扩展。
 *
 * 扩展词只参与全文候选排序。原问题的直接词命中始终占主导，字幕定位和
 * 证据接口不会读取这里的扩展词，因此不会把语义推测包装成原话证据。
 */

const LOCAL_RULES = Object.freeze([
  Object.freeze({ id: 'mitigate-risk', trigger: '缓解', additions: Object.freeze(['降低风险']) }),
])

const TRIGGERS = new Set(LOCAL_RULES.map((rule) => rule.trigger))

function uniqueTerms(values) {
  return [...new Set((values || []).map((value) => String(value ?? '').trim().toLowerCase()).filter(Boolean))]
}

/**
 * 返回原始词和有限扩展词。没有实质锚点时不扩展，避免「怎么缓解」这类
 * 过于宽泛的问法单凭一个动作词扫出整库。
 */
export function expandQueryTerms(query, terms = []) {
  const originalTerms = uniqueTerms(terms)
  const text = String(query ?? '').trim().toLowerCase()
  const anchorTerms = originalTerms.filter((term) => !TRIGGERS.has(term))
  if (!text || anchorTerms.length === 0) return { originalTerms, expandedTerms: [], terms: originalTerms }

  const expandedTerms = []
  for (const rule of LOCAL_RULES) {
    if (!originalTerms.includes(rule.trigger) || !text.includes(rule.trigger)) continue
    if (originalTerms.some((term) => term !== rule.trigger && term.includes(rule.trigger) && text.includes(term))) continue
    for (const term of rule.additions) {
      if (!originalTerms.includes(term) && !expandedTerms.includes(term)) expandedTerms.push(term)
    }
  }
  return { originalTerms, expandedTerms, terms: [...originalTerms, ...expandedTerms] }
}

export const LOCAL_QUERY_EXPANSION_RULES = LOCAL_RULES
