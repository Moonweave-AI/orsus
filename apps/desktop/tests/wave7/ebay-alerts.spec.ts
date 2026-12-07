// @vitest-environment jsdom
/** Saved-search delivery requires eBay's actual alert template, native saved-query links and a verified Gmail original. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import FeedController from '@moonweaveai/cantilune-feed-collector'
import type { DesktopFeedProvider } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { FeedAuthRequiredError, feedPageActorKey } from '../../src/feed-descriptor.ts'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { ebaySavedSearchAlertFeed } from '../../src/feed-sources/wave7/ebay-epic-native.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const MAIL = 'https://mail.google.com/mail/u/0'
const ID = 'msg-f:1715004'
const LEGACY = BigInt('1715004').toString(16)
const QUERY = 'from:ebay@ebay.com'
const SENDER = 'ebay@ebay.com'
const BODY = `<h1>1 NEW: Vintage camera!</h1><h2>New day, new search matches</h2>
<a href="https://www.ebay.com/sch/i.html?_svsrch=1&amp;_sop=10&amp;_nkw=camera">Browse matches</a>
<p><a href="https://www.ebay.com/itm/123456789012">Camera newly listed</a> $25.00</p>
<p>Manage search alerts or unsave a search in My eBay.</p>
<a href="https://www.ebay.com/myb/SavedSearches">Alert settings</a>`

function original(options: {
  sender?: string
  signer?: string
  subject?: string
  body?: string
  legacy?: string
  recipient?: string
} = {}) {
  const raw = `From: eBay <${options.sender ?? SENDER}>
To: ${options.recipient ?? 'owner@example.com'}
Subject: ${options.subject ?? 'Vintage camera: 1 NEW!'}
Content-Type: text/html; charset=UTF-8

${options.body ?? BODY}`
  const escaped = raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return `<table><tr><td>DKIM:</td><td>'PASS' with domain ${options.signer ?? 'ebay.com'}</td></tr></table>
<a class="download-buttons" href="${MAIL}?view=att&amp;th=${options.legacy ?? LEGACY}">Download original</a>
<pre id="raw_message">${escaped}</pre>`
}

function browser(html: string, sender = SENDER, swap = false) {
  const row: unknown[] = []; row[0] = ID; row[1] = [null, sender]; row[6] = '1794000000000'
  const payload: unknown[] = Array.from({ length: 19 }, () => null)
  payload[2] = [[[null, null, null, 'thread-f:1', [row]]]]
  const entry = { url: 'https://mail.google.com/sync/u/0/i/bv', method: 'POST', captureComplete: true,
    requestBodyTruncated: false, responseBodyTruncated: false, responseStatus: 200,
    requestBodyPreview: JSON.stringify([[null, 51, null, QUERY]]), responsePreview: JSON.stringify(payload) }
  vi.stubGlobal('GLOBALS', [...Array<undefined>(9), 'abcdef1234', 'owner@example.com'])
  vi.stubGlobal('location', new URL(MAIL + '/?hl=en#inbox'))
  vi.stubGlobal('document', new DOMParser().parseFromString('<input name="q">', 'text/html'))
  const page = feedPageFixture({
    goto: async (url: string) => {
      vi.stubGlobal('location', new URL(url))
      const input = document.querySelector<HTMLInputElement>('input')
      if (input) input.value = QUERY
    },
    readNetworkCapture: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([entry]), startNetworkCapture: async () => true,
    wait: async () => { throw new Error('No more captures') },
    evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args),
  })
  const sessionFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    expect(url.origin).toBe('https://mail.google.com')
    expect(url.searchParams.get('permmsgid')).toBe(ID)
    if (swap) vi.stubGlobal('GLOBALS', [...Array<undefined>(9), 'abcdef1234', 'different@example.com'])
    return new Response(html, { headers: { 'content-type': 'text/html' } })
  })
  return { page, sessionFetch }
}

function command() {
  const value = ebaySavedSearchAlertFeed.commands.F2
  if (value?.driver !== 'local') throw new Error('Missing eBay saved-search delivery reader')
  return value
}

afterEach(() => vi.unstubAllGlobals())

it('reads the native saved-search notification message without following item, management or unsubscribe links', async () => {
  const fixture = browser(original())
  const result = await command().read({ ...fixture, args: {}, fetch })
  expect(result).toMatchObject([
    { id: ID, title: 'Vintage camera: 1 NEW!', publishedAt: new Date(1794000000000).toISOString() },
  ])
  expect(JSON.stringify(result)).toContain('Camera newly listed')
  expect(fixture.sessionFetch).toHaveBeenCalledTimes(1)
})

it('excludes generic promotions, account notices, receipts, empty matches and substituted saved-search links', async () => {
  for (const options of [
    { subject: 'Order confirmation' }, { subject: 'Invoice for your purchase' }, { subject: 'Security verification' },
    { body: BODY.replace('1 NEW:', '0 NEW:') },
    { body: BODY.replace('Manage search alerts or unsave a search in My eBay.', 'Shop these recommendations.') },
    { body: BODY.replace('_svsrch=1', '_svsrch=0') }, { body: BODY.replace('_sop=10', '_sop=12') },
    { body: BODY.replace('/myb/SavedSearches', '/mye/myebay/savedsellers') },
    { body: BODY.replace('/itm/123456789012', '/deals') },
    { body: BODY.replaceAll('https://www.ebay.com', 'https://www.ebay.com.other.example') },
    { sender: 'member@members.ebay.com' }, { signer: 'ebay.com.other.example' },
    { recipient: 'another@example.com' }, { legacy: 'ffffffff' },
  ]) await expect(command().read({ ...browser(original(options)), args: {}, fetch })).rejects.toThrow()
  const marketing = browser(original(), 'marketing@ebay.com')
  await expect(command().read({ ...marketing, args: {}, fetch })).rejects.toThrow('no authenticated delivered alerts')
  expect(marketing.sessionFetch).not.toHaveBeenCalled()
})

it('discards messages after a Gmail account change and keeps the explicit mailbox choice fixed', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'Ebay')!
  const reader = command()
  expect(source.commands.F2).toBe(reader)
  expect(reader.authPage?.url).toBe(MAIL + '/?hl=en#inbox')
  const fixture = browser(original())
  const key = await feedPageActorKey(source.id, reader.authPage!, fixture.page)
  for (const input of [undefined, 'gmx', 'from:marketing@ebay.com']) {
    await expect(runFeedCommand(source, reader, fixture.page, 20, 80_000, input,
      { signal: AbortSignal.timeout(1000), timeoutMs: 1000, accountKey: key! })).rejects.toThrow('Invalid feed resource')
  }
  await expect(reader.read({ ...browser(original(), SENDER, true), args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('uses the ordinary Gmail account through Host and the worker without issuer credentials, retaining the original ID and full alert', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'Ebay')!
  const reader = command()
  const fixture = browser(original())
  vi.stubGlobal('fetch', fixture.sessionFetch)
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const signal = new AbortController().signal
  const invocation: RemoteInvocation = {
    peer, request: { namespace: 'feeds', method: 'readInput', args: {} },
    service: 'feedController', signal, uplink: async function* () {},
  }
  const read = vi.fn<DesktopFeedProvider['read']>(async (selected, flow, input, cancellation, key) => {
    expect([selected, flow, input]).toEqual([source.id, 'F2', 'gmail'])
    if (!key) throw new Error('Expected the Gmail account fence')
    const items = await runFeedCommand(source, reader, fixture.page, 20, 80_000, input,
      { signal: cancellation ?? signal, timeoutMs: 1000, accountKey: key })
    return { status: 'ok', items: [...items], fetchedAt: '2026-11-07T00:00:00.000Z' }
  })
  ctx.provide('desktopFeedProvider', {
    catalog: () => [{ id: source.id, flows: ['F2'], inputFlows: { F2: 'account' }, autoFlows: ['F2'], loginFlows: ['F2'],
      canConnect: true, nativeDetail: false, nativeSearch: false }],
    accountKey: async () => feedPageActorKey(source.id, reader.authPage!, fixture.page),
    read, search: async () => ({ status: 'unavailable' }), readItem: async () => ({ status: 'unavailable' }),
  })
  try {
    const host = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const result = await host.readInput(source.id, 'F2', 'gmail')
    expect(result).toMatchObject({ status: 'ok', items: [{ id: ID, title: 'Vintage camera: 1 NEW!' }] })
    if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Expected a retained saved-search alert')
    const ref = result.items[0].ref
    expect(read).toHaveBeenCalledTimes(1)
    expect(await host.search({ mode: 'collected', query: 'Camera newly listed', source: source.id }))
      .toMatchObject({ status: 'ok', items: [{ ref, item: { id: ID } }] })
    const detail = await host.readItem(ref)
    expect(detail).toMatchObject({ status: 'ok', hit: { ref, item: { id: ID } }, content: { kind: 'full' } })
    expect(JSON.stringify(detail)).toContain('Camera newly listed')
    expect(fixture.sessionFetch).toHaveBeenCalledTimes(1)
  } finally { await peer.dispose(); await ctx.fiber.dispose() }
})
