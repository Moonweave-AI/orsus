import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { openCliFeedDescriptors, runFeedCommand } from '../src/feed-adapters.ts'
import { FeedAuthRequiredError, feedPageActorKey } from '../src/feed-descriptor.ts'
import { feedPageFixture } from './feed-page-fixture.ts'

const origin = 'https://wellfound.com'
const jobs = `${origin}/jobs`
const source = openCliFeedDescriptors.find(descriptor => descriptor.sourceName === 'Wellfound')!
const command = source.commands.F2!
const actor = command.authPage!
const recommendation = source.commands.F1!

function browser(rows: unknown, responseActor: string = 'a101', pageActor: string | null = 'a101', overrideCapture?: object, switchedActor?: string) {
  const ref = pageActor ? { __ref: `User:${pageActor}` } : null
  const data = {
    ROOT_QUERY: { talent: { viewer: { id: pageActor, currentUser: ref, isImpersonating: false } } },
    [`User:${pageActor}`]: { id: pageActor },
  }
  const state = { props: { pageProps: { apolloState: { data } } } }
  const dom = new JSDOM(`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(state)}</script>
    <div data-test="SavedSearchBar"><ul>
      <li role="menuitem" data-test="SavedSearchTab-SavedSearchs7--active"></li>
      <li role="menuitem" data-test="SavedSearchTab-SavedSearchs8"></li>
      <li role="menuitem" data-test="SavedSearchTab-LegacySavedSearchs7"></li>
    </ul></div>`, { url: jobs, runScripts: 'outside-only' })
  const request = { operationName: 'JobSearchPage', variables: { userId: pageActor } }
  const capture = {
    url: `${origin}/graphql`, method: 'POST', captureComplete: true,
    requestBodyPreview: JSON.stringify(request), requestBodyTruncated: false,
    responseStatus: 200, responseContentType: 'application/json', responseBodyTruncated: false,
    responsePreview: JSON.stringify({ data: { currentUser: { id: responseActor, jobSearchEnvironment: { savedSearches: rows } } } }),
  }
  const start = vi.fn(() => true)
  const click = vi.fn()
  dom.window.document.querySelector('[data-test="SavedSearchTab-SavedSearchs8"]')!.addEventListener('click', click)
  const switchActor = (id: string) => {
    const next = { props: { pageProps: { apolloState: { data: {
      ROOT_QUERY: { talent: { viewer: { id, currentUser: { __ref: `User:${id}` }, isImpersonating: false } } },
      [`User:${id}`]: { id },
    } } } } }
    dom.window.document.getElementById('__NEXT_DATA__')!.textContent = JSON.stringify(next)
  }
  const page = feedPageFixture({
    goto: (url: string) => {
      dom.reconfigure({ url })
      if (switchedActor && url.endsWith('/jobs/home')) switchActor(switchedActor)
    },
    evaluate: (fn: (...args: never[]) => unknown, ...args: unknown[]) => {
      dom.window.Reflect.set(dom.window, 'fixtureArgs', args)
      return dom.window.eval(`(${fn.toString()})(...fixtureArgs)`)
    },
    startNetworkCapture: start,
    readNetworkCapture: () => {
      if (overrideCapture) return [overrideCapture]
      if (start.mock.calls.length === 1) return [capture]
      if (switchedActor) switchActor(switchedActor)
      const searchResult = (input: object, id: string) => ({
        ...capture,
        requestBodyPreview: JSON.stringify({ operationName: 'JobSearchResultsX', variables: { filterConfigurationInput: input } }),
        responsePreview: JSON.stringify({ data: { talent: { jobSearchResults: {
          hasNextPage: true, startups: { edges: [
            { node: { __typename: 'PromotedResult', promotedStartup: { highlightedJobListings: [{ id: '999' }] } } },
            { node: { __typename: 'StartupSearchResult', highlightedJobListings: [
              { id, slug: 'engineer', title: `Engineer ${id}`, liveStartAt: 1700000000 },
            ] } },
          ] },
        } } } }),
      })
      return [
        searchResult({ page: 1, keywords: ['Go'] }, '777'),
        searchResult({ page: 2, keywords: ['TypeScript'], locationTagIds: ['15'], sortBy: 'NEWEST' }, '888'),
        searchResult({ page: 1, keywords: ['TypeScript'], locationTagIds: ['15'], sortBy: 'NEWEST' }, '101'),
        ...(click.mock.calls.length ? [searchResult({ page: 1, keywords: ['Python'] }, '202')] : []),
      ]
    },
  })
  return { page, dom, start, click }
}

const sample = {
  __typename: 'SavedSearch', id: 's7', name: 'Remote engineering', isAlertActive: true,
  filterConfiguration: { keywords: ['TypeScript'], locations: [{ id: '15', displayName: 'United States' }], sortBy: 'NEWEST' },
}

