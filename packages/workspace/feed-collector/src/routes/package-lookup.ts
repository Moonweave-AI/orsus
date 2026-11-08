/** Exact public package lookups and published package descriptions. */
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../public-api.ts'
import type { FeedRoute } from '../routes.ts'
import type { ParsedFeedItem } from '../types.ts'

const PYPI = 'https://pypi.org'
const BREW = 'https://formulae.brew.sh'
const GITHUB = 'https://github.com'
const PYPI_NAME = /^[a-z0-9](?:[a-z0-9_.-]{0,198}[a-z0-9])?$/i
const PYPI_VERSION = /^[a-z0-9][a-z0-9.!+_-]{0,127}$/i
const PYPI_INFO_RANGE = 'bytes=0-1048575'
const BREW_NAME = /^[a-z0-9][a-z0-9_.+@-]{0,95}$/
const CLICKPY = 'https://sql-clickhouse.clickhouse.com/'
const PYPI_RANK = [
  'SELECT sum(count) AS download_count, project, toString(month) AS month_start',
  'FROM pypi.pypi_downloads_per_month',
  'WHERE month = toStartOfMonth(today() - INTERVAL 1 MONTH)',
  'GROUP BY project, month ORDER BY download_count DESC, project LIMIT 20 FORMAT JSON',
].join(' ')

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function publicUrl(value: string | undefined): URL | undefined {
  const url = value && URL.parse(value)
  return url && !url.username && !url.password && !url.search && !url.hash ? url : undefined
}

function pypiName(name: string): string {
  return name.toLowerCase().replace(/[._-]+/g, '-')
}

/** PyPI download counts for the preceding UTC calendar month from ClickHouse's public ClickPy dataset. */
export const pypiMostDownloaded: FeedRoute = {
  sourceName: 'PyPI', flow: 'F4', url: CLICKPY + '?' + new URLSearchParams({ user: 'demo', query: PYPI_RANK }).toString(),
  parse(body) {
    const { data, exception } = record(JSON.parse(body))
    const error = 'Invalid PyPI monthly download ranking'
    if (exception || !Array.isArray(data) || data.length < 1 || data.length > 20) throw new Error(error)
    let previousDownloads = Infinity
    const month = record(data[0]).month_start
    if (typeof month !== 'string' || !/^\d{4}-(?:0[1-9]|1[0-2])-01$/.test(month)) throw new Error(error)
    const ids = new Set<string>()
    return data.map((value, index) => {
      const { project, download_count: raw, month_start: start } = record(value)
      const downloads = typeof raw === 'string' && /^[1-9]\d{0,15}$/.test(raw) ? Number(raw) : NaN
      if (typeof project !== 'string' || !PYPI_NAME.test(project) || start !== month
        || !Number.isSafeInteger(downloads) || downloads > previousDownloads) throw new Error(error)
      const id = pypiName(project)
      if (ids.has(id)) throw new Error(error)
      ids.add(id)
      previousDownloads = downloads
      return {
        id, title: id, url: `${PYPI}/project/${id}/`,
        summary: `#${index + 1} · ${downloads} downloads · ${month.slice(0, 7)} · ClickPy`,
      }
    })
  },
}

function pypiQuery(query: string): { name: string; version?: string } | undefined {
  const [name, version, extra] = query.split('==')
  if (!name || !PYPI_NAME.test(name) || extra !== undefined || (version !== undefined && !PYPI_VERSION.test(version))) return undefined
  return { name: pypiName(name), ...(version && { version }) }
}

function pypiEndpoint(name: string, version?: string): URL {
  return new URL(`/pypi/${name}${version ? '/' + encodeURIComponent(version) : ''}/json`, PYPI)
}

function pypiPage(item: Pick<ParsedFeedItem, 'id' | 'url'>): ReturnType<typeof pypiQuery> {
  const url = publicUrl(item.url)
  if (url?.origin !== PYPI || !/^\/project\/[^/]+(?:\/[^/]+)?\/?$/.test(url.pathname)) return undefined
  const [, , name, encodedVersion] = url.pathname.replace(/\/$/, '').split('/')
  const version = encodedVersion?.replace(/%2b/gi, '+').replace(/%21/gi, '!')
  if (name === undefined) return undefined
  const selection = pypiQuery(version === undefined ? name : `${name}==${version}`)
  if (!selection || (item.id !== url.href && item.id !== `${selection.name}${version ? '==' + version : ''}`)) return undefined
  return selection
}

function pypiInfo(body: string, name: string, version?: string): Record<string, unknown> | undefined {
  // Warehouse writes the complete info object before the release inventory.
  const info = /^\{"info":(\{[\s\S]*?\}),"last_serial":\d+(?:,|\})/.exec(body)?.[1]
  const row = info === undefined ? record(record(JSON.parse(body)).info) : record(JSON.parse(info))
  return typeof row.name === 'string' && pypiName(row.name) === name
    && typeof row.version === 'string' && PYPI_VERSION.test(row.version)
    && (version === undefined || row.version === version) ? row : undefined
}

