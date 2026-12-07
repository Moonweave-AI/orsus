/** Authorized reads of 9GAG's own Home, Trending, section and profile post lists. */
import type { IPage } from '@jackwener/opencli/types'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const ORIGIN = 'https://9gag.com'
const PAGE = `${ORIGIN}/`
const MAX_ROWS = 40
const POST_ID = /^[a-zA-Z0-9]{5,24}$/
const RESOURCE = /^\/(interest|tag|u)\/([a-zA-Z\d_-]{1,80})(?:\/(hot|fresh|posts))?\/?$/

interface ListView {
  readonly path: string
  readonly endpoint: string
  readonly type: 'home' | 'trending' | 'hot' | 'fresh' | 'posts'
  readonly actor?: string
}

function view(flow: 'F1' | 'F3' | 'F4' | 'F5', resource: unknown): ListView {
  if (flow === 'F1') return { path: '/home', endpoint: '/feed-posts/type/home', type: 'home' }
  if (flow === 'F4') return { path: '/trending', endpoint: '/group-posts/type/trending', type: 'trending' }
  const url = typeof resource === 'string' ? URL.parse(resource) : null
  const match = url && RESOURCE.exec(url.pathname)
  const slug = match?.[2]
  if (!url || url.origin !== ORIGIN || url.username || url.password || url.search || url.hash || !match || !slug) {
    throw new Error('Invalid 9GAG resource URL')
  }
  const kind = match[1]
  const mode = match[3]
  if (flow === 'F5') {
    if (kind !== 'u' || (mode && mode !== 'posts')) throw new Error('Select a 9GAG author profile')
    const actor = slug.toLowerCase()
    return { path: `/u/${actor}/posts`, endpoint: `/user-posts/username/${actor}/type/posts`, type: 'posts', actor }
  }
  if ((kind !== 'interest' && kind !== 'tag') || mode === 'posts') throw new Error('Select a 9GAG section or tag')
  const type = mode === 'fresh' ? 'fresh' : 'hot'
  return { path: `/${kind}/${slug}/${type}`, endpoint: `/${kind}-posts/${kind}/${slug}/type/${type}`, type }
}

interface BrowserRead {
  readonly actor: string | null
  readonly cursor: string | null
  readonly empty: boolean
  readonly rows: readonly { id: string; url: string; title: string; created: number; creator?: string }[]
}

async function readPage(
  page: Pick<IPage, 'evaluate'>, selected: ListView | null, advance = false,
): Promise<BrowserRead> {
  return page.evaluate(async ({ origin, selected, advance, maxRows }) => {
    if (location.origin !== origin) throw new Error('Unexpected 9GAG origin')
    const field = (value: unknown, key: string): unknown => value && typeof value === 'object' ? Reflect.get(value, key) : undefined
    const globalProperties = () => field(field(field(document.querySelector('#jsid-app'), '__vue_app__'), 'config'), 'globalProperties')
    const piniaUser = () => field(field(field(field(globalProperties(), '$pinia'), 'state'), 'value'), 'user')
    const viewer = () => {
      const state = piniaUser()
      if (field(state, 'isUserInitCompleted') !== true) return undefined
      const user = field(field(state, 'userInfo'), 'user')
      const username = field(user, 'username')
      if (username === null) return null
      const id = field(user, 'userId')
      const identity = typeof id === 'string' ? id : typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : ''
      if (typeof username !== 'string' || !/^[a-z\d_-]{1,80}$/i.test(username) || !/^[1-9]\d{0,19}$/.test(identity)) {
        throw new Error('Invalid 9GAG account')
      }
      return identity
    }
    const pause = () => new Promise(resolve => setTimeout(resolve, 125))
    let actor = viewer()
    for (let attempt = 0; actor === undefined && attempt < 24; attempt++) {
      await pause()
      actor = viewer()
    }
    if (actor === undefined) throw new Error('9GAG account state is unavailable')
    if (selected === null || actor === null) return { actor, cursor: null, empty: false, rows: [] }
    const exactView = () => location.origin === origin && location.pathname.replace(/\/$/, '') === selected.path
    if (!exactView()) throw new Error('9GAG opened a different list')
    const store = field(globalProperties(), '$store')
    const postState = field(field(store, 'state'), 'post')
    const api = () => field(postState, 'currentApiInfo')
    const ids = () => field(field(postState, 'postIdsByUrl'), selected.endpoint)
    const empty = () => Array.from(document.querySelectorAll('#jsid-app .message'))
      .some(node => node.textContent.trim() === 'Sorry! No posts were found')
    for (let attempt = 0; attempt < 24 && (field(api(), 'url') !== selected.endpoint || (!Array.isArray(ids()) && !empty())); attempt++) {
      await pause()
    }
    if (field(api(), 'url') !== selected.endpoint || field(api(), 'type') !== selected.type || !exactView()) {
      throw new Error('9GAG native list is unavailable')
    }
    const cursor = () => field(field(postState, 'nextCursors'), selected.endpoint)
    const before = cursor()
    if (advance) {
      const dispatch = field(store, 'dispatch')
      if (typeof dispatch !== 'function' || typeof before !== 'string' || !before) throw new Error('9GAG pagination is unavailable')
      await Reflect.apply(dispatch, store, ['post/LOAD_POSTS', { apiInfo: api() }])
      if (cursor() === before) throw new Error('9GAG pagination did not advance')
    }
    if (viewer() !== actor || !exactView() || field(api(), 'url') !== selected.endpoint) throw new Error('9GAG account or list changed')
    const idsNow = ids()
    const continuation = cursor()
    if (continuation != null && (typeof continuation !== 'string' || continuation.length > 1600)) throw new Error('Invalid 9GAG cursor')
    if (!Array.isArray(idsNow) && !empty()) throw new Error('9GAG post list is unavailable')
    const rows = (Array.isArray(idsNow) ? idsNow : []).slice(0, maxRows).flatMap((id) => {
      if (typeof id !== 'string') throw new Error('Invalid 9GAG post ID')
      const post = field(field(postState, 'posts'), id)
      if (field(post, 'promoted') === 1) return []
      const url = field(post, 'url')
      const title = field(post, 'title')
      const created = field(post, 'creationTs')
      const creator = field(field(post, 'creator'), 'username')
      if (field(post, 'id') !== id || typeof url !== 'string' || typeof title !== 'string' || typeof created !== 'number') {
        throw new Error('Invalid 9GAG post')
      }
      return [{ id, url, title, created, ...(typeof creator === 'string' && { creator }) }]
    })
    return { actor, cursor: typeof continuation === 'string' && continuation ? continuation : null, empty: empty(), rows }
  }, { origin: ORIGIN, selected, advance, maxRows: MAX_ROWS })
}

