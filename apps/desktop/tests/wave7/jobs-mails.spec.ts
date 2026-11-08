// @vitest-environment jsdom
/** Publisher job alerts require an authenticated Gmail original and an actual alert body. */
import { afterEach, expect, it, vi } from 'vitest'
import { FeedAuthRequiredError } from '../../src/feed-descriptor.ts'
import { wave7JobAlertFeeds } from '../../src/feed-sources/wave7/jobs-mails.ts'
import { loadOpenCliCommand, openCliFeedDescriptors } from '../../src/feed-adapters.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const MAIL = 'https://mail.google.com/mail/u/0'
const ID = 'msg-f:1715004'
const LEGACY = BigInt('1715004').toString(16)
const KEY = 'abcdef1234'
function original(sender: string, content: string, signer = sender.split('@')[1]!, legacy = LEGACY) {
  return `<table><tr><td>DKIM:</td><td>'PASS' with domain ${signer}</td></tr></table><a class="download-buttons" href="${MAIL}?view=att&amp;th=${legacy}">Download original</a><pre id="raw_message">From: Publisher &lt;${sender}&gt;
Subject: New matching job alerts
To: owner@example.com
Content-Type: text/plain; charset=UTF-8

${content}
</pre>`
}
function browser(sender: string, html: string, changedAccount = false) {
  const query = `from:${sender}`
  const row: unknown[] = []; row[0] = ID; row[1] = [null, sender]; row[6] = '1794000000000'
  const payload: unknown[] = Array.from({ length: 19 }, () => null)
  payload[2] = [[[null, null, null, 'thread-f:1', [row]]]]
  const entry = { url: 'https://mail.google.com/sync/u/0/i/bv', method: 'POST', captureComplete: true,
    requestBodyTruncated: false, responseBodyTruncated: false, responseStatus: 200,
    requestBodyPreview: JSON.stringify([[null, 51, null, query]]), responsePreview: JSON.stringify(payload) }
  vi.stubGlobal('GLOBALS', [...Array<undefined>(9), KEY, 'owner@example.com'])
  vi.stubGlobal('location', new URL(MAIL + '/?hl=en#inbox'))
  vi.stubGlobal('document', new DOMParser().parseFromString('<input name="q">', 'text/html'))
  const page = feedPageFixture({
    goto: async (url: string) => { vi.stubGlobal('location', new URL(url)); document.querySelector<HTMLInputElement>('input')!.value = query },
    readNetworkCapture: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([entry]), startNetworkCapture: async () => true,
    wait: async () => { throw new Error('No more captures') },
    evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args),
  })
  const sessionFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url); expect(url.searchParams.get('permmsgid')).toBe(ID)
    if (changedAccount) vi.stubGlobal('GLOBALS', [...Array<undefined>(9), KEY, 'different@example.com'])
    return new Response(html, { headers: { 'content-type': 'text/html' } })
  })
  return { page, sessionFetch }
}
function command(name: string) {
  const result = wave7JobAlertFeeds.find(source => source.sourceName === name)!.commands.F2!
  if (result.driver !== 'local') throw new Error('Missing local alert reader')
  return result
}
afterEach(() => vi.unstubAllGlobals())

it.each([
  ['Indeed', 'alert@indeed.com',
    'Indeed Daily Job Alert\nBackend Engineer — Example\nEdit job alert\nhttps://www.indeed.com/alert/manage/0123456789abcdef\nhttps://www.indeed.com/viewjob?jk=abcdef0123456789',
    'Indeed Daily Job Alert\nBackend Engineer — Example\nEdit job alert'],
  ['Glassdoor', 'noreply@glassdoor.com', 'Glassdoor Jobs\nBackend Engineer — Example — Remote\nView job',
    'Glassdoor Jobs\nBackend Engineer — Example — Remote\nView job'],
])('retains %s delivered alert message and body after its exact Gmail search and original-message proof', async (name, sender, content, expected) => {
  const reader = command(name); const fixture = browser(sender, original(sender, content))
  expect(reader.input).toBeUndefined()
  expect(reader.origin).toBe(MAIL + '/?hl=en#inbox')
  await expect(reader.read({ ...fixture, args: {}, fetch })).resolves.toEqual([{ id: ID, title: 'New matching job alerts', publishedAt: new Date(1794000000000).toISOString(), content: expected }])
})

it('rejects non-alert account messages, wrong DKIM, and a mismatched original message', async () => {
  const reader = command('Glassdoor'); const sender = 'noreply@glassdoor.com'
  for (const html of [original(sender, 'Glassdoor Jobs\nVerify your email address.'), original(sender, 'Glassdoor Jobs\nView job', 'attacker.example'), original(sender, 'Glassdoor Jobs\nView job', 'glassdoor.com', 'ffffffff')]) {
    await expect(reader.read({ ...browser(sender, html), args: {}, fetch })).rejects.toThrow()
  }
})

it('discards job alerts when the Gmail account changes during the original-message request', async () => {
  const reader = command('Indeed'); const sender = 'alert@indeed.com'
  const content = 'Indeed Daily Job Alert\nBackend Engineer\nEdit job alert\nhttps://www.indeed.com/alert/manage/0123456789abcdef\nhttps://www.indeed.com/viewjob?jk=abcdef0123456789'
  const fixture = browser(sender, original(sender, content), true)
  await expect(reader.read({ ...fixture, args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('requires native saved-alert controls and job identities while excluding recommendation delivery', async () => {
  const reader = command('Indeed'); const sender = 'alert@indeed.com'
  for (const content of [
    'New jobs for you. View job.',
    'Indeed Daily Job Alert\nVerify your email address.\nEdit job alert',
    'Indeed Daily Job Alert\nBackend Engineer\nhttps://www.indeed.com/viewjob?jk=abcdef0123456789',
    'Indeed Daily Job Alert\nEdit job alert\nhttps://www.indeed.com.other.example/viewjob?jk=abcdef0123456789',
    'Recommended Jobs for You\nIndeed Daily Job Alert\nEdit job alert\nhttps://www.indeed.com/alert/manage/0123456789abcdef\nhttps://www.indeed.com/viewjob?jk=abcdef0123456789',
  ]) await expect(reader.read({ ...browser(sender, original(sender, content)), args: {}, fetch })).rejects.toThrow()
})

it('loads both alert flows from the complete merged catalog while preserving native source sign-in', async () => {
  for (const name of ['Indeed', 'Glassdoor']) {
    const source = openCliFeedDescriptors.find(entry => entry.sourceName === name)
    if (!source?.commands.F2) throw new Error('Missing merged publisher alerts')
    expect(source.loginUrl).not.toBe(MAIL + '/?hl=en#inbox')
    expect(source.commands.F2.authPage?.url).toBe(MAIL + '/?hl=en#inbox')
    expect(source.commands.F2).toBe(command(name))
    await expect(loadOpenCliCommand(source.commands.F2)).resolves.toMatchObject({ access: 'read', browser: true })
  }
  const glassdoor = openCliFeedDescriptors.find(entry => entry.sourceName === 'Glassdoor')
  expect(glassdoor?.loginUrl).toBe('https://www.glassdoor.com/recruiter/matches')
  expect(glassdoor?.commands.F1?.authPage?.url).not.toBe(MAIL + '/?hl=en#inbox')
})
