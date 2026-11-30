// @vitest-environment jsdom
/** Planner page: day and week grids, drag onto an hour, capacity lanes, and failures. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { formatAmount } from '../src/home/format.ts'
import { en, zh } from '../src/planner/locales.ts'
import { formatDayTitle, formatWeekday, formatWeekTitle } from '../src/planner/model.ts'
import { Planner } from '../src/planner/Planner.tsx'
import type { PlannerPort } from '../src/planner/port.ts'
import { slotRange, startOfDay, type WeekStart } from '../src/planner/schedule.ts'
import { PlannerBlockId, type PlannerBlock, type PlannerLane, type PlannerTask, type PlannerView } from '../src/planner/types.ts'

const NOW = new Date(2026, 10, 12, 15, 0, 0)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

function view(patch: Partial<PlannerView> = {}): PlannerView {
  return { generatedAt: NOW.getTime(), tasks: [], dueTasks: [], milestones: [], lanes: [], propertiesConfigured: true, ...patch }
}

function task(patch: Partial<PlannerTask> = {}): PlannerTask {
  return { id: 'task-1', title: 'Write the note', startText: null, endText: null, ...patch }
}

function lane(patch: Partial<PlannerLane> = {}): PlannerLane {
  return { id: 'res-1', name: 'Analyst', role: 'Data analyst', openThreads: 1, budget: { spentUsd: 2 }, ...patch }
}

function port(patch: Partial<PlannerPort> = {}) {
  return {
    getView: vi.fn<PlannerPort['getView']>(patch.getView ?? (() => Promise.resolve(ok(view({ tasks: [task()] }))))),
    place: vi.fn<PlannerPort['place']>(patch.place ?? (() => Promise.resolve(ok({ pageId: 'task-1', start: '', end: '' })))),
  }
}

async function open(scripted = port(), locale: typeof en | typeof zh = en) {
  const rendered = render(<Planner port={scripted} t={makeTranslate(locale)} />)
  await screen.findByRole('heading', { level: 1 })
  return rendered
}

function transfer(id = '') {
  const stored = new Map<string, string>()
  if (id !== '') stored.set('text/plain', id)
  return {
    setData(type: string, value: string) { stored.set(type, value) },
    getData(type: string) { return stored.get(type) ?? '' },
  }
}

it('keeps the page idle when member access already ended before its first load', () => {
  const scripted = port()
  const access = new AbortController()
  access.abort()
  render(<Planner port={scripted} t={makeTranslate(en)} accessSignal={access.signal} />)
  expect(scripted.getView).not.toHaveBeenCalled()
})

describe('the task tray', () => {
  it('keeps a dated task out of the unscheduled list and offers it under its due group', async () => {
    const due = new Date(2026, 10, 13, 12).toISOString()
    await open(port({
      getView: () => Promise.resolve(ok(view({
        tasks: [task({ id: 'dated', title: 'Dated work' }), task({ id: 'plain', title: 'Plain work' })],
        dueTasks: [{ id: 'dated', spaceId: 's', title: 'Dated work', status: 'queued', due }],
      }))),
    }))
    const unscheduledHeading = screen.getByRole('heading', { name: new RegExp(en['unscheduled.title']) })
    const unscheduled = unscheduledHeading.closest('section') as HTMLElement
    expect(unscheduled.textContent).toContain('Plain work')
    expect(unscheduled.textContent).not.toContain('Dated work')
    const dueSection = screen.getByRole('heading', { name: new RegExp(en['tray.dueWeek']) }).closest('section') as HTMLElement
    expect(dueSection.textContent).toContain('Dated work')
    fireEvent.click(screen.getByRole('button', { name: en['mode.day'] }))
    expect(screen.getByRole('heading', { name: new RegExp(en['tray.dueDay']) })).toBeTruthy()
    expect(screen.getByText(en['tray.dueEmpty'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['mode.month'] }))
    expect(screen.queryByText(en['tray.dueEmpty'])).toBeNull()
  })
})

describe('the grid', () => {
  it('opens on the full week with an unscheduled task, and an empty schedule', async () => {
    const scripted = port()
    await open(scripted)
    expect(scripted.getView).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(en.panel)
    expect(screen.getByText(formatWeekTitle(NOW))).toBeTruthy()
    expect(document.querySelectorAll('[data-hour="8"]')).toHaveLength(7)
    expect(screen.getByText('Write the note')).toBeTruthy()
    expect(screen.getByText(en['schedule.empty'])).toBeTruthy()
    expect(screen.getByText(en['lanes.empty'])).toBeTruthy()
    expect(screen.queryByText(en['properties.missing'])).toBeNull()
    expect(screen.getByRole('button', { name: en['mode.day'] }).getAttribute('aria-pressed')).toBe('false')
  })

  it('draws a block in its hour and the capacity lanes', async () => {
    const day = startOfDay(NOW)
    const slot = slotRange(day, 9)
    const placed = task({
      start: Date.parse(slot.start), end: Date.parse(slot.end), startText: slot.start, endText: slot.end,
    })
    await open(port({
      getView: () => Promise.resolve(ok(view({
        tasks: [placed],
        propertiesConfigured: false,
        lanes: [
          lane({ budget: { limitUsd: 10, spentUsd: 12 }, concurrencyLimit: 2, openThreads: 2 }),
          lane({ id: 'under', name: 'Under', budget: { limitUsd: 10, spentUsd: 2 }, concurrencyLimit: 2, openThreads: 1 }),
          lane({ id: 'tokens', name: 'Tokens', budget: { limitTokens: 5000, spentUsd: 0 }, openThreads: 0 }),
          lane({ id: 'open', name: 'Open', budget: { spentUsd: 1 } }),
        ],
      }))),
    }))
    expect(screen.queryByText(en['schedule.empty'])).toBeNull()
    expect(screen.getByText(en['unscheduled.empty'])).toBeTruthy()
    expect(screen.getByText(en['properties.missing'])).toBeTruthy()
    const chip = screen.getByText('Write the note').closest('[draggable="true"]')
    expect(chip).toBeTruthy()
    fireEvent.dragStart(chip!)
    fireEvent.dragEnd(chip!)
    expect(screen.getByText('2/2')).toBeTruthy()
    expect(screen.getByText(formatAmount(5000))).toBeTruthy()
    expect(screen.getAllByText('1').length).toBeGreaterThan(0)
    expect(screen.getAllByRole('progressbar', { name: en['budget.label'] })).toHaveLength(2)
  })

  it('moves by a day or a week', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: en['mode.day'] }))
    fireEvent.click(screen.getByRole('button', { name: en['page.previous'] }))
    expect(screen.getByRole('heading', { level: 2, name: /Nov/ }).textContent).toBe(formatDayTitle(startOfDay(new Date(2026, 10, 11))))
    fireEvent.click(screen.getByRole('button', { name: en['mode.week'] }))
    expect(document.querySelector('[data-mode="week"]')).toBeTruthy()
    expect(document.querySelectorAll('[data-hour="8"]')).toHaveLength(7)
    expect(screen.getByRole('heading', { level: 2, name: /Nov/ }).textContent).toBe(formatWeekTitle(new Date(2026, 10, 11)))
    fireEvent.click(screen.getByRole('button', { name: en['page.next'] }))
    expect(screen.getByRole('heading', { level: 2, name: /Nov/ }).textContent).toBe(formatWeekTitle(new Date(2026, 10, 18)))
    fireEvent.click(screen.getByRole('button', { name: en['mode.day'] }))
    expect(screen.getByRole('button', { name: en['mode.day'] }).getAttribute('aria-pressed')).toBe('true')
  })

  it('starts the calendar on Sunday when requested', async () => {
    const weekStart = { getSnapshot: (): WeekStart => 'sunday', subscribe: () => () => {} }
    render(<Planner port={port()} t={makeTranslate(en)} weekStart={weekStart} />)
    await screen.findByRole('heading', { name: en.panel })
    const range = screen.getByRole('group', { name: en['schedule.grid'] })
    const hours = () => [...range.querySelectorAll('[data-hour="8"]')].map(slot => slot.getAttribute('aria-label'))
    expect(hours()[0]).toBe(formatWeekday(new Date(2026, 10, 8)) + ' 08:00')
    expect(hours()).toHaveLength(7)
  })

  it('uses the Chinese labels', async () => {
    await open(port(), zh)
    expect(screen.getByRole('heading', { name: new RegExp(zh['unscheduled.title']) })).toBeTruthy()
    expect(screen.getByRole('button', { name: zh['mode.week'] })).toBeTruthy()
  })
})

it('opens a workspace task draft from the header and permits retry after failure', async () => {
  const newTask = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  render(<Planner port={port()} t={makeTranslate(en)} newTask={newTask} />)
  const button = await screen.findByRole('button', { name: en['page.new'] })
  fireEvent.click(button)
  expect((await screen.findByRole('alert')).textContent).toBe(en['error.create'])
  fireEvent.click(button)
  await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
  expect(newTask).toHaveBeenCalledTimes(2)
})

it('preserves a block duration when moving it and resumes from the new start after resize', async () => {
  const start = new Date(2026, 10, 12, 10, 30)
  const end = new Date(2026, 10, 12, 11, 15)
  const initial = task({ start: start.getTime(), end: end.getTime(), startText: start.toISOString(), endText: end.toISOString() })
  const scripted = port({
    getView: () => Promise.resolve(ok(view({ tasks: [initial] }))),
  })
  await open(scripted)
  const button = screen.getByRole('button', { name: en['place.move'].replace('{title}', initial.title) })
  fireEvent.keyDown(button, { key: 'ArrowDown' })
  expect(scripted.place.mock.calls[0]?.[0]).toMatchObject({
    start: new Date(2026, 10, 12, 10, 45).toISOString(), end: new Date(2026, 10, 12, 11, 30).toISOString(),
  })
  await waitFor(() => { expect(scripted.getView).toHaveBeenCalledTimes(2) })
  fireEvent.keyDown(button, { key: 'ArrowDown', shiftKey: true })
  expect(scripted.place.mock.calls[1]?.[0]).toMatchObject({
    start: start.toISOString(), end: new Date(2026, 10, 12, 11, 30).toISOString(),
  })
})

describe('drag', () => {
  it('does not place a dragged task after member access ends', async () => {
    const scripted = port()
    const access = new AbortController()
    render(<Planner port={scripted} t={makeTranslate(en)} accessSignal={access.signal} />)
    const carried = transfer('task-1')
    await screen.findByText('Write the note')
    access.abort()
    fireEvent.drop(document.querySelector('[data-hour="10"]')!, { dataTransfer: carried })
    expect(scripted.place).not.toHaveBeenCalled()
  })

  it('writes the hour it is dropped on and reloads', async () => {
    const day = startOfDay(NOW)
    const next = slotRange(day, 10)
    let calls = 0
    const scripted = port({
      getView: () => {
        calls += 1
        return Promise.resolve(ok(view({
          tasks: [calls === 1 ? task() : task({
            start: Date.parse(next.start),
            end: Date.parse(next.end),
            startText: next.start,
            endText: next.end,
          })],
        })))
      },
    })
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['mode.day'] }))
    const row = screen.getByText('Write the note')
    fireEvent.dragStart(row)
    expect(fireEvent.dragOver(document.querySelector('[data-hour="10"]')!)).toBe(false)
    fireEvent.drop(document.querySelector('[data-hour="10"]')!)
    await waitFor(() => { expect(scripted.place).toHaveBeenCalledTimes(1) })
    expect(scripted.place.mock.calls[0]?.[0]).toMatchObject({ pageId: 'task-1', start: next.start, end: next.end, expectedStart: null, expectedEnd: null })
    await waitFor(() => { expect(scripted.getView).toHaveBeenCalledTimes(2) })
    expect(screen.getByText('Write the note').closest('[draggable]')?.parentElement?.getAttribute('aria-label')).toBeTruthy()
  })

  it('shows the Space message and ignores a drop that is not a task', async () => {
    const scripted = port({
      place: () => Promise.resolve({ ok: false, error: new RemoteError('planner/place-failed', 'property is not a date', { message: 'property is not a date' }) }),
    })
    await open(scripted)
    const carried = transfer('missing')
    fireEvent.drop(document.querySelector('[data-hour="14"]')!, { dataTransfer: carried })
    expect(scripted.place).not.toHaveBeenCalled()
    const row = screen.getByText('Write the note')
    const data = transfer()
    fireEvent.dragStart(row, { dataTransfer: data })
    fireEvent.dragEnd(row)
    fireEvent.drop(document.querySelector('[data-hour="14"]')!)
    expect(scripted.place).not.toHaveBeenCalled()
    fireEvent.dragStart(row, { dataTransfer: data })
    fireEvent.drop(document.querySelector('[data-hour="14"]')!, { dataTransfer: data })
    expect((await screen.findByRole('alert')).textContent).toBe('property is not a date')
  })

  it('keeps the column when a place is refused or rejected, and ignores a second drop', async () => {
    const pending = Promise.withResolvers<RemoteResult<{ pageId: string; start: string; end: string }>>()
    const scripted = port({ place: () => pending.promise })
    await open(scripted)
    const row = screen.getByText('Write the note')
    fireEvent.dragStart(row)
    fireEvent.drop(document.querySelector('[data-hour="13"]')!)
    fireEvent.dragStart(row)
    expect(fireEvent.dragOver(document.querySelector('[data-hour="15"]')!)).toBe(true)
    fireEvent.drop(document.querySelector('[data-hour="15"]')!)
    expect(scripted.place).toHaveBeenCalledTimes(1)
    pending.resolve({ ok: false, error: new RemoteError('planner/not-stored', 'wait', { previewId: 'preview-1' }) })
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.confirm'])
    expect(screen.getByText('Write the note')).toBeTruthy()
  })

  it('reports a rejected place and an invalid request', async () => {
    const rejected = port({ place: () => Promise.reject(new Error('down')) })
    await open(rejected)
    fireEvent.dragStart(screen.getByText('Write the note'))
    fireEvent.drop(document.querySelector('[data-hour="16"]')!)
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.interrupted'])
    cleanup()
    const invalid = port({
      place: () => Promise.resolve({ ok: false, error: new RemoteError('planner/invalid-request', 'no', { reason: 'order' }) }),
    })
    await open(invalid)
    fireEvent.dragStart(screen.getByText('Write the note'))
    fireEvent.drop(document.querySelector('[data-hour="16"]')!)
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.invalid'])
  })

  it('ignores a place that finishes after the page unmounts', async () => {
    const pending = Promise.withResolvers<RemoteResult<{ pageId: string; start: string; end: string }>>()
    const scripted = port({ place: () => pending.promise })
    const { unmount } = await open(scripted)
    fireEvent.dragStart(screen.getByText('Write the note'))
    fireEvent.drop(document.querySelector('[data-hour="8"]')!)
    unmount()
    pending.resolve(ok({ pageId: 'task-1', start: '', end: '' }))
    await pending.promise
    expect(screen.queryByRole('alert')).toBeNull()
    const failing = Promise.withResolvers<never>()
    cleanup()
    const again = port({ place: () => failing.promise })
    const second = await open(again)
    fireEvent.dragStart(screen.getByText('Write the note'))
    fireEvent.drop(document.querySelector('[data-hour="8"]')!)
    second.unmount()
    failing.reject(new Error('aborted'))
    await expect(failing.promise).rejects.toThrow('aborted')
  })
})

describe('loading', () => {
  it('asks the member to sign in and retries a failed first read', async () => {
    const scripted = port({
      getView: () => Promise.resolve({ ok: false, error: new RemoteError('planner/unauthenticated', 'sign in', { reason: 'no peer' }) }),
    })
    render(<Planner port={scripted} t={makeTranslate(en)} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.unauthenticated'])
    fireEvent.click(screen.getByRole('button', { name: en['page.retry'] }))
    await waitFor(() => { expect(scripted.getView).toHaveBeenCalledTimes(2) })
  })

  it('reports a rejected first read and keeps the column when a refresh fails', async () => {
    render(<Planner port={port({ getView: () => Promise.reject(new Error('down')) })} t={makeTranslate(en)} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    cleanup()
    let attempts = 0
    const scripted = port({
      getView: () => {
        attempts += 1
        return attempts === 1 ? Promise.resolve(ok(view({ tasks: [task()] }))) : Promise.reject(new Error('down'))
      },
    })
    await open(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['page.refresh'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    expect(screen.getByText('Write the note')).toBeTruthy()
  })

  it('cancels the previous read and ignores an answer after unmount', async () => {
    const second = Promise.withResolvers<RemoteResult<PlannerView>>()
    let attempts = 0
    const scripted = port({
      getView: () => {
        attempts += 1
        return attempts === 1 ? Promise.resolve(ok(view({ tasks: [task()] }))) : second.promise
      },
    })
    await open(scripted)
    const first = scripted.getView.mock.calls[0]?.[0] as AbortSignal
    fireEvent.click(screen.getByRole('button', { name: en['page.refresh'] }))
    await waitFor(() => { expect(scripted.getView).toHaveBeenCalledTimes(2) })
    expect(first.aborted).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en['page.refresh'] }).disabled).toBe(true)
    second.resolve(ok(view({ tasks: [task()] })))
    await waitFor(() => { expect(screen.getByRole<HTMLButtonElement>('button', { name: en['page.refresh'] }).disabled).toBe(false) })
    const pending = Promise.withResolvers<RemoteResult<PlannerView>>()
    const hanging = port({ getView: () => pending.promise })
    const { unmount } = render(<Planner port={hanging} t={makeTranslate(en)} />)
    unmount()
    pending.resolve(ok(view()))
    await pending.promise
    const rejected = Promise.withResolvers<never>()
    const { unmount: unmountRejected } = render(<Planner port={port({ getView: () => rejected.promise })} t={makeTranslate(en)} />)
    unmountRejected()
    rejected.reject(new Error('aborted'))
    await expect(rejected.promise).rejects.toThrow('aborted')
  })
})

describe('column stylesheet', () => {
  const stylesheet = readFileSync(resolve(import.meta.dirname, '../src/planner/Planner.module.css'), 'utf8')

  it('uses the design grid and theme palette', () => {
    expect(stylesheet).toContain('grid-template-columns: minmax(0, 1fr) 300px')
    expect(stylesheet).toContain('grid-template-columns: 56px repeat(var(--days), minmax(55px, 1fr))')
    expect(stylesheet).toContain('--hour: 48px')
    expect(stylesheet).toContain('var(--dsw-bg-surface)')
    expect(stylesheet).not.toMatch(/--dsw-shadow-menu/)
  })
})

describe('keyboard placement', () => {
  const move = () => screen.getByRole('button', { name: en['place.move'].replace('{title}', 'Write the note') })

  it('places a task with the keyboard, then clears the selection', async () => {
    const day = startOfDay(NOW)
    const next = slotRange(day, 10)
    const scripted = port()
    await open(scripted)
    expect(move().getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('button', { name: /^Place Write the note at/ })).toBeNull()
    fireEvent.click(move())
    expect(move().getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('status').textContent).toContain('Write the note')
    const focusedSlot = document.activeElement
    expect(focusedSlot?.getAttribute('aria-label')).toMatch(/^Place Write the note at/)
    fireEvent.keyDown(focusedSlot!, { key: 'Escape' })
    expect(document.activeElement).toBe(move())
    expect(screen.queryByRole('button', { name: /^Place Write the note at/ })).toBeNull()
    fireEvent.click(move())
    fireEvent.click(screen.getByRole('button', { name: en['mode.day'] }))
    fireEvent.click(screen.getByRole('checkbox', { name: en['mode.fullDay'] }))
    const slots = screen.getAllByRole('button', { name: /^Place Write the note at/ })
    expect(slots).toHaveLength(24)
    fireEvent.click(slots[10]!)
    await waitFor(() => { expect(scripted.place).toHaveBeenCalledTimes(1) })
    expect(scripted.place.mock.calls[0]?.[0]).toMatchObject({ pageId: 'task-1', start: next.start, end: next.end })
    await waitFor(() => { expect(screen.queryByRole('status')).toBeNull() })
  })

  it('returns focus to the moved task after a placement, and after a refused one', async () => {
    const scripted = port()
    await open(scripted)
    fireEvent.click(move())
    fireEvent.click(screen.getAllByRole('button', { name: /^Place Write the note at/ })[10]!)
    await waitFor(() => { expect(scripted.getView).toHaveBeenCalledTimes(2) })
    await waitFor(() => { expect(document.activeElement).toBe(move()) })
    const refused = port({ place: () => Promise.resolve({ ok: false, error: new RemoteError('planner/invalid-request', 'no', { reason: 'order' }) }) })
    cleanup()
    await open(refused)
    fireEvent.click(move())
    fireEvent.click(screen.getAllByRole('button', { name: /^Place Write the note at/ })[3]!)
    await waitFor(() => { expect(document.activeElement).toBe(move()) })
  })

  it('toggles the selection off and cancels it with Escape', async () => {
    await open()
    fireEvent.click(move())
    fireEvent.click(move())
    expect(move().getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(move())
    fireEvent.keyDown(screen.getByRole('article'), { key: 'a' })
    expect(move().getAttribute('aria-pressed')).toBe('true')
    fireEvent.keyDown(screen.getByRole('article'), { key: 'Escape' })
    expect(move().getAttribute('aria-pressed')).toBe('false')
    fireEvent.keyDown(screen.getByRole('article'), { key: 'Escape' })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('can select a scheduled chip and offers slots in every week column', async () => {
    const day = startOfDay(NOW)
    const at = slotRange(day, 9)
    await open(port({
      getView: () => Promise.resolve(ok(view({
        tasks: [task({ start: Date.parse(at.start), end: Date.parse(at.end), startText: at.start, endText: at.end })],
      }))),
    }))
    fireEvent.click(move())
    expect(move().getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: en['mode.week'] }))
    expect(screen.getAllByRole('button', { name: /^Place Write the note at/ })).toHaveLength(14 * 7)
  })

  it('uses the Chinese labels and styles focus', async () => {
    await open(port(), zh)
    fireEvent.click(screen.getByRole('button', { name: zh['place.move'].replace('{title}', 'Write the note') }))
    expect(screen.getByRole('status').textContent).toContain('Write the note')
    const sheet = readFileSync(resolve(import.meta.dirname, '../src/planner/Planner.module.css'), 'utf8')
    expect(sheet).toMatch(/:focus-visible[^{]*\{[^}]*outline: 2px solid/)
  })
})

it('moves a proposal past its conflict and allows removing the accepted block from the keyboard', async () => {
  const day = startOfDay(NOW)
  const first = slotRange(day, 9)
  const second = slotRange(day, 10)
  const collision: PlannerBlock = { id: PlannerBlockId('overlap'), title: 'Morning review', kind: 'event', revision: 1, ...first }
  const proposal: PlannerBlock = { id: PlannerBlockId('proposed'), title: 'Prepare briefing', kind: 'proposal', revision: 1, ...first }
  let blocks = [collision, proposal]
  const updateBlock: NonNullable<PlannerPort['updateBlock']> = async (patch) => {
    const block: PlannerBlock = { ...proposal, ...patch }
    blocks = [collision, block]
    return ok(block)
  }
  const remove = vi.fn<NonNullable<PlannerPort['deleteBlock']>>(async ({ id }) => {
    blocks = blocks.filter(block => block.id !== id)
    return ok({ id })
  })
  const scripted = { ...port(), listBlocks: async () => ok(blocks), updateBlock: vi.fn(updateBlock), deleteBlock: remove }
  await open(scripted)
  fireEvent.click(screen.getByRole('button', { name: en['block.accept'] }))
  expect(screen.getByRole('dialog', { name: en['block.conflict'] })).toBeTruthy()
  expect(scripted.updateBlock).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: en['block.nextFree'] }))
  await waitFor(() => { expect(scripted.updateBlock).toHaveBeenCalledWith({ id: proposal.id, expectedRevision: 1, kind: 'focus', ...second }, expect.any(AbortSignal)) })
  const block = await screen.findByRole('button', { name: en['place.move'].replace('{title}', proposal.title) })
  fireEvent.keyDown(block, { key: 'Delete' })
  await waitFor(() => { expect(remove).toHaveBeenCalledWith({ id: proposal.id }, expect.any(AbortSignal)) })
  await waitFor(() => { expect(screen.queryByRole('button', { name: en['place.move'].replace('{title}', proposal.title) })).toBeNull() })
})
