import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'
import { steamDbWeeklyRankRoute } from '../../src/platform-batches/wave4/d12-steamdb.ts'

const group = 'https://steamcommunity.com/groups/SteamDB'
const gid = '712290761518877930'
const detail = `${group}/announcements/detail/${gid}`
const title = 'Steam Global Top Sellers for week of 27 Oct — 3 November 2026'
const chart = 'https://steamdb.info/topsellers/2026W45/'
const ids = ['330', '610', '702', '940', '220', '732', '114', '621', '443', '612']
const board = `[url=${chart}?utm_source=Steam][img]${chart}cover.png[/img][/url][olist]`
  + ids.map((id, index) => `[*][url=https://steamdb.info/app/${id}/charts/?utm_source=Steam]${index === 1 ? 'Second Runner' : `Game ${index + 1}`}[/url][/*]`).join('')
  + '[/olist]\n[i]* excluding free to play games[/i]'

function feedItem(name: string, id: string, date: string, link = `${group}/announcements/detail/${id}`): string {
  return `<item><title>${name}</title><link>${link}</link><guid>${link}</guid><pubDate>${date}</pubDate></item>`
}

const rss = '<rss version="2.0"><channel><title>SteamDB RSS Feed</title>'
  + feedItem(title, '712290761518877930', 'Tue, 03 Nov 2026 14:01:06 +0000')
  + feedItem('New player peak', '712290761518875008', 'Wed, 04 Nov 2026 13:00:00 +0000')
  + feedItem('Steam Global Top Sellers for week of 3 Nov — 10 November 2026', '712290761518877990',
    'Tue, 10 Nov 2026 14:00:00 +0000', 'https://steamcommunity.com/groups/Lookalike/announcements/detail/712290761518877990')
  + feedItem('Steam Global Top Sellers for week of 20 Oct — 27 October 2026', '693149828915403967', 'Tue, 27 Oct 2026 13:30:59 +0000')
  + '</channel></rss>'

function announcement({ groupId = '103582791434298690', announcementId = gid, canonical = chart, content = board } = {}): string {
  const data = JSON.stringify([{ clan_steamid: groupId, event_name: title,
    announcement_body: { gid: announcementId, headline: title, hidden: 0, body: content },
  }]).replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  return `<link rel="canonical" href="${canonical}"><div data-partnereventstore="${data}"></div>`
}

it('collects the current SteamDB publisher order, searches a ranked app and reads the same retained summary', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(rss)).mockResolvedValueOnce(new Response(announcement()))
  vi.stubGlobal('fetch', fetcher)
  try {
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(entry => entry.name === 'SteamDB')
    if (!source) throw new Error('Missing SteamDB catalog source')
    const result = await feeds.read(source.id, 'F4')
    if (result.status !== 'ok') throw new Error('SteamDB ranking did not collect')
    expect(result.items.map(item => item.id)).toEqual(ids)
    const search = await feeds.search({ mode: 'collected', source: source.id, flow: 'F4', query: 'Second Runner' })
    if (search.status !== 'ok' || search.items.length !== 1) throw new Error('SteamDB ranking was not retained')
    const hit = search.items[0]!
    const retained = await feeds.readItem(hit.ref)
    if (retained.status !== 'ok') throw new Error('SteamDB rank summary unavailable')
    expect(retained.hit).toEqual(hit)
    const observed = { source: hit.source, flow: hit.flow, item: hit.item, content: retained.content }
    await expect(JSON.stringify(observed, null, 2) + '\n').toMatchFileSnapshot('../expected/steamdb-weekly-rank.json')
    expect(fetcher.mock.calls.map(([input]) => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url))).toEqual([steamDbWeeklyRankRoute.url, detail])
    expect(fetcher.mock.calls.every(([, init]) => init?.redirect === 'error')).toBe(true)
  } finally {
    vi.unstubAllGlobals()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})

it('rejects a different publisher, adjacent announcement, board week or foreign app link', async () => {
  const invalid = [
    announcement({ groupId: '103582791434298691' }),
    announcement({ announcementId: '693149828915403967' }),
    announcement({ canonical: 'https://steamdb.info/topsellers/2026W44/' }),
    announcement({ content: board.replace('https://steamdb.info/app/610/', 'https://example.com/app/610/') }),
  ]
  for (const page of invalid) {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(rss)).mockResolvedValueOnce(new Response(page))
    await expect(steamDbWeeklyRankRoute.read!.collect(fetcher)).rejects.toThrow('Invalid SteamDB weekly ranking')
  }
})
