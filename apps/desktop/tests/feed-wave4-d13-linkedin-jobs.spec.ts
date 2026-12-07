import { webcrypto } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { Context } from '@moonweaveai/cordis'
import { Peer } from '@moonweaveai/cantilune-client-connection'
import FeedController from '@moonweaveai/cantilune-feed-collector'
import type { DesktopFeedProvider } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../src/feed-descriptor.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const origin = 'https://www.linkedin.com'
const tracker = `${origin}/jobs-tracker/?stage=saved`
const recommended = `${origin}/jobs/collections/recommended/`
const source = openCliFeedDescriptors.find(item => item.sourceName === 'LinkedIn Jobs')
const command = source?.commands.F6
const recommendations = source?.commands.F1
const followed = source?.commands.F2
if (!source || command?.driver !== 'local' || !command.authPage || recommendations?.driver !== 'local' || !recommendations.authPage
  || followed?.driver !== 'local' || !followed.authPage) {
  throw new Error('Missing LinkedIn Jobs descriptors')
}
const probe = command.authPage

function trackerModel(options: { changeActor?: boolean; dropOffset?: boolean } = {}) {
  let location = new URL(tracker)
  let probes = 0
  const goto = vi.fn((value: string) => {
    location = new URL(value)
    if (options.dropOffset) location.searchParams.delete('start')
  })
  const actorFetch = vi.fn((url: string, init: RequestInit) => {
    expect(url).toBe(`${origin}/voyager/api/me`)
    expect(init).toMatchObject({ credentials: 'include', redirect: 'error', headers: { 'csrf-token': 'ajax:123' } })
    const id = ++probes > 2 && options.changeActor ? 'actor-b' : 'actor-a'
    return Response.json({ plainId: id, miniProfile: { publicIdentifier: id } })
  })
  const evaluate = (program: (...args: never[]) => unknown, ...args: unknown[]): unknown => {
    const item = (href: string, innerText: string) => ({ href, innerText, closest: () => null })
    const job = (id: string, title: string) => item(`${origin}/jobs/view/native-role-${id}/?trk=tracker`, title)
    const rows = location.searchParams.has('start') ? [job('101', 'Overlap'), job('102', 'Job 2')]
      : [job('101', 'Job 1'), item('https://evil.example/jobs/view/103', 'Foreign job')]
    const main = { querySelector: () => null, querySelectorAll: (selector: string) => selector.startsWith('ul') ? [{ textContent: '2' }] : rows }
    return runInNewContext(`(${program.toString()})(...args)`, {
      args, location, document: { cookie: 'JSESSIONID="ajax:123"', querySelector: () => main }, fetch: actorFetch,
      URL, URLSearchParams, TextEncoder, TextDecoder, AbortSignal, crypto: webcrypto, setTimeout, __name: (value: unknown) => value,
    })
  }
  return { page: feedPageFixture({ goto, evaluate }), goto }
}

it('reads only the saved tracker and deduplicates the bounded second page', async () => {
  const { page, goto } = trackerModel()
  const accountKey = await feedPageActorKey(source.id, probe, page)
  if (!accountKey) throw new Error('Missing verified LinkedIn actor')
  const rows = await runFeedCommand(source, command, page, 20, 10_000, undefined,
    { accountKey, signal: new AbortController().signal, timeoutMs: 5000 })
  expect(rows).toEqual([{ id: '101', title: 'Job 1', url: `${origin}/jobs/view/101/` }, { id: '102', title: 'Job 2', url: `${origin}/jobs/view/102/` }])
  expect(goto.mock.calls).toEqual([[tracker], [`${tracker}&start=10`]])
})

it('rejects an account change or a discarded tracker page offset', async () => {
  const changing = trackerModel({ changeActor: true })
  const accountKey = await feedPageActorKey(source.id, probe, changing.page)
  if (!accountKey) throw new Error('Missing verified LinkedIn actor')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 5000 }
  await expect(runFeedCommand(source, command, changing.page, 20, 10_000, undefined, timing)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(runFeedCommand(source, command, trackerModel({ dropOffset: true }).page, 20, 10_000, undefined, timing))
    .rejects.toThrow('LinkedIn Saved Jobs unavailable')
})

