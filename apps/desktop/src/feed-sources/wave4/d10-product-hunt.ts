/** Product Hunt launches from makers and tags followed by the verified viewer. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.producthunt.com'
const HOME = `${ORIGIN}/`
const TAG_PAGE_SIZE = 15

type FeedPage = NonNullable<Parameters<LocalFeedReader>[0]['page']>
type View = 'actor' | 'following' | 'topics' | 'maker' | 'tag-launches'
type Row = { id: string; title: string; url: string; summary: string; publishedAt?: string }
type Actor = { id: string; username: string }

const captureProductHuntPage = ({ origin, view, pathname, maker, tagPageSize }: {
  origin: string
  view: View
  pathname: string
  maker?: string
  tagPageSize: number
}): { actor: Actor | null; rows: readonly Row[] } => {
  const expectedSearch = view === 'tag-launches' ? '?order=recent_launches' : ''
  if (location.origin !== origin || location.pathname !== pathname || location.search !== expectedSearch || location.hash) {
    throw new Error('Product Hunt opened another view')
  }
  const helpers = {
    record(value: unknown): Record<string, unknown> | undefined {
      return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
    },
    lookup(data: Record<string, unknown> | undefined, value: unknown) {
      const entry = this.record(value)
      const pointer = entry?.__ref
      return typeof pointer === 'string' ? this.record(data?.[pointer]) : entry
    },
    text(this: void, node: Element | null) {
      return node?.textContent.replace(/\s+/g, ' ').trim() ?? ''
    },
    urlOf(this: void, anchor: Element) {
      const href = anchor.getAttribute('href')
      const url = href ? URL.parse(href, origin) : null
      return url && url.origin === origin && !url.username && !url.password ? url : undefined
    },
  }
  const cache = helpers.record(Reflect.get(window, 'apolloClient'))?.cache
  const extract: unknown = cache && typeof cache === 'object' ? Reflect.get(cache, 'extract') : undefined
  const data = typeof extract === 'function' ? helpers.record(Reflect.apply(extract, cache, [])) : undefined
  const root = helpers.record(data?.ROOT_QUERY)
  const viewer = helpers.lookup(data, root?.viewer)
  const user = helpers.lookup(data, viewer?.user)
  const id = user?.id
  const username = user?.username
  const signedOut = document.querySelector('header [data-test="header-nav-link-sign-in"]')
  if (!user && signedOut) return { actor: null, rows: [] }
  if (typeof id !== 'string' || !/^\d{1,40}$/.test(id) || typeof username !== 'string'
    || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(username) || signedOut) {
    throw new Error('Product Hunt account unavailable in this browser view')
  }
  const actor = { id, username }
  if (view === 'actor') return { actor, rows: [] }

  if (view === 'tag-launches') {
    const slug = /^\/topics\/([a-z0-9][a-z0-9-]{0,119})$/.exec(pathname)?.[1]
    const fail = 'Product Hunt recent launch tag data unavailable'
    if (!slug || !root) throw new Error(fail)
    const topic = helpers.lookup(data, root[`topic(${JSON.stringify({ slug })})`])
    if (topic?.slug !== slug || typeof topic.name !== 'string' || !topic.name.trim()) throw new Error(fail)
    const connectionKeys = Object.keys(topic).filter((key) => {
      if (!key.startsWith('products({') || !key.endsWith('})')) return false
      const args = helpers.record(JSON.parse(key.slice('products('.length, -1)))
      return args?.order === 'most_recent_launch' && args.onlyHasFeaturedPosts === true
        && args.liveOnly === true && args.first === tagPageSize
    })
    const [connectionKey] = connectionKeys
    const connection = connectionKeys.length === 1 && connectionKey ? helpers.lookup(data, topic[connectionKey]) : undefined
    const edges = connection?.edges
    if (!Array.isArray(edges) || edges.length > tagPageSize || typeof connection?.totalCount !== 'number'
      || (edges.length === 0 && connection.totalCount !== 0)) throw new Error(fail)
    const launches = new Map<string, Row>()
    for (const edge of edges) {
      const product = helpers.lookup(data, helpers.record(edge)?.node)
      const launch = helpers.lookup(data, product?.latestLaunch)
      const { id: postId, scheduledAt } = launch ?? {}
      const { slug: productSlug, name, tagline } = product ?? {}
      if (typeof postId !== 'string' || !/^\d{1,40}$/.test(postId)
        || typeof scheduledAt !== 'string' || !Number.isFinite(Date.parse(scheduledAt))
        || typeof productSlug !== 'string' || !/^[a-z0-9][a-z0-9-]{0,119}$/.test(productSlug)
        || typeof name !== 'string' || !name.trim() || launches.has(postId)) throw new Error(fail)
      const description = typeof tagline === 'string' && tagline.trim() ? ` · ${tagline.trim()}` : ''
      launches.set(postId, {
        id: `featured-launch-${postId}`, title: name.trim(), url: `${origin}/products/${productSlug}`,
        publishedAt: new Date(scheduledAt).toISOString(),
        summary: `Product Hunt · featured launch in followed tag ${topic.name}${description}`,
      })
    }
    return { actor, rows: [...launches.values()] }
  }

  const { text, urlOf } = helpers
  const rows = {
    values: new Map<string, Row>(),
    add(key: string, title: string, url: URL, summary: string) {
      if (title && title.length <= 512 && !this.values.has(key)) this.values.set(key, { id: key, title, url: url.href, summary })
    },
  }
  if (view === 'following') {
    if (pathname !== `/@${actor.username}/following` || text(document.querySelector('main h2')) !== 'Following') {
      throw new Error('Product Hunt Following is unavailable')
    }
    for (const anchor of document.querySelectorAll('main a[data-test^="user-image-link-"][href]')) {
      const url = urlOf(anchor)
      const handle = url && /^\/@([A-Za-z0-9][A-Za-z0-9_.-]{0,79})$/.exec(url.pathname)?.[1]
      const actorId = /^user-image-link-(\d{1,40})$/.exec(anchor.getAttribute('data-test') ?? '')?.[1]
      if (url && handle && actorId && actorId !== actor.id && !url.search && !url.hash) {
        rows.add(`maker-${actorId}`, anchor.getAttribute('aria-label')?.trim() ?? '', url, 'Product Hunt · followed maker')
      }
    }
    if (!rows.values.size) {
      const counter = [...document.querySelectorAll('a[href]')].find(link => urlOf(link)?.pathname === pathname)
      if (text(counter ?? null) !== '0 following') throw new Error('Product Hunt did not return the followed makers')
    }
  } else if (view === 'topics') {
    const buttons = [...document.querySelectorAll('button[data-test="topic-follow-button"]')]
    if (text(document.querySelector('h1')) !== 'Launch tags' || !buttons.length) throw new Error('Product Hunt launch tags unavailable')
    for (const button of buttons) {
      if (text(button) !== 'Following') continue
      const anchor = button.parentElement?.querySelector('a[href^="/topics/"]')
      const url = anchor && urlOf(anchor)
      const slug = url && /^\/topics\/([a-z0-9][a-z0-9-]{0,119})$/.exec(url.pathname)?.[1]
      if (url && slug && !url.search && !url.hash) rows.add(`topic-${slug}`, text(anchor.firstElementChild), url, 'Product Hunt · followed launch tag')
    }
  } else {
    const section = document.querySelector('main #maker')
    if (!section) return { actor, rows: [] }
    if (text(section.querySelector('h2')) !== 'Maker History') throw new Error('Product Hunt Maker History unavailable')
    for (const anchor of section.querySelectorAll('[data-test="maker-history-product"] a[href^="/products/"]')) {
      const url = urlOf(anchor)
      const product = url && /^\/products\/([a-z0-9][a-z0-9-]{0,119})$/.exec(url.pathname)?.[1]
      const launch = url?.searchParams.get('launch')
      if (!url || !product || url.hash || [...url.searchParams.keys()].some(key => key !== 'launch')
        || (launch && !/^[a-z0-9][a-z0-9-]{0,119}$/.test(launch))) continue
      rows.add(`launch-${product}${launch ? `-${launch}` : ''}`, text(anchor), url, `Product Hunt · launch by followed maker ${maker}`)
    }
  }
  return { actor, rows: [...rows.values.values()] }
}

function capture(page: Pick<FeedPage, 'evaluate'>, view: View, pathname: string, maker?: string) {
  return page.evaluate(captureProductHuntPage, { origin: ORIGIN, view, pathname, tagPageSize: TAG_PAGE_SIZE,
    ...(maker === undefined ? {} : { maker }) })
}

const authPage: FeedPageActor = {
  url: HOME,
  verifyActor: async page => (await capture(page, 'actor', '/')).actor?.id ?? null,
}

const readFollowing: LocalFeedReader = async ({ page, args }) => {
  const selected = typeof args.followed === 'string' ? URL.parse(args.followed) : null
  if (!selected || selected.origin !== ORIGIN || selected.username || selected.password || selected.port || selected.search || selected.hash
    || !/^\/(?:@[A-Za-z0-9][A-Za-z0-9_.-]{0,79}|topics\/[a-z0-9][a-z0-9-]{0,119})$/.test(selected.pathname)) {
    throw new Error('Select one followed Product Hunt maker or launch tag URL')
  }
  if (!page) throw new FeedAuthRequiredError()
  const { actor } = await capture(page, 'actor', '/')
  if (!actor) throw new FeedAuthRequiredError()
  const readPage = async (view: View, path: string, maker?: string) => {
    const url = new URL(path, ORIGIN)
    if (view === 'tag-launches') url.searchParams.set('order', 'recent_launches')
    await page.goto(url.href)
    const result = await capture(page, view, path, maker)
    if (result.actor?.id !== actor.id || result.actor.username !== actor.username) throw new FeedAuthRequiredError()
    return result.rows
  }
  const isMaker = selected.pathname.startsWith('/@')
  const followed = await readPage(isMaker ? 'following' : 'topics', isMaker ? `/@${actor.username}/following` : '/topics')
  const resource = followed.find(row => row.url === selected.href)
  if (!resource) throw new Error('Selected Product Hunt resource is not present in the visible followed list')
  const launches = new Map<string, Row>()
  for (const row of await readPage(isMaker ? 'maker' : 'tag-launches', selected.pathname, resource.title)) {
    if (!launches.has(row.id)) launches.set(row.id, row)
  }
  await page.goto(HOME)
  if (await authPage.verifyActor(page) !== actor.id) throw new FeedAuthRequiredError()
  return [...launches.values()].sort((left, right) => (right.publishedAt ?? '').localeCompare(left.publishedAt ?? ''))
}

/** Visible native launches for one explicitly selected maker or tag verified in the visible followed list. */
export const productHuntBrowserFeeds = defineFeedSource('Product Hunt', ORIGIN, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: HOME, authPage, read: readFollowing,
    input: { kind: 'url', argument: 'followed', pattern: 'https://www\\.producthunt\\.com/(?:@[A-Za-z0-9][A-Za-z0-9_.-]{0,79}|topics/[a-z0-9][a-z0-9-]{0,119})' },
    parameters: [{ name: 'followed', required: true }],
  },
}, { loginUrl: HOME })
