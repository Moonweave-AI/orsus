/** Public Tencent security quotes for a selected security and retained search results. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedItemBody, ParsedFeedItem } from '../../types.ts'
import { parseTencentSecurityQuote, tencentQuoteUrl, tencentSecuritySymbol } from '../../tencent-quotes.ts'

const selectedQuote: FeedInputAdapter = {
  input: 'channel', flows: ['F2'], format: 'json', fixedOrigin: 'https://qt.gtimg.cn', maxRequests: 1, accept: 'application/json',
  resolve(input, flow) {
    const symbol = tencentSecuritySymbol(input)
    return flow === 'F2' && symbol ? tencentQuoteUrl(symbol) : undefined
  },
  async readFixed(url, fetcher) {
    const raw = url.searchParams.get('q')
    const symbol = raw?.startsWith('s_jj') ? raw.slice(2) : raw
    if (!symbol || !tencentSecuritySymbol(symbol) || tencentQuoteUrl(symbol).href !== url.href) throw new Error('Invalid Tencent quote request')
    const response = await fetcher(url, { headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT } })
    if (!response.ok) throw new Error(`Tencent quotes returned HTTP ${response.status}`)
    return [parseTencentSecurityQuote(await response.text(), symbol)]
  },
}

/** Selected-security subscriptions use current quotes, including the provider's quote time. */
export const newsFinanceInputs: readonly (readonly [string, FeedInputAdapter])[] = [['腾讯自选股', selectedQuote]]

function retainedSecurity(item: Pick<ParsedFeedItem, 'id' | 'url'>): string | undefined {
  const symbol = tencentSecuritySymbol(item.url)
  const savedSymbol = /^stock:[1-9]\d{0,11}:(.+)$/.exec(item.id)?.[1]
  return symbol && (item.id === symbol || savedSymbol === symbol) ? symbol : undefined
}

/** Read the exact security returned by native search or a saved watchlist. */
export const newsFinanceDetailRoutes: readonly NativeFeedDetailRoute[] = [{
  sourceName: '腾讯自选股', userAgent: DEFAULT_USER_AGENT, accept: 'application/json',
  resolve(item) {
    const symbol = retainedSecurity(item)
    return symbol ? tencentQuoteUrl(symbol) : undefined
  },
  parse(body, item): FeedItemBody | undefined {
    const symbol = retainedSecurity(item)
    if (!symbol) return undefined
    return parseTencentSecurityQuote(body, symbol).content
  },
}]
