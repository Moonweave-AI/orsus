/** Headline metadata from the licensed AP Media API for an exact selected byline. */

const SEARCH = 'https://api.ap.org/media/v2.2/content/search'
const PAGE_SIZE = 20
const BYLINE = /^[\p{L}\p{M}\p{N} .,’'\-]{2,80}$/u
const UNPUBLISHABLE_EDITORIAL_TYPES = new Set(['advisory', 'holdforrelease', 'disregard', 'kill'])

function normalizedByline(value) {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').replace(/’/g, "'").toLowerCase()
}

function matchesByline(item, selected) {
  return Array.isArray(item.bylines) && item.bylines.some(row => typeof row?.by === 'string'
    && normalizedByline(row.by).replace(/^by /, '').split(/ and |;\s*/).includes(selected))
}

function date(value) {
  const time = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(time) ? time : undefined
}

function blocked(item, now) {
  if (item?.type !== 'text' || item.pubstatus !== 'usable' || !Array.isArray(item.signals)
    || !item.signals.includes('newscontent') || item.signals.includes('test') || item.ednote
    || (item.usageterms !== undefined && (!Array.isArray(item.usageterms) || item.usageterms.length))
    || (item.editorialtypes !== undefined && (!Array.isArray(item.editorialtypes)
      || item.editorialtypes.some(type => typeof type !== 'string' || UNPUBLISHABLE_EDITORIAL_TYPES.has(type.toLowerCase()))))) return true
  return (item.embargoed !== undefined && (date(item.embargoed) ?? Infinity) > now)
    || (item.expires !== undefined && (date(item.expires) ?? 0) <= now)
}

/** Read licensed AP text headlines for one byline. The caller must authorize the viewer and its retention use.
 * @param {string} byline - Exact author name in the AP byline.
 * @param {string} apiKey - Key for an AP Media plan that permits the requested use.
 * @param {typeof fetch} upstream - Bounded fetch to the fixed AP API origin.
 * @returns {Promise<object[]>} Publishable headlines and AP item identifiers, without rendition downloads.
 */
export async function readApByline(byline, apiKey, upstream) {
  const author = typeof byline === 'string' ? byline.normalize('NFKC').trim().replace(/ +/g, ' ') : ''
  if (!BYLINE.test(author)) throw new Response(null, { status: 400 })
  if (typeof apiKey !== 'string' || !/^[\x21-\x7e]{3,512}$/.test(apiKey)) throw new Response(null, { status: 503 })
  const query = `byline:"${author}" AND source:ap AND type:text`
  const url = new URL(SEARCH)
  url.search = new URLSearchParams({
    q: query,
    sort: 'versioncreated:desc',
    page_size: String(PAGE_SIZE),
    in_my_plan: 'true',
    include: 'altids,bylines,editorialtypes,embargoed,expires,headline,pubstatus,signals,type,usageterms,versioncreated',
  }).toString()
  const response = await upstream(url.href, { method: 'GET', redirect: 'error', headers: {
    accept: 'application/json',
    'x-api-key': apiKey,
  } })
  if (!response.ok) {
    const status = [401, 403, 429].includes(response.status) ? response.status : 502
    const retryAfter = response.headers.get('retry-after')
    throw new Response(null, { status, ...(retryAfter && { headers: { 'retry-after': retryAfter } }) })
  }
  const body = await response.text()
  if (!body || body.length > 1_048_576) throw new Response(null, { status: 502 })
  let payload
  try {
    payload = JSON.parse(body)
  } catch {
    throw new Response(null, { status: 502 })
  }
  const rows = payload?.data?.items
  if (payload?.data?.query !== query || !Array.isArray(rows) || rows.length > PAGE_SIZE
    || rows.length !== payload.data.current_item_count) throw new Response(null, { status: 502 })
  const normalized = normalizedByline(author)
  const now = Date.now()
  const seen = new Set()
  const items = []
  for (const row of rows) {
    const item = row?.item
    const id = item?.altids?.itemid
    if (typeof id !== 'string' || !/^[a-f0-9]{32}$/i.test(id)) throw new Response(null, { status: 502 })
    if (seen.has(id)) continue
    seen.add(id)
    if (blocked(item, now) || !matchesByline(item, normalized)) continue
    const title = typeof item.headline === 'string' ? item.headline.trim().slice(0, 512) : ''
    const time = date(item.versioncreated)
    if (!title || time === undefined) throw new Response(null, { status: 502 })
    items.push({ id, title, summary: `Associated Press · ${author}`, publishedAt: new Date(time).toISOString() })
  }
  return items
}
