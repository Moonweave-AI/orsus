/** Capture and parse bounded, exact responses issued by a provider browser page. */
import type { IPage } from '@jackwener/opencli/types'
import { FeedAuthRequiredError } from '../../feed-descriptor.ts'

/** Fields retained from a provider page’s feed item. */
export type Row = { id: string; title: string; url: string; time?: string; summary?: string; content?: string }
/** Provider items and whether the browser can load another page. */
export type PageRows = { rows: Row[]; more: boolean }

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

interface CaptureSpec {
  pageUrl: string
  apiOrigin: string
  apiPath: string
  label: string
  auth?: boolean
  authOrigin?: string
  authPath?: string
  jsonp?: boolean
  advance?: string
  /** Require the requested item count or the provider's final page within the browser read deadline. */
  strictPagination?: boolean
  /** First page supplied by the document instead of a browser request. */
  initialPage?: (page: IPage) => Promise<PageRows>
  initialRows?: (page: IPage) => Promise<Row[] | undefined>
  initialize?: (page: IPage) => Promise<void>
  matches?: (url: URL, requestBody: string | undefined) => boolean
  parse: (body: unknown, request: URL) => PageRows | undefined
}

async function assertPage(page: IPage, spec: CaptureSpec): Promise<void> {
  const current = await page.evaluate<unknown>('location.href')
  if (typeof current !== 'string' || !URL.canParse(current)) throw new Error(`Cannot verify the ${spec.label} page`)
  const url = new URL(current)
  const expected = new URL(spec.pageUrl)
  if (spec.authOrigin && url.origin === spec.authOrigin) throw new FeedAuthRequiredError()
  if (spec.authPath === url.pathname && url.origin === expected.origin) throw new FeedAuthRequiredError()
  if (spec.auth && /\/(?:account\/)?(?:smslogin|login)(?:[/?]|$)/i.test(url.pathname)) throw new FeedAuthRequiredError()
  if (url.origin !== expected.origin || url.pathname.replace(/\/$/, '') !== expected.pathname.replace(/\/$/, '')
    || (expected.hash && url.hash !== expected.hash)
    || [...expected.searchParams].some(([key, value]) => url.searchParams.get(key) !== value)) {
    throw new Error(`${spec.label} opened a different page`)
  }
}

/** Read a platform page's matching, bounded browser responses.
 * @param page - Isolated provider browser.
 * @param spec - Exact request and page checks, with a response parser.
 * @param limit - Maximum retained items.
 * @returns Deduplicated items in provider order.
 */
export async function capturePage(page: IPage, spec: CaptureSpec, limit: number): Promise<Row[]> {
  const read = page.readNetworkCapture?.bind(page)
  if (!read || !await page.startNetworkCapture?.(spec.apiPath)) throw new Error('Feed browser cannot observe the platform response')
  await page.goto(spec.pageUrl)
  await assertPage(page, spec)
  const initial = await spec.initialRows?.(page)
  if (initial !== undefined) {
    await assertPage(page, spec)
    return initial.slice(0, limit)
  }
  await spec.initialize?.(page)
  const items = new Map<string, Row>()
  const advance = spec.advance ?? 'window.scrollTo(0, document.documentElement.scrollHeight)'
  function keep(next: PageRows) {
    const count = items.size
    for (const row of next.rows) {
      if (!items.has(row.id) && items.size < limit) items.set(row.id, row)
    }
    if (!next.more || items.size >= limit) return true
    if (items.size !== count) return false
    if (spec.strictPagination) throw new Error(`${spec.label} did not advance to the next page`)
    return true
  }
  if (spec.initialPage) {
    if (keep(await spec.initialPage(page))) {
      await assertPage(page, spec)
      return [...items.values()]
    }
    await page.evaluate(advance)
  }
  for (let batch = 0; spec.strictPagination || batch < 4; batch++) {
    let next: PageRows | undefined
    for (let poll = 0; poll < 8 && !next; poll++) {
      const entries = await read({ retainIncomplete: true })
      for (const value of entries) {
        const entry = record(value)
        const source = string(entry?.url)
        if (!source || !URL.canParse(source) || entry?.captureComplete !== true) continue
        const url = new URL(source)
        if (url.origin !== spec.apiOrigin || url.pathname.replace(/\/$/, '') !== spec.apiPath.replace(/\/$/, '')
          || (spec.matches
            && !spec.matches(url, entry.requestBodyTruncated === true ? undefined : string(entry.requestBodyPreview)))) continue
        const status = entry.responseStatus
        if (status === 401 && spec.auth) throw new FeedAuthRequiredError()
        if (typeof status !== 'number' || status < 200 || status >= 300) {
          throw new Error(typeof status === 'number' ? `${spec.label} returned HTTP ${status}` : `${spec.label} did not complete`)
        }
        const body = string(entry.responsePreview)
        if (!body || entry.responseBodyTruncated === true) throw new Error(`Missing bounded ${spec.label} response`)
        const jsonp = spec.jsonp ? /^(?:\/\*\*\/\s*)?[$A-Za-z_][\w$]*\s*\(([\s\S]*)\)\s*;?$/.exec(body)?.[1] : undefined
        const parsed: unknown = JSON.parse(jsonp ?? body)
        const accepted = spec.parse(parsed, url)
        if (!accepted) continue
        next = accepted
        if (keep(next)) {
          await assertPage(page, spec)
          return [...items.values()]
        }
      }
      if (!next) await page.wait(0.25)
    }
    if (!next) {
      await assertPage(page, spec)
      if (batch === 0 || spec.strictPagination) throw new Error(`${spec.label} returned no recognizable platform response`)
      break
    }
    if (spec.strictPagination || batch < 3) await page.evaluate(advance)
  }
  await assertPage(page, spec)
  return [...items.values()]
}
