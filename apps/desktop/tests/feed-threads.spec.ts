import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import FeedController from '@moonweaveai/cantilune-feed-collector'
import type { DesktopFeedProvider } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { runFeedCommand } from '../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey, FeedUnavailableError } from '../src/feed-descriptor.ts'
import { openCliFeedDescriptors } from '../src/feed-sources/index.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const THREADS = 'https://www.threads.com'
const PUBLISHED = '2026-11-05T18:54:50.000Z'

function column(title: string, handle: string, id: string) {
  return `<section><header><button aria-current="page">${title}</button></header>
    <div><div role="region" aria-label="Column body">
      <div data-pagelet="threads_native_feed_0"><div data-virtualized="false">
        <a href="/@${handle}/post/${id}"><time datetime="${PUBLISHED}">1h</time></a>
        <div data-virtualized="false"><a href="/@quoted/post/Quoted01"><time datetime="${PUBLISHED}">2h</time></a></div>
      </div></div>
    </div></div></section>`
}

function command(flow: 'F1' | 'F2' | 'F4' | 'F6') {
  const value = openCliFeedDescriptors.find(source => source.sourceName === 'Threads')?.commands[flow]
  if (value?.driver !== 'local' || !value.authPage) throw new Error('Missing Threads account reader')
  return value
}

function browser(html: string, startOwner: string | null, onNavigate?: (url: string) => { url?: string; owner?: string | null },
  captures: readonly object[] = []) {
  const dom = new JSDOM(html, { url: THREADS, runScripts: 'outside-only' })
  let owner = startOwner
  Reflect.set(dom.window, 'require', (name: string) => name === 'BarcelonaCurrentUser' ? {
    isLoggedIn: () => owner !== null, getViewerID: () => owner ?? '0',
  } : undefined)
  const goto = vi.fn(async (url: string) => {
    const next = onNavigate?.(url)
    if (next?.owner !== undefined) owner = next.owner
    dom.reconfigure({ url: next?.url ?? url })
  })
  const page = feedPageFixture({
    goto,
    evaluate: vi.fn((fn: (data: never) => unknown, data: unknown) => dom.window.eval(`(${fn.toString()})(${JSON.stringify(data)})`)),
    sleep: vi.fn(),
    startNetworkCapture: vi.fn(async () => true),
    readNetworkCapture: vi.fn(async () => captures),
  })
  return { page, goto, args: {}, fetch: vi.fn(), close: () => { dom.window.close() } }
}

