/** Personalized Google News, Discover, and Discover activity in provider browser pages. */
import {
  defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor,
  type LocalFeedReader, type OpenCliFeedDescriptor,
} from '../../feed-descriptor.ts'

const NEWS = 'https://news.google.com'
const GOOGLE = 'https://www.google.com'
const ACTIVITY = 'https://myactivity.google.com'
const NEWS_LOCALE = 'hl=en-US&gl=US&ceid=US%3Aen'
const NEWS_HOME = `${NEWS}/home?${NEWS_LOCALE}`
const NEWS_RECOMMENDATIONS = `${NEWS}/foryou?${NEWS_LOCALE}`
const DISCOVER_HOME = `${GOOGLE}/?hl=en`
// Chrome's native Discover menu uses My Activity product 50.
const DISCOVER_ACTIVITY = `${ACTIVITY}/myactivity?product=50&hl=en`
const ACTIVITY_HOME = `${ACTIVITY}/?hl=en`
const MAX_ROWS = 40

type FeedPage = NonNullable<Parameters<LocalFeedReader>[0]['page']>
type View = 'news' | 'discover' | 'activity'
type Row = { id: string; url: string; title: string }

const parseGooglePage = ({ origin, view, maxRows }: {
  origin: string
  view: View | null
  maxRows: number
}): { actor: string | null; rows: readonly Row[] } => {
  if (location.origin !== origin) throw new Error('Unexpected Google feed page')
  const accounts = new Set<string>()
  for (const node of document.querySelectorAll('#gb a[aria-label], #gb a[title]')) {
    const label = node.getAttribute('aria-label') ?? node.getAttribute('title') ?? ''
    const href = node.getAttribute('href')
    const target = href && URL.parse(href, location.href)
    if (!target || target.origin !== 'https://accounts.google.com' || target.username || target.password
      || !['/SignOutOptions', '/AccountChooser'].includes(target.pathname)) continue
    const address = /^Google Account:\s*[\s\S]{1,250}\(([a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,})\)\s*$/i.exec(label)?.[1]
    if (address && address.length <= 254) accounts.add(address.toLowerCase())
  }
  const actor = accounts.size === 1 ? accounts.values().next().value ?? null : null
  if (!actor || !view) return { actor, rows: [] }

  const rows = new Map<string, Row>()
  const value = (node: Element | null) => node?.textContent.replace(/\s+/g, ' ').trim() ?? ''
  const visible = (node: Element) => !node.closest('[hidden], [aria-hidden="true"]')
  const outbound = (node: Element) => {
    const href = node.getAttribute('href')
    let url = href && URL.parse(href, location.href)
    if (url && url.origin === 'https://www.google.com' && url.pathname === '/url') {
      const destination = url.searchParams.get('url') ?? url.searchParams.get('q')
      url = destination ? URL.parse(destination) : null
    }
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || url.origin === origin
      || /(^|\.)(?:google\.com|googleusercontent\.com|gstatic\.com|doubleclick\.net)$/i.test(url.hostname)
      || url.href.length > 2048) return undefined
    url.hash = ''
    return url.href
  }
  const add = (id: string, url: string, title: string) => {
    if (title && title.length <= 512 && rows.size < maxRows && !rows.has(id)) rows.set(id, { id, url, title })
  }

  if (view === 'news') {
    if (location.pathname !== '/foryou') throw new Error('Google News For you opened another view')
    const section = document.querySelector('main')
    if (!section || !visible(section)) throw new Error('Google News For you view is unavailable')
    for (const a of section.querySelectorAll('a[href]')) {
      if (!visible(a)) continue
      const href = a.getAttribute('href')
      const url = href && URL.parse(href, location.href)
      const id = url && /^\/(?:read|articles)\/([A-Za-z0-9_-]{16,1500})\/?$/.exec(url.pathname)?.[1]
      if (!id || url.origin !== origin || url.username || url.password) continue
      add(id, `${origin}/read/${id}`, value(a))
    }
  } else if (view === 'discover') {
    if (location.pathname !== '/') throw new Error('Google Discover opened another view')
    const heading = [...document.querySelectorAll('h1, h2, h3, [role="heading"]')]
      .find(node => value(node) === 'Discover' && visible(node))
    const section = heading?.closest('section, [role="region"], main')
    if (!section) throw new Error('Google Discover is unavailable for this account or region')
    for (const a of section.querySelectorAll('a[href]')) {
      if (!visible(a) || a.closest('nav, footer, header, [role="navigation"]')) continue
      const title = value(a.querySelector('h2, h3, h4, [role="heading"]'))
        || (a.closest('h2, h3, h4, [role="heading"], article') ? value(a) : '')
      const url = title && outbound(a)
      if (url) add(url, url, title)
    }
  } else {
    if (location.pathname !== '/myactivity' || new URL(location.href).searchParams.get('product') !== '50') {
      throw new Error('Google My Activity did not apply the Discover filter')
    }
    const main = document.querySelector('main, [role="main"]')
    if (!main || ![...main.querySelectorAll('button, [role="button"], h1, h2, h3, [role="heading"]')]
      .some(node => value(node) === 'Discover' && visible(node))) {
      throw new Error('Google My Activity Discover filter is unavailable')
    }
    for (const a of main.querySelectorAll('a[href]')) {
      if (!visible(a) || a.closest('nav, footer, header, [role="navigation"]')) continue
      const card = a.closest('article, li, [role="article"], [role="listitem"]')
      const explicit = /^(?:Visited|Viewed|Read) (.+)$/.exec(value(a))?.[1]
      const title = explicit ?? (card && /^(?:Visited|Viewed|Read)\s/.test(value(card)) ? value(a) : '')
      const url = title && outbound(a)
      if (url && title) add(url, url, title)
    }
  }
  if (!rows.size) throw new Error('Google did not return readable items for the selected feed')
  return { actor, rows: [...rows.values()] }
}

