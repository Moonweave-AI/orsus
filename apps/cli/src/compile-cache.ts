/**
 * Node's on-disk compile cache under the Orsus home, so a later start reuses the compiled code of every module.
 * An entry point enables it before it loads the rest of the program; only modules loaded afterwards are cached.
 * @module @moonweaveai/orsus/compile-cache
 */

import { enableCompileCache } from 'node:module'
import { join } from 'node:path'
import { resolveOrsusHome } from '@moonweaveai/orsus-home-paths'

/**
 * Turn the compile cache on for this process. Child processes do not inherit it, and Node writes the entries when
 * the process exits. Node keys each entry by its Node version and verifies it against the source, so a damaged entry
 * is compiled again, and a directory that cannot be created or written leaves the program running uncached.
 * @param env - environment that selects the Orsus home; `NODE_DISABLE_COMPILE_CACHE` and `NODE_COMPILE_CACHE` take precedence inside Node.
 * @returns the directory in use, or undefined when Node runs without the cache.
 */
export function enableOrsusCompileCache(env: Record<string, string | undefined> = process.env): string | undefined {
  // `enableCompileCache` reports failure in its result and does not throw.
  return enableCompileCache(join(resolveOrsusHome(undefined, env), 'cache', 'node-compile-cache')).directory
}
