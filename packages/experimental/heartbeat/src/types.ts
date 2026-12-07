/**
 * Heartbeat vocabulary: agenda classes, tick records, resolved specs, and the service interface.
 * @module @moonweaveai/cantilune-experimental-heartbeat/types
 */

import type { HeartbeatWindow, ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { AgendaProvider } from '@moonweaveai/cantilune-experimental-duty'
import type { SessionId } from '@moonweaveai/cantilune-session'
import type { AgendaClass, DefaultAgendaClass, HeartbeatTickId } from './ids.ts'

export type { AgendaClass, DefaultAgendaClass, HeartbeatTickId }

export type { HeartbeatWindow }

/** Number of agenda items of each class in one tick (always includes the five defaults plus any active custom classes). */
export type AgendaCounts = Readonly<Record<DefaultAgendaClass, number> & Record<string, number>>

/**
 * How a finished tick ended.
 * - `nothing-to-report`: no message was produced. The agenda was empty, or the model answered with the acknowledgement.
 * - `reported`: the model answered with anything else and the answer stays in the heartbeat thread.
 * - `deferred`: the tick did not run; `reason` names the rule.
 * - `dropped`: duty admission or the turn refused the tick; `reason` names why.
 * - `misconfigured`: the charter cannot run a tick, for example it has no duty with a `heartbeat` trigger.
 */
export type TickOutcome = 'nothing-to-report' | 'reported' | 'deferred' | 'dropped' | 'misconfigured'

/** A tick outcome, or `dispatched` while the tick's turn has not ended. */
export type TickState = TickOutcome | 'dispatched'

/** The `heartbeat/tick` Session event payload and the common part of a stored tick. */
export interface HeartbeatTickData {
  /** Tick this record describes. */
  readonly tick: HeartbeatTickId
  /** Beat instant (epoch milliseconds). */
  readonly at: number
  /** How the tick ended. */
  readonly outcome: TickOutcome
  /** Machine-readable cause, such as `empty-agenda`, `quiet-hours`, or `busy:open-work-thread`. */
  readonly reason: string
  /** Agenda items per class that the tick carried; all zero when no agenda was built. */
  readonly agenda: AgendaCounts
}

/** One row of the `heartbeat_state` domain's `ticks` table. */
export interface HeartbeatTickRecord {
  readonly id: HeartbeatTickId
  readonly residentId: ResidentId
  /** Beat instant (epoch milliseconds). */
  readonly at: number
  readonly state: TickState
  readonly reason: string
  readonly agenda: AgendaCounts
  /** Resident thread that runs or ran the tick; absent for a tick that never reached a thread. */
  readonly sessionId?: SessionId | undefined
  /** When the tick reached its outcome (epoch milliseconds); absent while `dispatched`. */
  readonly resolvedAt?: number | undefined
}

/** One row of the `residents` table: what the heartbeat remembers between ticks. */
export interface HeartbeatResidentState {
  /** Local calendar day (`YYYY-MM-DD` in the resident's heartbeat time zone) of the last dispatched reflect item. */
  readonly lastReflectDay?: string | undefined
}

/** A heartbeat charter section with every default applied by {@link resolveHeartbeatSpec}. */
export interface HeartbeatSpec {
  readonly intervalMinutes: number
  readonly jitterMinutes: number
  readonly timeZone: string
  /** Absent means all day. */
  readonly activeHours?: HeartbeatWindow | undefined
  readonly quietHours: readonly HeartbeatWindow[]
  readonly checklist: readonly string[]
  readonly idleBudgetShare: number
}

/** Why a resident counts as busy; the check that finds a reason is a {@link BusyProbe}. */
export interface BusyProbe {
  /** Stable name; a deferred tick records `busy:<name>`. */
  readonly name: string
  /**
   * Decide whether the resident is occupied right now.
   * @param resident - resident whose tick is about to run.
   * @returns true when the tick must wait.
   */
  isBusy(resident: ResidentId): boolean | Promise<boolean>
}

/** What idle ticks may still spend today, and what they spent. */
export interface IdleBudgetStatus {
  /** Daily idle allowance in US dollars; absent when no cost limit or cap bounds it. */
  readonly allowanceUsd?: number | undefined
  /** Daily idle allowance in tokens; absent when the charter sets no token limit. */
  readonly allowanceTokens?: number | undefined
  /** Provider-reported fees of today's heartbeat turns. */
  readonly spentUsd: number
  /** Tokens of today's heartbeat turns. */
  readonly spentTokens: number
  /** False when neither an allowance in dollars nor in tokens exists: idle ticks that need a model never run. */
  readonly bounded: boolean
  /** True when a spent amount has reached its allowance or no allowance bounds the spend. */
  readonly exhausted: boolean
  /** Local calendar day the figures cover. */
  readonly day: string
}

/** Bounds for reading stored ticks. */
export interface HeartbeatTickRange {
  /** Only ticks at or after this instant. */
  readonly since?: Date | undefined
  /** Maximum number of ticks; defaults to 100. */
  readonly limit?: number | undefined
}

/** Public service interface provided at `ctx.heartbeat`. */
export interface HeartbeatService {
  /**
   * Register a custom lowercase kebab-case agenda class (for example `'audit'` or `'curate'`) after the built-in
   * priority classes.
   * @param agendaClass - validated non-empty lowercase kebab-case class name not already registered.
   * @returns an idempotent disposer that unregisters the class and its attached providers.
   * @throws HeartbeatError `HEARTBEAT_INVALID_SPEC` when the class name is malformed or already registered.
   */
  registerAgendaClass(agendaClass: AgendaClass): () => void

  /**
   * List all active agenda classes in priority order (the five built-ins followed by any registered custom classes).
   * @returns ordered agenda class identifiers.
   */
  agendaClasses(): readonly AgendaClass[]

  /**
   * Add a source of agenda items to one class. The service asks every provider of a class at each tick that is not deferred.
   * @param agendaClass - built-in or registered custom class the provider's items belong to.
   * @param provider - code-side collector; a failure is reported for that tick and skips it.
   * @returns a disposer that removes the provider.
   * @throws HeartbeatError `HEARTBEAT_INVALID_SPEC` when `agendaClass` is malformed or not registered.
   */
  registerAgenda(agendaClass: AgendaClass, provider: AgendaProvider): () => void

  /**
   * Add a check that defers ticks while it reports the resident busy. The service already checks open work threads and
   * queued duties; register the owner of a takeover or any other exclusive use here.
   * @param probe - the check.
   * @returns a disposer that removes the check.
   */
  registerBusyProbe(probe: BusyProbe): () => void

  /**
   * Read the heartbeat spec a resident's charter resolves to.
   * @param resident - resident to read.
   * @returns the spec, or `undefined` when the resident does not exist, is archived, or has no `heartbeat` section.
   * @throws HeartbeatError `HEARTBEAT_INVALID_SPEC` when the section cannot run with the plugin defaults.
   */
  spec(resident: ResidentId): HeartbeatSpec | undefined

  /**
   * Read a resident's stored ticks.
   * @param resident - resident to read.
   * @param range - optional lower bound and limit.
   * @returns ticks newest first.
   */
  ticks(resident: ResidentId, range?: HeartbeatTickRange): readonly HeartbeatTickRecord[]

  /**
   * Read how much idle spend a resident has left today.
   * @param resident - resident to read.
   * @returns the status, or `undefined` when the resident has no heartbeat.
   * @throws HeartbeatError `HEARTBEAT_INVALID_SPEC` when the section cannot run with the plugin defaults.
   */
  idleBudget(resident: ResidentId): Promise<IdleBudgetStatus | undefined>
}
