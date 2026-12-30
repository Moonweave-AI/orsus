/**
 * Browser half: fill the frame's right column with the panel, put its toggle in
 * the window's top-right corner, and own the seats a tab type registers into.
 *
 * The panel seat draws one session-scoped store. The store is the layout's only source of truth; the docking
 * kit's pure planners compute every change and the store records them, one
 * history entry per intent.
 *
 * The frame is a base package and never injects this one. What it needs —
 * whether the panel is shown and whether it is expanded — arrives through its
 * own `ctx.layout` action face, reported by the seat.
 *
 * Tab types register in two stages: the type itself into `ctx.sidebarRightTabs`,
 * its body into the keyed `sidebar.right.pane.tab` seat under the same kind. The
 * guide registers through those stages unmodified, exactly as a type shipped
 * from another package does — `ui-sidebar-documentpreview` is the live proof.
 */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-shortcuts/client'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { AssistantLauncher, AssistantSidebar, type AssistantSidebarInjected } from './assistant.tsx'
import { observeSidebarFocus } from './focus.ts'
import { registerSidebarShortcuts } from './shortcuts.ts'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-resources/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-session/client'
import type { WorkspaceId } from '@moonweaveai/orsus-api-workspace-controller/client'
import type { WorkspaceSpaceScope, WorkspaceSpaceScopeRegistry } from '@moonweaveai/orsus-client-ui-workspace/client'
import type { ILayout } from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-conversation/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {} from './contract/slots.ts'
import { GuideBody, type GuideInjected } from './tabs/guide/GuideBody.tsx'
import { GuideTitle } from './tabs/guide/GuideTitle.tsx'
import { RightbarSeat, type SidebarRightInjected } from './shell/SidebarRight.tsx'
import { SidebarRightChrome, type SidebarRightChromeInjected } from './shell/SidebarRightChrome.tsx'
import { closeWithPaneFocus, openWithPaneFocus } from './shell/close-focus.ts'
import { RightbarRoot, type RightbarRootInjected } from './shell/RightbarRoot.tsx'
import { SidebarSessionViews } from './session-views.ts'
import { createSidebarRightController, type SidebarRightController } from './service.ts'
import { SidebarRightTabRegistry } from './tab-registry.ts'
import { createSidebarRightStore } from './stores.ts'
import { createDockClaim } from './dock-claim.ts'
import { en, zh } from './locales.ts'
import { GUIDE_ID, guideDefinition } from './tabs/guide/definition.ts'
import { guideTabInfoFactory, tabInfoFactory } from './tab-info.ts'
import type { TabId } from '@moonweaveai/orsus-client-ui-dockkit'
import { defaultSeed } from './contract/seed.ts'
import type { CliWorkersService } from './contract/workers.ts'

export type {
  CliWorkerAgent, CliWorkerApproval,
  CliWorkerRun, CliWorkerRunStatus, CliWorkersService, CliWorkersSnapshot,
} from './contract/workers.ts'

export type { SidebarRightTarget } from './focus.ts'
export type { RightbarSeatProps, SidebarRightInjected, SidebarRightPresentation } from './shell/SidebarRight.tsx'
export type { SidebarRightChromeInjected, SidebarRightChromeProps } from './shell/SidebarRightChrome.tsx'
export type { GuideBodyProps, GuideInjected } from './tabs/guide/GuideBody.tsx'
export type { SidebarRightState, SurfaceState } from './stores.ts'
export type {
  ISidebarRight, SidebarRightOpenResourceOptions, SidebarRightOpenTabOptions,
  SidebarRightPlacement, SidebarRightCloseHandler, SurfaceActions,
} from './service.ts'
export type {
  SidebarRightGuideBox, SidebarRightGuideEntry, SidebarRightTabClaim, SidebarRightTabDefinition,
  SidebarRightTabPriority,
} from './tab-registry.ts'
export type {
  SidebarRightTabInfo, SidebarRightTabInjected, UseSidebarRightTabInfo, SidebarRightTabActions,
  SidebarRightTabMenuOwnerProps, SidebarRightTabNavigation, SidebarRightTabPlacement, SidebarRightGuideEntryOwnerProps,
} from './contract/slots.ts'
export type {
  SidebarRightNavigationParams, SidebarRightResourceParams, SidebarRightResourceParamsMap,
  SidebarRightTabParams, SidebarRightTabParamsFor, SidebarRightTabParamsMap,
} from './contract/params.ts'
// The layout ids and rectangle the navigation face takes, so a caller needs no import from the kit.
export type { FloatRect, PaneId, TabId, TabRecord } from '@moonweaveai/orsus-client-ui-dockkit'
export type { PinResource, SidebarRightNavigator, TabOccurrence, SidebarRightOccurrenceId } from './tab-domain.ts'
export type { SidebarRightKey } from './locales.ts'
export type { OpenContentIntent } from './stores.ts'
export type { SidebarRightOpenTab } from './tab-inventory.ts'

