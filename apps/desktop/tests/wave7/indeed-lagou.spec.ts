// @vitest-environment jsdom
/** The captured Indeed recommendation template is distinct from keyword alerts and account notices. */
import { afterEach, expect, it, vi } from 'vitest'
import { FeedCollection } from '@moonweaveai/cantilune-feed-collector/collection'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import FeedController from '@moonweaveai/cantilune-feed-collector'
import type { DesktopFeedProvider } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { openCliFeedDescriptors, runFeedCommand } from '../../src/feed-adapters.ts'
import { FeedAuthRequiredError, FeedPublicVerificationRequiredError, feedPageActorKey } from '../../src/feed-descriptor.ts'
import { indeedCompanyJobs, indeedLagouFeeds, indeedRecommendedMail } from '../../src/feed-sources/wave7/indeed-lagou.ts'
import { wave7JobAlertFeeds } from '../../src/feed-sources/wave7/jobs-mails.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const MAIL = 'https://mail.google.com/mail/u/0'
const ID = 'msg-f:1715004'
const LEGACY = BigInt('1715004').toString(16)
const QUERY = 'from:alert@indeed.com'
const SENDER = 'alert@indeed.com'
const SUBJECT = 'You have new recommended jobs: Digital Marketing Manager and 40 more'
const BODY = 'Recommended Jobs for You\nDigital Marketing Manager — Stride Travel — San Francisco, CA\nInternal Communications Associate — Okta — San Francisco, CA'

function original(options: {
  sender?: string
  signer?: string
  recipient?: string
  subject?: string
  body?: string
  legacy?: string
} = {}) {
  return `<table><tr><td>DKIM:</td><td>'PASS' with domain ${options.signer ?? 'indeed.com'}</td></tr></table>
<a class="download-buttons" href="${MAIL}?view=att&amp;th=${options.legacy ?? LEGACY}">Download original</a><pre id="raw_message">From: Indeed Job Alert &lt;${options.sender ?? SENDER}&gt;
To: ${options.recipient ?? 'owner@example.com'}
Subject: ${options.subject ?? SUBJECT}
Content-Type: text/plain; charset=UTF-8

${options.body ?? BODY}</pre>`
}

function browser(html: string, sender = SENDER, swap?: 'actor' | 'session') {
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
    goto: async (url: string) => { vi.stubGlobal('location', new URL(url)); document.querySelector<HTMLInputElement>('input')!.value = QUERY },
    readNetworkCapture: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([entry]), startNetworkCapture: async () => true,
    wait: async () => { throw new Error('No more captures') },
    evaluate: async <T, A>(fn: (args: A) => T, args: A) => fn(args),
  })
  const sessionFetch = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    expect(url.searchParams.get('permmsgid')).toBe(ID)
    if (swap) vi.stubGlobal('GLOBALS', [...Array<undefined>(9), swap === 'session' ? 'changed12345' : 'abcdef1234', swap === 'actor' ? 'other@example.com' : 'owner@example.com'])
    return new Response(html, { headers: { 'content-type': 'text/html' } })
  })
  return { page, sessionFetch }
}

function command() {
  if (indeedRecommendedMail.driver !== 'local') throw new Error('Missing native recommendation mail reader')
  return indeedRecommendedMail
}

afterEach(() => vi.unstubAllGlobals())

it('retains the captured recommendation message after exact Gmail search and original-message verification', async () => {
  expect(command().input).toBeUndefined()
  await expect(command().read({ ...browser(original()), args: {}, fetch })).resolves.toEqual([
    { id: ID, title: SUBJECT, publishedAt: '2026-11-06T21:20:00.000Z', content: BODY },
  ])
})

it.each([
  { subject: 'New matching job alerts' },
  { body: 'New job alert\nDigital Marketing Manager. View job.' },
  { subject: 'Verify your Indeed email address' },
  { signer: 'indeed.com.other.example' },
  { recipient: 'another@example.com' },
  { sender: 'different@indeed.com' },
  { legacy: 'ffffffff' },
])('rejects ordinary alerts, notices, foreign recipients and mismatched message authentication: %j', async (options) => {
  await expect(command().read({ ...browser(original(options)), args: {}, fetch })).rejects.toThrow()
})

