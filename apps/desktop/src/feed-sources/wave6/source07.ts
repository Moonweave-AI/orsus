/** Capture Skland's native, site-wide popular search terms in an anonymous browser. */
import { defineFeedSource, FeedAuthRequiredError, type LocalFeedReader, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import { capture, list, record, text } from '../wave4/d01-transport.ts'

const ORIGIN = 'https://www.skland.com'
const API = 'https://zonai.skland.com'
const ALL_GAMES = '999'

const readHotSearch: LocalFeedReader = async ({ page }) => {
  const payload = await capture(page, {
    origin: API, path: '/web/v1/search/hot', method: 'GET', waitForAuthRetry: true,
    matches: url => url.searchParams.get('gameId') === ALL_GAMES,
  }, async (target) => {
    await target.goto(`${ORIGIN}/`)
    await target.wait({ selector: 'input.searc-input' })
    const opened = await target.evaluate((origin) => {
      if (location.origin !== origin) return false
      const input = document.querySelector<HTMLInputElement>('input.searc-input')
      input?.click()
      return !!input
    }, ORIGIN)
    if (!opened) throw new Error('Skland did not show its search control')
  })
  if (payload.code === 10002) throw new FeedAuthRequiredError()
  if (payload.code !== 0) throw new Error('Skland rejected popular search terms')
  const rows = list(record(payload.data).list, 'Skland popular searches')
  const items = new Map<string, { id: string; title: string; url: string }>()
  for (const raw of rows) {
    const keyword = text(record(raw).keyword)
    if (!keyword || keyword.length > 120 || /[\u0000-\u001f\u007f]/.test(keyword)) {
      throw new Error('Skland returned an invalid popular search term')
    }
    const url = new URL('/search', ORIGIN)
    url.searchParams.set('gameId', ALL_GAMES)
    url.searchParams.set('keyword', keyword)
    items.set(keyword, { id: `keyword:${keyword}`, title: keyword, url: url.href })
  }
  return [...items.values()]
}

/** The complete native popular-search list; it is not an article popularity ranking. */
export const wave6Source07Feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('森空岛', ORIGIN, {
    F4: { driver: 'local', browser: true, authentication: 'anonymous', origin: ORIGIN, args: {}, read: readHotSearch },
  }),
]
