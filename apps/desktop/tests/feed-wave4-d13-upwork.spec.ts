import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../src/feed-descriptor.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const origin = 'https://www.upwork.com'
const bestMatches = `${origin}/nx/find-work/best-matches`
const source = openCliFeedDescriptors.find(item => item.sourceName === 'Upwork')
const command = source?.commands.F1
if (!source || command?.driver !== 'local' || !command.authPage) throw new Error('Missing registered Upwork Best Matches command')
const probe = command.authPage
const id = '~02123456789012345678'

function pageModel(who: () => string, jobs: readonly object[], options: {
  matches?: readonly object[]
  saved?: readonly { href: string
    textContent: string }[]
  empty?: boolean
} = {}) {
  let pathname = '/nx/find-work/best-matches'
  const goto = vi.fn((value: string) => { pathname = new URL(value).pathname })
  const page = feedPageFixture({
    goto,
    wait: vi.fn(),
    evaluate: (source: string | ((...args: never[]) => unknown), ...args: unknown[]): unknown => {
      if (typeof source === 'string') {
        expect(source).toContain('feedBestMatch')
        return { ready: true, jobsPresent: true, jobs }
      }
      return runInNewContext(`(${source.toString()})(...args)`, {
        args, window: { __NUXT__: { state: { user: { profile: { id: who() } }, myFeed: { jobs: options.matches } } } },
        document: { querySelector: (selector: string) => selector === 'main' ? { textContent: options.empty ? 'No saved jobs' : 'Saved Jobs' } : options.saved?.[0],
          querySelectorAll: () => options.saved ?? [] }, location: { origin, pathname }, URL, setTimeout, __name: (value: unknown) => value,
      })
    },
  })
  return { page, goto }
}

it('schedules the native Best Matches reader with a positive same-account proof', async () => {
  const job = { ciphertext: id, title: 'Backend developer', publishedOn: '2026-11-06T02:00:00Z' }
  const { page, goto } = pageModel(() => 'account-101', [job])
  const accountKey = await feedPageActorKey(source.id, probe, page)
  if (!accountKey) throw new Error('Missing verified Upwork actor')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 5000 }
  await expect(runFeedCommand(source, command, page, 10, 10_000, undefined, timing)).resolves.toEqual([
    { id, title: job.title, url: `${origin}/jobs/${id}`, publishedAt: job.publishedOn },
  ])
  expect(goto.mock.calls).toEqual([[bestMatches], [bestMatches]])
  const empty = pageModel(() => 'account-101', [])
  await expect(runFeedCommand(source, command, empty.page, 10, 10_000, undefined, timing)).resolves.toEqual([])
})

it('reads only the native My Feed state for jobs matching saved searches', async () => {
  const selected = source.commands.F2
  if (!selected || !selected.authPage) throw new Error('Missing Upwork My Feed')
  const { page } = pageModel(() => 'account-101', [{ ciphertext: '~02199999999999999999', title: 'Unrelated Best Match' }], {
    matches: [{ ciphertext: id, title: 'Saved search result', description: 'Upwork posting text' }],
  })
  const accountKey = await feedPageActorKey(source.id, selected.authPage, page)
  if (!accountKey) throw new Error('Missing verified Upwork actor')
  await expect(runFeedCommand(source, selected, page, 10, 10_000, undefined, { accountKey, signal: new AbortController().signal,
    timeoutMs: 5000 }))
    .resolves.toEqual([{ id, title: 'Saved search result', url: `${origin}/jobs/${id}`, content: { format: 'text', text: 'Upwork posting text' } }])
})

it('keeps only native Saved Jobs links and accepts the explicit empty view', async () => {
  const selected = source.commands.F6
  if (!selected || !selected.authPage) throw new Error('Missing Upwork Saved Jobs')
  const { page } = pageModel(() => 'account-101', [], { saved: [
    { href: `${origin}/nx/find-work/saved-jobs/details/${id}?pageTitle=Job+Details`, textContent: '  Saved job  ' },
    { href: `https://evil.example/nx/find-work/saved-jobs/details/${id}`, textContent: 'Foreign listing' },
    { href: `${origin}/nx/find-work/best-matches/details/${id}`, textContent: 'Not a saved listing' },
  ] })
  const accountKey = await feedPageActorKey(source.id, selected.authPage, page)
  if (!accountKey) throw new Error('Missing verified Upwork actor')
  const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 5000 }
  await expect(runFeedCommand(source, selected, page, 10, 10_000, undefined, timing)).resolves.toEqual([{ id, title: 'Saved job', url: `${origin}/jobs/${id}` }])
  await expect(runFeedCommand(source, selected, pageModel(() => 'account-101', [], { empty: true }).page, 10, 10_000, undefined, timing)).resolves.toEqual([])
})

