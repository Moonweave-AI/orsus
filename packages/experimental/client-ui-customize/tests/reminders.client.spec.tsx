// @vitest-environment jsdom
/** Session reminders on the Automations page: the Host list, who set each one, opening its Session, and deletion. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { makeTranslate, SlotTestRuntime } from '@moonweaveai/orsus-client-test-runtime'
import { AutomationsPage } from '../src/client/Automations.tsx'
import * as clientEntry from '../src/client/index.ts'
import type { CustomizeModel } from '../src/client/controller.ts'
import { en } from '../src/client/locales.ts'
import { ReminderSource, type ReminderDeps, type ReminderModel } from '../src/client/reminders.ts'

const t = makeTranslate(en)
const runtimes: SlotTestRuntime[] = []
afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

const entry = (id: string, patch: Record<string, unknown> = {}) => ({
  id, sessionId: 's1', title: `title ${id}`, prompt: `prompt ${id}`, scheduledAt: '2027-01-02T03:04:00.000Z', status: 'active', ...patch,
})

function harness(entries: unknown[]) {
  const listeners: Array<() => void> = []
  const stopped = vi.fn()
  const schedule = {
    catalog: vi.fn(async () => ({ ok: true as const, value: entries })),
    delete: vi.fn(async () => ({ ok: true as const, value: { deleted: true } })),
    setTrashed: vi.fn(async () => ({ ok: true as const, value: { stored: true } })),
  }
  const views: Record<string, unknown[]> = {
    session: [{ id: 'w1', sessionId: 's1', agent: 'a1', title: 'Weekly review' }, { id: 'w2', sessionId: 's2', agent: 'gone', title: 's2' }],
    person: [{ id: 'a1', name: 'Atlas' }, { id: 'u1', name: 'Chika' }],
  }
  const follow = (listener: () => void) => { listeners.push(listener); return stopped }
  const store = { view: (kind: string) => ({ items: views[kind] ?? [] }), subscribe: follow, load: vi.fn(async () => undefined) }
  const deps: ReminderDeps = {
    schedule: schedule as never,
    store: store as never,
    sessions: () => ({ getSnapshot: () => ({ byId: { s1: { displayTitle: 'listed one' }, s2: { displayTitle: 'listed two' } } }), subscribe: follow }),
    subscribeChanged: follow,
    subscribeReset: follow,
  }
  return { source: new ReminderSource(deps), deps, schedule, store, listeners, stopped }
}

describe('ReminderSource', () => {
  it('names the setter and Session of each reminder, orders ended ones last, and follows changes until stopped', async () => {
    const h = harness([
      entry('ended', { status: 'inactive' }),
      entry('paused', { paused: true, sessionId: 's2' }),
      entry('review', { reviewRequired: true, sessionId: 'missing', reminder: { from: 'u1', to: [] } }),
    ])
    const stop = h.source.start()
    await waitFor(() => { expect(h.source.source.getSnapshot().status).toBe('ready') })
    expect(h.store.load).toHaveBeenCalledWith('session')
    const rows = h.source.source.getSnapshot().rows
    expect(rows.map(row => [row.id, row.state])).toEqual([['paused', 'paused'], ['review', 'review'], ['ended', 'ended']])
    expect(rows[0]).toMatchObject({ setBy: { kind: 'agent' }, sessionTitle: 'listed two', canOpen: true })
    expect(rows[0]!.setBy.name).toBeUndefined()
    expect(rows[1]).toMatchObject({ setBy: { kind: 'person', name: 'Chika' }, canOpen: false })
    expect(rows[1]!.sessionTitle).toBeUndefined()
    expect(rows[2]).toMatchObject({ setBy: { kind: 'agent', name: 'Atlas' }, sessionTitle: 'Weekly review', instruction: 'prompt ended' })
    h.schedule.catalog.mockResolvedValue({ ok: true, value: [] })
    for (const listener of h.listeners) listener()
    await waitFor(() => { expect(h.source.source.getSnapshot().rows).toEqual([]) })
    stop()
    expect(h.stopped).toHaveBeenCalledTimes(h.listeners.length)
  })

  it('takes Session titles from the recorded work where no Session list exists', async () => {
    const h = harness([entry('one', { sessionId: 's1' })])
    const source = new ReminderSource({ ...h.deps, sessions: () => undefined })
    await source.reload()
    expect(source.source.getSnapshot().rows[0]).toMatchObject({ sessionTitle: 'Weekly review', canOpen: false })
  })

  it('hides the list from a caller the Host refuses and reports another failure', async () => {
    const h = harness([entry('one')])
    await h.source.reload()
    h.schedule.catalog.mockResolvedValue({ ok: false, error: { message: 'offline' } } as never)
    await h.source.reload()
    expect(h.source.source.getSnapshot()).toMatchObject({ status: 'error', rows: [{ id: 'one' }] })
    h.schedule.catalog.mockResolvedValue({ ok: false, error: { message: 'transport failure for x: HTTP 401' } } as never)
    await h.source.reload()
    expect(h.source.source.getSnapshot()).toEqual({ status: 'refused', rows: [] })
  })

  it('drops the answer of a superseded read', async () => {
    const h = harness([])
    let late: (value: unknown) => void = () => undefined
    h.schedule.catalog.mockImplementationOnce(() => new Promise((resolve) => { late = resolve }) as never)
    const first = h.source.reload()
    await h.source.reload()
    late({ ok: true, value: [entry('stale')] })
    await first
    expect(h.source.source.getSnapshot().rows).toEqual([])
  })

  it('deletes through the owning Session and discards a proposal that waits for approval', async () => {
    const h = harness([entry('one'), entry('two', { reviewRequired: true })])
    await h.source.reload()
    await expect(h.source.remove('one' as never)).resolves.toBe(true)
    expect(h.schedule.delete).toHaveBeenCalledWith({ sessionId: 's1', id: 'one' })
    await expect(h.source.remove('two' as never)).resolves.toBe(true)
    expect(h.schedule.setTrashed).toHaveBeenCalledWith({ sessionId: 's1', id: 'two', trashed: true, reviewRequired: true })
    await expect(h.source.remove('absent' as never)).resolves.toBe(false)
    h.schedule.delete.mockResolvedValue({ ok: false, error: { message: 'HTTP 403' } } as never)
    await expect(h.source.remove('one' as never)).resolves.toBe(false)
    h.schedule.setTrashed.mockResolvedValue({ ok: true, value: { stored: false } })
    await expect(h.source.remove('two' as never)).resolves.toBe(false)
  })
})

const model = (patch: Partial<CustomizeModel> = {}): CustomizeModel => ({
  status: 'ready', online: true, trashed: [], agents: [], plugins: [], connectors: [], skills: [], automations: [], projects: [], ...patch,
})
const row = (id: string, patch: Partial<ReminderModel['rows'][number]> = {}): ReminderModel['rows'][number] => ({
  id: id as never, sessionId: 's1' as never, title: id, instruction: `do ${id}`, setBy: { kind: 'agent', name: 'Atlas' },
  nextAt: '2027-01-02T03:04:00.000Z', state: 'active', sessionTitle: 'Weekly review', canOpen: true, ...patch,
})

function mount(reminders: ReminderModel, value = model()) {
  const reminderCommands = { reload: vi.fn(), remove: vi.fn(async () => true), openSession: vi.fn() }
  render(<AutomationsPage
    t={t} useModel={select => select(value)} commands={{} as never}
    useReminders={select => select(reminders)} reminderCommands={reminderCommands}
  />)
  return reminderCommands
}

describe('reminders on the Automations page', () => {
  it('lists each reminder with its setter and Session, opens it, and deletes after the question', async () => {
    const commands = mount({ status: 'ready', rows: [
      row('standup'),
      row('old', { state: 'ended', canOpen: false, sessionTitle: undefined, setBy: { kind: 'person' }, instruction: 'old' }),
      row('plain', { setBy: { kind: 'agent' } }),
    ] })
    const table = screen.getByRole('table', { name: en.reminders })
    expect(within(table).getByText(en.reminderSetBy.replace('{name}', 'Atlas'))).toBeTruthy()
    expect(within(table).getByText(en.reminderSetBy.replace('{name}', en.reminderAMember))).toBeTruthy()
    expect(within(table).getByText(en.reminderSetBy.replace('{name}', en.reminderAnAgent))).toBeTruthy()
    expect(within(table).getByText(en.reminderUnknownSession)).toBeTruthy()
    const openOld = screen.getByRole('button', { name: en.openSessionOf.replace('{name}', 'old') })
    expect((openOld as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en.openSessionOf.replace('{name}', 'standup') }))
    expect(commands.openSession).toHaveBeenCalledWith('s1')
    fireEvent.click(screen.getByRole('button', { name: en.deleteAutomation.replace('{name}', 'standup') }))
    expect(commands.remove).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }))
    expect(commands.remove).toHaveBeenCalledWith('standup')
    expect(await screen.findByText(en.reminderDeleted)).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: en.search }), { target: { value: 'nothing at all' } })
    expect(screen.getByText(en.noMatches)).toBeTruthy()
  })

  it('writes the next time in the interface language, whatever the browser prefers', () => {
    for (const [lang, month] of [['en', /Jan \d/], ['zh-CN', /1月\d日/]] as const) {
      document.documentElement.lang = lang
      mount({ status: 'ready', rows: [row('one')] })
      expect(screen.getByText(month)).toBeTruthy()
      cleanup()
    }
    document.documentElement.removeAttribute('lang')
  })

  it('takes the earlier notice away before the next deletion is answered', async () => {
    const commands = mount({ status: 'ready', rows: [row('standup'), row('review')] })
    const remove = (name: string): void => {
      fireEvent.click(screen.getByRole('button', { name: en.deleteAutomation.replace('{name}', name) }))
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }))
    }
    remove('standup')
    expect(await screen.findByText(en.reminderDeleted)).toBeTruthy()
    commands.remove.mockImplementationOnce(() => new Promise<boolean>(() => undefined))
    remove('review')
    expect(screen.queryByText(en.reminderDeleted)).toBeNull()
  })

  it('says when a deletion fails, both by answer and by rejection', async () => {
    const commands = mount({ status: 'ready', rows: [row('standup')] })
    for (const fail of [async () => false, async () => { throw new Error('offline') }]) {
      commands.remove.mockImplementationOnce(fail)
      fireEvent.click(screen.getByRole('button', { name: en.deleteAutomation.replace('{name}', 'standup') }))
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }))
      await waitFor(() => { expect(screen.getByText(en.reminderDeleteFailed)).toBeTruthy() })
    }
    fireEvent.click(screen.getByRole('button', { name: en.deleteAutomation.replace('{name}', 'standup') }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.deleteAutomation.replace('{name}', 'standup') }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.close }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(commands.remove).toHaveBeenCalledTimes(2)
  })

  it('offers no deletion to a viewer', () => {
    mount({ status: 'ready', rows: [row('standup')] }, model({ viewer: true }))
    expect(screen.queryByRole('button', { name: en.deleteAutomation.replace('{name}', 'standup') })).toBeNull()
  })

  it('is absent without reminders, while loading, and when refused, and offers a retry after a failure', () => {
    for (const status of ['ready', 'loading', 'refused'] as const) {
      mount({ status, rows: [] })
      expect(screen.queryByRole('region', { name: en.reminders })).toBeNull()
      cleanup()
    }
    const commands = mount({ status: 'error', rows: [] })
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(commands.reload).toHaveBeenCalledOnce()
  })
})

describe('reminder registration', () => {
  it('reads the Schedule Remote where it exists, opens Sessions, and empties the list when it goes away', async () => {
    const h = harness([entry('one')])
    const openSession = vi.fn()
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const access = { signal: new AbortController().signal, revision: 0 }
    runtime.ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => access, subscribe: () => () => undefined })
    runtime.ctx.provide('breadcrumbs', { register: () => () => undefined } as never)
    runtime.ctx.provide('layout', { selectPanel: vi.fn() } as never)
    const view = { status: 'ready', refreshing: false, items: [], byId: new Map() }
    runtime.ctx.provide('workspaceStore', {
      view: () => view, getSnapshot: () => ({ link: 'live' }), subscribe: () => () => undefined, load: vi.fn(async () => undefined),
    } as never)
    runtime.ctx.provide('uiWorkspace', { openSession } as never)
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')
    await runtime.declare({
      'main': { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
      'settings.section': { kind: 'list', scope: 'root' },
      'settings.models.footer': { kind: 'list', scope: 'root' },
    })
    runtime.remote.provideNamespaces({ schedule: h.schedule })
    const handle = await runtime.mount(clientEntry)
    const registration = runtime.slots.entries('main').find(item => item.options['key'] === clientEntry.AUTOMATIONS_PANEL_ID)!
    const face = registration.inject!() as {
      hooks: { reminders: { getSnapshot(): ReminderModel } }
      reminderCommands: { reload(): void; remove(id: string): Promise<boolean>; openSession(id: string): void }
    }
    await waitFor(() => { expect(face.hooks.reminders.getSnapshot().status).toBe('ready') })
    face.reminderCommands.reload()
    await expect(face.reminderCommands.remove('one')).resolves.toBe(true)
    face.reminderCommands.openSession('s1')
    expect(openSession).toHaveBeenCalledWith('s1')
    await handle.dispose()
    expect(face.hooks.reminders.getSnapshot().status).toBe('refused')
    face.reminderCommands.reload()
    await expect(face.reminderCommands.remove('one')).resolves.toBe(false)
  })
})
