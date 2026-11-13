/**
 * Ritual records, schedules, run state, and the `ctx.rituals` Service Definition.
 * @module @moonweaveai/dsh-experimental-rituals/types
 */

import type { Branded } from '@moonweaveai/dsh-brand'
import type { DutyService } from '@moonweaveai/dsh-experimental-duty'
import type { HumanInboxService } from '@moonweaveai/dsh-experimental-human-inbox'
import type { CircleId, DecisionRecordId, OrgService } from '@moonweaveai/dsh-experimental-org/types'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import type { MemberRef } from '@moonweaveai/dsh-experimental-resident/types'

export type { CircleId, DecisionRecordId } from '@moonweaveai/dsh-experimental-org/types'
export type { MemberRef } from '@moonweaveai/dsh-experimental-resident/types'

/** Identifies one ritual definition. */
export type RitualId = Branded<'RitualId'>

/**
 * Brand a ritual id.
 * @param value - id minted by the engine or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function RitualId(value: string): RitualId {
  return value as RitualId
}

/** Identifies one occurrence of a ritual. It is derived from the ritual id and the scheduled instant. */
export type RitualRunId = Branded<'RitualRunId'>

/**
 * Brand a ritual run id.
 * @param value - run id built by {@link ritualRunId} or read from storage.
 * @returns the same string with its compile-time brand.
 */
export function RitualRunId(value: string): RitualRunId {
  return value as RitualRunId
}

/**
 * Build the id of the run of a ritual at one scheduled instant. One instant has one run, so a replayed
 * timer or a restart cannot run an occurrence twice.
 * @param ritual - the ritual.
 * @param scheduledFor - epoch milliseconds of the occurrence.
 * @returns the run id.
 */
export function ritualRunId(ritual: RitualId, scheduledFor: number): RitualRunId {
  return RitualRunId(`${ritual}@${String(scheduledFor)}`)
}

/** Every ritual kind. */
export const RITUAL_KINDS = [
  'standup', 'weekly-review', 'monthly-objectives', 'sprint-planning', 'sprint-review', 'incident', 'retro',
] as const

/** Daily stand-up, weekly meeting, monthly meeting, sprint planning and review, war room, or retrospective. */
export type RitualKind = (typeof RITUAL_KINDS)[number]

/** Every retrospective category, taken from the MAST failure taxonomy of multi-agent systems. */
export const MAST_CATEGORIES = ['specification', 'inter-agent-misalignment', 'verification'] as const

/** Failure family a retrospective item belongs to. */
export type MastCategory = (typeof MAST_CATEGORIES)[number]

/** Runs on the listed ISO weekdays (Monday 1 through Sunday 7) at a local time. */
export interface WeeklySchedule {
  readonly kind: 'weekly'
  /** Local time as `HH:mm`. */
  readonly time: string
  /** IANA zone the time is read in. */
  readonly timeZone: string
  /** Non-empty ascending ISO weekdays without repeats. */
  readonly weekdays: readonly number[]
}

/** Runs on one weekday every `intervalWeeks` weeks, counted from the week that contains `anchorDate`. */
export interface EveryWeeksSchedule {
  readonly kind: 'every-weeks'
  readonly time: string
  readonly timeZone: string
  /** ISO weekday, Monday 1 through Sunday 7. */
  readonly weekday: number
  /** Whole weeks between occurrences, from 1 to 52. */
  readonly intervalWeeks: number
  /** Local date `YYYY-MM-DD` in `timeZone`. No occurrence falls before it. */
  readonly anchorDate: string
}

/** Runs on one day of every month, from 1 through 28 so that every month has that day. */
export interface MonthlySchedule {
  readonly kind: 'monthly'
  readonly time: string
  readonly timeZone: string
  readonly dayOfMonth: number
}

/** Never runs by itself. {@link RitualService.start} opens each run. */
export interface ManualSchedule {
  readonly kind: 'manual'
}

/** When a ritual runs. */
export type RitualSchedule = WeeklySchedule | EveryWeeksSchedule | MonthlySchedule | ManualSchedule

