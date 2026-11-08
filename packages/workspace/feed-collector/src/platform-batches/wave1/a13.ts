/** Public feeds for wave 1 group a13. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'

const requestHeaders = { 'user-agent': DEFAULT_USER_AGENT, accept: '*/*' }
const isoTime = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?(?:Z|[+-][0-9]{2}:[0-9]{2})$/
const dockerName = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/
const publicationSlug = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const appIdPattern = /^[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z_][A-Za-z0-9_-]*)+$/
const workspaceName = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const repositoryName = /^[A-Za-z0-9]+(?:[._-][A-Za-z0-9]+)*$/
const nodebbSlug = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/
const topicSlug = /^[0-9]+\/[a-z0-9]+(?:[.-][a-z0-9]+)*$/

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function rows(body: string, key: string, message: string): Record<string, unknown>[] {
  const value = record(JSON.parse(body))?.[key]
  if (!Array.isArray(value)) throw new Error(message)
  return value.flatMap((item) => {
    const row = record(item)
    return row ? [row] : []
  })
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed
}

function iso(value: unknown): string | undefined {
  const time = text(value)
  if (!time) return undefined
  if (!isoTime.test(time)) return undefined
  return time
}

function positiveInteger(value: unknown): number | undefined {
  if (typeof value !== 'number') return undefined
  if (!Number.isInteger(value)) return undefined
  if (value < 1) return undefined
  return value
}

function unixIso(value: unknown): string | undefined {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 1_000_000_000 || value > 10_000_000_000) return undefined
    return new Date(value * 1000).toISOString()
  }
  if (typeof value !== 'string' || !/^[0-9]{10}$/.test(value)) return undefined
  return new Date(Number(value) * 1000).toISOString()
}

function millisIso(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined
  if (value < 1_000_000_000_000 || value > 10_000_000_000_000) return undefined
  return new Date(value).toISOString()
}

function listed(
  body: string, key: string, message: string, item: (row: Record<string, unknown>) => ParsedFeedItem | undefined,
): readonly ParsedFeedItem[] {
  return rows(body, key, message).flatMap((row) => {
    const parsed = item(row)
    return parsed ? [parsed] : []
  })
}

async function readJson(fetcher: typeof fetch, url: URL, source: string): Promise<string> {
  const response = await fetcher(url, { headers: requestHeaders })
  if (!response.ok) throw new Error(`${source} returned HTTP ${response.status}`)
  return response.text()
}

function summaryOf(value: unknown): { summary: string } | undefined {
  const summary = text(value)
  if (!summary) return undefined
  return { summary }
}

function parseNodebbPopular(body: string): readonly ParsedFeedItem[] {
  return listed(body, 'topics', 'Invalid NodeBB popular topics', (topic) => {
    const tid = positiveInteger(topic.tid)
    const title = text(topic.title)
    const slug = text(topic.slug)
    const publishedAt = millisIso(topic.lastposttime)
    if (tid === undefined) return undefined
    if (!title) return undefined
    if (!slug || !topicSlug.test(slug)) return undefined
    if (!publishedAt) return undefined
    return { id: `${String(tid)}:${String(topic.lastposttime)}`, title, url: `https://community.nodebb.org/topic/${slug}`, publishedAt }
  })
}

