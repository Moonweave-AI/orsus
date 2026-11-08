import { afterEach, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { glassnodeStudioGainers } from '../../src/feed-sources/wave4/d05-glassnode.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const command = glassnodeStudioGainers.commands.F4
if (command?.driver !== 'local' || !command.authPage) throw new Error('Expected Glassnode Studio rank')
const actor = command.authPage
const noFetch: typeof fetch = () => { throw new Error('Unexpected direct Glassnode request') }
const page = feedPageFixture({
  evaluate: async <T>(fn: () => T | Promise<T>) => await fn(),
})

afterEach(() => vi.unstubAllGlobals())

it('reads the provider’s native 24-hour large-cap ranks in Studio order', async () => {
  const sessionFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json([
    { assetId: 'BTC', value: 76500, change: 0.0435 }, { assetId: 'ETH', value: 2100, change: 0.022 },
  ]))
  await expect(command.read({ page, args: {}, fetch: noFetch, sessionFetch })).resolves.toEqual([
    {
      id: 'BTC', title: 'BTC', url: 'https://studio.glassnode.com/dashboards/asset-overview?a=BTC',
      summary: 'Top Gainers - Large · 24h · #1 · +4.35%',
    },
    {
      id: 'ETH', title: 'ETH', url: 'https://studio.glassnode.com/dashboards/asset-overview?a=ETH',
      summary: 'Top Gainers - Large · 24h · #2 · +2.2%',
    },
  ])
  expect(sessionFetch.mock.calls[0]?.[0]).toBe('https://api.glassnode.com/v1/asset-list/topics?m=topMovers&cap=large&period=24h')
})

it('distinguishes a current account, revoked session and unrelated Market Pulse response', async () => {
  const uuid = '30d8e08c-dba5-43fb-a735-99472874f1cc'
  const provider = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ uuid }))
    .mockResolvedValueOnce(Response.json({}, { status: 401 }))
  vi.stubGlobal('location', new URL('https://studio.glassnode.com/'))
  vi.stubGlobal('fetch', provider)
  await expect(actor.verifyActor(page)).resolves.toBe(uuid)
  await expect(actor.verifyActor(page)).resolves.toBeNull()
  expect(provider.mock.calls[0]).toMatchObject(['https://api.glassnode.com/v1/user/info', { credentials: 'include' }])
  const sessionFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({}, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ latest: [{ title: 'Market Pulse' }] }))
  const args = { page, args: {}, fetch: noFetch, sessionFetch }
  await expect(command.read(args)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(command.read(args)).rejects.toThrow('Invalid Glassnode Studio Top Gainers response')
})