it('retains first-page job matches for each enabled alert on the connected candidate’s saved searches', async () => {
  const { page, dom, start, click } = browser([
    sample, sample, { ...sample, id: 's8', filterConfiguration: { keywords: ['Python'] } },
    { ...sample, __typename: 'LegacySavedSearch', isAlertActive: false, filterConfiguration: { keywords: ['Go'] } },
  ])
  try {
    const accountKey = await feedPageActorKey(source.id, actor, page)
    if (!accountKey) throw new Error('Expected verified Wellfound account')
    const rows = await runFeedCommand(source, command, page, 20, 10_000, undefined,
      { accountKey, signal: AbortSignal.timeout(5_000), timeoutMs: 5_000 })
    expect(start.mock.calls).toEqual([['/graphql'], ['/graphql'], ['/graphql']])
    expect(click).toHaveBeenCalledOnce()
    expect(rows).toEqual([
      { id: '101', title: 'Engineer 101', url: `${origin}/jobs/101-engineer`, publishedAt: '2023-11-14T22:13:20.000Z' },
      { id: '202', title: 'Engineer 202', url: `${origin}/jobs/202-engineer`, publishedAt: '2023-11-14T22:13:20.000Z' },
    ])
  } finally {
    dom.window.close()
  }
})

it('accepts an empty saved-search array only from the verified candidate', async () => {
  const empty = browser([])
  const changed = browser([sample], 'another-candidate')
  const invalid = browser([{ ...sample, isAlertActive: undefined }])
  const signedOut = browser([], 'none', null)
  const switched = browser([sample], 'a101', 'a101', undefined, 'another-candidate')
  try {
    const accountKey = await feedPageActorKey(source.id, actor, empty.page)
    if (!accountKey) throw new Error('Expected verified Wellfound account')
    const timing = { accountKey, signal: AbortSignal.timeout(5_000), timeoutMs: 5_000 }
    await expect(runFeedCommand(source, command, empty.page, 20, 10_000, undefined, timing)).resolves.toEqual([])
    await expect(runFeedCommand(source, command, changed.page, 20, 10_000, undefined, timing)).rejects.toBeInstanceOf(FeedAuthRequiredError)
    await expect(runFeedCommand(source, command, invalid.page, 20, 10_000, undefined, timing)).rejects.toThrow('saved-search entry')
    await expect(runFeedCommand(source, command, signedOut.page, 20, 10_000, undefined, timing)).rejects
      .toBeInstanceOf(FeedAuthRequiredError)
    await expect(runFeedCommand(source, command, switched.page, 20, 10_000, undefined, timing)).rejects
      .toBeInstanceOf(FeedAuthRequiredError)
    expect(signedOut.start).not.toHaveBeenCalled()
    expect(switched.start).toHaveBeenCalledTimes(2)
  } finally {
    for (const { dom } of [empty, changed, invalid, signedOut, switched]) dom.window.close()
  }
})

it('reads only the candidate home recommended jobs for the verified account', async () => {
  const response = {
    url: `${origin}/graphql`, method: 'POST', captureComplete: true,
    requestBodyPreview: JSON.stringify({ operationName: 'CandidateHomeRecommendedJobsQuery' }), requestBodyTruncated: false,
    responseStatus: 200, responseContentType: 'application/json', responseBodyTruncated: false,
    responsePreview: JSON.stringify({ data: { talent: { recommendedJobs: [
      { id: '123', slug: 'software-engineer', title: 'Engineer', liveStartAt: 1700000000 },
      { id: '123', slug: 'software-engineer', title: 'Engineer', liveStartAt: 1700000000 },
    ] } } }),
  }
  const { page, dom } = browser([], 'a101', 'a101', response)
  try {
    const accountKey = await feedPageActorKey(source.id, actor, page)
    if (!accountKey) throw new Error('Expected verified Wellfound account')
    await expect(runFeedCommand(source, recommendation, page, 20, 10_000, undefined,
      { accountKey, signal: AbortSignal.timeout(5_000), timeoutMs: 5_000 })).resolves.toEqual([
      { id: '123', title: 'Engineer', url: `${origin}/jobs/123-software-engineer`, publishedAt: '2023-11-14T22:13:20.000Z' },
    ])
    const invalid = browser([], 'a101', 'a101', { ...response, responsePreview: JSON.stringify({ data: { talent: { recommendedJobs: [{ id: '123', slug: 'bad/path', title: 'Engineer' }] } } }) })
    try {
      await expect(runFeedCommand(source, recommendation, invalid.page, 20, 10_000, undefined,
        { accountKey, signal: AbortSignal.timeout(5_000), timeoutMs: 5_000 })).rejects.toThrow('Invalid Wellfound job')
    } finally {
      invalid.dom.window.close()
    }
    const switched = browser([], 'a101', 'a101', response, 'a102')
    try {
      await expect(runFeedCommand(source, recommendation, switched.page, 20, 10_000, undefined,
        { accountKey, signal: AbortSignal.timeout(5_000), timeoutMs: 5_000 })).rejects.toBeInstanceOf(FeedAuthRequiredError)
    } finally {
      switched.dom.window.close()
    }
  } finally {
    dom.window.close()
  }
})
