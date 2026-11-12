/**
 * JSON validation for watchdog control-interface requests and responses.
 * @module @moonweaveai/dsh-experimental-watchdog/wire
 */

import { z } from 'zod'
import { SessionSeq } from '@moonweaveai/dsh-session'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import {
  WATCHDOG_LEDGER_LIMIT,
  WATCHDOG_REMEDIATION_ACTIONS,
  WatchdogIncidentId,
  WatchdogTurnId,
  type BudgetRatesParams,
  type CancelTurnParams,
  type DutyLedgerParams,
  type FreezeThreadParams,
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
export const freezeThreadRequest: z.ZodType<FreezeThreadParams> = z.object({ threadId: z.string().min(1), reason })
/** Request schema of `pauseAdmissions`. */
export const pauseAdmissionsRequest: z.ZodType<PauseAdmissionsParams> = z.object({ target: pausedResident, reason })
/** Request schema of `lowerAutonomy`. */
export const lowerAutonomyRequest: z.ZodType<LowerAutonomyParams> = z.object({ residentId, toLevel: z.literal(1).optional(), reason })
/** Request schema of `notify`. */
export const notifyRequest: z.ZodType<NotifyParams> = z.object({ item: notificationItem })

const ack = z.object({ accepted: z.boolean() })
const recorded = z.object({ recorded: z.literal(true), enforced: z.literal(false) })

const turn = z.object({
  sessionId: z.string(),
  turnId,
  turn: z.number(),
  lastEventSeq,
  lastEventTime: z.number(),
  residentId: residentId.optional(),
  recentToolCalls: z.array(z.object({ name: z.string(), argumentsDigest: z.string(), timestamp: z.number() })).optional(),
  externalSendCount: z.number().optional(),
})

/** Response schemas keyed by control-interface method. */
export const responseSchemas: { readonly [M in WatchdogMethod]: z.ZodType<Awaited<ReturnType<WatchdogControlApi[M]>>> } = {
  heartbeat: z.object({ alive: z.boolean(), timestamp: z.number() }),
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
  notify: recorded.extend({ incidentId: z.string().min(1).transform(value => WatchdogIncidentId(value)) }),
}
