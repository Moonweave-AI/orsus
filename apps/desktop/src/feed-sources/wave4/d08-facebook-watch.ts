/** Facebook Watch recommendations in the provider's current Reels tab. */
import { defineFeedSource, FeedAuthRequiredError } from '../../feed-descriptor.ts'
import { record, text } from './d01-transport.ts'
import { metaPageActor, readMetaTab } from './d08-meta-relay.ts'

const FACEBOOK = 'https://www.facebook.com'
const actor = metaPageActor(FACEBOOK, '^/(?:login(?:\\.php)?|checkpoint)(?:/|$)')
const ID = /^[1-9]\d{0,24}$/

function fromBookmark(value: unknown): boolean {
  const args = record(value)
  return args.referral_source === 'fb_shorts_bookmark' && args.surface_type === 'FEED_VIDEO_DEEP_DIVE'
    && args.initial_node_id === '' && (args.root_video_id == null || args.root_video_id === '')
    && args.page_id === '' && Array.isArray(args.group_id_list) && args.group_id_list.length === 0
    && args.shouldIncludeInitialNodeFetch === false && args.shouldShowReelsForPage === false
}

function recommendedVideos(value: unknown, viewerId: string) {
  const viewer = record(record(value).viewer)
  const account = record(viewer.actor)
  const edges = record(viewer.lasso_blue_feed).edges
  if (!Array.isArray(edges)) return undefined
  if (account.id !== viewerId || account.__typename === 'LoggedOutUser') throw new FeedAuthRequiredError()
  const seen = new Set<string>()
  return edges.flatMap((value) => {
    const story = record(record(value).node)
    const short = record(story.short_form_video_context)
    const video = record(short.video)
    const id = text(video.id)
    const url = URL.parse(text(short.shareable_url))
    if (story.__typename !== 'Story' || story.sponsored_data != null || video.__typename !== 'Video' || !ID.test(id)
      || seen.has(id) || url?.origin !== FACEBOOK || url.username || url.password
      || !new RegExp(`^/reel/${id}/?$`).test(url.pathname)) return []
    const content = text(record(story.message).text).slice(0, 8000)
    const title = content.split(/\r?\n/, 1)[0]?.slice(0, 512) || text(record(short.video_owner).name).slice(0, 512)
    if (!title) return []
    const date = story.creation_time
    const publishedAt = typeof date === 'number' && Number.isSafeInteger(date) && date > 0 && date < 1e10
      ? new Date(date * 1000).toISOString() : undefined
    seen.add(id)
    return [{ id, title, url: `${FACEBOOK}/reel/${id}`, ...(content && { content }), ...(publishedAt && { publishedAt }) }]
  }).slice(0, 20)
}

/** Facebook Watch's native account recommendations, using the Reels bookmark that replaced the Video tab. */
export const facebookWatchRecommendations = defineFeedSource('Facebook Watch', FACEBOOK, {
  F1: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: FACEBOOK, authPage: actor,
    read: ({ page }) => readMetaTab(page, actor, {
      url: FACEBOOK + '/reel/?s=bookmark', operation: 'FBReelsRootWithEntrypointQuery',
      matchesVariables: fromBookmark, parse: recommendedVideos,
    }),
  },
}, { loginUrl: FACEBOOK + '/login/' })
