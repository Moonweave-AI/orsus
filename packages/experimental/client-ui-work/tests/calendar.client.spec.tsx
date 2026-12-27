// @vitest-environment jsdom
/** Calendar page over the store: Month, Week and Day views, filters, popover, block dialog, moveBlock drags, drawer, and ICS. */
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { CalendarPage } from '../src/client/calendar/Calendar.tsx'
import { CalendarBlockDialog } from '../src/client/calendar/CalendarBlockDialog.tsx'
import { EventPopover } from '../src/client/calendar/EventPopover.tsx'
import { parseIcs, toIcs } from '../src/client/calendar/Ics.tsx'
import { AGENT_STRIP_WIDTH, layoutTimeLanes, layoutWeekDay } from '../src/client/calendar/slots.ts'
import { CalendarContainer } from '../src/client/containers.tsx'
import { WorkProvider, buildModel, type Block } from '../src/client/projects/model.tsx'
import { block, containerProps, milestone, project, stateOf, t, task, TODAY } from './support.client.ts'

Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: (query: string) => ({
    matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined,
    addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false,
  }),
})
afterEach(() => { cleanup(); localStorage.clear() })

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const applied = (undo?: () => Promise<{ ok: boolean }>) => ({
  ok: true, value: 'x1', id: 'a1', patches: [], ...(undo === undefined ? {} : { undo: { undo } }),
})
const id = (value: string): never => value as never

const PEOPLE = [
  { id: id('me'), rev: 1, name: 'Me', kind: 'human' as const, initials: 'ME' },
  { id: id('atlas'), rev: 1, name: 'Atlas', kind: 'agent' as const, initials: 'AT' },
  { id: id('nova'), rev: 1, name: 'Nova', kind: 'agent' as const, initials: 'NO' },
]

