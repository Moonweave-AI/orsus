/** Read authored statuses from the signed-in Odnoklassniki profile's subscriptions. */
import type { IPage } from '@jackwener/opencli/types'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const OK = 'https://ok.ru'
const MAX_PROFILES = 300
const MAX_POSTS_PER_PROFILE = 4
const MAX_BYTES = 2 * 1024 * 1024
const DEADLINE_MS = 8_000
type Snapshot = { actor: string; items: ParsedFeedItem[] } | { actor: string; continuation: true } | { actor: null }

async function readFollowing(page: Pick<IPage, 'evaluate'>, includePosts: boolean, expectedActor?: string): Promise<Snapshot> {
  return page.evaluate(async ({
    origin, includePosts, expectedActor, maxProfiles, maxPostsPerProfile, maxBytes, deadline,
  }): Promise<Snapshot> => {
    if (location.origin !== origin) return { actor: null }
    const id = /^[1-9]\d{0,19}$/
    const profilePath = /^\/profile\/([1-9]\d{0,19})$/
    const statusPath = /^\/profile\/([1-9]\d{0,19})\/statuses\/([1-9]\d{0,19})$/
    const signedOut = new Error('Odnoklassniki account changed or signed out')
    const abort = new AbortController()
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(deadline)])

    function identity(root: ParentNode): string | null {
      for (const script of root.querySelectorAll('script:not([src])')) {
        const match = /^window\.inline_resources\.pms\['currentUser'\]=([^\r\n]+);\r?$/m.exec(script.textContent)?.[1]
        if (!match) continue
        const entry: unknown = JSON.parse(match)
        if (!entry || typeof entry !== 'object' || !('data' in entry) || typeof entry.data !== 'string') break
        const viewer: unknown = JSON.parse(entry.data)
        if (!viewer || typeof viewer !== 'object' || !('isLoginIn' in viewer) || viewer.isLoginIn !== true || !('uid' in viewer)) break
        const uid = typeof viewer.uid === 'number' && Number.isSafeInteger(viewer.uid) ? String(viewer.uid) : viewer.uid
        return typeof uid === 'string' && id.test(uid) ? uid : null
      }
      return null
    }

    function local(value: string | null | undefined): URL | undefined {
      const url = value && URL.parse(value, origin)
      if (url && url.origin === origin && !url.username && !url.password) return url
    }

    function canonical(root: ParentNode): string | undefined {
      return local(root.querySelector('link[rel="canonical"]')?.getAttribute('href'))?.pathname
    }

    async function get(path: string): Promise<DocumentFragment | undefined> {
      const response = await fetch(origin + path, { credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal })
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 401) throw signedOut
        if (response.status === 404) return undefined
        throw new Error(`Odnoklassniki returned HTTP ${response.status}`)
      }
      const reader = response.body?.getReader()
      if (!reader) throw new Error('Missing Odnoklassniki page')
      const decoder = new TextDecoder()
      let size = 0
      let raw = ''
      try {
        for (;;) {
          const part = await reader.read()
          if (part.done) break
          size += part.value.byteLength
          if (size > maxBytes) throw new Error('Odnoklassniki page exceeded the read limit')
          raw += decoder.decode(part.value, { stream: true })
        }
      } finally {
        await reader.cancel()
        reader.releaseLock()
      }
      const template = document.createElement('template')
      template.innerHTML = raw + decoder.decode()
      return template.content
    }

    const actor = identity(document)
    if (!actor || expectedActor && actor !== expectedActor) return { actor: null }
    const subscriptionsPath = `/profile/${actor}/subscriptions`
    async function subscriptions(): Promise<DocumentFragment> {
      const root = await get(subscriptionsPath)
      if (!root || identity(root) !== actor) throw signedOut
      if (canonical(root) !== subscriptionsPath) throw new Error('Odnoklassniki returned a different subscriptions page')
      return root
    }

    async function authoredStatuses(profile: string): Promise<ParsedFeedItem[]> {
      const path = `/profile/${profile}/statuses`
      const root = await get(path)
      if (!root) return []
      if (identity(root) !== actor) throw signedOut
      const selected = canonical(root)
      if (selected !== `${path}/all` && selected !== path) return []
      const items: ParsedFeedItem[] = []
      for (const card of root.querySelectorAll('.user-statuses-list .feed_cnt[data-l]')) {
        const fields = /^ownerUserId,([1-9]\d{0,19}),topicId,([1-9]\d{0,19})$/.exec(card.getAttribute('data-l') ?? '')
        if (!fields?.[2] || fields[1] !== profile) continue
        const topic = fields[2]
        const links = card.querySelectorAll('a.media-text_heading-lnk-v2[href], a.media-text_a[href], a.media_more_a[href], a.media-block_ovr[href]')
        const link = [...links].find((anchor) => {
          const match = statusPath.exec(local(anchor.getAttribute('href'))?.pathname ?? '')
          return match?.[1] === profile && match[2] === topic
        })
        const text = card.querySelector(`.media-text_cnt_tx[data-l^="ti,${topic},t,"]`)?.textContent.replace(/\s+/g, ' ').trim().slice(0, 4_000)
        if (!link || !text) continue
        items.push({ id: topic, title: text.slice(0, 250), url: `${origin}${path}/${topic}`, summary: text })
        if (items.length === maxPostsPerProfile) break
      }
      return items
    }

    function followedProfiles(root: ParentNode): Set<string> {
      const list = root.querySelector('#hook_Block_FriendSubscriptionsPageMRB .ugrid')
      if (!list) throw new Error('Missing Odnoklassniki subscriptions list')
      const profiles = new Set<string>()
      for (const card of list.querySelectorAll('.user-grid-card')) {
        const link = local(card.querySelector('.user-grid-card_name > a[href]')?.getAttribute('href'))
        const profile = profilePath.exec(link?.pathname ?? '')?.[1]
        const menu = local(card.querySelector('.sc-menu_w[data-url]')?.getAttribute('data-url'))
        if (!profile || profile === actor || menu?.pathname !== '/dk'
          || menu.searchParams.get('t') !== 'UserSubscriptionsControlMenu' || menu.searchParams.get('id') !== profile) {
          throw new Error('Odnoklassniki subscription cards could not be verified')
        }
        profiles.add(profile)
      }
      if (!profiles.size && list.querySelector('.ugrid_i')) throw new Error('Odnoklassniki subscription cards could not be verified')
      return profiles
    }

    function activeLoader(root: ParentNode) {
      return root.querySelector('#hook_Block_FriendSubscriptionsPageMRB .ugrid [data-module="Loader"]:not(.loader__done)')
    }

    async function loadAllProfiles() {
      if (location.pathname !== subscriptionsPath || canonical(document) !== subscriptionsPath) throw signedOut
      let profiles = followedProfiles(document)
      for (let loader = activeLoader(document); loader; loader = activeLoader(document)) {
        if (profiles.size >= maxProfiles) throw new Error('Odnoklassniki subscriptions exceed the read budget')
        const button = loader.querySelector<HTMLElement>('a.js-show-more')
        if (!button) throw new Error('Odnoklassniki subscription continuation is unavailable')
        button.click()
        for (;;) {
          signal.throwIfAborted()
          if (location.origin !== origin || location.pathname !== subscriptionsPath || identity(document) !== actor) throw signedOut
          const updated = followedProfiles(document)
          if (!activeLoader(document) || updated.size > profiles.size) {
            profiles = updated
            break
          }
          await new Promise(resolve => setTimeout(resolve, 100))
        }
      }
      return profiles
    }

    try {
      const root = await subscriptions()
      if (!includePosts) return { actor, items: [] }
      if (!expectedActor && activeLoader(root)) return { actor, continuation: true }
      const initial = followedProfiles(root)
      const profiles = expectedActor ? await loadAllProfiles() : initial
      if (profiles.size > maxProfiles) throw new Error('Odnoklassniki subscriptions exceed the read budget')
      const batches: ParsedFeedItem[][] = []
      for (const profile of profiles) batches.push(await authoredStatuses(profile))
      const current = followedProfiles(await subscriptions())
      if (identity(document) !== actor) throw signedOut
      if (initial.size !== current.size || [...initial].some(profile => !current.has(profile) || !profiles.has(profile))) {
        throw new Error('Odnoklassniki subscriptions changed during collection')
      }
      const items = new Map<string, ParsedFeedItem>()
      for (let index = 0; index < maxPostsPerProfile; index++) {
        for (const batch of batches) {
          const item = batch[index]
          if (item) items.set(item.id, item)
        }
      }
      return { actor, items: [...items.values()] }
    } catch (error) {
      if (error === signedOut) return { actor: null }
      throw error
    } finally {
      abort.abort()
    }
  }, { origin: OK, includePosts, expectedActor, maxProfiles: MAX_PROFILES, maxPostsPerProfile: MAX_POSTS_PER_PROFILE,
    maxBytes: MAX_BYTES, deadline: DEADLINE_MS })
}

/** A bounded F2 snapshot of statuses from people in the current profile's Subscriptions list. */
export const okFollowingFeeds: readonly OpenCliFeedDescriptor[] = [defineFeedSource('Odnoklassniki', OK, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: OK,
    authPage: { url: OK, verifyActor: async page => (await readFollowing(page, false)).actor },
    async read({ page }) {
      if (!page) throw new FeedAuthRequiredError()
      let snapshot = await readFollowing(page, true)
      if ('continuation' in snapshot) {
        await page.goto(`${OK}/profile/${snapshot.actor}/subscriptions`)
        snapshot = await readFollowing(page, true, snapshot.actor)
      }
      if (!snapshot.actor || !('items' in snapshot)) throw new FeedAuthRequiredError()
      return snapshot.items
    },
  },
}, { loginUrl: OK })]
