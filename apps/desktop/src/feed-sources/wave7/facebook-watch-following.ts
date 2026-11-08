/** Facebook Watch's native Latest Videos view for the account's Watchlist. */
import { defineFeedSource, FeedAuthRequiredError, FeedUnavailableError } from '../../feed-descriptor.ts'
import { record, text } from '../wave4/d01-transport.ts'
import { metaPageActor, readMetaTab } from '../wave4/d08-meta-relay.ts'

const FACEBOOK = 'https://www.facebook.com'
const LATEST = FACEBOOK + '/watch/latest/'
const OPERATION = 'CometVideoHomeLatestRootQuery'
const DOCUMENT = '28940174132306808'
const REELS_PROVIDER = '__relay_internal__pv__FBReelsIFUTileContent_reelsIFUPlayOnHoverrelayprovider'
const ID = /^[1-9]\d{0,24}$/
const probe = metaPageActor(FACEBOOK, '^/(?:login(?:\\.php)?|checkpoint)(?:/|$)')

function initialVariables(value: unknown): boolean {
  const args = record(value)
  return typeof args.scale === 'number' && Number.isFinite(args.scale) && args.scale > 0
    && (args.useDefaultActor === undefined || args.useDefaultActor === false)
    && (args[REELS_PROVIDER] === undefined || typeof args[REELS_PROVIDER] === 'boolean')
    && Object.keys(args).every(key => ['scale', 'useDefaultActor', REELS_PROVIDER].includes(key))
}

function nativeVideoUrl(value: unknown, id: string): string | undefined {
  const url = typeof value === 'string' && URL.parse(value)
  if (!url || url.origin !== FACEBOOK || url.username || url.password) return undefined
  if (/^\/watch\/?$/.test(url.pathname)) {
    return url.searchParams.getAll('v').length === 1 && url.searchParams.get('v') === id
      ? `${FACEBOOK}/watch/?v=${id}` : undefined
  }
  return (new RegExp(`^/(?:[A-Za-z0-9_.-]+/)?videos/${id}/?$`).test(url.pathname)
    || new RegExp(`^/reel/${id}/?$`).test(url.pathname)) ? FACEBOOK + url.pathname : undefined
}

function watchlistVideos(value: unknown, actor: string) {
  const root = record(record(value).video_home_section)
  const renderer = record(root.section_renderer)
  if (typeof root.id !== 'string' || !root.id
    || renderer.__typename !== 'VideoHomeWWWLatestVideosSectionRenderer') return undefined
  const section = record(renderer.section)
  const connection = record(section.section_components)
  const page = record(connection.page_info)
  if (typeof section.id !== 'string' || !section.id || !Array.isArray(connection.edges)
    || connection.edges.length > 12 || typeof page.has_next_page !== 'boolean'
    || page.has_next_page && (typeof page.end_cursor !== 'string' || !page.end_cursor)) {
    throw new FeedUnavailableError('Facebook Watchlist videos are unavailable')
  }
  const seen = new Set<string>()
  const items = connection.edges.flatMap((value) => {
    const component = record(record(value).node)
    const story = record(component.feed_unit)
    const attachments = story.attachments
    if (component.__typename !== 'VideoHomeFeedUnitSectionComponent' || story.__typename !== 'Story'
      || !Array.isArray(attachments)) return []
    const video = record(record(attachments[0]).media)
    if (video.__typename !== 'Video') return []
    const viewer = record(record(video.feedback).viewer_actor)
    if (viewer.id !== actor || viewer.__typename === 'LoggedOutUser') throw new FeedAuthRequiredError()
    const id = text(video.id)
    const owner = record(video.owner)
    const url = nativeVideoUrl(video.canonical_uri_with_fallback, id)
    const caption = text(record(video.savable_description).text)
    const title = text(video.name) || caption.split(/\r?\n/, 1)[0] || text(owner.name)
    if (!ID.test(id) || !ID.test(text(owner.id)) || !url || !title) {
      throw new FeedUnavailableError('Facebook Watchlist returned an unidentified video')
    }
    if (seen.has(id)) return []
    seen.add(id)
    const published = video.publish_time
    const publishedAt = typeof published === 'number' && Number.isSafeInteger(published) && published > 0 && published < 1e10
      ? new Date(published * 1000).toISOString() : undefined
    return [{ id, title, url, summary: caption || text(owner.name), ...(publishedAt && { publishedAt }) }]
  })
  if (connection.edges.length && !items.length || !connection.edges.length && page.has_next_page) {
    throw new FeedUnavailableError('Facebook Watchlist contains no readable videos in the current view')
  }
  return items
}

/** The current first page of videos in the signed-in account's native Watchlist; retained reads contain captions only. */
export const facebookWatchFollowingFeed = defineFeedSource('Facebook Watch', FACEBOOK, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: FACEBOOK, authPage: probe,
    read: ({ page }) => readMetaTab(page, probe, {
      url: LATEST, operation: OPERATION, documentId: DOCUMENT, matchesVariables: initialVariables,
      parse: watchlistVideos, unavailableWhenMissing: true,
    }),
  },
}, { loginUrl: FACEBOOK + '/login/' })
