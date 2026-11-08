/** Read Standard KuGou history and followed activity with a verified native session. */
import { constants, createCipheriv, createDecipheriv, createHash, createPublicKey, publicEncrypt, randomInt } from 'node:crypto'
import { FeedAccountError, accountHttpError } from './account-errors.ts'
import { boundedFeedResponse } from './bounded-fetch.ts'
import { kugouAndroidSignature, kugouNativeParameters, kugouNativeTokenProof, type KugouNativeSession } from './kugou-native-protocol.ts'
import type { ParsedFeedItem } from './types.ts'

// Standard account protocol follows TuneWeave (MIT OR Apache-2.0).
const MODULUS = 'c8006ed03842d2628209bd314984ca5ed6cfe06e30c95f9d4704d9c49791d7a935ba950ecb0bc8ebf5f5994f0bac927a7eb151b3c1de343303fa539c83136eccfd7d7e511e2dbce18eaa9f784c9b50d443e75865979e0a5e216e46c684066a8d6b998580bbaa22d73f5790286bb14742e83244e44db6d707ffe162c5c7002d45'
const SALT = 'OIlwieks28dk2k092lksi2UIkp'

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}
function integer(value: unknown): number | undefined {
  if (typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value)) value = Number(value)
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() && value.length <= 1024 ? value.trim() : undefined
}
function checked(value: unknown): Record<string, unknown> {
  const envelope = object(value)
  const code = integer(envelope?.error_code)
  if (code === 20017 || code === 20018) throw new FeedAccountError('reconnect-required')
  if (envelope?.status !== 1 || code !== 0) throw new FeedAccountError('protocol')
  return envelope
}
async function request(fetcher: typeof fetch, url: URL, signal: AbortSignal, maxBytes: number, init: RequestInit): Promise<Uint8Array> {
  signal.throwIfAborted()
  let response: Response
  try { response = await fetcher(url, { ...init, signal, redirect: 'error' }) } catch {
    signal.throwIfAborted()
    throw new FeedAccountError('unavailable')
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new FeedAccountError(accountHttpError(response.status))
  }
  const bounded = await boundedFeedResponse(response, signal, maxBytes)
  return new Uint8Array(await bounded.arrayBuffer())
}
function json(bytes: Uint8Array): unknown {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) } catch { throw new FeedAccountError('protocol') }
}
function required(params: Record<string, string>, key: string): string {
  const value = params[key]
  if (!value) throw new FeedAccountError('protocol')
  return value
}
function sessionUid(session: KugouNativeSession): string {
  const uid = session.userId
  if (!/^[1-9]\d{0,19}$/.test(uid) || BigInt(uid) > 18446744073709551615n) throw new FeedAccountError('protocol')
  return uid
}

function nativeId(value: unknown): string | undefined {
  const id = typeof value === 'string' ? value : integer(value)?.toString()
  return id && /^[1-9]\d{0,19}$/.test(id) && BigInt(id) <= 18446744073709551615n ? id : undefined
}

async function socialRequest(url: URL, query: Record<string, string>, body: string, fetcher: typeof fetch,
  signal: AbortSignal, maxBytes: number, router?: string): Promise<Record<string, unknown>> {
  url.search = new URLSearchParams({ ...query, signature: kugouAndroidSignature(query, body) }).toString()
  const bytes = await request(fetcher, url, signal, maxBytes, { method: 'POST', body, headers: {
    accept: 'application/json', 'content-type': 'application/json', ...(router && { 'x-router': router }),
  } })
  let raw: unknown
  try {
    // Feed cursors and activity IDs may be unquoted Java long values.
    const parse: (text: string, reviver: (key: string, value: unknown, context?: { source?: string }) => unknown) => unknown = JSON.parse
    raw = parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), (_key, value, context) =>
      typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value) ? context?.source ?? value : value)
  } catch {
    throw new FeedAccountError('protocol')
  }
  const reply = object(raw)
  const code = integer(reply?.errcode ?? reply?.error_code ?? 0)
  if (code === 20017 || code === 20018) throw new FeedAccountError('reconnect-required')
  const payload = object(reply?.data)
  if (reply?.status !== 1 || code !== 0 || !payload) throw new FeedAccountError('protocol')
  return payload
}

