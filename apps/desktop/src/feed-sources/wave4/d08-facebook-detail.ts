/** Public Facebook post and video details for exact retained permalinks. */
import type { FeedSourceOptions, LocalFeedReader } from '../../feed-descriptor.ts'
import { record, text } from './d01-transport.ts'
import { publicRelayDocument } from './d08-public-relay.ts'

const FACEBOOK = 'https://www.facebook.com'
const ID = '[1-9][0-9]{0,24}'
const POST = `(?:[A-Za-z0-9._-]+/posts|groups/[A-Za-z0-9._-]+/(?:posts|permalink))/(?:pfbid[A-Za-z0-9]{8,120}|${ID})`
const STORY = `(?:story|permalink)\\.php\\?story_fbid=${ID}&id=${ID}`
const VIDEO = `[A-Za-z0-9._-]+/videos/(${ID})/?`
const WATCH = `watch/?\\?v=(${ID})`
const VIDEO_LINK = `reel/${ID}/?|${VIDEO}|${WATCH}`
const LINK = `https://www\\.facebook\\.com/(?:${ID}|${POST}/?|${STORY}|${VIDEO_LINK})`
const VIDEO_OPERATION = 'CometVideoHomeNewPermalinkHeroUnitQuery'
const VIDEO_FRAGMENT = {
  label: 'CometVideoHomeHeroUnit_story$defer$CometVideoHomeHeroUnitLeftBottomSection_video',
  path: ['video', 'story', 'attachments', 0, 'media'],
}
const rankedPath = new RegExp(`^/(${ID})$`)
const reelPath = new RegExp(`^/reel/(${ID})/?$`)
const postPath = new RegExp(`^/${POST}/?$`)
const storyPath = new RegExp(`^/${STORY}$`)
const videoPath = new RegExp(`^/${VIDEO}$`)
const watchPath = new RegExp(`^/${WATCH}$`)
const numberId = new RegExp(`^${ID}$`)

function samePath(left: string, right: string): boolean {
  return left.replace(/\/$/, '') === right.replace(/\/$/, '')
}

function publicLink(value: unknown): URL | undefined {
  const url = URL.parse(text(value))
  return url?.origin === FACEBOOK && !url.username && !url.password && !url.search && !url.hash ? url : undefined
}

const readPost: LocalFeedReader = async ({ page, args }) => {
  const url = args.post
  if (!page || typeof url !== 'string' || !new RegExp(`^${LINK}$`).test(url)) throw new Error('Invalid Facebook post')
  const target = new URL(url)
  const ranked = rankedPath.exec(target.pathname)?.[1]
  const reel = reelPath.exec(target.pathname)?.[1]
  const watch = videoPath.exec(target.pathname)?.[1] ?? watchPath.exec(target.pathname + target.search)?.[1]
  const storyId = target.searchParams.get('story_fbid')
  const actor = target.searchParams.get('id')
  await page.goto(url)
  const document = await page.evaluate(({ origin, reels, posts, stories, videos, watchOperation }) => {
    if (location.origin !== origin || location.hash) return undefined
    const reel = new RegExp(reels).exec(location.pathname)?.[1]
    const story = new RegExp(stories).test(location.pathname + location.search)
    const post = new RegExp(posts).test(location.pathname) && !location.search
    const video = !location.search && new RegExp(videos).exec(location.pathname)?.[1]
    if (!(reel && !location.search) && !post && !story && !video) return undefined
    const operation = reel ? 'FBReelsRootWithEntrypointQuery' : video ? watchOperation : 'CometSinglePostDialogContentQuery'
    const prefix = `adp_${operation}RelayPreloader_`
    const scripts = [...window.document.querySelectorAll('script[type="application/json"][data-sjs]')]
      .map(script => script.textContent).filter(body => body.includes(prefix))
    return { operation, reel, video, path: location.pathname, scripts }
  }, { origin: FACEBOOK, reels: reelPath.source, posts: postPath.source, stories: storyPath.source,
    videos: videoPath.source, watchOperation: VIDEO_OPERATION })
  if (!document || (reel && reel !== document.reel) || (!ranked && !reel && !watch && document.reel)
    || (watch ? watch !== document.video : document.video)) {
    throw new Error('Facebook post page unavailable')
  }

  const { preloads, roots, fragments } = publicRelayDocument(document.scripts, document.operation, watch ? VIDEO_FRAGMENT : undefined)
  const guests = preloads.filter(preload => preload.actorID === '0')
  const guest = guests[0]
  const key = guest?.preloaderID
  const variables = record(guest?.variables)
  const data = guests.length === 1 && typeof key === 'string' ? roots.get(key) : undefined
  const video = record(data?.video)
  if (watch) {
    const attachments: unknown = record(video.story).attachments
    const attachment = record(Array.isArray(attachments) ? record(attachments[0]).media : undefined)
    const media = typeof key === 'string' ? fragments.get(key) : undefined
    if ((!target.search && !samePath(document.path, target.pathname))
      || variables.videoID !== watch || variables.videoIDStr !== watch || video.id !== watch
      || attachment.__typename !== 'Video' || attachment.id !== watch || media?.id !== watch) {
      throw new Error('Facebook video identity changed')
    }
    return postItem(url, url, text(record(record(media.creation_story).message).text))
  }
  const story = record(document.reel ? video.creation_story : data?.node_v2)
  const nativePostId = text(story.post_id)
  if (!numberId.test(nativePostId) || story.sponsored_data != null || (ranked && ranked !== nativePostId)) {
    throw new Error('Facebook post body unavailable')
  }

  if (document.reel) {
    const short = record(story.short_form_video_context)
    const share = publicLink(short.shareable_url)
    const media = record(short.video)
    if (variables.initial_node_id !== document.reel || variables.root_video_id !== document.reel
      || video.id !== document.reel || media.__typename !== 'Video' || media.id !== document.reel
      || !share || !samePath(share.pathname, document.path)) throw new Error('Facebook Reel identity changed')
  } else {
    const canonical = publicLink(story.permalink_url)
    const actors: unknown = story.actors
    if (story.__typename !== 'Story' || variables.storyID !== story.id || typeof story.id !== 'string'
      || !canonical || !postPath.test(canonical.pathname)
      || (storyId && (storyId !== nativePostId || !Array.isArray(actors) || !actors.some(value => record(value).id === actor)))
      || (!ranked && !storyId && !samePath(canonical.pathname, target.pathname))) {
      throw new Error('Facebook story identity changed')
    }
  }

  const source = document.reel ? story : record(record(record(story.comet_sections).content).story)
  return postItem(ranked ?? url, url, text(record(source.message).text))
}

function postItem(id: string, url: string, body: string) {
  if (!body) throw new Error('Facebook post body unavailable')
  const title = body.split(/\r?\n/, 1)[0]?.slice(0, 512) || id
  const content = { text: body.slice(0, 8000), format: 'text', ...(body.length > 8000 && { truncated: true }) }
  return [{ id, title, url, content }]
}

/** Native public post details preserve the identifier of a ranking or search result. */
export const facebookPublicPostDetail: NonNullable<FeedSourceOptions['detail']> = {
  input: 'url', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind: 'url', argument: 'post', pattern: LINK },
    parameters: [{ name: 'post', required: true }], read: readPost,
  },
}
