/**
 * Adapter from the human inbox service to the inbox operations autonomy consumes.
 * @module @moonweaveai/dsh-experimental-autonomy/inbox
 */

import { createHash } from 'node:crypto'
import type { HumanInboxService, InboxItemId } from '@moonweaveai/dsh-experimental-human-inbox'
import type { PrincipalId, ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { SessionId } from '@moonweaveai/dsh-session/types'
import { AutonomyNoRecipient } from './errors.ts'
import { AutonomyDraftId, MEMORY_CONFIRMATION_SECTION, type AutonomyActionRecord, type AutonomyInboxPort } from './types.ts'

/**
 * Human recipients of a resident's escalations.
 * @param resident - resident that attempted the action.
 * @returns the principals of the humans named in its current charter escalation; empty when none.
 */
export type RecipientLookup = (resident: ResidentId) => readonly PrincipalId[]

function describe(record: AutonomyActionRecord, maxArgumentChars: number): { readonly title: string; readonly body: string } {
  const json = JSON.stringify(record.arguments)
  const shown = json.length > maxArgumentChars ? `${json.slice(0, maxArgumentChars)}... (truncated, ${json.length} characters)` : json
  const where = `${record.toolName} (${record.actionClass}) at autonomy level ${record.level}`
  const lines = [
    where,
    ...record.untrusted ? ['The turn carried untrusted input.'] : [],
    `Arguments: ${shown}`,
  ]
  return { title: record.toolName, body: lines.join('\n') }
}

/**
 * Post autonomy drafts and reports through the real human inbox.
 * @param inbox - the inbox service.
 * @param recipients - human recipients of the resident.
 * @param fallback - recipients used when the charter names no human.
 * @param maxArgumentChars - longest argument JSON text stored in a body.
 * @returns the operations autonomy registers.
 */
export function createHumanInboxPort(
  inbox: Pick<HumanInboxService, 'post' | 'get' | 'describeToolApproval'>,
  recipients: RecipientLookup,
  fallback: readonly PrincipalId[],
  maxArgumentChars: number,
): AutonomyInboxPort {
  const openDrafts = new Map<string, InboxItemId>()
  const recipientsOf = (resident: ResidentId): readonly PrincipalId[] => {
    const named = recipients(resident)
    const chosen = named.length > 0 ? named : fallback
    if (chosen.length === 0) throw new AutonomyNoRecipient(resident)
    return chosen
  }
  const to = (record: AutonomyActionRecord): readonly PrincipalId[] => recipientsOf(record.residentId)
  return {
    describeApproval: detail => inbox.describeToolApproval(detail),
    async postMemoryConfirmation(request) {
      const item = await inbox.post({
        kind: 'proposal',
        to: recipientsOf(request.residentId),
        from: { kind: 'agent', resident: request.residentId },
        title: 'Confirm a remembered fact as verified',
        body: `Resident ${request.residentId} asks you to confirm: ${request.statement}`,
        basis: { trigger: `memory-confirmation:${request.session}`, facts: [request.fact] },
        section: MEMORY_CONFIRMATION_SECTION,
      })
      return item.id
    },
    async postDraft(record) {
      const key = createHash('sha256').update(JSON.stringify([record.residentId, record.toolName, record.arguments])).digest('hex')
      for (const [other, id] of openDrafts) if (inbox.get(id)?.state !== 'open') openDrafts.delete(other)
      const existing = openDrafts.get(key)
      if (existing !== undefined) return AutonomyDraftId(existing)
      const { title, body } = describe(record, maxArgumentChars)
      const rawArguments = JSON.stringify(record.arguments)
      const argumentsPreview = rawArguments.length > maxArgumentChars ? rawArguments.slice(0, maxArgumentChars) : rawArguments
      const item = await inbox.post({
        kind: 'draft',
        to: to(record),
        from: { kind: 'agent', resident: record.residentId },
        title: `Draft: ${title}`,
        body,
        basis: { trigger: `session ${record.session}` },
        section: 'drafts',
        toolCall: {
          sessionId: SessionId(record.session),
          toolName: record.toolName,
          arguments: argumentsPreview,
        },
      })
      openDrafts.set(key, item.id)
      return AutonomyDraftId(item.id)
    },
    async postReport(record) {
      const { title, body } = describe(record, maxArgumentChars)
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
