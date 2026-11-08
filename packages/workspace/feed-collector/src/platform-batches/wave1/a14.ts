/** Public package, repository, and research feeds for wave 1 group a14. */
import { XMLParser } from 'fast-xml-parser'
import { SyntaxValidator } from 'fast-xml-validator'
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../../public-api.ts'
import type { FeedRoute } from '../../routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

const npmName = /^(?!.*\.\.)(?:@[a-z0-9_~-][a-z0-9._~-]{0,50}\/)?[a-z0-9_~-][a-z0-9._~-]{0,80}$/
const npmRegistry = 'https://registry.npmjs.org'
const mavenToken = /^(?!.*\.\.)[A-Za-z0-9_][A-Za-z0-9_.+-]{0,199}$/
const mavenGroup = /^[A-Za-z0-9_][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_][A-Za-z0-9_-]*)*$/
const mavenRepository = 'https://repo.maven.apache.org'
const mavenMetadataParser = new XMLParser({
  parseTagValue: false, processEntities: false,
  isArray: (_name, path) => path === 'metadata.versioning.versions.version',
})
const repository = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/
const nugetPackage = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const nugetVersion = /^(\d{1,10}(?:\.\d{1,10}){1,3})(-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?$/
const nugetSearchEndpoint = 'https://azuresearch-usnc.nuget.org/query'

function npmPackageUrl(name: string): string {
  return `https://www.npmjs.com/package/${name.split('/').map(encodeURIComponent).join('/')}`
}

/** npm packages ranked by jsDelivr CDN requests over the provider's monthly window. */
export const npmCdnPopularity: FeedRoute = {
  sourceName: 'npm', flow: 'F4', url: 'https://data.jsdelivr.com/v1/stats/packages?by=hits&type=npm&period=month&limit=20',
  parse(body) {
    const rows: unknown = JSON.parse(body)
    const error = 'Invalid jsDelivr npm package ranking'
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > 20) throw new Error(error)
    let previousHits = Infinity
    const names = new Set<string>()
    return rows.map((value, index) => {
      const { type, name, hits } = record(value)
      if (type !== 'npm' || typeof name !== 'string' || !npmName.test(name) || names.has(name)
        || typeof hits !== 'number' || !Number.isSafeInteger(hits) || hits < 1 || hits > previousHits) throw new Error(error)
      names.add(name)
      previousHits = hits
      return { id: name, title: name, url: npmPackageUrl(name), summary: `#${index + 1} · ${hits} monthly jsDelivr CDN requests` }
    })
  },
}

/** Package keyword search through the official npm registry. */
export const npmNativeSearch: NativeFeedSearchRoute = {
  sourceName: 'npm', flow: 'F5', accept: 'application/json',
  resolve(query) {
    const url = new URL('/-/v1/search', npmRegistry)
    url.search = new URLSearchParams({ text: query, size: '20' }).toString()
    return url
  },
  parse(body) {
    const { objects } = record(JSON.parse(body))
    if (!Array.isArray(objects) || objects.length > 20) throw new Error('Invalid npm registry search')
    return objects.flatMap((value): ParsedFeedItem[] => {
      const { name, description } = record(record(value).package)
      if (typeof name !== 'string' || !npmName.test(name)) return []
      const summary = text(description)
      return [{ id: name, title: name, url: npmPackageUrl(name), ...(summary && { summary }) }]
    })
  },
}

/** Description of the latest npm release for the retained package. */
export const npmNativeDetail: NativeFeedDetailRoute = {
  sourceName: 'npm', accept: 'application/json', coverage: 'summary',
  resolve(item) {
    if (!npmName.test(item.id) || item.url !== npmPackageUrl(item.id)) return undefined
    return new URL(`/${encodeURIComponent(item.id)}/latest`, npmRegistry)
  },
  parse(body, item) {
    const { name, version, description } = record(JSON.parse(body))
    const summary = text(description)
    return name === item.id && text(version) && summary ? { text: summary, format: 'text' } : undefined
  },
}

function mavenUrl(namespace: string, name: string, version: string): string {
  return `https://central.sonatype.com/artifact/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/${encodeURIComponent(version)}`
}

function isoTime(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? new Date(value).toISOString() : undefined
}