const kinds = (extra: Parameters<typeof containerProps>[0] = {}): Parameters<typeof containerProps>[0] => ({
  block: ready([
    block({ who: 'me', task: 'CAN-1' }),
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
  const view = render(
    <kit.LabToastContext.Provider value={(toast) => { toasts.push(toast) }}>
      <CalendarContainer {...props} />
    </kit.LabToastContext.Provider>,
  )
  return { props, toasts, view }
}

const heading = (): string => screen.getByTestId('cal-heading').textContent ?? ''
const week = (): void => { fireEvent.click(screen.getByRole('button', { name: 'Week' })) }

function blockAction(name: string): void {
  fireEvent.click(screen.getByRole('button', { name: 'Time block actions' }))
  fireEvent.click(screen.getByRole('menuitem', { name }))
}

describe('Calendar page', () => {
  it('requests its kinds including schedule and navigates across Month, Day, and Week', () => {
    const { props } = mount()
    for (const kind of ['block', 'task', 'project', 'label', 'milestone', 'schedule']) {
      expect(props.load).toHaveBeenCalledWith(kind)
    }
    expect(heading()).toBe('December 2026')
    expect(screen.getAllByText('Beta').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByLabelText('Next'))
    expect(heading()).toBe('January 2027')
    fireEvent.click(screen.getByLabelText('Previous'))
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    expect(heading()).toBe('December 2026')
    fireEvent.click(screen.getByRole('button', { name: 'Day' }))
    expect(heading()).toContain('Monday')
    fireEvent.click(screen.getByLabelText('Next'))
    week()
    expect(heading()).toBe('December 2026')
    fireEvent.click(screen.getByLabelText('Next'))
    expect(heading()).toBe('December 2026')
  })

  it('keeps an empty month interactive after loading and retrying', () => {
    const { view } = mount({ block: { items: [], status: 'loading' } })
    expect(screen.getByRole('status', { name: 'Loading' })).toBeTruthy()
    const failed = containerProps({ block: { items: [], status: 'error' } })
    view.rerender(<CalendarContainer {...failed} />)
    fireEvent.click(screen.getByText('Retry'))
    expect(failed.refetch).toHaveBeenCalled()
    const empty = containerProps({ block: ready([]), task: ready([]), project: ready([]), label: ready([]), milestone: ready([]) })
    view.rerender(<CalendarContainer {...empty} />)
    expect(screen.queryByText('Nothing on the calendar')).toBeNull()
    expect(screen.queryByRole('button', { name: 'New time block' })).toBeNull()
    fireEvent.click(screen.getByLabelText('December 10 · 0 items'))
    expect(screen.getByRole('heading', { name: /December 10/u })).toBeTruthy()
    expect(screen.getByText('No events on this day')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(empty.act).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Time block' }))
    expect(screen.getByRole('dialog', { name: 'New time block' })).toBeTruthy()
    expect(empty.act).not.toHaveBeenCalled()
  })

  it.each(['Day', 'Week'])('opens a draft from an empty %s slot without creating a task', (mode) => {
    const { props } = mount({ block: ready([]), task: ready([]), project: ready([]), label: ready([]), milestone: ready([]) })
    fireEvent.click(screen.getByRole('button', { name: mode }))
    expect(screen.queryByText('Nothing on the calendar')).toBeNull()
    expect(screen.queryByRole('button', { name: 'New time block' })).toBeNull()
    fireEvent.click(screen.getAllByLabelText('10:00 new time block')[0] as HTMLElement)
    expect(screen.getByRole('dialog', { name: 'New time block' })).toBeTruthy()
    expect(props.act).not.toHaveBeenCalled()
  })

  it('opens the linked Session and keeps a block when its deletion is cancelled', () => {
    const openTaskSession = vi.fn()
    const onClose = vi.fn()
    const onDelete = vi.fn()
    const linked = { id: 'b9', title: ['Linked run', 'Linked run'] as [string, string], day: TODAY, from: 9, to: 10, who: 'atlas', kind: 'run' as const, state: 'planned' as const, session: 'ses-9' }
    const model = buildModel(stateOf(kinds()), TODAY, vi.fn(async () => applied()) as never, t, 'en', { activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })) as never, undo: vi.fn() as never })
    const dialog = () => render(
      <WorkProvider model={{ ...model, openTaskSession }}>
        <CalendarBlockDialog
          block={linked} isNew={false} others={[linked]} tasks={[]}
          nowHour={9} onSave={vi.fn()} onDelete={onDelete} onClose={onClose}
        />
      </WorkProvider>,
    )
    dialog()
    blockAction('Open session')
    expect(openTaskSession).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
    cleanup()
    dialog()
    blockAction('Delete')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onDelete).not.toHaveBeenCalled()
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

  it('opens the EventPopover, edits, duplicates, and deletes blocks, and opens running runs read-only', async () => {
    const { props } = mount()
    week()
    fireEvent.click(screen.getAllByTitle(/^Focus time/)[0] as HTMLElement)
    const pop = screen.getByRole('dialog', { name: 'Focus time' })
    fireEvent.click(within(pop).getByRole('button', { name: 'Edit time block' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit time block' })
    fireEvent.change(within(dialog).getByLabelText('Title'), { target: { value: 'Deep work' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('updateBlock', expect.objectContaining({ id: 'b1' }), undefined) })

    // Duplicate directly from EventPopover actions menu
    fireEvent.click(screen.getAllByTitle(/^Focus time/)[0] as HTMLElement)
    blockAction('Duplicate to next day')
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('createBlock', expect.objectContaining({ day: TODAY + 1 }), undefined) })

    // Delete single block from EventPopover actions menu
    fireEvent.click(screen.getAllByTitle(/^Focus time/)[0] as HTMLElement)
    blockAction('Delete')
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('deleteBlock', expect.objectContaining({ id: 'b1' }), undefined) })

    // Delete recurring series from EventPopover
    fireEvent.click(screen.getAllByTitle(/^Sync/)[0] as HTMLElement)
    blockAction('Delete series')
    fireEvent.click(screen.getByRole('button', { name: 'Delete series' }))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('deleteBlock', expect.objectContaining({ id: 'b2' }), undefined) })

    // Running agent run opens EventPopover -> Open opens read-only history dialog without Save
    fireEvent.click(screen.getAllByTitle(/^Agent run/)[0] as HTMLElement)
    const runPop = screen.getByRole('dialog', { name: 'Agent run' })
    fireEvent.click(within(runPop).getByRole('button', { name: 'Open' }))
    expect(screen.getByRole('dialog', { name: 'Agent run' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('schedules a run from the New menu and filters by layer, project, and person', () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: /New/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Schedule an agent run/ }))
    const runDlg = screen.getByRole('dialog', { name: 'New time block' })
    // Preselects todo task CAN-1 held by agent Atlas
    expect(within(runDlg).getByText('Write copy')).toBeTruthy()
    expect(within(runDlg).getByText('Atlas')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    fireEvent.click(screen.getByRole('button', { name: /New/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Milestone/ }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    fireEvent.click(screen.getByTestId('cal-filter'))
    const pop = screen.getByRole('listbox', { name: 'Filter' })
    const agentSwitch = within(pop).getByRole('switch', { name: 'Agent runs' })
    fireEvent.click(agentSwitch)
    fireEvent.click(within(pop).getByRole('checkbox', { name: /Launch/ }))
    fireEvent.click(within(pop).getByRole('checkbox', { name: /Atlas/ }))
    expect(screen.getByTestId('cal-filter').textContent).toContain('3')
    fireEvent.click(within(pop).getByRole('button', { name: 'Clear' }))
    expect(screen.getByTestId('cal-filter').textContent).toBe('')
    fireEvent.click(within(pop).getByRole('checkbox', { name: 'Unassigned' }))
    expect(screen.getByTestId('cal-filter').textContent).toContain('1')
    fireEvent.click(within(pop).getByRole('button', { name: 'Clear' }))
    fireEvent.keyDown(document, { key: 'Escape' })
  })

  it('moves tasks and blocks on Month cells using moveBlock and opens Day view from +N overflow', async () => {
    const { props } = mount({
      task: ready([
        task({ id: id('CAN-1'), due: TODAY, assignee: 'atlas' }),
        task({ id: id('CAN-2'), title: 'Extra A', due: TODAY }),
        task({ id: id('CAN-3'), title: 'Late', due: TODAY + 1, status: 'done' }),
        task({ id: id('CAN-4'), title: 'Extra B', due: TODAY, assignee: 'me' }),
      ]),
    })
    const chip = screen.getAllByText('Late')[0]?.closest('button') as HTMLElement
    const cell = document.querySelector('[data-today="true"]') as HTMLElement
    const data = { getData: (k: string) => (k === 'text/plain' ? 'CAN-3' : ''), setData: () => undefined }
    fireEvent.click(cell)
    fireEvent.dragStart(chip, { dataTransfer: data })
    fireEvent.dragOver(cell, { dataTransfer: data })
    fireEvent.dragLeave(cell)
    fireEvent.dragOver(cell, { dataTransfer: data })
    fireEvent.drop(cell, { dataTransfer: data })
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('updateTask', expect.objectContaining({ id: 'CAN-3' }), undefined) })

    // Drop a valid block on a month cell -> calls moveBlock on the server
    const blockData = { getData: (k: string) => (k === 'text/block' ? 'b1' : ''), setData: () => undefined }
    fireEvent.drop(cell, { dataTransfer: blockData })
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('moveBlock', { id: 'b1', day: TODAY }, undefined) })

    // Click "N more" button directly below visible entries to enter Day view
    const moreBtn = screen.getByRole('button', { name: /^\d+ more$/ })
    fireEvent.click(moreBtn)
    expect(heading()).toContain('Monday')

    // Switch back to Month and click "Add on this day"
    fireEvent.click(screen.getByRole('button', { name: 'Month' }))
    fireEvent.click(screen.getAllByLabelText('Add on this day')[0] as HTMLElement)
    expect(heading()).not.toBe('December 2026')
  })

  it('drags tasks from To plan and moves blocks across time-grid slots via moveBlock', async () => {
    const { props } = mount({
      task: ready([
        task({ id: id('CAN-1'), due: TODAY, assignee: 'atlas' }),
        task({ id: id('CAN-2'), title: 'Open one', due: null, assignee: 'me' }),
        task({ id: id('CAN-4'), title: 'Due unscheduled', due: TODAY, assignee: 'atlas' }),
      ]),
    })
    week()
    const rail = screen.getByLabelText('Calendar side panel')
    expect(within(rail).getByText('Due unscheduled')).toBeTruthy()
    const planCard = within(rail).getByText('Open one').closest('[draggable="true"]') as HTMLElement
    fireEvent.dragStart(planCard, { dataTransfer: { setData: vi.fn() } })

    fireEvent.click(screen.getByRole('button', { name: 'Day' }))
    const blk = screen.getAllByTitle(/^Focus time/)[0] as HTMLElement
    fireEvent.dragStart(blk, { dataTransfer: { setData: vi.fn() } })
    const slot11 = screen.getAllByLabelText('11:00 new time block')[0] as HTMLElement
    fireEvent.dragOver(slot11)
    fireEvent.dragLeave(slot11)
    fireEvent.dragOver(slot11)
    fireEvent.drop(slot11, { dataTransfer: { getData: (k: string) => (k === 'text/block' ? 'b1' : '') } })
    await waitFor(() => {
      expect(props.act).toHaveBeenCalledWith('moveBlock', { id: 'b1', day: TODAY, from: 11, to: 12 }, undefined)
    })

    // Drop human task onto slot -> focus block
    fireEvent.drop(slot11, { dataTransfer: { getData: (k: string) => (k === 'text/plain' ? 'CAN-2' : '') } })
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('createBlock', expect.objectContaining({ kind: 'focus', task: 'CAN-2' }), undefined) })

    // Drop agent task onto slot -> run block
    fireEvent.drop(slot11, { dataTransfer: { getData: (k: string) => (k === 'text/plain' ? 'CAN-4' : '') } })
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('createBlock', expect.objectContaining({ kind: 'run', task: 'CAN-4' }), undefined) })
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
      writeText.mockRejectedValueOnce(new Error('denied'))
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
      await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('Could not copy') })
      createObjectURL.mockImplementationOnce(() => { throw new Error('blocked') })
      fireEvent.click(screen.getByRole('button', { name: 'Download .ics' }))
      expect(screen.getByRole('alert').textContent).toContain('Could not download the calendar file.')
      expect(toasts.some(x => x.title === 'Calendar exported')).toBe(false)
      fireEvent.click(screen.getByRole('button', { name: 'Download .ics' }))
      await waitFor(() => { expect(toasts.some(x => x.title === 'Calendar exported')).toBe(true) })

      fireEvent.click(screen.getByRole('button', { name: 'More' }))
      fireEvent.click(screen.getByRole('menuitem', { name: /Import and export/ }))
      fireEvent.click(screen.getByRole('button', { name: 'Import' }))
      vi.stubEnv('TZ', 'America/New_York')
      fireEvent.change(screen.getByLabelText('.ics'), { target: { value: 'NOT AN ICS EVENT' } })
      expect(screen.getByRole('alert').textContent).toContain('No VEVENT')
      fireEvent.change(screen.getByLabelText('.ics'), {
        target: { value: 'BEGIN:VEVENT\nDTSTART;TZID=America/New_York:20261214T100000\nDTEND;TZID=America/New_York:20261214T110000\nSUMMARY:Planning\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:Bad\nEND:VEVENT' },
      })
      expect(screen.getByText(/bad DTSTART/)).toBeTruthy()
      props.act.mockResolvedValueOnce({ ok: false, status: 'forbidden', reason: { key: 'act.viewer' } })
      fireEvent.click(screen.getByRole('button', { name: 'Import 1' }))
      await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('permission') })
      expect(toasts.some(x => x.title.startsWith('Imported'))).toBe(false)

      fireEvent.click(screen.getByRole('button', { name: 'Import 1' }))
      await waitFor(() => { expect(props.act).toHaveBeenCalledWith('createBlock', expect.objectContaining({ title: 'Planning', from: 10 }), undefined) })
      await waitFor(() => { expect(toasts.some(x => x.title === 'Imported 1 events')).toBe(true) })
    } finally {
      vi.unstubAllEnvs()
      createObjectURL.mockRestore()
      anchorClick.mockRestore()
    }
  })

  it('creates a task from the New menu with filtered project and force-retries in-use actions', async () => {
    const { props } = mount()
    fireEvent.click(screen.getByTestId('cal-filter'))
    fireEvent.click(screen.getByRole('checkbox', { name: /Launch/ }))
    fireEvent.click(screen.getByTestId('cal-filter'))
    props.act.mockResolvedValueOnce({ ok: false, status: 'in-use', bindings: [{ label: 'Active run', why: 'running' }] })
    props.act.mockResolvedValueOnce(applied())
    fireEvent.click(screen.getByRole('button', { name: /New/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Task/ }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getAllByRole('textbox')[0] as HTMLElement, { target: { value: 'Calendar task' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /^Create task/ }))
    const stopBtn = await screen.findByRole('button', { name: 'Stop and delete' })
    fireEvent.click(stopBtn)
    await waitFor(() => {
      expect(props.act).toHaveBeenCalledWith('createTask', expect.objectContaining({ title: 'Calendar task', project: project().id }), { force: true })
    })
  })
})

