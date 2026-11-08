/** Public Hugging Face Hub discussions and Daily Papers. */
import { DEFAULT_USER_AGENT } from '@moonweaveai/dsh-web-fetch-http'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const HF = 'https://huggingface.co'
const PAPER_ID = /^\d{4}\.\d{4,5}(?:v[1-9]\d{0,3})?$/
const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/
const DISCUSSION_NUM = /^[1-9]\d{0,11}$/
const HF_USER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,40}[A-Za-z0-9])?$/

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function timestamp(value: unknown): string | undefined {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)) ? value : undefined
}

function selectedRepo(input: string): { api: string; page: string; key: string } | undefined {
  const [kind, name, trailing] = input.includes(':') ? input.split(':') : ['model', input]
  if (!name || trailing !== undefined || !REPO.test(name) || name.includes('..')) return undefined
  if (kind !== 'model' && kind !== 'dataset' && kind !== 'space') return undefined
  return {
    api: `${HF}/api/${kind}s/${name}/discussions`,
    page: `${HF}/${kind === 'model' ? '' : kind + 's/'}${name}/discussions`,
    key: `${kind}:${name}`,
  }
}

function catalogQuery(query: string): { kind: 'model' | 'dataset' | 'space'; search: string } {
  const selector = /^(model|dataset|space):\s*(.+)$/.exec(query)
  if (selector?.[1] === 'dataset' && selector[2]) return { kind: 'dataset', search: selector[2] }
  if (selector?.[1] === 'space' && selector[2]) return { kind: 'space', search: selector[2] }
  return { kind: 'model', search: selector?.[2] ?? query }
}

function catalogItem(id: string, url: string | undefined): ReturnType<typeof selectedRepo> {
  const repo = selectedRepo(id.startsWith('hub:') ? id.slice('hub:'.length) : id)
  return repo && repo.page === `${url}/discussions` ? repo : undefined
}

/** Search public model names by default, or use the dataset: and space: catalog selectors. */
export const huggingFaceCatalogSearch: NativeFeedSearchRoute = {
  sourceName: 'Hugging Face', flow: 'F5', userAgent: DEFAULT_USER_AGENT,
  accept: 'application/json', alternateAddressOnReset: true,
  resolve(query) {
    const { kind, search } = catalogQuery(query)
    const url = new URL(`/api/${kind}s`, HF)
    url.search = new URLSearchParams({ search, limit: '20' }).toString()
    return url
  },
  parse(body, query) {
    const rows: unknown = JSON.parse(body)
    if (!Array.isArray(rows) || query === undefined) throw new Error('Invalid Hugging Face catalog search')
    const { kind } = catalogQuery(query)
    return rows.flatMap((value): ParsedFeedItem[] => {
      const row = record(value)
      const name = text(row.id)
      const repo = name && selectedRepo(`${kind}:${name}`)
      if (!repo || row.private !== false || row.disabled === true) return []
      const publishedAt = timestamp(row.lastModified) ?? timestamp(row.createdAt)
      const summary = text(row.description) ?? text(row.pipeline_tag) ?? text(row.sdk)
      return [{
        id: `hub:${repo.key}`, title: name, url: repo.page.slice(0, -'/discussions'.length),
        ...(publishedAt && { publishedAt }), ...(summary && { summary }),
      }]
    })
  },
}

function repoFromRow(value: unknown): ReturnType<typeof selectedRepo> {
  const { type, name } = record(value)
  return typeof type === 'string' && typeof name === 'string' ? selectedRepo(`${type}:${name}`) : undefined
}

function parseDiscussions(body: string, expected: ReturnType<typeof selectedRepo>): readonly ParsedFeedItem[] {
  const { discussions } = record(JSON.parse(body))
  if (!expected || !Array.isArray(discussions)) throw new Error('Invalid Hugging Face repository discussions')
  return discussions.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const title = text(row.title)
    const repo = repoFromRow(row.repo)
    if (row.isPullRequest !== false || repo?.key.toLowerCase() !== expected.key.toLowerCase()
      || typeof row.num !== 'number' || !DISCUSSION_NUM.test(String(row.num)) || !title) return []
    const publishedAt = timestamp(row.createdAt)
    return [{ id: `${repo.key}:${row.num}`, title, url: `${repo.page}/${row.num}`, ...(publishedAt && { publishedAt }) }]
  })
}

function discussionIdentity(id: string): { repo: NonNullable<ReturnType<typeof selectedRepo>>; num: string } | undefined {
  const last = id.lastIndexOf(':')
  const num = id.slice(last + 1)
  const repo = selectedRepo(id.slice(0, last))
  return repo && DISCUSSION_NUM.test(num) ? { repo, num } : undefined
}

/** Read public discussions for the Hub forum or a user-selected model, dataset, or Space. */
export const huggingFaceDiscussions: FeedInputAdapter = {
  input: 'repository', flows: ['F3'], format: 'json', fixedOrigin: HF,
  alternateAddressOnReset: true, maxRequests: 2,
  resolve(input) {
    const repo = selectedRepo(input)
    return repo ? new URL(repo.api) : undefined
  },
  async readFixed(url, fetcher) {
    const match = /^\/api\/(models|datasets|spaces)\/([^/]+\/[^/]+)\/discussions$/.exec(url.pathname)
    const repo = match?.[1] && selectedRepo(`${match[1].slice(0, -1)}:${match[2]}`)
    if (!repo) throw new Error('Invalid Hugging Face repository selector')
    const response = await fetcher(url, { headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT } })
    return parseDiscussions(await response.text(), repo)
  },
}

