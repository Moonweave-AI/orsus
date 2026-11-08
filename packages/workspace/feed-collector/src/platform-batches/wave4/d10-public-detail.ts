/** Public developer catalog queries and native artifact descriptions or research abstracts. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import { parse, parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import { crossrefDoiPattern } from '../../routes/scholar-api.ts'
import type { ParsedFeedItem } from '../../types.ts'
import { parseRepositoryFile } from './d10-github.ts'

const GITLAB = 'https://gitlab.com'
const CODEBERG = 'https://codeberg.org'
const FDROID = 'https://f-droid.org'
const REPLICATE = 'https://replicate.com'
const SEMANTIC = 'https://api.semanticscholar.org'
const CROSSREF = 'https://api.crossref.org'
const SCHOLAR_INBOX_API = 'https://api.scholar-inbox.com'
const SCHOLAR_INBOX_WEB = 'https://www.scholar-inbox.com'
const INBOX_FILE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,239}$/
const INBOX_ID = /^[1-9]\d{0,15}$/
const PACKAGE = '[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)+'
const PACKAGE_NAME = new RegExp(`^${PACKAGE}$`)
const PACKAGE_PATH = new RegExp(`^/(?:[a-z]{2}(?:-[A-Z]{2})?/)?packages/(${PACKAGE})/?$`)
const REPO = /^\/[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/
const MODEL = /^\/([a-z0-9][a-z0-9_-]{0,99}\/[a-z0-9][a-z0-9_-]{0,99})\/?$/i
const PAPER = /^[a-f0-9]{40}$/

type Node = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function pageUrl(value: unknown, origin: string): URL | undefined {
  const url = typeof value === 'string' ? URL.parse(value) : null
  return url && url.origin === origin && !url.username && !url.password && !url.search && !url.hash ? url : undefined
}

function attribute(node: Element, name: string): string | undefined {
  return node.attrs.find(value => value.name === name)?.value
}

function* elements(node: Node): Generator<Element> {
  if ('tagName' in node) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* elements(child)
}

function elementText(node: Node): string {
  if ('value' in node) return node.value
  if ('tagName' in node && ['script', 'style', 'template'].includes(node.tagName)) return ''
  return 'childNodes' in node ? node.childNodes.map(elementText).join('') : ''
}

function artifactBody(html: string, expected: string, className: string): string | undefined {
  const doc = parse(html)
  const nodes = [...elements(doc)]
  const canonical = nodes.find(node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
  const area = nodes.find(node => attribute(node, 'class')?.split(/\s+/).includes(className))
  if (!canonical || attribute(canonical, 'href') !== expected || !area) return undefined
  const text = elementText(area).trim().replace(/\n[\t ]*\n(?:[\t ]*\n)+/g, '\n\n')
  return text || undefined
}

/** Public GitLab README.md reads using the repository default branch. */
export const gitlabReadmeDetail: NativeFeedDetailRoute = {
  sourceName: 'GitLab', userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    const url = pageUrl(item.url, GITLAB)
    if (!url || !/^\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/.test(url.pathname) || !/^[1-9]\d{0,14}$/.test(item.id)) return undefined
    return new URL(`/api/v4/projects/${item.id}/repository/files/README.md?ref=HEAD`, GITLAB)
  },
  parse(body) {
    const row = record(JSON.parse(body))
    if (row.file_path !== 'README.md' || row.encoding !== 'base64' || row.ref !== 'HEAD') return undefined
    return parseRepositoryFile(row.content, row.size)
  },
}

/** Public Codeberg README.md through the Forgejo Contents API. */
export const codebergReadmeDetail: NativeFeedDetailRoute = {
  sourceName: 'Codeberg', userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    const url = pageUrl(item.url, CODEBERG)
    return url && REPO.test(url.pathname) ? new URL(`/api/v1/repos${url.pathname}/contents/README.md`, CODEBERG) : undefined
  },
  parse(body, item) {
    const row = record(JSON.parse(body))
    const repository = pageUrl(item.url, CODEBERG)
    const url = pageUrl(row.html_url, CODEBERG)
    if (!repository || !url?.pathname.startsWith(`${repository.pathname}/src/branch/`) || row.path !== 'README.md'
      || row.type !== 'file' || row.encoding !== 'base64') return undefined
    return parseRepositoryFile(row.content, row.size)
  },
}

