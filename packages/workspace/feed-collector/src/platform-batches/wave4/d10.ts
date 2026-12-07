/** SourceForge's published downloads leaderboard and resource-selected discussion feeds. */
import {
  codebergReadmeDetail, crossrefAbstract, fdroidDescription, fdroidSearch, gitlabReadmeDetail, replicateReadme,
  replicateSearch, replicateVersionUpdates,
  scholarInboxAbstract, scholarInboxAuthorUpdates, scholarInboxSearch, semanticScholarAbstract, semanticScholarSearch,
} from './d10-public-detail.ts'
import { academicNativeDetail, academicNativeSearch, openmlDatasetUpdates, openmlRanking, osfPreprintCitations } from './d10-academic.ts'
import { academicPublisherDetails, academicPublisherRankings } from './d10-academic-rankings.ts'
import { ccfCfpRanking } from './d10-cfp-rankings.ts'
import { rubyGemsRanking, rubyGemsNativeDetail, rubyGemsNativeSearch } from './d10-rubygems.ts'
import { preprintCitationRankings, rxivIndexedSearch } from './d10-preprint-rankings.ts'
import {
  githubIssueSearch, githubItemDetail, githubReleaseDetail, githubReleaseSearch, githubTrendingDetail, githubTrendingQuery,
} from './d10-github.ts'
import { papersWithCodeAuthor, papersWithCodeDetail, papersWithCodeSearch, papersWithCodeTrending } from './d10-papers-with-code.ts'
import { figshareLatest } from './d10-figshare.ts'
import { ssrnAuthorUpdates } from './d10-ssrn.ts'
import { scholarlySubscriptionInputs } from './d10-subscriptions.ts'
import { aclAnthologyAbstract, arxivPaperDetail, cvfAbstract, neuripsAbstractDetail, neuripsNativeSearch, pmlrAbstractDetail, proceedingsSubscriptionInputs } from './d10-proceedings.ts'
import {
  huggingFaceCatalogSearch, huggingFaceDiscussionDetail, huggingFaceDiscussions, huggingFacePaperDetail,
  huggingFacePaperSearch, huggingFacePublicRoutes, huggingFaceSubmitter,
} from './d10-huggingface.ts'
import { DEFAULT_USER_AGENT } from '@moonweaveai/cantilune-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import { parseFeed } from '../../parse.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'
import { homebrewDetail, homebrewLookup, pypiDetail, pypiLookup, pypiMostDownloaded } from '../../routes/package-lookup.ts'
import { figshareCollection } from '../../routes/repository-native.ts'
import { bitbucketNativeDetail, bitbucketNativeSearch } from '../wave1/a13.ts'
import { npmCdnPopularity, npmNativeDetail, npmNativeSearch } from '../wave1/a14.ts'
import { jetBrainsDetail, jetBrainsSearch } from '../wave1/a18.ts'
import { marketplaceDetail, marketplaceSearch } from '../wave1/a19.ts'
import { aurNativeDetail, aurNativeSearch } from '../wave2/b04.ts'
import { recoveredDeveloperFeeds } from './d10-recovery.ts'
import { githubRepositoryCommunity, gitlabRepositoryActivity } from './d10-repository-activity.ts'
import { kaggleDiscussions, kaggleTopicDetail } from './d10-kaggle.ts'
import { civitaiModelDetail, developerSearch, gitlabMostStarred } from './d10-search.ts'