function parseNpmChanges(body: string): readonly ParsedFeedItem[] {
  const results = record(JSON.parse(body)).results
  if (!Array.isArray(results)) throw new Error('Invalid npm changes feed')
  return results.flatMap((value): ParsedFeedItem[] => {
    const change = record(value)
    const rev = text(change.changes && Array.isArray(change.changes) ? record(change.changes[0]).rev : undefined)
    if (typeof change.id !== 'string' || !npmName.test(change.id) || !rev || !/^[0-9]+-[a-f0-9]+$/.test(rev)) return []
    return [{ id: `${change.id}#${rev}`, title: change.id, url: npmPackageUrl(change.id) }]
  })
}

function parseNpmLatest(body: string): readonly ParsedFeedItem[] {
  const value: unknown = JSON.parse(body)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid npm package document')
  const manifest = record(value)
  if (typeof manifest.name !== 'string' || !npmName.test(manifest.name) || typeof manifest.version !== 'string' || !manifest.version.trim()) return []
  const summary = text(manifest.description)
  return [{ id: `${manifest.name}@${manifest.version.trim()}`, title: manifest.name, url: npmPackageUrl(manifest.name), ...(summary && { summary }) }]
}

function parseNpms(body: string): readonly ParsedFeedItem[] {
  const results = record(JSON.parse(body)).results
  if (!Array.isArray(results)) throw new Error('Invalid npms search')
  return results.flatMap((value): ParsedFeedItem[] => {
    const pkg = record(record(value).package)
    if (typeof pkg.name !== 'string' || !npmName.test(pkg.name)) return []
    const version = text(pkg.version)
    const summary = text(pkg.description)
    const publishedAt = text(pkg.date)
    const link = text(record(pkg.links).npm)
    const url = link && link.startsWith('https://www.npmjs.com/package/') ? link : npmPackageUrl(pkg.name)
    return [{ id: version ? `${pkg.name}@${version}` : pkg.name, title: pkg.name, url, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
  })
}

function* htmlElements(node: DefaultTreeAdapterTypes.Node): Iterable<DefaultTreeAdapterTypes.Element> {
  if (defaultTreeAdapter.isElementNode(node)) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* htmlElements(child)
}

function htmlText(node: DefaultTreeAdapterTypes.Node): string {
  if (defaultTreeAdapter.isTextNode(node)) return node.value
  return 'childNodes' in node ? node.childNodes.map(htmlText).join('') : ''
}

function attr(node: DefaultTreeAdapterTypes.Element, name: string): string | undefined {
  return node.attrs.find(attribute => attribute.name === name)?.value
}

function parseMavenPopularity(body: string): readonly ParsedFeedItem[] {
  const heading = [...htmlElements(parse(body))].find(node =>
    node.tagName === 'h2' && attr(node, 'data-test') === 'package-column-header'
    && htmlText(node).trim() === 'Most Popular Packages in Last 90 Days')
  const siblings = heading?.parentNode?.childNodes
  const list = heading && siblings?.slice(siblings.indexOf(heading) + 1).find(node => defaultTreeAdapter.isElementNode(node))
  if (list?.tagName !== 'ul') throw new Error('Missing Maven Central popular package list')

  const items = new Map<string, ParsedFeedItem>()
  for (const card of htmlElements(list)) {
    if (attr(card, 'data-test') !== 'index-component-card') continue
    const fields = [...htmlElements(card)]
    const link = fields.find(node => node.tagName === 'a' && attr(node, 'data-test') === 'component-card-name-link')
    const coordinates = link && /^\/artifact\/([^/?#]+)\/([^/?#]+)$/.exec(attr(link, 'href') ?? '')
    const versionNode = fields.find(node => attr(node, 'data-test') === 'latest-version-metadata')
    const version = versionNode && htmlText(versionNode).trim()
    const namespace = coordinates?.[1]
    const name = coordinates?.[2]
    if (!namespace || !name || !version || !mavenToken.test(namespace) || !mavenToken.test(name) || !mavenToken.test(version)) {
      throw new Error('Invalid Maven Central popular package coordinates')
    }
    const id = `${namespace}:${name}:${version}`
    items.set(id, { id, title: `${namespace}:${name}`, url: mavenUrl(namespace, name, version) })
    if (items.size === 20) break
  }
  if (!items.size) throw new Error('Missing Maven Central popular package rows')
  return [...items.values()]
}

function parseMavenVersions(body: string): readonly ParsedFeedItem[] {
  const docs = record(record(JSON.parse(body)).response).docs
  if (!Array.isArray(docs)) throw new Error('Invalid Maven Central versions')
  return docs.flatMap((value): ParsedFeedItem[] => {
    const artifact = record(value)
    const version = text(artifact.v)
    if (typeof artifact.g !== 'string' || !mavenToken.test(artifact.g) || typeof artifact.a !== 'string' || !mavenToken.test(artifact.a) || !version || !mavenToken.test(version)) return []
    const publishedAt = isoTime(artifact.timestamp)
    return [{ id: `${artifact.g}:${artifact.a}:${version}`, title: `${artifact.g}:${artifact.a}:${version}`, url: mavenUrl(artifact.g, artifact.a, version), ...(publishedAt && { publishedAt }) }]
  })
}

function parseMavenReleaseDates(body: string, repositoryPath: string): ReadonlyMap<string, string> {
  const document = [...htmlElements(parse(body))]
  const heading = document.find(node => node.tagName === 'h1')
  const list = document.find(node => node.tagName === 'pre' && attr(node, 'id') === 'contents')
  if (!heading || htmlText(heading).trim() !== repositoryPath || !list) throw new Error('Invalid Maven Central release directory')
  const dates = new Map<string, string>()
  for (const [index, node] of list.childNodes.entries()) {
    if (!defaultTreeAdapter.isElementNode(node) || node.tagName !== 'a') continue
    const version = /^([^/]+)\/$/.exec(attr(node, 'href') ?? '')?.[1]
    if (!version || !mavenToken.test(version)) continue
    const row = list.childNodes[index + 1]
    const stamp = row && defaultTreeAdapter.isTextNode(row)
      ? /^ +([0-9]{4}-[0-9]{2}-[0-9]{2}) ([0-9]{2}:[0-9]{2}) +-(?: +)?\r?\n/.exec(row.value)
      : undefined
    if (!stamp) continue
    const date = `${stamp[1]}T${stamp[2]}:00.000Z`
    const instant = Date.parse(date)
    if (Number.isFinite(instant) && new Date(instant).toISOString() === date) dates.set(version, date)
  }
  return dates
}

/** Latest published versions for one selected Maven Central artifact. */
export const mavenReleaseInput: FeedInputAdapter = {
  input: 'repository', flows: ['F5'], format: 'xml', fixedOrigin: mavenRepository, maxRequests: 2,
  resolve(input, flow) {
    if (flow !== 'F5') return undefined
    const [group, artifact, ...extra] = input.split(':')
    if (!group || group.length > 200 || !mavenGroup.test(group) || !artifact || !mavenToken.test(artifact) || extra.length) return undefined
    const path = [...group.split('.'), artifact].map(encodeURIComponent).join('/')
    return new URL(`/maven2/${path}/maven-metadata.xml`, mavenRepository)
  },
  async readFixed(url, fetcher) {
    const repositoryPath = decodeURIComponent(url.pathname.slice('/maven2/'.length, -'/maven-metadata.xml'.length))
    const segments = repositoryPath.split('/')
    const artifact = segments.pop()
    const group = segments.join('.')
    const metadataResponse = await fetcher(url, { headers: { accept: 'application/xml, text/xml' } })
    if (!metadataResponse.ok) throw new Error('Maven Central artifact metadata unavailable')
    const metadata = record(record(mavenMetadataParser.parse(await metadataResponse.text())).metadata)
    const versions = record(record(metadata.versioning).versions).version
    if (!artifact || metadata.groupId !== group || metadata.artifactId !== artifact || !Array.isArray(versions)) {
      throw new Error('Maven Central artifact metadata mismatch')
    }
    const response = await fetcher(new URL('./', url), { headers: { accept: 'text/html' } })
    if (!response.ok) throw new Error('Maven Central release directory unavailable')
    const dates = parseMavenReleaseDates(await response.text(), repositoryPath)
    const items: ParsedFeedItem[] = []
    for (const version of new Set(versions)) {
      if (typeof version !== 'string' || version.endsWith('-SNAPSHOT')) continue
      const publishedAt = dates.get(version)
      if (!publishedAt) continue
      const id = `${group}:${artifact}:${version}`
      items.push({ id, title: id, url: mavenUrl(group, artifact, version), publishedAt })
    }
    if (!items.length) throw new Error('Missing Maven Central dated releases')
    return items.sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '')).slice(0, 20)
  },
}

function parseNuGetSearch(body: string): readonly ParsedFeedItem[] {
  const data = record(JSON.parse(body)).data
  if (!Array.isArray(data)) throw new Error('Invalid NuGet search')
  return data.flatMap((value): ParsedFeedItem[] => {
    const pkg = record(value)
    const version = text(pkg.version)
    if (typeof pkg.id !== 'string' || !nugetPackage.test(pkg.id) || !version || !mavenToken.test(version)) return []
    const title = text(pkg.title) ?? pkg.id
    const summary = text(pkg.description)
    return [{ id: `${pkg.id}@${version}`, title, url: `https://www.nuget.org/packages/${encodeURIComponent(pkg.id)}/${encodeURIComponent(version)}`, ...(summary && { summary }) }]
  })
}

function normalizedNuGetVersion(value: string): string | undefined {
  const version = nugetVersion.exec(value)
  if (!version?.[1] || value.length > 100) return undefined
  const parts = version[1].split('.').map(part => String(Number(part)))
  if (parts.length === 2) parts.push('0')
  if (parts.length === 4 && parts[3] === '0') parts.pop()
  return parts.join('.') + (version[2]?.toLowerCase() ?? '')
}

function retainedNuGetPackage(value: string): { name: string; version: string } | undefined {
  const url = URL.parse(value)
  if (url && (url.origin !== 'https://www.nuget.org' || url.username || url.password || url.search || url.hash)) return undefined
  const parts = url ? /^\/packages\/([^/]+)\/([^/]+)\/?$/.exec(url.pathname)
    ?? /^\/api\/v2\/Packages\(Id='([^']+)',Version='([^']+)'\)$/.exec(url.pathname)
    : /^([^@]+)@([^@]+)$/.exec(value)
  if (!parts?.[1] || !parts[2] || !nugetPackage.test(parts[1])) return undefined
  const version = normalizedNuGetVersion(parts[2])
  return version ? { name: parts[1].toLowerCase(), version } : undefined
}

/** Native NuGet package search using the same result normalization as the public collection. */
export const nugetNativeSearch: NativeFeedSearchRoute = {
  sourceName: 'NuGet', flow: 'F4', accept: 'application/json',
  resolve(query) {
    const url = new URL(nugetSearchEndpoint)
    url.search = new URLSearchParams({ q: query, take: '20', prerelease: 'false', semVerLevel: '2.0.0' }).toString()
    return url
  },
  parse: parseNuGetSearch,
}

/** Summary from the manifest of the exact retained NuGet package version. */
export const nugetNativeDetail: NativeFeedDetailRoute = {
  sourceName: 'NuGet', coverage: 'summary', accept: 'application/xml, text/xml',
  resolve(item) {
    const pkg = retainedNuGetPackage(item.id)
    return pkg ? new URL(`https://api.nuget.org/v3-flatcontainer/${pkg.name}/${pkg.version}/${pkg.name}.nuspec`) : undefined
  },
  parse(body, item) {
    const expected = retainedNuGetPackage(item.id)
    if (!expected || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(body)) return undefined
    SyntaxValidator.validate(body)
    const metadata = record(record(record(mavenMetadataParser.parse(body)).package).metadata)
    const version = text(metadata.version)
    if (text(metadata.id)?.toLowerCase() !== expected.name || !version
      || normalizedNuGetVersion(version) !== expected.version) return undefined
    const description = text(metadata.description)
    return description ? { text: description, format: 'text' } : undefined
  },
}

function parseFigshare(body: string): readonly ParsedFeedItem[] {
  const value: unknown = JSON.parse(body)
  if (!Array.isArray(value)) throw new Error('Invalid Figshare articles')
  return value.flatMap((entry): ParsedFeedItem[] => {
    const article = record(entry)
    const title = text(article.title)
    if (typeof article.id !== 'number' || !Number.isSafeInteger(article.id) || article.id < 1 || !title) return []
    const publishedAt = text(article.published_date)
    return [{ id: String(article.id), title, url: `https://figshare.com/articles/article/${article.id}`, ...(publishedAt && { publishedAt }) }]
  })
}

function osfHtml(entry: Record<string, unknown>, type: string, id: string): string | undefined {
  const html = text(record(entry.links).html)
  if (html && html.startsWith('https://osf.io/')) return html
  const base = id.split('_')[0]
  if (!/^[a-z0-9]{5}$/.test(base ?? '')) return undefined
  return type === 'preprints' ? `https://osf.io/preprints/osf/${base}` : `https://osf.io/${base}/`
}

function parseOsf(body: string): readonly ParsedFeedItem[] {
  const data = record(JSON.parse(body)).data
  if (!Array.isArray(data)) throw new Error('Invalid OSF collection')
  return data.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const attributes = record(entry.attributes)
    const title = text(attributes.title)
    if ((entry.type !== 'nodes' && entry.type !== 'preprints') || typeof entry.id !== 'string' || !title) return []
    const url = osfHtml(entry, entry.type, entry.id)
    if (!url) return []
    const publishedAt = text(attributes.date_published) ?? text(attributes.date_modified)
    const summary = text(attributes.description)
    return [{ id: entry.id, title, url, ...(publishedAt && { publishedAt }), ...(summary && { summary }) }]
  })
}