/** F-Droid's official full-text application search. */
export const fdroidSearch: NativeFeedSearchRoute = {
  sourceName: 'F-Droid', flow: 'F5', userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    const url = new URL('https://search.f-droid.org/api/search_apps')
    url.searchParams.set('q', query)
    return url
  },
  parse(body) {
    const { apps } = record(JSON.parse(body))
    if (!Array.isArray(apps)) throw new Error('Invalid F-Droid search results')
    return apps.flatMap((value): ParsedFeedItem[] => {
      const row = record(value)
      const title = string(row.name)
      const url = pageUrl(row.url, FDROID)
      const id = url && PACKAGE_PATH.exec(url.pathname)?.[1]
      if (!id || !title) return []
      const summary = string(row.summary)
      return [{ id, title, url: `${FDROID}/packages/${id}/`, ...(summary && { summary }) }]
    })
  },
}

/** Full package description rendered by F-Droid's repository website. */
export const fdroidDescription: NativeFeedDetailRoute = {
  sourceName: 'F-Droid', userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    return PACKAGE_NAME.test(item.id) && item.id.length <= 255 ? new URL(`/packages/${item.id}/`, FDROID) : undefined
  },
  parse(body, item) {
    const content = artifactBody(body, `${FDROID}/packages/${item.id}/`, 'package-description')
    return content ? { text: content, format: 'text' } : undefined
  },
}

/** Public Replicate model README in its model publisher's native view. */
export const replicateReadme: NativeFeedDetailRoute = {
  sourceName: 'Replicate', userAgent: DEFAULT_USER_AGENT,
  resolve(item) {
    const url = pageUrl(item.url, REPLICATE)
    const model = url && MODEL.exec(url.pathname)?.[1]
    return model ? new URL(`/${model}/readme`, REPLICATE) : undefined
  },
  parse(body, item) {
    const url = pageUrl(item.url, REPLICATE)
    const model = url && MODEL.exec(url.pathname)?.[1]
    const content = model && artifactBody(body, `${REPLICATE}/${model}/readme`, 'readme-prose')
    return content ? { text: content, format: 'text' } : undefined
  },
}

/** Semantic Scholar's public paper query through the Academic Graph API. */
export const semanticScholarSearch: NativeFeedSearchRoute = {
  sourceName: 'Semantic Scholar', flow: 'F5', userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    const url = new URL('/graph/v1/paper/search/bulk', SEMANTIC)
    url.search = new URLSearchParams({ query, fields: 'paperId,title,publicationDate' }).toString()
    return url
  },
  parse(body) {
    const { data } = record(JSON.parse(body))
    if (!Array.isArray(data)) throw new Error('Invalid Semantic Scholar search response')
    return data.flatMap((value): ParsedFeedItem[] => {
      const row = record(value)
      const title = string(row.title)
      const id = string(row.paperId)
      if (!id || !PAPER.test(id) || !title) return []
      const publishedAt = typeof row.publicationDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.publicationDate) ? row.publicationDate : undefined
      return [{ id, title, url: `https://www.semanticscholar.org/paper/${id}`, ...(publishedAt && { publishedAt }) }]
    })
  },
}

/** Semantic Scholar's publisher-indexed abstract, when supplied for the exact paper. */
export const semanticScholarAbstract: NativeFeedDetailRoute = {
  sourceName: 'Semantic Scholar', userAgent: DEFAULT_USER_AGENT, coverage: 'summary',
  resolve(item) {
    return PAPER.test(item.id) ? new URL(`/graph/v1/paper/${item.id}?fields=paperId%2Cabstract`, SEMANTIC) : undefined
  },
  parse(body, item) {
    const row = record(JSON.parse(body))
    const text = row.paperId === item.id && string(row.abstract)
    return text ? { text, format: 'text' } : undefined
  },
}

/** Crossref's member-deposited abstract for the exact retained DOI. */
export const crossrefAbstract: NativeFeedDetailRoute = {
  sourceName: 'Crossref', userAgent: DEFAULT_USER_AGENT, coverage: 'summary',
  resolve(item) {
    return crossrefDoiPattern.test(item.id) ? new URL(`/works/${encodeURIComponent(item.id)}`, CROSSREF) : undefined
  },
  parse(body, item) {
    const work = record(record(JSON.parse(body)).message)
    const doi = string(work.DOI)
    const abstract = string(work.abstract)
    if (!doi || doi.toLowerCase() !== item.id.toLowerCase() || !abstract) return undefined
    const paragraphs = abstract.replace(/<\/(?:jats:)?(?:p|title|sec)\s*>/gi, '$&\n\n')
    const content = elementText(parseFragment(paragraphs)).trim().replace(/\n[\t ]*\n(?:[\t ]*\n)+/g, '\n\n')
    return content ? { text: content, format: 'text' } : undefined
  },
}

function scholarInboxFile(value: unknown): string | undefined {
  const file = string(value)?.replace(/\.pdf$/i, '')
  return file && INBOX_FILE.test(file) ? file : undefined
}

