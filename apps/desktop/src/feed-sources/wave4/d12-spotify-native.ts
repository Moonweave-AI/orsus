/** Read Spotify's own Made For You collection and public music metadata. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://open.spotify.com'
const HUB = '/genre/0JQ5DAt0tbjZptfcdMSKl3'
const LOGIN = 'https://accounts.spotify.com/en/login?continue=https%3A%2F%2Fopen.spotify.com%2F'
const QUERY = '[^\\u0000-\\u001f\\u007f]{1,120}'
const RESOURCE = 'https://open\\.spotify\\.com/(?:track|playlist|album|episode|artist|show)/[A-Za-z0-9]{22}'
const CREATOR = 'https://open\\.spotify\\.com/(?:artist|show)/[A-Za-z0-9]{22}'

const actor: FeedPageActor = {
  url: ORIGIN + '/',
  verifyActor(page) {
    return page.evaluate(async (origin) => {
      if (location.origin !== origin) throw new Error('Unexpected Spotify document')
      const until = Date.now() + 7500
      let button: HTMLButtonElement | null = null
      do {
        button = document.querySelector<HTMLButtonElement>('button[data-testid="user-widget-link"]')
        if (button) break
        if (document.querySelector('[data-testid="login-button"], [data-testid="unauth-user-widget-link"]')) return null
        await new Promise(resolve => setTimeout(resolve, 100))
      } while (Date.now() < until)
      if (!button) throw new Error('Spotify account controls are unavailable')
      const open = button.getAttribute('aria-expanded') === 'true'
      if (!open) button.click()
      try {
        const end = Date.now() + 1500
        do {
          if (location.origin !== origin) throw new Error('Unexpected Spotify document')
          const items = document.querySelectorAll('[data-testid="user-widget-menu"] a[role="menuitem"][href]')
          for (const item of items) {
            const url = URL.parse(item.getAttribute('href') ?? '', origin)
            if (!url || url.origin !== origin || url.username || url.password) continue
            const legacy = /^\/user\/([A-Za-z0-9_.-]{1,128})\/?$/.exec(url.pathname)
            if (legacy?.[1]) return 'user:' + legacy[1]
            const account = /^\/account-profile\/([A-Za-z0-9_-]{1,128})(?:\/[A-Za-z0-9_.-]{1,128})?\/?$/.exec(url.pathname)
            if (account?.[1]) return 'account:' + account[1]
          }
          await new Promise(resolve => setTimeout(resolve, 80))
        } while (Date.now() < end)
        throw new Error('Spotify did not expose its signed-in profile')
      } finally {
        if (!open && button.getAttribute('aria-expanded') === 'true') button.click()
      }
    }, ORIGIN)
  },
}

function browse(kind: 'personal' | 'search'): LocalFeedReader {
  return async ({ page, args }) => {
    if (!page) throw new Error('Spotify requires its browser document')
    const query = typeof args.input === 'string' ? args.input.trim() : ''
    if (kind === 'search' && (!query || !new RegExp('^' + QUERY + '$').test(query))) throw new Error('Invalid Spotify search')
    const target = kind === 'personal' ? HUB : '/search/' + encodeURIComponent(query)
    await page.goto(ORIGIN + target)
    const result = await page.evaluate(async (origin, path, personalized) => {
      if (location.origin !== origin || decodeURIComponent(location.pathname) !== decodeURIComponent(path)) {
        throw new Error('Spotify returned a different page')
      }
      const hubTitle = /^(?:Made For You|为你打造|專為你打造|メイド・フォー・ユー|Conçu spécialement pour vous|Especialmente para ti|Für dich erstellt)$/i
      const personalTitle = new RegExp(
        String.raw`^(?:Uniquely yours|专属私人歌单|個人專屬|あなただけの音楽|Rien qu'à vous|100\s+% tú|Nur für dich|` +
          String.raw`Your (?:top )?mixes|Made For .{1,100}|(?:Daily|Artist|Mood|Decade|Genre|Niche|` +
          String.raw`Spotify) Mixes)$`,
        'i',
      )

      const searchTypes: Readonly<Record<string, string>> = {
        'artists-search-entity-shelf': 'artist', 'podcasts-search-entity-shelf': 'show',
        'search-tracks-result': 'track', 'playlists-search-entity-shelf': 'playlist',
      }
      const until = Date.now() + 9000
      do {
        const main = document.querySelector('main')
        if (personalized && document.querySelector('[data-testid="login-button"], [data-testid="unauth-user-widget-link"]')
          && !document.querySelector('[data-testid="user-widget-link"]')) return null
        if (main) {
          const sections = main.querySelectorAll(personalized ? 'section[data-testid="component-shelf"]'
            : '[data-testid="artists-search-entity-shelf"], [data-testid="podcasts-search-entity-shelf"], [data-testid="search-tracks-result"], [data-testid="playlists-search-entity-shelf"]')
          if (sections.length && (!personalized || hubTitle.test(main.querySelector('h1')?.textContent.trim() ?? ''))) {
            const items = new Map<string, { id: string; title: string; url: string }>()
            let personalShelf = false
            for (const section of sections) {
              const heading = section.querySelector('h2,h3')?.textContent.trim() ?? ''
              if (personalized && !personalTitle.test(heading)) continue
              personalShelf = true
              const type = personalized ? 'playlist' : searchTypes[section.getAttribute('data-testid') ?? '']
              if (!type) continue
              const itemPath = new RegExp('^/' + type + '/[A-Za-z0-9]{22}$')
              let accepted = 0
              for (const link of section.querySelectorAll('a[href]')) {
                const url = URL.parse(link.getAttribute('href') ?? '', origin)
                const title = (link.textContent.trim() || link.getAttribute('aria-label')?.trim())?.slice(0, 512)
                if (url?.origin !== origin || url.username || url.password || !itemPath.test(url.pathname)
                  || !title || items.has(url.pathname)) continue
                items.set(url.pathname, { id: url.pathname.slice(1), title, url: origin + url.pathname })
                if (++accepted >= (personalized ? 20 : 5) || items.size >= 20) break
              }
              if (items.size >= 20) break
            }
            if (items.size) return [...items.values()]
            if (personalized && personalShelf && !main.querySelector('[aria-busy="true"], [data-testid*="placeholder"]')) return []
          }
          if (!personalized && /^No results found for\b/i.test(main.querySelector('h1,h2')?.textContent.trim() ?? '')) return []
        }
        await new Promise(resolve => setTimeout(resolve, 120))
      } while (Date.now() < until)
      throw new Error('Spotify did not return the requested music list')
    }, ORIGIN, target, kind === 'personal')
    if (result === null) throw new FeedAuthRequiredError()
    return result
  }
}

const creatorUpdates: LocalFeedReader = async ({ page, args }) => {
  const input = args.input
  if (!page || typeof input !== 'string' || !new RegExp('^' + CREATOR + '$').test(input)) throw new Error('Invalid Spotify creator')
  await page.goto(input)
  return page.evaluate(async (expected) => {
    const creator = new URL(expected)
    if (location.origin !== creator.origin || location.pathname !== creator.pathname) throw new Error('Spotify returned a different creator')
    const artist = creator.pathname.startsWith('/artist/')
    const discography = /^(?:Discography|Discographie|Diskografie|Discografía|音樂作品|唱片目录|ディスコグラフィ)$/
    const latest = /^(?:Latest Release|Dernières sorties|Neuerscheinung|Último lanzamiento|最新發行|最新发布|最新リリース)\s*•?$/
    const until = Date.now() + 9000
    do {
      const main = document.querySelector('main')
      const header = main?.querySelector('[data-testid="entity-header"] [data-testid="entityTitle"]')
      const scope = artist && main ? Array.from(main.querySelectorAll('section[data-testid="component-shelf"][aria-label]'))
        .find(shelf => discography.test(shelf.getAttribute('aria-label') ?? ''))
        : main?.querySelector('[data-testid="show-all-episode-list"]')
      if (header && scope) {
        const items = new Map<string, { id: string; title: string; url: string }>()
        const links = scope.querySelectorAll(artist ? 'a[href^="/album/"]' : '[data-testid^="episode-"] a[href^="/episode/"]')
        for (const link of links) {
          if (artist) {
            const card = link.closest('[data-encore-id="card"]')
            if (!card || !Array.from(card.querySelectorAll('time')).some(time => latest.test(time.textContent.trim()))) continue
          }
          const url = URL.parse(link.getAttribute('href') ?? '', creator.origin)
          if (url?.origin !== creator.origin || url.username || url.password
            || !(artist ? /^\/album\/[A-Za-z0-9]{22}$/ : /^\/episode\/[A-Za-z0-9]{22}$/).test(url.pathname)) continue
          const id = url.pathname.slice(1)
          const title = link.textContent.trim().slice(0, 512)
          if (title && items.size < 20 && !items.has(id)) items.set(id, { id, title, url: creator.origin + url.pathname })
        }
        if (items.size) return [...items.values()]
      }
      await new Promise(resolve => setTimeout(resolve, 120))
    } while (Date.now() < until)
    throw new Error('Spotify did not return releases for the selected creator')
  }, input)
}

const detail: LocalFeedReader = async ({ page, args }) => {
  const resource = args.input
  if (!page || typeof resource !== 'string' || !new RegExp('^' + RESOURCE + '$').test(resource)) throw new Error('Invalid Spotify resource')
  await page.goto(resource)
  return page.evaluate((expected) => {
    const url = new URL(expected)
    const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
    const title = document.querySelector('meta[property="og:title"]')?.getAttribute('content')?.trim()
    if (location.origin !== url.origin || location.pathname !== url.pathname || canonical !== expected || !title) {
      throw new Error('Spotify did not return the requested resource')
    }
    const summary = document.querySelector('meta[property="og:description"]')?.getAttribute('content')?.trim()
    return [{ id: url.pathname.slice(1), title: title.slice(0, 512), url: expected, ...(summary && { summary: summary.slice(0, 1024) }) }]
  }, resource)
}

const browser = { driver: 'local', browser: true, args: {}, fields: { summary: 'summary' } } as const
const anonymous = { ...browser, authentication: 'anonymous', parameters: [{ name: 'input', required: true }] } as const

/** Spotify account mixes from the current web player and public track or playlist lookups. */
export const spotifyNativeFeed = defineFeedSource('Spotify', ORIGIN, {
  F1: { ...browser, authentication: 'required', authPage: actor, origin: actor.url, read: browse('personal') },
  F5: { ...anonymous, input: { kind: 'url', argument: 'input', pattern: CREATOR }, read: creatorUpdates },
}, {
  loginUrl: LOGIN,
  search: { flow: 'F1', command: { ...anonymous, input: { kind: 'query', argument: 'input', pattern: QUERY }, read: browse('search') } },
  detail: { input: 'url', command: { ...anonymous, input: { kind: 'url', argument: 'input', pattern: RESOURCE }, read: detail } },
})