describe('calendar helpers, dialog edge cases, sessions, and week-start reactivity', () => {
  it('keeps an event readable beside an agent run and shares the width between two runs', () => {
    const places = layoutWeekDay(
      [{ id: 'focus', from: 9, to: 11 }, { id: 'later', from: 14, to: 15 }],
      [{ id: 'beside', from: 10.5, to: 12 }, { id: 'one', from: 16, to: 17 }, { id: 'two', from: 16.5, to: 18 }],
    )
    expect(places.get('focus')).toEqual({ lane: 0, n: 1, strip: false, reserve: AGENT_STRIP_WIDTH })
    expect(places.get('beside')).toEqual({ lane: 0, n: 1, strip: true, reserve: 0 })
    expect(places.get('later')).toEqual({ lane: 0, n: 1, strip: false, reserve: 0 })
    expect(places.get('one')).toEqual({ lane: 0, n: 2, strip: false, reserve: 0 })
    expect(places.get('two')).toEqual({ lane: 1, n: 2, strip: false, reserve: 0 })
  })

  it('lays overlapping spans side by side and round-trips ICS', () => {
    const lanes = layoutTimeLanes([
      { id: 'a', from: 9, to: 10 }, { id: 'a2', from: 9, to: 12 }, { id: 'b', from: 10, to: 11 }, { id: 'c', from: 13, to: 14 },
    ])
    expect(lanes.get('a')).toEqual({ lane: 1, n: 2 })
    expect(lanes.get('a2')).toEqual({ lane: 0, n: 2 })
    expect(lanes.get('b')).toEqual({ lane: 1, n: 2 })
    expect(lanes.get('c')).toEqual({ lane: 0, n: 1 })

    const text = toIcs([
      { id: 'b1', title: ['A', 'A'], day: 1, from: 9, to: 10.5, who: null, kind: 'run', repeat: 'weekdays' },
      { id: 'b2', title: ['B', 'B'], day: 2, from: 9, to: 10, who: null, kind: 'focus', repeat: 'weekly' },
    ], TODAY)
    expect(text).toContain('RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR')
    expect(parseIcs(text, TODAY)[0]).toMatchObject({ summary: 'A', day: 1, from: 9, to: 10.5 })
    const bad = parseIcs('BEGIN:VEVENT\nSUMMARY:x\nDTSTART:20261214T100000\nDTEND:20261215T100000\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:y\nDTSTART:20261214T110000\nDTEND:20261214T100000\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:z\nDTSTART:20261214T030000\nDTEND:20261214T040000\nEND:VEVENT\nBEGIN:VEVENT\nSUMMARY:w\nDTSTART:20261214T090000\nEND:VEVENT\nBEGIN:VEVENT\nDTSTART:20261214T090000\nDTEND:20261214T100000\nEND:VEVENT', TODAY)
    expect(bad.map(e => e.error)).toEqual(['spans several days', 'ends before it starts', 'outside 08:00-20:30', 'bad DTEND', 'no SUMMARY'])
  })

  it('covers CalendarBlockDialog stale/overlap/history banners, Run now & open session, and human-readable Session titles', async () => {
    const openTaskSession = vi.fn()
    const runMock = vi.fn(async (call: { action: string }) => {
      if (call.action === 'startRun') return { ok: true as const, value: { id: 'run-cal-1', session: 'ses-cal-1' }, id: 'a1' as never, patches: [] }
      return { ok: true as const, value: null, id: 'a2' as never, patches: [] }
    })
    const model = buildModel(stateOf({
      person: ready([{ id: 'you', kind: 'human', name: 'You', self: true }, { id: 'scout', kind: 'agent', name: 'Scout' }]),
      task: ready([task({ id: id('CAN-1'), title: 'Write copy', due: TODAY })]),
    }), TODAY, runMock, t, 'en', {
      activity: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      undo: async () => ({ ok: true, value: null, id: 'u' as never, patches: [] }),
      openTaskSession,
    })

    const base = { id: 'b1', title: ['Focus', 'Focus'] as [string, string], day: 0, from: 10, to: 11, who: 'you', kind: 'focus' as const, task: 'CAN-1', by: 'scout' }
    const staleOther = { ...base, from: 11, to: 12 }
    const clashOther = { id: 'b2', title: ['Weekly standup', 'Weekly standup'] as [string, string], day: -7, from: 10.5, to: 11.5, who: 'you', kind: 'meeting' as const, repeat: 'weekly' as const }
    const view = render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <CalendarBlockDialog
            block={base} isNew={false} others={[staleOther, clashOther]}
            tasks={model.tasks} nowHour={9} onSave={vi.fn()} onClose={vi.fn()}
          />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    expect(screen.getByRole('button', { name: 'Save anyway' })).toBeTruthy()
    expect(screen.getByText(/Overlaps "Weekly standup"/)).toBeTruthy()

    const plannedBlock = { id: 'b-run-1', title: ['Agent sweep', 'Agent sweep'] as [string, string], day: 0, from: 11, to: 12, who: 'scout', kind: 'run' as const, state: 'planned' as const }
    view.rerender(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <CalendarBlockDialog key="run" block={plannedBlock} isNew={false} others={[plannedBlock]} tasks={[]} nowHour={9} onSave={vi.fn()} onClose={vi.fn()} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    blockAction('Run now & open session')
    await waitFor(() => {
      expect(openTaskSession).toHaveBeenCalledWith(expect.objectContaining({ agent: 'scout', blockId: 'b-run-1', runId: 'run-cal-1', sessionId: 'ses-cal-1' }))
    })
  })

  it('refuses a passed time for an agent run and says whether a planned run will start by itself', () => {
    const people = ready([{ id: 'you', kind: 'human', name: 'You', self: true }, { id: 'scout', kind: 'agent', name: 'Scout' }])
    const model = buildModel(stateOf({ person: people }), TODAY, vi.fn(), t, 'en', {
      activity: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      undo: async () => ({ ok: true, value: null, id: 'u' as never, patches: [] }),
    })
    const title: [string, string] = ['Sweep', 'Sweep']
    const planned = {
      id: 'b-plan', title, day: 0, from: 11, to: 12, who: 'scout', kind: 'run' as const, state: 'planned' as const,
    }
    const show = (node: ReactNode) => (
      <kit.LabToastContext.Provider value={() => undefined}><WorkProvider model={model}>{node}</WorkProvider></kit.LabToastContext.Provider>
    )
    const dialog = (nowHour: number) => (
      <CalendarBlockDialog
        key={nowHour} block={planned} isNew others={[]} tasks={[]} nowHour={nowHour} onSave={vi.fn()} onClose={vi.fn()}
      />
    )
    const view = render(show(dialog(11.5)))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('alert').textContent).toBe('Choose a time that has not passed yet.')
    view.rerender(show(dialog(10)))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.queryByRole('alert')).toBeNull()

    const anchor = document.body.appendChild(document.createElement('button'))
    const popover = (nowHour: number) => (
      <EventPopover
        target={{ kind: 'block', block: planned, dayOff: 0, anchor }} allBlocks={[planned]} tasks={[]} nowHour={nowHour}
        onClose={vi.fn()} onEdit={vi.fn()} onDuplicate={vi.fn()} onDelete={vi.fn()} onOpenTask={vi.fn()} onOpenMilestone={vi.fn()}
      />
    )
    view.rerender(show(popover(10)))
    expect(screen.getByText('Starts by itself at 11:00')).toBeTruthy()
    view.rerender(show(popover(11.5)))
    expect(screen.getByText('Did not start as planned. Run it now, or move it to a new time.')).toBeTruthy()
    anchor.remove()
  })

  it('displays human-readable Session titles and supports 1-click session jump without exposing UUIDs', () => {
    const agentUuid = 'a266921a-db47-44a9-b873-84c52a167502'
    const openTaskSession = vi.fn()
    const props = containerProps({
      project: ready([project()]),
      task: ready([task({ id: id('CAN-1'), title: '测试', assignee: agentUuid })]),
      run: ready([{ id: 'run-uuid-1', agent: agentUuid, title: `${agentUuid}: 测试`, task: 'CAN-1', project: 'launch', session: 'ses-product-1', status: 'done', startedAt: 100 }]),
      block: ready([block({ id: id('b-sync-1'), title: `${agentUuid}: 测试`, day: TODAY, from: 11, to: 12, who: agentUuid, kind: 'run', state: 'done', run: 'run-uuid-1', task: 'CAN-1', session: 'ses-product-1' })]),
      session: ready([{ id: 'ses_work_1', sessionId: 'ses-product-1', title: 'CAN-1: 排查登录会话' }]),
      label: ready([]),
      milestone: ready([]),
      person: ready([{ id: 'me', kind: 'human', name: 'Me', self: true }, { id: agentUuid, kind: 'agent', name: '小助手' }]),
    } as never)
    render(<CalendarContainer {...props} openTaskSession={openTaskSession} />)
    fireEvent.click(screen.getByRole('button', { name: 'Day' }))
    expect(screen.getByText('CAN-1: 排查登录会话')).toBeTruthy()
    expect(document.body.textContent).not.toContain(agentUuid)
    expect(document.body.textContent).not.toContain('ses-product-1')
    fireEvent.click(screen.getByRole('button', { name: 'Open session' }))
    expect(openTaskSession).toHaveBeenCalledWith(expect.objectContaining({ agent: agentUuid, task: 'CAN-1', runId: 'run-uuid-1', sessionId: 'ses-product-1' }))
  })

  it('reactively updates Month and Week weekday headers when data-week-start changes between monday and sunday', async () => {
    delete document.documentElement.dataset['weekStart']
    try {
      mount()
      const monthHeaders = () => Array.from(screen.getByTestId('cal-month-head').querySelectorAll('span')).map(el => el.textContent)
      expect(monthHeaders()[0]).toBe('Mon')
      expect(monthHeaders()[6]).toBe('Sun')

      document.documentElement.dataset['weekStart'] = 'sunday'
      await waitFor(() => { expect(monthHeaders()[0]).toBe('Sun') })
      expect(monthHeaders()[6]).toBe('Sat')

      week()
      const weekHeaders = () => Array.from(screen.getByTestId('cal-week-head').querySelectorAll('button > span:first-child')).map(el => el.textContent)
      expect(weekHeaders()[0]).toBe('Sun')

      document.documentElement.dataset['weekStart'] = 'monday'
      await waitFor(() => { expect(weekHeaders()[0]).toBe('Mon') })
    } finally {
      delete document.documentElement.dataset['weekStart']
    }
  })
})

