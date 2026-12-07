/**
 * JSON validation for watchdog control-interface requests and responses.
 * @module @moonweaveai/cantilune-experimental-watchdog/wire
 */

import { z } from 'zod'
import { SessionSeq } from '@moonweaveai/cantilune-session'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { EnvironmentId } from '@moonweaveai/cantilune-experimental-environment'
import { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import {
  WATCHDOG_LEDGER_LIMIT,
  WATCHDOG_REMEDIATION_ACTIONS,
  WatchdogIncidentId,
  WatchdogTurnId,
  type BudgetRatesParams,
  type CancelTurnParams,
  type DutyLedgerParams,
  type EnvironmentSamplesParams,
  type SuspendEnvironmentParams,
  type FreezeThreadParams,
  type EnforceFreezeThreadParams,
  type EnforceLowerAutonomyParams,
  type LowerAutonomyParams,
  type NotifyParams,
  type PauseAdmissionsParams,
  type WatchdogControlApi,
  type WatchdogMethod,
} from './types.ts'

const residentId = z.string().min(1).transform(value => ResidentId(value))
// The Duty pause API reads the string 'all' as every resident, so it is never a valid resident target.
const pausedResident = residentId.refine(value => value !== 'all')
const lastEventSeq = z.number().int().nonnegative().refine(value => !Object.is(value, -0)).transform(SessionSeq)
const turnId = z.uuid().transform(value => WatchdogTurnId(value))
const reason = z.string().max(2000).optional()


const evidenceValue = z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.string())])

const notificationItem = z.object({
  title: z.string().min(1).max(500),
  body: z.string().max(10_000),
  kind: z.enum(['alert', 'warning', 'info']),
  rule: z.string().min(1).optional(),
  incidentId: z.string().min(1).transform(value => WatchdogIncidentId(value)).optional(),
  target: z.string().min(1).optional(),
  residentId: residentId.optional(),
  action: z.enum(WATCHDOG_REMEDIATION_ACTIONS).optional(),
  evidence: z.record(z.string(), evidenceValue).optional(),
  createdAt: z.number().int().nonnegative().optional(),
})

/** Request schema of `queryBudgetRates`. */
export const budgetRatesRequest: z.ZodType<BudgetRatesParams> = z.object({ windowMinutes: z.number().positive().max(1440) })
/** Request schema of `queryDutyLedger`. */
export const dutyLedgerRequest: z.ZodType<DutyLedgerParams> = z.strictObject({
  residentId,
  windowMinutes: z.number().int().min(1).max(1440),
  limit: z.number().int().min(1).max(WATCHDOG_LEDGER_LIMIT),
})
/** Request schema of `cancelTurn`. */
export const cancelTurnRequest: z.ZodType<CancelTurnParams> = z.object({ sessionId: z.string().min(1), turnId, lastEventSeq, reason })
/** Request schema of `freezeThread`. */
export const freezeThreadRequest: z.ZodType<FreezeThreadParams> = z.object({
  threadId: z.string().min(1), residentId: residentId.optional(), reason,
})
/** Request schema of `pauseAdmissions`. */
export const pauseAdmissionsRequest: z.ZodType<PauseAdmissionsParams> = z.object({ target: pausedResident, reason })
/** Request schema of `lowerAutonomy`. */
export const lowerAutonomyRequest: z.ZodType<LowerAutonomyParams> = z.object({
  residentId, toLevel: z.literal(1).optional(), reason,
})
/** Request schema of `enforceFreezeThread`. */
export const enforceFreezeThreadRequest: z.ZodType<EnforceFreezeThreadParams> = z.object({
  threadId: z.string().min(1), residentId, reason,
})
/** Request schema of `enforceLowerAutonomy`. */
export const enforceLowerAutonomyRequest: z.ZodType<EnforceLowerAutonomyParams> = z.object({
  residentId, sessionId: z.string().min(1), toLevel: z.literal(1).optional(), reason,
})
/** Request schema of `notify` and `deliverNotification`. */
export const notifyRequest: z.ZodType<NotifyParams> = z.object({ item: notificationItem })

/** Request schema of `queryEnvironments`. */
export const queryEnvironmentsRequest: z.ZodType<EnvironmentSamplesParams> = z.strictObject({
  windowMinutes: z.number().int().min(1).max(1440),
})
/** Request schema of `suspendEnvironment`. */
export const suspendEnvironmentRequest: z.ZodType<SuspendEnvironmentParams> = z.strictObject({
  environmentId: z.string().min(1).max(256).transform(value => brandString<EnvironmentId>(value)),
  rule: z.string().min(1).max(100),
  reason: z.string().min(1).max(2000),
})

const ack = z.object({ accepted: z.boolean() })
const recorded = z.object({ recorded: z.literal(true), enforced: z.literal(false) })
const enforcement = z.object({ recorded: z.boolean(), enforced: z.boolean() })

const turn = z.object({
  sessionId: z.string(),
  turnId,
  turn: z.number(),
  lastEventSeq,
  lastEventTime: z.number(),
  residentId: residentId.optional(),
  residentSessionId: z.string().optional(),
  recentToolCalls: z.array(z.object({ name: z.string(), argumentsDigest: z.string(), timestamp: z.number() })).optional(),
  externalSendCount: z.number().optional(),
})

/** Response schemas keyed by control-interface method. */
export const responseSchemas: { readonly [M in WatchdogMethod]: z.ZodType<Awaited<ReturnType<NonNullable<WatchdogControlApi[M]>>>> } = {
  heartbeat: z.object({ alive: z.boolean(), timestamp: z.number() }),
  queryCapabilities: z.array(z.enum(['enforceFreezeThread', 'enforceLowerAutonomy', 'deliverNotification', 'queryEnvironments', 'suspendEnvironment'])),
  queryActiveTurns: z.array(turn),
  queryDutyLedger: z.object({
    records: z.array(z.object({
      occurredAt: z.number().int().nonnegative(),
      outcome: z.enum(['activated', 'coalesced', 'deferred', 'dropped']),
      costUsd: z.number().nonnegative().nullable(),
    })).max(WATCHDOG_LEDGER_LIMIT),
    truncated: z.boolean(),
  }).nullable(),
  queryBudgetRates: z.array(z.object({
    residentId,
    spendInWindow: z.number().nonnegative().nullable(),
    unmeasuredRecords: z.number().int().nonnegative(),
    truncated: z.boolean(),
    dailyBudget: z.number(),
  })),
  cancelTurn: ack,
  freezeThread: recorded,
  pauseAdmissions: ack,
  lowerAutonomy: recorded,
  enforceFreezeThread: enforcement,
  enforceLowerAutonomy: enforcement,
  queryEnvironments: z.array(z.object({
    environmentId: z.string().min(1).transform(value => brandString<EnvironmentId>(value)),
    ownerKind: z.enum(['resident', 'session', 'project', 'human']),
    cpuSeconds: z.number().nonnegative(),
    diskMiB: z.number().nonnegative().nullable(),
    restarts: z.number().int().nonnegative(),
    egressRequests: z.number().int().nonnegative(),
    egressDenied: z.number().int().nonnegative(),
  })),
  suspendEnvironment: enforcement,
  deliverNotification: enforcement.extend({ incidentId: z.string().min(1).transform(value => WatchdogIncidentId(value)) }),
  notify: recorded.extend({ incidentId: z.string().min(1).transform(value => WatchdogIncidentId(value)) }),
}
