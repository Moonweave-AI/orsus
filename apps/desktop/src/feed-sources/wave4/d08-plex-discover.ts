/** Personalized shelves and followed-account activities from Plex Discover. */
import { FeedAuthRequiredError } from '../../feed-descriptor.ts'
import { record, text } from './d01-transport.ts'

const ACCOUNT = 'https://plex.tv'
const LUMA = 'https://luma.plex.tv'
const WATCH = 'https://watch.plex.tv'
const ACTOR = /^[A-Za-z0-9_-]{8,128}$/
const MEDIA = /^tv\.plex\.provider\.discover-([0-9a-f]{24})$/
const MEDIA_PATH = /^\/(movie|show)\/[a-z0-9-]{1,160}$/
const EVENT = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

async function json(fetcher: typeof fetch, target: string, headers: Record<string, string>) {
  const response = await fetcher(target, { headers })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error('Plex Discover response unavailable')
  return record(await response.json())
}

async function ownerScreen(fetcher: typeof fetch, headers: Record<string, string>, screen: 'activity' | 'trending') {
  const account = await json(fetcher, `${ACCOUNT}/api/v2/user`, headers)
  const owner = text(account.uuid)
  if (!ACTOR.test(owner) || account.anonymous === true || account.guest === true) throw new FeedAuthRequiredError()
  const response = await json(fetcher, `${LUMA}/api/screen/discover/${screen}`, {
    ...headers, 'x-plex-product': 'Plex Web', 'x-plex-platform': 'Web', 'x-plex-language': 'en',
  })
  return { owner, response }
}

/** Read the personalized Discover shelf based on the connected account's streaming services.
 * @param fetcher - Guarded transport to the fixed Plex identity and Luma service origins.
 * @param headers - Connected Plex account token and client identifier headers.
 * @returns The provider's recommended media in displayed order. An absent shelf rejects the read.
 */
export async function readPlexRecommendations(fetcher: typeof fetch, headers: Record<string, string>) {
  const { response } = await ownerScreen(fetcher, headers, 'trending')
  const content = record(response.ui).content
  if (response._screen !== 'Stack' || !Array.isArray(content)) throw new Error('Invalid Plex Discover recommendations')
  const shelves = content.map(record).filter(shelf => shelf._component === 'TileScroller'
    && text(shelf.title).toLowerCase() === 'recommended on your services'
    && /^tv\.plex\.provider\.discover-home\.[A-Za-z0-9_.-]{1,100}$/.test(text(shelf.id))
    && record(record(shelf.metrics).impression).page === 'discover.trending')
  const shelf = shelves[0]
  const group = text(shelf?.metricsID)
  const rows = shelf?.content
  if (shelves.length !== 1 || !group || !Array.isArray(rows)) throw new Error('Plex account recommendation shelf unavailable')
  const seen = new Set<string>()
  return rows.flatMap((value) => {
    const tile = record(value)
    const id = MEDIA.exec(text(tile.id))?.[1]
    const url = URL.parse(text(record(tile.link).url), WATCH)
    const type = url && MEDIA_PATH.exec(url.pathname)?.[1]
    const item = record(record(tile.metrics).impression)
    const title = text(tile.label).slice(0, 512)
    if (tile._component !== 'ArtworkTile' || !id || seen.has(id) || !title || !url || url.origin !== WATCH
      || url.username || url.password || !type || item.itemId !== id || item.itemType !== type
      || item.groupId !== group
      || (Array.isArray(tile.actions) && tile.actions.some(action => record(action).id === 'clickTracker'))) return []
    seen.add(id)
    return [{ id: `plex://${type}/${id}`, title, url: WATCH + url.pathname }]
  }).slice(0, 20)
}

/** Read the first Activity Feed page with the connected Plex account's original token.
 * @param fetcher - Guarded transport to the fixed Plex identity and Luma service origins.
 * @param headers - Connected Plex account token and client identifier headers.
 * @returns Up to 20 activities whose author is explicitly marked as followed by the viewer.
 */
export async function readPlexFollowingActivity(fetcher: typeof fetch, headers: Record<string, string>) {
  const { owner, response } = await ownerScreen(fetcher, headers, 'activity')
  const ui = record(response.ui)
  if (response._screen !== 'Custom' || !Array.isArray(ui.content)) {
    throw new Error('Invalid Plex Activity Feed')
  }
  if (ui.zeroState !== undefined && ui.zeroState !== null
    && (ui.content.length !== 0 || record(record(ui.zeroState).content)._id !== 'activityFeedSuggestions')) {
    throw new Error('Invalid Plex Activity Feed empty state')
  }
  const seen = new Set<string>()
  return ui.content.flatMap((value) => {
    const card = record(value)
    const id = text(card.id)
    const data = record(card.data)
    const author = text(data.userId)
    const eventLink = record(card.link)
    const properties = record(record(record(eventLink.metrics).click).properties)
    if (card._component !== 'ActivityCard' || !EVENT.test(id) || seen.has(id)
      || !ACTOR.test(author) || author === owner || properties.activityId !== id
      || properties.page !== 'activityFeed' || properties.following !== true || properties.scenario === 'promotedActivityZeroState') return []
    const url = URL.parse(text(eventLink.url), WATCH)
    const profile = URL.parse(text(record(record(card.avatar).link).url), WATCH)
    const handle = profile?.origin === WATCH && /^\/u\/([A-Za-z0-9._-]{1,80})$/.exec(profile.pathname)?.[1]
    const review = handle && url?.pathname.endsWith('/review/' + handle)
      && /^\/(?:movie|show)\/[a-z0-9-]{1,160}\/review\/[A-Za-z0-9._-]{1,80}$/.test(url.pathname)
    const canonical = url?.origin === WATCH && !url.username && !url.password && (url.pathname === `/discover/activity/${id}` || review)
    const actorAction = text(card.title)
    const media = text(card.subtitle)
    if (!canonical || !actorAction || !media) return []
    const content = text(record(card.message).content).slice(0, 8000)
    seen.add(id)
    return [{ id, title: `${actorAction} ${media}`.slice(0, 512), url: WATCH + url.pathname, ...(content && { content }) }]
  }).slice(0, 20)
}
