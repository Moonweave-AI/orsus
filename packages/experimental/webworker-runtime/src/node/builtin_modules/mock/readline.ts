/**
 * `node:readline` stub. Line input belongs to child-process entries, which a
 * browser worker cannot start.
 */
import { notImplementedFail } from '../../notImplementedFail.ts'

const MODULE = 'node:readline'

/** Line reader over a stream (unavailable). */
export const createInterface: typeof import('node:readline').createInterface = notImplementedFail(MODULE, 'createInterface')

/** CommonJS interop marker: the worker loader hands `default` to default imports (see ../../builtins.ts). */
export const __esModule = true

/** CommonJS default export: the members `require()` hands a caller of this module. */
export default { createInterface } satisfies Partial<typeof import('node:readline')>
