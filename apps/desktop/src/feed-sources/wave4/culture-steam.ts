/** The connected Steam account's community lists and Store Wishlist. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedActorVerifier, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { decimal, json, list } from './d01-transport.ts'

const COMMUNITY = 'https://steamcommunity.com'
const STORE = 'https://store.steampowered.com'
const PROFILE = COMMUNITY + '/my/'
const STEAM_ID = /^7656119\d{10}$/
const APP = /^\/app\/([1-9]\d{0,9})(?:\/[^/]+)?\/?$/
const CURATORS = STORE + '/curators/'
const CREATOR_PAGE_LIMIT = 25

const verifyActor: FeedActorVerifier = async (fetch, origin) => {
  const response = await fetch(origin + '/', { headers: { accept: 'text/html' } })
  if (!response.ok) throw new Error('Steam account request failed')
  const html = await response.text()
  if (/\bg_steamID\s*=\s*false\s*;/.test(html)) throw new FeedAuthRequiredError()
  const id = /\bg_steamID\s*=\s*["'](7656119\d{10})["']\s*;/.exec(html)?.[1]
  if (!id) throw new Error('Steam account identity unavailable')
  return id
}

async function currentActor(page: IPage): Promise<string | null> {
  const id = await page.evaluate((origin) => {
    if (location.origin !== origin) return undefined
    const { g_steamID: viewer } = window as Window & { g_steamID?: string | false }
    if (location.pathname.startsWith('/login') || viewer === false) return null
    return viewer
  }, COMMUNITY)
  if (id === null) return null
  if (typeof id !== 'string' || !STEAM_ID.test(id)) throw new Error('Steam account identity unavailable')
  return id
}

const account = {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: PROFILE,
  authCookies: { url: PROFILE, names: ['steamLoginSecure'], verifyActor },
  networkOrigins: [COMMUNITY, STORE], maxRequests: 1,
} as const

type Row = { id?: string; href?: string; title?: string }

function apps(rows: readonly Row[]) {
  const items = new Map<string, { id: string; title: string; url: string }>()
  for (const row of rows) {
    const url = row.href ? URL.parse(row.href, COMMUNITY) : null
    const app = url && (url.origin === COMMUNITY || url.origin === STORE)
      && !url.username && !url.password && APP.exec(url.pathname)?.[1]
    if (!app || !row.title) continue
    const id = app
    if (!items.has(id)) items.set(id, { id, title: row.title.slice(0, 512), url: `${STORE}/app/${app}` })
    if (items.size === 25) break
  }
  if (rows.length && !items.size) throw new Error('Invalid Steam game rows')
  return [...items.values()]
}

async function friends(page: IPage, id: string, followed = false) {
  const path = `/profiles/${id}/friends/${followed ? 'following/' : ''}`
  await page.goto(COMMUNITY + path)
  if (await currentActor(page) !== id) throw new FeedAuthRequiredError()
  const rows = await page.evaluate(({ origin, followed }) => {
    const path = followed ? /^\/(?:id|profiles)\/[^/]+\/friends\/following\/?$/ : /^\/(?:id|profiles)\/[^/]+\/friends\/?$/
    if (location.origin !== origin || !path.test(location.pathname)) return null
    const { g_rgProfileData: profile, g_steamID: viewer } = window as Window & {
      g_rgProfileData?: { steamid?: string }
      g_steamID?: string
    }
    const list = document.querySelector('#search_results.profile_friends')
    const heading = document.querySelector('#friends_list .profile_friends.title')?.textContent.trim()
    if (!list || !viewer || profile?.steamid !== viewer || heading !== (followed ? 'Followed Players' : 'All Friends')) return null
    const cards = Array.from(list.querySelectorAll<HTMLElement>('.friend_block_v2[data-steamid]')).slice(0, 25)
    return cards.map(card => ({
      id: card.dataset.steamid,
      title: card.querySelector('.friend_block_content')?.firstChild?.textContent?.trim(),
    }))
  }, { origin: COMMUNITY, followed })
  if (!rows) throw new Error(followed ? 'Steam Followed Players unavailable' : 'Steam Friends list unavailable')
  return rows.map((row) => {
    if (!row.id || !STEAM_ID.test(row.id) || row.id === id || !row.title) throw new Error('Invalid Steam friend')
    return { id: `${followed ? 'followed-player' : 'friend'}:${row.id}`, title: row.title.slice(0, 512), url: `${COMMUNITY}/profiles/${row.id}/` }
  })
}

async function activity(page: IPage, id: string) {
  await page.goto(COMMUNITY + '/my/home/?l=english')
  if (await currentActor(page) !== id) throw new FeedAuthRequiredError()
  const links = await page.evaluate((origin) => {
    if (location.origin !== origin || !/^\/(?:my|(?:id|profiles)\/[^/]+)\/home\/$/.test(location.pathname)) return null
    const list = document.getElementById('blotter_content')
    if (!list) return null
    const entries = [...list.querySelectorAll('.blotter_block')].slice(0, 35)
    if (!entries.length && !/no recent activity|no activity to show/i.test(list.textContent)) return null
    return entries.map(entry => ({
      title: (entry.querySelector('.blotter_author_block, .blotter_group_announcement_header, .blotter_group_announcement_header_ogg')
        ?.textContent.trim() ?? '').replace(/\s+/g, ' ').slice(0, 512),
      links: [...entry.querySelectorAll<HTMLAnchorElement>('a[href]')].slice(0, 20).map(link => link.href),
    }))
  }, COMMUNITY)
  if (!links) throw new Error('Steam Friend Activity unavailable')
  const items = new Map<string, { id: string; title: string; url: string }>()
  for (const entry of links) {
    if (!entry.title) continue
    const url = entry.links.map(link => URL.parse(link)).find(candidate =>
      candidate?.origin === COMMUNITY && !candidate.username && !candidate.password
      && new RegExp(
        String.raw`^(?:\/(?:profiles|id)\/[^/]+\/(?:status|recommended)\/\d+|\/(?:sharedfiles|` +
          String.raw`app\/\d+\/eventcomments)\/filedetails\/?|\/games\/[^/]+\/announcements\/detail\/\d+)\/?$`,
      ).test(candidate.pathname)
      && (!candidate.pathname.includes('/filedetails') || /^[1-9]\d{0,19}$/.test(candidate.searchParams.get('id') ?? '')))
    if (!url) continue
    const itemUrl = COMMUNITY + url.pathname + (url.pathname.includes('/filedetails') ? `?id=${url.searchParams.get('id')}` : '')
    items.set(itemUrl, { id: itemUrl, title: entry.title, url: itemUrl })
    if (items.size === 25) break
  }
  if (links.length && !items.size) throw new Error('Steam Friend Activity did not include readable item links')
  return [...items.values()]
}

async function communityGames(page: IPage, id: string, tab: 'followed' | 'recent') {
  await page.goto(`${COMMUNITY}/profiles/${id}/games/?tab=${tab}&l=english`)
  if (await currentActor(page) !== id) throw new FeedAuthRequiredError()
  const label = tab === 'followed' ? 'Followed' : 'Recently Played'
  for (let attempt = 0; attempt < 12; attempt++) {
    const rows = await page.evaluate(({ origin, id, tab, label }) => {
      if (location.origin !== origin || !/^\/(?:profiles|id)\/[^/]+\/games\/$/.test(location.pathname)
        || new URLSearchParams(location.search).get('tab') !== tab) return null
      const { g_steamID: viewer, g_rgProfileData: profile } = window as Window & {
        g_steamID?: string
        g_rgProfileData?: { steamid?: string }
      }
      if (viewer !== id || (profile ? profile.steamid !== id : !location.pathname.startsWith(`/profiles/${id}/`))) return null
      const root = document.querySelector('#responsive_page_template_content')
      const tabLabel = [...(root?.querySelectorAll('button, a, [role="tab"]') ?? [])].find(link => link.textContent.trim() === label)
      if (!root || !tabLabel) return null
      const links = Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href*="steampowered.com/app/"], a[href*="steamcommunity.com/app/"]'))
        .filter(link => link.textContent.trim()).slice(0, 80)
      if (!links.length
        && !/no games (?:played|followed)|not (?:played|following) any games|no recently played games/i.test(root.textContent)) return null
      return links.map(link => ({ href: link.href, title: link.textContent.trim() }))
    }, { origin: COMMUNITY, id, tab, label })
    if (rows) return apps(rows)
    await page.sleep(0.25)
  }
  throw new Error(`Steam ${label} games unavailable`)
}

async function wishlist(page: IPage, id: string) {
  await page.goto(STORE + '/wishlist/?l=english')
  for (let attempt = 0; attempt < 12; attempt++) {
    const result = await page.evaluate(({ origin, id }) => {
      if (location.origin !== origin || !/^\/wishlist\/(?:profiles\/\d{17}\/)?$/.test(location.pathname)) return null
      const raw = document.getElementById('valve-ssr-data')?.textContent
      if (!raw) return null
      const object = (value: unknown): Record<string, unknown> | undefined =>
        value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
      const data = object(JSON.parse(raw))
      const user = object(data?.UserConfig)
      if (user?.logged_in !== true || user.steamid !== id) return { signedOut: true }
      const loaders: unknown[] = Array.isArray(data?.loaderData) ? data.loaderData : []
      const rawResource = loaders[1]
      if (rawResource !== undefined && typeof rawResource !== 'string') return null
      const resource = object(JSON.parse(rawResource ?? '{}'))
      if (!resource || resource.error || (resource.steamid && resource.steamid !== id)
        || (location.pathname !== '/wishlist/' && !location.pathname.endsWith(`/${id}/`))) return null
      const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('div.Panel[role="button"] a[href*="store.steampowered.com/app/"]'))
        .filter(link => link.textContent.trim()).slice(0, 80)
      if (!links.length && !/your wishlist is empty|your wishlist has no items/i.test(document.body.textContent)) return null
      return { rows: links.map(link => ({ href: link.href, title: link.textContent.trim() })) }
    }, { origin: STORE, id })
    if (result?.signedOut) throw new FeedAuthRequiredError()
    if (result?.rows) {
      await page.goto(PROFILE)
      if (await currentActor(page) !== id) throw new FeedAuthRequiredError()
      return apps(result.rows)
    }
    await page.sleep(0.25)
  }
  throw new Error('Steam Wishlist unavailable')
}

async function storeViewer(page: IPage) {
  const viewer = await page.evaluate((origin) => {
    if (location.origin !== origin || location.pathname !== '/curators/') return null
    const account: unknown = Reflect.get(window, 'g_AccountID')
    const config = document.getElementById('application_config')?.getAttribute('data-config')
    if (!config) return null
    const data: unknown = JSON.parse(config)
    const country: unknown = data && typeof data === 'object' ? Reflect.get(data, 'COUNTRY') : undefined
    return { account, country }
  }, STORE)
  return viewer && typeof viewer.account === 'number' && typeof viewer.country === 'string' && /^[A-Z]{2}$/.test(viewer.country)
    ? { account: viewer.account, country: viewer.country } : null
}

async function followedCreators(page: IPage, id: string, fetch: typeof globalThis.fetch, sessionFetch: typeof globalThis.fetch) {
  const account = Number(BigInt(id) & 0xffffffffn)
  await page.goto(CURATORS)
  const viewer = await storeViewer(page)
  if (!viewer || viewer.account !== account) throw new FeedAuthRequiredError()
  const query = new URLSearchParams({ id: String(account), cc: viewer.country })
  const payload = await json(sessionFetch, `${STORE}/dynamicstore/userdata/?${query}`, 'Steam followed creators', {
    headers: { accept: 'application/json', 'cache-control': 'no-cache' },
  })
  if ((await storeViewer(page))?.account !== account) throw new FeedAuthRequiredError()
  const ids = new Set<string>()
  for (const value of list(payload.rgCreatorsFollowed, 'Steam followed creators')) {
    const clan = decimal(value)
    if (!clan || clan.length > 10 || Number(clan) > 0xffffffff) throw new Error('Invalid Steam creator identity')
    ids.add(clan)
    if (ids.size === CREATOR_PAGE_LIMIT) break
  }
  const items = []
  for (const clan of ids) {
    const response = await fetch(`${STORE}/curator/${clan}/`, { headers: { accept: 'text/html' } })
    if (!response.ok) throw new Error('Steam creator page unavailable')
    const item = await page.evaluate(({ html, origin, clan }) => {
      const root = new DOMParser().parseFromString(html, 'text/html')
      const link = root.querySelector('.curator_name a')
      const href = link?.getAttribute('href')
      const url = href && URL.parse(href, origin)
      const title = link?.textContent.trim()
      const path = url && /^\/curator\/([1-9]\d{0,9})(?:-[^/]+)?\/$/.exec(url.pathname)
      return title && url && url.origin === origin && !url.username && !url.password && path?.[1] === clan
        ? { id: `creator:${clan}`, title: title.slice(0, 512), url: origin + url.pathname }
        : null
    }, { html: await response.text(), origin: STORE, clan })
    if (!item) throw new Error('Steam returned a different or invalid creator')
    items.push(item)
  }
  await page.goto(CURATORS)
  if ((await storeViewer(page))?.account !== account) throw new FeedAuthRequiredError()
  await page.goto(PROFILE)
  if (await currentActor(page) !== id) throw new FeedAuthRequiredError()
  return items
}

const following: FeedCommand = {
  ...account,
  maxRequests: CREATOR_PAGE_LIMIT,
  input: { kind: 'channel', argument: 'collection', pattern: '(?:friends|followed|players|activity|creators)' },
  parameters: [{ name: 'collection', required: true }],
  async read({ args, page, fetch, sessionFetch }: Parameters<LocalFeedReader>[0]) {
    if (!page) throw new FeedAuthRequiredError()
    const id = await currentActor(page)
    if (!id) throw new FeedAuthRequiredError()
    if (args.collection === 'friends') return friends(page, id)
    if (args.collection === 'players') return friends(page, id, true)
    if (args.collection === 'activity') return activity(page, id)
    if (args.collection === 'followed') return communityGames(page, id, 'followed')
    if (args.collection === 'creators') {
      if (!sessionFetch) throw new FeedAuthRequiredError()
      return followedCreators(page, id, fetch, sessionFetch)
    }
    throw new Error('Select Steam friends, followed players, followed games, followed creators, or Friend Activity')
  },
}

const history: FeedCommand = {
  ...account,
  input: { kind: 'channel', argument: 'collection', pattern: '(?:wishlist|recent)' },
  parameters: [{ name: 'collection', required: true }],
  async read({ args, page }: Parameters<LocalFeedReader>[0]) {
    if (!page) throw new FeedAuthRequiredError()
    const id = await currentActor(page)
    if (!id) throw new FeedAuthRequiredError()
    if (args.collection === 'wishlist') return wishlist(page, id)
    if (args.collection === 'recent') return communityGames(page, id, 'recent')
    throw new Error('Select Steam Wishlist or Recently Played')
  },
}

/** Steam's native friends, followed games and creators, Wishlist, and Recently Played. */
export const steamCultureFeed = defineFeedSource('Steam', STORE, { F2: following, F6: history }, {
  loginUrl: COMMUNITY + '/login/home/',
})
