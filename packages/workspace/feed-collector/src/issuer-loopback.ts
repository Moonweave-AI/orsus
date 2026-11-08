/** One-shot loopback callback for issuer clients that require a native redirect. */
import { createServer } from 'node:http'
import { FeedAccountError } from './account-errors.ts'

const PATH = '/oauth/callback'

interface LoopbackCallback {
  code?: string
  denied?: true
}

/** A pending native OAuth listener bound exclusively to IPv4 loopback. */
export interface IssuerLoopback {
  port: number
  close(): void
}

/** Receive exactly one callback carrying the attempt's state.
 * @param state - Unpredictable OAuth state for this attempt.
 * @param signal - Host lifetime and authorization deadline.
 * @param complete - Proof-bound exchange performed by the Host.
 * @returns The ephemeral listener and its explicit disposer.
 */
export async function openIssuerLoopback(
  state: string, signal: AbortSignal, complete: (callback: LoopbackCallback) => Promise<boolean>,
): Promise<IssuerLoopback> {
  signal.throwIfAborted()
  const listener = new AbortController()
  const lifetime = AbortSignal.any([signal, listener.signal])
  let address = ''
  let used = false
  const server = createServer({ maxHeaderSize: 8192, headersTimeout: 3000, requestTimeout: 5000 }, (request, response) => {
    const url = request.url?.startsWith('/') ? URL.parse(request.url, 'http://' + address) : null
    response.setHeader('content-type', 'text/plain; charset=utf-8')
    response.setHeader('cache-control', 'no-store')
    response.setHeader('referrer-policy', 'no-referrer')
    response.setHeader('connection', 'close')
    if (used || lifetime.aborted || request.method !== 'GET' || request.headers.host !== address
      || url?.origin !== 'http://' + address || url.pathname !== PATH
      || url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== state) {
      response.writeHead(400).end('Invalid authorization callback.')
      return
    }
    const code = url.searchParams.get('code')
    const denied = url.searchParams.has('error')
    const callback = denied ? { denied: true as const }
      : code && code.length <= 4096 && url.searchParams.getAll('code').length === 1 ? { code } : undefined
    if (!callback) {
      response.writeHead(400).end('Missing authorization code.')
      return
    }
    used = true
    void complete(callback).then((ok) => {
      response.writeHead(ok ? 200 : 400).end('Return to Cantilune to check authorization.')
    }, () => response.writeHead(502).end('Authorization could not be completed. Return to Cantilune.'))
      .finally(close)
  })
  const close = () => { listener.abort() }
  try {
    await new Promise<void>((resolve, reject) => {
      const cancelled = () => {
        const reason: unknown = lifetime.reason
        reject(reason instanceof Error ? reason : new Error('Authorization listener aborted', { cause: reason }))
      }
      const onError = (error: Error) => {
        lifetime.removeEventListener('abort', cancelled)
        reject(error)
      }
      server.once('error', onError)
      lifetime.addEventListener('abort', cancelled, { once: true })
      server.listen({ host: '127.0.0.1', port: 0, signal: lifetime }, () => {
        server.off('error', onError)
        lifetime.removeEventListener('abort', cancelled)
        resolve()
      })
    })
    const bound = server.address()
    if (!bound || typeof bound === 'string') throw new FeedAccountError('unavailable')
    address = `127.0.0.1:${bound.port}`
    lifetime.throwIfAborted()
    return { port: bound.port, close }
  } catch (error) {
    close()
    throw error
  }
}
