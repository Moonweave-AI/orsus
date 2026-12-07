/** Approval card settings shared by the inline approval bars and the Inbox approval card. */

import type { ApprovalCardTranslate } from '@moonweaveai/cantilune-client-ui-approval/client'
import type { InboxEntity } from '../kinds.ts'

/** Where the exact-change cards of gated calls get their copy and their takeover action. */
export interface ApprovalCards {
  /** Translator of the `approval` namespace. */
  readonly t: ApprovalCardTranslate
  /** Opens the live view where a human completes the step of an approval; the action shows only with it. */
  readonly onOpenTakeover?: ((item: InboxEntity) => void) | undefined
}
