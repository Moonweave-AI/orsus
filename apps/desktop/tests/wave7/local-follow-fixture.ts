/** Shared replay of captured public Fliggy responses with a synthetic signed-in browser actor. */
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, vi } from 'vitest'
import { record } from '../../src/feed-sources/wave4/d01-transport.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

/** Read an owner-local projection of a captured first-party response.
 * @param name - Captured response filename without its extension.
 * @returns Untrusted JSON for the actual production parser.
 */
export function readFliggyFixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
}

/** Replay only native read APIs; the account IDs are synthetic and never represent account acceptance.
 * @param options - Native account sequence and response substitutions for the selected acceptance case.
 * @returns Browser methods, native calls and the shop metadata fetch used by both Desktop and Host tests.
 */
export function fliggyFollowFixture(options: {
  follows?: boolean
  accounts?: string[]
  rows?: unknown
  publication?: unknown
  metadata?: unknown
} = {}) {
  let count = 0
  const accounts = options.accounts ?? ['123456789']
  const calls: { api: string; data: Record<string, unknown> }[] = []
  const details = readFliggyFixture('fliggy-official-details')
  if (!Array.isArray(details)) throw new Error('Missing captured native details')
  const request = vi.fn(async (params: { api: string; data: Record<string, unknown> }) => {
    calls.push(params)
    if (params.api === 'mtop.user.getUserSimple') return { ret: ['SUCCESS::调用成功'], data: { userNumId: accounts[Math.min(count++, accounts.length - 1)] } }
    if (params.api === 'mtop.fliggy.miniApp.store.focus.info.get') return { ret: ['SUCCESS::调用成功'], data: { errCode: 0, model: options.follows ?? true } }
    if (params.api === 'mtop.trip.hotel.mi.contentFeeds.getContentsByType') return options.rows ?? readFliggyFixture('fliggy-official-page')
    if (params.api === 'mtop.fliggy.content.community.content.detail') return options.publication ?? record(details[0]).response
    throw new Error('Unexpected native API')
  })
  const page = feedPageFixture({
    goto: vi.fn(async (_url: string) => {}),
    evaluate: async <Args extends unknown[], T>(callback: (...args: Args) => T, ...args: Args): Promise<Awaited<T>> =>
      await (runInNewContext(`(${callback.toString()})(...args)`, { args, location: { origin: 'https://market.m.taobao.com' },
        window: { lib: { mtop: { request } } } }) as T),
  })
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(input instanceof Request ? input.url : input)
    expect(url.origin + url.pathname).toBe('https://fliggyshopcdn.m.taobao.com/wireless/h5page/getPageData')
    expect(url.searchParams.get('bizId')).toBe('3504342744')
    return Response.json(options.metadata ?? readFliggyFixture(url.searchParams.get('pagePath') === 'index.htm' ? 'fliggy-shop-home' : 'fliggy-shop-works'))
  })
  return { page, fetcher, request, calls }
}