describe('viewer, offline, standalone page, and task drawer', () => {
  it('shows viewer and offline banners, disables New, and omits edit/delete controls', () => {
    const base = kinds({ person: ready([{ ...PEOPLE[0]!, self: true, spaceRole: 'guest' }]) })
    const props = containerProps(base)
    const offline = { ...stateOf(base), link: 'closed' as const }
    render(<CalendarContainer {...props} useSnapshot={((select: (value: typeof offline) => unknown) => select(offline)) as never} />)
    expect(screen.getByText('You have view access, so edits are off. Ask the owner for edit access.')).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'New' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Retry connection' }))
    expect(props.refetch).toHaveBeenCalled()
  })

  it('edits task properties in the side drawer and links back to Projects when standalone', async () => {
    const openProjects = vi.fn()
    const run = vi.fn(async () => applied())
    const state = stateOf({
      task: ready([task({ id: id('CAN-1'), title: 'Write copy', due: TODAY, status: 'todo' })]),
      project: ready([project()]), label: ready([]), milestone: ready([]), block: ready([]), person: ready(PEOPLE),
    })
    const model = buildModel(state, TODAY, run as never, t, 'en', {
      activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })) as never,
      undo: vi.fn() as never,
      openProjects,
    })
    render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}><CalendarPage state="ready" onRetry={() => undefined} /></WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open in Projects' }))
    expect(openProjects).toHaveBeenCalledOnce()
    fireEvent.click(screen.getAllByText('Write copy')[0] as HTMLElement)
    const preview = screen.getByRole('dialog', { name: 'Write copy' })
    expect(screen.queryByRole('complementary', { name: 'Task details' })).toBeNull()
    fireEvent.click(within(preview).getByRole('button', { name: 'Open' }))
    const drawer = screen.getByRole('complementary', { name: 'Task details' })
    fireEvent.click(within(drawer).getByRole('button', { name: /^Priority/ }))
    fireEvent.click(screen.getByRole('option', { name: /Low/ }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith(expect.objectContaining({ action: 'updateTask' }), false) })
  })
})

