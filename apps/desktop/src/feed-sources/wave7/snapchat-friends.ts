/** Snapchat Web's native Friends Stories page, without playback or view-receipt writes. */
import { defineFeedSource, FeedAuthRequiredError, FeedUnavailableError, type FeedPageActor } from '../../feed-descriptor.ts'
import { record, text } from '../wave4/d01-transport.ts'

const SNAP = 'https://www.snapchat.com'
const WEB = `${SNAP}/web/`
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u
const SNAP_ID = /^[A-Za-z0-9_-]{32,128}$/u
const USER = /^[A-Za-z][A-Za-z0-9_.-]{1,29}$/u

interface BrowserSnapshot {
  readonly status: 'ok' | 'auth-required' | 'unavailable'
  readonly actor?: string
  readonly items?: readonly BrowserStoryItem[]
}

interface BrowserStoryItem {
  readonly id: string
  readonly username: string
  readonly description: string
  readonly title: string
  readonly createdAt: string
  readonly mediaHtml: string
}

/** Read only the deployed consumer's existing store and native batch-stories method inside its own origin. */
async function browserSnapshot(collect: boolean): Promise<BrowserSnapshot> {
  if (location.origin !== 'https://www.snapchat.com') return { status: 'auth-required' }
  if (!/^\/web\/?$/u.test(location.pathname)) return { status: 'auth-required' }
  const object = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
  const callable = (value: unknown): value is (...args: unknown[]) => unknown => typeof value === 'function'
  const string = (value: unknown): string => typeof value === 'string' ? value : ''
  const mediaMarkup = (url: string, mediaType: unknown): string => {
    const parsed = URL.parse(url)
    if (!parsed || parsed.origin !== 'https://cf-st.sc-cdn.net' || parsed.username || parsed.password || parsed.hash
      || !parsed.pathname.startsWith('/d/')) return ''
    const tag = mediaType === 0 ? 'img' : mediaType === 1 || mediaType === 2 ? 'video' : undefined
    if (!tag) return ''
    const inert = document.implementation.createHTMLDocument()
    const element = inert.createElement(tag)
    element.setAttribute('src', parsed.href)
    element.setAttribute(tag === 'video' ? 'controls' : 'alt', '')
    return element.outerHTML
  }
  const rawChunks: unknown = Reflect.get(globalThis, 'webpackChunk_snapchat_web_calling_app')
  if (!Array.isArray(rawChunks)) return { status: 'unavailable' }
  const chunks: unknown[] = rawChunks
  const runtime: { require?: (...args: unknown[]) => unknown } = {}
  const capture = [[], {}, (require: unknown) => { if (callable(require)) runtime.require = require }]
  try { chunks.push(capture) }
  finally { if (chunks.at(-1) === capture) chunks.pop() }
  if (!runtime.require) return { status: 'unavailable' }
  const store = object(object(runtime.require(68047)).M)
  const getState = store.getState
  const selectors = object(runtime.require(31995))
  const uuid = object(runtime.require(74918))
  const actorOf = selectors.Zw
  const stringifyUuid = uuid.QA
  if (!callable(getState) || !callable(actorOf) || !callable(stringifyUuid)) return { status: 'unavailable' }
  const before = object(getState())
  if (object(before.auth).authState !== 1) return { status: 'auth-required' }
  const nativeActor = actorOf(before)
  const actor = nativeActor ? string(stringifyUuid(nativeActor)) : ''
  if (!actor) return { status: 'auth-required' }
  if (!collect) return { status: 'ok', actor }
  const user = object(before.user)
  if (user.friendsSyncStatus !== 'success' || !Array.isArray(user.mutuallyConfirmedFriendIds)) return { status: 'unavailable' }
  const members = new Set(user.mutuallyConfirmedFriendIds.map(value => string(stringifyUuid(value))))
  const fetchStories = object(runtime.require(64204)).kN
  if (!callable(fetchStories)) return { status: 'unavailable' }
  // kN builds FRIEND_STORIES + MY_STORIES and only POSTs batch_stories; playback and read-receipt methods are separate.
  const response = object(await fetchStories(nativeActor, navigator.language || 'en-US'))
  const after = object(getState())
  const afterActor = actorOf(after)
  if (object(after.auth).authState !== 1 || !afterActor || string(stringifyUuid(afterActor)) !== actor) {
    return { status: 'auth-required' }
  }
  const finalUser = object(after.user)
  if (finalUser.friendsSyncStatus !== 'success' || !Array.isArray(finalUser.mutuallyConfirmedFriendIds)) return { status: 'unavailable' }
  const finalMembers = new Set(finalUser.mutuallyConfirmedFriendIds.map(value => string(stringifyUuid(value))))
  if (!Array.isArray(response.storiesResponses)) return { status: 'unavailable' }
  const items: NonNullable<BrowserSnapshot['items']>[number][] = []
  for (const rawFeed of response.storiesResponses) {
    const cards = object(object(rawFeed).orderedStoriesStream).cards
    if (!Array.isArray(cards)) continue
    for (const rawCard of cards) {
      const card = object(object(rawCard).card)
      const story = object(card.userStoryCard)
      if (card.$case !== 'userStoryCard' || story.ourStoryMetadata || story.customMetadata || !Array.isArray(story.snaps)) continue
      const owner = string(object(story.userMetadata).userId)
      if (!owner || !members.has(owner) || !finalMembers.has(owner) || owner === actor) continue
      for (const rawSnap of story.snaps) {
        const snap = object(rawSnap)
        const creator = object(snap.creatorInfo)
        if (creator.userId !== owner || snap.sponsor != null) continue
        const media = object(snap.mediaInfo)
        const unencrypted = string(media.unencryptedImageUrl) || string(media.unencryptedFlatVideoUrl)
        const plain = !media.mediaKey && !media.mediaIv && media.isZipped !== true ? string(media.mediaUrl) : ''
        items.push({ id: string(snap.rawSnapId), username: string(creator.userName),
          description: string(object(snap.snapDescription).text) || string(snap.caption), title: string(snap.title),
          createdAt: string(snap.creationTimestampMs), mediaHtml: mediaMarkup(unencrypted || plain, media.mediaType) })
      }
    }
  }
  return { status: 'ok', actor, items }
}

