/** Publisher-key feeds scoped to individually provisioned, expiring viewing seats. */
import { readApByline } from './ap-media-feeds.mjs'
import { readEtsyShop } from './etsy-feeds.mjs'
import { nextdoorDisplaySelection, readNextdoorDisplay } from './nextdoor-feeds.mjs'
import { readTrustpilotReviews } from './trustpilot-feeds.mjs'
import { readExpediaPress } from './expedia-press-feeds.mjs'

const TOKEN = /^[A-Za-z0-9_-]{43}$/
const SHOP = /^[1-9][0-9]{0,15}$/
const AUTHOR = /^[\p{L}\p{M}\p{N} .,’'\-]{2,80}$/u
const MAX_SEAT_INTERVAL = 5000

function denied(status) {
  return new Response(null, { status })
}

function byline(value) {
  return typeof value === 'string' ? value.normalize('NFKC').trim().replace(/ +/g, ' ') : ''
}

async function proofId(proof) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(proof)))
  return btoa(String.fromCharCode(...hash)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

/**
 * Check one publisher seat and its exact resource scope before opening a provider request.
 * @param {Request} request - Broker request carrying the provisioned seat proof.
 * @param {object} body - Parsed request fields.
 * @param {object} env - Broker secret bindings and licensed publisher settings.
 * @returns {Promise<{id: string, source: string, resource: string}>} Authorized selection.
 */
export async function publisherSelection(request, body, env) {
  const authorization = request.headers.get('authorization') ?? ''
  const proof = authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
  if (!TOKEN.test(proof)) throw denied(403)
  if (typeof env.FEED_PUBLISHER_SEATS !== 'string') throw denied(503)
  let seats
  try {
    seats = JSON.parse(env.FEED_PUBLISHER_SEATS)
  } catch (error) {
    if (error instanceof SyntaxError) throw denied(503)
    throw error
  }
  const id = await proofId(proof)
  const seat = seats && typeof seats === 'object' && Object.hasOwn(seats, id) ? seats[id] : undefined
  if (!seat || !Number.isSafeInteger(seat.expiresAt) || seat.expiresAt <= Date.now()) throw denied(403)
  const { source, resource } = body ?? {}
  if (source === 'etsy') {
    if (seat.etsy !== true) throw denied(403)
    if (typeof resource !== 'string' || !SHOP.test(resource) || !Number.isSafeInteger(Number(resource))) throw denied(400)
    if (!env.FEED_ETSY_KEYSTRING || !env.FEED_ETSY_SHARED_SECRET) throw denied(503)
    return { id, source, resource }
  }
  if (source === 'ap') {
    const author = byline(resource)
    if (!AUTHOR.test(author)) throw denied(400)
    if (seat.apMetadataLicense !== true || !Array.isArray(seat.apBylines)
      || !seat.apBylines.some(name => byline(name).toLowerCase() === author.toLowerCase())) throw denied(403)
    if (env.FEED_AP_VIEWING_LICENSE !== 'enabled' || !env.FEED_AP_API_KEY) throw denied(503)
    return { id, source, resource: author }
  }
  if (source === 'nextdoor') {
    if (seat.nextdoorDisplayLicense !== true) throw denied(403)
    const selection = nextdoorDisplaySelection(resource, env)
    const expected = { F3: 'topic', F4: 'city', F5: 'agency' }
    if (typeof body.flow !== 'string' || !selection || expected[body.flow] !== selection.kind) throw denied(400)
    return { id, source, resource, nextdoor: selection }
  }
  if (source === 'trustpilot') {
    if ((body.flow !== 'F3' && body.flow !== 'F5') || typeof resource !== 'string' || !/^[a-f0-9]{24}$/.test(resource)) {
      throw denied(400)
    }
    if (seat.trustpilotReviewLicense !== true || !Array.isArray(seat.trustpilotBusinessUnits)
      || !seat.trustpilotBusinessUnits.includes(resource)) throw denied(403)
    if (env.FEED_TRUSTPILOT_VIEWING_LICENSE !== 'enabled' || !env.FEED_TRUSTPILOT_API_KEY) throw denied(503)
    return { id, source, resource }
  }
  if (source === 'expedia') {
    if (body.flow !== 'F5' || resource !== 'newsroom') throw denied(400)
    if (seat.expediaPressLicense !== true) throw denied(403)
    if (env.FEED_EXPEDIA_PRESS_VIEWING_LICENSE !== 'enabled' || !env.FEED_EXPEDIA_Q4_API_KEY) throw denied(503)
    return { id, source, resource }
  }
  throw denied(400)
}

/**
 * Read the selected provider while limiting publisher API requests per seat.
 * @param {{source: string, resource: string, nextdoor?: object}} selection - Verified seat selection.
 * @param {object} storage - Seat's isolated Durable Object storage.
 * @param {object} env - Server-held provider credentials.
 * @param {typeof fetch} upstream - Redirect-blocking broker transport.
 * @returns {Promise<object[]>} Provider metadata in one response.
 */
export async function readPublisherSelection({ source, resource, nextdoor }, storage, env, upstream) {
  const now = Date.now()
  const previous = await storage.get('publisherLastAttempt')
  if (typeof previous === 'number' && now - previous < MAX_SEAT_INTERVAL) {
    const retry = Math.max(1, Math.ceil((MAX_SEAT_INTERVAL - (now - previous)) / 1000))
    throw new Response(null, { status: 429, headers: { 'retry-after': String(retry) } })
  }
  await storage.put('publisherLastAttempt', now)
  if (nextdoor) return readNextdoorDisplay(nextdoor, env, upstream)
  if (source === 'trustpilot') return readTrustpilotReviews(resource, env.FEED_TRUSTPILOT_API_KEY, upstream)
  if (source === 'expedia') return readExpediaPress(env, upstream)
  return source === 'etsy' ? readEtsyShop(resource, env, upstream) : readApByline(resource, env.FEED_AP_API_KEY, upstream)
}
