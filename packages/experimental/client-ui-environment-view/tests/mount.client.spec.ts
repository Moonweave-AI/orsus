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
import type { EnvironmentTabInjected } from '../src/client/EnvironmentTab.tsx'
import { fakeOf, FakeRemote, SESSION, sid } from './support/client-fakes.client.ts'

const contribution: TypertRemoteContribution = { package: '@moonweaveai/orsus-experimental-client-ui-environment-view', descriptors: [] }

async function fixture(mounted: boolean, autoMount = true, extraRootChildren: Record<string, unknown> = {}) {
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
  ctx.provide('uiWorkspace', fakeOf<Context['uiWorkspace']>({ openSession }))
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({
    name: 'root',
    children: { 'sidebar.right.pane.tab.title': { kind: 'keyed', scope: 'session' }, 'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session' }, ...extraRootChildren },
  } as never, () => null)
  const dispose = autoMount ? await mountEnvironmentView(ctx, contribution) : async () => {}
  return { ctx, dispose, unmount, remote, definitions, unregister, sidebar, openSession }
}

describe('mountEnvironmentView', () => {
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

  it('shares the Browser guide entry and registers a localized title', async () => {
    const b = await fixture(true)
    const [definition] = b.definitions
    expect(definition).toMatchObject({ id: ENVIRONMENT_ID, kind: ENVIRONMENT_KIND, priority: 'builtin' })
    expect(definition?.title('')).toBe('Browser')
    expect(definition?.guide).toBeUndefined()
    expect(b.ctx.slots.entries('sidebar.right.pane.tab.title')[0]?.options).toMatchObject({ key: ENVIRONMENT_ID })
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

  it('registers EnvironmentTargetPill once in the header and keeps close scoped to the selected session', async () => {
    const b = await fixture(true, false, {
      'conversation.session.header.actions': { kind: 'list', scope: 'session' },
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
    expect(headerEntries).toHaveLength(2)
    expect(headerEntries.map(entry => (entry.options as { readonly id?: string }).id)).toEqual([
      'environment-target-pill',
      'computer-dock-header-chip',
    ])
    expect(b.ctx.slots.entries('conversation.input.left')).toHaveLength(0)
    expect(b.ctx.get('screenSessionEntry')).toBeDefined()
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
    expect(disposeProvider).toHaveBeenCalledOnce()
  })
})
