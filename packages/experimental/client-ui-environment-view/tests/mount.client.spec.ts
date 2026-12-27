// @vitest-environment jsdom
/** Mounting registers the tab type, copy, body, and opener, and leaves with the plugin. */
import assert from 'node:assert/strict'
import { describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotRegistry } from '@moonweaveai/orsus-client-ui-renderer/client'
import type { SidebarRightTabDefinition } from '@moonweaveai/orsus-client-ui-sidebar-right/client'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { TypertRemoteContribution } from '@moonweaveai/orsus-typert-protocol'
import { apply } from '../src/client/index.ts'
import { ENVIRONMENT_ID, ENVIRONMENT_KIND, inject, mountEnvironmentView } from '../src/client/mount.ts'
import type { EnvironmentTargetPillInjected } from '../src/client/EnvironmentTargetPill.tsx'
import type { EnvironmentTabInjected } from '../src/client/EnvironmentTab.tsx'
import type { SignInHandoffBannerInjected } from '../src/client/SignInHandoffBanner.tsx'
import { fakeOf, FakeRemote, SESSION, sid } from './support/client-fakes.client.ts'

const contribution: TypertRemoteContribution = { package: '@moonweaveai/orsus-experimental-client-ui-environment-view', descriptors: [] }

async function fixture(
  mounted: boolean, autoMount = true, extraRootChildren: Record<string, unknown> = {}, workspace: Record<string, unknown> = {},
) {
  const ctx = new Context()
  const unmount = vi.fn(async () => {})
  class TestRemote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(_value: TypertRemoteContribution) { return unmount }
  }
  new TestRemote()
  const remote = new FakeRemote()
  ctx.provide('remote.environmentView', remote)
  ctx.provide('locale', new LocaleRuntime(ctx))
  const definitions: SidebarRightTabDefinition[] = []
  const unregister = vi.fn()
  ctx.provide('sidebarRightTabs', fakeOf<Context['sidebarRightTabs']>({ register: (definition: SidebarRightTabDefinition) => { definitions.push(definition); return unregister } }))
  const sidebar = {
    mounted: createSnapshotStore(mounted ? SESSION : undefined),
    openTab: vi.fn(), openTabIn: vi.fn(), openSessionTab: vi.fn(), resolveOrCreateSession: vi.fn(async () => sid('created')),
  }
  ctx.provide('sidebarRight', fakeOf<Context['sidebarRight']>(sidebar))
  const openSession = vi.fn()
  ctx.provide('uiWorkspace', fakeOf<Context['uiWorkspace']>({ openSession, ...workspace }))
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({
    name: 'root',
    children: { 'sidebar.right.pane.tab.title': { kind: 'keyed', scope: 'session' }, 'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session' }, ...extraRootChildren },
  } as never, () => null)
  const dispose = autoMount ? await mountEnvironmentView(ctx, contribution) : async () => {}
  return { ctx, dispose, unmount, remote, definitions, unregister, sidebar, openSession }
}