describe('Threads native account columns', () => {
  it.each([
    ['F1', '/for_you', 'For you'],
    ['F2', '/following', 'Following'],
    ['F6', '/saved', 'Saved'],
  ] as const)('reads only the selected %s column', async (flow, path, title) => {
    const reader = command(flow)
    const context = browser(column('Another feed', 'unrelated', 'WrongPost') + column(title, 'author', 'Post1234'), '123')
    try {
      expect(reader.authPage?.url).toBe(THREADS)
      expect(await reader.read(context)).toEqual([{
        id: 'Post1234', title: '@author', url: THREADS + '/@author/post/Post1234', publishedAt: PUBLISHED,
      }])
      expect(context.goto).toHaveBeenCalledWith(THREADS + path)
    } finally {
      context.close()
    }
  })

  it('requires a positive actor and rejects an account change before returning rows', async () => {
    const read = command('F6').read
    const html = column('Saved', 'author', 'Post1234')
    const guest = browser(html, null)
    const changed = browser(html, '123', () => ({ owner: '456' }))
    try {
      await expect(read(guest)).rejects.toBeInstanceOf(FeedAuthRequiredError)
      expect(guest.goto).not.toHaveBeenCalled()
      await expect(read(changed)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    } finally {
      guest.close()
      changed.close()
    }
  })

  it('rejects Following redirects and treats only an explicit Saved empty state as empty', async () => {
    const redirected = browser(column('For you', 'author', 'Post1234'), '123', () => ({ url: THREADS }))
    const empty = browser(`<section><header>Saved</header><div>
      <div role="region" aria-label="Column body"><div role="status">No saved posts yet.</div></div>
    </div></section>`, '123')
    const unrecognized = browser(`<section><header>Saved</header><div>
      <div role="region" aria-label="Column body"></div>
    </div></section>`, '123')
    try {
      await expect(command('F2').read(redirected)).rejects.toThrow('Threads selected column unavailable')
      await expect(command('F6').read(empty)).resolves.toEqual([])
      await expect(command('F6').read(unrecognized)).rejects.toThrow('Threads selected column unavailable')
    } finally {
      redirected.close()
      empty.close()
      unrecognized.close()
    }
  })
})

describe('Threads Trending Now', () => {
  const operation = 'BarcelonaSearchTrendingTopicsSectionQuery'
  const queryID = '29017007051275126'
  const variables = { first: 5, serp_prefetch: true, surface_type: 'search_tab' }

  function topic(fbid: string, query: string, linkedId = fbid) {
    const url = new URL('/search', THREADS)
    url.search = new URLSearchParams({ q: query, serp_type: 'trends', trend_fbid: linkedId }).toString()
    return {
      fbid, serp_query: query, search_url: url.href, trend_type: 'TRENDING',
      title_text_fragments: { fragments: [{ plaintext: query }, { plaintext: ' today' }] },
      summary_text_fragments: { fragments: [{ plaintext: 'Native topic summary' }] },
    }
  }

  function page(rows: ReturnType<typeof topic>[], options: {
    actorID?: string
    documentId?: string
    args?: object
  } = {}) {
    const preloaderID = `adp_${operation}RelayPreloader_test`
    return `<script type="application/json" data-sjs>${JSON.stringify({
      require: [['ScheduledServerJS', 'handle', null, [{ __bbox: { require: [
        ['CometPlatformRootClient', 'initialize', [], [{ expectedPreloaders: [{
          actorID: options.actorID ?? '123', queryID: options.documentId ?? queryID,
          queryName: operation, preloaderID, variables: options.args ?? variables,
        }] }]],
        ['RelayPrefetchedStreamCache', 'next', [], [preloaderID, { __bbox: {
          result: { data: { board: { edges: rows.map(node => ({ node })) } } },
        } }]],
      ] } }]]],
    })}</script>`
  }

  it('keeps the ranked topic identities and their provider summaries in board order', async () => {
    const first = topic('120', 'First topic')
    const second = topic('119', 'Second topic')
    const forged = topic('999', 'Different topic', '180')
    const unrelated = { ...topic('111', 'Keyword'), search_url: THREADS + '/search?q=Keyword&serp_type=default' }
    const context = browser(page([forged, first, second, unrelated]), '123')
    try {
      expect(await command('F4').read(context)).toEqual([
        { id: '120', title: 'First topic today', url: first.search_url, summary: 'Native topic summary' },
        { id: '119', title: 'Second topic today', url: second.search_url, summary: 'Native topic summary' },
      ])
      expect(context.goto).toHaveBeenCalledWith(THREADS + '/search')
    } finally {
      context.close()
    }
  })

  it('requires the current actor, board operation, and Search page cohort', async () => {
    const html = page([topic('120', 'First topic')])
    const changed = browser(html, '123', () => ({ owner: '456' }))
    const otherPreload = browser(page([topic('120', 'First topic')], { actorID: '456' }), '123')
    const wrongDocument = browser(page([topic('120', 'First topic')], { documentId: '12345' }), '123')
    const wrongSurface = browser(page([topic('120', 'First topic')], { args: { ...variables, surface_type: 'other' } }), '123')
    const noBoard = browser('<h1>Search</h1>', '123')
    const guest = browser(html, null)
    try {
      const read = command('F4').read
      await expect(read(changed)).rejects.toBeInstanceOf(FeedAuthRequiredError)
      await expect(read(guest)).rejects.toBeInstanceOf(FeedAuthRequiredError)
      for (const context of [otherPreload, wrongDocument, wrongSurface, noBoard]) {
        await expect(read(context)).rejects.toBeInstanceOf(FeedUnavailableError)
      }
    } finally {
      for (const context of [changed, otherPreload, wrongDocument, wrongSurface, noBoard, guest]) context.close()
    }
  })

  it('rejects a native Trends request captured for a different Relay actor', async () => {
    const capture = (av: string) => ({
      url: THREADS + '/api/graphql', method: 'POST', responseStatus: 200,
      captureComplete: true, requestBodyTruncated: false, responseBodyTruncated: false,
      requestBodyPreview: new URLSearchParams({
        av, doc_id: queryID, variables: JSON.stringify(variables), fb_api_req_friendly_name: operation,
      }).toString(),
      responsePreview: JSON.stringify({ data: { board: [topic('120', 'First topic')] } }),
    })
    const other = browser('', '123', undefined, [capture('456')])
    const current = browser('', '123', undefined, [capture('123')])
    try {
      await expect(command('F4').read(other)).rejects.toBeInstanceOf(FeedUnavailableError)
      await expect(command('F4').read(current)).resolves.toMatchObject([{ id: '120' }])
    } finally {
      other.close()
      current.close()
    }
  })

  it('keeps a retained topic and its summary bound to the captured account', async () => {
    const ctx = new Context()
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const context = browser(page([topic('120', 'First topic')]), '123')
    const source = openCliFeedDescriptors.find(entry => entry.sourceName === 'Threads')
    const reader = command('F4')
    const actor = reader.authPage
    try {
      if (!source || !actor) throw new Error('Missing registered Threads Trends reader')
      let account = await feedPageActorKey(source.id, actor, context.page)
      const invocation: RemoteInvocation = {
        peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
        signal: new AbortController().signal, uplink: async function* () {},
      }
      const unavailable = async () => ({ status: 'unavailable' as const })
      ctx.provide('desktopFeedProvider', {
        catalog: () => [{ id: source.id, flows: ['F4'], loginFlows: ['F4'] }],
        accountKey: async () => account,
        async read(_source, _flow, _input, signal, accountKey) {
          if (!signal || !accountKey) return { status: 'auth-required' }
          const items = await runFeedCommand(source, reader, context.page, 20, 8192, undefined, { signal, timeoutMs: 5_000, accountKey })
          return { status: 'ok', items: [...items], fetchedAt: PUBLISHED }
        },
        search: unavailable, readItem: unavailable,
      } satisfies DesktopFeedProvider)
      const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
      expect(await feeds.read(source.id, 'F4')).toMatchObject({ status: 'ok', items: [{ id: '120' }] })
      const search = { source: source.id, flow: 'F4' as const, mode: 'collected' as const, query: 'First topic' }
      const result = await feeds.search(search)
      if (result.status !== 'ok' || !result.items[0]) throw new Error('Missing retained Threads topic')
      const hit = result.items[0]
      expect(hit.item.id).toBe('120')
      expect(await feeds.readItem(hit.ref)).toMatchObject({
        status: 'ok', hit: { item: { id: '120' } }, content: { kind: 'summary', text: 'Native topic summary' },
      })
      account = 'another-account'
      expect(await feeds.readItem(hit.ref)).toEqual({ status: 'unavailable' })
      expect(await feeds.search(search)).toMatchObject({ status: 'ok', items: [] })
    } finally {
      context.close()
      await peer.dispose()
      await ctx.fiber.dispose()
    }
  })
})
