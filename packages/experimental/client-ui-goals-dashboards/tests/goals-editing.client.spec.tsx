// @vitest-environment jsdom
/** Goal and key-result authoring, removal with undo, filtering, and card details through the Goals port. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { KeyResultId } from '@moonweaveai/dsh-experimental-objectives'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { Goals, type GoalsProps } from '../src/goals/Goals.tsx'
import { en } from '../src/goals/locales.ts'
import type { GoalsPort } from '../src/goals/port.ts'
import type { GoalsMutationReceipt, GoalsNode, GoalsView } from '../src/goals/types.ts'
import { node, port, result, view } from './goals.support.client.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const t = makeTranslate(en)
const fill = (key: keyof typeof en, values: Record<string, string | number>): string =>
  Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), en[key])
const DAY = 86_400_000
const receipt = async (): Promise<RemoteResult<GoalsMutationReceipt>> => ({ ok: true, value: { id: 'stored' } })
const refusal = async (): Promise<RemoteResult<GoalsMutationReceipt>> =>
  ({ ok: false, error: new RemoteError('goals/invalid', 'private', {}) })
const day = (at: number): string => {
  const value = new Date(at)
  return [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0')].join('-')
}

const mine = (patch: Partial<GoalsNode> = {}): GoalsNode =>
  node({ keyResults: [result({ checkIn: true, removable: true })], ...patch })
const board = (roots: readonly GoalsNode[] = [mine()], patch: Partial<GoalsView> = {}): GoalsView =>
  view({ viewer: 'owner', canCreate: true, roots, ...patch })

function goalsPort(shown: GoalsView = board()) {
  const scripted = {
    ...port(),
    createObjective: vi.fn(receipt),
    updateObjective: vi.fn<NonNullable<GoalsPort['updateObjective']>>(receipt),
    removeObjective: vi.fn(receipt),
    setArchived: vi.fn<NonNullable<GoalsPort['setArchived']>>(receipt),
    addKeyResult: vi.fn<NonNullable<GoalsPort['addKeyResult']>>(receipt),
    removeKeyResult: vi.fn(receipt),
    moveKeyResult: vi.fn<NonNullable<GoalsPort['moveKeyResult']>>(receipt),
    checkIn: vi.fn<NonNullable<GoalsPort['checkIn']>>(receipt),
  }
  scripted.getTree.mockResolvedValue({ ok: true, value: shown })
  return scripted
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, failed) => { resolve = done; reject = failed })
  return { promise, resolve, reject }
}

async function open(scripted: GoalsPort, props: Partial<GoalsProps> = {}) {
  render(<Goals port={scripted} t={t} {...props} />)
  await screen.findByRole('list', { name: en.tree })
}

const button = (name: string): HTMLButtonElement => screen.getByRole('button', { name })
const press = async (name: string): Promise<void> => { await act(async () => { fireEvent.click(button(name)) }) }
const dialog = (name: string) => within(screen.getByRole('dialog', { name }))
const type = (scope: ReturnType<typeof dialog>, label: string, value: string): void => {
  fireEvent.change(scope.getByLabelText(label), { target: { value } })
}
const dialogForm = (): HTMLFormElement => screen.getByRole('dialog').querySelector('form') as HTMLFormElement
const save = async (): Promise<void> => { await act(async () => { fireEvent.submit(dialogForm()) }) }

async function hold(label: string): Promise<void> {
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: label }).at(-1) as HTMLElement) })
}

describe('creating an objective', () => {
  const choices = {
    ownerChoices: [{ id: 'owner', name: 'Olive' }, { id: 'bo', name: 'Bo' }],
    participantChoices: [
      { kind: 'human' as const, id: 'owner', name: 'Olive' }, { kind: 'human' as const, id: 'bo', name: 'Bo' },
      { kind: 'agent' as const, id: 'ada', name: 'Ada' },
    ],
  }

  it('sends the chosen owner, contributors, and custom period', async () => {
    const scripted = goalsPort(board([mine()], choices))
    await open(scripted)
    await press(en.newObjective)
    const form = dialog(en.newObjective)
    type(form, en.titleField, '  Launch  ')
    expect(form.queryByRole('checkbox', { name: 'Olive' })).toBeNull()
    type(form, en.ownerField, 'bo')
    expect(form.queryByRole('checkbox', { name: 'Bo' })).toBeNull()
    const ada = form.getByRole('checkbox', { name: fill('participants.agent', { name: 'Ada' }) })
    fireEvent.click(ada)
    fireEvent.click(form.getByRole('checkbox', { name: 'Olive' }))
    fireEvent.click(form.getByRole('checkbox', { name: 'Olive' }))
    type(form, en['period.label'], 'custom')
    type(form, en.startDate, '2027-01-02')
    type(form, en.endDate, '2027-03-04')
    await save()
    expect(scripted.createObjective).toHaveBeenCalledWith({
      title: 'Launch', ownerId: 'bo', confidence: 'on-track', participants: [{ kind: 'agent', id: 'ada' }],
      startsAt: new Date('2027-01-02T00:00:00').getTime(), endsAt: new Date('2027-03-04T23:59:59.999').getTime(),
    }, expect.any(AbortSignal))
    expect(screen.queryByRole('dialog')).toBeNull()
  }, 30_000)

  it('omits an owner and contributors when the Space offers none, using the preset period', async () => {
    const scripted = goalsPort()
    await open(scripted)
    await press(en.newObjective)
    type(dialog(en.newObjective), en.titleField, 'Solo')
    const preset = day(Date.now() + 30 * DAY)
    type(dialog(en.newObjective), en['period.label'], preset)
    await save()
    const [request] = scripted.createObjective.mock.calls[0] as never as [Record<string, unknown>]
    expect(request).not.toHaveProperty('ownerId')
    expect(request).not.toHaveProperty('participants')
    expect(request['endsAt']).toBe(new Date(`${preset}T23:59:59.999`).getTime())
  })

  it('says when nobody else can contribute', async () => {
    await open(goalsPort(board([mine()], { participantChoices: [{ kind: 'human', id: 'owner', name: 'Olive' }] })))
    await press(en.newObjective)
    expect(dialog(en.newObjective).getByText(en['participants.none'])).toBeDefined()
  })

  it.each([
    ['opens the editor for a created goal of the viewer', mine({ id: 'stored' as never, title: 'Fresh' }), true],
    ['leaves another member\'s new goal closed', mine({ id: 'stored' as never, owner: { kind: 'human', principal: 'bo' } }), false],
    ['waits when the new goal is not listed', mine(), false],
  ])('%s', async (_label, created, opens) => {
    const scripted = goalsPort(board([]))
    render(<Goals port={scripted} t={t} />)
    await screen.findByText(en.empty)
    fireEvent.click(screen.getAllByRole('button', { name: en.newObjective })[1] as HTMLElement)
    type(dialog(en.newObjective), en.titleField, 'Fresh')
    scripted.getTree.mockResolvedValue({ ok: true, value: board([created]) })
    await save()
    await screen.findByRole('list', { name: en.tree })
    expect(screen.queryByRole('dialog', { name: en.editObjective }) !== null).toBe(opens)
  })
})

describe('editing an objective', () => {
  const start = new Date('2027-01-02T00:00:00').getTime()
  const end = new Date('2027-03-04T23:59:59.999').getTime()
  const participants = [{ kind: 'human' as const, id: 'gone', name: 'Gil', former: true as const }]
  const child = mine({ id: 'child' as never, title: 'Child', period: { startsAt: start, endsAt: end }, participants })
  const nested = () => board(
    [mine({ id: 'top' as never, title: 'Top', keyResults: [], children: [
      mine({ id: 'sibling' as never, title: 'Sibling', owner: { kind: 'human', principal: 'bo' } }), child,
    ] })],
    { ownerChoices: [{ id: 'owner', name: 'Olive' }, { id: 'bo', name: 'Bo' }], participantChoices: [{ kind: 'human', id: 'bo', name: 'Bo' }] },
  )

  async function editChild() {
    const scripted = goalsPort(nested())
    await open(scripted)
    const card = screen.getByText('Child').closest('li') as HTMLElement
    fireEvent.click(within(card).getByRole('button', { name: en.editObjective }))
    return { scripted, form: dialog(en.editObjective) }
  }

  it('keeps an unchanged period, owner, and contributors out of the update', async () => {
    const { scripted, form } = await editChild()
    expect(form.getByRole<HTMLInputElement>('checkbox', { name: fill('participants.former', { name: 'Gil' }) }).checked).toBe(true)
    expect(form.getByRole<HTMLOptionElement>('option', { name: day(end) }).selected).toBe(true)
    await save()
    expect(scripted.updateObjective.mock.calls[0]?.[0]).toEqual({ objectiveId: 'child', title: 'Child', state: 'active', confidence: null })
  })

  it('sends a changed period, owner, confidence, state, and contributors', async () => {
    const { scripted, form } = await editChild()
    type(form, en.ownerField, 'bo')
    fireEvent.click(form.getByRole('checkbox', { name: fill('participants.former', { name: 'Gil' }) }))
    type(form, en.confidenceField, 'at-risk')
    type(form, en.stateField, 'achieved')
    type(form, en['period.label'], 'custom')
    type(form, en.startDate, '2027-02-01')
    type(form, en.endDate, '2027-04-01')
    await save()
    expect(scripted.updateObjective.mock.calls[0]?.[0]).toEqual({
      objectiveId: 'child', title: 'Child', state: 'achieved', confidence: 'at-risk', ownerId: 'bo', participants: [],
      startsAt: new Date('2027-02-01T00:00:00').getTime(), endsAt: new Date('2027-04-01T23:59:59.999').getTime(),
    })
  })

  it('gives a goal without a period the default dates', async () => {
    const scripted = goalsPort(board([mine({ confidence: 'off-track' })]))
    await open(scripted)
    await press(en.editObjective)
    await save()
    expect(scripted.updateObjective.mock.calls[0]?.[0]).toMatchObject({ confidence: 'off-track' })
    expect(scripted.updateObjective.mock.calls[0]?.[0]).toHaveProperty('startsAt')
    expect(scripted.updateObjective.mock.calls[0]?.[0]).toHaveProperty('endsAt')
  })

  it('adds results inside the editor, reporting a refusal beside the result form', async () => {
    const scripted = goalsPort(board([mine({ keyResults: [] })]))
    scripted.addKeyResult.mockImplementationOnce(refusal)
    await open(scripted)
    await press(en.editObjective)
    const editor = dialog(en.editObjective)
    expect(editor.getByText(en.noResults)).toBeDefined()
    const resultForm = (): HTMLFormElement => editor.getByLabelText(en.resultTitle).closest('form') as HTMLFormElement
    type(editor, en.resultTitle, 'Signups')
    type(editor, en.startValue, '1')
    type(editor, en.goalValue, '9')
    type(editor, en.resultUnit, 'users')
    await act(async () => { fireEvent.submit(resultForm()) })
    expect(editor.getByRole('alert').textContent).toBe(en['error.invalid'])
    await act(async () => { fireEvent.submit(resultForm()) })
    expect(scripted.addKeyResult.mock.calls[1]?.[0]).toEqual({ objectiveId: 'objective', title: 'Signups', start: 1, goal: 9, unit: 'users' })
    expect(editor.queryByLabelText(en.resultTitle)).toBeNull()
    fireEvent.click(editor.getByRole('button', { name: en.newResult }))
    fireEvent.click(editor.getByRole('radio', { name: en['source.resolver'] }))
    expect(editor.queryByLabelText(en.startValue)).toBeNull()
    fireEvent.click(editor.getByRole('radio', { name: en['source.manual'] }))
    expect(editor.getByLabelText(en.startValue)).toBeDefined()
    const [cancelResult] = editor.getAllByRole('button', { name: en.cancel }).filter(control => control.closest('form') !== null)
    fireEvent.click(cancelResult as HTMLElement)
    expect(editor.queryByLabelText(en.resultTitle)).toBeNull()
    expect(screen.getByRole('dialog', { name: en.editObjective })).toBeDefined()
  })

  it('offers no result form without that command', async () => {
    await open({ ...goalsPort(), addKeyResult: undefined } as never)
    await press(en.editObjective)
    expect(screen.queryByLabelText(en.resultTitle)).toBeNull()
    expect(screen.queryByRole('button', { name: en.newResult })).toBeNull()
  })
})

describe('measurements', () => {
  it('adds a key result from the card', async () => {
    const scripted = goalsPort()
    await open(scripted)
    await press(en.newResult)
    const form = dialog(en.newResult)
    type(form, en.titleField, 'Rate')
    fireEvent.click(form.getByRole('radio', { name: en['source.resolver'] }))
    await save()
    expect(scripted.addKeyResult.mock.calls[0]?.[0]).toEqual({ objectiveId: 'objective', title: 'Rate', source: 'shared-task-rate' })
  })

  it.each([['', {}], ['Rolled out', { note: 'Rolled out' }]])('records a numeric check-in with note "%s"', async (note, extra) => {
    const scripted = goalsPort()
    await open(scripted)
    await press(en.checkIn)
    const form = dialog(en.checkIn)
    type(form, en.checkInValue, '75')
    type(form, en.checkInNote, note)
    await save()
    expect(scripted.checkIn.mock.calls[0]?.[0]).toEqual({ resultId: 'kr', value: 75, ...extra })
  })

  it('records a completion check-in as one of two states', async () => {
    const done = result({ checkIn: true, target: { kind: 'boolean' }, current: 0, progress: 0 })
    const scripted = goalsPort(board([mine({ keyResults: [done] })]))
    await open(scripted)
    await press(en.checkIn)
    type(dialog(en.checkIn), en.checkInValue, '1')
    await save()
    expect(scripted.checkIn.mock.calls[0]?.[0]).toEqual({ resultId: 'kr', value: 1 })
  })

  it('removes a key result only after the confirmation', async () => {
    const scripted = goalsPort()
    await open(scripted)
    await press(en.removeResult)
    expect(dialog(en.removeResult).getByText(fill('removeResultBody', { title: 'Adoption' }))).toBeDefined()
    expect(scripted.removeKeyResult).not.toHaveBeenCalled()
    await hold(en.removeResult)
    expect(scripted.removeKeyResult.mock.calls[0]).toEqual([{ resultId: 'kr' }, expect.any(AbortSignal)])
  })

  it('moves a key result up or down without a prompt and disables the ends', async () => {
    const scripted = goalsPort(board([mine({ keyResults: [
      result({ id: KeyResultId('first'), title: 'First', movable: true }), result({ id: KeyResultId('second'), title: 'Second', movable: true }),
    ] })]))
    await open(scripted)
    const rows = screen.getAllByRole('heading', { level: 3 }).map(heading => heading.closest('li') as HTMLElement)
    expect(within(rows[0]!).getByRole('button', { name: en.moveResultUp })).toHaveProperty('disabled', true)
    expect(within(rows[1]!).getByRole('button', { name: en.moveResultDown })).toHaveProperty('disabled', true)
    await act(async () => { fireEvent.click(within(rows[0]!).getByRole('button', { name: en.moveResultDown })) })
    expect(scripted.moveKeyResult.mock.calls[0]).toEqual([{ resultId: 'first', direction: 'down' }, expect.any(AbortSignal)])
    await act(async () => { fireEvent.click(within(rows[1]!).getByRole('button', { name: en.moveResultUp })) })
    expect(scripted.moveKeyResult.mock.calls[1]).toEqual([{ resultId: 'second', direction: 'up' }, expect.any(AbortSignal)])
  })

  it('offers no move control without the command or for a result the member cannot move', async () => {
    const { moveKeyResult: _omitted, ...withoutMove } = goalsPort(board([mine({ keyResults: [result({ movable: true })] })]))
    await open(withoutMove)
    expect(screen.queryByRole('button', { name: en.moveResultUp })).toBeNull()
    cleanup()
    await open(goalsPort(board([mine({ keyResults: [result({})] })])))
    expect(screen.queryByRole('button', { name: en.moveResultUp })).toBeNull()
  })

  it('lists every sample and the note on one', async () => {
    const history = [
      { at: 1, value: 1, state: 'ok' as const, note: 'Baseline' }, { at: 2, value: 2, state: 'no-data' as const },
      { at: 3, value: 3, state: 'ok' as const }, { at: 4, value: 4, state: 'ok' as const },
    ]
    await open(goalsPort(board([mine({ keyResults: [result({ history })] })])))
    const row = screen.getByRole('heading', { name: 'Adoption' }).closest('li') as HTMLElement
    expect(row.querySelectorAll('svg')).toHaveLength(0)
    expect(row.querySelectorAll('ol > li')).toHaveLength(4)
    expect(within(row).getByText('Baseline')).toBeDefined()
    expect(within(row).queryByRole('button', { name: en.checkIn })).toBeNull()
    expect(within(row).queryByRole('button', { name: en.removeResult })).toBeNull()
  })

  it.each(['checkIn', 'removeKeyResult'] as const)('offers no control without %s', async (command) => {
    await open({ ...goalsPort(), [command]: undefined })
    expect(screen.queryByRole('button', { name: command === 'checkIn' ? en.checkIn : en.removeResult })).toBeNull()
  })
})

describe('archiving and deleting an objective', () => {
  async function archive(scripted: GoalsPort) {
    await open(scripted)
    await press(en.archiveObjective)
  }

  it('archives without a prompt, then restores from the undo notice', async () => {
    const scripted = goalsPort()
    await archive(scripted)
    expect(scripted.setArchived.mock.calls[0]?.[0]).toEqual({ objectiveId: 'objective', archived: true })
    expect(scripted.removeObjective).not.toHaveBeenCalled()
    expect(screen.getByText(en['archiveObjective.done'])).toBeDefined()
    await press(en.undo)
    expect(scripted.setArchived.mock.calls[1]?.[0]).toEqual({ objectiveId: 'objective', archived: false })
    expect(screen.queryByText(en['archiveObjective.done'])).toBeNull()
  })

  it('reports a refused archive and a refused restore on the page', async () => {
    const refused = goalsPort()
    refused.setArchived.mockImplementationOnce(refusal)
    await archive(refused)
    expect(screen.getAllByRole('alert').map(alert => alert.textContent)).toContain(en['error.invalid'])
    cleanup()
    const scripted = goalsPort()
    scripted.setArchived.mockImplementationOnce(receipt).mockImplementationOnce(refusal)
    await archive(scripted)
    await press(en.undo)
    expect(screen.getAllByRole('alert').map(alert => alert.textContent)).toContain(en['error.invalid'])
  })

  it('withdraws the undo notice when it expires', async () => {
    await open(goalsPort())
    vi.useFakeTimers()
    await press(en.archiveObjective)
    expect(screen.getByText(en['archiveObjective.done'])).toBeDefined()
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(screen.queryByText(en['archiveObjective.done'])).toBeNull()
  })

  it('lists archived goals and restores one from the list', async () => {
    const scripted = goalsPort(board([mine()], { archived: [mine({ id: 'old' as never, title: 'Old goal', archived: true })] }))
    await open(scripted)
    const group = screen.getByText(fill('archived.group', { count: 1 })).closest('details') as HTMLElement
    expect(within(group).getByText('Old goal')).toBeDefined()
    await act(async () => { fireEvent.click(within(group).getByRole('button', { name: en.restoreObjective })) })
    expect(scripted.setArchived.mock.calls[0]?.[0]).toEqual({ objectiveId: 'old', archived: false })
  })

  it('shows the archived list without a restore button when the port cannot archive', async () => {
    const shown = board([mine()], { archived: [mine({ id: 'old' as never, title: 'Old goal', archived: true })] })
    await open({ ...goalsPort(shown), setArchived: undefined } as never)
    expect(screen.queryByRole('button', { name: en.restoreObjective })).toBeNull()
  })

  it('deletes permanently after the hold, with no undo', async () => {
    const scripted = goalsPort()
    await open(scripted)
    await press(en.removeObjective)
    expect(dialog(en.removeObjective).getByText(fill('removeObjectiveBody', { title: 'Grow adoption' }))).toBeDefined()
    await hold(en.removeObjective)
    expect(scripted.removeObjective.mock.calls[0]).toEqual([{ objectiveId: 'objective' }, expect.any(AbortSignal)])
    expect(scripted.setArchived).not.toHaveBeenCalled()
    expect(screen.queryByText(en['archiveObjective.done'])).toBeNull()
  })

  it.each([
    ['no removal command', { removeObjective: undefined }, en.removeObjective],
    ['no archive command', { setArchived: undefined }, en.archiveObjective],
    ['no update command', { updateObjective: undefined }, en.editObjective],
  ])('hides the action with %s', async (_label, patch, name) => {
    await open({ ...goalsPort(), ...patch } as never)
    expect(screen.queryByRole('button', { name })).toBeNull()
  })

  it.each([
    ['another member\'s goal', mine({ owner: { kind: 'human', principal: 'bo' } })],
    ['a dropped goal', mine({ state: 'dropped', keyResults: [] })],
  ])('offers no goal actions on %s', async (_label, shown) => {
    await open(goalsPort(board([shown])))
    for (const name of [en.editObjective, en.removeObjective, en.archiveObjective, en.newResult]) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
  })
})

describe('check-ins, descriptions, weights, and the first key result', () => {
  const author = (kind: 'human' | 'agent', name: string) => ({ kind, id: name.toLowerCase(), name })
  const withCheckIns = (extra: Partial<GoalsNode> = {}) => mine({
    canCheckIn: true, description: 'Why it matters',
    checkIns: [
      { id: 'c1', author: author('human', 'Olive'), text: 'Latest word', confidence: 'at-risk', at: 5_000_000, removable: true },
      { id: 'c2', author: author('agent', 'Scout'), text: 'Draft word', confidence: 'off-track', at: 4_000_000, draft: true, publishable: true, removable: true },
      { id: 'c3', author: author('human', 'Bo'), text: 'Old word', confidence: 'on-track', at: 3_000_000 },
    ], ...extra,
  })
  const checkInPort = (shown: GoalsView) => ({
    ...goalsPort(shown),
    postCheckIn: vi.fn<NonNullable<GoalsPort['postCheckIn']>>(receipt),
    publishCheckIn: vi.fn<NonNullable<GoalsPort['publishCheckIn']>>(receipt),
    removeCheckIn: vi.fn<NonNullable<GoalsPort['removeCheckIn']>>(receipt),
  })

  it('shows the description, the weighted-progress note, key result weights, and who updated a result', async () => {
    const owner = author('human', 'Olive')
    await open(goalsPort(board([withCheckIns({ keyResults: [
      result({ weight: 3, updatedBy: { at: 1_000_000, by: owner } }), result({ id: 'kr2' as never, updatedBy: { at: 2, by: 'binding' } }),
    ] })])))
    expect(screen.getByText('Why it matters')).toBeDefined()
    expect(screen.getByText(fill('progress.weighted', { count: 2 }))).toBeDefined()
    expect(screen.getAllByText(new RegExp(fill('weight', { weight: 3 })))).toHaveLength(1)
    expect(screen.getByText(new RegExp(fill('updatedBy', { name: 'Olive', at: '' }).replace(' at ', ' at ')))).toBeDefined()
    expect(screen.getByText(new RegExp(en['updatedBy.binding'].split('{at}')[0] ?? ''))).toBeDefined()
  })

  it('says progress is 0 without key results', async () => {
    await open(goalsPort(board([mine({ keyResults: [] })])))
    expect(screen.getByText(en['progress.none'])).toBeDefined()
  })

  it('lists the newest check-in and reveals earlier ones, marking a draft', async () => {
    await open(checkInPort(board([withCheckIns()])))
    expect(screen.getByText('Latest word')).toBeDefined()
    expect(screen.queryByText('Draft word')).toBeNull()
    await press(fill('checkIns.older', { count: 2 }))
    expect(screen.getByText('Draft word')).toBeDefined()
    expect(screen.getByText(en['checkIn.draft'])).toBeDefined()
    expect(screen.getByText(fill('checkIn.agent', { name: 'Scout' }))).toBeDefined()
    expect(screen.getByText('Old word')).toBeDefined()
    await press(en['checkIns.hide'])
    expect(screen.queryByText('Old word')).toBeNull()
  })

  it('posts a check-in with the chosen confidence', async () => {
    const scripted = checkInPort(board([withCheckIns({ confidence: 'at-risk' })]))
    await open(scripted)
    await press(en['checkIns.post'])
    const form = dialog(en['checkIns.post'])
    expect((form.getByLabelText(en['checkIn.confidence']) as HTMLSelectElement).value).toBe('at-risk')
    type(form, en['checkIn.text'], '  Back on track  ')
    type(form, en['checkIn.confidence'], 'on-track')
    await save()
    expect(scripted.postCheckIn).toHaveBeenCalledWith(
      { objectiveId: 'objective', text: 'Back on track', confidence: 'on-track' }, expect.any(AbortSignal),
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('defaults the confidence to on track for an unassessed goal', async () => {
    await open(checkInPort(board([withCheckIns()])))
    await press(en['checkIns.post'])
    expect((dialog(en['checkIns.post']).getByLabelText(en['checkIn.confidence']) as HTMLSelectElement).value).toBe('on-track')
  })

  it('publishes a draft and deletes a check-in without a dialog', async () => {
    const scripted = checkInPort(board([withCheckIns()]))
    await open(scripted)
    await press(fill('checkIns.older', { count: 2 }))
    await press(en['checkIn.publish'])
    expect(scripted.publishCheckIn).toHaveBeenCalledWith({ checkInId: 'c2' }, expect.any(AbortSignal))
    await press(en['checkIn.discard'])
    expect(scripted.removeCheckIn).toHaveBeenLastCalledWith({ checkInId: 'c2' }, expect.any(AbortSignal))
    await press(en['checkIn.delete'])
    expect(scripted.removeCheckIn).toHaveBeenLastCalledWith({ checkInId: 'c1' }, expect.any(AbortSignal))
  })

  it('reports a refused check-in action on the page', async () => {
    const scripted = checkInPort(board([withCheckIns()]))
    scripted.removeCheckIn.mockImplementationOnce(refusal)
    await open(scripted)
    await press(en['checkIn.delete'])
    expect(screen.getAllByRole('alert').map(alert => alert.textContent)).toContain(en['error.invalid'])
  })

  it('offers no check-in controls to a reader, or without the port commands', async () => {
    const { canCheckIn: _canCheckIn, ...reader } = withCheckIns()
    await open(checkInPort(board([reader])))
    expect(screen.queryByRole('button', { name: en['checkIns.post'] })).toBeNull()
    cleanup()
    const bare = { ...checkInPort(board([withCheckIns()])), postCheckIn: undefined, publishCheckIn: undefined, removeCheckIn: undefined }
    await open(bare as never)
    expect(screen.queryByRole('button', { name: en['checkIns.post'] })).toBeNull()
    expect(screen.queryByRole('button', { name: en['checkIn.publish'] })).toBeNull()
    expect(screen.queryByRole('button', { name: en['checkIn.delete'] })).toBeNull()
    expect(screen.getByText('Latest word')).toBeDefined()
  })

  it('shows the empty prompt to a contributor and nothing to a reader of a goal without check-ins', async () => {
    await open(checkInPort(board([mine({ canCheckIn: true })])))
    expect(screen.getByText(en['checkIns.empty'])).toBeDefined()
    cleanup()
    await open(checkInPort(board([mine()])))
    expect(screen.queryByText(en['checkIns.empty'])).toBeNull()
  })

  it('creates the goal with its description and first key result in one request', async () => {
    const scripted = goalsPort()
    await open(scripted)
    await press(en.newObjective)
    const form = dialog(en.newObjective)
    type(form, en.titleField, 'Launch')
    type(form, en.descriptionField, '  Ship it  ')
    type(form, en.resultTitle, '  Signups  ')
    fireEvent.change(form.getByLabelText(en.goalValue), { target: { value: '500' } })
    fireEvent.change(form.getByLabelText(en.resultUnit), { target: { value: 'users' } })
    await save()
    const [request] = scripted.createObjective.mock.calls[0] as never as [Record<string, unknown>]
    expect(request).toMatchObject({ title: 'Launch', description: 'Ship it', keyResult: { title: 'Signups', start: 0, goal: 500, unit: 'users' } })
    expect(screen.queryByRole('dialog', { name: en.editObjective })).toBeNull()
  })

  it('creates a goal with a shared-rate first result and without one', async () => {
    const scripted = goalsPort()
    await open(scripted)
    await press(en.newObjective)
    type(dialog(en.newObjective), en.titleField, 'Rate goal')
    type(dialog(en.newObjective), en.resultTitle, 'Done rate')
    fireEvent.click(dialog(en.newObjective).getByLabelText(en['source.resolver']))
    await save()
    expect((scripted.createObjective.mock.calls[0] as never as [Record<string, unknown>])[0]).toMatchObject({ keyResult: { title: 'Done rate', source: 'shared-task-rate' } })
    await press(en.newObjective)
    type(dialog(en.newObjective), en.titleField, 'Plain')
    await save()
    const [plain] = scripted.createObjective.mock.calls[1] as never as [Record<string, unknown>]
    expect(plain).not.toHaveProperty('keyResult')
    expect(plain).not.toHaveProperty('description')
  })

  it('changes and clears a description from the edit form, and sends nothing when it is unchanged', async () => {
    const scripted = goalsPort(board([withCheckIns()]))
    await open(scripted)
    await press(en.editObjective)
    await save()
    expect(scripted.updateObjective.mock.calls[0]?.[0]).not.toHaveProperty('description')
    await press(en.editObjective)
    type(dialog(en.editObjective), en.descriptionField, 'Changed')
    await save()
    expect(scripted.updateObjective.mock.calls[1]?.[0]).toMatchObject({ description: 'Changed' })
    await press(en.editObjective)
    type(dialog(en.editObjective), en.descriptionField, '')
    await save()
    expect(scripted.updateObjective.mock.calls[2]?.[0]).toMatchObject({ description: null })
  })

  it('shows task progress, state, and lead of a linked project', async () => {
    await open(goalsPort(board([mine({ projects: [
      { id: 'p1', title: 'Alpha', summary: { done: 2, total: 4, status: 'active', leadName: 'Olive' } },
      { id: 'p2', title: 'Beta', summary: { done: 0, total: 0, status: 'archived' } },
      { id: 'p3', title: 'Gamma' },
    ] })])))
    expect(screen.getByText(new RegExp(`Alpha · ${fill('project.progress', { done: 2, total: 4 })} · ${fill('project.lead', { name: 'Olive' })}`))).toBeDefined()
    expect(screen.getByText(new RegExp(`Beta · ${en['project.archived']}`))).toBeDefined()
    expect(screen.getByText('Gamma')).toBeDefined()
  })
})

describe('pending and obsolete writes', () => {
  it('keeps one write at a time and keeps the dialog open until it settles', async () => {
    const pending = deferred<RemoteResult<GoalsMutationReceipt>>()
    const scripted = goalsPort()
    scripted.checkIn.mockReturnValue(pending.promise)
    await open(scripted)
    await press(en.checkIn)
    await save()
    await save()
    expect(scripted.checkIn).toHaveBeenCalledOnce()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeDefined()
    await act(async () => { pending.resolve(await refusal()) })
    expect(dialog(en.checkIn).getByRole('alert').textContent).toBe(en['error.invalid'])
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    await press(en.checkIn)
    fireEvent.click(dialog(en.checkIn).getAllByRole('button', { name: en.cancel }).at(-1) as HTMLElement)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('reports a rejected write', async () => {
    const scripted = goalsPort()
    scripted.checkIn.mockRejectedValue(new Error('socket'))
    await open(scripted)
    await press(en.checkIn)
    await save()
    expect(dialog(en.checkIn).getByRole('alert').textContent).toBe(en['error.generic'])
  })

  it.each(['resolves', 'rejects'] as const)('ignores a write that %s after access changes', async (outcome) => {
    const pending = deferred<RemoteResult<GoalsMutationReceipt>>()
    const scripted = goalsPort()
    scripted.checkIn.mockReturnValue(pending.promise)
    const access = new AbortController()
    await open(scripted, { accessSignal: access.signal })
    await press(en.checkIn)
    await save()
    act(() => { access.abort() })
    await act(async () => {
      if (outcome === 'resolves') pending.resolve(await refusal())
      else pending.reject(new Error('late'))
    })
    expect(screen.queryByRole('alert')).toBeNull()
    await save()
    expect(scripted.checkIn).toHaveBeenCalledOnce()
    expect(scripted.getTree).toHaveBeenCalledOnce()
  })
})

describe('tree view', () => {
  it('filters, clears an empty filter, and opens every objective', async () => {
    await open(goalsPort(board([mine({ confidence: 'on-track' })])))
    const filters = within(screen.getByRole('radiogroup', { name: en['filter.label'] }))
    fireEvent.click(filters.getByRole('radio', { name: new RegExp(en['filter.off-track']) }))
    expect(screen.getByText(en.emptyFiltered)).toBeDefined()
    await press(en.clearFilter)
    fireEvent.click(filters.getByRole('radio', { name: new RegExp(en['filter.mine']) }))
    expect(filters.getByRole('radio', { name: new RegExp(en['filter.mine']) }).getAttribute('aria-checked')).toBe('true')
    const details = screen.getByRole('list', { name: en.tree }).querySelector('details') as HTMLDetailsElement
    expect(details.open).toBe(true)
    fireEvent.click(filters.getByRole('radio', { name: new RegExp(en['filter.mine']) }))
    expect(filters.getByRole('radio', { name: new RegExp(en['filter.all']) }).getAttribute('aria-checked')).toBe('true')
  })

  it('offers no creation in the empty state to a reader', async () => {
    render(<Goals port={goalsPort(board([], { canCreate: false }))} t={t} />)
    await screen.findByText(en.empty)
    expect(screen.queryByRole('button', { name: en.newObjective })).toBeNull()
  })

  it('shows days left, ended periods, confidence, and state on the cards', async () => {
    const now = Date.now()
    const period = (endsAt: number) => ({ startsAt: now - 10 * DAY, endsAt })
    await open(goalsPort(board([
      mine({ id: 'a' as never, title: 'Last day', confidence: 'at-risk', period: period(now + DAY / 2) }),
      mine({ id: 'b' as never, title: 'Over', confidence: 'off-track', period: period(now - DAY) }),
      mine({ id: 'c' as never, title: 'Later', state: 'achieved', period: period(now + 10 * DAY) }),
      mine({ id: 'd' as never, title: 'Sketch', state: 'draft' }),
    ])))
    const card = (title: string) => within(screen.getByText(title).closest('summary') as HTMLElement)
    expect(card('Last day').getByText(en['card.daysLeft.one'])).toBeDefined()
    expect(card('Last day').getByText(en['filter.at-risk'])).toBeDefined()
    expect(card('Over').getByText(en['card.ended'])).toBeDefined()
    expect(card('Over').getByText(en['filter.off-track'])).toBeDefined()
    expect(card('Later').getByText(en['state.achieved'])).toBeDefined()
    expect(card('Sketch').getByText(en['state.draft'])).toBeDefined()
  })
})
