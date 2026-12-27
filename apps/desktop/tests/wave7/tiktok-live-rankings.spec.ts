/** Native Top Viewers fields and request binding from TikTok's current desktop LIVE client. */
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeedCollection } from '@moonweaveai/orsus-feed-collector/collection'
import { loadOpenCliCommand, openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError, FeedUnavailableError, feedPageActorKey } from '../../src/feed-descriptor.ts'
import { tiktokLiveRankingsFeed } from '../../src/feed-sources/wave7/tiktok-live-rankings.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const SITE = 'https://www.tiktok.com'
const creator = 'chosen_creator'
const room = '7705197142864431879'
const anchor = '7445880730737460240'
const actor = '6800000000000000001'
const nativePath = '/webcast/ranklist/online_audience/'
const command = tiktokLiveRankingsFeed.commands.F4
if (command?.driver !== 'local' || !command.authPage) throw new Error('Missing native TikTok LIVE ranking command')

const doms: JSDOM[] = []
afterEach(() => {
  for (const dom of doms.splice(0)) dom.window.close()
  vi.unstubAllGlobals()
})

function roomState() {
  return { LiveRoom: { needLogin: false, showLiveGate: false, isAgeGateRoom: false,
    liveRoomUserInfo: { user: { id: anchor, uniqueId: creator, secret: false, status: 2, roomId: room },
      liveRoom: { status: 2, liveSubOnly: 0, paidEvent: { paid_type: 0, event_id: 0 } } } } }
}

function captured(body: unknown, query: Record<string, string> = {}) {
  const params = new URLSearchParams({ room_id: room, anchor_id: anchor, source: '0', ...query })
  return { captureComplete: true, method: 'GET', url: `https://webcast.us.tiktok.com${nativePath}?${params}`,
    responseStatus: 200, responseContentType: 'application/json', responseBodyTruncated: false,
    responsePreview: JSON.stringify(body) }
}

const ranking = () => ({ status_code: 0, data: { ranks: [
  { rank: 1, score: 200, user: { id_str: '6800000000000000002', nickname: 'Visible viewer', display_id: 'visible_viewer' } },
  { rank: 2, score: 100, user: { id_str: '0', nickname: 'Hidden viewer' } },
  { rank: '3', score: '20', user: { id_str: '6800000000000000003', nickname: 'Another viewer', display_id: 'another_viewer' } },
] } })

function fixture(responses: unknown[], state: unknown = roomState()) {
  const dom = new JSDOM(`<script id="SIGI_STATE" type="application/json">${JSON.stringify(state)}</script>`, { url: `${SITE}/live` })
  doms.push(dom)
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('location', dom.window.location)
  const page = feedPageFixture({
    goto: vi.fn(async (url: string) => { dom.reconfigure({ url }) }),
    evaluate: async <T, A>(fn: (value: A) => T, value: A) => fn(value),
    startNetworkCapture: vi.fn(async (path: string) => path === nativePath),
    readNetworkCapture: vi.fn(async () => responses), sleep: vi.fn(async () => {}),
  })
  return { page, dom }
}

const account = (id: string) => Response.json({ message: 'success', data: { user_id_str: id } })