const authPage = { url: PAGE, verifyActor: async (page: Pick<IPage, 'evaluate'>) => (await readPage(page, null)).actor }

function collection(flow: 'F1' | 'F3' | 'F4' | 'F5'): FeedCommand {
  const read: LocalFeedReader = async ({ page, args }) => {
    if (!page) throw new Error('9GAG requires its authorized browser session')
    const target = view(flow, args.resource)
    const actor = await authPage.verifyActor(page)
    if (!actor) throw new FeedAuthRequiredError()
    await page.goto(`${ORIGIN}${target.path}`)
    const first = await readPage(page, target)
    if (first.actor !== actor) throw new FeedAuthRequiredError()
    const batch = first.cursor ? await readPage(page, target, true) : first
    if (batch.actor !== actor) throw new FeedAuthRequiredError()
    if (first.cursor && !batch.rows.some(row => !first.rows.some(previous => previous.id === row.id))) {
      throw new Error('9GAG pagination returned no new posts')
    }
    const results = new Map<string, ParsedFeedItem>()
    for (const row of [...first.rows, ...batch.rows]) {
      const url = URL.parse(row.url, ORIGIN)
      const title = row.title.trim()
      if (!url || url.hostname !== '9gag.com' || url.port || url.username || url.password
        || !['https:', 'http:'].includes(url.protocol) || url.pathname !== `/gag/${row.id}` || !POST_ID.test(row.id) || !title
        || !Number.isSafeInteger(row.created) || row.created < 1 || row.created > 9_999_999_999) {
        throw new Error('Invalid 9GAG post identity')
      }
      if (target.actor && row.creator?.toLowerCase() !== target.actor) continue
      if (!results.has(row.id)) results.set(row.id, {
        id: row.id, title, url: `${ORIGIN}/gag/${row.id}`, publishedAt: new Date(row.created * 1000).toISOString(),
        ...(flow === 'F4' && { summary: 'Trending' }),
      })
    }
    if (!results.size && (!batch.empty || batch.cursor)) throw new Error('9GAG did not return the selected posts')
    await page.goto(PAGE)
    if (await authPage.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
    return [...results.values()]
  }
  const resource = flow === 'F3' || flow === 'F5'
  return {
    driver: 'local', browser: true, origin: PAGE, authPage, authentication: 'required', args: {}, networkOrigins: [ORIGIN], maxRequests: 1,
    ...(resource && { input: { kind: flow === 'F3' ? 'community' : 'actor', argument: 'resource', pattern: 'https://9gag\\.com/[^\\s]{1,200}' },
      parameters: [{ name: 'resource', required: true }] }),
    read,
  }
}

/** 9GAG's selected native lists, scoped to the active provider account. */
export const nineGagFeedDescriptors: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('9GAG', ORIGIN, {
    F1: collection('F1'), F3: collection('F3'), F4: collection('F4'), F5: collection('F5'),
  }, { loginUrl: `${ORIGIN}/login` }),
]
