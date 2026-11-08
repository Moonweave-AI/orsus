/** Anonymous OSF and OpenML search, scholarly rankings, and exact metadata reads. */
import { parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { FeedSearchHit, ParsedFeedItem } from '../../types.ts'

const OSF = 'https://osf.io'
const OSF_API = 'https://api.osf.io'
const OPENML = 'https://www.openml.org'
const PREPRINT_API = 'https://api.biorxiv.org'
const GUID = '[a-z0-9]{5}'
const OSF_PROJECT = new RegExp(`^/(${GUID})/?$`)
const OSF_PREPRINT = new RegExp(`^/preprints/[a-z0-9-]{1,50}/(${GUID}(?:_v[1-9]\\d{0,5})?)/?$`)
const OSF_SHORT_PREPRINT = new RegExp(`^/(${GUID}(?:_v[1-9]\\d{0,5})?)/?$`)
const OSF_SHORT_ID = 'preprint:'
const OPENML_DATA_API = '/api/v1/json/data/'
const OPENML_DATA_PATH = /^\/d\/([1-9]\d{0,9})\/?$/
const OPENML_ITEM = /^\/(d|s)\/([1-9]\d{0,9})\/?$/
const PREPRINT_DOI = '(?:10\\.(?:1101|64898)/)?(?:\\d{4}(?:\\.\\d{2}){2}\\.)?\\d{5,10}'
const PREPRINT_PATH = new RegExp(`^/content/(?:early/\\d{4}/\\d{2}/\\d{2}/)?(${PREPRINT_DOI})(?:v([1-9]\\d{0,5}))?/?$`)

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function nodeText(node: DefaultTreeAdapterTypes.Node): string {
  if ('value' in node) return node.value
  if (node.nodeName === 'script' || node.nodeName === 'style' || node.nodeName === 'template') return ''
  return 'childNodes' in node ? node.childNodes.map(nodeText).join('') : ''
}

function markupText(value: unknown): string | undefined {
  const raw = text(value)
  return raw && nodeText(parseFragment(raw)).trim() || undefined
}

function providerUrl(value: unknown, origin: string): URL | undefined {
  const url = typeof value === 'string' ? URL.parse(value) : null
  if (url?.origin === origin && !url.username && !url.password && !url.search && !url.hash) return url
}

type OsfCollection = 'nodes' | 'preprints'

function osfIdentity(url: URL, shortType?: OsfCollection): { id: string; type: OsfCollection } | undefined {
  if (shortType === 'preprints') {
    const short = OSF_SHORT_PREPRINT.exec(url.pathname)?.[1]
    if (short) return { id: short, type: 'preprints' }
  }
  const project = OSF_PROJECT.exec(url.pathname)?.[1]
  if (project) return { id: project, type: 'nodes' }
  const preprint = OSF_PREPRINT.exec(url.pathname)?.[1]
  if (preprint) return { id: preprint, type: 'preprints' }
}

function osfEntry(value: unknown, type: OsfCollection): (ParsedFeedItem & { url: string }) | undefined {
  const entry = record(value)
  const fields = record(entry.attributes)
  const links = record(entry.links)
  const url = providerUrl(links.html, OSF)
  const identity = url && osfIdentity(url, type)
  if (!url || !identity || entry.type !== type || identity.type !== type || entry.id !== identity.id
    || links.self !== `${OSF_API}/v2/${type}/${identity.id}/` || fields.public !== true
    || (type === 'preprints' && (fields.is_published !== true || fields.date_withdrawn !== null))) return undefined
  const title = markupText(fields.title)
  const publishedAt = text(type === 'nodes' ? fields.date_modified : fields.date_published)
  const id = type === 'preprints' && OSF_SHORT_PREPRINT.test(url.pathname) ? OSF_SHORT_ID + identity.id : identity.id
  return title ? { id, title, url: url.href, ...(publishedAt && { publishedAt }) } : undefined
}

function osfSearch(type: OsfCollection, flow: 'F4' | 'F5'): NativeFeedSearchRoute {
  return {
    sourceName: 'OSF', flow, accept: 'application/vnd.api+json',
    resolve(query) {
      const url = new URL(`/v2/${type}/`, OSF_API)
      url.search = new URLSearchParams({ 'filter[title]': query, 'page[size]': '20' }).toString()
      return url
    },
    parse(body) {
      const rows = record(JSON.parse(body)).data
      if (!Array.isArray(rows)) throw new Error('Invalid OSF search response')
      return rows.flatMap((row): ParsedFeedItem[] => {
        const item = osfEntry(row, type)
        return item ? [item] : []
      })
    },
  }
}

function osfItem(item: FeedSearchHit['item']): ReturnType<typeof osfIdentity> {
  const url = providerUrl(item.url, OSF)
  if (!url) return undefined
  const short = item.id.startsWith(OSF_SHORT_ID) && OSF_SHORT_PREPRINT.test(url.pathname)
  const id = short ? item.id.slice(OSF_SHORT_ID.length) : item.id
  const identity = osfIdentity(url, short ? 'preprints' : undefined)
  if (identity?.id === id) return identity
}

const osfDetail: NativeFeedDetailRoute = {
  sourceName: 'OSF', accept: 'application/vnd.api+json', coverage: 'summary',
  resolve(item) {
    const identity = osfItem(item)
    return identity && new URL(`/v2/${identity.type}/${identity.id}/`, OSF_API)
  },
  parse(body, item) {
    const identity = osfItem(item)
    const entry = record(record(JSON.parse(body)).data)
    if (!identity) return undefined
    const current = osfEntry(entry, identity.type)
    const fields = record(entry.attributes)
    if (!current) return undefined
    const exact = current.url.replace(/\/$/, '') === item.url?.replace(/\/$/, '')
    const latest = identity.type === 'preprints' && item.id.startsWith(OSF_SHORT_ID) && !identity.id.includes('_v')
      && fields.is_latest_version === true && typeof entry.id === 'string' && entry.id.startsWith(identity.id + '_v')
    if (!exact && !latest) return undefined
    const description = markupText(fields.description)
    if (description) return { text: description, format: 'text' }
    if (identity.type !== 'nodes') return undefined
    const category = text(fields.category)
    const modified = text(fields.date_modified)
    const tags = Array.isArray(fields.tags) ? fields.tags.flatMap((tag: unknown) => text(tag) ?? []) : []
    const metadata = [category && `Category: ${category}`, modified && `Last modified: ${modified}`, tags.length && `Tags: ${tags.join(', ')}`]
    const summary = metadata.filter(Boolean).join('\n')
    return summary ? { text: summary, format: 'text' } : undefined
  },
}

function numericId(value: unknown): string | undefined {
  const candidate = typeof value === 'number' ? String(value) : value
  return typeof candidate === 'string' && /^[1-9]\d{0,9}$/.test(candidate) ? candidate : undefined
}

const OPENML_DATA_SEARCH = `${OPENML}/es/data/data/_search?type=data`
const OPENML_DATA_LIMIT = 20
const openmlDatasetFields = ['data_id', 'name', 'version', 'status', 'visibility']
const openmlPublicDatasets = [{ term: { status: 'active' } }, { term: { visibility: 'public' } }]

function openmlRows(body: string): readonly unknown[] {
  const response = record(JSON.parse(body))
  const rows = record(response.hits).hits
  if (response.timed_out !== false || record(response._shards).failed !== 0 || !Array.isArray(rows) || rows.length > OPENML_DATA_LIMIT) {
    throw new Error('Invalid OpenML dataset response')
  }
  return rows
}

function openmlStatus(value: unknown): value is 'active' | 'in_preparation' | 'deactivated' {
  return value === 'active' || value === 'in_preparation' || value === 'deactivated'
}

function openmlDataset(value: unknown) {
  const entry = record(value)
  const dataset = record(entry._source)
  const id = numericId(dataset.data_id)
  const version = numericId(dataset.version)
  const title = text(dataset.name)
  const status = dataset.status
  if (!id || !version || !title || entry._id !== id || !openmlStatus(status) || dataset.visibility !== 'public') return undefined
  const publishedAt = text(dataset.date)
  return {
    item: { id: `${id}:${version}`, title, url: `${OPENML}/d/${id}`, ...(publishedAt && { publishedAt }) },
    version: Number(version), status, runs: dataset.runs,
  }
}

const openmlSearch: NativeFeedSearchRoute = {
  sourceName: 'OpenML', flow: 'F5', accept: 'application/json',
  resolve: () => new URL(OPENML_DATA_SEARCH),
  postJson(query) {
    return JSON.stringify({
      size: OPENML_DATA_LIMIT,
      _source: openmlDatasetFields,
      query: { bool: { must: { match: { name: query } }, filter: openmlPublicDatasets } },
    })
  },
  parse: body => openmlRows(body).flatMap((row) => {
    const dataset = openmlDataset(row)
    return dataset?.status === 'active' ? [dataset.item] : []
  }),
}

/** The public dataset listing's descending run-count order. */
export const openmlRanking: FeedRoute = {
  sourceName: 'OpenML', flow: 'F4', url: OPENML_DATA_SEARCH,
  postJson: JSON.stringify({
    size: OPENML_DATA_LIMIT,
    _source: [...openmlDatasetFields, 'runs'],
    query: { bool: { must: { match_all: {} }, filter: openmlPublicDatasets } },
    sort: { runs: { order: 'desc' } },
  }),
  parse(body) {
    const items = new Map<string, ParsedFeedItem>()
    let previous = Number.POSITIVE_INFINITY
    for (const row of openmlRows(body)) {
      const dataset = openmlDataset(row)
      const runs = dataset?.runs
      if (dataset?.status !== 'active' || typeof runs !== 'number' || !Number.isSafeInteger(runs) || runs < 0 || runs > previous
        || items.has(dataset.item.id)) throw new Error('Invalid OpenML run-count ranking')
      previous = runs
      items.set(dataset.item.id, { ...dataset.item, summary: `OpenML · #${items.size + 1} · ${runs.toLocaleString('en-US')} runs` })
    }
    if (!items.size) throw new Error('Invalid OpenML run-count ranking')
    return [...items.values()]
  },
}

function selectedOpenmlDataset(input: string): string | undefined {
  const numeric = numericId(input)
  if (numeric) return numeric
  const url = providerUrl(input, OPENML) ?? providerUrl(input, 'https://openml.org')
  return url ? OPENML_DATA_PATH.exec(url.pathname)?.[1] : undefined
}

/** Read the newest public entries in the selected OpenML dataset's version history. */
export const openmlDatasetUpdates: FeedInputAdapter = {
  input: 'repository', flows: ['F5'], format: 'json', fixedOrigin: OPENML, maxRequests: 2,
  resolve(input, flow) {
    if (flow !== 'F5') return undefined
    const id = selectedOpenmlDataset(input)
    return id ? new URL(OPENML_DATA_API + id, OPENML) : undefined
  },
  async readFixed(url, fetcher) {
    const id = url.pathname.slice(OPENML_DATA_API.length)
    const response = await fetcher(url, { headers: { accept: 'application/json' } })
    const selected = record(record(await response.json()).data_set_description)
    const name = text(selected.name)
    if (!name || name.length > 128 || numericId(selected.id) !== id || selected.visibility !== 'public') {
      throw new Error('OpenML did not return the selected public dataset')
    }
    const history = await fetcher(OPENML_DATA_SEARCH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        size: OPENML_DATA_LIMIT,
        _source: [...openmlDatasetFields, 'date'],
        query: { bool: { filter: [{ term: { exact_name: name } }, { term: { visibility: 'public' } }] } },
        sort: { version: { order: 'desc' } },
      }),
    })
    const items: ParsedFeedItem[] = []
    let previous = Number.POSITIVE_INFINITY
    for (const row of openmlRows(await history.text())) {
      const dataset = openmlDataset(row)
      if (!dataset || dataset.item.title !== name || dataset.version >= previous) {
        throw new Error('Invalid OpenML dataset version history')
      }
      previous = dataset.version
      items.push({ ...dataset.item, summary: `OpenML · version ${dataset.version} · ${dataset.status}` })
    }
    if (!items.length) throw new Error('OpenML dataset version history unavailable')
    return items
  },
}

