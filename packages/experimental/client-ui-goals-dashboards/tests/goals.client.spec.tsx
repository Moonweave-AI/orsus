// @vitest-environment jsdom
/** The Goals page in its loading, error, empty, and data states and through every action it sends. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { Goals, type GoalOutcome, type GoalRow, type GoalsView } from '../src/goals/Goals.tsx'
import { en } from '../src/goals/locales.ts'

afterEach(cleanup)

const DAY = 86_400_000
const NOW = 100 * DAY

const goal = (over: Partial<GoalRow> = {}): GoalRow => ({
  id: 'g1', title: 'Double WAU', owner: 'ana', people: [], startsAt: 0, endsAt: NOW + 10 * DAY, state: 'active', projects: [],
  krs: [
    { id: 'k1', name: 'Signups', unit: '', start: 0, current: 5, target: 10, updatedAt: 0 },
    { id: 'k2', name: 'Uptime', unit: '%', start: 90, current: 95, target: 99, auto: true, updatedAt: 0 },
  ],
  checkins: [
    { id: 'c1', who: 'ana', health: 'on', text: 'Going well', at: 1 },
    { id: 'c2', who: 'bob', health: 'risk', text: 'Maybe', at: 2, draft: true },
  ],
  ...over,
})

function setup(view: GoalsView, outcome: GoalOutcome = { ok: true }) {
  const run = vi.fn(async (): Promise<GoalOutcome> => outcome)
  const reload = vi.fn()
  const utils = render(
    <Goals t={makeTranslate(en)} useView={sel => sel(view)} run={run} reload={reload} nameOf={id => id.toUpperCase()} now={() => NOW} />,
  )
  return { run, reload, ...utils }
}
const ready = (...goals: GoalRow[]): GoalsView => ({ status: 'ready', goals })
const open = () => { fireEvent.click(screen.getByText('Double WAU')) }

describe('states', () => {
  it('shows loading, error with retry, and the empty state with a create entry', () => {
    const loading = setup({ status: 'loading' })
    expect(screen.getByLabelText(en.loading)).toBeTruthy()
    loading.unmount()
    const failed = setup({ status: 'error' })
    fireEvent.click(screen.getByText(en.retry))
    expect(failed.reload).toHaveBeenCalledOnce()
    failed.unmount()
    setup(ready())
    expect(screen.getByText(en.empty)).toBeTruthy()
    fireEvent.click(screen.getAllByText(en.newGoal)[1]!)
    expect(screen.getByLabelText(en.goalTitle)).toBeTruthy()
  })

  it('lists goals with health, progress, and the filter', () => {
    setup(ready(goal(), goal({ id: 'g2', title: 'Ship v7', state: 'achieved' }), goal({ id: 'g3', title: 'Old', archived: true }), goal({ id: 'g4', title: 'Gone', trashedAt: 1 })))
    expect(screen.getByText(en.subtitle.replace('{count}', '2'))).toBeTruthy()
    expect(screen.queryByText('Gone')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(en['filter.done']) }))
    expect(screen.queryByText('Double WAU')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(en['filter.risk']) }))
    fireEvent.click(screen.getByText(en.clearFilter))
    expect(screen.getByText('Double WAU')).toBeTruthy()
  })

  it('uses the singular subtitle for one goal', () => {
    setup(ready(goal()))
    expect(screen.getByText(en['subtitle.one'].replace('{count}', '1'))).toBeTruthy()
  })
})

describe('actions', () => {
  it('creates a goal with an end date and closes the form', async () => {
    const { run } = setup(ready())
    fireEvent.click(screen.getAllByText(en.newGoal)[0]!)
    fireEvent.change(screen.getByLabelText(en.goalTitle), { target: { value: ' Grow ' } })
    fireEvent.change(screen.getByLabelText(en.endDate), { target: { value: '2027-01-31' } })
    fireEvent.click(screen.getByText(en.create))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('createGoal', { title: 'Grow', end: '2027-01-31' }) })
    await waitFor(() => { expect(screen.queryByLabelText(en.goalTitle)).toBeNull() })
  })

  it('creates a goal without a date and cancels the form', async () => {
    const { run } = setup(ready())
    fireEvent.click(screen.getAllByText(en.newGoal)[0]!)
    fireEvent.click(screen.getByText(en.cancel))
    expect(screen.queryByLabelText(en.goalTitle)).toBeNull()
    fireEvent.click(screen.getAllByText(en.newGoal)[0]!)
    fireEvent.change(screen.getByLabelText(en.goalTitle), { target: { value: 'Solo' } })
    fireEvent.submit(screen.getByLabelText(en.goalTitle).closest('form')!)
    await waitFor(() => { expect(run).toHaveBeenCalledWith('createGoal', { title: 'Solo' }) })
  })

  it('ignores a blank title', () => {
    const { run } = setup(ready())
    fireEvent.click(screen.getAllByText(en.newGoal)[0]!)
    const input = screen.getByLabelText(en.goalTitle)
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.submit(input.closest('form')!)
    expect(run).not.toHaveBeenCalled()
  })

  it('shows the failure reason and keeps the form open', async () => {
    setup(ready(), { ok: false, key: 'reason.goal.limit' })
    fireEvent.click(screen.getAllByText(en.newGoal)[0]!)
    fireEvent.change(screen.getByLabelText(en.goalTitle), { target: { value: 'X' } })
    fireEvent.click(screen.getByText(en.create))
    expect((await screen.findByRole('alert')).textContent).toBe(en['reason.goal.limit'])
    expect(screen.getByLabelText(en.goalTitle)).toBeTruthy()
  })

  it('edits, moves, adds, and deletes key results and a manual value that did not change is not sent', async () => {
    const { run } = setup(ready(goal()))
    open()
    expect(screen.getByText(en['result.auto'])).toBeTruthy()
    const current = screen.getByLabelText('Current value of Signups') as HTMLInputElement
    fireEvent.blur(current)
    fireEvent.change(current, { target: { value: '8' } })
    fireEvent.blur(current)
    await waitFor(() => { expect(run).toHaveBeenCalledWith('updateKeyResult', { goal: 'g1', kr: 'k1', patch: { current: 8 } }) })
    expect(screen.getByLabelText<HTMLInputElement>('Current value of Uptime').disabled).toBe(true)
    fireEvent.click(screen.getByLabelText('Move Signups down'))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('moveKeyResult', { goal: 'g1', kr: 'k1', by: 1 }) })
    fireEvent.click(screen.getByLabelText('Move Uptime up'))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('moveKeyResult', { goal: 'g1', kr: 'k2', by: -1 }) })
    fireEvent.click(screen.getByLabelText('Delete Signups'))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('deleteKeyResult', { goal: 'g1', kr: 'k1' }) })
    fireEvent.click(screen.getByText(en['result.add']))
    fireEvent.change(screen.getByLabelText(en['result.name']), { target: { value: 'NPS' } })
    fireEvent.change(screen.getByLabelText(en['result.target']), { target: { value: '60' } })
    fireEvent.click(screen.getByText(en.save))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('createKeyResult', { goal: 'g1', name: 'NPS', start: 0, target: 60, unit: '' }) })
    await waitFor(() => { expect(screen.queryByLabelText(en['result.name'])).toBeNull() })
    fireEvent.click(screen.getByText(en['result.add']))
    fireEvent.click(screen.getByText(en.cancel))
    expect(screen.queryByLabelText(en['result.name'])).toBeNull()
  })

  it('posts a check-in and a draft, and publishes, discards, and deletes check-ins', async () => {
    const { run } = setup(ready(goal()))
    open()
    const text = screen.getByLabelText(en['checkIn.text']) as HTMLInputElement
    fireEvent.click(screen.getByText(en['checkIn.post']))
    expect(run).not.toHaveBeenCalledWith('checkIn', expect.anything())
    fireEvent.change(text, { target: { value: 'All good' } })
    fireEvent.change(screen.getByLabelText(en['checkIn.health']), { target: { value: 'risk' } })
    fireEvent.click(screen.getByText(en['checkIn.post']))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('checkIn', { goal: 'g1', health: 'risk', text: 'All good', draft: false }) })
    fireEvent.change(text, { target: { value: 'Later' } })
    fireEvent.click(screen.getByText(en['checkIn.saveDraft']))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('checkIn', { goal: 'g1', health: 'on', text: 'Later', draft: true }) })
    fireEvent.click(screen.getByText(en['checkIn.publish']))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('publishCheckIn', { goal: 'g1', checkin: 'c2' }) })
    fireEvent.click(screen.getByText(en['checkIn.discard']))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('discardCheckIn', { goal: 'g1', checkin: 'c2' }) })
    fireEvent.click(screen.getByText(en['checkIn.delete']))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('deleteCheckIn', { goal: 'g1', checkin: 'c1' }) })
  })

  it('archives with an undo, restores from the archive, and deletes after confirmation', async () => {
    const undo = vi.fn(async (): Promise<GoalOutcome> => ({ ok: false, key: 'reason.undo.changed-since' }))
    const { run } = setup(ready(goal(), goal({ id: 'g9', title: 'Parked', archived: true })), { ok: true, undo })
    open()
    fireEvent.click(screen.getByText(en.archive))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('archiveGoal', { id: 'g1' }) })
    fireEvent.click(await screen.findByText(en.undo))
    await waitFor(() => { expect(undo).toHaveBeenCalledOnce() })
    expect((await screen.findByRole('alert')).textContent).toBe(en['reason.undo.changed-since'])
    fireEvent.click(screen.getByText(en['archived.group'].replace('{count}', '1')))
    fireEvent.click(screen.getByText(en.restore))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('archiveGoal', { id: 'g9', archived: false }) })
    fireEvent.click(screen.getAllByText(en.delete)[0]!)
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByText(en.delete, { selector: 'button *, button' }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('deleteGoal', { id: 'g1' }) })
  })

  it('cancels the delete confirmation', async () => {
    const { run } = setup(ready(goal()))
    open()
    fireEvent.click(screen.getAllByText(en.delete)[0]!)
    fireEvent.click(await screen.findByText(en.cancel))
    expect(run).not.toHaveBeenCalled()
  })

  it('shows owner, deadline, and description, and says a past goal ended', () => {
    setup(ready(goal({ desc: 'Why it matters', owner: null, endsAt: NOW - DAY }), goal({ id: 'g2', title: 'Tomorrow', endsAt: NOW + 1 })))
    fireEvent.click(screen.getByText('Double WAU'))
    expect(screen.getByText('Why it matters')).toBeTruthy()
    expect(screen.getByText(new RegExp(en.ended))).toBeTruthy()
    fireEvent.click(screen.getByText('Tomorrow'))
    expect(screen.getByText(new RegExp('1 day left'))).toBeTruthy()
    expect(screen.getAllByText(new RegExp('ANA')).length).toBeGreaterThan(0)
  })

  it('says a goal without key results or check-ins has none', () => {
    setup(ready(goal({ krs: [], checkins: [] })))
    open()
    expect(screen.getByText(en['progress.none'])).toBeTruthy()
    expect(screen.getByText(en['checkIns.empty'])).toBeTruthy()
  })

  it('drops a second action that starts while the first one runs', async () => {
    let finish: (() => void) | undefined
    const run = vi.fn(() => new Promise<GoalOutcome>((resolve) => { finish = () => { resolve({ ok: true }) } }))
    render(
      <Goals t={makeTranslate(en)} useView={sel => sel(ready(goal()))} run={run} reload={() => undefined} nameOf={id => id}
        now={() => NOW} />,
    )
    open()
    fireEvent.click(screen.getByText(en.archive))
    fireEvent.click(screen.getByLabelText('Delete Signups'))
    expect(run).toHaveBeenCalledOnce()
    finish?.()
    await waitFor(() => { expect(run).toHaveBeenCalledOnce() })
  })
})

describe('failures and timing', () => {
  const failing = (actions: readonly string[]) => vi.fn(async (action: string): Promise<GoalOutcome> =>
    actions.includes(action) ? { ok: false, key: 'reason.goal.limit' } : { ok: true })

  it('keeps the key result form open and the check-in text when the Host refuses', async () => {
    const run = failing(['createKeyResult', 'checkIn'])
    render(
      <Goals t={makeTranslate(en)} useView={sel => sel(ready(goal()))} run={run} reload={() => undefined} nameOf={id => id}
        now={() => NOW} />,
    )
    open()
    fireEvent.click(screen.getByText(en['result.add']))
    fireEvent.change(screen.getByLabelText(en['result.name']), { target: { value: 'NPS' } })
    fireEvent.change(screen.getByLabelText(en['result.target']), { target: { value: '60' } })
    fireEvent.click(screen.getByText(en.save))
    await screen.findByRole('alert')
    expect(screen.getByLabelText(en['result.name'])).toBeTruthy()
    const text = screen.getByLabelText(en['checkIn.text']) as HTMLInputElement
    fireEvent.change(text, { target: { value: 'Keep me' } })
    fireEvent.click(screen.getByText(en['checkIn.post']))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('checkIn', expect.anything()) })
    await waitFor(() => { expect(text.value).toBe('Keep me') })
  })

  it('selecting the active filter again returns to all goals', () => {
    setup(ready(goal()))
    fireEvent.click(screen.getByRole('radio', { name: new RegExp(en['filter.all']) }))
    expect(screen.getByText('Double WAU')).toBeTruthy()
  })

  it('closes the undo offer without an error when the undo succeeds', async () => {
    const undo = vi.fn(async (): Promise<GoalOutcome> => ({ ok: true }))
    setup(ready(goal()), { ok: true, undo })
    open()
    fireEvent.click(screen.getByText(en.archive))
    fireEvent.click(await screen.findByText(en.undo))
    await waitFor(() => { expect(undo).toHaveBeenCalledOnce() })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('removes the undo offer once its time is up', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      setup(ready(goal()), { ok: true, undo: async () => ({ ok: true }) })
      open()
      fireEvent.click(screen.getByText(en.archive))
      await screen.findByText(en.undo)
      await vi.advanceTimersByTimeAsync(9000)
      await waitFor(() => { expect(screen.queryByText(en.undo)).toBeNull() })
    } finally {
      vi.useRealTimers()
    }
  })
})
