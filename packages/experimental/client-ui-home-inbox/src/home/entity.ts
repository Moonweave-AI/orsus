/**
 * Browser-safe vocabulary of the `home` workspace kind: one read-only aggregate entity per member, and the inputs of the
 * Home actions. The file has no value imports, so the Host and the browser bundle share it.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/entity
 */

import type { InboxActivity, InboxRiskMode } from '@moonweaveai/orsus-experimental-human-inbox/types'

/** Name of the Home aggregate kind on the workspace domain. */
export const HOME_KIND = 'home'

/** Home sections the member can reorder and hide, in the default order. */
export const HOME_SECTION_IDS = ['needs', 'working', 'week', 'today', 'projects', 'recent', 'away'] as const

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

/** Structured fields a Home need row carries to localize a host notice title. */
export type HomeNeedActivity = Pick<InboxActivity, 'verb' | 'actor' | 'title'>

/** One sentence of a workspace request: a dictionary key and its values. */
export type HomeNeedText = { readonly key: string; readonly params?: { readonly [name: string]: string | number | boolean } }

/** A workspace request as Home carries it; the fields of the stored request without absent values. */
export type HomeNeedRequest = { readonly action: string; readonly text: HomeNeedText; readonly consequence?: HomeNeedText }

/** Title and body that Orsus wrote, as keys with values; long values are shortened for Home. */
export type HomeNeedWording = { readonly title: HomeNeedText; readonly body?: HomeNeedText }

/** One prompt question carried by a waiting question item. */
export type HomeNeedQuestion = {
  readonly id: string
  readonly question: string
  readonly options: { readonly label: string }[]
  /** The question takes several options. */
  readonly multiSelect?: true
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
  /** One-line consequence of approving or acting, when recorded on the inbox item. */
  readonly consequence?: string
  /** Present when `consequence` is Orsus' sentence about this sandbox mode; the reader words it instead. */
  readonly sandboxMode?: InboxRiskMode
  /** Short body text of the inbox item, when recorded. */
  readonly body?: string
  /** Whether an approval offers session/hour scope choices beyond `once`. */
  readonly repeatable?: boolean
  /** Structured prompts and choice labels when `kind === 'question'`. */
  readonly questions?: HomeNeedQuestion[]
  /** Structured content of a host notice; the reader renders it instead of `title`. */
  readonly activity?: HomeNeedActivity
  /** A workspace action an agent asks to run; the reader words it instead of showing `title`. */
  readonly request?: HomeNeedRequest
  /** Present when Orsus wrote the title; the reader words it instead of showing `title` and `body`. */
  readonly wording?: HomeNeedWording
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
  /** Calendar day number of a task whose due date is a day; `dueAt` is then only its sort position. */
  readonly dueDay?: number
  /** Owner of the task or the block's member. */
  readonly who?: HomeWho
  /** Agent that created the task, when someone else owns it. */
  readonly createdBy?: HomeWho
  /** True while an agent works on the task or the block's run is on. */
  readonly running: boolean
  readonly done: boolean
}

/** One run that ended since the member last left Home. */
export type HomeAwayRow = {
  readonly id: string
  readonly title: string
  readonly outcome: 'finished' | 'failed'
  /** Agent that ran it. */
  readonly who?: HomeWho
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
  /**
   * Size of the Inbox Priority list: open, unsnoozed requests that need more than an acknowledgement. The sidebar badge
   * counts the same list.
   */
  readonly needsCount: number
  /** Tasks in today's list that are in progress or have an active run. */
  readonly running: number
  /** The newest of the Priority requests. */
  readonly needs: HomeNeed[]
  /** Blocks of today and tasks due today, overdue, or running. */
  readonly today: HomeAgendaRow[]
  /** Open tasks due after today, soonest first. */
  readonly later: HomeAgendaRow[]
  /** Runs that ended since the member's last visit; absent without a recorded visit. */
  readonly away?: HomeAwayRow[]
  /** Titles of open tasks, for the duplicate warning of capture. */
  readonly openTitles: { readonly id: string; readonly title: string; readonly key?: string }[]
  readonly layout: { readonly order: HomeSectionName[]; readonly hidden: HomeSectionName[] }
  readonly onboarding: { readonly dismissed: boolean; readonly steps: HomeStep[] }
  readonly choices: HomeChoices
  /** Number of active app connections in the Space, saving the client from loading the full plugin catalogue. */
  readonly connectedAppsCount?: number
  /** Newest result of each agent that works on its own, from the last day. */
  readonly worksAlone?: HomeWorksAloneRow[]
}

/** What one agent found while working on its own. */
export type HomeWorksAloneRow = {
  readonly id: string
  readonly name: string
  readonly summary: string
  readonly sessionId: string
  readonly needsYou: boolean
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
export const HOME_ACTIONS = ['capture', 'trashCapture', 'remindLater', 'wakeInbox', 'setHomeLayout', 'dismissOnboarding', 'markAwaySeen', 'reportPresence'] as const