/** A stored ritual definition. */
export interface Ritual {
  readonly id: RitualId
  readonly kind: RitualKind
  readonly circleId?: CircleId | undefined
  readonly schedule: RitualSchedule
  /** Members who receive the participant phase. Humans receive an inbox item; residents receive a `routine` trigger. */
  readonly participants: readonly MemberRef[]
  /** Member who receives the facilitator phase. */
  readonly facilitator: MemberRef
  /** Page text with `{{name}}` placeholders from {@link PAGE_PLACEHOLDERS}. */
  readonly pageTemplate: string
  /** Minutes from the occurrence to the facilitator phase of kinds that start with the participants. */
  readonly facilitatorDelayMinutes: number
  readonly enabled: boolean
  /** Epoch milliseconds. */
  readonly createdAt: number
}

/** Placeholders a page template may use. */
export const PAGE_PLACEHOLDERS = ['date', 'ritual', 'circle', 'lines', 'participants', 'facilitator'] as const

/** Fields the caller supplies to define a ritual. */
export interface NewRitual {
  readonly kind: RitualKind
  readonly circleId?: CircleId | undefined
  readonly schedule: RitualSchedule
  readonly participants: readonly MemberRef[]
  readonly facilitator: MemberRef
  readonly pageTemplate: string
  /** Omit it to use the configured default. */
  readonly facilitatorDelayMinutes?: number | undefined
}

/** Fields the caller supplies to define a ritual from its kind's template. */
export interface TemplateOptions {
  /** Circle the ritual belongs to. Omitted participants and facilitator are read from it. */
  readonly circleId?: CircleId | undefined
  /** Members of the ritual. Omit them to use the circle's current assignees. */
  readonly participants?: readonly MemberRef[] | undefined
  /** Facilitator. Omit it to use the circle's coordinator. */
  readonly facilitator?: MemberRef | undefined
  /** Replaces the template schedule. */
  readonly schedule?: RitualSchedule | undefined
  /** Replaces the template page. */
  readonly pageTemplate?: string | undefined
  readonly facilitatorDelayMinutes?: number | undefined
}

/** Who a phase is delivered to. */
export type PhaseAudience = 'participants' | 'facilitator'

/** One delivery step of a run. */
export interface RitualPhaseSpec {
  /** Stable phase name stored on the run. */
  readonly name: string
  readonly audience: PhaseAudience
  /** Minutes after the occurrence. */
  readonly offsetMinutes: number
  /** Instruction text the recipient receives. */
  readonly instruction: string
}

/** Default schedule, page, and phases of a ritual kind, as served by {@link RitualService.template}. */
export interface RitualTemplate {
  readonly kind: RitualKind
  readonly title: string
  readonly schedule: RitualSchedule
  readonly pageTemplate: string
  readonly phases: readonly RitualPhaseSpec[]
}

/** Result of delivering one phase to one member. `detail` is the drop reason, the deferral reason, or the failure message. */
export type RitualDelivery =
  | { readonly member: MemberRef; readonly outcome: 'delivered' }
  | { readonly member: MemberRef; readonly outcome: 'deferred' | 'dropped' | 'failed'; readonly detail: string }

/** How one delivery to one member ended. */
export type DeliveryOutcome = RitualDelivery['outcome']

/** Progress of one phase of a run. */
export interface RunPhase {
  readonly name: string
  readonly audience: PhaseAudience
  /** Epoch milliseconds when the phase is due. */
  readonly dueAt: number
  /** Epoch milliseconds when delivery finished. Absent while the phase is pending. */
  readonly deliveredAt?: number | undefined
  readonly deliveries: readonly RitualDelivery[]
}

/** One decision recorded in a run's decision log. */
export interface DecisionLogEntry {
  readonly decision: DecisionRecordId
  readonly summary: string
  /** Epoch milliseconds. */
  readonly at: number
}

/** What an item recorded in a run becomes. */
export type ItemDisposition = 'task' | 'charter-proposal'

/** Fields the caller supplies to record an item in a run. */
export interface NewRitualItem {
  readonly text: string
  readonly disposition: ItemDisposition
  /** Required for a retrospective, rejected for every other kind. */
  readonly category?: MastCategory | undefined
  readonly owner?: MemberRef | undefined
}

/** An item routed to an action sink. */
export interface RitualItem extends NewRitualItem {
  /** Reference the sink returned for the created task or proposal. */
  readonly ref: string
  /** Epoch milliseconds. */
  readonly at: number
}

/** Lifecycle of a run: phases pending, every phase delivered, or closed by a caller. */
export type RunState = 'open' | 'delivered' | 'closed'