describe('TikTok LIVE native Top Viewers', () => {
  it('loads the registered producer with the exact selected-creator argument', async () => {
    const selected = openCliFeedDescriptors.find(source => source.sourceName === 'TikTok Live')?.commands.F4
    expect(selected).toBe(command)
    await expect(loadOpenCliCommand(command)).resolves.toMatchObject({ access: 'read', browser: true,
      args: [{ name: 'username', required: true }] })
  })

  it('runs the registered native request and retains original ranks without exposing hidden viewers', async () => {
    const source = openCliFeedDescriptors.find(source => source.sourceName === 'TikTok Live')!
    const { page } = fixture([captured(ranking(), { room_id: '7700000000000000001' }), captured(ranking())])
    const accountKey = await feedPageActorKey(source.id, command.authPage!, page, undefined, async () => account(actor))
    if (!accountKey) throw new Error('Missing fixture account key')
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(account(actor)).mockResolvedValueOnce(account(actor))
    vi.stubGlobal('fetch', fetcher)
    const items = await runFeedCommand(source, command, page, 20, 30_000, creator, {
      signal: new AbortController().signal, timeoutMs: 1000, accountKey,
    })
    expect(items.map(item => item.id)).toEqual([`top-viewer:${room}:6800000000000000002`, `top-viewer:${room}:6800000000000000003`])
    expect(items[1]?.summary).toContain('rank 3')
    expect(items[0]?.content).toBeUndefined()
    expect(fetcher).toHaveBeenCalledTimes(2)
    for (const [url] of fetcher.mock.calls) expect(url).toBe(`${SITE}/passport/web/account/info/?locale=en-US&app_language=en&aid=1459`)
    const collection = new FeedCollection(30_000)
    const snapshot = collection.retain(source.id, 'F4', creator, {
      status: 'ok', items: [...items], fetchedAt: '2026-11-07T07:00:00.000Z',
    }, accountKey)
    const ref = snapshot.items[0]?.ref
    if (!ref) throw new Error('Missing retained ranking reference')
    expect(collection.readItem(ref)).toEqual({ status: 'unavailable' })
    const retained = collection.readItem(ref, collection.snapshots())
    expect(retained).toMatchObject({ status: 'ok', content: { kind: 'summary', text: items[0]?.summary } })
    expect(collection.search({ mode: 'collected', source: source.id, flow: 'F4', query: 'Visible viewer' }, collection.snapshots()))
      .toMatchObject({ status: 'ok', items: [{ ref }] })
    await expect(JSON.stringify({ items, retained }, null, 2) + '\n')
      .toMatchFileSnapshot(fileURLToPath(new URL('./expected/tiktok-live-top-viewers.en.txt', import.meta.url)))
  })

  it('rejects an expired account before retention and an account switch after collection', async () => {
    const probe = command.authPage!
    const { page } = fixture([captured(ranking())])
    await expect(probe.verifyActor(page, undefined, async () => Response.json({ message: 'error', data: { error_code: 13 } }))).resolves.toBeNull()
    const source = openCliFeedDescriptors.find(source => source.sourceName === 'TikTok Live')!
    const accountKey = await feedPageActorKey(source.id, probe, page, undefined, async () => account(actor))
    if (!accountKey) throw new Error('Missing fixture account key')
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(account(actor)).mockResolvedValueOnce(account('6800000000000000099'))
    vi.stubGlobal('fetch', fetcher)
    await expect(runFeedCommand(source, command, page, 20, 30_000, creator, {
      signal: new AbortController().signal, timeoutMs: 1000, accountKey,
    })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('verifies the account in the separate Host probe page without a supplied session transport', async () => {
    const { page } = fixture([])
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(account(actor))
      .mockResolvedValueOnce(Response.json({ message: 'error', data: { error_code: 8 } }))
    vi.stubGlobal('fetch', fetcher)
    await expect(command.authPage!.verifyActor(page)).resolves.toBe(actor)
    await expect(command.authPage!.verifyActor(page)).resolves.toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('reports the live observed login rejection instead of accepting an empty guest list', async () => {
    const { page } = fixture([captured({ status_code: 20003, data: { message: "User doesn't login", prompts: 'Please login first' } })])
    await expect(command.read({ page, args: { username: creator }, actor, fetch: vi.fn() })).rejects.toBeInstanceOf(FeedAuthRequiredError)
  })

  it('requires the same active public room and does not accept a different request', async () => {
    const ended = roomState()
    ended.LiveRoom.liveRoomUserInfo.liveRoom.status = 4
    const offline = fixture([captured(ranking())], ended)
    await expect(command.read({ page: offline.page, args: { username: creator }, actor, fetch: vi.fn() }))
      .rejects.toBeInstanceOf(FeedUnavailableError)
    const different = fixture([captured(ranking(), { anchor_id: '7400000000000000001' })])
    await expect(command.read({ page: different.page, args: { username: creator }, actor, fetch: vi.fn() })).rejects.toThrow('did not return the requested feed response')
    const subscriberOnly = roomState()
    subscriberOnly.LiveRoom.liveRoomUserInfo.liveRoom.liveSubOnly = 1
    const gated = fixture([captured(ranking())], subscriberOnly)
    await expect(command.read({ page: gated.page, args: { username: creator }, actor, fetch: vi.fn() }))
      .rejects.toBeInstanceOf(FeedUnavailableError)
  })

  it('rejects empty, hidden-only, duplicate, and malformed lists', async () => {
    const base = ranking().data.ranks[0]!
    for (const ranks of [[], [{ rank: 1, score: 3, user: { id_str: '0', nickname: 'Hidden' } }],
      [base, base], [{ ...base, rank: undefined }]]) {
      const { page } = fixture([captured({ status_code: 0, data: { ranks } })])
      await expect(command.read({ page, args: { username: creator }, actor, fetch: vi.fn() })).rejects.toBeInstanceOf(FeedUnavailableError)
    }
  })
})