async function followedUsers(session: KugouNativeSession, fetcher: typeof fetch, signal: AbortSignal,
  limits: KugouReadLimits): Promise<Set<string>> {
  const users = new Set<string>(), seen = new Set<string>()
  const pageSize = limits.maxItems
  let total: number | undefined, version: number | undefined
  // KuGou Android's relationship list uses a one-based page and an unfiltered total.
  for (let page = 1; ; page++) {
    const now = Math.floor(Date.now() / 1000)
    const query = { ...kugouNativeParameters(session, now), plat: '1' }
    const proof = kugouNativeTokenProof(session, now)
    const body = `{"merge":2,"need_iden_type":1,"ext_params":"k_pic,jumptype,singerid,score","userid":${sessionUid(session)},"type":0,"id_type":0,"page":${page},"pagesize":${pageSize},"p":"${proof}"}`
    const data = await socialRequest(new URL('https://gateway.kugou.com/v4/follow_list'), query, body, fetcher, signal, limits.maxBytes, 'relationuser.kugou.com')
    const count = integer(data.total), currentVersion = integer(data.list_ver)
    const rows = count === 0 && data.lists === undefined ? [] : data.lists
    if (count === undefined || count * 96 > limits.maxBytes || (total !== undefined && count !== total)
      || (data.list_ver !== undefined && currentVersion === undefined) || (page > 1 && currentVersion !== version)
      || !Array.isArray(rows) || rows.length > pageSize || seen.size + rows.length > count) throw new FeedAccountError('protocol')
    total = count
    version = currentVersion
    for (const raw of rows) {
      const row = object(raw), user = nativeId(row?.userid), singer = nativeId(row?.singerid)
      const key = user ? `user:${user}` : singer ? `singer:${singer}` : undefined
      if (!key || seen.has(key)) throw new FeedAccountError('protocol')
      seen.add(key)
      if (user) users.add(user)
    }
    if (seen.size === total) return users
    if (rows.length !== pageSize) throw new FeedAccountError('protocol')
  }
}

function activityTime(value: unknown): string | undefined {
  const raw = typeof value === 'string' ? value : integer(value)?.toString()
  if (!raw) return undefined
  const millis = /^\d{10}$/.test(raw) ? Number(raw) * 1000
    : /^\d{13}$/.test(raw) ? Number(raw)
      : /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw) ? Date.parse(raw.replace(' ', 'T') + '+08:00')
        : /^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(raw) ? Date.parse(raw) : NaN
  return Number.isFinite(millis) ? new Date(millis).toISOString() : undefined
}

async function followedActivity(session: KugouNativeSession, fetcher: typeof fetch, signal: AbortSignal,
  limits: KugouReadLimits): Promise<ParsedFeedItem[]> {
  const users = await followedUsers(session, fetcher, signal, limits)
  if (users.size === 0) return []
  const posts = new Map<string, ParsedFeedItem>(), cursors = new Set<string>()
  let bytes = 0, cursor = '0'
  // The app's Following tab can interleave recommendations with native activity.
  while (posts.size < limits.maxItems) {
    const query = { ...kugouNativeParameters(session, Math.floor(Date.now() / 1000)), fid: cursor,
      ver: '33', singerhub_feed: '1', opt_type: '0', new_filter_type: '1,2,3' }
    const data = await socialRequest(new URL('https://musichubservice.kugou.com/v4/feeds/follow_merge_feed'), query, '{}', fetcher, signal, limits.maxBytes)
    if (!Array.isArray(data.list) || data.list.length > 10000) throw new FeedAccountError('protocol')
    for (const raw of data.list) {
      const row = object(raw)
      if (!row) throw new FeedAccountError('protocol')
      const user = nativeId(row.user_id)
      if (!user || !users.has(user) || row.rec_feed || integer(row.good_feed) === 1 || integer(row.show_close) === 1
        || integer(row.is_del) === 1 || integer(row.is_drop) === 1 || integer(row.is_publish) === 0) continue
      const id = nativeId(row.fileid), name = text(row.user_name)
      if (!id || !name) throw new FeedAccountError('protocol')
      const key = `activity:${user}:${id}`
      if (posts.has(key)) continue
      const content = typeof row.content === 'string' ? row.content.trim() : ''
      const title = text(object(row.artcmt)?.title) ?? (content ? Array.from(content).slice(0, 160).join('').trim() : name)
      const publishedAt = activityTime(row.addtime)
      const item: ParsedFeedItem = { id: key, title, summary: name, ...(publishedAt && { publishedAt }),
        ...(content && { content: { format: 'text', text: content } }) }
      bytes += Buffer.byteLength(JSON.stringify(item), 'utf8') + 32
      if (bytes > limits.maxBytes) throw new FeedAccountError('protocol')
      posts.set(key, item)
      if (posts.size === limits.maxItems) break
    }
    if (posts.size === limits.maxItems || integer(data.min_fid) === 0 || (data.list.length === 0 && data.min_fid === undefined)) break
    const next = nativeId(data.min_fid)
    if (!next || next === cursor || cursors.has(next) || cursors.size * 64 > limits.maxBytes) throw new FeedAccountError('protocol')
    cursors.add(next)
    cursor = next
  }
  return [...posts.values()]
}

