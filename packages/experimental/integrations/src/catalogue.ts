/**
 * The reviewed product list shipped as `catalogue.json`. An entry is information about a product; its `app` field is
 * shown only while the app that connects it is registered.
 * @module @moonweaveai/orsus-experimental-integrations/catalogue
 */

import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { APP_FAMILIES, type CatalogueEntry } from './types.ts'

const localText = z.object({ en: z.string().min(1), zh: z.string().min(1) })

const entry = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  family: z.enum(APP_FAMILIES),
  admission: z.enum(['open', 'account']),
  priority: z.enum(['P0', 'P1', 'P2']),
  summary: localText,
  license: z.string().min(1),
  cost: z.enum(['free', 'own-account', 'metered']),
  upstream: z.string().min(1),
  app: z.string().min(1).optional(),
  mark: z.string().min(1).optional(),
})

/**
 * Read the shipped list.
 * @returns every entry in file order.
 * @throws Error when the file is missing or an entry is malformed, so a damaged package fails at load.
 */
export function readCatalogue(): readonly CatalogueEntry[] {
  // The same relative address holds from `src/` and from the built `lib/`.
  const file = new URL('../catalogue.json', import.meta.url)
  return z.array(entry).parse(JSON.parse(readFileSync(file, 'utf8'))) as CatalogueEntry[]
}

/**
 * Show which entries can be connected now.
 * @param entries - shipped list.
 * @param registered - whether an app id is registered.
 * @returns the entries, without `app` where that app is absent.
 */
export function visibleCatalogue(entries: readonly CatalogueEntry[], registered: (app: string) => boolean): readonly CatalogueEntry[] {
  return entries.map((item) => {
    if (item.app === undefined || registered(item.app)) return item
    const { app: _absent, ...rest } = item
    return rest
  })
}
