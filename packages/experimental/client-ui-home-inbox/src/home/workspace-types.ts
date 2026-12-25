/**
 * Types for live Home workspace and session derivations.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/workspace-types
 */

import type { CategoryHue, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { InboxEntity, PersonEntity } from '../inbox/kinds.ts'
import type { ProactiveSnapshot } from '../proactive/types.ts'

/** Minimal session summary read from `ctx.sessions.list`. */
export interface HomeClientSession {
  readonly id: string
  readonly title?: string | undefined
  readonly displayTitle: string
  readonly blank: boolean
  readonly running: boolean
  readonly updatedAt: number
  readonly origin?: string | undefined
  readonly stepHint?: string | undefined
}

/** Raw entity arrays read from `ctx.workspaceStore` and `ctx.sessions.list`. */
export interface HomeWorkspaceSlices {
  readonly projects: readonly Record<string, unknown>[]
  readonly tasks: readonly Record<string, unknown>[]
  readonly milestones: readonly Record<string, unknown>[]
  readonly blocks: readonly Record<string, unknown>[]
  readonly runs: readonly Record<string, unknown>[]
  readonly people: readonly PersonEntity[]
  readonly goals: readonly Record<string, unknown>[]
  readonly docs: readonly Record<string, unknown>[]
  readonly files: readonly Record<string, unknown>[]
  readonly inbox: readonly InboxEntity[]
  readonly groups: readonly Record<string, unknown>[]
  readonly workSessions: readonly Record<string, unknown>[]
  readonly proactive?: ProactiveSnapshot | undefined
  readonly sessions: readonly HomeClientSession[]
}

/** Empty workspace slices for standalone rendering when extra kinds are not mounted. */
export const EMPTY_HOME_SLICES: HomeWorkspaceSlices = Object.freeze({
  projects: [], tasks: [], milestones: [], blocks: [], runs: [], people: [],
  goals: [], docs: [], files: [], inbox: [], groups: [], workSessions: [], sessions: [],
})

/** One live working agent row in `'Working now'`. */
export interface WorkingAgentRow {
  readonly id: string
  readonly name: string
  readonly avatar?: string | undefined
  readonly what: string
  readonly where?: string | undefined
  readonly startedAt?: number | undefined
  readonly sessionId?: string | undefined
  readonly channelId?: string | undefined
}

/** Summary of an active agent in the Space. */
export interface HomeAgentSummary {
  readonly id: string
  readonly name: string
  readonly role?: string | undefined
  readonly avatar?: string | undefined
}

/** Upper-lane human calendar event on the Today horizontal day ribbon. */
export interface DayEventBar {
  readonly id: string
  readonly title: string
  readonly subtitle?: string | undefined
  readonly fromHour: number
  readonly toHour: number
  readonly hue: CategoryHue
}

/** Recorded state of an agent run on the day strip. */
export type HomeRunState = 'planned' | 'running' | 'done' | 'stopped'

/** Lower-lane agent run pill on the Today horizontal day ribbon. */
export interface DayRunBar {
  readonly id: string
  readonly title: string
  readonly agentId: string
  readonly agentName: string
  readonly agentAvatar?: string | undefined
  readonly fromHour: number
  readonly toHour: number
  /** Recorded state of the run. */
  readonly state: HomeRunState
  readonly sessionId?: string | undefined
}

/** Project card view model for `'Your projects'`. */
export interface HomeProjectCard {
  readonly id: string
  readonly name: string
  readonly hue: CategoryHue
  readonly iconKind: 'rocket' | 'finance' | 'users' | 'folder'
  /** Counted tasks; absent when the project has none. */
  readonly tasks?: { readonly done: number; readonly total: number } | undefined
  readonly expected?: number | undefined
  /** Reported health; absent when nobody reported one. */
  readonly health?: 'on' | 'risk' | 'off' | undefined
  readonly lateDays: number
  readonly nextLabel?: string | undefined
  readonly team: readonly kit.AvatarStackPerson[]
}

/** Pick-up-again card view model for `'Pick up again'`. */
export interface HomePickupCard {
  readonly id: string
  readonly kind: 'session' | 'page' | 'doc' | 'file'
  readonly title: string
  readonly meta: string
  readonly hue: CategoryHue
  /** Recorded text of the thing itself, such as its summary; absent when nothing is recorded. */
  readonly snippet?: string | undefined
  readonly target:
    | { readonly type: 'session'; readonly sessionId: string }
    | { readonly type: 'hash'; readonly to: string }
    | { readonly type: 'doc'; readonly docId: string }
    | { readonly type: 'file'; readonly fileId: string }
}

/** Active goal summary for the written greeting paragraph. */
export interface HomeGoalSummary {
  readonly id: string
  readonly title: string
  readonly progressPct: number
}

/** Derived live snapshot consumed by all Home sections. */
export interface HomeLiveSnapshot {
  readonly isFreshWorkspace: boolean
  readonly workingAgents: readonly WorkingAgentRow[]
  readonly freeAgents: readonly HomeAgentSummary[]
  readonly dayRibbon: {
    readonly startHour: number
    readonly endHour: number
    readonly events: readonly DayEventBar[]
    readonly runs: readonly DayRunBar[]
  }
  readonly projectCards: readonly HomeProjectCard[]
  readonly pickupCards: readonly HomePickupCard[]
  readonly goals: readonly HomeGoalSummary[]
  readonly inboxById: ReadonlyMap<string, InboxEntity>
  readonly peopleById: ReadonlyMap<string, PersonEntity>
}