it.each(['actor', 'session'] as const)('discards the recommendation if Gmail changes its %s during collection', async (swap) => {
  await expect(command().read({ ...browser(original(), SENDER, swap), args: {}, fetch })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('classifies the same authenticated message as recommendations or saved-alert delivery without overlap', async () => {
  const alerts = wave7JobAlertFeeds.find(source => source.sourceName === 'Indeed')?.commands.F2
  if (alerts?.driver !== 'local') throw new Error('Missing saved job-alert reader')
  const recommendation = original()
  await expect(command().read({ ...browser(recommendation), args: {}, fetch })).resolves.toHaveLength(1)
  await expect(alerts.read({ ...browser(recommendation), args: {}, fetch })).rejects.toThrow('no authenticated delivered alerts')
  const savedAlert = original({ subject: 'Backend Engineer jobs from Indeed',
    body: 'Indeed Daily Job Alert\nBackend Engineer — Example\nEdit job alert\n'
      + 'https://www.indeed.com/alert/manage/0123456789abcdef\nhttps://www.indeed.com/viewjob?jk=abcdef0123456789' })
  await expect(alerts.read({ ...browser(savedAlert), args: {}, fetch })).resolves.toHaveLength(1)
  await expect(command().read({ ...browser(savedAlert), args: {}, fetch })).rejects.toThrow('no authenticated delivered alerts')
})

it('retains and reads the same native mail reference through the browser worker and collection', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === indeedLagouFeeds[0]!.sourceName)!
  const reader = command()
  expect(source.commands.F1).toBe(reader)
  const fixture = browser(original())
  const key = await feedPageActorKey(source.id, reader.authPage!, fixture.page)
  vi.stubGlobal('fetch', fixture.sessionFetch)
  const items = await runFeedCommand(source, reader, fixture.page, 20, 80_000, undefined,
    { signal: AbortSignal.timeout(1000), timeoutMs: 1000, accountKey: key! })
  const collection = new FeedCollection(80_000)
  const result = collection.retain(source.id, 'F1', '', { status: 'ok', fetchedAt: '2026-11-07T00:00:00.000Z', items: [...items] }, key!)
  const visible = collection.snapshots()
  const ref = result.items[0]?.ref
  if (!ref) throw new Error('Missing recommendation message reference')
  const found = collection.search({ mode: 'collected', source: source.id, query: 'Digital Marketing' }, visible)
  expect(found).toMatchObject({ status: 'ok', items: [{ ref, item: { id: ID } }] })
  const read = collection.readItem(ref, visible)
  expect(read).toMatchObject({ status: 'ok', hit: { ref, item: { id: ID } }, content: { kind: 'full', text: BODY } })
  expect({ source: source.sourceName, flow: 'F1', items, content: read.status === 'ok' ? read.content : undefined }).toMatchSnapshot()
  expect(collection.readItem(ref, [])).toMatchObject({ status: 'unavailable' })
})

const COMPANY = 'https://www.indeed.com/cmp/Bluevine'
const JOB = 'f6288f8af00406b1'

function companyBrowser(options: { canonical?: string; owner?: string; job?: string; challenge?: boolean; empty?: boolean } = {}) {
  const page = feedPageFixture({
    goto: async (url: string) => {
      vi.stubGlobal('location', new URL(url))
      const listing = new URL(url).pathname.endsWith('/jobs')
      const html = listing
        ? `<link rel="canonical" href="${options.canonical ?? COMPANY + '/jobs'}"><main><h2><a data-jk="${JOB}"
          href="/cmp/Bluevine/jobs?jk=${JOB}">Senior Full Stack Engineer</a></h2></main>`
        : '<main><h1>Senior Full Stack Engineer</h1><div id="jobDescriptionText">Build reliable services.</div></main>'
      const doc = new DOMParser().parseFromString(options.empty ? '<main>No jobs</main>' : html, 'text/html')
      const anchor = doc.querySelector<HTMLAnchorElement>('a')
      if (anchor) anchor.href = new URL(anchor.getAttribute('href')!, url).href
      const description = doc.querySelector('#jobDescriptionText')
      if (description) Object.defineProperty(description, 'innerText', { value: 'Build reliable services.' })
      if (options.challenge) doc.title = 'Just a moment...'
      vi.stubGlobal('document', doc)
      vi.stubGlobal('_initialData', listing ? undefined : { jobKey: options.job ?? JOB,
        jobInfoWrapperModel: { jobInfoModel: { jobInfoHeaderModel: {
          companyOverviewLink: options.owner ?? COMPANY + '?campaignid=mobvjcmp&from=mobviewjob',
        } } } })
    },
    wait: async () => {},
    evaluate: async <T, A>(fn: (arg: A) => T, arg: A) => fn(arg),
  })
  return page
}

function companyCommand() {
  if (indeedCompanyJobs.driver !== 'local') throw new Error('Missing company-job reader')
  return indeedCompanyJobs
}

it('reads the exact canonical company and checks each job’s native server company link before retaining its full body', async () => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'Indeed')!
  expect(source.commands.F5).toBe(indeedCompanyJobs)
  expect(companyCommand().authentication).toBe('anonymous')
  const items = await runFeedCommand(source, indeedCompanyJobs, companyBrowser(), 20, 80_000, COMPANY,
    { signal: AbortSignal.timeout(1000), timeoutMs: 1000 })
  const collection = new FeedCollection(80_000)
  const retained = collection.retain(source.id, 'F5', COMPANY,
    { status: 'ok', fetchedAt: '2026-11-07T00:00:00.000Z', items: [...items] })
  const visible = collection.snapshots()
  const ref = retained.items[0]?.ref
  if (!ref) throw new Error('Missing canonical-company job reference')
  expect(collection.search({ mode: 'collected', source: source.id, query: 'reliable' }, visible))
    .toMatchObject({ status: 'ok', items: [{ ref, item: { id: JOB } }] })
  const read = collection.readItem(ref, visible)
  expect(read).toMatchObject({ status: 'ok', hit: { ref, item: { id: JOB } }, content: { kind: 'full', text: 'Build reliable services.' } })
  expect({ source: source.sourceName, flow: 'F5', resource: COMPANY, items, content: read.status === 'ok' ? read.content : undefined })
    .toMatchSnapshot()
})

