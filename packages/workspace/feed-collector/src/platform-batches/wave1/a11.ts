/** Public feeds for wave 1 group a11. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedFlow, ParsedFeedItem } from '../../types.ts'
import { scholarApiRoutes } from '../../routes/scholar-api.ts'

const crossrefWorks = scholarApiRoutes.find(route => route.sourceName === 'Crossref')?.parse
if (!crossrefWorks) throw new Error('Crossref feed parser is not registered')

const TWITCH_WEB_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko'
const REPO_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\/[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/
const HF_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,40}[A-Za-z0-9])?$/
const OPENALEX_WORK = /^https:\/\/openalex\.org\/W\d{4,}$/
const PAPER_ID = /^[a-f0-9]{40}$/
const PRODUCT_HUNT_CATEGORIES = new Set([
  'ai-agents', 'ai-coding-agents', 'ai-code-editors', 'ai-chatbots', 'ai-workflow-automation',
  'vibe-coding', 'developer-tools', 'productivity', 'design-creative', 'marketing-sales',
  'no-code-platforms', 'llms', 'finance', 'social-community', 'engineering-development',
])

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function readJson(parse: (body: string) => readonly ParsedFeedItem[]): NonNullable<FeedInputAdapter['readFixed']> {
  return async (url, fetcher) => {
    const response = await fetcher(url, { headers: { Accept: 'application/json', 'User-Agent': DEFAULT_USER_AGENT } })
    if (!response.ok) throw new Error(`Feed request failed: ${response.status}`)
    return parse(await response.text())
  }
}

function parseDevTo(body: string): readonly ParsedFeedItem[] {
  const articles: unknown = JSON.parse(body)
  if (!Array.isArray(articles)) throw new Error('Invalid DEV articles')
  return articles.flatMap((value): ParsedFeedItem[] => {
    const article = record(value)
    const title = text(article.title)
    if (typeof article.id !== 'number' || !Number.isSafeInteger(article.id) || !title) return []
    if (typeof article.url !== 'string' || !article.url.startsWith('https://dev.to/')) return []
    const publishedAt = text(article.published_at)
    return [{ id: String(article.id), title, url: article.url, ...(publishedAt && { publishedAt }) }]
  })
}

function parseStackOverflow(body: string): readonly ParsedFeedItem[] {
  const items = record(JSON.parse(body)).items
  if (!Array.isArray(items)) throw new Error('Invalid Stack Overflow questions')
  return items.flatMap((value): ParsedFeedItem[] => {
    const question = record(value)
    const title = text(question.title)
    const id = question.question_id
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || !title) return []
    const created = question.creation_date
    const publishedAt = typeof created === 'number' && Number.isSafeInteger(created) ? new Date(created * 1000).toISOString() : undefined
    return [{ id: String(id), title, url: `https://stackoverflow.com/questions/${id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function repoName(value: unknown): string | undefined {
  return typeof value === 'string' && !value.includes('..') && REPO_ID.test(value) ? value : undefined
}

function huggingFaceUrl(id: string, kind: 'model' | 'dataset' | 'space'): string {
  const slash = id.indexOf('/')
  const owner = encodeURIComponent(id.slice(0, slash))
  const name = encodeURIComponent(id.slice(slash + 1))
  const root = kind === 'model' ? 'https://huggingface.co' : `https://huggingface.co/${kind === 'dataset' ? 'datasets' : 'spaces'}`
  return `${root}/${owner}/${name}`
}

function huggingFaceModel(row: Record<string, unknown>): ParsedFeedItem[] {
  const id = repoName(row.id)
  if (!id) return []
  const publishedAt = text(row.lastModified)
  return [{ id, title: id, url: huggingFaceUrl(id, 'model'), ...(publishedAt && { publishedAt }) }]
}

function huggingFaceLike(row: Record<string, unknown>): ParsedFeedItem[] {
  const repo = record(row.repo)
  const name = repoName(repo.name)
  const kind = repo.type
  if (!name || (kind !== 'model' && kind !== 'dataset' && kind !== 'space')) return []
  const publishedAt = text(row.createdAt)
  return [{ id: `${kind}:${name}`, title: name, url: huggingFaceUrl(name, kind), ...(publishedAt && { publishedAt }) }]
}

function parseHuggingFaceSelection(body: string): readonly ParsedFeedItem[] {
  const payload: unknown = JSON.parse(body)
  if (!Array.isArray(payload)) throw new Error('Invalid Hugging Face selection')
  return payload.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    return 'repo' in row ? huggingFaceLike(row) : huggingFaceModel(row)
  })
}

function parseOpenAlex(body: string): readonly ParsedFeedItem[] {
  const results = record(JSON.parse(body)).results
  if (!Array.isArray(results)) throw new Error('Invalid OpenAlex works response')
  return results.flatMap((value): ParsedFeedItem[] => {
    const work = record(value)
    const title = text(work.title)
    if (typeof work.id !== 'string' || !OPENALEX_WORK.test(work.id) || !title) return []
    const published = work.publication_date
    const publishedAt = typeof published === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(published) ? published : undefined
    return [{ id: work.id, title, url: work.id, ...(publishedAt && { publishedAt }) }]
  })
}

function openAlexWorks(sort: string, filter?: string): string {
  const url = new URL('/works', 'https://api.openalex.org')
  if (filter) url.searchParams.set('filter', filter)
  url.searchParams.set('sort', sort)
  url.searchParams.set('per-page', '20')
  url.searchParams.set('select', 'id,title,publication_date')
  return url.href
}

function openReviewPaper(note: Record<string, unknown>): boolean {
  if (!Array.isArray(note.invitations)) return false
  return note.invitations.some(item => typeof item === 'string'
    && (item.endsWith('/-/Submission') || item.endsWith('/-/Record') || item.includes('/Public_Article/')))
}

function parseOpenReview(body: string): readonly ParsedFeedItem[] {
  const notes = record(JSON.parse(body)).notes
  if (!Array.isArray(notes)) throw new Error('Invalid OpenReview notes response')
  return notes.flatMap((value): ParsedFeedItem[] => {
    const note = record(value)
    const title = text(record(record(note.content).title).value)
    if (!openReviewPaper(note) || typeof note.id !== 'string' || !/^[A-Za-z0-9_-]{6,20}$/.test(note.id) || !title) return []
    const publishedAt = typeof note.cdate === 'number' && Number.isFinite(note.cdate) && note.cdate > 0
      ? new Date(note.cdate).toISOString() : undefined
    return [{ id: note.id, title, url: `https://openreview.net/forum?id=${note.id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function openReviewSearch(term: string, type: 'exact' | 'prefix' | 'terms'): URL {
  const url = new URL('/notes/search', 'https://api2.openreview.net')
  url.searchParams.set('term', term)
  url.searchParams.set('type', type)
  url.searchParams.set('limit', '20')
  return url
}

function bindingValue(value: unknown): string | undefined {
  const entry = record(value)
  return entry.type === 'uri' || entry.type === 'literal' ? text(entry.value) : undefined
}

function parseDblp(body: string): readonly ParsedFeedItem[] {
  const bindings = record(record(JSON.parse(body)).results).bindings
  if (!Array.isArray(bindings)) throw new Error('Invalid DBLP SPARQL response')
  return bindings.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const url = bindingValue(row.paper)
    const title = bindingValue(row.title)
    if (!url || !url.startsWith('https://dblp.org/rec/') || url.includes(' ') || !title) return []
    const year = bindingValue(row.year)
    const publishedAt = year && /^\d{4}$/.test(year) ? year : undefined
    return [{ id: url, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

function dblpWorks(selector: string): string {
  const query = [
    'PREFIX dblp: <https://dblp.org/rdf/schema#>',
    'SELECT ?paper ?title ?year WHERE {',
    selector,
    '?paper dblp:title ?title .',
    '?paper dblp:yearOfPublication ?year .',
    '} ORDER BY DESC(?year) LIMIT 20',
  ].join(' ')
  const url = new URL('/sparql', 'https://sparql.dblp.org')
  url.searchParams.set('query', query)
  url.searchParams.set('format', 'json')
  return url.href
}

function parseSemanticScholar(body: string): readonly ParsedFeedItem[] {
  const data = record(JSON.parse(body)).data
  if (!Array.isArray(data)) throw new Error('Invalid Semantic Scholar response')
  return data.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const paper = 'citingPaper' in row ? record(row.citingPaper) : row
    const title = text(paper.title)
    if (typeof paper.paperId !== 'string' || !PAPER_ID.test(paper.paperId) || !title) return []
    return [{ id: paper.paperId, title, url: `https://www.semanticscholar.org/paper/${paper.paperId}` }]
  })
}

function semanticScholar(pathname: string, fields: string): URL {
  const url = new URL(pathname, 'https://api.semanticscholar.org')
  url.searchParams.set('limit', '20')
  url.searchParams.set('fields', fields)
  return url
}

const semanticScholarHot = semanticScholar('/graph/v1/paper/search', 'title,paperId,url')
semanticScholarHot.searchParams.set('query', 'covid')
semanticScholarHot.searchParams.set('sort', 'citationCount:desc')

function twitchOperation(flow: FeedFlow): 'live' | 'videos' | 'game' | undefined {
  if (flow === 'F2') return 'live'
  if (flow === 'F5') return 'videos'
  if (flow === 'F3') return 'game'
  return undefined
}

function twitchRequest(operation: string, id: string): { query: string; variables: Record<string, string> } | undefined {
  if ((operation === 'live' || operation === 'videos') && /^[A-Za-z0-9_]{4,25}$/.test(id)) {
    const query = operation === 'live'
      ? 'query($login:String!){user(login:$login){stream{id title}}}'
      : 'query($login:String!){user(login:$login){videos(first:20,types:[ARCHIVE]){edges{node{id title publishedAt}}}}}'
    return { query, variables: { login: id } }
  }
  if (operation === 'game' && /^[1-9][0-9]{0,11}$/.test(id)) {
    return {
      query: 'query($id:ID!){game(id:$id){streams(first:20){edges{node{id title broadcaster{login}}}}}}',
      variables: { id },
    }
  }
  return undefined
}

function twitchStream(node: Record<string, unknown>, login: string | undefined): ParsedFeedItem[] {
  const title = text(node.title)
  if (typeof node.id !== 'string' || !/^[0-9]{1,20}$/.test(node.id) || !title || !login || !/^[A-Za-z0-9_]{4,25}$/.test(login)) return []
  return [{ id: node.id, title, url: `https://www.twitch.tv/${login}` }]
}

function parseTwitch(operation: string, id: string, payload: unknown): readonly ParsedFeedItem[] {
  const envelope = record(payload)
  if (!('data' in envelope) || envelope.data === null || Array.isArray(envelope.data)) throw new Error('Invalid Twitch response')
  const data = record(envelope.data)
  if (operation === 'live' || operation === 'videos') {
    if (!('user' in data) || data.user === null) throw new Error('Invalid Twitch channel')
    const user = record(data.user)
    if (operation === 'live') {
      if (!('stream' in user)) throw new Error('Invalid Twitch channel')
      if (user.stream === null) return []
      return twitchStream(record(user.stream), id)
    }
    const edges = record(user.videos).edges
    if (!Array.isArray(edges)) throw new Error('Invalid Twitch videos')
    return edges.flatMap((value): ParsedFeedItem[] => {
      const node = record(record(value).node)
      const title = text(node.title)
      if (typeof node.id !== 'string' || !/^[0-9]{1,20}$/.test(node.id) || !title) return []
      const publishedAt = text(node.publishedAt)
      return [{ id: node.id, title, url: `https://www.twitch.tv/videos/${node.id}`, ...(publishedAt && { publishedAt }) }]
    })
  }
  if (!('game' in data) || data.game === null) throw new Error('Invalid Twitch category')
  const edges = record(record(data.game).streams).edges
  if (!Array.isArray(edges)) throw new Error('Invalid Twitch category')
  return edges.flatMap((value): ParsedFeedItem[] => {
    const node = record(record(value).node)
    return twitchStream(node, text(record(node.broadcaster).login))
  })
}

async function readTwitch(url: URL, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  const operation = url.searchParams.get('operation') ?? ''
  const id = url.searchParams.get('id') ?? ''
  const body = twitchRequest(operation, id)
  if (!body) throw new Error('Invalid Twitch feed request')
  const response = await fetcher('https://gql.twitch.tv/gql', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Client-ID': TWITCH_WEB_CLIENT_ID, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`Twitch feed request failed: ${response.status}`)
  return parseTwitch(operation, id, await response.json())
}

const twitch: FeedInputAdapter = {
  input: 'query', flows: ['F2', 'F3', 'F5'], format: 'json', fixedOrigin: 'https://gql.twitch.tv', maxRequests: 1,
  resolve(input, flow) {
    const operation = twitchOperation(flow)
    if (!operation || !twitchRequest(operation, input)) return undefined
    const url = new URL('https://gql.twitch.tv/gql')
    url.searchParams.set('operation', operation)
    url.searchParams.set('id', input)
    return url
  },
  readFixed: readTwitch,
}

const devTo: FeedInputAdapter = {
  input: 'account', inputByFlow: { F3: 'community' }, flows: ['F2', 'F3', 'F5'], format: 'xml', fixedOrigin: 'https://dev.to',
  resolve(input, flow) {
    if (flow === 'F3' && /^[a-z0-9]{1,30}$/.test(input)) return new URL(`/feed/tag/${input}`, 'https://dev.to')
    if ((flow === 'F2' || flow === 'F5') && /^[A-Za-z0-9][A-Za-z0-9_]{0,29}$/.test(input)) {
      return new URL(`/feed/${input}`, 'https://dev.to')
    }
    return undefined
  },
}

const stackOverflow: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: 'https://stackoverflow.com',
  resolve(input, flow) {
    if (flow !== 'F5' || !/^[1-9][0-9]{0,9}$/.test(input)) return undefined
    return new URL(`/feeds/user/${input}`, 'https://stackoverflow.com')
  },
}

const huggingFace: FeedInputAdapter = {
  input: 'account', flows: ['F2', 'F6'], format: 'json', fixedOrigin: 'https://huggingface.co',
  parse: parseHuggingFaceSelection,
  readFixed: readJson(parseHuggingFaceSelection),
  resolve(input, flow) {
    if (!HF_NAME.test(input)) return undefined
    if (flow === 'F2') return new URL(`/api/models?author=${encodeURIComponent(input)}&sort=lastModified&limit=20`, 'https://huggingface.co')
    if (flow === 'F6') return new URL(`/api/users/${encodeURIComponent(input)}/likes`, 'https://huggingface.co')
    return undefined
  },
}

const productHunt: FeedInputAdapter = {
  input: 'community', flows: ['F3'], format: 'xml', fixedOrigin: 'https://www.producthunt.com',
  resolve(input, flow) {
    if (flow !== 'F3' || !PRODUCT_HUNT_CATEGORIES.has(input)) return undefined
    const url = new URL('/feed', 'https://www.producthunt.com')
    url.searchParams.set('category', input)
    return url
  },
}

const dblp: FeedInputAdapter = {
  input: 'query', flows: ['F2', 'F5'], format: 'json', fixedOrigin: 'https://sparql.dblp.org',
  parse: parseDblp,
  readFixed: readJson(parseDblp),
  resolve(input, flow) {
    const author = /^[0-9]{1,5}\/[0-9]{1,8}$/
    const stream = /^(?:conf|journals)\/[a-z0-9]{1,32}(?:-[a-z0-9]{1,32}){0,4}$/
    if (flow === 'F5' && author.test(input)) return new URL(dblpWorks(`?paper dblp:authoredBy <https://dblp.org/pid/${input}> .`))
    if (flow === 'F2' && stream.test(input)) return new URL(dblpWorks(`?paper dblp:publishedInStream <https://dblp.org/streams/${input}> .`))
    return undefined
  },
}

const openAlex: FeedInputAdapter = {
  input: 'query', flows: ['F2', 'F5'], format: 'json', fixedOrigin: 'https://api.openalex.org',
  parse: parseOpenAlex,
  readFixed: readJson(parseOpenAlex),
  resolve(input, flow) {
    if (flow === 'F5' && /^A[0-9]{4,12}$/.test(input)) {
      return new URL(openAlexWorks('publication_date:desc', `authorships.author.id:${input}`))
    }
    if (flow === 'F2' && /^S[0-9]{4,12}$/.test(input)) {
      return new URL(openAlexWorks('publication_date:desc', `primary_location.source.id:${input}`))
    }
    return undefined
  },
}

function openReviewVenue(input: string): boolean {
  return input.length <= 120 && !input.includes('..')
    && /^[A-Za-z0-9][A-Za-z0-9.-]{0,40}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,40}){1,6}$/.test(input)
}

const openReview: FeedInputAdapter = {
  input: 'query', flows: ['F2', 'F3', 'F5'], format: 'json', fixedOrigin: 'https://api2.openreview.net',
  parse: parseOpenReview,
  readFixed: readJson(parseOpenReview),
  resolve(input, flow) {
    const topic = /^[A-Za-z][A-Za-z0-9 .+-]{1,60}$/
    const author = /^[A-Za-z][A-Za-z.'-]{0,40}(?: [A-Za-z][A-Za-z.'-]{0,40}){0,3}$/
    if (flow === 'F2' && topic.test(input) && !input.endsWith(' ')) return openReviewSearch(input, 'exact')
    if (flow === 'F3' && openReviewVenue(input)) return openReviewSearch(input, 'prefix')
    if (flow === 'F5' && author.test(input)) return openReviewSearch(input, 'terms')
    return undefined
  },
}

const semanticScholarInput: FeedInputAdapter = {
  input: 'query', flows: ['F2', 'F5'], format: 'json', fixedOrigin: 'https://api.semanticscholar.org',
  parse: parseSemanticScholar,
  readFixed: readJson(parseSemanticScholar),
  resolve(input, flow) {
    if (flow === 'F2' && /^[a-fA-F0-9]{40}$/.test(input)) {
      return semanticScholar(`/graph/v1/paper/${input.toLowerCase()}/citations`, 'citingPaper.title,citingPaper.paperId,citingPaper.url')
    }
    if (flow === 'F5' && /^[1-9][0-9]{0,11}$/.test(input)) return semanticScholar(`/graph/v1/author/${input}/papers`, 'title,paperId,url')
    return undefined
  },
}

/** Fixed public endpoints for wave 1 group a11. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'Dev.to', flow: 'F4', url: 'https://dev.to/api/articles?top=1&per_page=20', parse: parseDevTo },
  {
    sourceName: 'Stack Overflow', flow: 'F4', userAgent: DEFAULT_USER_AGENT,
    url: 'https://api.stackexchange.com/2.3/questions?order=desc&sort=hot&site=stackoverflow&pagesize=20',
    parse: parseStackOverflow,
  },
  { sourceName: 'Product Hunt', flow: 'F1', url: 'https://www.producthunt.com/feed?days_ago=0' },
  { sourceName: 'Crossref', flow: 'F4', url: 'https://api.crossref.org/works?sort=is-referenced-by-count&order=desc&rows=20', parse: crossrefWorks },
  {
    sourceName: 'DBLP', flow: 'F4', userAgent: DEFAULT_USER_AGENT,
    url: dblpWorks('?paper dblp:publishedInStream <https://dblp.org/streams/journals/corr> .'), parse: parseDblp,
  },
  {
    sourceName: 'OpenAlex', flow: 'F4', userAgent: DEFAULT_USER_AGENT,
    url: openAlexWorks('cited_by_count:desc'), parse: parseOpenAlex,
  },
  {
    sourceName: 'OpenReview', flow: 'F4', userAgent: DEFAULT_USER_AGENT,
    url: openReviewSearch('ICLR.cc/2025/Conference', 'prefix').href, parse: parseOpenReview,
  },
  {
    sourceName: 'Semantic Scholar', flow: 'F4', userAgent: DEFAULT_USER_AGENT,
    url: semanticScholarHot.href, parse: parseSemanticScholar,
  },
]

/** Resource-selected endpoints for wave 1 group a11. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['Twitch', twitch],
  ['Dev.to', devTo],
  ['Stack Overflow', stackOverflow],
  ['Hugging Face', huggingFace],
  ['Product Hunt', productHunt],
  ['DBLP', dblp],
  ['OpenAlex', openAlex],
  ['OpenReview', openReview],
  ['Semantic Scholar', semanticScholarInput],
])
