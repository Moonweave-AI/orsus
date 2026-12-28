/** Transport seam connecting a remote-helper client to a helper process over any underlying carrier. */

import type { Socket } from 'node:net'
import type { Readable, Writable } from 'node:stream'
import type { SshStreamEndpoint } from './schemas.ts'

/** Live administrative streams and raw data-stream dialer opened by one {@link HelperTransport}. */
export interface HelperChannel {
  /** Readable stream carrying framed RPC responses from the helper. */
  readonly input: Readable
  /** Writable stream carrying framed RPC requests to the helper. */
  readonly output: Writable
  /**
   * Optional guest directory under which the helper should allocate its private per-session socket
   * directory during `hello`; when omitted, the helper allocates under its default temporary directory.
   */
  readonly socketRoot?: string
  /** Resolves when the helper process runs, so that the handshake deadline excludes reaching and signing in. */
  readonly started?: Promise<undefined> | undefined
  /** Why the helper's output never began, when it did not; `undefined` once it has. */
  readonly startupFault?: (() => string | undefined) | undefined
  /**
   * Dial one raw byte stream to a helper-published endpoint before TLS-PSK authentication.
   * @param endpoint - private coordinates issued by the helper.
   * @param signal - cancellation for establishing the underlying stream.
   * @returns a connected raw socket ready for stream authentication.
   */
  openStream(endpoint: SshStreamEndpoint, signal?: AbortSignal): Promise<Socket>
  /**
   * Register a failure listener invoked when the underlying transport closes unexpectedly.
   * @param listener - callback receiving the disconnect or transport error.
   * @returns a disposer removing the listener.
   */
  onClose(listener: (error: Error) => void): () => void
  /**
   * Terminate the active channel and await quiescence of any channel-owned child processes.
   * @returns after channel-owned processes have settled.
   */
  close(): Promise<void>
}

/** Transport seam that opens an administrative helper channel and releases its own resources on close. */
export interface HelperTransport {
  /** Transport kind identifier such as `'ssh'`, `'exec-stdio'`, or `'vsock'`. */
  readonly kind: string
  /**
   * Establish one administrative channel to the remote helper.
   * @param signal - cancellation for channel establishment.
   * @returns the live channel carrying framed RPC and raw stream dialing.
   */
  open(signal?: AbortSignal): Promise<HelperChannel>
  /**
   * Release transport-level resources and await quiescence of pending control operations.
   * @returns after the transport has stopped and cleaned up its local state.
   */
  close(): Promise<void>
}

/**
 * Factory registered with {@link RemoteHelperService} to construct a transport for a given kind.
 * @param config - transport-specific configuration validated by the owning transport package.
 * @returns a fresh {@link HelperTransport} instance.
 */
export type HelperTransportFactory<TConfig = unknown> = (config: TConfig) => HelperTransport

/**
 * Name a transport kind for operator-facing errors.
 * @param kind - {@link HelperTransport.kind}.
 * @returns `'SSH'` for the `'ssh'` kind and the kind identifier itself otherwise.
 */
export function transportLabel(kind: string): string {
  return kind === 'ssh' ? 'SSH' : kind
}