function scholarInboxPaperId(value: unknown): string | undefined {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : string(value)
  return id && INBOX_ID.test(id) ? id : undefined
}

function scholarInboxPaper(value: unknown): ParsedFeedItem | undefined {
  const row = record(value)
  const id = scholarInboxPaperId(row.paper_id)
  const file = scholarInboxFile(row.cache_file_name)
  const title = string(row.title)
  if (!id || !file || !title) return undefined
  const publishedAt = typeof row.publication_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.publication_date)
    ? row.publication_date : undefined
  return { id, title, url: `${SCHOLAR_INBOX_WEB}/paper/${file}`, ...(publishedAt && { publishedAt }) }
}

function scholarInboxSearchRows(body: unknown): readonly unknown[] {
  const result = record(body)
  if (result.success !== true || result.mode !== 'text' || !Array.isArray(result.digest_df)) {
    throw new Error('Invalid Scholar Inbox paper search')
  }
  return result.digest_df
}

/** The Scholar Inbox paper catalog's public text search. */
export const scholarInboxSearch: NativeFeedSearchRoute = {
  sourceName: 'Scholar Inbox', flow: 'F5', userAgent: DEFAULT_USER_AGENT,
  resolve() { return new URL('/api/search', SCHOLAR_INBOX_API) },
  postJson(query) {
    return JSON.stringify({
      mode: 'text', q: query, p: 0, n_results: 20, searchIn: ['title'], show: ['all'],
      orderBy: 'query match', correct_search_prompt: false, include: ['papers'],
    })
  },
  parse(body) {
    return scholarInboxSearchRows(JSON.parse(body)).flatMap(row => scholarInboxPaper(row) ?? [])
  },
}

