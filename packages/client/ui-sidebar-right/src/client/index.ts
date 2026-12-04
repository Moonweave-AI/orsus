/**
 * Browser half: fill the frame's right column with the panel, put the expand
 * button in the conversation header, and own the seats a tab type registers
 * into.
 *
 * Two seats share one session-scoped store, which the slot runtime allows
 * because both are session-scoped (a handle may not span scopes). The panel seat
 * in the frame draws the surface normally or fullscreen, retaining the track
 * on wide viewports; the header's corner seat draws the way back in
 * while the panel is hidden. The store is the layout's only source of truth; the docking
 * kit's pure planners compute every change and the store records them, one
 * history entry per intent.
 *
 * The frame is a base package and never injects this one. What it needs —
 * whether the panel is shown and whether it wants a track — arrives through its
 * own `ctx.layout` action face, reported by the seat that knows both facts.
 *
 * Tab types register in two stages: the type itself into `ctx.sidebarRightTabs`,
 * its body into the keyed `sidebar.right.pane.tab` seat under the same kind. The
 * guide registers through those stages unmodified, exactly as a type shipped
 * from another package does — `ui-sidebar-documentpreview` is the live proof.
 */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-shortcuts/client'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import { AssistantLauncher, AssistantConversation, AssistantTitle } from './assistant.tsx'
import { observeSidebarFocus } from './focus.ts'
import { registerSidebarShortcuts } from './shortcuts.ts'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-resources/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-session/client'
import type {} from '@moonweaveai/dsh-api-workspace-controller/client'
import type { ILayout } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-conversation/client'
import type { SessionId } from '@moonweaveai/dsh-session/types'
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
import type { TabId } from '@moonweaveai/dsh-client-ui-dockkit'
import { defaultSeed } from './contract/seed.ts'

