/** Candidate recommendations and alert-enabled saved-search results from Wellfound’s Jobs pages. */
import { isDeepStrictEqual } from 'node:util'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { capture, date, record, text } from './d01-transport.ts'

const ORIGIN = 'https://wellfound.com'
const JOBS = `${ORIGIN}/jobs`
const HOME = `${JOBS}/home`
const PROFILE_ID = /^[A-Za-z0-9_-]{1,100}$/
const SEARCH_ID = /^[A-Za-z0-9_-]{1,100}$/
const SEARCH_TYPES = new Set(['SavedSearch', 'LegacySavedSearch'])
const TAG_FILTERS = new Map([
  ['locations', 'locationTagIds'], ['markets', 'marketTagIds'], ['remoteCompanyLocations', 'remoteCompanyLocationTagIds'],
  ['roles', 'roleTagIds'], ['skills', 'skillTagIds'],
])
const FILTERS = [
  'allowInternationalApplicants', 'companySizes', 'equity', 'includeJobsWithoutExperience', 'inNetwork',
  'jobTypes', 'excludedKeywords', 'highlyResponsiveToIncomingApplications', 'includeJobsWithoutSalary',
  'keywords', 'locations', 'markets', 'remotePreference', 'mostlyOrFullyRemote', 'remoteCompanyLocations',
  'roles', 'skills', 'customRoles', 'salary', 'currencyCode', 'investmentStages', 'yearsExperience', 'sortBy',
  'hideOffPlatformJobs',
]

const actor: FeedPageActor = {
  url: JOBS,
  async verifyActor(page) {
    const value: unknown = await page.evaluate((origin) => {
      if (location.origin !== origin) return undefined
      if (/^\/(?:login|join)(?:\/|$)/.test(location.pathname)) return null
      const state = document.getElementById('__NEXT_DATA__')?.textContent
      if (!['/jobs', '/jobs/home'].includes(location.pathname) || !state) return undefined
      const valid = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
      const object = (value: unknown): Record<string, unknown> | undefined => valid(value) ? value : undefined
      const raw: unknown = JSON.parse(state)
      const data = object(object(object(object(object(raw)?.props)?.pageProps)?.apolloState)?.data)
      const viewer = object(object(object(data?.ROOT_QUERY)?.talent)?.viewer)
      if (viewer?.id === null && viewer.currentUser === null) return null
      if (!viewer || viewer.isImpersonating !== false) return undefined
      const account = object(viewer.currentUser)
      return (typeof account?.__ref === 'string' ? object(data?.[account.__ref]) : account)?.id
    }, ORIGIN)
    if (value === null) return null
    if (typeof value !== 'string' || !PROFILE_ID.test(value)) throw new Error('Wellfound account identity unavailable')
    return value
  },
}

function jobSearchInput(filters: Record<string, unknown>) {
  const input: Record<string, unknown> = { page: 1 }
  for (const name of FILTERS) {
    if (!Object.hasOwn(filters, name)) continue
    const value = filters[name]
    if (Array.isArray(value) && !value.length) continue
    const tagField = TAG_FILTERS.get(name)
    if (tagField) {
      if (value === null) continue
      if (!Array.isArray(value)) throw new Error('Invalid Wellfound saved-search tags')
      const ids = value.map(tag => text(record(tag).id))
      if (ids.some(id => !id)) throw new Error('Invalid Wellfound saved-search tag ID')
      input[tagField] = ids
    } else if (value !== null && ['equity', 'salary', 'yearsExperience'].includes(name)) {
      const { min, max } = record(value)
      input[name] = { min, max }
    } else {
      input[name === 'customRoles' ? 'customJobTitles' : name] = value
    }
  }
  return input
}

function alertSearches(payload: Record<string, unknown>, actorId: string) {
  if ('errors' in payload) throw new Error('Wellfound saved-search request returned errors')
  const user = record(record(payload.data).currentUser)
  if (user.id !== actorId) throw new FeedAuthRequiredError()
  const rows = record(user.jobSearchEnvironment).savedSearches
  if (!Array.isArray(rows) || rows.length > 100) throw new Error('Invalid Wellfound saved searches')
  const searches = new Map<string, { tab: string; input: Record<string, unknown> }>()
  for (const row of rows) {
    const search = record(row)
    const type = text(search.__typename)
    const id = text(search.id)
    const filters = record(search.filterConfiguration)
    if (!SEARCH_TYPES.has(type) || !SEARCH_ID.test(id) || typeof search.isAlertActive !== 'boolean' || !Object.keys(filters).length) {
      throw new Error('Invalid Wellfound saved-search entry')
    }
    if (!search.isAlertActive) continue
    const input = jobSearchInput(filters)
    if (Object.keys(input).length === 1) throw new Error('Invalid Wellfound saved-search filters')
    const tab = `SavedSearchTab-${type}${id}`
    const previous = searches.get(tab)
    if (previous && !isDeepStrictEqual(previous.input, input)) throw new Error('Inconsistent Wellfound saved-search filters')
    searches.set(tab, { tab, input })
  }
  return [...searches.values()]
}

