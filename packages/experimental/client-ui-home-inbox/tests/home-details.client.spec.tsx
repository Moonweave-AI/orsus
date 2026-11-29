// @vitest-environment jsdom
/** Home details: customizing sections, task row menus with Undo, and the duplicate check before capture. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { Home } from '../src/home/Home.tsx'
import { en } from '../src/home/locales.ts'
import type { HomeSectionsRequest, HomeTaskUpdateRequest, HomeView } from '../src/home/types.ts'
import { GENERATED_AT, due, ok, port, view } from './support.client.ts'

const fill = (key: keyof typeof en, values: Record<string, string | number>): string =>
  Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), en[key])

if (typeof CSS === 'undefined') vi.stubGlobal('CSS', { escape: (value: string) => value })

afterEach(() => { cleanup(); vi.useRealTimers() })

const sections = (patch: Partial<HomeView['sections']> = {}): HomeView['sections'] => ({
  order: ['away', 'setup', 'needs', 'today'], hidden: [], customizable: true, ...patch,
})
const withTasks = (patch: Partial<HomeView> = {}): HomeView => view({
  due: due([
    { id: 't1', title: 'Send the report', due: new Date(GENERATED_AT - 3_600_000).toISOString(), mine: true, actions: ['start', 'submit'] },
    { id: 't2', title: 'Review the plan', due: new Date(GENERATED_AT + 3_600_000).toISOString(), mine: true, actions: ['accept'] },
  ]),
  captureChoices: {
    projects: [], people: [{ id: 'ada', name: 'Ada' }], agents: [{ id: 'bot', name: 'Analyst' }],
  },
  ...patch,
})

describe('customize Home', () => {
  it('stores each move, hide, and reset and shows the new order at once', async () => {
    const setSections = vi.fn(async (request: HomeSectionsRequest) => ok({ order: request.order, hidden: request.hidden }))
    const mine = port({ getToday: async () => ok(view({ sections: sections() })), setSections: setSections })
    render(<Home port={mine} t={makeTranslate(en)} />)
    fireEvent.click(await screen.findByRole('button', { name: en['customize.open'] }))
    const dialog = await screen.findByRole('dialog')
    const up = (name: string) => within(dialog).getByRole<HTMLButtonElement>('button', { name: fill('customize.up', { section: name }) })
    expect(up(en['section.away']).disabled).toBe(true)
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: fill('customize.down', { section: en['section.today'] }) }).disabled).toBe(true)
    fireEvent.click(up(en['section.today']))
    await waitFor(() => { expect(setSections).toHaveBeenLastCalledWith({ order: ['away', 'setup', 'today', 'needs'], hidden: [] }, undefined) })
    fireEvent.click(await within(dialog).findByRole('button', { name: fill('customize.down', { section: en['section.away'] }) }))
    await waitFor(() => { expect(setSections).toHaveBeenLastCalledWith({ order: ['setup', 'away', 'today', 'needs'], hidden: [] }, undefined) })
    fireEvent.click(await within(dialog).findByRole('button', { name: fill('customize.hide', { section: en['section.needs'] }) }))
    await waitFor(() => { expect(setSections).toHaveBeenLastCalledWith({ order: ['setup', 'away', 'today', 'needs'], hidden: ['needs'] }, undefined) })
    fireEvent.click(await within(dialog).findByRole('button', { name: fill('customize.show', { section: en['section.needs'] }) }))
    await waitFor(() => { expect(setSections).toHaveBeenLastCalledWith({ order: ['setup', 'away', 'today', 'needs'], hidden: [] }, undefined) })
    fireEvent.click(within(dialog).getByRole('button', { name: en['customize.reset'] }))
    await waitFor(() => { expect(setSections).toHaveBeenLastCalledWith({ order: ['away', 'setup', 'needs', 'today'], hidden: [] }, undefined) })
    fireEvent.click(within(dialog).getByRole('button', { name: en['customize.done'] }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the shown layout and says so when a save fails', async () => {
    const refused = vi.fn(async () => { throw new Error('offline') })
    const mine = port({ getToday: async () => ok(view({ sections: sections() })), setSections: refused })
    render(<Home port={mine} t={makeTranslate(en)} />)
    fireEvent.click(await screen.findByRole('button', { name: en['customize.open'] }))
    fireEvent.click(await screen.findByRole('button', { name: fill('customize.up', { section: en['section.today'] }) }))
    expect((await screen.findByRole('alert')).textContent).toContain(en['customize.failed'])
    fireEvent.click(screen.getByRole('button', { name: fill('customize.hide', { section: en['section.today'] }) }))
    await waitFor(() => { expect(refused).toHaveBeenCalledTimes(2) })
  })

  it('reports a Host refusal of a layout as a failed save', async () => {
    const refused = vi.fn(async () => ({ ok: false as const, error: new Error('no') as never }))
    const mine = port({ getToday: async () => ok(view({ sections: sections() })), setSections: refused })
    render(<Home port={mine} t={makeTranslate(en)} />)
    fireEvent.click(await screen.findByRole('button', { name: en['customize.open'] }))
    fireEvent.click(await screen.findByRole('button', { name: fill('customize.up', { section: en['section.today'] }) }))
    expect((await screen.findByRole('alert')).textContent).toContain(en['customize.failed'])
  })

  it('offers no customization without a Host write or member preferences', async () => {
    render(<Home port={port({ getToday: async () => ok(view({ sections: sections({ customizable: false }) })) })} t={makeTranslate(en)} />)
    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('button', { name: en['customize.open'] })).toBeNull()
  })

  it('shows sections in the stored order, omits hidden ones, and offers Show all when none remain', async () => {
    const setSections = vi.fn(async (request: HomeSectionsRequest) => ok({ order: request.order, hidden: request.hidden }))
    const everything = sections({ order: ['today', 'needs', 'away', 'setup'], hidden: ['today', 'needs', 'away', 'setup'] })
    const mine = port({ getToday: async () => ok(view({ sections: everything })), setSections: setSections })
    render(<Home port={mine} t={makeTranslate(en)} />)
    expect(await screen.findByText(en['sections.allHidden'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['sections.showAll'] }))
    await waitFor(() => { expect(setSections).toHaveBeenCalledWith({ order: ['today', 'needs', 'away', 'setup'], hidden: [] }, undefined) })
    const headings = (await screen.findAllByRole('heading', { level: 2 })).map(node => node.textContent)
    expect(headings.indexOf(en['today.title'])).toBeLessThan(headings.indexOf(en['needs.title']))
  })

  it('hides the sections it is told to hide', async () => {
    render(<Home port={port({ getToday: async () => ok(view({ sections: sections({ hidden: ['today'] }) })) })} t={makeTranslate(en)} />)
    await screen.findByRole('heading', { name: en['needs.title'] })
    expect(screen.queryByRole('heading', { name: en['today.title'], level: 2 })).toBeNull()
  })

  it('shows the all-hidden notice without Show all when nothing can be stored', async () => {
    render(<Home port={port({ getToday: async () => ok(view({ sections: sections({ hidden: ['away', 'setup', 'needs', 'today'] }) })) })} t={makeTranslate(en)} />)
    expect(await screen.findByText(en['sections.allHidden'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['sections.showAll'] })).toBeNull()
  })

  it('ignores a failed layout write from Show all', async () => {
    const refused = vi.fn(async () => ({ ok: false as const, error: new Error('no') as never }))
    render(<Home port={port({
      getToday: async () => ok(view({ sections: sections({ hidden: ['away', 'setup', 'needs', 'today'] }) })), setSections: refused,
    })} t={makeTranslate(en)} />)
    fireEvent.click(await screen.findByRole('button', { name: en['sections.showAll'] }))
    await waitFor(() => { expect(refused).toHaveBeenCalled() })
    expect(screen.getByText(en['sections.allHidden'])).toBeTruthy()
  })
})

describe('task row menus', () => {
  const openMenu = async (title: string) => {
    fireEvent.click(await screen.findByRole('button', { name: fill('row.more', { title }) }))
  }
  const choose = (name: string) => { fireEvent.click(screen.getByRole('menuitem', { name })) }

  function mount(update: (request: HomeTaskUpdateRequest) => unknown, extra: Record<string, unknown> = {}) {
    const updateTask = vi.fn(async (request: HomeTaskUpdateRequest) => update(request))
    const mine = port({ getToday: async () => ok(withTasks()), updateTask: updateTask as never })
    const openTaskPeek = vi.fn()
    render(<Home port={mine} t={makeTranslate(en)} openTaskPeek={openTaskPeek} {...extra} />)
    return { updateTask, mine, openTaskPeek }
  }

  it('reschedules to a preset day and restores the previous deadline from Undo', async () => {
    const { updateTask, mine } = mount(() => ok({ outcome: 'updated' as const }))
    await openMenu('Send the report')
    choose(en['row.reschedule'])
    choose(en['row.due.tomorrow'])
    await screen.findByText(fill('row.rescheduled', { title: 'Send the report' }))
    const change = updateTask.mock.calls[0]?.[0]
    expect(change).toMatchObject({ id: 't1', change: { kind: 'due' } })
    expect(JSON.stringify(change)).toMatch(/T00:00:00\.000Z/)
    await waitFor(() => { expect(mine.getToday).toHaveBeenCalledTimes(2) })
    fireEvent.click(await screen.findByRole('button', { name: en['capture.undo'] }))
    await waitFor(() => {
      expect(updateTask).toHaveBeenLastCalledWith({
        id: 't1', change: { kind: 'due', due: new Date(GENERATED_AT - 3_600_000).toISOString() },
      }, undefined)
    })
  })

  it.each([
    ['row.due.today'], ['row.due.monday'], ['row.due.none'],
  ] as const)('sends the %s preset', async (label) => {
    const { updateTask } = mount(() => ok({ outcome: 'updated' as const }))
    await openMenu('Send the report')
    choose(en['row.reschedule'])
    choose(en[label])
    await waitFor(() => { expect(updateTask).toHaveBeenCalledTimes(1) })
    const change = updateTask.mock.calls[0]?.[0].change
    expect(change?.kind).toBe('due')
    if (change?.kind === 'due') expect(change.due === null).toBe(label === 'row.due.none')
  })

  it('advances a task with the actions the Host offers', async () => {
    const { updateTask } = mount(() => ok({ outcome: 'updated' as const }))
    await openMenu('Send the report')
    choose(en['row.start'])
    await screen.findByText(fill('row.started', { title: 'Send the report' }))
    expect(updateTask).toHaveBeenLastCalledWith({ id: 't1', change: { kind: 'advance', action: 'start' } }, undefined)
    await openMenu('Send the report')
    choose(en['row.submit'])
    await waitFor(() => {
      expect(updateTask).toHaveBeenLastCalledWith({ id: 't1', change: { kind: 'advance', action: 'submit', note: en['row.note.submit'] } }, undefined)
    })
    await openMenu('Review the plan')
    choose(en['row.accept'])
    await waitFor(() => {
      expect(updateTask).toHaveBeenLastCalledWith({ id: 't2', change: { kind: 'advance', action: 'accept', note: en['row.note.accept'] } }, undefined)
    })
  })

  it('reassigns to a person, an agent, or nobody', async () => {
    const { updateTask } = mount(() => ok({ outcome: 'updated' as const }))
    for (const [name, assignee] of [
      ['Ada', { kind: 'person', id: 'ada' }], [fill('capture.agent', { name: 'Analyst' }), { kind: 'agent', id: 'bot' }], [en['capture.assigneeNone'], null],
    ] as const) {
      await openMenu('Send the report')
      choose(en['row.reassign'])
      choose(name)
      await waitFor(() => { expect(updateTask).toHaveBeenLastCalledWith({ id: 't1', change: { kind: 'assign', assignee } }, undefined) })
      await screen.findByText(fill('row.assigned', { title: 'Send the report' }))
    }
  })

  it('undoes a reassignment with the inverse the Host returned', async () => {
    const inverse = { kind: 'assign' as const, expectedRevision: 5, assignee: { kind: 'person' as const, id: 'me' } }
    const { updateTask } = mount(() => ok({ outcome: 'updated' as const, undo: inverse }))
    await openMenu('Send the report')
    choose(en['row.reassign'])
    choose('Ada')
    await screen.findByText(fill('row.assigned', { title: 'Send the report' }))
    fireEvent.click(screen.getByRole('button', { name: en['capture.undo'] }))
    await waitFor(() => { expect(updateTask).toHaveBeenLastCalledWith({ id: 't1', change: inverse }, undefined) })
    await screen.findByText(fill('row.assignUndone', { title: 'Send the report' }))
  })

  it('opens the task from the menu', async () => {
    const { openTaskPeek } = mount(() => ok({ outcome: 'updated' as const }))
    await openMenu('Send the report')
    choose(en['row.open'])
    expect(openTaskPeek).toHaveBeenCalledWith('t1')
  })

  it('deletes a task and restores it from Undo', async () => {
    const { updateTask } = mount(() => ok({ outcome: 'updated' as const }))
    await openMenu('Send the report')
    choose(en['row.delete'])
    await screen.findByText(fill('row.deleted', { title: 'Send the report' }))
    fireEvent.click(await screen.findByRole('button', { name: en['capture.undo'] }))
    await waitFor(() => { expect(updateTask).toHaveBeenLastCalledWith({ id: 't1', change: { kind: 'restore' } }, undefined) })
    await screen.findByText(fill('row.restored', { title: 'Send the report' }))
  })

  it('clears the confirmation after its hold time', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    mount(() => ok({ outcome: 'updated' as const }))
    await openMenu('Send the report')
    choose(en['row.delete'])
    await screen.findByText(fill('row.deleted', { title: 'Send the report' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(12_000) })
    expect(screen.queryByText(fill('row.deleted', { title: 'Send the report' }))).toBeNull()
  })

  it('says a task changed first and refreshes the list', async () => {
    const { mine } = mount(() => ok({ outcome: 'changed' as const }))
    await openMenu('Send the report')
    choose(en['row.delete'])
    expect((await screen.findByRole('alert')).textContent).toContain(en['row.changed'])
    await waitFor(() => { expect(mine.getToday).toHaveBeenCalledTimes(2) })
  })

  it.each([
    ['a refused change', () => ({ ok: false as const, error: new Error('no') })],
    ['a transport failure', () => { throw new Error('down') }],
  ])('says the change failed after %s', async (_label, update) => {
    mount(update)
    await openMenu('Send the report')
    choose(en['row.delete'])
    expect((await screen.findByRole('alert')).textContent).toContain(en['row.failed'])
  })

  it('offers no menu without a Host write and drops Open without a peek', async () => {
    render(<Home port={port({ getToday: async () => ok(withTasks()) })} t={makeTranslate(en)} />)
    await screen.findByText('Send the report')
    expect(screen.queryByRole('button', { name: fill('row.more', { title: 'Send the report' }) })).toBeNull()
    cleanup()
    const peekless = port({ getToday: async () => ok(withTasks({ captureChoices: { projects: [], people: [], agents: [] } })), updateTask: (async () => ok({ outcome: 'updated' as const })) })
    render(<Home port={peekless} t={makeTranslate(en)} />)
    await openMenu('Send the report')
    expect(screen.queryByRole('menuitem', { name: en['row.open'] })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: en['row.reassign'] })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: fill('row.more', { title: 'Send the report' }) }))
  })

  it('ignores a second change while one is running and after access ended', async () => {
    let release: (() => void) | undefined
    const slow = vi.fn(() => new Promise((resolve) => { release = () => { resolve(ok({ outcome: 'updated' as const })) } }))
    const access = new AbortController()
    const mine = port({ getToday: async () => ok(withTasks()), updateTask: slow as never })
    render(<Home port={mine} t={makeTranslate(en)} accessSignal={access.signal} />)
    await openMenu('Send the report')
    choose(en['row.delete'])
    expect(screen.getByRole<HTMLButtonElement>('button', { name: fill('row.more', { title: 'Send the report' }) }).disabled).toBe(true)
    await act(async () => { release?.() })
    await waitFor(() => { expect(slow).toHaveBeenCalledTimes(1) })
    act(() => { access.abort() })
    const more = screen.getByRole<HTMLButtonElement>('button', { name: fill('row.more', { title: 'Send the report' }) })
    if (!more.disabled) {
      fireEvent.click(more)
      choose(en['row.delete'])
    }
    expect(slow).toHaveBeenCalledTimes(1)
  })

  it('closes the menu from its own button', async () => {
    mount(() => ok({ outcome: 'updated' as const }))
    await openMenu('Send the report')
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: fill('row.more', { title: 'Send the report' }) }))
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    await openMenu('Send the report')
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
  })
})

describe('duplicate check', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })

  const typeTitle = async (value: string) => {
    const input = await screen.findByRole('textbox', { name: en['capture.label'] })
    fireEvent.change(input, { target: { value } })
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
  }

  it('warns once, asks for a second Add, then creates the task', async () => {
    const newTask = vi.fn(async () => true)
    const findDuplicate = vi.fn(async () => ok({ match: { id: 'x', title: 'Send the report' } }))
    render(<Home port={port({ findDuplicate: findDuplicate })} t={makeTranslate(en)} newTask={newTask} />)
    await typeTitle('send the report')
    expect(findDuplicate).toHaveBeenCalledWith({ title: 'send the report' }, expect.any(AbortSignal))
    expect(screen.getByRole('status').textContent).toContain(fill('capture.duplicate', { title: 'Send the report' }))
    fireEvent.click(screen.getByRole('button', { name: en['capture.check'] }))
    expect(newTask).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toContain(fill('capture.duplicateConfirm', { title: 'Send the report' }))
    fireEvent.click(screen.getByRole('button', { name: en['capture.add'] }))
    await waitFor(() => { expect(newTask).toHaveBeenCalledWith('send the report') })
  })

  it('shows nothing for no match, a failed check, or a cleared title', async () => {
    const results = [ok({}), { ok: false as const, error: new Error('x') }]
    const findDuplicate = vi.fn(async () => results.shift())
    render(<Home port={port({ findDuplicate: findDuplicate as never })} t={makeTranslate(en)} newTask={async () => true} />)
    await typeTitle('first')
    expect(screen.queryByRole('status')).toBeNull()
    await typeTitle('second')
    expect(screen.queryByRole('status')).toBeNull()
    await typeTitle('   ')
    expect(findDuplicate).toHaveBeenCalledTimes(2)
  })

  it('does not block capture when the check call rejects', async () => {
    const findDuplicate = vi.fn(async () => { throw new Error('down') })
    const newTask = vi.fn(async () => true)
    render(<Home port={port({ findDuplicate: findDuplicate })} t={makeTranslate(en)} newTask={newTask} />)
    await typeTitle('anything')
    fireEvent.click(screen.getByRole('button', { name: en['capture.add'] }))
    await waitFor(() => { expect(newTask).toHaveBeenCalledWith('anything') })
  })

  it('drops a check that a newer title replaced', async () => {
    let first: ((value: unknown) => void) | undefined
    const findDuplicate = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { first = resolve }))
      .mockImplementation(async () => ok({}))
    render(<Home port={port({ findDuplicate: findDuplicate as never })} t={makeTranslate(en)} newTask={async () => true} />)
    await typeTitle('old')
    await typeTitle('new')
    await act(async () => { first?.(ok({ match: { id: 'x', title: 'Old' } })) })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('drops a failed check that a newer title replaced', async () => {
    let first: ((reason: unknown) => void) | undefined
    const findDuplicate = vi.fn()
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { first = reject }))
      .mockImplementation(async () => ok({}))
    render(<Home port={port({ findDuplicate: findDuplicate as never })} t={makeTranslate(en)} newTask={async () => true} />)
    await typeTitle('old')
    await typeTitle('new')
    await act(async () => { first?.(new Error('late')) })
    expect(screen.queryByRole('status')).toBeNull()
  })
})
