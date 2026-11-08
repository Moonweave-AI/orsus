/** Provider-native repository, dataset, and model queries. */
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const GITHUB = 'https://github.com'
const GITLAB = 'https://gitlab.com'
const CODEBERG = 'https://codeberg.org'
const KAGGLE = 'https://www.kaggle.com'
const CIVITAI = 'https://civitai.com'
const INVALID = 'Invalid developer search response'
const KAGGLE_REF = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}\/[A-Za-z0-9][A-Za-z0-9_-]{0,160}$/

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(INVALID)
  return Object.fromEntries(Object.entries(value))
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function makeItem(
  id: unknown, title: unknown, href: unknown, origin: string, summary?: unknown, publishedAt?: unknown,
): ParsedFeedItem {
  const name = text(title)
  const link = text(href)
  const url = link && URL.parse(link)
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || !name
    || !url || url.origin !== origin || url.username || url.password || url.pathname === '/') throw new Error(INVALID)
  const description = text(summary)
  const date = text(publishedAt)
  return { id: String(id), title: name, url: url.href, ...(description && { summary: description }), ...(date && { publishedAt: date }) }
}

function parseRows(value: unknown, parse: (row: Record<string, unknown>) => ParsedFeedItem): readonly ParsedFeedItem[] {
  if (!Array.isArray(value)) throw new Error(INVALID)
  const rows = new Map<string, ParsedFeedItem>()
  for (const valueOfRow of value) {
    const row = parse(object(valueOfRow))
    if (!rows.has(row.id)) rows.set(row.id, row)
  }
  return [...rows.values()]
}

function searchUrl(base: string, params: Record<string, string>): URL {
  const url = new URL(base)
  url.search = new URLSearchParams(params).toString()
  return url
}

function gitlabStarredUrl(query?: string): URL {
  return searchUrl(`${GITLAB}/api/v4/projects`, {
    visibility: 'public', order_by: 'star_count', sort: 'desc', per_page: '20', ...(query && { search: query }),
  })
}

function parseGitLabStarred(body: string): readonly ParsedFeedItem[] {
  const rows: unknown = JSON.parse(body)
  const error = 'Invalid GitLab public project star ranking'
  if (!Array.isArray(rows) || rows.length > 20) throw new Error(error)
  let previousStars = Infinity
  const ids = new Set<string>()
  return rows.map((value, index) => {
    const row = object(value)
    const { star_count: stars, path_with_namespace: path } = row
    if (row.visibility !== 'public' || typeof path !== 'string' || !/^[\w.-]+(?:\/[\w.-]+)+$/.test(path)
      || row.web_url !== `${GITLAB}/${path}` || typeof stars !== 'number'
      || !Number.isSafeInteger(stars) || stars < 0 || stars > previousStars) throw new Error(error)
    const item = makeItem(row.id, text(row.name) ?? path, row.web_url, GITLAB, row.description, row.last_activity_at)
    if (ids.has(item.id)) throw new Error(error)
    ids.add(item.id)
    previousStars = stars
    const rank = `#${index + 1} · ${stars} stars · public GitLab.com projects`
    return { ...item, summary: item.summary ? `${rank} · ${item.summary}` : rank }
  })
}

/** Public GitLab.com projects ranked by cumulative stars. */
export const gitlabMostStarred: FeedRoute = {
  sourceName: 'GitLab', flow: 'F4', url: gitlabStarredUrl().href,
  parse(body) {
    const items = parseGitLabStarred(body)
    if (items.length === 0) throw new Error('Empty GitLab public project star ranking')
    return items
  },
}

/** Public searches by the source's native catalog API, independently of preset streams. */
export const developerSearch: readonly NativeFeedSearchRoute[] = [
  {
    sourceName: 'GitHub', flow: 'F5',
    resolve: query => searchUrl('https://api.github.com/search/repositories', { q: query, per_page: '20' }),
    parse: body => parseRows(object(JSON.parse(body)).items,
      row => makeItem(row.id, row.full_name, row.html_url, GITHUB, row.description, row.updated_at)),
  },
  {
    sourceName: 'GitLab', flow: 'F3',
    resolve: query => searchUrl(`${GITLAB}/api/v4/projects`, { search: query, per_page: '20', simple: 'true' }),
    parse: body => parseRows(JSON.parse(body),
      row => makeItem(row.id, row.path_with_namespace, row.web_url, GITLAB, row.description, row.last_activity_at)),
  },
  { sourceName: 'GitLab', flow: 'F4', resolve: gitlabStarredUrl, parse: parseGitLabStarred },
  {
    sourceName: 'Codeberg', flow: 'F3',
    resolve: query => searchUrl(`${CODEBERG}/api/v1/repos/search`, { q: query, limit: '20' }),
    parse(body) {
      const response = object(JSON.parse(body))
      if (response.ok !== true) throw new Error(INVALID)
      return parseRows(response.data, row => makeItem(row.id, row.full_name, row.html_url, CODEBERG, row.description, row.updated_at))
    },
  },
  {
    sourceName: 'Kaggle', flow: 'F5',
    resolve: query => searchUrl(`${KAGGLE}/api/v1/datasets/list`, { search: query, page: '1' }),
    parse: body => parseRows(JSON.parse(body), (row) => {
      const ref = text(row.ref)
      if (!ref || !KAGGLE_REF.test(ref)) throw new Error(INVALID)
      return makeItem(row.id, row.title, `${KAGGLE}/datasets/${ref}`, KAGGLE, row.subtitle, row.lastUpdated)
    }),
  },
  {
    sourceName: 'Civitai', flow: 'F5',
    resolve: query => searchUrl(`${CIVITAI}/api/v1/models`, { query, limit: '20', nsfw: 'false', primaryFileOnly: 'true' }),
    parse: body => parseRows(object(JSON.parse(body)).items, row =>
      makeItem(row.id, row.name, `${CIVITAI}/models/${String(row.id)}`, CIVITAI)),
  },
]

function civitaiModelId(item: Pick<ParsedFeedItem, 'id' | 'url'>): string | undefined {
  const url = item.url && URL.parse(item.url)
  if (!url || url.origin !== CIVITAI || url.username || url.password) return undefined
  const id = /^\/models\/([1-9]\d{0,15})(?:\/[a-zA-Z0-9_-]+)?$/.exec(url.pathname)?.[1]
  return id && (item.id === id || item.id === `model-${id}`) ? id : undefined
}

/** Fetch the model's description from Civitai's public details endpoint. */
export const civitaiModelDetail: NativeFeedDetailRoute = {
  sourceName: 'Civitai',
  resolve(item) {
    const id = civitaiModelId(item)
    return id ? new URL(`/api/v1/models/${id}`, CIVITAI) : undefined
  },
  parse(body, item) {
    const row = object(JSON.parse(body))
    if (typeof row.id !== 'number' || String(row.id) !== civitaiModelId(item)) return undefined
    const description = text(row.description)
    return description ? { text: description, format: 'html' } : undefined
  },
}
