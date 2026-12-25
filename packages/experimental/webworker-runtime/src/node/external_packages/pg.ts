/** PostgreSQL needs a TCP connection, which a browser cannot open: the pool and client refuse on construction. */
import { notImplementedFail } from '../notImplementedFail.ts'

/** Refuses when constructed. */
export const Pool = notImplementedFail('pg', 'Pool')

/** Refuses when constructed. */
export const Client = notImplementedFail('pg', 'Client')

/** CommonJS interop marker: the worker loader hands `default` to default imports. */
export const __esModule = true

/** CommonJS default export: the members `require()` hands a caller of this module. */
export default { Pool, Client }
