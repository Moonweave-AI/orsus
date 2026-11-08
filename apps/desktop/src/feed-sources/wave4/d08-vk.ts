/** VK's native desktop walls, post permalinks and signed-in recommendation tab. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'
import { vkClipFollowing, vkClipTrends } from './d08-vk-trends.ts'

const VK = 'https://vk.ru'
const HANDLE = '[A-Za-z][A-Za-z0-9_.]{1,63}'
const PROFILE = `(?:${HANDLE}|https://vk\\.(?:com|ru)/${HANDLE}/?)`
const POST = '-?[1-9][0-9]{0,15}_[1-9][0-9]{0,15}'
const QUERY = '(?=[^\\r\\n]*\\S)[^\\x00-\\x1F\\x7F]{1,120}'

const vkActor: FeedPageActor = {
  url: `${VK}/`,
  async verifyActor(page) {
    return page.evaluate(async (origin) => {
      for (let attempt = 0; attempt < 16; attempt++) {
        if (location.origin !== origin || /^\/challenge(?:\.html|\/|$)/.test(location.pathname)) throw new Error('VK account page unavailable')
        const value: unknown = Reflect.get(globalThis, 'vk')
        const account: Record<string, unknown> | undefined = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
        const id: unknown = account?.id
        if (id === 0 || id === '0') return null
        if ((typeof id === 'number' && Number.isSafeInteger(id) && id > 0)
          || (typeof id === 'string' && /^[1-9]\d{0,15}$/.test(id))) return String(id)
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      throw new Error('VK account identity unavailable')
    }, VK)
  },
}

type VkView = 'community' | 'author' | 'detail' | 'search' | 'recommended' | 'bookmarks'

function vkPosts(view: VkView): LocalFeedReader {
  return async ({ page, args }) => {
    if (!page) throw new Error('Missing VK browser page')
    const selection = view === 'detail' ? args.url : view === 'search' ? args.query : args.wall
    const route = new URL(VK)
    let subject = ''
    if (view === 'community' || view === 'author') {
      if (typeof selection !== 'string' || !new RegExp(`^${PROFILE}$`).test(selection)) throw new Error('Invalid VK wall')
      const profile = URL.parse(selection)
      subject = (profile ? profile.pathname.slice(1).replace(/\/$/, '').toLowerCase() : selection.toLowerCase())
      route.pathname = '/' + subject
    } else if (view === 'detail') {
      const permalink = typeof selection === 'string' && URL.parse(selection)
      const id = permalink && new RegExp(`^/wall(${POST})$`).exec(permalink.pathname)?.[1]
      if (!id || ![VK, 'https://vk.com'].includes(permalink.origin) || permalink.search || permalink.hash
        || permalink.username || permalink.password) throw new Error('Invalid VK post')
      subject = id
      route.pathname = '/wall' + id
    } else if (view === 'bookmarks') {
      route.pathname = '/fave'
      route.searchParams.set('section', 'posts')
    } else {
      route.pathname = '/feed'
      route.searchParams.set('section', view)
      if (view === 'search') {
        if (typeof selection !== 'string' || !new RegExp(`^${QUERY}$`).test(selection)) throw new Error('Invalid VK query')
        subject = selection.trim()
        route.searchParams.set('q', subject)
      }
    }
    const privateRead = view === 'recommended' || view === 'bookmarks' || view === 'search'
    const actor = privateRead ? await vkActor.verifyActor(page) : undefined
    if (privateRead && !actor) throw new FeedAuthRequiredError()
    await page.goto(route.href)
    for (let attempt = 0; attempt < 16; attempt++) {
      const result = await page.evaluate(({ origin, view, subject, path, postPattern }) => {
        if (location.origin !== origin || location.pathname.toLowerCase() !== path) return { state: 'wrong-view' }
        const object = (value: unknown): Record<string, unknown> | undefined =>
          value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
        const state = object(Reflect.get(globalThis, 'cur'))
        const selector = '[data-testid="post"][data-post-id]'
        let scope: ParentNode = document
        let owner: string | undefined
        if (view === 'community' || view === 'author') {
          const resolutions: unknown = state?.apiPrefetchCache
          if (!Array.isArray(resolutions)) return { state: 'loading' }
          const match = resolutions.map((value: unknown) => object(value))
            .find(row => row?.method === 'utils.resolveScreenName' && object(row.request)?.screen_name === subject)
          const identity = object(match?.response)
          if (!identity || (view === 'community' ? identity.type !== 'group' : identity.type !== 'user')
            || typeof identity.object_id !== 'number' || !Number.isSafeInteger(identity.object_id) || identity.object_id <= 0) {
            return { state: 'wrong-view' }
          }
          owner = String(view === 'community' ? -identity.object_id : identity.object_id)
          const wall = view === 'author' ? document.querySelector('#page_wall_posts.own')
            : document.querySelector('#page-wall [role="feed"][data-testid="feed-items"]')
          if (!wall || (view === 'community' && !document.querySelector('[data-testid="group_tab_wall"][aria-selected="true"]'))) {
            return { state: 'loading' }
          }
          scope = wall
        } else if (view === 'bookmarks') {
          if (new URL(location.href).searchParams.get('section') !== 'posts') return { state: 'wrong-view' }
          const root = document.querySelector('#page_body, main')
          const tabs = '[aria-selected="true"], [aria-current="page"], .ui_tab_sel, .side_bar_nav_selected'
          const selected = [...document.querySelectorAll(tabs)].some((tab) => {
            if (!/^(?:Posts|Записи)$/i.test(tab.textContent.trim())) return false
            const href = tab.closest<HTMLAnchorElement>('a[href]')?.href
            const target = href && URL.parse(href)
            return target && target.origin === origin && target.pathname === '/fave' && target.searchParams.get('section') === 'posts'
          })
          if (!root || !selected) return { state: 'loading' }
          scope = root
        } else if (view !== 'detail') {
          const parameters = new URL(location.href).searchParams
          if (parameters.get('section') !== view || (view === 'search' && parameters.get('q') !== subject)) return { state: 'wrong-view' }
          const feed = document.querySelector('#feed_rows, ._feed_rows, [role="feed"][data-testid="feed-items"]')
          if (state?.module !== 'feed' || state.section !== view || !feed) return { state: 'loading' }
          scope = feed
        }
        const rows = new Map<string, { id: string; title: string; url: string; content?: string }>()
        const pattern = new RegExp(`^${postPattern}$`)
        for (const post of scope.querySelectorAll(selector)) {
          const id = post.getAttribute('data-post-id')
          if (!id || !pattern.test(id) || rows.has(id) || post.parentElement?.closest(selector)
            || post.closest('[hidden], [aria-hidden="true"]') || post.matches('[data-post-nesting-lvl]:not([data-post-nesting-lvl="0"])')
            || (owner && id.split('_', 1)[0] !== owner) || (view === 'detail' && id !== subject)) continue
          const link = post.querySelector<HTMLAnchorElement>('[data-testid="post_date_block_preview"][href]')
          const canonical = link ? URL.parse(link.href) : view === 'detail' ? new URL(location.href) : undefined
          if (canonical?.origin !== origin || canonical.pathname !== '/wall' + id || canonical.search || canonical.hash) continue
          const body = [...post.querySelectorAll('[data-testid="post_text"], .wall_post_text, .wall_post_text_wrapper')]
            .find(node => node.closest(selector) === post
              && !node.closest('.copy_quote, .copy_post, [data-post-nesting-lvl="1"], [hidden], [aria-hidden="true"]'))
          const visibleBody = body?.querySelector('[data-testid="showmoretext-in-expanded"], [data-testid="showmoretext-in"]') ?? body
          const content = visibleBody?.textContent.trim().slice(0, 8000)
          const author = post.querySelector('.PostHeaderTitle__authorName, [data-testid="post-header-title"]')
            ?.textContent.trim()
          const title = (content?.split(/\r?\n/, 1)[0] || author || '').slice(0, 512)
          if (!title) continue
          rows.set(id, { id, title, url: origin + canonical.pathname, ...(content && { content }) })
          if (rows.size === 20) break
        }
        return rows.size ? { state: 'ready', rows: [...rows.values()] } : { state: 'loading' }
      }, { origin: VK, view, subject, path: route.pathname.toLowerCase(), postPattern: POST })
      if (result.state === 'wrong-view') break
      if (result.state === 'ready' && result.rows) {
        if (privateRead && await vkActor.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
        return result.rows
      }
      await page.sleep(0.25)
    }
    throw new Error('VK selected posts unavailable')
  }
}

function publicVkPosts(view: 'community' | 'author' | 'detail', kind: 'community' | 'account' | 'url',
  argument: string, pattern: string): FeedCommand {
  return {
    driver: 'local', browser: true, authentication: 'anonymous', args: {},
    input: { kind, argument, pattern }, parameters: [{ name: argument, required: true }], read: vkPosts(view),
  }
}

function privateVkPosts(view: 'recommended' | 'bookmarks' | 'search'): FeedCommand {
  return {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: VK, authPage: vkActor,
    ...(view === 'search' && { input: { kind: 'query', argument: 'query', pattern: QUERY }, parameters: [{ name: 'query', required: true }] }),
    read: vkPosts(view),
  }
}

/** Native VK recommendations and bookmarks, Clips Trends, public walls, signed-in search and post detail. */
export const vkBrowserFeed = defineFeedSource('VK', VK, {
  F1: privateVkPosts('recommended'),
  F2: vkClipFollowing,
  F3: publicVkPosts('community', 'community', 'wall', PROFILE),
  F4: vkClipTrends,
  F5: publicVkPosts('author', 'account', 'wall', PROFILE),
  F6: privateVkPosts('bookmarks'),
}, {
  loginUrl: `${VK}/`,
  search: { flow: 'F5', command: privateVkPosts('search') },
  detail: { input: 'url', command: publicVkPosts('detail', 'url', 'url', `https://vk\\.(?:com|ru)/wall${POST}`) },
})
