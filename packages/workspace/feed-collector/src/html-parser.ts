/** HTML parser access for synchronous feed routes. */
import { createRequire } from 'node:module'

const load = createRequire(import.meta.url)

/**
 * Load the HTML parser on its first use; it is large and most Hosts start without reading an HTML page.
 * @returns the parser module, which Node caches.
 */
export function htmlParser(): typeof import('jsdom') {
  return load('jsdom') as typeof import('jsdom')
}
