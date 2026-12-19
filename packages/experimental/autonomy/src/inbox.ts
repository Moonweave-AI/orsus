/**
 * Adapter from the human inbox service to the inbox operations autonomy consumes.
 * @module @moonweaveai/orsus-experimental-autonomy/inbox
 */

import { createHash } from 'node:crypto'
import type { HumanInboxService, InboxItemId } from '@moonweaveai/orsus-experimental-human-inbox'
import type { PrincipalId, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { SessionId } from '@moonweaveai/orsus-session/types'
import { AutonomyNoRecipient } from './errors.ts'
import {
  AutonomyDraftId, MEMORY_CONFIRMATION_SECTION, type AutonomyActionRecord, type AutonomyContinuationPort, type AutonomyInboxPort,
} from './types.ts'

/**
 * Human recipients of a resident's escalations.
 * @param resident - resident that attempted the action.
 * @returns the principals of the humans named in its current charter escalation; empty when none.
 */
export type RecipientLookup = (resident: ResidentId) => readonly PrincipalId[]

/**
 * Owning Space identifier of a resident, when known.
 * @param resident - resident that authored the inbox item.
 * @returns the resident's persona Space id, or undefined when unavailable.
 */
export type SpaceLookup = (resident: ResidentId) => string | undefined

/** Line that tells a human the turn behind an action carried untrusted input. */
const UNTRUSTED_NOTICE = 'The turn carried untrusted input.'

function describe(record: AutonomyActionRecord, maxArgumentChars: number): { readonly title: string; readonly body: string } {
  const json = JSON.stringify(record.arguments)
  const shown = json.length > maxArgumentChars ? `${json.slice(0, maxArgumentChars)}... (truncated, ${json.length} characters)` : json
  const where = `${record.toolName} (${record.actionClass}) at autonomy level ${record.level}`
  const lines = [
    where,
    ...record.untrusted ? [UNTRUSTED_NOTICE] : [],
    `Arguments: ${shown}`,
  ]
  return { title: record.toolName, body: lines.join('\n') }
}

/** Settings of the continuation items the inbox port posts. */
export interface ContinuationItemOptions {
  /** Epoch milliseconds now. */
  readonly now: () => number
  /** Milliseconds an unanswered continuation item stays open before it expires. */
  readonly ttlMs: number
}

/**
 * Hold suspended activations as inbox items and admit their approved calls once.
 * @param inbox - the inbox service; a provider without durable continuations yields no port.
 * @param recipientsOf - human recipients of a resident, failing when it has none.
 * @param options - clock and item lifetime.
 * @returns the continuation port, or undefined when the inbox cannot hold continuations.
 */
function createContinuationPort(
  inbox: Pick<HumanInboxService, 'suspendToolCall' | 'consumeContinuation'>,
  recipientsOf: (resident: ResidentId) => readonly PrincipalId[],
  spaceIdOf: (resident: ResidentId) => string | undefined,
  options: ContinuationItemOptions,
): AutonomyContinuationPort | undefined {
  const { suspendToolCall, consumeContinuation } = inbox
  if (suspendToolCall === undefined || consumeContinuation === undefined) return undefined
  return {
    async suspend(suspension) {
      const spaceId = spaceIdOf(suspension.residentId)
      const item = await suspendToolCall.call(inbox, {
        item: {
          kind: 'approval',
          to: recipientsOf(suspension.residentId),
          from: { kind: 'agent', resident: suspension.residentId },
          title: `Approve ${suspension.toolName}`,
          body: suspension.untrusted ? `${UNTRUSTED_NOTICE}\n${suspension.reason}` : suspension.reason,
          basis: { trigger: `activation ${suspension.activation.id}` },
          section: 'approvals',
          ...spaceId === undefined ? {} : { spaceId },
          expiresAt: options.now() + options.ttlMs,
        },
        activationId: suspension.activation.id,
        ...suspension.toolDigest === undefined ? {} : { toolDigest: suspension.toolDigest },
        call: {
          sessionId: SessionId(suspension.session), callId: suspension.callId, toolName: suspension.toolName,
          // The approval admits exactly this call, so it never becomes a standing allowance.
          arguments: suspension.arguments, freshApproval: true,
        },
      })
      return item.id
    },
    async consume(query) {
      const item = await consumeContinuation.call(inbox, {
        sessionId: SessionId(query.session), toolName: query.toolName, argumentsHash: query.argumentsHash,
        ...query.toolDigest === undefined ? {} : { toolDigest: query.toolDigest },
      })
      const decision = item?.decision
      if (item === undefined || decision === undefined || decision.by.kind !== 'human') return undefined
      return { scope: 'once', by: decision.by.principal, itemId: item.id, at: decision.at, reviewedReason: item.body }
    },
  }
}

/**
 * Post autonomy drafts and reports through the real human inbox.
 * @param inbox - the inbox service.
 * @param recipients - human recipients of the resident.
 * @param fallback - recipients used when the charter names no human.
 * @param maxArgumentChars - longest argument JSON text stored in a body.
 * @param continuation - clock and lifetime of continuation items.
 * @param spaceOf - optional lookup returning the resident's owning Space id.
 * @returns the operations autonomy registers.
 */
export function createHumanInboxPort(
  inbox: Pick<HumanInboxService, 'post' | 'get' | 'describeToolApproval' | 'suspendToolCall' | 'consumeContinuation'>,
  recipients: RecipientLookup,
  fallback: readonly PrincipalId[],
  maxArgumentChars: number,
  continuation: ContinuationItemOptions,
  spaceOf?: SpaceLookup,
): AutonomyInboxPort {
  const openDrafts = new Map<string, InboxItemId>()
  const recipientsOf = (resident: ResidentId): readonly PrincipalId[] => {
    const named = recipients(resident)
    const chosen = named.length > 0 ? named : fallback
    if (chosen.length === 0) throw new AutonomyNoRecipient(resident)
    return chosen
  }
  const spaceIdOf = (resident: ResidentId): string | undefined => {
    const raw = spaceOf?.(resident)?.trim()
    return raw !== undefined && raw !== '' && raw !== '$local' ? raw : undefined
  }
  const to = (record: AutonomyActionRecord): readonly PrincipalId[] => recipientsOf(record.residentId)
  return {
    continuations: createContinuationPort(inbox, recipientsOf, spaceIdOf, continuation),
    describeApproval: detail => inbox.describeToolApproval(detail),
    async postMemoryConfirmation(request) {
      const spaceId = spaceIdOf(request.residentId)
      const item = await inbox.post({
        kind: 'proposal',
        to: recipientsOf(request.residentId),
        from: { kind: 'agent', resident: request.residentId },
        title: 'Confirm a remembered fact as verified',
        body: `Resident ${request.residentId} asks you to confirm: ${request.statement}`,
        basis: { trigger: `memory-confirmation:${request.session}`, facts: [request.fact] },
        section: MEMORY_CONFIRMATION_SECTION,
        ...spaceId === undefined ? {} : { spaceId },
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
      const spaceId = spaceIdOf(record.residentId)
      const item = await inbox.post({
        kind: 'draft',
        to: to(record),
        from: { kind: 'agent', resident: record.residentId },
        title: `Draft: ${title}`,
        body,
        basis: { trigger: `session ${record.session}` },
        section: 'drafts',
        ...spaceId === undefined ? {} : { spaceId },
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
      const spaceId = spaceIdOf(record.residentId)
      await inbox.post({
        kind: 'brief',
        to: to(record),
        from: { kind: 'agent', resident: record.residentId },
        title: `Ran: ${title}`,
        body,
        basis: { trigger: `session ${record.session}` },
        section: 'reports',
        ...spaceId === undefined ? {} : { spaceId },
      })
    },
  }
}
