/** Engadget's award edition keeps the published category and winner identities. */
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { expect, it, vi } from 'vitest'
import FeedController from '../../src/index.ts'
import { engadgetAwardDetails, engadgetBestOf2026 } from '../../src/platform-batches/wave4/d11-engadget-awards.ts'

const edition = 'https://www.engadget.com/2274600/engadgets-best-of-2026/'
const page = `<link rel="canonical" href="${edition}">
  <article class="news-post"><div class="news-article"><h1>Engadget's best of 2026</h1></div><div class="news-article">
    <h2>Best Android phone: Test Phone</h2><div class="columns-holder"><p>Phone rationale.</p></div></div><div class="news-article">
    <h2>Best iPhone: Test Pro</h2><div class="columns-holder"><p>Pro rationale.</p></div></div><div class="news-article">
    <h2>Upcoming categories</h2><div class="columns-holder"><p>Best earbuds will arrive later.</p></div></div><div class="news-article">
    <h2>How we picked the Engadget Best of 2026 awards</h2>
    <div class="columns-holder"><p>We categorize products on a 100-point scale.</p></div>
  </div></article>`

it('keeps publisher order and excludes upcoming categories and unrelated pages', () => {
  const parse = engadgetBestOf2026.parse
  if (!parse) throw new Error('Missing Engadget awards reader')
  expect(parse(page).map(({ title, summary }) => [title, summary])).toEqual([
    ['Best Android phone: Test Phone', 'Phone rationale.'],
    ['Best iPhone: Test Pro', 'Pro rationale.'],
  ])
  expect(() => parse(page.replace('100-point scale', 'latest roundups'))).toThrow('Engadget award methodology is unavailable')
  expect(() => parse(page.replace(edition, 'https://example.test/'))).toThrow('Engadget Best of 2026 awards are unavailable')
})

it('reads the selected winner rationale and rejects changed winners', () => {
  const item = engadgetBestOf2026.parse?.(page)[0]
  if (!item) throw new Error('Missing Engadget award fixture')
  expect(engadgetAwardDetails.resolve(item, 'F4')?.href).toBe(edition)
  expect(engadgetAwardDetails.resolve(item, 'F5')).toBeUndefined()
  expect(engadgetAwardDetails.resolve({ ...item, title: 'Best Android phone: Other Phone' }, 'F4')).toBeUndefined()
  expect(engadgetAwardDetails.parse(page, item)).toEqual({ text: 'Phone rationale.', format: 'text' })
  expect(engadgetAwardDetails.parse(page.replace('Test Phone', 'Other Phone'), item)).toBeUndefined()
})


it('exposes the exact retained publisher item and native synopsis', async () => {
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(page)).mockResolvedValueOnce(new Response(page))
  vi.stubGlobal('fetch', fetcher)
  try {
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'read', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const source = feeds.catalog().find(entry => entry.name === 'Engadget')
    if (!source) throw new Error('Missing publisher catalog source')
    const result = await feeds.read(source.id, 'F4')
    if (result.status !== 'ok') throw new Error('Publisher board did not collect')
    const search = await feeds.search({ mode: 'collected', source: source.id, flow: 'F4', query: 'Test Pro' })
    const hit = search.status === 'ok' && search.items[0]
    if (!hit || !result.items.some(item => item.ref === hit.ref && item.id === hit.item.id)) throw new Error('Publisher item was not retained')
    const detail = await feeds.readItem(hit.ref)
    if (detail.status !== 'ok') throw new Error('Native synopsis unavailable')
    expect(detail.hit).toEqual(hit)
    await expect(JSON.stringify({ source: hit.source, flow: hit.flow, item: hit.item, content: detail.content }, null, 2) + '\n')
      .toMatchFileSnapshot('../expected/engadget-award-retained.json')
    expect(fetcher.mock.calls.map(([input]) => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url))).toEqual([edition, edition])
  } finally {
    vi.unstubAllGlobals()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})
