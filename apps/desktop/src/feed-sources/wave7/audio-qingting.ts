/** Program updates from one album that the current Qingting account actually saves/subscribes to. */
import { defineFeedSource, FeedAuthRequiredError, FeedUnavailableError, type LocalFeedReader } from '../../feed-descriptor.ts'
import { qingtingAccount, qingtingActor } from '../wave4/d07.ts'

const origin = 'https://www.qtfm.cn'
const api = 'https://webbff.qtfm.cn'
const albumPattern = 'https://www\\.qtfm\\.cn/channels/([1-9][0-9]{0,15})/?'

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}
function id(value: unknown): string | undefined {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof text === 'string' && /^[1-9][0-9]{0,15}$/.test(text) && Number.isSafeInteger(Number(text)) ? text : undefined
}
function text(value: unknown): string | undefined { return typeof value === 'string' && value.trim() ? value.trim() : undefined }
function updatedAt(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return undefined
  const local = value.replace(' ', 'T'), time = Date.parse(`${local}+08:00`)
  if (!Number.isFinite(time) || new Date(time + 8 * 3600_000).toISOString().slice(0, 19) !== local) return undefined
  return new Date(time).toISOString()
}
async function json(fetcher: typeof fetch, url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetcher(url, init)
  if (response.status === 401 || response.status === 403) { await response.body?.cancel(); throw new FeedAuthRequiredError() }
  if (!response.ok) { await response.body?.cancel(); throw new FeedUnavailableError('Qingting did not return the selected subscribed album') }
  return response.json()
}
function requireMembership(value: unknown, album: string): void {
  const result = object(value)
  if (!result || result.errcode !== undefined && result.errcode !== 0 || !Array.isArray(result.favProgram)) {
    throw new FeedUnavailableError('Qingting did not return its saved-album membership')
  }
  const seen = new Set<string>()
  for (const raw of result.favProgram) {
    const row = object(raw), albumId = id(row?.id)
    if (!albumId || !text(row?.name) || seen.has(albumId)) throw new FeedUnavailableError('Qingting returned invalid saved-album membership')
    seen.add(albumId)
  }
  if (!seen.has(album)) throw new FeedUnavailableError('Select an album saved by this Qingting account')
}

const readSubscribedAlbum: LocalFeedReader = async ({ page, sessionFetch, actor, args }) => {
  if (!page || !sessionFetch || !actor) throw new FeedAuthRequiredError()
  const album = typeof args.album === 'string' ? new RegExp(`^${albumPattern}$`).exec(args.album)?.[1] : undefined
  if (!album) throw new FeedUnavailableError('Select a Qingting album URL')
  const grant = await qingtingAccount(page)
  if (!grant || grant.qingting_id !== actor) throw new FeedAuthRequiredError()
  const membership = new URL('/www/favchannel', api)
  membership.search = new URLSearchParams(grant).toString()
  requireMembership(await json(sessionFetch, membership.href), album)
  const reply = object(await json(sessionFetch, `${api}/www`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: `{channelPage(cid:${album},page:1,order:"asc",qtId:${JSON.stringify(actor)}){album plist}}` }) }))
  if (!reply || reply.errors !== undefined && (!Array.isArray(reply.errors) || reply.errors.length > 0)) {
    throw new FeedUnavailableError('Qingting rejected its native program page')
  }
  const data = object(object(reply.data)?.channelPage), selected = object(data?.album)
  const name = text(selected?.name)
  if (!data || id(selected?.id) !== album || selected?.type !== 'channel_ondemand' || !name || !Array.isArray(data.plist)
    || typeof selected.program_count !== 'number' || !Number.isSafeInteger(selected.program_count) || selected.program_count < 0
    || selected.program_count > 0 && data.plist.length === 0) {
    throw new FeedUnavailableError('Qingting returned a different album or invalid program page')
  }
  const seen = new Set<string>()
  const items = data.plist.map((raw) => {
    const row = object(raw), program = id(row?.id), title = text(row?.title), update = text(row?.update_time)
    const publishedAt = updatedAt(update)
    if (!program || !title || !update || !publishedAt || !Number.isSafeInteger(row?.sequence)
      || typeof row?.duration !== 'number' || !Number.isSafeInteger(row.duration) || row.duration < 0 || seen.has(program)) {
      throw new FeedUnavailableError('Qingting returned an invalid or duplicate album program')
    }
    seen.add(program)
    return { id: program, title, url: `${origin}/channels/${album}/programs/${program}/`, publishedAt,
      summary: `${name}\n${update}\n${row.duration} 秒` }
  })
  requireMembership(await json(sessionFetch, membership.href), album)
  const current = await qingtingAccount(page)
  if (current?.qingting_id !== actor || current.access_token !== grant.access_token) throw new FeedAuthRequiredError()
  return items
}

/** One selected subscribed album's complete first program page in the publisher's default sequence order; metadata only. */
export const qingtingSubscribedAlbumFeed = defineFeedSource('蜻蜓FM', origin, {
  F2: {
    driver: 'local', browser: true, authentication: 'required', origin, authPage: qingtingActor,
    networkOrigins: [api, 'https://user.qtfm.cn'], maxRequests: 3,
    args: {}, parameters: [{ name: 'album', required: true }],
    input: { kind: 'url', argument: 'album', pattern: albumPattern },
    fields: { publishedAt: 'publishedAt', summary: 'summary' }, read: readSubscribedAlbum,
  },
}, { loginUrl: `${origin}/user/` })
