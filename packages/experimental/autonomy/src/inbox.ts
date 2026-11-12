/**
 * Adapter from the human inbox service to the inbox operations autonomy consumes.
 * @module @moonweaveai/dsh-experimental-autonomy/inbox
 */

import type { HumanInboxService } from '@moonweaveai/dsh-experimental-human-inbox'
import type { PrincipalId, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { AutonomyNoRecipient } from './errors.ts'
import { AutonomyDraftId, type AutonomyActionRecord, type AutonomyInboxPort } from './types.ts'

/**
 * Human recipients of a resident's escalations.
 * @param resident - resident that attempted the action.
 * @returns the principals of the humans named in its current charter escalation; empty when none.
 */
export type RecipientLookup = (resident: ResidentId) => readonly PrincipalId[]

function describe(record: AutonomyActionRecord): { readonly title: string; readonly body: string } {
  const where = `${record.toolName} (${record.actionClass}) at autonomy level ${record.level}`
  const lines = [
    where,
    ...record.untrusted ? ['The turn carried untrusted input.'] : [],
    `Arguments: ${JSON.stringify(record.arguments)}`,
  ]
  return { title: record.toolName, body: lines.join('\n') }
}

/**
 * Post autonomy drafts and reports through the real human inbox.
 * @param inbox - the inbox service.
 * @param recipients - human recipients of the resident.
 * @param fallback - recipients used when the charter names no human.
 * @returns the operations autonomy registers.
 */
export function createHumanInboxPort(
  inbox: Pick<HumanInboxService, 'post'>,
  recipients: RecipientLookup,
  fallback: readonly PrincipalId[],
): AutonomyInboxPort {
  const to = (record: AutonomyActionRecord): readonly PrincipalId[] => {
    const named = recipients(record.residentId)
    const chosen = named.length > 0 ? named : fallback
    if (chosen.length === 0) throw new AutonomyNoRecipient(record.residentId)
    return chosen
  }
  return {
    async postDraft(record) {
      const { title, body } = describe(record)
      const item = await inbox.post({
        kind: 'draft',
        to: to(record),
        from: { kind: 'agent', resident: record.residentId },
        title: `Draft: ${title}`,
        body,
        basis: { trigger: `session ${record.session}` },
        section: 'drafts',
      })
      return AutonomyDraftId(item.id)
    },
    async postReport(record) {
      const { title, body } = describe(record)
      await inbox.post({
        kind: 'brief',
        to: to(record),
        from: { kind: 'agent', resident: record.residentId },
        title: `Ran: ${title}`,
        body,
        basis: { trigger: `session ${record.session}` },
        section: 'reports',
      })
    },
  }
}
