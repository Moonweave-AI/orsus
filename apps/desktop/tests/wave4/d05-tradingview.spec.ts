import { afterEach, describe, expect, it, vi } from 'vitest'
import { feedPageFixture } from '../feed-page-fixture.ts'
import { feedPageActorKey, FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { tradingViewIndicatorFavorites } from '../../src/feed-sources/wave4/d05-tradingview.ts'

const origin = 'https://www.tradingview.com'
const pine = 'https://pine-facade.tradingview.com/pine-facade/translate/'
const command = tradingViewIndicatorFavorites.commands.F6
if (command?.driver !== 'local' || !command.authPage) throw new Error('Expected the TradingView favorites reader')
const { read, authPage } = command
const detail = tradingViewIndicatorFavorites.detail?.command
if (detail?.driver !== 'local') throw new Error('Expected the TradingView saved script reader')
const following = tradingViewIndicatorFavorites.commands.F2
if (following?.driver !== 'local') throw new Error('Expected the TradingView Following reader')
const noFetch: typeof fetch = () => { throw new Error('Unexpected direct TradingView request') }

function browser(raw: string | undefined, keys: string[] = []) {
  const getValue = vi.fn(() => raw)
  vi.stubGlobal('location', new URL('/chart/', origin))
  vi.stubGlobal('is_authenticated', true)
  vi.stubGlobal('user', { id: 123 })
  vi.stubGlobal('TVSettings', { getValue, keys: () => keys })
  function evaluate<T>(fn: string): Promise<T>
  function evaluate<Args extends unknown[], T>(fn: (...args: Args) => T | Promise<T>, ...args: Args): Promise<Awaited<T>>
  async function evaluate<Args extends unknown[], T>(fn: string | ((...args: Args) => T | Promise<T>), ...args: Args): Promise<Awaited<T>> {
    if (typeof fn !== 'function') throw new Error('Expected chart evaluator')
    return await fn(...args)
  }
  return { page: feedPageFixture({ evaluate }), getValue }
}

function definition(id: string, description: string) {
  return Response.json({ success: true, result: {
    metaInfo: { scriptIdPart: id, description, shortDescription: description },
    ilTemplate: 'private compiled script data',
  } })
}

afterEach(() => vi.unstubAllGlobals())

describe('TradingView Community Hub Following', () => {
  const path = '/api/v2/user/onsite_notifications/'
  const publication = {
    name: 'Followed idea', description: 'Public discussion', image_url: 'XmCy7Qaj',
    chart_url: `${origin}/chart/XAUUSD/XmCy7Qaj-Gold/`, is_public: true, is_visible: true, is_script: false,
  }
  const event = { time: '2026-11-06T12:00:00Z', payload: publication }

  it('keeps visible native idea and script updates, deduplicated across the native continuation', async () => {
    const { page } = browser('[]')
    const script = { payload: {
      ...publication, image_url: 'abcdefgh', is_script: true,
      name: 'Followed script', chart_url: '/script/abcdefgh-Example/', date_timestamp: 1793966400,
    } }
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ results: [event, { payload: { ...publication, is_visible: false } },
        { payload: { ...publication, chart_url: 'https://other.test/chart/XAUUSD/XmCy7Qaj-Gold/' } }],
      next: path + '?page=2&type=following' }))
      .mockResolvedValueOnce(Response.json({ results: [event, script], next: null }))
    const rows = await following.read({ page, args: {}, fetch: noFetch, sessionFetch })
    expect(rows).toEqual([
      { id: publication.image_url, title: publication.name, url: publication.chart_url, summary: publication.description, publishedAt: '2026-11-06T12:00:00.000Z' },
      { id: 'abcdefgh', title: 'Followed script', url: origin + '/script/abcdefgh-Example/', summary: publication.description, publishedAt: '2026-11-06T12:00:00.000Z' },
    ])
    expect(sessionFetch.mock.calls.map(([url]) => (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url))).toEqual([
      origin + path + '?type=following', origin + path + '?page=2&type=following',
    ])
  })

  it('rejects guest, foreign continuation, and a replaced owner', async () => {
    const { page } = browser('[]')
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ code: 'login_required' }, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ results: [event], next: 'https://other.test' + path + '?type=following' }))
      .mockImplementationOnce(async () => {
        vi.stubGlobal('user', { id: 456 })
        return Response.json({ results: [event], next: null })
      })
    const context = { page, args: {}, fetch: noFetch, sessionFetch }
    await expect(following.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(following.read(context)).rejects.toThrow('Invalid TradingView Following page')
    await expect(following.read(context)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(sessionFetch).toHaveBeenCalledTimes(3)
  })
})