function readGooglePage(page: Pick<FeedPage, 'evaluate'>, origin: string, view: View | null) {
  return page.evaluate(parseGooglePage, { origin, view, maxRows: MAX_ROWS })
}

function googleCommand(view: View, authUrl: string, targetUrl: string): FeedCommand {
  const origin = new URL(authUrl).origin
  const authPage: FeedPageActor = {
    url: authUrl,
    verifyActor: async page => (await readGooglePage(page, origin, null)).actor,
  }
  const read: LocalFeedReader = async ({ page }) => {
    if (!page) throw new FeedAuthRequiredError()
    const actor = await authPage.verifyActor(page)
    if (!actor) throw new FeedAuthRequiredError()
    if (targetUrl !== authUrl) await page.goto(targetUrl)
    const capture = await readGooglePage(page, origin, view)
    if (capture.actor !== actor) throw new FeedAuthRequiredError()
    if (targetUrl !== authUrl) await page.goto(authUrl)
    if (await authPage.verifyActor(page) !== actor) throw new FeedAuthRequiredError()
    return capture.rows
  }
  return { driver: 'local', browser: true, authentication: 'required', args: {}, origin: authUrl, networkOrigins: [origin], authPage, read }
}

/** Collect only the signed-in Google News For you view. */
export const googleNewsRecommendations = defineFeedSource('Google News', NEWS, {
  F1: googleCommand('news', NEWS_HOME, NEWS_RECOMMENDATIONS),
}, { loginUrl: NEWS_HOME })

/** Collect the signed-in Discover panel and its product-filtered browsing activity. */
export const googleDiscoverFeeds = defineFeedSource('Google Discover', GOOGLE, {
  F1: googleCommand('discover', DISCOVER_HOME, DISCOVER_HOME),
  F6: googleCommand('activity', ACTIVITY_HOME, DISCOVER_ACTIVITY),
}, { loginUrl: DISCOVER_HOME })

const VENTURE = 'https://venturebeat.com'
const VENTURE_AUTHOR = /^\/author\/[a-z0-9]+(?:-[a-z0-9]+){0,12}\/?$/
const VENTURE_SECTION = '[a-z][a-z0-9-]{1,50}'
const VENTURE_ARTICLE = '[a-z0-9][a-z0-9-]{3,220}'
const VENTURE_PATH = `/(?!author/|category/|tag/|event/|search/|wp-content/)${VENTURE_SECTION}/(${VENTURE_ARTICLE})/?`
const VENTURE_PATH_REGEX = new RegExp(`^${VENTURE_PATH}$`)

