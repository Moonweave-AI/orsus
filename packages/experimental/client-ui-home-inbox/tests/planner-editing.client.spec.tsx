// @vitest-environment jsdom
/** Planner editing: the block editor's choices, grid pointer and keyboard commands, proposals, and refused writes. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { en } from '../src/planner/locales.ts'
import { blockEndDate, blockLocalFields, resolveBlockInterval } from '../src/planner/block-time.ts'
import { Planner, type PlannerProps } from '../src/planner/Planner.tsx'
import type { PlannerPort } from '../src/planner/port.ts'
import { PlannerBlockId, type PlannerBlock, type PlannerTask, type PlannerView } from '../src/planner/types.ts'

const NOW = new Date(2026, 10, 12, 15, 0, 0)
const at = (hour: number, minute = 0, day = 12): number => new Date(2026, 10, day, hour, minute).getTime()
const iso = (hour: number, minute = 0, day = 12): string => new Date(at(hour, minute, day)).toISOString()

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const ok = <T,>(value: T): RemoteResult<T> => ({ ok: true, value })
const refusal = (): RemoteResult<never> => ({ ok: false, error: new RemoteError('planner/invalid-request', 'no', { reason: 'block' }) })
const conflicted = (current: PlannerBlock): RemoteResult<never> => ({
  ok: false, error: new RemoteError('planner/block-conflict', 'changed', { current }),
})

function block(id: string, patch: Partial<PlannerBlock> = {}): PlannerBlock {
  return { id: PlannerBlockId(id), title: `Block ${id}`, kind: 'focus', start: iso(9), end: iso(10), revision: 1, ...patch }
}

function view(tasks: readonly PlannerTask[] = []): PlannerView {
  return { generatedAt: NOW.getTime(), tasks, dueTasks: [], milestones: [], lanes: [], propertiesConfigured: true }
}

function port(blocks: readonly PlannerBlock[] = [], tasks: readonly PlannerTask[] = []) {
  return {
    getView: vi.fn<PlannerPort['getView']>(() => Promise.resolve(ok(view(tasks)))),
    listBlocks: vi.fn<NonNullable<PlannerPort['listBlocks']>>(() => Promise.resolve(ok(blocks))),
    place: vi.fn<PlannerPort['place']>(() => Promise.resolve(ok({ pageId: 'task', start: '', end: '' }))),
    createBlock: vi.fn<NonNullable<PlannerPort['createBlock']>>(() => Promise.resolve(ok(block('new')))),
    updateBlock: vi.fn<NonNullable<PlannerPort['updateBlock']>>(request => Promise.resolve(ok(block(request.id, { revision: 2 })))),
    deleteBlock: vi.fn<NonNullable<PlannerPort['deleteBlock']>>(request => Promise.resolve(ok({ id: request.id }))),
  }
}

async function open(scripted: PlannerPort, props: Partial<PlannerProps> = {}) {
  const rendered = render(<Planner port={scripted} t={makeTranslate(en)} {...props} />)
  await screen.findByRole('heading', { level: 1 })
  return rendered
}

const fill = (key: keyof typeof en, values: Record<string, string>): string =>
  Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, value), en[key])
const chip = (title: string) => screen.getByRole('button', { name: fill('place.move', { title }) })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const dialog = () => screen.getByRole('dialog')
const field = (name: keyof typeof en) => within(dialog()).getByLabelText<HTMLInputElement>(en[name])
const kindField = () => within(dialog()).getByLabelText<HTMLSelectElement>(en['block.kind'])
const change = (name: keyof typeof en, value: string) => { fireEvent.change(field(name), { target: { value } }) }
const edit = (title: string) => { fireEvent.click(button(fill('block.editNamed', { title }))) }
const submit = () => { fireEvent.submit(dialog().querySelector('form')!) }
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
const hour = (value: number, column = 0) => document.querySelectorAll<HTMLElement>(`[data-hour="${String(value)}"]`)[column]!
/** The grid column of 12 November in a Monday-first week. */
const TODAY = 3

function rect(element: HTMLElement, top: number, height: number): void {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({ top, height } as DOMRect)
}

function pointer(target: Element, type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel', clientY: number, mouseButton = 0) {
  const event = createEvent[type](target)
  Object.defineProperties(event, { button: { value: mouseButton }, clientY: { value: clientY }, pointerId: { value: 1 } })
  fireEvent(target, event)
}