it.each([
  { canonical: 'https://www.indeed.com/cmp/Another-Bluevine/jobs' },
  { owner: '/cmp/Another-Bluevine' },
  { owner: 'https://www.indeed.com.other.example/cmp/Bluevine' },
  { owner: 'https://other@www.indeed.com/cmp/Bluevine' },
  { job: '0123456789abcdef' },
  { empty: true },
])('rejects company ambiguity, foreign detail owners and mismatched native jobs: %j', async (options) => {
  await expect(companyCommand().read({ page: companyBrowser(options), args: { company: COMPANY }, fetch })).rejects.toThrow()
})

it('requests ordinary public verification on an Indeed challenge and rejects display names as company identities', async () => {
  await expect(companyCommand().read({ page: companyBrowser({ challenge: true }), args: { company: COMPANY }, fetch }))
    .rejects.toBeInstanceOf(FeedPublicVerificationRequiredError)
  for (const company of ['Bluevine', 'https://www.indeed.com.other.example/cmp/Bluevine', COMPANY + '?q=Backend']) {
    await expect(companyCommand().read({ page: companyBrowser(), args: { company }, fetch })).rejects.toThrow('exact native Indeed company URL')
  }
})

it.each(['F1', 'F5'] as const)('passes Indeed %s through the Host and worker to same-reference search and full read', async (flow) => {
  const source = openCliFeedDescriptors.find(value => value.sourceName === 'Indeed')!
  const reader = source.commands[flow]!
  const mail = flow === 'F1' ? browser(original()) : undefined
  const page = mail?.page ?? companyBrowser()
  if (mail) vi.stubGlobal('fetch', mail.sessionFetch)
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const signal = new AbortController().signal
  const invocation: RemoteInvocation = { peer, request: { namespace: 'feeds', method: flow === 'F1' ? 'read' : 'readInput', args: {} },
    service: 'feedController', signal, uplink: async function* () {} }
  ctx.provide('desktopFeedProvider', {
    catalog: () => [{ id: source.id, flows: ['F1', 'F5'], inputFlows: { F5: 'account' }, autoFlows: ['F1', 'F5'],
      publicFlows: ['F5'], loginFlows: ['F1'], canConnect: true, nativeDetail: false, nativeSearch: false }],
    accountKey: async () => flow === 'F1' ? feedPageActorKey(source.id, reader.authPage!, page) : null,
    read: async (_source, selected, input, cancellation, key) => {
      expect(selected).toBe(flow)
      const items = await runFeedCommand(source, reader, page, 20, 80_000, input,
        { signal: cancellation ?? signal, timeoutMs: 1000, ...(key ? { accountKey: key } : {}) })
      return { status: 'ok', items: [...items], fetchedAt: '2026-11-07T00:00:00.000Z' }
    },
    search: async () => ({ status: 'unavailable' }), readItem: async () => ({ status: 'unavailable' }),
  } satisfies DesktopFeedProvider)
  try {
    const host = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const result = flow === 'F1' ? await host.read(source.id, flow) : await host.readInput(source.id, flow, COMPANY)
    const id = flow === 'F1' ? ID : JOB
    expect(result).toMatchObject({ status: 'ok', items: [{ id }] })
    if (result.status !== 'ok' || !result.items[0]?.ref) throw new Error('Missing retained Indeed reference')
    const ref = result.items[0].ref
    const found = await host.search({ mode: 'collected', source: source.id, flow, query: flow === 'F1' ? 'Marketing' : 'reliable' })
    const read = await host.readItem(ref)
    expect(found).toMatchObject({ status: 'ok', items: [{ ref, item: { id } }] })
    expect(read).toMatchObject({ status: 'ok', hit: { ref, item: { id } }, content: { kind: 'full' } })
    expect({ flow, id, title: result.items[0].title, content: read.status === 'ok' ? read.content : undefined }).toMatchSnapshot()
    if (flow === 'F1') {
      vi.stubGlobal('GLOBALS', [...Array<undefined>(9), 'abcdef1234', 'different@example.com'])
      expect(await host.readItem(ref)).toMatchObject({ status: 'unavailable' })
    }
  } finally { await peer.dispose(); await ctx.fiber.dispose() }
})