function recommendedModel(options: { normalized?: boolean; status?: number; wrongCollection?: boolean } = {}) {
  let location = new URL(tracker)
  const goto = vi.fn((value: string) => { location = new URL(value) })
  const fetch = vi.fn((value: string, init: RequestInit) => {
    const url = new URL(value)
    if (url.pathname === '/voyager/api/me') return Response.json({ plainId: 'actor-a', miniProfile: { publicIdentifier: 'actor-a' } })
    expect(location.href).toBe(recommended)
    expect(url.origin).toBe(origin)
    expect(url.pathname).toBe('/voyager/api/graphql')
    expect(url.searchParams.get('variables')).toBe('(count:25,jobCollectionSlug:recommended,query:(origin:GENERIC_JOB_COLLECTIONS_LANDING),start:0)')
    expect(url.searchParams.get('queryId')).toBe('voyagerJobsDashJobCards.e5b6b761ede078dabe8ad857aa42c220')
    expect(init).toMatchObject({ credentials: 'include', redirect: 'error',
      headers: { 'csrf-token': 'ajax:123', 'x-restli-protocol-version': '2.0.0' } })
    if (options.status) return new Response(null, { status: options.status })
    const entry = (id: string, kind = 'JOB_COLLECTIONS_RECOMMENDED') => ({
      $type: 'com.linkedin.voyager.dash.jobs.JobPostingCard', entityUrn: `urn:li:fsd_jobPostingCard:(${id},${kind})`,
      jobPostingTitle: `Job ${id}`, primaryDescription: { text: 'Employer' }, secondaryDescription: { text: 'Remote' },
      footerItems: [{ type: 'LISTED_DATE', timeAt: 1_781_820_367_000 }],
    })
    const rows = options.wrongCollection ? [entry('10', 'JOB_DETAILS')] : [entry('31'), entry('25'), entry('31'), entry('10', 'JOB_DETAILS')]
    const elements = rows.map(card => ({ jobCard: options.normalized ? { '*jobPostingCard': card.entityUrn } : { jobPostingCard: card } }))
    const data = { jobsDashJobCardsByJobCollections: { elements } }
    return Response.json(options.normalized ? { data: { data }, included: rows } : { data })
  })
  const evaluate = (program: (...args: never[]) => unknown, ...args: unknown[]): unknown => runInNewContext(`(${program.toString()})(...args)`, {
    args, location, document: { cookie: 'JSESSIONID="ajax:123"' }, fetch, URL, TextEncoder, TextDecoder, AbortSignal,
    crypto: webcrypto, __name: (value: unknown) => value,
  })
  return feedPageFixture({ goto, evaluate })
}

it.each([false, true])('reads the exact recommended collection and keeps native order (normalized=%s)', async (normalized) => {
  const page = recommendedModel({ normalized })
  const accountKey = await feedPageActorKey(source.id, probe, page)
  if (!accountKey) throw new Error('Missing verified LinkedIn actor')
  const rows = await runFeedCommand(source, recommendations, page, 20, 10_000, undefined,
    { accountKey, signal: new AbortController().signal, timeoutMs: 5000 })
  expect(rows).toEqual(['31', '25'].map(id => ({ id, title: `Job ${id}`, url: `${origin}/jobs/view/${id}/`,
    summary: 'Employer · Remote', publishedAt: '2026-06-18T22:06:07.000Z' })))
})

it('rejects a denied recommended collection or a response containing only unrelated cards', async () => {
  const denied = recommendedModel({ status: 403 })
  const accountKey = await feedPageActorKey(source.id, probe, denied)
  if (!accountKey) throw new Error('Missing verified LinkedIn actor')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 5000 }
  await expect(runFeedCommand(source, recommendations, denied, 20, 10_000, undefined, timing)).rejects.toBeInstanceOf(FeedAuthRequiredError)
  await expect(runFeedCommand(source, recommendations, recommendedModel({ wrongCollection: true }), 20, 10_000, undefined, timing))
    .rejects.toThrow('LinkedIn recommendations unavailable')
})

