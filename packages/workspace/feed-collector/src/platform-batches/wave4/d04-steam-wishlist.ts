/** Public Steam wishlists and profile Recent Activity. */
import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5'
import type { FeedInputAdapter } from '../../input-routes.ts'
import type { ParsedFeedItem } from '../../types.ts'

const steamApi = 'https://api.steampowered.com'
const steamCommunity = 'https://steamcommunity.com'
const steamStore = 'https://store.steampowered.com'
const wishlistEndpoint = '/IWishlistService/GetWishlist/v1/'
const steamUser = /^7656119\d{10}$/
const steamApp = /^[1-9]\d{0,9}$/

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function selectedSteamUser(input: string): string | undefined {
  if (steamUser.test(input)) return input
  const url = URL.parse(input)
  if (!url || url.username || url.password || url.search || url.hash) return undefined
  const id = url.origin === steamCommunity ? /^\/profiles\/(\d{17})\/?$/.exec(url.pathname)?.[1]
    : url.origin === steamStore ? /^\/wishlist\/profiles\/(\d{17})\/?$/.exec(url.pathname)?.[1] : undefined
  return id && steamUser.test(id) ? id : undefined
}

type GetDocument = Parameters<NonNullable<FeedInputAdapter['read']>>[1]

async function response(get: GetDocument, url: URL): Promise<Record<string, unknown> | undefined> {
  return record(record(JSON.parse(await get(url)))?.response)
}

async function readWishlist(url: URL, get: GetDocument): Promise<readonly ParsedFeedItem[]> {
  const items = (await response(get, url))?.items
  // Steam returns an empty response object for a wishlist the caller cannot see.
  if (!Array.isArray(items)) throw new Error('Steam wishlist is unavailable')
  const latest = new Map<string, number>()
  for (const raw of items) {
    const item = record(raw)
    const app = String(item?.appid)
    const added = item?.date_added
    if (!steamApp.test(app) || typeof added !== 'number' || !Number.isSafeInteger(added) || added < 0 || added > 8.64e12) {
      throw new Error('Invalid Steam wishlist item')
    }
    latest.set(app, Math.max(added, latest.get(app) ?? 0))
  }
  const selected = [...latest].sort((left, right) => right[1] - left[1]).slice(0, 20)
  if (!selected.length) return []
  const endpoint = new URL('/IStoreBrowseService/GetItems/v1/', steamApi)
  endpoint.searchParams.set('input_json', JSON.stringify({
    ids: selected.map(([app]) => ({ appid: Number(app) })),
    context: { language: 'english', country_code: 'US', steam_realm: 1 }, data_request: {},
  }))
  const metadata = (await response(get, endpoint))?.store_items
  if (!Array.isArray(metadata)) throw new Error('Invalid Steam wishlist store items')
  const names = new Map<string, string>()
  for (const raw of metadata) {
    const item = record(raw)
    const app = String(item?.appid)
    if (!latest.has(app) || item?.item_type !== 0 || item.success !== 1 || item.visible !== true) continue
    if (typeof item.name === 'string' && item.name.trim()) names.set(app, item.name.trim())
  }
  const rows = selected.flatMap(([id, added]): ParsedFeedItem[] => {
    const title = names.get(id)
    return title ? [{ id, title, url: `${steamStore}/app/${id}`, ...(added > 0 && { publishedAt: new Date(added * 1_000).toISOString() }) }] : []
  })
  if (!rows.length) throw new Error('Steam wishlist store titles are unavailable')
  return rows
}

function* elements(node: DefaultTreeAdapterTypes.Node): Iterable<DefaultTreeAdapterTypes.Element> {
  if (defaultTreeAdapter.isElementNode(node)) yield node
  if ('childNodes' in node) for (const child of node.childNodes) yield* elements(child)
}

function attribute(node: DefaultTreeAdapterTypes.Element, name: string): string | undefined {
  return node.attrs.find(entry => entry.name === name)?.value
}

function hasClass(node: DefaultTreeAdapterTypes.Element, name: string): boolean {
  return attribute(node, 'class')?.split(/\s+/).includes(name) ?? false
}

function textContent(node: DefaultTreeAdapterTypes.Node): string {
  if (defaultTreeAdapter.isTextNode(node)) return node.value
  return 'childNodes' in node ? node.childNodes.map(textContent).join(' ') : ''
}

async function readRecentGames(url: URL, get: GetDocument): Promise<readonly ParsedFeedItem[]> {
  const html = await get(url)
  const profile = /^\s*g_rgProfileData\s*=\s*(\{[^\r\n]+\});\s*$/m.exec(html)?.[1]
  const id = url.pathname.split('/')[2]
  if (!profile || record(JSON.parse(profile))?.steamid !== id) throw new Error('Unexpected Steam profile')
  const lists = [...elements(parse(html))].filter(node => hasClass(node, 'recent_games'))
  const list = lists[0]
  if (!list || lists.length !== 1) throw new Error('Steam profile activity is unavailable')
  const games = [...elements(list)].filter(node => hasClass(node, 'recent_game'))
  if (games.length > 3) throw new Error('Unexpected Steam profile activity count')
  const items = new Map<string, ParsedFeedItem>()
  for (const game of games) {
    const nodes = [...elements(game)]
    const name = nodes.find(node => hasClass(node, 'game_name'))
    const anchor = name && [...elements(name)].find(node => node.tagName === 'a')
    const href = anchor && attribute(anchor, 'href')
    const appUrl = href && URL.parse(href)
    const app = appUrl && appUrl.origin === steamCommunity ? /^\/app\/([1-9]\d{0,9})\/?$/.exec(appUrl.pathname)?.[1] : undefined
    const title = anchor && textContent(anchor).replace(/\s+/g, ' ').trim()
    if (!app || !title) throw new Error('Invalid Steam profile activity item')
    const details = nodes.find(node => hasClass(node, 'game_info_details'))
    const summary = details && textContent(details).replace(/\s+/g, ' ').trim()
    items.set(app, { id: app, title, url: `${steamStore}/app/${app}`, ...(summary && { summary }) })
  }
  return [...items.values()]
}

/** A public wishlist or the up to three games shown in a selected profile's Recent Activity. */
export const steamPublicWishlist: FeedInputAdapter = {
  input: 'account', flows: ['F6'], format: 'json', maxRequests: 2,
  resolve(input, flow) {
    if (flow !== 'F6') return undefined
    if (input.startsWith('recent:')) {
      const id = input.slice('recent:'.length)
      return steamUser.test(id) ? new URL(`/profiles/${id}/?l=english`, steamCommunity) : undefined
    }
    const id = selectedSteamUser(input)
    return id ? new URL(`${wishlistEndpoint}?steamid=${id}`, steamApi) : undefined
  },
  read(url, get) {
    return url.origin === steamCommunity ? readRecentGames(url, get) : readWishlist(url, get)
  },
}