function matchedJobs(payload: Record<string, unknown>) {
  if ('errors' in payload) throw new Error('Wellfound saved-search results returned errors')
  const result = record(record(record(payload.data).talent).jobSearchResults)
  const edges = record(result.startups).edges
  if (!Array.isArray(edges) || edges.length > 100 || typeof result.hasNextPage !== 'boolean') {
    throw new Error('Invalid Wellfound saved-search results')
  }
  return edges.flatMap((edge: unknown) => {
    const startup = record(record(edge).node)
    if (startup.__typename === 'PromotedResult' || startup.__typename === 'FeaturedStartups') return []
    const jobs = startup.highlightedJobListings
    if (startup.__typename !== 'StartupSearchResult' || !Array.isArray(jobs) || jobs.length > 100) {
      throw new Error('Invalid Wellfound saved-search employer')
    }
    return jobs.map(jobItem)
  })
}

function jobItem(row: unknown): ParsedFeedItem {
  const job = record(row)
  const id = text(job.id)
  const slug = text(job.slug)
  const title = text(job.title)
  if (!/^[1-9][0-9]{0,11}$/.test(id) || slug.length > 200 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || !title || title.length > 512) {
    throw new Error('Invalid Wellfound job')
  }
  const publishedAt = date(job.liveStartAt, 1000)
  return { id, title, url: `${ORIGIN}/jobs/${id}-${slug}`, ...(publishedAt && { publishedAt }) }
}

const savedSearches: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: JOBS, authPage: actor,
  async read({ page }) {
    if (!page) throw new FeedAuthRequiredError()
    const owner = await actor.verifyActor(page)
    if (!owner) throw new FeedAuthRequiredError()
    const payload = await capture(page, {
      origin: ORIGIN, path: '/graphql', method: 'POST',
      matchesRequest: request => (request.operationName === 'JobSearchPage' && record(request.variables).userId === owner)
        || request.operationName === 'SavedSearches',
    }, async (browser) => { await browser.goto(JOBS) }, async browser => await actor.verifyActor(browser) === null)
    if (await actor.verifyActor(page) !== owner) throw new FeedAuthRequiredError()
    const searches = alertSearches(payload, owner)
    const results = new Map<string, ParsedFeedItem>()
    for (const { tab, input } of searches) {
      const matches = await capture(page, {
        origin: ORIGIN, path: '/graphql', method: 'POST',
        matchesRequest: request => request.operationName === 'JobSearchResultsX'
          && isDeepStrictEqual(record(request.variables).filterConfigurationInput, input),
      }, async (browser) => {
        await browser.goto(JOBS)
        if (await actor.verifyActor(browser) !== owner) throw new FeedAuthRequiredError()
        const selected = await browser.evaluate(async (origin, tabId) => {
          const selector = '[data-test="SavedSearchBar"] li[role="menuitem"][data-test]'
          const deadline = Date.now() + 4_000
          while (location.origin + location.pathname === origin && Date.now() < deadline) {
            const options = Array.from(document.querySelectorAll<HTMLElement>(selector))
            if (options.some(option => option.dataset.test === `${tabId}--active`)) return true
            const tab = options.find(option => option.dataset.test === tabId)
            if (tab) {
              tab.click()
              return true
            }
            await new Promise(resolve => setTimeout(resolve, 100))
          }
          return false
        }, JOBS, tab)
        if (!selected) throw new Error('Wellfound saved-search tab unavailable')
      }, async browser => await actor.verifyActor(browser) === null)
      if (await actor.verifyActor(page) !== owner) throw new FeedAuthRequiredError()
      for (const job of matchedJobs(matches)) if (!results.has(job.id)) results.set(job.id, job)
    }
    return [...results.values()]
  },
}

const recommendedJobs: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: JOBS, authPage: actor,
  networkOrigins: [ORIGIN], maxRequests: 1,
  async read({ page }) {
    if (!page) throw new FeedAuthRequiredError()
    const owner = await actor.verifyActor(page)
    if (!owner) throw new FeedAuthRequiredError()
    const payload = await capture(page, {
      origin: ORIGIN, path: '/graphql', method: 'POST',
      matchesRequest: request => request.operationName === 'CandidateHomeRecommendedJobsQuery',
    }, async (browser) => { await browser.goto(HOME) }, async browser => await actor.verifyActor(browser) === null)
    if (await actor.verifyActor(page) !== owner) throw new FeedAuthRequiredError()
    if ('errors' in payload) throw new Error('Wellfound recommended jobs request returned errors')
    const rows = record(payload.data).talent
    const jobs = record(rows).recommendedJobs
    if (!Array.isArray(jobs) || jobs.length > 100) throw new Error('Invalid Wellfound recommended jobs')
    const items = new Map<string, ParsedFeedItem>()
    for (const row of jobs) {
      const job = jobItem(row)
      if (!items.has(job.id)) items.set(job.id, job)
    }
    return [...items.values()]
  },
}

/** First-page matches for each alert-enabled saved search and personalized Jobs home recommendations. */
export const wellfoundSavedSearchFeeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Wellfound', ORIGIN, { F1: recommendedJobs, F2: savedSearches }, { loginUrl: `${ORIGIN}/login` }),
]
