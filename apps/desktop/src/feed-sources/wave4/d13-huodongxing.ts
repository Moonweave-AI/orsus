/** Activities published by an organizer the connected 活动行 account follows. */
import { defineFeedSource, FeedAuthRequiredError, type FeedCommand, type FeedPageActor, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'
import type { ParsedFeedItem } from '@moonweaveai/cantilune-feed-collector/types'

const ORIGIN = 'https://www.huodongxing.com'
const DIRECTORY = `${ORIGIN}/organizers`
const ORGANIZER_ID = '[1-9][0-9]{5,17}'
const ORGANIZER = `(?:https://www\\.huodongxing\\.com/org/)?${ORGANIZER_ID}`
const EVENT_PAGE_SIZE = 10
const EVENT_REQUESTS = 3

function eventRow(value: unknown, organizer: string): ParsedFeedItem | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const event = Object.fromEntries(Object.entries(value))
  if (event.IsPrivate !== false || (event.Status !== 1 && event.Status !== 4)
    || !Array.isArray(event.Organizers) || !event.Organizers.some((value: unknown) => String(value) === organizer)
    || typeof event.Id !== 'number' || !Number.isSafeInteger(event.Id)) return
  const id = String(event.Id)
  const title = typeof event.Title === 'string' ? event.Title.trim().slice(0, 512) : ''
  if (!new RegExp(`^${ORGANIZER_ID}$`).test(id) || !title) return
  const stamp = typeof event.CreateDate === 'string' ? /^\/Date\(([1-9][0-9]{12})\)\/$/.exec(event.CreateDate)?.[1] : undefined
  return { id, title, url: `${ORIGIN}/event/${id}`, ...(stamp && { publishedAt: new Date(Number(stamp)).toISOString() }) }
}

const actor: FeedPageActor = {
  url: DIRECTORY,
  async verifyActor(page) {
    const result = await page.evaluate(async (origin) => {
      if (location.origin !== origin) return undefined
      if (/^\/login\/?$/.test(location.pathname)) return null
      if (!/^\/(?:organizers|org\/[1-9][0-9]{5,17})\/?$/.test(location.pathname)) return undefined
      const userState: unknown = Reflect.get(window, 'mUserState')
      const userId = userState && typeof userState === 'object' && 'UserId' in userState ? userState.UserId : undefined
      const response = await fetch(`${origin}/account/ajaxislogin`, {
        method: 'GET', credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3_000),
      })
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel()
        return null
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        return undefined
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let signedIn = ''
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          signedIn += decoder.decode(value, { stream: true })
          if (signedIn.length > 16) return undefined
        }
      } finally {
        await reader.cancel()
        reader.releaseLock()
      }
      signedIn = (signedIn + decoder.decode()).trim()
      if (location.origin !== origin) return undefined
      if (signedIn === 'false' || signedIn === '"false"') return null
      if (!['true', '"true"'].includes(signedIn) || typeof userId !== 'string' || !/^[1-9][0-9]{5,17}$/.test(userId)) return undefined
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(userId))
      return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    }, ORIGIN)
    if (result === null) return null
    if (typeof result !== 'string' || !/^[a-f0-9]{64}$/.test(result)) throw new Error('活动行账号状态无法确认')
    return result
  },
}

