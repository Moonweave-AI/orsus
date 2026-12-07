/** Keyless provider fixtures exercise shipped readers, retained search/read, and resource-selection UI. */
import { runInNewContext } from 'node:vm'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { JSDOM } from 'jsdom'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { DesktopFeedBrowser } from '../../../../apps/desktop/src/feed-browser.ts'
import { openCliFeedDescriptors, runFeedCommand } from '../../../../apps/desktop/src/feed-adapters.ts'
import { feedPageActorKey, type FeedCommand, type OpenCliFeedDescriptor } from '../../../../apps/desktop/src/feed-descriptor.ts'
import { feedPageFixture } from '../../../../apps/desktop/tests/feed-page-fixture.ts'
import FeedController from '../src/index.ts'
import type { DesktopFeedProvider } from '../src/desktop-provider.ts'
import type { FeedFlow } from '../src/types.ts'

vi.mock('electron', () => ({ BrowserWindow: vi.fn(), session: {} }))

const limits = { timeoutMs: 1000, maxItems: 30, maxBytes: 2_097_152, maxReads: 4 }
const stamp = '2026-11-07T00:00:00.000Z'
const unusedFetch: typeof fetch = async () => { throw new Error('Unexpected fixture provider request') }

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

function sourceDescriptor(name: string): OpenCliFeedDescriptor {
  const descriptor = openCliFeedDescriptors.find(source => source.sourceName === name)
  if (!descriptor) throw new Error(`Missing shipped descriptor: ${name}`)
  return descriptor
}

function fixtureBrowser(url: string, documents: Readonly<Record<string, string>>,
  fetcher = unusedFetch, globals: Record<string, unknown> = {}) {
  const dom = new JSDOM(documents[url] ?? '', { url })
  onTestFinished(() => { dom.window.close() })
  const page = feedPageFixture({
    goto: async (target: string) => {
      const html = documents[target]
      if (html === undefined) throw new Error(`Unexpected fixture navigation: ${target}`)
      dom.reconfigure({ url: target })
      const parsed = new dom.window.DOMParser().parseFromString(html, 'text/html')
      dom.window.document.replaceChild(dom.window.document.importNode(parsed.documentElement, true), dom.window.document.documentElement)
    },
    wait: async () => undefined,
    evaluate: async <Args extends unknown[], T>(callback: (...args: Args) => T, ...args: Args): Promise<Awaited<T>> =>
      await (runInNewContext(`(${callback.toString()})(...args)`, {
        location: dom.window.location, document: dom.window.document, localStorage: dom.window.localStorage,
        fetch: fetcher, args, setTimeout, clearTimeout, URL, ...globals,
      }) as T),
  })
  return { dom, page }
}

function shellProvider(descriptor: OpenCliFeedDescriptor, page: ReturnType<typeof fixtureBrowser>['page']): DesktopFeedProvider {
  const browser = new DesktopFeedBrowser(() => undefined, limits)
  onTestFinished(() => browser.dispose())
  const key = async (command: FeedCommand) => command.authPage ? await feedPageActorKey(descriptor.id, command.authPage, page) : null
  const run = async (command: FeedCommand, input?: string) => {
    if (command.driver !== 'local') throw new Error('Expected a shipped native reader')
    const accountKey = await key(command)
    const items = await runFeedCommand(descriptor, command, command.browser ? page : null,
      limits.maxItems, limits.maxBytes, input, command.authPage && accountKey ? {
        signal: new AbortController().signal, timeoutMs: limits.timeoutMs, accountKey,
      } : undefined)
    return { status: 'ok' as const, items: [...items], fetchedAt: stamp }
  }
  return {
    catalog: () => browser.catalog().filter(source => source.id === descriptor.id),
    accountKey: async (_source, flow) => {
      const command = descriptor.commands[flow]
      return command ? await key(command) : null
    },
    read: async (_source, flow, input) => {
      const command = descriptor.commands[flow]
      if (!command) return { status: 'unavailable' }
      return run(command, input)
    },
    search: async () => ({ status: 'unavailable' }),
    readItem: async (_source, _flow, item) => descriptor.detail
      ? run(descriptor.detail.command, descriptor.detail.input === 'id' ? item.id : item.url)
      : { status: 'unavailable' },
  }
}

function ownerController(provider?: DesktopFeedProvider) {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  if (provider) ctx.provide('desktopFeedProvider', provider)
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
    signal: new AbortController().signal, uplink: async function* () {},
  }
  const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({ timeoutMs: 1000 }))
  onTestFinished(async () => { await peer.dispose(); await ctx.fiber.dispose() })
  return feeds
}

