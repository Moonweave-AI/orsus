/** Archived rankings retain their declared period through collection, search, and summary reads. */
import { runInNewContext } from 'node:vm'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished, vi } from 'vitest'
import FeedController from '../../../../packages/workspace/feed-collector/src/index.ts'
import type { DesktopFeedProvider } from '../../../../packages/workspace/feed-collector/src/desktop-provider.ts'
import { DesktopFeedBrowser } from '../../src/feed-browser.ts'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { ssrnArchivedDownloadFeed } from '../../src/feed-sources/wave7/retired-migrations.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

vi.mock('electron', () => ({ BrowserWindow: vi.fn(), session: {} }))

const issue = 'https://blog.ssrn.com/2026/04/27/top-papers-on-ai-in-law-q1-2026/'
const heading = 'Top Papers on AI in Law Q1 2026'
const paper = '<ul class="wp-block-list"><li><a href="https://papers.ssrn.com/sol3/papers.cfm?abstract_id=6155012">Silicon Formalism</a> by Example Author</li></ul>'
// The captured issue uses separate direct-child WordPress lists; related/sidebar links must stay outside the archive.
const html = `<link rel="canonical" href="${issue}"><article><h1 class="entry-title">${heading}</h1>
  <div class="entry-content"><p>This list includes the top downloaded papers on AI in Law posted in Q1 2026.</p>
    ${paper}<ul><li><a href="https://papers.ssrn.com/sol3/papers.cfm?abstract_id=6289639">AI Regulation</a> by Second Author</li></ul>
    <aside>${paper}</aside></div></article><aside>${paper}</aside>`
const limits = { timeoutMs: 1000, maxItems: 30, maxBytes: 2_097_152, maxReads: 4 }

function command() {
  const value = ssrnArchivedDownloadFeed.commands.F4
  if (value?.driver !== 'local') throw new Error('Missing SSRN archive command')
  return value
}

function registeredSource() {
  const source = openCliFeedDescriptors.find(source => source.sourceName === 'SSRN')
  if (!source?.commands.F4) throw new Error('Missing registered SSRN archive command')
  return source
}

function fixture(content = html, reached = issue) {
  const dom = new JSDOM(content, { url: reached })
  onTestFinished(() => { dom.window.close() })
  const goto = vi.fn(async (url: string) => { expect(['https://blog.ssrn.com', issue]).toContain(url) })
  const page = feedPageFixture({ goto,
    evaluate: async <Args extends unknown[], T>(fn: (...args: Args) => T, ...args: Args): Promise<Awaited<T>> =>
      await (runInNewContext(`(${fn.toString()})(...args)`, {
        document: dom.window.document, location: dom.window.location, URL, args,
      }) as T),
  })
  return { page, goto }
}

it('reads the selected official quarterly download archive in publisher order with exact paper IDs', async () => {
  const { page, goto } = fixture()
  const source = registeredSource()
  const selected = source.commands.F4
  if (!selected) throw new Error('Missing SSRN archive command')
  const items = await runFeedCommand(source, selected, page, limits.maxItems, limits.maxBytes, issue)
  expect(goto.mock.calls).toEqual([['https://blog.ssrn.com'], [issue]])
  expect(items.map(item => item.id)).toEqual(['6155012', '6289639'])
  expect(items[0]?.title).toBe('Silicon Formalism')
  expect(items[0]?.summary).toContain('SSRN archived download list')
  expect(items[0]?.summary).toContain('Q1 2026')
  expect(items[0]?.content).toBeUndefined()
})

it('requires an explicit official archive issue instead of a current chart default', async () => {
  const { page, goto } = fixture()
  for (const issue of [undefined, 'https://evil.example/2026/04/27/top-papers-fixture/', 'https://blog.ssrn.com/category/top-papers/']) {
    await expect(command().read({ page, args: { issue }, fetch })).rejects.toThrow('Select a dated SSRN')
  }
  expect(goto).not.toHaveBeenCalled()
})

