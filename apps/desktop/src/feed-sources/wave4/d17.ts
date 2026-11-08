/** Desktop snapshots of content from followed social accounts. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { socialSession } from '../global-social-session.ts'
import { capture, date, decimal, json, list, record, text } from './d01-transport.ts'

const INSTAGRAM = 'https://www.instagram.com'
const TIKTOK = 'https://www.tiktok.com'
const LINKEDIN = 'https://www.linkedin.com'
const FOLLOWING = `${INSTAGRAM}/?variant=following`
const IG_LIMIT = 20
const TIKTOK_LIMIT = 20
const IG_MEMBERSHIP_PAGES = 2
const IG_APP_ID = '936619743392459'
const LINKEDIN_WINDOW = 25
const LINKEDIN_FEED_QUERY = 'voyagerFeedDashMainFeed.8a3a2fc70646e2b7462e79e23cee3935'
const LINKEDIN_CURATION_QUERY = 'voyagerSearchDashClusters.e438ab99259203e9c1cd3f358e217282'

async function instagramMembership(page: IPage, fetcher: typeof fetch): Promise<Set<string>> {
  const cookies = await page.getCookies({ url: INSTAGRAM })
  const owner = cookies.find(cookie => cookie.name === 'ds_user_id')?.value
  const csrf = cookies.find(cookie => cookie.name === 'csrftoken')?.value
  if (!owner || !decimal(owner) || !csrf || !/^[A-Za-z0-9_-]{1,128}$/.test(csrf)) throw new FeedAuthRequiredError()
  const members = new Set<string>()
  const cursors = new Set<string>()
  let cursor = ''
  for (let index = 0; index < IG_MEMBERSHIP_PAGES; index++) {
    const url = new URL(`/api/v1/friendships/${owner}/following/`, INSTAGRAM)
    url.searchParams.set('count', '100')
    if (cursor) url.searchParams.set('max_id', cursor)
    const result = await json(fetcher, url, 'Instagram following', {
      headers: { accept: 'application/json', 'x-ig-app-id': IG_APP_ID, 'x-csrftoken': csrf },
    })
    if (result.message === 'login_required' || result.message === 'challenge_required') throw new FeedAuthRequiredError()
    if (result.status !== 'ok') throw new Error('Instagram following unavailable')
    const users = list(result.users, 'Instagram following')
    for (const item of users) {
      const handle = text(record(item).username).toLowerCase()
      if (!/^[a-z0-9._]{1,30}$/.test(handle)) throw new Error('Invalid Instagram following identity')
      members.add(handle)
    }
    cursor = text(result.next_max_id)
    if (!cursor) {
      if (result.has_more === true || result.big_list === true) throw new Error('Missing Instagram following cursor')
      return members
    }
    if (cursor.length > 256 || cursors.has(cursor) || users.length === 0) throw new Error('Invalid Instagram following cursor')
    cursors.add(cursor)
  }
  throw new Error('Instagram following exceeds the supported membership window')
}

function instagramFollowing(onlyReels: boolean): LocalFeedReader {
  return async ({ page, sessionFetch }) => {
    if (!page || !sessionFetch) throw new Error('Missing Instagram session transport')
    const members = await instagramMembership(page, sessionFetch)
    if (members.size === 0) return []
    const result: unknown = await page.evaluate(({ origin, members, limit, onlyReels }) => {
      if (location.origin !== origin || /^\/(?:accounts\/login|challenge)(?:\/|$)/.test(location.pathname)) return { auth: false }
      if (location.pathname !== '/' || new URL(location.href).searchParams.get('variant') !== 'following') return null
      const main = document.querySelector('main, [role="main"]')
      if (!main) return null
      const people = new Set(members)
      const articles = main.querySelectorAll('article')
      const rows = []
      for (const card of articles) {
        if (rows.length >= limit) break
        const authorLink = card.querySelector<HTMLAnchorElement>('header a[href], [role="heading"] a[href]')
        const authorUrl = authorLink && URL.parse(authorLink.href)
        const author = authorUrl?.origin === origin && /^\/([A-Za-z0-9._]{1,30})\/$/.exec(authorUrl.pathname)?.[1]
        if (!author || !people.has(author.toLowerCase())) continue
        const time = card.querySelector('time[datetime]')
        const link = time?.closest<HTMLAnchorElement>('a[href]')
        const postUrl = link && URL.parse(link.href)
        const match = postUrl?.origin === origin && /^\/(p|reel)\/([A-Za-z0-9_-]{4,30})\/?$/.exec(postUrl.pathname)
        if (!match || (onlyReels && match[1] !== 'reel')) continue
        const id = match[2]
        const caption = card.querySelector<HTMLElement>('h1[dir="auto"]')?.textContent.trim().slice(0, 3000)
        rows.push({
          id, title: caption?.slice(0, 512) || '@' + author, url: `${origin}/${match[1]}/${id}/`,
          content: caption, publishedAt: time?.getAttribute('datetime')?.slice(0, 64),
        })
      }
      return { rows, articles: articles.length }
    }, { origin: INSTAGRAM, members: [...members], limit: IG_LIMIT, onlyReels })
    const payload = record(result)
    if (payload.auth === false) throw new FeedAuthRequiredError()
    const items = list(payload.rows, 'Instagram Following articles')
    if (!payload.articles) throw new Error('Instagram Following articles unavailable')
    const dedup = new Set<string>()
    return items.flatMap((value) => {
      const row = record(value)
      const id = text(row.id)
      if (!/^[A-Za-z0-9_-]{4,30}$/.test(id) || dedup.has(id)) return []
      dedup.add(id)
      return [row]
    })
  }
}

function instagramAuthor(onlyReels: boolean): FeedCommand {
  const handle = '(?=[A-Za-z0-9._]*[A-Za-z0-9_])[A-Za-z0-9._]{1,30}'
  return {
    driver: 'local', browser: true, ...socialSession.instagram, origin: INSTAGRAM, args: {},
    parameters: [{ name: 'username', required: true }],
    input: { kind: 'account', argument: 'username', pattern: handle },
    async read({ args, sessionFetch }) {
      const username = text(args.username).toLowerCase()
      if (!new RegExp(`^${handle}$`).test(username)) throw new Error('Invalid Instagram creator')
      const url = new URL(`/api/v1/feed/user/${username}/username/`, INSTAGRAM)
      url.searchParams.set('count', String(IG_LIMIT))
      const result = await json(sessionFetch, url, 'Instagram creator posts', {
        headers: { accept: 'application/json', 'x-ig-app-id': IG_APP_ID },
      })
      if (result.message === 'login_required' || result.message === 'challenge_required') throw new FeedAuthRequiredError()
      if (result.status !== 'ok') throw new Error('Instagram creator posts unavailable')
      const seen = new Set<string>()
      return list(result.items, 'Instagram creator posts').flatMap((value) => {
        const media = record(value)
        const id = text(media.code)
        const reel = media.product_type === 'clips' && media.media_type === 2
        if (!/^[A-Za-z0-9_-]{4,30}$/.test(id) || text(record(media.user).username).toLowerCase() !== username
          || seen.has(id) || (onlyReels && !reel)) return []
        seen.add(id)
        const content = text(record(media.caption).text)
        const publishedAt = date(media.taken_at, 1000)
        return [{ id, title: content.slice(0, 512) || `@${username}`, url: `${INSTAGRAM}/${reel ? 'reel' : 'p'}/${id}/`,
          ...(content && { content }), ...(publishedAt && { publishedAt }) }]
      }).slice(0, IG_LIMIT)
    },
  }
}

async function tiktokAuthPage(page: IPage): Promise<boolean> {
  return page.evaluate(origin => location.origin === origin && /^\/login(?:\/|$)/.test(location.pathname), TIKTOK)
}

const tiktokFollowing: LocalFeedReader = async ({ page }) => {
  const result = await capture(page, {
    origin: TIKTOK, path: '/api/following/item_list/', method: 'GET',
  }, browser => browser.goto(`${TIKTOK}/following`), tiktokAuthPage)
  return tiktokVideos(result, 'TikTok Following videos')
}

function tiktokVideos(result: Record<string, unknown>, label: string) {
  if (result.statusCode !== 0) throw new Error(`${label} unavailable`)
  const seen = new Set<string>()
  return list(result.itemList, label).flatMap((value) => {
    const item = record(value)
    const id = decimal(item.id)
    const author = text(record(item.author).uniqueId)
    const body = text(item.desc)
    if (!id || !/^[A-Za-z0-9._]{1,32}$/.test(author) || !Object.keys(record(item.video)).length
      || seen.has(id) || item.isAd === true) return []
    const publishedAt = date(item.createTime, 1000)
    seen.add(id)
    return [{ id, title: body || `@${author}`, url: `${TIKTOK}/@${author}/video/${id}`, ...(body && { content: body }), ...(publishedAt && { publishedAt }) }]
  }).slice(0, TIKTOK_LIMIT)
}

const tiktokForYou: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Missing TikTok account page')
  const result = record(await page.evaluate((origin) => {
    if (location.origin !== origin || location.pathname === '/login') return { auth: false }
    if (!['/', '/foryou', '/foryou/'].includes(location.pathname)) return null
    const raw = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__')?.textContent
    if (!raw) return null
    const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object'
      ? value as Record<string, unknown> : {}
    const scope = object(object(JSON.parse(raw)).__DEFAULT_SCOPE__)
    const context = object(scope['webapp.user-context'])
    const handle = object(context.user).uniqueId ?? object(object(scope['webapp.app-context']).user).uniqueId
    const signedIn = context.isLoggedIn === true || document.querySelector('[data-e2e="nav-profile"], [data-e2e="profile-icon"]')
    if (context.isLoggedIn === false || !signedIn || typeof handle !== 'string' || !/^[A-Za-z0-9_.]{2,24}$/.test(handle)) {
      return { auth: false }
    }
    return { feed: scope['webapp.foryou.video'] }
  }, TIKTOK))
  if (result.auth === false) throw new FeedAuthRequiredError()
  return tiktokVideos(record(result.feed), 'TikTok For You videos')
}

const tiktokFavorites: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Missing TikTok session')
  let owner: string | undefined
  let selected = false
  for (let attempt = 0; attempt < 24; attempt++) {
    const result = await page.evaluate(({ origin, owner, selected, limit }) => {
      if (location.origin !== origin) return { kind: 'unavailable' }
      if (/^\/login(?:\/|$)/.test(location.pathname)) return { kind: 'sign-in' }
      const raw = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__')?.textContent
      if (!raw) return { kind: 'loading' }
      const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value)) : {}
      const scope = object(object(JSON.parse(raw)).__DEFAULT_SCOPE__)
      const context = object(scope['webapp.user-context'])
      if (context.isLoggedIn === false) return { kind: 'sign-in' }
      const appContext = object(scope['webapp.app-context'])
      const handle = object(context.user).uniqueId ?? object(appContext.user).uniqueId
      const marker = document.querySelector('[data-e2e="nav-profile"], [data-e2e="profile-icon"]')
      if (typeof handle !== 'string' || !/^[A-Za-z0-9_.]{2,24}$/.test(handle)
        || (context.isLoggedIn !== true && !marker)) return { kind: 'loading' }
      if (!owner) return { kind: 'owner', handle }
      if (owner !== handle || location.pathname.replace(/\/$/, '').toLowerCase() !== `/@${owner.toLowerCase()}`) {
        return { kind: 'unavailable' }
      }
      const profile = document.querySelector('[data-e2e="user-page"]')
      if (!profile) return { kind: 'loading' }
      const visible = (node: Element) => !node.closest('[hidden], [aria-hidden="true"]') && getComputedStyle(node).display !== 'none'
      const tabs = Array.from(profile.querySelectorAll<HTMLElement>(
        '[data-e2e="favorites-tab"], [data-e2e="user-favorites-tab"], [data-e2e="user-tab-favorites"], [role="tab"][class*="--PFavorite"]',
      )).filter(visible)
      const tab = tabs[0]
      if (tabs.length !== 1 || !tab) return { kind: 'loading' }
      if (tab.getAttribute('aria-selected') !== 'true' && !selected) {
        tab.click()
        return { kind: 'selected' }
      }
      if (tab.getAttribute('aria-selected') !== 'true') return { kind: 'loading' }
      const panelId = tab.getAttribute('aria-controls')
      const panel = panelId && document.getElementById(panelId)
      const favorites = panel && profile.contains(panel) && panel.getAttribute('role') === 'tabpanel' && visible(panel) ? panel
        : Array.from(profile.querySelectorAll('[data-e2e="user-favorites-item-list"], [data-e2e="favorite-video-list"]')).find(visible)
      const items = new Map<string, { id: string; url: string; title: string }>()
      for (const anchor of favorites?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? []) {
        const url = URL.parse(anchor.href)
        const match = url?.origin === origin && !url.username && !url.password
          ? /^\/@([A-Za-z0-9_.]{2,24})\/(?:video|photo)\/([1-9][0-9]{11,24})\/?$/.exec(url.pathname) : null
        const id = match?.[2]
        const author = match?.[1]
        if (!id || !author || !url || items.has(id)) continue
        const title = (anchor.getAttribute('aria-label') || anchor.getAttribute('title') || anchor.querySelector('img')?.alt
          || anchor.textContent || `@${author}`).trim()
        items.set(id, { id, url: origin + url.pathname, title: title.slice(0, 512) || `@${author}` })
        if (items.size === limit) break
      }
      if (items.size) return { kind: 'ready', items: [...items.values()] }
      const layout = tab.closest('[class*="--DivShareLayoutMain"]')
      const empty = Array.from((favorites ?? layout)?.querySelectorAll('[class*="--DivErrorContainer"], [data-e2e="favorite-empty"]') ?? [])
        .find(node => visible(node) && /^(?:No favorite videos yet|No favorites yet|暂无收藏|还没有收藏的视频)[.!。]?$/i.test(node.textContent.trim()))
      return empty ? { kind: 'ready', items: [] } : { kind: 'loading' }
    }, { origin: TIKTOK, owner, selected, limit: TIKTOK_LIMIT })
    if (result.kind === 'owner' && result.handle) {
      owner = result.handle
      await page.goto(`${TIKTOK}/@${owner}`)
    } else if (result.kind === 'selected') selected = true
    else if (result.kind === 'sign-in') throw new FeedAuthRequiredError()
    else if (result.kind === 'ready') return result.items
    else if (result.kind === 'unavailable') break
    await page.sleep(0.25)
  }
  throw new Error('TikTok Favorites unavailable')
}

const tiktokLiveFollowing: LocalFeedReader = async ({ page }) => {
  const result = await capture(page, {
    origin: 'https://webcast.tiktok.com', alternateOrigins: ['https://webcast.us.tiktok.com'],
    path: '/webcast/feed/', method: 'GET',
    matches: url => url.searchParams.get('channel_id') === '88' && url.searchParams.get('req_from') === 'live_mt_pc_web_follow_tab_refresh',
  }, browser => browser.goto(`${TIKTOK}/live/following`), tiktokAuthPage)
  if (result.status_code !== 0) throw new Error('TikTok LIVE Following unavailable')
  const seen = new Set<string>()
  return list(result.data, 'TikTok LIVE Following rooms').flatMap((value) => {
    const room = record(record(value).data)
    const id = decimal(room.id_str)
    const owner = record(room.owner)
    const handle = text(owner.display_id)
    const title = text(room.title) || text(owner.nickname)
    if (!id || !title || !/^[A-Za-z0-9._]{1,32}$/.test(handle) || seen.has(id)) return []
    seen.add(id)
    return [{ id, title, url: `${TIKTOK}/@${handle}/live` }]
  }).slice(0, TIKTOK_LIMIT)
}

type LinkedInFacet = 'PEOPLE_FOLLOW' | 'FOLLOWERS'

function linkedinPath(queryId: string, variables: string, queryName?: string): URL {
  return new URL(`/voyager/api/graphql?variables=${variables}&queryId=${queryId}${queryName ? '&queryName=' + queryName : ''}`, LINKEDIN)
}

function linkedinFacet(result: Record<string, unknown>, facet: LinkedInFacet): Set<string> {
  const envelope = record(result.data)
  const collection = record(record(envelope.data).searchDashClustersByAll)
  if (Array.isArray(envelope.errors) && envelope.errors.length > 0) throw new Error('LinkedIn curation request rejected')
  const clusters = list(collection.elements, 'LinkedIn curation results')
  const references = new Set<string>()
  for (const value of clusters) {
    for (const entry of list(record(value).items, 'LinkedIn curation cluster')) {
      const urn = text(record(record(entry).item)['*entityResult'])
      if (urn) references.add(urn)
    }
  }
  const included = Array.isArray(result.included) ? result.included.map(record) : []
  const states = new Set(included.filter(entity => entity.$type === 'com.linkedin.voyager.dash.feed.FollowingState' && entity.following === true)
    .map(entity => text(entity.entityUrn).replace(/^urn:li:fsd_followingState:/, '')))
  const members = new Set<string>()
  for (const entity of included) {
    const urn = text(entity.entityUrn)
    const profile = /^urn:li:fsd_entityResultViewModel:\((urn:li:fsd_(?:profile|company):[A-Za-z0-9_-]+),MYNETWORK_CURATION_HUB,/
      .exec(urn)?.[1]
    if (!profile || !references.has(urn) || (facet === 'FOLLOWERS' && !states.has(profile))) continue
    const tracking = text(entity.trackingUrn)
    if (/^urn:li:(?:member|company|organization):[1-9][0-9]*$/.test(tracking)) members.add(tracking)
    members.add(profile)
  }
  return members
}

const linkedinFollowing: LocalFeedReader = async ({ page, sessionFetch }) => {
  if (!page || !sessionFetch) throw new Error('Missing LinkedIn session transport')
  const cookies = await page.getCookies({ url: LINKEDIN })
  const csrf = cookies.find(cookie => cookie.name === 'JSESSIONID')?.value.replace(/^"|"$/g, '')
  if (!csrf || !/^ajax:[0-9]{1,24}$/.test(csrf)) throw new FeedAuthRequiredError()
  const facets: readonly LinkedInFacet[] = ['PEOPLE_FOLLOW', 'FOLLOWERS']
  const members = new Set<string>()
  for (const facet of facets) {
    const variables = `(start:0,count:${LINKEDIN_WINDOW},origin:CurationHub,query:(flagshipSearchIntent:MYNETWORK_CURATION_HUB,includeFiltersInResponse:true,queryParameters:List((key:resultType,value:List(${facet})))))`
    const result = await json(sessionFetch, linkedinPath(LINKEDIN_CURATION_QUERY, variables), 'LinkedIn following identities', {
      headers: { 'csrf-token': csrf, 'x-restli-protocol-version': '2.0.0', accept: 'application/vnd.linkedin.normalized+json+2.1' },
    })
    for (const member of linkedinFacet(result, facet)) members.add(member)
  }
  const url = linkedinPath(LINKEDIN_FEED_QUERY, `(start:0,count:${LINKEDIN_WINDOW},sortOrder:REV_CHRON)`, 'MainFeed')
  const feed = await json(sessionFetch, url, 'LinkedIn recent posts', {
    headers: { 'csrf-token': csrf, 'x-restli-protocol-version': '2.0.0', 'x-li-graphql-pegasus-client': 'true', accept: 'application/json' },
  })
  if (Array.isArray(feed.errors) && feed.errors.length > 0) throw new Error('LinkedIn recent posts request rejected')
  const collection = record(record(feed.data).feedDashMainFeedByMainFeed)
  const seen = new Set<string>()
  return list(collection.elements, 'LinkedIn recent posts').flatMap((value) => {
    const post = record(value)
    const video = record(record(post.content).largeSingleVideoComponent)
    const actor = record(post.actor ?? video.actor)
    const urn = text(record(post.socialDetail).threadUrn) || text(record(post.metadata).backendUrn)
    if (!/^urn:li:(?:activity|ugcPost|share):[1-9][0-9]{0,24}$/.test(urn) || seen.has(urn)
      || !members.has(text(actor.backendUrn))) return []
    const content = text(record(record(post.commentary).text).text) || text(record(video.commentary).text)
    const title = content || text(record(actor.name).text)
    if (!title) return []
    seen.add(urn)
    return [{ id: urn, title, url: `${LINKEDIN}/feed/update/${urn}/`, ...(content && { content }) }]
  })
}

function instagramCommand(onlyReels: boolean): FeedCommand {
  return {
    driver: 'local', browser: true, ...socialSession.instagram, args: {}, origin: FOLLOWING,
    maxRequests: IG_MEMBERSHIP_PAGES, read: instagramFollowing(onlyReels),
  }
}

function tiktokCommand(read: LocalFeedReader): FeedCommand {
  return {
    driver: 'local', browser: true, ...socialSession.tiktok, args: {}, read,
  }
}

/** Following feeds backed by current platform pages and response contracts. */
export const wave4D17Feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('Instagram', INSTAGRAM, { F2: instagramCommand(false), F5: instagramAuthor(false) }, { loginUrl: `${INSTAGRAM}/accounts/login/` }),
  defineFeedSource('Instagram Reels', INSTAGRAM, { F2: instagramCommand(true), F5: instagramAuthor(true) }, { loginUrl: `${INSTAGRAM}/accounts/login/` }),
  defineFeedSource('TikTok', TIKTOK, {
    F1: { ...tiktokCommand(tiktokForYou), origin: `${TIKTOK}/foryou` },
    F2: tiktokCommand(tiktokFollowing),
    F6: { ...tiktokCommand(tiktokFavorites), origin: TIKTOK },
  }, { loginUrl: `${TIKTOK}/login` }),
  defineFeedSource('TikTok Live', TIKTOK, { F2: tiktokCommand(tiktokLiveFollowing) }, { loginUrl: `${TIKTOK}/login` }),
  defineFeedSource('LinkedIn', LINKEDIN, {
    F2: {
      driver: 'local', browser: true, ...socialSession.linkedin, args: {}, origin: `${LINKEDIN}/feed/`,
      maxRequests: 3, read: linkedinFollowing,
    },
  }, { loginUrl: `${LINKEDIN}/login` }),
]
