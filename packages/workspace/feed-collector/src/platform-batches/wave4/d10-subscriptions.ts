/** Public publisher and repository streams selected as local subscriptions. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import { parseFeed } from '../../parse.ts'
import { repositoryChannelInputs } from '../../routes/repository-channel.ts'
import { scholarApiRoutes } from '../../routes/scholar-api.ts'
import type { FeedInputKind, ParsedFeedItem } from '../../types.ts'
import { inputSources as publisherInputs } from '../wave1/a05.ts'

const GITHUB = 'https://github.com'
const ARXIV = 'https://rss.arxiv.org'
const SCIENCE_DIRECT = 'https://rss.sciencedirect.com'
const CROSSREF = 'https://api.crossref.org'
const ARXIV_CATEGORY = /^[a-z]{2,15}(?:-[a-z]{2,15})?(?:\.[A-Z]{2})?$/
const ISSN = /^\d{4}-\d{3}[0-9X]$/

const releases = repositoryChannelInputs.get('GitHub Releases')
const journalRss = publisherInputs.get('ScienceDirect')
const crossref = scholarApiRoutes.find(route => route.sourceName === 'Crossref')?.parse
if (!releases || !journalRss || !crossref) throw new Error('Missing selected publisher reader')

/** Label a local subscription and keep any summary the publisher supplied.
 * @param items - Items from the selected public resource.
 * @param resource - Human-readable resource scope.
 * @returns Items marked as a local subscription.
 */
export function localSubscription(items: readonly ParsedFeedItem[], resource: string): readonly ParsedFeedItem[] {
  const label = `Cantilune subscription · ${resource}`
  return items.map(item => ({ ...item, summary: item.summary ? `${label}\n\n${item.summary}` : label }))
}

function rss(
  input: FeedInputKind, fixedOrigin: string, resolve: FeedInputAdapter['resolve'], scope: (url: URL) => string,
): FeedInputAdapter {
  return {
    input, fixedOrigin, format: 'xml', flows: ['F2'], resolve,
    async readFixed(url, fetcher) {
      const response = await fetcher(url, { headers: { accept: 'application/rss+xml, application/atom+xml, application/xml', 'user-agent': DEFAULT_USER_AGENT } })
      return localSubscription(parseFeed(await response.text(), url.href), scope(url))
    },
  }
}

const githubReleaseSubscription = rss(
  'repository', GITHUB,
  (input, flow) => flow === 'F2' ? releases.resolve(input, 'F5') : undefined,
  url => url.pathname.slice(1, -'/releases.atom'.length),
)

const arxivCategorySubscription = rss(
  'channel', ARXIV,
  (input, flow) => flow === 'F2' && ARXIV_CATEGORY.test(input) ? new URL(`/rss/${input}`, ARXIV) : undefined,
  url => `arXiv ${url.pathname.slice('/rss/'.length)}`,
)

const scienceDirectJournalSubscription = rss(
  'channel', SCIENCE_DIRECT,
  (input, flow) => flow === 'F2' ? journalRss.resolve(input, 'F5') : undefined,
  url => `ScienceDirect ISSN ${url.pathname.slice(-8, -4)}-${url.pathname.slice(-4)}`,
)

const crossrefJournalSubscription: FeedInputAdapter = {
  input: 'channel', fixedOrigin: CROSSREF, format: 'json', flows: ['F2'],
  resolve(input, flow) {
    const issn = input.toUpperCase().replace(/^(\d{4})(\d{3}[0-9X])$/, '$1-$2')
    if (flow !== 'F2' || !ISSN.test(issn)) return undefined
    const url = new URL(`/journals/${issn}/works`, CROSSREF)
    url.search = new URLSearchParams({ sort: 'published', order: 'desc', rows: '20', select: 'DOI,title' }).toString()
    return url
  },
  async readFixed(url, fetcher) {
    const response = await fetcher(url, { headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT } })
    const issn = url.pathname.split('/')[2]
    return localSubscription(crossref(await response.text()), `Crossref ISSN ${issn}`)
  },
}

/** Repository release, arXiv category, and publisher-journal subscriptions configured in Cantilune. */
export const scholarlySubscriptionInputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['GitHub Releases', githubReleaseSubscription], ['arXiv', arxivCategorySubscription],
  ['Crossref', crossrefJournalSubscription], ['ScienceDirect', scienceDirectJournalSubscription],
])