async function retainedOutput(feeds: FeedController, name: string, flow: FeedFlow, resource?: string) {
  const source = feeds.catalog().find(value => value.name === name)
  if (!source) throw new Error(`Missing catalog source: ${name}`)
  const result = resource === undefined ? await feeds.read(source.id, flow) : await feeds.readInput(source.id, flow, resource)
  if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error(`No retained ${name} ${flow}: ${JSON.stringify(result)}`)
  const first = result.items[0]
  const search = await feeds.search({ mode: 'collected', source: source.id, flow, query: first.title, limit: 30 })
  if (search.status !== 'ok') throw new Error(`No collected search for ${name}`)
  const hit = search.items.find(value => value.ref === first.ref)
  if (!hit) throw new Error(`Search lost the retained ${name} identity`)
  const detail = await feeds.readItem(hit.ref)
  if (detail.status !== 'ok') throw new Error(`No retained detail for ${name}`)
  expect(detail.hit).toEqual(hit)
  expect(hit.item.id).toBe(first.id)
  return { source: name, flow, ...(resource !== undefined && { resource }), items: result.items,
    selected: { item: hit.item, content: detail.content } }
}

it('retains the Shorts song-chart metric and region without presenting it as a video popularity chart', async () => {
  const chart = { contents: { sectionListRenderer: { contents: [{ musicAnalyticsSectionRenderer: { content: {
    perspectiveMetadata: { requestParams: { perspective: 'CHART_DETAILS', chartParams: {
      countryCode: 'us', chartType: 'CHART_TYPE_SHORTS_TRACKS_BY_USAGE', chartPeriodType: 'CHART_PERIOD_TYPE_DAILY',
    } } }, trackTypes: [{ listType: 'TOP_SHORTS_BY_USAGE', chartPeriodType: 'CHART_PERIOD_TYPE_DAILY', endDate: '2026-11-05',
      trackViews: [{ id: 'G:fixture-song', name: 'Fixture Song', encryptedVideoId: 'abcdefghijk', isVisible: true,
        chartEntryMetadata: { currentPosition: 1 }, artists: [{ name: 'Fixture Artist' }] }] }],
  } } }] } } }
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(chart)))
  const output = await retainedOutput(ownerController(), 'YouTube Shorts', 'F4')
  expect(output.selected.content.kind).toBe('full')
  await expect(JSON.stringify(output, null, 2) + '\n').toMatchFileSnapshot('./expected/wave6-shorts-song-chart.json')
})

it('opens the exact Tripadvisor homepage recommendation as a complete editorial article', async () => {
  const home = 'https://www.tripadvisor.com/'
  const url = home + 'Articles-laCWrxKhXLOc-8_geothermal_wonders_worth_planning_a_trip_around.html'
  const documents = {
    [home]: `<link rel="canonical" href="${home}"><div data-curated-shelf-id="12785"><h2>Inspiration to get you going</h2>
      <ul><li><a href="${url}">8 geothermal wonders</a></li></ul></div>`,
    [url]: `<link rel="canonical" href="${url}"><script type="application/ld+json">${JSON.stringify({ '@type': 'Article',
      headline: '8 geothermal wonders', url, mainEntityOfPage: { '@id': url }, datePublished: stamp })}</script>
      <article><h1>8 geothermal wonders</h1><p>Editorial introduction.</p><h2>Colorado</h2><p>Complete first destination.</p>
      <h2>British Columbia</h2><p>Complete final destination.</p><aside><p>Unrelated recommendation.</p></aside></article>`,
  }
  const fixture = fixtureBrowser(home, documents)
  const descriptor = sourceDescriptor('Tripadvisor')
  const provider = shellProvider(descriptor, fixture.page)
  const output = await retainedOutput(ownerController(provider), 'Tripadvisor', 'F1')
  expect(output.selected.content).toMatchObject({ kind: 'full', origin: 'native' })
  await expect(JSON.stringify(output, null, 2) + '\n').toMatchFileSnapshot('./expected/wave6-tripadvisor-full-article.json')
})

