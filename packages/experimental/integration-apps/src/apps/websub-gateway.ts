/** Single-topic WebSub subscriber for an existing HTTPS Fetch host with synchronous durable storage. */
import { z } from 'zod'

const mode = z.enum(['subscribe', 'unsubscribe'])
const stateSchema = z.object({
  pending: z.object({ id: z.string(), mode, until: z.number().int() }).nullable(),
  expiresAt: z.number().int().nullable(),
  lastDelivery: z.number().int().nullable(),
  deliveries: z.number().int().nonnegative(),
})

const https = z.url({ protocol: /^https$/u }).refine((text) => {
  const url = new URL(text)
  return !url.username && !url.password && !url.hash
})
const configSchema = z.object({
  feed: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u),
  hub: https, topic: https, callback: https,
  token: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/u),
  secret: z.string().regex(/^[A-Za-z0-9_-]{32,199}$/u),
  maxBytes: z.number().int().positive(),
  verificationMs: z.number().int().positive(),
  requestMs: z.number().int().positive(),
})

/** One private storage key per feed and subscriber configuration. */
export interface SubscriberStore {
  /** @returns the last committed state, or undefined before the first subscription. */
  read(): unknown
  /** @param state - the complete replacement committed before returning. */
  write(state: z.infer<typeof stateSchema>): void
}

async function readBounded(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const reader = request.body?.getReader()
  if (!reader) return undefined
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) break
    size += chunk.value.byteLength
    if (size > limit) {
      await reader.cancel()
      return undefined
    }
    chunks.push(chunk.value)
  }
  const data = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    data.set(chunk, offset)
    offset += chunk.byteLength
  }
  return data
}

const encoder = new TextEncoder()
async function validSignature(secret: string, signature: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
  const match = /^(sha1|sha256|sha384|sha512)=([A-Fa-f0-9]+)$/u.exec(signature)
  if (!match?.[1] || !match[2] || match[2].length % 2 !== 0 || match[2].length > 128) return false
  const digest = Uint8Array.from(match[2].match(/../gu) ?? [], hex => Number.parseInt(hex, 16))
  const hash = match[1].replace('sha', 'SHA-')
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash }, false, ['verify'])
  return await crypto.subtle.verify('HMAC', key, digest, bytes)
}

function reply(status: number, text?: string): Response {
  return new Response(text ?? null, { status, headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' } })
}

/**
 * Construct a Fetch handler for a dedicated subscriber origin. Each request reads committed state again after I/O.
 * @param configuration - fixed URLs, label, independent control and signing secrets, byte and time limits.
 * @param store - synchronous store shared by requests to one subscriber instance.
 * @returns the handler. The embedding service owns HTTPS, routing, lifecycle and storage.
 */
export function createWebSubGateway(
  configuration: z.input<typeof configSchema>, store: SubscriberStore,
): (request: Request) => Promise<Response> {
  const config = configSchema.parse(configuration)
  const callback = new URL(config.callback)
  if (config.secret === config.token || callback.search || !/^\/callback\/[a-zA-Z0-9_-]{32,128}$/u.test(callback.pathname)
    || callback.pathname.includes(config.secret) || callback.pathname.includes(config.token)) {
    throw new Error('Use separate WebSub secrets and an independent /callback/<random> capability.')
  }
  function read() {
    const raw = store.read()
    const state = raw === undefined
      ? { pending: null, expiresAt: null, deliveries: 0, lastDelivery: null }
      : stateSchema.parse(raw)
    if (state.pending !== null && state.pending.until <= Date.now()) state.pending = null
    return state
  }

  async function receive(request: Request, url: URL): Promise<Response> {
    if (request.method === 'GET') {
      const query = url.searchParams
      const state = read()
      const requested = query.get('hub.mode')
      if (!state.pending || query.get('hub.topic') !== config.topic || query.getAll('hub.topic').length !== 1
        || query.getAll('hub.mode').length !== 1) return reply(404)
      if (requested === 'denied') {
        store.write({ ...state, pending: null })
        return reply(204)
      }
      const challenge = query.get('hub.challenge')
      if (requested !== state.pending.mode || !challenge || !/^[+0-9=A-Z_a-z./-]{1,2048}$/u.test(challenge)
        || query.getAll('hub.challenge').length !== 1) return reply(404)
      const seconds = Number(query.get('hub.lease_seconds'))
      const expiry = Date.now() + seconds * 1000
      if (requested === 'subscribe' && (!Number.isSafeInteger(seconds) || seconds <= 0 || !Number.isSafeInteger(expiry)
        || query.getAll('hub.lease_seconds').length !== 1)) return reply(400)
      store.write({ ...state, pending: null, expiresAt: requested === 'subscribe' ? expiry : null })
      return reply(200, challenge)
    }
    if (request.method !== 'POST') return reply(405)
    if ((read().expiresAt ?? 0) <= Date.now()) return reply(410)
    const signature = request.headers.get('x-hub-signature')
    if (!signature) return reply(403)
    const data = await readBounded(request, config.maxBytes)
    if (!data) return reply(413)
    if (!await validSignature(config.secret, signature, data)) return reply(403)
    const state = read()
    if ((state.expiresAt ?? 0) <= Date.now()) return reply(410)
    store.write({ ...state, deliveries: state.deliveries + 1, lastDelivery: Date.now() })
    return reply(204)
  }

  return async (request) => {
    const url = new URL(request.url)
    if (url.origin !== callback.origin) return reply(404)
    if (url.pathname === callback.pathname) return await receive(request, url)
    if (request.headers.get('authorization') !== 'Bearer ' + config.token) return reply(401)
    if (url.pathname === '/status' && request.method === 'GET') {
      const { expiresAt, deliveries, lastDelivery, pending } = read()
      return Response.json({
        feed: config.feed, expiresAt, deliveries, lastDelivery, pending: pending?.mode ?? null, active: (expiresAt ?? 0) > Date.now(),
      }, { headers: { 'cache-control': 'no-store' } })
    }
    if (url.pathname !== '/subscription' || request.method !== 'POST') return reply(404)
    const bytes = await readBounded(request, 1024)
    if (!bytes) return reply(413)
    let input: unknown
    try {
      input = JSON.parse(new TextDecoder().decode(bytes))
    } catch (_invalidJson) {
      return reply(400)
    }
    const parsed = z.strictObject({ feed: z.literal(config.feed), mode }).safeParse(input)
    if (!parsed.success) return reply(400)
    const state = read()
    if (state.pending !== null) return reply(409)
    const id = crypto.getRandomValues(new Uint32Array(4)).join('-')
    const pending = { id, mode: parsed.data.mode, until: Date.now() + config.verificationMs }
    store.write({ ...state, pending })
    const body = new URLSearchParams({
      'hub.callback': config.callback, 'hub.mode': pending.mode, 'hub.topic': config.topic,
      ...(pending.mode === 'subscribe' ? { 'hub.secret': config.secret } : {}),
    })
    let response: Response
    try {
      response = await fetch(config.hub, { method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(config.requestMs) })
    } catch (_unconfirmed) {
      // The hub may have received the request. Keep the pending intent until its deadline.
      return reply(504)
    }
    await response.body?.cancel()
    if (response.status === 202) return reply(202)
    const current = read()
    if (current.pending?.id === pending.id) store.write({ ...current, pending: null })
    return reply(502)
  }
}