const SOURCEFORGE_ORIGIN = 'https://sourceforge.net'
const TOP_URL = `${SOURCEFORGE_ORIGIN}/top`
const PROJECT_PART = '[A-Za-z0-9][A-Za-z0-9_.-]{0,79}'
const PROJECT_NAME = new RegExp(`^${PROJECT_PART}$`)
const PROJECT_PAGE = new RegExp(`^/projects/(${PROJECT_PART})/?$`)
const TOOL_PART = '[A-Za-z0-9][A-Za-z0-9_-]{0,79}'
const DISCUSSION = new RegExp(`^(${PROJECT_PART})/(${TOOL_PART})(?:/(${TOOL_PART}))?$`)
const TOP_ROW = new RegExp(`<td>\\s*(\\d+)\\s*</td>\\s*<td>\\s*<a href="/projects/(${PROJECT_PART})/?">([^<]+)</a>\\s*</td>\\s*<td>\\s*([0-9.,]+[KMB]?)\\s*</td>`, 'i')
const FDROID_DOWNLOADS = 'https://grote.gitlab.io/fdroid-metrics-distilled/'
const ANDROID_PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/
const INVALID_TOP = 'Invalid SourceForge weekly downloads leaderboard'

function decodeTitle(raw: string): string {
  return raw.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|amp|apos|gt|lt|quot|nbsp);/gi, (value, entity: string) => {
    switch (entity.toLowerCase()) {
      case 'amp': return '&'
      case 'apos': return "'"
      case 'gt': return '>'
      case 'lt': return '<'
      case 'quot': return '"'
      case 'nbsp': return ' '
      default: {
        const hex = entity.toLowerCase().startsWith('#x')
        const point = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10)
        return point > 0 && point <= 0x10FFFF ? String.fromCodePoint(point) : value
      }
    }
  }).replace(/\s+/g, ' ').trim()
}

function parseWeeklyDownloads(body: string): readonly ParsedFeedItem[] {
  const heading = /<h2>\s*Most downloads last week\s*<\/h2>/i.exec(body)
  const table = heading && /^\s*<\/div>\s*<table>\s*([\s\S]*?)<\/table>/i.exec(body.slice(heading.index + heading[0].length))?.[1]
  const rows = table && /<tbody>\s*([\s\S]*?)<\/tbody>/i.exec(table)?.[1]
  if (!table || !rows || !/<th\b[^>]*>Downloads<\/th>/i.test(table)) throw new Error(INVALID_TOP)
  const items: ParsedFeedItem[] = []
  const ids = new Set<string>()
  for (const row of rows.matchAll(/<tr>\s*([\s\S]*?)<\/tr>/gi)) {
    const match = TOP_ROW.exec(row[1] ?? '')
    const [, rank, id, name, count] = match ?? []
    const title = name && decodeTitle(name).slice(0, 512)
    if (Number(rank) !== items.length + 1 || !id || !title || !count || ids.has(id)) throw new Error(INVALID_TOP)
    ids.add(id)
    items.push({
      id, title, url: `${SOURCEFORGE_ORIGIN}/projects/${id}/`,
      summary: `#${rank} · ${count} downloads last week`,
    })
  }
  if (items.length === 0) throw new Error(INVALID_TOP)
  return items
}

function sourceForgeProject(body: string, project: string): Record<string, unknown> | undefined {
  const data: unknown = JSON.parse(body)
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined
  const row = Object.fromEntries(Object.entries(data))
  return row.private === false && row.shortname === project && row.url === `${SOURCEFORGE_ORIGIN}/p/${project}/` ? row : undefined
}

function sourceForgeEndpoint(project: string): URL {
  return new URL(`/rest/p/${project}`, SOURCEFORGE_ORIGIN)
}

function sourceForgeIdentity(item: Pick<ParsedFeedItem, 'id' | 'url'>): string | undefined {
  const url = item.url && URL.parse(item.url)
  if (!url || url.origin !== SOURCEFORGE_ORIGIN || url.username || url.password || url.search || url.hash) return undefined
  return PROJECT_PAGE.exec(url.pathname)?.[1] === item.id ? item.id : undefined
}