const actor: FeedPageActor = {
  url: WEB,
  async verifyActor(page) {
    const result = await page.evaluate(browserSnapshot, false)
    if (result.status === 'auth-required') return null
    if (result.status !== 'ok' || !result.actor || !UUID.test(result.actor)) throw new FeedUnavailableError('Snapchat Web account unavailable')
    return result.actor
  },
}

/** Native Friends Stories, excluding own, Our Story and unverified custom-audience cards. Encrypted-only media needs provider decoding. */
export const snapchatFriendsFeed = defineFeedSource('Snapchat', SNAP, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', origin: WEB, authPage: actor, args: {}, fields: { contentFormat: 'html' },
    async read({ page }) {
      if (!page) throw new FeedUnavailableError('Snapchat Web page unavailable')
      const response = await page.evaluate(browserSnapshot, true)
      if (response.status === 'auth-required') throw new FeedAuthRequiredError()
      if (response.status !== 'ok' || !response.actor || !UUID.test(response.actor) || !response.items) {
        throw new FeedUnavailableError('Snapchat Friends Stories unavailable')
      }
      const items = new Map<string, { id: string; title: string; url: string; publishedAt: string; content?: string; summary?: string }>()
      for (const raw of response.items) {
        const value = record(raw)
        const id = text(value.id)
        const username = text(value.username)
        const stamp = text(value.createdAt)
        if (!SNAP_ID.test(id) || !USER.test(username) || !/^\d{13}$/u.test(stamp) || items.has(id)) continue
        const description = text(value.description)
        const title = text(value.title) || description || `@${username}`
        const media = text(value.mediaHtml)
        const publishedAt = new Date(Number(stamp)).toISOString()
        // Captions are native summaries. Only explicitly unencrypted media references are published as an item body.
        if (!media && !description) continue
        items.set(id, { id, title, publishedAt, url: `${SNAP}/@${username}`,
          ...(media && { content: media }), ...(description && { summary: description }) })
      }
      if (!items.size) throw new FeedUnavailableError('Snapchat Friends Stories contain no retained readable media or captions')
      return [...items.values()]
    },
  },
}, { loginUrl: WEB, browserUserAgent: 'snapchat-web' })