/** One occurrence of a ritual. */
export interface RitualRun {
  readonly id: RitualRunId
  readonly ritualId: RitualId
  /** Epoch milliseconds of the scheduled occurrence. */
  readonly scheduledFor: number
  /** Epoch milliseconds when the run was written. */
  readonly startedAt: number
  /** Why a manual run started. Absent for a scheduled run. */
  readonly reason?: string | undefined
  /** Page text rendered from the ritual's template. */
  readonly page: string
  readonly state: RunState
  readonly phases: readonly RunPhase[]
  readonly decisionLog: readonly DecisionLogEntry[]
  readonly items: readonly RitualItem[]
}

/** A decision held for a later review. It leaves the pre-read once the decision is accepted or rejected. */
export interface ParkedDecision {
  readonly ritualId: RitualId
  readonly decision: DecisionRecordId
  readonly note: string
  /** Epoch milliseconds. */
  readonly at: number
}

/** One pre-read section as returned by a provider. */
export interface PreReadSection {
  readonly title: string
  /** One line per entry. Lines may quote user-written text and are delivered as untrusted. */
  readonly lines: readonly string[]
}

/** A package contributes a pre-read section for weekly and monthly reviews. */
export interface PreReadProvider {
  /** Stable name shown in the pre-read when the provider fails. */
  readonly name: string
  /**
   * Collect the section for one review.
   * @param ritual - the review being prepared.
   * @param now - the occurrence time.
   * @returns the section, or `undefined` when the provider has nothing to add.
   */
  collect(ritual: Ritual, now: Date): Promise<PreReadSection | undefined>
}

/** Where the items of a run become tasks or charter proposals. */
export interface RitualActionSink {
  /**
   * Create the task or charter proposal for one item.
   * @param item - the item to route.
   * @param run - the run it was recorded in.
   * @returns a reference to the created record.
   */
  accept(item: NewRitualItem, run: RitualRun): Promise<string>
}

/** Services the engine reads. Tests can substitute these surfaces. */
export interface RitualPorts {
  readonly inbox: Pick<HumanInboxService, 'post'>
  readonly duties: Pick<DutyService, 'deliver'>
  readonly org: Pick<OrgService, 'circle' | 'roles' | 'assignments' | 'coordinatorOf' | 'decision'>
  readonly residents: Pick<ResidentService, 'get'>
}

/**
 * Ritual engine. The provider stores definitions, runs, and parked decisions in one domain, schedules
 * occurrences on the configured clock, and delivers each phase through duty admission and the human inbox.
 * This is an in-process capability for trusted Host plugins; no caller identity is checked.
 */
export interface RitualService {
  /**
   * Kind templates in {@link RITUAL_KINDS} order, with configured schedule overrides applied.
   * @returns one template per kind.
   */
  templates(): readonly RitualTemplate[]

  /**
   * Read the template of one kind.
   * @param kind - ritual kind.
   * @returns the template.
   */
  template(kind: RitualKind): RitualTemplate

  /**
   * Store a ritual and schedule its next occurrence. Validation and occurrence calculation finish before the write.
   * Callers are trusted Host plugins; no caller identity is checked.
   * @param input - ritual fields.
   * @returns the stored ritual.
   * @throws RitualInvalid when a field breaks its rule or a participant resident does not exist.
   * @throws RitualCircleNotFound when `circleId` names no circle.
   * @throws RitualClosed when the engine is shutting down.
   */
  define(input: NewRitual): Promise<Ritual>

  /**
   * Store a ritual built from its kind's template.
   * Callers are trusted Host plugins; no caller identity is checked.
   * @param kind - ritual kind.
   * @param options - circle, members, and optional replacements for the template fields.
   * @returns the stored ritual.
   * @throws RitualInvalid when the members cannot be resolved or a field breaks its rule.
   * @throws RitualCircleNotFound when `circleId` names no circle.
   * @throws RitualClosed when the engine is shutting down.
   */
  defineFromTemplate(kind: RitualKind, options?: TemplateOptions): Promise<Ritual>

  /**
   * Read one ritual.
   * @param id - ritual id.
   * @returns the ritual, or `undefined` when none has that id.
   * @throws RitualClosed when the engine is shutting down.
   */
  ritual(id: RitualId): Ritual | undefined

  /**
   * Read rituals in definition order.
   * @param circleId - read only this circle's rituals.
   * @returns the stored rituals.
   * @throws RitualClosed when the engine is shutting down.
   */
  rituals(circleId?: CircleId): readonly Ritual[]

