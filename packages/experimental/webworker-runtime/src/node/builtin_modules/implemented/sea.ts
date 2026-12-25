/** `node:sea` for the browser worker, which never runs from a single executable application. */

/**
 * Test whether the process runs from a single executable application.
 * @returns Always false in the browser worker.
 */
export function isSea(): boolean {
  return false
}

/** CommonJS interop marker: the worker loader hands `default` to default imports (see ../../builtins.ts). */
export const __esModule = true

/** CommonJS default export: the members `require()` hands a caller of this module. */
export default { isSea } satisfies Partial<typeof import('node:sea')>
