/**
 * 粗略的 token 估算：中英混排的 CJK 感知公式。
 *
 * 校准依据：本机实测 127 个工具的 schema 共 103,101 字符；用这条公式得 31,574，
 * 与第一步真实 usage（63 个工具 ≈ 13.9k 估算 vs ≈15k 实际）误差约 7%。
 * 只用于「让用户看见量级」，不要当成账单。
 */
const CJK = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/g

export function cjkChars(text) {
  return (String(text).match(CJK) || []).length
}

export function estimateTokens(text) {
  const source = String(text)
  const cjk = cjkChars(source)
  return Math.round(cjk / 1.6 + (source.length - cjk) / 3.6)
}

/** 把工具 schema（{name, description, parameters}）折算成 token。 */
export function toolTokens(tool) {
  if (!tool) return 0
  return estimateTokens(JSON.stringify(tool))
}

export function formatTokens(value) {
  const n = Number(value) || 0
  if (n >= 1000) return (n / 1000).toFixed(1) + 'k'
  return String(Math.round(n))
}