const sourceForgeLookup: NativeFeedSearchRoute = {
  sourceName: 'SourceForge', flow: 'F4', userAgent: DEFAULT_USER_AGENT, accept: 'application/json',
  resolve(query) {
    if (!PROJECT_NAME.test(query)) throw new Error('Use an exact SourceForge project short name')
    return sourceForgeEndpoint(query)
  },
  parse(body, query) {
    const row = query && sourceForgeProject(body, query)
    if (!query || !row || typeof row.name !== 'string' || !row.name.trim()) throw new Error('Invalid SourceForge project')
    const summary = typeof row.summary === 'string' ? row.summary.trim() : undefined
    return [{ id: query, title: row.name.trim(), url: `${SOURCEFORGE_ORIGIN}/projects/${query}/`, ...(summary && { summary }) }]
  },
}

const sourceForgeDetail: NativeFeedDetailRoute = {
  sourceName: 'SourceForge', coverage: 'summary', userAgent: DEFAULT_USER_AGENT, accept: 'application/json',
  resolve(item) {
    const project = sourceForgeIdentity(item)
    return project ? sourceForgeEndpoint(project) : undefined
  },
  parse(body, item) {
    const project = sourceForgeIdentity(item)
    const row = project && sourceForgeProject(body, project)
    if (!row || typeof row.name !== 'string' || !row.name.trim()) return undefined
    const fields = [row.name, row.summary, row.short_description, row.external_homepage]
      .filter((value): value is string => typeof value === 'string' && !!value.trim()).map(value => value.trim())
    return { text: [...new Set(fields)].join('\n\n'), format: 'text' }
  },
}

function parseMostDownloadedApps(body: string): readonly ParsedFeedItem[] {
  const date = /App statistics showing apps that had at least 50000 downloads within one year since (\d{4}-\d{2}-\d{2})\./.exec(body)?.[1]
  const listing = /<h2\s+id="total-downloads-per-app">Total downloads per app<\/h2>\s*<ol>\s*([\s\S]*?)<\/ol>/.exec(body)?.[1]
  if (!date || !listing) throw new Error('Invalid F-Droid downloads report')
  const items = new Map<string, ParsedFeedItem>()
  let previous = Number.POSITIVE_INFINITY
  for (const row of listing.matchAll(/<li>\s*([\s\S]*?)<\/li>/g)) {
    const match = /^<a href="https:\/\/f-droid\.org\/packages\/([^"/]+)\/?">([^<]+)<\/a>\s+([0-9_]+)(?:\s+\([^<>]*\))?\s*$/.exec(row[1] ?? '')
    const [, id, name, amount] = match ?? []
    const title = name && decodeTitle(name)
    const count = amount && Number(amount.replaceAll('_', ''))
    if (!id || id.length > 255 || !ANDROID_PACKAGE.test(id) || !title || typeof count !== 'number'
      || !Number.isSafeInteger(count) || count < 50_000 || count > previous || items.has(id)) {
      throw new Error('Invalid F-Droid downloads rank')
    }
    previous = count
    items.set(id, {
      id, title, url: `https://f-droid.org/packages/${id}/`,
      summary: `F-Droid mirror · #${items.size + 1} · ${count.toLocaleString('en-US')} downloads over one year · ${date}`,
    })
    if (items.size === 50) break
  }
  if (!items.size) throw new Error('Invalid F-Droid downloads report')
  return [...items.values()]
}

function resolveSourceForge(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F3') return undefined
  const path = DISCUSSION.exec(input)
  if (!path) return undefined
  return new URL(`/p/${input}/feed.rss`, SOURCEFORGE_ORIGIN)
}

async function readSourceForge(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const response = await fetcher(url, { headers: { accept: 'application/rss+xml, application/xml', 'user-agent': DEFAULT_USER_AGENT } })
  if (!response.ok) throw new Error(`SourceForge returned HTTP ${response.status}`)
  const body = await response.text()
  const items = parseFeed(body, url.href)
  if (!/<channel>\s*<title>Recent posts to /i.test(body) || items.some((item) => {
    const page = item.url && URL.parse(item.url)
    return !page || page.origin !== SOURCEFORGE_ORIGIN || !page.pathname.startsWith(url.pathname.replace(/feed\.rss$/, ''))
  })) throw new Error('Invalid SourceForge discussion feed')
  return items
}

