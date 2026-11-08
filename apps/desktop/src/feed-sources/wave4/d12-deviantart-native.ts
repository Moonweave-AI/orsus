/** Read DeviantArt's own watched and tag grids from current web documents. */
import { defineFeedSource, FeedAuthRequiredError, type FeedPageActor, type LocalFeedReader } from '../../feed-descriptor.ts'

const ORIGIN = 'https://www.deviantart.com'
const HOME = ORIGIN + '/'
const WATCH = ORIGIN + '/watch/deviations'
const TAG = '[\\p{L}\\p{N}][\\p{L}\\p{N}\\p{M}_-]{0,79}'
const TAG_INPUT = '[^\\u0000-\\u0020\\u007f/?#]{1,80}'
const QUERY = '[^\\u0000-\\u001f\\u007f]{1,120}'
const ART = 'https://www\\.deviantart\\.com/[a-zA-Z0-9_-]{1,40}/art/[^/?#]{1,220}-[1-9][0-9]{0,14}/?'
interface DeviantArtItem { id: string; title: string; url: string; publishedAt?: string; summary?: string }

type Selection = { kind: 'actor' }
  | { kind: 'recommendations' }
  | { kind: 'watch' }
  | { kind: 'tag'; value: string }
  | { kind: 'search'; value: string }
  | { kind: 'detail'; value: string }

type PageView = { status: 'signed-out' } | { status: 'actor'; id: string } | { status: 'items'; items: DeviantArtItem[] }