/** This package's copy namespace. */
const NS = 'sidebarRight'

/** Required browser services: the slot registry, the frame's panel actions, copy, and the resource model. */
export const inject = ['slots', 'layout', 'rightPanel', 'locale', 'resources', 'sessions', 'workspaces', 'uiSession', 'shortcuts',
  'conversation', 'uiConversation', 'uiWorkspace']

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * Prepare a selected assistant Session before revealing its composer; rejection preserves the previous selection.
     * @param sessionId - existing or newly created Session selected by the assistant owner.
     * @mode serial
     */
    'sidebar-right/assistant-selecting'(sessionId: SessionId): Promise<void> | void
  }
  interface Context {
    /** Right-Sidebar navigation and presentation face. */
    sidebarRight: SidebarRightController
    /** Right-Sidebar tab-type registry (stage one of a tab type's registration). */
    sidebarRightTabs: SidebarRightTabRegistry
    /** Live CLI worker fleet state and actions when the worker plugin is active. */
    cliWorkers?: CliWorkersService
  }
}

const UNSCOPED_SPACE_KEY = '__unscoped__'
const EMPTY_SPACE_SCOPE: WorkspaceSpaceScope = Object.freeze({
  activeSpaceId: null,
  activeSpaceTitle: null,
  primarySpaceId: null,
  allowedWorkspaceIds: new Set<WorkspaceId>(),
  foreignWorkspaceIds: new Set<WorkspaceId>(),
  boundSessionIds: new Set<SessionId>(),
  foreignSessionIds: new Set<SessionId>(),
  defaultWorkspaceId: null,
})

function spaceKeyOf(spaceId: string | null): string {
  return spaceId ?? UNSCOPED_SPACE_KEY
}

type SessionsListSnapshot = ReturnType<ClientContext['sessions']['list']['getSnapshot']>
type WorkspacesListSnapshot = ReturnType<ClientContext['workspaces']['list']['getSnapshot']>

function readSessionsList(ctx: ClientContext): SessionsListSnapshot | undefined {
  const list = (ctx.sessions as { readonly list?: { getSnapshot(): SessionsListSnapshot | undefined } }).list
  return list?.getSnapshot()
}

function readSessionsById(list: SessionsListSnapshot): SessionsListSnapshot['byId'] | undefined {
  return (list as { readonly byId?: SessionsListSnapshot['byId'] }).byId
}

function readWorkspacesSnapshot(ctx: ClientContext): {
  readonly items: WorkspacesListSnapshot['items']
  readonly archivedSessionIds: WorkspacesListSnapshot['archivedSessionIds']
} {
  const list = (ctx.workspaces as {
    readonly list?: { getSnapshot(): Partial<WorkspacesListSnapshot> | undefined }
  }).list
  const snapshot = list?.getSnapshot()
  return {
    items: snapshot?.items ?? [],
    archivedSessionIds: snapshot?.archivedSessionIds ?? [],
  }
}

function getSpaceScopeRegistry(ctx: ClientContext): WorkspaceSpaceScopeRegistry | undefined {
  return (ctx.uiWorkspace as { readonly spaceScope?: WorkspaceSpaceScopeRegistry }).spaceScope
}

function isSessionAdmittedInActiveSpace(
  ctx: ClientContext,
  spaceScope: WorkspaceSpaceScopeRegistry | undefined,
  sessionId: SessionId,
  includeResident = false,
): boolean {
  const resident = sessionId.startsWith('resident-')
  if (resident && (!includeResident || spaceScope?.getSnapshot().activeSpaceId == null)) return false
  if (spaceScope === undefined) return true
  const list = readSessionsList(ctx)
  if (list === undefined) return !resident
  return spaceScope.isSessionAdmitted(
    sessionId,
    list,
    readWorkspacesSnapshot(ctx).items,
    includeResident,
  )
}

function resolveScopedTargetWorkspaceId(
  ctx: ClientContext,
  spaceScope: WorkspaceSpaceScopeRegistry | undefined,
  preferredWorkspaceId?: WorkspaceId,
): WorkspaceId | undefined {
  const allWorkspaces = readWorkspacesSnapshot(ctx).items
  const scope = spaceScope?.getSnapshot() ?? EMPTY_SPACE_SCOPE
  const allowed = spaceScope === undefined ? allWorkspaces : spaceScope.filterWorkspaces(allWorkspaces)
  if (preferredWorkspaceId !== undefined) {
    if (scope.activeSpaceId === null || allowed.some(item => item.workspaceId === preferredWorkspaceId)) {
      return preferredWorkspaceId
    }
  }
  if (scope.activeSpaceId !== null) {
    return scope.defaultWorkspaceId ?? allowed[0]?.workspaceId
  }
  return allowed[0]?.workspaceId
}