  /**
   * Enable or disable scheduling of a ritual. A disabled ritual starts only through {@link start}.
   * Callers are trusted Host plugins; no caller identity is checked.
   * @param id - ritual id.
   * @param enabled - the new setting.
   * @returns the stored ritual.
   * @throws RitualNotFound when no ritual has that id.
   * @throws RitualClosed when the engine is shutting down.
   */
  setEnabled(id: RitualId, enabled: boolean): Promise<Ritual>

  /**
   * Delete a ritual with its parked decisions, close its open runs, and cancel its timers. Runs stay stored.
   * Callers are trusted Host plugins; no caller identity is checked.
   * @param id - ritual id.
   * @throws RitualNotFound when no ritual has that id.
   * @throws RitualClosed when the engine is shutting down.
   */
  remove(id: RitualId): Promise<void>

  /**
   * Next scheduled instant of an enabled ritual.
   * @param id - ritual id.
   * @returns epoch milliseconds, or `undefined` for a manual or disabled ritual.
   * @throws RitualNotFound when no ritual has that id.
   * @throws RitualClosed when the engine is shutting down.
   */
  nextOccurrence(id: RitualId): number | undefined

  /**
   * Open a run now, for a war room or an extra meeting.
   * @param id - ritual id.
   * @param reason - why the run starts. Required and shown to recipients.
   * @returns the new run with its first due phases delivered.
   * @throws RitualNotFound when no ritual has that id.
   * @throws RitualInvalid when `reason` is blank.
   * @throws RitualClosed when the engine is shutting down.
   */
  start(id: RitualId, reason: string): Promise<RitualRun>

  /**
   * Read one run.
   * @param id - run id.
   * @returns the run, or `undefined` when none has that id.
   * @throws RitualClosed when the engine is shutting down.
   */
  run(id: RitualRunId): RitualRun | undefined

  /**
   * Read the runs of one ritual, oldest first.
   * @param id - ritual id.
   * @returns the stored runs.
   * @throws RitualClosed when the engine is shutting down.
   */
  runs(id: RitualId): readonly RitualRun[]

  /**
   * Hold a decision for the next review of a ritual.
   * @param id - ritual id.
   * @param decision - decision record that is not yet accepted or rejected.
   * @param note - why it is parked.
   * @returns the parked decision.
   * @throws RitualNotFound when no ritual has that id.
   * @throws RitualInvalid when the decision does not exist, is already accepted or rejected, or `note` is blank.
   * @throws RitualClosed when the engine is shutting down.
   */
  parkDecision(id: RitualId, decision: DecisionRecordId, note: string): Promise<ParkedDecision>

  /**
   * Add a decision taken in a run to its decision log.
   * @param run - run id.
   * @param decision - decision record.
   * @param summary - one-line outcome.
   * @returns the run.
   * @throws RitualRunNotFound when no run has that id.
   * @throws RitualRunClosed when the run is closed.
   * @throws RitualInvalid when the decision does not exist or `summary` is blank.
   * @throws RitualClosed when the engine is shutting down.
   */
  logDecision(run: RitualRunId, decision: DecisionRecordId, summary: string): Promise<RitualRun>

  /**
   * Route an item through the registered action sink and store it on the run.
   * @param run - run id.
   * @param item - the blocker or action item.
   * @returns the run.
   * @throws RitualRunNotFound when no run has that id.
   * @throws RitualRunClosed when the run is closed.
   * @throws RitualInvalid when the item breaks its rule.
   * @throws RitualNoActionSink when no sink is registered.
   * @throws RitualActionFailed when the sink rejects the item. Nothing is stored.
   * @throws RitualClosed when the engine is shutting down.
   */
  recordItem(run: RitualRunId, item: NewRitualItem): Promise<RitualRun>

  /**
   * Close a run so that it accepts no further decisions or items.
   * @param run - run id.
   * @returns the run.
   * @throws RitualRunNotFound when no run has that id.
   * @throws RitualClosed when the engine is shutting down.
   */
  closeRun(run: RitualRunId): Promise<RitualRun>

  /**
   * Register a pre-read provider for weekly and monthly reviews.
   * @param provider - section provider.
   * @returns disposer that unregisters it.
   */
  registerPreRead(provider: PreReadProvider): () => void

  /**
   * Register the sink that turns items into tasks or charter proposals. One sink at a time.
   * Callers are trusted Host plugins; no caller identity is checked.
   * @param sink - the sink.
   * @returns disposer that unregisters it.
   * @throws RitualInvalid when a sink is already registered.
   */
  registerActionSink(sink: RitualActionSink): () => void
}
