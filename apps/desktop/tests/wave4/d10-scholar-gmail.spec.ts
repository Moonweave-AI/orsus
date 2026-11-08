// @vitest-environment jsdom
/** Google Scholar alert reads use one exact Gmail search, mailbox and authenticated original message. */
import { afterEach, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError, FeedUnavailableError, feedPageActorKey } from '../../src/feed-descriptor.ts'
import { runFeedCommand, openCliFeedDescriptors } from '../../src/feed-adapters.ts'
import { scholarGmailCommand } from '../../src/feed-sources/wave4/d10-scholar-gmail.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const SENDER = 'scholaralerts-noreply@google.com'
const QUERY = `from:${SENDER}`
const MAIL = 'https://mail.google.com/mail/u/0'
const KEY = 'abcdef1234'
const ID = 'msg-f:1715004'
const LEGACY = '1a2b3c'
const WHEN = 1_762_400_000_000
const HEADERS = { 'content-type': 'text/html; charset=UTF-8' }

function localScholar() {
  const reader = scholarGmailCommand
  if (reader.driver !== 'local' || !reader.authPage) throw new Error('Expected the local Gmail Scholar reader and account verifier')
  return { reader, authPage: reader.authPage }
}

const { reader, authPage } = localScholar()

function message(id: string, sender: string) {
  const row: unknown[] = []
  row[0] = id
  row[1] = [null, sender]
  row[6] = String(WHEN)
  return row
}

function capture(rows: unknown[], changes: Record<string, unknown> = {}) {
  const response: unknown[] = Array.from({ length: 19 }, () => null)
  response[2] = rows.length ? [[[null, null, null, 'thread-f:123', rows]]] : null
  return {
    url: 'https://mail.google.com/sync/u/0/i/bv?rt=r&pt=ji', method: 'POST',
    captureComplete: true, requestBodyTruncated: false, responseBodyTruncated: false, responseStatus: 200,
    requestBodyPreview: JSON.stringify([[null, 51, null, QUERY]]),
    responsePreview: ")]}'\n" + JSON.stringify(response), ...changes,
  }
}

function original({ signer = 'google.com', from = SENDER, messageId = LEGACY, dkim = 'PASS' } = {}) {
  return `<table><tr><td>DKIM:</td><td>'${dkim}' with domain ${signer} <a>Learn more</a></td></tr></table>
    <a class="download-buttons" href="${MAIL}?view=att&amp;th=${messageId}">Download original</a>
    <pre id="raw_message">From: Google Scholar &lt;${from}&gt;
Subject: =?UTF-8?Q?New_papers_on_caf=C3=A9?=
Authentication-Results: mx.google.com; dkim=pass header.i=@google.com
Content-Type: text/plain; charset=UTF-8
Content-Transfer-Encoding: quoted-printable

A new paper about caf=C3=A9.
https://scholar.google.com/scholar_alerts?token=3Dprivate
</pre>`
}

function browser(entries: unknown[], source = original(), after?: string) {
  vi.stubGlobal('GLOBALS', [...Array<undefined>(9), KEY, 'owner@example.com'])
  vi.stubGlobal('location', new URL(MAIL + '/?hl=en#inbox'))
  vi.stubGlobal('document', new DOMParser().parseFromString('<input name="q">', 'text/html'))
  const goto = vi.fn(async (url: string) => {
    vi.stubGlobal('location', new URL(url))
    document.querySelector<HTMLInputElement>('input')!.value = new URL(url).hash.startsWith('#search/') ? QUERY : ''
  })
  const readNetworkCapture = vi.fn().mockResolvedValueOnce([]).mockResolvedValue(entries)
  const sessionFetch = vi.fn<typeof fetch>().mockImplementation(async () => {
    if (after) vi.stubGlobal('GLOBALS', [...Array<undefined>(9), KEY, after])
    return new Response(source, { headers: HEADERS })
  })
  const page = feedPageFixture({
    goto, readNetworkCapture, startNetworkCapture: vi.fn(async () => true),
    wait: vi.fn(async () => { throw new FeedUnavailableError('Fixture has no further captures') }),
    evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args),
  })
  return { page, goto, sessionFetch }
}

afterEach(() => vi.unstubAllGlobals())

it('keeps only exact per-message senders from the fixed search and decodes the selected original body', async () => {
  const unrelated = capture([message('msg-f:9', SENDER)], { requestBodyPreview: '[[null,51,null,"from:someone@other.example"]]' })
  const otherSlot = capture([message('msg-f:8', SENDER)], { url: 'https://mail.google.com/sync/u/1/i/bv' })
  const found = capture([message('#' + ID, SENDER), message('msg-f:42', 'unrelated@example.com')])
  const fixture = browser([unrelated, otherSlot, found])
  const fetch = vi.fn<typeof globalThis.fetch>()
  await expect(reader.read({ ...fixture, args: {}, fetch })).resolves.toEqual([{
    id: ID, title: 'New papers on café', publishedAt: new Date(WHEN).toISOString(), content: 'A new paper about café.',
  }])
  expect(fetch).not.toHaveBeenCalled()
  expect(fixture.sessionFetch).toHaveBeenCalledTimes(1)
  const url = fixture.sessionFetch.mock.calls[0]![0]
  expect(new Request(url).url).toBe(MAIL + `?ik=${KEY}&view=om&permmsgid=msg-f%3A1715004&hl=en`)
})

it.each([
  ['wrong signing domain', original({ signer: 'google.com.attacker.example' })],
  ['failed provider verdict with a forged passing header', original({ dkim: 'FAIL' })],
  ['display-name impostor', original({ from: 'other@google.com' })],
  ['multiple From mailboxes', original({ from: SENDER + '&gt;, Other &lt;other@google.com' })],
])('excludes an alert with %s', async (_label, source) => {
  const fixture = browser([capture([message(ID, SENDER)])], source)
  await expect(reader.read({ ...fixture, args: {}, fetch: vi.fn() })).resolves.toEqual([])
})

it('rejects a different original message, an incomplete response and account replacement', async () => {
  const good = capture([message(ID, SENDER)])
  await expect(reader.read({ ...browser([good], original({ messageId: '123' })), args: {}, fetch: vi.fn() }))
    .rejects.toThrow('selected original message')
  await expect(reader.read({ ...browser([capture([], { responseBodyTruncated: true })]), args: {}, fetch: vi.fn() }))
    .rejects.toBeInstanceOf(FeedUnavailableError)
  await expect(reader.read({ ...browser([good], original(), 'switched@example.com'), args: {}, fetch: vi.fn() }))
    .rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('keeps the registered Gmail resource separate from blank and arbitrary mailbox input', async () => {
  const descriptor = openCliFeedDescriptors.find(item => item.sourceName === 'Google Scholar')
  if (!descriptor) throw new Error('Expected the registered Google Scholar source')
  const fixture = browser([capture([])])
  const key = await feedPageActorKey(descriptor.id, authPage, fixture.page)
  if (!key) throw new Error('Expected the signed-in Gmail account')
  const timing = { signal: AbortSignal.timeout(1000), timeoutMs: 1000, accountKey: key }
  for (const input of [undefined, 'gmx', 'from:other@example.com']) {
    await expect(runFeedCommand(descriptor, reader, fixture.page, 10, 80_000, input, timing)).rejects.toThrow('Invalid feed resource')
  }
  await expect(runFeedCommand(descriptor, reader, fixture.page, 10, 80_000, 'gmail', timing)).resolves.toEqual([])
})