function openmlIdentity(item: FeedSearchHit['item']): { kind: 'data' | 'study'; id: string; version?: string } | undefined {
  const url = providerUrl(item.url, OPENML)
  const match = url && OPENML_ITEM.exec(url.pathname)
  const id = match?.[2]
  if (!id) return undefined
  if (match[1] === 's') return item.id === id ? { kind: 'study', id } : undefined
  const [dataset, version, extra] = item.id.split(':')
  if (dataset === id && extra === undefined && (version === undefined || numericId(version))) {
    return { kind: 'data', id, ...(version && { version }) }
  }
}

const openmlDetail: NativeFeedDetailRoute = {
  sourceName: 'OpenML', accept: 'application/json', coverage: 'summary',
  resolve(item) {
    const identity = openmlIdentity(item)
    return identity && new URL(`/api/v1/json/${identity.kind}/${identity.id}`, OPENML)
  },
  parse(body, item) {
    const identity = openmlIdentity(item)
    if (!identity) return undefined
    const response = record(JSON.parse(body))
    const entry = record(identity.kind === 'data' ? response.data_set_description : response.study)
    if (numericId(entry.id) !== identity.id || entry.visibility !== 'public'
      || !openmlStatus(entry.status) || (identity.version !== undefined && numericId(entry.version) !== identity.version)) return undefined
    const description = text(entry.description)
    return description ? { text: description, format: 'text' } : undefined
  },
}

