/** Registered Micro.blog chart and Desktop synopsis preserve one ISBN through the normal Host consumer. */
import { runInNewContext } from 'node:vm'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import FeedController from '@moonweaveai/cantilune-feed-collector'
import type { DesktopFeedProvider } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { buildEvaluateExpression } from '@jackwener/opencli/browser/utils'
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished, vi } from 'vitest'
import { DesktopFeedBrowser } from '../../src/feed-browser.ts'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

vi.mock('electron', () => ({ BrowserWindow: vi.fn(), session: {} }))

const isbn = '9781639739134'
const book = `https://micro.blog/books/${isbn}`
const chart = 'https://micro.blog/posts/discover/books/bestsellers?list=combined-print-and-e-book-fiction'
const synopsis = 'Verified native book synopsis for the selected ISBN.'

it('collects the registered native chart and reads the same ISBN through the registered Desktop provider', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'Micro.blog')
  if (!source?.detail) throw new Error('Missing registered Micro.blog native book detail')
  const detail = source.detail
  let reached = 'https://micro.blog'
  const page = feedPageFixture({
    goto: async (url: string) => { reached = url },
    evaluate: async (script: Parameters<typeof buildEvaluateExpression>[0], ...args: unknown[]) => {
      const dom = new JSDOM(`<title>Native book metadata title</title><div class="books_show_meta">
        <a href="https://indiebookclub.biz/new?isbn=${isbn}">Book</a></div><div class="books_description">${synopsis}</div>`, { url: reached })
      try {
        const result: unknown = runInNewContext(buildEvaluateExpression(script, args), {
          location: dom.window.location, document: dom.window.document, URL,
        })
        return result
      } finally { dom.window.close() }
    },
  })
  const browser = new DesktopFeedBrowser(() => undefined, { timeoutMs: 1000, maxItems: 30, maxBytes: 65536, maxReads: 4 })
  onTestFinished(() => browser.dispose())
  const readItem = vi.fn<DesktopFeedProvider['readItem']>(async (id, flow, item) => {
    expect({ id, flow, item }).toEqual({ id: source.id, flow: 'F4', item: { id: `book:${isbn}`, url: book } })
    const rows = await runFeedCommand(source, detail.command, page, 30, 65536, item[detail.input])
    return { status: 'ok', fetchedAt: '2026-11-07T00:00:00.000Z', items: [...rows] }
  })
  const accountKey = vi.fn<DesktopFeedProvider['accountKey']>(async () => null)
  const provider: DesktopFeedProvider = {
    catalog: () => browser.catalog().filter(value => value.id === source.id), accountKey,
    read: async () => ({ status: 'unavailable' }), search: async () => ({ status: 'unavailable' }), readItem,
  }
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    expect(input instanceof Request ? input.url : String(input)).toBe(chart)
    return Response.json({ title: 'Micro.blog - NYT Best Sellers', feed_url: chart,
      _microblog: { list: 'combined-print-and-e-book-fiction', published_date: '2026-11-15' },
      items: [{ id: isbn, title: 'Native chart book title', url: book, content_text: 'Chart synopsis.',
        _microblog: { isbn, rank: 1, book_author: 'Native Author' } }],
    })
  })
  onTestFinished(() => { transport.mockRestore() })
  const ctx = new Context()
  ctx.provide('desktopFeedProvider', provider)
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  onTestFinished(async () => { await peer.dispose(); await ctx.fiber.dispose() })
  const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} },
    service: 'feedController', signal: new AbortController().signal, uplink: async function* () {} }
  const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({ timeoutMs: 1000 }))
  expect(feeds.catalog().find(value => value.id === source.id)?.available).toContain('F4')
  expect(provider.catalog()).toMatchObject([{ nativeDetail: true, nativeDetailPublic: true }])
  const collected = await feeds.read(source.id, 'F4')
  if (collected.status !== 'ok') throw new Error('Missing registered chart result')
  const first = collected.items[0]
  if (!first?.ref) throw new Error('Missing registered chart reference')
  const ref = first.ref
  const search = await feeds.search({ mode: 'collected', source: source.id, flow: 'F4', query: 'Native chart book title' })
  if (search.status !== 'ok' || !search.items[0]) throw new Error('Missing retained book search')
  expect(search.items[0].ref).toBe(ref)
  const opened = await feeds.readItem(ref)
  expect(opened).toMatchObject({ status: 'ok', hit: { ref, item: { id: `book:${isbn}`, url: book } },
    content: { kind: 'summary', origin: 'native', text: synopsis } })
  expect(transport).toHaveBeenCalledTimes(1)
  expect(readItem).toHaveBeenCalledTimes(1)
  expect(accountKey).not.toHaveBeenCalled()
  if (opened.status !== 'ok') throw new Error('Missing native synopsis read')
  expect({ item: opened.hit.item, content: opened.content }).toMatchSnapshot()
})
