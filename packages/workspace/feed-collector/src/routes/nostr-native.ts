/** Public following feeds, note search, and exact event reads through Nostr indexes. */
import { createHash } from 'node:crypto'
import type { FeedInputAdapter } from '../input-routes.ts'
import type { NativeFeedDetailRoute, NativeFeedSearchRoute } from '../public-api.ts'
import type { ParsedFeedItem } from '../types.ts'

/** The public relay index used by the default Nostr source. */
export const NOSTR_ORIGIN = 'https://api.nostrarchives.com'

const HEX_ID = /^[0-9a-f]{64}$/
const noteUrl = (id: string) => `https://njump.me/${id}`
const PRIMAL = 'https://cache2.primal.net'
const BECH32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
const BECH32_GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]

function selectedPubkey(input: string): string | undefined {
  const key = input.toLowerCase()
  if (HEX_ID.test(key)) return key
  if (!/^npub1[02-9ac-hj-np-z]{58}$/.test(key) || (input !== key && input !== key.toUpperCase())) return undefined
  const words = Array.from(key.slice(5), character => BECH32.indexOf(character))
  const lastWord = words[51]
  if (words.includes(-1) || lastWord === undefined || (lastWord & 15) !== 0) return undefined
  const prefix = Array.from('npub', character => character.charCodeAt(0))
  let checksum = 1
  for (const word of [...prefix.map(code => code >> 5), 0, ...prefix.map(code => code & 31), ...words]) {
    const high = checksum >> 25
    checksum = ((checksum & 0x1ffffff) << 5) ^ word
    BECH32_GENERATORS.forEach((generator, index) => { if ((high >> index) & 1) checksum ^= generator })
  }
  if (checksum !== 1) return undefined
  const bits = words.slice(0, 52).map(word => word.toString(2).padStart(5, '0')).join('')
  return Buffer.from(Array.from({ length: 32 }, (_, index) => Number.parseInt(bits.slice(index * 8, index * 8 + 8), 2))).toString('hex')
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function verifiedEvent(value: unknown, expectedKind: number) {
  const event = record(value)
  const { id, pubkey, kind, created_at, tags, content } = event
  if (kind !== expectedKind || typeof id !== 'string' || !HEX_ID.test(id) || typeof pubkey !== 'string' || !HEX_ID.test(pubkey)
    || typeof content !== 'string'
    || typeof created_at !== 'number' || !Number.isSafeInteger(created_at) || created_at < 0 || created_at > 253402300799
    || !Array.isArray(tags)) return undefined
  if (!tags.every((tag: unknown): tag is string[] => Array.isArray(tag)
    && tag.every((part: unknown) => typeof part === 'string'))) return undefined
  const expected = createHash('sha256').update(JSON.stringify([0, pubkey, created_at, kind, tags, content])).digest('hex')
  if (expected !== id) return undefined
  return { id, pubkey, text: content, tags, createdAt: created_at, publishedAt: new Date(created_at * 1000).toISOString() }
}

function eventOf(value: unknown) {
  const event = verifiedEvent(value, 1)
  return event?.text.trim() && !event.tags.some(tag => tag[0] === 'content-warning') ? event : undefined
}

async function primalRequest(fetcher: typeof fetch, method: string, args: Record<string, unknown>): Promise<unknown[]> {
  const response = await fetcher(`${PRIMAL}/api`, {
    method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify([method, args]),
  })
  if (!response.ok) throw new Error(`Nostr Following returned HTTP ${response.status}`)
  const messages: unknown = await response.json()
  if (!Array.isArray(messages)) throw new Error('Invalid Nostr Following response')
  const rows: unknown[] = messages
  return rows
}

/** Select the public NIP-02 profile whose native Following feed supplies the retained notes. */
export const nostrFollowing: FeedInputAdapter = {
  input: 'account', flows: ['F2'], format: 'json', fixedOrigin: PRIMAL, maxRequests: 2,
  resolve(input, flow) {
    if (flow !== 'F2') return undefined
    const pubkey = selectedPubkey(input)
    return pubkey ? new URL(`/api?pubkey=${pubkey}`, PRIMAL) : undefined
  },
  async readFixed(url, fetcher) {
    const pubkey = url.searchParams.get('pubkey')
    if (!pubkey || !HEX_ID.test(pubkey)) throw new Error('Invalid Nostr public key')
    const contacts = await primalRequest(fetcher, 'contact_list', { pubkey, extended_response: false })
    const latest = contacts.flatMap((value) => {
      const event = verifiedEvent(value, 3)
      return event?.pubkey === pubkey ? [event] : []
    }).sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))[0]
    if (!latest) throw new Error('Nostr Follow List unavailable')
    const authors = new Set(latest.tags.flatMap(([type, key]) => type === 'p' && key && HEX_ID.test(key) ? [key] : []))
    if (!authors.size) return []
    const timeline = (await primalRequest(fetcher, 'feed', { pubkey, notes: 'follows', kinds: [1], include_replies: false, limit: 20 })).map(record)
    const range = timeline.find(event => event.kind === 10000113)
    if (!range && !timeline.some(event => event.kind === 1)) return []
    const elements = typeof range?.content === 'string' ? record(JSON.parse(range.content)).elements : undefined
    if (!Array.isArray(elements)) throw new Error('Nostr Following order unavailable')
    const notes = new Map(timeline.flatMap((value) => {
      const note = eventOf(value)
      return note && authors.has(note.pubkey) ? [[note.id, note] as const] : []
    }))
    return [...new Set<unknown>(elements)].flatMap((id) => {
      const note = typeof id === 'string' ? notes.get(id) : undefined
      return note ? [{ id: note.id, url: noteUrl(note.id), title: note.text.trim().slice(0, 250), publishedAt: note.publishedAt,
        content: { text: note.text, format: 'text' as const } }] : []
    }).slice(0, 20)
  },
}

/** Search public kind-1 notes using the index's event query. */
export const nostrNativeSearch: NativeFeedSearchRoute = {
  sourceName: 'Nostr', flow: 'F3', accept: 'application/json',
  resolve(query) {
    const url = new URL('/v1/events', NOSTR_ORIGIN)
    url.search = new URLSearchParams({ kind: '1', search: query, limit: '20' }).toString()
    return url
  },
  parse(body): readonly ParsedFeedItem[] {
    const { events } = record(JSON.parse(body))
    if (!Array.isArray(events)) throw new Error('Invalid Nostr search response')
    return events.flatMap((value: unknown) => {
      const event = eventOf(value)
      return event ? [{ id: event.id, url: noteUrl(event.id), title: event.text.trim().slice(0, 250), publishedAt: event.publishedAt }] : []
    })
  },
}

/** Read the public event whose protocol hash matches the retained note. */
export const nostrNativeDetail: NativeFeedDetailRoute = {
  sourceName: 'Nostr', accept: 'application/json',
  resolve(item) {
    return HEX_ID.test(item.id) && item.url === noteUrl(item.id) ? new URL(`/v1/events/${item.id}`, NOSTR_ORIGIN) : undefined
  },
  parse(body, item) {
    const event = eventOf(JSON.parse(body))
    return event?.id === item.id ? { text: event.text, format: 'text' } : undefined
  },
}