describe('TradingView chart indicator favorites', () => {
  it('reads the favorite setting, retains Pine metadata in saved order, and ignores local chart tools', async () => {
    const { page, getValue } = browser(JSON.stringify(['STD;RSI', 'PUB;example', 'STD;RSI', 'VisibleRange@tv-basicstudies']))
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(definition('STD;RSI', 'Relative Strength Index'))
      .mockResolvedValueOnce(definition('PUB;example', 'Community Indicator'))
    await expect(read({ page, args: {}, fetch: noFetch, sessionFetch })).resolves.toEqual([
      { id: 'STD;RSI', title: 'Relative Strength Index' },
      { id: 'PUB;example', title: 'Community Indicator' },
    ])
    expect(getValue).toHaveBeenCalledWith('studyMarket.favorites')
    expect(sessionFetch.mock.calls.map(([url]) => url)).toEqual([`${pine}STD;RSI/last`, `${pine}PUB;example/last`])
  })

  it('separates the provider account from signed-out and account-switch states', async () => {
    const { page } = browser('[]')
    const first = await feedPageActorKey(tradingViewIndicatorFavorites.id, authPage, page)
    expect(first).toMatch(/^[a-f0-9]{64}$/)
    vi.stubGlobal('user', { id: 456 })
    await expect(feedPageActorKey(tradingViewIndicatorFavorites.id, authPage, page)).resolves.not.toBe(first)
    vi.stubGlobal('is_authenticated', false)
    await expect(feedPageActorKey(tradingViewIndicatorFavorites.id, authPage, page)).resolves.toBeNull()
    const sessionFetch = vi.fn<typeof fetch>()
    await expect(read({ page, args: {}, fetch: noFetch, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(sessionFetch).not.toHaveBeenCalled()
  })

  it('distinguishes an initialized chart without favorites from missing settings and a denied metadata request', async () => {
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 403 }))
    const fetchArgs = { args: {}, fetch: noFetch, sessionFetch }
    await expect(read({ ...fetchArgs, ...browser(undefined, ['chart.favoriteTimeframes']) })).resolves.toEqual([])
    await expect(read({ ...fetchArgs, ...browser(undefined) })).rejects.toThrow('favorites unavailable')
    await expect(read({ ...fetchArgs, ...browser('["STD;RSI"]') })).rejects.toThrow('indicator unavailable')
  })

  it('bounds metadata requests and rejects a response with a different script identity', async () => {
    const ids = Array.from({ length: 35 }, (_, i) => `PUB;script-${i}`)
    const { page } = browser(JSON.stringify(ids))
    const sessionFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
      const id = (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).slice(pine.length, -'/last'.length)
      return definition(id, id)
    })
    await expect(read({ page, args: { limit: 12 }, fetch: noFetch, sessionFetch })).resolves.toHaveLength(12)
    expect(sessionFetch).toHaveBeenCalledTimes(12)
    await expect(read({ page, args: { limit: 40 }, fetch: noFetch, sessionFetch })).resolves.toHaveLength(30)
    sessionFetch.mockResolvedValueOnce(definition('PUB;different', 'Wrong indicator'))
    await expect(read({ page, args: {}, fetch: noFetch, sessionFetch })).rejects.toThrow('metadata')
  })

  it('opens open-source favorite indicators through the Pine access and source operations', async () => {
    const id = 'PUB;AU0jgf9NBkHO4Bh9M81thNiqJWtH9PTi'
    const otherFavorites = Array.from({ length: 31 }, (_, index) => `PUB;other-${index}`)
    const { page } = browser(JSON.stringify([...otherFavorites, id]))
    const sessionFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(true))
      .mockResolvedValueOnce(Response.json({ scriptAccess: 'open_no_auth', scriptName: 'Community indicator', source: '//@version=6\nindicator("Fixture")' }))
      .mockResolvedValueOnce(Response.json(false))
    const context = { page, args: { script: id }, fetch: noFetch, sessionFetch }
    await expect(detail.read(context)).resolves.toEqual([{
      id, title: 'Community indicator', content: '//@version=6\nindicator("Fixture")',
    }])
    expect(sessionFetch.mock.calls.map(([url]) => url)).toEqual([
      'https://pine-facade.tradingview.com/pine-facade/is_auth_to_get/PUB%3BAU0jgf9NBkHO4Bh9M81thNiqJWtH9PTi/last',
      'https://pine-facade.tradingview.com/pine-facade/get/PUB%3BAU0jgf9NBkHO4Bh9M81thNiqJWtH9PTi/last?no_4xx=false',
    ])
    await expect(detail.read(context)).resolves.toEqual([])
    await expect(detail.read({ ...context, args: { script: 'PUB;unsaved' } })).resolves.toEqual([])
    expect(sessionFetch).toHaveBeenCalledTimes(3)
  })
})
