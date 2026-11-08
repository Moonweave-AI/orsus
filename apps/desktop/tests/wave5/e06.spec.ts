/** Tests for wave 5 batch e06 signed-in desktop readers. */
import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { openCliFeedDescriptors } from '../../src/feed-sources/index.ts'
import { wave5E06Feeds } from '../../src/feed-sources/wave5/e06.ts'
import { wave7JobsFeeds } from '../../src/feed-sources/wave7/jobs.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const investing = wave5E06Feeds.find(source => source.sourceName === 'Investing.com')
const investingCommand = investing?.commands.F6
if (investingCommand?.driver !== 'local' || !investingCommand.authPage) {
  throw new Error('Missing e06 signed-in readers')
}
const investingRead = investingCommand.read
const investingAuth = investingCommand.authPage

function evaluatePage<T>(fn: string | ((...args: never[]) => T | Promise<T>), ...args: never[]): Promise<T> {
  if (typeof fn !== 'function') return Promise.reject(new Error('Expected a document evaluator'))
  return Promise.resolve(runInNewContext(`(${fn.toString()})(...args)`, { args, location, document: globalThis.document }))
}

function investingPage(state: object | undefined, href = 'https://www.investing.com/') {
  const content = state
    ? `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ page: '/', props: { pageProps: { state } } })}</script>`
    : '<title>Investing.com</title>'
  const dom = new JSDOM(content, { url: href })
  vi.stubGlobal('location', dom.window.location)
  vi.stubGlobal('document', dom.window.document)
  return feedPageFixture({ evaluate: evaluatePage })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('wave 5 desktop e06', () => {
  it('merges the signed-in flows onto the existing origins', () => {
    expect(openCliFeedDescriptors.length).toBeGreaterThan(0)
    const boss = openCliFeedDescriptors.find(source => source.sourceName === 'BOSS直聘职位流')
    expect(boss?.commands.F2).toBe(wave7JobsFeeds.find(source => source.sourceName === 'BOSS直聘职位流')?.commands.F2)
    expect(boss?.commands.F2).toMatchObject({
      driver: 'local', browser: true, authentication: 'required', origin: 'https://www.zhipin.com/',
      input: { kind: 'account', argument: 'employer' }, networkOrigins: ['https://www.zhipin.com'], maxRequests: 2,
    })
    expect(investing).toMatchObject({ origin: 'https://www.investing.com', loginUrl: 'https://www.investing.com/portfolio/' })
    expect(investingCommand).toMatchObject({
      driver: 'local', browser: true, authentication: 'required', origin: 'https://www.investing.com/',
      networkOrigins: ['https://api.investing.com', 'https://endpoints.investing.com'],
    })
    expect(openCliFeedDescriptors.find(source => source.sourceName === 'BOSS直聘职位流')?.commands.F1).toBeDefined()
    expect(openCliFeedDescriptors.find(source => source.sourceName === 'Investing.com')?.commands.F2).toBeDefined()
  })

  // https://cdn.investing.com/x/_next/static/chunks/pages/_app-ee6e827556528023.js
  // GET https://api.investing.com/api/portfolio/
  // https://cdn.investing.com/x/_next/static/chunks/8530-b144d5bd3d7db16e.js opens /portfolio/?portfolioID=
  it('reads Investing.com saved watchlist and holdings instruments and rejects a signed-out portfolio response', async () => {
    const sessionFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      portfolios: [
        { id: 52, name: 'Tech', hash: 'wl-52', portfolio_type: 'watchlist', pair_ids: [6408] },
        { id: 9, name: 'Holdings', hash: 'pos-9', portfolio_type: 'position', pair_ids: [1] },
      ],
    }))
    sessionFetch.mockResolvedValueOnce(Response.json([
      { id: 6408, short_name: 'Apple', display_symbol: 'AAPL', link: '/equities/apple-computer-inc' },
      { id: 1, short_name: 'Euro US Dollar', display_symbol: 'EUR/USD', link: '/currencies/eur-usd' },
    ]))
    const page = investingPage({ authStore: { isLoggedIn: true, sessionId: 'fixture.session', user: { userId: 369 } } })
    await expect(investingAuth.verifyActor(page)).resolves.toBe('369')
    await expect(investingRead({ page, args: {}, fetch: fetch, sessionFetch })).resolves.toEqual([
      { id: 'portfolio:52:6408', title: 'Tech · Apple (AAPL)', url: 'https://www.investing.com/equities/apple-computer-inc' },
      { id: 'portfolio:9:1', title: 'Holdings · Euro US Dollar (EUR/USD)', url: 'https://www.investing.com/currencies/eur-usd' },
    ])
    expect(sessionFetch).toHaveBeenNthCalledWith(1, 'https://api.investing.com/api/portfolio/', {
      headers: { accept: 'application/json', 'domain-id': '1', 'ses-id': 'fixture.session' },
    })

    sessionFetch.mockClear()
    const signedOut = investingPage({ authStore: { isLoggedIn: false, sessionId: '', user: { userId: 0 } } })
    await expect(investingAuth.verifyActor(signedOut)).resolves.toBeNull()
    await expect(investingRead({ page: signedOut, args: {}, fetch: fetch, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    expect(sessionFetch).not.toHaveBeenCalled()
    investingPage({ authStore: { isLoggedIn: true, sessionId: 'fixture.session', user: { userId: 369 } } })
    sessionFetch.mockResolvedValue(Response.json({ '@errors': ['Core API respond with invalid status: 400'] }, { status: 500 }))
    await expect(investingRead({ page, args: {}, fetch: fetch, sessionFetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })
})
