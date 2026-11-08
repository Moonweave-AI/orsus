/** Desktop session feeds for wave 2 group b06. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const FORUM = /^[1-9][0-9]{0,3}$/
const KANXUE = 'https://bbs.kanxue.com'
const KANXUE_THREAD = /^\/thread-([1-9][0-9]{0,15})\.htm$/

const kanxueActor: FeedPageActor = {
  url: `${KANXUE}/`,
  verifyActor: page => page.evaluate((origin) => {
    if (location.origin !== origin || !document.querySelector('form#search_form[action="search.htm"]')) return null
    const marker = [...document.scripts].map(script =>
      /\bvar fid = \d+;\s*var uid = (\d{1,16});\s*var gid = \d+;/.exec(script.textContent)?.[1]).find(value => value !== undefined)
    if (!marker || marker === '0' || !document.querySelector('.nav_user_item .logout')) return null
    return marker
  }, KANXUE),
}

const kanxueSearch: LocalFeedReader = async ({ page, args }) => {
  if (!page || typeof args.query !== 'string' || !args.query.trim()) throw new Error('Invalid Kanxue search')
  // Xiuno's path encoding reserves underscores as its escape prefix.
  const keyword = encodeURIComponent(args.query).replace(/[_.~!*()-]/g, char => '%' + char.charCodeAt(0).toString(16)).replaceAll('%', '_')
  const path = `/search-${keyword}.htm`
  await page.goto(KANXUE + path)
  const result = await page.evaluate(({ origin, path }) => {
    const main = document.querySelector('main#body')
    if (location.origin !== origin || location.pathname !== path || !main) return null
    const warning = main.querySelector('.card-title .icon-warning-sign')?.parentElement
    if (warning) return warning.textContent.trim() === '请先登录' ? 'auth-required' : null
    const rows = new Map<string, { id: string; title: string; url: string }>()
    for (const link of main.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      const url = URL.parse(link.href)
      const id = url?.origin === origin ? /^\/thread-([1-9][0-9]{0,15})\.htm$/.exec(url.pathname)?.[1] : undefined
      const title = link.innerText.trim()
      if (url && id && title && !rows.has(id) && !link.closest('[hidden], [aria-hidden="true"]')) {
        rows.set(id, { id, title, url: origin + url.pathname })
      }
    }
    return [...rows.values()]
  }, { origin: KANXUE, path })
  if (result === 'auth-required') throw new FeedAuthRequiredError()
  if (!result) throw new Error('Invalid Kanxue search page')
  return result
}

const kanxueSignedDetail: LocalFeedReader = async ({ page, args }) => {
  const target = typeof args.thread === 'string' ? URL.parse(args.thread) : null
  const id = target?.origin === KANXUE ? KANXUE_THREAD.exec(target.pathname)?.[1] : undefined
  if (!page || !target || !id || target.username || target.password || target.search || target.hash) throw new Error('Invalid Kanxue thread')
  await page.goto(target.href)
  return page.evaluate(({ href, id }) => {
    if (location.href !== href) return []
    const main = document.querySelector('main#body')
    const card = main?.querySelector('.message_card')
    const post = card?.querySelector<HTMLElement>('.message')
    const text = post?.innerText.trim()
    const title = document.title.trim()
    return title && text && !post?.closest('[hidden], [aria-hidden="true"]')
      ? [{ id, title, url: href, content: { text, format: 'text' } }] : []
  }, { href: target.href, id })
}

function threads(html: string): { id: string; title: string; url: string }[] {
  const seen = new Set<string>()
  const pattern = /href="(?:https:\/\/bbs\.kanxue\.com\/)?thread-(\d+)\.htm"[^>]*>\s*([^<\s][^<]{3,160})/g
  return [...html.matchAll(pattern)].flatMap((match) => {
    const id = match[1]
    const title = match[2]?.replace(/\s+/g, ' ').trim()
    if (!id || !title || title.toLowerCase() === 'deleted' || seen.has(id)) return []
    seen.add(id)
    return [{ id, title, url: `https://bbs.kanxue.com/thread-${id}.htm` }]
  })
}

function sohuHome(html: string): { id: string; title: string; url: string }[] {
  const seen = new Set<string>()
  const pattern =
    /href="(?:https?:)?\/\/(?:m|www)\.sohu\.com\/a\/(\d+)_(\d+)[^"]*"[^>]*>[\s\S]{0,1200}?<footer class="title"[^>]*>([^<]+)<\/footer>/g

  return [...html.matchAll(pattern)].flatMap((match) => {
    const id = match[1]
    const authorId = match[2]
    const title = match[3]?.replace(/\s+/g, ' ').trim()
    if (!id || !authorId || !title || seen.has(id)) return []
    seen.add(id)
    return [{ id, title, url: `https://m.sohu.com/a/${id}_${authorId}` }]
  })
}

async function readKanxue(url: string, fetch: typeof globalThis.fetch): Promise<{ id: string; title: string; url: string }[]> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Kanxue returned HTTP ${response.status}`)
  const rows = threads(await response.text())
  if (rows.length === 0) throw new Error('Invalid Kanxue threads')
  return rows
}

/** Session-backed flows that have no public feed document. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('看雪论坛', 'https://bbs.kanxue.com', {
    F3: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://bbs.kanxue.com'], maxRequests: 1,
      parameters: [{ name: 'forum', required: true }],
      input: { kind: 'community', argument: 'forum', pattern: '[1-9][0-9]{0,3}' },
      fields: { id: 'id', title: 'title', url: 'url' },
      read: async ({ args, fetch }) => {
        const forum = typeof args.forum === 'number' ? String(args.forum) : typeof args.forum === 'string' ? args.forum : ''
        if (!FORUM.test(forum)) throw new Error('Invalid Kanxue forum')
        return readKanxue(`https://bbs.kanxue.com/forum-${forum}.htm?orderby=tid`, fetch)
      },
    },
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://bbs.kanxue.com'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url' },
      read: ({ fetch }) => readKanxue('https://bbs.kanxue.com/forum-161.htm?orderby=views', fetch),
    },
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://bbs.kanxue.com'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url' },
      read: ({ fetch }) => readKanxue('https://bbs.kanxue.com/', fetch),
    },
  }, {
    loginUrl: `${KANXUE}/`,
    search: { flow: 'F5', command: {
      driver: 'local', browser: true, authentication: 'required', origin: `${KANXUE}/`, authPage: kanxueActor,
      args: {}, parameters: [{ name: 'query', required: true }],
      input: { kind: 'query', argument: 'query', pattern: '[^\\r\\n]{1,512}' }, read: kanxueSearch,
    } },
    detail: { input: 'url', command: {
      driver: 'local', browser: true, authentication: 'required', origin: `${KANXUE}/`, authPage: kanxueActor,
      args: {}, parameters: [{ name: 'thread', required: true }],
      input: { kind: 'url', argument: 'thread', pattern: 'https://bbs\\.kanxue\\.com/thread-[1-9][0-9]{0,15}\\.htm' }, read: kanxueSignedDetail,
    } },
  }),
  defineFeedSource('搜狐新闻', 'https://m.sohu.com', {
    F1: {
      driver: 'local', browser: false, args: {}, networkOrigins: ['https://m.sohu.com'], maxRequests: 1,
      fields: { id: 'id', title: 'title', url: 'url' },
      read: async ({ fetch }) => {
        const response = await fetch('https://m.sohu.com/limit')
        if (!response.ok) throw new Error(`Sohu homepage returned HTTP ${response.status}`)
        const rows = sohuHome(await response.text())
        if (rows.length === 0) throw new Error('Invalid Sohu homepage')
        return rows
      },
    },
  }),
]
