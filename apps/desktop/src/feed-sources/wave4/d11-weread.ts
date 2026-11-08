/** The signed-in WeRead recommendations, bookshelf, and notebook index. */
import { defineFeedSource, FeedAuthRequiredError, type FeedActorVerifier, type LocalFeedReader } from '../../feed-descriptor.ts'

const WEREAD = 'https://weread.qq.com'
const ITEM_LIMIT = 20
const RECOMMENDATIONS = '.wr_index_page_top_section_content'
const BOOK_CARD = '.wr_index_page_top_section_content_suggestions > a.wr_suggestion_card_wrapper[href]'

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

async function readJson(fetcher: typeof fetch, target: string): Promise<Record<string, unknown>> {
  const response = await fetcher(target, { headers: { accept: 'application/json' } })
  if (response.status === 401 || response.status === 403) throw new FeedAuthRequiredError()
  if (!response.ok) throw new Error(`WeRead returned HTTP ${response.status}`)
  const payload = record(await response.json())
  const code = payload?.errCode ?? payload?.errcode
  if (code === -2010 || code === -2012) throw new FeedAuthRequiredError()
  if (!payload || (code !== undefined && code !== 0)) throw new Error('Invalid WeRead response')
  return payload
}

const verifyActor: FeedActorVerifier = async (fetcher) => {
  const profile = await readJson(fetcher, `${WEREAD}/web/user`)
  const id = typeof profile.userVid === 'string' || typeof profile.userVid === 'number' ? String(profile.userVid) : ''
  if (!/^[1-9]\d{0,14}$/.test(id)) throw new FeedAuthRequiredError()
  return id
}

const readRecommendations: LocalFeedReader = async ({ page }) => {
  if (!page) throw new Error('WeRead recommendations require a browser page')
  await page.wait({ selector: `${RECOMMENDATIONS} > ${BOOK_CARD}` })
  const items = await page.evaluate(({ origin, region, cards, limit }) => {
    const unavailable = 'WeRead personal recommendations unavailable'
    const current = new URL(location.href)
    if (current.origin !== origin || current.pathname !== '/') throw new Error(unavailable)
    const mode = document.querySelector('.wr_index_page_top_section_header_title_lang')?.textContent.trim()
    if (mode === '大家都在看') return null
    const content = document.querySelector(region)
    const heading = content?.querySelector(':scope > .wr_index_page_top_section_content_title > div:first-child')
    if (mode !== '继续阅读' || !content || heading?.textContent.trim() !== '猜你喜欢') throw new Error(unavailable)

    const rows = new Map<string, { id: string; title: string; url: string; summary: string }>()
    for (const anchor of content.querySelectorAll(`:scope > ${cards}`)) {
      const href = URL.parse(anchor.getAttribute('href') ?? '', origin)
      const id = href && /^\/web\/reader\/([A-Za-z0-9]{8,100})$/.exec(href.pathname)?.[1]
      const title = anchor.querySelector('.wr_suggestion_card_content_title')?.textContent.trim()
      if (!href || href.origin !== origin || href.username || href.password || !id || !title || rows.has(id)) continue
      const reason = anchor.querySelector('.wr_suggestion_card_content_reason')?.textContent.trim()
      rows.set(id, { id, title, url: origin + href.pathname, summary: reason ? `微信读书 · 猜你喜欢 · ${reason}` : '微信读书 · 猜你喜欢' })
      if (rows.size >= limit) break
    }
    if (!rows.size) throw new Error(unavailable)
    return [...rows.values()]
  }, { origin: WEREAD, region: RECOMMENDATIONS, cards: BOOK_CARD, limit: ITEM_LIMIT })
  if (!items) throw new FeedAuthRequiredError()
  return items
}

function readBooks(kind: 'shelf' | 'notebooks'): LocalFeedReader {
  return async ({ sessionFetch }) => {
    if (!sessionFetch) throw new Error('WeRead requires a retained browser session')
    const shelf = kind === 'shelf'
    const target = shelf ? `${WEREAD}/web/shelf/sync?synckey=0&lectureSynckey=0`
      : `${WEREAD}/api/user/notebook`
    const payload = await readJson(sessionFetch, target)
    if (!Array.isArray(payload.books)) throw new Error('Invalid WeRead book list')
    const items = new Map<string, { id: string; title: string }>()
    for (const value of payload.books) {
      if (items.size >= ITEM_LIMIT) break
      const row = record(value)
      const book = shelf ? record(row?.bookInfo) ?? row : record(row?.book)
      const identifier = row?.bookId ?? book?.bookId
      const id = typeof identifier === 'string' || typeof identifier === 'number' ? String(identifier) : ''
      const title = typeof book?.title === 'string' ? book.title.trim() : ''
      if (!/^[A-Za-z0-9_:-]{1,128}$/.test(id) || !title || (book?.bookId !== undefined
        && (typeof book.bookId !== 'string' && typeof book.bookId !== 'number' || String(book.bookId) !== id))) {
        throw new Error('Invalid WeRead book identity')
      }
      if (!items.has(id)) items.set(id, { id, title })
    }
    return [...items.values()]
  }
}

const required = {
  driver: 'local', browser: true, authentication: 'required', origin: WEREAD, args: {}, maxRequests: 1,
  authCookies: { url: WEREAD, names: ['wr_vid', 'wr_skey'], verifyActor },
} as const

/** Collect recommendations and book entries only from the verified current WeRead account. */
export const d11WereadFeed = defineFeedSource('微信读书', WEREAD, {
  F1: { ...required, read: readRecommendations },
  F2: { ...required, read: readBooks('shelf') },
  F6: { ...required, read: readBooks('notebooks') },
}, { loginUrl: WEREAD })
