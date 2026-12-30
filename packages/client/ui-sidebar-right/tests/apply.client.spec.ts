/**
 * The plugin's wiring, and its removal when the plugin goes.
 *
 * The registry and the navigation controller are real, because "provided"
 * means what those faces do; the slot, locale, frame, and resource faces are
 * recorders, because what matters here is what was handed to them — two seats
 * over one store, the guide's body under its own id, the frame reports, the
 * on-screen Session — and that every registration is gone after dispose, which
 * is what makes a reload safe. The seats' components have their own specs.
 */
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { SessionListState } from '@moonweaveai/orsus-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@moonweaveai/orsus-api-workspace-controller/client'
import { WorkspaceSpaceScopeRegistry, type WorkspaceSpaceScope } from '@moonweaveai/orsus-client-ui-workspace/src/client/space-scope.ts'
import type { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { Shortcuts, ShortcutCommand } from '@moonweaveai/orsus-client-shortcuts/client'
import { AssistantLauncher, AssistantSidebar, type AssistantLauncherInjected, type AssistantSidebarInjected } from '../src/client/assistant.tsx'
import { apply, inject } from '../src/client/index.ts'
import type { GuideInjected, SidebarRightInjected } from '../src/client/index.ts'
import { apply as hostApply } from '../src/index.ts'
import { SidebarRightController } from '../src/client/service.ts'
import { SidebarRightTabRegistry } from '../src/client/tab-registry.ts'
import type { createSidebarRightStore } from '../src/client/stores.ts'
import * as sidebarStores from '../src/client/stores.ts'
import { RightbarSeat } from '../src/client/shell/SidebarRight.tsx'
import { RightbarRoot } from '../src/client/shell/RightbarRoot.tsx'
import type { RightbarRootInjected } from '../src/client/shell/RightbarRoot.tsx'
import { SidebarRightChrome, type SidebarRightChromeInjected } from '../src/client/shell/SidebarRightChrome.tsx'
import { GuideBody } from '../src/client/tabs/guide/GuideBody.tsx'
import { GuideTitle } from '../src/client/tabs/guide/GuideTitle.tsx'
import { GUIDE_ID } from '../src/client/tabs/guide/definition.ts'
import { en, zh } from '../src/client/locales.ts'
import { RightPanelCoordinator } from '@moonweaveai/orsus-client-ui-layout/src/client/right-panel.ts'

const SHORTCUT_CATALOG: readonly never[] = []

const SESSION = 's-test' as SessionId

interface Recorded {
  name: string
  key?: string
  id?: string
  order?: number
  locale?: string
  store?: unknown
  children?: unknown
  inject?: (sessionId: SessionId) => unknown
  component: unknown
}

async function boot(shortcuts: Partial<Shortcuts> = {}) {
  const ctx = new Context()
  const registered: Recorded[] = []
  const slots = {
    inject: vi.fn((_name: string, register: Parameters<SlotRegistry['inject']>[1]) => ctx.effect(register)),
    register: vi.fn((options: Omit<Recorded, 'component'>, component: unknown) => {
      const entry: Recorded = { ...options, component }
      registered.push(entry)
      return () => { registered.splice(registered.indexOf(entry), 1) }
    }),
  }
  const dictionaries = new Map<string, unknown>()
  const locale = {
    // Copy is the dictionary's contract; the key stands in for the translation.
    bind: vi.fn(() => (key: string) => key),
    register: vi.fn((ns: string, dicts: unknown) => {
      dictionaries.set(ns, dicts)
      return () => { dictionaries.delete(ns) }
    }),
  }
  const layout = {
    openRightbar: vi.fn(), closeRightbar: vi.fn(),
    panelInfo: createSnapshotStore<{ activePanelId: string | null }>({ activePanelId: null }),
  }
  const current = createSnapshotStore<{ key: SessionId | undefined }>({ key: undefined })
  const resources = { pin: vi.fn<(address: string, signal: AbortSignal) => void>() }
  ctx.provide('slots', slots as never)
  ctx.provide('locale', locale as never)
  ctx.provide('shortcuts', { runtime: 'web', register: () => () => {},
    catalog: { getSnapshot: () => SHORTCUT_CATALOG, subscribe: () => () => {} }, ...shortcuts } as never)
  ctx.provide('layout', layout as never)
  const rightPanel = new RightPanelCoordinator()
  ctx.provide('rightPanel', rightPanel)
  ctx.provide('resources', resources as never)
  ctx.provide('sessions', { list: createSnapshotStore<SessionListState>({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }), retain: vi.fn(() => ({ ready: Promise.resolve(), release: vi.fn() })) } as never)
  ctx.provide('workspaces', { list: createSnapshotStore({ phase: 'ready', items: [] }) } as never)
  ctx.provide('uiSession', { adapter: { current } } as never)
  ctx.provide('uiWorkspace', { sessionHierarchy: createSnapshotStore({ pending: false, error: null, hidden: new Set(), paths: new Map() }) } as never)
  const conversationProvider = ctx.plugin((scope) => {
    scope.provide('conversation', {} as never)
    scope.provide('uiConversation', {} as never)
  })
  await conversationProvider.await()
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  const seat = (name: string): Recorded => {
    const entry = registered.find(candidate => candidate.name === name)
    if (entry === undefined) throw new Error(`expected a registration into ${name}`)
    return entry
  }
  const injectedOf = (entry: Recorded): unknown => {
    if (entry.inject === undefined) throw new Error(`expected ${entry.name} to inject`)
    return entry.inject(SESSION)
  }
  return { ctx, registered, dictionaries, layout, rightPanel, current, resources, fiber, seat, injectedOf, conversationProvider }
}

describe('ui-sidebar-right apply', () => {
  it.each(['scope', 'catalog', 'workspace'] as const)('opens a resident tool only after its delayed %s ownership arrives', async (source) => {
    const h = await boot()
    onTestFinished(async () => { await h.ctx.fiber.dispose() })
    const target = 'resident-delayed' as SessionId
    const workspaceId = 'owned-workspace' as WorkspaceId
    const registry = new WorkspaceSpaceScopeRegistry()
    const scope = createSnapshotStore<WorkspaceSpaceScope>({
      activeSpaceId: 'space-a', primarySpaceId: 'space-a', allowedWorkspaceIds: new Set([workspaceId]), foreignWorkspaceIds: new Set(),
      boundSessionIds: new Set([SESSION]), foreignSessionIds: new Set(), defaultWorkspaceId: workspaceId,
    })
    onTestFinished(registry.register('test', scope))
    const list = createSnapshotStore<SessionListState>({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} })
    const workspace = { workspaceId, path: '/owned-workspace', title: 'Owned', sessionIds: [] as SessionId[],
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }
    const workspaces = createSnapshotStore({ items: [workspace], archivedSessionIds: [] as SessionId[] })
    Object.assign(h.ctx.sessions, { list })
    Object.assign(h.ctx.workspaces, { list: workspaces })
    await h.fiber.dispose()
    Object.assign(h.ctx.uiWorkspace, { spaceScope: registry })
    await h.ctx.plugin({ inject: [...inject], apply }).await()
    vi.stubGlobal('document', { activeElement: null, querySelectorAll: () => [] })
    onTestFinished(() => { vi.unstubAllGlobals() })
    h.ctx.sidebarRightTabs.register({ id: 'test/environment', kind: 'environment', title: () => 'Environment' })
    h.current.set({ key: SESSION })
    h.ctx.sidebarRight.openSessionTab(target, 'environment')
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBe(SESSION)
    if (source === 'scope') {
      scope.set({ ...scope.getSnapshot(), boundSessionIds: new Set([SESSION, target]) })
    } else if (source === 'catalog') {
      list.set({ ...list.getSnapshot(), ids: [target], byId: {
        [target]: { id: target, displayTitle: 'Resident', cwd: workspace.path, running: false, blank: true, retainedBy: {}, updatedAt: 1 },
      } })
    } else {
      workspaces.set({ items: [{ ...workspace, sessionIds: [target] }], archivedSessionIds: [] })
    }
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBe(target)
    const seat = h.seat('rightbar.session')
    ;(seat.store as ReturnType<typeof createSidebarRightStore>).create(target)
    ;(seat.inject!(target) as SidebarRightInjected).commitAssistantOpen?.()
    expect(h.ctx.sidebarRight.active()?.kind).toBe('environment')
    expect(h.ctx.sidebarRight.isExpanded()).toBe(true)
    expect(h.current.getSnapshot().key).toBe(SESSION)
    scope.set({ ...scope.getSnapshot(), foreignSessionIds: new Set([target]) })
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBeUndefined()
    list.set({ ...list.getSnapshot() })
    workspaces.set({ ...workspaces.getSnapshot() })
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBeUndefined()
  })

  it('opens a requested Session tab after its first seat commits on workspace route without changing main selection', async () => {
    const h = await boot()
    onTestFinished(async () => { await h.ctx.fiber.dispose() })
    vi.stubGlobal('document', { activeElement: null, querySelectorAll: () => [] })
    onTestFinished(() => { vi.unstubAllGlobals() })
    h.current.set({ key: SESSION })
    const target = 'agent-workstation' as SessionId
    h.ctx.sidebarRightTabs.register({ id: 'test/environment', kind: 'environment', title: () => 'Environment' })
    h.ctx.sidebarRight.openSessionTab(target, 'environment')
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBe(target)
    expect(h.ctx.sidebarRight.active()).toBeUndefined()
    const entry = h.seat('rightbar.session')
    const handle = entry.store as ReturnType<typeof createSidebarRightStore>
    handle.create(target)
    const injected = entry.inject!(target) as SidebarRightInjected
    injected.commitAssistantOpen?.()
    expect(h.ctx.sidebarRight.active()?.kind).toBe('environment')
    expect(h.ctx.sidebarRight.isExpanded()).toBe(true)
    expect(h.current.getSnapshot().key).toBe(SESSION)
    h.ctx.sidebarRight.openTab('guide')
    injected.commitAssistantOpen?.()
    expect(h.ctx.sidebarRight.active()?.kind).toBe('guide')
  })

  it('keeps the requested tool Session when the chrome is toggled before its first store adoption', async () => {
    const h = await boot()
    onTestFinished(async () => { await h.ctx.fiber.dispose() })
    vi.stubGlobal('document', { activeElement: null, querySelectorAll: () => [] })
    onTestFinished(() => { vi.unstubAllGlobals() })
    const target = 'agent-awaiting-seat' as SessionId
    h.current.set({ key: SESSION })
    h.ctx.sidebarRightTabs.register({ id: 'test/environment', kind: 'environment', title: () => 'Environment' })
    h.ctx.sidebarRight.openSessionTab(target, 'environment')
    const chrome = h.registered.find(entry => entry.component === SidebarRightChrome)!
    await (chrome.inject!(SESSION) as SidebarRightChromeInjected).toggleSidebar()
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBe(target)
    const seat = h.seat('rightbar.session')
    ;(seat.store as ReturnType<typeof createSidebarRightStore>).create(target)
    ;(seat.inject!(target) as SidebarRightInjected).commitAssistantOpen?.()
    expect(h.ctx.sidebarRight.active()?.kind).toBe('environment')
    expect(h.ctx.sidebarRight.isExpanded()).toBe(true)
    expect(h.current.getSnapshot().key).toBe(SESSION)
  })

  it.each(['main', 'assistant', 'space', 'newer tool', 'toggle'] as const)('cancels an unadmitted tool request after a %s selection', async (selection) => {
    const h = await boot()
    onTestFinished(async () => { await h.ctx.fiber.dispose() })
    const target = 'resident-stale' as SessionId
    const newer = 'resident-newer' as SessionId
    const nextMain = 'next-main' as SessionId
    const registry = new WorkspaceSpaceScopeRegistry()
    const scope = createSnapshotStore<WorkspaceSpaceScope>({
      activeSpaceId: 'space-a', primarySpaceId: 'space-a', allowedWorkspaceIds: new Set(), foreignWorkspaceIds: new Set(),
      boundSessionIds: new Set([SESSION, nextMain]), foreignSessionIds: new Set(), defaultWorkspaceId: null,
    })
    onTestFinished(registry.register('test', scope))
    Object.assign(h.ctx.sessions, { list: createSnapshotStore<SessionListState>({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }) })
    await h.fiber.dispose()
    Object.assign(h.ctx.uiWorkspace, { spaceScope: registry })
    await h.ctx.plugin({ inject: [...inject], apply }).await()
    vi.stubGlobal('document', { activeElement: null, querySelectorAll: () => [] })
    onTestFinished(() => { vi.unstubAllGlobals() })
    h.ctx.sidebarRightTabs.register({ id: 'test/environment', kind: 'environment', title: () => 'Environment' })
    h.current.set({ key: SESSION })
    const seat = h.seat('rightbar.session')
    ;(seat.store as ReturnType<typeof createSidebarRightStore>).create(SESSION)
    h.ctx.sidebarRight.openSessionTab(target, 'environment')
    if (selection === 'main') h.current.set({ key: nextMain })
    else if (selection === 'assistant') await h.ctx.sidebarRight.openAssistant(SESSION)
    else if (selection === 'space') scope.set({ ...scope.getSnapshot(), activeSpaceId: 'space-b' })
    else if (selection === 'toggle') {
      const chrome = h.registered.find(entry => entry.component === SidebarRightChrome)!
      await (chrome.inject!(SESSION) as SidebarRightChromeInjected).toggleSidebar()
    }
    else h.ctx.sidebarRight.openSessionTab(newer, 'environment')
    scope.set({ ...scope.getSnapshot(), boundSessionIds: new Set([SESSION, nextMain, target, newer]) })
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBe(
      selection === 'main' ? nextMain : selection === 'newer tool' ? newer : selection === 'assistant' ? undefined : SESSION,
    )
    const abandoned = (seat.store as ReturnType<typeof createSidebarRightStore>).create(target)
    ;(seat.inject!(target) as SidebarRightInjected).commitAssistantOpen?.()
    expect(abandoned.getSnapshot().bySession[target]).toBeUndefined()
  })

  it('keeps a newer tool selected when an earlier assistant preparation resolves', async () => {
    const h = await boot()
    const ready = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    onTestFinished(async () => { ready.resolve(undefined); await h.ctx.fiber.dispose() })
    const assistantId = 'late-assistant' as SessionId
    const toolId = 'newer-tools' as SessionId
    h.ctx.on('sidebar-right/assistant-selecting', async () => { entered.resolve(undefined); await ready.promise })
    h.ctx.sidebarRightTabs.register({ id: 'test/environment', kind: 'environment', title: () => 'Environment' })
    const opening = h.ctx.sidebarRight.openAssistant(assistantId)
    await entered.promise
    h.ctx.sidebarRight.openSessionTab(toolId, 'environment')
    ready.resolve(undefined)
    await opening
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBe(toolId)
  })

  it.each(['main', 'tool'] as const)('ignores chrome Session creation after a newer %s selection', async (selection) => {
    const h = await boot()
    const created = Promise.withResolvers<SessionId>()
    onTestFinished(async () => { created.resolve('late-created' as SessionId); await h.ctx.fiber.dispose() })
    Object.assign(h.ctx.sessions, { create: () => created.promise })
    const chrome = h.injectedOf(h.seat('shell.overlay')) as SidebarRightChromeInjected
    const opening = chrome.toggleSidebar()
    const target = 'newer-selection' as SessionId
    if (selection === 'main') h.current.set({ key: target })
    else {
      h.ctx.sidebarRightTabs.register({ id: 'test/environment', kind: 'environment', title: () => 'Environment' })
      h.ctx.sidebarRight.openSessionTab(target, 'environment')
    }
    created.resolve('late-created' as SessionId)
    await opening
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBe(target)
  })

  it('opens only the active Space resident tools and cancels their queued tab on a Space switch', async () => {
    const h = await boot()
    onTestFinished(async () => { await h.ctx.fiber.dispose() })
    const active = 'resident-active' as SessionId
    const foreign = 'resident-foreign' as SessionId
    const registry = new WorkspaceSpaceScopeRegistry()
    const scope = createSnapshotStore<WorkspaceSpaceScope>({
      activeSpaceId: 'space-a', primarySpaceId: 'space-a', allowedWorkspaceIds: new Set(), foreignWorkspaceIds: new Set(),
      boundSessionIds: new Set([active]), foreignSessionIds: new Set([foreign]), defaultWorkspaceId: null,
    })
    onTestFinished(registry.register('test', scope))
    Object.assign(h.ctx.sessions, { list: createSnapshotStore<SessionListState>({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} }) })
    await h.fiber.dispose()
    Object.assign(h.ctx.uiWorkspace, { spaceScope: registry })
    await h.ctx.plugin({ inject: [...inject], apply }).await()
    h.ctx.sidebarRightTabs.register({ id: 'test/environment', kind: 'environment', title: () => 'Environment' })
    await h.ctx.sidebarRight.openAssistant(active)
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBeUndefined()
    h.ctx.sidebarRight.openSessionTab(foreign, 'environment')
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBeUndefined()
    h.ctx.sidebarRight.openSessionTab(active, 'environment')
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBe(active)
    scope.set({ ...scope.getSnapshot(), activeSpaceId: 'space-b', boundSessionIds: new Set([foreign]), foreignSessionIds: new Set([active]) })
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBeUndefined()
    const seat = h.seat('rightbar.session')
    const handle = seat.store as ReturnType<typeof createSidebarRightStore>
    const instance = handle.create(active)
    ;(seat.inject!(active) as SidebarRightInjected).commitAssistantOpen?.()
    expect(instance.getSnapshot().bySession[active]).toBeUndefined()
    h.ctx.sidebarRight.openSessionTab(active, 'environment')
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBeUndefined()
    h.ctx.sidebarRight.openSessionTab(foreign, 'environment')
    handle.create(foreign)
    ;(seat.inject!(foreign) as SidebarRightInjected).commitAssistantOpen?.()
    expect(h.ctx.sidebarRight.active()?.kind).toBe('environment')
  })

  it('ignores a departing Session presentation after another Session becomes selected', async () => {
    const h = await boot()
    onTestFinished(async () => { await h.ctx.fiber.dispose() })
    h.current.set({ key: SESSION })
    const entry = h.seat('rightbar.session')
    const previous = entry.inject!(SESSION) as SidebarRightInjected
    const nextId = 'next-session' as SessionId
    h.current.set({ key: nextId })
    const next = entry.inject!(nextId) as SidebarRightInjected
    next.syncPresentation({ shown: true, wide: false })
    previous.syncPresentation({ shown: false, wide: false })
    expect(h.layout.closeRightbar).not.toHaveBeenCalled()
    expect(h.layout.openRightbar).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('opens Assistant in its independent sidebar without touching workspace dock views and restores on close', async () => {
    const h = await boot()
    onTestFinished(async () => { await h.ctx.fiber.dispose() })
    const assistantSession = 'assistant-choice' as SessionId
    const root = h.injectedOf(h.seat('rightbar')) as RightbarRootInjected
    const selectedWorkspace = () => root.hooks.views.getSnapshot().find(view => view.selected)?.sessionId
    const selectedAssistant = () => root.hooks.assistantViews.getSnapshot().find(view => view.selected)?.sessionId
    h.current.set({ key: SESSION })
    const seat = h.seat('rightbar.session')
    const injected = h.injectedOf(seat) as SidebarRightInjected
    injected.syncPresentation({ shown: true, wide: false })
    expect(h.layout.openRightbar).toHaveBeenLastCalledWith(false)

    // Opening Assistant uses assistantViews without touching workspace views or dock tabs.
    await h.ctx.sidebarRight.openAssistant(assistantSession)
    expect(h.ctx.sidebarRightTabs.get('assistant')).toBeUndefined()
    expect(selectedWorkspace()).toBe(SESSION)
    expect(selectedAssistant()).toBe(assistantSession)
    expect(h.ctx.sidebarRight.isAssistantOpen()).toBe(true)
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBeUndefined()

    // Assistant stays open across panel switches, while workspace right sidebar stays hidden on non-workspace pages.
    h.layout.panelInfo.set({ activePanelId: 'teams' })
    expect(selectedAssistant()).toBe(assistantSession)
    h.ctx.sidebarRight.closeAssistant()
    expect(h.ctx.sidebarRight.isAssistantOpen()).toBe(false)
    expect(h.layout.closeRightbar).toHaveBeenCalled()

    // Returning to workspace route restores mounted session and its expanded right sidebar.
    h.layout.panelInfo.set({ activePanelId: null })
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBe(SESSION)
    expect(selectedWorkspace()).toBe(SESSION)
  })

  it('awaits assistant selection preparation and preserves the previous conversation on rejection', async () => {
    const h = await boot()
    onTestFinished(async () => { await h.ctx.fiber.dispose() })
    h.current.set({ key: SESSION })
    await h.ctx.sidebarRight.openAssistant(SESSION)
    const root = h.injectedOf(h.seat('rightbar')) as RightbarRootInjected
    const selectedAssistant = () => root.hooks.assistantViews.getSnapshot().find(view => view.selected)?.sessionId
    const ready = Promise.withResolvers<undefined>()
    const entered = Promise.withResolvers<undefined>()
    const target = 'selected-assistant' as SessionId
    const owner = h.ctx.plugin((scope) => {
      scope.on('sidebar-right/assistant-selecting', async (sessionId) => {
        expect(sessionId).toBe(target)
        entered.resolve(undefined)
        await ready.promise
      })
    })
    await owner.await()
    const opening = h.ctx.sidebarRight.openAssistant(target)
    await entered.promise
    expect(selectedAssistant()).toBe(SESSION)
    ready.reject(new Error('Location unavailable'))
    await expect(opening).rejects.toThrow('Location unavailable')
    expect(selectedAssistant()).toBe(SESSION)
    await owner.dispose()
    await h.ctx.sidebarRight.openAssistant(target)
    expect(selectedAssistant()).toBe(target)
  })

  it('prepares a newly created Workspace assistant before moving its composer', async () => {
    const h = await boot()
    const ready = Promise.withResolvers<undefined>()
    onTestFinished(async () => { ready.resolve(undefined); await h.ctx.fiber.dispose() })
    h.layout.panelInfo.set({ activePanelId: 'teams' })
    await h.ctx.sidebarRight.openAssistant(SESSION)
    const target = 'workspace-assistant' as SessionId
    Object.assign(h.ctx.sessions, { create: vi.fn(async () => target) })
    const entry = h.registered.find(item => item.component === AssistantSidebar)!
    const assistant = h.injectedOf(entry) as AssistantSidebarInjected
    const entered = Promise.withResolvers<undefined>()
    h.ctx.on('sidebar-right/assistant-selecting', async (sessionId) => {
      expect(sessionId).toBe(target)
      entered.resolve(undefined)
      await ready.promise
    })
    const prepare = vi.fn()
    const opening = assistant.openWorkspace('workspace' as Parameters<AssistantSidebarInjected['openWorkspace']>[0], prepare)
    await entered.promise
    expect(prepare).not.toHaveBeenCalled()
    ready.resolve(undefined)
    await opening
    expect(prepare).toHaveBeenCalledExactlyOnceWith(target)
  })

  it('keeps workspace dock tabs untouched when opening and closing the independent Assistant sidebar', async () => {
    const h = await boot()
    onTestFinished(async () => { await h.ctx.fiber.dispose() })
    h.current.set({ key: SESSION })
    const seat = h.seat('rightbar.session')
    const handle = seat.store as ReturnType<typeof createSidebarRightStore>
    handle.create(SESSION)
    h.ctx.sidebarRight.openTab('guide')
    expect(h.ctx.sidebarRight.active()?.kind).toBe('guide')
    await h.ctx.sidebarRight.openAssistant(SESSION)
    expect(h.ctx.sidebarRight.isAssistantOpen()).toBe(true)
    h.ctx.sidebarRight.closeAssistant()
    expect(h.ctx.sidebarRight.isAssistantOpen()).toBe(false)
    expect(h.ctx.sidebarRight.active()?.kind).toBe('guide')
  })

  it('withdraws assistant seats with the Conversation provider and registers them against its replacement', async () => {
    const h = await boot()
    onTestFinished(async () => { await h.ctx.fiber.dispose() })
    expect(h.registered.some(entry => entry.component === AssistantSidebar)).toBe(true)
    await h.conversationProvider.dispose()
    expect(h.registered).toEqual([])
    expect(h.ctx.get('sidebarRight')).toBeUndefined()
    const replacement = h.ctx.plugin((scope) => {
      scope.provide('conversation', {} as never)
      scope.provide('uiConversation', {} as never)
    })
    await replacement.await()
    await h.fiber.await()
    expect(h.registered.filter(entry => entry.component === AssistantSidebar)).toHaveLength(1)
    expect(h.ctx.sidebarRight).toBeInstanceOf(SidebarRightController)
  })

  it('keeps the host Loader entry inert', () => {
    expect(hostApply).not.toThrow()
  })

  it('routes native close through the shortcut service and contains bridge rejections', async () => {
    onTestFinished(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
    const closeWindow = vi.fn<() => Promise<void>>().mockResolvedValue()
    const commands = new Map<string, ShortcutCommand>()
    const h = await boot({ runtime: 'desktop',
      closeWindow,
      register: (command) => { commands.set(command.id, command); return () => { commands.delete(command.id) } },
    })
    onTestFinished(async () => { await h.ctx.fiber.dispose() })
    vi.stubGlobal('document', { activeElement: null, querySelectorAll: () => [] })
    const close = commands.get('page.close')!.resolve({ region: 'page', modal: null, target: null })
    expect(close.status).toBe('handled')
    if (close.status !== 'handled') throw new Error('Expected native close')
    close.run()
    expect(closeWindow).toHaveBeenCalledExactlyOnceWith()
    const failure = new Error('Window unavailable')
    closeWindow.mockRejectedValueOnce(failure)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    close.run()
    await vi.waitFor(() => { expect(error).toHaveBeenCalledExactlyOnceWith('Window close failed', failure) })
  })

  it('provides both faces, and registers the guide through the same two-stage path as any other type', async () => {
    const { ctx, registered, dictionaries, seat } = await boot()
    expect(ctx.sidebarRightTabs).toBeInstanceOf(SidebarRightTabRegistry)
    expect(ctx.sidebarRight).toBeInstanceOf(SidebarRightController)
    expect('adopt' in ctx.sidebarRight).toBe(false)
    expect(dictionaries.get('sidebarRight')).toEqual({ zh, en })
    const guide = ctx.sidebarRightTabs.get('guide')
    expect(guide?.id).toBe(GUIDE_ID)
    expect(guide?.priority).toBe('builtin')
    expect(guide?.title('sidebar://guide')).toBe('tab.guide.title')
    // The assistant uses the same tab and title registrations as the guide.
    // The guide draws no product copy of its own, so neither guide seat binds the dictionary.
    expect(registered.map(entry => [entry.name, entry.key, entry.locale, entry.component])).toEqual([
      ['rightbar', undefined, undefined, RightbarRoot],
      ['rightbar.session', undefined, 'sidebarRight', RightbarSeat],
      ['rightbar.assistant', undefined, 'sidebarRight', AssistantSidebar],
      ['shell.overlay', undefined, 'sidebarRight', SidebarRightChrome],
      ['sidebar.right.pane.tab', GUIDE_ID, undefined, GuideBody],
      ['sidebar.right.chrome.leading', undefined, 'sidebarRight', AssistantLauncher],
      ['sidebar.right.pane.tab.title', GUIDE_ID, undefined, GuideTitle],
    ])
    // The panel declares the extension seats; the chrome declares its leading slot; the guide declares its chain child.
    expect(Object.keys(seat('rightbar.session').children as object)).toEqual([
      'sidebar.right.pane.tab', 'sidebar.right.pane.tab.title', 'sidebar.right.pane.tab.context', 'sidebar.right.tab.menu.item',
    ])
    expect(seat('sidebar.right.chrome.leading')).toMatchObject({ id: 'sidebar.assistant', order: 10 })
    expect(seat('shell.overlay').children).toMatchObject({ 'sidebar.right.chrome.leading': { kind: 'list', scope: 'root' } })
    expect(seat('sidebar.right.pane.tab').children).toMatchObject({ 'sidebar.right.tab.guide': { kind: 'chain', scope: 'session' } })
    expect(seat('rightbar.session').store).toBeDefined()
  })

  it.each(['active', 'known', 'new', 'workspace'] as const)('opens the chrome for the %s Session and reuses it before its seat mounts', async (target) => {
    const h = await boot()
    onTestFinished(async () => { await h.ctx.fiber.dispose() })
    const chrome = h.injectedOf(h.seat('shell.overlay')) as { toggleSidebar(): Promise<void> }
    const create = vi.fn(async (_options: object) => 'created' as SessionId)
    const ids = createSnapshotStore<{ ids: SessionId[] }>({ ids: target === 'known' ? ['known' as SessionId] : [] })
    Object.assign(h.ctx.sessions, { create, list: ids })
    if (target === 'workspace') Object.assign(h.ctx.workspaces, { list: createSnapshotStore({ phase: 'ready', items: [{ workspaceId: 'w1' }] }) })
    if (target === 'active') h.current.set({ key: SESSION })
    await chrome.toggleSidebar()
    await chrome.toggleSidebar()
    if (target === 'new' || target === 'workspace') expect(create).toHaveBeenCalledExactlyOnceWith(target === 'workspace' ? { workspaceId: 'w1' } : {})
    else expect(create).not.toHaveBeenCalled()
    expect(h.ctx.sidebarRight.mounted.getSnapshot()).toBe(target === 'active' ? SESSION : target === 'known' ? 'known' : 'created')
  })

  it('scopes the workspace right sidebar strictly to workspace routes and restores it on return', async () => {
    const { ctx, layout, current } = await boot()
    expect(ctx.sidebarRight.mounted.getSnapshot()).toBeUndefined()
    current.set({ key: SESSION })
    expect(ctx.sidebarRight.mounted.getSnapshot()).toBe(SESSION)
    layout.panelInfo.set({ activePanelId: 'plugins' })
    expect(ctx.sidebarRight.mounted.getSnapshot()).toBeUndefined()
    layout.panelInfo.set({ activePanelId: null })
    expect(ctx.sidebarRight.mounted.getSnapshot()).toBe(SESSION)
    current.set({ key: undefined })
    expect(ctx.sidebarRight.mounted.getSnapshot()).toBeUndefined()
  })

  it('hands the panel seat the frame report, the room rule, the opens, the observable registry, and the Tab domain', async () => {
    const { ctx, layout, current, resources, seat, injectedOf } = await boot()
    current.set({ key: SESSION })
    const injected = injectedOf(seat('rightbar.session')) as SidebarRightInjected
    // The frame learns the composition of expanded and presentation, nothing else.
    injected.syncPresentation({ shown: true, wide: false })
    expect(layout.openRightbar).toHaveBeenLastCalledWith(false)
    injected.syncPresentation({ shown: true, wide: true })
    expect(layout.openRightbar).toHaveBeenLastCalledWith(true)
    injected.syncPresentation({ shown: false, wide: false })
    expect(layout.closeRightbar).toHaveBeenCalledOnce()
    // The registry, observable: what the seat dispatches a kind to.
    expect(injected.hooks.tabTypes.getSnapshot().find(type => type.kind === 'guide')?.id).toBe(GUIDE_ID)
    const seen = vi.fn()
    const unsubscribe = injected.hooks.tabTypes.subscribe(seen)
    ctx.sidebarRightTabs.register({ id: 'spec/text', kind: 'text', patterns: ['orsus-resource://file/**'], title: () => 'text' })
    expect(seen).toHaveBeenCalledOnce()
    unsubscribe()
    // The runtime mints each Session's store from the handle the registration
    // declared; selecting the Session puts it on screen, and the service acts on
    // its adopted store.
    const handle = seat('rightbar.session').store as ReturnType<typeof createSidebarRightStore>
    handle.create().clearPersisted()
    const instance = handle.create(SESSION)
    vi.stubGlobal('document', { activeElement: null, querySelectorAll: () => [] })
    onTestFinished(() => { vi.unstubAllGlobals() })
    injected.toggleFullscreen()
    expect(injectedOf(seat('shell.overlay'))).toHaveProperty('hooks.shortcuts')
    expect(injectedOf(seat('shell.overlay'))).toHaveProperty('hooks.expanded')
    const launcher = injectedOf(seat('sidebar.right.chrome.leading')) as AssistantLauncherInjected
    expect(launcher).toHaveProperty('hooks.shortcuts')
    const opening = vi.spyOn(ctx.sidebarRight, 'openAssistant').mockResolvedValue()
    await launcher.openAssistant()
    expect(opening).toHaveBeenCalledOnce()
    current.set({ key: SESSION })
    injected.openTab('guide', { revealIfOpened: false })
    const surface = instance.getSnapshot().bySession[SESSION]
    expect(surface?.layout.expanded).toBe(true)
    expect(Object.values(surface?.layout.tabs ?? {}).map(tab => tab.kind)).toEqual(['guide'])
    // Holding a record pins its address through the resource model.
    if (surface === undefined) throw new Error('expected a surface')
    expect(resources.pin).toHaveBeenCalledWith('sidebar://guide', expect.any(AbortSignal))
    // The seat reports the room rule its kit measured; a narrow pane is not split.
    const panes = () => Object.values(instance.getSnapshot().bySession[SESSION]?.layout.nodes ?? {}).filter(node => node.kind === 'pane')
    injected.measureRoom(() => false)
    injected.splitPane(surface.layout.activePaneId)
    expect(panes()).toHaveLength(1)
    injected.measureRoom(() => true)
    injected.splitPane(surface.layout.activePaneId)
    expect(panes()).toHaveLength(2)
    // The expand command switches the recorded mode in both presentations.
    const layoutOf = () => instance.getSnapshot().bySession[SESSION]?.layout
    injected.toggleFullscreen()
    expect(layoutOf()?.mode).toBe('fullscreen')
    injected.toggleFullscreen()
    expect(layoutOf()?.mode).toBe('push')
    // Switching to a non-workspace panel hides the workspace Session surface; returning restores it.
    layout.panelInfo.set({ activePanelId: 'plugins' })
    expect(ctx.sidebarRight.mounted.getSnapshot()).toBeUndefined()
    expect(() => { ctx.sidebarRight.toggleExpanded() }).toThrow('no session surface is mounted')
    layout.panelInfo.set({ activePanelId: null })
    expect(ctx.sidebarRight.mounted.getSnapshot()).toBe(SESSION)
    current.set({ key: undefined })
    expect(() => { ctx.sidebarRight.toggleExpanded() }).toThrow('no session surface is mounted')
  })

  it('holds the frame right side while its column is drawn and collapses when another panel takes it', async () => {
    const { ctx, rightPanel, seat, injectedOf, fiber, current } = await boot()
    current.set({ key: SESSION })
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const injected = injectedOf(seat('rightbar.session')) as SidebarRightInjected
    const handle = seat('rightbar.session').store as ReturnType<typeof createSidebarRightStore>
    handle.create().clearPersisted()
    const instance = handle.create(SESSION)
    instance.actions.open(SESSION)
    instance.actions.setExpanded(SESSION, true)
    const expanded = () => instance.getSnapshot().bySession[SESSION]?.layout.expanded
    injected.syncPresentation({ shown: true, wide: false })
    await Promise.resolve()
    expect(rightPanel.holder()).toBe('dock')
    expect(rightPanel.claim('peek', () => true)).toBeDefined()
    expect(expanded()).toBe(false)

    rightPanel.claim('sheet', () => false)
    instance.actions.setExpanded(SESSION, true)
    injected.syncPresentation({ shown: true, wide: false })
    await Promise.resolve()
    expect(rightPanel.holder()).toBe('sheet')
    expect(expanded()).toBe(false)
    await fiber.dispose()
    expect(rightPanel.holder()).toBe('sheet')
  })

  it('adopts each session\'s store instance as the runtime mints it, so a tab\'s own actions land with no seat bound', async () => {
    const { ctx, resources, seat } = await boot()
    const handle = seat('rightbar.session').store as ReturnType<typeof createSidebarRightStore>
    const instance = handle.create(SESSION)
    instance.actions.open(SESSION)
    // The first expansion seeds the guide; a second tab beside it makes it closable.
    instance.actions.setExpanded(SESSION, true)
    instance.actions.openContent(SESSION, { kind: 'text', contentId: 'orsus-resource://file/session/s/a.txt', title: 'a' }, () => {})
    const guide = Object.values(instance.getSnapshot().bySession[SESSION]?.layout.tabs ?? {}).find(tab => tab.kind === 'guide')
    if (guide === undefined) throw new Error('expected the seeded guide')
    // Held and pinned from the store's own commit: no seat synced anything.
    const occurrence = ctx.sidebarRight.tabDomain.occurrence(SESSION, guide)
    expect(resources.pin).toHaveBeenCalledWith('sidebar://guide', occurrence.signal)
    occurrence.tabActions.close()
    expect(instance.getSnapshot().bySession[SESSION]?.layout.tabs[guide.id]).toBeUndefined()
    expect(occurrence.signal.aborted).toBe(true)
    expect(ctx.sidebarRight.openTabs.getSnapshot().length).toBeGreaterThan(0)
    instance.clearPersisted()
    expect(ctx.sidebarRight.openTabs.getSnapshot()).toEqual([])
  })

  it('releases replaced store adoptions once and keeps the latest store for each Session', async () => {
    const originalFactory = sidebarStores.createSidebarRightStore
    const stops: Array<ReturnType<typeof vi.fn<() => void>>> = []
    const factory = vi.spyOn(sidebarStores, 'createSidebarRightStore').mockImplementation((seed) => {
      const handle = originalFactory(seed)
      return {
        ...handle,
        create(scopeKey) {
          const instance = handle.create(scopeKey)
          return {
            ...instance,
            subscribe(listener) {
              const stop = vi.fn(instance.subscribe(listener))
              stops.push(stop)
              return stop
            },
          }
        },
      }
    })
    let b: Awaited<ReturnType<typeof boot>> | undefined
    try {
      b = await boot()
      const handle = b.seat('rightbar.session').store as ReturnType<typeof createSidebarRightStore>
      const other = 's-other' as SessionId
      handle.create(SESSION)
      handle.create(other)
      handle.create(SESSION)
      handle.create(other)
      const current = handle.create(SESSION)
      const currentOther = handle.create(other)
      expect(stops.map(stop => stop.mock.calls.length)).toEqual([1, 1, 1, 1, 0, 0])
      current.actions.setExpanded(SESSION, true)
      currentOther.actions.setExpanded(other, true)
      expect(new Set(b.ctx.sidebarRight.openTabs.getSnapshot().map(tab => tab.sessionId)))
        .toEqual(new Set([SESSION, other]))
      await b.fiber.dispose()
      expect(stops.map(stop => stop.mock.calls.length)).toEqual([1, 1, 1, 1, 1, 1])
    } finally {
      await b?.ctx.fiber.dispose()
      factory.mockRestore()
    }
  })

  it('hands the guide body the registry\'s entry boxes, observable', async () => {
    const { ctx, seat, injectedOf } = await boot()
    const { hooks: { guideEntries } } = injectedOf(seat('sidebar.right.pane.tab')) as GuideInjected
    expect(guideEntries.getSnapshot()).toEqual([])
    const seen = vi.fn()
    guideEntries.subscribe(seen)
    ctx.sidebarRightTabs.register({
      id: 'spec/files',
      kind: 'files',
      title: () => 'Files',
      guide: [{ id: 'default', order: 10, title: () => 'Files' }],
    })
    expect(seen).toHaveBeenCalledOnce()
    expect(guideEntries.getSnapshot().map(entry => entry.kind)).toEqual(['files'])
  })

  it('takes every registration and both faces back when disposed, aborting the open records, so a reload registers again', async () => {
    const { ctx, registered, dictionaries, current, fiber, seat, injectedOf } = await boot()
    const injected = injectedOf(seat('rightbar.session')) as SidebarRightInjected
    const handle = seat('rightbar.session').store as ReturnType<typeof createSidebarRightStore>
    // Minted under the session key, so the instance is adopted and the teardown releases it.
    const instance = handle.create(SESSION)
    current.set({ key: SESSION })
    injected.openTab('guide')
    const surface = instance.getSnapshot().bySession[SESSION]
    const guide = Object.values(surface?.layout.tabs ?? {})[0]
    if (guide === undefined) throw new Error('expected the guide tab')
    const { signal, tabActions } = ctx.sidebarRight.tabDomain.occurrence(SESSION, guide)
    await fiber.dispose()
    expect(signal.aborted).toBe(true)
    // The adoption went with the plugin: a late action from the dead occurrence changes nothing.
    tabActions.close()
    expect(instance.getSnapshot().bySession[SESSION]?.layout.tabs[guide.id]).toBeDefined()
    expect(ctx.get('sidebarRight')).toBeUndefined()
    expect(ctx.get('sidebarRightTabs')).toBeUndefined()
    expect(registered).toEqual([])
    expect(dictionaries.size).toBe(0)
    await ctx.plugin({ inject: [...inject], apply }).await()
    expect(ctx.sidebarRightTabs.get('guide')?.id).toBe(GUIDE_ID)
    expect(registered).toHaveLength(7)
  })

  it('isolates assistant sessions per Space, resets views on Space switch, uses Space defaultWorkspaceId, and reuses blanks', async () => {
    const h = await boot()
    onTestFinished(async () => { await h.ctx.fiber.dispose() })
    const wsA = 'ws-space-a' as WorkspaceId
    const wsB = 'ws-space-b' as WorkspaceId
    const sessA = 'sess-space-a' as SessionId
    const blankB = 'blank-space-b' as SessionId
    const createdB = 'created-space-b' as SessionId
    const workspacesList = createSnapshotStore<{ items: WorkspaceView[]; archivedSessionIds: SessionId[] }>({
      items: [
        { workspaceId: wsA, path: '/spaces/a', title: 'Space A', sessionIds: [sessA], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
        { workspaceId: wsB, path: '/spaces/b', title: 'Space B', sessionIds: [blankB], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      ],
      archivedSessionIds: [],
    })
    const sessionsList = createSnapshotStore<SessionListState>({
      ids: [sessA, blankB],
      byId: {
        [sessA]: { id: sessA, title: 'Alpha thread', displayTitle: 'Alpha thread', cwd: '/spaces/a', running: false, blank: false, retainedBy: {}, updatedAt: 20 },
        [blankB]: { id: blankB, displayTitle: '', cwd: '/spaces/b', running: false, blank: true, retainedBy: {}, updatedAt: 10 },
      },
      phase: 'ready',
      projectionsBySession: {},
    })
    const createSession = vi.fn(async () => createdB)
    Object.assign(h.ctx.workspaces, { list: workspacesList })
    Object.assign(h.ctx.sessions, { list: sessionsList, create: createSession })

    const scopeRegistry = new WorkspaceSpaceScopeRegistry()
    const spaceA: WorkspaceSpaceScope = {
      activeSpaceId: 'space-a',
      primarySpaceId: 'space-a',
      allowedWorkspaceIds: new Set([wsA]),
      foreignWorkspaceIds: new Set([wsB]),
      boundSessionIds: new Set([sessA]),
      foreignSessionIds: new Set([blankB]),
      defaultWorkspaceId: wsA,
    }
    const spaceB: WorkspaceSpaceScope = {
      activeSpaceId: 'space-b',
      primarySpaceId: 'space-a',
      allowedWorkspaceIds: new Set([wsB]),
      foreignWorkspaceIds: new Set([wsA]),
      boundSessionIds: new Set([blankB]),
      foreignSessionIds: new Set([sessA]),
      defaultWorkspaceId: wsB,
    }
    const scopeStore = createSnapshotStore<WorkspaceSpaceScope>(spaceA)
    const unregisterScope = scopeRegistry.register('test', scopeStore)
    onTestFinished(() => { unregisterScope() })
    await h.fiber.dispose()
    h.registered.length = 0
    Object.assign(h.ctx.uiWorkspace, { spaceScope: scopeRegistry })
    const reloaded = h.ctx.plugin({ inject: [...inject], apply })
    await reloaded.await()
    onTestFinished(async () => { await reloaded.dispose() })

    const root = h.injectedOf(h.seat('rightbar')) as RightbarRootInjected
    const selectedAssistant = () => root.hooks.assistantViews.getSnapshot().find(view => view.selected)?.sessionId

    // Open Space A's session in the assistant.
    h.current.set({ key: sessA })
    await h.ctx.sidebarRight.openAssistant(sessA)
    expect(selectedAssistant()).toBe(sessA)
    expect(root.hooks.assistant.getSnapshot()).toEqual({ open: true, sessionId: sessA })

    // Switching to Space B atomically clears Space A's assistant session and view selection.
    scopeStore.set(spaceB)
    expect(root.hooks.assistant.getSnapshot()).toEqual({ open: false })
    expect(selectedAssistant()).toBeUndefined()

    // Foreign Space A session cannot be opened in Space B.
    await h.ctx.sidebarRight.openAssistant(sessA)
    expect(selectedAssistant()).toBeUndefined()

    // Opening assistant in Space B reuses Space B's existing blank without minting a duplicate.
    await h.ctx.sidebarRight.openAssistant()
    expect(selectedAssistant()).toBe(blankB)
    expect(createSession).not.toHaveBeenCalled()

    // Removing the blank and resolving creates in Space B's defaultWorkspaceId (wsB), never wsA.
    sessionsList.set({ ids: [sessA], byId: { [sessA]: sessionsList.getSnapshot().byId[sessA]! }, phase: 'ready', projectionsBySession: {} })
    workspacesList.set({
      items: [workspacesList.getSnapshot().items[0]!, { ...workspacesList.getSnapshot().items[1]!, sessionIds: [] }],
      archivedSessionIds: [],
    })
    await expect(h.ctx.sidebarRight.resolveOrCreateSession()).resolves.toBe(createdB)
    expect(createSession).toHaveBeenCalledExactlyOnceWith({ workspaceId: wsB })

    // Switching back to Space A restores Space A's remembered assistant session cleanly.
    scopeStore.set(spaceA)
    expect(root.hooks.assistant.getSnapshot()).toMatchObject({ sessionId: sessA })
    expect(selectedAssistant()).toBe(sessA)
  })
})