export type { SidebarRightTarget } from './focus.ts'
export type { RightbarSeatProps, SidebarRightInjected, SidebarRightPresentation } from './shell/SidebarRight.tsx'
export type { SidebarRightChromeInjected, SidebarRightChromeProps } from './shell/SidebarRightChrome.tsx'
export type { GuideBodyProps, GuideInjected } from './tabs/guide/GuideBody.tsx'
export type { ExpandButtonProps } from './shell/ExpandButton.tsx'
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
export type { FloatRect, PaneId, TabId, TabRecord } from '@moonweaveai/dsh-client-ui-dockkit'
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
  }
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
  const layout: ILayout = ctx.layout
  const assistant = createSnapshotStore<{ open: boolean; sessionId?: SessionId }>({ open: false })
  const assistantKind = 'assistant'
  const assistantId = '@moonweaveai/dsh-client-ui-sidebar-right/assistant'
  ctx.effect(() => {
    const current = ctx.uiSession.adapter.current
    let mainSelection = current.getSnapshot().key
    const sync = (): void => {
      const state = assistant.getSnapshot()
      views.select(state.open ? state.sessionId : current.getSnapshot().key as SessionId | undefined)
    }
    const selectMain = (): void => {
      const selected = current.getSnapshot().key
      if (selected !== mainSelection) {
        mainSelection = selected
        if (layout.panelInfo.getSnapshot().activePanelId === null) {
          const state = assistant.getSnapshot()
          if (state.open) assistant.set({ ...state, open: false })
        }
      }
      sync()
    }
    const disposers = [current.subscribe(selectMain), layout.panelInfo.subscribe(sync), assistant.subscribe(sync)]
    sync()
    return () => { for (const dispose of disposers) dispose(); views.dispose() }
  }, 'ui-sidebar-right: retained Session views')
  // The automatic fullscreen rule as the seats last rendered it: the frame
  // hands them its width as owner props, and every seat reports the same rule.
  let autoFullscreen = false
  const expandedState = createSnapshotStore<boolean>(false)
  const { controller, adopt, forget, show, measure } = createSidebarRightController(
    tabs,
    (address, signal) => { ctx.resources.pin(address, signal) },
    {
      autoFullscreen: () => autoFullscreen,
      openWithFocus: (sessionId, open) => { openWithPaneFocus(document, sessionId, open) },
      closeWithFocus: (sessionId, paneId, close) => { closeWithPaneFocus(document, sessionId, paneId, close) },
      resolveOrCreateSession: () => resolveOrCreateSidebarSession(ctx),
    },
    () => {
      const next = controller.isExpanded()
      if (expandedState.getSnapshot() !== next) expandedState.set(next)
    },
  )
  // Keep the selected Session mounted across every workspace panel so the
  // persistent right-sidebar chrome and overview workbench remain operable on all pages.
  ctx.effect(() => {
    const sync = (): void => {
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
    let pendingAssistantOpen: SessionId | undefined
    const commitAssistantOpen = (sessionId: SessionId): void => {
      if (pendingExpandSession === sessionId) {
        pendingExpandSession = undefined
        adoptedActions.get(sessionId)?.setExpanded(sessionId, true)
      }
      if (pendingAssistantOpen !== sessionId) return
      pendingAssistantOpen = undefined
      const current = assistant.getSnapshot()
      if (current.open && current.sessionId === sessionId) controller.openTabIn(sessionId, assistantKind)
    }
    const revealAssistant = (sessionId: SessionId): void => {
      pendingAssistantOpen = sessionId
      if (adoptions.has(sessionId)) commitAssistantOpen(sessionId)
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
    const dock = createDockClaim(ctx.rightPanel, sessionId => adoptedActions.get(sessionId)?.setExpanded(sessionId, false))
    const injected: Omit<SidebarRightInjected,
      'syncPresentation' | 'keyedHooks' | 'occurrence' | 'closeTab' | 'focusTab' | 'measureRoom' | 'commitAssistantOpen'> = {
      reportAutoFullscreen: (value) => { autoFullscreen = value },
      splitPane: (paneId) => { controller.split(paneId) },
      toggleFullscreen: () => { const target = controller.commandTarget(); if (target !== undefined) controller.toggleFullscreen(target) },
      openTab: (kind, options) => { controller.openTab(kind, options) },
      hooks: {
        shortcuts: ctx.shortcuts.catalog,
        tabTypes: { subscribe: listener => tabs.subscribe(listener), getSnapshot: () => tabs.entries() },
      },
    }

    const disposeTypes = [tabs.register(guideDefinition(t)), tabs.register({
      id: assistantId, kind: assistantKind, priority: 'builtin', keepMounted: true, title: () => t('assistant.open'),
    })]
    const disposeSeat = ctx.slots.inject('rightbar', function* () {
      yield ctx.slots.register({
        name: 'rightbar',
        children: { 'rightbar.session': { kind: 'single', scope: 'session' } },
        inject: (): RightbarRootInjected => ({
          hooks: { views: views.source, assistant },
          mountView: reference => views.mount(reference),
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
          syncPresentation: ({ shown, track, fullscreen }) => {
            if (shown) layout.openRightbar(track, fullscreen)
            else layout.closeRightbar()
            dock.report(shown ? sessionId : undefined)
          },
          commitAssistantOpen: () => { commitAssistantOpen(sessionId) },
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
    })
    // Persistent top-right chrome cluster in shell.overlay keeps the right-sidebar
    // toggle and its leading workbench triggers at invariant viewport coordinates.
    const toggleFromChrome = async (): Promise<void> => {
      const mountedId = controller.mounted.getSnapshot()
      if (mountedId !== undefined && adoptedActions.has(mountedId)) {
        controller.toggleExpanded()
        return
      }
      const sessionId = await controller.resolveOrCreateSession()
      pendingExpandSession = sessionId
      views.select(sessionId)
      if (adoptedActions.has(sessionId)) {
        pendingExpandSession = undefined
        adoptedActions.get(sessionId)?.setExpanded(sessionId, true)
      }
    }
    const leftCollapsedState = {
      getSnapshot: () => ctx.layout.panelInfo.getSnapshot().sidebarCollapsed === true,
      subscribe: (listener: () => void) => ctx.layout.panelInfo.subscribe(listener),
    }
    const disposeChrome = ctx.slots.inject('shell.overlay', () => ctx.slots.register({
      name: 'shell.overlay',
      id: 'sidebar.right.chrome',
      locale: NS,
      children: {
        'sidebar.right.chrome.leading': { kind: 'list', scope: 'root' },
      },
      inject: (): SidebarRightChromeInjected => ({
        toggleLeftSidebar: () => { ctx.layout.toggleSidebar() },
        toggleSidebar: toggleFromChrome,
        hooks: {
          leftCollapsed: leftCollapsedState,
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
    const lifetime = new AbortController()
    let workspaceSelection = 0
    const disposeAssistant = ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
      name: 'sidebar.right.pane.tab', key: assistantId, locale: NS,
      inject: (previousId: SessionId) => ({ hooks: { assistantHierarchy: ctx.uiWorkspace.sessionHierarchy },
        selectSession: (sessionId: SessionId) => controller.openAssistant(sessionId),
        openWorkspace: async (workspaceId, prepare) => {
          const selection = ++workspaceSelection
          const sessionId = await ctx.sessions.create({ workspaceId })
          const isCurrent = (): boolean => {
            const state = assistant.getSnapshot()
            return !lifetime.signal.aborted && selection === workspaceSelection
              && state.open && state.sessionId === previousId && controller.isExpanded()
              && controller.commandTarget(null)?.sessionId === previousId && controller.active()?.kind === assistantKind
          }
          if (!isCurrent()) return
          const reference = ctx.sessions.retain(sessionId, { source: 'sidebarView' })
          try {
            await ctx.serial('sidebar-right/assistant-selecting', sessionId)
            if (!isCurrent()) return
            prepare(sessionId)
            assistant.set({ open: true, sessionId })
            revealAssistant(sessionId)
          } finally {
            reference.release()
          }
        } } satisfies import('./assistant.tsx').AssistantConversationInjected),
    }, AssistantConversation))
    const disposeAssistantTitle = ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
      name: 'sidebar.right.pane.tab.title', key: assistantId,
    }, AssistantTitle))
    let opening: Promise<SessionId | undefined> | undefined
    let openingTarget: SessionId | undefined
    const openAssistant = (requestedSessionId?: SessionId): Promise<SessionId | undefined> => {
      if (opening !== undefined && openingTarget === requestedSessionId) return opening
      openingTarget = requestedSessionId
      const selection = ++workspaceSelection
      const isCurrent = (): boolean => !lifetime.signal.aborted && selection === workspaceSelection
      const operation = (async () => {
        const currentId = ctx.uiSession.adapter.current.getSnapshot().key
        const currentSessionId = currentId as SessionId | undefined
        const workspaceId = ctx.workspaces.list.getSnapshot().items
          .find(workspace => workspace.sessionIds.includes(currentId as SessionId))?.workspaceId
        const sessionId = requestedSessionId ?? assistant.getSnapshot().sessionId ?? currentSessionId ?? await ctx.sessions.create({
          ...(workspaceId === undefined ? {} : { workspaceId }),
        })
        if (!isCurrent()) return
        await ctx.serial('sidebar-right/assistant-selecting', sessionId)
        if (!isCurrent()) return
        assistant.set({ open: true, sessionId })
        revealAssistant(sessionId)
        return sessionId
      })().finally(() => { if (opening === operation) opening = undefined })
      opening = operation
      return operation
    }
    const disposeAssistantOpener = controller.registerAssistantOpener(openAssistant)
    const disposeLauncher = ctx.slots.inject('shell.topbar', () => ctx.slots.register({
      name: 'shell.topbar', id: 'sidebar.assistant', locale: NS,
      inject: () => ({ openAssistant: () => controller.openAssistant(), hooks: { shortcuts: ctx.shortcuts.catalog, assistant } }),
    }, AssistantLauncher))
    const disposeGuideTitle = ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register(
      { name: 'sidebar.right.pane.tab.title', key: GUIDE_ID },
      GuideTitle,
    ))
    return () => {
      lifetime.abort()
      dock.dispose()
      disposeAssistantOpener()
      disposeLauncher()
      disposeAssistantTitle()
      disposeAssistant()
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
 * Return the active or first known session, creating one in the first workspace when none exist.
 * @param ctx - Client context carrying `uiSession`, `sessions`, and `workspaces`.
 * @returns The resolved or newly created session id.
 */
function resolveOrCreateSidebarSession(ctx: Context): Promise<SessionId> {
  const existing = ctx.uiSession.adapter.current.getSnapshot().key as SessionId | undefined
    ?? ctx.sessions.list.getSnapshot().ids[0]
  if (existing !== undefined) return Promise.resolve(existing)
  const workspaceId = ctx.workspaces.list.getSnapshot().items[0]?.workspaceId
  return ctx.sessions.create(workspaceId === undefined ? {} : { workspaceId })
}
