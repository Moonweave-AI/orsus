/**
 * Vocabulary for daily-life role and duty templates: ids, heartbeat defaults, triggers, action-class policies, and
 * charter-draft options.
 * @module @moonweaveai/cantilune-experimental-pack-life/templates/types
 */

import type { AutonomyActionClass, Stage2ActionClass } from '@moonweaveai/cantilune-experimental-autonomy'
import type { AgendaClass } from '@moonweaveai/cantilune-experimental-heartbeat'
import type {
  ActionClass, AutonomyLevel, DutyKind, DutyOutput, HeartbeatWindow, PageRef, PresetId, PrincipalId, ScopeGrant,
  ScopeRef,
} from '@moonweaveai/cantilune-experimental-resident/types'

/** Built-in daily-life role template ids. */
export const LIFE_ROLE_IDS = [
  'chief-of-staff',
  'research-scout',
  'finance-clerk',
  'home-travel-ops',
] as const

/** One of {@link LIFE_ROLE_IDS}. */
export type LifeRoleId = (typeof LIFE_ROLE_IDS)[number]

/** Built-in daily-life duty template ids. */
export const LIFE_DUTY_IDS = [
  'morning-brief',
  'evening-wrap-up',
  'inbox-triage',
  'meeting-prep',
  'travel-price-watch',
  'bill-subscription-review',
  'commitment-follow-up',
  'weekly-planning',
  'reading-digest',
] as const

/** One of {@link LIFE_DUTY_IDS}. */
export type LifeDutyId = (typeof LIFE_DUTY_IDS)[number]

/** Heartbeat agenda classes in priority order, mirroring `heartbeat`. */
export const LIFE_AGENDA_CLASSES = [
  'check', 'prepare', 'maintain', 'learn', 'reflect',
] as const satisfies readonly AgendaClass[]

/** Stage 2 never-class money-movement actions unconditionally forbidden across every life template. */
export const LIFE_NEVER_ACTIONS = [
  'trade', 'payment', 'transfer', 'purchase-confirm',
] as const satisfies readonly Stage2ActionClass[]

/** Stage 2 sensitive action classes that require an explicit human approval before running. */
export const LIFE_SENSITIVE_ACTIONS = [
  'environment-widen', 'environment-destroy', 'egress-widen', 'capability-install',
  'external-send', 'calendar-accept', 'publish', 'deploy', 'hardware-flash',
] as const satisfies readonly Stage2ActionClass[]

/** Stage 2 routine action classes permitted within charter limits. */
export const LIFE_ROUTINE_STAGE2_ACTIONS = [
  'media-generate', 'commerce-stage',
] as const satisfies readonly Stage2ActionClass[]

/** Event sources a daily-life duty template may subscribe to. */
export const LIFE_EVENT_SOURCES = ['mail', 'calendar', 'feed-collector', 'page-watch'] as const

/** One of {@link LIFE_EVENT_SOURCES}. */
export type LifeEventSource = (typeof LIFE_EVENT_SOURCES)[number]

/** Validated heartbeat defaults carried by a daily-life role template. */
export interface LifeHeartbeatDefaults {
  /** Minutes between ticks. */
  readonly intervalMinutes: number
  /** Maximum deviation in minutes either way; strictly below `intervalMinutes`. */
  readonly jitterMinutes: number
  /** Local daily window during which heartbeat ticks may run. */
  readonly activeHours: HeartbeatWindow
  /** Local windows in which heartbeat ticks are deferred. */
  readonly quietHours: readonly HeartbeatWindow[]
  /** Short instructions loaded at the start of each heartbeat tick. */
  readonly checklist: readonly string[]
  /** Fraction in `(0, 1]` of the daily budget spendable on idle heartbeat ticks. */
  readonly idleBudgetShare: number
}

/**
 * Trigger definition for a daily-life duty template. Switch on `kind`; the union is closed, so end the switch with
 * `assertNever`.
 */
export type LifeDutyTrigger =
  | {
    readonly kind: 'schedule'
    /** Five-field cron expression in the duty's time zone. */
    readonly cron: string
    /** Optional IANA time zone overriding the pack default. */
    readonly timeZone?: string | undefined
  }
  | {
    readonly kind: 'heartbeat'
    /** Agenda class checked on each eligible tick. */
    readonly agendaClass: AgendaClass
    /** Optional agenda provider name such as `bills-ledger`. */
    readonly provider?: string | undefined
  }
  | {
    readonly kind: 'event'
    /** Upstream connector or collector source. */
    readonly source: LifeEventSource
    /** CloudEvent types admitted by this duty. */
    readonly eventTypes: readonly string[]
  }