function followedModel(options: {
  wrongRelationship?: boolean
  wrongEmployer?: boolean
  empty?: boolean
  changeActor?: boolean
  stalePage?: boolean
} = {}) {
  const { window } = new JSDOM('', { url: tracker })
  let location = new URL(tracker)
  let probes = 0
  window.document.cookie = 'JSESSIONID="ajax:123"'
  const fetch = vi.fn((value: string, init: RequestInit) => {
    const url = new URL(value)
    expect(url.origin).toBe(origin)
    expect(init.redirect).toBe('error')
    if (url.pathname === '/voyager/api/me') {
      const id = ++probes > 3 && options.changeActor ? 'member-b' : 'member-a'
      return Response.json({ plainId: id, miniProfile: { publicIdentifier: id } })
    }
    if (url.pathname.startsWith('/voyager/')) {
      expect(url.pathname).toBe('/voyager/api/identity/profiles/member-a/following')
      expect(url.searchParams.get('q')).toBe('followedEntities')
      expect(url.searchParams.get('count')).toBe('17')
      expect(init).toMatchObject({ credentials: 'include', headers: { 'csrf-token': 'ajax:123' } })
      const start = Number(url.searchParams.get('start'))
      const company = (id: string, slug: string, following: boolean) => ({
        entity: { 'com.linkedin.voyager.entities.shared.MiniCompany': { objectUrn: `urn:li:company:${id}`, universalName: slug } },
        followingInfo: { following },
      })
      const elements = start === 85 ? [company('1035', 'microsoft', !options.wrongRelationship)] : [
        company('1035', 'different-company', true), company('654', 'microsoft', true), ...Array.from({ length: 15 }, () => ({})),
      ]
      return Response.json({ paging: { start: options.stalePage ? 0 : start, total: 86 }, elements })
    }
    expect(url.pathname).toBe('/jobs-guest/jobs/api/seeMoreJobPostings/search')
    expect(url.searchParams.get('f_C')).toBe('1035')
    expect(url.searchParams.get('f_TPR')).toBe('r604800')
    expect(url.searchParams.get('start')).toBe('0')
    expect(init.credentials).toBe('omit')
    expect(init.headers).toEqual({ accept: 'text/html' })
    const job = (id: string, employer: string, linkedId = id) => `<li><div class="job-search-card" data-entity-urn="urn:li:jobPosting:${id}">
      <a class="base-card__full-link" href="/jobs/view/software-engineer-${linkedId}/?trk=public_jobs"></a>
      <h3 class="base-search-card__title">Software Engineer</h3>
      <h4 class="base-search-card__subtitle"><a href="/company/${employer}/">Microsoft</a></h4>
      <span class="job-search-card__location">Redmond</span>
      <time class="job-search-card__listdate" datetime="2026-11-04">2 days ago</time>
    </div></li>`
    if (options.empty) return new Response('<!DOCTYPE html><!---->')
    return new Response(job('301', options.wrongEmployer ? 'other' : 'microsoft') + job('302', 'other') + job('303', 'microsoft', '304'))
  })
  const page = feedPageFixture({
    goto: (url: string) => { location = new URL(url) },
    evaluate: (program: (...args: never[]) => unknown, ...args: unknown[]): unknown => runInNewContext(`(${program.toString()})(...args)`, {
      args, location, document: window.document, fetch, URL, URLSearchParams, TextEncoder, TextDecoder, AbortSignal,
      crypto: webcrypto, __name: (value: unknown) => value,
    }),
  })
  return { page, fetch, close: () => { window.close() } }
}