function findReusableBlankSession(
  ctx: ClientContext,
  spaceScope: WorkspaceSpaceScopeRegistry | undefined,
  workspaceId: WorkspaceId | undefined,
): SessionId | undefined {
  const rawList = readSessionsList(ctx)
  const byId = rawList === undefined ? undefined : readSessionsById(rawList)
  if (rawList === undefined || byId === undefined) return undefined
  const workspaceSnapshot = readWorkspacesSnapshot(ctx)
  const allWorkspaces = workspaceSnapshot.items
  const archived = new Set(workspaceSnapshot.archivedSessionIds)
  const scope = spaceScope?.getSnapshot() ?? EMPTY_SPACE_SCOPE
  const scopedWorkspaces = spaceScope === undefined
    ? allWorkspaces
    : spaceScope.filterWorkspaces(allWorkspaces)
  const targetWorkspace = workspaceId === undefined
    ? undefined
    : scopedWorkspaces.find(item => item.workspaceId === workspaceId)
  if (scope.activeSpaceId !== null && targetWorkspace === undefined && scopedWorkspaces.length === 0) {
    return undefined
  }
  const allowedWorkspaceIds = new Set(scopedWorkspaces.map(item => item.workspaceId))
  for (const id of rawList.ids) {
    if (id.startsWith('resident-') || archived.has(id) || scope.foreignSessionIds.has(id)) continue
    const summary = byId[id]
    if (summary === undefined || !summary.blank || summary.origin === 'subagent' || summary.running) continue
    if (targetWorkspace !== undefined) {
      if (targetWorkspace.sessionIds.includes(id) || summary.cwd === targetWorkspace.path) return id
      continue
    }
    if (scope.activeSpaceId === null) return id
    if (scope.boundSessionIds.has(id)) return id
    const ownerWs = allWorkspaces.find(ws => ws.sessionIds.includes(id) || (summary.cwd !== undefined && summary.cwd === ws.path))
    if (ownerWs !== undefined && allowedWorkspaceIds.has(ownerWs.workspaceId)) return id
  }
  return undefined
}

/**
 * Client plugin body: provide the registry and the navigation face, register the
 * panel seat and the rail seat over one store with their extension children, and
 * register the guide type through the same public two-stage path any other type
 * uses.
 * @param ctx - client root context carrying the slot registry, the frame's face, and copy.
 */