function crossrefDate(value: unknown): string | undefined {
  const parts = record(value)['date-parts']
  if (!Array.isArray(parts) || !Array.isArray(parts[0])) return undefined
  const date: readonly unknown[] = parts[0]
  const [year, month, day] = date
  if (typeof year !== 'number' || !Number.isInteger(year)) return undefined
  const mm = typeof month === 'number' && Number.isInteger(month) ? String(month).padStart(2, '0') : '01'
  const dd = typeof day === 'number' && Number.isInteger(day) ? String(day).padStart(2, '0') : '01'
  return `${year}-${mm}-${dd}`
}

function parseAcmWorks(body: string): readonly ParsedFeedItem[] {
  const items = record(record(JSON.parse(body)).message).items
  if (!Array.isArray(items)) throw new Error('Invalid ACM Crossref works')
  return items.flatMap((value): ParsedFeedItem[] => {
    const work = record(value)
    const title = Array.isArray(work.title) ? text(work.title[0]) : undefined
    if (typeof work.DOI !== 'string' || !/^10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+$/.test(work.DOI) || !title) return []
    const publishedAt = crossrefDate(work.published)
    return [{ id: work.DOI, title, url: `https://doi.org/${encodeURIComponent(work.DOI)}`, ...(publishedAt && { publishedAt }) }]
  })
}

