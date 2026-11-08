/** Desktop subscription videos and account watchlists. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { gettrFollowing } from './d08-gettr.ts'
import { meweAccount } from './d08-mewe.ts'
import { bilibiliOperations } from './d08-bili-studio.ts'
import { readPlexWatchHistory } from './d08-plex-history.ts'
import { readPlexFollowingActivity, readPlexRecommendations } from './d08-plex-discover.ts'
import { facebookRankedPosts } from './d08-facebook-ranked.ts'
import { threadsAccount } from './d08-threads.ts'
import { instagramPopularPosts, instagramReelsRecommendations } from './d08-instagram-reels.ts'
import { facebookWatchRecommendations } from './d08-facebook-watch.ts'
import { dailymotionRecommendations } from './d08-dailymotion.ts'
import { lemonKeywordSearch } from './d08-lemon-search.ts'
import { vkBrowserFeed } from './d08-vk.ts'
import { twitchClipsFollowing, twitchOperations } from './d08-twitch.ts'
import { youtubeShortsRecommendations } from './d08-youtube-shorts.ts'

const FRAMATUBE = 'https://framatube.org'
const ODYSEE = 'https://odysee.com'
const ODYSEE_CLAIMS = 'https://api.na-backend.odysee.com'
const PLEX = 'https://app.plex.tv'
const PLEX_DISCOVER = 'https://discover.provider.plex.tv'
const NICONICO = 'https://www.nicovideo.jp'
const NICO_TIMELINE = 'https://api.feed.nicovideo.jp'
const NICO_TIMELINE_PAGES = 3
const NICO_TIMELINE_LIMIT = 20
const YOUTUBE = 'https://www.youtube.com'
const YOUTUBE_SUBSCRIPTIONS = `${YOUTUBE}/feed/subscriptions`
const SHORTS_LIMIT = 20
const LINKEDIN = 'https://www.linkedin.com'
const LINKEDIN_SAVED = `${LINKEDIN}/my-items/saved-posts/`
const LINKEDIN_SAVED_LIMIT = 20
const PLEX_WATCHLIST_LIMIT = 20
const VIDEO_ID = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
const VIDEO_PATH = new RegExp(`^/videos/watch/(${VIDEO_ID})$`)

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function nicoUpload(value: unknown) {
  const row = record(value)
  if (row?.kind !== 'nicovideo.user.video.upload' && row?.kind !== 'nicovideo.channel.video.upload') return undefined
  const content = record(row.content)
  if (content?.type !== 'video' || typeof content.url !== 'string' || typeof content.title !== 'string') return undefined
  const url = URL.parse(content.url, NICONICO)
  const id = url?.origin === NICONICO && !url.username && !url.password
    ? /^\/watch\/([a-z]{2}\d{1,12})$/.exec(url.pathname)?.[1]
    : undefined
  const title = content.title.trim()
  if (!id || !title) return undefined
  const publishedAt = typeof row.createdAt === 'string' && Number.isFinite(Date.parse(row.createdAt)) ? row.createdAt : undefined
  return { id, title, url: `${NICONICO}/watch/${id}`, ...(publishedAt && { publishedAt }) }
}

const readNicoFollowing: LocalFeedReader = async ({ sessionFetch }) => {
  if (!sessionFetch) throw new Error('Missing Niconico session transport')
  const uploads = new Map<string, NonNullable<ReturnType<typeof nicoUpload>>>()
  const cursors = new Set<string>()
  const url = new URL('/v1/activities/followings/all?context=my_timeline', NICO_TIMELINE)
  for (let page = 0; page < NICO_TIMELINE_PAGES; page++) {
    const response = await sessionFetch(url.href, { headers: { accept: 'application/json', 'X-Frontend-Id': '6' } })
    if (response.status === 401) throw new FeedAuthRequiredError()
    if (!response.ok) throw new Error(`Niconico Following returned HTTP ${response.status}`)
    const data = record(await response.json())
    if (data?.code !== 'ok' || !Array.isArray(data.activities)) throw new Error('Invalid Niconico Following timeline')
    for (const activity of data.activities) {
      const item = nicoUpload(activity)
      if (!item || uploads.has(item.id)) continue
      uploads.set(item.id, item)
      if (uploads.size === NICO_TIMELINE_LIMIT) return [...uploads.values()]
    }
    const cursor = data.nextCursor
    if (cursor == null || cursor === '') break
    if (typeof cursor !== 'string' || cursor.length > 256 || cursors.has(cursor)) throw new Error('Invalid Niconico Following cursor')
    cursors.add(cursor)
    url.searchParams.set('cursor', cursor)
  }
  return [...uploads.values()]
}

const readSubscribedShorts: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Missing YouTube session')
  for (let attempt = 0; attempt < 20; attempt++) {
    const snapshot = await page.evaluate(({ origin, limit }) => {
      if (location.origin === 'https://accounts.google.com') return { status: 'sign-in' }
      if (location.origin !== origin || location.pathname !== '/feed/subscriptions') return { status: 'unavailable' }
      const config: unknown = Reflect.get(globalThis, 'ytcfg')
      const loggedIn: unknown = config && typeof config === 'object' && 'get' in config && typeof config.get === 'function'
        ? Reflect.apply(config.get, config, ['LOGGED_IN']) : undefined
      if (loggedIn === false) return { status: 'sign-in' }
      if (loggedIn !== true) return { status: 'loading' }
      const feed = document.querySelector('ytd-browse[page-subtype="subscriptions"]:not([hidden])')
      if (!feed) return { status: 'loading' }
      const shelves = feed.querySelectorAll('ytd-rich-shelf-renderer[is-shorts]:not([hidden])')
      const items = new Map<string, { id: string; title: string; url: string }>()
      for (const shelf of shelves) {
        for (const anchor of shelf.querySelectorAll<HTMLAnchorElement>('a[href]')) {
          const url = URL.parse(anchor.href)
          const id = url?.origin === origin && /^\/shorts\/([A-Za-z0-9_-]{11})\/?$/.exec(url.pathname)?.[1]
          if (!id || items.has(id)) continue
          const title = anchor.textContent.trim() || anchor.getAttribute('title')?.trim() || anchor.getAttribute('aria-label')?.trim()
          if (!title) continue
          items.set(id, { id, title, url: `${origin}/shorts/${id}` })
          if (items.size >= limit) return { status: 'ready', items: [...items.values()] }
        }
      }
      if (items.size || (!shelves.length && feed.querySelector('ytd-rich-item-renderer, ytd-message-renderer'))) {
        return { status: 'ready', items: [...items.values()] }
      }
      return { status: 'loading' }
    }, { origin: YOUTUBE, limit: SHORTS_LIMIT })
    if (snapshot.status === 'sign-in') throw new FeedAuthRequiredError()
    if (snapshot.status === 'unavailable') break
    if (snapshot.status === 'ready') return snapshot.items
    await page.sleep(0.25)
  }
  throw new Error('YouTube subscription Shorts unavailable')
}

const readLinkedInSaved: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Missing LinkedIn session')
  for (let attempt = 0; attempt < 16; attempt++) {
    const snapshot = await page.evaluate(({ origin, limit }) => {
      if (location.origin !== origin) return { status: 'unavailable' }
      if (/^\/(?:uas\/login|login|authwall|checkpoint)(?:\/|$)/.test(location.pathname)) return { status: 'sign-in' }
      if (!/^\/my-items\/saved-posts\/?$/.test(location.pathname)) return { status: 'unavailable' }
      const main = document.querySelector('main, [role="main"]')
      if (!main) return { status: 'loading' }
      const selector = '.my-items-saved-list__item, li.my-items__list-item, .my-items__entity-card, .feed-shared-update-v2[data-urn]'
      const urnPattern = /^urn:li:(?:activity|ugcPost|share):[1-9]\d{0,24}$/
      const cards = main.querySelectorAll(selector)
      const items = new Map<string, { id: string; title: string; url: string; content?: string }>()
      for (const card of cards) {
        if (card.parentElement?.closest(selector)) continue
        const idSelector = '[data-urn], [data-entity-urn], [data-id], [data-chameleon-result-urn]'
        const urnNode = card.matches(idSelector) ? card : card.querySelector(idSelector)
        let urn = ['data-urn', 'data-entity-urn', 'data-id', 'data-chameleon-result-urn']
          .map(name => urnNode?.getAttribute(name))
          .find(value => value && urnPattern.test(value))
        let savedLink: URL | undefined
        let savedLinkTitle: string | undefined
        for (const link of card.querySelectorAll<HTMLAnchorElement>('a[href]')) {
          const url = URL.parse(link.href)
          if (url?.origin !== origin || url.username || url.password) continue
          const update = /^\/feed\/update\/([^/]+)\/?$/.exec(url.pathname)?.[1]?.replace(/%3A/gi, ':')
          const activity = /^\/posts\/[\w%-]{1,240}-activity-([1-9]\d{0,24})(?:-[\w-]+)?\/?$/.exec(url.pathname)?.[1]
          const linkedUrn = update && urnPattern.test(update) ? update : activity ? `urn:li:activity:${activity}` : undefined
          if (!linkedUrn && !/^\/pulse\/[\w%-]{1,240}\/?$/.test(url.pathname)) continue
          if (urn && linkedUrn && urn !== linkedUrn) continue
          urn ??= linkedUrn
          savedLink = new URL(url.pathname, origin)
          savedLinkTitle = link.textContent.trim() || undefined
          break
        }
        const url = urn ? `${origin}/feed/update/${urn}/` : savedLink?.href
        if (!url) continue
        const id = urn ?? url
        if (items.has(id)) continue
        const content = card.querySelector('.update-components-text, .feed-shared-update-v2__description')
          ?.textContent.trim().slice(0, 4000)
        const title = content?.split(/\r?\n/, 1)[0]?.slice(0, 512) || savedLinkTitle?.slice(0, 512)
          || card.querySelector('.update-components-actor__name, .my-items__entity-card-title')?.textContent.trim().slice(0, 512)
        if (!title) continue
        items.set(id, { id, title, url, ...(content && { content }) })
        if (items.size >= limit) break
      }
      if (items.size || (!cards.length && main.querySelector('.artdeco-empty-state'))) {
        return { status: 'ready', items: [...items.values()] }
      }
      return { status: 'loading' }
    }, { origin: LINKEDIN, limit: LINKEDIN_SAVED_LIMIT })
    if (snapshot.status === 'sign-in') throw new FeedAuthRequiredError()
    if (snapshot.status === 'unavailable') break
    if (snapshot.status === 'ready') return snapshot.items
    await page.sleep(0.25)
  }
  throw new Error('LinkedIn saved posts unavailable')
}

function videoItem(value: unknown) {
  const video = record(value)
  if (!video) return undefined
  const id = video.uuid
  const title = video.name
  const url = typeof video.url === 'string' && URL.parse(video.url)
  if (typeof id !== 'string' || typeof title !== 'string' || !title.trim() || !url || url.protocol !== 'https:'
    || url.username || url.password || url.port || VIDEO_PATH.exec(url.pathname)?.[1] !== id) return undefined
  const description = typeof video.description === 'string' ? video.description.trim() : ''
  const publishedAt = typeof video.publishedAt === 'string' ? video.publishedAt : undefined
  return {
    id, title, url: url.href, ...(publishedAt && { publishedAt }),
    ...(description && { summary: description }),
  }
}

const readSubscriptions: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Missing Framatube session transport')
  const accessToken: unknown = await page.evaluate((origin) => {
    if (location.origin !== origin || localStorage.getItem('token_type')?.toLowerCase() !== 'bearer') return null
    return localStorage.getItem('access_token')
  }, FRAMATUBE)
  if (typeof accessToken !== 'string' || !/^[A-Za-z0-9._~+/=-]{1,2048}$/.test(accessToken)) throw new FeedAuthRequiredError()
  const response = await sessionFetch(`${FRAMATUBE}/api/v1/users/me/subscriptions/videos?start=0&count=20&sort=-publishedAt`, {
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
  })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error('Framatube subscriptions unavailable')
  const payload = record(await response.json())
  if (!Array.isArray(payload?.data)) throw new Error('Invalid Framatube subscriptions')
  const seen = new Set<string>()
  return payload.data.flatMap((entry) => {
    const item = videoItem(entry)
    if (!item || seen.has(item.id)) return []
    seen.add(item.id)
    return [item]
  })
}

async function plexHeaders(page: Parameters<LocalFeedReader>[0]['page']): Promise<Record<string, string>> {
  if (!page) throw new Error('Missing Plex session')
  const session = await page.evaluate((origin) => {
    if (location.origin !== origin) return null
    return { token: localStorage.getItem('myPlexAccessToken'), client: localStorage.getItem('clientID') }
  }, PLEX)
  if (!session?.token || !/^[A-Za-z0-9_-]{4,128}$/.test(session.token)
    || !session.client || !/^[A-Za-z0-9_-]{4,128}$/.test(session.client)) throw new FeedAuthRequiredError()
  return { accept: 'application/json', 'x-plex-token': session.token, 'x-plex-client-identifier': session.client }
}

function plexDiscoverCommand(read: (fetcher: typeof fetch, headers: Record<string, string>) => Promise<unknown>): FeedCommand {
  return {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: `${PLEX}/desktop/`,
    authStorage: { origin: PLEX, names: ['myPlexAccessToken'] },
    networkOrigins: ['https://plex.tv', 'https://luma.plex.tv'], maxRequests: 2,
    read: async ({ page, fetch }) => read(fetch, await plexHeaders(page)),
  }
}

const readPlexWatchlist: LocalFeedReader = async ({ page, fetch }) => {
  const headers = await plexHeaders(page)
  const url = new URL('/library/sections/watchlist/all', PLEX_DISCOVER)
  url.searchParams.set('sort', 'watchlistedAt:desc')
  url.searchParams.set('includeCollections', '1')
  url.searchParams.set('includeExternalMedia', '1')
  const response = await fetch(url, { headers: { ...headers,
    'x-plex-container-start': '0', 'x-plex-container-size': String(PLEX_WATCHLIST_LIMIT),
  } })
  if (response.status === 401) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error('Plex Watchlist unavailable')
  const payload = record(await response.json())
  const container = record(payload?.MediaContainer)
  const metadata = container?.size === 0 && container.Metadata === undefined ? [] : container?.Metadata
  if (!Array.isArray(metadata)) throw new Error('Invalid Plex Watchlist')
  const seen = new Set<string>()
  const watchlist = metadata.flatMap((value) => {
    const item = record(value)
    const id = item?.guid
    const type = item?.type
    const title = typeof item?.title === 'string' ? item.title.trim() : ''
    if (typeof id !== 'string' || (type !== 'movie' && type !== 'show') || !title || seen.has(id)
      || !new RegExp(`^plex://${type}/[a-f0-9]{24}$`).test(id)) return []
    const slug = typeof item?.slug === 'string' && /^[a-z0-9][a-z0-9-]{0,150}$/.test(item.slug) ? item.slug : undefined
    const summary = typeof item?.summary === 'string' ? item.summary.trim() : ''
    seen.add(id)
    return [{ id, title, ...(slug && { url: `https://watch.plex.tv/${type}/${slug}` }), ...(summary && { summary }) }]
  }).slice(0, PLEX_WATCHLIST_LIMIT)
  const history = await readPlexWatchHistory(fetch, headers, PLEX_WATCHLIST_LIMIT)
  return Array.from({ length: Math.max(watchlist.length, history.length) }, (_, index) =>
    [watchlist[index], history[index]].filter(item => item !== undefined)).flat()
}

const readOdyseeFollowing: LocalFeedReader = async ({ page, fetch }) => {
  if (!page) throw new Error('Missing Odysee session')
  let ids: readonly string[] | undefined
  for (let attempt = 0; attempt < 20; attempt++) {
    const state = await page.evaluate((origin) => {
      if (location.origin !== origin || location.pathname !== '/$/following') return null
      const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value)) : {}
      const store = object(Reflect.get(globalThis, 'store'))
      if (typeof store.getState !== 'function') return { kind: 'pending' }
      const state = object(Reflect.apply(store.getState, store, []))
      const auth = object(state.user)
      const user = object(auth.user)
      if (auth.authenticationIsPending || auth.userIsPending || !('has_verified_email' in user)) return { kind: 'pending' }
      if (user.has_verified_email !== true) return { kind: 'auth' }
      if (object(state.sync).prefsReady !== true) return { kind: 'pending' }
      const subscriptions = object(state.subscriptions).subscriptions
      if (!Array.isArray(subscriptions) || subscriptions.length > 2047) return null
      const ids = new Set<string>()
      for (const subscription of subscriptions) {
        const uri = object(subscription).uri
        const id = typeof uri === 'string' && /^lbry:\/\/@[^#/\\?\s]+#([0-9a-f]{40})$/.exec(uri)?.[1]
        if (!id) return null
        ids.add(id)
      }
      return { kind: 'ready', ids: [...ids] }
    }, ODYSEE)
    if (!state) throw new Error('Unrecognized Odysee Following state')
    if (state.kind === 'auth') throw new FeedAuthRequiredError()
    if (state.kind === 'ready' && state.ids) {
      ids = state.ids
      break
    }
    await page.sleep(0.25)
  }
  if (!ids) throw new Error('Odysee following preferences are unavailable')
  if (!ids.length) return []
  const channelIds = new Set(ids)
  const response = await fetch(`${ODYSEE_CLAIMS}/api/v1/proxy?m=claim_search`, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0', method: 'claim_search', id: 1,
      params: { channel_ids: ids, order_by: ['release_time'], claim_type: 'stream', page: 1, page_size: 20, no_totals: true },
    }),
  })
  if (!response.ok) throw new Error('Odysee Following claims unavailable')
  const result = record(record(await response.json())?.result)
  if (!Array.isArray(result?.items)) throw new Error('Invalid Odysee Following claims')
  const seen = new Set<string>()
  return result.items.flatMap((value) => {
    const claim = record(value)
    const id = claim?.claim_id
    const channelId = record(claim?.signing_channel)?.claim_id
    if (typeof id !== 'string' || !/^[0-9a-f]{40}$/.test(id) || typeof channelId !== 'string'
      || !channelIds.has(channelId) || seen.has(id)) return []
    const info = record(claim?.value)
    const title = typeof info?.title === 'string' ? info.title.trim() : ''
    const uri = typeof claim?.canonical_url === 'string' ? claim.canonical_url : ''
    const path = /^lbry:\/\/(@[^#\s/?\\%]+#[0-9a-f]{1,40}\/[^#\s/?\\%]+#[0-9a-f]{1,40})$/.exec(uri)?.[1]
    if (!title || !path) return []
    const url = new URL(path.replaceAll('#', ':'), ODYSEE).href
    seen.add(id)
    const content = typeof info?.description === 'string' ? info.description.trim() : ''
    return [{ id, title, url, ...(content && { content }) }]
  }).slice(0, 20)
}

/** Account-bound video subscriptions and watchlists. */
export const wave4D08Feeds: readonly OpenCliFeedDescriptor[] = [
  facebookRankedPosts,
  bilibiliOperations,
  gettrFollowing,
  meweAccount,
  threadsAccount,
  instagramPopularPosts,
  instagramReelsRecommendations,
  facebookWatchRecommendations,
  dailymotionRecommendations,
  lemonKeywordSearch,
  vkBrowserFeed,
  twitchOperations,
  twitchClipsFollowing,
  defineFeedSource('Niconico', NICONICO, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: `${NICONICO}/my/timeline`,
      authCookies: { url: NICO_TIMELINE, names: ['user_session'] },
      networkOrigins: [NICO_TIMELINE], maxRequests: NICO_TIMELINE_PAGES, read: readNicoFollowing,
    },
  }, { loginUrl: `${NICONICO}/my/timeline` }),
  defineFeedSource('YouTube Shorts', YOUTUBE, {
    F1: youtubeShortsRecommendations,
    F2: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: YOUTUBE_SUBSCRIPTIONS,
      authCookies: { url: YOUTUBE, names: [['SAPISID', '__Secure-1PAPISID', '__Secure-3PAPISID']] },
      read: readSubscribedShorts,
    },
  }, { loginUrl: `${YOUTUBE}/signin?next=%2Ffeed%2Fsubscriptions` }),
  defineFeedSource('LinkedIn', LINKEDIN, {
    F6: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: LINKEDIN_SAVED,
      authCookies: { url: LINKEDIN, names: ['li_at'] }, read: readLinkedInSaved,
    },
  }, { loginUrl: `${LINKEDIN}/login` }),
  defineFeedSource('PeerTube', FRAMATUBE, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: `${FRAMATUBE}/videos/subscriptions`,
      authStorage: { origin: FRAMATUBE, names: ['access_token'] }, read: readSubscriptions,
    },
  }, {
    loginUrl: `${FRAMATUBE}/login`,
  }),
  defineFeedSource('Odysee', ODYSEE, {
    F2: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: `${ODYSEE}/$/following`,
      authCookies: { url: ODYSEE, names: ['auth_token'] }, networkOrigins: [ODYSEE_CLAIMS], maxRequests: 1, read: readOdyseeFollowing,
    },
  }, { loginUrl: `${ODYSEE}/$/signup` }),
  defineFeedSource('Plex Discover', PLEX, {
    F1: plexDiscoverCommand(readPlexRecommendations),
    F2: plexDiscoverCommand(readPlexFollowingActivity),
    F6: {
      driver: 'local', browser: true, authentication: 'required', args: {}, origin: `${PLEX}/desktop/`,
      authStorage: { origin: PLEX, names: ['myPlexAccessToken'] },
      networkOrigins: [PLEX_DISCOVER, 'https://plex.tv', 'https://community.plex.tv'], maxRequests: 3, read: readPlexWatchlist,
    },
  }, { loginUrl: `${PLEX}/desktop/` }),
]