it('discards data when the verified actor changes while reading the feed', async () => {
  let probes = 0
  const { page } = pageModel(() => ++probes <= 2 ? 'account-101' : 'account-102', [{ ciphertext: id, title: 'Private match' }])
  const accountKey = await feedPageActorKey(source.id, probe, page)
  if (!accountKey) throw new Error('Missing verified Upwork actor')
  await expect(runFeedCommand(source, command, page, 10, 10_000, undefined,
    { accountKey, signal: new AbortController().signal, timeoutMs: 5000 })).rejects.toBeInstanceOf(FeedAuthRequiredError)
})

it('reads the native search and checks the retained actor on the results page', async () => {
  const search = source.search?.command
  if (!search?.authPage) throw new Error('Missing Upwork search')
  let location = new URL(bestMatches)
  const job = { ciphertext: id, title: 'Native search match', publishedOn: '2026-11-06T02:00:00Z' }
  const page = feedPageFixture({
    goto: (value: string) => { location = new URL(value) },
    wait: vi.fn(),
    evaluate: (program: string | ((...args: never[]) => unknown), ...args: unknown[]): unknown => {
      if (typeof program === 'string') {
        expect(program).toContain('jobsSearch')
        expect(location.pathname).toBe('/nx/search/jobs/')
        expect(location.searchParams.get('q')).toBe('TypeScript')
        return { ready: true, jobsPresent: true, jobs: [job] }
      }
      return runInNewContext(`(${program.toString()})(...args)`, {
        args, location, window: { __NUXT__: { state: { user: { profile: { id: 'account-101' } } } } },
        __name: (value: unknown) => value,
      })
    },
  })
  const accountKey = await feedPageActorKey(source.id, search.authPage, page)
  if (!accountKey) throw new Error('Missing verified Upwork actor')
  await expect(runFeedCommand(source, search, page, 10, 10_000, 'TypeScript',
    { accountKey, signal: new AbortController().signal, timeoutMs: 5000 })).resolves.toEqual([
    { id, title: job.title, url: `${origin}/jobs/${id}`, publishedAt: job.publishedOn },
  ])
})

it('reads only the selected client’s open job shelf and exact posting body', async () => {
  const { JSDOM } = await import('jsdom')
  const selected = source.commands.F5
  const detail = source.detail?.command
  if (!selected?.authPage || !detail?.authPage) throw new Error('Missing Upwork client or detail readers')
  const other = '~02111111111111111111'
  const dom = new JSDOM(`
    <main>
      <h2>About the client</h2>
      <a href="/jobs/~02222222222222222222">Outside shelf</a>
      <h2>Other open jobs by this Client (1)</h2>
      <ul>
        <li><a href="/jobs/${other}?tracking=discarded">Other position</a></li>
        <li><a href="https://evil.example/jobs/~02333333333333333333">Foreign job</a></li>
      </ul>
      <h2>Explore similar jobs on Upwork</h2>
      <a href="/jobs/~02444444444444444444">Unrelated recommendation</a>
    </main>
  `, { url: bestMatches })
  const job = { ciphertext: id, title: 'Reference job', description: 'Full publisher job description' }
  const page = feedPageFixture({
    goto: (url: string) => { dom.reconfigure({ url }) },
    evaluate: (program: (...args: never[]) => unknown, ...args: unknown[]): unknown => runInNewContext(`(${program.toString()})(...args)`, {
      args, location: dom.window.location, document: dom.window.document, Node: dom.window.Node, URL, setTimeout,
      window: { $nuxt: { $store: { state: { user: { profile: { id: 'account-101' } }, jobDetails: { job } } } } },
      __name: (value: unknown) => value,
    }),
  })
  try {
    const accountKey = await feedPageActorKey(source.id, selected.authPage, page)
    if (!accountKey) throw new Error('Missing verified Upwork actor')
    const timing = { accountKey, signal: new AbortController().signal, timeoutMs: 5000 }
    await expect(runFeedCommand(source, selected, page, 20, 10_000, id, timing)).resolves.toEqual([
      { id: other, title: 'Other position', url: `${origin}/jobs/${other}` },
    ])
    await expect(runFeedCommand(source, detail, page, 1, 10_000, id, timing)).resolves.toEqual([
      { id, title: job.title, url: `${origin}/jobs/${id}`, content: { format: 'text', text: job.description } },
    ])
    await expect(runFeedCommand(source, selected, page, 20, 10_000, other, timing)).rejects.toThrow('client open jobs unavailable')
    await expect(runFeedCommand(source, detail, page, 1, 10_000, other, timing)).rejects.toThrow('job detail unavailable')
  } finally {
    dom.window.close()
  }
})
