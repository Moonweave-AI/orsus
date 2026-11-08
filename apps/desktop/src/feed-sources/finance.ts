/** Read-only financial market and account feeds supplied by OpenCLI. */
import { defineFeedSource, type OpenCliFeedDescriptor } from '../feed-descriptor.ts'

/** Market rankings and the current account's followed and watched items. */
export const financeFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('雪球', 'https://www.xueqiu.com', {
    F2: {
      site: 'xueqiu', name: 'feed', args: {}, authentication: 'required', origin: 'https://xueqiu.com',
      authCookies: { url: 'https://xueqiu.com/v4/statuses/home_timeline.json', names: ['xq_a_token', 'u'] },
    },
    F4: { site: 'xueqiu', name: 'hot-stock', args: {}, fields: { id: 'symbol', title: 'name' } },
    F6: { site: 'xueqiu', name: 'watchlist', args: {}, fields: { id: 'symbol', title: 'name' } },
  }),
  defineFeedSource('东方财富', 'https://www.eastmoney.com', {
    F4: { site: 'eastmoney', name: 'rank', authentication: 'anonymous', args: {}, networkOrigins: ['https://push2.eastmoney.com'], maxRequests: 1, fields: { id: 'code', title: 'name' } },
  }),
  defineFeedSource('东方财富股吧', 'https://guba.eastmoney.com', {
    F4: { site: 'eastmoney', name: 'hot-rank', args: {}, authentication: 'anonymous', fields: { id: 'symbol', title: 'name' } },
  }),
  defineFeedSource('CoinGecko', 'https://www.coingecko.com', {
    F4: { site: 'coingecko', name: 'trending', authentication: 'anonymous', args: {}, networkOrigins: ['https://api.coingecko.com'], maxRequests: 1, fields: { title: 'name' } },
  }),
  defineFeedSource('DefiLlama', 'https://defillama.com', {
    F4: { site: 'defillama', name: 'protocols', authentication: 'anonymous', args: {}, networkOrigins: ['https://api.llama.fi'], maxRequests: 1, fields: { id: 'slug', title: 'name' } },
  }),
  defineFeedSource('新浪财经', 'https://finance.sina.com.cn', {
    F4: { site: 'sinafinance', name: 'stock-rank', args: {}, authentication: 'anonymous', fields: { id: 'symbol', title: 'name' } },
  }),
]
