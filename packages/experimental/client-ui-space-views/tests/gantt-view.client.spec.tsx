// @vitest-environment jsdom
/** Gantt renderer: bars, critical path, today, drag warnings, windowing, and slot registration. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { SpaceViewOwnerProps, SpaceViewRow } from '@moonweaveai/orsus-client-ui-space/client'
import { registerViews as applyHost } from '../src/client/views.ts'
import { GanttView, type GanttViewProps } from '../src/gantt/GanttView.tsx'
import { en, zh } from '../src/gantt/locales.ts'
import { GANTT_VIEW_KIND } from '../src/gantt/mount.ts'
import { parseDay, type GanttCellSaver } from '../src/gantt/model.ts'
import css from '../src/gantt/GanttView.module.css'

const runtimes: SlotTestRuntime[] = []
const captureDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'setPointerCapture')

afterEach(async () => {
  cleanup()
  if (captureDescriptor !== undefined) Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', captureDescriptor)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

type View = SpaceViewOwnerProps['view']

function makeView(config: View['config']): View {
  return {
    id: 'v1', spaceId: 's', databasePageId: 'db', name: 'Plan', kind: 'gantt', config,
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

const properties: SpaceViewOwnerProps['properties'] = [
  { id: 'start', name: 'Start', type: 'date' },
  { id: 'due', name: 'Due', type: 'date' },
  { id: 'deps', name: 'Deps', type: 'relation' },
]

const today = parseDay('2026-11-10') ?? 0

function cell(pageId: string, propertyId: string, text: string, id: string): SpaceViewOwnerProps['values'][number] {
  return { id, pageId, propertyId, text }
}

function make(patch: Partial<GanttViewProps> = {}): GanttViewProps {
  return {
    view: makeView({ start: 'start', due: 'due', dependencies: 'deps' }),
    properties,
    rows: [
      makeRow('a', 'Alpha'),
      makeRow('b', 'Beta'),
      makeRow('c', 'Closer'),
      makeRow('e', 'Echo'),
      makeRow('f', 'Foxtrot'),
      makeRow('d', ''),
    ],
    values: [
      cell('a', 'start', '2026-11-01', '1'), cell('a', 'due', '2026-11-05', '2'), cell('a', 'deps', 'b', '3'),
      cell('b', 'start', '2026-11-01', '4'), cell('b', 'due', '2026-11-02', '5'),
      cell('c', 'start', '2026-11-06', '6'), cell('c', 'due', '2026-11-06', '7'), cell('c', 'deps', 'a', '8'),
      cell('e', 'start', '2026-11-01', '9'), cell('e', 'due', '2026-11-01', '10'),
      cell('f', 'start', '2026-11-02', '11'), cell('f', 'due', '2026-11-02', '12'), cell('f', 'deps', 'e', '13'),
    ] as SpaceViewOwnerProps['values'],
    onOpen: () => {},
    today,
    t: makeTranslate(en),
    ...patch,
  }
}

function bar(name: string): HTMLElement {
  return screen.getByRole('button', { name })
}

describe('GanttView', () => {
  it('draws dated bars, the critical path, today, and a dependency curve', () => {
    const onOpen = vi.fn()
    render(<GanttView {...make({ onOpen })} />)
    expect(screen.getByRole('region', { name: 'Gantt view' })).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('6 records')
    expect(screen.getByText('Critical path')).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Today' })).toBeTruthy()
    expect(screen.getByText('No dates')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Untitled' })).toBeTruthy()
    expect(bar('Alpha')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Alpha, 2026-11-01 to 2026-11-05/ }).getAttribute('data-critical')).toBe('true')
    expect(screen.getByRole('button', { name: /Echo, 2026-11-01 to 2026-11-01/ }).getAttribute('data-critical')).toBe('false')
    const link = document.querySelector('path[data-from="a"][data-to="c"]')
    expect(link?.getAttribute('data-critical')).toBe('true')
    const quiet = document.querySelector('path[data-from="e"][data-to="f"]')
    expect(quiet?.getAttribute('data-critical')).toBe('false')
    fireEvent.focus(bar('Alpha'))
    expect(link?.getAttribute('data-active')).toBe('true')
    expect(quiet?.getAttribute('data-dim')).toBe('true')
    fireEvent.blur(bar('Alpha'))
    expect(link?.getAttribute('data-active')).toBeNull()
    expect(quiet?.getAttribute('data-dim')).toBeNull()
    fireEvent.click(bar('Alpha'))
    expect(onOpen).toHaveBeenCalledWith('a')
  })

  it('explains a missing configuration, a missing date property, a missing dependency, and a cycle', () => {
    const { rerender } = render(<GanttView {...make({ view: makeView(null), rows: [], values: [] })} />)
    expect(screen.getByRole('status').textContent).toBe('This Gantt view is missing its start, due, or dependency configuration.')
    expect(screen.queryByRole('grid')).toBeNull()
    expect(screen.getByRole('button', { name: 'Zoom in' }).hasAttribute('disabled')).toBe(true)
    rerender(<GanttView {...make({ view: makeView({ start: 'start', due: '', dependencies: 'project-graph' }) })} />)
    expect(screen.getByRole('status').textContent).toContain('missing its start')
    rerender(<GanttView {...make({ view: makeView({ start: 'gone', due: 'due', dependencies: 'project-graph' }) })} />)
    expect(screen.getByRole('status').textContent).toBe('The start or due date property is unavailable.')
    rerender(<GanttView {...make({ view: makeView({ start: 'start', due: 'due', dependencies: 'gone' }) })} />)
    expect(screen.getByText('The dependency property is unavailable.')).toBeTruthy()
    rerender(<GanttView {...make({
      view: makeView({ start: 'start', due: 'due', dependencies: 'project-graph' }),
      rows: [makeRow('a', 'Alpha'), makeRow('b', 'Beta')],
      blockedBy: [{ pageId: 'a', blockerIds: ['b'] }, { pageId: 'b', blockerIds: ['a'] }],
      values: [
        cell('a', 'start', '2026-11-01', '1'), cell('a', 'due', '2026-11-02', '2'),
        cell('b', 'start', '2026-11-03', '3'), cell('b', 'due', '2026-11-04', '4'),
      ] as SpaceViewOwnerProps['values'],
    })} />)
    expect(screen.getByText('Dependencies contain a cycle. The critical path omits the cycle.')).toBeTruthy()
  })

  it('shows an empty schedule and ignores project-graph blockers when a property carries them', () => {
    render(<GanttView {...make({ rows: [], values: [], blockedBy: [{ pageId: 'a', blockerIds: ['b'] }] })} />)
    expect(screen.getByRole('heading', { name: 'No records in this view' })).toBeTruthy()
    expect(document.querySelector(`.${css.links} path`)).toBeNull()
  })

  it('zooms, jumps to today, and resets when another view is selected', () => {
    const { rerender } = render(<GanttView {...make()} />)
    const region = () => screen.getByRole('region', { name: 'Gantt view' })
    expect(region().getAttribute('data-day-width')).toBe('28')
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(region().getAttribute('data-day-width')).toBe('40')
    expect(screen.getByRole('button', { name: 'Zoom in' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    expect(region().getAttribute('data-day-width')).toBe('12')
    expect(screen.getByRole('button', { name: 'Zoom out' }).hasAttribute('disabled')).toBe(true)
    const schedule = document.querySelector(`.${css.schedule}`) as HTMLElement
    fireEvent.click(screen.getByRole('button', { name: 'Go to today' }))
    expect(schedule.scrollLeft).toBeGreaterThan(0)
    rerender(<GanttView {...make({ view: makeView({ start: 'start', due: 'due', dependencies: 'deps' }) })} />)
    expect(screen.getByRole('region', { name: 'Gantt view' }).getAttribute('data-day-width')).toBe('12')
    rerender(<GanttView {...make({ view: { ...makeView({ start: 'start', due: 'due', dependencies: 'deps' }), id: 'v2' } })} />)
    expect(screen.getByRole('region', { name: 'Gantt view' }).getAttribute('data-day-width')).toBe('28')
  })

  it('warns when a drag breaks a dependency, saves both dates, and keeps the stored dates when saving fails', async () => {
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
      configurable: true,
      writable: true,
      value(pointerId: number) { void pointerId },
    })
    const onCell = vi.fn<GanttCellSaver>(async () => true)
    const props = make({ onCell })
    const { rerender } = render(<GanttView {...props} />)
    const moved = screen.getByRole('button', { name: /Echo, 2026-11-01 to 2026-11-01/ })
    fireEvent.pointerMove(moved, { pointerId: 1, clientX: 28 })
    fireEvent.pointerUp(moved, { pointerId: 7, clientX: 56 })
    fireEvent.pointerDown(moved, { pointerId: 1, clientX: 0 })
    fireEvent.pointerMove(moved, { pointerId: 1, clientX: 10 })
    fireEvent.pointerUp(moved, { pointerId: 1, clientX: 10 })
    expect(onCell).not.toHaveBeenCalled()
    fireEvent.pointerDown(moved, { pointerId: 1, clientX: 0 })
    fireEvent.pointerMove(moved, { pointerId: 1, clientX: 28 })
    expect(screen.getByRole('button', { name: /Echo, 2026-11-02 to 2026-11-02/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Foxtrot, 2026-11-02 to 2026-11-02/ })).toBeTruthy()
    fireEvent.pointerUp(moved, { pointerId: 1, clientX: 28 })
    await waitFor(() => { expect(onCell).toHaveBeenCalledTimes(2) })
    expect(onCell).toHaveBeenNthCalledWith(1, 'e', 'start', '2026-11-02', '2026-11-01')
    expect(onCell).toHaveBeenNthCalledWith(2, 'e', 'due', '2026-11-02', '2026-11-01')
    expect(screen.getByRole('alert').textContent).toContain('Rescheduling conflicts with Foxtrot')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }))
    expect(screen.queryByRole('alert')).toBeNull()

    onCell.mockImplementation(async (_pageId, propertyId) => propertyId !== 'due')
    rerender(<GanttView {...props} onCell={onCell} />)
    const again = screen.getByRole('button', { name: /Echo, 2026-11-01 to 2026-11-01/ })
    fireEvent.pointerDown(again, { pointerId: 1, clientX: 0 })
    fireEvent.pointerUp(again, { pointerId: 1, clientX: 28 })
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('previous dates are kept') })
    expect(onCell).toHaveBeenCalledTimes(5)
    expect(onCell).toHaveBeenNthCalledWith(3, 'e', 'start', '2026-11-02', '2026-11-01')
    expect(onCell).toHaveBeenNthCalledWith(4, 'e', 'due', '2026-11-02', '2026-11-01')
    expect(onCell).toHaveBeenNthCalledWith(5, 'e', 'start', '2026-11-01', '2026-11-02')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }))

    onCell.mockImplementation(async (_pageId, propertyId, text) => propertyId === 'start' && text === '2026-11-02')
    rerender(<GanttView {...props} onCell={onCell} />)
    const split = screen.getByRole('button', { name: /Echo, 2026-11-01 to 2026-11-01/ })
    fireEvent.pointerDown(split, { pointerId: 1, clientX: 0 })
    fireEvent.pointerUp(split, { pointerId: 1, clientX: 28 })
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('The start date was saved. The due date was not.') })
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }))

    onCell.mockRejectedValue(new Error('no'))
    rerender(<GanttView {...props} onCell={onCell} />)
    const failing = screen.getByRole('button', { name: /Foxtrot, 2026-11-02 to 2026-11-02/ })
    fireEvent.pointerDown(failing, { pointerId: 2, clientX: 0 })
    fireEvent.pointerUp(failing, { pointerId: 2, clientX: -28 })
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('previous dates are kept') })
  })

  it('keeps a read-only warning and ignores a second drag while a save is pending', async () => {
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
      configurable: true,
      writable: true,
      value(_pointerId: number) { throw new Error('gone') },
    })
    render(<GanttView {...make()} />)
    const moved = screen.getByRole('button', { name: /Echo, 2026-11-01 to 2026-11-01/ })
    fireEvent.pointerDown(moved, { pointerId: 1, clientX: 0 })
    fireEvent.pointerUp(moved, { pointerId: 1, clientX: -28 })
    expect(screen.getByRole('alert').textContent).toContain('cannot save')
    cleanup()

    const pending: Array<(value: boolean) => void> = []
    const onCell = vi.fn<GanttCellSaver>(() => new Promise<boolean>((resolve) => { pending.push(resolve) }))
    render(<GanttView {...make({ onCell })} />)
    const alpha = screen.getByRole('button', { name: /Echo, 2026-11-01 to 2026-11-01/ })
    fireEvent.pointerDown(alpha, { pointerId: 1, clientX: 0 })
    fireEvent.pointerUp(alpha, { pointerId: 1, clientX: -28 })
    await waitFor(() => { expect(onCell).toHaveBeenCalledTimes(1) })
    fireEvent.pointerDown(alpha, { pointerId: 3, clientX: 0 })
    fireEvent.keyDown(alpha, { key: 'ArrowRight' })
    expect(onCell).toHaveBeenCalledTimes(1)
    const release = pending[0]
    if (release === undefined) throw new Error('save did not start')
    await act(async () => { release(true) })
    await waitFor(() => { expect(onCell).toHaveBeenCalledTimes(2) })
    const second = pending[1]
    if (second === undefined) throw new Error('due save did not start')
    await act(async () => { second(true) })
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
    fireEvent.keyDown(alpha, { key: 'Enter' })
    expect(onCell).toHaveBeenCalledTimes(2)
    fireEvent.keyDown(alpha, { key: 'ArrowRight' })
    fireEvent.keyDown(alpha, { key: 'ArrowLeft' })
    await waitFor(() => { expect(onCell.mock.calls.length).toBeGreaterThan(2) })
  })

  it('keeps the dragged bar in place until the save outcome resolves', async () => {
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, writable: true, value(_pointerId: number) {} })
    const pending: Array<(value: boolean) => void> = []
    const onCell = vi.fn<GanttCellSaver>(() => new Promise<boolean>((resolve) => { pending.push(resolve) }))
    render(<GanttView {...make({ onCell })} />)
    const echo = screen.getByRole('button', { name: /Echo, 2026-11-01 to 2026-11-01/ })
    fireEvent.pointerDown(echo, { pointerId: 1, clientX: 0 })
    fireEvent.pointerMove(echo, { pointerId: 1, clientX: 56 })
    fireEvent.pointerUp(echo, { pointerId: 1, clientX: 56 })
    fireEvent.lostPointerCapture(echo, { pointerId: 1 })
    await waitFor(() => { expect(onCell).toHaveBeenCalledTimes(1) })
    expect(screen.getByRole('button', { name: /Echo, 2026-11-03 to 2026-11-03/ }).closest('[role="gridcell"]')?.getAttribute('aria-busy')).toBe('true')
    await act(async () => { pending[0]?.(false) })
    await waitFor(() => { expect(screen.getByRole('button', { name: /Echo, 2026-11-01 to 2026-11-01/ })).toBeTruthy() })
    expect(screen.getByRole('alert').textContent).toContain('previous dates are kept')
  })

  it('drops an interrupted drag when the pointer is cancelled or loses capture', () => {
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, writable: true, value(_pointerId: number) {} })
    const onCell = vi.fn<GanttCellSaver>(async () => true)
    render(<GanttView {...make({ onCell })} />)
    const echo = screen.getByRole('button', { name: /Echo, 2026-11-01 to 2026-11-01/ })
    fireEvent.pointerCancel(echo, { pointerId: 1 })
    fireEvent.pointerDown(echo, { pointerId: 1, clientX: 0, pointerType: 'touch' })
    fireEvent.pointerMove(echo, { pointerId: 1, clientX: 56, pointerType: 'touch' })
    expect(screen.getByRole('button', { name: /Echo, 2026-11-03 to 2026-11-03/ })).toBeTruthy()
    fireEvent.pointerCancel(echo, { pointerId: 9 })
    expect(screen.getByRole('button', { name: /Echo, 2026-11-03 to 2026-11-03/ })).toBeTruthy()
    fireEvent.pointerCancel(echo, { pointerId: 1 })
    expect(screen.getByRole('button', { name: /Echo, 2026-11-01 to 2026-11-01/ })).toBeTruthy()
    fireEvent.pointerUp(echo, { pointerId: 1, clientX: 56 })
    fireEvent.pointerDown(echo, { pointerId: 2, clientX: 0 })
    fireEvent.pointerMove(echo, { pointerId: 2, clientX: 28 })
    fireEvent.lostPointerCapture(echo, { pointerId: 2 })
    expect(screen.getByRole('button', { name: /Echo, 2026-11-01 to 2026-11-01/ })).toBeTruthy()
    expect(onCell).not.toHaveBeenCalled()
  })

  it('scrolls and drags by touch in a 390 px wide schedule', async () => {
    Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', { configurable: true, writable: true, value(_pointerId: number) {} })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => 390)
    const onCell = vi.fn<GanttCellSaver>(async () => true)
    render(<GanttView {...make({ onCell })} />)
    const schedule = document.querySelector('[data-today]') as HTMLElement
    fireEvent.click(screen.getByRole('button', { name: 'Go to today' }))
    expect(schedule.scrollLeft).toBe(Math.max(0, 148 + (today - parseDay('2026-11-01')!) * 28 - 195))
    const echo = screen.getByRole('button', { name: /Echo, 2026-11-01 to 2026-11-01/ })
    fireEvent.pointerDown(echo, { pointerId: 4, pointerType: 'touch', clientX: 100 })
    fireEvent.pointerMove(echo, { pointerId: 4, pointerType: 'touch', clientX: 128 })
    fireEvent.pointerUp(echo, { pointerId: 4, pointerType: 'touch', clientX: 128 })
    await waitFor(() => { expect(onCell).toHaveBeenCalledTimes(2) })
    expect(onCell).toHaveBeenNthCalledWith(1, 'e', 'start', '2026-11-02', '2026-11-01')
    const source = readFileSync(join(process.cwd(), 'packages/experimental/client-ui-space-views/src/gantt/GanttView.module.css'), 'utf8')
    expect(source).toMatch(/\.bar \{[\s\S]*touch-action: none/)
  })

  it('keeps notices outside the scrolling schedule and exposes valid grid semantics', () => {
    render(<GanttView {...make()} />)
    const echo = screen.getByRole('button', { name: /Echo, 2026-11-01 to 2026-11-01/ })
    expect(echo.closest('[role="gridcell"]')?.closest('[role="row"]')?.closest('[role="grid"]')).toBeTruthy()
    expect(echo.hasAttribute('aria-disabled')).toBe(false)
    const hint = document.getElementById(echo.getAttribute('aria-describedby') ?? '')
    expect(hint?.textContent).toBe('Focus a bar and press the left or right arrow key to move it one day.')
    const grid = screen.getByRole('grid')
    expect(grid.contains(screen.getByRole('img', { name: 'Today' }))).toBe(false)
    expect(grid.querySelector('svg:not([aria-hidden])')).toBeNull()
    expect(Array.from(grid.children).every(child => child.getAttribute('role') === 'row')).toBe(true)
    fireEvent.keyDown(echo, { key: 'ArrowRight' })
    const alert = screen.getByRole('alert')
    expect(alert.closest('[data-today]')).toBeNull()
    expect(document.querySelector(`.${css.schedule}`)?.contains(alert)).toBe(false)
  })

  it('uses the local date and the Chinese dictionary', () => {
    render(<GanttView {...make({ today: undefined, t: makeTranslate(zh) })} />)
    expect(screen.getByRole('region', { name: '甘特视图' })).toBeTruthy()
    expect(screen.getByRole('img', { name: '今天' })).toBeTruthy()
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
  })

  it('keeps the schedule stylesheet inside the view', () => {
    const source = readFileSync(join(process.cwd(), 'packages/experimental/client-ui-space-views/src/gantt/GanttView.module.css'), 'utf8')
    expect(source).toContain('@media (hover: hover)')
    expect(source).toContain('overflow: hidden')
    expect(source).toContain('overflow: auto')
    expect(source).toMatch(/\.schedule \{[^}]*background: var\(--dsw-bg-canvas\)/)
    expect(source).toMatch(/\.bar \{[^}]*background: var\(--dsw-bg-raised\)/)
    // The bar outline is a text tone, which keeps 3:1 against the schedule in both themes.
    expect(source).toMatch(/\.bar \{[^}]*border: 1px solid var\(--dsw-text-3\)/)
    expect(source).not.toMatch(/\.bar \{[^}]*background: var\(--dsw-bg-canvas\)/)
    expect(source).not.toMatch(/font-weight\s*:/)
    expect(source).not.toMatch(/border:\s*0\.5px/)
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}/)
  })
})

describe('GanttView windowing', () => {
  const many = Array.from({ length: 2000 }, (_, index) => makeRow(`r${index}`, `Task ${String(index).padStart(4, '0')}`))
  const manyValues = many.flatMap((item, index) => [
    cell(item.id, 'start', '2026-11-01', `s${index}`),
    cell(item.id, 'due', '2026-11-01', `d${index}`),
  ])

  it('renders only the rows near the viewport and follows scrolling', () => {
    render(<GanttView {...make({ rows: many, values: manyValues, view: makeView({ start: 'start', due: 'due', dependencies: 'project-graph' }) })} />)
    const grid = screen.getByRole('grid')
    expect(grid.getAttribute('aria-rowcount')).toBe('2000')
    expect(grid.querySelectorAll('[role="row"]').length).toBeLessThan(40)
    expect(screen.getByRole('button', { name: /^Task 0000$/ })).toBeTruthy()
    const schedule = document.querySelector('[data-today]') as HTMLElement
    fireEvent.scroll(schedule, { target: { scrollTop: 36 + 56 * 1000 } })
    expect(screen.queryByRole('button', { name: /^Task 0000$/ })).toBeNull()
    expect(screen.getByRole('button', { name: /^Task 1000$/ })).toBeTruthy()
  })

  it('keeps a dependency curve that crosses the viewport of a 2,000-row view', () => {
    render(<GanttView {...make({
      rows: many,
      values: [...manyValues, cell('r1999', 'deps', 'r0', 'link')] as SpaceViewOwnerProps['values'],
    })} />)
    const link = () => document.querySelector('path[data-from="r0"][data-to="r1999"]')
    expect(link()).toBeTruthy()
    const schedule = document.querySelector('[data-today]') as HTMLElement
    fireEvent.scroll(schedule, { target: { scrollTop: 36 + 56 * 1000 } })
    expect(screen.queryByRole('button', { name: /^Task 0000$/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Task 1999$/ })).toBeNull()
    expect(link()).toBeTruthy()
  })

  it('measures the schedule and follows its resizes', () => {
    const observers: { callback: () => void; disconnect: ReturnType<typeof vi.fn> }[] = []
    class FakeObserver {
      readonly disconnect = vi.fn()
      constructor(readonly callback: () => void) { observers.push(this) }
      observe(): void {}
    }
    vi.stubGlobal('ResizeObserver', FakeObserver)
    let height = 200
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => height)
    const { unmount } = render(<GanttView {...make({ rows: many, values: manyValues })} />)
    const small = screen.getByRole('grid').querySelectorAll('[role="row"]').length
    height = 800
    act(() => { observers[0]?.callback() })
    expect(screen.getByRole('grid').querySelectorAll('[role="row"]').length).toBeGreaterThan(small)
    unmount()
    expect(observers[0]?.disconnect).toHaveBeenCalled()
  })

  it('renders when ResizeObserver is absent', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    render(<GanttView {...make()} />)
    expect(screen.getByRole('button', { name: 'Alpha' })).toBeTruthy()
  })
})

describe('gantt view registration', () => {
  it('registers the gantt renderer under its kind with its dictionary', async () => {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')
    await runtime.declare({ 'space.database.view': { kind: 'single', scope: 'root' } })
    const handle = await runtime.mount({ inject: ['slots', 'locale'], apply: applyHost })
    const entries = () => runtime.slots.entries('space.view')
    expect(entries().find(entry => entry.options?.key === GANTT_VIEW_KIND)).toMatchObject({
      component: GanttView,
      locale: 'space-gantt',
      options: { key: GANTT_VIEW_KIND },
    })
    expect(runtime.ctx.locale.bind('space-gantt')('gantt.label')).toBe(en['gantt.label'])
    const { t: _t, ...owner } = make()
    const slot = runtime.renderSlot('space.database.view', owner)
    expect(slot.view.getByRole('region', { name: 'Gantt view' })).toBeTruthy()
    await handle.dispose()
    expect(entries().some(entry => entry.options?.key === GANTT_VIEW_KIND)).toBe(false)
  })
})