async function history(session: KugouNativeSession, fetcher: typeof fetch, signal: AbortSignal,
  limits: KugouReadLimits): Promise<ParsedFeedItem[]> {
  const uid = sessionUid(session)
  const entries = new Map<number, { op: number; time: number; count: number; name?: string }>()
  const cursors = new Set([''])
  let retainedBytes = 0
  let cursorBytes = 0
  let cursor = ''
  while (true) {
    const seconds = Math.floor(Date.now() / 1000)
    const base = kugouNativeParameters(session, seconds)
    const params: Record<string, string> = { appid: required(base, 'appid'), clienttime: required(base, 'clienttime'), clientver: required(base, 'clientver'),
      dfid: required(base, 'dfid'), mid: required(base, 'mid'), platform: '1', uuid: '-' }
    const body = `{"userid":${uid},"token":${JSON.stringify(session.token)},"bp":${JSON.stringify(cursor)},"source_classify":"app"}`
    params.signature = kugouAndroidSignature(params, body)
    const url = new URL('https://gateway.kugou.com/playhistory/v1/get_songs')
    url.search = new URLSearchParams(params).toString()
    const response = checked(json(await request(fetcher, url, signal, limits.maxBytes, { method: 'POST', headers: {
      'content-type': 'application/json', accept: 'application/json', dfid: required(base, 'dfid'), mid: required(base, 'mid'),
      clienttime: String(seconds), 'KG-TID': '27',
      'user-agent': 'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi',
    }, body })))
    const data = object(response.data)
    const actor = typeof data?.userid === 'string' ? data.userid : integer(data?.userid)?.toString()
    if (!data || actor !== session.userId || !Array.isArray(data.songs) || data.songs.length > 10000) throw new FeedAccountError('protocol')
    const more = integer(data.has_more)
    if (more !== 0 && more !== 1) throw new FeedAccountError('protocol')
    for (const raw of data.songs) {
      const song = object(raw)
      const id = integer(song?.mxid), op = integer(song?.op), time = integer(song?.ot), count = integer(song?.pc)
      const info = object(song?.info)
      if (!id || (op !== 0 && op !== 1) || time === undefined || count === undefined
        || (info && integer(info.mixsongid) !== id)) throw new FeedAccountError('protocol')
      let action = { op, time, count }
      const devices = object(song?.osrs)
      if (devices && Object.keys(devices).length <= 128) {
        for (const item of Object.values(devices)) {
          const device = object(item), dOp = integer(device?.op), dTime = integer(device?.ot), dCount = integer(device?.pc)
          if ((dOp !== 0 && dOp !== 1) || dTime === undefined || dCount === undefined) throw new FeedAccountError('protocol')
          if (dCount > action.count) action = { op: dOp, time: dTime, count: dCount }
        }
      }
      const previous = entries.get(id)
      if (!previous || action.time > previous.time || action.time === previous.time && action.count > previous.count) {
        const name = text(info?.name) ?? previous?.name
        const nextBytes = 128 + Buffer.byteLength(name ?? '', 'utf8')
        retainedBytes += nextBytes - (previous ? 128 + Buffer.byteLength(previous.name ?? '', 'utf8') : 0)
        if (retainedBytes > limits.maxBytes) throw new FeedAccountError('protocol')
        entries.set(id, { ...action, ...(name && { name }) })
      }
    }
    if (more === 0) break
    const next = typeof data.bp === 'string' || typeof data.bp === 'number' ? String(data.bp) : ''
    if (!next || next.length > 4096 || /[\u0000-\u001f\u007f]/.test(next) || cursors.has(next)) throw new FeedAccountError('protocol')
    cursorBytes += Buffer.byteLength(next, 'utf8') + 32
    if (cursorBytes > limits.maxBytes) throw new FeedAccountError('protocol')
    cursors.add(next); cursor = next
  }
  const selected = [...entries].filter(([, item]) => item.op === 1)
    .sort((a, b) => b[1].time - a[1].time || b[1].count - a[1].count).slice(0, limits.maxItems)
  if (selected.length === 0) return []
  const seconds = Math.floor(Date.now() / 1000), base = kugouNativeParameters(session, seconds)
  const params: Record<string, string> = { appid: required(base, 'appid'), clienttime: String(seconds),
    clientver: required(base, 'clientver'), dfid: required(base, 'dfid'), mid: required(base, 'mid'), uuid: '-' }
  const body = JSON.stringify({ data: selected.map(([id]) => ({ entity_id: id })), fields: 'base,audio_info' })
  params.signature = kugouAndroidSignature(params, body)
  const url = new URL('https://gateway.kugou.com/kmr/v2/audio')
  url.search = new URLSearchParams(params).toString()
  const response = checked(json(await request(fetcher, url, signal, limits.maxBytes, { method: 'POST', headers: {
    'content-type': 'application/json', 'x-router': 'openapi.kugou.com', 'KG-TID': '238',
  }, body })))
  if (!Array.isArray(response.data) || response.data.length > selected.length) throw new FeedAccountError('protocol')
  const requested = new Set(selected.map(([id]) => id)), links = new Map<number, string>()
  for (const raw of response.data) {
    const item = object(raw), meta = object(item?.base), id = integer(meta?.album_audio_id)
    const hash = object(item?.audio_info)?.hash, album = integer(meta?.album_id)
    if (!id || !requested.has(id) || links.has(id) || typeof hash !== 'string' || !/^[0-9a-f]{32}$/i.test(hash)) {
      throw new FeedAccountError('protocol')
    }
    links.set(id, `https://www.kugou.com/song/#hash=${hash}${album ? `&album_id=${album}` : ''}`)
  }
  return selected.map(([id, item]) => {
    const title = item.name
    if (!title) throw new FeedAccountError('protocol')
    const time = item.time > 0 && item.time < 10_000_000_000 ? new Date(item.time * 1000).toISOString() : undefined
    const link = links.get(id)
    return { id: String(id), title, summary: '收听历史', ...(time && { publishedAt: time }), ...(link && { url: link }) }
  })
}