describe('mountEnvironmentView', () => {
  it('prepares a resident computer on first use and opens only the verified desktop', async () => {
    const b = await fixture(true)
    const act = vi.fn(async () => ({ ok: true, id: 'change' }))
    b.ctx.provide('workspaceStore' as never, { act, undo: vi.fn() } as never)
    const desk = { residentId: 'atlas', place: 'own', provider: 'docker', environmentId: 'vm1' }
    const snapshot = {
      desks: [] as (typeof desk)[], containerRuntime: { canBootstrapLocalContainer: true, otherProviders: [] },
      agentsWithoutComputer: [{ residentId: 'atlas' }], newComputer: { sizePreset: 'small' },
    }
    const deskLifecycle = vi.fn(async () => {
      snapshot.desks.push(desk)
      return { ok: true, value: snapshot }
    })
    const switchTarget = vi.fn(async () => ({ ok: true, value: { activeTargetId: 'vm1' } }))
      .mockResolvedValueOnce({ ok: true, value: { activeTargetId: 'host' } })
    const listDesks = async () => {
      const value = act.mock.calls.length && snapshot.desks.length === 0
        ? { ...snapshot, desks: [{ residentId: 'atlas', place: 'own', provider: 'docker' }], agentsWithoutComputer: [] }
        : snapshot
      return { ok: true, value }
    }
    Object.assign(b.remote, { listDesks, deskLifecycle, switchTarget })
    const entry = b.ctx.environmentViewTab
    expect(await entry.openAgentComputer(SESSION, 'other')).toBeTruthy()
    expect(act).not.toHaveBeenCalled()
    expect(await entry.openAgentComputer(SESSION, 'atlas')).toBeTruthy()
    expect(b.sidebar.openSessionTab).not.toHaveBeenCalled()
    expect(await entry.openAgentComputer(SESSION, 'atlas')).toBeUndefined()
    expect(act).toHaveBeenCalledTimes(1)
    expect(deskLifecycle).toHaveBeenCalledExactlyOnceWith(SESSION, {
      action: 'give', residentId: 'atlas', source: 'local-docker', sizePreset: 'small',
    }, expect.any(AbortSignal))
    expect(switchTarget).toHaveBeenLastCalledWith(SESSION, 'vm1', expect.any(AbortSignal))
    expect(b.sidebar.openSessionTab).toHaveBeenCalledTimes(1)
    await b.dispose()
  })

  it('opens an agent computer from where the agent is shown, through its main Session', async () => {
    const b = await fixture(true)
    const entry = b.ctx.environmentViewTab
    expect(await entry.openResidentComputer('atlas', 'terminal')).toBeTruthy()
    const openThread = vi.fn(async (): Promise<unknown> => ({ ok: true, value: { sessionId: SESSION } }))
    b.ctx.provide('remote.residentProfile' as never, { openThread } as never)
    b.ctx.provide('workspaceStore' as never, { act: vi.fn(), undo: vi.fn() } as never)
    const desk = { residentId: 'atlas', place: 'own', provider: 'docker', environmentId: 'vm1' }
    Object.assign(b.remote, {
      listDesks: async () => ({ ok: true, value: { desks: [desk] } }),
      deskLifecycle: vi.fn(),
      switchTarget: vi.fn(async () => ({ ok: true, value: { activeTargetId: 'vm1' } })),
    })
    expect(await entry.openResidentComputer('atlas', 'terminal')).toBeUndefined()
    expect(openThread).toHaveBeenCalledWith({ residentId: 'atlas' })
    expect(b.sidebar.openSessionTab).toHaveBeenLastCalledWith(SESSION, 'terminal')
    openThread.mockResolvedValueOnce({ ok: false, error: { message: 'No such agent.' } })
    expect(await entry.openResidentComputer('atlas', 'files')).toBe('No such agent.')
    await b.dispose()
  })

  it('restores an already assigned computer from the charter without replacing its resource settings', async () => {
    const b = await fixture(true)
    const desk = { residentId: 'atlas', place: 'own', provider: 'docker', sizePreset: 'large' }
    const deskLifecycle = vi.fn(async () => ({ ok: true, value: { desks: [{ ...desk, environmentId: 'vm1' }] } }))
    Object.assign(b.remote, {
      listDesks: async () => ({ ok: true, value: { desks: [desk], agentsWithoutComputer: [] } }),
      deskLifecycle, switchTarget: async () => ({ ok: true, value: { activeTargetId: 'vm1' } }),
    })
    expect(await b.ctx.environmentViewTab.openAgentComputer(SESSION, 'atlas')).toBeUndefined()
    expect(deskLifecycle).toHaveBeenCalledExactlyOnceWith(SESSION, {
      action: 'give', residentId: 'atlas', source: 'local-docker', sizePreset: 'large',
    }, expect.any(AbortSignal))
    expect(b.sidebar.openSessionTab).toHaveBeenCalledOnce()
    await b.dispose()
  })

  it('reveals the requested screen task once and ignores visibility changes and late events', async () => {
    type Update = { readonly active: boolean; readonly openSessionId?: string }
    let notify: (value: Update) => void = () => {}
    const detach = vi.fn()
    vi.stubGlobal('orsusDesktop', {
      screen: { subscribe: (listener: typeof notify) => { notify = listener; return detach } },
    })
    try {
      const b = await fixture(true)
      notify({ active: true })
      notify({ active: false, openSessionId: ' ' })
      expect(b.openSession).not.toHaveBeenCalled()
      notify({ active: false, openSessionId: 'screen-task' })
      expect(b.openSession).toHaveBeenCalledWith('screen-task')
      await b.dispose()
      expect(detach).toHaveBeenCalledOnce()
      notify({ active: false, openSessionId: 'later' })
      expect(b.openSession).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('declares the services it needs', () => {
    expect(inject).toEqual(['remote', 'slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'uiWorkspace'])
  })

  it('offers the desktop in the add-tool menu and registers a localized title', async () => {
    const b = await fixture(true)
    const [definition] = b.definitions
    expect(definition).toMatchObject({ id: ENVIRONMENT_ID, kind: ENVIRONMENT_KIND, priority: 'builtin' })
    expect(definition?.title('')).toBe('Browser')
    const [entry, ...others] = definition?.guide ?? []
    expect(others).toEqual([])
    expect(entry).toMatchObject({ id: 'desktop', commandId: 'pane.open.environment' })
    expect(entry?.title()).toBe('Desktop')
    expect(b.ctx.slots.entries('sidebar.right.pane.tab.title')[0]?.options).toMatchObject({ key: ENVIRONMENT_ID })
    await b.dispose()
  })

  it('binds the desktop shortcut to the mounted Session', async () => {
    const b = await fixture(true, false)
    const commands: Array<{ id: string; label: () => string; resolve: () => { status: string; run?: () => void } }> = []
    b.ctx.provide('shortcuts' as never, { register: (command: typeof commands[number]) => { commands.push(command); return () => {} } } as never)
    const dispose = await mountEnvironmentView(b.ctx, contribution)
    await vi.waitFor(() => { expect(commands.some(command => command.id === 'pane.open.environment')).toBe(true) })
    const command = commands.find(item => item.id === 'pane.open.environment')!
    expect(command.label()).toBe('Desktop')
    command.resolve().run?.()
    expect(b.sidebar.openTab).toHaveBeenCalledWith(ENVIRONMENT_KIND)
    b.sidebar.mounted.set(undefined)
    expect(command.resolve().status).toBe('pass')
    await dispose()
  })

  it('steps between the desks of the mounted Session by shortcut, and passes with fewer than two', async () => {
    const b = await fixture(true, false)
    const desk = (id: string) => ({ id, place: 'agent', label: id, provider: 'docker', status: 'running', runState: 'idle' })
    Object.assign(b.remote, {
      listDesks: async () => ({ ok: true, value: { desks: [desk('vm:a'), desk('vm:b')], activeDeskId: 'vm:a' } }),
    })
    const commands: Array<{ id: string; label: () => string; resolve: () => { status: string; run?: () => void } }> = []
    b.ctx.provide('shortcuts' as never, { register: (command: typeof commands[number]) => { commands.push(command); return () => {} } } as never)
    const dispose = await mountEnvironmentView(b.ctx, contribution)
    await vi.waitFor(() => { expect(commands.some(command => command.id === 'computer.desk.next')).toBe(true) })
    const next = commands.find(item => item.id === 'computer.desk.next')!
    const previous = commands.find(item => item.id === 'computer.desk.previous')!
    expect([previous.label(), next.label()]).toEqual(['Previous desk', 'Next desk'])
    expect(next.resolve().status).toBe('pass')
    const entry = b.ctx.slots.entries('sidebar.right.pane.tab')[0]
    assert(typeof entry?.inject === 'function')
    const { model } = Reflect.apply(entry.inject, undefined, [SESSION]) as EnvironmentTabInjected
    model.start()
    await vi.waitFor(() => { expect(model.state.getSnapshot().desks).toBeDefined() })
    const step = next.resolve()
    expect(step.status).toBe('handled')
    step.run?.()
    expect(model.state.getSnapshot().activeDeskId).toBe('vm:b')
    previous.resolve().run?.()
    expect(model.state.getSnapshot().activeDeskId).toBe('vm:a')
    model.dispose()
    await dispose()
  })

  it('keeps only the recorded step positions that are pixels of the screenshot', async () => {
    const b = await fixture(true)
    window.dispatchEvent(new CustomEvent('orsus:computer-dock:focus-frame', { detail: {
      sessionId: SESSION, callId: 'call-marks', surface: 'computer', method: 'click',
      marks: [
        { kind: 'target', label: 'click', bounds: { x: 40, y: 20, w: 0, h: 0 } },
        { kind: 'target', label: 'Send', bounds: { x: 900, y: 500, w: 80, h: 24 } },
        { kind: 'annotate', label: 'Here', n: 2, bounds: { x: 1, y: 2, w: 3, h: 4 } },
        { kind: 'target', label: 'bad' },
      ],
    } }))
    const entry = b.ctx.slots.entries('sidebar.right.pane.tab')[0]
    assert(typeof entry?.inject === 'function')
    const injected = Reflect.apply(entry.inject, undefined, [SESSION]) as EnvironmentTabInjected
    await vi.waitFor(() => { expect(injected.model.state.getSnapshot().focusedStepFrame).not.toBeNull() })
    expect(injected.model.state.getSnapshot().focusedStepFrame?.marks).toEqual([
      { kind: 'point', x: 40, y: 20, w: 0, h: 0 },
      { kind: 'annotate', x: 1, y: 2, w: 3, h: 4, n: 2 },
    ])
    await b.dispose()
  })

  it('gives each Session one model that survives re-renders and a distinct one per Session', async () => {
    const b = await fixture(true)
    const entry = b.ctx.slots.entries('sidebar.right.pane.tab')[0]
    expect(entry?.locale).toBe('environmentView')
    expect(entry?.options).toMatchObject({ key: ENVIRONMENT_ID })
    const face = (sessionId: SessionId): EnvironmentTabInjected => {
      assert(typeof entry?.inject === 'function')
      return Reflect.apply(entry.inject, undefined, [sessionId]) as EnvironmentTabInjected
    }
    const first = face(sid('a'))
    expect(face(sid('a')).model).toBe(first.model)
    expect(face(sid('b')).model).not.toBe(first.model)
    expect(first.hooks.view).toBe(first.model.state)
    // The surface the human chose carries over to the next Session's tab.
    first.model.start()
    await vi.waitFor(() => { expect(first.model.state.getSnapshot().phase).toBe('ready') })
    first.model.select('desktop')
    expect(face(sid('c')).model.state.getSnapshot().surface).toBe('desktop')
    first.model.dispose()
    await b.dispose()
  })

  it('opens the tab in the Session in view, a named Session, or a created one', async () => {
    const b = await fixture(true)
    const opener = b.ctx.environmentViewTab
    await opener.open({ surface: 'desktop' })
    expect(b.sidebar.openTab).toHaveBeenCalledWith(ENVIRONMENT_KIND)
    await opener.open({ sessionId: sid('named') })
    expect(b.openSession).not.toHaveBeenCalled()
    expect(b.sidebar.openSessionTab).toHaveBeenCalledWith('named', ENVIRONMENT_KIND)
    await b.dispose()
    const none = await fixture(false)
    await none.ctx.environmentViewTab.open()
    expect(none.sidebar.openSessionTab).toHaveBeenCalledWith('created', ENVIRONMENT_KIND)
    await none.dispose()
  })

  it('replaces a computer address with the Session and opens the tab on the named surface', async () => {
    const b = await fixture(true, false)
    const hash = createSnapshotStore('#/computer/vm/approve')
    const panelInfo = createSnapshotStore(0)
    const setHash = vi.fn((next: string) => { hash.set(next) })
    b.ctx.provide('layout' as never, { hash, panelInfo, setHash } as never)
    const dispose = await mountEnvironmentView(b.ctx, contribution)
    await vi.waitFor(() => { expect(b.sidebar.openTab).toHaveBeenCalledWith(ENVIRONMENT_KIND) })
    expect(setHash).toHaveBeenCalledWith('#/session', 'replace')
    hash.set('#/computers')
    await Promise.resolve()
    expect(setHash).toHaveBeenCalledOnce()
    await dispose()
  })

  it('opens the computer Session a computer address has, and starts one only when there is none', async () => {
    for (const existing of [true, false]) {
      const startSession = vi.fn((_workspace: unknown, options: { onPrepared: (id: SessionId) => void }) => { options.onPrepared(sid('new')) })
      const b = await fixture(false, false, {}, {
        startSession,
        newSessionTarget: createSnapshotStore({ workspaceId: 'w', label: 'w', path: '/w' }),
        spaceScope: { filterSessions: (list: unknown) => list },
      })
      const { openSession } = b
      const sessions = createSnapshotStore({ phase: 'pending', ids: [] as SessionId[], byId: {}, projectionsBySession: {} })
      b.ctx.provide('sessions' as never, { list: sessions } as never)
      b.ctx.provide('workspaces' as never, { list: createSnapshotStore({ phase: 'ready', items: [], archivedSessionIds: [] }) } as never)
      const hash = createSnapshotStore('#/computer')
      b.ctx.provide('layout' as never, { hash, panelInfo: createSnapshotStore(0), setHash: (next: string) => { hash.set(next) } } as never)
      const dispose = await mountEnvironmentView(b.ctx, contribution)
      await vi.waitFor(() => { expect(hash.getSnapshot()).toBe('#/session') })
      expect(openSession).not.toHaveBeenCalled()
      expect(startSession).not.toHaveBeenCalled()
      sessions.set(existing
        ? { phase: 'ready', ids: [sid('vm')], byId: { vm: { updatedAt: 1 } }, projectionsBySession: { vm: { values: { computerUse: 'own' } } } }
        : { phase: 'ready', ids: [], byId: {}, projectionsBySession: {} })
      await vi.waitFor(() => { expect(b.sidebar.openSessionTab).toHaveBeenCalledWith(existing ? 'vm' : 'new', ENVIRONMENT_KIND) })
      expect(openSession.mock.calls).toEqual(existing ? [['vm']] : [])
      expect(startSession).toHaveBeenCalledTimes(existing ? 0 : 1)
      await dispose()
    }
  })

  it('shows only the computer Session of a computer address in a narrow window', async () => {
    vi.stubGlobal('innerWidth', 390)
    try {
      const b = await fixture(false, false, {}, { spaceScope: { filterSessions: (list: unknown) => list } })
      b.ctx.provide('sessions' as never, { list: createSnapshotStore({
        phase: 'ready', ids: [sid('tab')], byId: { tab: { updatedAt: 1 } }, projectionsBySession: { tab: { values: { computerUse: 'tab' } } },
      }) } as never)
      b.ctx.provide('workspaces' as never, { list: createSnapshotStore({ phase: 'ready', items: [], archivedSessionIds: [] }) } as never)
      const hash = createSnapshotStore('#/computer')
      b.ctx.provide('layout' as never, { hash, panelInfo: createSnapshotStore(0), setHash: (next: string) => { hash.set(next) } } as never)
      const dispose = await mountEnvironmentView(b.ctx, contribution)
      await vi.waitFor(() => { expect(b.openSession).toHaveBeenCalledWith('tab') })
      expect(b.sidebar.openSessionTab).not.toHaveBeenCalled()
      await dispose()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('withdraws the tab before the Remote when the plugin leaves', async () => {
    const b = await fixture(true)
    await b.dispose()
    expect(b.unregister).toHaveBeenCalledOnce()
    expect(b.unmount).toHaveBeenCalledOnce()
    expect(b.ctx.get('environmentViewTab')).toBeUndefined()
  })

  it('withdraws the Remote when the UI cannot register', async () => {
    const ctx = new Context()
    const unmount = vi.fn(async () => {})
    class TestRemote extends Service {
      constructor() { super(ctx, 'remote') }
      async $mount() { return unmount }
    }
    new TestRemote()
    ctx.provide('remote.environmentView', new FakeRemote())
    ctx.provide('locale', new LocaleRuntime(ctx))
    ctx.provide('sidebarRightTabs', fakeOf<Context['sidebarRightTabs']>({ register: () => { throw new Error('duplicate tab') } }))
    ctx.provide('sidebarRight', fakeOf<Context['sidebarRight']>({}))
    ctx.provide('uiWorkspace', fakeOf<Context['uiWorkspace']>({}))
    await ctx.plugin(SlotRegistry)
    await expect(mountEnvironmentView(ctx, contribution)).rejects.toThrow('duplicate tab')
    expect(unmount).toHaveBeenCalledOnce()
  })

  it('mounts the generated environmentView and sshProfiles Remotes through the plugin entry point', async () => {
    const b = await fixture(true, false)
    const dispose = await apply(b.ctx)
    expect(b.definitions).toHaveLength(1)
    await dispose()
    expect(b.unmount).toHaveBeenCalledTimes(2)
  })

  it('opens the composer device manager on the desktop surface for its own session', async () => {
    const b = await fixture(true, true, { 'conversation.composer.location': { kind: 'list', scope: 'session' } })
    try {
      const entry = b.ctx.slots.entries('conversation.composer.location')[0]
      assert(typeof entry?.inject === 'function')
      const otherSession = sid('other-session')
      const injected = Reflect.apply(entry.inject, undefined, [otherSession]) as EnvironmentTargetPillInjected
      injected.model.setDockSize('chip')
      injected.onOpenWorkstation()
      expect(injected.model.state.getSnapshot().dockSize).toBe('docked')
      await vi.waitFor(() => { expect(b.sidebar.openSessionTab).toHaveBeenCalledWith(otherSession, ENVIRONMENT_KIND) })

      expect(injected.model.state.getSnapshot().surface).toBe('desktop')
      injected.model.setDockSize('expanded')
      injected.onOpenWorkstation()
      expect(injected.model.state.getSnapshot().dockSize).toBe('expanded')
      await vi.waitFor(() => { expect(b.sidebar.openSessionTab).toHaveBeenCalledTimes(2) })
    } finally {
      await b.dispose()
    }
  })

  it('feeds the sign-in card and the approval caption from the Session projections and Conversation', async () => {
    const cancel = vi.fn(() => Promise.reject(new Error('refused')))
    const faces: Record<string, unknown> = { computerSignIn: true, sessionActivity: { openApprovals: 1 } }
    const b = await fixture(true, false, { 'conversation.input.dock': { kind: 'list', scope: 'session' } })
    b.ctx.provide('sessions' as never, {
      binding: () => ({ session: { projections: { faceOf: (key: string) => ({
        subscribe: () => () => {}, getSnapshot: () => faces[key],
      }) } } }),
      scope: () => ({ get: () => ({ cancel }) }),
    } as never)
    const dispose = await mountEnvironmentView(b.ctx, contribution)
    const injectOf = (slot: 'conversation.input.dock' | 'sidebar.right.pane.tab') => {
      const entry = b.ctx.slots.entries(slot)[0]
      assert(typeof entry?.inject === 'function')
      return Reflect.apply(entry.inject, undefined, [SESSION]) as Record<string, unknown>
    }
    const card = injectOf('conversation.input.dock') as never as SignInHandoffBannerInjected
    expect(card.hooks.loggedSignIn.getSnapshot()).toBe(true)
    card.hooks.loggedSignIn.subscribe(() => {})()
    card.onStopTask()
    expect(cancel).toHaveBeenCalledOnce()
    card.onOpenTab()
    await vi.waitFor(() => { expect(b.sidebar.openSessionTab).toHaveBeenCalledWith(SESSION, ENVIRONMENT_KIND) })
    await card.onHandBack()
    const tab = injectOf('sidebar.right.pane.tab') as never as EnvironmentTabInjected
    expect(tab.pendingApproval?.getSnapshot()).toBe(true)
    faces['sessionActivity'] = undefined
    expect(tab.pendingApproval?.getSnapshot()).toBe(false)
    await dispose()
  })

  it('counts a stored suspended call as waiting for approval and reports an operation on this computer', async () => {
    const faces: Record<string, unknown> = { computerUse: 'mine' }
    const off = vi.fn()
    const status = createSnapshotStore(new Map<SessionId, { pendingInteraction?: { kind: string } }>())
    const b = await fixture(true, false)
    b.ctx.provide('sessions' as never, {
      binding: () => ({ session: { projections: { faceOf: (key: string) => ({
        subscribe: () => off, getSnapshot: () => faces[key],
      }) } } }),
    } as never)
    b.ctx.provide('uiSession' as never, { sessionStatus: status } as never)
    const dispose = await mountEnvironmentView(b.ctx, contribution)
    const entry = b.ctx.slots.entries('sidebar.right.pane.tab')[0]
    assert(typeof entry?.inject === 'function')
    const tab = Reflect.apply(entry.inject, undefined, [SESSION]) as EnvironmentTabInjected
    const changed = vi.fn()
    const unsubscribe = tab.pendingApproval?.subscribe(changed)
    expect(tab.pendingApproval?.getSnapshot()).toBe(false)
    status.set(new Map([[SESSION, { pendingInteraction: { kind: 'stored-approval' } }]]))
    await vi.waitFor(() => { expect(changed).toHaveBeenCalled() })
    expect(tab.pendingApproval?.getSnapshot()).toBe(true)
    expect(tab.operatesThisComputer?.getSnapshot()).toBe(true)
    unsubscribe?.()
    await dispose()
  })

  it('registers EnvironmentTargetPill once in the composer footer and keeps close scoped to the selected session', async () => {
    const b = await fixture(true, false, {
      'conversation.session.header.actions': { kind: 'list', scope: 'session' },
      'conversation.composer.location': { kind: 'list', scope: 'session' },
      'conversation.input.left': { kind: 'list', scope: 'session' },
    })
    const closeIn = vi.fn()
    Object.assign(b.sidebar, {
      tabsIn: () => [{ id: 'tab-env-1', kind: ENVIRONMENT_KIND }],
      closeIn,
    })
    const providers: Array<() => readonly { readonly id: string; readonly onSelect: () => void }[]> = []
    const disposeProvider = vi.fn()
    b.ctx.provide('commandPalette' as never, {
      registerProvider: (provider: (typeof providers)[number]) => {
        providers.push(provider)
        return disposeProvider
      },
    } as never)

    const dispose = await mountEnvironmentView(b.ctx, contribution)
    const headerEntries = b.ctx.slots.entries('conversation.session.header.actions')
    expect(headerEntries.map(entry => (entry.options as { readonly id?: string }).id)).toEqual(['computer-dock-header-chip'])
    const footerEntries = b.ctx.slots.entries('conversation.composer.location')
    expect(footerEntries.map(entry => (entry.options as { readonly id?: string }).id)).toEqual(['environment-target-pill'])
    expect(b.ctx.slots.entries('conversation.input.left')).toHaveLength(0)
    expect(b.ctx.get('screenSessionEntry')).toBeDefined()
    expect(b.ctx.screenSessionEntry.available).toBe(false)
    Object.assign(b.remote, {
      openFullScreen: vi.fn(async () => ({
        ok: true as const,
        value: { opened: false, errorCode: 'SCREEN_SESSION_UNAVAILABLE', message: 'No screen shell' },
      })),
    })
    await expect(b.ctx.screenSessionEntry.open()).rejects.toThrow('No screen shell')
    // A take-over that fails outside the view opens it instead of staying silent.
    Object.assign(b.remote, { setPaused: vi.fn(async () => { throw new Error('offline') }) })
    b.sidebar.openSessionTab.mockClear()
    await b.ctx.screenSessionEntry.pauseForTakeover(SESSION)
    expect(b.sidebar.openSessionTab).toHaveBeenCalledWith(SESSION, ENVIRONMENT_KIND)
    expect(b.ctx.get('computerDock')).toBeDefined()

    // Focus a recorded step frame via computerDock service -> opens Environment tab and sets focusedStepFrame.
    b.ctx.computerDock.focusFrame({
      sessionId: SESSION,
      callId: 'call-step-1',
      surface: 'browser',
      method: 'click',
      targetApp: 'Chrome',
      targetLabel: 'Sign in',
    })
    await vi.waitFor(() => { expect(b.sidebar.openSessionTab).toHaveBeenCalledWith(SESSION, ENVIRONMENT_KIND) })
    const envTabEntry = b.ctx.slots.entries('sidebar.right.pane.tab')[0]
    assert(typeof envTabEntry?.inject === 'function')
    const focusedInjected = Reflect.apply(envTabEntry.inject, undefined, [SESSION]) as EnvironmentTabInjected
    expect(focusedInjected.model.state.getSnapshot().focusedStepFrame).toMatchObject({
      callId: 'call-step-1',
      caption: 'click · Chrome · Sign in',
    })
    b.ctx.computerDock.backToLive({ sessionId: SESSION, callId: 'call-step-1' })
    expect(focusedInjected.model.state.getSnapshot().focusedStepFrame).toBeNull()

    const tabEntry = b.ctx.slots.entries('sidebar.right.pane.tab')[0]
    assert(typeof tabEntry?.inject === 'function')
    const injected = tabEntry.inject(SESSION as never)
    expect(typeof injected['onClose']).toBe('function')
    ;(injected['onClose'] as () => void)()
    expect(closeIn).toHaveBeenCalledWith(SESSION, 'tab-env-1')

    expect(providers).toHaveLength(1)
    const items = providers[0]?.() ?? []
    expect(items.map(item => item.id)).toEqual(['command:connect-ssh', 'command:open-workstation'])
    items.find(item => item.id === 'command:open-workstation')?.onSelect()
    await vi.waitFor(() => { expect(b.sidebar.openTab).toHaveBeenCalledWith(ENVIRONMENT_KIND) })

    await dispose()
    expect(b.ctx.slots.entries('conversation.composer.location')).toHaveLength(0)
    expect(disposeProvider).toHaveBeenCalledOnce()
  })
})
