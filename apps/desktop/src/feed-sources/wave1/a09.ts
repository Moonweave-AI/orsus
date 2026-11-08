/** Desktop session feeds for wave 1 group a09. */
import { createDecipheriv } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import { defineFeedSource, type OpenCliFeedDescriptor } from '../../feed-descriptor.ts'

const STREAM_KEY = ')b7Z*$+)/T}$9>/L'
const ORIGIN = 'https://cryptopanic.com'

function setCookies(headers: Headers): readonly string[] {
  if ('getSetCookie' in headers && typeof headers.getSetCookie === 'function') {
    const listed = headers.getSetCookie()
    if (listed.length > 0) return listed
  }
  const single = headers.get('set-cookie')
  return single ? [single] : []
}

function csrfToken(headers: Headers): string | undefined {
  for (const cookie of setCookies(headers)) {
    const token = /^csrftoken=([^;]+)/.exec(cookie)?.[1]
    if (token && /^[A-Za-z0-9]{20,128}$/.test(token)) return token
  }
  return undefined
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

function decryptStream(secret: string, token: string): unknown {
  const iv = Buffer.from(`news${token}`.slice(0, 16))
  const decipher = createDecipheriv('aes-128-cbc', Buffer.from(STREAM_KEY), iv)
  decipher.setAutoPadding(false)
  const plain = Buffer.concat([decipher.update(Buffer.from(secret, 'base64')), decipher.final()])
  return JSON.parse(inflateSync(plain).toString('utf8'))
}

function streamRows(value: unknown): Record<string, unknown>[] {
  const payload = record(value)
  const keys = payload?.k
  const rows = payload?.l
  if (!Array.isArray(keys) || !keys.every(key => typeof key === 'string') || !Array.isArray(rows)) {
    throw new Error('Invalid CryptoPanic stream')
  }
  return rows.flatMap((row): Record<string, unknown>[] => {
    if (!Array.isArray(row)) return []
    const entry = Object.fromEntries(keys.map((key, index) => [key, row[index]]))
    if (entry.kind === 'sponsored') return []
    const id = typeof entry.pk === 'number' && Number.isSafeInteger(entry.pk)
      ? String(entry.pk)
      : typeof entry.pk === 'string' && /^\d+$/.test(entry.pk) ? entry.pk : undefined
    const title = typeof entry.title === 'string' ? entry.title.replace(/\s+/g, ' ').trim() : ''
    const url = typeof entry.url === 'string' && URL.canParse(entry.url) && new URL(entry.url).protocol === 'https:' ? entry.url : undefined
    if (!id || !title || !url) return []
    const publishedAt = typeof entry.published_at === 'string' && entry.published_at.length <= 64 ? entry.published_at : undefined
    return [{ id, title, url, ...(publishedAt && { publishedAt }) }]
  })
}

async function readCryptoPanic(filter: 'hot' | undefined, fetch: typeof globalThis.fetch): Promise<Record<string, unknown>[]> {
  const home = await fetch(`${ORIGIN}/`)
  if (!home.ok) throw new Error('Invalid CryptoPanic session')
  const token = csrfToken(home.headers)
  if (!token) throw new Error('Invalid CryptoPanic session')
  const filters = JSON.stringify({ module: 'news', ...(filter && { filter }) })
  const response = await fetch(`${ORIGIN}/web-api/posts/`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-requested-with': 'XMLHttpRequest',
      'x-csrftoken': token,
      referer: `${ORIGIN}/`,
      cookie: `csrftoken=${token}`,
    },
    body: new URLSearchParams({ filters }).toString(),
  })
  if (!response.ok) throw new Error('Invalid CryptoPanic stream')
  let payload: unknown
  try {
    payload = await response.json()
  } catch (error) {
    throw new Error('Invalid CryptoPanic stream', { cause: error })
  }
  const secret = record(payload)?.s
  if (typeof secret !== 'string') throw new Error('Invalid CryptoPanic stream')
  try {
    return streamRows(decryptStream(secret, token))
  } catch (error) {
    if (error instanceof Error && error.message === 'Invalid CryptoPanic stream') throw error
    throw new Error('Invalid CryptoPanic stream', { cause: error })
  }
}

/** Session-backed flows that have no public endpoint. */
export const feeds: readonly OpenCliFeedDescriptor[] = [
  defineFeedSource('CryptoPanic', ORIGIN, {
    F4: {
      driver: 'local', browser: false, args: {}, networkOrigins: [ORIGIN], maxRequests: 2,
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
      read: ({ fetch }) => readCryptoPanic('hot', fetch),
    },
    F5: {
      driver: 'local', browser: false, args: {}, networkOrigins: [ORIGIN], maxRequests: 2,
      fields: { id: 'id', title: 'title', url: 'url', publishedAt: 'publishedAt' },
      read: ({ fetch }) => readCryptoPanic(undefined, fetch),
    },
  }),
]
