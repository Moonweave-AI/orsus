/** The selected TikTok LIVE room's native Top Viewers leaderboard. */
import type { IPage } from '@jackwener/opencli/types'
import { defineFeedSource, FeedAuthRequiredError, FeedUnavailableError, type FeedPageActor } from '../../feed-descriptor.ts'
import { capture, decimal, json, list, record, text } from '../wave4/d01-transport.ts'

const SITE = 'https://www.tiktok.com'
const LIVE = `${SITE}/live`
const ACCOUNT = `${SITE}/passport/web/account/info/?locale=en-US&app_language=en&aid=1459`
const RANKS = '/webcast/ranklist/online_audience/'
const WEBCAST = ['https://webcast.tiktok.com', 'https://webcast.us.tiktok.com', 'https://webcast-m.tiktok.com', 'https://webcast-t.tiktok.com'] as const
const HANDLE = '[A-Za-z0-9_](?:[A-Za-z0-9_.]{0,22}[A-Za-z0-9_])?'
const HANDLE_PATTERN = new RegExp(`^${HANDLE}$`)

interface Room {
  creator: string
  room: string
  anchor: string
}

function nonnegative(value: unknown): number | undefined {
  const number = typeof value === 'number' ? value
    : typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/.test(value) ? Number(value) : undefined
  return number !== undefined && Number.isSafeInteger(number) && number >= 0 ? number : undefined
}

const viewer: FeedPageActor = {
  url: LIVE,
  async verifyActor(page, _startup, sessionFetch) {
    const response = sessionFetch ? await json(sessionFetch, ACCOUNT, 'TikTok account') : await page.evaluate(async ({ site, account }) => {
      if (location.origin !== site) throw new Error('TikTok account page changed')
      const response = await fetch(account, { credentials: 'include', redirect: 'error' })
      if (response.status === 401) return { message: 'error', data: { error_code: 13 } }
      if (!response.ok) throw new Error('TikTok account request failed')
      const payload: unknown = await response.json()
      const root = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? payload : undefined
      const data = root && 'data' in root && root.data !== null && typeof root.data === 'object' && !Array.isArray(root.data)
        ? root.data : undefined
      return { message: root && 'message' in root ? root.message : undefined, data: {
        user_id_str: data && 'user_id_str' in data ? data.user_id_str : undefined,
        error_code: data && 'error_code' in data ? data.error_code : undefined,
      } }
    }, { site: SITE, account: ACCOUNT })
    const data = record(response.data)
    if (response.message === 'error' && (data.error_code === 13 || data.error_code === 8)) return null
    const id = decimal(data.user_id_str)
    if (response.message !== 'success' || !id) throw new FeedUnavailableError('TikTok could not verify the current account')
    return id
  },
}

async function selectedRoom(page: IPage, creator: string): Promise<Room> {
  const value: unknown = await page.evaluate(({ site, creator }) => {
    if (location.origin !== site || location.pathname !== `/@${creator}/live`) return null
    const body = document.querySelector('script#SIGI_STATE')?.textContent
    if (!body) return null
    const payload: unknown = JSON.parse(body)
    return payload
  }, { site: SITE, creator })
  const state = record(record(value).LiveRoom)
  if (state.needLogin === true) throw new FeedAuthRequiredError()
  const info = record(state.liveRoomUserInfo)
  const user = record(info.user)
  const live = record(info.liveRoom)
  const paid = record(live.paidEvent)
  const room = decimal(user.roomId)
  const anchor = decimal(user.id)
  if (!room || !anchor || text(user.uniqueId).toLowerCase() !== creator || user.secret !== false
    || user.status !== 2 || live.status !== 2 || state.needLogin !== false || state.showLiveGate !== false
    || state.isAgeGateRoom !== false || live.liveSubOnly !== 0 || paid.paid_type !== 0 || paid.event_id !== 0) {
    throw new FeedUnavailableError('TikTok LIVE Top Viewers requires an active, accessible creator room')
  }
  return { creator, room, anchor }
}

/** Current native Top Viewers chart, selected by the creator's handle; sign-in remains in the normal TikTok window. */
export const tiktokLiveRankingsFeed = defineFeedSource('TikTok Live', SITE, {
  F4: {
    driver: 'local', browser: true, authentication: 'required', origin: LIVE, authPage: viewer,
    networkOrigins: [SITE, ...WEBCAST], maxRequests: 2, args: {}, parameters: [{ name: 'username', required: true }],
    input: { kind: 'account', argument: 'username', pattern: HANDLE },
    async read({ page, args, actor }) {
      if (!page || !actor) throw new FeedAuthRequiredError()
      const creator = text(args.username).toLowerCase()
      if (!HANDLE_PATTERN.test(creator)) throw new FeedUnavailableError('Invalid TikTok LIVE creator')
      let selected: Room | undefined
      const response = await capture(page, {
        origin: WEBCAST[0], alternateOrigins: WEBCAST.slice(1), path: RANKS, method: 'GET',
        matches: url => Boolean(selected && url.searchParams.getAll('room_id').length === 1
          && url.searchParams.get('room_id') === selected.room && url.searchParams.getAll('anchor_id').length === 1
          && url.searchParams.get('anchor_id') === selected.anchor && url.searchParams.getAll('source').length === 1
          && url.searchParams.get('source') === '0'),
      }, async (browser) => {
        await browser.goto(`${SITE}/@${creator}/live`)
        selected = await selectedRoom(browser, creator)
      }, browser => browser.evaluate(site => location.origin === site && /^\/login(?:\/|$)/.test(location.pathname), SITE))
      if (!selected) throw new FeedUnavailableError('TikTok LIVE room identity unavailable')
      const after = await selectedRoom(page, creator)
      if (after.room !== selected.room || after.anchor !== selected.anchor) throw new FeedUnavailableError('TikTok LIVE room changed during the ranking read')
      if (response.status_code === 20003) throw new FeedAuthRequiredError()
      if (response.status_code !== 0) throw new FeedUnavailableError('TikTok LIVE Top Viewers request was rejected')
      const ranks = list(record(response.data).ranks, 'TikTok LIVE Top Viewers')
      const seen = new Set<string>()
      const items = []
      for (const value of ranks) {
        const row = record(value)
        const user = record(row.user)
        const id = decimal(user.id_str)
        const name = text(user.nickname)
        if (!id || !name) continue
        const rank = nonnegative(row.rank)
        const score = nonnegative(row.score)
        if (rank === undefined || score === undefined || seen.has(id)) {
          throw new FeedUnavailableError('Invalid TikTok LIVE Top Viewers entry')
        }
        seen.add(id)
        const handle = text(user.display_id)
        const detail = `Top Viewers in @${creator}'s LIVE; ${rank > 0 ? `rank ${rank}` : 'watch-time order; numeric rank not displayed'}; Gifts worth ${score} Coins. Room ${selected.room}; viewer ${id}.`
        items.push({
          id: `top-viewer:${selected.room}:${id}`, title: name,
          ...(HANDLE_PATTERN.test(handle) && { url: `${SITE}/@${handle}` }), summary: detail,
        })
      }
      if (!items.length) throw new FeedUnavailableError('TikTok LIVE Top Viewers contains no identifiable visible viewers')
      return items
    },
  },
}, { loginUrl: `${SITE}/login` })
