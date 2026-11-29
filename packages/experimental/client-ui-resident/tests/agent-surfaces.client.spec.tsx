// @vitest-environment jsdom
/** The agent side peeks, the full page, and the seam other pages open them through. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import type { SnapshotStore } from '@moonweaveai/dsh-client-store'
import type { Crumb, PeekId } from '@moonweaveai/dsh-client-ui-layout/client'
import { brandString } from '@moonweaveai/dsh-brand'
import { registerResidentProfile } from '../src/client/mount.ts'
import { en } from '../src/client/locales.ts'
import { AGENT_PANEL } from '../src/client/surfaces.tsx'
import { ok, port, profile, rolePort, RESIDENT } from './support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

interface PeekSpec {
  crumbs(id: PeekId): SnapshotStore<readonly Crumb[]>
  expand(id: PeekId): void
}

/** A controllable Space access source. */
function memberAccess() {
  let snapshot: { revision: number; signal: AbortSignal | undefined } = { revision: 1, signal: new AbortController().signal }
  const listeners = new Set<() => void>()
  return {
    service: {
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    },
    publish(next: { revision: number; signal: AbortSignal | undefined }) {
      snapshot = next
      for (const listener of [...listeners]) listener()
    },
    listeners,
  }
}

async function setup(options: { host?: boolean } = {}) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const scripted = port({
    getProfile: () => Promise.resolve(ok(profile({
      canSetPaused: false, roles: [{ roleId: 'role-held', role: 'Lead', circleId: 'c', circle: 'Growth' }],
    }))),
  })
  const orgChart = rolePort()
  const session = { modelCatalog: vi.fn(async () => ok({
    default: { provider: 'provider', model: 'model' },
    groups: [{ id: 'provider', name: 'Provider', models: [{ id: 'model', name: 'Model A' }] }],
  })) }
  runtime.remote.provideNamespaces({
    residentProfile: scripted, session, ...(options.host === false ? {} : { orgChart }),
  })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    'resident.profile': { kind: 'single', scope: 'root' },
    'resident.profile.directory': { kind: 'single', scope: 'root' },
    'shell.peek': { kind: 'keyed', scope: 'root' },
    'shell.overlay': { kind: 'list', scope: 'root' },
    'main': { kind: 'keyed', scope: 'root' },
  })
  const peeks = new Map<string, PeekSpec>()
  const headings: SnapshotStore<readonly Crumb[]>[] = []
  const sidePeek = {
    register: vi.fn((kind: string, spec: PeekSpec) => { peeks.set(kind, spec); return () => { peeks.delete(kind) } }),
    open: vi.fn(() => true),
    close: vi.fn(() => true),
  }
  const layout = { selectPanel: vi.fn() }
  const withdrawn = vi.fn()
  const breadcrumbs = {
    register: vi.fn((_panel: string, store: SnapshotStore<readonly Crumb[]>) => { headings.push(store); return withdrawn }),
  }
  const access = memberAccess()
  runtime.ctx.provide('sidePeek', sidePeek as never)
  runtime.ctx.provide('layout', layout as never)
  runtime.ctx.provide('breadcrumbs', breadcrumbs as never)
  runtime.ctx.provide('uiSpaceMemberAccess', access.service as never)
  const settings = { openSection: vi.fn() }
  const workspace = { openSession: vi.fn() }
  if (options.host !== false) {
    runtime.ctx.provide('settingsNavigation', settings as never)
    runtime.ctx.provide('uiWorkspace', workspace as never)
  }
  const handle = await runtime.mount({ inject: ['slots', 'locale', 'remote.residentProfile'], apply: registerResidentProfile })
  await vi.waitFor(() => { expect(runtime.ctx.get('uiResidentAgents')).toBeDefined() })
  const agents = runtime.ctx.get('uiResidentAgents')!
  const labels = (store: SnapshotStore<readonly Crumb[]>) => store.getSnapshot().map(crumb => crumb.label)
  return {
    runtime, handle, scripted, orgChart, session, sidePeek, layout, withdrawn, headings, labels, access, settings,
    workspace, agents, peeks, locale,
  }
}

const peekId = (id: string) => brandString<PeekId>(id)