function parseNodebbRecent(body: string, endpoint: URL): readonly ParsedFeedItem[] {
  const page = record(JSON.parse(body))
  if (record(page?.template)?.recent !== true || !Array.isArray(page?.topics)) throw new Error('Invalid NodeBB recent topics')
  const prefix = endpoint.pathname.slice(0, -'/api/recent'.length)
  return page.topics.flatMap((row): ParsedFeedItem[] => {
    const topic = record(row)
    const tid = positiveInteger(topic?.tid)
    const title = text(topic?.title)
    const publishedAt = millisIso(topic?.timestamp)
    if (!topic || tid === undefined || !title || topic.deleted === true || topic.deleted === 1 || topic.scheduled === true) return []
    const url = new URL(`${prefix}/topic/${tid}`, endpoint.origin).href
    return [{ id: url, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseNodebbPosts(body: string, origin: string): readonly ParsedFeedItem[] {
  return listed(body, 'posts', 'Invalid NodeBB posts', (post) => {
    const pid = positiveInteger(post.pid)
    const title = text(record(post.topic)?.title)
    const publishedAt = iso(post.timestampISO)
    if (pid === undefined) return undefined
    if (!title) return undefined
    if (!publishedAt) return undefined
    const parsed = URL.parse(text(post.url) ?? '')
    if (!parsed) return undefined
    if (parsed.origin !== origin) return undefined
    if (parsed.pathname !== `/post/${String(pid)}`) return undefined
    if (parsed.search) return undefined
    if (parsed.hash) return undefined
    if (parsed.username) return undefined
    if (parsed.password) return undefined
    if (parsed.port) return undefined
    return { id: String(pid), title, url: parsed.href, publishedAt }
  })
}

function parseCrateRanking(body: string): readonly ParsedFeedItem[] {
  return listed(body, 'crates', 'Invalid crates.io ranking', (crate) => {
    const name = text(crate.name)
    const publishedAt = iso(crate.updated_at)
    if (!name || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) return undefined
    if (!publishedAt) return undefined
    return {
      id: `${name}:${publishedAt}`, title: name, url: `https://crates.io/crates/${name}`, publishedAt,
      ...summaryOf(crate.description),
    }
  })
}

function parseCrateVersions(body: string): readonly ParsedFeedItem[] {
  return listed(body, 'versions', 'Invalid crates.io versions', (version) => {
    const name = text(version.crate)
    const num = text(version.num)
    const publishedAt = iso(version.created_at)
    if (!name || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) return undefined
    if (!num || !/^[0-9A-Za-z.+-]{1,32}$/.test(num) || num.includes('..')) return undefined
    if (version.yanked === true) return undefined
    if (!publishedAt) return undefined
    return { id: `${name}:${num}`, title: `${name} ${num}`, url: `https://crates.io/crates/${name}/${num}`, publishedAt }
  })
}

function dockerPage(namespace: string, name: string): string {
  if (namespace === 'library') return `https://hub.docker.com/_/${name}`
  return `https://hub.docker.com/r/${namespace}/${name}`
}

function parseDockerRepos(body: string): readonly ParsedFeedItem[] {
  return listed(body, 'results', 'Invalid Docker Hub catalog', (repo) => {
    const name = text(repo.name)
    const namespace = text(repo.namespace)
    const publishedAt = iso(repo.last_updated)
    if (!name || !dockerName.test(name)) return undefined
    if (!namespace || !dockerName.test(namespace)) return undefined
    if (!publishedAt) return undefined
    return {
      id: `${namespace}/${name}:${publishedAt}`, title: name, url: dockerPage(namespace, name), publishedAt,
      ...summaryOf(repo.description),
    }
  })
}

function parseDockerTags(body: string, namespace: string, name: string): readonly ParsedFeedItem[] {
  return listed(body, 'results', 'Invalid Docker Hub tags', (tag) => {
    const tagName = text(tag.name)
    const publishedAt = iso(tag.last_updated)
    if (!tagName || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(tagName)) return undefined
    if (tagName.includes('..')) return undefined
    if (!publishedAt) return undefined
    const url = `${dockerPage(namespace, name)}/tags?name=${encodeURIComponent(tagName)}`
    return { id: `${namespace}/${name}:${tagName}:${publishedAt}`, title: tagName, url, publishedAt }
  })
}

function parseFlathubApps(body: string): readonly ParsedFeedItem[] {
  return listed(body, 'hits', 'Invalid Flathub collection', (app) => {
    const appId = text(app.app_id)
    const title = text(app.name)
    const publishedAt = unixIso(app.updated_at)
    if (!appId || appId.length > 200 || !appIdPattern.test(appId)) return undefined
    if (!title) return undefined
    if (!publishedAt) return undefined
    return {
      id: `${appId}:${publishedAt}`, title, url: `https://flathub.org/apps/${appId}`, publishedAt,
      ...summaryOf(app.summary),
    }
  })
}

function parseFlathubReleases(body: string, appId: string): readonly ParsedFeedItem[] {
  const app = record(JSON.parse(body))
  if (!app || !Array.isArray(app.releases)) throw new Error('Invalid Flathub appstream')
  const titleName = text(app.name) ?? appId
  return app.releases.flatMap((value) => {
    const release = record(value)
    if (!release) return []
    const version = text(release.version)
    const publishedAt = unixIso(release.timestamp)
    if (!version || !/^[A-Za-z0-9._+-]{1,64}$/.test(version)) return []
    if (!publishedAt) return []
    return [{ id: `${appId}:${version}:${publishedAt}`, title: `${titleName} ${version}`, url: `https://flathub.org/apps/${appId}`, publishedAt }]
  })
}

function parseCivitaiModels(body: string): readonly ParsedFeedItem[] {
  return listed(body, 'items', 'Invalid Civitai models', (model) => {
    const id = positiveInteger(model.id)
    const title = text(model.name)
    if (id === undefined) return undefined
    if (!title) return undefined
    const version = Array.isArray(model.modelVersions) ? record(model.modelVersions[0]) : undefined
    const publishedAt = iso(version?.publishedAt)
    return { id: String(id), title, url: `https://civitai.com/models/${String(id)}`, ...(publishedAt && { publishedAt }) }
  })
}

function bitbucketUrl(row: Record<string, unknown>): string | undefined {
  const href = text(record(record(row.links)?.html)?.href)
  const url = href ? URL.parse(href) : undefined
  if (!url) return undefined
  if (url.protocol !== 'https:') return undefined
  if (url.origin !== 'https://bitbucket.org') return undefined
  if (url.username) return undefined
  if (url.password) return undefined
  if (url.port) return undefined
  return url.href
}

function parseBitbucketCommits(body: string): readonly ParsedFeedItem[] {
  return listed(body, 'values', 'Invalid Bitbucket commits', (commit) => {
    const hash = text(commit.hash)
    const publishedAt = iso(commit.date)
    const message = text(commit.message)
    const url = bitbucketUrl(commit)
    if (!hash || !/^[0-9a-f]{40}$/.test(hash)) return undefined
    if (!publishedAt) return undefined
    if (!message) return undefined
    if (!url) return undefined
    return { id: hash, title: message.replace(/\s+/g, ' '), url, publishedAt }
  })
}

function parseBitbucketPulls(body: string): readonly ParsedFeedItem[] {
  return listed(body, 'values', 'Invalid Bitbucket pull requests', (pull) => {
    const id = positiveInteger(pull.id)
    const title = text(pull.title)
    const publishedAt = iso(pull.updated_on)
    const url = bitbucketUrl(pull)
    if (id === undefined) return undefined
    if (!title) return undefined
    if (!publishedAt) return undefined
    if (!url) return undefined
    return { id: String(id), title, url, publishedAt }
  })
}

function bitbucketRepo(repo: Record<string, unknown>): ParsedFeedItem | undefined {
  const fullName = text(repo.full_name)
  const title = text(repo.name)
  const publishedAt = iso(repo.updated_on)
  const url = bitbucketUrl(repo)
  const [workspace, name, extra] = fullName?.split('/') ?? []
  if (!workspace || !workspaceName.test(workspace) || !name || !repositoryName.test(name) || extra !== undefined || !title
    || !publishedAt || !url) return undefined
  return {
    id: `${fullName}:${publishedAt}`, title, url, publishedAt,
    ...summaryOf(repo.description),
  }
}

function parseBitbucketRepos(body: string): readonly ParsedFeedItem[] {
  return listed(body, 'values', 'Invalid Bitbucket repositories', bitbucketRepo)
}

const BITBUCKET_API = 'https://api.bitbucket.org'
const BITBUCKET_WEB = 'https://bitbucket.org'

function parseBitbucketDiscussedPulls(body: string, repository: string): readonly ParsedFeedItem[] {
  const invalid = 'Invalid Bitbucket most discussed pull requests'
  const values = record(JSON.parse(body))?.values
  if (!Array.isArray(values)) throw new Error(invalid)
  let previous = Infinity
  const seen = new Set<string>()
  return values.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    if (!row) throw new Error(invalid)
    const id = String(positiveInteger(row.id) ?? '')
    const title = text(row.title)
    const count = row.comment_count
    const url = bitbucketUrl(row)
    const destination = record(record(row.destination)?.repository)?.full_name
    if (!/^[1-9]\d{0,12}$/.test(id) || !title || seen.has(id) || row.state !== 'MERGED'
      || destination !== repository || url !== `${BITBUCKET_WEB}/${repository}/pull-requests/${id}`
      || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > previous) throw new Error(invalid)
    previous = count
    seen.add(id)
    return count > 0 ? [{ id, title, url, summary: `Bitbucket · ${repository} · ${count} comments · merged pull request` }] : []
  })
}

function bitbucketSearchQuery(query: string): { workspace: string; name: string } | undefined {
  const [workspace, name, extra] = query.split('/')
  return workspace && workspaceName.test(workspace) && name && repositoryName.test(name)
    && extra === undefined ? { workspace, name } : undefined
}

/** Search repository names within a selected public Bitbucket Cloud workspace. */
export const bitbucketNativeSearch: NativeFeedSearchRoute = {
  sourceName: 'Bitbucket', flow: 'F3', userAgent: DEFAULT_USER_AGENT, accept: 'application/json',
  resolve(query) {
    const scope = bitbucketSearchQuery(query)
    if (!scope) throw new Error('Use workspace/repository-name to search Bitbucket Cloud')
    const url = new URL(`/2.0/repositories/${scope.workspace}`, BITBUCKET_API)
    url.search = new URLSearchParams({ q: `is_private=false AND name~${JSON.stringify(scope.name)}`, pagelen: '20' }).toString()
    return url
  },
  parse(body, query) {
    const scope = query && bitbucketSearchQuery(query)
    if (!scope) throw new Error('Invalid Bitbucket workspace search')
    const results = rows(body, 'values', 'Invalid Bitbucket workspace search')
    return results.flatMap((row) => {
      if (row.is_private !== false || typeof row.full_name !== 'string' || !row.full_name.startsWith(`${scope.workspace}/`)) return []
      const item = bitbucketRepo(row)
      return item && item.url === `${BITBUCKET_WEB}/${row.full_name}` ? [item] : []
    })
  },
}

function bitbucketIdentity(item: Pick<ParsedFeedItem, 'id' | 'url'>): {
  fullName: string
  operation: 'repo' | 'commit' | 'pullrequest'
  number?: string
} | undefined {
  const url = item.url && URL.parse(item.url)
  if (!url || url.origin !== BITBUCKET_WEB || url.username || url.password || url.hash || url.search) return undefined
  const [, workspace, name, kind, number, extra] = url.pathname.replace(/\/$/, '').split('/')
  if (extra !== undefined || !workspace || !workspaceName.test(workspace) || !name || !repositoryName.test(name)) return undefined
  const fullName = `${workspace}/${name}`
  if (kind === undefined && item.id.startsWith(`${fullName}:`) && iso(item.id.slice(fullName.length + 1))) return { fullName, operation: 'repo' }
  if (!number || number !== item.id) return undefined
  if (kind === 'commits' && /^[0-9a-f]{40}$/.test(number)) return { fullName, operation: 'commit', number }
  if (kind === 'pull-requests' && /^[1-9]\d{0,12}$/.test(number)) return { fullName, operation: 'pullrequest', number }
}

/** Read a public repository README, commit message, or pull request description. */
export const bitbucketNativeDetail: NativeFeedDetailRoute = {
  sourceName: 'Bitbucket', userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    const identity = bitbucketIdentity(item)
    if (!identity) return undefined
    const root = `/2.0/repositories/${identity.fullName}`
    if (identity.operation === 'repo') return new URL(`${root}/src/HEAD/README.md`, BITBUCKET_API)
    if (identity.operation === 'commit') return new URL(`${root}/commit/${identity.number}`, BITBUCKET_API)
    return new URL(`${root}/pullrequests/${identity.number}`, BITBUCKET_API)
  },
  parse(body, item) {
    const identity = bitbucketIdentity(item)
    if (!identity) return undefined
    if (identity.operation === 'repo') {
      const readme = body.trim()
      return readme && !/^<(?:!doctype\s+html|html\b)/i.test(readme) ? { text: readme, format: 'text' } : undefined
    }
    const row = record(JSON.parse(body))
    if (!row || bitbucketUrl(row) !== item.url) return undefined
    const description = identity.operation === 'commit' && row.hash === identity.number ? text(row.message)
      : identity.operation === 'pullrequest' && String(row.id) === identity.number ? text(row.description) : undefined
    return description ? { text: description, format: 'text' } : undefined
  },
}

function parsePatreonPosts(body: string): readonly ParsedFeedItem[] {
  const data = record(JSON.parse(body))?.data
  if (!Array.isArray(data)) throw new Error('Invalid Patreon posts')
  return data.flatMap((value) => {
    const post = record(value)
    const attributes = record(post?.attributes)
    const id = text(post?.id)
    const title = text(attributes?.title)
    const url = text(attributes?.url)
    const publishedAt = iso(attributes?.published_at)
    if (!id || !/^[0-9]{1,12}$/.test(id)) return []
    if (!title) return []
    if (!url || !/^https:\/\/www\.patreon\.com\/[A-Za-z0-9_-]+\/posts\/[A-Za-z0-9-]+$/.test(url)) return []
    if (!publishedAt) return []
    return [{ id, title, url, publishedAt }]
  })
}

function httpsDocument(input: string): URL | undefined {
  const site = URL.parse(input)
  if (!site || site.protocol !== 'https:' || site.port || site.username || site.password || site.search || site.hash) return undefined
  return site
}

function hashnodeFeed(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F2' && flow !== 'F5') return undefined
  if (publicationSlug.test(input) && input !== 'www') return new URL(`https://${input}.hashnode.com/rss.xml`)
  const site = httpsDocument(input)
  if (!site) return undefined
  if (site.pathname !== '/' && site.pathname !== '/rss.xml') return undefined
  const suffix = site.hostname.endsWith('.hashnode.com') ? 'com' : site.hostname.endsWith('.hashnode.dev') ? 'dev' : undefined
  if (!suffix) return undefined
  const root = suffix === 'com' ? '.hashnode.com' : '.hashnode.dev'
  const slug = site.hostname.slice(0, -root.length)
  if (!publicationSlug.test(slug) || slug === 'www' || slug.includes('.')) return undefined
  return new URL(`https://${slug}.hashnode.${suffix}/rss.xml`)
}

function nodebbPosts(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F5') return undefined
  const site = httpsDocument(input)
  if (!site) return undefined
  const pathname = site.pathname.endsWith('/') ? site.pathname.slice(0, -1) : site.pathname
  if (!pathname.startsWith('/user/')) return undefined
  const slug = pathname.slice('/user/'.length)
  if (!nodebbSlug.test(slug)) return undefined
  if (slug.length > 64) return undefined
  return new URL(`/api/user/${slug}/posts`, site.origin)
}

function bitbucketResource(input: string, flow: FeedFlow): URL | undefined {
  if (flow === 'F3' && workspaceName.test(input)) {
    return new URL(`/2.0/repositories/${input}?pagelen=10&sort=-updated_on`, 'https://api.bitbucket.org')
  }
  const slash = input.indexOf('/')
  if (slash < 1 || slash !== input.lastIndexOf('/')) return undefined
  const workspace = input.slice(0, slash)
  const repo = input.slice(slash + 1)
  if (!workspaceName.test(workspace) || !repositoryName.test(repo)) return undefined
  if (flow === 'F2') return new URL(`/2.0/repositories/${workspace}/${repo}/pullrequests?pagelen=10&state=OPEN`, 'https://api.bitbucket.org')
  if (flow === 'F4') return new URL(`/2.0/repositories/${workspace}/${repo.toLowerCase()}/pullrequests?pagelen=20&state=MERGED&sort=-comment_count`, BITBUCKET_API)
  if (flow === 'F5') return new URL(`/2.0/repositories/${workspace}/${repo}/commits?pagelen=10`, 'https://api.bitbucket.org')
  return undefined
}

function dockerRepository(input: string): { namespace: string; name: string } | undefined {
  const slash = input.indexOf('/')
  if (slash === -1) return dockerName.test(input) ? { namespace: 'library', name: input } : undefined
  if (slash !== input.lastIndexOf('/')) return undefined
  const namespace = input.slice(0, slash)
  const name = input.slice(slash + 1)
  if (!dockerName.test(namespace) || !dockerName.test(name)) return undefined
  return { namespace, name }
}

function dockerTags(input: string, flow: FeedFlow): URL | undefined {
  if (flow !== 'F2') return undefined
  const repo = dockerRepository(input)
  if (!repo) return undefined
  return new URL(`/v2/repositories/${repo.namespace}/${repo.name}/tags?page_size=10&ordering=last_updated`, 'https://hub.docker.com')
}

function civitaiModels(input: string, flow: FeedFlow): URL | undefined {
  const url = new URL('/api/v1/models', 'https://civitai.com')
  url.searchParams.set('limit', '10')
  url.searchParams.set('nsfw', 'false')
  url.searchParams.set('sort', 'Newest')
  if (flow === 'F3' && input.length <= 40 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input)) {
    url.searchParams.set('tag', input)
    return url
  }
  if (flow === 'F5' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(input)) {
    url.searchParams.set('username', input)
    return url
  }
  return undefined
}

function route(sourceName: string, flow: FeedRoute['flow'], url: string, parse?: FeedRoute['parse']): FeedRoute {
  return { sourceName, flow, url, userAgent: DEFAULT_USER_AGENT, ...(parse && { parse }) }
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  route('PeerTube', 'F3', 'https://framatube.org/feeds/videos.xml?isLocal=true&sort=-publishedAt'),
  route('PeerTube', 'F4', 'https://framatube.org/feeds/videos.xml?sort=-trending'),
  route('Lemmy', 'F4', 'https://lemmy.world/feeds/all.xml?sort=TopDay'),
  route('NodeBB论坛通用', 'F4', 'https://community.nodebb.org/api/popular', parseNodebbPopular),
  route('Crates.io', 'F4', 'https://crates.io/api/v1/crates?page=1&per_page=10&sort=recent-downloads', parseCrateRanking),
  route('Docker Hub', 'F4', 'https://hub.docker.com/v2/repositories/library/?page_size=10&ordering=pull_count', parseDockerRepos),
  route('Docker Hub', 'F5', 'https://hub.docker.com/v2/repositories/library/?page_size=10&ordering=last_updated', parseDockerRepos),
  route('Flathub', 'F4', 'https://flathub.org/api/v2/collection/popular?page=1&per_page=10', parseFlathubApps),
  route('Flathub', 'F5', 'https://flathub.org/api/v2/collection/recently-updated?page=1&per_page=10', parseFlathubApps),
  route('Civitai', 'F1', 'https://civitai.com/api/v1/models?limit=10&sort=Newest&nsfw=false', parseCivitaiModels),
  route('Civitai', 'F4', 'https://civitai.com/api/v1/models?limit=10&sort=Most%20Downloaded&period=Week&nsfw=false', parseCivitaiModels),
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map<string, FeedInputAdapter>([
  ['Hashnode', {
    input: 'account', flows: ['F2', 'F5'], format: 'xml',
    resolve: hashnodeFeed,
  }],
  ['NodeBB论坛通用', {
    input: 'site', inputByFlow: { F5: 'url' }, flows: ['F3', 'F5'], format: 'json',
    resolve(input, flow) {
      if (flow !== 'F3') return nodebbPosts(input, flow)
      const site = httpsDocument(input)
      return site ? new URL(`${site.pathname.replace(/\/+$/, '')}/api/recent`, site.origin) : undefined
    },
    async read(url, get) {
      const body = await get(url)
      return url.pathname.endsWith('/api/recent') ? parseNodebbRecent(body, url) : parseNodebbPosts(body, url.origin)
    },
  }],
  ['Patreon', {
    input: 'account', flows: ['F5'], format: 'json', fixedOrigin: 'https://www.patreon.com', maxRequests: 2,
    resolve(input, flow) {
      if (flow !== 'F5' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(input)) return undefined
      const url = new URL('/api/campaigns', 'https://www.patreon.com')
      url.searchParams.set('filter[vanity]', input)
      url.searchParams.set('json-api-version', '1.0')
      return url
    },
    async readFixed(url, fetcher) {
      const vanity = url.searchParams.get('filter[vanity]')
      if (!vanity || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(vanity)) throw new Error('Invalid Patreon creator')
      const campaign = record(JSON.parse(await readJson(fetcher, url, 'Patreon')))
      const data = campaign?.data
      const entry = record(Array.isArray(data) ? data[0] : undefined)
      const id = text(entry?.id)
      if (!id || !/^[0-9]{1,12}$/.test(id)) throw new Error('Invalid Patreon campaign')
      const posts = new URL('/api/posts', 'https://www.patreon.com')
      posts.searchParams.set('filter[campaign_id]', id)
      posts.searchParams.set('filter[is_draft]', 'false')
      posts.searchParams.set('sort', '-published_at')
      posts.searchParams.set('json-api-use-default-includes', 'false')
      posts.searchParams.set('json-api-version', '1.0')
      posts.searchParams.set('page[count]', '10')
      return parsePatreonPosts(await readJson(fetcher, posts, 'Patreon'))
    },
  }],
  ['Bitbucket', {
    input: 'repository', flows: ['F2', 'F3', 'F4', 'F5'], format: 'json', fixedOrigin: 'https://api.bitbucket.org',
    resolve: bitbucketResource,
    async readFixed(url, fetcher) {
      const body = await readJson(fetcher, url, 'Bitbucket')
      if (url.pathname.endsWith('/commits')) return parseBitbucketCommits(body)
      if (url.pathname.endsWith('/pullrequests')) {
        const repository = /^\/2\.0\/repositories\/(.+)\/pullrequests$/.exec(url.pathname)?.[1]
        if (url.searchParams.get('sort') === '-comment_count' && repository && bitbucketSearchQuery(repository)) {
          return parseBitbucketDiscussedPulls(body, repository)
        }
        return parseBitbucketPulls(body)
      }
      const parts = url.pathname.split('/')
      if (parts.length === 4 && parts[1] === '2.0' && parts[2] === 'repositories' && parts[3]) return parseBitbucketRepos(body)
      throw new Error('Invalid Bitbucket resource')
    },
  }],
  ['Civitai', {
    input: 'query', flows: ['F3', 'F5'], format: 'json', fixedOrigin: 'https://civitai.com',
    resolve: civitaiModels,
    async readFixed(url, fetcher) {
      return parseCivitaiModels(await readJson(fetcher, url, 'Civitai'))
    },
  }],
  ['Crates.io', {
    input: 'query', flows: ['F2'], format: 'json', fixedOrigin: 'https://crates.io',
    resolve(input, flow) {
      if (flow !== 'F2' || !/^[A-Za-z0-9_-]{1,64}$/.test(input)) return undefined
      return new URL(`/api/v1/crates/${input}/versions?per_page=10`, 'https://crates.io')
    },
    async readFixed(url, fetcher) {
      return parseCrateVersions(await readJson(fetcher, url, 'crates.io'))
    },
  }],
  ['Docker Hub', {
    input: 'repository', flows: ['F2'], format: 'json', fixedOrigin: 'https://hub.docker.com',
    resolve: dockerTags,
    async readFixed(url, fetcher) {
      const parts = url.pathname.split('/')
      const namespace = parts[3]
      const name = parts[4]
      if (parts[1] !== 'v2' || parts[2] !== 'repositories' || parts[5] !== 'tags' || !namespace || !name) {
        throw new Error('Invalid Docker Hub repository')
      }
      if (!dockerName.test(namespace) || !dockerName.test(name)) throw new Error('Invalid Docker Hub repository')
      return parseDockerTags(await readJson(fetcher, url, 'Docker Hub'), namespace, name)
    },
  }],
  ['Flathub', {
    input: 'query', flows: ['F2'], format: 'json', fixedOrigin: 'https://flathub.org',
    resolve(input, flow) {
      if (flow !== 'F2' || input.length > 200 || !appIdPattern.test(input)) return undefined
      return new URL(`/api/v2/appstream/${input}`, 'https://flathub.org')
    },
    async readFixed(url, fetcher) {
      const appId = url.pathname.startsWith('/api/v2/appstream/') ? url.pathname.slice('/api/v2/appstream/'.length) : ''
      if (!appId || appId.includes('/') || appId.length > 200 || !appIdPattern.test(appId)) throw new Error('Invalid Flathub app')
      return parseFlathubReleases(await readJson(fetcher, url, 'Flathub'), appId)
    },
  }],
])
