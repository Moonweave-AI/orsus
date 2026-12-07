import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import Storage from '@moonweaveai/cantilune-storage'
import { DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import { describe, expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../../credentials/credentials/tests/memory.ts'
import { MemoryStorageBackend } from '../../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import FeedController from '../../src/index.ts'
import { getInputAdapter } from '../../src/input-routes.ts'
import { blockworksMarketCapRanking, blockworksPublicReportDetails, wave4D11FinanceInputs } from '../../src/platform-batches/wave4/d11-finance.ts'

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string {
  if (input === undefined) throw new Error('Missing fixture request')
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

const messari = new Map(wave4D11FinanceInputs).get('Messari')!
const slug = 'carlos-gonzalez-campo'
const etherfi = {
  id: '6a913939-3161-4497-bd0b-0331d5c19822', title: 'EtherFi: Banking on Growth', slug: 'etherfi-banking-on-growth',
  publishDate: '2026-10-28T16:18:01.661Z', subscriptionTier: 'ENTERPRISE', hook: 'Entitled report preview',
  authors: [{ id: '977e1664-88fc-57aa-aa41-8fc3d476b504', slug }],
}
const native = { ...etherfi, id: '88e5f1e0-f705-575b-9481-26cb5310ccdc', title: 'Native: Scaling Tokenized Equity Markets',
  slug: 'native-scaling-tokenized-equity-markets', publishDate: '2026-09-21T11:00:00Z', subscriptionTier: 'NONE' }

describe('Messari project market-cap ranking in Blockworks Intel', () => {
  const rows = [
    { ENTITY: { id: '1e31218a-e44e-4285-820c-8282ee222035', name: 'Bitcoin', primary_project_id: '9793eae6-f374-46b4-8764-c2d224429791',
      primary_project_slug: 'bitcoin', symbol: 'BTC' }, circulatingMarketcap: 1519563316072 },
    { ENTITY: { id: '21c795f5-1bfd-40c3-858e-e9d7e820c6d0', name: 'Ethereum', primary_project_id: '263d8b01-5a96-41f0-85d5-09687bbbf7ca',
      primary_project_slug: 'ethereum', symbol: 'ETH' }, circulatingMarketcap: 271431463924 },
  ]
  const payload = { rows, metadata: { page: 1, page_size: 20 } }

  it('rejects unsorted results, invalid project links and another page', () => {
    const parse = blockworksMarketCapRanking.parse
    if (!parse) throw new Error('Missing ranked project parser')
    expect(() => parse(JSON.stringify({ ...payload, rows: [...rows].reverse() }))).toThrow('Invalid Blockworks Intel ranked project')
    expect(() => parse(JSON.stringify({ ...payload, rows: [{ ...rows[0], ENTITY: { ...rows[0]?.ENTITY, primary_project_slug: '../bitcoin' } }] })))
      .toThrow('Invalid Blockworks Intel ranked project')
    expect(() => parse(JSON.stringify({ ...payload, metadata: { ...payload.metadata, page: 2 } })))
      .toThrow('Invalid Blockworks Intel project ranking')
  })

  it('collects the registered ranking and reads the same retained asset', async () => {
    const ctx = new Context()
    const owner = new Peer(ctx, { principal: { kind: 'owner' } })
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
      const request = new Request(target, init)
      const url = new URL(request.url)
      expect(url.origin + url.pathname).toBe('https://api.messari.io/screener/v2/asset/results')
      expect(url.searchParams.get('sort')).toBe('{"label":"circulatingMarketcap","order":"desc"}')
      expect(url.searchParams.get('pageSize')).toBe('20')
      expect(request.redirect).toBe('error')
      expect(request.headers.has('authorization')).toBe(false)
      return Response.json(payload)
    })
    try {
      await ctx.plugin(Storage)
      ctx.storage.backend.register('memory', new MemoryStorageBackend())
      const facility = new DomainFacility(ctx, { backend: 'memory' })
      ctx.storage.mount('domain', facility)
      ctx.provide('storageDomain', facility)
      await ctx.plugin(TypertRegistry)
      await ctx.plugin(MemoryCredentials)
      await ctx.plugin(FeedController, FeedController.Config({}))
      const invocation: RemoteInvocation = {
        peer: owner, request: { namespace: 'feeds', method: 'readItem', args: {} }, service: 'feedController',
        signal: new AbortController().signal, uplink: async function* () {},
      }
      const feeds = ctx.extend({ invocation }).feedController
      const source = feeds.catalog().find(entry => entry.name === 'Messari')?.id
      if (!source) throw new Error('Missing registered Messari source')
      const result = await feeds.read(source, 'F4')
      if (result.status !== 'ok') throw new Error('Missing project ranking')
      const [selected] = result.items
      if (!selected?.ref) throw new Error('Missing retained project ranking')
      expect(result.items.map(item => item.title)).toEqual(['Bitcoin', 'Ethereum'])
      expect(selected).toMatchObject({ id: rows[0]?.ENTITY.id, url: 'https://app.blockworks.com/projects/bitcoin' })
      await expect(feeds.search({ source, flow: 'F4', mode: 'collected', query: 'BTC' })).resolves
        .toMatchObject({ items: [{ ref: selected.ref, item: { id: selected.id } }] })
      await expect(feeds.readItem(selected.ref)).resolves.toMatchObject({ status: 'ok', content: { kind: 'full',
        text: 'Bitcoin\n#1 · BTC · Circulating market cap 1519563316072 USD' } })
      expect(transport).toHaveBeenCalledTimes(1)
    } finally {
      await owner.dispose()
      await ctx.fiber.dispose()
      transport.mockRestore()
    }
  })
})

describe('CoinGecko asset updates', () => {
  const adapter = getInputAdapter('CoinGecko', 'F5')
  const url = adapter?.resolve('bitcoin', 'F5')
  if (!url || !adapter?.readFixed) throw new Error('Missing CoinGecko daily price reader')
  const prices = [[Date.UTC(2025, 10, 4), 100], [Date.UTC(2025, 10, 5), 103.25], [Date.UTC(2025, 10, 5, 12), 104]]
  const caps = prices.map(([time]) => [time, 1020])
  const volumes = prices.map(([time]) => [time, 25])

  it('retains the selected asset’s UTC market rows with their USD units and excludes the trailing current quote', async () => {
    expect(url.href).toBe('https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=14&interval=daily')
    const history = 'https://www.coingecko.com/en/coins/bitcoin/historical_data'
    expect(adapter.resolve(history, 'F5')).toEqual(url)
    expect(adapter.resolve('https://www.coingecko.com/en/coins/ethereum', 'F5')?.pathname).toBe('/api/v3/coins/ethereum/market_chart')
    expect(adapter.resolve('https://example.test/en/coins/bitcoin', 'F5')).toBeUndefined()
    expect(adapter.resolve('https://docs.coingecko.com/changelog', 'F5')).toBeUndefined()
    expect(adapter.resolve('bitcoin', 'F4')).toBeUndefined()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ prices, market_caps: caps.slice().reverse(),
      total_volumes: volumes }))
    const rows = await adapter.readFixed!(url, fetcher)
    const summary = 'Price 103.25 USD · market cap 1020 USD · 24h volume 25 USD'
    expect(rows.map(item => item.id)).toEqual(['bitcoin:2025-11-05', 'bitcoin:2025-11-04'])
    expect(rows[0]).toEqual({
      id: 'bitcoin:2025-11-05', title: 'bitcoin · USD daily price · 2025-11-05', url: history,
      publishedAt: '2025-11-05T00:00:00.000Z', summary,
      content: { format: 'text', text: 'CoinGecko · bitcoin · 2025-11-05 00:00 UTC\n' + summary },
    })
    expect(fetcher).toHaveBeenCalledWith(url, { headers: { accept: 'application/json' } })
  })

  it('rejects mixed time axes, intraday series and a request outside the selected USD day interval', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ prices, market_caps: [...caps.slice(0, 2), [Date.UTC(2025, 10, 5, 13), 1020]],
        total_volumes: volumes }))
      .mockResolvedValueOnce(Response.json({
        prices: prices.slice().reverse(), market_caps: caps.slice().reverse(), total_volumes: volumes.slice().reverse(),
      }))
    await expect(adapter.readFixed!(new URL(url.href.replace('usd', 'eur')), fetcher)).rejects.toThrow('Invalid CoinGecko daily market chart selection')
    await expect(adapter.readFixed!(new URL(url.href.replace('api.coingecko.com', 'example.test')), fetcher)).rejects.toThrow('Invalid CoinGecko daily market chart selection')
    await expect(adapter.readFixed!(url, fetcher)).rejects.toThrow('Unaligned CoinGecko daily market chart')
    await expect(adapter.readFixed!(url, fetcher)).rejects.toThrow('Unexpected intraday point')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('opens the exact CoinGecko daily row retained by the owner subscription', async () => {
    const ctx = new Context()
    const owner = new Peer(ctx, { principal: { kind: 'owner' } })
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
      const request = new Request(target, init)
      expect(request.url).toBe(url.href)
      expect(request.redirect).toBe('error')
      expect(request.headers.has('x-cg-demo-api-key')).toBe(false)
      return Response.json({ prices, market_caps: caps, total_volumes: volumes })
    })
    try {
      await ctx.plugin(Storage)
      ctx.storage.backend.register('memory', new MemoryStorageBackend())
      const facility = new DomainFacility(ctx, { backend: 'memory' })
      ctx.storage.mount('domain', facility)
      ctx.provide('storageDomain', facility)
      await ctx.plugin(TypertRegistry)
      await ctx.plugin(MemoryCredentials)
      await ctx.plugin(FeedController, FeedController.Config({}))
      const invocation: RemoteInvocation = {
        peer: owner, request: { namespace: 'feeds', method: 'readItem', args: {} }, service: 'feedController',
        signal: new AbortController().signal, uplink: async function* () {},
      }
      const feeds = ctx.extend({ invocation }).feedController
      const source = feeds.catalog().find(entry => entry.name === 'CoinGecko')?.id
      if (!source) throw new Error('Missing registered CoinGecko source')
      await feeds.upsertSubscription({ source, flow: 'F5', resource: 'bitcoin', enabled: true })
      const ref = await vi.waitFor(async () => {
        const result = await feeds.search({ source, flow: 'F5', mode: 'collected', query: '2025-11-05' })
        if (result.status !== 'ok' || !result.items[0]) throw new Error('Missing retained daily price')
        expect(result.items.map(hit => hit.item.id)).toEqual(['bitcoin:2025-11-05'])
        return result.items[0].ref
      })
      await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', content: { kind: 'full',
        text: 'CoinGecko · bitcoin · 2025-11-05 00:00 UTC\nPrice 103.25 USD · market cap 1020 USD · 24h volume 25 USD' } })
      expect(transport).toHaveBeenCalledTimes(1)
    } finally {
      await owner.dispose()
      await ctx.fiber.dispose()
      transport.mockRestore()
    }
  })
})