function selectedScholarAuthor(value: string): { name: string; id?: string } | undefined {
  const match = /^([\p{L}\p{M}][\p{L}\p{M} .,'’\-]{0,119}?)(?:\s+#([1-9]\d{0,15}))?$/u.exec(value)
  const name = match?.[1]?.trim().normalize('NFC')
  return name ? { name, ...(match?.[2] && { id: match[2] }) } : undefined
}

/** Public Scholar Inbox papers by an exact author name, optionally narrowed to an author ID. */
export const scholarInboxAuthorUpdates: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'json', fixedOrigin: SCHOLAR_INBOX_API,
  resolve(input, flow) {
    if (flow !== 'F5' || !selectedScholarAuthor(input)) return undefined
    const url = new URL('/api/search', SCHOLAR_INBOX_API)
    url.searchParams.set('author', input)
    return url
  },
  async readFixed(url, fetcher) {
    const author = selectedScholarAuthor(url.searchParams.get('author') ?? '')
    if (!author) throw new Error('Invalid Scholar Inbox author')
    const response = await fetcher(new URL('/api/search', SCHOLAR_INBOX_API), {
      method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': DEFAULT_USER_AGENT },
      body: JSON.stringify({
        mode: 'text', q: author.name, p: 0, n_results: 30, searchIn: ['authors'], show: ['all'],
        orderBy: 'publication date', correct_search_prompt: false, include: ['papers'],
      }),
    })
    if (!response.ok) throw new Error(`Scholar Inbox returned HTTP ${response.status}`)
    const rows = scholarInboxSearchRows(await response.json())
    const exact = author.name.toLowerCase()
    const papers = new Map<string, ParsedFeedItem>()
    for (const value of rows) {
      const row = record(value)
      const details = Array.isArray(row.author_details) ? row.author_details.map(record) : []
      const matchingDetail = details.some(detail => string(detail.author_name)?.normalize('NFC').toLowerCase() === exact
        && (!author.id || scholarInboxPaperId(detail.author_id) === author.id))
      const listedNames = string(row.authors)?.split(',').map(name => name.trim().normalize('NFC').toLowerCase()) ?? []
      if (!matchingDetail && (author.id || !listedNames.includes(exact))) continue
      const paper = scholarInboxPaper(row)
      if (paper && !papers.has(paper.id)) papers.set(paper.id, { ...paper, summary: `Scholar Inbox · author ${author.name}` })
    }
    return [...papers.values()].sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
  },
}

/** Scholar Inbox's public abstract for a retained publisher paper record. */
export const scholarInboxAbstract: NativeFeedDetailRoute = {
  sourceName: 'Scholar Inbox', userAgent: DEFAULT_USER_AGENT, coverage: 'summary',
  resolve(item) {
    const url = pageUrl(item.url, SCHOLAR_INBOX_WEB)
    const file = url && /^\/paper\/([^/]+)$/.exec(url.pathname)?.[1]
    return file && INBOX_FILE.test(file) ? new URL(`/api/papers/${file}`, SCHOLAR_INBOX_API) : undefined
  },
  parse(body, item) {
    const result = record(JSON.parse(body))
    const row = record(result.paper)
    const id = scholarInboxPaperId(row.paper_id)
    const retainedId = /^(?:[A-Za-z0-9_-]{1,128}:)?([1-9]\d{0,15})$/.exec(item.id)?.[1]
    const file = scholarInboxFile(row.cache_file_name)
    const abstract = string(row.abstract)
    if (result.success !== true || !id || id !== retainedId || scholarInboxPaperId(result.paper_id) !== id
      || !file || item.url !== `${SCHOLAR_INBOX_WEB}/paper/${file}` || !abstract) return undefined
    const content = elementText(parseFragment(abstract)).trim()
    return content ? { text: content, format: 'text' } : undefined
  },
}

/** Model results from the Replicate website's public search endpoint. */
export const replicateSearch: NativeFeedSearchRoute = {
  sourceName: 'Replicate', flow: 'F5', userAgent: DEFAULT_USER_AGENT,
  resolve(query) {
    const url = new URL('/api/search', REPLICATE)
    url.searchParams.set('query', query)
    return url
  },
  parse(body) {
    const { models } = record(JSON.parse(body))
    if (!Array.isArray(models)) throw new Error('Invalid Replicate model search response')
    return models.flatMap((value): ParsedFeedItem[] => {
      const row = record(value)
      const id = `${string(row.username) ?? ''}/${string(row.name) ?? ''}`
      if (!MODEL.test('/' + id)) return []
      const summary = string(row.description)
      return [{ id, title: id, url: `${REPLICATE}/${id}`, ...(summary && { summary }) }]
    })
  },
}

/** Public published versions on one exact Replicate model’s website. */
export const replicateVersionUpdates: FeedInputAdapter = {
  input: 'repository', flows: ['F2', 'F5'], format: 'json', fixedOrigin: REPLICATE,
  resolve(input, flow) {
    if (flow !== 'F2' && flow !== 'F5') return undefined
    const path = input.includes('://') ? pageUrl(input, REPLICATE)?.pathname : '/' + input
    const model = path && MODEL.exec(path.replace(/\/versions\/?$/, ''))?.[1]
    return model ? new URL(`/${model}/versions`, REPLICATE) : undefined
  },
  async readFixed(target, fetcher) {
    const response = await fetcher(target, { headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT } })
    if (!response.ok) throw new Error(`Replicate returned HTTP ${response.status}`)
    const doc = parse(await response.text())
    const nodes = [...elements(doc)]
    const canonical = nodes.find(node => node.tagName === 'link' && attribute(node, 'rel') === 'canonical')
    if (!canonical || attribute(canonical, 'href') !== target.href) throw new Error('Invalid Replicate model versions page')
    const dates = new Map<string, string>()
    for (const node of nodes) {
      if (node.tagName !== 'script' || attribute(node, 'type') !== 'application/json' || !attribute(node, 'id')?.startsWith('react-component-props-')) continue
      const json = node.childNodes.flatMap(child => 'value' in child ? [child.value] : []).join('')
      const version = record(record(JSON.parse(json)).version)
      const id = string(version.id)
      const created = string(version.created_at)
      if (id && /^[a-f0-9]{64}$/.test(id) && created && Number.isFinite(Date.parse(created))) dates.set(id, created)
    }
    const model = target.pathname.slice(1, -'/versions'.length)
    const prefix = target.pathname + '/'
    const versions = new Map<string, ParsedFeedItem>()
    for (const node of nodes) {
      if (node.tagName !== 'h3' || attribute(node, 'data-version-id') === undefined) continue
      for (const link of elements(node)) {
        const href = attribute(link, 'href')
        const version = href && URL.parse(href, REPLICATE)
        const id = version && version.origin === REPLICATE && !version.username && !version.password && !version.search
          && !version.hash && version.pathname.startsWith(prefix) ? version.pathname.slice(prefix.length) : undefined
        if (!id || !version || !/^[a-f0-9]{64}$/.test(id) || elementText(link).trim() !== id.slice(0, 8)) continue
        const publishedAt = dates.get(id)
        versions.set(id, { id, title: `${model} · ${id.slice(0, 8)}`, url: version.href,
          summary: 'Replicate · published model version', ...(publishedAt && { publishedAt }) })
      }
    }
    if (!versions.size) throw new Error('Replicate model versions unavailable')
    return [...versions.values()]
  },
}