it.each([false, true])('reads jobs only after verifying a selected company on a later following page (empty=%s)', async (empty) => {
  const { page, fetch, close } = followedModel({ empty })
  try {
    const accountKey = await feedPageActorKey(source.id, probe, page)
    if (!accountKey) throw new Error('Missing verified LinkedIn actor')
    const rows = await runFeedCommand(source, followed, page, 20, 10_000, '1035/microsoft',
      { accountKey, signal: new AbortController().signal, timeoutMs: 5000 })
    expect(rows).toEqual(empty ? [] : [{ id: '301', title: 'Software Engineer', url: `${origin}/jobs/view/301/`,
      publishedAt: '2026-11-04T00:00:00.000Z', summary: 'Microsoft · Redmond' }])
    expect(fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/following')).map(([url]) => new URL(url).searchParams.get('start')))
      .toEqual(['0', '17', '34', '51', '68', '85'])
  } finally {
    close()
  }
})

it.each([
  [{ wrongRelationship: true }, 'LinkedIn follow could not be verified for the selected employer'],
  [{ stalePage: true }, 'LinkedIn following page unavailable'],
  [{ wrongEmployer: true }, 'LinkedIn jobs did not identify the selected employer'],
  [{ changeActor: true }, 'Platform sign-in required'],
] as const)('rejects unverified employer or account data (%j)', async (options, message) => {
  const { page, fetch, close } = followedModel(options)
  try {
    const accountKey = await feedPageActorKey(source.id, probe, page)
    if (!accountKey) throw new Error('Missing verified LinkedIn actor')
    await expect(runFeedCommand(source, followed, page, 20, 10_000, '1035/microsoft',
      { accountKey, signal: new AbortController().signal, timeoutMs: 5000 })).rejects.toThrow(message)
    if ('wrongRelationship' in options) expect(fetch.mock.calls.every(([url]) => !url.includes('/jobs-guest/'))).toBe(true)
  } finally {
    close()
  }
})

it('retains followed jobs for the matching owner and reads the same posting by its opaque reference', async () => {
  const { page, close } = followedModel()
  const accountKey = await feedPageActorKey(source.id, probe, page)
  if (!accountKey) throw new Error('Missing verified LinkedIn actor')
  const ctx = new Context()
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  let currentAccount = accountKey
  let detailId = '301'
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (target) => {
    expect(typeof target === 'string' ? target : target instanceof URL ? target.href : target.url).toBe(`${origin}/jobs-guest/jobs/api/jobPosting/301`)
    return new Response(`<code id="decoratedJobPostingId"><!--"${detailId}"--></code>
      <section class="top-card-layout"><a href="/jobs/view/301/">Software Engineer</a></section>
      <div class="show-more-less-html__markup">Exact job posting body.</div>`, { headers: { 'content-type': 'text/html' } })
  }))
  ctx.provide('desktopFeedProvider', {
    catalog: () => [{ id: source.id, flows: ['F2'], loginFlows: ['F2'], inputFlows: { F2: 'account' } }],
    accountKey: async () => currentAccount,
    async read(_source, _flow, input, signal, key) {
      if (!signal || key !== accountKey) throw new Error('Unexpected LinkedIn account')
      const items = await runFeedCommand(source, followed, page, 20, 10_000, input, { accountKey: key, signal, timeoutMs: 5000 })
      return { status: 'ok', fetchedAt: '2026-11-06T12:00:00.000Z', items: [...items] }
    },
    search: async () => ({ status: 'unavailable' }),
    readItem: async () => ({ status: 'unavailable' }),
  } satisfies DesktopFeedProvider)
  try {
    const invocation: RemoteInvocation = {
      peer, request: { namespace: 'feeds', method: 'readInput', args: {} }, service: 'feedController',
      signal: new AbortController().signal, uplink: async function* () {},
    }
    const feeds = new FeedController(ctx.extend({ invocation }), FeedController.Config({}))
    const collection = await feeds.readInput(source.id, 'F2', '1035/microsoft')
    expect(collection).toMatchObject({ status: 'ok', items: [{ id: '301' }] })
    const request = { mode: 'collected', source: source.id, flow: 'F2', query: 'Software' } as const
    const result = await feeds.search(request)
    if (collection.status !== 'ok' || result.status !== 'ok' || !result.items[0]) throw new Error('Missing retained LinkedIn job')
    const { ref } = result.items[0]
    expect(ref).toBe(collection.items[0]?.ref)
    await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', hit: { ref, item: { id: '301' } },
      content: { kind: 'full', origin: 'native', text: 'Exact job posting body.' } })
    detailId = '302'
    await expect(feeds.readItem(ref)).resolves.toMatchObject({ status: 'ok', hit: { ref, item: { id: '301' } },
      content: { kind: 'summary', text: 'Microsoft · Redmond' } })
    currentAccount = 'other-account'
    await expect(feeds.search(request)).resolves.toMatchObject({ status: 'ok', items: [] })
    await expect(feeds.readItem(ref)).resolves.toEqual({ status: 'unavailable' })
  } finally {
    vi.unstubAllGlobals()
    close()
    await peer.dispose()
    await ctx.fiber.dispose()
  }
})