/** Fetch public discussion comments or the README card of a retained Hub repository. */
export const huggingFaceDiscussionDetail: NativeFeedDetailRoute = {
  sourceName: 'Hugging Face', userAgent: DEFAULT_USER_AGENT, alternateAddressOnReset: true,
  resolve(item, flow) {
    const catalog = catalogItem(item.id, item.url)
    if (catalog) return new URL(catalog.page.replace(/\/discussions$/, '/raw/main/README.md'))
    const identity = flow === 'F3' && discussionIdentity(item.id)
    return identity && item.url === `${identity.repo.page}/${identity.num}`
      ? new URL(`${identity.repo.api}/${identity.num}`) : undefined
  },
  parse(body, item) {
    if (catalogItem(item.id, item.url)) {
      const card = body.trim()
      return card && !/^<(?:!doctype\s+html|html\b)/i.test(card) ? { text: card, format: 'text' } : undefined
    }
    const identity = discussionIdentity(item.id)
    const row = record(JSON.parse(body))
    if (!identity || String(row.num) !== identity.num || row.isPullRequest !== false
      || repoFromRow(row.repo)?.key !== identity.repo.key || !Array.isArray(row.events)) return undefined
    const comments = row.events.flatMap((value): string[] => {
      const event = record(value)
      const data = record(event.data)
      if (event.type !== 'comment' || data.hidden !== false) return []
      const message = text(record(data.latest).raw)
      if (!message) return []
      const author = text(record(event.author).name)
      return [author && HF_USER.test(author) ? `${author}:\n${message}` : message]
    })
    return comments.length ? { text: comments.join('\n\n---\n\n'), format: 'text' } : undefined
  },
}

function paperList(body: string, kind: 'curated' | 'published' | 'search'): readonly ParsedFeedItem[] {
  const data: unknown = JSON.parse(body)
  if (!Array.isArray(data)) throw new Error('Invalid Hugging Face Daily Papers response')
  return data.flatMap((value): ParsedFeedItem[] => {
    const row = record(value)
    const paper = record(row.paper)
    const { id } = paper
    const title = text(row.title) ?? text(paper.title)
    if (typeof id !== 'string' || !PAPER_ID.test(id) || !title) return []
    const publishedAt = kind === 'search' ? timestamp(paper.publishedAt) : timestamp(row.publishedAt)
    const abstract = text(paper.summary) ?? text(row.summary)
    const summary = kind === 'curated' ? 'Hugging Face Daily Papers · community picks' : abstract
    return [{ id, title, url: `${HF}/papers/${id}`, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
  })
}

const forum = {
  api: `${HF}/api/spaces/huggingface/HuggingDiscussions/discussions`,
  page: `${HF}/spaces/huggingface/HuggingDiscussions/discussions`,
  key: 'space:huggingface/HuggingDiscussions',
}

/** Public Daily Papers community picks, published papers, and the Hub community forum. */
export const huggingFacePublicRoutes: readonly FeedRoute[] = [{
  sourceName: 'Hugging Face', flow: 'F3', url: forum.api, userAgent: DEFAULT_USER_AGENT,
  alternateAddressOnReset: true, parse: body => parseDiscussions(body, forum),
}, {
  sourceName: 'Hugging Face Daily Papers', flow: 'F1', url: `${HF}/api/daily_papers?sort=trending&limit=20`,
  userAgent: DEFAULT_USER_AGENT, alternateAddressOnReset: true, parse: body => paperList(body, 'curated'),
}, {
  sourceName: 'Hugging Face Daily Papers', flow: 'F5', url: `${HF}/api/daily_papers?sort=publishedAt&limit=20`,
  userAgent: DEFAULT_USER_AGENT, alternateAddressOnReset: true, parse: body => paperList(body, 'published'),
}]

/** Read Daily Papers submitted by a selected public Hugging Face user. */
export const huggingFaceSubmitter: FeedInputAdapter = {
  input: 'account', flows: ['F5'], format: 'json', fixedOrigin: HF, alternateAddressOnReset: true,
  resolve(input) {
    if (!HF_USER.test(input)) return undefined
    const url = new URL('/api/daily_papers', HF)
    url.search = new URLSearchParams({ submitter: input, sort: 'publishedAt', limit: '20' }).toString()
    return url
  },
  parse: body => paperList(body, 'published'),
}

/** Hugging Face's native public Daily Papers query. */
export const huggingFacePaperSearch: NativeFeedSearchRoute = {
  sourceName: 'Hugging Face Daily Papers', flow: 'F5', userAgent: DEFAULT_USER_AGENT,
  alternateAddressOnReset: true,
  resolve(query) {
    const url = new URL('/api/papers/search', HF)
    url.search = new URLSearchParams({ q: query, limit: '20' }).toString()
    return url
  },
  parse: body => paperList(body, 'search'),
}

/** Read available full paper Markdown from the Hub. Abstract-only pages retain summary coverage. */
export const huggingFacePaperDetail: NativeFeedDetailRoute = {
  sourceName: 'Hugging Face Daily Papers', userAgent: DEFAULT_USER_AGENT, alternateAddressOnReset: true,
  resolve(item) {
    return PAPER_ID.test(item.id) ? new URL(`${HF}/papers/${item.id}.md`) : undefined
  },
  parse(body) {
    const article = body.trim()
    const abstract = /^#{2,6}\s+Abstract\s*$/im.exec(article)
    if (!article.startsWith('# ') || !abstract
      || !/^#{2,6}\s+(?!references\b|bibliography\b|acknowledg(?:e)?ments\b)\w.+/im.test(
        article.slice(abstract.index + abstract[0].length),
      )) return undefined
    return { text: article, format: 'text' }
  },
}
