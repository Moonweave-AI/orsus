/**
 * Browser catalogs for retained Host tasks and the selected Session's active
 * reminders, plus the right-Sidebar page that shows one task's detail.
 *
 * The page type reaches the Sidebar through its public path only: the
 * definition into `ctx.sidebarRightTabs`, the body into the keyed
 * `sidebar.right.pane.tab` seat, and the chip title into
 * `sidebar.right.pane.tab.title`, both under the definition's `id`. Because the
 * Sidebar persists a tab's layout record and not the parameters its opener
 * passed, the page also owns a binding from each tab page to the task it last
 * showed, which its body and chip read back after a reload. The Session
 * header entry and the task tab share one Host catalog source, so opening or
 * deleting from either view reads and refreshes the same records.
 *
 * The created task of a `schedule_create` call renders at Turn level: a Turn
 * Definition publishes the settled result against its Turn, and ui-chat's
 * `conversation.chat.turnTail` list seat renders the card beneath
 * the closing prose, outside the collapsible Tool group, opening the same
 * right-Sidebar detail the header entry opens. The call's Tool-group cell
 * stays with ui-tool's generic keyed tool view, so this package registers no
 * `tool.call.toolview` entry for the wire name.
 *
 * Two ambient surfaces read the ONE Host catalog the page owns: ui-workspace's
 * `sidebar.session.row.leading` seat marks an idle row whose Session has an
 * active task, and its `sidebar.session.row.hover` seat lists those tasks
 * inside the row's hover card. Both project the same source, so N visible rows
 * issue one query rather than one per row. The header entry keeps its own
 * per-Session source.
 */

import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar/client'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type {} from '@moonweaveai/orsus-client-ui-tool/client'
import type {} from '@moonweaveai/orsus-client-ui-workspace/client'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-client-connection/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ScheduleCatalogEntry, ScheduleDeliveryHistoryRequest, ScheduleId, ScheduleUpdateRequest } from '@moonweaveai/orsus-schedule/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { randomUUID } from '@moonweaveai/orsus-util-crypto'
import { AutomationRuleRegistry } from './automation-rules.ts'
import { AutomationsIcon } from './AutomationsIcon.tsx'
import { createCatalogSource, type CatalogDeleteOutcome, type CatalogInjected } from './catalog-source.ts'
import { createDeleteToastSource, ScheduleDeleteToast } from './DeleteToast.tsx'
import { SCHEDULE_TASK_ID, SCHEDULE_TASK_KIND, scheduleTaskDefinition } from './definition.ts'
import { ScheduleCatalogAction } from './ScheduleCatalogAction.tsx'
import { ScheduleTurnCard, type ScheduleTurnCardInjected } from './ScheduleTurnCard.tsx'
import { RuleProposalTurn } from './RuleProposalTurn.tsx'
import { scheduleTurnDefinition } from './schedule-turn.ts'
import { ScheduleTaskTab, type ScheduleTaskBindingInjected, type ScheduleTaskCatalogInjected, type ScheduleTaskTabInjected } from './ScheduleTaskTab.tsx'
import { ScheduleTaskTabTitle } from './ScheduleTaskTabTitle.tsx'
import { SessionScheduleHover } from './SessionScheduleHover.tsx'
import { SessionScheduleMark } from './SessionScheduleMark.tsx'
import { createSessionScheduleSource, type SessionScheduleSourceFactory } from './session-schedule-state.ts'
import { TaskTabBindings } from './task-tab-bindings.ts'
import { TaskManagerPage, type TaskManagerInjected } from './TaskManagerPage.tsx'
import type { TaskDetailInjected } from './TaskDetail.tsx'
import type { CreateScheduleFromEditor } from './ScheduleEditor.tsx'
import { sessionLinkState } from './session-link.ts'
import { en, NS, zh, type ScheduleCatalogKey } from './locales.ts'
import { en as managerEn, zh as managerZh, type TaskManagerKey } from './task-manager-locales.ts'

export {
  AutomationRuleRegistry, type AutomationRuleDetailProps, type AutomationRuleFeed, type AutomationRuleRow, type AutomationRuleSource,
  type AutomationRuleProposalProps,
} from './automation-rules.ts'

const MANAGER_NS = 'schedule.manager'
/** Main panel id and sidebar entry of the Automations page. */
export const AUTOMATIONS_PANEL_ID = 'automations' as MainPanelId