async function followed(session: KugouNativeSession, fetcher: typeof fetch, signal: AbortSignal,
  limits: KugouReadLimits): Promise<ParsedFeedItem[]> {
  const uid = sessionUid(session)
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
  const seed = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('')
  const digest = createHash('md5').update(seed).digest('hex')
  const key = Buffer.from(digest.slice(0, 16)), iv = Buffer.from(digest.slice(16))
  const cipher = createCipheriv('aes-128-cbc', key, iv)
  const body = Buffer.concat([cipher.update('{"version":0}'), cipher.final()])
  const publicKey = createPublicKey({ key: { kty: 'RSA', n: Buffer.from(MODULUS, 'hex').toString('base64url'), e: 'AQAB' }, format: 'jwk' })
  const portrait = publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(`{"aes":${JSON.stringify(seed)},"uid":${uid},"token":${JSON.stringify(session.token)}}`)).toString('hex').toUpperCase()
  const seconds = Math.floor(Date.now() / 1000), base = kugouNativeParameters(session, seconds)
  const signature = createHash('md5').update(`${required(base, 'appid')}${SALT}${required(base, 'clientver')}${seconds}`).digest('hex')
  const url = new URL('https://followservice.kugou.com/v1/get_singerlist')
  url.search = new URLSearchParams({ appid: required(base, 'appid'), clientver: required(base, 'clientver'), mid: required(base, 'mid'), dfid: required(base, 'dfid'),
    clienttime: String(seconds), key: signature, p: portrait }).toString()
  const bytes = await request(fetcher, url, signal, limits.maxBytes, { method: 'POST', headers: { 'content-type': 'application/json;charset=utf-8' }, body: new Uint8Array(body) })
  let value: unknown
  try {
    const decipher = createDecipheriv('aes-128-cbc', key, iv)
    value = json(Buffer.concat([decipher.update(bytes), decipher.final()]))
  } catch {
    const plain = json(bytes)
    checked(plain)
    throw new FeedAccountError('protocol')
  }
  const envelope = checked(value), data = object(envelope.data)
  const complete = (hasMore: unknown) => hasMore === undefined || hasMore === false || integer(hasMore) === 0
  if (integer(envelope.need_update) !== 1 || integer(envelope.version) === undefined || !Array.isArray(data?.singerlist)
    || data.singerlist.length > 10000 || !complete(envelope.has_more) || !complete(data.has_more)) throw new FeedAccountError('protocol')
  const seen = new Set<number>()
  const singers = data.singerlist.map((raw) => {
    const singer = object(raw), id = integer(singer?.id), name = text(singer?.name)
    if (!id || !name || seen.has(id)) throw new FeedAccountError('protocol')
    seen.add(id)
    return { id, name }
  })
  const songs = new Map<string, ParsedFeedItem>()
  let retainedBytes = 0
  const stop = new AbortController()
  const cancellation = AbortSignal.any([signal, stop.signal])
  async function releases(singer: { id: number; name: string }): Promise<ParsedFeedItem[]> {
    const seconds = Math.floor(Date.now() / 1000), common = kugouNativeParameters(session, seconds)
    const params: Record<string, string> = { appid: required(common, 'appid'), clientver: required(common, 'clientver'),
      clienttime: String(seconds), dfid: required(common, 'dfid'), mid: required(common, 'mid'), uuid: '-',
      author_id: String(singer.id), area_code: 'all', sort: '2', page: '1', pagesize: String(limits.maxItems), replace_api_version: '1',
      mvdata_need: '1', show_audio_honor: '1', show_audio_tag: '1', replace_need: '1' }
    params.signature = kugouAndroidSignature(params, '')
    const url = new URL('https://gateway.kugou.com/openapi/kmr/v2/audio_group/author')
    url.search = new URLSearchParams(params).toString()
    let response: Record<string, unknown>
    try {
      response = checked(json(await request(fetcher, url, cancellation, limits.maxBytes, { headers: { 'kg-tid': '36' } })))
    } catch (error) {
      // This request carries no account token, so its refusal does not invalidate the owner grant.
      if (error instanceof FeedAccountError && error.code === 'reconnect-required') throw new FeedAccountError('denied')
      throw error
    }
    const payload = object(response.data)
    if (!Array.isArray(payload?.songs) || payload.songs.length > limits.maxItems) throw new FeedAccountError('protocol')
    return payload.songs.map((raw) => {
      const song = object(raw), id = integer(song?.album_audio_id), title = text(song?.audio_name)
      const authors = song?.authors
      if (!id || !title || !Array.isArray(authors) || !authors.some(rawAuthor =>
        integer(object(object(rawAuthor)?.base)?.author_id) === singer.id)) {
        throw new FeedAccountError('protocol')
      }
      const date = typeof song?.publish_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(song.publish_date)
        && !Number.isNaN(Date.parse(song.publish_date))
        && new Date(song.publish_date).toISOString().slice(0, 10) === song.publish_date ? song.publish_date : undefined
      const hash = object(song?.audio_info)?.hash, album = integer(song?.album_id)
      const link = typeof hash === 'string' && /^[0-9a-f]{32}$/i.test(hash)
        ? `https://www.kugou.com/song/#hash=${hash}${album ? `&album_id=${album}` : ''}` : undefined
      return { id: String(id), title, summary: singer.name, ...(date && { publishedAt: date }), ...(link && { url: link }) }
    })
  }
  try {
    for (let index = 0; index < singers.length; index += limits.maxInputReads) {
      cancellation.throwIfAborted()
      const batch = await Promise.all(singers.slice(index, index + limits.maxInputReads).map(releases))
      cancellation.throwIfAborted()
      // Keep the provider's roster order for duplicate songs and equal publication dates.
      for (const items of batch) {
        for (const item of items) {
          if (songs.has(item.id)) continue
          retainedBytes += Buffer.byteLength(JSON.stringify(item), 'utf8') + 32
          if (retainedBytes > limits.maxBytes) throw new FeedAccountError('protocol')
          songs.set(item.id, item)
        }
      }
    }
    cancellation.throwIfAborted()
    const activity = await followedActivity(session, fetcher, cancellation, limits)
    const items = [...songs.values(), ...activity].sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '')).slice(0, limits.maxItems)
    if (Buffer.byteLength(JSON.stringify(items), 'utf8') > limits.maxBytes) throw new FeedAccountError('protocol')
    return items
  } catch (error) {
    stop.abort()
    throw error
  }
}

/** Validated Feed Host limits for Kugou reads. */
export interface KugouReadLimits { maxItems: number; maxBytes: number; maxInputReads: number }

/** Read a native account collection using the caller's verified session.
 * @param flow - Followed singer releases and user activity, or recent cloud history.
 * @param session - Verified Standard account and device.
 * @param fetcher - Host-owned transport.
 * @param signal - Cancellation for all provider requests.
 * @param limits - Host response-byte, snapshot-item, and parallel-read limits.
 * @returns A bounded snapshot of provider records.
 */
export async function readKugouNativeFeed(flow: 'F2' | 'F6', session: KugouNativeSession, fetcher: typeof fetch, signal: AbortSignal, limits: KugouReadLimits): Promise<readonly ParsedFeedItem[]> {
  return flow === 'F2' ? followed(session, fetcher, signal, limits) : history(session, fetcher, signal, limits)
}