/** Charter template for a daily-life resident role. */
export interface LifeRoleTemplate {
  /** Stable kebab-case template identifier. */
  readonly id: string
  /** Human-readable role title. */
  readonly title: string
  /** Concise statement of the role's purpose. */
  readonly summary: string
  /** Standing accountabilities of a resident provisioned from this template. */
  readonly responsibilities: readonly string[]
  /** Default heartbeat settings applied to the resident charter. */
  readonly heartbeat: LifeHeartbeatDefaults
  /** Charter autonomy matrix across all nine charter action classes. */
  readonly autonomy: Readonly<Record<ActionClass, AutonomyLevel>>
  /** Action classes permitted within charter limits. */
  readonly allowedActions: readonly AutonomyActionClass[]
  /** Sensitive action classes requiring explicit human approval. */
  readonly restrictedActions: readonly AutonomyActionClass[]
  /** Action classes unconditionally refused for this role; always includes money-movement classes. */
  readonly neverActions: readonly Stage2ActionClass[]
  /** Skill names loaded by residents of this role. */
  readonly skills: readonly string[]
  /** Duty template ids assigned by default to this role. */
  readonly duties: readonly string[]
}

/** Specification template for a recurring or event-driven daily-life duty. */
export interface LifeDutyTemplate {
  /** Stable kebab-case template identifier. */
  readonly id: string
  /** Human-readable duty title. */
  readonly title: string
  /** Concise description of what the duty delivers. */
  readonly summary: string
  /** Default role template id that owns this duty. */
  readonly defaultRole: string
  /** Heartbeat and intervention agenda class this duty belongs to. */
  readonly agendaClass: AgendaClass
  /** Duty obligation kind for `DutySpec`. */
  readonly dutyKind: DutyKind
  /** Delivery target for `DutySpec`. */
  readonly output: DutyOutput
  /** Primary trigger that starts this duty. */
  readonly trigger: LifeDutyTrigger
  /** Optional secondary triggers admitted by the same duty. */
  readonly secondaryTriggers?: readonly LifeDutyTrigger[] | undefined
  /** Sensitive action classes requiring explicit human approval when invoked by this duty. */
  readonly requiredApprovals: readonly Stage2ActionClass[]
  /** Action classes unconditionally refused during this duty. */
  readonly neverActions: readonly Stage2ActionClass[]
  /** Explicit safety invariants enforced for this duty. */
  readonly safetyBoundaries: readonly string[]
  /** Duty-level autonomy cap for `DutySpec`. */
  readonly autonomy: AutonomyLevel
  /** Minimum interval in milliseconds between activations. */
  readonly cooldownMs: number
  /** Maximum activations permitted per local day. */
  readonly maxActivationsPerDay: number
  /** Topic key template string for `DutySpec`. */
  readonly topicKeyTemplate: string
  /** Concise operational procedure for the duty. */
  readonly procedure: string
  /** True when the duty connects to the S5-9 Bills and Subscriptions ledger (`ctx.billsLedger`). */
  readonly ledgerConnected: boolean
}

/** Deployment-specific bindings required to materialize a {@link LifeRoleTemplate} into a resident charter draft. */
export interface CharterDraftOptions {
  /** Agent preset id approved for the resident. */
  readonly presetId: PresetId
  /** Space persona page that owns charter approvals. */
  readonly personaPage: PageRef
  /** Human principal receiving escalations and owner notifications. */
  readonly owner: PrincipalId
  /** Optional domains assigned to the resident. */
  readonly domains?: readonly ScopeRef[] | undefined
  /** Optional scope grants assigned to the resident. */
  readonly scopes?: readonly ScopeGrant[] | undefined
  /** Optional IANA time zone overriding the pack default. */
  readonly timeZone?: string | undefined
  /** Optional daily cost cap in US dollars. */
  readonly dailyCostLimitUsd?: number | undefined
  /** Optional daily token cap. */
  readonly dailyTokenLimit?: number | undefined
}
