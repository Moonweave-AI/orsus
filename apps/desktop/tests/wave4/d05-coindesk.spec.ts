import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeedPublicVerificationRequiredError } from '../../src/feed-descriptor.ts'
import { coinDeskMostReadFeed } from '../../src/feed-sources/wave4/d05-coindesk.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const home = 'https://www.coindesk.com/'
const command = coinDeskMostReadFeed.commands.F4
if (command?.driver !== 'local') throw new Error('Expected the CoinDesk Most Read reader')
const noFetch: typeof fetch = () => { throw new Error('Unexpected direct CoinDesk request') }

function fixture(html: string) {
  const dom = new JSDOM(html, { url: home })
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('location', dom.window.location)
  function evaluate<T>(fn: string): Promise<T>
  function evaluate<Args extends unknown[], T>(fn: (...args: Args) => T | Promise<T>, ...args: Args): Promise<Awaited<T>>
  async function evaluate<Args extends unknown[], T>(fn: string | ((...args: Args) => T | Promise<T>), ...args: Args): Promise<Awaited<T>> {
    if (typeof fn !== 'function') throw new Error('Expected CoinDesk document evaluator')
    return await fn(...args)
  }
  return feedPageFixture({ evaluate })
}

afterEach(() => vi.unstubAllGlobals())

describe('CoinDesk homepage Most Read', () => {
  it('keeps the article order and timestamps in the publisher’s exact ranked module', async () => {
    const path = '/business/2026/11/03/tether-holds-150-000-bitcoin-worth-usd11-5-billion-ceo-paolo-ardoino-says'
    const second = '/policy/2026/11/03/democrats-surge-toward-senate-house-majorities-with-crypto-braced-for-new-direction'
    const page = fixture(`
      <section data-homepage-module="latest-news">
        <h2>Latest News</h2><article><a href="/markets/2026/11/06/latest-news">Latest article</a></article>
      </section>
      <div data-homepage-module="most-read"><section><h2>Most Read</h2><div>
        <article><a href="${path}"><img alt="Article photo"></a><a href="${path}">Tether holdings</a>
          <time datetime="2026-11-03T10:15:53.678Z">3 days ago</time>
        </article>
        <article><a href="${second}">Midterm results</a></article>
      </div></section></div>
    `)
    await expect(command.read({ page, args: {}, fetch: noFetch })).resolves.toEqual([
      {
        id: path, url: home.slice(0, -1) + path, title: 'Tether holdings',
        summary: 'Most Read · #1', publishedAt: '2026-11-03T10:15:53.678Z',
      },
      { id: second, url: home.slice(0, -1) + second, title: 'Midterm results', summary: 'Most Read · #2' },
    ])
  })

  it('distinguishes publisher verification, a missing module and an off-site article', async () => {
    const read = (html: string) => command.read({ page: fixture(html), args: {}, fetch: noFetch })
    expect(coinDeskMostReadFeed.publicVerificationUrl).toBe(home)
    await expect(read('<title>Vercel Security Checkpoint</title>')).rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
    await expect(read('<section><h2>Most Read</h2></section>')).rejects.toThrow('module unavailable')
    await expect(read(`<div data-homepage-module="most-read"><h2>Most Read</h2><article>
      <a href="https://unrelated.example/markets/2026/11/06/another-publisher">Foreign article</a></article></div>`))
      .rejects.toThrow('Invalid CoinDesk Most Read entry')
  })
})
