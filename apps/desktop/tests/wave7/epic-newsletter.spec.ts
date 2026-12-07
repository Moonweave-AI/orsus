// @vitest-environment jsdom
/** Epic subscriptions use delivered MIME messages authenticated by Gmail, with native newsletter membership evidence. */
import { afterEach, expect, it, vi } from 'vitest'
import { FeedCollection } from '@moonweaveai/cantilune-feed-collector/collection'
import { FeedAuthRequiredError, feedPageActorKey } from '../../src/feed-descriptor.ts'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { epicNewsletterFeed } from '../../src/feed-sources/wave7/ebay-epic-native.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const MAIL = 'https://mail.google.com/mail/u/0'
const ID = 'msg-f:1715004'
const LEGACY = BigInt('1715004').toString(16)
const QUERY = 'from:(@email.epicgames.com)'
const SENDER = 'store@email.epicgames.com'
const BODY = 'Epic Games Store\nExplore this week’s games and news.\nhttps://store.epicgames.com/en-US/news'

function original(options: {
  sender?: string
  signer?: string
  subject?: string
  body?: string
  unsubscribe?: boolean
  legacy?: string
  recipient?: string
} = {}) {
  const sender = options.sender ?? SENDER
  const raw = `From: Epic &lt;${sender}&gt;
To: ${options.recipient ?? 'owner@example.com'}
Subject: ${options.subject ?? 'This week on the Epic Games Store'}
${options.unsubscribe === false ? '' : 'List-Unsubscribe: &lt;https://www.epicgames.com/account/messaging&gt;\n'}Content-Type: text/plain; charset=UTF-8

${options.body ?? BODY}`
  return `<table><tr><td>DKIM:</td><td>'PASS' with domain ${options.signer ?? 'email.epicgames.com'}</td></tr></table>
<a class="download-buttons" href="${MAIL}?view=att&amp;th=${options.legacy ?? LEGACY}">Download original</a><pre id="raw_message">${raw}</pre>`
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
    expect(url.searchParams.get('permmsgid')).toBe(ID)
    if (swap) vi.stubGlobal('GLOBALS', [...Array<undefined>(9), 'abcdef1234', 'different@example.com'])
    return new Response(html, { headers: { 'content-type': 'text/html' } })
  })
  return { page, sessionFetch }
}

function command() {
  const value = epicNewsletterFeed.commands.F2
  if (value?.driver !== 'local') throw new Error('Missing delivered Epic newsletter reader')
  return value
}

afterEach(() => vi.unstubAllGlobals())

it('retains a delivered opt-in newsletter using its native message ID and inert full text', async () => {
  const fixture = browser(original())
  const reader = command()
  expect(reader.input).toEqual({ kind: 'account', argument: 'mailbox', pattern: 'gmail' })
  await expect(reader.read({ ...fixture, args: {}, fetch })).resolves.toEqual([
    { id: ID, title: 'This week on the Epic Games Store', publishedAt: new Date(1794000000000).toISOString(),
      content: 'Epic Games Store\nExplore this week’s games and news.' },
  ])
})

it('requires the actual authenticated sender, native opt-out header and Store content rather than transaction mail', async () => {
  for (const options of [
    { unsubscribe: false }, { signer: 'email.epicgames.com.other.example' }, { sender: 'other@email.epicgames.com' },
    { subject: 'Your Epic Games Store receipt' }, { subject: 'Verification code' },
    { body: 'Epic Games Store\nReset your password.\nhttps://store.epicgames.com/en-US/' },
    { body: 'Epic Games Store\nNews\nhttps://store.epicgames.com.other.example/' },
    { legacy: 'ffffffff' }, { recipient: 'another@example.com' },
  ]) await expect(command().read({ ...browser(original(options)), args: {}, fetch })).rejects.toThrow()
  for (const sender of ['help@accts.epicgames.com', 'store@email.epicgames.com.other.example', 'store@other.example']) {
    const fixture = browser(original({ sender }), sender)
    await expect(command().read({ ...fixture, args: {}, fetch })).rejects.toThrow('no authenticated delivered alerts')
    expect(fixture.sessionFetch).not.toHaveBeenCalled()
  }
})

it('accepts only the explicit Gmail view and discards mail after an account replacement', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'Epic Games Store')!
  const reader = command()
  expect(source.commands.F2).toBe(reader)
  const fixture = browser(original())
  const key = await feedPageActorKey(source.id, reader.authPage!, fixture.page)
  for (const input of [undefined, 'gmx', 'from:other@example.com']) {
    await expect(runFeedCommand(source, reader, fixture.page, 20, 80_000, input,
      { signal: AbortSignal.timeout(1000), timeoutMs: 1000, accountKey: key! })).rejects.toThrow('Invalid feed resource')
  }
  vi.stubGlobal('fetch', fixture.sessionFetch)
  const items = await runFeedCommand(source, reader, fixture.page, 20, 80_000, 'gmail',
    { signal: AbortSignal.timeout(1000), timeoutMs: 1000, accountKey: key! })
  expect(items).toMatchObject([{ id: ID, content: { format: 'text', text: 'Epic Games Store\nExplore this week’s games and news.' } }])
  const collection = new FeedCollection(80_000)
  const retained = collection.retain(source.id, 'F2', 'gmail',
    { status: 'ok', fetchedAt: '2026-11-07T00:00:00.000Z', items: [...items] }, key!)
  const visible = collection.snapshots()
  const ref = retained.items[0]?.ref
  if (!ref) throw new Error('Missing retained native message reference')
  expect(collection.search({ mode: 'collected', query: 'Explore', source: source.id }, visible))
    .toMatchObject({ status: 'ok', items: [{ ref, item: { id: ID } }] })
  expect(collection.readItem(ref, visible)).toMatchObject({ status: 'ok', hit: { ref, item: { id: ID } },
    content: { kind: 'full', text: 'Epic Games Store\nExplore this week’s games and news.' } })
  await expect(command().read({ ...browser(original(), SENDER, true), args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})
