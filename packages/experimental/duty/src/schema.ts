/**
 * Durable schemas and storage domain specification for the duty ledger.
 * @module @moonweaveai/cantilune-experimental-duty/schema
 */

import { z } from 'zod'
import { SessionId } from '@moonweaveai/cantilune-session'
import { StorageError } from '@moonweaveai/cantilune-storage'
import { defineDomain, domainTable, type Domain, type DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { DutyId, ResidentId, TopicKey } from '@moonweaveai/cantilune-experimental-resident/types'
import { TriggerEventId } from './types.ts'
import type {
  AdmissionDecision, DirectMessageDecision, DutyLedgerRecord, PauseTarget, StageRecord, StoredPauseRecord,
} from './types.ts'

const epochMs = z.number().int().nonnegative()
const residentId = z.string().min(1).transform(value => ResidentId(value))
const dutyId = z.string().min(1).transform(value => DutyId(value))
const topicKey = z.string().min(1).transform(value => TopicKey(value))
const sessionId = z.string().min(1).transform(value => SessionId(value))
const triggerEventId = z.string().min(1).transform(value => TriggerEventId(value))

const memberRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), principal: z.string().min(1) }),
  z.object({ kind: z.literal('agent'), resident: residentId }),
])

const pauseTargetSchema: z.ZodType<PauseTarget> = z.union([
  z.literal('all'),
  residentId,
  z.object({ kind: z.literal('resident'), id: residentId }),
  z.object({ kind: z.literal('circle'), id: z.string().min(1) }),
])

/**
 * Durable-row schema of one `paused_targets` record. `target` is a {@link PauseTarget} and `actor` a member reference.
 */
export const storedPauseRecordSchema: z.ZodType<StoredPauseRecord> = z.object({
  targetKey: z.string().min(1),
  target: pauseTargetSchema,
  reason: z.string().min(1),
  actor: memberRefSchema,
  pausedAt: epochMs,
})

const dropReasonSchema = z.enum([
  'invalid-event',
  'no-route',
  'duplicate',
  'cooldown',
  'daily-cap',
  'token-cap',
  'concurrency-limit',
  'paused',
  'triage-noop',
  'lifecycle',
  'admission-hook',
  'autonomy-cap',
])

/** Fields shared by both quiet-hours deferral decisions. */
const quietHoursDeferral = {
  until: z.union([z.date(), z.iso.datetime({ precision: 3 }).transform(value => new Date(value))]),
  reason: z.literal('quiet-hours'),
}

const admissionDecisionSchema: z.ZodType<AdmissionDecision> = z.discriminatedUnion('decision', [
  z.object({
    decision: z.literal('activated'),
    eventId: triggerEventId,
    residentId,
    dutyId,
    topicKey,
    sessionId,
  }),
  z.object({
    decision: z.literal('coalesced'),
    eventId: triggerEventId,
    residentId,
    dutyId,
    topicKey,
    sessionId,
  }),
  z.object({
    decision: z.literal('deferred'),
    eventId: triggerEventId,
    residentId,
    dutyId,
    ...quietHoursDeferral,
  }),
  z.object({
    decision: z.literal('dropped'),
    eventId: triggerEventId,
    residentId: residentId.optional(),
    dutyId: dutyId.optional(),
    reason: dropReasonSchema,
    message: z.string().optional(),
  }),
])

const directMessageDecisionSchema: z.ZodType<DirectMessageDecision> = z.discriminatedUnion('decision', [
  z.object({
    decision: z.literal('activated'),
    route: z.literal('direct-message'),
    eventId: triggerEventId,
    residentId,
    topicKey,
    sessionId,
  }),
  z.object({
    decision: z.literal('coalesced'),
    route: z.literal('direct-message'),
    eventId: triggerEventId,
    residentId,
    topicKey,
    sessionId,
  }),
  z.object({
    decision: z.literal('deferred'),
    route: z.literal('direct-message'),
    eventId: triggerEventId,
    residentId,
    ...quietHoursDeferral,
  }),
  z.object({
    decision: z.literal('dropped'),
    route: z.literal('direct-message'),
    eventId: triggerEventId,
    residentId,
    reason: dropReasonSchema,
    message: z.string().optional(),
  }),
])

const stageRecordSchema: z.ZodType<StageRecord> = z.object({
  status: z.enum(['pass', 'skip', 'drop', 'defer', 'coalesce']),
  detail: z.string().optional(),
})

/**
 * Durable-row schema of one `ledger` record. `stageOutcomes` is keyed by stage name and `decision`
 * is one of the four admission outcomes; timestamps are epoch milliseconds.
 */
export const dutyLedgerRecordSchema: z.ZodType<DutyLedgerRecord> = z.object({
  id: z.string().min(1),
  eventId: triggerEventId,
  residentId: residentId.optional(),
  dutyId: dutyId.optional(),
  occurredAt: epochMs,
  stageOutcomes: z.record(z.string(), stageRecordSchema),
  timings: z.object({
    receivedAt: epochMs,
    completedAt: epochMs,
    durationMs: z.number().int().nonnegative(),
  }),
  triageRef: z.string().optional(),
  // The direct-message schema comes first: the duty schema would strip `route` from a dropped record.
  decision: z.union([directMessageDecisionSchema, admissionDecisionSchema]),
  cost: z.number().nonnegative().optional(),
  usage: z.array(z.object({
    sessionId,
    turn: z.number().int().nonnegative(),
    at: epochMs,
    tokens: z.number().int().nonnegative(),
    costUsd: z.number().nonnegative().optional(),
  })).optional(),
  createdAt: epochMs,
})

/**
 * Storage key for pause target records.
 * @param target - pause target specification.
 * @returns unique storage key string.
 */
export function pauseTargetKey(target: PauseTarget): string {
  if (target === 'all') return 'all'
  if (typeof target === 'string') return `resident:${target}`
  return `${target.kind}:${target.id}`
}

/** Storage domain specification for the duty ledger. */
export const dutyDomainSpec = defineDomain({
  name: 'duty_ledger',
  version: 3,
  tables: {
    ledger: domainTable<string, DutyLedgerRecord>(dutyLedgerRecordSchema),
    paused_targets: domainTable<string, StoredPauseRecord>(storedPauseRecordSchema),
  },
})

/**
 * Version 2 added the `autonomy-cap` drop reason and version 3 added direct-message route decisions.
 * Rows of both predecessors carry over unchanged.
 */
export const dutyDomainMigrations = [
  { fromVersion: 2, prepare: () => [] },
  { fromVersion: 1, prepare: () => [] },
] as const satisfies readonly NonNullable<Parameters<DomainFacility['open']>[1]>[]

/**
 * Open the duty ledger store, upgrading either predecessor version.
 * @param facility - the storage domain facility.
 * @returns the open domain.
 * @throws StorageError `version-mismatch` when the stored version is neither the current one nor a predecessor.
 */
export async function openDutyDomain(facility: DomainFacility): Promise<Domain<typeof dutyDomainSpec>> {
  const [fromTwo, fromOne] = dutyDomainMigrations
  try {
    return await facility.open(dutyDomainSpec, fromTwo)
  } catch (error: unknown) {
    if (!(error instanceof StorageError) || error.code !== 'version-mismatch') throw error
    return facility.open(dutyDomainSpec, fromOne)
  }
}