function preprintIdentity(value: string | undefined, origin: string): { doi: string; version?: string } | undefined {
  const url = value && URL.parse(value)
  if (!url || url.origin !== origin || url.username || url.password || url.hash || (url.search && url.search !== '?rss=1')) return undefined
  const match = PREPRINT_PATH.exec(url.pathname)
  const name = match?.[1]
  const version = match?.[2]
  if (name) return { doi: name.startsWith('10.') ? name : `10.1101/${name}`, ...(version && { version }) }
}

function preprintItem(item: FeedSearchHit['item'], origin: string): ReturnType<typeof preprintIdentity> {
  const identity = preprintIdentity(item.url, origin)
  if (!identity) return undefined
  const versionedDoi = identity.doi + (identity.version ? 'v' + identity.version : '')
  const prior = preprintIdentity(item.id, origin)
  if (item.id === versionedDoi || (prior?.doi === identity.doi && prior.version === identity.version)) return identity
}

function preprintDetail(sourceName: 'bioRxiv' | 'medRxiv'): NativeFeedDetailRoute {
  const server = sourceName.toLowerCase()
  const origin = `https://www.${server}.org`
  return {
    sourceName, accept: 'application/json', coverage: 'summary',
    resolve(item) {
      const identity = preprintItem(item, origin)
      return identity && new URL(`/details/${server}/${identity.doi}`, PREPRINT_API)
    },
    parse(body, item) {
      const identity = preprintItem(item, origin)
      const response = record(JSON.parse(body))
      if (!identity || !Array.isArray(response.messages) || record(response.messages[0]).status !== 'ok'
        || !Array.isArray(response.collection)) return undefined
      const versions = response.collection.map(record).filter(entry =>
        entry.server === sourceName && entry.doi === identity.doi && numericId(entry.version)
        && (identity.version === undefined || numericId(entry.version) === identity.version))
      const version = versions.toSorted((left, right) => Number(right.version) - Number(left.version))[0]
      const abstract = markupText(version?.abstract)
      return abstract ? { text: abstract, format: 'text' } : undefined
    },
  }
}

