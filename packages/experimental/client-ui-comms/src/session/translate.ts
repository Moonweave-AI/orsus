/** Locale namespace registration of the Session chrome panel. */

import type { TranslateNS } from '@moonweaveai/cantilune-client-ui-slots'
import type { NS, CommsSessionKey } from './locales.ts'

declare module '@moonweaveai/cantilune-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Session chrome panel copy. */
    'comms-session': CommsSessionKey
  }
}

/** Translate in the Session chrome namespace. */
export type SessionTranslate = TranslateNS<typeof NS>
