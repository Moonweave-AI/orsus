/** The signed-in Instagram Reels recommendation connection. */
import { defineFeedSource } from '../../feed-descriptor.ts'
import { record, text } from './d01-transport.ts'
import { instagramPostDetail } from './d08-instagram-detail.ts'
import { instagramPopularReels } from './d08-instagram-popular.ts'
import { metaPageActor, readMetaTab } from './d08-meta-relay.ts'

const INSTAGRAM = 'https://www.instagram.com'
const OPERATION = 'PolarisClipsHomeRootQuery'
const LIMIT = 20

const instagramActor = metaPageActor(INSTAGRAM, '^/(?:accounts/login|challenge|checkpoint)(?:/|$)')

function reels(value: unknown) {
  const connection = record(record(value).xdt_api__v1__clips__home__connection_v2)
  if (!Array.isArray(connection.edges)) return undefined
  const items = new Map<string, { id: string; title: string; url: string; publishedAt?: string; content?: string }>()
  for (const edge of connection.edges) {
    const media = record(record(record(edge).node).media)
    const id = text(media.code)
    const author = text(record(media.user).username)
    if (media.product_type !== 'clips' || media.media_type !== 2 || !/^[A-Za-z0-9_-]{4,30}$/.test(id)
      || !/^[A-Za-z0-9._]{1,30}$/.test(author) || items.has(id)) continue
    const content = text(record(media.caption).text).slice(0, 8000)
    const title = content.split(/\r?\n/, 1)[0]?.slice(0, 512) || '@' + author
    const timestamp = media.taken_at
    const publishedAt = typeof timestamp === 'number' && Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp < 1e10
      ? new Date(timestamp * 1000).toISOString() : undefined
    items.set(id, { id, title, url: `${INSTAGRAM}/reel/${id}/`, ...(publishedAt && { publishedAt }), ...(content && { content }) })
    if (items.size === LIMIT) break
  }
  if (!items.size && connection.edges.length) throw new Error('Unrecognized Instagram Reels items')
  return [...items.values()]
}

function reelsVariables(value: unknown): boolean {
  const variables = record(value)
  const data = record(variables.data)
  return data.container_module === 'clips_tab_desktop_page' && data.chaining_media_id == null
    && variables.after == null && variables.before == null
}

/** The signed-in Reels tab and public Popular Reels for a selected topic. */
export const instagramReelsRecommendations = defineFeedSource('Instagram Reels', INSTAGRAM, {
  F1: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: INSTAGRAM, authPage: instagramActor,
    read: ({ page }) => readMetaTab(page, instagramActor, {
      url: INSTAGRAM + '/reels/', operation: OPERATION, matchesVariables: reelsVariables, parse: reels,
    }),
  },
  F4: instagramPopularReels,
}, { loginUrl: INSTAGRAM + '/accounts/login/', detail: instagramPostDetail(true) })

/** Public Instagram Popular topic results and captions for public posts and Reels. */
export const instagramPopularPosts = defineFeedSource('Instagram', INSTAGRAM, { F4: instagramPopularReels }, {
  detail: instagramPostDetail(false),
})