/** Native dataset-name searches and public project or preprint title searches. */
export const academicNativeSearch: readonly NativeFeedSearchRoute[] = [openmlSearch, osfSearch('preprints', 'F4'), osfSearch('nodes', 'F5')]

/** Exact metadata for retained records, including the retained preprint version when specified. */
export const academicNativeDetail: readonly NativeFeedDetailRoute[] = [openmlDetail, osfDetail, preprintDetail('bioRxiv'), preprintDetail('medRxiv')]

const OSF_CROSSREF = 'https://api.crossref.org/prefixes/10.31219/works'
const OSF_PREPRINT_DOI = new RegExp(`^10\\.31219/osf\\.io/(${GUID})$`, 'i')

function osfCitations(body: string): readonly ParsedFeedItem[] {
  const response = record(JSON.parse(body))
  const items = record(response.message).items
  const invalid = 'Invalid Crossref OSF Preprints citation ranking'
  if (response.status !== 'ok' || !Array.isArray(items) || !items.length || items.length > 20) throw new Error(invalid)
  let previous = Number.POSITIVE_INFINITY
  const seen = new Set<string>()
  return items.map((row, index) => {
    const work = record(row)
    const doi = typeof work.DOI === 'string' ? OSF_PREPRINT_DOI.exec(work.DOI)?.[1]?.toLowerCase() : undefined
    const link = providerUrl(record(record(work.resource).primary).URL, OSF)
    const id = link && OSF_SHORT_PREPRINT.exec(link.pathname)?.[1]
    const title = Array.isArray(work.title) && markupText(work.title[0])
    const count = work['is-referenced-by-count']
    if (!doi || !link || !id || id.split('_v')[0] !== doi || !title || seen.has(doi) || work.type !== 'posted-content'
      || work['group-title'] !== 'Open Science Framework'
      || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0 || count > previous) throw new Error(invalid)
    previous = count
    seen.add(doi)
    const abstract = markupText(work.abstract)
    const metric = `#${index + 1} · Crossref · ${count.toLocaleString('en-US')} indexed citations · OSF Preprints DOI deposits`
    return { id: OSF_SHORT_ID + id, title: title.slice(0, 512), url: link.href,
      summary: abstract ? `${metric}\n\n${abstract}`.slice(0, 1024) : metric }
  })
}

/** The Crossref-indexed cumulative citation ranking of central OSF Preprints DOI deposits. */
export const osfPreprintCitations: FeedRoute = {
  sourceName: 'OSF', flow: 'F4', url: OSF_CROSSREF + '?' + new URLSearchParams({
    filter: 'group-title:Open Science Framework,type:posted-content', sort: 'is-referenced-by-count', order: 'desc', rows: '20',
    select: 'DOI,title,is-referenced-by-count,resource,group-title,type,abstract',
  }).toString(), parse: osfCitations,
}