const ventureAuthorRead: LocalFeedReader = async ({ page, args }) => {
  const selected = typeof args.author === 'string' ? URL.parse(args.author) : null
  if (!page || !selected || selected.origin !== VENTURE || selected.username || selected.password
    || selected.href.length > 240 || selected.search || selected.hash || !VENTURE_AUTHOR.test(selected.pathname)) {
    throw new Error('Select a VentureBeat author profile')
  }
  const target = selected.href.replace(/\/$/, '')
  await page.goto(target)
  return page.evaluate(({ target, maxRows, articlePath }) => {
    const origin = new URL(target).origin
    const url = (href: string) => {
      const parsed = URL.parse(href, location.href)
      return parsed?.origin === origin && !parsed.username && !parsed.password ? parsed : null
    }
    const value = (node: Element | null) => node?.textContent.replace(/\s+/g, ' ').trim() ?? ''
    const headline = (a: Element) => a.closest('h2, h3, h4') || a.querySelector('h2, h3, h4')
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    if (location.href.replace(/\/$/, '') !== target || !canonical || url(canonical)?.href.replace(/\/$/, '') !== target) {
      throw new Error('VentureBeat author page is unavailable')
    }
    const main = document.querySelector('main, [role="main"]')
    const name = main?.querySelector('h1')
    if (!main || !name || !value(name)) throw new Error('VentureBeat author listing is unavailable')
    const articlePattern = new RegExp(articlePath)
    const items = new Map<string, Row & { publishedAt?: string }>()
    for (const heading of main.querySelectorAll('h2, h3, h4')) {
      if (heading.closest('[hidden], [aria-hidden="true"], nav, footer, aside')) continue
      const a = heading.closest('a[href]') ?? heading.querySelector('a[href]')
      const href = a?.getAttribute('href')
      const article = href && url(href)
      const title = value(heading)
      if (!a || !article || !articlePattern.test(article.pathname) || !title || title.length > 512) continue
      let card: Element | null = a.parentElement
      while (card && card !== main) {
        const links = [...card.querySelectorAll('a[href]')]
        if (links.some(link => link !== a && headline(link) && value(link) !== title)) break
        const byline = links.find(link => url(link.getAttribute('href') ?? '')?.href.replace(/\/$/, '') === target
          && value(link) === value(name))
        if (byline) {
          const canonical = `${origin}${article.pathname.replace(/\/$/, '')}`
          const date = card.querySelector('time')?.getAttribute('datetime')
          const publishedAt = date && Number.isFinite(Date.parse(date)) ? new Date(date).toISOString() : undefined
          if (!items.has(canonical)) items.set(canonical, { id: canonical, url: canonical, title, ...(publishedAt && { publishedAt }) })
          break
        }
        card = card.parentElement
      }
      if (items.size === maxRows) break
    }
    if (!items.size) throw new Error('VentureBeat returned no articles by the selected author')
    return [...items.values()]
  }, { target, maxRows: MAX_ROWS, articlePath: VENTURE_PATH_REGEX.source })
}

const ventureArticleRead: LocalFeedReader = async ({ page, args }) => {
  const selected = typeof args.article === 'string' ? URL.parse(args.article) : null
  const slug = selected && VENTURE_PATH_REGEX.exec(selected.pathname)?.[1]
  if (!page || !selected || selected.origin !== VENTURE || selected.username || selected.password || selected.search || selected.hash
    || !slug) {
    throw new Error('Select a VentureBeat article')
  }
  const target = selected.href.replace(/\/$/, '')
  await page.goto(target)
  return page.evaluate(({ target, slug }) => {
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    if (location.href.replace(/\/$/, '') !== target || !canonical || URL.parse(canonical, target)?.href.replace(/\/$/, '') !== target) {
      throw new Error('VentureBeat opened a different article')
    }
    const visible = (node: Element) => {
      if (node.closest('[hidden], [aria-hidden="true"], template')) return false
      for (let element: Element | null = node; element; element = element.parentElement) {
        const style = getComputedStyle(element)
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false
      }
      return true
    }
    const article = document.getElementById(`vb-article-${slug}`)
    const heading = article?.querySelector('h1')
    const body = article?.querySelector('.article-body')
    const title = heading?.textContent.trim()
    if (article?.tagName !== 'ARTICLE' || !title || !heading || !body || !visible(heading) || !visible(body)) {
      throw new Error('VentureBeat article body is unavailable')
    }
    const visibleText = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
      if (!(node instanceof Element) || node.matches('script, style, template') || !visible(node)) return ''
      return [...node.childNodes].map(visibleText).join('')
    }
    const content = [...body.querySelectorAll('p, h2, h3, blockquote, li')]
      .filter(node => visible(node) && !node.querySelector('p, h2, h3, blockquote, li'))
      .map(node => visibleText(node).trim()).filter(Boolean).join('\n\n')
    if (!content) throw new Error('VentureBeat returned no readable article body')
    const date = article.querySelector('time')?.getAttribute('datetime')
    const publishedAt = date && Number.isFinite(Date.parse(date)) ? new Date(date).toISOString() : undefined
    return [{ id: target, url: target, title, content, ...(publishedAt && { publishedAt }) }]
  }, { target, slug })
}

/** Read the chosen author's public articles and their rendered article bodies. */
export const ventureBeatAuthor = defineFeedSource('VentureBeat', VENTURE, {
  F5: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: ventureAuthorRead,
    input: { kind: 'account', argument: 'author', pattern: 'https://venturebeat\\.com/author/[a-z0-9]+(?:-[a-z0-9]+){0,12}/?' },
    parameters: [{ name: 'author', required: true }],
  },
}, {
  publicVerificationUrl: `${VENTURE}/`,
  detail: { input: 'url', command: {
    driver: 'local', browser: true, authentication: 'anonymous', args: {}, read: ventureArticleRead,
    input: { kind: 'url', argument: 'article', pattern: `https://venturebeat\\.com${VENTURE_PATH}` },
    parameters: [{ name: 'article', required: true }],
    fields: { content: 'content', contentFormat: 'text', publishedAt: 'publishedAt' },
  } },
})

/** Google and VentureBeat readers supplied by the Desktop bundle. */
export const wave4D11NewsFeeds: readonly OpenCliFeedDescriptor[] = [
  googleNewsRecommendations, googleDiscoverFeeds, ventureBeatAuthor,
]
