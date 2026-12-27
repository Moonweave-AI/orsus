// @vitest-environment jsdom
/** Redesigned Calendar specs: Week/Day agent lane, schedule outlines, Find times proposals, resizing, bands, shortcuts, and zh/en. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { fitMonthCellLines } from '../src/client/calendar/MonthGridView.tsx'
import { projectBandsForRange, projectScheduleOccurrences } from '../src/client/calendar/schedules.ts'
import { findFreeSlots } from '../src/client/calendar/slots.ts'
import { CalendarContainer } from '../src/client/containers.tsx'
import { zh } from '../src/client/locales.ts'
import { block, containerProps, milestone, project, task, TODAY } from './support.client.ts'

Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: (query: string) => ({
    matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined,
    addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false,
  }),
})
afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers() })

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const applied = () => ({ ok: true as const, value: 'x1', id: 'a1' as never, patches: [] })
const id = (value: string): never => value as never
const tZh = makeTranslate(zh)

const PEOPLE = [
  { id: id('chika'), rev: 1, name: 'Chika Komari', kind: 'human' as const, self: true },
  { id: id('atlas'), rev: 1, name: 'Atlas', kind: 'agent' as const, avatar: 'bot:indigo' },
  { id: id('scout'), rev: 1, name: 'Scout', kind: 'agent' as const, avatar: 'bot:sky' },
]

describe('Redesigned Calendar views and interactions', () => {
  it('renders Week own blocks, agent lane figures with done share, outlined schedule occurrences, and triggers runNow', async () => {
    // The run is under way; one that outlasts its planned end is drawn up to the present.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 14, 11, 0) })
    const props = containerProps({
      project: ready([project({ id: id('launch'), name: 'v2.0 launch', due: TODAY + 12 })]),
      task: ready([
        task({
          id: id('CAN-142'), title: 'Fix login timeout', project: 'launch', assignee: 'atlas', status: 'progress',
          start: TODAY - 2, due: TODAY + 2,
          subs: [{ title: 'Read', done: true }, { title: 'Patch', done: true }, { title: 'Test', done: false }, { title: 'Ship', done: false }],
        }),
      ]),
      milestone: ready([milestone({ id: id('m1'), project: 'launch', title: 'Beta freeze', at: TODAY + 2 })]),
      block: ready([
        block({ id: id('b-own'), title: 'Focus: sandbox review', day: TODAY, from: 9, to: 11, who: 'chika', kind: 'focus' }),
        block({ id: id('b-clash'), title: 'Design check', day: TODAY, from: 10, to: 11, who: 'chika', kind: 'meeting' }),
        block({ id: id('b-run'), title: 'Atlas login fix', day: TODAY, from: 10.5, to: 12, who: 'atlas', kind: 'run', state: 'running', task: 'CAN-142' }),
      ]),
      schedule: ready([
        { id: id('sc1'), rev: 1, title: 'Scout daily digest', owner: 'scout', every: 'Daily 09:00', project: 'launch', paused: false },
        { id: id('sc-paused'), rev: 1, title: 'Paused job', owner: 'atlas', every: 'Daily 10:00', project: 'launch', paused: true },
      ]),
      label: ready([]),
      person: ready(PEOPLE),
    } as never)
    props.act.mockResolvedValue(applied())

    render(<kit.LabToastContext.Provider value={() => undefined}><CalendarContainer {...props} /></kit.LabToastContext.Provider>)

    // Month view shows spanning milestone band, event lines, lower empty weeks, and one quiet agent-runs line with a face
    expect(screen.getAllByText('Beta freeze').length).toBeGreaterThan(0)
    const runsLine = screen.getByRole('button', { name: '2 agent runs · Atlas, Scout' })
    expect(runsLine.textContent).toContain('2 agent runs')
    const legend = within(screen.getByLabelText('Calendar side panel'))
    const runHue = legend.getByText('Agent runs').querySelector<HTMLElement>('[style]')?.style.getPropertyValue('--hue')
    expect(runHue).toBeTruthy()
    expect(runsLine.style.getPropertyValue('--hue')).toBe(runHue)
    expect(document.querySelectorAll('[data-k="agent"] svg').length).toBeGreaterThan(0)
    expect(document.querySelectorAll('[data-empty="true"]').length).toBeGreaterThan(0)
    expect(screen.queryByTitle(/Paused job/)).toBeNull()

    // Clicking "2 agent runs" opens the unified EventPopover preview card first; "View day (2)" opens Day view
    fireEvent.click(runsLine)
    const runsPop = screen.getByRole('dialog', { name: 'Atlas login fix' })
    fireEvent.click(within(runsPop).getByRole('button', { name: 'View day (2)' }))
    expect(screen.getByTestId('cal-heading').textContent).toContain('Monday')
    fireEvent.click(screen.getByRole('button', { name: 'Week' }))
    expect(document.querySelectorAll('[data-weekend="true"]').length).toBe(2)

    // Own overlapping blocks render conflict indicator and conflict warning in EventPopover
    const ownBtn = screen.getByTitle(/^Focus: sandbox review/)
    expect(ownBtn.getAttribute('data-conflict')).toBe('true')
    fireEvent.click(ownBtn)
    expect(screen.getByText(/Conflicts with "Design check"/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    // Agent run reads strictly as a recorded time span without percentage fills
    const runSpan = screen.getByLabelText('Atlas login fix · 10:30–12:00 · Running')
    expect(runSpan).toBeTruthy()
    expect(runSpan.querySelector(':scope > i')).toBeNull()

    // Planned schedule renders as an outline in the agent lane and triggers runNow from its popover
    const schedOutlines = screen.getAllByLabelText(/Scout daily digest · 09:00–10:00 · Daily 09:00/)
    expect(schedOutlines.length).toBeGreaterThan(0)
    expect(schedOutlines[0]?.getAttribute('data-outline')).toBe('true')
    expect(schedOutlines[0]?.getAttribute('data-schedule')).toBe('true')
    fireEvent.click(schedOutlines[0] as HTMLElement)
    const schedDialog = screen.getByRole('dialog', { name: 'Scout daily digest' })
    fireEvent.click(within(schedDialog).getByRole('button', { name: 'Run now' }))
    await waitFor(() => {
      expect(props.act).toHaveBeenCalledWith('runNow', { kind: 'schedule', id: 'sc1' }, undefined)
    })
  })

  it('draws a run that outlasts its planned end up to the present', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 14, 13, 30) })
    const props = containerProps({
      project: ready([project({ id: id('launch'), name: 'v2.0 launch' })]),
      task: ready([]), milestone: ready([]), schedule: ready([]), label: ready([]), person: ready(PEOPLE),
      block: ready([block({ id: id('b-run'), title: 'Atlas login fix', day: TODAY, from: 10.5, to: 12, who: 'atlas', kind: 'run', state: 'running' })]),
    } as never)
    render(<kit.LabToastContext.Provider value={() => undefined}><CalendarContainer {...props} /></kit.LabToastContext.Provider>)
    fireEvent.click(screen.getByRole('button', { name: 'Week' }))
    expect(screen.getByLabelText(/Atlas login fix · 10:30–13:30/)).toBeTruthy()
  })

  it('resizes an editable block via keyboard and pointer drag using moveBlock', async () => {
    const props = containerProps({
      project: ready([project()]),
      task: ready([]),
      milestone: ready([]),
      label: ready([]),
      person: ready(PEOPLE),
      block: ready([block({ id: id('b-resize'), title: 'Deep focus', day: TODAY, from: 9, to: 10, who: 'chika', kind: 'focus' })]),
    })
    props.act.mockResolvedValue(applied())

    render(<kit.LabToastContext.Provider value={() => undefined}><CalendarContainer {...props} /></kit.LabToastContext.Provider>)
    fireEvent.click(screen.getByRole('button', { name: 'Day' }))

    const grip = screen.getByTestId('cal-resize-b-resize')
    fireEvent.keyDown(grip, { key: 'ArrowDown' })
    await waitFor(() => {
      expect(props.act).toHaveBeenCalledWith('moveBlock', { id: 'b-resize', day: TODAY, from: 9, to: 10.5 }, undefined)
    })

    // Pointer resize when the time grid reports positive height
    const gridEl = grip.closest('[class*="timeGrid"]') as HTMLElement
    vi.spyOn(gridEl, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 550, width: 800, height: 550, toJSON: () => ({}),
    })
    // A pointer that barely moves, and one the system cancels, save nothing.
    const saved = props.act.mock.calls.length
    fireEvent.pointerDown(grip, { button: 0, clientY: 100 })
    fireEvent.pointerMove(window, { clientY: 101 })
    fireEvent.pointerUp(window)
    fireEvent.pointerDown(grip, { button: 0, clientY: 100 })
    fireEvent.pointerMove(window, { clientY: 200 })
    fireEvent.pointerCancel(window)
    expect(props.act.mock.calls.length).toBe(saved)

    fireEvent.pointerDown(grip, { button: 0, clientY: 100 })
    fireEvent.pointerMove(window, { clientY: 200 })
    fireEvent.pointerUp(window)
    await waitFor(() => {
      expect(props.act).toHaveBeenCalledWith('moveBlock', { id: 'b-resize', day: TODAY, from: 9, to: 12 }, undefined)
    })
  })

  it('finds free working-hour times for To plan tasks, previews ghost slots, and accepts proposals', async () => {
    const props = containerProps({
      project: ready([project()]),
      milestone: ready([]),
      label: ready([]),
      person: ready(PEOPLE),
      block: ready([block({ id: id('b1'), title: 'Morning busy', day: TODAY, from: 9, to: 12, who: 'chika', kind: 'focus' })]),
      task: ready([
        task({ id: id('CAN-10'), title: 'Plan launch week', assignee: 'chika', due: TODAY + 3, est: 2, status: 'todo' }),
        task({ id: id('CAN-11'), title: 'Smoke test installer', assignee: 'atlas', due: null, est: 1.5, status: 'todo' }),
      ]),
    })
    props.act.mockResolvedValue(applied())

    render(<kit.LabToastContext.Provider value={() => undefined}><CalendarContainer {...props} /></kit.LabToastContext.Provider>)
    fireEvent.click(screen.getByRole('button', { name: 'Week' }))

    const rail = screen.getByLabelText('Calendar side panel')
    fireEvent.click(within(rail).getByRole('button', { name: 'Find times' }))
    expect(within(rail).getByText('Found 2 free times')).toBeTruthy()

    // Dismiss one suggestion, then accept the remaining one
    const dismissBtns = within(rail).getAllByRole('button', { name: 'Dismiss suggestion' })
    fireEvent.click(dismissBtns[1] as HTMLElement)
    fireEvent.click(within(rail).getByRole('button', { name: 'Accept' }))
    await waitFor(() => {
      expect(props.act).toHaveBeenCalledWith('createBlock', expect.objectContaining({
        task: 'CAN-10',
        kind: 'focus',
        who: 'chika',
      }), undefined)
    })
  })

  it('supports keyboard shortcuts (w/d/m/t/n), mini-month navigation, right-rail toggle, and Chinese locale', () => {
    const props = {
      ...containerProps({
        project: ready([project()]),
        task: ready([task({ id: id('CAN-1'), title: '整理周报', due: null, status: 'todo', assignee: 'scout' })]),
        block: ready([]),
        milestone: ready([]),
        label: ready([]),
        person: ready(PEOPLE),
        schedule: ready([{ id: id('sc-zh'), rev: 1, title: '每周竞品摘要', owner: 'scout', every: '每周一 09:30', paused: false }]),
      } as never),
      t: tZh,
      locale: 'zh-CN',
    }
    props.act.mockResolvedValue(applied())

    render(<kit.LabToastContext.Provider value={() => undefined}><CalendarContainer {...props} /></kit.LabToastContext.Provider>)
    expect(screen.getByText('待规划')).toBeTruthy()
    expect(screen.getByRole('button', { name: '找空闲时间' })).toBeTruthy()

    // Keyboard shortcuts: w -> Week, d -> Day, m -> Month, t -> Today, n -> New block dialog
    fireEvent.keyDown(window, { key: 'w' })
    expect(screen.getAllByLabelText(/新建时间块/).length).toBeGreaterThanOrEqual(7)
    // Chinese weekday schedule projected on TODAY (Monday 14 Dec 2026)
    expect(screen.getByLabelText(/每周竞品摘要 · 09:30–10:30/)).toBeTruthy()

    fireEvent.keyDown(window, { key: 'd' })
    expect(screen.getByTestId('cal-heading').textContent).toContain('星期')
    fireEvent.keyDown(window, { key: 'm' })
    fireEvent.keyDown(window, { key: 't' })

    // Mini-month prev/next month and day selection
    const rail = screen.getByLabelText('日历侧栏')
    fireEvent.click(within(rail).getByRole('button', { name: '下个月' }))
    fireEvent.click(within(rail).getByRole('button', { name: '上个月' }))

    // Toggle right rail closed and open
    const railBtn = screen.getByRole('button', { name: '切换日历侧栏' })
    fireEvent.click(railBtn)
    expect(screen.queryByText('待规划')).toBeNull()
    fireEvent.click(railBtn)
    expect(screen.getByText('待规划')).toBeTruthy()

    fireEvent.keyDown(window, { key: 'n' })
    expect(screen.getByRole('dialog', { name: '新建时间块' })).toBeTruthy()
  })

  it('shows every day of a six-week month in the mini-month and shares month navigation in both directions', () => {
    const props = containerProps({
      project: ready([project()]), task: ready([]), block: ready([]), milestone: ready([]), label: ready([]), person: ready(PEOPLE),
    })
    render(<kit.LabToastContext.Provider value={() => undefined}><CalendarContainer {...props} /></kit.LabToastContext.Provider>)
    const rail = screen.getByLabelText('Calendar side panel')
    const mini = () => within(rail).getByRole('region', { name: 'Mini calendar' })
    const browseToMay = () => {
      for (let month = 0; month < 5; month += 1) fireEvent.click(within(rail).getByRole('button', { name: 'Next month' }))
      expect(mini().textContent).toContain('May 2027')
    }

    browseToMay()
    expect(within(rail).getByRole('button', { name: 'Monday, May 31' })).toBeTruthy()

    // Keyboard and button both return the shared cursor to today.
    fireEvent.keyDown(window, { key: 't' })
    expect(mini().textContent).toContain('December 2026')

    browseToMay()
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    expect(mini().textContent).toContain('December 2026')

    browseToMay()
    fireEvent.keyDown(window, { key: 'm' })
    expect(screen.getByTestId('cal-heading').textContent).toContain('May 2027')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(mini().textContent).toContain('June 2027')
    expect(screen.getByTestId('cal-heading').textContent).toContain('June 2027')
  })

  it('projects cron, monthly, interval, and triggerSpec schedules and enforces token-only responsive CSS', () => {
    const projected = projectScheduleOccurrences([
      { id: 's-cron', title: 'Cron check', owner: 'atlas', every: '0 14 * * 1-5', paused: false },
      { id: 's-month', title: 'Monthly close', owner: 'atlas', every: '15th of the month at 10:00', paused: false },
      { id: 's-int', title: 'Interval ping', owner: 'scout', every: 'every 4h', paused: false },
      { id: 's-spec', title: 'Spec weekly', owner: 'scout', every: 'custom', paused: false, triggerSpec: { kind: 'schedule', weekly: { days: [1], minute: 630 } } },
    ], TODAY, 0, 2)
    expect(projected.some(p => p.title === 'Cron check' && p.from === 14)).toBe(true)
    expect(projected.some(p => p.title === 'Monthly close' && p.day === 1 && p.from === 10)).toBe(true)
    expect(projected.some(p => p.title === 'Interval ping')).toBe(true)
    expect(projected.some(p => p.title === 'Spec weekly' && p.day === 0 && p.from === 10.5)).toBe(true)

    // Measured month cell capacity scales with cell height instead of stopping at 2 entries
    expect(fitMonthCellLines(0, 2, false, 15)).toBe(2)
    expect(fitMonthCellLines(220, 2, false, 15)).toBe(5)
    expect(fitMonthCellLines(260, 0, false, 8)).toBe(8)
    expect(fitMonthCellLines(220, 0, true, 12)).toBe(6)

    const bands = projectBandsForRange({
      projects: [{ id: 'launch', name: ['Launch', 'Launch'], lead: null, members: [], health: 'on', due: 10, hue: 'cat-orange', status: 'active' }],
      tasks: [{ id: 'T1', title: ['Build', 'Build'], status: 'progress', prio: 1, assignee: null, project: 'launch', labels: [], start: 0, due: 4, created: -1 }],
      milestones: [],
      startOff: 0,
      endOff: 6,
    })
    expect(bands).toHaveLength(1)
    expect(bands[0]).toMatchObject({ kind: 'phase', startCol: 0, spanCols: 5, hue: 'orange' })

    const slots = findFreeSlots({
      tasks: [{ id: 'T1', title: ['Plan', 'Plan'], status: 'todo', prio: 1, assignee: 'chika', project: 'launch', labels: [], start: null, due: 1, est: 1.5, created: 0 }],
      blocks: [],
      schedules: [],
      people: [{ id: 'chika', kind: 'human', name: ['Chika', 'Chika'], status: 'active' }],
      actor: 'chika',
      anchorOffset: 0,
      today: TODAY,
      nowHour: 10.2,
    })
    expect(slots).toHaveLength(1)
    expect(slots[0]).toMatchObject({ day: 0, from: 10.5, to: 12, kind: 'focus' })

    const stylesheet = readFileSync(
      join(process.cwd(), 'packages/experimental/client-ui-work/src/client/calendar/calendar.module.css'),
      'utf8',
    )
    expect(stylesheet).toContain('@container cal-root (max-width: 960px)')
    expect(stylesheet).toContain('@container cal-root (max-width: 720px)')
    expect(stylesheet).toContain('@container cal-root (max-width: 560px)')
    expect(stylesheet).toContain('@media (prefers-reduced-motion: reduce)')
    expect(stylesheet).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(|oklch\(/)
  })

  it('labels stopped run blocks as stopped and shows unclamped subtask counts without fabricated percentages', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 14, 11, 0) })
    const props = containerProps({
      project: ready([project({ id: id('launch'), name: 'v2.0 launch', due: TODAY + 12 })]),
      task: ready([
        task({
          id: id('CAN-2'),
          title: 'Subtask work',
          project: 'launch',
          assignee: 'scout',
          status: 'progress',
          subs: [
            { title: 'Step 1', done: true },
            { title: 'Step 2', done: false },
            { title: 'Step 3', done: false },
            { title: 'Step 4', done: false },
          ],
        }),
      ]),
      milestone: ready([]),
      schedule: ready([]),
      label: ready([]),
      person: ready(PEOPLE),
      block: ready([
        block({ id: id('b-stop'), title: 'Stopped job', day: TODAY, from: 11, to: 12, who: 'atlas', kind: 'run', state: 'running', run: 'r-stop' }),
        block({ id: id('b-sub'), title: 'Subtask job', day: TODAY, from: 13, to: 14, who: 'scout', kind: 'run', state: 'running', run: 'r-sub', task: 'CAN-2' }),
      ]),
      run: ready([
        { id: id('r-stop'), rev: 1, agent: 'atlas', title: 'Stopped job', status: 'stopped' as const, startedAt: TODAY * 86_400_000 },
        { id: id('r-sub'), rev: 1, agent: 'scout', title: 'Subtask job', task: 'CAN-2', status: 'running' as const, startedAt: TODAY * 86_400_000 },
      ]),
    } as never)
    render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <CalendarContainer {...props} />
      </kit.LabToastContext.Provider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Week' }))

    const stoppedCapsule = screen.getByRole('button', { name: /Stopped job · 11:00–12:00 · Stopped/ })
    expect(stoppedCapsule.getAttribute('aria-label')).not.toContain('50%')
    fireEvent.click(stoppedCapsule)
    const dialog = screen.getByRole('dialog', { name: 'Stopped job' })
    expect(dialog.textContent).toContain('This run was stopped.')
    expect(dialog.textContent).not.toContain('50% done')
    expect(within(dialog).queryByRole('button', { name: 'Stop run' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }))

    const subtaskSpan = screen.getByRole('button', { name: 'Subtask job · 13:00–14:00 · Running' })
    fireEvent.click(subtaskSpan)
    const subDialog = screen.getByRole('dialog', { name: 'Subtask job' })
    expect(subDialog.textContent).toContain('1/4 subtasks')
    expect(subDialog.textContent).not.toContain('% done')
  })

  it('opens the unified EventPopover preview first for To plan tasks and milestones, syncs phase dots in Day mini-month, and drags blocks via moveBlock', async () => {
    const props = containerProps({
      project: ready([project({ id: id('launch'), name: 'v2.0 launch', due: TODAY + 10 })]),
      task: ready([
        task({ id: id('CAN-P1'), title: 'Dated phase task', project: 'launch', start: TODAY - 3, due: TODAY + 4, status: 'progress' }),
        task({ id: id('CAN-PLAN'), title: 'Unscheduled plan task', project: 'launch', due: null, status: 'todo', desc: 'See orsus://doc/doc-1' }),
      ]),
      milestone: ready([milestone({ id: id('m-top'), project: 'launch', title: 'Alpha gate', at: TODAY + 1 })]),
      block: ready([block({ id: id('b-drag'), title: 'Draggable focus', day: TODAY, from: 9, to: 10, who: 'chika', kind: 'focus' })]),
      label: ready([]),
      person: ready(PEOPLE),
    })
    props.act.mockResolvedValue(applied())

    render(<kit.LabToastContext.Provider value={() => undefined}><CalendarContainer {...props} /></kit.LabToastContext.Provider>)

    // 1. Clicking a milestone band opens EventPopover first with Open button
    fireEvent.click(screen.getAllByText('Alpha gate')[0]!.closest('button') as HTMLElement)
    const msPop = screen.getByRole('dialog', { name: 'Alpha gate' })
    expect(within(msPop).getByRole('button', { name: 'Open' })).toBeTruthy()
    fireEvent.click(within(msPop).getByRole('button', { name: 'Close' }))

    // 2. Clicking a "To plan" task card opens EventPopover first (with EntityRichText chip, not raw URI), then Open opens TaskPeek
    const rail = screen.getByLabelText('Calendar side panel')
    fireEvent.click(within(rail).getByText('Unscheduled plan task'))
    const planPop = screen.getByRole('dialog', { name: 'Unscheduled plan task' })
    expect(planPop.textContent).not.toContain('orsus://doc/doc-1')
    fireEvent.click(within(planPop).getByRole('button', { name: 'Open' }))
    expect(screen.getByRole('complementary', { name: 'Task details' })).toBeTruthy()

    // 3. Switch to Day mode: mini-month still shows milestone/phase orange dots across the full month range
    fireEvent.click(screen.getByRole('button', { name: 'Day' }))
    const mini = within(rail).getByRole('region', { name: 'Mini calendar' })
    expect(mini.querySelectorAll('[style*="--dsw-cat-orange"]').length).toBeGreaterThan(0)

    // 4. Pointer drag-move on the block in Day view persists moved hours via moveBlock
    const blkBtn = screen.getByTitle(/^Draggable focus/)
    const gridEl = blkBtn.closest('[class*="timeGrid"]') as HTMLElement
    vi.spyOn(gridEl, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 550, width: 800, height: 550, toJSON: () => ({}),
    })
    fireEvent.pointerDown(blkBtn, { button: 0, clientX: 200, clientY: 100 })
    fireEvent.pointerMove(window, { clientX: 200, clientY: 200 })
    fireEvent.pointerUp(window)
    await waitFor(() => {
      expect(props.act).toHaveBeenCalledWith('moveBlock', { id: 'b-drag', day: TODAY, from: 11, to: 12 }, undefined)
    })
  })

  it('ignores Chinese IME keyCode 229 and background shortcuts while a modal dialog is open, and detaches drag listeners on unmount', () => {
    const props = containerProps({
      project: ready([project({ id: id('launch'), name: 'v2.0 launch', due: TODAY + 10 })]),
      task: ready([]),
      milestone: ready([]),
      block: ready([block({ id: id('b-drag'), title: 'Draggable focus', day: TODAY, from: 9, to: 10, who: 'chika', kind: 'focus' })]),
      label: ready([]),
      person: ready(PEOPLE),
    })
    const view = render(
      <kit.LabToastContext.Provider value={() => undefined}><CalendarContainer {...props} /></kit.LabToastContext.Provider>)

    // Chinese IME composition (keyCode 229) on 'd' or 'n' must not switch view or open the new-block dialog.
    fireEvent.keyDown(document.body, { key: 'd', keyCode: 229 })
    fireEvent.keyDown(document.body, { key: 'n', keyCode: 229 })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByTestId('cal-week-head')).toBeNull()

    // Open New block dialog via 'n', then verify pressing 'd' on document.body behind the modal does not switch the calendar view.
    fireEvent.keyDown(document.body, { key: 'n' })
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'd' })
    expect(screen.queryByTestId('cal-week-head')).toBeNull()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))

    // Switch to Day view, start dragging a block, unmount mid-drag, and verify window pointerup no longer calls moveBlock.
    fireEvent.keyDown(document.body, { key: 'd' })
    expect(screen.getByTestId('cal-week-head')).toBeTruthy()
    const blkBtn = screen.getByTitle(/^Draggable focus/)
    const gridEl = blkBtn.closest('[class*="timeGrid"]') as HTMLElement
    vi.spyOn(gridEl, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 550, width: 800, height: 550, toJSON: () => ({}),
    })
    fireEvent.pointerDown(blkBtn, { button: 0, clientX: 200, clientY: 100 })
    fireEvent.pointerMove(window, { clientX: 200, clientY: 200 })
    view.unmount()
    fireEvent.pointerUp(window)
    expect(props.act).not.toHaveBeenCalled()
  })
})
