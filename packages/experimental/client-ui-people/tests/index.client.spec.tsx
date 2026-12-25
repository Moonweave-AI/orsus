/* oxlint-disable @stylistic/max-len -- one-line fixtures */
// @vitest-environment jsdom
/** Browser entry: registers the panel, the peek, the sidebar entry, the breadcrumbs, and loads the kinds. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply as applyHost } from '../src/index.ts'
import { apply, inject, PANEL_ID, PEOPLE_PEEK } from '../src/client/index.ts'

afterEach(cleanup)

function fakeContext(signal: AbortSignal | undefined | null = new AbortController().signal) {
  const effects: unknown[] = []
  const registered: { slot: string; key?: unknown; id?: unknown; label?: (() => string) | undefined; component: unknown; inject?: (() => unknown) | undefined }[] = []
  const peeks = new Map<string, { crumbs: (id: string) => { getSnapshot: () => readonly { label: string }[]; set: (value: readonly { label: string }[]) => void }; expand: () => void }>()
  const views: Record<string, { byId: Map<string, { name: string }> }> = {
    role: { byId: new Map([['r1', { name: 'Designer' }]]) },
    person: { byId: new Map([['p1', { name: 'Ming' }]]) },
    team: { byId: new Map([['t1', { name: 'Product' }]]) },
  }
  const snapshot = { revision: 1, signal: signal ?? undefined }
  const access = { subscribe: () => () => undefined, getSnapshot: () => snapshot }
  const store = { load: vi.fn(async () => undefined), view: (kind: string) => views[kind], getSnapshot: () => ({ link: 'live' }), subscribe: () => () => undefined }
  const labels: string[] = []
  const selectPanel = vi.fn()
  const adopted: Array<(invite: boolean) => void> = []
  const modelCatalog = vi.fn(async () => ({
    ok: true as const,
    value: {
      default: { provider: 'anthropic', model: 'claude-sonnet' },
      routableProviders: ['anthropic'],
      groups: [{ id: 'anthropic', name: 'Anthropic', models: [{ id: 'claude-sonnet', name: 'Claude Sonnet' }] }],
      failures: [],
    },
  }))
  const ctx = {
    effect: (fn: () => unknown) => { const result = fn(); effects.push(result); return result },
    get: (service: string) => {
      if (service === 'remote.session') return { modelCatalog }
      if (service === 'uiSpaceMembers') return { adoptPage: (open: (invite: boolean) => void) => { adopted.push(open); return () => undefined }, openSignIn: vi.fn() }
      return undefined
    },
    inject: vi.fn(),
    layout: { selectPanel },
    locale: { register: vi.fn(() => () => undefined), bind: () => (key: string) => key, subscribe: (fn: () => void) => { labels.push('s'); fn(); return () => undefined } },
    workspaceStore: store,
    uiSpaceMemberAccess: access,
    sidePeek: { open: vi.fn(), close: vi.fn(), register: (kind: unknown, spec: never) => { peeks.set(String(kind), spec); return () => undefined } },
    breadcrumbs: { register: vi.fn(() => () => undefined) },
    slots: {
      inject: (_slot: string, fn: () => unknown) => { fn() },
      register: (meta: { name: string; key?: unknown; id?: unknown; label?: () => string; inject?: () => unknown }, component: unknown) => { registered.push({ slot: meta.name, key: meta.key, id: meta.id, label: meta.label, component, inject: meta.inject }); return () => undefined },
    },
  }
  return { ctx, registered, peeks, store, access, effects, selectPanel, adopted, modelCatalog }
}

describe('client entry', () => {
  it('declares the services it needs', () => {
    expect(inject).toContain('workspaceStore')
  })

  it('registers the panel, the peek, the sidebar entry, and loads the kinds', () => {
    const { ctx, registered, peeks, store, effects, selectPanel, adopted, modelCatalog } = fakeContext()
    apply(ctx as never)
    expect(store.load).toHaveBeenCalledWith('person')
    expect(registered.map(row => [row.slot, row.key ?? row.id])).toEqual([['shell.peek', PEOPLE_PEEK], ['main', PANEL_ID], ['sidebar.panellist', PANEL_ID]])
    expect(registered[2]!.label!()).toBe('title')
    const injected = registered[1]!.inject!() as { hooks: { model: unknown }; openPeek: (id: string) => void; openMessages: () => void; openInbox: () => void; inviteTrigger: { subscribe: (fn: () => void) => () => void } }
    injected.openPeek('p1')
    injected.openMessages()
    injected.openInbox()
    const onInvite = vi.fn()
    injected.inviteTrigger.subscribe(onInvite)
    adopted[0]!(true)
    expect(selectPanel).toHaveBeenCalledWith('comms-messages')
    expect(selectPanel).toHaveBeenCalledWith('comms-inbox')
    expect(selectPanel).toHaveBeenCalledWith(PANEL_ID)
    expect(onInvite).toHaveBeenCalledTimes(1)
    // Opening the Space members page without asking to invite shows the page only.
    selectPanel.mockClear()
    adopted[0]!(false)
    expect(selectPanel).toHaveBeenCalledWith(PANEL_ID)
    expect(onInvite).toHaveBeenCalledTimes(1)
    expect(modelCatalog).toHaveBeenCalled()
    expect((ctx.sidePeek.open as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toMatchObject({ kind: PEOPLE_PEEK, id: 'p1' })
    const peek = peeks.get(String(PEOPLE_PEEK))!
    const first = peek.crumbs('p1')
    expect(first.getSnapshot().map(crumb => crumb.label)).toEqual(['title', 'Ming'])
    expect(peek.crumbs('p1')).toBe(first)
    expect(peek.crumbs('role:r1').getSnapshot()[1]!.label).toBe('Designer')
    expect(peek.crumbs('team:t1').getSnapshot()[1]!.label).toBe('Product')
    expect(peek.crumbs('missing').getSnapshot()[1]!.label).toBe('missing')
    peek.expand()
    const Icon = registered[2]!.component as (props: { size: number }) => ReactNode
    render(<Icon size={16} />)
    for (const dispose of effects) if (typeof dispose === 'function') (dispose as () => void)()
    applyHost()
  })

  it('announces a cluster requested on the page as a window event with the chosen team', () => {
    const base = fakeContext()
    apply(base.ctx as never)
    const launched = vi.fn()
    const listener = (event: Event) => { launched((event as CustomEvent).detail) }
    window.addEventListener('orsus:launch-org-swarm', listener)
    ;(base.registered[1]!.inject!() as { launchSwarm: (detail: { mode: 'session'; teamId: string }) => void })
      .launchSwarm({ mode: 'session', teamId: 't1' })
    window.removeEventListener('orsus:launch-org-swarm', listener)
    expect(launched).toHaveBeenCalledExactlyOnceWith({ mode: 'session', teamId: 't1' })
  })

  it('delegates openMessages(personId) to uiCommsOpenDm when available and closes sidePeek', () => {
    const base = fakeContext()
    const openDm = vi.fn()
    const withDm = { ...base.ctx, get: (service: string) => service === 'uiCommsOpenDm' ? openDm : base.ctx.get(service) }
    apply(withDm as never)
    const injected = base.registered[1]!.inject!() as { openMessages: (personId?: string) => void }
    injected.openMessages('scout')
    expect(base.ctx.sidePeek.close).toHaveBeenCalledOnce()
    expect(openDm).toHaveBeenCalledWith('scout')
    expect(base.selectPanel).not.toHaveBeenCalledWith('comms-messages')
  })

  it('opens model settings through the settings navigation, or the settings panel without it', () => {
    const base = fakeContext()
    const openSection = vi.fn()
    const withNavigation = { ...base.ctx, get: (service: string) => service === 'settingsNavigation' ? { openSection } : base.ctx.get(service) }
    apply(withNavigation as never)
    const open = (registered: typeof base.registered) => {
      (registered[1]!.inject!() as { openModelSettings: () => void }).openModelSettings()
    }
    open(base.registered)
    expect(openSection).toHaveBeenCalledWith('models')
    expect(base.selectPanel).not.toHaveBeenCalledWith('settings')

    const bare = fakeContext()
    const withoutSection = { ...bare.ctx, get: (service: string) => service === 'settingsNavigation' ? {} : bare.ctx.get(service) }
    apply(withoutSection as never)
    open(bare.registered)
    expect(bare.selectPanel).toHaveBeenCalledWith('settings')
  })

  it('runs without a service lookup, reporting no model catalog and falling back to the settings panel', async () => {
    const { ctx, registered, selectPanel, modelCatalog } = fakeContext()
    apply({ ...ctx, get: undefined } as never)
    ;(registered[1]!.inject!() as { openModelSettings: () => void }).openModelSettings()
    expect(selectPanel).toHaveBeenCalledWith('settings')
    expect(modelCatalog).not.toHaveBeenCalled()
  })

  it('offers the sign-in action of the members service on the unauthenticated notice, and ignores it without a lookup', () => {
    const base = fakeContext(null)
    const openSignIn = vi.fn()
    apply({ ...base.ctx, get: (service: string) => service === 'uiSpaceMembers' ? { adoptPage: () => () => undefined, openSignIn } : base.ctx.get(service) } as never)
    const PageGate = base.registered[1]!.component as () => ReactNode
    render(<PageGate />)
    fireEvent.click(screen.getByRole('button'))
    expect(openSignIn).toHaveBeenCalledOnce()
    cleanup()

    const bare = fakeContext(null)
    apply({ ...bare.ctx, get: undefined } as never)
    const BareGate = bare.registered[1]!.component as () => ReactNode
    render(<BareGate />)
    expect(() => { fireEvent.click(screen.getByRole('button')) }).not.toThrow()
  })

  it('binds the signed-in member and the sign-in dialog of the members service to the page', () => {
    const base = fakeContext()
    const openSignIn = vi.fn()
    const stop = vi.fn()
    const directory = {
      adoptPage: () => () => undefined, openSignIn,
      getSnapshot: () => ({ signedInName: 'Ming' }), subscribe: () => stop,
    }
    apply({ ...base.ctx, get: (service: string) => service === 'uiSpaceMembers' ? directory : base.ctx.get(service) } as never)
    const face = base.registered[1]!.inject!() as {
      openMemberSignIn: () => void
      hooks: { signedInName: { getSnapshot: () => string | null; subscribe: (listener: () => void) => () => void } }
    }
    face.openMemberSignIn()
    expect(openSignIn).toHaveBeenCalledOnce()
    expect(face.hooks.signedInName.getSnapshot()).toBe('Ming')
    expect(face.hooks.signedInName.subscribe(() => undefined)).toBe(stop)
  })

  it('offers no member sign-in without a members service', () => {
    const { ctx, registered } = fakeContext()
    apply({ ...ctx, get: undefined } as never)
    const face = registered[1]!.inject!() as {
      openMemberSignIn?: () => void
      hooks: { signedInName: { getSnapshot: () => string | null; subscribe: (listener: () => void) => () => void } }
    }
    expect(face.openMemberSignIn).toBeUndefined()
    expect(face.hooks.signedInName.getSnapshot()).toBeNull()
    expect(() => { face.hooks.signedInName.subscribe(() => undefined)() }).not.toThrow()
  })

  it('shows the localized unauthenticated notice on the panel and peek before verification', () => {
    const { ctx, registered } = fakeContext(null)
    apply(ctx as never)
    const PeekGate = registered[0]!.component as () => ReactNode
    const PageGate = registered[1]!.component as () => ReactNode
    render(<PeekGate />)
    expect(screen.getByRole('status').textContent).toBe('error.unauthenticated')
    cleanup()
    render(<PageGate />)
    expect(screen.getByRole('status').textContent).toBe('error.unauthenticated')
  })
})
