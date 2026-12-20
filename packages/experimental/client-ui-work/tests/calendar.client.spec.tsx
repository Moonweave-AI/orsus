/* oxlint-disable @stylistic/max-len -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
// @vitest-environment jsdom
/** Calendar page over the store: month and week grids, filters, block dialog, drag and drop, and ICS. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { CalendarContainer } from '../src/client/containers.tsx'
import { parseIcs, toIcs } from '../src/client/calendar/Ics.tsx'
import { BlockDialog } from '../src/client/projects/BlockDialog.tsx'
import { CalendarView, layoutLanes } from '../src/client/projects/CalendarView.tsx'
import { WorkProvider, buildModel } from '../src/client/projects/model.tsx'
import { block, containerProps, milestone, project, stateOf, t, task, TODAY } from './support.client.ts'

Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false }) })
afterEach(() => { cleanup(); localStorage.clear() })

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const applied = (undo?: () => Promise<{ ok: boolean }>) => ({ ok: true, value: 'x1', id: 'a1', patches: [], ...(undo === undefined ? {} : { undo: { undo } }) })
const id = (value: string): never => value as never

const PEOPLE = [
  { id: id('me'), rev: 1, name: 'Me', kind: 'human' as const, initials: 'ME' },
  { id: id('atlas'), rev: 1, name: 'Atlas', kind: 'agent' as const, initials: 'AT' },
  { id: id('nova'), rev: 1, name: 'Nova', kind: 'agent' as const, initials: 'NO' },
]

const kinds = (extra: Parameters<typeof containerProps>[0] = {}): Parameters<typeof containerProps>[0] => ({
  block: ready([
    block({ who: 'atlas', task: 'CAN-1' }),
    block({ id: id('b2'), title: 'Sync', kind: 'meeting', from: 14, to: 15, repeat: 'weekly', by: 'atlas' }),
    block({ id: id('b3'), title: 'Agent run', kind: 'run', from: 9.5, to: 11, state: 'running', who: 'atlas' }),
  ]),
  task: ready([
    task({ id: id('CAN-1'), due: TODAY, assignee: 'atlas' }),
    task({ id: id('CAN-2'), title: 'Open one', due: null }),
    task({ id: id('CAN-3'), title: 'Late', due: TODAY + 1, status: 'done' }),
  ]),
  milestone: ready([milestone({ at: TODAY })]),
  project: ready([project()]),
  label: ready([]),
  person: ready(PEOPLE),
  ...extra,
})

function mount(extra: Parameters<typeof containerProps>[0] = {}) {
  const props = containerProps(kinds(extra))
  props.act.mockResolvedValue(applied())
  const toasts: kit.LabToast[] = []
  const view = render(<kit.LabToastContext.Provider value={(toast) => { toasts.push(toast) }}><CalendarContainer {...props} /></kit.LabToastContext.Provider>)
  return { props, toasts, view }
}

const heading = (): string => document.querySelector('[class*="t-heading"]')?.textContent ?? ''
const week = (): void => { fireEvent.click(screen.getByRole('button', { name: 'Week' })) }

describe('Calendar page', () => {
  it('requests its kinds and shows the month with milestones, blocks and due tasks, then navigates', () => {
    const { props } = mount()
    for (const kind of ['block', 'task', 'project', 'label', 'milestone']) expect(props.load).toHaveBeenCalledWith(kind)
    expect(heading()).toBe('December 2026')
    expect(screen.getAllByText('Beta').length).toBeGreaterThan(0)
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
    expect(screen.queryByRole('button', { name: 'New time block' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Time block' }))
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
    fireEvent.click(screen.getAllByTitle(/^Sync/)[0] as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Delete series' }))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('deleteBlock', expect.objectContaining({ id: 'b2' }), undefined) })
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
    // Open Time block while already in week mode and click Milestone no-op
    fireEvent.click(screen.getByRole('button', { name: /New/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Time block/ }))
    expect(screen.getByRole('dialog', { name: 'New time block' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: /New/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Milestone/ }))
    // Filter popover: toggle layer off/on, project on/off, person on/off, close via Escape
    fireEvent.click(screen.getByTestId('cal-filter'))
    const agentSwitch = screen.getByRole('switch', { name: 'Agent runs' })
    fireEvent.click(agentSwitch)
    fireEvent.click(agentSwitch)
    fireEvent.click(agentSwitch)
    const projBox = screen.getByRole('checkbox', { name: /Launch/ })
    fireEvent.click(projBox)
    fireEvent.click(projBox)
    fireEvent.click(projBox)
    const personBox = screen.getByRole('checkbox', { name: /Atlas/ })
    fireEvent.click(personBox)
    expect(screen.getByTestId('cal-filter').textContent).toContain('3')
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.getByTestId('cal-filter').textContent).not.toContain('·')
    fireEvent.keyDown(document, { key: 'Escape' })
  })

  it('moves a due task by dropping it on another day, and handles block drops and month cell actions', async () => {
    const { props } = mount({
      task: ready([
        task({ id: id('CAN-1'), due: TODAY, assignee: 'atlas' }),
        task({ id: id('CAN-2'), title: 'Open one', due: null }),
        task({ id: id('CAN-3'), title: 'Late', due: TODAY + 1, status: 'done' }),
        task({ id: id('CAN-4'), title: 'Extra due', due: TODAY, assignee: 'me' }),
      ]),
    })
    const chip = screen.getByText('Late').closest('button') as HTMLElement
    const cell = screen.getAllByText('Beta')[0]?.closest('[data-today]') as HTMLElement
    const data = { getData: (k: string) => (k === 'text/plain' ? 'CAN-3' : ''), setData: () => undefined }
    fireEvent.click(cell)
    fireEvent.dragStart(chip, { dataTransfer: data })
    fireEvent.dragOver(cell, { dataTransfer: data })
    fireEvent.dragLeave(cell)
    fireEvent.dragOver(cell, { dataTransfer: data })
    fireEvent.drop(cell, { dataTransfer: data })
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('updateTask', expect.objectContaining({ id: 'CAN-3' }), undefined) })
    // Drop a valid block on a month cell
    const blockData = { getData: (k: string) => (k === 'text/block' ? 'b1' : ''), setData: () => undefined }
    fireEvent.drop(cell, { dataTransfer: blockData })
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('updateBlock', expect.objectContaining({ id: 'b1' }), undefined) })
    // Drop an unknown block id and empty text/plain
    fireEvent.drop(cell, { dataTransfer: { getData: () => '', setData: () => undefined } })
    // Click milestone and block in month cell, then click "+N more" to enter day view
    fireEvent.click(screen.getAllByText('Beta')[0] as HTMLElement)
    fireEvent.click(screen.getAllByText('Focus time')[0] as HTMLElement)
    const moreBtn = screen.getByRole('button', { name: /\+\d+ more/ })
    fireEvent.click(moreBtn)
    expect(heading()).toContain('Monday')
    // Switch back to month and click "Add on this day"
    fireEvent.click(screen.getByRole('button', { name: 'Month' }))
    fireEvent.click(screen.getAllByLabelText('Add on this day')[0] as HTMLElement)
    expect(heading()).not.toBe('December 2026')
  })

  it('uses the to-schedule tray and drags blocks and tasks onto time grid slots', async () => {
    const { props } = mount({
      task: ready([
        task({ id: id('CAN-1'), due: TODAY, assignee: 'atlas' }),
        task({ id: id('CAN-2'), title: 'Open one', due: null, assignee: 'me' }),
        task({ id: id('CAN-4'), title: 'Due unscheduled', due: TODAY, assignee: 'atlas' }),
      ]),
    })
    week()
    // Open and close the tray
    const trayBtn = screen.getByRole('button', { name: /To schedule/ })
    fireEvent.click(trayBtn)
    expect(screen.getAllByText('Due unscheduled').length).toBeGreaterThan(0)
    const trayItem = screen.getByText('Open one').closest('button') as HTMLElement
    fireEvent.dragStart(trayItem, { dataTransfer: { setData: vi.fn() } })
    fireEvent.click(trayItem)
    // Re-render in day view to test day-mode tray & Bot/Who icons on run block
    fireEvent.click(screen.getByRole('button', { name: 'Day' }))
    // Drag existing block b1 onto 11:00 slot
    const blk = screen.getAllByTitle(/^Focus time/)[0] as HTMLElement
    fireEvent.dragStart(blk, { dataTransfer: { setData: vi.fn() } })
    fireEvent.dragEnd(blk)
    const slot11 = screen.getAllByLabelText('11:00 new time block')[0] as HTMLElement
    fireEvent.dragOver(slot11)
    fireEvent.dragLeave(slot11)
    fireEvent.dragOver(slot11)
    fireEvent.drop(slot11, { dataTransfer: { getData: (k: string) => (k === 'text/block' ? 'b1' : '') } })
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('updateBlock', expect.objectContaining({ id: 'b1' }), undefined) })
    // Drop human task onto slot -> focus block
    fireEvent.drop(slot11, { dataTransfer: { getData: (k: string) => (k === 'text/plain' ? 'CAN-2' : '') } })
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('createBlock', expect.objectContaining({ kind: 'focus', task: 'CAN-2' }), undefined) })
    // Drop agent task onto slot -> run block
    fireEvent.drop(slot11, { dataTransfer: { getData: (k: string) => (k === 'text/plain' ? 'CAN-4' : '') } })
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('createBlock', expect.objectContaining({ kind: 'run', task: 'CAN-4' }), undefined) })
    // Drop unknown id -> no-op
    fireEvent.drop(slot11, { dataTransfer: { getData: () => 'missing' } })
    // Click all-day due task in day view header
    const dueBtns = screen.getAllByRole('button', { name: 'Write copy' })
    fireEvent.click(dueBtns[0] as HTMLElement)
  })

  it('exports, copies, downloads, and imports ICS text including empty VEVENT error', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    try {
      const { props, toasts } = mount()
      fireEvent.click(screen.getByRole('button', { name: 'More' }))
      fireEvent.click(screen.getByRole('menuitem', { name: /Import and export/ }))
      expect(screen.getByText(/BEGIN:VCALENDAR/)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
      expect(writeText).toHaveBeenCalled()
      // Clipboard rejection & blocked download catch
      writeText.mockRejectedValueOnce(new Error('denied'))
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
      createObjectURL.mockImplementationOnce(() => { throw new Error('blocked') })
      fireEvent.click(screen.getByRole('button', { name: 'Download .ics' }))
      await waitFor(() => { expect(toasts.some(x => x.title === 'Calendar exported')).toBe(true) })
      // Reopen and test successful download too
      fireEvent.click(screen.getByRole('button', { name: 'More' }))
      fireEvent.click(screen.getByRole('menuitem', { name: /Import and export/ }))
      fireEvent.click(screen.getByRole('button', { name: 'Download .ics' }))
      // Reopen for import mode
      fireEvent.click(screen.getByRole('button', { name: 'More' }))
      fireEvent.click(screen.getByRole('menuitem', { name: /Import and export/ }))
      fireEvent.click(screen.getByRole('button', { name: 'Import' }))
      fireEvent.change(screen.getByLabelText('.ics'), { target: { value: 'NOT AN ICS EVENT' } })
      expect(screen.getByRole('alert').textContent).toContain('No VEVENT')
      fireEvent.change(screen.getByLabelText('.ics'), { target: { value: 'BEGIN:VEVENT\nDTSTART:20261214T100000\nDTEND:20261214T110000\nSUMMARY:Planning\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:Bad\nEND:VEVENT' } })
      expect(screen.getByText(/bad DTSTART/)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Import 1' }))
      await waitFor(() => { expect(props.act).toHaveBeenCalledWith('createBlock', expect.objectContaining({ title: 'Planning', from: 10 }), undefined) })
      expect(toasts.some(x => x.title === 'Imported 1 events')).toBe(true)
    } finally {
      createObjectURL.mockRestore()
      anchorClick.mockRestore()
    }
  })

  it('creates a task from the New menu and supports force-retrying in-use actions through CalendarContainer', async () => {
    const { props } = mount()
    props.act.mockResolvedValueOnce({ ok: false, status: 'in-use', bindings: [{ label: 'Active run', why: 'running' }] })
    props.act.mockResolvedValueOnce(applied())
    fireEvent.click(screen.getByRole('button', { name: /New/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Task/ }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getAllByRole('textbox')[0] as HTMLElement, { target: { value: 'Calendar task' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /^Create task/ }))
    const stopBtn = await screen.findByRole('button', { name: 'Stop and delete' })
    fireEvent.click(stopBtn)
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('createTask', expect.objectContaining({ title: 'Calendar task' }), { force: true }) })
  })
})

describe('calendar helpers', () => {
  it('lays overlapping blocks side by side', () => {
    const b = (i: string, from: number, to: number) => ({ id: i, title: [i, i] as [string, string], day: 0, from, to, who: null, kind: 'focus' as const })
    const lanes = layoutLanes([b('a', 9, 10), b('a2', 9, 12), b('b', 10, 11), b('c', 13, 14)])
    expect(lanes.get('a')).toEqual({ lane: 1, n: 2 })
    expect(lanes.get('a2')).toEqual({ lane: 0, n: 2 })
    expect(lanes.get('b')).toEqual({ lane: 1, n: 2 })
    expect(lanes.get('c')).toEqual({ lane: 0, n: 1 })
  })

  it('round trips ICS and reports unplaceable events', () => {
    const text = toIcs([{ id: 'b1', title: ['A', 'A'], day: 1, from: 9, to: 10.5, who: null, kind: 'run', repeat: 'weekdays' }, { id: 'b2', title: ['B', 'B'], day: 2, from: 9, to: 10, who: null, kind: 'focus', repeat: 'weekly' }], TODAY)
    expect(text).toContain('RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR')
    const back = parseIcs(text, TODAY)
    expect(back[0]).toMatchObject({ summary: 'A', day: 1, from: 9, to: 10.5 })
    const bad = parseIcs('BEGIN:VEVENT\nSUMMARY:x\nDTSTART:20261214T100000\nDTEND:20261215T100000\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:y\nDTSTART:20261214T110000\nDTEND:20261214T100000\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:z\nDTSTART:20261214T030000\nDTEND:20261214T040000\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:w\nDTSTART:20261214T090000\nEND:VEVENT\nBEGIN:VEVENT\nDTSTART:20261214T090000\nDTEND:20261214T100000\nEND:VEVENT', TODAY)
    expect(bad.map(e => e.error)).toEqual(['spans several days', 'ends before it starts', 'outside 08:00-20:30', 'bad DTEND', 'no SUMMARY'])
  })

  it('covers BlockDialog controls, stale/history/overlap banners, and validation errors', () => {
    const state = stateOf({
      project: ready([project()]),
      task: ready([task({ id: id('CAN-1'), title: 'Write copy', due: TODAY })]),
      block: ready([]),
      label: ready([]),
      milestone: ready([]),
      person: ready(PEOPLE),
    })
    const model = buildModel(state, TODAY, vi.fn(async () => applied()) as never, t, 'zh', { activity: vi.fn() as never, undo: vi.fn() as never })
    const base = { id: 'b1', title: ['Focus', 'Focus'] as [string, string], day: 0, from: 10, to: 11, who: 'me' as never, kind: 'focus' as const, task: 'CAN-1', by: 'atlas' as never }
    const staleOther = { ...base, from: 11, to: 12 }
    const clashOther = { id: 'b2', title: ['Other', 'Other'] as [string, string], day: 0, from: 10.5, to: 11.5, who: 'me' as never, kind: 'focus' as const }
    const onSave = vi.fn()
    const onOpenTask = vi.fn()
    const onClose = vi.fn()
    const view = render(
      <WorkProvider model={model}>
        <BlockDialog block={base} isNew={false} others={[staleOther, clashOther]} tasks={model.tasks} onSave={onSave} onOpenTask={onOpenTask} onClose={onClose} />
      </WorkProvider>,
    )
    // Stale banner and overlap banner and addedBy
    expect(screen.getByRole('button', { name: 'Save anyway' })).toBeTruthy()
    expect(screen.getByText(/Overlaps/)).toBeTruthy()
    expect(screen.getByText(/Added by/)).toBeTruthy()
    // Switch type to Agent run, pick agent, pick task & unpick task, shift day, change times, change repeat
    fireEvent.click(screen.getByRole('button', { name: 'Agent run' }))
    fireEvent.click(screen.getByRole('button', { name: /Atlas/ }))
    fireEvent.click(screen.getByRole('option', { name: /Nova/ }))
    fireEvent.click(screen.getByRole('button', { name: /Write copy/ }))
    fireEvent.click(screen.getByRole('option', { name: 'No linked task' }))
    fireEvent.click(screen.getByRole('button', { name: 'No linked task' }))
    fireEvent.click(screen.getByRole('option', { name: /Write copy/ }))
    fireEvent.click(screen.getByLabelText('Previous day'))
    fireEvent.click(screen.getByLabelText('Next day'))
    // Change start and end hours to trigger end <= start error
    fireEvent.click(screen.getByLabelText('Start'))
    fireEvent.click(screen.getByRole('option', { name: '12:00' }))
    fireEvent.click(screen.getByLabelText('End'))
    fireEvent.click(screen.getByRole('option', { name: '11:00' }))
    // Change repeat: weekly -> weekdays -> never
    fireEvent.click(screen.getByLabelText('Repeat'))
    fireEvent.click(screen.getByRole('option', { name: 'Weekly' }))
    fireEvent.click(screen.getByLabelText('Repeat'))
    fireEvent.click(screen.getByRole('option', { name: 'Weekdays' }))
    fireEvent.click(screen.getByLabelText('Repeat'))
    fireEvent.click(screen.getByRole('option', { name: 'Never' }))
    // Trigger >120 char title error + end <= start error
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'a'.repeat(125) } })
    fireEvent.click(screen.getByRole('button', { name: 'Save anyway' }))
    expect(screen.getAllByRole('alert').length).toBeGreaterThanOrEqual(2)
    // Open task button
    fireEvent.click(screen.getByRole('button', { name: 'Open task' }))
    expect(onOpenTask).toHaveBeenCalled()
    // Render finished run (history mode) and click Type & Repeat while history=true
    const doneRun = { id: 'b3', title: ['Done', 'Done'] as [string, string], day: 0, from: 9, to: 10, who: 'atlas' as never, kind: 'run' as const, state: 'done' as const }
    const { by: _by, ...baseNoBy } = base
    const staleNoBy = { ...baseNoBy, from: 11, to: 12 }
    view.rerender(
      <WorkProvider model={model}>
        <BlockDialog key="stale-noby" block={base} isNew={false} others={[staleNoBy]} tasks={model.tasks} onSave={onSave} onClose={onClose} />
      </WorkProvider>,
    )
    expect(screen.getByText(/Someone/i)).toBeTruthy()
    // Switch focus -> run -> focus to cover both k === 'run' and k !== 'run'
    fireEvent.click(screen.getByRole('button', { name: 'Agent run' }))
    fireEvent.click(screen.getByRole('button', { name: 'Focus' }))
    const openTaskSession = vi.fn()
    view.rerender(
      <WorkProvider model={{ ...model, openTaskSession }}>
        <BlockDialog key="done" block={doneRun} isNew={false} others={[doneRun]} tasks={model.tasks} onSave={onSave} onClose={onClose} />
      </WorkProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }))
    expect(openTaskSession).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Focus' }))
    fireEvent.click(screen.getByLabelText('Repeat'))
    fireEvent.click(screen.getByRole('option', { name: 'Weekly' }))
    // Render run with no agents to cover chooseTheAgentThatRuns validation and switching to run with 0 agents
    const noAgentModel = buildModel(stateOf({ project: ready([project()]), task: ready([]), block: ready([]), label: ready([]), milestone: ready([]), person: ready([]) }), TODAY, vi.fn(async () => applied()) as never, t, 'en', { activity: vi.fn() as never, undo: vi.fn() as never })
    const badRun = { id: 'b4', title: ['', ''] as [string, string], day: 0, from: 9, to: 10, who: null, kind: 'focus' as const }
    view.rerender(
      <WorkProvider model={noAgentModel}>
        <BlockDialog key="bad" block={badRun} isNew others={[]} tasks={[]} onSave={onSave} onClose={onClose} />
      </WorkProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Agent run' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getAllByRole('alert').length).toBeGreaterThanOrEqual(2)
    // CalendarView extra coverage: initialDialog='run' with 0 agents, tray close, non-overlapping long run in day view,
    // milestone click in day view, block without task in month view, due task click in month view, cross-cell dragLeave,
    // save new run block with task+repeat, duplicate block without task, openTask from BlockDialog, drop unassigned task
    const runAct = vi.fn(async () => applied())
    const richState = stateOf({
      project: ready([project()]),
      task: ready([
        task({ id: id('CAN-1'), due: TODAY + 1, assignee: null, project: 'missing-proj' }),
      ]),
      block: ready([
        block({ id: id('b1'), title: 'Linked', day: TODAY, from: 9, to: 10, task: 'CAN-1' }),
        block({ id: id('b2'), title: 'Unlinked', day: TODAY, from: 11, to: 12 }),
        block({ id: id('b3'), title: 'Solo run', kind: 'run', day: TODAY, from: 15, to: 17, who: 'atlas' }),
      ]),
      label: ready([]),
      milestone: ready([milestone({ at: TODAY })]),
      person: ready(PEOPLE),
    })
    const richModel = buildModel(richState, TODAY, runAct as never, t, 'zh', { activity: vi.fn() as never, undo: vi.fn() as never })
    const ops = { patch: vi.fn(), patchMany: vi.fn(), remove: vi.fn(), add: vi.fn(), open: vi.fn(), askDelete: vi.fn() }
    const onMs = vi.fn()
    // 1. initialDialog='run' with 0 agents + empty dueSoon + close tray
    view.rerender(
      <WorkProvider model={noAgentModel}>
        <CalendarView key="no-ag" tasks={[]} ops={ops} peekId={null} mode="week" setMode={vi.fn()} initialTray initialDialog="run" milestones={false} dueLayer={false} />
      </WorkProvider>,
    )
    expect(screen.getByText(/Every due task has time/i)).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: /To schedule/ }))
    fireEvent.click(screen.getAllByLabelText('Close')[0] as HTMLElement)
    // 2. Month view: click unlinked block, click due task, dragLeave different cell
    view.rerender(
      <WorkProvider model={richModel}>
        <CalendarView key="mo" tasks={richModel.tasks} ops={ops} peekId={null} mode="month" setMode={vi.fn()} onMilestone={onMs} />
      </WorkProvider>,
    )
    const monthGrid = document.querySelector('[class*="pj-month"]') as HTMLElement
    const agendaPanel = document.querySelector('[class*="pj-agenda"]') as HTMLElement
    fireEvent.click(within(monthGrid).getAllByText('Unlinked')[0] as HTMLElement)
    fireEvent.click(within(agendaPanel).getByText('Unlinked'))
    fireEvent.click(within(agendaPanel).getByText(/^Linked/))
    fireEvent.click(screen.getByText('Write copy'))
    expect(ops.open).toHaveBeenCalledWith('CAN-1')
    const cells = document.querySelectorAll('[data-today]')
    fireEvent.dragOver(cells[0] as HTMLElement)
    fireEvent.dragLeave(cells[1] as HTMLElement)
    // 3. Day view: solo long run block, click milestone (stop=false), dragLeave different slot, drop unassigned task, openTask & duplicate unlinked & save new run with task+repeat
    view.rerender(
      <WorkProvider model={richModel}>
        <CalendarView key="dy" tasks={richModel.tasks} ops={ops} peekId={null} mode="day" setMode={vi.fn()} initialTray onMilestone={onMs} />
      </WorkProvider>,
    )
    fireEvent.click(screen.getByText('Beta'))
    expect(onMs).toHaveBeenCalled()
    const slots = screen.getAllByLabelText(/new time block/)
    fireEvent.dragOver(slots[0] as HTMLElement)
    fireEvent.dragLeave(slots[1] as HTMLElement)
    fireEvent.drop(slots[2] as HTMLElement, { dataTransfer: { getData: (k: string) => (k === 'text/plain' ? 'CAN-1' : '') } })
    // Open linked block -> Open task
    fireEvent.click(screen.getByTitle(/^Linked/))
    fireEvent.click(screen.getByRole('button', { name: 'Open task' }))
    expect(ops.open).toHaveBeenCalledWith('CAN-1')
    // Open unlinked block -> Duplicate to next day
    fireEvent.click(screen.getByTitle(/^Unlinked/))
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate to next day' }))
    // Create new run block with linked task and weekly repeat
    fireEvent.click(slots[0] as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Agent run' }))
    fireEvent.click(screen.getByRole('button', { name: 'No linked task' }))
    fireEvent.click(screen.getByRole('option', { name: /Write copy/ }))
    fireEvent.click(screen.getByLabelText('Repeat'))
    fireEvent.click(screen.getByRole('option', { name: 'Weekly' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    // Close tray via Escape on OverlayPanel
    fireEvent.keyDown(document, { key: 'Escape' })
  })

  it('launches Run now & open session on planned agent run blocks and updates block state and session', async () => {
    const openTaskSession = vi.fn()
    const runMock = vi.fn(async (call: { action: string }) => {
      if (call.action === 'startRun') return { ok: true as const, value: { id: 'run-cal-1', session: 'ses-cal-1' }, id: 'a1' as never, patches: [] }
      return { ok: true as const, value: null, id: 'a2' as never, patches: [] }
    })
    const model = buildModel(stateOf({
      person: ready([{ id: 'you', kind: 'human', name: 'You', self: true }, { id: 'scout', kind: 'agent', name: 'Scout' }]),
    }), 20_000, runMock, t, 'en', { activity: async () => ({ ok: true, value: { items: [], nextCursor: null } }), undo: async () => ({ ok: true, value: null, id: 'u' as never, patches: [] }), openTaskSession })
    const plannedBlock = { id: 'b-run-1', title: ['Agent sweep', 'Agent sweep'] as [string, string], day: 0, from: 11, to: 12, who: 'scout', kind: 'run' as const, state: 'planned' as const }
    const onClose = vi.fn()
    render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <BlockDialog block={plannedBlock} isNew={false} others={[plannedBlock]} tasks={[]} onSave={vi.fn()} onClose={onClose} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Run now & open session' }))
    await waitFor(() => {
      expect(runMock).toHaveBeenCalledWith(expect.objectContaining({ action: 'startRun' }), false)
      const runningPatch: unknown = expect.objectContaining({ state: 'running', run: 'run-cal-1', session: 'ses-cal-1' })
      const blockPatch: unknown = expect.objectContaining({ id: 'b-run-1', patch: runningPatch })
      expect(runMock).toHaveBeenCalledWith(expect.objectContaining({
        action: 'updateBlock',
        input: blockPatch,
      }), false)
      expect(openTaskSession).toHaveBeenCalledWith(expect.objectContaining({
        agent: 'scout',
        blockId: 'b-run-1',
        runId: 'run-cal-1',
        sessionId: 'ses-cal-1',
      }))
    })
  })

  describe('Run now & open session on a new run block', () => {
    function renderNewRunBlock(onSave: Parameters<typeof BlockDialog>[0]['onSave']) {
      const openTaskSession = vi.fn()
      const runMock = vi.fn(async (call: { action: string }) => {
        if (call.action === 'startRun') return { ok: true as const, value: { id: 'run-new-1', session: 'ses-new-1' }, id: 'a1' as never, patches: [] }
        return { ok: true as const, value: null, id: 'a2' as never, patches: [] }
      })
      const model = buildModel(stateOf({
        person: ready([{ id: 'you', kind: 'human', name: 'You', self: true }, { id: 'scout', kind: 'agent', name: 'Scout' }]),
      }), 20_000, runMock, t, 'en', { activity: async () => ({ ok: true, value: { items: [], nextCursor: null } }), undo: async () => ({ ok: true, value: null, id: 'u' as never, patches: [] }), openTaskSession })
      const draft = { id: 'b-new-1', title: ['Agent sweep', 'Agent sweep'] as [string, string], day: 0, from: 11, to: 12, who: 'scout', kind: 'run' as const, state: 'planned' as const }
      const onClose = vi.fn()
      render(
        <kit.LabToastContext.Provider value={() => undefined}>
          <WorkProvider model={model}>
            <BlockDialog block={draft} isNew others={[]} tasks={[]} onSave={onSave} onClose={onClose} />
          </WorkProvider>
        </kit.LabToastContext.Provider>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Run now & open session' }))
      return { runMock, openTaskSession, onClose }
    }

    it('saves the block first and links the started run to the id the store returned', async () => {
      const { runMock, openTaskSession } = renderNewRunBlock(async () => ({ ok: true, value: 'blk-saved', id: 'a3' as never, patches: [] }))
      await waitFor(() => {
        const runningPatch: unknown = expect.objectContaining({ state: 'running', run: 'run-new-1', session: 'ses-new-1' })
        const blockPatch: unknown = expect.objectContaining({ id: 'blk-saved', patch: runningPatch })
        expect(runMock).toHaveBeenCalledWith(expect.objectContaining({ action: 'updateBlock', input: blockPatch }), false)
      })
      expect(openTaskSession).toHaveBeenCalledWith(expect.objectContaining({ blockId: 'blk-saved', runId: 'run-new-1', sessionId: 'ses-new-1' }))
    })

    it('starts the run without updating a block when saving returns no store result', async () => {
      const { runMock, openTaskSession } = renderNewRunBlock(() => undefined)
      await waitFor(() => { expect(openTaskSession).toHaveBeenCalledWith(expect.objectContaining({ runId: 'run-new-1', sessionId: 'ses-new-1' })) })
      expect(runMock).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'updateBlock' }), expect.anything())
    })

    it('reports a failed save and starts no run', async () => {
      const { runMock, openTaskSession, onClose } = renderNewRunBlock(async () => ({ ok: false, status: 'unavailable', reason: { key: 'workspace.unavailable' }, error: { code: 'gateway/internal', message: 'unavailable' } }))
      expect(await screen.findByText(t('err.unavailable'))).toBeTruthy()
      expect(runMock).not.toHaveBeenCalled()
      expect(openTaskSession).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
    })
  })

  it('displays linked Session names in CalendarView and BlockDialog instead of raw UUIDs or session codes', () => {
    const agentUuid = 'a266921a-db47-44a9-b873-84c52a167502'
    const openTaskSession = vi.fn()
    const state = stateOf({
      project: ready([project()]),
      task: ready([task({ id: id('CAN-1'), title: '测试', assignee: agentUuid })]),
      run: ready([
        {
          id: 'run-uuid-1', agent: agentUuid, title: `${agentUuid}: 测试`, task: 'CAN-1', project: 'p1',
          session: 'ses-product-1', status: 'done', startedAt: 100,
        },
      ]),
      block: ready([
        block({
          id: id('b-sync-1'), title: `${agentUuid}: 测试`, day: TODAY, from: 11, to: 12,
          who: agentUuid, kind: 'run', state: 'done', run: 'run-uuid-1', task: 'CAN-1', session: 'ses-product-1',
        }),
      ]),
      session: ready([
        { id: 'ses_work_1', sessionId: 'ses-product-1', title: 'CAN-1: 排查登录会话' },
      ]),
      person: ready([
        { id: 'me', kind: 'human', name: 'Me', self: true },
        { id: agentUuid, kind: 'agent', name: '小助手' },
      ]),
    } as never)
    const model = buildModel(state, TODAY, vi.fn(async () => applied()) as never, t, 'zh', {
      activity: vi.fn() as never,
      undo: vi.fn() as never,
      openTaskSession,
    })
    const ops = { patch: vi.fn(), patchMany: vi.fn(), remove: vi.fn(), add: vi.fn(), open: vi.fn(), askDelete: vi.fn() }
    render(
      <WorkProvider model={model}>
        <CalendarView tasks={model.tasks} ops={ops} peekId={null} mode="day" setMode={vi.fn()} />
      </WorkProvider>,
    )
    // Calendar block displays the human-readable Session name and never shows the raw UUID or opaque session id.
    const calBtn = screen.getByRole('button', { name: /CAN-1: 排查登录会话/ })
    expect(calBtn).toBeTruthy()
    expect(document.body.textContent).not.toContain(agentUuid)
    expect(document.body.textContent).not.toContain('ses-product-1')

    // Opening BlockDialog shows the human-readable linked Session name and lets the user open it.
    fireEvent.click(calBtn)
    const sessionRowBtn = screen.getByRole('button', { name: 'CAN-1: 排查登录会话' })
    expect(sessionRowBtn).toBeTruthy()
    expect(document.body.textContent).not.toContain(agentUuid)
    expect(document.body.textContent).not.toContain('ses-product-1')
    fireEvent.click(sessionRowBtn)
    expect(openTaskSession).toHaveBeenCalledWith(expect.objectContaining({
      agent: agentUuid,
      task: 'CAN-1',
      runId: 'run-uuid-1',
      sessionId: 'ses-product-1',
    }))
  })

  it('opens BlockDialog with prominent session button for taskless run blocks and supports direct quick-jump to session', () => {
    const openTaskSession = vi.fn()
    const state = stateOf({
      project: ready([project()]),
      task: ready([]),
      run: ready([
        {
          id: 'run-auto-1', agent: 'atlas', title: 'Atlas: run',
          session: 'ses-auto-1', status: 'done', startedAt: 100,
        },
      ]),
      block: ready([
        block({
          id: id('b-auto-session'), title: 'Atlas: run', day: TODAY, from: 10, to: 11,
          who: 'atlas', kind: 'run', state: 'done', run: 'run-auto-1', session: 'ses-auto-1',
        }),
      ]),
      session: ready([
        { id: 'ses_auto_row', sessionId: 'ses-auto-1', title: '每日数据巡检会话' },
      ]),
      person: ready(PEOPLE),
    } as never)
    const model = buildModel(state, TODAY, vi.fn(async () => applied()) as never, t, 'en', {
      activity: vi.fn() as never,
      undo: vi.fn() as never,
      openTaskSession,
    })
    const ops = { patch: vi.fn(), patchMany: vi.fn(), remove: vi.fn(), add: vi.fn(), open: vi.fn(), askDelete: vi.fn() }

    // 1. Month view: clicking a taskless run block opens BlockDialog with the prominent 1-click Open session button displaying sessionTitle.
    const view = render(
      <WorkProvider model={model}>
        <CalendarView tasks={model.tasks} ops={ops} peekId={null} mode="month" setMode={vi.fn()} />
      </WorkProvider>,
    )
    fireEvent.click(screen.getAllByText('每日数据巡检会话')[0] as HTMLElement)
    const dialog = screen.getByRole('dialog', { name: 'Agent run' })
    const prominentOpenBtn = within(dialog).getByRole('button', { name: 'Open session · 每日数据巡检会话' })
    fireEvent.click(prominentOpenBtn)
    expect(openTaskSession).toHaveBeenCalledWith(expect.objectContaining({
      agent: 'atlas',
      task: '',
      blockId: 'b-auto-session',
      runId: 'run-auto-1',
      sessionId: 'ses-auto-1',
    }))

    // 2. Day view: clicking the quick-jump Open session icon on the run block jumps directly without opening BlockDialog.
    openTaskSession.mockClear()
    view.rerender(
      <WorkProvider model={model}>
        <CalendarView key="day-jump" tasks={model.tasks} ops={ops} peekId={null} mode="day" setMode={vi.fn()} />
      </WorkProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(openTaskSession).toHaveBeenCalledWith(expect.objectContaining({
      agent: 'atlas',
      task: '',
      blockId: 'b-auto-session',
      runId: 'run-auto-1',
      sessionId: 'ses-auto-1',
    }))

    // 3. A run block linked to a task carrying sessionId still supports 1-click session jump when block.session is omitted.
    openTaskSession.mockClear()
    const taskSessionState = stateOf({
      project: ready([project()]),
      task: ready([task({ id: id('CAN-9'), title: 'Ship patch', assignee: 'atlas', sessionId: 'ses-from-task-9' })]),
      run: ready([]),
      block: ready([
        block({
          id: id('b-task-sess'), title: 'CAN-9: Ship patch', day: TODAY, from: 13, to: 14,
          who: 'atlas', kind: 'run', state: 'running', task: 'CAN-9',
        }),
      ]),
      person: ready(PEOPLE),
    })
    const taskSessionModel = buildModel(taskSessionState, TODAY, vi.fn(async () => applied()) as never, t, 'en', {
      activity: vi.fn() as never,
      undo: vi.fn() as never,
      openTaskSession,
    })
    view.rerender(
      <WorkProvider model={taskSessionModel}>
        <CalendarView key="day-task-sess" tasks={taskSessionModel.tasks} ops={ops} peekId={null} mode="day" setMode={vi.fn()} />
      </WorkProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }))
    expect(openTaskSession).toHaveBeenCalledWith(expect.objectContaining({
      agent: 'atlas',
      task: 'CAN-9',
      blockId: 'b-task-sess',
      sessionId: 'ses-from-task-9',
    }))
  })

  it('reactively updates calendar weekday headers and grid start when data-week-start changes between monday and sunday (P1-36)', async () => {
    delete document.documentElement.dataset['weekStart']
    try {
      const { props } = mount()
      void props
      const monthHeaders = () => Array.from(document.querySelectorAll('[class*="cal-h"]')).map(el => el.textContent)
      expect(monthHeaders()[0]).toBe('Mon')
      expect(monthHeaders()[6]).toBe('Sun')

      document.documentElement.dataset['weekStart'] = 'sunday'
      await waitFor(() => { expect(monthHeaders()[0]).toBe('Sun') })
      expect(monthHeaders()[6]).toBe('Sat')

      // Switch to Week view and confirm the first column starts on Sunday, then switch back to Monday reactively.
      fireEvent.click(screen.getByRole('button', { name: 'Week' }))
      const weekHeaders = () => Array.from(document.querySelectorAll('[class*="pj-tg-dh"] > span:first-child')).map(el => el.textContent)
      expect(weekHeaders()[0]).toBe('Sun')

      document.documentElement.dataset['weekStart'] = 'monday'
      await waitFor(() => { expect(weekHeaders()[0]).toBe('Mon') })
    } finally {
      delete document.documentElement.dataset['weekStart']
    }
  })

  it('lets the narrow Calendar toolbar grow to fit wrapped rows without overlapping the grid', () => {
    const css = readFileSync(join(process.cwd(), 'packages/experimental/client-ui-work/src/client/projects/projects.module.css'), 'utf8')
    expect(css).toContain('.pj-calbar { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; height: auto; min-height: 44px; padding-block: 9px; }')
    expect(css).toContain('.pj-calbar { flex-wrap: wrap; row-gap: 6px; height: auto; min-height: 44px; }')
  })

  it('populates the Month agenda for the active day on load and updates on date button, Today, and month navigation', () => {
    mount()
    const agenda = document.querySelector('[class*="pj-agenda"]') as HTMLElement
    // Initial agenda reflects TODAY without requiring a cell click first.
    expect(within(agenda).getByText('Beta')).toBeTruthy()
    expect(within(agenda).queryByText('Nothing on the calendar')).toBeNull()
    const todayBtn = document.querySelector('[data-today="true"] button[aria-pressed]') as HTMLElement
    expect(todayBtn.getAttribute('aria-pressed')).toBe('true')

    // Selecting an empty date via its accessible day button updates aria-pressed and agenda.
    const emptyDayBtn = screen.getByRole('button', { name: /Wednesday, December 2, 2026/ })
    fireEvent.click(emptyDayBtn)
    expect(emptyDayBtn.getAttribute('aria-pressed')).toBe('true')
    expect(todayBtn.getAttribute('aria-pressed')).toBe('false')
    expect(within(agenda).getByText('Nothing on the calendar')).toBeTruthy()

    // Clicking Today resets selDay back to TODAY and restores its agenda items.
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    expect(todayBtn.getAttribute('aria-pressed')).toBe('true')
    expect(within(agenda).getByText('Beta')).toBeTruthy()

    // Navigating to Next month resets selDay so the new month's active day drives selection.
    fireEvent.click(emptyDayBtn)
    expect(emptyDayBtn.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByLabelText('Next'))
    expect(heading()).toBe('January 2027')
    const jan1Btn = screen.getByRole('button', { name: /Friday, January 1, 2027/ })
    expect(jan1Btn.getAttribute('aria-pressed')).toBe('true')
  })
})
