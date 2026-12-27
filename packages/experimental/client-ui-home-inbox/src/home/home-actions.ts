/**
 * Prop contracts and action helpers for the unified {@link Home} component.
 * @module @moonweaveai/orsus-experimental-client-ui-home-inbox/home/home-actions
 */

import type { InboxActivity, InboxRequest } from '@moonweaveai/orsus-experimental-human-inbox/types'
import {
  IconCalendarOutlineRegular, IconCheckOutlineRegular, IconFolderKanbanOutlineRegular,
  IconUserOutlineRegular, type kit,
  localDayOf,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { InboxDecisionAction } from '../inbox/ApprovalDialog.tsx'
import type { ApprovalCards } from '../inbox/approval-cards.ts'
import { answerFields, type InboxTranslate } from '../inbox/model.ts'
import type { CaptureShortcut } from './capture-shortcut.ts'
import type { HomeAskInput } from './Capture.tsx'
import type { HomeAgendaRow, HomeFields } from './entity.ts'
import { DUE_CHOICES, type DueChoice, type HomeTranslate } from './model.ts'
import type { HomeOutcome, HomeView } from './outcome.ts'
import type { HomeRecent, RecentPages } from './recents.ts'
import type { HomeWorkspaceSlices } from './workspace-types.ts'

/** Recently opened pages: the list by member, its writer, and how to open one. */
export interface HomeRecentPages {
  readonly useRecents: SnapshotSelectorHook<Readonly<Record<string, readonly HomeRecent[]>>>
  readonly setRecents: RecentPages['set']
  readonly openRecent: (to: string) => void
}

/** Services the registration injects into `Home`. */
export interface HomeInjected {
  /** Replace a member's recently opened pages; absent where the shell records none. */
  readonly setRecents?: HomeRecentPages['setRecents'] | undefined
  /** Open a recently opened page. */
  readonly openRecent?: HomeRecentPages['openRecent'] | undefined
  /** Run a Home or workspace action and report its outcome. */
  readonly run: (action: string, input: JsonValue) => Promise<HomeOutcome>
  /** Reload the kind after a failed read. */
  readonly reload: () => void
  /** Open the Inbox page; absent when the Host has none. */
  readonly openInbox?: (() => void) | undefined
  /** Open the Automations page to configure scheduled work. */
  readonly openAutomations?: (() => void) | undefined
  /** Open the Calendar page; absent when the Host has none. */
  readonly openCalendar?: (() => void) | undefined
  /** Open the Projects page; absent when the Host has none. */
  readonly openProjects?: ((id?: string) => void) | undefined
  /** Open the Goals page; absent when the Host has none. */
  readonly openGoals?: ((id?: string) => void) | undefined
  /** Show one task. */
  readonly openTask?: ((id: string) => void) | undefined
  /** Open the Org & agents or Swarm page; absent when the Host has none. */
  readonly openAgents?: (() => void) | undefined
  /** Open the Plugins / connected apps page; absent when the Host has none. */
  readonly openApps?: (() => void) | undefined
  /** Open workspace folder setup. */
  readonly setupFolder?: (() => void) | undefined
  /** Open Space member invitation flow. */
  readonly invitePeople?: (() => void) | undefined
  /** Open a specific Session by id. */
  readonly openSession?: ((sessionId: string) => void) | undefined
  /** Open a new blank Session. */
  readonly startNewSession?: (() => void) | undefined
  /** Open a Space document by id. */
  readonly openDoc?: ((docId: string) => void) | undefined
  /** Open a workspace file path. */
  readonly openFile?: ((fileId: string) => void) | undefined
  /** Open a Messages channel by id. */
  readonly openChannel?: ((channelId: string) => void) | undefined
  /** Open or continue the Work Session for the selected project and agent. */
  readonly onAsk?: ((input: HomeAskInput) => Promise<boolean> | void) | undefined
  /** Open one inbox item in the Inbox panel. */
  readonly openItem: (id: string) => void
  /** Title of a host notice in the reader's language. */
  readonly activityTitle: (activity: InboxActivity) => string
  /** Headline of a workspace request in the reader's language. */
  readonly requestTitle: (request: InboxRequest) => string
  /** Optional detail/consequence line of a workspace request in the reader's language. */
  readonly requestDetail?: ((request: InboxRequest) => string | undefined) | undefined
  /** Inbox translator used when rendering the exact-change approval dialog in place. */
  readonly tInbox?: InboxTranslate | undefined
  /** Exact-change approval card translator. */
  readonly approvalCards?: ApprovalCards | undefined
  /** Execute an Inbox approval/decision in place with localized Inbox error mapping. */
  readonly decideInbox?: ((
    decision: InboxDecisionAction,
  ) => Promise<
    | { readonly ok: true; readonly undo?: (() => Promise<HomeOutcome>) | undefined }
    | { readonly ok: false; readonly reason: string }
  >) | undefined
  /** Whether the 44px shell topbar mounts the Customize Home button. */
  readonly topbarMounted?: boolean | undefined
  /** External setter for the shared Customize dialog state when topbar is mounted. */
  readonly setCustomizingOpen?: ((open: boolean) => void) | undefined
  /** Lifecycle hook invoked only while Home is mounted and visible; returns cleanup disposer. */
  readonly onVisibleMount?: (() => () => void) | undefined
}

/** Props of `Home`; hooks are bound by the renderer from the `hooks` compartment. */
export interface HomeProps extends HomeInjected {
  /** Recently opened pages by member id. */
  readonly useRecents?: HomeRecentPages['useRecents'] | undefined
  readonly t: HomeTranslate
  readonly useView: SnapshotSelectorHook<HomeView>
  /** Live workspace and session slices; defaults to empty slices in isolated tests. */
  readonly useWorkspace?: SnapshotSelectorHook<HomeWorkspaceSlices> | undefined
  /** Shared Customize dialog open flag when driven from `shell.topbar`. */
  readonly useCustomizing?: SnapshotSelectorHook<boolean> | undefined
  /** Quick-capture keys and focus requests; absent outside the registered page. */
  readonly useCaptureShortcut?: SnapshotSelectorHook<CaptureShortcut> | undefined
  readonly useLocale: SnapshotSelectorHook<string | undefined>
  /** Whether the member is a viewer of the Space, whose every change the Host refuses. */
  readonly useViewer?: SnapshotSelectorHook<boolean> | undefined
  /** Aborted when the member or their permissions change; the registration remounts the page then. */
  readonly accessSignal?: AbortSignal
}

/** Toast notice state shown after Home actions. */
export interface HomeNotice {
  readonly text: string
  readonly tone: 'success' | 'danger'
  readonly undo?: (() => Promise<HomeOutcome>) | undefined
}

/**
 * Map an {@link InboxDecisionAction} to its direct workspace action name and input payload when `decideInbox` is absent.
 * @param decision - decision selected on Home.
 * @returns workspace action name and JSON payload.
 */
export function fallbackDecisionCall(decision: InboxDecisionAction): { readonly name: string; readonly input: JsonValue } {
  switch (decision.kind) {
    case 'allow': return { name: 'allowRequest', input: { id: decision.id, scope: decision.scope } }
    case 'deny': return { name: 'denyRequest', input: { id: decision.id } }
    case 'answer':
      return { name: 'answerInbox', input: { id: decision.id, ...answerFields(decision.answer) } }
    case 'dismiss': return { name: 'dismissInbox', input: { id: decision.id } }
  }
}

function dueDayFor(choice: DueChoice, now: number): number | null {
  if (choice === 'none') return null
  const todayDay = localDayOf(now)
  if (choice === 'today') return todayDay
  if (choice === 'tomorrow') return todayDay + 1
  const weekday = new Date(now).getDay()
  return todayDay + (((8 - weekday) % 7) || 7)
}

/**
 * Build the `…` action menu entries for a Today or Later task row.
 * @param options - row, Home fields, translator, and action callbacks.
 * @returns menu entries for completion toggle, reschedule, reassign, open in Projects, and delete.
 */
export function buildHomeTaskMenu(options: {
  readonly row: HomeAgendaRow
  readonly home: HomeFields
  readonly t: HomeTranslate
  readonly openTask: ((id: string) => void) | undefined
  readonly onToggleTask: (row: HomeAgendaRow) => void
  readonly onAct: (action: string, input: JsonValue, okText: string) => Promise<boolean>
}): kit.MenuEntry[] {
  const { row, home, t, openTask, onToggleTask, onAct } = options
  const dueLabel: Record<DueChoice, string> = {
    none: t('due.none'), today: t('due.today'), tomorrow: t('due.tomorrow'), monday: t('due.monday'),
  }
  const currentDay = row.dueDay ?? (row.dueAt === undefined ? null : localDayOf(row.dueAt))
  const rescheduleItems: kit.MenuEntry[] = DUE_CHOICES.map((choice) => {
    const target = dueDayFor(choice, home.now)
    return {
      id: choice,
      label: dueLabel[choice],
      checked: currentDay === target,
      role: 'menuitemradio',
      onSelect: () => { void onAct('updateTask', { id: row.id, patch: { due: target } }, t('task.rescheduled')) },
    }
  })
  const people = [
    ...home.choices.people.map(person => ({ id: person.id, name: person.name })),
    ...home.choices.agents.map(agent => ({ id: agent.id, name: agent.name })),
  ]
  const reassignItems: kit.MenuEntry[] = people.map(person => ({
    id: person.id,
    label: person.name,
    checked: row.who?.id === person.id,
    role: 'menuitemradio',
    onSelect: () => {
      void onAct('updateTask', { id: row.id, patch: { assignee: person.id } }, t('task.reassigned', { name: person.name }))
    },
  }))
  return [
    {
      id: 'done',
      label: row.done ? t('task.reopen') : t('task.markDone'),
      icon: IconCheckOutlineRegular,
      onSelect: () => { onToggleTask(row) },
    },
    { type: 'submenu', id: 'move', label: t('task.reschedule'), icon: IconCalendarOutlineRegular, items: rescheduleItems },
    ...reassignItems.length === 0
      ? []
      : [{ type: 'submenu' as const, id: 'who', label: t('task.reassign'), icon: IconUserOutlineRegular, items: reassignItems }],
    ...openTask === undefined
      ? []
      : [{ id: 'open', label: t('task.openProjects'), icon: IconFolderKanbanOutlineRegular, onSelect: () => { openTask(row.id) } }],
    { type: 'sep' },
    {
      id: 'del',
      label: t('task.delete'),
      danger: true,
      onSelect: () => { void onAct('deleteTask', { id: row.id }, t('task.deleted', { title: row.title })) },
    },
  ]
}
