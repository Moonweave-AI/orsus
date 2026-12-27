/** Approval card settings shared by the inline approval bars and the Inbox approval card. */

import type { ApprovalCardTranslate } from '@moonweaveai/orsus-client-ui-approval/client'
import type { InboxRequest } from '@moonweaveai/orsus-experimental-human-inbox/types'
import type { InboxEntity } from '../kinds.ts'

/** Where the exact-change cards of gated calls get their copy and their takeover action. */
export interface ApprovalCards {
  /** Translator of the `approval` namespace. */
  readonly t: ApprovalCardTranslate
  /** Picks the reader's language from a request's `similar` phrase; English without it. */
  readonly resolveText?: ((text: { readonly en: string; readonly [locale: string]: string }) => string) | undefined
  /** The sentence of a workspace action an agent asks for, in the reader's language; stored keys never reach a bar. */
  readonly words: (request: InboxRequest) => { readonly title: string; readonly detail?: string }
  /** The values a request carries, one `name: value` line each; an approver reads them before allowing. */
  readonly values: (args: string | undefined) => string | undefined
  /** The approval with its sandbox note in the reader's language. */
  readonly worded: (item: InboxEntity) => InboxEntity
  /** Opens the live view where a human completes the step of an approval; the action shows only with it. */
  readonly onOpenTakeover?: ((item: InboxEntity) => void) | undefined
}