it.each(['F2', 'F6'] as const)('retains Tencent %s selected-group securities with quote values and the same item identity', async (flow) => {
  const url = 'https://gu.qq.com/i/'
  const html = '<ul class="zxg-group"><li class="g_li active" data-gid="9"><span class="g_name">当前分组</span></li></ul><div class="zxg-stocklist"></div>'
  const values: Record<string, unknown> = { ftsymbol: 'sh600519', name: '贵州茅台', latestPrice: 1453, updownLimit: 1,
    updownExtent: 0.0007, yesterdatPrice: 1452, highPrice: 1460, lowPrice: 1445 }
  const model = { get: (key: string) => key === 'groupid' ? '9' : key === 'StockList' ? { security: { get: (field: string) => values[field] } } : undefined,
    on: vi.fn(), off: vi.fn() }
  const fixture = fixtureBrowser(url, { [url]: html }, unusedFetch, {
    loginData: { loginType: 'qq', qq_fskey: 'fixture-session', qq_openid: 'fixture-openid', QQuin: '125' },
    app: { page: { views: { stock: { models: { group: model } } } } },
  })
  const feeds = ownerController(shellProvider(sourceDescriptor('腾讯自选股'), fixture.page))
  const output = await retainedOutput(feeds, '腾讯自选股', flow, '9')
  expect(output.selected.content.kind).toBe('full')
  await expect(JSON.stringify(output, null, 2) + '\n').toMatchFileSnapshot(`./expected/wave6-tencent-group-quotes-${flow.toLowerCase()}.json`)
})

it('retains seeded legacy Fanbox creator-history entities and opens the same creator summary', async () => {
  const url = 'https://www.fanbox.cc/history'
  const creators = [
    { creatorId: 'alpha', user: { userId: '11', name: 'Alpha' }, description: 'Alpha creator profile.' },
    { creatorId: 'beta', user: { userId: '22', name: 'Beta' }, description: 'Beta creator profile.' },
  ]
  const fetcher = vi.fn<typeof fetch>(async input => Response.json({
    body: new URL(input instanceof Request ? input.url : input).pathname === '/creator.listByIds' ? creators : creators[1],
  }))
  vi.stubGlobal('fetch', fetcher)
  const metadata = JSON.stringify({ apiUrl: 'https://api.fanbox.cc', context: { user: { userId: '7' } } })
  const fixture = fixtureBrowser(url, { [url]: `<meta name="metadata" content='${metadata}'>` })
  fixture.dom.window.localStorage.setItem('visitedCreatorHistory', '["22","11"]')
  const output = await retainedOutput(ownerController(shellProvider(sourceDescriptor('Fanbox'), fixture.page)), 'Fanbox', 'F6')
  expect(output.selected.content).toMatchObject({ kind: 'summary', origin: 'native' })
  await expect(JSON.stringify(output, null, 2) + '\n').toMatchFileSnapshot('./expected/wave6-fanbox-creator-history.json')
})

it('retains the native Misskey recommendation poll body and choices as the same readable note', async () => {
  const url = 'https://misskey.io/explore'
  const fetcher = vi.fn<typeof fetch>(async input => Response.json(input === '/api/i' ? { id: 'owner123' } : [{
    id: 'note123', userId: 'other123', visibility: 'public', text: 'Choose a topic\nComplete note body.', createdAt: stamp,
    poll: { multiple: false, choices: [{ text: 'Alpha', votes: 2, isVoted: false }, { text: 'Beta', votes: 1, isVoted: false }] },
  }]))
  const fixture = fixtureBrowser(url, { [url]: '' }, fetcher)
  fixture.dom.window.localStorage.setItem('account', JSON.stringify({ id: 'owner123', token: 'fixturetoken' }))
  const output = await retainedOutput(ownerController(shellProvider(sourceDescriptor('Misskey'), fixture.page)), 'Misskey', 'F1')
  const request = fetcher.mock.calls.find(([input]) => input === '/api/notes/polls/recommendation')
  const body = request?.[1]?.body
  if (typeof body !== 'string') throw new Error('Missing native poll request JSON')
  expect(JSON.parse(body)).toMatchObject({ limit: 20, offset: 0, excludeChannels: true })
  await expect(JSON.stringify(output, null, 2) + '\n').toMatchFileSnapshot('./expected/wave6-misskey-native-poll.json')
})

it.each([['Product Hunt', 'url'], ['ResearchGate', 'channel']] as const)
('advertises %s F2 as a required resource and rejects an omitted selector in the actual worker command', async (name, inputKind) => {
  const descriptor = sourceDescriptor(name)
  const browser = new DesktopFeedBrowser(() => undefined, limits)
  onTestFinished(() => browser.dispose())
  const metadata = browser.catalog().find(source => source.id === descriptor.id)
  expect(metadata).toMatchObject({ id: descriptor.id, inputFlows: { F2: inputKind } })
  expect(metadata?.flows).toContain('F2')
  expect(metadata?.loginFlows).toContain('F2')
  expect(metadata?.optionalInputFlows ?? []).not.toContain('F2')
  const command = descriptor.commands.F2
  if (!command) throw new Error('Missing required-resource command')
  await expect(runFeedCommand(descriptor, command, null, limits.maxItems, limits.maxBytes)).rejects.toThrow('Invalid feed resource')
})
