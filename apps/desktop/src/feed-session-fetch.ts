/** Session-scoped HTTP reads through an existing browser page. */
import { randomUUID } from 'node:crypto'
import type { IPage } from '@jackwener/opencli/types'

/** Create a read-only fetch backed by the browser's current session.
 * @param page - Existing authenticated page.
 * @param origins - Exact permitted HTTPS origins.
 * @param maxRequests - Request budget.
 * @param maxBytes - Maximum request and response bytes.
 * @param timeoutMs - Per-request maximum lifetime in milliseconds.
 * @param signal - Collection cancellation signal.
 * @param documentOrigin - Exact origin required of the executing document for instance adapters. Omission permits declared
 * cross-origin requests.
 * @returns A fetch implementation using the page's cookies.
 */
export function createSessionFetch(
  page: Pick<IPage, 'evaluate'>, origins: readonly string[], maxRequests: number, maxBytes: number, timeoutMs: number, signal: AbortSignal, documentOrigin?: string,
): typeof fetch {
  if (![maxRequests, maxBytes, timeoutMs].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error('Invalid feed limits')
  const allowed = new Set(origins.map((origin) => {
    const url = new URL(origin)
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.origin !== origin) throw new Error('Invalid feed origin')
    return origin
  }))
  let requests = 0
  return async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.protocol !== 'https:' || url.port || url.username || url.password || !allowed.has(url.origin)) throw new Error('Feed origin blocked')
    if (request.method !== 'GET' && request.method !== 'POST') throw new Error('Unsupported feed request method')
    if (++requests > maxRequests) throw new Error('Feed request limit exceeded')
    const combined = AbortSignal.any([signal, request.signal, AbortSignal.timeout(timeoutMs)])
    combined.throwIfAborted()
    const bytes = request.body ? await readRequestBody(request.body, maxBytes, combined) : undefined
    combined.throwIfAborted()
    const key = `canti-feed-${randomUUID()}`
    const payload = {
      key, url: request.url, method: request.method, headers: [...request.headers],
      body: bytes ? Array.from(bytes) : null, maxBytes, timeoutMs, documentOrigin,
    }
    const pending = page.evaluate(async (data) => {
      if (data.documentOrigin && location.origin !== data.documentOrigin) throw new Error('Feed instance document changed')
      const controller = new AbortController()
      Reflect.set(globalThis, data.key, controller)
      try {
        const response = await fetch(data.url, { method: data.method, headers: data.headers, ...(data.body ? { body: new Uint8Array(data.body) } : {}), credentials: 'include', redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(data.timeoutMs)]) })
        if (!response.body) return { status: response.status, headers: [...response.headers], bytes: null }
        const reader = response.body.getReader()
        const chunks: number[] = []
        try {
          for (;;) {
            const part = await reader.read()
            if (part.done) break
            if (chunks.length + part.value.length > data.maxBytes) throw new Error('Feed response too large')
            for (const byte of part.value) chunks.push(byte)
          }
        } finally { await reader.cancel(); reader.releaseLock() }
        return { status: response.status, headers: [...response.headers], bytes: chunks }
      } finally { Reflect.deleteProperty(globalThis, data.key) }
    }, payload)
    let abort: () => void = () => {}
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => {
        void page.evaluate((id) => {
          const controller: unknown = Reflect.get(globalThis, id)
          if (controller instanceof AbortController) controller.abort()
        }, key).catch((error: unknown) => {
          // The page may already be gone after cancellation.
          void error
        })
        reject(combined.reason instanceof Error ? combined.reason : new Error('Feed request aborted'))
      }
      combined.addEventListener('abort', abort, { once: true })
      if (combined.aborted) abort()
    })
    try {
      const result = await Promise.race([pending, cancelled])
      return new Response(result.bytes === null ? null : new Uint8Array(result.bytes), { status: result.status, headers: result.headers })
    } finally { combined.removeEventListener('abort', abort) }
  }
}

async function readRequestBody(stream: ReadableStream<Uint8Array>, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  const reader = stream.getReader()
  const chunks: number[] = []
  let abort = () => {}
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => { reject(signal.reason instanceof Error ? signal.reason : new Error('Feed request aborted')) }
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    for (;;) {
      signal.throwIfAborted()
      const part = await Promise.race([reader.read(), cancelled])
      if (part.done) break
      if (chunks.length + part.value.length > maxBytes) throw new Error('Feed request too large')
      for (const byte of part.value) chunks.push(byte)
    }
    return new Uint8Array(chunks)
  } finally {
    signal.removeEventListener('abort', abort)
    void reader.cancel().catch((error: unknown) => { void error /* The stream may already have failed. */ })
    reader.releaseLock()
  }
}
