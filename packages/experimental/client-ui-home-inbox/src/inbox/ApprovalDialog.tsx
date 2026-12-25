/**
 * Exported Inbox approval action runner and dialog so Home can answer waiting items in place or inspect exact changes.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/inbox/ApprovalDialog
 */

import type { ReactNode } from 'react'
import { Button, Dialog } from '@moonweaveai/orsus-client-ui-primitives'
import type { StoreResult } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { ApprovalCards } from './approval-cards.ts'
import { ApprovalCard } from './ApprovalCard.tsx'
import { failureText } from './InboxHost.tsx'
import type { InboxActionInput } from './container.ts'
import type { InboxEntity, PersonEntity } from './kinds.ts'
import { answerFields, type AllowScope, type InboxAnswer, type InboxOutcome, type InboxTranslate } from './model.ts'

/** One in-place decision Home can apply to an open Inbox item. */
export type InboxDecisionAction =
  | { readonly kind: 'allow'; readonly id: string; readonly scope: AllowScope }
  | { readonly kind: 'deny'; readonly id: string }
  | { readonly kind: 'answer'; readonly id: string; readonly answer: InboxAnswer }
  | { readonly kind: 'dismiss'; readonly id: string }

/**
 * Execute an Inbox approval, refusal, answer, or dismissal against the workspace action runner.
 * @param act - workspace store `act` function.
 * @param decision - decision to apply.
 * @param t - localized Inbox translator for failure reasons.
 * @returns applied outcome (with optional undo callback) or localized refusal reason.
 */
export async function decideInboxAction(
  act: (name: string, input: InboxActionInput) => Promise<StoreResult>,
  decision: InboxDecisionAction,
  t: InboxTranslate,
): Promise<InboxOutcome & { readonly undo?: (() => Promise<StoreResult>) | undefined }> {
  const call = (): { readonly name: string; readonly input: InboxActionInput } => {
    switch (decision.kind) {
      case 'allow': return { name: 'allowRequest', input: { id: decision.id, scope: decision.scope } }
      case 'deny': return { name: 'denyRequest', input: { id: decision.id } }
      case 'answer':
        return { name: 'answerInbox', input: { id: decision.id, ...answerFields(decision.answer) } }
      case 'dismiss': return { name: 'dismissInbox', input: { id: decision.id } }
    }
  }
  const { name, input } = call()
  const result = await act(name, input)
  const reason = failureText(result, t, name)
  if (reason !== undefined) return { ok: false, reason }
  const undoHandle = result.ok ? result.undo : undefined
  const undo = undoHandle === undefined ? undefined : () => undoHandle.undo()
  return { ok: true, ...(undo === undefined ? {} : { undo }) }
}

/** Props of {@link InboxApprovalDialog}. */
export interface InboxApprovalDialogProps {
  /** Open Inbox approval item to inspect and decide. */
  readonly item: InboxEntity
  /** Cached agent entity that raised the item, when available. */
  readonly agent: PersonEntity | undefined
  /** Display name of the signed-in member deciding the item. */
  readonly approver: string
  /** Inbox translator. */
  readonly t: InboxTranslate
  /** Exact-change approval card translator and takeover handler. */
  readonly cards?: ApprovalCards | undefined
  /** Viewer lock message when the member cannot decide. */
  readonly lock?: { readonly title: string; readonly body: string } | undefined
  /** Localized close button aria-label. */
  readonly closeLabel: string
  /** Localized label for jumping to the full Inbox reading pane. */
  readonly openInboxLabel?: string | undefined
  /** Open the item inside the Inbox page. */
  readonly onOpenInbox?: (() => void) | undefined
  /** Allow with the chosen scope. */
  readonly onAllow: (scope: AllowScope) => void
  /** Refuse the request. */
  readonly onDeny: () => void
  /** Dismiss the dialog without deciding. */
  readonly onClose: () => void
}

/**
 * Modal dialog displaying an Inbox approval's exact tool arguments, diff or command preview, risk, and scope controls.
 * @param props - approval item, actors, translators, and decision callbacks.
 * @returns the approval dialog.
 */
export function InboxApprovalDialog({
  item, agent, approver, t, cards, lock, closeLabel, openInboxLabel, onOpenInbox, onAllow, onDeny, onClose,
}: InboxApprovalDialogProps): ReactNode {
  return (
    <Dialog
      onClose={onClose}
      title={item.title}
      closeLabel={closeLabel}
      size="lg"
      footer={onOpenInbox !== undefined && openInboxLabel !== undefined ? (
        <Button variant="ghost" size="md" onClick={() => { onClose(); onOpenInbox() }}>{openInboxLabel}</Button>
      ) : undefined}
    >
      <ApprovalCard
        item={item}
        agent={agent}
        approver={approver}
        t={t}
        cards={cards}
        lock={lock}
        globalKeys={false}
        onAllow={(scope) => { onAllow(scope); onClose() }}
        onDeny={() => { onDeny(); onClose() }}
      />
    </Dialog>
  )
}
