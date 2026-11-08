/** Desktop reads for note.com public articles and the signed-in account's saved and viewed articles. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type LocalFeedReader } from '../../feed-descriptor.ts'
import { decimal, json, record, text } from './d01-transport.ts'

const NOTE = 'https://note.com'
const NOTE_AUTHOR = '[A-Za-z0-9_]{1,32}'
const AUTHOR_ID = new RegExp(`^${NOTE_AUTHOR}$`, 'u')
const ARTICLE_PATH = new RegExp(`^/${NOTE_AUTHOR}/n/(n[a-f0-9]{12})$`, 'u')
const ARTICLE_URL = 'https://note\\.com' + ARTICLE_PATH.source.slice(1, -1)
const MAGAZINE_PATH = new RegExp(`^/(${NOTE_AUTHOR})/m/(m[a-f0-9]{12})/?$`, 'u')
const MAGAZINE_URL = 'https://note\\.com' + MAGAZINE_PATH.source.slice(1, -1)
const HISTORY = `${NOTE}/notes/viewed`
const HISTORY_URL = 'https://note\\.com/notes/viewed'
const QUERY = /^[^\u0000-\u001f]{1,120}$/

async function currentNoteUser(fetcher: typeof fetch): Promise<string> {
  const payload = await json(fetcher, `${NOTE}/api/v2/current_user`, 'note.com account', {
    headers: { accept: 'application/json', 'cache-control': 'no-cache' },
  })
  const id = decimal(record(payload.data).id)
  if (!id) throw new Error('Invalid note.com account identity')
  return id
}

async function readHistory(sessionFetch: typeof fetch) {
  const actor = await currentNoteUser(sessionFetch)
  const payload = await json(sessionFetch, `${NOTE}/api/v3/mkit_layouts/json?context=note_list_recently_viewed_note&page=1`, 'note.com viewed articles', {
    headers: { accept: 'application/json' },
  })
  const data = record(payload.data)
  if (!Array.isArray(data.sections)) throw new Error('Invalid note.com viewing history')
  if (await currentNoteUser(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  const items = new Map<string, ReturnType<typeof noteArticle>>()
  for (const section of data.sections) {
    const notes = record(section).notes
    if (notes === undefined || notes === null) continue
    if (!Array.isArray(notes)) throw new Error('Invalid note.com viewed section')
    for (const value of notes) {
      const item = noteArticle(record(value))
      if (!items.has(item.id)) items.set(item.id, item)
      if (items.size >= 25) return [...items.values()]
    }
  }
  return [...items.values()]
}

function noteArticle(item: Record<string, unknown>) {
  const id = text(item.key)
  const title = text(item.name)
  const author = text(record(item.user).urlname)
  if (!/^n[a-f0-9]{12}$/u.test(id) || !title || !AUTHOR_ID.test(author)) throw new Error('Invalid note.com article')
  const publishedAt = typeof item.publish_at === 'string' && Number.isFinite(Date.parse(item.publish_at)) ? item.publish_at : undefined
  return { id, title, url: `${NOTE}/${author}/n/${id}`, ...(publishedAt && { publishedAt }) }
}

const readLibrary: LocalFeedReader = async ({ args, sessionFetch }) => {
  if (!sessionFetch) throw new FeedAuthRequiredError()
  if (args.magazine === HISTORY) return readHistory(sessionFetch)
  if (typeof args.magazine !== 'string' || !URL.canParse(args.magazine)) throw new Error('Invalid note.com magazine URL')
  const url = new URL(args.magazine)
  const selection = MAGAZINE_PATH.exec(url.pathname)
  const ownerName = selection?.[1]
  const key = selection?.[2]
  if (url.origin !== NOTE || url.username || url.password || url.search || url.hash || !ownerName || !key) {
    throw new Error('Invalid note.com magazine URL')
  }
  const actor = await currentNoteUser(sessionFetch)
  const payload = await json(sessionFetch, `${NOTE}/api/v1/magazines/${key}/notes?page=1`, 'note.com magazine', {
    headers: { accept: 'application/json' },
  })
  const magazine = record(payload.data)
  const owner = record(magazine.user)
  if (magazine.key !== key || magazine.status !== 'private' || magazine.is_my_magazine !== true
    || decimal(owner.id) !== actor || owner.urlname !== ownerName || !Array.isArray(magazine.notes)) {
    throw new Error('note.com returned a different or non-owned private magazine')
  }
  if (await currentNoteUser(sessionFetch) !== actor) throw new FeedAuthRequiredError()
  const items = new Map<string, { id: string; title: string; url: string; publishedAt?: string }>()
  for (const value of magazine.notes) {
    const item = record(value)
    if (typeof item.status !== 'string') throw new Error('Invalid note.com magazine article')
    if (item.status !== 'published') continue
    const parsed = noteArticle(item)
    if (!items.has(parsed.id)) items.set(parsed.id, parsed)
    if (items.size === 25) break
  }
  return [...items.values()]
}

const search: FeedCommand = {
  driver: 'local', browser: true, authentication: 'anonymous', args: {}, networkOrigins: [NOTE],
  input: { kind: 'query', argument: 'query', pattern: QUERY.source },
  parameters: [{ name: 'query', required: true }],
  async read({ args, page }) {
    if (!page || typeof args.query !== 'string' || !args.query.trim() || !QUERY.test(args.query)) {
      throw new Error('Invalid note.com search')
    }
    const query = args.query.trim()
    const target = new URL('/search', NOTE)
    target.search = new URLSearchParams({ q: query, context: 'note' }).toString()
    await page.goto(target.href)
    const readPage = () => page.evaluate(({ origin, query, pattern }) => {
      const address = new URL(location.href)
      if (address.origin !== origin || address.pathname !== '/search' || address.searchParams.get('q') !== query
        || address.searchParams.get('context') !== 'note') return null
      const main = document.querySelector('main#main-content')
      if (main?.querySelector('h1')?.textContent.trim() !== `「${query}」の検索結果`) return null
      if (!main.querySelector('[aria-label="検索結果の並び順"]')) return null
      const items = new Map<string, { id: string; title: string; url: string }>()
      const article = new RegExp(pattern, 'u')
      for (const anchor of main.querySelectorAll<HTMLAnchorElement>('a[title][aria-label][href]')) {
        const url = URL.parse(anchor.href)
        const id = url && article.exec(url.pathname)?.[1]
        const title = anchor.title.trim()
        if (id && title && url.origin === origin && !url.username && !url.password
          && !url.search && !url.hash && !items.has(id)) {
          items.set(id, { id, title: title.slice(0, 512), url: url.href })
        }
        if (items.size === 25) break
      }
      return [...items.values()]
    }, { origin: NOTE, query, pattern: ARTICLE_PATH.source })
    let items = await readPage()
    for (let attempt = 0; !items && attempt < 10; attempt++) {
      await page.sleep(0.25)
      items = await readPage()
    }
    if (!items) throw new Error('note.com did not return the requested search page')
    return items
  },
}

const detail: FeedCommand = {
  driver: 'local', browser: false, authentication: 'anonymous', args: {}, networkOrigins: [NOTE], maxRequests: 1,
  input: { kind: 'url', argument: 'url', pattern: ARTICLE_URL }, parameters: [{ name: 'url', required: true }],
  async read({ args, fetch }) {
    const url = typeof args.url === 'string' ? URL.parse(args.url) : null
    const id = url && ARTICLE_PATH.exec(url.pathname)?.[1]
    if (!id || url.origin !== NOTE || url.username || url.password || url.search || url.hash) {
      throw new Error('Invalid note.com article URL')
    }
    const article = record((await json(fetch, `${NOTE}/api/v3/notes/${id}`, 'note.com article')).data)
    const item = noteArticle(article)
    if (item.id !== id || item.url !== url.href || article.is_published !== true || article.status !== 'published') {
      throw new Error('note.com returned a different or unpublished article')
    }
    const summary = text(article.description).slice(0, 2000)
    const body = article.can_read === true ? text(article.body) : ''
    const content = body && { text: body.slice(0, 15000), format: 'html' as const,
      ...(body.length > 15000 && { truncated: true as const }) }
    return [{ ...item, ...(summary && { summary }), ...(content && { content }) }]
  },
}

/** Saved and viewed article metadata from the verified owner, plus public search and exact article detail. */
export const noteMagazineFeed = defineFeedSource('note.com', NOTE, {
  F6: {
    driver: 'local', browser: true, authentication: 'required', args: {}, origin: NOTE,
    authCookies: { url: NOTE, names: ['_note_session_v5'], verifyActor: currentNoteUser },
    networkOrigins: [NOTE], maxRequests: 3,
    input: { kind: 'url', argument: 'magazine', pattern: `(?:${MAGAZINE_URL}|${HISTORY_URL})` },
    parameters: [{ name: 'magazine', required: true }], read: readLibrary,
  },
}, { loginUrl: `${NOTE}/login`, search: { flow: 'F4', command: search }, detail: { input: 'url', command: detail } })
