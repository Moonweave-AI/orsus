/** Shared read-only decoding of Tencent's native public security quotes. */
import type { ParsedFeedItem } from './types.ts'

const security = /^(?:sh|sz|bj)\d{6}$|^hk\d{5}$|^us[A-Za-z0-9][A-Za-z0-9._-]{0,31}$|^jj\d{6}$/
const numberText = /^-?\d+(?:\.\d+)?$/

/** Resolve a provider symbol or an exact gu.qq.com security URL.
 * @param value - Selected symbol or canonical security URL.
 * @returns Supported security symbol, or undefined for another resource.
 */
export function tencentSecuritySymbol(value: string | undefined): string | undefined {
  if (!value || value.length > 256) return undefined
  if (security.test(value)) return value
  const url = URL.parse(value)
  if (!url || url.origin !== 'https://gu.qq.com' || url.username || url.password || url.search || url.hash) return undefined
  const symbol = url.pathname.slice(1)
  return security.test(symbol) ? symbol : undefined
}

function quoteSymbol(symbol: string): string {
  if (symbol.startsWith('jj')) return `s_${symbol}`
  return symbol
}

/** Resolve Tencent's fixed JSON quote endpoint for an already validated symbol.
 * @param symbol - Security symbol validated by tencentSecuritySymbol.
 * @returns Public JSON quote URL.
 */
export function tencentQuoteUrl(symbol: string): URL {
  const url = new URL('https://qt.gtimg.cn/utf8/')
  url.searchParams.set('q', quoteSymbol(symbol))
  url.searchParams.set('fmt', 'json')
  return url
}

/** Read the matching security's current quote, rejecting absent or incomplete data.
 * @param body - Response from Tencent's JSON quote endpoint.
 * @param symbol - Exact requested security symbol.
 * @returns Security identity and full quote fields with the provider's original timestamp.
 */
export function parseTencentSecurityQuote(body: string, symbol: string): ParsedFeedItem {
  const payload: unknown = JSON.parse(body)
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid Tencent quote response')
  const values: unknown = Reflect.get(payload, quoteSymbol(symbol))
  if (!Array.isArray(values) || !values.every((value): value is string => typeof value === 'string')) throw new Error('Missing Tencent security quote')
  const title = values[1]?.trim()
  const fund = symbol.startsWith('jj')
  const fields = fund
    ? [[3, '单位净值'], [4, '累计净值'], [6, '净值变动'], [5, '净值涨跌幅 (%)']] as const
    : [[3, '最新价'], [4, '昨收'], [5, '今开'], [31, '涨跌额'], [32, '涨跌幅 (%)'], [33, '最高'], [34, '最低']] as const
  if (!title || fields.some(([index]) => !numberText.test(values[index] ?? ''))) throw new Error('Incomplete Tencent security quote')
  const timestamp = values[fund ? 2 : 30]
  if (!timestamp || !/^(?:\d{8}|\d{14}|\d{4}[-/]\d{2}[-/]\d{2} \d{2}:\d{2}:\d{2})$/.test(timestamp)) throw new Error('Missing Tencent quote time')
  const lines = [`证券：${title} (${symbol})`, `行情时间：${timestamp}`, ...fields.map(([index, label]) => `${label}：${values[index]}`)]
  return { id: symbol, title, url: `https://gu.qq.com/${symbol}`, summary: lines.slice(1, 4).join(' · '),
    content: { text: lines.join('\n'), format: 'text' } }
}