function view(origin: string, selection: Selection): PageView {
  if (location.origin !== origin) throw new Error('Unexpected DeviantArt document')
  if (location.pathname === '/users/login' || location.pathname === '/join') return { status: 'signed-out' }
  const script = document.getElementById('_R_')?.textContent
  const literal = script && /window\.__INITIAL_STATE__\s*=\s*JSON\.parse\(("(?:[^"\\]|\\.)*")\)/.exec(script)?.[1]
  if (!literal || literal.length > 2_500_000) throw new Error('Missing DeviantArt page state')
  const encoded: unknown = JSON.parse(literal.replaceAll(/\\x([a-f0-9]{2})/ig, '\\u00$1').replaceAll(/\\'/g, "'"))
  if (typeof encoded !== 'string') throw new Error('Invalid DeviantArt page state')
  const state: unknown = JSON.parse(encoded)
  const { object } = {
    object: (value: unknown): Record<string, unknown> | undefined => {
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
    },
  }
  const data = object(state)
  const session = object(data?.['@@publicSession'])
  const active = session?.isLoggedIn === true
  if (selection.kind === 'actor') {
    if (!active && session?.isLoggedIn === false) return { status: 'signed-out' }
    const id = session?.useridUuid ?? object(session?.user)?.useridUuid
    if (!active || typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
      throw new Error('Missing DeviantArt account identity')
    }
    return { status: 'actor', id: id.toLowerCase() }
  }
  if ((selection.kind === 'watch' || selection.kind === 'recommendations') && !active) return { status: 'signed-out' }
  const page = object(data?.currentPageData)
  const entity = object(object(data?.['@@entities'])?.deviation)
  const stream = object(object(data?.['@@streams'])?.['@@BROWSE_PAGE_STREAM'])
  const streamParams = object(stream?.streamParams)
  if (selection.kind === 'recommendations' && (location.pathname !== '/' || page?.pageType !== 'home'
    || streamParams?.requestEndpoint !== 'rfy/deviations' || streamParams.itemType !== 'deviation')) {
    throw new Error('DeviantArt did not return the Recommended For You stream')
  }
  if (selection.kind === 'watch' && (location.pathname !== '/watch/deviations' || page?.pageType !== 'watch' || page.feedType !== 'deviations')) {
    throw new Error('DeviantArt did not return the watched deviations grid')
  }
  if (selection.kind === 'tag' && (page?.pageType !== 'tag' || object(page.thisTag)?.tag !== selection.value
    || object(streamParams?.requestParams)?.tag !== selection.value)) {
    throw new Error('DeviantArt returned a different tag')
  }
  if (selection.kind === 'search' && (page?.pageType !== 'search' || page.searchQuery !== selection.value)) {
    throw new Error('DeviantArt returned a different search')
  }
  const expected = selection.kind === 'detail' && new URL(selection.value)
  const selectedId = expected ? /-([1-9]\d{0,14})\/?$/.exec(expected.pathname)?.[1] : undefined
  if (expected && (!selectedId || !location.pathname.endsWith('-' + selectedId) && !location.pathname.endsWith('-' + selectedId + '/'))) {
    throw new Error('DeviantArt returned a different work')
  }
  const selected = expected ? [selectedId] : stream?.items
  if (!Array.isArray(selected) || !entity && selected.length) throw new Error('Missing DeviantArt work list')
  const items = new Map<string, DeviantArtItem>()
  const selectedItems: readonly unknown[] = selected
  for (const value of selectedItems.slice(0, 30)) {
    const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
    if (typeof id !== 'string' || !/^[1-9]\d{0,14}$/.test(id)) throw new Error('Invalid DeviantArt work identity')
    const item = object(entity?.[id])
    const address = typeof item?.url === 'string' && URL.parse(item.url)
    const name = item?.title
    if (!item || String(item.deviationId) !== id || !address || address.origin !== origin || address.username || address.password
      || !new RegExp('^/[a-zA-Z0-9_-]{1,40}/art/[^/?#]+-' + id + '/?$').test(address.pathname)
      || typeof name !== 'string' || !name.trim()) throw new Error('Invalid DeviantArt work')
    const stamp = typeof item.publishedTime === 'string' ? Date.parse(item.publishedTime) : NaN
    const publishedAt = Number.isFinite(stamp) ? new Date(stamp).toISOString() : undefined
    const detailSummary = selection.kind === 'detail' && item.isAiUseDisallowed === false
      ? document.querySelector('meta[property="og:description"]')?.getAttribute('content')?.trim().slice(0, 1024) : undefined
    const summary = item.isAiUseDisallowed === true ? 'DeviantArt · NoAI' : detailSummary
    if (!items.has(id)) items.set(id, {
      id, title: name.trim().slice(0, 512), url: address.origin + address.pathname,
      ...(publishedAt && { publishedAt }), ...(summary && { summary }),
    })
  }
  return { status: 'items', items: [...items.values()] }
}

const actor: FeedPageActor = {
  url: HOME,
  async verifyActor(page) {
    const value = await page.evaluate(view, ORIGIN, { kind: 'actor' })
    if (value.status === 'signed-out') return null
    if (value.status !== 'actor') throw new Error('Invalid DeviantArt account response')
    return value.id
  },
}

function read(kind: 'recommendations' | 'watch' | 'tag' | 'search' | 'detail'): LocalFeedReader {
  return async ({ page, args }) => {
    if (!page) throw new Error('DeviantArt requires its browser document')
    const value = typeof args.input === 'string' && args.input.trim()
    if (kind !== 'watch' && kind !== 'recommendations' && !value) throw new Error('Missing DeviantArt selection')
    if (kind === 'tag' && (typeof value !== 'string' || !new RegExp('^' + TAG + '$', 'u').test(value))
      || kind === 'detail' && (typeof value !== 'string' || !new RegExp('^' + ART + '$').test(value))) {
      throw new Error('Invalid DeviantArt selection')
    }
    const target = kind === 'recommendations' ? HOME : kind === 'watch' ? WATCH
      : kind === 'tag' ? ORIGIN + '/tag/' + encodeURIComponent(String(value).toLowerCase())
        : kind === 'search' ? ORIGIN + '/search?q=' + encodeURIComponent(String(value))
          : String(value)
    await page.goto(target)
    const selected: Selection = kind === 'watch' || kind === 'recommendations' ? { kind }
      : { kind, value: kind === 'tag' ? String(value).toLowerCase() : String(value) }
    const result = await page.evaluate(view, ORIGIN, selected)
    if (result.status === 'signed-out') throw new FeedAuthRequiredError()
    if (result.status !== 'items') throw new Error('Invalid DeviantArt browse result')
    return result.items
  }
}

const fields = { publishedAt: 'publishedAt', summary: 'summary' } as const
const browser = { driver: 'local', browser: true, args: {}, fields } as const
const privateBrowser = { ...browser, authentication: 'required', authPage: actor, origin: HOME } as const

/** Native recommended works, watched works, and exact tag metadata with creator NoAI flags. */
export const deviantArtNativeFeed = defineFeedSource('DeviantArt', ORIGIN, {
  F1: { ...privateBrowser, read: read('recommendations') },
  F2: { ...privateBrowser, read: read('watch') },
  F3: {
    ...browser, authentication: 'anonymous', parameters: [{ name: 'input', required: true }],
    input: { kind: 'query', argument: 'input', pattern: TAG_INPUT }, read: read('tag'),
  },
}, {
  loginUrl: ORIGIN + '/users/login',
  search: {
    flow: 'F2',
    command: {
      ...browser, authentication: 'anonymous', parameters: [{ name: 'input', required: true }],
      input: { kind: 'query', argument: 'input', pattern: QUERY }, read: read('search'),
    },
  },
  detail: {
    input: 'url',
    command: {
      ...browser, authentication: 'anonymous', parameters: [{ name: 'input', required: true }],
      input: { kind: 'url', argument: 'input', pattern: ART }, read: read('detail'),
    },
  },
})
