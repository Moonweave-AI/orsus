// @vitest-environment jsdom
/** Planner page: day and week grids, drag onto an hour, capacity lanes, and failures. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { formatAmount } from '../src/home/model.ts'
import { en, zh } from '../src/planner/locales.ts'
import { formatDayTitle, formatWeekTitle } from '../src/planner/model.ts'
import { Planner } from '../src/planner/Planner.tsx'
import { PlannerIcon } from '../src/planner/PlannerIcon.tsx'
import type { PlannerPort } from '../src/planner/port.ts'
import { slotRange, startOfDay } from '../src/planner/schedule.ts'
import type { PlannerLane, PlannerTask, PlannerView } from '../src/planner/types.ts'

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
  return { generatedAt: NOW.getTime(), tasks: [], lanes: [], propertiesConfigured: true, ...patch }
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

describe('the grid', () => {
  it('shows the day, an unscheduled task, and an empty schedule', async () => {
    const scripted = port()
    await open(scripted)
    expect(scripted.getView).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(formatDayTitle(startOfDay(NOW)))
    expect(screen.getByText('Write the note')).toBeTruthy()
    expect(screen.getByText(en['schedule.empty'])).toBeTruthy()
    expect(screen.getByText(en['lanes.empty'])).toBeTruthy()
    expect(screen.queryByText(en['properties.missing'])).toBeNull()
    expect(screen.getByRole('button', { name: en['mode.day'] }).getAttribute('aria-pressed')).toBe('true')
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
    const hour = document.querySelector('[data-hour="9"]')
    expect(hour?.textContent).toContain('Write the note')
    const chip = hour?.querySelector('[draggable="true"]')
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
    fireEvent.click(screen.getByRole('button', { name: en['page.previous'] }))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(formatDayTitle(startOfDay(new Date(2026, 10, 11))))
    fireEvent.click(screen.getByRole('button', { name: en['mode.week'] }))
    expect(document.querySelector('[data-mode="week"]')).toBeTruthy()
    expect(document.querySelectorAll('[data-hour="0"]')).toHaveLength(7)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(formatWeekTitle(new Date(2026, 10, 11)))
    fireEvent.click(screen.getByRole('button', { name: en['page.next'] }))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(formatWeekTitle(new Date(2026, 10, 18)))
    fireEvent.click(screen.getByRole('button', { name: en['mode.day'] }))
    expect(screen.getByRole('button', { name: en['mode.day'] }).getAttribute('aria-pressed')).toBe('true')
  })

  it('uses the Chinese labels', async () => {
    await open(port(), zh)
    expect(screen.getByRole('heading', { name: zh['unscheduled.title'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: zh['mode.week'] })).toBeTruthy()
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
    const row = screen.getByText('Write the note')
    fireEvent.dragStart(row)
    expect(fireEvent.dragOver(document.querySelector('[data-hour="10"]')!)).toBe(false)
    fireEvent.drop(document.querySelector('[data-hour="10"]')!)
    await waitFor(() => { expect(scripted.place).toHaveBeenCalledTimes(1) })
    expect(scripted.place.mock.calls[0]?.[0]).toMatchObject({ pageId: 'task-1', start: next.start, end: next.end, expectedStart: null, expectedEnd: null })
    await waitFor(() => { expect(scripted.getView).toHaveBeenCalledTimes(2) })
    expect(document.querySelector('[data-hour="10"]')?.textContent).toContain('Write the note')
  })

  it('shows the Space message and ignores a drop that is not a task', async () => {
    const scripted = port({
      place: () => Promise.resolve({ ok: false, error: new RemoteError('planner/place-failed', 'property is not a date', { message: 'property is not a date' }) }),
    })
    await open(scripted)
    const carried = transfer('missing')
    fireEvent.drop(document.querySelector('[data-hour="4"]')!, { dataTransfer: carried })
    expect(scripted.place).not.toHaveBeenCalled()
    const row = screen.getByText('Write the note')
    const data = transfer()
    fireEvent.dragStart(row, { dataTransfer: data })
    fireEvent.dragEnd(row)
    fireEvent.drop(document.querySelector('[data-hour="4"]')!)
    expect(scripted.place).not.toHaveBeenCalled()
    fireEvent.dragStart(row, { dataTransfer: data })
    fireEvent.drop(document.querySelector('[data-hour="4"]')!, { dataTransfer: data })
    expect((await screen.findByRole('alert')).textContent).toBe('property is not a date')
  })

  it('keeps the column when a place is refused or rejected, and ignores a second drop', async () => {
    const pending = Promise.withResolvers<RemoteResult<{ pageId: string; start: string; end: string }>>()
    const scripted = port({ place: () => pending.promise })
    await open(scripted)
    const row = screen.getByText('Write the note')
    fireEvent.dragStart(row)
    fireEvent.drop(document.querySelector('[data-hour="3"]')!)
    fireEvent.dragStart(row)
    expect(fireEvent.dragOver(document.querySelector('[data-hour="5"]')!)).toBe(true)
    fireEvent.drop(document.querySelector('[data-hour="5"]')!)
    expect(scripted.place).toHaveBeenCalledTimes(1)
    pending.resolve({ ok: false, error: new RemoteError('planner/not-stored', 'wait', { previewId: 'preview-1' }) })
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.confirm'])
    expect(screen.getByText('Write the note')).toBeTruthy()
  })

  it('reports a rejected place and an invalid request', async () => {
    const rejected = port({ place: () => Promise.reject(new Error('down')) })
    await open(rejected)
    fireEvent.dragStart(screen.getByText('Write the note'))
    fireEvent.drop(document.querySelector('[data-hour="6"]')!)
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    cleanup()
    const invalid = port({
      place: () => Promise.resolve({ ok: false, error: new RemoteError('planner/invalid-request', 'no', { reason: 'order' }) }),
    })
    await open(invalid)
    fireEvent.dragStart(screen.getByText('Write the note'))
    fireEvent.drop(document.querySelector('[data-hour="6"]')!)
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
    expect((screen.getByRole('button', { name: en['page.refresh'] }) as HTMLButtonElement).disabled).toBe(true)
    second.resolve(ok(view({ tasks: [task()] })))
    await waitFor(() => { expect((screen.getByRole('button', { name: en['page.refresh'] }) as HTMLButtonElement).disabled).toBe(false) })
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

  it('stays inside the column, uses tokens, and keeps the type weight at 500 or below', () => {
    expect(stylesheet).toContain('width: min(720px, 100%)')
    expect(stylesheet).toContain('overflow-x: auto')
    expect(stylesheet).toContain('width: max-content')
    expect(stylesheet).toContain('border: 0')
    expect(stylesheet).not.toMatch(/font-weight:\s*(?:[6-9]00|[1-9]\d{3})/)
    expect(stylesheet).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/)
    expect(stylesheet).toContain('var(--dsw-specific-bubble)')
    expect(stylesheet).toContain('padding-top: calc(28px + var(--dsh-frame-top-clearance, 0px))')
  })

  it('draws the sidebar glyph at the size the sidebar asks for', () => {
    const { container } = render(<PlannerIcon size={16} />)
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('16')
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
    expect(screen.getAllByRole('button', { name: /^Place Write the note at/ })).toHaveLength(24 * 7)
  })

  it('uses the Chinese labels and styles focus', async () => {
    await open(port(), zh)
    fireEvent.click(screen.getByRole('button', { name: zh['place.move'].replace('{title}', 'Write the note') }))
    expect(screen.getByRole('status').textContent).toContain('Write the note')
    const sheet = readFileSync(resolve(import.meta.dirname, '../src/planner/Planner.module.css'), 'utf8')
    expect(sheet).toMatch(/:focus-visible[^{]*\{[^}]*outline: 2px solid/)
  })
})
