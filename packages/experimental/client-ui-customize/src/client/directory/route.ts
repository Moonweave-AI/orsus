/**
 * Addresses of the Plugins page. `#/plugins` and `#/plugins/<app>` show apps, `#/plugins/mcp[/<id>]` MCP servers,
 * `#/plugins/plugins[/<id>]` plugins, and `#/plugins/skills[/<id>]` skills. `#/plugins?purpose=<group>` shows the apps
 * of one group. Every `#/customize…` address leads to the matching one.
 */

import { PURPOSE_GROUPS, type PurposeGroup } from './model.ts'

/** Tabs of the Plugins page. */
export type PluginsTab = 'apps' | 'mcp' | 'plugins' | 'skills'

/** One place on the Plugins page: a tab, and the entry whose page is open. */
export interface PluginsRoute {
  readonly tab: PluginsTab
  /** App, connector, plugin, or skill shown as a page; absent on the list. */
  readonly id?: string | undefined
  /** Group of apps to show first; an unknown group shows all. */
  readonly purpose?: PurposeGroup | undefined
}

const LEGACY: Readonly<Record<string, PluginsRoute>> = {
  plugins: { tab: 'plugins' },
  connectors: { tab: 'apps' },
  mcp: { tab: 'mcp' },
  skills: { tab: 'skills' },
  feeds: { tab: 'plugins', id: 'feeds' },
  marketplace: { tab: 'plugins' },
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch (_malformed) {
    // A hand-typed address with a broken escape names the text as typed.
    return part
  }
}

/**
 * Read a Plugins address.
 * @param hash - `window.location.hash`.
 * @returns the place, or `undefined` for an address of another page.
 */
export function parsePluginsHash(hash: string): PluginsRoute | undefined {
  const [head, ...rest] = (hash.split('?')[0] ?? '').replace(/^#\/?/, '').split('/').filter(part => part !== '')
  if (head === 'customize') {
    if (rest.length === 0) return { tab: 'apps' }
    return LEGACY[rest[0] as string]
  }
  if (head !== 'plugins') return undefined
  const [first, ...more] = rest
  if (first === undefined) {
    const asked = new URLSearchParams(hash.split('?')[1] ?? '').get('purpose')
    const purpose = PURPOSE_GROUPS.find(group => group === asked)
    return purpose === undefined ? { tab: 'apps' } : { tab: 'apps', purpose }
  }
  if (first === 'mcp' || first === 'plugins' || first === 'skills') {
    return more.length === 0 ? { tab: first } : { tab: first, id: decode(more.join('/')) }
  }
  return { tab: 'apps', id: decode(rest.join('/')) }
}

/**
 * Write the address of a place.
 * @param route - tab and open entry.
 * @returns the hash.
 */
export function formatPluginsHash(route: PluginsRoute): string {
  const base = route.tab === 'apps' ? '#/plugins' : `#/plugins/${route.tab}`
  return route.id === undefined ? base : `${base}/${encodeURIComponent(route.id).replace(/%3A/gi, ':').replace(/%40/g, '@')}`
}