it.each([
  html.replace('rel="canonical"', 'rel="alternate"'),
  html.replace('top downloaded papers', 'latest papers'),
  html.replace('posted in Q1 2026', 'posted in Q4 2025'),
  html.replace('abstract_id=6289639', 'abstract_id=6155012'),
  html.replace('https://papers.ssrn.com/sol3/papers.cfm?abstract_id=6155012', 'https://evil.example/paper/6155012'),
])('rejects missing archive scope, wrong canonical identity, duplicate IDs, and foreign paper links', async (content) => {
  await expect(command().read({ page: fixture(content).page, args: { issue }, fetch })).rejects.toThrow()
})

it('rejects a redirected document even when its copied canonical points at the issue', async () => {
  await expect(command().read({ page: fixture(html, 'https://blog.ssrn.com/').page, args: { issue }, fetch })).rejects.toThrow('another archive issue')
})

it('keeps the archive period and same paper ref through normal Host collected search and summary reads', async () => {
  const transport = vi.fn<typeof fetch>(async () => new Response('Index temporarily unavailable', { status: 503 }))
  vi.stubGlobal('fetch', transport)
  onTestFinished(() => { vi.unstubAllGlobals() })
  const { page } = fixture()
  const browser = new DesktopFeedBrowser(() => undefined, limits)
  onTestFinished(() => browser.dispose())
  const provider: DesktopFeedProvider = {
    catalog: () => browser.catalog().filter(source => source.id === ssrnArchivedDownloadFeed.id),
    accountKey: async () => null,
    read: async (_source, flow, input) => {
      if (flow !== 'F4') return { status: 'unavailable' }
      const source = registeredSource()
      const selected = source.commands.F4
      if (!selected) throw new Error('Missing SSRN archive command')
      const items = await runFeedCommand(source, selected, page, limits.maxItems, limits.maxBytes, input)
      return { status: 'ok', items: [...items], fetchedAt: '2026-11-07T00:00:00.000Z' }
    },
    search: async () => ({ status: 'unavailable' }),
    readItem: async () => ({ status: 'unavailable' }),
  }
  const ctx = new Context()
  ctx.provide('desktopFeedProvider', provider)
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: 'read', args: {} },
    service: 'feedController', signal: new AbortController().signal, uplink: async function* () {} }
  const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({ timeoutMs: 1000 }))
  onTestFinished(async () => { await peer.dispose(); await ctx.fiber.dispose() })
  const source = feeds.catalog().find(source => source.id === ssrnArchivedDownloadFeed.id)
  expect(source?.unavailableReasons?.F4).toBe('desktop-only')
  expect(provider.catalog()[0]?.flows).toContain('F4')
  const read = await feeds.readInput(ssrnArchivedDownloadFeed.id, 'F4', issue)
  if (read.status !== 'ok' || !read.items[0]?.ref) throw new Error('Missing retained SSRN archive')
  const first = read.items[0]
  const search = await feeds.search({ mode: 'collected', source: ssrnArchivedDownloadFeed.id, flow: 'F4', query: 'Silicon Formalism' })
  if (search.status !== 'ok' || !search.items[0]) throw new Error('Missing collected SSRN search')
  expect(search.items[0].ref).toBe(first.ref)
  const detail = await feeds.readItem(search.items[0].ref)
  expect(detail).toMatchObject({ status: 'ok', hit: { ref: first.ref, item: { id: '6155012' } }, content: { kind: 'summary' } })
  if (detail.status !== 'ok' || detail.content.kind !== 'summary' || typeof detail.content.text !== 'string') throw new Error('Missing retained SSRN summary')
  expect(detail.content.text).toContain('SSRN archived download list')
  expect(transport.mock.calls.map(([request]) => typeof request === 'string' ? request : request instanceof URL ? request.href : request.url))
    .toEqual(['https://api.crossref.org/works/10.2139%2Fssrn.6155012'])
  expect({ item: detail.hit.item, content: detail.content }).toMatchSnapshot()
})
