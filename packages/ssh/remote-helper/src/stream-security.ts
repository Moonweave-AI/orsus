/** TLS-PSK authenticates forwarded streams even when a remote pathname is replaced. */
import { connect, type ConnectionOptions, type TLSSocket } from 'node:tls'
import type { Socket } from 'node:net'
import { RemoteHelperTransportError } from './protocol.ts'

/** Certificate-free PSK authentication and AEAD records; no unauthenticated cipher fallback. */
export const SSH_STREAM_TLS_OPTIONS = {
  ciphers: 'PSK-AES256-GCM-SHA384', minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2',
} as const satisfies ConnectionOptions

/**
 * Authenticate a forwarded socket with its private administrative-channel key.
 * @param socket - the connected raw transport socket.
 * @param capability - the per-stream 256-bit key encoded as hexadecimal.
 * @param timeoutMs - deadline for completing TLS authentication.
 * @param signal - cancellation of authentication and the resulting TLS stream.
 * @param label - transport label used in failure diagnostics (defaults to `'SSH'`).
 * @returns an authenticated paused stream; the key is never transmitted as data.
 */
export async function authenticateStream(
  socket: Socket,
  capability: string,
  timeoutMs: number,
  signal?: AbortSignal,
  label = 'SSH',
): Promise<TLSSocket> {
  if (signal?.aborted) { socket.destroy(); signal.throwIfAborted() }
  const stream = connect({
    ...SSH_STREAM_TLS_OPTIONS, socket, rejectUnauthorized: true,
    // Helpers inside environment images that are already built accept only this identity.
    pskCallback: () => ({ psk: Buffer.from(capability, 'hex'), identity: 'dsh-stream' }),
    // PSK proves peer identity without an X.509 certificate or hostname.
    checkServerIdentity: () => undefined,
  })
  const abort = (): void => { stream.destroy(signal?.reason instanceof Error ? signal.reason : new Error(String(signal?.reason))) }
  signal?.addEventListener('abort', abort, { once: true })
  stream.once('close', () => { signal?.removeEventListener('abort', abort) })
  try {
    await new Promise<void>((resolve, reject) => {
      const cleanup = (): void => {
        stream.off('secureConnect', secured)
        stream.off('error', failed)
        stream.off('close', closed)
        clearTimeout(timer)
      }
      const secured = (): void => { cleanup(); stream.disableRenegotiation(); stream.pause(); resolve() }
      const failed = (error: Error): void => { cleanup(); reject(error) }
      const closed = (): void => {
        failed(new RemoteHelperTransportError(`${label} stream closed during authentication`, 'TRANSPORT_STREAM_FAILED'))
      }
      const timer = setTimeout(() => {
        failed(new RemoteHelperTransportError(`${label} stream authentication timed out`, 'TRANSPORT_TIMEOUT'))
      }, timeoutMs)
      stream.once('secureConnect', secured)
      stream.once('error', failed)
      stream.once('close', closed)
    })
    return stream
  } catch (error) { stream.destroy(); throw error }
}
