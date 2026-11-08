/** Public Yelp recommendations and Qyer Biu hot publications with exact-item readers. */
import { defaultTreeAdapter, parse, parseFragment, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { NativeFeedDetailRoute } from '../../public-api.ts'
import type { FeedItemBody, ParsedFeedItem } from '../../types.ts'
import type { FeedRoute } from '../../routes.ts'
import { attribute, element, elements, text } from '../wave4/d11-html.ts'
import { yelpTalkDetail } from '../wave4/d11-yelp-talk.ts'

const ORIGIN = 'https://www.yelp.com'
const QYER = 'https://biu.qyer.com'
const KEY = '[A-Za-z0-9_-]{22}'
const CITY = '[a-z0-9]+(?:-[a-z0-9]+)*'
const DISCOVER = new RegExp(`^/collections/city/(${CITY})$`, 'u')
const COLLECTION = new RegExp(`^/collection/(${KEY})(?:/[A-Za-z0-9_.%~-]{1,240})?/?$`, 'u')

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function providerState(doc: DefaultTreeAdapterTypes.Document, page: string): Record<string, unknown> {
  const nodes = [...elements(doc)].filter(node => node.tagName === 'script' && attribute(node, 'type') === 'application/json'
    && attribute(node, 'data-hypernova-key')?.endsWith(`__${page}__dynamic`))
  const node = nodes[0]
  const raw = node?.childNodes.filter(node => defaultTreeAdapter.isTextNode(node)).map(node => node.value).join('').trim()
  if (nodes.length !== 1 || !raw?.startsWith('<!--') || !raw.endsWith('-->')) throw new Error('Yelp collection page data unavailable')
  const fragment = parseFragment(`<textarea>${raw.slice(4, -3).replaceAll('<', '&lt;')}</textarea>`)
  const textarea = element(fragment, node => node.tagName === 'textarea')
  const decoded = textarea?.childNodes.filter(node => defaultTreeAdapter.isTextNode(node)).map(node => node.value).join('')
  const state = decoded && record(JSON.parse(decoded))
  if (!state || state.locale !== 'en_US') throw new Error('Invalid Yelp collection page data')
  return state
}

/** Resolve an explicit city on Yelp's public Discover collections page.
 * @param input - Exact city alias or first-party Discover URL.
 * @returns A fixed-origin city URL, or no match.
 */
export function resolveYelpDiscoverCity(input: string): URL | undefined {
  const url = URL.parse(new RegExp(`^${CITY}$`, 'u').test(input) ? `/collections/city/${input}` : input, ORIGIN)
  return url && url.origin === ORIGIN && !url.username && !url.password && !url.search && !url.hash && DISCOVER.test(url.pathname)
    ? url : undefined
}

/** Resolve the provider's stable collection identity, discarding its display-only slug.
 * @param input - First-party collection address.
 * @returns A namespaced collection ID and canonical selector URL, or no match.
 */
export function resolveYelpCollection(input: string): { id: string; url: string } | undefined {
  const url = URL.parse(input, ORIGIN)
  const id = url && COLLECTION.exec(url.pathname)?.[1]
  return url && url.origin === ORIGIN && !url.username && !url.password && !url.search && !url.hash && id
    ? { id: `collection:${id}`, url: `${ORIGIN}/collection/${id}` } : undefined
}

/** Read the complete public Featured recommendation section for the selected city.
 * @param body - First-party Discover page HTML.
 * @param selected - Exact selected city URL.
 * @returns Public curated collections in native displayed order; missing/empty sections reject.
 */
export function parseYelpFeaturedCollections(body: string, selected: URL): readonly ParsedFeedItem[] {
  if (!resolveYelpDiscoverCity(selected.href)) throw new Error('Invalid Yelp Discover city')
  const state = providerState(parse(body), 'GondolaDiscoverCollections')
  const props = record(state.legacyProps)
  const city = DISCOVER.exec(selected.pathname)?.[1]
  if (state.requestPath !== selected.pathname || record(state.routeParams)?.city_alias !== city
    || !Array.isArray(props?.collectionSections)) {
    throw new Error('Yelp returned another Discover city')
  }
  const sections = props.collectionSections.filter(value => record(value)?.sectionName === 'Featured')
  const rows = record(sections[0])?.collections
  const location = string(props.displayLocation)
  if (sections.length !== 1 || !Array.isArray(rows) || !rows.length || !location) throw new Error('Yelp Featured recommendations unavailable')
  const items = new Map<string, ParsedFeedItem>()
  for (const value of rows) {
    const row = record(value)
    const identity = typeof row?.url === 'string' && resolveYelpCollection(row.url)
    const owner = record(row?.owner)
    const title = string(row?.name)
    const author = string(owner?.displayName)
    const count = row?.itemCount
    if (!identity || identity.id !== `collection:${String(row.id)}` || row.isPublic !== true || !title || !author
      || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || items.has(identity.id)) {
      throw new Error('Invalid Yelp Featured recommendation')
    }
    const description = string(row.description)
    const date = string(row.lastUpdatedMetatag)?.slice(0, 10)
    items.set(identity.id, { ...identity, title, ...(date && /^\d{4}-\d{2}-\d{2}$/.test(date) && { publishedAt: date }),
      summary: [`Public Discover · Featured · ${location} · ${author}`, description].filter(Boolean).join('\n') })
  }
  return [...items.values()]
}

function rowText(root: DefaultTreeAdapterTypes.Node): string {
  if (defaultTreeAdapter.isTextNode(root)) return root.value
  if (defaultTreeAdapter.isElementNode(root) && ['script', 'style', 'button'].includes(root.tagName)) return ''
  return 'childNodes' in root ? root.childNodes.map(rowText).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim() : ''
}

/** Read only the selected public collection, marking whether all native business rows are rendered.
 * @param body - First-party collection document, including normal browser pagination when used.
 * @param requested - Retained collection identity and address.
 * @returns The collection metadata, expected/loaded counts, and full content only after every native row is present.
 */
export function parseYelpCollectionDocument(body: string, requested: { id: string; url: string }): {
  item: ParsedFeedItem
  expectedCount: number
  loadedCount: number
  content?: FeedItemBody
} {
  const selected = resolveYelpCollection(requested.url)
  if (!selected || selected.id !== requested.id) throw new Error('Invalid Yelp collection identity')
  const doc = parse(body)
  const state = providerState(doc, 'GondolaCollection')
  const props = record(state.legacyProps)
  const collection = record(props?.collection)
  const nativeUrl = typeof state.requestPath === 'string' ? resolveYelpCollection(state.requestPath) : undefined
  const identity = typeof collection?.url === 'string' ? resolveYelpCollection(collection.url) : undefined
  const title = string(collection?.name)
  const expectedCount = props?.itemCount
  if (nativeUrl?.id !== selected.id || identity?.id !== selected.id || collection?.id !== selected.id.slice('collection:'.length)
    || collection.isPublic !== true || !title || typeof expectedCount !== 'number' || !Number.isSafeInteger(expectedCount)
    || expectedCount < 1 || collection.itemCount !== expectedCount) throw new Error('Yelp returned another public collection')
  const section = element(doc, node => attribute(node, 'data-testid') === 'collection-items-section')
  const rows = section ? [...elements(section)].filter(node => attribute(node, 'data-testid') === 'collection-item-row') : []
  if (!rows.length || rows.length > expectedCount) throw new Error('Yelp collection business rows unavailable')
  const businesses = new Map<string, string>()
  for (const row of rows) {
    const link = element(row, node => node.tagName === 'a' && /^\/biz\/[A-Za-z0-9_.%~-]+$/u.test(attribute(node, 'href') ?? '') && text(node).length > 0)
    const href = link && attribute(link, 'href')
    const name = link && text(link)
    if (!href || !name || businesses.has(href)) throw new Error('Invalid Yelp collection business row')
    businesses.set(href, `${businesses.size + 1}. ${name}\n${rowText(row)}\n${ORIGIN}${href}`)
  }
  const description = string(collection.description)
  const item: ParsedFeedItem = { ...selected, title, ...(description && { summary: description }) }
  return { item, expectedCount, loadedCount: businesses.size, ...(businesses.size === expectedCount && {
    content: { format: 'text', text: [title, description, ...businesses.values()].filter(Boolean).join('\n\n') },
  }) }
}

/** Public city recommendations and the native first publication page for a selected Biu author. */
export const travelSocialInputs: readonly (readonly [string, FeedInputAdapter])[] = [['Yelp', {
  input: 'community', flows: ['F1'], format: 'xml', fixedOrigin: ORIGIN, maxRequests: 1,
  resolve: (input, flow) => flow === 'F1' ? resolveYelpDiscoverCity(input) : undefined,
  async readFixed(url, fetcher) {
    const response = await fetcher(url, { headers: { accept: 'text/html' } })
    if (!response.ok) throw new Error(`Yelp Discover returned HTTP ${response.status}`)
    return parseYelpFeaturedCollections(await response.text(), url)
  },
}], ['穷游', {
  input: 'account', flows: ['F5'], format: 'xml', fixedOrigin: QYER, maxRequests: 1,
  resolve(input, flow) {
    const uid = flow === 'F5' && resolveQyerBiuCreator(input)
    return uid ? new URL(`/u/post?uid=${uid}`, QYER) : undefined
  },
  async readFixed(url, fetcher) {
    const uid = url.searchParams.get('uid')
    if (!uid) throw new Error('Select a Qyer Biu author')
    return readQyerBiuCreator(uid, fetcher)
  },
}]]

/** Preserve Talk HTTP reads; collection redirects and pagination use the public Desktop reader. */
export const travelSocialYelpDetail: NativeFeedDetailRoute = {
  ...yelpTalkDetail,
  resolve(item, flow) {
    return yelpTalkDetail.resolve(item, flow)
  },
  parse(body, item) {
    if (!item.id.startsWith('collection:')) return yelpTalkDetail.parse(body, item)
    if (!item.url) return undefined
    return parseYelpCollectionDocument(body, { id: item.id, url: item.url }).content
  },
  desktopFallbackOnMissingBody(_body, item) { return item.id.startsWith('collection:') },
}

const BIU = new RegExp(`^/p/(${KEY})\\.html$`, 'u')

function biuRoot(body: string): Record<string, unknown> {
  const doc = parse(body)
  const states = [...elements(doc)].filter(node => node.tagName === 'script').map(node =>
    node.childNodes.filter(child => defaultTreeAdapter.isTextNode(child)).map(child => child.value).join(''))
    .filter(value => value.startsWith('window.__INITIAL_STATE__='))
  const raw = states[0]?.slice('window.__INITIAL_STATE__='.length)
  const end = raw?.indexOf(';(function()')
  if (states.length !== 1 || !raw || end === undefined || end < 0) throw new Error('Qyer Biu page data unavailable')
  const state = record(JSON.parse(raw.slice(0, end)))
  if (!state) throw new Error('Invalid Qyer Biu page data')
  return state
}

function biuState(body: string): Record<string, unknown> {
  const data = record(record(biuRoot(body).renderData)?.data)
  if (!data) throw new Error('Invalid Qyer Biu page data')
  return data
}

function biuText(value: unknown): string | undefined {
  const content = string(value)
  // Biu embeds linked tags as comments in its native text field.
  return content?.replace(/<!--\{[0-4]#[0-9A-Za-z]*#(.*?)\}-->/gu, '$1').trim() || undefined
}

/** Resolve an exact public Qyer Biu publication.
 * @param input - First-party Biu publication URL.
 * @returns Its stable encrypted publication ID and canonical URL, or no match.
 */
export function resolveQyerBiu(input: string): { id: string; url: string } | undefined {
  const url = URL.parse(input, QYER)
  const id = url && BIU.exec(url.pathname)?.[1]
  return url && url.origin === QYER && !url.username && !url.password && !url.search && !url.hash && id
    ? { id: `biu:${id}`, url: `${QYER}/p/${id}.html` } : undefined
}

/** Read Qyer Biu's current native hot page in provider order.
 * @param body - First-party Biu homepage HTML.
 * @returns Every publication on the native 热门 page; other sorts and featured carousels reject.
 */
export function parseQyerBiuHot(body: string): readonly ParsedFeedItem[] {
  const data = biuState(body)
  const tab = element(parse(body), node => attribute(node, 'class')?.split(/\s+/u).includes('main-flow_sortby-hot') === true
    && attribute(node, 'class')?.split(/\s+/u).includes('sortby-current') === true)
  if (data.current_sort !== 'hot' || data.current_tag !== '' || !tab || text(tab) !== '热门' || !Array.isArray(data.list) || !data.list.length) {
    throw new Error('Qyer Biu hot page unavailable')
  }
  const items = new Map<string, ParsedFeedItem>()
  for (const value of data.list) {
    const row = record(value)
    const selected = typeof row?.url === 'string' && resolveQyerBiu(row.url)
    const content = biuText(row?.title)
    const author = string(row?.username)
    if (!selected || selected.id !== `biu:${String(row.cryptId)}` || row.type !== 'biu' || !content || !author || items.has(selected.id)) {
      throw new Error('Invalid Qyer Biu hot publication')
    }
    items.set(selected.id, { ...selected, title: content.split('\n')[0] ?? content, summary: `Biu · 热门 · #${items.size + 1} · ${author}` })
  }
  return [...items.values()]
}

/** Read the complete text of the retained Qyer Biu publication.
 * @param body - First-party publication HTML.
 * @param requested - Retained ID and first-party URL.
 * @returns Full native publication text after identity and published status checks.
 */
export function parseQyerBiuPublication(body: string, requested: { id: string; url: string }): ParsedFeedItem {
  return biuPublication(biuState(body), requested)
}

function biuPublication(data: Record<string, unknown>, requested: { id: string; url: string }): ParsedFeedItem {
  const selected = resolveQyerBiu(requested.url)
  const content = biuText(data.content)
  const author = string(data.username)
  const uid = string(data.uid)
  const timestamp = string(data.create_time)
  const share = typeof data.share_url === 'string' && URL.parse(data.share_url)
  if (!selected || selected.id !== requested.id || selected.id !== `biu:${String(data.cryptId)}` || data.status !== '1'
    || !/^\d+$/u.test(uid ?? '') || !/^\d{10}$/u.test(timestamp ?? '') || !content || !author
    || !share || share.origin !== 'https://m.qyer.com' || share.pathname !== `/feeds/p/${String(data.cryptId)}.html`) {
    throw new Error('Qyer returned another published Biu publication')
  }
  return { ...selected, title: content.split('\n')[0] ?? content, summary: author,
    publishedAt: new Date(Number(timestamp) * 1000).toISOString(), content: { format: 'text', text: content } }
}

/** Resolve a selected Biu author without accepting arbitrary API addresses.
 * @param input - Numeric user ID or first-party Biu profile URL.
 * @returns The provider user ID, or no match.
 */
export function resolveQyerBiuCreator(input: string): string | undefined {
  if (/^[1-9]\d{0,11}$/u.test(input)) return input
  const url = URL.parse(input)
  return url && url.origin === QYER && !url.username && !url.password && !url.search && !url.hash
    ? /^\/u\/([1-9]\d{0,11})\/?$/u.exec(url.pathname)?.[1] : undefined
}

/** Read the native publication page for exactly one chosen Biu author.
 * @param uid - Validated provider user ID.
 * @param fetcher - Guarded public transport.
 * @returns The native first page of three publications, including their complete native text.
 */
export async function readQyerBiuCreator(uid: string, fetcher: typeof fetch): Promise<readonly ParsedFeedItem[]> {
  if (resolveQyerBiuCreator(uid) !== uid) throw new Error('Invalid Qyer Biu author')
  const ajaxID = '5c2dd9d1c6c2a5a429475f48'
  const response = await fetcher(`${QYER}/u/post?ajaxID=${ajaxID}`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8', 'x-requested-with': 'XMLHttpRequest' },
    body: new URLSearchParams({ ajaxID, uid, page: '1', count: '3' }).toString(),
  })
  if (!response.ok) throw new Error(`Qyer Biu author returned HTTP ${response.status}`)
  const envelope = record(await response.json())
  if (envelope?.error_code !== 0 || !Array.isArray(envelope.data) || !envelope.data.length || envelope.data.length > 3) {
    throw new Error('Qyer Biu author publications unavailable')
  }
  const items = new Map<string, ParsedFeedItem>()
  for (const value of envelope.data) {
    const row = record(value)
    const share = typeof row?.share_url === 'string' && URL.parse(row.share_url)
    const key = share && share.origin === 'https://m.qyer.com' && new RegExp(`^/feeds/p/(${KEY})\\.html$`, 'u').exec(share.pathname)?.[1]
    const content = biuText(row?.content)
    const timestamp = string(row?.create_time)
    const author = string(row?.username)
    if (!key || row.uid !== uid || row.status !== '1' || !['1', '2', '3'].includes(String(row.type)) || !content || !author
      || !/^\d{10}$/u.test(timestamp ?? '') || items.has(`biu:${key}`)) throw new Error('Qyer returned another author publication')
    items.set(`biu:${key}`, { id: `biu:${key}`, url: `${QYER}/p/${key}.html`, title: content.split('\n')[0] ?? content,
      summary: `Biu · ${author} · user:${uid}`, publishedAt: new Date(Number(timestamp) * 1000).toISOString(), content: { format: 'text', text: content } })
  }
  return [...items.values()]
}

/** Read the non-secret current account reported by Qyer's native page startup.
 * @param state - Current same-origin Biu page's hydrated initial state.
 * @returns Positive provider user ID, or null for its explicit guest account.
 */
export function qyerBiuActor(state: unknown): string | null {
  const uid = record(record(state)?.userInfo)?.uid
  if (uid === 0) return null
  const id = typeof uid === 'number' && Number.isSafeInteger(uid) ? String(uid) : typeof uid === 'string' ? uid : ''
  if (!/^[1-9]\d{0,11}$/u.test(id)) throw new Error('Qyer did not confirm the current account')
  return id
}

/** Verify the selected publication author is followed by the current Qyer account.
 * @param state - Same-origin publication's hydrated native page state.
 * @param uid - Selected publication author.
 * @param actor - Previously verified current account.
 * @param item - Exact selected native publication.
 * @returns Whether Qyer positively confirms this account follows this author.
 */
export function qyerBiuFollows(state: unknown, uid: string, actor: string, item: { id: string; url: string }): boolean {
  const data = record(record(record(state)?.renderData)?.data)
  if (!data) throw new Error('Invalid Qyer Biu publication state')
  biuPublication(data, item)
  if (qyerBiuActor(state) !== actor || String(data.lUid) !== actor || data.uid !== uid) throw new Error('Qyer Biu account or author changed')
  if (typeof data.follow !== 'boolean') throw new Error('Qyer did not report the native follow relationship')
  return data.follow
}


/** The native Biu 热门 page is a separate producer from Qyer's editorial digest carousel. */
export const travelSocialPublicRoutes: readonly FeedRoute[] = [{
  sourceName: '穷游', flow: 'F4', url: `${QYER}/`, parse: parseQyerBiuHot,
}]

/** Full text for the exact Qyer Biu publication retained by the native hot page. */
export const travelSocialQyerDetail: NativeFeedDetailRoute = {
  sourceName: '穷游', accept: 'text/html',
  resolve(item, flow) {
    const selected = item.url ? resolveQyerBiu(item.url) : undefined
    return (flow === 'F4' || flow === 'F5' || flow === 'F2') && selected?.id === item.id ? new URL(selected.url) : undefined
  },
  parse(body, item) { return item.url ? parseQyerBiuPublication(body, { id: item.id, url: item.url }).content : undefined },
}
