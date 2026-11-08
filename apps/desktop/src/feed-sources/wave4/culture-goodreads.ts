/** The connected Goodreads member's following list and selected bookshelf. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.goodreads.com'
const HOME = ORIGIN + '/'
const USER = /^\/user\/show\/([1-9]\d{0,14})(?:[.-][a-z0-9_-]{1,100})?$/i
const BOOK = /^\/book\/show\/([1-9]\d{0,14})(?:[.-][^/]{1,200})?$/
const SHELF = /^[a-z0-9][a-z0-9_-]{0,79}$/

const actor: FeedPageActor = {
  url: HOME,
  verifyActor: async (page) => {
    const id = await page.evaluate((origin) => {
      if (location.origin !== origin) return undefined
      const { ReactStores } = window as Window & {
        ReactStores?: { CurrentUserStore?: { getState?: () => { currentUser?: { profileUrl?: string } | null } } }
      }
      const user = ReactStores?.CurrentUserStore?.getState?.().currentUser
      if (user?.profileUrl) return user.profileUrl
      const navigation = document.querySelector('.siteHeader__subNav--profile a[href^="/user/show/"]')
      if (navigation) return navigation.getAttribute('href')
      if (!user && document.querySelector('a[href="/user/sign_in"], form[action*="/user/sign_in"]')) return null
      return undefined
    }, ORIGIN)
    if (id === null) return null
    const target = typeof id === 'string' ? URL.parse(id, ORIGIN) : null
    const member = target?.origin === ORIGIN && !target.username && !target.password && USER.exec(target.pathname)?.[1]
    if (!member) throw new Error('Goodreads account identity unavailable')
    return member
  },
}

const privateCommand = {
  driver: 'local', browser: true, authentication: 'required', args: {}, origin: HOME,
  authPage: actor, networkOrigins: [ORIGIN], maxRequests: 1,
} as const

const following: FeedCommand = {
  ...privateCommand,
  async read({ page }: Parameters<LocalFeedReader>[0]) {
    if (!page) throw new FeedAuthRequiredError()
    const owner = await actor.verifyActor(page)
    if (!owner) throw new FeedAuthRequiredError()
    await page.goto(ORIGIN + '/friend')
    const link = await page.evaluate((origin) => {
      if (location.origin !== origin) return undefined
      return [...document.querySelectorAll('a[href]')].find((anchor) => {
        const title = anchor.textContent.trim().replace(/\s+/g, ' ').replace(/’/g, "'")
        return /^people (?:you're|you are) following$/i.test(title)
      })?.getAttribute('href')
    }, ORIGIN)
    const target = link && URL.parse(link, ORIGIN)
    const selectedUser = target && /^\/user\/([1-9]\d{0,14})(?:-[a-z0-9_-]{1,100})?\/following\/?$/i.exec(target.pathname)?.[1]
    const friendOwner = target && /^\/friend\/user\/([1-9]\d{0,14})(?:-[a-z0-9_-]{1,100})?\/?$/i.exec(target.pathname)?.[1]
    const followingPage = target && (/^\/(?:friend(?:\/list)?|author_followings)\/?$/.test(target.pathname)
      || selectedUser === owner || friendOwner === owner)
    if (!target || target.origin !== ORIGIN || target.username || target.password || !followingPage
      || [...target.searchParams.keys()].some(key => !/^(?:tab|view|show|sort|page|ref)$/.test(key))) {
      throw new Error('Goodreads following navigation unavailable')
    }
    target.hash = ''
    if (target.href !== ORIGIN + '/friend') await page.goto(target.href)
    if (await actor.verifyActor(page) !== owner) throw new FeedAuthRequiredError()
    const rows = await page.evaluate(({ origin, path, query }) => {
      if (location.origin !== origin || location.pathname !== path || location.search !== query) return null
      const content = document.querySelector('.leftContainer')
      const heading = content?.querySelector('h1')
      if (!content || !/(?:following|followed people)/i.test(heading?.textContent ?? '')) return null
      const links = Array.from(content.querySelectorAll<HTMLAnchorElement>('a[href^="/user/show/"], a[href^="/author/show/"]'))
        .slice(0, 100).map(link => ({ href: link.getAttribute('href'), title: link.textContent.trim() }))
      if (!links.length
        && !/not following (?:anyone|any members|any authors)|no people (?:are )?being followed/i.test(content.textContent)) return null
      return links
    }, { origin: ORIGIN, path: target.pathname, query: target.search })
    if (!rows) throw new Error('Goodreads did not return the native following list')
    const items = new Map<string, { id: string; title: string; url: string }>()
    for (const row of rows) {
      if (!row.href || !row.title) continue
      const url = URL.parse(row.href, ORIGIN)
      if (url?.origin !== ORIGIN || url.username || url.password) continue
      const member = USER.exec(url.pathname)?.[1]
      const author = /^\/author\/show\/([1-9]\d{0,14})(?:[.-][^/]{1,160})?$/.exec(url.pathname)?.[1]
      if ((member && member !== owner) || author) {
        const id = author ? `author:${author}` : `member:${member}`
        items.set(id, { id, title: row.title.slice(0, 512), url: ORIGIN + url.pathname })
      }
      if (items.size === 25) break
    }
    if (rows.length && !items.size) throw new Error('Invalid Goodreads following records')
    return [...items.values()]
  },
}

const shelf: FeedCommand = {
  ...privateCommand,
  input: { kind: 'channel', argument: 'shelf', pattern: SHELF.source },
  parameters: [{ name: 'shelf', required: true }],
  async read({ args, page }: Parameters<LocalFeedReader>[0]) {
    if (!page) throw new FeedAuthRequiredError()
    if (typeof args.shelf !== 'string' || !SHELF.test(args.shelf)) throw new Error('Invalid Goodreads shelf')
    const owner = await actor.verifyActor(page)
    if (!owner) throw new FeedAuthRequiredError()
    const target = new URL(`/review/list/${owner}`, ORIGIN)
    target.searchParams.set('shelf', args.shelf)
    target.searchParams.set('sort', args.shelf === 'read' ? 'date_read' : 'date_added')
    target.searchParams.set('order', 'd')
    await page.goto(target.href)
    if (await actor.verifyActor(page) !== owner) throw new FeedAuthRequiredError()
    const rows = await page.evaluate(({ origin, owner, shelf }) => {
      if (location.origin !== origin || !new RegExp(`^/review/list/${owner}(?:-[a-z0-9_-]+)?$`, 'i').test(location.pathname)
        || new URLSearchParams(location.search).get('shelf') !== shelf) return null
      const body = document.querySelector('#booksBody')
      if (!body) return null
      return Array.from(body.querySelectorAll('tr.bookalike.review, tr[id^="review_"]')).slice(0, 25).map((row) => {
        const link = row.querySelector('.field.title a[href^="/book/show/"]')
        return {
          href: link?.getAttribute('href'),
          title: link?.getAttribute('title') ?? link?.textContent.trim(),
          dateRead: row.querySelector('.field.date_read .date_read_value, .field.date_read .value')?.textContent.trim(),
        }
      })
    }, { origin: ORIGIN, owner, shelf: args.shelf })
    if (!rows) throw new Error('Goodreads did not return the selected bookshelf')
    return rows.map((row) => {
      const url = row.href && URL.parse(row.href, ORIGIN)
      const id = url && url.origin === ORIGIN && !url.username && !url.password && BOOK.exec(url.pathname)?.[1]
      if (!id || !row.title) throw new Error('Invalid Goodreads bookshelf entry')
      const dateRead = row.dateRead && row.dateRead !== 'not set' ? row.dateRead.slice(0, 80) : undefined
      return { id, url: ORIGIN + url.pathname, title: row.title.slice(0, 512),
        ...(args.shelf === 'read' && dateRead && { summary: `Date read · ${dateRead}` }) }
    })
  },
}

/** Native Goodreads following and account shelf pages. */
export const goodreadsCultureFeed = defineFeedSource('Goodreads', ORIGIN, { F2: following, F6: shelf }, {
  loginUrl: ORIGIN + '/user/sign_in',
})