describe('duplicating one occurrence of a repeating block', () => {
  const series = () => ({
    block: ready([block({ id: id('s1'), title: 'Standup', kind: 'meeting', from: 14, to: 15, day: TODAY - 14, repeat: 'weekly' })]),
  })
  const copies = (act: ReturnType<typeof mount>['props']['act']): unknown[] =>
    act.mock.calls.flatMap((call: readonly unknown[]) => call[0] === 'createBlock' ? [call[1]] : [])

  it('copies a single block next to the clicked day from the popover and from the dialog', async () => {
    const { props } = mount(series())
    week()
    fireEvent.click(screen.getAllByTitle(/^Standup/)[0] as HTMLElement)
    blockAction('Duplicate to next day')
    await waitFor(() => { expect(copies(props.act)).toHaveLength(1) })

    fireEvent.click(screen.getAllByTitle(/^Standup/)[0] as HTMLElement)
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Standup' })).getByRole('button', { name: 'Edit time block' }))
    fireEvent.click(screen.getByRole('button', { name: 'Time block actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate to next day' }))
    await waitFor(() => { expect(copies(props.act)).toHaveLength(2) })
    for (const copy of copies(props.act)) {
      expect(copy).toMatchObject({ day: TODAY + 1 })
      expect(copy).not.toHaveProperty('repeat')
    }
  })

  it('keeps the series day when the dialog opened from an occurrence is saved', async () => {
    const { props } = mount(series())
    week()
    fireEvent.doubleClick(screen.getAllByTitle(/^Standup/)[0] as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(props.act).toHaveBeenCalledWith('updateBlock', expect.objectContaining({ patch: expect.objectContaining({ day: TODAY - 14 }) as object }), undefined)
    })
  })
})

