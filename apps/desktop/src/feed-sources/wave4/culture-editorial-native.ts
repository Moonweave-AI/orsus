/** Read film and design selections published by their platform editorial teams. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const DRIBBBLE = 'https://dribbble.com'
const SELECT = '/shots/recent'
const FOLLOWING = '/shots/following'
const LETTERBOXD = 'https://letterboxd.com'
const PICKS = '/crew/list/letterboxd-crew-picks-films/'
const SHOT = 'https://dribbble\\.com/shots/[1-9][0-9]{0,15}-[A-Za-z0-9_-]{1,180}'
const QUERY = '[\\p{L}\\p{N} _-]{1,80}'

async function readDribbble<T>(read: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + 4000
  for (;;) {
    try {
      return await read()
    } catch (error) {
      if (!(error instanceof Error) || Date.now() >= deadline
        || !/execution context was destroyed|cannot find context with specified id/i.test(error.message)) throw error
      await new Promise(resolve => setTimeout(resolve, 200))
    }
  }
}

const dribbbleActor: FeedPageActor = {
  url: DRIBBBLE + SELECT,
  verifyActor(page) {
    return readDribbble(() => page.evaluate(async (origin) => {
      const until = Date.now() + 6000
      do {
        if (location.origin !== origin) throw new Error('Unexpected Dribbble document')
        const user = (window as Window & {
          Dribbble?: { JsConfig?: { user?: { isLoggedIn?: boolean; id?: unknown } } }
        }).Dribbble?.JsConfig?.user
        if (user?.isLoggedIn === false) return null
        if (user?.isLoggedIn === true) {
          const id = typeof user.id === 'number' && Number.isSafeInteger(user.id) ? String(user.id) : user.id
          if (typeof id !== 'string' || !/^[1-9]\d{0,15}$/.test(id)) throw new Error('Invalid Dribbble account')
          return id
        }
        await new Promise(resolve => setTimeout(resolve, 100))
      } while (Date.now() < until)
      throw new Error('Dribbble account state is unavailable')
    }, DRIBBBLE))
  },
}

async function dribbbleGrid(origin: string, requested: string, mode: 'curated' | 'following' | 'search') {
  if (mode === 'following' && location.origin === origin && location.pathname === '/session/new') return null
  if (location.origin !== origin || decodeURIComponent(location.pathname) !== decodeURIComponent(requested)) {
    throw new Error('Dribbble returned a different page')
  }
  const until = Date.now() + 7500
  do {
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    const view = document.querySelector(mode === 'search' ? '.search-results-heading' : '[data-test="filter-active-shot-view"]')?.textContent.trim()
    const label = mode === 'search' ? decodeURIComponent(requested.slice('/search/'.length)) : mode === 'following' ? 'Following' : 'New & Noteworthy'
    const grid = document.querySelector('ol.shots-grid')
    if (grid && canonical === origin + requested && view === label) {
      const items = []
      for (const shot of grid.querySelectorAll('li[data-thumbnail-id]')) {
        if (shot.getAttribute('data-boost-id') || shot.getAttribute('data-is-boost-fallback') === 'true') continue
        const id = shot.getAttribute('data-thumbnail-id')
        const title = shot.querySelector('.shot-title')?.textContent.trim().slice(0, 512)
        const url = URL.parse(shot.querySelector('a.shot-thumbnail-link')?.getAttribute('href') ?? '', origin)
        if (!id || !title || url?.origin !== origin || url.username || url.password || /^\/shots\/(\d+)-/.exec(url.pathname)?.[1] !== id) {
          throw new Error('Invalid Dribbble shot')
        }
        items.push({ id, title, url: origin + url.pathname })
        if (items.length >= 20) break
      }
      return items
    }
    await new Promise(resolve => setTimeout(resolve, 120))
  } while (Date.now() < until)
  throw new Error('Dribbble shot list is unavailable')
}

const editorial: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Dribbble requires its browser page')
  await page.goto(DRIBBBLE + SELECT)
  return readDribbble(() => page.evaluate(dribbbleGrid, DRIBBBLE, SELECT, 'curated'))
}

const following: LocalFeedReader = async ({ page }) => {
  if (!page) throw new FeedAuthRequiredError()
  await page.goto(DRIBBBLE + FOLLOWING)
  const items = await readDribbble(() => page.evaluate(dribbbleGrid, DRIBBBLE, FOLLOWING, 'following'))
  if (!items) throw new FeedAuthRequiredError()
  return items
}

const crewPicks: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('Letterboxd requires its browser page')
  await page.goto(LETTERBOXD + PICKS)
  return page.evaluate((origin, path) => {
    const title = document.querySelector('meta[property="og:title"]')?.getAttribute('content')
    const grid = document.querySelector('ul.poster-list.-grid')
    if (location.origin !== origin || location.pathname !== path || title !== 'Letterboxd Crew Picks Films'
      || document.body.dataset.owner !== 'crew' || !grid) throw new Error('Letterboxd Crew Picks selection is unavailable')
    const films = new Map<string, { id: string; title: string; url: string }>()
    for (const poster of grid.querySelectorAll('li.posteritem [data-item-link][data-item-name]')) {
      const slug = poster.getAttribute('data-item-link')
      const name = poster.getAttribute('data-item-name')?.trim().slice(0, 512)
      if (!slug || !/^\/film\/[a-z0-9][a-z0-9-]{0,149}\/$/.test(slug) || !name) throw new Error('Invalid Letterboxd Crew Picks film')
      films.set(slug, { id: slug, title: name, url: origin + slug })
      if (films.size >= 25) break
    }
    if (!films.size) throw new Error('Letterboxd Crew Picks did not return films')
    return [...films.values()]
  }, LETTERBOXD, PICKS)
}

const dribbbleDetail: LocalFeedReader = async ({ page, args }) => {
  const input = args.input
  if (!page || typeof input !== 'string' || !new RegExp('^' + SHOT + '$').test(input)) throw new Error('Invalid Dribbble shot')
  await page.goto(input)
  return readDribbble(() => page.evaluate(async (expected) => {
    const url = new URL(expected)
    if (location.origin !== url.origin || location.pathname !== url.pathname) throw new Error('Dribbble returned a different shot')
    const until = Date.now() + 7500
    do {
      const title = document.querySelector('meta[property="og:title"]')?.getAttribute('content')?.trim()
      const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
      const summary = document.querySelector('meta[property="og:description"]')?.getAttribute('content')?.trim()
      if (canonical === expected && title && document.querySelector('.shot-header__title')) {
        return [{
          id: /^\/shots\/(\d+)-/.exec(url.pathname)?.[1], title, url: expected,
          ...(summary && { summary: summary.slice(0, 1024) }),
        }]
      }
      await new Promise(resolve => setTimeout(resolve, 120))
    } while (Date.now() < until)
    throw new Error('Dribbble did not return the requested shot')
  }, input))
}

const dribbbleSearch: LocalFeedReader = async ({ page, args }) => {
  if (!page || typeof args.input !== 'string' || !args.input.trim() || !new RegExp('^' + QUERY + '$', 'u').test(args.input)) {
    throw new Error('Invalid Dribbble search')
  }
  const path = '/search/' + encodeURIComponent(args.input.trim())
  await page.goto(DRIBBBLE + path)
  return readDribbble(() => page.evaluate(dribbbleGrid, DRIBBBLE, path, 'search'))
}

const browser = { driver: 'local', browser: true, authentication: 'anonymous', args: {} } as const
const selected = { ...browser, parameters: [{ name: 'input', required: true }] } as const

/** Dribbble's New & Noteworthy and account Following grids, with public shot search and detail. */
export const dribbbleEditorialFeed = defineFeedSource('Dribbble', DRIBBBLE, {
  F1: { ...browser, read: editorial },
  F2: { ...browser, authentication: 'required', origin: dribbbleActor.url, authPage: dribbbleActor, read: following },
}, {
  loginUrl: DRIBBBLE + '/session/new',
  search: { flow: 'F1', command: { ...selected, input: { kind: 'query', argument: 'input', pattern: '[^\\u0000-\\u001f\\u007f/?#]{1,80}' }, read: dribbbleSearch } },
  detail: { input: 'url', command: { ...selected, input: { kind: 'url', argument: 'input', pattern: SHOT }, read: dribbbleDetail } },
})

/** Films the Letterboxd editorial team chose for its front-page recommendations. */
export const letterboxdEditorialFeed = defineFeedSource('Letterboxd', LETTERBOXD, { F1: { ...browser, read: crewPicks } })
