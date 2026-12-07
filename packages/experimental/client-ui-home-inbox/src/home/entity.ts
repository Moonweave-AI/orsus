/**
 * Browser-safe vocabulary of the `home` workspace kind: one read-only aggregate entity per member, and the inputs of the
 * Home actions. The file has no value imports, so the Host and the browser bundle share it.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/entity
 */

import type { HomeProactiveSummary } from '../proactive/types.ts'

/** Name of the Home aggregate kind on the workspace domain. */
export const HOME_KIND = 'home'

/** Home sections the member can reorder and hide, in the default order. */
export const HOME_SECTION_IDS = ['needs', 'today', 'away'] as const

/** One Home section. */
export type HomeSectionName = (typeof HOME_SECTION_IDS)[number]

/** Sections hidden until the member shows them. */
export const HOME_HIDDEN_DEFAULT: HomeSectionName[] = []

/** Longest task title, in characters, that capture accepts. */
export const CAPTURE_TITLE_MAX = 120

/** How long "Remind me later" hides an inbox item, in milliseconds. */
export const REMIND_LATER_MS = 6 * 3_600_000

/** Inbox risk level shown on a request that waits for the member. */
export type HomeRisk = 'low' | 'medium' | 'high'

/** Someone a row names: a member or an agent. */
export type HomeWho = {
  readonly id: string
  readonly name: string
  readonly kind: 'human' | 'agent'
}

/** One request that waits for the member, as read from the inbox. */
export type HomeNeed = {
  readonly id: string
  readonly title: string
  /** Inbox item kind, for the `kind · time` line. */
  readonly kind: string
  /** Who asked. */
  readonly from: HomeWho
  /** Epoch milliseconds the request was posted. */
  readonly at: number
  /** Present for an approval; the client shows it above `low`. */
  readonly risk?: HomeRisk
  /** Originating Messages channel id when the request came from a channel conversation. */
  readonly channelId?: string
  /** Originating Work Session or subagent Session id when the request came from a Session tool call. */
  readonly sessionId?: string
  /** Canonical navigation URI (`orsus://group/...`, `orsus://session/...`, or `orsus://inbox/...`). */
  readonly targetHref?: string
  /** False for an approval, which a member decides and never postpones. */
  readonly snoozable: boolean
}

/** One row of the Today timeline: a calendar block or a task. */
export type HomeAgendaRow = {
  readonly id: string
  readonly type: 'block' | 'task'
  readonly title: string
  /** Short task key such as `CAN-142`; absent for a block or a task without one. */
  readonly key?: string
  /** Block start, epoch milliseconds; absent for a task. */
  readonly startsAt?: number
  /** Block end, epoch milliseconds; absent for a task. */
  readonly endsAt?: number
  /** Task due instant, epoch milliseconds; absent for a block or an undated task. */
  readonly dueAt?: number
  /** Owner of the task or the block's member. */
  readonly who?: HomeWho
  /** True while an agent works on the task or the block's run is on. */
  readonly running: boolean
  readonly done: boolean
}

/** One run that ended since the member last left Home. */
export type HomeAwayRow = {
  readonly id: string
  readonly title: string
  readonly outcome: 'finished' | 'failed'
  /** Epoch milliseconds the run ended. */
  readonly endedAt: number
}

/** One step of the Getting started checklist. */
export type HomeStep = {
  readonly id: 'model' | 'agent' | 'task' | 'invite' | 'project' | 'folder'
  readonly done: boolean
}

/** Choices the capture pickers offer. */
export type HomeChoices = {
  readonly projects: { readonly id: string; readonly title: string }[]
  readonly people: { readonly id: string; readonly name: string }[]
  readonly agents: { readonly id: string; readonly name: string; readonly role?: string }[]
}

/** The `home` entity: everything the Home page and the sidebar Getting started pill read, resolved for one member. */
export type HomeFields = {
  readonly viewerName: string
  /** Epoch milliseconds the Host read the aggregate; the client formats relative times against it. */
  readonly now: number
  /** Open requests that are not plain updates, snoozed ones included. The one count behind the greeting and the badge. */
  readonly needsCount: number
  /** Tasks an agent currently runs. */
  readonly running: number
  /** Requests to decide, newest first, snoozed ones left out. */
  readonly needs: HomeNeed[]
  /** Blocks of today and tasks due today, overdue, or running. */
  readonly today: HomeAgendaRow[]
  /** Open tasks due after today, soonest first. */
  readonly later: HomeAgendaRow[]
  /** Runs that ended since the member's last visit; absent without a recorded visit. */
  readonly away?: HomeAwayRow[]
  /** Titles of open tasks, for the duplicate warning of capture. */
  readonly openTitles: { readonly id: string; readonly title: string }[]
  readonly layout: { readonly order: HomeSectionName[]; readonly hidden: HomeSectionName[] }
  readonly onboarding: { readonly dismissed: boolean; readonly steps: HomeStep[] }
  readonly choices: HomeChoices
  /** Optional proactive digest, check-in card, and top inner thoughts when proactive services are active. */
  readonly proactive?: HomeProactiveSummary
}

/** Input of `capture`. */
export type CaptureInput = {
  readonly title: string
  /** Active project; absent files the task in the reserved Inbox project. */
  readonly projectId?: string
  /** Human member or agent that owns the task; absent leaves it unassigned. */
  readonly assignee?: { readonly kind: 'person' | 'agent'; readonly id: string }
  /** ISO-8601 instant from `Date.toISOString()`. */
  readonly due?: string
}

/** Input of `remindLater` and `wakeInbox`. */
export type InboxIdInput = {
  readonly id: string
}

/** Input of `setHomeLayout`. */
export type HomeLayoutInput = {
  readonly order: HomeSectionName[]
  readonly hidden: HomeSectionName[]
}

/** Input of `dismissOnboarding`. */
export type DismissOnboardingInput = {
  readonly dismissed: boolean
}

/** Input of `markAwaySeen`. */
export type MarkAwaySeenInput = {
  /** Epoch milliseconds to store as the last visit; the inverse restores the previous one. */
  readonly at: number
}

/** Input of `trashCapture`, the inverse of `capture`. */
export type TrashCaptureInput = {
  readonly id: string
  /** Page revision `capture` returned; a task edited since is left in place. */
  readonly revision: string
}

/** Names of the Home actions registered on the workspace domain. */
export const HOME_ACTIONS = ['capture', 'trashCapture', 'remindLater', 'wakeInbox', 'setHomeLayout', 'dismissOnboarding', 'markAwaySeen'] as const
