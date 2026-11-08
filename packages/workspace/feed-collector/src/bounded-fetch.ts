/** An HTTP response rejected by the feed transport. */
export class FeedHttpError extends Error {
  constructor(readonly status: number, readonly retryAfter: string | null, readonly rateLimitReset?: string) {
    super('Feed resource unavailable')
  }
}

interface FeedBodyReader {
  read(): Promise<{ done: false; value: Uint8Array } | { done: true; value?: Uint8Array | undefined }>
  cancel(): Promise<void>
  releaseLock(): void
}

interface FeedBody {
  cancel(): Promise<void>
  getReader(): FeedBodyReader
}

interface FeedResponse {
  ok: boolean
  status: number
  headers: Pick<Headers, 'get'> & Iterable<[string, string]>
  body: FeedBody | null
}

/** Fetch a trusted provider response within the collector's byte and time limits.
 * @param input - Provider URL or request.
 * @param init - Method, headers, and optional body.
 * @param signal - Lifetime and deadline for this read.
 * @param maxBytes - Maximum request body and response size.
 * @param transport - Fetch implementation used for the request.
 * @returns The buffered response.
 */
export async function boundedFetch(
  input: RequestInfo | URL, init: RequestInit | undefined, signal: AbortSignal, maxBytes: number, transport: typeof fetch = fetch,
): Promise<Response> {
  const request = new Request(input, init)
  if (request.method !== 'GET' && request.method !== 'POST') throw new Error('Unsupported feed request method')
  const body = request.method === 'POST' ? new TextDecoder().decode(request.body ? await readBody(request.body, maxBytes, 'Feed request too large', signal) : undefined) : undefined
  const response = await transport(request.url, {
    method: request.method,
    headers: request.headers,
    ...(body !== undefined && { body }),
    redirect: 'error',
    signal,
  })
  return boundedFeedResponse(response, signal, maxBytes)
}

/** Buffer a successful provider response while enforcing the response limit.
 * @param response - Response from an already guarded transport.
 * @param signal - Lifetime and deadline for the body read.
 * @param maxBytes - Maximum decoded body size.
 * @returns The buffered response, or rejects and cancels the source body.
 */
export async function boundedFeedResponse(response: FeedResponse, signal: AbortSignal, maxBytes: number): Promise<Response> {
  if (!response.ok) {
    await response.body?.cancel()
    const rateLimitReset = response.headers.get('x-ratelimit-remaining') === '0'
      ? response.headers.get('x-ratelimit-reset') ?? undefined
      : undefined
    throw new FeedHttpError(response.status, response.headers.get('retry-after'), rateLimitReset)
  }
  if (!response.body) throw new Error('Feed resource unavailable')
  const bytes = await readBody(response.body, maxBytes, 'Feed response too large', signal)
  return new Response(bytes, { status: response.status, headers: [...response.headers] })
}

async function readBody(
  stream: FeedBody, maxBytes: number, message: string, signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await readWithSignal(reader, signal)
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > maxBytes) throw new Error(message)
      chunks.push(chunk.value)
    }
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
  return Uint8Array.from(Buffer.concat(chunks, size))
}

async function readWithSignal(
  reader: FeedBodyReader, signal: AbortSignal,
): ReturnType<FeedBodyReader['read']> {
  if (signal.aborted) throw signal.reason
  let abort: () => void = () => {}
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => { reject(signal.reason instanceof Error ? signal.reason : new Error('Feed request aborted')) }
    signal.addEventListener('abort', abort, { once: true })
  })
  try { return await Promise.race([reader.read(), cancelled]) } finally { signal.removeEventListener('abort', abort) }
}
