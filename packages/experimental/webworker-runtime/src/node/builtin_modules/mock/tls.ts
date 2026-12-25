/**
 * `node:tls` stub. A browser worker opens no sockets, so the SSH, mail, and
 * remote-stream rows mount and report the gap when they try to connect.
 */
import { notImplementedFail } from '../../notImplementedFail.ts'

const MODULE = 'node:tls'

/** Outbound TLS connection (unavailable). */
export const connect: typeof import('node:tls').connect = notImplementedFail(MODULE, 'connect')

/** TLS listener (unavailable). */
export const createServer: typeof import('node:tls').createServer = notImplementedFail(MODULE, 'createServer')

/** CommonJS interop marker: the worker loader hands `default` to default imports (see ../../builtins.ts). */
export const __esModule = true

/** CommonJS default export: the members `require()` hands a caller of this module. */
export default { connect, createServer } satisfies Partial<typeof import('node:tls')>
