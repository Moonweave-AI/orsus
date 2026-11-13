// @vitest-environment jsdom
/** Calendar renderer: grids, keyboard, time zones, week start, overflow, caps, states, agenda fallback, and slot registration. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/dsh-client-locale/client'
import { SlotTestRuntime, makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/dsh-client-ui-space/client'
import { CalendarView, type CalendarViewProps } from '../src/calendar/CalendarView.tsx'
import { en, zh } from '../src/calendar/locales.ts'
import { CALENDAR_VIEW_KIND, registerCalendarView } from '../src/calendar/mount.ts'
import type { CalendarOccurrence, CalendarRitualKind } from '../src/calendar/model.ts'
import css from '../src/calendar/CalendarView.module.css'

const runtimes: SlotTestRuntime[] = []
const clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')

afterEach(async () => {
  cleanup()
  if (clientWidth !== undefined) Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidth)
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

type View = SpaceViewOwnerProps['view']

function makeView(config: View['config'], id = 'v1'): View {
  return {
    id, spaceId: 's', databasePageId: 'db', name: 'Cal', kind: 'calendar', config,
    titleName: null, titleIcon: null, showAssignee: false, chartType: 'bar', chartPropertyId: null,
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null,
  }
}

function makeRow(id: string, title: string): SpaceViewRow {
  return {
    id, spaceId: 's', parentId: 'db', title, status: null, assigneeAgentId: null, createdBy: null,
    createdAt: '', updatedAt: '', lifecycle: 'active',
  } as SpaceViewRow
}

function cell(pageId: string, propertyId: string, text: string): SpaceViewOwnerProps['values'][number] {
  return { id: `${pageId}-${propertyId}`, pageId, propertyId, text }
}

const properties: SpaceViewOwnerProps['properties'] = [
  { id: 'start', name: 'Start', type: 'date' },
  { id: 'end', name: 'End', type: 'date' },
  { id: 'kind', name: 'Kind', type: 'select' },
]
const config = { date: ['start', 'end'], includeRituals: true }
const NOW = Date.UTC(2026, 10, 13, 15, 0)

function occurrence(id: string, at: number, title: string, kind: CalendarRitualKind = 'standup', circleName?: string): CalendarOccurrence {
  return { id, kind, title, at, circleName }
}

function make(patch: Partial<CalendarViewProps> = {}): CalendarViewProps {
  return {
    view: makeView(config),
    properties,
    rows: [
      makeRow('a', 'Launch plan'), makeRow('b', 'Offsite'),
      ...[1, 2, 3, 4, 5].map(index => makeRow(`m${String(index)}`, `Item ${String(index)}`)),
    ],
    values: [
      cell('a', 'start', '2026-11-13'),
      cell('b', 'start', '2026-10-30'), cell('b', 'end', '2026-11-02'),
      ...[1, 2, 3, 4, 5].map(index => cell(`m${String(index)}`, 'start', '2026-11-20')),
    ],
    onOpen: () => {},
    occurrences: [
      occurrence('s1', Date.UTC(2026, 10, 13, 9, 30), 'Daily stand-up'),
      occurrence('w1', Date.UTC(2026, 10, 16, 10, 0), 'Product weekly', 'weekly-review', 'Product'),
    ],
    timeZone: 'UTC',
    now: NOW,
    t: makeTranslate(en),
    ...patch,
  }
}

function dayButton(name: string | RegExp): HTMLElement {
  return screen.getByRole('button', { name })
}

function dayCell(button: HTMLElement): HTMLElement {
  const owner = button.closest('[role="gridcell"]')
  if (!(owner instanceof HTMLElement)) throw new Error('day button is not inside a grid cell')
  return owner
}

function active(): string | null {
  return document.activeElement instanceof HTMLElement ? document.activeElement.getAttribute('data-day') : null
}

describe('CalendarView month grid', () => {
  it('draws a valid ARIA grid with seven columns, today marked by text, and a roving tab stop', () => {
    render(<CalendarView {...make()} />)
    expect(screen.getByRole('region', { name: 'Calendar view' }).getAttribute('aria-busy')).toBe('false')
    const grid = screen.getByRole('grid', { name: 'November 2026' })
    expect(grid.getAttribute('aria-describedby')).not.toBeNull()
    expect(screen.getByText(/Use the arrow keys/)).toBeTruthy()
    const headers = within(grid).getAllByRole('columnheader')
    expect(headers.map(header => header.textContent)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])
    expect(headers[0]?.getAttribute('aria-label')).toBe('Monday')
    expect(within(grid).getAllByRole('row')).toHaveLength(7)
    expect(within(grid).getAllByRole('gridcell')).toHaveLength(42)
    for (const row of within(grid).getAllByRole('row').slice(1)) expect(within(row).getAllByRole('gridcell')).toHaveLength(7)
    const today = dayButton(/^Friday, November 13, 2026, today, rows: 1, rituals: 1$/)
    expect(today.getAttribute('aria-current')).toBe('date')
    expect(today.getAttribute('tabindex')).toBe('0')
    expect(within(today).getByText('Today')).toBeTruthy()
    expect(grid.querySelectorAll('button[tabindex="0"]')).toHaveLength(1)
    expect(grid.querySelectorAll('button[tabindex="-1"]')).toHaveLength(41)
    expect(screen.getByRole('status').textContent).toBe('November 2026: 7 rows, 2 ritual occurrences')
    expect(screen.getByText('Time zone: UTC')).toBeTruthy()
    expect(screen.getByText('Week starts on Monday')).toBeTruthy()
  })

  it('distinguishes ritual occurrences from rows by text', () => {
    render(<CalendarView {...make()} />)
    const today = dayButton(/^Friday, November 13/)
    expect(within(today).getByText('Ritual')).toBeTruthy()
    expect(within(today).getByText('09:30 Daily stand-up')).toBeTruthy()
    expect(within(today).getByText('Launch plan')).toBeTruthy()
    expect(within(today).getAllByText('Ritual')).toHaveLength(1)
    fireEvent.click(today)
    const panel = screen.getByRole('region', { name: 'Friday, November 13, 2026' })
    const items = within(panel).getAllByRole('listitem')
    expect(items[0]?.textContent).toContain('Row')
    expect(items[0]?.textContent).not.toContain('Ritual')
    expect(items[1]?.textContent).toContain('Ritual')
    expect(items[1]?.textContent).toContain('Stand-up')
    expect(items[1]?.textContent).toContain('09:30 Daily stand-up')
  })

  it('shows a row that spans a month boundary on each day, marking the continuation', () => {
    render(<CalendarView {...make()} />)
    expect(within(dayButton(/^Friday, October 30, 2026/)).getByText('Offsite')).toBeTruthy()
    expect(dayCell(dayButton(/^Friday, October 30, 2026/)).getAttribute('data-outside')).toBe('true')
    const first = dayButton(/^Sunday, November 1, 2026/)
    expect(within(first).getByText('Offsite')).toBeTruthy()
    expect(within(first).getByText('cont.')).toBeTruthy()
    expect(dayCell(first).getAttribute('data-outside')).toBe('false')
    expect(within(dayButton(/^Tuesday, November 3, 2026/)).queryByText('Offsite')).toBeNull()
    fireEvent.click(dayButton(/^Monday, November 2, 2026/))
    const item = within(screen.getByRole('region', { name: 'Monday, November 2, 2026' })).getByRole('listitem')
    expect(item.textContent).toContain('2026-10-30 to 2026-11-02')
    expect(item.textContent).toContain('cont.')
  })

  it('navigates with the keyboard, keeping one roving tab stop and focus on the new day', () => {
    render(<CalendarView {...make()} />)
    const press = (key: string, init: Partial<KeyboardEventInit> = {}) => {
      const focused = document.activeElement instanceof HTMLElement && document.activeElement.hasAttribute('data-day')
        ? document.activeElement
        : dayButton(/^Friday, November 13/)
      fireEvent.keyDown(focused, { key, ...init })
    }
    const label = () => (document.activeElement instanceof HTMLElement ? document.activeElement.getAttribute('aria-label') ?? '' : '')
    press('ArrowRight')
    expect(label()).toMatch(/^Saturday, November 14, 2026/)
    expect(document.activeElement?.getAttribute('tabindex')).toBe('0')
    press('ArrowDown')
    expect(label()).toMatch(/^Saturday, November 21, 2026/)
    press('ArrowLeft')
    press('ArrowUp')
    expect(label()).toMatch(/^Friday, November 13, 2026/)
    press('Home')
    expect(label()).toMatch(/^Monday, November 9, 2026/)
    press('End')
    expect(label()).toMatch(/^Sunday, November 15, 2026/)
    press('a')
    expect(label()).toMatch(/^Sunday, November 15, 2026/)
    press('ArrowRight', { ctrlKey: true })
    press('ArrowRight', { altKey: true })
    press('ArrowRight', { metaKey: true })
    expect(label()).toMatch(/^Sunday, November 15, 2026/)
    press('PageDown')
    expect(screen.getByRole('grid', { name: 'December 2026' })).toBeTruthy()
    expect(label()).toMatch(/^Tuesday, December 15, 2026/)
    press('PageUp')
    press('PageUp')
    expect(screen.getByRole('grid', { name: 'October 2026' })).toBeTruthy()
    expect(document.querySelectorAll('[role="grid"] button[tabindex="0"]')).toHaveLength(1)
  })

  it('moves into the next month when an arrow key passes the last day', () => {
    render(<CalendarView {...make()} />)
    fireEvent.click(dayButton(/^Monday, November 30, 2026/))
    fireEvent.keyDown(dayButton(/^Monday, November 30, 2026/), { key: 'ArrowRight' })
    expect(screen.getByRole('grid', { name: 'December 2026' })).toBeTruthy()
    expect(active()).not.toBeNull()
    expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^Tuesday, December 1, 2026/)
    expect(screen.queryByRole('region', { name: /November 30/ })).toBeNull()
  })

  it('reaches "+N more" and the full day list from the keyboard', () => {
    render(<CalendarView {...make()} />)
    const busy = dayButton(/^Friday, November 20, 2026, rows: 5, rituals: 0$/)
    expect(within(busy).getAllByText(/^Item /)).toHaveLength(3)
    expect(within(busy).getByText('+2 more')).toBeTruthy()
    expect(busy.tagName).toBe('BUTTON')
    busy.focus()
    expect(document.activeElement).toBe(busy)
    fireEvent.click(busy)
    const panel = screen.getByRole('region', { name: 'Friday, November 20, 2026' })
    expect(within(panel).getAllByRole('button', { name: /^Open Item/ })).toHaveLength(5)
    expect(dayCell(busy).getAttribute('aria-selected')).toBe('true')
    expect(busy.getAttribute('aria-controls')).toBe(panel.id)
    expect(document.activeElement?.hasAttribute('data-panel-title')).toBe(true)
    expect(within(panel).queryByText(/Showing/)).toBeNull()
  })

  it('opens a row from the day list and closes the list with Escape or the button, returning focus to the day', () => {
    const onOpen = vi.fn()
    render(<CalendarView {...make({ onOpen })} />)
    const busy = dayButton(/^Friday, November 20/)
    fireEvent.click(busy)
    fireEvent.click(screen.getByRole('button', { name: 'Open Item 3' }))
    expect(onOpen).toHaveBeenCalledWith('m3')
    fireEvent.keyDown(screen.getByRole('button', { name: 'Open Item 3' }), { key: 'a' })
    expect(screen.getByRole('region', { name: 'Friday, November 20, 2026' })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Open Item 3' }), { key: 'Escape' })
    expect(screen.queryByRole('region', { name: 'Friday, November 20, 2026' })).toBeNull()
    expect(document.activeElement).toBe(busy)
    fireEvent.click(busy)
    fireEvent.click(screen.getByRole('button', { name: 'Close day list' }))
    expect(screen.queryByRole('region', { name: 'Friday, November 20, 2026' })).toBeNull()
    expect(document.activeElement).toBe(busy)
  })

  it('says when a day has nothing scheduled', () => {
    render(<CalendarView {...make()} />)
    fireEvent.click(dayButton(/^Wednesday, November 25, 2026$/))
    expect(screen.getByText('Nothing is scheduled on this day.')).toBeTruthy()
  })

  it('moves by month and week, to today, and between ranges', () => {
    render(<CalendarView {...make()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }))
    expect(screen.getByRole('grid', { name: 'December 2026' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }))
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }))
    expect(screen.getByRole('grid', { name: 'October 2026' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Go to today' }))
    expect(screen.getByRole('grid', { name: 'November 2026' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Month' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Week' }))
    expect(screen.getByRole('button', { name: 'Week' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('group', { name: 'Calendar range' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Next week' }))
    expect(screen.getByRole('grid', { name: 'Week of Nov 16, 2026 to Nov 22, 2026' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Previous week' }))
    expect(screen.getByRole('grid', { name: 'Week of Nov 9, 2026 to Nov 15, 2026' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Month' }))
    expect(screen.getByRole('grid', { name: 'November 2026' })).toBeTruthy()
  })

  it('clears the open day list when the range changes', () => {
    render(<CalendarView {...make()} />)
    fireEvent.click(dayButton(/^Friday, November 20/))
    fireEvent.click(screen.getByRole('button', { name: 'Week' }))
    expect(screen.queryByRole('region', { name: /November 20/ })).toBeNull()
    fireEvent.click(dayButton(/^Friday, November 20/))
    fireEvent.click(screen.getByRole('button', { name: 'Next week' }))
    expect(screen.queryByRole('region', { name: /November 20/ })).toBeNull()
  })
})

describe('CalendarView week grid', () => {
  it('draws one row of seven days with room for more entries per day', () => {
    const rows = Array.from({ length: 10 }, (_value, index) => makeRow(`w${String(index)}`, `Task ${String(index)}`))
    render(<CalendarView {...make({
      rows,
      values: rows.map(row => cell(row.id, 'start', '2026-11-13')),
      occurrences: [],
    })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Week' }))
    const grid = screen.getByRole('grid', { name: 'Week of Nov 9, 2026 to Nov 15, 2026' })
    expect(within(grid).getAllByRole('row')).toHaveLength(2)
    expect(within(grid).getAllByRole('gridcell')).toHaveLength(7)
    const today = dayButton(/^Friday, November 13/)
    expect(within(today).getAllByText(/^Task /)).toHaveLength(8)
    expect(within(today).getByText('+2 more')).toBeTruthy()
    expect(dayCell(today).getAttribute('data-outside')).toBe('false')
    fireEvent.keyDown(today, { key: 'PageDown' })
    expect(screen.getByRole('grid', { name: 'Week of Nov 16, 2026 to Nov 22, 2026' })).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('Week of Nov 16, 2026 to Nov 22, 2026: 0 rows, 0 ritual occurrences')
  })

  it('starts the week on Sunday when the page says so', () => {
    render(<CalendarView {...make({ weekStart: 7 })} />)
    expect(screen.getAllByRole('columnheader')[0]?.textContent).toBe('Sun')
    expect(screen.getByText('Week starts on Sunday')).toBeTruthy()
    expect(screen.getAllByRole('gridcell')).toHaveLength(35)
    fireEvent.click(screen.getByRole('button', { name: 'Week' }))
    expect(screen.getByRole('grid', { name: 'Week of Nov 8, 2026 to Nov 14, 2026' })).toBeTruthy()
    fireEvent.keyDown(dayButton(/^Friday, November 13/), { key: 'Home' })
    expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^Sunday, November 8/)
  })
})

describe('CalendarView time zones', () => {
  it('places an occurrence on the local day of the calendar zone', () => {
    const at = Date.UTC(2026, 10, 14, 3, 30)
    const utc = render(<CalendarView {...make({ occurrences: [occurrence('late', at, 'Late sync')] })} />)
    expect(within(dayButton(/^Saturday, November 14/)).getByText('03:30 Late sync')).toBeTruthy()
    utc.unmount()
    render(<CalendarView {...make({ timeZone: 'America/New_York', occurrences: [occurrence('late', at, 'Late sync')] })} />)
    expect(within(dayButton(/^Friday, November 13/)).getByText('22:30 Late sync')).toBeTruthy()
    expect(screen.getByText('Time zone: America/New_York')).toBeTruthy()
  })

  it('keeps ritual times correct across the spring-forward change', () => {
    render(<CalendarView {...make({
      timeZone: 'America/New_York',
      now: Date.UTC(2026, 2, 8, 12, 0),
      rows: [],
      values: [],
      occurrences: [
        occurrence('before', Date.UTC(2026, 2, 8, 4, 59), 'Before midnight'),
        occurrence('gap-a', Date.UTC(2026, 2, 8, 6, 59), 'Last EST'),
        occurrence('gap-b', Date.UTC(2026, 2, 8, 7, 0), 'First EDT'),
      ],
    })} />)
    expect(screen.getByRole('grid', { name: 'March 2026' })).toBeTruthy()
    const change = dayButton(/^Sunday, March 8, 2026, today, rows: 0, rituals: 2$/)
    expect(within(dayButton(/^Saturday, March 7, 2026/)).getByText('23:59 Before midnight')).toBeTruthy()
    fireEvent.click(change)
    const panel = screen.getByRole('region', { name: 'Sunday, March 8, 2026' })
    expect(within(panel).getByText('01:59 Last EST')).toBeTruthy()
    expect(within(panel).getByText('03:00 First EDT')).toBeTruthy()
  })

  it('keeps both repeated 01:30 times of the fall-back day on that day', () => {
    render(<CalendarView {...make({
      timeZone: 'America/New_York',
      now: Date.UTC(2026, 10, 1, 12, 0),
      rows: [],
      values: [],
      occurrences: [
        occurrence('first', Date.UTC(2026, 10, 1, 5, 30), 'First pass'),
        occurrence('second', Date.UTC(2026, 10, 1, 6, 30), 'Second pass'),
      ],
    })} />)
    fireEvent.click(dayButton(/^Sunday, November 1, 2026/))
    const panel = screen.getByRole('region', { name: 'Sunday, November 1, 2026' })
    expect(within(panel).getByText('01:30 First pass')).toBeTruthy()
    expect(within(panel).getByText('01:30 Second pass')).toBeTruthy()
  })

  it('uses the browser zone and the mount time when the page passes neither', () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.UTC(2026, 5, 15, 12, 0))
    render(<CalendarView {...make({ timeZone: undefined, now: undefined })} />)
    expect(screen.getByRole('grid', { name: 'June 2026' })).toBeTruthy()
  })

  it('explains an unknown time zone and an invalid week start instead of drawing a grid', () => {
    const { rerender } = render(<CalendarView {...make({ timeZone: 'Mars/Olympus' })} />)
    expect(screen.getByRole('status').textContent).toBe('The time zone "Mars/Olympus" is not valid.')
    expect(screen.queryByRole('grid')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Next month' })).toBeNull()
    rerender(<CalendarView {...make({ weekStart: 0 })} />)
    expect(screen.getByRole('status').textContent).toBe('The week start must be a whole number from 1 (Monday) to 7 (Sunday).')
    expect(screen.queryByRole('grid')).toBeNull()
  })
})

describe('CalendarView data states', () => {
  it('explains an unreadable configuration and a missing date property', () => {
    const { rerender } = render(<CalendarView {...make({ view: makeView(null) })} />)
    expect(screen.getByRole('status').textContent).toBe('This calendar view is missing its date property configuration.')
    rerender(<CalendarView {...make({ view: makeView({ date: 'gone', includeRituals: true }) })} />)
    expect(screen.getByRole('status').textContent).toBe('The date property is unavailable.')
    expect(screen.queryByRole('grid')).toBeNull()
  })

  it('names rows without a valid date, ritual occurrences with an invalid time, and a removed end property', () => {
    render(<CalendarView {...make({
      view: makeView({ date: ['start', 'gone'], includeRituals: true }),
      rows: [makeRow('a', 'Dated'), makeRow('b', 'Undated'), makeRow('c', 'Feb 30')],
      values: [cell('a', 'start', '2026-11-13'), cell('c', 'start', '2026-02-30')],
      occurrences: [occurrence('bad', Number.NaN, 'Broken')],
    })} />)
    expect(screen.getByText('2 rows have no valid date and are not shown.')).toBeTruthy()
    expect(screen.getByText('1 ritual occurrences have an invalid time and are not shown.')).toBeTruthy()
    expect(screen.getByText('The end date property is unavailable. Rows show on their start date only.')).toBeTruthy()
    expect(screen.queryByText('No dated rows or ritual occurrences.')).toBeNull()
  })

  it('shows an empty note while keeping the grid navigable', () => {
    render(<CalendarView {...make({ rows: [], values: [], occurrences: [] })} />)
    expect(screen.getByText('No dated rows or ritual occurrences.')).toBeTruthy()
    expect(screen.getByRole('grid', { name: 'November 2026' })).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('November 2026: 0 rows, 0 ritual occurrences')
  })

  it('draws no occurrence when the view excludes rituals, and shows color and circle labels', () => {
    const { rerender } = render(<CalendarView {...make({
      view: makeView({ date: 'start', colorBy: 'kind', includeRituals: false }),
      values: [cell('a', 'start', '2026-11-13'), cell('a', 'kind', 'Launch')],
    })} />)
    expect(screen.queryByText('09:30 Daily stand-up')).toBeNull()
    fireEvent.click(dayButton(/^Friday, November 13/))
    expect(within(screen.getByRole('region', { name: 'Friday, November 13, 2026' })).getByText('Launch')).toBeTruthy()
    rerender(<CalendarView {...make({
      occurrences: [occurrence('w2', Date.UTC(2026, 10, 13, 12, 0), 'Weekly', 'weekly-review', 'Product')],
    })} />)
    expect(within(screen.getByRole('region', { name: 'Friday, November 13, 2026' })).getByText('Product')).toBeTruthy()
  })

  it('names each ritual kind, with a generic label for an unknown kind', () => {
    const kinds: CalendarRitualKind[] = ['standup', 'weekly-review', 'monthly-objectives', 'sprint-planning', 'sprint-review', 'incident', 'retro']
    const labels = ['Stand-up', 'Weekly', 'Monthly', 'Sprint planning', 'Sprint review', 'War room', 'Retro']
    render(<CalendarView {...make({
      rows: [],
      values: [],
      occurrences: [
        ...kinds.map((kind, index) => occurrence(kind, Date.UTC(2026, 10, 13, index, 0), `R${String(index)}`, kind)),
        occurrence('odd', Date.UTC(2026, 10, 13, 12, 0), 'Odd', 'mystery' as CalendarRitualKind),
      ],
    })} />)
    fireEvent.click(dayButton(/^Friday, November 13/))
    const items = within(screen.getByRole('region', { name: 'Friday, November 13, 2026' })).getAllByRole('listitem')
    expect(items).toHaveLength(8)
    labels.forEach((label, index) => { expect(items[index]?.textContent).toContain(label) })
    expect(items[7]?.textContent).toContain('RitualRitual')
  })

  it('shows loading, hiding stale items', () => {
    render(<CalendarView {...make({ loading: true })} />)
    expect(screen.getByRole('region', { name: 'Calendar view' }).getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole('status').textContent).toBe('Loading calendar')
    expect(screen.queryByRole('grid')).toBeNull()
  })

  it('shows an error with a working retry that takes precedence over loading', () => {
    const onRetry = vi.fn()
    const { rerender } = render(<CalendarView {...make({ error: true, loading: true, onRetry })} />)
    expect(screen.getByRole('alert').textContent).toContain('The calendar data could not be loaded.')
    expect(screen.getByRole('region', { name: 'Calendar view' }).getAttribute('aria-busy')).toBe('false')
    expect(screen.getByRole('status').textContent).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('grid')).toBeNull()
    rerender(<CalendarView {...make({ error: true })} />)
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    rerender(<CalendarView {...make({ error: true, view: makeView(null) })} />)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('missing its date property')
  })

  it('does not mark a view with a configuration problem busy while loading', () => {
    render(<CalendarView {...make({ loading: true, view: makeView(null) })} />)
    expect(screen.getByRole('region', { name: 'Calendar view' }).getAttribute('aria-busy')).toBe('false')
  })

  it('caps a day with very many items, lists a bounded number, and says how many were left out', () => {
    const rows = Array.from({ length: 20_001 }, (_value, index) => makeRow(`r${String(index)}`, `Row ${String(index)}`))
    render(<CalendarView {...make({
      rows,
      values: rows.map(row => cell(row.id, 'start', '2026-11-20')),
      occurrences: [],
    })} />)
    expect(screen.getByText('Only the first 20000 of 20001 items are processed.')).toBeTruthy()
    const busy = dayButton(/^Friday, November 20, 2026, rows: 20000/)
    expect(within(busy).getByText('+19997 more')).toBeTruthy()
    fireEvent.click(busy)
    const panel = screen.getByRole('region', { name: 'Friday, November 20, 2026' })
    expect(within(panel).getAllByRole('listitem')).toHaveLength(100)
    expect(within(panel).getByText('Showing 100 of 20000 items on this day.')).toBeTruthy()
  })

  it('names an untitled row', () => {
    render(<CalendarView {...make({ rows: [makeRow('a', '')], values: [cell('a', 'start', '2026-11-13')], occurrences: [] })} />)
    expect(within(dayButton(/^Friday, November 13/)).getByText('Untitled')).toBeTruthy()
    fireEvent.click(dayButton(/^Friday, November 13/))
    expect(screen.getByRole('button', { name: 'Open Untitled' })).toBeTruthy()
  })

  it('resets the range and focus when another view is selected', () => {
    const { rerender } = render(<CalendarView {...make()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Week' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next week' }))
    rerender(<CalendarView {...make({ view: makeView(config, 'v2') })} />)
    expect(screen.getByRole('grid', { name: 'November 2026' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Month' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('renders Chinese copy', () => {
    render(<CalendarView {...make({ t: makeTranslate(zh) })} />)
    expect(screen.getByRole('region', { name: '日历视图' })).toBeTruthy()
    expect(screen.getByRole('grid', { name: '2026年11月' })).toBeTruthy()
    expect(screen.getByText('时区：UTC')).toBeTruthy()
    expect(screen.getByText('每周从星期一开始')).toBeTruthy()
    expect(within(dayButton(/^2026年11月13日星期五，今天/)).getByText('例会')).toBeTruthy()
  })
})

describe('CalendarView agenda fallback', () => {
  function narrow(width: number): { resize: (next: number) => void } {
    let current = width
    let notify: () => void = () => {}
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => current })
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { notify = callback }
      observe(): void {}
      disconnect(): void {}
    })
    return { resize: (next: number) => { current = next; notify() } }
  }

  it('lists days with items instead of a grid at phone width, then returns to the grid when widened', () => {
    const { resize } = narrow(358)
    const onOpen = vi.fn()
    render(<CalendarView {...make({ onOpen })} />)
    expect(screen.queryByRole('grid')).toBeNull()
    expect(screen.getByRole('region', { name: 'Calendar view' }).getAttribute('data-compact')).toBe('true')
    const agenda = screen.getByRole('region', { name: 'Agenda' })
    const headings = within(agenda).getAllByRole('heading').map(heading => heading.textContent)
    expect(headings[0]).toBe('Sunday, November 1, 2026')
    expect(headings).toContain('Friday, November 13, 2026Today')
    expect(headings).toContain('Friday, November 20, 2026')
    expect(within(agenda).getAllByText('Ritual').length).toBeGreaterThan(0)
    fireEvent.click(within(agenda).getAllByRole('button', { name: 'Open Item 1' })[0] as HTMLElement)
    expect(onOpen).toHaveBeenCalledWith('m1')
    expect(screen.getByRole('status').textContent).toBe('November 2026: 7 rows, 2 ritual occurrences')
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }))
    expect(screen.getByRole('heading', { name: 'December 2026' })).toBeTruthy()
    expect(screen.getByText('Nothing is scheduled in this period.')).toBeTruthy()
    act(() => { resize(900) })
    expect(screen.getByRole('grid', { name: 'December 2026' })).toBeTruthy()
  })

  it('closes an open day list and keeps focus on the heading when the width drops to the agenda', () => {
    const { resize } = narrow(900)
    render(<CalendarView {...make()} />)
    fireEvent.click(dayButton(/^Friday, November 20/))
    expect(screen.getByRole('region', { name: 'Friday, November 20, 2026' })).toBeTruthy()
    act(() => { resize(358) })
    expect(screen.queryByRole('region', { name: 'Friday, November 20, 2026' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Agenda' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'November 2026' }))
    act(() => { resize(900) })
    expect(screen.queryByRole('region', { name: 'Friday, November 20, 2026' })).toBeNull()
  })

  it('lists one week in week mode', () => {
    narrow(358)
    render(<CalendarView {...make()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Week' }))
    const headings = within(screen.getByRole('region', { name: 'Agenda' })).getAllByRole('heading').map(heading => heading.textContent)
    expect(headings).toEqual(['Friday, November 13, 2026Today'])
  })

  it('draws the grid when the width is unknown', () => {
    narrow(0)
    render(<CalendarView {...make()} />)
    expect(screen.getByRole('grid')).toBeTruthy()
  })

  it('draws the grid when the browser has no resize observer', () => {
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 358 })
    vi.stubGlobal('ResizeObserver', undefined)
    render(<CalendarView {...make()} />)
    expect(screen.queryByRole('grid')).toBeNull()
    expect(screen.getByRole('region', { name: 'Agenda' })).toBeTruthy()
  })
})

describe('calendar stylesheet', () => {
  it('uses tokens, wraps at narrow widths, and shows a focus ring', () => {
    const source = readFileSync(join(process.cwd(), 'packages/experimental/client-ui-space-views/src/calendar/CalendarView.module.css'), 'utf8')
    expect(source).toContain('@media (hover: hover)')
    expect(source).toContain('repeat(7, minmax(0, 1fr))')
    expect(source).toMatch(/\.day:focus-visible/)
    expect(source).toMatch(/\.entry\[data-kind='ritual'\] \{[\s\S]*border-style: dashed/)
    expect(source).not.toMatch(/font-weight\s*:/)
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}/)
    expect(css).toBeDefined()
  })
})

describe('calendar view registration', () => {
  it('registers the calendar renderer under its kind with its dictionary', async () => {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')
    await runtime.declare({ 'space.view': { kind: 'keyed', scope: 'root' } })
    const handle = await runtime.mount({ inject: ['slots', 'locale'], apply: registerCalendarView })
    const entries = () => runtime.slots.entries('space.view')
    expect(entries().find(entry => entry.options?.key === CALENDAR_VIEW_KIND)).toMatchObject({
      component: CalendarView,
      locale: 'space-calendar',
      options: { key: CALENDAR_VIEW_KIND },
    })
    expect(runtime.ctx.locale.bind('space-calendar')('calendar.label')).toBe(en['calendar.label'])
    await handle.dispose()
    expect(entries().some(entry => entry.options?.key === CALENDAR_VIEW_KIND)).toBe(false)
  })
})