describe('editor times', () => {
  it('keeps unreadable or nonexistent values from forming an interval', () => {
    const previous = { start: at(9), end: at(10) }
    expect(blockEndDate({ date: '', start: '09:00', end: '08:00' })).toBe('')
    expect(blockEndDate({ date: 'not-a-date', start: '09:00', end: '08:00' })).toBe('not-a-date')
    expect(resolveBlockInterval({ date: '', start: '09:00', end: '10:00' }, previous)).toBeUndefined()
    expect(resolveBlockInterval({ date: 'not-a-date', start: '09:00', end: '10:00' }, previous)).toBeUndefined()
    expect(resolveBlockInterval({ date: '2026-02-30', start: '09:00', end: '10:00' }, previous)).toBeUndefined()
    expect(resolveBlockInterval({ date: '2026-11-12', start: '10:00', end: '10:00', endDate: '2026-11-12' }, previous)).toBeUndefined()
  })

  it('creates an event that ends on a chosen later date', async () => {
    const scripted = port()
    await open(scripted)
    fireEvent.click(button(en['block.new']))
    change('block.title', 'Offsite')
    change('block.kind', 'event')
    change('block.date', '2026-11-13')
    change('block.start', '22:00')
    change('block.end', '01:00')
    expect(within(dialog()).getByText(en['block.nextDay'])).toBeTruthy()
    const explicit = field('block.explicitEndDate')
    fireEvent.click(explicit)
    expect(field('block.endDate').value).toBe('2026-11-14')
    change('block.endDate', '2026-11-12')
    expect(within(dialog()).getByRole('alert').textContent).toBe(en['block.invalidTime'])
    submit()
    expect(scripted.createBlock).not.toHaveBeenCalled()
    change('block.endDate', '2026-11-15')
    fireEvent.click(explicit)
    expect(within(dialog()).queryByLabelText(en['block.endDate'])).toBeNull()
    change('block.kind', 'focus')
    change('block.kind', 'event')
    submit()
    await flush()
    expect(scripted.createBlock.mock.calls[0]?.[0]).toEqual({
      title: 'Offsite', kind: 'event', start: iso(22, 0, 13), end: iso(1, 0, 14),
    })
  })

  it('shows an existing event that spans two days with both dates', async () => {
    const scripted = port([block('e', { kind: 'event', start: iso(22), end: iso(2, 0, 13) })])
    await open(scripted)
    fireEvent.click(screen.getAllByRole('button', { name: fill('block.editNamed', { title: 'Block e' }) })[0]!)
    expect(kindField().value).toBe('event')
    expect(field('block.endDate').value).toBe('2026-11-13')
  })

  it('offers the next free time when new times overlap, and keeps the overlap on request', async () => {
    const scripted = port([block('a'), block('b', { start: iso(11), end: iso(12) })])
    await open(scripted)
    const overlapping = async (choice: string) => {
      edit('Block b')
      change('block.start', '09:30')
      change('block.end', '10:30')
      submit()
      fireEvent.click(within(dialog()).getByRole('button', { name: choice }))
      await flush()
    }
    await overlapping(en['block.nextFree'])
    expect(scripted.updateBlock.mock.calls[0]?.[0]).toMatchObject({ start: iso(10), end: iso(11) })
    await overlapping(en['block.keep'])
    expect(scripted.updateBlock.mock.calls[1]?.[0]).toMatchObject({ start: iso(9, 30), end: iso(10, 30) })
  })

  it('withdraws the overlap choice once the times change again', async () => {
    await open(port([block('a'), block('b', { start: iso(11), end: iso(12) })]))
    edit('Block b')
    change('block.start', '09:30')
    submit()
    expect(within(dialog()).getByText(en['block.conflict'])).toBeTruthy()
    change('block.start', '11:15')
    expect(within(dialog()).queryByText(en['block.conflict'])).toBeNull()
  })

  it.each<[string, Partial<PlannerBlock>, string]>([
    ['an event over two days', { kind: 'event', start: iso(23), end: iso(1, 0, 13) }, 'event'],
    ['a focus block', { kind: 'focus', start: iso(13), end: iso(14) }, 'focus'],
  ])('loads the stored %s into a draft that was refused as stale', async (_label, patch, kind) => {
    const stored = block('a', { ...patch, title: 'Elsewhere', revision: 5 })
    const scripted = port([block('a')])
    scripted.updateBlock.mockResolvedValueOnce(conflicted(stored))
    await open(scripted)
    edit('Block a')
    change('block.title', 'Mine')
    submit()
    await flush()
    fireEvent.click(within(dialog()).getByRole('button', { name: en['block.useLatest'] }))
    expect(field('block.title').value).toBe('Elsewhere')
    expect(kindField().value).toBe(kind)
    expect(field('block.start').value).toBe(blockLocalFields(Date.parse(stored.start)).time)
    expect(within(dialog()).queryByLabelText(en['block.endDate']) === null).toBe(kind === 'focus')
    submit()
    await flush()
    expect(scripted.updateBlock.mock.calls[1]?.[0]).toMatchObject({ expectedRevision: 5, title: 'Elsewhere' })
  })

  it('saves a linked task block without a kind choice, previews its task, and deletes it', async () => {
    const openTaskPeek = vi.fn()
    const scripted = port([block('t', { kind: 'task', taskId: 'page-1' })])
    await open(scripted, { openTaskPeek })
    edit('Block t')
    expect(within(dialog()).queryByLabelText(en['block.kind'])).toBeNull()
    change('block.title', 'Renamed')
    submit()
    await flush()
    expect(scripted.updateBlock.mock.calls[0]?.[0]).toMatchObject({ title: 'Renamed', kind: 'task' })
    edit('Block t')
    fireEvent.click(within(dialog()).getByRole('button', { name: en['task.open'] }))
    await flush()
    expect(openTaskPeek).toHaveBeenCalledExactlyOnceWith('page-1')
    edit('Block t')
    fireEvent.click(within(dialog()).getByRole('button', { name: en['block.delete'] }))
    await flush()
    expect(scripted.deleteBlock.mock.calls[0]?.[0]).toEqual({ id: 't' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('stays open and busy until the write answers', async () => {
    const scripted = port([block('a')])
    const answer = Promise.withResolvers<RemoteResult<PlannerBlock>>()
    scripted.updateBlock.mockReturnValue(answer.promise)
    await open(scripted)
    edit('Block a')
    change('block.title', 'Slow')
    submit()
    await flush()
    submit()
    fireEvent.keyDown(dialog(), { key: 'Escape' })
    fireEvent.click(within(dialog()).getByRole('button', { name: en['block.cancel'] }))
    expect(within(dialog()).getByRole('button', { name: en['block.saving'] })).toHaveProperty('disabled', true)
    expect(scripted.updateBlock).toHaveBeenCalledOnce()
    await act(async () => { answer.resolve(ok(block('a', { revision: 2 }))) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('saves nothing when the port cannot create', async () => {
    const { createBlock: _createBlock, ...readOnly } = port([block('a')])
    await open(readOnly)
    expect(screen.queryByRole('button', { name: en['block.new'] })).toBeNull()
  })
})

describe('grid pointer commands', () => {
  it('opens a new block at the clicked quarter hour, and ignores clicks on its contents', async () => {
    await open(port())
    const cell = hour(10, TODAY)
    rect(cell, 100, 60)
    fireEvent.click(cell, { clientY: 130 })
    expect(field('block.start').value).toBe('10:30')
    fireEvent.click(within(dialog()).getByRole('button', { name: en['block.cancelAction'] }))
    fireEvent.click(chipless(cell), { clientY: 130 })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('takes the minute under the pointer when a task is dropped onto another chip', async () => {
    const scripted = port([block('a', { start: iso(9), end: iso(10) }), block('b', { start: iso(13), end: iso(14) })])
    await open(scripted)
    const target = chip('Block a').closest<HTMLElement>('[draggable="true"]')!
    rect(target, 0, 0)
    const source = chip('Block b').closest<HTMLElement>('[draggable="true"]')!
    fireEvent.dragStart(source)
    fireEvent.dragOver(target)
    const drop = createEvent.drop(target)
    Object.defineProperty(drop, 'clientY', { value: 0 })
    fireEvent(target, drop)
    await flush()
    fireEvent.click(within(dialog()).getByRole('button', { name: en['block.keep'] }))
    await flush()
    expect(scripted.updateBlock.mock.calls[0]?.[0]).toMatchObject({ id: 'b', start: iso(9), end: iso(10) })
  })

  it('can dismiss the conflict question without writing', async () => {
    const scripted = port([block('a'), block('b', { start: iso(10), end: iso(11) })])
    await open(scripted)
    fireEvent.keyDown(chip('Block b'), { key: 'ArrowUp' })
    fireEvent.click(within(dialog()).getByRole('button', { name: en['block.cancel'] }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(scripted.updateBlock).not.toHaveBeenCalled()
  })

  it('resizes by dragging the bottom edge, in quarter hours', async () => {
    const scripted = port([block('a')])
    await open(scripted)
    const grip = button(fill('task.resize', { title: 'Block a' })) as HTMLButtonElement & { setPointerCapture?: (id: number) => void }
    grip.setPointerCapture = () => {}
    const item = grip.parentElement!
    const cell = item.parentElement!.querySelector<HTMLElement>('[data-hour]')!
    pointer(grip, 'pointerDown', 10)
    pointer(grip, 'pointerUp', 40)
    Object.defineProperty(cell, 'offsetHeight', { value: 40 })
    pointer(grip, 'pointerDown', 10, 2)
    pointer(grip, 'pointerMove', 30)
    expect(item.style.getPropertyValue('--drag-height')).toBe('')
    pointer(grip, 'pointerDown', 10)
    pointer(grip, 'pointerMove', 30)
    expect(item.style.getPropertyValue('--drag-height')).toBe('20px')
    pointer(grip, 'pointerCancel', 30)
    expect(item.style.getPropertyValue('--drag-height')).toBe('')
    fireEvent.lostPointerCapture(grip)
    expect(scripted.updateBlock).not.toHaveBeenCalled()
    pointer(grip, 'pointerDown', 10)
    pointer(grip, 'pointerUp', 10)
    expect(scripted.updateBlock).not.toHaveBeenCalled()
    pointer(grip, 'pointerDown', 10)
    pointer(grip, 'pointerUp', 30)
    await flush()
    expect(scripted.updateBlock.mock.calls[0]?.[0]).toMatchObject({ start: iso(9), end: iso(10, 30) })
    expect(fireEvent.dragStart(grip)).toBe(false)
  })

  it('resizes from the grip with Up and Down only', async () => {
    const scripted = port([block('a')])
    await open(scripted)
    const grip = button(fill('task.resize', { title: 'Block a' }))
    fireEvent.keyDown(grip, { key: 'ArrowLeft' })
    fireEvent.keyDown(grip, { key: 'ArrowDown' })
    await flush()
    fireEvent.keyDown(button(fill('task.resize', { title: 'Block a' })), { key: 'ArrowUp' })
    await flush()
    expect(scripted.updateBlock.mock.calls.map(call => call[0].end)).toEqual([iso(10, 15), iso(9, 45)])
  })

  it('removes with Delete, resizes only on Shift with Up or Down, and ignores modified keys', async () => {
    const scripted = port([block('a')])
    await open(scripted)
    for (const modifier of ['altKey', 'metaKey', 'ctrlKey']) fireEvent.keyDown(chip('Block a'), { key: 'Delete', [modifier]: true })
    fireEvent.keyDown(chip('Block a'), { key: 'x' })
    fireEvent.keyDown(chip('Block a'), { key: 'ArrowLeft', shiftKey: true })
    expect(scripted.updateBlock).not.toHaveBeenCalled()
    fireEvent.keyDown(chip('Block a'), { key: 'ArrowUp', shiftKey: true })
    await flush()
    expect(scripted.updateBlock.mock.calls[0]?.[0]).toMatchObject({ end: iso(9, 45) })
    fireEvent.keyDown(chip('Block a'), { key: 'Backspace' })
    await flush()
    expect(scripted.deleteBlock.mock.calls[0]?.[0]).toEqual({ id: 'a' })
  })

  it('leaves a task without times where it is when asked to move or resize it', async () => {
    const scripted = port([], [{ id: 'loose', title: 'Loose end', startText: null, endText: null }])
    await open(scripted)
    fireEvent.keyDown(chip('Loose end'), { key: 'ArrowDown' })
    expect(scripted.place).not.toHaveBeenCalled()
  })

  it('shows a task Estimate in the tray beside the title', async () => {
    await open(port([], [
      { id: 'sized', title: 'Sized task', startText: null, endText: null, estimate: 5 },
      { id: 'plain', title: 'Plain task', startText: null, endText: null },
    ]))
    expect(screen.getByText('5 pts')).toBeTruthy()
    expect(screen.getAllByText(/ pts$/)).toHaveLength(1)
  })

  it('opens a day from its column header', async () => {
    await open(port())
    const headers = screen.getByRole('group', { name: en['schedule.grid'] }).querySelectorAll<HTMLButtonElement>('button[aria-label]')
    fireEvent.click(headers[0]!)
    expect(button(en['mode.day']).getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelectorAll('[data-hour="9"]')).toHaveLength(1)
  })

  it('moves the current-time line as the minute changes', async () => {
    await open(port())
    const line = () => screen.getByLabelText(en['page.now']).getAttribute('style')
    const before = line()
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(line()).not.toBe(before)
  })
})

/** A child of the hour cell, so a click bubbles without targeting the cell itself. */
function chipless(cell: HTMLElement): HTMLElement {
  const child = document.createElement('span')
  cell.append(child)
  return child
}

describe('writes the Host does not accept', () => {
  it('says the block changed elsewhere after a refused move', async () => {
    const scripted = port([block('a')])
    scripted.updateBlock.mockResolvedValueOnce(conflicted(block('a', { revision: 4 })))
    await open(scripted)
    fireEvent.keyDown(chip('Block a'), { key: 'ArrowDown' })
    await flush()
    expect(screen.getByText(en['error.blockChanged'])).toBeTruthy()
  })

  it('reports a failed block read with the first load', async () => {
    const scripted = port()
    scripted.listBlocks.mockResolvedValueOnce(refusal())
    render(<Planner port={scripted} t={makeTranslate(en)} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.invalid'])
  })

  it('sends one write when a second command arrives first, and none after access ends', async () => {
    const scripted = port([block('a'), block('b', { start: iso(13), end: iso(14) })])
    const access = new AbortController()
    await open(scripted, { accessSignal: access.signal })
    const first = chip('Block a')
    act(() => {
      fireEvent.keyDown(first, { key: 'Delete' })
      fireEvent.keyDown(chip('Block b'), { key: 'Delete' })
    })
    expect(scripted.deleteBlock).toHaveBeenCalledOnce()
    await flush()
    access.abort()
    fireEvent.keyDown(chip('Block b'), { key: 'Delete' })
    await flush()
    expect(scripted.deleteBlock).toHaveBeenCalledOnce()
  })

  it('offers no removal when the port cannot delete', async () => {
    const { deleteBlock: _deleteBlock, ...kept } = port([block('a')])
    await open(kept)
    fireEvent.keyDown(chip('Block a'), { key: 'Delete' })
    edit('Block a')
    expect(within(dialog()).queryByRole('button', { name: en['block.delete'] })).toBeNull()
  })
})

describe('commands that arrive while the page is busy', () => {
  const placed = { id: 'dated', title: 'Dated task', startText: iso(9), endText: iso(10), start: at(9), end: at(10) }

  it('places a dated task once when a second key arrives before the page redraws', async () => {
    const scripted = port([], [placed])
    await open(scripted)
    const target = chip('Dated task')
    act(() => {
      fireEvent.keyDown(target, { key: 'ArrowDown' })
      fireEvent.keyDown(target, { key: 'ArrowDown' })
    })
    expect(scripted.place).toHaveBeenCalledOnce()
    await flush()
  })

  it('writes nothing for a resize below the shortest block, or without a block update', async () => {
    const short = block('a', { end: iso(9, 15) })
    const scripted = port([short])
    const first = await open(scripted)
    fireEvent.keyDown(chip('Block a'), { key: 'ArrowUp', shiftKey: true })
    expect(scripted.updateBlock).not.toHaveBeenCalled()
    first.unmount()
    const { updateBlock: _updateBlock, ...readOnly } = port([short])
    await open(readOnly)
    fireEvent.keyDown(chip('Block a'), { key: 'ArrowDown' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each<[keyof typeof en]>([['block.nextFree'], ['block.keep']])(
    'ignores the overlap choice %s while the editor is deleting or has no title', async (choice) => {
      const scripted = port([block('a'), block('b', { start: iso(11), end: iso(12) })])
      scripted.deleteBlock.mockReturnValue(new Promise(() => {}))
      await open(scripted)
      edit('Block b')
      change('block.start', '09:30')
      submit()
      const press = () => { fireEvent.click(within(dialog()).getByRole('button', { name: en[choice] })) }
      change('block.title', '')
      press()
      change('block.title', 'Block b')
      fireEvent.click(within(dialog()).getByRole('button', { name: en['block.delete'] }))
      press()
      expect(scripted.updateBlock).not.toHaveBeenCalled()
    })

  it('ignores both stale-draft choices while the editor is deleting, and the save choice without a title', async () => {
    const scripted = port([block('a')])
    scripted.updateBlock.mockResolvedValueOnce(conflicted(block('a', { title: 'Elsewhere', revision: 5 })))
    scripted.deleteBlock.mockReturnValue(new Promise(() => {}))
    await open(scripted)
    edit('Block a')
    change('block.title', 'Mine')
    submit()
    await flush()
    const press = (name: keyof typeof en) => { fireEvent.click(within(dialog()).getByRole('button', { name: en[name] })) }
    change('block.title', '')
    press('block.saveMine')
    change('block.title', 'Mine')
    fireEvent.click(within(dialog()).getByRole('button', { name: en['block.delete'] }))
    press('block.useLatest')
    press('block.saveMine')
    expect(field('block.title').value).toBe('Mine')
    expect(scripted.updateBlock).toHaveBeenCalledOnce()
  })
})

describe('proposals', () => {
  const proposals = () => [
    block('p1', { kind: 'proposal', title: 'Review spec', taskId: 'page-1', proposedByName: 'Researcher', start: iso(11), end: iso(12) }),
    block('p2', { kind: 'proposal', title: 'Think', start: iso(16), end: iso(17) }),
  ]
  const tasks = [{ id: 'page-1', title: 'Write the spec', startText: null, endText: null }]

  it('names the proposer and linked task, and accepts from the tray with the matching kind', async () => {
    const scripted = port(proposals(), tasks)
    await open(scripted)
    const tray = screen.getByRole('complementary')
    expect(within(tray).getByText(fill('block.suggestedBy', { name: 'Researcher' }))).toBeTruthy()
    expect(within(tray).getByText(en['block.suggested'])).toBeTruthy()
    expect(within(tray).getByText(fill('block.linkedTask', { title: 'Write the spec' }))).toBeTruthy()
    fireEvent.click(within(tray).getAllByRole('button', { name: en['block.accept'] })[0]!)
    await flush()
    expect(scripted.updateBlock.mock.calls[0]?.[0]).toMatchObject({ id: 'p1', kind: 'task' })
    expect(screen.getByText(en['block.accepted'])).toBeTruthy()
    fireEvent.click(within(tray).getAllByRole('button', { name: en['block.accept'] })[1]!)
    await flush()
    expect(scripted.updateBlock.mock.calls[1]?.[0]).toMatchObject({ id: 'p2', kind: 'focus' })
    fireEvent.click(within(tray).getAllByRole('button', { name: en['block.ignore'] })[1]!)
    await flush()
    expect(scripted.deleteBlock.mock.calls[0]?.[0]).toEqual({ id: 'p2' })
  })

  it.each<[keyof typeof en | undefined, 'updateBlock' | 'deleteBlock' | undefined]>([
    ['block.accept', 'updateBlock'], ['block.ignore', 'deleteBlock'], [undefined, undefined],
  ])('opens a proposal from the grid and runs %s there', async (command, call) => {
    const scripted = port(proposals(), tasks)
    await open(scripted)
    const grid = screen.getByRole('group', { name: en['schedule.grid'] })
    fireEvent.click(within(grid).getByRole('button', { name: /Review spec/ }))
    const choice = command === undefined ? en['block.cancel'] : en[command]
    fireEvent.click(within(dialog()).getByRole('button', { name: choice }))
    await flush()
    expect(screen.queryByRole('dialog')).toBeNull()
    if (call !== undefined) expect(scripted[call]).toHaveBeenCalledOnce()
  })

  it('offers no commands when the port can neither update nor delete', async () => {
    const { deleteBlock: _deleteBlock, updateBlock: _updateBlock, ...readOnly } = port(proposals(), tasks)
    await open(readOnly)
    expect(screen.queryByRole('button', { name: en['block.accept'] })).toBeNull()
    fireEvent.click(within(screen.getByRole('group', { name: en['schedule.grid'] })).getByRole('button', { name: /Think/ }))
    expect(within(dialog()).queryByRole('button', { name: en['block.ignore'] })).toBeNull()
  })
})

describe('overlap repair and drafts', () => {
  it('moves the later block to the next free time on request', async () => {
    const scripted = port([block('a'), block('b', { start: iso(9, 30), end: iso(10, 30) })])
    await open(scripted)
    fireEvent.click(button(fill('schedule.resolve', { title: 'Block b' })))
    await flush()
    expect(scripted.updateBlock.mock.calls[0]?.[0]).toMatchObject({ id: 'b', start: iso(10), end: iso(11) })
    expect(screen.getByText(en['schedule.resolved'])).toBeTruthy()
  })

  it('says a task draft could not be opened when the command throws', async () => {
    await open(port(), { newTask: () => Promise.reject(new Error('editor gone')) })
    fireEvent.click(button(en['page.new']))
    await flush()
    expect(screen.getByRole('alert').textContent).toBe(en['error.create'])
  })
})
