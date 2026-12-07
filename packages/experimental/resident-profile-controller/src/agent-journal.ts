/**
 * Durable progress of direct agent creation, archive, and restore. A row exists before the first change it covers,
 * so an interrupted operation can be resumed and its approval can be checked against the exact work it approved.
 * Admission does not depend on these rows: the resident's own durable fence refuses it.
 * @module @moonweaveai/cantilune-experimental-resident-profile-controller/src/agent-journal
 */

import { z } from 'zod'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { OffboardingFenceOwner } from '@moonweaveai/cantilune-experimental-resident'
import type { ApprovalRecord, ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'

const text = z.string().min(1)
const residentId = text.transform(value => brandString<ResidentId>(value))
const fenceOwner = text.transform(value => brandString<OffboardingFenceOwner>(value))

/** One direct creation, keyed by the caller's request id. */
export interface AgentCreationRecord {
  /** Digest of the creator, Space, and requested configuration; a retry must match it. */
  readonly fingerprint: string
  /** Identity minted before anything else, so a retry finds the resident an earlier attempt stored. */
  readonly residentId: ResidentId
  /** Persona page, absent until it was created. */
  readonly personaPage?: { readonly spaceId: string; readonly pageId: string } | undefined
  /** Agent that created this one; absent for a creation by a human. Counts toward that agent's creation limit. */
  readonly creator?: ResidentId | undefined
  /** `pending` keeps the resident fenced; `abandoned` creations were archived instead of completed. */
  readonly state: 'pending' | 'complete' | 'abandoned'
}

/** An archive that started, or a restore that has not finished. A restored agent has no row. */
export interface AgentLifecycleRecord {
  readonly phase: 'archiving' | 'archived' | 'restoring'
  /** Owner of the durable admission fence this operation holds. */
  readonly fence: OffboardingFenceOwner
  /** Human decision that authorizes the archive. */
  readonly archive?: ApprovalRecord | undefined
  /** Human decision that authorizes the restore. */
  readonly restore?: ApprovalRecord | undefined
}

const approval: z.ZodType<ApprovalRecord> = z.object({
  kind: z.literal('human'), principal: text, at: z.number().int().nonnegative(), requestId: text,
})

const creation: z.ZodType<AgentCreationRecord> = z.object({
  fingerprint: text,
  residentId,
  personaPage: z.object({ spaceId: text, pageId: text }).optional(),
  creator: residentId.optional(),
  state: z.enum(['pending', 'complete', 'abandoned']),
})

const lifecycle: z.ZodType<AgentLifecycleRecord> = z.object({
  phase: z.enum(['archiving', 'archived', 'restoring']),
  fence: fenceOwner,
  archive: approval.optional(),
  restore: approval.optional(),
})

/** Storage domain of the agent lifecycle journal. Version 1. */
export const agentJournalDomainSpec = defineDomain({
  name: 'resident_agent_journal',
  version: 1,
  tables: {
    creations: domainTable<string, AgentCreationRecord>(creation),
    lifecycles: domainTable<string, AgentLifecycleRecord>(lifecycle),
  },
})
