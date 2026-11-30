/* oxlint-disable @stylistic/max-len -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
// @vitest-environment jsdom
/** Calendar page over the store: month and week grids, filters, block dialog, drag and drop, and ICS. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { lab } from '@moonweaveai/dsh-client-ui-primitives'
import { CalendarContainer } from '../src/client/containers.tsx'
import { parseIcs, toIcs } from '../src/client/calendar/Ics.tsx'
import { layoutLanes } from '../src/client/projects/CalendarView.tsx'
import { block, containerProps, milestone, project, task, TODAY } from './support.client.ts'

Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false }) })
afterEach(() => { cleanup(); localStorage.clear() })

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const applied = (undo?: () => Promise<{ ok: boolean }>) => ({ ok: true, value: 'x1', id: 'a1', patches: [], ...(undo === undefined ? {} : { undo: { undo } }) })
const id = (value: string): never => value as never

const kinds = (extra: Parameters<typeof containerProps>[0] = {}): Parameters<typeof containerProps>[0] => ({
  block: ready([block({ who: 'atlas', task: 'CAN-1' }), block({ id: id('b2'), title: 'Sync', kind: 'meeting', from: 14, to: 15, repeat: 'weekly', by: 'atlas' }), block({ id: id('b3'), title: 'Agent run', kind: 'run', from: 9.5, to: 11, state: 'running', who: 'atlas' })]),
  task: ready([task({ id: id('CAN-1'), due: TODAY, assignee: 'atlas' }), task({ id: id('CAN-2'), title: 'Open one', due: null }), task({ id: id('CAN-3'), title: 'Late', due: TODAY + 1, status: 'done' })]),
  milestone: ready([milestone({ at: TODAY })]), project: ready([project()]), label: ready([]), ...extra,
})

function mount(extra: Parameters<typeof containerProps>[0] = {}) {
  const props = containerProps(kinds(extra))
  props.act.mockResolvedValue(applied())
  const toasts: lab.LabToast[] = []
  const view = render(<lab.LabToastContext.Provider value={(toast) => { toasts.push(toast) }}><CalendarContainer {...props} /></lab.LabToastContext.Provider>)
  return { props, toasts, view }
}

const heading = (): string => document.querySelector('[class*="t-heading"]')?.textContent ?? ''
const week = (): void => { fireEvent.click(screen.getByRole('button', { name: 'Week' })) }

describe('Calendar page', () => {
  it('requests its kinds and shows the month with milestones, blocks and due tasks, then navigates', () => {
    const { props } = mount()
    for (const kind of ['block', 'task', 'project', 'label', 'milestone']) expect(props.load).toHaveBeenCalledWith(kind)
    expect(heading()).toBe('December 2026')
    expect(screen.getByText('Beta')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Next'))
    expect(heading()).toBe('January 2027')
    fireEvent.click(screen.getByLabelText('Previous'))
    fireEvent.click(screen.getByText('Today'))
    expect(heading()).toBe('December 2026')
    fireEvent.click(screen.getByRole('button', { name: 'Day' }))
    expect(heading()).toContain('Monday')
    fireEvent.click(screen.getByLabelText('Next'))
    week()
    fireEvent.click(screen.getByLabelText('Next'))
    expect(heading()).toContain('–')
  })

  it('renders loading, error with retry, and the empty state', () => {
    const { view } = mount({ block: { items: [], status: 'loading' } })
    expect(screen.getByRole('status', { name: 'Loading' })).toBeTruthy()
    const failed = containerProps({ block: { items: [], status: 'error' } })
    view.rerender(<CalendarContainer {...failed} />)
    fireEvent.click(screen.getByText('Retry'))
    expect(failed.refetch).toHaveBeenCalled()
    const empty = containerProps({ block: ready([]), task: ready([]), project: ready([]), label: ready([]), milestone: ready([]) })
    view.rerender(<CalendarContainer {...empty} />)
    expect(screen.getByText('Nothing on the calendar')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'New time block' }))
    expect(screen.getByRole('dialog', { name: 'New time block' })).toBeTruthy()
  })

  it('creates a block from a time slot and refuses an empty title', async () => {
    const { props, toasts } = mount()
    week()
    fireEvent.click(screen.getAllByLabelText('10:00 new time block')[0] as HTMLElement)
    const dialog = screen.getByRole('dialog', { name: 'New time block' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(screen.getAllByRole('alert').length).toBeGreaterThan(0)
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Plan' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => { expect(props.act).toHaveBeenCalled() })
    const [name, input] = props.act.mock.calls[0] as [string, Record<string, unknown>]
    expect(name).toBe('createBlock')
    expect(input).toMatchObject({ title: 'Plan', from: 10, to: 11, kind: 'focus' })
    await waitFor(() => { expect(toasts.some(x => x.title === 'Time block created')).toBe(true) })
  })

  it('edits, duplicates and deletes a block, and opens a running run read-only', async () => {
    const { props } = mount()
    week()
    fireEvent.click(screen.getAllByTitle(/^Focus time/)[0] as HTMLElement)
    const dialog = screen.getByRole('dialog', { name: 'Edit time block' })
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Deep work' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('updateBlock', expect.objectContaining({ id: 'b1' }), undefined) })
    fireEvent.click(screen.getAllByTitle(/^Focus time/)[0] as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate to next day' }))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('createBlock', expect.objectContaining({ day: TODAY + 1 }), undefined) })
    fireEvent.click(screen.getAllByTitle(/^Focus time/)[0] as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('deleteBlock', expect.objectContaining({ id: 'b1' }), undefined) })
    fireEvent.click(screen.getAllByTitle(/^Agent run/)[0] as HTMLElement)
    expect(screen.getByRole('dialog', { name: 'Agent run' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('schedules a run from the New menu and filters by layer and person', () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: /New/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Schedule an agent run/ }))
    expect(screen.getByRole('dialog', { name: 'New time block' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByTestId('cal-filter'))
    fireEvent.click(screen.getByRole('switch', { name: 'Agent runs' }))
    fireEvent.click(screen.getByRole('checkbox', { name: /Launch/ }))
    expect(screen.getByTestId('cal-filter').textContent).toContain('2')
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.getByTestId('cal-filter').textContent).not.toContain('·')
  })

  it('moves a due task by dropping it on another day', async () => {
    const { props } = mount()
    const chip = screen.getByText('Late').closest('button') as HTMLElement
    const cell = screen.getByText('Beta').closest('[data-today]') as HTMLElement
    const data = { getData: (k: string) => (k === 'text/plain' ? 'CAN-3' : ''), setData: () => undefined }
    fireEvent.dragStart(chip, { dataTransfer: data })
    fireEvent.dragOver(cell, { dataTransfer: data })
    fireEvent.drop(cell, { dataTransfer: data })
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('updateTask', expect.objectContaining({ id: 'CAN-3' }), undefined) })
  })

  it('exports and imports ICS text', async () => {
    const { props, toasts } = mount()
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Import and export/ }))
    expect(screen.getByText(/BEGIN:VCALENDAR/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    fireEvent.change(screen.getByLabelText('.ics'), { target: { value: 'BEGIN:VEVENT\nDTSTART:20261214T100000\nDTEND:20261214T110000\nSUMMARY:Planning\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:Bad\nEND:VEVENT' } })
    expect(screen.getByText(/bad DTSTART/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Import 1' }))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('createBlock', expect.objectContaining({ title: 'Planning', from: 10 }), undefined) })
    expect(toasts.some(x => x.title === 'Imported 1 events')).toBe(true)
  })

  it('creates a task from the New menu', () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: /New/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Task/ }))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
})

describe('calendar helpers', () => {
  it('lays overlapping blocks side by side', () => {
    const b = (i: string, from: number, to: number) => ({ id: i, title: [i, i] as [string, string], day: 0, from, to, who: null, kind: 'focus' as const })
    const lanes = layoutLanes([b('a', 9, 11), b('b', 10, 12), b('c', 13, 14)])
    expect(lanes.get('a')).toEqual({ lane: 0, n: 2 })
    expect(lanes.get('b')).toEqual({ lane: 1, n: 2 })
    expect(lanes.get('c')).toEqual({ lane: 0, n: 1 })
  })

  it('round trips ICS and reports unplaceable events', () => {
    const text = toIcs([{ id: 'b1', title: ['A', 'A'], day: 1, from: 9, to: 10.5, who: null, kind: 'run', repeat: 'weekdays' }, { id: 'b2', title: ['B', 'B'], day: 2, from: 9, to: 10, who: null, kind: 'focus', repeat: 'weekly' }], TODAY)
    expect(text).toContain('RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR')
    const back = parseIcs(text, TODAY)
    expect(back[0]).toMatchObject({ summary: 'A', day: 1, from: 9, to: 10.5 })
    const bad = parseIcs('BEGIN:VEVENT\nSUMMARY:x\nDTSTART:20261214T100000\nDTEND:20261215T100000\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:y\nDTSTART:20261214T110000\nDTEND:20261214T100000\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:z\nDTSTART:20261214T030000\nDTEND:20261214T040000\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:w\nDTSTART:20261214T090000\nEND:VEVENT', TODAY)
    expect(bad.map(e => e.error)).toEqual(['spans several days', 'ends before it starts', 'outside 08:00-20:30', 'bad DTEND'])
  })
})