export function apply(ctx: ClientContext): void {
  // The registry and the face it backs are built here, at apply's top level,
  // and never inside an effect. A registry other packages register into cannot
  // have an effect-internal scope as its host: `register()` adds an effect to
  // this fiber, and doing that from another plugin's apply while the effect is
  // still the active scope stalls browser boot with no error at all. The
  // template this follows (ui-conversation's definition registry) is built at
  // its own apply top level for the same reason.
  const t = ctx.locale.bind(NS)
  const tabs = new SidebarRightTabRegistry(ctx)
  const views = new SidebarSessionViews(ctx.sessions)
  const assistantViews = new SidebarSessionViews(ctx.sessions)
  const layout: ILayout = ctx.layout
  const spaceScope = getSpaceScopeRegistry(ctx)
  const fallbackSpaceScope = createSnapshotStore<WorkspaceSpaceScope>(EMPTY_SPACE_SCOPE)
  const spaceScopeObservable = spaceScope ?? fallbackSpaceScope
  const assistantBySpace = new Map<string, SessionId>()
  const assistant = createSnapshotStore<{ open: boolean; sessionId?: SessionId }>({ open: false })
  const assistantWide = createSnapshotStore<boolean>(false)
  const toolSession = createSnapshotStore<{ sessionId?: SessionId }>({})
  let activeSpaceKey = spaceKeyOf(spaceScopeObservable.getSnapshot().activeSpaceId)
  let onSelectionChangeCancel: (() => void) | undefined
  ctx.effect(() => {
    const current = ctx.uiSession.adapter.current
    let mainSelection = current.getSnapshot().key
    const sync = (): void => {
      const toolId = toolSession.getSnapshot().sessionId
      if (toolId !== undefined) {
        const admittedTool = isSessionAdmittedInActiveSpace(ctx, spaceScope, toolId, true)
          ? toolId
          : undefined
        views.select(admittedTool)
      } else {
        const mainId = current.getSnapshot().key as SessionId | undefined
        const admittedMain = mainId !== undefined && isSessionAdmittedInActiveSpace(ctx, spaceScope, mainId)
          ? mainId
          : undefined
        views.select(admittedMain)
      }
      const assistantState = assistant.getSnapshot()
      if (assistantState.open && assistantState.sessionId !== undefined) {
        const admittedAssistant = isSessionAdmittedInActiveSpace(ctx, spaceScope, assistantState.sessionId)
          ? assistantState.sessionId
          : undefined
        assistantViews.select(admittedAssistant)
      } else {
        assistantViews.select(undefined)
      }
    }
    const selectMain = (): void => {
      const selected = current.getSnapshot().key
      if (selected !== mainSelection) {
        mainSelection = selected
        onSelectionChangeCancel?.()
        if (toolSession.getSnapshot().sessionId !== undefined) toolSession.set({})
      }
      sync()
    }
    const handleSpaceChange = (): void => {
      const nextKey = spaceKeyOf(spaceScopeObservable.getSnapshot().activeSpaceId)
      if (nextKey === activeSpaceKey) {
        sync()
        return
      }
      activeSpaceKey = nextKey
      onSelectionChangeCancel?.()
      toolSession.set({})
      const previousState = assistant.getSnapshot()
      const remembered = assistantBySpace.get(nextKey)
      const admittedRemembered = remembered !== undefined && isSessionAdmittedInActiveSpace(ctx, spaceScope, remembered)
        ? remembered
        : undefined
      if (remembered !== undefined && admittedRemembered === undefined) {
        assistantBySpace.delete(nextKey)
      }
      if (admittedRemembered !== undefined) {
        assistant.set({ open: previousState.open, sessionId: admittedRemembered })
      } else {
        assistantWide.set(false)
        assistant.set({ open: false })
        views.select(undefined)
      }
      sync()
    }
    const disposers = [
      current.subscribe(selectMain),
      layout.panelInfo.subscribe(sync),
      assistant.subscribe(sync),
      toolSession.subscribe(sync),
      spaceScopeObservable.subscribe(handleSpaceChange),
      ctx.sessions.list.subscribe(sync),
      ctx.workspaces.list.subscribe(sync),
    ]
    sync()
    return () => {
      for (const dispose of disposers) dispose()
      views.dispose()
      assistantViews.dispose()
    }
  }, 'ui-sidebar-right: retained Session views')
  const expandedState = createSnapshotStore<boolean>(false)
  const { controller, adopt, forget, show, measure } = createSidebarRightController(
    tabs,
    (address, signal) => { ctx.resources.pin(address, signal) },
    {
      openWithFocus: (sessionId, open) => { openWithPaneFocus(document, sessionId, open) },
      closeWithFocus: (sessionId, paneId, close) => { closeWithPaneFocus(document, sessionId, paneId, close) },
      resolveOrCreateSession: () => resolveOrCreateSidebarSession(ctx, spaceScope),
    },
    () => {
      const next = controller.isExpanded()
      if (expandedState.getSnapshot() !== next) expandedState.set(next)
    },
  )
  // Scope the workspace right sidebar strictly to workspace routes (activePanelId === null)
  // and yield while the independent Assistant sidebar is open.
  ctx.effect(() => {
    const sync = (): void => {
      const onPage = layout.panelInfo.getSnapshot().activePanelId !== null
      const assistantOpen = assistant.getSnapshot().open
      if (onPage || assistantOpen) {
        show(undefined)
        return
      }
      const selected = views.source.getSnapshot().find(view => view.selected)
      show(selected?.sessionId)
    }
    const unsubscribeViews = views.source.subscribe(sync)
    const unsubscribePanel = layout.panelInfo.subscribe(sync)
    const unsubscribeAssistant = assistant.subscribe(sync)
    sync()
    return () => {
      unsubscribeViews()
      unsubscribePanel()
      unsubscribeAssistant()
      show(undefined)
    }
  }, 'ui-sidebar-right: on-screen Session')
  const disposeRegistry = ctx.reflect.provide('sidebarRightTabs', tabs)
  const disposeService = ctx.reflect.provide('sidebarRight', controller)
  // Registered first, so it tears down last: the faces outlive every seat and
  // type that reaches for them. provide()'s disposer settles asynchronously;
  // teardown is synchronous fire-and-forget, matching ui-layout's root entry.
  // Unloading aborts every tab occurrence, which releases every pin.
  ctx.effect(() => () => {
    controller.tabDomain.dispose()
    void disposeService()
    void disposeRegistry()
  }, 'ui-sidebar-right: service faces')

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-sidebar-right: dictionaries')
  ctx.effect(() => registerSidebarShortcuts(ctx.shortcuts, controller, t, () => {
    void ctx.shortcuts.closeWindow().catch((error: unknown) => { console.error('Window close failed', error) })
  }), 'ui-sidebar-right: shortcuts')
  if (typeof document !== 'undefined') ctx.effect(() => observeSidebarFocus(document), 'ui-sidebar-right: focus')

  ctx.effect(() => {
    const handle = createSidebarRightStore(() => defaultSeed(tabs))
    // Each Session Context generation owns one Store. Background tab actions
    // use the latest adoption for that Session.
    const adoptions = new Map<SessionId, () => void>()
    const adoptedActions = new Map<SessionId, ReturnType<typeof handle.create>['actions']>()
    let pendingExpandSession: SessionId | undefined
    let pendingTabOpen: { readonly sessionId: SessionId; readonly open: () => void } | undefined
    let pendingAdmission: { readonly sessionId: SessionId; readonly open: () => void } | undefined
    let workspacePresentation: {
      readonly sessionId?: SessionId
      readonly shown: boolean
      readonly wide: boolean
    } = { shown: false, wide: false }
    const closeAssistant = (): void => {
      const current = assistant.getSnapshot()
      if (!current.open) return
      assistantWide.set(false)
      assistant.set({ ...current, open: false })
    }
    const toggleAssistantWide = (): void => {
      if (!assistant.getSnapshot().open) return
      assistantWide.set(!assistantWide.getSnapshot())
    }
    const commitPendingOpen = (sessionId: SessionId): void => {
      if (pendingExpandSession === sessionId) {
        pendingExpandSession = undefined
        adoptedActions.get(sessionId)?.setExpanded(sessionId, true)
      }
      if (pendingTabOpen?.sessionId === sessionId && controller.mounted.getSnapshot() === sessionId) {
        const pending = pendingTabOpen
        pendingTabOpen = undefined
        pending.open()
      }
    }
    const store: typeof handle = {
      ...handle,
      create: (scopeKey) => {
        const instance = handle.create(scopeKey)
        if (scopeKey !== undefined) {
          const sessionId = scopeKey as SessionId
          adoptions.get(sessionId)?.()
          adoptions.set(sessionId, adopt(sessionId, instance))
          adoptedActions.set(sessionId, instance.actions)
        }
        return { ...instance, clearPersisted() {
          instance.clearPersisted()
          if (scopeKey !== undefined) forget(scopeKey as SessionId)
        } }
      },
    }
    const dock = createDockClaim(ctx.rightPanel, (sessionId) => {
      if (assistant.getSnapshot().open) {
        closeAssistant()
        return
      }
      adoptedActions.get(sessionId)?.setExpanded(sessionId, false)
    })
    let lastReported: { readonly shown: boolean; readonly wide: boolean } | undefined
    const reconcilePresentation = (fromSeat = false): void => {
      const assistantState = assistant.getSnapshot()
      if (assistantState.open && assistantState.sessionId !== undefined) {
        const wide = assistantWide.getSnapshot()
        if (lastReported?.shown !== true || lastReported.wide !== wide) {
          lastReported = { shown: true, wide }
          layout.openRightbar(wide)
        }
        dock.report(assistantState.sessionId)
        return
      }
      if (layout.panelInfo.getSnapshot().activePanelId !== null) {
        if (lastReported?.shown === true || (fromSeat && lastReported === undefined)) {
          lastReported = { shown: false, wide: false }
          layout.closeRightbar()
        }
        dock.report(undefined)
        return
      }
      const mountedId = controller.mounted.getSnapshot()
      if (workspacePresentation.shown && workspacePresentation.sessionId !== undefined && workspacePresentation.sessionId === mountedId) {
        const wide = workspacePresentation.wide
        if (lastReported?.shown !== true || lastReported.wide !== wide) {
          lastReported = { shown: true, wide }
          layout.openRightbar(wide)
        }
        dock.report(workspacePresentation.sessionId)
        return
      }
      if (lastReported?.shown === true || (fromSeat && lastReported === undefined)) {
        lastReported = { shown: false, wide: false }
        layout.closeRightbar()
      }
      dock.report(undefined)
    }
    const unsubscribePresentation = [
      assistant.subscribe(() => { reconcilePresentation() }),
      assistantWide.subscribe(() => { reconcilePresentation() }),
      layout.panelInfo.subscribe(() => { reconcilePresentation() }),
      controller.mounted.subscribe(() => { reconcilePresentation() }),
    ]
    const injected: Omit<SidebarRightInjected,
      'syncPresentation' | 'keyedHooks' | 'occurrence' | 'closeTab' | 'focusTab' | 'measureRoom' | 'commitAssistantOpen'> = {
      splitPane: (paneId) => { controller.split(paneId) },
      toggleFullscreen: () => { const target = controller.commandTarget(); if (target !== undefined) controller.toggleFullscreen(target) },
      openTab: (kind, options) => { controller.openTab(kind, options) },
      openTool: (kind, split, paneId) => { controller.openTool(kind, split, paneId) },
      attachWindow: child => ctx.shortcuts.attachWindow(child),
      hooks: {
        shortcuts: ctx.shortcuts.catalog,
        tabTypes: { subscribe: listener => tabs.subscribe(listener), getSnapshot: () => tabs.entries() },
      },
    }

    const lifetime = new AbortController()
    let workspaceSelection = 0
    let opening: Promise<SessionId | undefined> | undefined
    let openingTarget: SessionId | undefined
    onSelectionChangeCancel = () => {
      workspaceSelection++
      opening = undefined
      openingTarget = undefined
      pendingExpandSession = undefined
      pendingTabOpen = undefined
      pendingAdmission = undefined
    }

    const disposeTypes = [tabs.register(guideDefinition(t))]
    const disposeSeat = ctx.slots.inject('rightbar', function* () {
      yield ctx.slots.register({
        name: 'rightbar',
        children: {
          'rightbar.session': { kind: 'single', scope: 'session' },
          'rightbar.assistant': { kind: 'single', scope: 'session' },
        },
        inject: (): RightbarRootInjected => ({
          hooks: { views: views.source, assistantViews: assistantViews.source, assistant },
          mountView: reference => views.mount(reference),
          mountAssistantView: reference => assistantViews.mount(reference),
        }),
      }, RightbarRoot)
      yield ctx.slots.register({
        name: 'rightbar.session',
        locale: NS,
        children: {
          'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session', inject: { hooks: { tabInfo: tabInfoFactory } } },
          'sidebar.right.pane.tab.title': { kind: 'keyed', scope: 'session', inject: { hooks: { tabInfo: tabInfoFactory } } },
          'sidebar.right.pane.tab.context': { kind: 'keyed', scope: 'session', inject: { hooks: { tabInfo: tabInfoFactory } } },
          'sidebar.right.tab.menu.item': { kind: 'list', scope: 'session' },
        },
        store,
        inject: (sessionId): SidebarRightInjected => ({
          ...injected,
          syncPresentation: ({ shown, wide }) => {
            const selected = controller.mounted.getSnapshot()
            if (selected !== sessionId && (selected !== undefined || shown)) return
            workspacePresentation = shown ? { sessionId, shown: true, wide } : { shown: false, wide: false }
            reconcilePresentation(true)
          },
          commitAssistantOpen: () => { commitPendingOpen(sessionId) },
          measureRoom: (canSplitPane) => { measure(sessionId, canSplitPane) },
          closeTab: (tabId) => {
            try { controller.closeIn(sessionId, tabId) }
            catch (error) { console.error('Sidebar tab close failed:', error) }
          },
          focusTab: (tabId) => { controller.focusIn(sessionId, tabId) },
          keyedHooks: { tabNavigation: key => controller.tabDomain.occurrence(sessionId, { id: key as TabId }).navigation },
          occurrence: tab => controller.tabDomain.occurrence(sessionId, tab),
        }),
      }, RightbarSeat)
      yield ctx.slots.register({
        name: 'rightbar.assistant',
        locale: NS,
        inject: (previousId: SessionId): AssistantSidebarInjected => ({
          hooks: {
            assistantHierarchy: ctx.uiWorkspace.sessionHierarchy,
            assistantSpaceScope: spaceScopeObservable,
            assistantWide,
          },
          ...(spaceScope === undefined
            ? {}
            : {
              isSessionAdmitted: (id, catalog, workspaces) => spaceScope.isSessionAdmitted(id, catalog, workspaces),
            }),
          selectSession: (sessionId: SessionId) => controller.openAssistant(sessionId),
          closeAssistant,
          toggleWide: toggleAssistantWide,
          openWorkspace: async (workspaceId, prepare) => {
            const selection = ++workspaceSelection
            const requestSpaceKey = activeSpaceKey
            const targetWorkspaceId = resolveScopedTargetWorkspaceId(ctx, spaceScope, workspaceId)
            if (targetWorkspaceId === undefined && spaceScopeObservable.getSnapshot().activeSpaceId !== null) return
            const effectiveWorkspaceId = targetWorkspaceId ?? workspaceId
            const reusable = findReusableBlankSession(ctx, spaceScope, effectiveWorkspaceId)
            const sessionId = reusable ?? await ctx.sessions.create({ workspaceId: effectiveWorkspaceId })
            const isCurrent = (): boolean => {
              const state = assistant.getSnapshot()
              return !lifetime.signal.aborted && selection === workspaceSelection
                && activeSpaceKey === requestSpaceKey
                && state.open && state.sessionId === previousId
            }
            if (!isCurrent()) return
            const reference = ctx.sessions.retain(sessionId, { source: 'sidebarView' })
            try {
              await ctx.serial('sidebar-right/assistant-selecting', sessionId)
              if (!isCurrent()) return
              prepare(sessionId)
              assistantBySpace.set(requestSpaceKey, sessionId)
              assistant.set({ open: true, sessionId })
            } finally {
              reference.release()
            }
          },
        }),
      }, AssistantSidebar)
    })
    // Persistent top-right chrome cluster in shell.overlay keeps the right-sidebar
    // toggle and its leading workbench triggers at invariant viewport coordinates.
    const toggleFromChrome = async (): Promise<void> => {
      if (layout.panelInfo.getSnapshot().activePanelId !== null) return
      if (assistant.getSnapshot().open) closeAssistant()
      pendingAdmission = undefined
      const selection = workspaceSelection
      const requestSpaceKey = activeSpaceKey
      const mountedId = controller.mounted.getSnapshot()
      if (mountedId !== undefined && adoptedActions.has(mountedId)) {
        controller.toggleExpanded()
        return
      }
      const sessionId = mountedId ?? await controller.resolveOrCreateSession()
      if (lifetime.signal.aborted || selection !== workspaceSelection || requestSpaceKey !== activeSpaceKey) return
      pendingExpandSession = sessionId
      views.select(sessionId)
      if (adoptedActions.has(sessionId)) {
        pendingExpandSession = undefined
        adoptedActions.get(sessionId)?.setExpanded(sessionId, true)
      }
    }
    const disposeChrome = ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay',
      id: 'sidebar.right.chrome',
      locale: NS,
      children: {
        'sidebar.right.chrome.leading': { kind: 'list', scope: 'root' },
      },
      inject: (): SidebarRightChromeInjected => ({
        toggleSidebar: toggleFromChrome,
        hooks: {
          expanded: expandedState,
          shortcuts: ctx.shortcuts.catalog,
        },
      }),
    }, SidebarRightChrome))
    // Stage two for the guide: it declares the chain child it hosts and reads
    // the registry's entry boxes, which an ordinary type has no reason to do.
    const guideInjected: GuideInjected = {
      hooks: {
        shortcuts: ctx.shortcuts.catalog,
        guideEntries: { subscribe: listener => tabs.subscribe(listener), getSnapshot: () => tabs.guide() },
      },
    }
    const disposeGuide = ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
      name: 'sidebar.right.pane.tab',
      key: GUIDE_ID,
      children: {
        'sidebar.right.tab.guide.entry': {
          kind: 'keyed', scope: 'session', inject: { hooks: { tabInfo: guideTabInfoFactory } },
        },
        'sidebar.right.tab.guide': {
          kind: 'chain', scope: 'session', inject: { hooks: { tabInfo: guideTabInfoFactory } },
        },
      },
      inject: () => guideInjected,
    }, GuideBody))
    const openAssistant = (requestedSessionId?: SessionId): Promise<SessionId | undefined> => {
      pendingTabOpen = undefined
      pendingAdmission = undefined
      if (opening !== undefined && openingTarget === requestedSessionId) return opening
      openingTarget = requestedSessionId
      const selection = ++workspaceSelection
      const requestSpaceKey = activeSpaceKey
      const isCurrent = (): boolean => !lifetime.signal.aborted && selection === workspaceSelection && activeSpaceKey === requestSpaceKey
      const operation = (async () => {
        if (requestedSessionId !== undefined && !isSessionAdmittedInActiveSpace(ctx, spaceScope, requestedSessionId)) {
          return undefined
        }
        const remembered = assistantBySpace.get(requestSpaceKey)
        const admittedRemembered = remembered !== undefined && isSessionAdmittedInActiveSpace(ctx, spaceScope, remembered)
          ? remembered
          : undefined
        const currentAssistantId = assistant.getSnapshot().sessionId
        const admittedAssistantId = currentAssistantId !== undefined
          && isSessionAdmittedInActiveSpace(ctx, spaceScope, currentAssistantId)
          ? currentAssistantId
          : undefined
        const currentId = ctx.uiSession.adapter.current.getSnapshot().key as SessionId | undefined
        const admittedCurrentId = currentId !== undefined && isSessionAdmittedInActiveSpace(ctx, spaceScope, currentId)
          ? currentId
          : undefined
        const currentWorkspaceId = admittedCurrentId === undefined
          ? undefined
          : ctx.workspaces.list.getSnapshot().items
            .find(workspace => workspace.sessionIds.includes(admittedCurrentId))?.workspaceId
        const targetWorkspaceId = resolveScopedTargetWorkspaceId(ctx, spaceScope, currentWorkspaceId)
        const existingId = requestedSessionId ?? admittedRemembered ?? admittedAssistantId ?? admittedCurrentId
          ?? findReusableBlankSession(ctx, spaceScope, targetWorkspaceId)
        const sessionId = existingId ?? await ctx.sessions.create({
          ...(targetWorkspaceId === undefined ? {} : { workspaceId: targetWorkspaceId }),
        })
        if (!isCurrent()) return
        await ctx.serial('sidebar-right/assistant-selecting', sessionId)
        if (!isCurrent()) return
        assistantBySpace.set(requestSpaceKey, sessionId)
        assistant.set({ open: true, sessionId })
        return sessionId
      })().finally(() => { if (opening === operation) opening = undefined })
      opening = operation
      return operation
    }
    const disposeAssistantOpener = controller.registerAssistantOpener(
      openAssistant,
      closeAssistant,
      () => assistant.getSnapshot().open,
    )
    const admitRequestedTab = (): void => {
      const request = pendingAdmission
      if (request === undefined || !isSessionAdmittedInActiveSpace(ctx, spaceScope, request.sessionId, true)) return
      pendingAdmission = undefined
      pendingTabOpen = request
      if (assistant.getSnapshot().open) closeAssistant()
      toolSession.set({ sessionId: request.sessionId })
      if (adoptions.has(request.sessionId)) commitPendingOpen(request.sessionId)
    }
    const disposeSessionTabOpener = controller.registerSessionTabOpener((sessionId, open) => {
      workspaceSelection++
      opening = undefined
      openingTarget = undefined
      pendingExpandSession = undefined
      pendingTabOpen = undefined
      pendingAdmission = { sessionId, open }
      admitRequestedTab()
    })
    const unsubscribeAdmission = [
      spaceScopeObservable.subscribe(admitRequestedTab),
      ctx.sessions.list.subscribe(admitRequestedTab),
      ctx.workspaces.list.subscribe(admitRequestedTab),
    ]
    const unsubscribePendingTab = controller.mounted.subscribe(() => {
      if (pendingTabOpen === undefined) return
      const requestedTool = toolSession.getSnapshot().sessionId
      if (requestedTool !== pendingTabOpen.sessionId) {
        pendingTabOpen = undefined
        return
      }
      const selected = controller.mounted.getSnapshot()
      if (selected === pendingTabOpen.sessionId && adoptions.has(selected)) commitPendingOpen(selected)
    })
    const disposeLauncher = ctx.slots.inject('sidebar.right.chrome.leading', () => ctx.slots.register({
      name: 'sidebar.right.chrome.leading', id: 'sidebar.assistant', order: 10, locale: NS,
      inject: () => ({
        openAssistant: () => {
          if (assistant.getSnapshot().open) {
            closeAssistant()
            return Promise.resolve()
          }
          return controller.openAssistant()
        },
        hooks: { shortcuts: ctx.shortcuts.catalog, assistant },
      }),
    }, AssistantLauncher))
    const disposeGuideTitle = ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register(
      { name: 'sidebar.right.pane.tab.title', key: GUIDE_ID },
      GuideTitle,
    ))
    return () => {
      onSelectionChangeCancel = undefined
      lifetime.abort()
      for (const unsubscribe of unsubscribePresentation) unsubscribe()
      dock.dispose()
      pendingTabOpen = undefined
      pendingAdmission = undefined
      for (const unsubscribe of unsubscribeAdmission) unsubscribe()
      unsubscribePendingTab()
      disposeSessionTabOpener()
      disposeAssistantOpener()
      disposeLauncher()
      disposeGuideTitle()
      disposeGuide()
      disposeChrome()
      disposeSeat()
      for (const dispose of disposeTypes.reverse()) dispose()
      for (const release of adoptions.values()) release()
      adoptions.clear()
    }
  }, 'ui-sidebar-right: seats and shipped tab type')
}

