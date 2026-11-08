import { runInNewContext } from 'node:vm'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { tencentWatchlistCommand, tencentWatchlistFeed } from '../../src/feed-sources/wave4/d05-tencent.ts'
import { wave5E01Feeds } from '../../src/feed-sources/wave5/e01.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fixture request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function browser(count = 1) {
  const dom = new JSDOM(`<ul class="zxg-group"><li class="g_li active" data-gid="9"><span class="g_name">当前分组</span></li>
    <li class="g_li" data-gid="10"><span class="g_name">另一个分组</span></li></ul><div class="zxg-stocklist"></div>`, { url: 'https://gu.qq.com/i/' })
  onTestFinished(() => { dom.window.close() })
  const loginData = { loginType: 'qq', qq_fskey: 'private-session', qq_openid: 'fixture-openid', QQuin: '125' }
  let group = '9'
  let listener: (() => void) | undefined
  const rows: Record<string, { get: (key: string) => unknown }> = {}
  for (let index = 0; index < count; index++) {
    const values: Record<string, unknown> = { ftsymbol: `sz${String(index).padStart(6, '0')}`, name: `证券${index}`,
      latestPrice: 11, updownLimit: 1, updownExtent: 0.1, yesterdatPrice: 10, highPrice: 12, lowPrice: 10 }
    rows[String(index)] = { get: key => values[key] }
  }
  const model = { get: (key: string) => key === 'groupid' ? group : key === 'StockList' ? rows : undefined,
    on: vi.fn((_event: string, next: () => void) => { listener = next }), off: vi.fn(() => { listener = undefined }) }
  const tab = dom.window.document.querySelector<HTMLElement>('[data-gid="10"]')
  tab?.addEventListener('click', () => {
    dom.window.document.querySelector('.active')?.classList.remove('active')
    tab.classList.add('active')
    group = '10'
    listener?.()
  })
  const context = { location: dom.window.location, document: dom.window.document, loginData,
    app: { page: { views: { stock: { models: { group: model } } } } }, setTimeout, clearTimeout }
  async function evaluate<Args extends unknown[]>(callback: (...args: Args) => unknown, ...args: Args): Promise<unknown> {
    const result: unknown = runInNewContext(`(${callback.toString()})(...args)`, { ...context, args })
    return await result
  }
  const page = feedPageFixture({ evaluate, wait: vi.fn(async () => undefined) })
  return { page, rows, loginData, model }
}

const fetcher: typeof fetch = () => { throw new Error('Unexpected Tencent request') }

describe('Tencent watchlist quotes', () => {
  it('retains all securities from the native current group and their actual quote values', async () => {
    const { page } = browser(75)
    expect(await tencentWatchlistCommand.authPage.verifyActor(page)).toBe('125')
    const result = await tencentWatchlistCommand.read({ page, actor: '125', args: {}, fetch: fetcher })
    expect(result).toHaveLength(75)
    const yesterday: unknown = expect.stringContaining('昨收：10')
    expect(result).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'stock:9:sz000000', title: '当前分组 · 证券0',
      summary: '最新价：11 · 涨跌额：1 · 涨跌幅：10.00%', content: yesterday })]))
    expect(JSON.stringify(result)).not.toContain('group:')
    expect(wave5E01Feeds[0]?.commands.F6).toBe(tencentWatchlistCommand)
  })

  it('reads one explicitly selected native group and disposes its render listener', async () => {
    const { page, model } = browser()
    const result = await tencentWatchlistCommand.read({ page, actor: '125', args: { group: '10' }, fetch: fetcher })
    expect(result).toMatchObject([{ id: 'stock:10:sz000000', title: '另一个分组 · 证券0' }])
    expect(model.off).toHaveBeenCalledTimes(1)
    await expect(tencentWatchlistCommand.read({ page, actor: '125', args: { group: '42' }, fetch: fetcher }))
      .rejects.toThrow('quotes unavailable')
  })

  it('rejects another account and stock rosters that lack quote data', async () => {
    const { page, rows, loginData } = browser()
    await expect(tencentWatchlistCommand.read({ page, actor: 'other', args: {}, fetch: fetcher }))
      .rejects.toBeInstanceOf(FeedAuthRequiredError)
    rows['0'] = { get: key => key === 'ftsymbol' ? 'sh600519' : key === 'name' ? '贵州茅台' : undefined }
    await expect(tencentWatchlistCommand.read({ page, actor: '125', args: {}, fetch: fetcher })).rejects.toThrow('quotes unavailable')
    loginData.qq_fskey = ''
    expect(await tencentWatchlistCommand.authPage.verifyActor(page)).toBeNull()
  })

  it('reads the exact native security quote without requiring account credentials', async () => {
    const command = tencentWatchlistFeed.detail?.command
    if (command?.driver !== 'local') throw new Error('Missing Tencent public detail')
    const body = readFileSync(new URL('../../../../packages/workspace/feed-collector/tests/wave6/fixtures/tencent-quotes.json', import.meta.url), 'utf8')
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(body))
    const result = await command.read({ page: null, args: { article: 'https://gu.qq.com/sh600519' }, fetch })
    const quoteTime: unknown = expect.stringContaining('行情时间：20261106161458')
    expect(result).toMatchObject([{ id: 'sh600519', title: '贵州茅台', content: quoteTime }])
    expect(requestUrl(fetch.mock.calls[0]?.[0])).toBe('https://qt.gtimg.cn/utf8/?q=sh600519&fmt=json')
    expect(command.authentication).toBe('anonymous')
    expect(command.input?.pattern && new RegExp(`^${command.input.pattern}$`).test('https://gu.qq.com/sh600519')).toBe(true)
  })

  it('retains the native suspended status and refuses a mid-read account change', async () => {
    const { page, rows, loginData } = browser()
    const getter = rows['0']?.get
    if (!getter) throw new Error('Missing Tencent security fixture')
    rows['0'] = { get: key => key === 'latestPrice' ? '停牌' : getter(key) }
    const result = await tencentWatchlistCommand.read({ page, actor: '125', args: {}, fetch: fetcher })
    expect(result).toMatchObject([{ summary: '行情状态：停牌 · 涨跌额：1 · 涨跌幅：10.00%' }])
    rows['0'] = { get: (key) => { loginData.QQuin = '126'; return getter(key) } }
    await expect(tencentWatchlistCommand.read({ page, actor: '125', args: {}, fetch: fetcher })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})