function datasetId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  return typeof value === 'string' && /^[1-9][0-9]{0,9}$/.test(value) ? value : undefined
}

function parseOpenMlDatasets(body: string): readonly ParsedFeedItem[] {
  const dataset = record(record(JSON.parse(body)).data).dataset
  if (!Array.isArray(dataset)) throw new Error('Invalid OpenML datasets')
  return dataset.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const id = datasetId(entry.did)
    const title = text(entry.name)
    if (!id || !title) return []
    const version = datasetId(entry.version)
    return [{ id: version ? `${id}:${version}` : id, title, url: `https://www.openml.org/d/${id}` }]
  })
}

function parseOpenMlStudies(body: string): readonly ParsedFeedItem[] {
  const study = record(record(JSON.parse(body)).study_list).study
  if (!Array.isArray(study)) throw new Error('Invalid OpenML studies')
  const items = study.flatMap((value): ParsedFeedItem[] => {
    const entry = record(value)
    const title = text(entry.name)
    if (typeof entry.id !== 'string' || !/^[1-9][0-9]{0,9}$/.test(entry.id) || !title) return []
    const publishedAt = text(entry.creation_date)
    return [{ id: entry.id, title, url: `https://www.openml.org/s/${entry.id}`, ...(publishedAt && { publishedAt }) }]
  })
  return items.toSorted((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
}

function parseGitee(body: string): readonly ParsedFeedItem[] {
  const value: unknown = JSON.parse(body)
  if (!Array.isArray(value)) throw new Error('Invalid Gitee feed')
  if (value.length === 0) return []
  const first = record(value[0])
  if (typeof first.sha === 'string') return value.flatMap(parseGiteeCommit)
  if (typeof first.type === 'string' && first.actor && typeof first.actor === 'object') return value.flatMap(parseGiteeEvent)
  throw new Error('Invalid Gitee feed')
}

function parseGiteeCommit(value: unknown): ParsedFeedItem[] {
  const entry = record(value)
  const commit = record(entry.commit)
  const message = text(commit.message)
  const sha = text(entry.sha)
  const html = text(entry.html_url)
  if (!sha || !/^[a-f0-9]{7,64}$/.test(sha) || !message || !html || !html.startsWith('https://gitee.com/')) return []
  const publishedAt = text(record(commit.author).date)
  return [{ id: sha, title: message.split('\n')[0] ?? message, url: html, ...(publishedAt && { publishedAt }) }]
}

function parseGiteeEvent(value: unknown): ParsedFeedItem[] {
  const entry = record(value)
  const repo = record(entry.repo)
  const fullName = text(repo.full_name)
  const eventType = text(entry.type)
  const id = text(entry.id)
  if (!id || !/^[0-9]{1,30}$/.test(id) || !eventType || !fullName || !repository.test(fullName)) return []
  const title = text(repo.human_name) ?? fullName
  const publishedAt = text(entry.created_at)
  return [{ id, title: `${eventType} ${title}`, url: `https://gitee.com/${fullName}`, ...(publishedAt && { publishedAt }) }]
}

/** Fixed public endpoints for this group. */
export const publicRoutes: readonly FeedRoute[] = [
  { sourceName: 'PyPI', flow: 'F4', url: 'https://pypi.org/rss/packages.xml' },
  { sourceName: 'Homebrew', flow: 'F5', url: 'https://github.com/Homebrew/homebrew-core/commits/main.atom' },
  { sourceName: 'Maven Central', flow: 'F4', url: 'https://central.sonatype.com/', parse: parseMavenPopularity },
  { sourceName: 'NuGet', flow: 'F4', url: nugetSearchEndpoint + '?q=&take=20&prerelease=false', parse: parseNuGetSearch },
  { sourceName: 'NuGet', flow: 'F5', url: 'https://www.nuget.org/api/v2/Search()?searchTerm=%27%27&$orderby=Published%20desc&$top=20' },
  { sourceName: 'npm', flow: 'F4', url: 'https://api.npms.io/v2/search?q=not:deprecated+not:unstable&size=20', parse: parseNpms },
  { sourceName: 'npm', flow: 'F5', url: 'https://replicate.npmjs.com/_changes?descending=true&limit=20', parse: parseNpmChanges },
  { sourceName: 'Figshare', flow: 'F4', url: 'https://api.figshare.com/v2/articles?page=1&page_size=20&order=views&order_direction=desc', parse: parseFigshare },
  { sourceName: 'OSF', flow: 'F4', url: 'https://api.osf.io/v2/preprints/?page%5Bsize%5D=20', parse: parseOsf },
  { sourceName: 'OSF', flow: 'F5', url: 'https://api.osf.io/v2/nodes/?page%5Bsize%5D=20&sort=-date_modified', parse: parseOsf },
  { sourceName: 'ACM Digital Library', flow: 'F4', url: 'https://api.crossref.org/works?filter=member:320&sort=is-referenced-by-count&order=desc&rows=10&select=DOI,title,published,is-referenced-by-count', parse: parseAcmWorks },
  { sourceName: 'ACM Digital Library', flow: 'F5', url: 'https://api.crossref.org/works?filter=member:320&sort=published&order=desc&rows=10&select=DOI,title,published', parse: parseAcmWorks },
  { sourceName: 'OpenML', flow: 'F4', url: 'https://www.openml.org/api/v1/json/data/list/tag/OpenML-CC18/limit/20/status/active', parse: parseOpenMlDatasets },
  { sourceName: 'OpenML', flow: 'F5', url: 'https://www.openml.org/api/v1/json/study/list', parse: parseOpenMlStudies },
]

/** Resource-selected endpoints for this group. */
export const inputSources: ReadonlyMap<string, FeedInputAdapter> = new Map([
  ['PyPI', {
    input: 'repository', flows: ['F2'], format: 'xml', fixedOrigin: 'https://pypi.org',
    resolve(input, flow) {
      if (flow !== 'F2' || !/^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]{0,213}$/.test(input)) return undefined
      return new URL(`https://pypi.org/rss/project/${encodeURIComponent(input.toLowerCase())}/releases.xml`)
    },
  }],
  ['Homebrew', {
    input: 'repository', flows: ['F2'], format: 'xml', fixedOrigin: 'https://github.com',
    resolve(input, flow) {
      if (flow !== 'F2' || !/^(?!.*\.\.)[a-z0-9][a-z0-9+_.@-]{0,60}$/.test(input)) return undefined
      return new URL(`https://github.com/Homebrew/homebrew-core/commits/main/Formula/${input.charAt(0)}/${encodeURIComponent(input)}.rb.atom`)
    },
  }],
  ['npm', {
    input: 'repository', flows: ['F2'], format: 'json', fixedOrigin: 'https://registry.npmjs.org',
    parse: parseNpmLatest,
    resolve(input, flow) {
      if (flow !== 'F2' || !npmName.test(input)) return undefined
      return new URL(`https://registry.npmjs.org/${input.split('/').map(encodeURIComponent).join('/')}/latest`)
    },
  }],
  ['Maven Central', {
    input: 'repository', flows: ['F2'], format: 'json', fixedOrigin: 'https://search.maven.org',
    parse: parseMavenVersions,
    resolve(input, flow) {
      const parts = input.split(':')
      if (flow !== 'F2' || parts.length !== 2 || !parts[0] || !parts[1] || !mavenToken.test(parts[0]) || !mavenToken.test(parts[1])) return undefined
      const url = new URL('/solrsearch/select', 'https://search.maven.org')
      url.search = new URLSearchParams({ q: `g:${parts[0]} AND a:${parts[1]}`, core: 'gav', rows: '20', wt: 'json' }).toString()
      return url
    },
  }],
  ['NuGet', {
    input: 'repository', flows: ['F2'], format: 'xml', fixedOrigin: 'https://www.nuget.org',
    resolve(input, flow) {
      if (flow !== 'F2' || !/^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(input)) return undefined
      return new URL(`https://www.nuget.org/packages/${encodeURIComponent(input)}/atom.xml`)
    },
  }],
  ['Gitee国际与中国', {
    input: 'repository', flows: ['F2', 'F5'], format: 'json', fixedOrigin: 'https://gitee.com',
    parse: parseGitee,
    resolve(input, flow) {
      if ((flow !== 'F2' && flow !== 'F5') || !repository.test(input)) return undefined
      const [owner, repo] = input.split('/')
      const root = `https://gitee.com/api/v5/repos/${encodeURIComponent(owner ?? '')}/${encodeURIComponent(repo ?? '')}`
      return new URL(flow === 'F2' ? `${root}/commits?page=1&per_page=20` : `${root}/events?limit=20&page=1`)
    },
  }],
  ['Figshare', {
    input: 'repository', flows: ['F2'], format: 'json', fixedOrigin: 'https://api.figshare.com',
    parse: parseFigshare,
    resolve(input, flow) {
      if (flow !== 'F2' || !/^[1-9][0-9]{0,9}$/.test(input)) return undefined
      return new URL(`https://api.figshare.com/v2/collections/${input}/articles?page=1&page_size=20`)
    },
  }],
  ['OSF', {
    input: 'account', flows: ['F2'], format: 'json', fixedOrigin: 'https://api.osf.io',
    parse: parseOsf,
    resolve(input, flow) {
      if (flow !== 'F2' || !/^[a-z0-9]{5}$/.test(input)) return undefined
      return new URL(`https://api.osf.io/v2/users/${input}/nodes/?page%5Bsize%5D=20&sort=-date_modified`)
    },
  }],
  ['OpenML', {
    input: 'account', flows: ['F2'], format: 'json', fixedOrigin: 'https://www.openml.org',
    parse: parseOpenMlDatasets,
    resolve(input, flow) {
      if (flow !== 'F2' || !/^[1-9][0-9]{0,9}$/.test(input)) return undefined
      return new URL(`https://www.openml.org/api/v1/json/data/list/uploader/${input}/limit/20/status/active`)
    },
  }],
  ['ACM Digital Library', {
    input: 'repository', flows: ['F2'], format: 'xml', fixedOrigin: 'https://dl.acm.org',
    resolve(input, flow) {
      if (flow !== 'F2' || !/^[a-z0-9]{2,16}$/.test(input)) return undefined
      return new URL(`https://dl.acm.org/action/showFeed?type=etoc&feed=rss&jc=${input}`)
    },
  }],
  ['IEEE Xplore', {
    input: 'repository', flows: ['F2'], format: 'xml', fixedOrigin: 'https://ieeexplore.ieee.org',
    resolve(input, flow) {
      if (flow !== 'F2' || !/^[1-9][0-9]{0,9}$/.test(input)) return undefined
      return new URL(`https://ieeexplore.ieee.org/rss/TOC${input}.XML`)
    },
  }],
])