describe('ICS times in other zones', () => {
  afterEach(() => { vi.unstubAllEnvs() })
  const parse = (...lines: string[]) => parseIcs(['BEGIN:VEVENT', 'SUMMARY:x', ...lines, 'END:VEVENT'].join('\r\n'), TODAY)[0]
  // TODAY is 2026-12-14.

  it('converts UTC and TZID times to the local zone, also across days and quoted names', () => {
    vi.stubEnv('TZ', 'Asia/Shanghai')
    expect(parse('DTSTART:20261214T020000Z', 'DTEND:20261214T033000Z')).toMatchObject({ day: 0, from: 10, to: 11.5 })
    expect(parse('DTSTART;TZID="America/New_York":20261213T210000', 'DTEND;TZID=America/New_York:20261213T220000'))
      .toMatchObject({ day: 0, from: 10, to: 11 })
    expect(parse('DTSTART:20261214T100000', 'DTEND;TZID=Europe/London:20261214T030000')).toMatchObject({ day: 0, from: 10, to: 11 })
    expect(parse('DTSTART:20261214T100000', 'DTEND:20261215T030000Z')).toMatchObject({ error: 'spans several days' })
  })

  it('follows daylight-saving changes of the named zone', () => {
    vi.stubEnv('TZ', 'UTC')
    const at = (date: string) => parse(`DTSTART;TZID=America/New_York:${date}T090000`, 'DURATION:PT1H')
    expect([at('20270313')?.from, at('20270314')?.from, at('20261031')?.from, at('20261101')?.from]).toEqual([14, 13, 13, 14])
  })

  it('takes DURATION without DTEND, unfolds lines, and leaves floating times as written', () => {
    vi.stubEnv('TZ', 'America/Los_Angeles')
    expect(parse('DTSTART;TZID=America/Los_An', ' geles:20261214T090000', 'DURATION:PT1H30M', 'BEGIN:VALARM', 'DURATION:PT5M', 'END:VALARM'))
      .toMatchObject({ day: 0, from: 9, to: 10.5 })
    expect(parse('DTSTART:20261214T090000', 'DURATION:P1D')).toMatchObject({ error: 'spans several days' })
    expect(parse('DTSTART:20261214T090000', 'DTEND:20261214T100000')).toMatchObject({ day: 0, from: 9, to: 10 })
    expect(parse('DTSTART:20261214T090000')).toMatchObject({ error: 'bad DTEND' })
  })

  it('reads an unknown zone name as local time and names it', () => {
    expect(parse('DTSTART;TZID="W. Europe Standard Time":20261214T100000', 'DTEND;TZID="W. Europe Standard Time":20261214T110000'))
      .toMatchObject({ from: 10, to: 11, unknownZone: 'W. Europe Standard Time' })
  })

  it('keeps the repeats the calendar has and names any other', () => {
    const at = ['DTSTART:20261214T090000', 'DTEND:20261214T100000']
    const repeat = (...rule: string[]) => {
      const { repeat: kept, firstOnly } = parse(...at, ...rule)!
      return firstOnly ? 'first only' : kept
    }
    expect(repeat()).toBeUndefined()
    expect([repeat('RRULE:FREQ=WEEKLY'), repeat('RRULE:FREQ=WEEKLY;WKST=MO;INTERVAL=1;BYDAY=MO')]).toEqual(['weekly', 'weekly'])
    expect([repeat('RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR'), repeat('RRULE:FREQ=WEEKLY;BYDAY=FR,MO,TH,TU,WE')])
      .toEqual(['weekdays', 'weekdays'])
    for (const rule of [
      ['RRULE:FREQ=WEEKLY;INTERVAL=2'], ['RRULE:FREQ=WEEKLY;UNTIL=20270101T000000Z'], ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE'],
      ['RRULE:FREQ=MONTHLY'], ['RRULE:FREQ=WEEKLY', 'EXDATE:20261221T090000'], ['RDATE:20261221T090000'],
    ]) expect(repeat(...rule)).toBe('first only')
    const blocks = (['weekly', 'weekdays'] as const).map((kept): Block => ({
      id: kept, title: ['A', 'A'], day: 0, from: 9, to: 10, who: null, kind: 'focus', repeat: kept,
    }))
    expect(parseIcs(toIcs(blocks, TODAY), TODAY).map(event => event.repeat)).toEqual(['weekly', 'weekdays'])
  })

  it('imports a series with a moved date once, without repeating the old time', () => {
    const event = (...lines: string[]) => ['BEGIN:VEVENT', 'SUMMARY:x', 'UID:s1', ...lines, 'END:VEVENT']
    const read = (...events: string[][]) => parseIcs(events.flat().join('\r\n'), TODAY)
      .map(({ day, from, repeat, firstOnly, dateChanged }) => ({ day, from, repeat, firstOnly, dateChanged }))
    const series = event('DTSTART:20261214T090000', 'DTEND:20261214T100000', 'RRULE:FREQ=WEEKLY')
    const later = event('RECURRENCE-ID:20261221T090000', 'DTSTART:20261222T140000', 'DTEND:20261222T150000')
    expect(read(series, later)).toEqual([
      { day: 0, from: 9, repeat: undefined, firstOnly: true, dateChanged: true },
      { day: 8, from: 14, repeat: undefined, firstOnly: undefined, dateChanged: undefined },
    ])
    const first = event('RECURRENCE-ID:20261214T090000', 'DTSTART:20261215T140000', 'DTEND:20261215T150000')
    expect(read(series, first)).toEqual([{ day: 1, from: 14, repeat: undefined, firstOnly: true, dateChanged: true }])
    expect(read(series)).toEqual([{ day: 0, from: 9, repeat: 'weekly', firstOnly: undefined, dateChanged: undefined }])
    const monthly = event('DTSTART:20261214T090000', 'DTEND:20261214T100000', 'RRULE:FREQ=MONTHLY')
    expect(read(monthly, later)[0]).toEqual({ day: 0, from: 9, repeat: undefined, firstOnly: true, dateChanged: undefined })
  })

  it('tells the member about the unknown zone in the import preview', () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Import and export/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    fireEvent.change(screen.getByLabelText('.ics'), {
      target: { value: 'BEGIN:VEVENT\nSUMMARY:Sync\nDTSTART;TZID=Romance Standard Time:20261214T100000\nDTEND:20261214T110000\nRRULE:FREQ=YEARLY\nEND:VEVENT' },
    })
    expect(screen.getByRole('dialog').textContent).toContain('Sync: the calendar has no such repeat, so only the first date is imported.')
    expect(screen.getByRole('dialog').textContent).toContain('time zone “Romance Standard Time” is not known')
  })
})