function creatorCopy(dictionary: typeof managerZh) {
  return {
    title: dictionary['creator.heading'],
    description: dictionary['creator.description'],
    suggestions: ([['weekly', 'creator.weekly'], ['daily', 'creator.daily'], ['monthly', 'creator.monthly']] as const)
      .map(([id, label]) => ({
        id, label: dictionary[label], description: dictionary['creator.scheduleExample'], prompt: dictionary[label],
      })),
  }
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Holder of the rule provider that lists rule-based automations in the Automations page. */
    scheduleAutomationRules: AutomationRuleRegistry
    /** Open the scheduled automation creator without submitting an instruction or saving a schedule. */
    uiNewAutomation: () => boolean
  }
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Active Schedule catalog copy. */
    'schedule.catalog': ScheduleCatalogKey
    /** Host task management page and task tab copy. */
    'schedule.manager': TaskManagerKey
  }
}

/** Required services for catalogs, ambient Session marks, the right Sidebar, Remote queries, and original-Session navigation. */
export const inject = [
  'slots', 'locale', 'layout', 'breadcrumbs', 'remote', 'remote.schedule', 'conversation', 'uiConversation', 'uiWorkspace',
  'sessions', 'workspaces', 'sidebarRightTabs', 'sidebarRight',
]

/**
 * Register the Host task page with its sidebar entry, the Session-header reminder catalog, the
 * right-Sidebar page that shows one task's detail, and the transcript card of
 * one created task.
 * @param ctx - browser services used by these contributions.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-schedule: dictionaries')
  ctx.effect(() => ctx.locale.register(MANAGER_NS, { zh: managerZh, en: managerEn }), 'ui-schedule: manager dictionaries')
  const t = ctx.locale.bind(MANAGER_NS)
  const openScheduleCreator = (): boolean => {
    if (ctx.sessions.list.getSnapshot().phase !== 'ready' || ctx.workspaces.list.getSnapshot().phase !== 'ready') return false
    ctx.uiWorkspace.startSession(undefined, {
      fresh: true,
      agentPreset: 'automation-schedule',
      emptyHero: { en: creatorCopy(managerEn), zh: creatorCopy(managerZh) },
      source: {
        id: AUTOMATIONS_PANEL_ID, label: t('panel'), restore: () => { ctx.layout.selectPanel(AUTOMATIONS_PANEL_ID) },
      },
      label: t('empty.action'),
    })
    return true
  }
  ctx.effect(() => ctx.provide('uiNewAutomation', openScheduleCreator), 'ui-schedule: new automation command')
  // Built at apply's top level, as the right-Sidebar tab registry is: a registry
  // other plugins register into cannot be hosted by an effect-internal scope.
  const rules = new AutomationRuleRegistry()
  const disposeRules = ctx.reflect.provide('scheduleAutomationRules', rules)
  ctx.effect(() => () => { void disposeRules() }, 'ui-schedule: rule registry')
  const manager: CatalogInjected<ScheduleCatalogEntry> = createCatalogSource<ScheduleCatalogEntry>({
    list: () => ctx.remote.schedule.catalog(),
    remove: async (id) => {
      const record = manager.hooks.catalog.getSnapshot().records.find(item => item.id === id)
      if (record === undefined) return { ok: true, value: { id, deleted: false, code: 'schedule_not_found' } }
      return ctx.remote.schedule.delete({ sessionId: record.sessionId, id })
    },
    subscribeChanged: listener => ctx.remote.$on('schedule/changed', listener),
    subscribeReset: listener => ctx.on('connection/reset', listener),
  })
  // One outcome store behind one `shell.overlay` entry announces every deletion
  // this plugin's surfaces settle, so the notice outlives the panel, popover, or
  // tab the deletion started in.
  const deleteToast = createDeleteToastSource()
  const reportedDelete = (onDelete: (id: ScheduleId) => Promise<CatalogDeleteOutcome>) =>
    async (id: ScheduleId): Promise<CatalogDeleteOutcome> => {
      const outcome = await onDelete(id)
      deleteToast.report(outcome)
      return outcome
    }
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'schedule.delete-toast', locale: MANAGER_NS,
    inject: () => ({ hooks: deleteToast.hooks, dismiss: deleteToast.dismiss }),
  }, ScheduleDeleteToast))
  /**
   * Forward one compare-and-update request, which may replace the task name,
   * the instruction, and/or the timing, and refresh the authoritative catalog
   * after an accepted or stale outcome.
   * @param request - complete expected record with the optional content and timing change.
   * @returns the original Remote mutation result.
   */
  const updateTask = async (request: ScheduleUpdateRequest) => {
    const result = await ctx.remote.schedule.update(request)
    if (result.ok && ('record' in result.value || result.value.code === 'schedule_conflict'
      || result.value.code === 'schedule_ended' || result.value.code === 'schedule_not_found')) {
      // The write is in, so this readback must not join a read that was sent
      // before it: naming every request seen so far makes the source issue a new
      // one, the way the post-deletion readback supersedes.
      await manager.onRetry(manager.hooks.catalog.getSnapshot().readRequest)
    }
    return result
  }
  const loadHistory = (request: ScheduleDeliveryHistoryRequest) => ctx.remote.schedule.history(request)
  const createSchedule: CreateScheduleFromEditor = async (schedule, sessionId) => {
    // One reminder has one work Session: saving the same reminder again continues it.
    const target = sessionId ?? (await ctx.sessions.forWork({
      kind: 'automation',
      ref: JSON.stringify(['schedule', ctx.uiWorkspace.spaceScope.getSnapshot().activeSpaceId ?? null,
        schedule.title, schedule.prompt]),
      title: schedule.title,
    })).sessionId
    try {
      const result = await ctx.remote.schedule.createFromForm({ sessionId: target, schedule })
      if (result.ok) return { record: result.value }
      const code = result.error.code
      if (code === 'gateway/bad-request') return { code: 'invalid', sessionId: target }
      if (code === 'schedule/form-unavailable') return { code: 'unavailable' }
      return { code: 'unconfirmed', sessionId: target }
    } finally {
      await manager.onRetry(manager.hooks.catalog.getSnapshot().readRequest)
    }
  }
  const openSession = (id: SessionId): void => {
    if (sessionLinkState(id, ctx.sessions.list.getSnapshot(), ctx.workspaces.list.getSnapshot()) === 'available') {
      ctx.uiWorkspace.openSession(id)
    }
  }
  const detail: TaskDetailInjected & ScheduleTaskCatalogInjected = {
    hooks: manager.hooks,
    onDelete: reportedDelete(manager.onDelete),
    onRetry: manager.onRetry,
    onUpdateTiming: updateTask,
    loadHistory,
    onOpenSession: openSession,
    onRunNow: async (task) => {
      try {
        const result = await ctx.remote.schedule.runNow({
          id: task.id,
          sessionId: task.sessionId,
          requestId: randomUUID(),
          ...(task.manualRun === undefined ? {} : { expectedRunId: task.manualRun.requestId }),
        })
        return result.ok ? result.value.state : 'unconfirmed'
      } catch {
        return 'unconfirmed'
      } finally {
        await manager.onRetry(manager.hooks.catalog.getSnapshot().readRequest)
      }
    },
  }
  // The Sidebar persists a tab's layout record and not its navigation
  // parameters, so this page type keeps the task it last showed per Session and
  // tab id. That Session's committed tab ids bound every write, so a closed tab
  // leaves no entry behind.
  const taskBindings = new TaskTabBindings(
    sessionId => ctx.sidebarRight.tabsIn(sessionId).map(tab => tab.id),
  )
  ctx.effect(() => ctx.sidebarRightTabs.register(scheduleTaskDefinition(t)), 'ui-schedule: task tab type')
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab',
    key: SCHEDULE_TASK_ID,
    locale: MANAGER_NS,
    inject: (): ScheduleTaskTabInjected => ({ ...detail, taskBindings }),
  }, ScheduleTaskTab))
  ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab.title',
    key: SCHEDULE_TASK_ID,
    locale: MANAGER_NS,
    inject: (): ScheduleTaskCatalogInjected & ScheduleTaskBindingInjected => ({ hooks: detail.hooks, taskBindings }),
  }, ScheduleTaskTabTitle))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: AUTOMATIONS_PANEL_ID,
    locale: MANAGER_NS,
    inject: (): TaskManagerInjected => ({
      ...detail,
      rules,
      onCreateSchedule: createSchedule,
      onSetScheduleTrashed: async (task, trashed) => {
        try {
          const result = await ctx.remote.schedule.setTrashed({ sessionId: task.sessionId, id: task.id, trashed })
          return result.ok && result.value.stored
        } finally {
          await manager.onRetry(manager.hooks.catalog.getSnapshot().readRequest)
        }
      },
      onSetSchedulePaused: async (task, paused) => {
        try {
          const result = await ctx.remote.schedule.setPaused({ sessionId: task.sessionId, id: task.id, paused })
          await manager.onRetry(manager.hooks.catalog.getSnapshot().readRequest)
          if (!result.ok) return t('catalog.scheduleUpdateFailed')
          if (result.value.changed) return null
          return result.value.code === 'schedule_ended' ? t('catalog.scheduleEnded') : t('catalog.scheduleUpdateFailed')
        } catch {
          await manager.onRetry(manager.hooks.catalog.getSnapshot().readRequest)
          return t('catalog.scheduleUpdateFailed')
        }
      },
      onNewTask: openScheduleCreator,
    }),
  }, TaskManagerPage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: AUTOMATIONS_PANEL_ID, order: 40, locale: MANAGER_NS, label: () => t('panel'),
  }, AutomationsIcon))
  const crumbs = createSnapshotStore([{ id: AUTOMATIONS_PANEL_ID as string, label: t('panel') }])
  ctx.effect(() => {
    const stop = ctx.locale.subscribe(() => { crumbs.set([{ id: AUTOMATIONS_PANEL_ID, label: t('panel') }]) })
    const unregister = ctx.breadcrumbs.register(AUTOMATIONS_PANEL_ID, crumbs)
    return () => { stop(); unregister() }
  }, 'ui-schedule: breadcrumbs')
  // The created task is a Turn-level element, not a Tool-group row: the Turn
  // Definition publishes the settled result and this tail list entry renders
  // the card beneath the closing prose.
  ctx.uiConversation.events.register(scheduleTurnDefinition)
  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail',
    id: 'schedule-created',
    order: 20,
    locale: MANAGER_NS,
    inject: (sessionId: SessionId): ScheduleTurnCardInjected => ({
      hooks: { catalog: manager.hooks.catalog },
      onRetry: manager.onRetry,
      decideProposal: async (id, decision) => {
        const proposal = { sessionId, id, reviewRequired: true } as const
        try {
          if (decision === 'enable') {
            const result = await ctx.remote.schedule.setPaused({ ...proposal, paused: false })
            return result.ok && result.value.changed
          }
          const result = await ctx.remote.schedule.setTrashed({ ...proposal, trashed: true })
          return result.ok && result.value.stored
        } finally {
          await manager.onRetry(manager.hooks.catalog.getSnapshot().readRequest)
        }
      },
      openTaskDetail: (id) => {
        ctx.sidebarRight.openTab(SCHEDULE_TASK_KIND, { params: { sessionId, id } })
      },
    }),
  }, ScheduleTurnCard))
  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail',
    id: 'automation-rule-proposal',
    order: 21,
    inject: () => ({ hooks: { ruleProvider: rules } }),
  }, RuleProposalTurn))
  // The Session header keeps one per-Session source: it lists the open
  // Session's active tasks and starts only while that header is mounted. The
  // Sidebar row seats read the shared `manager` catalog instead, so every
  // visible row projects one Host query rather than issuing its own.
  const createSource: SessionScheduleSourceFactory = sessionId =>
    createSessionScheduleSource(ctx, sessionId)
  ctx.slots.inject(
    'conversation.session.header.utilities',
    () => ctx.slots.register({
      name: 'conversation.session.header.utilities',
      id: 'schedule-catalog',
      // Sits left of the overflow menu (order 0) and right of the header's
      // leading utilities (order -10), matching the shipped mock.
      order: -5,
      locale: NS,
      inject: (sessionId) => {
        const source = createSource(sessionId)
        return {
          ...source,
          // The header's deletions settle through the same app-wide toast as the
          // Tasks page and the task tab.
          onDelete: reportedDelete(source.onDelete),
          openTaskDetail: (id: ScheduleId) => {
            ctx.sidebarRight.openTab(SCHEDULE_TASK_KIND, { params: { sessionId, id } })
          },
        }
      },
    }, ScheduleCatalogAction),
  )
  ctx.slots.inject('sidebar.session.row.leading', () => ctx.slots.register({
    name: 'sidebar.session.row.leading',
    id: 'schedule-mark',
    order: 10,
    locale: NS,
    inject: () => ({ hooks: { catalog: manager.hooks.catalog } }),
  }, SessionScheduleMark))
  ctx.slots.inject('sidebar.session.row.hover', () => ctx.slots.register({
    name: 'sidebar.session.row.hover',
    id: 'schedule-tasks',
    order: 10,
    locale: NS,
    inject: () => ({ hooks: { catalog: manager.hooks.catalog } }),
  }, SessionScheduleHover))
}
