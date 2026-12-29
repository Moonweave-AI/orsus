/**
 * Binding of a shared remote-helper connection to the lifetime of one handle.
 * @module @moonweaveai/orsus-experimental-environment/connection-gate
 */

import type { RemoteHelperConnection as HelperConnection } from '@moonweaveai/orsus-remote-helper'

/**
 * Wrap a helper connection so a handle (a lease or a provider connection) cannot use it after the
 * handle ends: `ptcLaunch`, `request()`, and `connectStream()` call `assertOpen()` first, so they
 * throw or reject with whatever it throws, and `dispose()` runs `close` instead of tearing down the
 * shared transport. `ready` is the helper's own settled-once promise and is not gated.
 * @param helper - connection owned by the provider or transport.
 * @param assertOpen - throws once the handle has ended.
 * @param close - releases the handle; idempotent.
 * @returns a gated connection with the same methods as `helper`.
 */
export function gateHelperConnection(
  helper: HelperConnection,
  assertOpen: () => void,
  close: () => Promise<void>,
): HelperConnection {
  return {
    get ready() { return helper.ready },
    get ptcLaunch() {
      assertOpen()
      return helper.ptcLaunch
    },
    request: async (method, params, result, signal, wait) => {
      assertOpen()
      return helper.request(method, params, result, signal, wait)
    },
    connectStream: async (endpoint, signal) => {
      assertOpen()
      return helper.connectStream(endpoint, signal)
    },
    dispose: close,
  }
}

/**
 * A helper connection that always uses the one `read` returns now, so that a handle and everything bound to it
 * keep working after the environment restarts and a new connection replaces the old one.
 * @param read - the current connection.
 * @returns a connection forwarding to it.
 */
export function followHelperConnection(read: () => HelperConnection): HelperConnection {
  return {
    get ready() { return read().ready },
    get ptcLaunch() { return read().ptcLaunch },
    request: (method, params, result, signal, wait) => read().request(method, params, result, signal, wait),
    connectStream: (endpoint, signal) => read().connectStream(endpoint, signal),
    dispose: () => read().dispose(),
  }
}