/** Public download ranks, scholarly rankings, and official blog updates. */
export const wave4D10Routes: readonly FeedRoute[] = [
  ...recoveredDeveloperFeeds,
  ...huggingFacePublicRoutes,
  figshareLatest,
  openmlRanking,
  osfPreprintCitations,
  ...academicPublisherRankings,
  rubyGemsRanking,
  ...preprintCitationRankings,
  ccfCfpRanking,
  papersWithCodeTrending,
  gitlabMostStarred,
  npmCdnPopularity,
  pypiMostDownloaded,
  { sourceName: 'SourceForge', flow: 'F4', url: TOP_URL, userAgent: DEFAULT_USER_AGENT, parse: parseWeeklyDownloads },
  { sourceName: 'F-Droid', flow: 'F4', url: FDROID_DOWNLOADS, userAgent: DEFAULT_USER_AGENT, parse: parseMostDownloadedApps },
]

/** Project- or thread-selected public discussions. */
export const wave4D10Inputs: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['OpenML', openmlDatasetUpdates],
  ['Figshare', figshareCollection],
  ...scholarlySubscriptionInputs,
  ...proceedingsSubscriptionInputs,
  ['GitHub', githubRepositoryCommunity],
  ['GitLab', gitlabRepositoryActivity],
  ['Kaggle', kaggleDiscussions],
  ['Hugging Face', huggingFaceDiscussions],
  ['Hugging Face Daily Papers', huggingFaceSubmitter],
  ['Papers with Code', papersWithCodeAuthor],
  ['Replicate', replicateVersionUpdates],
  ['Scholar Inbox', scholarInboxAuthorUpdates],
  ['SSRN', ssrnAuthorUpdates],
  ['SourceForge', {
    input: 'community', flows: ['F3'], format: 'xml', fixedOrigin: SOURCEFORGE_ORIGIN,
    requestIntervalMs: 30 * 60_000, requestIntervalScope: 'resource', resolve: resolveSourceForge, readFixed: readSourceForge,
  }],
])

/** Provider bodies and abstracts for retained development and research items. */
export const wave4D10NativeDetails: readonly NativeFeedDetailRoute[] = [
  kaggleTopicDetail, civitaiModelDetail, huggingFaceDiscussionDetail, huggingFacePaperDetail, papersWithCodeDetail, githubItemDetail,
  githubReleaseDetail, githubTrendingDetail, bitbucketNativeDetail, sourceForgeDetail,
  npmNativeDetail, rubyGemsNativeDetail, pypiDetail, homebrewDetail, aurNativeDetail, jetBrainsDetail, marketplaceDetail,
  arxivPaperDetail, neuripsAbstractDetail, pmlrAbstractDetail, gitlabReadmeDetail, codebergReadmeDetail, fdroidDescription, replicateReadme,
  semanticScholarAbstract, crossrefAbstract, scholarInboxAbstract, aclAnthologyAbstract, cvfAbstract,
  ...academicNativeDetail, ...academicPublisherDetails,
]

/** Provider-native repository, dataset, and model queries. */
export const wave4D10NativeSearch: readonly NativeFeedSearchRoute[] = [
  ...developerSearch, huggingFaceCatalogSearch, huggingFacePaperSearch, papersWithCodeSearch, githubIssueSearch,
  githubReleaseSearch, githubTrendingQuery, bitbucketNativeSearch, sourceForgeLookup,
  npmNativeSearch, rubyGemsNativeSearch, ...rxivIndexedSearch, pypiLookup, homebrewLookup, aurNativeSearch, jetBrainsSearch,
  marketplaceSearch,
  neuripsNativeSearch, fdroidSearch, semanticScholarSearch, replicateSearch, scholarInboxSearch, ...academicNativeSearch,
]