/** Query PyPI by exact project or project==version through the public JSON API. */
export const pypiLookup: NativeFeedSearchRoute = {
  sourceName: 'PyPI', flow: 'F5', accept: 'application/json',
  read: {
    maxRequests: 1,
    async get(url, fetcher) {
      const response = await fetcher(url, { headers: { accept: 'application/json', range: PYPI_INFO_RANGE } })
      if (!response.ok) throw new Error(`PyPI returned HTTP ${response.status}`)
      return response.text()
    },
  },
  resolve(query) {
    const selection = pypiQuery(query)
    if (!selection) throw new Error('Use an exact PyPI project name or project==version')
    return pypiEndpoint(selection.name, selection.version)
  },
  parse(body, query) {
    const selection = query && pypiQuery(query)
    const row = selection && pypiInfo(body, selection.name, selection.version)
    if (!selection || !row) throw new Error('Invalid PyPI project response')
    const { name, version } = selection
    const id = version ? `${name}==${version}` : name
    const summary = text(row.summary)
    return [{ id, title: id, url: `${PYPI}/project/${name}/${version ? encodeURIComponent(version) + '/' : ''}`, ...(summary && { summary }) }]
  },
}

/** Read the project description uploaded with the retained PyPI project or release. */
export const pypiDetail: NativeFeedDetailRoute = {
  sourceName: 'PyPI', accept: 'application/json', range: PYPI_INFO_RANGE,
  resolve(item) {
    const selection = pypiPage(item)
    return selection && pypiEndpoint(selection.name, selection.version)
  },
  parse(body, item) {
    const selection = pypiPage(item)
    const row = selection && pypiInfo(body, selection.name, selection.version)
    const description = text(row?.description)
    if (!description) return undefined
    const format = text(row?.description_content_type)?.split(';', 1)[0] === 'text/html' ? 'html' : 'text'
    return { text: description, format }
  },
}

function brewEndpoint(name: string): URL {
  return new URL(`/api/formula/${name}.json`, BREW)
}

function brewItem(body: string, name: string): Record<string, unknown> | undefined {
  const row = record(JSON.parse(body))
  return row.tap === 'homebrew/core' && row.full_name === name && row.name === name ? row : undefined
}

function brewName(item: Pick<ParsedFeedItem, 'id' | 'url'>): string | undefined {
  const url = publicUrl(item.url)
  const name = url?.origin === BREW ? /^\/formula\/([^/]+)\/?$/.exec(url.pathname)?.[1] : undefined
  return name && item.id === name && BREW_NAME.test(name) ? name : undefined
}

function brewCommit(item: Pick<ParsedFeedItem, 'id' | 'url'>): string | undefined {
  const url = publicUrl(item.url)
  const sha = url?.origin === GITHUB ? /^\/Homebrew\/homebrew-core\/commit\/([0-9a-f]{40})$/i.exec(url.pathname)?.[1] : undefined
  return sha && item.id === `tag:github.com,2008:Grit::Commit/${sha}` ? sha : undefined
}

/** Look up an exact name in Homebrew's homebrew/core formula catalog. */
export const homebrewLookup: NativeFeedSearchRoute = {
  sourceName: 'Homebrew', flow: 'F5', accept: 'application/json',
  resolve(query) {
    if (!BREW_NAME.test(query)) throw new Error('Use an exact Homebrew formula name')
    return brewEndpoint(query)
  },
  parse(body, query) {
    if (!query || !BREW_NAME.test(query)) throw new Error('Use an exact Homebrew formula name')
    const row = brewItem(body, query)
    if (!row) throw new Error('Invalid Homebrew formula response')
    const summary = text(row.desc)
    return [{ id: query, title: query, url: `${BREW}/formula/${query}`, ...(summary && { summary }) }]
  },
}

/** Read current formula metadata or the commit message for a retained homebrew/core update. */
export const homebrewDetail: NativeFeedDetailRoute = {
  sourceName: 'Homebrew', accept: 'application/json', coverage: 'summary',
  resolve(item) {
    const name = brewName(item)
    if (name) return brewEndpoint(name)
    const sha = brewCommit(item)
    return sha ? new URL(`https://api.github.com/repos/Homebrew/homebrew-core/commits/${sha}`) : undefined
  },
  parse(body, item) {
    const name = brewName(item)
    if (!name) {
      const sha = brewCommit(item)
      const row = record(JSON.parse(body))
      const message = text(record(row.commit).message)
      return sha && row.sha === sha && row.html_url === item.url && message ? { text: message, format: 'text' } : undefined
    }
    const row = brewItem(body, name)
    const version = row && text(record(row.versions).stable)
    if (!row || !version) return undefined
    const dependencies = Array.isArray(row.dependencies) ? row.dependencies.filter(value => typeof value === 'string').join(', ') : ''
    const license = typeof row.license === 'string' && row.license.trim() ? row.license : undefined
    return {
      text: [`Formula: ${name} ${version}`, text(row.desc), text(row.homepage), license && `License: ${license}`,
        dependencies && `Dependencies: ${dependencies}`].filter(Boolean).join('\n\n'),
      format: 'text',
    }
  },
}