describe('agent side peek', () => {
  it('names the agent in the peek heading once read, in the current language, until access changes', async () => {
    const { runtime, peeks, labels, access, locale } = await setup()
    const spec = peeks.get('resident')!
    const heading = spec.crumbs(peekId(RESIDENT))
    expect(spec.crumbs(peekId(RESIDENT))).toBe(heading)
    expect(labels(heading)).toEqual([en['profile.label']])
    const slot = runtime.renderSlot('shell.peek', { id: peekId(RESIDENT) }, { entryKey: 'resident' })
    await slot.view.findByRole('article')
    await waitFor(() => { expect(labels(heading)).toEqual(['Analyst']) })
    act(() => { locale.setLocale('zh') })
    expect(labels(heading)).toEqual(['Analyst'])
    act(() => { locale.setLocale('en') })
    // The same revision keeps names; a new identity drops them.
    act(() => { access.publish({ revision: 1, signal: new AbortController().signal }) })
    expect(labels(heading)).toEqual(['Analyst'])
    act(() => { access.publish({ revision: 2, signal: undefined }) })
    expect(labels(heading)).toEqual([en['profile.label']])
    expect(slot.view.getByRole('status').textContent).toBe(en['error.unauthenticated'])
    const ended = new AbortController()
    ended.abort()
    act(() => { access.publish({ revision: 3, signal: ended.signal }) })
    expect(slot.view.getByRole('status').textContent).toBe(en['error.unauthenticated'])
  })

  it('closes the peek before opening settings or a Session, through the services the frame offers', async () => {
    const { runtime, sidePeek, workspace, orgChart, scripted } = await setup()
    const slot = runtime.renderSlot('shell.peek', { id: peekId(RESIDENT) }, { entryKey: 'resident' })
    fireEvent.click(await slot.view.findByRole('button', { name: en['profile.openSession'] }))
    expect(sidePeek.close).toHaveBeenCalledOnce()
    expect(workspace.openSession).toHaveBeenCalledExactlyOnceWith('sess-1')
    fireEvent.click(await slot.view.findByRole('tab', { name: en['tab.roles'] }))
    const select = await slot.view.findByRole('combobox', { name: en['roles.assignLabel'] })
    await slot.view.findByRole('option', { name: 'Growth · Analyst' })
    fireEvent.change(select, { target: { value: 'role-free' } })
    fireEvent.click(slot.view.getByRole('button', { name: en['roles.assign'] }))
    await waitFor(() => { expect(orgChart.assign).toHaveBeenCalledOnce() })
    fireEvent.click(await slot.view.findByRole('button', { name: 'Unbind role Lead' }))
    await waitFor(() => { expect(orgChart.endAssignment).toHaveBeenCalledOnce() })
    expect(scripted.openThread).not.toHaveBeenCalled()
  })

  it('opens the model settings from the creation dialog, closing it, and resolves localized plugin titles', async () => {
    const host = await setup()
    host.session.modelCatalog.mockResolvedValue(ok({ default: { provider: 'p', model: 'm' }, groups: [] }))
    host.scripted.pluginCatalog.mockResolvedValue(ok({
      presetId: 'default', unavailable: [], presets: [], plugins: [{
        id: 'files', kind: 'preset', label: 'files', title: { en: 'File tools' }, readTools: [], writeTools: [],
        permissions: ['read'], risky: false, dataDestinations: [],
      }],
    }))
    host.scripted.listRoster.mockResolvedValue(ok({ humans: [], agents: [], canManage: true }))
    host.agents.create()
    host.runtime.renderSlot('shell.overlay', {})
    fireEvent.change(await screen.findByRole('textbox', { name: en['create.name'] }), { target: { value: 'Scout' } })
    fireEvent.click(screen.getByRole('button', { name: en['create.next'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['config.openModelSettings'] }))
    expect(host.settings.openSection).toHaveBeenCalledExactlyOnceWith('models')
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    host.agents.create()
    fireEvent.click(await screen.findByRole('button', { name: en['create.next'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['create.back'] }))
    expect(await screen.findByDisplayValue('Scout')).toBeTruthy()
  })

  it('closes the peek before opening the model settings from an agent profile', async () => {
    const { runtime, session, sidePeek, settings } = await setup()
    session.modelCatalog.mockResolvedValue(ok({ default: { provider: 'p', model: 'm' }, groups: [] }))
    const slot = runtime.renderSlot('shell.peek', { id: peekId(RESIDENT) }, { entryKey: 'resident' })
    fireEvent.click(await slot.view.findByRole('button', { name: en['config.configure'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['config.openModelSettings'] }))
    expect(sidePeek.close).toHaveBeenCalledOnce()
    expect(settings.openSection).toHaveBeenCalledExactlyOnceWith('models')
  })

  it('offers no settings, role, or Session commands when the Host mounts none', async () => {
    const { runtime, session, scripted } = await setup({ host: false })
    session.modelCatalog.mockResolvedValue(ok({ default: { provider: 'p', model: 'm' }, groups: [] }))
    const slot = runtime.renderSlot('shell.peek', { id: peekId(RESIDENT) }, { entryKey: 'resident' })
    await slot.view.findByRole('article')
    fireEvent.click(await slot.view.findByRole('button', { name: en['config.configure'] }))
    await screen.findByText(en['config.noModels'])
    expect(screen.queryByRole('button', { name: en['config.openModelSettings'] })).toBeNull()
    expect(slot.view.queryByRole('button', { name: en['profile.openSession'] })).toBeNull()
    fireEvent.click(await slot.view.findByRole('tab', { name: en['tab.roles'] }))
    expect(slot.view.queryByRole('combobox', { name: en['roles.assignLabel'] })).toBeNull()
    expect(scripted.getProfile).toHaveBeenCalled()
  })

  it('replaces the creation dialog with the created agent, but not after it closed', async () => {
    const { runtime, agents, sidePeek, scripted } = await setup()
    const changed = vi.fn()
    const stop = agents.subscribe(changed)
    const submit = async () => {
      fireEvent.change(await screen.findByRole('textbox', { name: en['create.name'] }), { target: { value: 'Scout' } })
      fireEvent.click(screen.getByRole('button', { name: en['create.next'] }))
      await screen.findByDisplayValue('Provider · Model A')
      fireEvent.click(screen.getByRole('button', { name: en['create.next'] }))
      fireEvent.click(await screen.findByRole('button', { name: en['create.submit'] }))
    }
    expect(agents.create()).toBe(true)
    runtime.renderSlot('shell.overlay', {})
    await submit()
    await waitFor(() => { expect(sidePeek.open).toHaveBeenLastCalledWith({ kind: 'resident', id: 'res-new' }) })
    expect(changed).toHaveBeenCalledOnce()
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    stop()
    expect(scripted.createAgent).toHaveBeenCalledOnce()
  })

  it('opens a stored agent from the dialog of an unconfirmed creation', async () => {
    const { runtime, agents, sidePeek, scripted } = await setup()
    const { RemoteError } = await import('@moonweaveai/dsh-typert-protocol')
    scripted.createAgent.mockResolvedValue({
      ok: false,
      error: new RemoteError('resident-profile/role-unavailable', 'taken', { roleId: 'r', reason: 'occupied', residentId: 'res-7' }),
    })
    agents.create()
    runtime.renderSlot('shell.overlay', {})
    fireEvent.change(await screen.findByRole('textbox', { name: en['create.name'] }), { target: { value: 'Scout' } })
    fireEvent.click(screen.getByRole('button', { name: en['create.next'] }))
    await screen.findByDisplayValue('Provider · Model A')
    fireEvent.click(screen.getByRole('button', { name: en['create.next'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['create.submit'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['create.openStored'] }))
    expect(sidePeek.open).toHaveBeenLastCalledWith({ kind: 'resident', id: 'res-7' })
  })

  it('shows the sign-in notice instead of the dialog without Space access, and closes on request', async () => {
    const { runtime, agents, access } = await setup()
    access.publish({ revision: 2, signal: undefined })
    agents.create()
    runtime.renderSlot('shell.overlay', {})
    expect((await screen.findByRole('status')).textContent).toBe(en['error.unauthenticated'])
    fireEvent.click(screen.getByRole('button', { name: en['create.close'] }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    act(() => { access.publish({ revision: 3, signal: new AbortController().signal }) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('agent full page', () => {
  it('expands a peek into the page with its own heading, and follows later selections', async () => {
    const { runtime, peeks, headings, labels, layout } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: AGENT_PANEL })
    const heading = headings[0]!
    expect(slot.view.getByRole('status').textContent).toBe(en['page.empty'])
    expect(labels(heading)).toEqual([])
    act(() => { peeks.get('resident')!.expand(peekId(RESIDENT)) })
    expect(layout.selectPanel).toHaveBeenLastCalledWith(AGENT_PANEL)
    await slot.view.findByRole('article')
    await waitFor(() => { expect(labels(heading)).toEqual(['Analyst']) })
    act(() => { peeks.get('resident')!.expand(peekId('other')) })
    expect(labels(heading)).toEqual([en['profile.label']])
  })

  it('withdraws its heading, peek, and listeners with the plugin', async () => {
    const { handle, peeks, withdrawn, access, runtime } = await setup()
    expect(peeks.size).toBe(1)
    await handle.dispose()
    expect(peeks.size).toBe(0)
    expect(withdrawn).toHaveBeenCalledOnce()
    expect(access.listeners.size).toBe(0)
    expect(runtime.slots.entries('main')).toHaveLength(0)
    expect(runtime.slots.entries('shell.peek')).toHaveLength(0)
    expect(runtime.slots.entries('shell.overlay')).toHaveLength(0)
  })
})
