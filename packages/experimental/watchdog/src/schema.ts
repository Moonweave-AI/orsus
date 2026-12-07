/**
 * Storage domain and record schemas for watchdog incidents and the remediation state they leave.
 * @module @moonweaveai/cantilune-experimental-watchdog/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/cantilune-storage-domain'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { WATCHDOG_REMEDIATION_ACTIONS, WatchdogIncidentId, type WatchdogIncident } from './types.ts'

const epochMs = z.number().int().nonnegative()
const watchdogIncidentId = z.string().min(1).transform(value => WatchdogIncidentId(value))
const residentId = z.string().min(1).transform(value => ResidentId(value))

/** Validation schema for stored watchdog incident records. */
export const watchdogIncidentSchema: z.ZodType<WatchdogIncident> = z.object({
  id: watchdogIncidentId,
  rule: z.string().min(1),
  evidence: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.string())])),
  action: z.enum(WATCHDOG_REMEDIATION_ACTIONS),
  target: z.string().optional(),
  createdAt: epochMs,
  residentId: residentId.optional(),
  delivery: z.object({
    state: z.enum(['pending', 'delivered']),
    attempts: z.number().int().nonnegative(),
    lastAttemptAt: epochMs.optional(),
    lastError: z.string().optional(),
    deliveredAt: epochMs.optional(),
    inboxItem: z.string().min(1).optional(),
  }).optional(),
})

/** A thread the watchdog froze. */
export interface FrozenThreadRecord {
  /** Frozen thread or topic key. */
  readonly threadId: string
  /** Why it was frozen. */
  readonly reason: string
  /** Epoch milliseconds of the freeze. */
  readonly frozenAt: number
}

/** A resident whose autonomy the watchdog clamped. */
export interface AutonomyCapRecord {
  /** Clamped resident. */
  readonly residentId: ResidentId
  /** Level the resident is clamped to. */
  readonly level: 1
  /** Why it was clamped. */
  readonly reason: string
  /** Epoch milliseconds of the clamp. */
  readonly loweredAt: number
}

/** Validation schema for frozen-thread records. */
export const frozenThreadSchema: z.ZodType<FrozenThreadRecord> = z.object({
  threadId: z.string().min(1),
  reason: z.string(),
  frozenAt: epochMs,
})

/** Validation schema for autonomy-cap records. */
export const autonomyCapSchema: z.ZodType<AutonomyCapRecord> = z.object({
  residentId,
  level: z.literal(1),
  reason: z.string(),
  loweredAt: epochMs,
})

/** Storage domain specification for watchdog incidents. */
export const watchdogDomainSpec = defineDomain({
  name: 'watchdog_incident',
  version: 1,
  tables: {
    watchdog_incidents: domainTable<WatchdogIncidentId, WatchdogIncident>(watchdogIncidentSchema),
    frozen_threads: domainTable<string, FrozenThreadRecord>(frozenThreadSchema),
    autonomy_caps: domainTable<ResidentId, AutonomyCapRecord>(autonomyCapSchema),
  },
})