it('reads the selected Saved or history stage and ignores jobs outside that panel', async () => {
  const dom = new JSDOM(`
    <main>
      <div role="tablist">
        <button type="button" role="tab" aria-controls="saved" aria-selected="true">Saved</button>
        <button type="button" role="tab" aria-controls="applied" aria-selected="false">Applied</button>
        <button type="button" role="tab" aria-controls="archived" aria-selected="false">Archived</button>
      </div>
      <div role="tabpanel" id="saved">
        <a href="/jobs/view/33/">Saved job</a>
        <div aria-hidden="true"><a href="/jobs/view/37/">Hidden job</a></div>
      </div>
      <div role="tabpanel" id="applied" hidden><a href="/jobs/view/34/">Applied job</a></div>
      <div role="tabpanel" id="archived" hidden><a href="/jobs/view/35/">Archived job</a></div>
      <a href="/jobs/view/36/">Unrelated job</a>
    </main>
  `, { url: tracker })
  Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {
    get(this: HTMLElement) { return this.textContent },
  })
  const { document } = dom.window
  document.cookie = 'JSESSIONID="ajax:123"'
  const tabs = [...document.querySelectorAll('button[role="tab"]')]
  const panels = [...document.querySelectorAll<HTMLElement>('[role="tabpanel"]')]
  for (const selected of tabs) {
    selected.addEventListener('click', () => {
      for (const tab of tabs) tab.setAttribute('aria-selected', String(tab === selected))
      for (const panel of panels) panel.hidden = panel.id !== selected.getAttribute('aria-controls')
    })
  }
  const page = feedPageFixture({
    goto: (url: string) => { dom.reconfigure({ url }) },
    evaluate: (program: (...args: never[]) => unknown, ...args: unknown[]): unknown => runInNewContext(`(${program.toString()})(...args)`, {
      args, document, location: dom.window.location, HTMLAnchorElement: dom.window.HTMLAnchorElement,
      HTMLButtonElement: dom.window.HTMLButtonElement, URL, URLSearchParams, TextEncoder, TextDecoder, AbortSignal,
      crypto: webcrypto, setTimeout, __name: (value: unknown) => value,
      fetch: () => Response.json({ plainId: 'actor-a', miniProfile: { publicIdentifier: 'actor-a' } }),
    }),
  })
  try {
    const accountKey = await feedPageActorKey(source.id, probe, page)
    if (!accountKey) throw new Error('Missing verified LinkedIn actor')
    const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 5000 }
    await expect(runFeedCommand(source, command, page, 20, 10_000, undefined, timing)).resolves.toEqual([
      { id: '33', title: 'Saved job', url: `${origin}/jobs/view/33/` },
    ])
    const saved = document.querySelector('#saved')
    if (!saved) throw new Error('Missing Saved panel')
    saved.querySelector('a')?.remove()
    saved.append('No saved jobs')
    await expect(runFeedCommand(source, command, page, 20, 10_000, undefined, timing)).resolves.toEqual([])
    await expect(runFeedCommand(source, command, page, 20, 10_000, 'history', timing)).resolves.toEqual([
      { id: '34', title: 'Applied job', url: `${origin}/jobs/view/34/`, summary: 'Applied' },
      { id: '35', title: 'Archived job', url: `${origin}/jobs/view/35/`, summary: 'Archived' },
    ])
    document.querySelector('[role="tablist"]')?.removeAttribute('role')
    await expect(runFeedCommand(source, command, page, 20, 10_000, 'history', timing))
      .rejects.toThrow('Job Tracker stage unavailable')
  } finally {
    dom.window.close()
  }
})
