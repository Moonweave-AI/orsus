import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { newsFinanceDetailRoutes, newsFinanceInputs } from '../../src/platform-batches/wave6/news_finance.ts'
import { parseTencentSecurityQuote, tencentQuoteUrl, tencentSecuritySymbol } from '../../src/tencent-quotes.ts'

// Public response recorded 2026-11-07 from https://qt.gtimg.cn/utf8/?q=sh600519,hk00700,usAAPL,s_jj000001&fmt=json
const body = readFileSync(new URL('./fixtures/tencent-quotes.json', import.meta.url), 'utf8')

describe('Tencent public security quotes', () => {
  it('reads stock, Hong Kong, US and fund quote fields using their native timestamps', () => {
    const cases: readonly (readonly [symbol: string, name: string, stamp: string])[] = [
      ['sh600519', '贵州茅台', '20261106161458'],
      ['hk00700', '腾讯控股', '2026/11/06 16:08:54'],
      ['usAAPL', '苹果', '2026-11-06 16:00:01'],
      ['jj000001', '华夏成长混合', '20261106'],
    ]
    for (const [symbol, name, stamp] of cases) {
      const item = parseTencentSecurityQuote(body, symbol)
      expect(item.id).toBe(symbol)
      expect(item.title).toBe(name)
      expect(item.content?.text).toContain(`行情时间：${stamp}`)
      expect(item.content?.text).toContain(symbol.startsWith('jj') ? '单位净值：' : '涨跌额：')
    }
  })

  it('subscribes to one selected security through the fixed native quote endpoint', async () => {
    const input = newsFinanceInputs[0]?.[1]
    if (!input?.readFixed) throw new Error('Missing selected Tencent quote reader')
    const url = input.resolve('https://gu.qq.com/sh600519', 'F2')
    if (!url) throw new Error('Missing selected Tencent quote URL')
    expect(url.href).toBe('https://qt.gtimg.cn/utf8/?q=sh600519&fmt=json')
    const fetcher = vi.fn<typeof fetch>(async () => new Response(body))
    const items = await input.readFixed(url, fetcher)
    expect(items[0]?.content?.text).toContain('最新价：1453.00')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(input.resolve('sh600519', 'F6')).toBeUndefined()
    expect(tencentSecuritySymbol('https://gu.qq.com@outside.example/sh600519')).toBeUndefined()
    expect(tencentSecuritySymbol('https://gu.qq.com/sh600519?other=1')).toBeUndefined()
    expect(tencentQuoteUrl('jj000001').searchParams.get('q')).toBe('s_jj000001')
  })

  it('matches retained search and watchlist identities and rejects a different quote or provider error', () => {
    const route = newsFinanceDetailRoutes[0]
    if (!route) throw new Error('Missing Tencent quote detail')
    const stock = { id: 'stock:9:sh600519', title: '当前分组 · 贵州茅台', url: 'https://gu.qq.com/sh600519' }
    expect(route.resolve(stock, 'F2')?.href).toBe('https://qt.gtimg.cn/utf8/?q=sh600519&fmt=json')
    expect(route.parse(body, stock)?.text).toContain('涨跌幅 (%)：0.07')
    expect(route.resolve({ ...stock, id: 'sz000001' }, 'F2')).toBeUndefined()
    expect(route.resolve({ ...stock, id: 'stock:9:sh600519:extra' }, 'F2')).toBeUndefined()
    expect(route.parse(body, { ...stock, id: 'stock:9:sz000001' })).toBeUndefined()
    expect(() => parseTencentSecurityQuote('{"pv_none_match":["1"]}', 'sh600519')).toThrow('Missing Tencent security quote')
    expect(() => parseTencentSecurityQuote('{"sh600519":["1","贵州茅台","600519"]}', 'sh600519')).toThrow('Incomplete Tencent security quote')
    expect(() => parseTencentSecurityQuote(body, 'sz000001')).toThrow('Missing Tencent security quote')
  })
})