const followedOrganizer: FeedCommand = {
  driver: 'local', browser: true, authentication: 'required', origin: DIRECTORY, authPage: actor,
  input: { kind: 'account', argument: 'organizer', pattern: ORGANIZER },
  args: { limit: 30 }, maxRequests: EVENT_REQUESTS, parameters: [{ name: 'organizer', required: true }, { name: 'limit' }],
  async read({ page, args, sessionFetch }) {
    const organizer = typeof args.organizer === 'string' ? args.organizer.replace(`${ORIGIN}/org/`, '') : ''
    if (!page || !new RegExp(`^${ORGANIZER_ID}$`).test(organizer)) throw new Error('活动行主办方地址无效')
    const target = `${ORIGIN}/org/${organizer}`
    await page.goto(target)
    const initial = await page.evaluate((expected, pageSize) => {
      if (location.origin === new URL(expected).origin && /^\/login\/?$/.test(location.pathname)) return 'auth'
      if (location.href !== expected || document.querySelector('#h5code-img')?.getAttribute('data-url') !== expected
        || !document.querySelector('#org-event-list')) return null
      const userState: unknown = Reflect.get(window, 'mUserState')
      const actor = userState && typeof userState === 'object' && 'UserId' in userState ? userState.UserId : undefined
      const account: unknown = Reflect.get(window, 'loginUser')
      if (!account || typeof account !== 'object' || !('IsLogin' in account) || account.IsLogin !== true || !('Account' in account) || actor !== account.Account) return 'auth'
      const buttons = [...document.querySelectorAll<HTMLAnchorElement>('.org-header .button-box a.followOrgBtn')]
      const visible = buttons.filter(button => getComputedStyle(button).display !== 'none' && !button.hidden)
      const followState = visible.length === 1 ? visible[0]?.textContent.trim() : undefined
      if (followState === '关注') return { events: [], pageCount: 0 }
      if (followState !== '已关注') return null
      const activity: unknown = Reflect.get(window, 'orgOfflineActivitys')
      const pageCount: unknown = Reflect.get(window, 'orgOfflineActivitysPageCount')
      if (!Array.isArray(activity) || activity.length > pageSize
        || typeof pageCount !== 'number' || !Number.isSafeInteger(pageCount) || pageCount < 0) return null
      const events: unknown[] = activity.flatMap((value: unknown) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return []
        const event = value as Record<string, unknown>
        return event.IsPrivate === false
          ? [{ Id: event.Id, Title: event.Title, Status: event.Status, IsPrivate: false,
            Organizers: event.Organizers, CreateDate: event.CreateDate }] : []
      })
      return { events, pageCount }
    }, target, EVENT_PAGE_SIZE)
    if (initial === 'auth') throw new FeedAuthRequiredError()
    if (!initial) throw new Error('活动行主办方关注状态或活动列表无法确认')
    const limit = typeof args.limit === 'number' ? args.limit : 30
    const rows = new Map<string, ParsedFeedItem>()
    function keep(events: readonly unknown[]) {
      for (const event of events) {
        const row = eventRow(event, organizer)
        if (row && !rows.has(row.id)) rows.set(row.id, row)
        if (rows.size >= limit) break
      }
    }
    keep(initial.events)
    for (let index = 2; index <= Math.min(initial.pageCount, EVENT_REQUESTS + 1) && rows.size < limit; index++) {
      if (!sessionFetch) throw new Error('活动行需要已连接的浏览器读取后续活动')
      const response = await sessionFetch(`${ORIGIN}/org/moreevents`, {
        method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded',
          'x-requested-with': 'XMLHttpRequest' },
        body: new URLSearchParams({ oid: organizer, type: '5', pi: String(index), ps: String(EVENT_PAGE_SIZE), contentType: 'json' }),
      })
      if (response.status === 401) throw new FeedAuthRequiredError()
      if (!response.ok) throw new Error(`活动行后续活动读取失败（HTTP ${response.status}）`)
      const events: unknown = await response.json()
      if (!Array.isArray(events) || events.length > EVENT_PAGE_SIZE) throw new Error('活动行后续活动列表无效')
      keep(events)
      if (events.length < EVENT_PAGE_SIZE) break
    }
    return [...rows.values()]
  },
}

/** Normal account login and recent public activity pages for one followed organizer. */
export const huodongxingFollowedFeeds: OpenCliFeedDescriptor = defineFeedSource('活动行', ORIGIN, { F2: followedOrganizer }, {
  loginUrl: `${ORIGIN}/login?ReturnUrl=%2forganizers`,
})