/**
 * Return an active or Space-admitted session, reusing an existing blank or creating
 * one in the active Space's default workspace when none exist.
 * @param ctx - Client context carrying `uiSession`, `sessions`, and `workspaces`.
 * @param spaceScope - optional Space scope registry from `uiWorkspace`.
 * @returns The resolved, reused, or newly created session id.
 */
async function resolveOrCreateSidebarSession(
  ctx: Context,
  spaceScope: WorkspaceSpaceScopeRegistry | undefined,
): Promise<SessionId> {
  const currentId = ctx.uiSession.adapter.current.getSnapshot().key as SessionId | undefined
  if (currentId !== undefined && isSessionAdmittedInActiveSpace(ctx, spaceScope, currentId)) {
    return currentId
  }
  const workspaceSnapshot = readWorkspacesSnapshot(ctx)
  const allWorkspaces = workspaceSnapshot.items
  const archived = new Set(workspaceSnapshot.archivedSessionIds)
  const rawList = readSessionsList(ctx)
  const scopedList = rawList === undefined
    ? undefined
    : spaceScope === undefined
      ? rawList
      : spaceScope.filterSessions(rawList, allWorkspaces)
  const scopedById = scopedList === undefined ? undefined : readSessionsById(scopedList)
  const firstAdmitted = scopedList?.ids.find((id) => {
    if (id.startsWith('resident-') || archived.has(id)) return false
    const summary = scopedById?.[id]
    return summary === undefined || summary.origin !== 'subagent'
  })
  if (firstAdmitted !== undefined) return firstAdmitted
  const workspaceId = resolveScopedTargetWorkspaceId(ctx, spaceScope)
  const reusable = findReusableBlankSession(ctx, spaceScope, workspaceId)
  if (reusable !== undefined) {
    await ctx.serial('sidebar-right/assistant-selecting', reusable)
    return reusable
  }
  const created = await ctx.sessions.create(workspaceId === undefined ? {} : { workspaceId })
  await ctx.serial('sidebar-right/assistant-selecting', created)
  return created
}
