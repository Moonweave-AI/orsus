/** Approval card settings shared by Inbox approval views. */

import type { ApprovalCardTranslate } from '@moonweaveai/orsus-client-ui-approval/client'
import type { InboxEntity } from './kinds.ts'

/** Where the exact-change cards of gated calls get their copy and their takeover action. */
export interface ApprovalCards {
  /** Translator of the `approval` namespace. */
  readonly t: ApprovalCardTranslate
  /** Picks the reader's language from a request's `similar` phrase; English without it. */
  readonly resolveText?: ((text: { readonly en: string; readonly [locale: string]: string }) => string) | undefined
  /** Opens the live view where a human completes the step of an approval; the action shows only with it. */
  readonly onOpenTakeover?: ((item: InboxEntity) => void) | undefined
}
