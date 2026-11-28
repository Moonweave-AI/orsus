// @vitest-environment jsdom
/** Browser registration of the dashboard main panel and its sidebar entry. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime } from '@moonweaveai/dsh-client-test-runtime'
import { IconDataOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import { registerPages as apply, pagesInject as inject } from '../src/client/pages.ts'
import { en, zh } from '../src/dashboards/locales.ts'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { PANEL_ID } from '../src/dashboards/mount.tsx'
import type { DashboardsPort } from '../src/dashboards/port.ts'
import { port, result, summary, view } from './support.client.ts'
import type { DashboardPulse } from '../src/dashboards/types.ts'
import type { PeekDefinition, PeekId } from '@moonweaveai/dsh-client-ui-layout/client'
import { port as goalsPort } from './goals.support.client.ts'
import { port as automationsPort } from './automations.support.client.ts'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  vi.useRealTimers()
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

async function setup(authenticated = true, pulse?: DashboardPulse, writes: Partial<DashboardsPort> = {}) {
  const runtime = await SlotTestRuntime.create()
  runtimes.push(runtime)
  const scripted = port()
  const loadPulse = vi.fn<NonNullable<DashboardsPort['pulse']>>()
  if (pulse !== undefined) loadPulse.mockResolvedValue(result(pulse))
  const read: DashboardsPort = { ...scripted, ...writes }
  const dashboardPage = pulse === undefined ? read : new Proxy<DashboardsPort>({ ...read, pulse: loadPulse }, {
    get(target, key, receiver) {
      if (key === 'pulse') return (signal: AbortSignal) => loadPulse(signal)
      const member: unknown = Reflect.get(target, key, receiver)
      return member
    },
  })
  const peekDefinitions = new Map<string, PeekDefinition>()
  const openPeek = vi.fn(() => true)
  runtime.ctx.provide('sidePeek', {
    register: (kind: string, definition: PeekDefinition) => {
      peekDefinitions.set(kind, definition)
      return () => { peekDefinitions.delete(kind) }
    },
    open: openPeek, back: () => true, expand: async () => {}, close: () => true,
  })
  const breadcrumbs = vi.fn(() => () => {})
  runtime.ctx.provide('breadcrumbs', { register: breadcrumbs })
  const member = new AbortController()
  const access = { signal: authenticated ? member.signal : undefined, revision: 0 }
  runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => access, subscribe: () => () => {} })
  runtime.remote.provideNamespaces({
    goalsPage: goalsPort(), dashboardPage,
    automationsPage: automationsPort(),
    appCenterPage: { read: async () => ({ ok: true, value: {} }), replace: async () => ({ ok: true, value: {} }) },
  })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  locale.setLocale('en')
  await runtime.declare({
    'main': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
    'shell.peek': { kind: 'keyed', scope: 'root' },
  })
  const handle = await runtime.mount({ inject: [...inject], apply })
  return { runtime, handle, scripted, loadPulse, peekDefinitions, openPeek, breadcrumbs, member }
}

describe('dashboard browser plugin', () => {
  it('waits for the mounted Remote namespace and registers the page and its sidebar entry', async () => {
    const { runtime, handle } = await setup()
    expect(inject).toEqual([
      'slots', 'locale', 'remote.goalsPage', 'uiSpaceMemberAccess', 'remote.dashboardPage', 'sidePeek', 'breadcrumbs',
      'remote.appCenterPage',
    ])
    const main = runtime.slots.entries('main').filter(entry => entry.options !== undefined && 'key' in entry.options && entry.options.key === PANEL_ID)
    expect(main).toHaveLength(1)
    expect(main[0]).toMatchObject({ locale: 'dashboards', options: { key: PANEL_ID } })
    const sidebar = runtime.slots.entries('sidebar.panellist').filter(entry => entry.options !== undefined && 'id' in entry.options && entry.options.id === PANEL_ID)
    expect(sidebar).toHaveLength(1)
    expect(sidebar[0]).toMatchObject({ component: IconDataOutlineRegular })
    expect(sidebar[0]?.options).toMatchObject({ id: PANEL_ID, order: 14 })
    const entry = sidebar[0]
    const label = entry?.options !== undefined && 'label' in entry.options && typeof entry.options.label === 'function'
      ? entry.options.label()
      : undefined
    expect(label).toBe(en.panel)
    expect(runtime.ctx.locale.bind('dashboards')('panel')).toBe(en.panel)
    await handle.dispose()
    expect(runtime.slots.entries('main')).toHaveLength(0)
    expect(runtime.slots.entries('sidebar.panellist')).toHaveLength(0)
  })

  it('renders the page through the main slot with the mounted port', async () => {
    const { runtime, scripted } = await setup()
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByRole('heading', { level: 1 })
    expect(scripted.list).toHaveBeenCalledTimes(1)
  })

  it('opens each pulse drill-down in the side peek and expands it into the owning panel', async () => {
    const { runtime, loadPulse, peekDefinitions, openPeek, breadcrumbs } = await setup(true, {
      tasks: { completed: 1, total: 1, open: 0, rows: [{ id: 'task-1', title: 'Completed task', status: 'done' }] },
      goals: null,
      automations: { total: 2, active: 1, finishedRuns: 2, succeededRuns: 1, rows: [{ id: 'r', title: 'Tag', enabled: true, outcome: null }] },
      load: null,
    })
    expect(breadcrumbs).toHaveBeenCalledWith(PANEL_ID, expect.anything())
    const selectPanel = vi.fn()
    runtime.ctx.provide('layout', {
      selectPanel, panelInfo: runtime.panelInfo, beginNavigation: () => new AbortController().signal,
      toggleSidebar: vi.fn(), openRightbar: vi.fn(), closeRightbar: vi.fn(),
    })
    const registerTargets = await runtime.mount({ inject: ['slots'], apply(ctx) {
      for (const key of ['teams', 'schedules']) {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: key as MainPanelId }, () => null))
      }
    } })
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByRole('region', { name: en['pulse.title'] })
    const definition = peekDefinitions.get('dashboard-pulse')!
    for (const [metric, target] of [['tasks', 'teams'], ['automations', 'schedules']] as const) {
      fireEvent.click(await slot.view.findByRole('button', { name: new RegExp(en[`pulse.${metric}`]) }))
      expect(openPeek).toHaveBeenLastCalledWith({ kind: 'dashboard-pulse', id: metric })
      expect(definition.crumbs(metric as PeekId).getSnapshot()[0]?.label).toBe(en[`pulse.${metric}`])
      await definition.expand(metric as PeekId)
      expect(selectPanel).toHaveBeenLastCalledWith(target)
    }
    expect(() => definition.expand('load' as PeekId)).toThrow(en['pulse.panelUnavailable'])
    const peek = runtime.renderSlot('shell.peek', { id: 'tasks' as PeekId }, { entryKey: 'dashboard-pulse' })
    await peek.view.findByText('Completed task')
    expect(loadPulse).toHaveBeenCalledTimes(2)
    await registerTargets.dispose()
  })

  it('keeps the panel closed until a Space member signs in', async () => {
    const { runtime } = await setup(false)
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    await slot.view.findByText(en['error.unauthenticated'])
    expect(slot.view.queryByRole('heading', { level: 1 })).toBeNull()
  })

  it('refuses an unknown pulse metric and an expansion without a layout', async () => {
    const { runtime, peekDefinitions } = await setup()
    const definition = peekDefinitions.get('dashboard-pulse')!
    expect(() => definition.crumbs('latency' as PeekId)).toThrow('unknown pulse metric "latency"')
    expect(() => definition.expand('goals' as PeekId)).toThrow(en['pulse.panelUnavailable'])
    const crumbs = definition.crumbs('goals' as PeekId)
    expect(definition.crumbs('goals' as PeekId)).toBe(crumbs)
    runtime.ctx.locale.setLocale('zh')
    expect(crumbs.getSnapshot()[0]?.label).toBe(zh['pulse.goals'])
  })

  it('asks a signed-out viewer of a pulse drill-down to sign in', async () => {
    const { runtime, loadPulse } = await setup(false)
    const peek = runtime.renderSlot('shell.peek', { id: 'tasks' as PeekId }, { entryKey: 'dashboard-pulse' })
    expect((await peek.view.findByRole('alert')).textContent).toBe(en['error.unauthenticated'])
    expect(loadPulse).not.toHaveBeenCalled()
  })

  it('opens a summary draft in a Session that can return to the dashboard', async () => {
    const edit = vi.fn<NonNullable<DashboardsPort['edit']>>()
    const { runtime, scripted } = await setup(true, undefined, { edit })
    const shown = { ...view(), canEdit: true }
    scripted.get.mockResolvedValue(result(shown))
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    fireEvent.click(await slot.view.findByRole('button', { name: /Operations/ }))
    fireEvent.click(await slot.view.findByRole('button', { name: en['summary.edit'] }))
    const draft = screen.getByRole('button', { name: en['summary.draft'] })
    await act(async () => { fireEvent.click(draft) })
    expect(screen.getByRole('alert').textContent).toBe(en['error.transport'])
    const startSession = vi.fn<(target: undefined, request: {
      prompt: string
      source: { label: string; restore: () => void }
    }) => void>()
    const selectPanel = vi.fn()
    runtime.ctx.provide('uiWorkspace', { startSession } as never)
    runtime.ctx.provide('layout', { selectPanel, panelInfo: runtime.panelInfo } as never)
    await act(async () => { fireEvent.click(draft) })
    const request = startSession.mock.calls[0]?.[1]
    expect(request).toMatchObject({ fresh: true, label: en['summary.draft'], source: { id: PANEL_ID, label: 'Operations' } })
    expect(request?.prompt).toContain('Open tasks')
    request?.source.restore()
    expect(selectPanel).toHaveBeenCalledWith(PANEL_ID)
    const main = runtime.slots.entries('main').find(entry => entry.options.key === PANEL_ID)
    expect(main?.inject?.()['returnDashboardId']).toSatisfy((read: () => string) => read() === 'dash')
  })

  it('reopens the share dialog on the reloaded dashboard until it is closed', async () => {
    const shared = { ...view({ ...summary(), shared: true }), canShare: true }
    const edit = vi.fn<NonNullable<DashboardsPort['edit']>>()
      .mockResolvedValueOnce({ ok: false, error: new RemoteError('dashboard/conflict', 'private', {}) })
      .mockResolvedValue(result(shared))
    const { runtime, scripted } = await setup(true, undefined, { edit })
    scripted.get.mockResolvedValue(result({ ...view(), canShare: true }))
    const slot = runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    fireEvent.click(await slot.view.findByRole('button', { name: /Operations/ }))
    fireEvent.click(await slot.view.findByRole('button', { name: en.more }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.share }))
    await act(async () => { fireEvent.click(screen.getByRole('switch')) })
    expect(screen.getByRole('alert').textContent).toBe(en['error.conflict'])
    scripted.get.mockResolvedValue(result(shared))
    await act(async () => { fireEvent.click(screen.getByRole('switch')) })
    await vi.waitFor(() => { expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true') })
    expect(edit).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: en['share.done'] }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  async function trashFromPanel(writes: NonNullable<DashboardsPort['setTrashed']>) {
    const opened = await setup(true, undefined, { setTrashed: writes })
    opened.scripted.get.mockResolvedValue(result({ ...view(), canEdit: true }))
    const slot = opened.runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    fireEvent.click(await slot.view.findByRole('button', { name: /Operations/ }))
    fireEvent.click(await slot.view.findByRole('button', { name: en.more }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.delete }))
    vi.useFakeTimers()
    const hold = within(screen.getByRole('dialog')).getByRole('button', { name: en.delete })
    fireEvent.keyDown(hold, { key: 'Enter' })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    vi.useRealTimers()
    await screen.findByText(en['delete.done'])
    return { ...opened, slot }
  }

  const undo = async (): Promise<void> => {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.undo })) })
  }

  it('restores a trashed dashboard from the undo notice and returns to it', async () => {
    const setTrashed = vi.fn<NonNullable<DashboardsPort['setTrashed']>>(async () => result({ ...summary(), headRevisionId: 'trashed-head' }))
    const { slot } = await trashFromPanel(setTrashed)
    await undo()
    expect(setTrashed.mock.calls[1]?.[0]).toEqual({ pageId: 'dash', expectedHeadId: 'trashed-head', trashed: false })
    await slot.view.findByRole('heading', { level: 1, name: 'Operations' })
    expect(screen.queryByText(en['delete.done'])).toBeNull()
  })

  it.each([
    ['refused', async () => ({ ok: false as const, error: new RemoteError('dashboard/conflict', 'private', {}) }), en['error.conflict']],
    ['rejected', async () => { throw new Error('socket') }, en['error.transport']],
  ])('reports a %s restore', async (_label, restore, message) => {
    const setTrashed = vi.fn<NonNullable<DashboardsPort['setTrashed']>>()
      .mockResolvedValueOnce(result(summary())).mockImplementationOnce(restore)
    await trashFromPanel(setTrashed)
    await undo()
    expect(screen.getByRole('alert').textContent).toBe(message)
  })

  it('offers no undo for a Trash move the Host refused', async () => {
    const setTrashed = vi.fn<NonNullable<DashboardsPort['setTrashed']>>(async () =>
      ({ ok: false as const, error: new RemoteError('dashboard/conflict', 'private', {}) }))
    const opened = await setup(true, undefined, { setTrashed })
    opened.scripted.get.mockResolvedValue(result({ ...view(), canEdit: true }))
    const slot = opened.runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    fireEvent.click(await slot.view.findByRole('button', { name: /Operations/ }))
    fireEvent.click(await slot.view.findByRole('button', { name: en.more }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.delete }))
    vi.useFakeTimers()
    fireEvent.keyDown(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }), { key: 'Enter' })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toBe(en['error.conflict'])
    expect(screen.queryByText(en['delete.done'])).toBeNull()
  })

  it('does not restore for a member who has signed out', async () => {
    const setTrashed = vi.fn<NonNullable<DashboardsPort['setTrashed']>>(async () => result(summary()))
    const { member } = await trashFromPanel(setTrashed)
    member.abort()
    await undo()
    expect(setTrashed).toHaveBeenCalledOnce()
  })

  it('withdraws the undo notice when it expires', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const opened = await setup(true, undefined, { setTrashed: async () => result(summary()) })
    opened.scripted.get.mockResolvedValue(result({ ...view(), canEdit: true }))
    const slot = opened.runtime.renderSlot('main', {}, { entryKey: PANEL_ID })
    fireEvent.click(await slot.view.findByRole('button', { name: /Operations/ }))
    fireEvent.click(await slot.view.findByRole('button', { name: en.more }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.delete }))
    fireEvent.keyDown(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }), { key: 'Enter' })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    await screen.findByText(en['delete.done'])
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(screen.queryByText(en['delete.done'])).toBeNull()
    vi.useRealTimers()
  })

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<IconDataOutlineRegular size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
  })
})
