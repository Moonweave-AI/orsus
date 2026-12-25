/** Message keys of the extension categories. */

import type { CustomizeKey } from '../locales.ts'
import type { ExtensionDomainCategory } from '../types.ts'

/** Name of each category. */
export const DOMAIN_KEYS: Readonly<Record<ExtensionDomainCategory, CustomizeKey>> = {
  development: 'cat.development',
  research: 'cat.research',
  docs: 'cat.docs',
  'browser-desktop': 'cat.browser-desktop',
  'data-ops': 'cat.data-ops',
  communication: 'cat.communication',
  custom: 'cat.custom',
}