describe('Binance Square public hashtags', () => {
  const adapter = new Map(wave4D11FinanceInputs).get('Binance Square')!
  const hashtag = '#binancereopenswithdrawalsformoreassets'
  const id = '385278772730874'
  const row = { id, content: 'Selected hashtag post\nAnother paragraph', cardType: 'BUZZ_SHORT', contentStatus: 2,
    date: 1793953400, hashtagList: ['#BinanceReopensWithdrawalsForMoreAssets '], webLink: `https://www.binance.com/en/square/post/${id}` }
  const envelope = (data: object) => Response.json({ code: '000000', success: true, data })

  it('returns only dated native posts from the selected hashtag', async () => {
    const url = adapter.resolve('https://www.binance.com/en/square/hashtag/BinanceReopensWithdrawalsForMoreAssets', 'F3')!
    expect(url.searchParams.get('hashtag')).toBe(hashtag)
    expect(url.searchParams.get('orderBy')).toBe('LATEST')
    expect(adapter.resolve('https://other.example/en/square/hashtag/Bitcoin', 'F3')).toBeUndefined()
    expect(adapter.resolve('https://www.binance.com/en/square/hashtag/%00', 'F3')).toBeUndefined()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(envelope({
      hashtag: { hashtag }, existInAnyLanguage: true, feedData: [
        { ...row, hashtagList: ['#wrong'] }, row, row, { ...row, webLink: `https://other.example/${id}` },
      ],
    }))
    await expect(adapter.readFixed!(url, fetcher)).resolves.toEqual([{
      id, title: 'Selected hashtag post', url: row.webLink, publishedAt: new Date(1793953400 * 1000).toISOString(),
    }])
  })

  it('distinguishes a provider-confirmed missing hashtag from unrelated or blocked responses', async () => {
    const url = adapter.resolve(hashtag, 'F3')!
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(envelope({ hashtag: null, existInAnyLanguage: false, feedData: [] }))
      .mockResolvedValueOnce(envelope({ hashtag: { hashtag: '#wrong' }, feedData: [row] }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
    await expect(adapter.readFixed!(url, fetcher)).resolves.toEqual([])
    await expect(adapter.readFixed!(url, fetcher)).rejects.toThrow('Unexpected Binance Square hashtag')
    await expect(adapter.readFixed!(url, fetcher)).rejects.toThrow('HTTP 202')
  })
})

describe('Messari reports in Blockworks Intel', () => {
  it('reads two bounded author pages and emits public metadata without previews', async () => {
    const url = messari.resolve(` ${slug} `, 'F5')!
    expect(url.href).toBe(`https://app.blockworks.com/api/research/author-articles?authorSlug=${slug}&from=0&pageSize=10`)
    expect(messari.resolve(`https://other.example/${slug}`, 'F5')).toBeUndefined()
    expect(messari.resolve(slug, 'F4')).toBeUndefined()
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ articles: [etherfi], hasNextPage: true }))
      .mockResolvedValueOnce(Response.json({ articles: [etherfi, native], hasNextPage: true }))
    await expect(messari.readFixed!(url, fetcher)).resolves.toEqual([
      { id: etherfi.id, title: etherfi.title, url: `https://app.blockworks.com/report/${etherfi.slug}`, publishedAt: '2026-10-28T16:18:01.661Z' },
      { id: native.id, title: native.title, url: `https://app.blockworks.com/report/${native.slug}`, publishedAt: '2026-09-21T11:00:00.000Z' },
    ])
    expect(fetcher.mock.calls.map(([target]) => new URL(requestUrl(target)).searchParams.get('from'))).toEqual(['0', '10'])
  })

  it('keeps explicit empty author results separate from unrelated, failed and unauthorized responses', async () => {
    const url = messari.resolve(slug, 'F5')!
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ articles: [], hasNextPage: false }))
      .mockResolvedValueOnce(Response.json({ articles: [{ ...etherfi, authors: [{ slug: 'another-author' }] }], hasNextPage: false }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
    await expect(messari.readFixed!(url, fetcher)).resolves.toEqual([])
    await expect(messari.readFixed!(url, fetcher)).rejects.toThrow('No matching Blockworks Intel report metadata')
    await expect(messari.readFixed!(url, fetcher)).rejects.toThrow('HTTP 403')
  })

  it('opens the report body only for the same canonical free report', () => {
    const details = blockworksPublicReportDetails
    const url = `https://app.blockworks.com/report/${native.slug}`
    const item = { id: native.id, title: native.title, url }
    const article = {
      id: native.id, canonicalUrl: url, type: 'strapi_article', subscriptionTier: 'NONE', content: [
        { _type: 'block', style: 'h2', children: [{ _type: 'span', text: 'Introduction' }] },
        { _type: 'block', children: [{ _type: 'span', text: 'Public ' }, { _type: 'span', text: 'report paragraph.' }] },
        { _type: 'image', alt: 'Report illustration' },
      ],
    }
    expect(details.resolve(item, 'F5')?.href).toBe(`https://app.blockworks.com/api/research/articles/${native.slug}`)
    expect(details.resolve({ ...item, url: 'https://unrelated.example/report/native' }, 'F5')).toBeUndefined()
    expect(details.resolve(item, 'F4')).toBeUndefined()
    expect(details.parse(JSON.stringify(article), item)).toEqual({ text: 'Introduction\n\nPublic report paragraph.', format: 'text' })
    expect(details.parse(JSON.stringify({ ...article, id: etherfi.id }), item)).toBeUndefined()
    expect(details.parse(JSON.stringify({ ...article, subscriptionTier: 'ENTERPRISE', contentPreview: article.content }), item)).toBeUndefined()
  })
})
