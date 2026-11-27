// @vitest-environment jsdom
/** Planner month view, due and milestone markers, optimistic moves, and the task and milestone side peeks. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { peekId } from '../src/client/paths.ts'
import { en } from '../src/planner/locales.ts'
import {
  firstFreeStart, formatDayTitle, formatMonthTitle, formatWeekday, milestoneKey, monthDays, shiftAnchor, statusKey, visibleRange,
} from '../src/planner/model.ts'
import { Planner, type PlannerProps } from '../src/planner/Planner.tsx'
import { PlannerMilestonePeek, PlannerTaskPeek } from '../src/planner/PlannerPeek.tsx'
import type { PlannerPort } from '../src/planner/port.ts'
import { PlannerBlockId, type PlannerBlock, type PlannerMilestone, type PlannerView } from '../src/planner/types.ts'

const NOW = new Date(2026, 10, 12, 15, 0, 0)
const local = (day: number, hour = 12, month = 10): string => new Date(2026, month, day, hour).toISOString()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const ok = <T,>(value: T): RemoteResult<T> => ({ ok: true, value })

const milestone: PlannerMilestone = {
  id: 'beta', projectId: 'launch', projectTitle: 'Launch', title: 'Beta', date: local(20), basis: 'due', total: 3, completed: 1,
  tasks: [{ id: 'page-a', title: 'Draft the notes' }],
}

function view(patch: Partial<PlannerView> = {}): PlannerView {
  return {
    generatedAt: NOW.getTime(), tasks: [{ id: 'loose', title: 'Loose end', startText: null, endText: null }],
    dueTasks: [
      { id: 'page-a', spaceId: 's', title: 'Draft the notes', status: 'queued', due: local(18) },
      { id: 'page-b', spaceId: 's', title: 'Shipped', status: 'done', due: local(18) },
    ],
    milestones: [milestone], lanes: [], propertiesConfigured: true, ...patch,
  }
}

const block: PlannerBlock = {
  id: PlannerBlockId('block-1'), title: 'Write', kind: 'task', taskId: 'page-a', start: local(18, 10), end: local(18, 11), revision: 1,
}

function port(blocks: readonly PlannerBlock[] = [block], patch: Partial<PlannerPort> = {}) {
  return {
    getView: vi.fn<PlannerPort['getView']>(() => Promise.resolve(ok(view()))),
    listBlocks: vi.fn(() => Promise.resolve(ok(blocks))),
    place: vi.fn<PlannerPort['place']>(() => Promise.resolve(ok({ pageId: 'loose', start: '', end: '' }))),
    createBlock: vi.fn(() => Promise.resolve(ok(block))),
    updateBlock: vi.fn<NonNullable<PlannerPort['updateBlock']>>(() => Promise.resolve(ok(block))),
    ...patch,
  }
}

async function openMonth(scripted: PlannerPort = port(), props: Partial<PlannerProps> = {}) {
  render(<Planner port={scripted} t={makeTranslate(en)} {...props} />)
  fireEvent.click(await screen.findByRole('button', { name: en['mode.month'] }))
}

const cell = (day: number): HTMLElement => screen.getByRole('group', { name: formatWeekday(new Date(2026, 10, day)) })
const blockPill = (): HTMLElement => screen.getByRole('button', { name: /Write$/ })

describe('calendar arithmetic', () => {
  it('covers whole weeks and steps by month from its first day', () => {
    expect(monthDays(NOW)).toHaveLength(42)
    expect(monthDays(new Date(2027, 1, 10))).toHaveLength(28)
    expect(visibleRange(NOW, 'month')).toEqual({ start: new Date(2026, 9, 26), end: new Date(2026, 11, 7) })
    expect(shiftAnchor(new Date(2027, 0, 31), 'month', 1)).toEqual(new Date(2027, 1, 1))
  })

  it('takes the first free working hour and falls back to nine', () => {
    const day = new Date(2026, 10, 18)
    const busy = (from: number, to: number) => ({
      id: 'x', title: 'x', startText: null, endText: null,
      start: new Date(2026, 10, 18, from).getTime(), end: new Date(2026, 10, 18, to).getTime(),
    })
    expect(firstFreeStart([busy(9, 11)], day, 3_600_000)).toBe(new Date(2026, 10, 18, 11).getTime())
    expect(firstFreeStart([busy(0, 23)], day, 3_600_000)).toBe(new Date(2026, 10, 18, 9).getTime())
  })

  it('names known statuses only', () => {
    expect(statusKey('running')).toBe('status.running')
    expect(statusKey('odd')).toBeUndefined()
  })
})

describe('month view', () => {
  it('shows blocks, due tasks and milestones, and pages by month', async () => {
    const openTaskPeek = vi.fn()
    const openMilestonePeek = vi.fn()
    await openMonth(port(), { openTaskPeek, openMilestonePeek })
    expect(document.getElementById('planner-range')?.textContent).toBe(formatMonthTitle(NOW))
    expect(within(cell(18)).getByRole('button', { name: /Write$/ })).toBeTruthy()
    fireEvent.click(within(cell(18)).getByRole('button', { name: en['due.open'].replace('{title}', 'Draft the notes') }))
    expect(openTaskPeek).toHaveBeenCalledWith('page-a')
    expect(within(cell(18)).getByRole('button', { name: en['due.done'].replace('{title}', 'Shipped') })).toBeTruthy()
    fireEvent.click(within(cell(20)).getByRole('button', { name: /^Milestone: Beta/ }))
    expect(openMilestonePeek).toHaveBeenCalledWith(milestoneKey(milestone))
    fireEvent.click(screen.getByRole('button', { name: en['page.next'] }))
    expect(document.getElementById('planner-range')?.textContent).toBe(formatMonthTitle(new Date(2026, 11, 1)))
  })

  it('links a full cell to the day view', async () => {
    const extra = { ...block, id: PlannerBlockId('block-2'), title: 'Review', start: local(18, 13), end: local(18, 14) }
    await openMonth(port([block, extra]))
    fireEvent.click(within(cell(18)).getByRole('button', { name: en['month.more'].replace('{count}', '1') }))
    expect(screen.getByRole('button', { name: en['mode.day'] }).getAttribute('aria-pressed')).toBe('true')
    expect(document.getElementById('planner-range')?.textContent).toBe(formatDayTitle(new Date(2026, 10, 18)))
  })

  it('adds a block at nine and edits a block with a link to its task', async () => {
    const openTaskPeek = vi.fn()
    await openMonth(port(), { openTaskPeek })
    fireEvent.click(screen.getByRole('button', { name: en['month.add'].replace('{date}', formatDayTitle(new Date(2026, 10, 19))) }))
    expect(screen.getByRole('dialog', { name: en['block.new'] })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['block.cancelAction'] }))
    fireEvent.click(blockPill())
    fireEvent.click(screen.getByRole('button', { name: en['task.open'] }))
    await waitFor(() => { expect(openTaskPeek).toHaveBeenCalledWith('page-a') })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('moves a block by arrow keys, a day sideways and a week vertically', async () => {
    const scripted = port()
    await openMonth(scripted)
    fireEvent.keyDown(screen.getAllByRole('button', { name: /Write$/ })[0]!, { key: 'ArrowDown' })
    expect(vi.mocked(scripted.updateBlock).mock.calls[0]?.[0]).toMatchObject({ start: local(25, 10), end: local(25, 11) })
    await waitFor(() => { expect(scripted.getView).toHaveBeenCalledTimes(2) })
    await waitFor(() => { expect(document.activeElement).toBe(blockPill()) })
    fireEvent.keyDown(blockPill(), { key: 'a' })
    fireEvent.keyDown(blockPill(), { key: 'ArrowLeft', altKey: true })
    expect(scripted.updateBlock).toHaveBeenCalledTimes(1)
  })

  it('keeps the time of day when a block is dropped on another day, and ignores the same day', async () => {
    const scripted = port()
    await openMonth(scripted)
    fireEvent.dragStart(blockPill())
    fireEvent.dragOver(cell(18))
    fireEvent.drop(cell(18))
    expect(scripted.updateBlock).not.toHaveBeenCalled()
    fireEvent.dragStart(blockPill())
    fireEvent.drop(cell(24))
    expect(vi.mocked(scripted.updateBlock).mock.calls[0]?.[0]).toMatchObject({ start: local(24, 10), end: local(24, 11) })
    fireEvent.drop(cell(25))
    expect(scripted.updateBlock).toHaveBeenCalledTimes(1)
  })

  it('places an unscheduled task from the keyboard into the first free hour', async () => {
    const scripted = port()
    await openMonth(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['place.move'].replace('{title}', 'Loose end') }))
    fireEvent.click(screen.getByRole('button', {
      name: en['place.here'].replace('{title}', 'Loose end').replace('{time}', formatDayTitle(new Date(2026, 10, 18))),
    }))
    expect(vi.mocked(scripted.place).mock.calls[0]?.[0]).toMatchObject({ pageId: 'loose', start: local(18, 9), end: local(18, 10) })
  })
})

describe('optimistic moves', () => {
  it('draws the block on its new day at once and moves it back when the write is refused', async () => {
    let settle: (result: RemoteResult<PlannerBlock>) => void = () => {}
    const scripted = port([block], {
      updateBlock: () => new Promise<RemoteResult<PlannerBlock>>((resolve) => { settle = resolve }),
    })
    await openMonth(scripted)
    fireEvent.keyDown(blockPill(), { key: 'ArrowRight' })
    expect(within(cell(19)).getByRole('button', { name: /Write$/ })).toBeTruthy()
    settle({ ok: false, error: new RemoteError('planner/invalid-request', 'no', { reason: 'order' }) })
    expect(await screen.findByText(en['schedule.reverted'])).toBeTruthy()
    expect(within(cell(18)).getByRole('button', { name: /Write$/ })).toBeTruthy()
  })
})

describe('day and week markers', () => {
  it('lists due tasks and milestones above the hour grid', async () => {
    const openTaskPeek = vi.fn()
    render(<Planner port={port()} t={makeTranslate(en)} openTaskPeek={openTaskPeek} />)
    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('button', { name: /^Milestone:/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['page.next'] }))
    const allDay = screen.getByRole('group', { name: `${formatWeekday(new Date(2026, 10, 18))} ${en['schedule.allDay']}` })
    fireEvent.click(within(allDay).getByRole('button', { name: en['due.open'].replace('{title}', 'Draft the notes') }))
    expect(openTaskPeek).toHaveBeenCalledWith('page-a')
    expect(screen.getByRole('button', { name: /^Milestone: Beta/ }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en['task.openNamed'].replace('{title}', 'Loose end') }))
    expect(openTaskPeek).toHaveBeenCalledWith('loose')
  })
})

describe('side peeks', () => {
  const common = { t: makeTranslate(en) }
  const task = { id: 'page-a', spaceId: 's', title: 'Draft the notes', status: 'running', due: local(18), projectTitle: 'Launch', ownerName: 'Morgan' }

  it('shows a task and names the heading', async () => {
    const renamePeek = vi.fn()
    render(<PlannerTaskPeek {...common} id={peekId('page-a')} renamePeek={renamePeek}
      port={port([], { getTask: () => Promise.resolve(ok(task)) })} />)
    expect(await screen.findByRole('heading', { name: 'Draft the notes' })).toBeTruthy()
    expect(screen.getByText(en['status.running'])).toBeTruthy()
    expect(screen.getByText('Morgan')).toBeTruthy()
    expect(renamePeek).toHaveBeenCalledWith('page-a', 'Draft the notes')
  })

  it('says a task without a due date has none and keeps an unknown status', async () => {
    const bare = { id: 'page-a', spaceId: 's', title: 'Bare', status: 'odd' }
    render(<PlannerTaskPeek {...common} id={peekId('page-a')} renamePeek={vi.fn()}
      port={port([], { getTask: () => Promise.resolve(ok(bare)) })} />)
    expect(await screen.findByText(en['peek.noDue'])).toBeTruthy()
    expect(screen.getByText('odd')).toBeTruthy()
    expect(screen.queryByText(en['peek.owner'])).toBeNull()
  })

  it('says when the task is gone, and when no task read exists', async () => {
    const gone = { ok: false as const, error: new RemoteError('planner/not-found', 'gone', { pageId: 'page-a' }) }
    render(<PlannerTaskPeek {...common} id={peekId('page-a')} renamePeek={vi.fn()}
      port={port([], { getTask: () => Promise.resolve(gone) })} />)
    expect(await screen.findByText(en['peek.gone'])).toBeTruthy()
    cleanup()
    render(<PlannerTaskPeek {...common} id={peekId('page-a')} renamePeek={vi.fn()} port={port([])} />)
    expect(await screen.findByText(en['peek.gone'])).toBeTruthy()
  })

  it('offers a retry after a failed or rejected read', async () => {
    const getTask = vi.fn<NonNullable<PlannerPort['getTask']>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/internal', 'boom', {}) })
      .mockResolvedValue(ok(task))
    render(<PlannerTaskPeek {...common} id={peekId('page-a')} renamePeek={vi.fn()} port={port([], { getTask })} />)
    fireEvent.click(await screen.findByRole('button', { name: en['page.retry'] }))
    await waitFor(() => { expect(getTask).toHaveBeenCalledTimes(2) })
    fireEvent.click(await screen.findByRole('button', { name: en['page.retry'] }))
    expect(await screen.findByRole('heading', { name: 'Draft the notes' })).toBeTruthy()
  })

  it('reads nothing once access has ended', () => {
    const getTask = vi.fn<NonNullable<PlannerPort['getTask']>>()
    const access = new AbortController()
    access.abort()
    render(<PlannerTaskPeek {...common} accessSignal={access.signal} id={peekId('page-a')} renamePeek={vi.fn()} port={port([], { getTask })} />)
    expect(getTask).not.toHaveBeenCalled()
  })

  it('shows a milestone with its progress and previews a linked task', async () => {
    const openTaskPeek = vi.fn()
    render(<PlannerMilestonePeek {...common} id={peekId(milestoneKey(milestone))} renamePeek={vi.fn()} port={port()}
      openTaskPeek={openTaskPeek} />)
    expect(await screen.findByText(en['milestone.completed'].replace('{completed}', '1').replace('{total}', '3'))).toBeTruthy()
    expect(screen.getByText(en['milestone.latestDue'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Draft the notes' }))
    expect(openTaskPeek).toHaveBeenCalledWith('page-a')
  })

  it('reports a removed milestone and a failed read, and lists tasks without a preview command', async () => {
    render(<PlannerMilestonePeek {...common} id={peekId('none')} renamePeek={vi.fn()} port={port()} />)
    expect(await screen.findByText(en['peek.gone'])).toBeTruthy()
    cleanup()
    render(<PlannerMilestonePeek {...common} id={peekId('none')} renamePeek={vi.fn()} port={port([], {
      getView: () => Promise.resolve({ ok: false, error: new RemoteError('gateway/internal', 'boom', {}) }),
    })} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.generic'])
    cleanup()
    const accepted = { ...milestone, basis: 'accepted' as const }
    render(<PlannerMilestonePeek {...common} id={peekId(milestoneKey(accepted))} renamePeek={vi.fn()}
      port={port([], { getView: () => Promise.resolve(ok(view({ milestones: [accepted] }))) })} />)
    expect(await screen.findByText(en['milestone.acceptedOn'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Draft the notes' })).toBeNull()
  })
})

describe('narrow windows, paging and read-only ports', () => {
  it('opens on the day view and returns to today', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    try {
      render(<Planner port={port()} t={makeTranslate(en)} />)
      expect((await screen.findByRole('button', { name: en['mode.day'] })).getAttribute('aria-pressed')).toBe('true')
    } finally {
      vi.unstubAllGlobals()
    }
    fireEvent.click(screen.getByRole('button', { name: en['page.next'] }))
    fireEvent.click(screen.getByRole('button', { name: en['page.today'] }))
    expect(document.getElementById('planner-range')?.textContent).toBe(formatDayTitle(NOW))
  })

  it('opens a day from its number, without an overlap warning in the month', async () => {
    const overlapping = { ...block, id: PlannerBlockId('block-2'), title: 'Review' }
    await openMonth(port([block, overlapping]))
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: formatDayTitle(new Date(2026, 10, 19)) }))
    expect(document.getElementById('planner-range')?.textContent).toBe(formatDayTitle(new Date(2026, 10, 19)))
  })

  it('previews a task placed through its date properties', async () => {
    const openTaskPeek = vi.fn()
    const dated = {
      id: 'dated', title: 'Dated work', startText: local(12, 9), endText: local(12, 10),
      start: new Date(local(12, 9)).getTime(), end: new Date(local(12, 10)).getTime(),
    }
    render(<Planner port={port([], { getView: () => Promise.resolve(ok(view({ tasks: [dated] }))) })}
      t={makeTranslate(en)} openTaskPeek={openTaskPeek} />)
    fireEvent.click(await screen.findByRole('button', { name: en['task.openNamed'].replace('{title}', 'Dated work') }))
    expect(openTaskPeek).toHaveBeenLastCalledWith('dated')
    fireEvent.click(screen.getByRole('button', { name: en['mode.month'] }))
    fireEvent.click(within(cell(12)).getByRole('button', { name: /Dated work$/ }))
    expect(openTaskPeek).toHaveBeenCalledTimes(2)
  })

  it('offers no editor without a block update and no task link without a preview command', async () => {
    const { updateBlock: _update, ...readOnly } = port()
    await openMonth(readOnly)
    fireEvent.click(blockPill())
    expect(screen.queryByRole('dialog')).toBeNull()
    cleanup()
    await openMonth(port())
    fireEvent.click(blockPill())
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['task.open'] })).toBeNull()
  })

  it('does not move a second block from the month while a write is pending', async () => {
    const scripted = port([block], { updateBlock: vi.fn(() => new Promise<never>(() => {})) })
    await openMonth(scripted)
    fireEvent.keyDown(blockPill(), { key: 'ArrowRight' })
    fireEvent.keyDown(blockPill(), { key: 'ArrowRight' })
    expect(scripted.updateBlock).toHaveBeenCalledTimes(1)
  })

  it('moves a week-view block by a day and by a quarter hour', async () => {
    const updateBlock = vi.fn<NonNullable<PlannerPort['updateBlock']>>(() => Promise.resolve(ok(block)))
    const today = { ...block, start: local(12, 10), end: local(12, 11) }
    const scripted = port([today], { updateBlock })
    render(<Planner port={scripted} t={makeTranslate(en)} />)
    const press = async (key: string, calls: number) => {
      fireEvent.keyDown(await screen.findByRole('button', { name: /^Move Write/ }), { key })
      await waitFor(() => { expect(scripted.getView).toHaveBeenCalledTimes(calls + 1) })
      await waitFor(() => { expect(document.activeElement?.getAttribute('aria-label')).toMatch(/Write/) })
    }
    await press('ArrowLeft', 1)
    await press('ArrowRight', 2)
    await press('ArrowUp', 3)
    expect(updateBlock.mock.calls.map(call => call[0].start)).toEqual([
      local(11, 10), local(13, 10), new Date(2026, 10, 12, 9, 45).toISOString(),
    ])
  })

  it('returns focus to the block that links a task placed on the member calendar', async () => {
    let stored: readonly PlannerBlock[] = []
    const created = { ...block, id: PlannerBlockId('block-9'), title: 'Loose end', taskId: 'loose', start: local(18, 9), end: local(18, 10) }
    const scripted = port([], {
      getView: () => Promise.resolve(ok(view({ propertiesConfigured: false, personalTaskBlocks: true,
        tasks: stored.length ? [] : view().tasks }))),
      listBlocks: vi.fn(() => Promise.resolve(ok(stored))),
      place: vi.fn(() => { stored = [created]; return Promise.resolve(ok({ pageId: 'loose', start: '', end: '' })) }),
    })
    await openMonth(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['place.move'].replace('{title}', 'Loose end') }))
    fireEvent.click(screen.getByRole('button', {
      name: en['place.here'].replace('{title}', 'Loose end').replace('{time}', formatDayTitle(new Date(2026, 10, 18))),
    }))
    await waitFor(() => { expect(document.activeElement?.getAttribute('aria-label')).toMatch(/Loose end$/) })
  })
})

describe('a closed peek', () => {
  it.each(['resolves', 'rejects'] as const)('ignores a read that %s after the peek closed', async (outcome) => {
    const read = Promise.withResolvers<never>()
    const getTask = vi.fn<NonNullable<PlannerPort['getTask']>>(() => read.promise)
    const renamePeek = vi.fn()
    const rendered = render(<PlannerTaskPeek t={makeTranslate(en)} id={peekId('page-a')} renamePeek={renamePeek}
      port={port([], { getTask })} />)
    const signal = getTask.mock.calls[0]?.[1]
    rendered.unmount()
    if (outcome === 'resolves') read.resolve(ok({ id: 'page-a', spaceId: 's', title: 'Late', status: 'queued' }) as never)
    else read.reject(new Error('late'))
    await read.promise.catch(() => {})
    expect(signal?.aborted ?? true).toBe(true)
    expect(renamePeek).not.toHaveBeenCalled()
  })
})

describe('a conflict confirmed during another write', () => {
  it('writes nothing for the confirmed move', async () => {
    const first = { ...block, start: local(12, 10), end: local(12, 11) }
    const second = { ...block, id: PlannerBlockId('block-2'), title: 'Review', start: local(12, 11), end: local(12, 12) }
    const updateBlock = vi.fn<NonNullable<PlannerPort['updateBlock']>>(() => new Promise<never>(() => {}))
    render(<Planner port={port([first, second], { updateBlock })} t={makeTranslate(en)} />)
    fireEvent.keyDown(await screen.findByRole('button', { name: /^Move Write/ }), { key: 'ArrowDown' })
    const sheet = screen.getByRole('dialog', { name: en['block.conflict'] })
    fireEvent.keyDown(screen.getByRole('button', { name: /^Move Review/, hidden: true }), { key: 'ArrowRight' })
    expect(updateBlock).toHaveBeenCalledTimes(1)
    fireEvent.click(within(sheet).getByRole('button', { name: en['block.keep'] }))
    expect(updateBlock).toHaveBeenCalledTimes(1)
    expect(updateBlock.mock.calls[0]?.[0].id).toBe('block-2')
  })
})

describe('overlapping blocks in the week', () => {
  it('warns about the overlap and deletes a block from its editor', async () => {
    const first = { ...block, start: local(12, 10), end: local(12, 11) }
    const second = { ...block, id: PlannerBlockId('block-2'), title: 'Review', start: local(12, 10), end: local(12, 11) }
    const deleteBlock = vi.fn(() => Promise.resolve(ok(first)))
    render(<Planner port={port([first, second], { deleteBlock })} t={makeTranslate(en)} />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['block.editNamed'].replace('{title}', 'Write') }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en['block.delete'] }))
    await waitFor(() => { expect(deleteBlock).toHaveBeenCalledWith({ id: 'block-1' }, expect.anything()) })
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })
})

describe('date-only deadlines', () => {
  // The task editor stores a chosen date as midnight UTC; the calendar keeps that date in every time zone.
  const stored = '2026-11-18T00:00:00.000Z'

  it('lists the deadline and a milestone derived from it on the chosen date', async () => {
    const dated = view({
      dueTasks: [{ id: 'page-a', spaceId: 's', title: 'Draft the notes', status: 'queued', due: stored }],
      milestones: [{ ...milestone, date: stored }],
    })
    await openMonth(port([], { getView: () => Promise.resolve(ok(dated)) }))
    expect(within(cell(18)).getByRole('button', { name: en['due.open'].replace('{title}', 'Draft the notes') })).toBeTruthy()
    expect(within(cell(18)).getByRole('button', { name: /^Milestone: Beta/ })).toBeTruthy()
  })

  it('names the chosen date, without a time, in both peeks', async () => {
    const chosen = formatDayTitle(new Date(2026, 10, 18))
    const task = { id: 'page-a', spaceId: 's', title: 'Draft the notes', status: 'queued', due: stored }
    render(<PlannerTaskPeek t={makeTranslate(en)} id={peekId('page-a')} renamePeek={vi.fn()}
      port={port([], { getTask: () => Promise.resolve(ok(task)) })} />)
    expect((await screen.findByText(en['peek.due'])).nextElementSibling?.textContent).toBe(chosen)
    cleanup()
    render(<PlannerMilestonePeek t={makeTranslate(en)} id={peekId(milestoneKey(milestone))} renamePeek={vi.fn()}
      port={port([], { getView: () => Promise.resolve(ok(view({ milestones: [{ ...milestone, date: stored }] }))) })} />)
    expect(await screen.findByText(chosen)).toBeTruthy()
  })
})

describe('what an interrupted write reports', () => {
  const loose = (start: string | null, end: string | null) => view({
    tasks: [{ id: 'loose', title: 'Loose end', startText: start, endText: end,
      ...(start === null ? {} : { start: Date.parse(start) }), ...(end === null ? {} : { end: Date.parse(end) }) }],
  })

  /** Place the unscheduled task on the 18th at its first free hour; the second load answers `after`. */
  async function placeThenLoad(
    place: PlannerPort['place'], after: () => Promise<RemoteResult<PlannerView>>, blocksAfter: readonly PlannerBlock[] = [],
  ) {
    let loads = 0
    const scripted = port([], {
      place,
      getView: vi.fn<PlannerPort['getView']>(() => ++loads === 1 ? Promise.resolve(ok(view())) : after()),
      listBlocks: vi.fn(() => Promise.resolve(ok(loads < 2 ? [] : blocksAfter))),
    })
    await openMonth(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['place.move'].replace('{title}', 'Loose end') }))
    fireEvent.click(screen.getByRole('button', {
      name: en['place.here'].replace('{title}', 'Loose end').replace('{time}', formatDayTitle(new Date(2026, 10, 18))),
    }))
    return scripted
  }
  const failed: PlannerPort['place'] = () => Promise.resolve({ ok: false, error: new RemoteError('planner/place-failed', 'end refused', { message: 'end refused' }) })
  const noAnswer: PlannerPort['place'] = () => Promise.reject(new Error('socket closed'))
  const status = () => screen.getByRole('status').textContent

  it('does not claim a rollback when only the start was stored', async () => {
    await placeThenLoad(failed, () => Promise.resolve(ok(loose(local(18, 9), null))))
    expect(await screen.findByText(en['schedule.differs'])).toBeTruthy()
    expect(screen.queryByText(en['schedule.reverted'])).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('end refused')
  })

  it('says the time is stored when the answer was lost after the write', async () => {
    await placeThenLoad(noAnswer, () => Promise.resolve(ok(loose(local(18, 9), local(18, 10)))))
    await waitFor(() => { expect(status()).toBe(en['schedule.savedAfterError']) })
    expect(screen.getByRole('alert').textContent).toBe(en['error.interrupted'])
  })

  it('says moved back only after a load shows the previous time', async () => {
    const answer = Promise.withResolvers<RemoteResult<PlannerView>>()
    await placeThenLoad(noAnswer, () => answer.promise)
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en['error.interrupted']) })
    expect(screen.queryByText(en['schedule.reverted'])).toBeNull()
    answer.resolve(ok(loose(null, null)))
    expect(await screen.findByText(en['schedule.reverted'])).toBeTruthy()
  })

  it('says it cannot tell when the reload fails, and answers after a retry', async () => {
    let attempts = 0
    await placeThenLoad(noAnswer, () => ++attempts === 1 ? Promise.reject(new Error('offline')) : Promise.resolve(ok(loose(null, null))))
    expect(await screen.findByText(en['schedule.unconfirmed'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['page.retry'] }))
    expect(await screen.findByText(en['schedule.reverted'])).toBeTruthy()
  })

  it('compares a personal calendar placement with the task block', async () => {
    let loads = 0
    const scripted = port([], {
      place: noAnswer,
      getView: vi.fn<PlannerPort['getView']>(() => { loads++; return Promise.resolve(ok(view({ personalTaskBlocks: true }))) }),
      listBlocks: vi.fn(() => Promise.resolve(ok<readonly PlannerBlock[]>(loads < 2 ? [] : [
        { id: PlannerBlockId('placed'), title: 'Loose end', kind: 'task', taskId: 'loose', start: local(18, 9), end: local(18, 10), revision: 1 },
      ]))),
    })
    await openMonth(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['place.move'].replace('{title}', 'Loose end') }))
    fireEvent.click(screen.getByRole('button', {
      name: en['place.here'].replace('{title}', 'Loose end').replace('{time}', formatDayTitle(new Date(2026, 10, 18))),
    }))
    expect(await screen.findByText(en['schedule.savedAfterError'])).toBeTruthy()
  })

  it('reports a block that is no longer there as different, not as moved back', async () => {
    let lists = 0
    const scripted = port([block], {
      updateBlock: () => Promise.reject(new Error('socket closed')),
      listBlocks: vi.fn(() => Promise.resolve(ok<readonly PlannerBlock[]>(++lists === 1 ? [block] : []))),
    })
    await openMonth(scripted)
    fireEvent.keyDown(blockPill(), { key: 'ArrowRight' })
    expect(await screen.findByText(en['schedule.differs'])).toBeTruthy()
  })

  it('tells the editor that a new block may already be saved, and reloads', async () => {
    const getView = vi.fn<PlannerPort['getView']>(() => Promise.resolve(ok(view())))
    const scripted = port([], { getView, createBlock: vi.fn(() => Promise.reject(new Error('socket closed'))) })
    await openMonth(scripted)
    fireEvent.click(screen.getByRole('button', { name: en['block.new'] }))
    fireEvent.change(screen.getByLabelText(en['block.title']), { target: { value: 'Focus' } })
    const loads = getView.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: en['block.create'] }))
    expect(await screen.findByText(en['error.blockUnknown'])).toBeTruthy()
    await waitFor(() => { expect(getView.mock.calls.length).toBe(loads + 1) })
  })

  it('reports an unexplained refusal of a drag as interrupted, and compares a resize that only moves the end', async () => {
    await placeThenLoad(() => Promise.resolve({ ok: false, error: new RemoteError('gateway/internal', 'boom', {}) }),
      () => Promise.resolve(ok(view({ tasks: [] }))))
    expect(await screen.findByText(en['schedule.differs'])).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe(en['error.interrupted'])
  })

  it('treats an unrecognized block answer as unknown and a refused new block as not saved', async () => {
    const unknown = () => Promise.resolve({ ok: false as const, error: new RemoteError('gateway/internal', 'boom', {}) })
    const refused = () => Promise.resolve({ ok: false as const, error: new RemoteError('planner/invalid-request', 'no', { reason: 'title' }) })
    await openMonth(port([block], { updateBlock: unknown, createBlock: refused }))
    fireEvent.keyDown(blockPill(), { key: 'ArrowRight' })
    expect(await screen.findByText(en['schedule.reverted'])).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe(en['error.interrupted'])
    fireEvent.click(screen.getByRole('button', { name: en['block.new'] }))
    fireEvent.change(screen.getByLabelText(en['block.title']), { target: { value: 'Focus' } })
    fireEvent.click(screen.getByRole('button', { name: en['block.create'] }))
    await waitFor(() => { expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toBe(en['error.block']) })
  })

  it('keeps the typed draft when the block changed elsewhere, then saves it against the shown revision', async () => {
    const current: PlannerBlock = { ...block, title: 'Renamed elsewhere', revision: 4 }
    const updateBlock = vi.fn<NonNullable<PlannerPort['updateBlock']>>(request => Promise.resolve(request.expectedRevision === 4
      ? ok({ ...current, revision: 5 })
      : { ok: false as const, error: new RemoteError('planner/block-conflict', 'changed', { current }) }))
    const today = { ...block, start: local(12, 10), end: local(12, 11) }
    render(<Planner port={port([today], { updateBlock })} t={makeTranslate(en)} />)
    fireEvent.click(await screen.findByRole('button', { name: en['block.editNamed'].replace('{title}', 'Write') }))
    fireEvent.change(screen.getByLabelText(en['block.title']), { target: { value: 'My title' } })
    fireEvent.click(screen.getByRole('button', { name: en['block.save'] }))
    expect(await screen.findByText(en['block.stale'])).toBeTruthy()
    expect(screen.getByLabelText<HTMLInputElement>(en['block.title']).value).toBe('My title')
    fireEvent.click(screen.getByRole('button', { name: en['block.saveMine'] }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(updateBlock.mock.calls.map(([request]) => [request.expectedRevision, request.title]))
      .toEqual([[1, 'My title'], [4, 'My title']])
  })

  it('says nothing about a write whose member access ended while it was in flight', async () => {
    const answer = Promise.withResolvers<RemoteResult<PlannerBlock>>()
    const access = new AbortController()
    await openMonth(port([block], { updateBlock: () => answer.promise }), { accessSignal: access.signal })
    fireEvent.keyDown(blockPill(), { key: 'ArrowRight' })
    access.abort()
    answer.resolve(ok(block))
    await answer.promise
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('moves by fifteen elapsed minutes through a daylight-saving change', async () => {
    // 01:45 on the first Sunday of November in America/Los_Angeles, before the clock repeats the hour.
    const repeated: PlannerBlock = { ...block, start: '2026-11-01T08:45:00.000Z', end: '2026-11-01T09:00:00.000Z' }
    vi.setSystemTime(new Date(repeated.start))
    const updateBlock = vi.fn<NonNullable<PlannerPort['updateBlock']>>(() => Promise.resolve(ok(repeated)))
    const scripted = port([repeated], { updateBlock })
    render(<Planner port={scripted} t={makeTranslate(en)} />)
    await screen.findByRole('heading', { level: 1 })
    fireEvent.keyDown(screen.getAllByRole('button', { name: /Write$/ })[0]!, { key: 'ArrowDown' })
    await waitFor(() => { expect(updateBlock).toHaveBeenCalledOnce() })
    expect(updateBlock.mock.calls[0]?.[0]).toMatchObject({
      start: '2026-11-01T09:00:00.000Z', end: '2026-11-01T09:15:00.000Z',
    })
  })
})
