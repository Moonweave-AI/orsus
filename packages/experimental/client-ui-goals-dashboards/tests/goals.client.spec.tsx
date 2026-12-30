// @vitest-environment jsdom
/** The Goals Overview (`03-goals.png`) and full two-column Goal detail page (`W4.goal`) across states, flows, and locales. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { kit, modalSelector } from '@moonweaveai/orsus-client-ui-primitives'
import { Goals, type GoalOutcome, type GoalRow, type GoalsAux, type GoalsProps, type GoalsView } from '../src/goals/Goals.tsx'
import { en, zh } from '../src/goals/locales.ts'

afterEach(cleanup)
if (typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  })
}

const DAY = 86_400_000
const NOW = Date.UTC(2026, 10, 15, 12, 0)
const t = makeTranslate(en)
const tZh = makeTranslate(zh)

const defaultAux: GoalsAux = {
  people: [
    { id: 'yuki', name: 'Yuki Lin', kind: 'human' },
    { id: 'sam', name: 'Sam Park', kind: 'human' },
    { id: 'atlas', name: 'Atlas', kind: 'agent' },
  ],
  projects: [
    { id: 'launch', name: 'Orsus 2.0', active: true, lead: 'yuki', done: 3, total: 5, state: 'running' },
    { id: 'onboard', name: 'Onboarding', active: true, lead: 'sam', done: 2, total: 2, state: 'done' },
  ],
  tasks: [
    { id: 't-1', title: 'Finalize billing webhook', project: 'launch', status: 'progress', assignee: 'yuki' },
    { id: 't-2', title: 'Audit SSO flow', project: 'launch', status: 'todo', assignee: 'sam', blocked: true },
  ],
  approvals: [
    { id: 'ap1', title: 'Approve goal update', goalId: 'g1', actorName: 'Atlas', actorId: 'atlas' },
  ],
}

const goal = (over: Partial<GoalRow> = {}): GoalRow => {
  const row = goalFields(over)
  const krs = row.krs
  return { ...row, progress: over.progress ?? (krs.length === 0 ? 0 : krs.reduce((sum, kr) => sum + kr.progress, 0) / krs.length) }
}

const goalFields = (over: Partial<GoalRow>): Omit<GoalRow, 'progress'> => ({
  id: 'g1',
  title: 'Ship Orsus 2.0',
  desc: 'Ship stable 2.0 by year end.',
  owner: 'yuki',
  people: ['atlas', 'sam'],
  startsAt: NOW - 40 * DAY,
  endsAt: NOW + 40 * DAY,
  createdAt: NOW - 40 * DAY,
  updatedAt: NOW - 3_600_000,
  state: 'active',
  confidence: 'risk',
  projects: ['launch'],
  krs: [
    {
      id: 'k1',
      name: 'Signups',
      unit: '',
      start: 0,
      current: 5,
      target: 10,
      progress: 0.5,
      updatedAt: NOW - 9 * DAY,
      updatedBy: 'yuki',
      history: [
        { at: NOW - 30 * DAY, value: 1, by: 'yuki' },
        { at: NOW - 20 * DAY, value: 3, note: 'Beta waitlist opened', by: 'yuki' },
        { at: NOW - 9 * DAY, value: 5, note: 'Invite wave shipped', by: 'yuki' },
      ],
    },
    { id: 'k2', name: 'Uptime', unit: '%', start: 90, current: 95, target: 99, progress: 5 / 9, auto: true, updatedAt: NOW - DAY },
  ],
  checkins: [
    { id: 'c1', who: 'yuki', health: 'on', text: 'Going well', at: NOW - 3_600_000 },
    { id: 'c2', who: 'atlas', health: 'risk', text: 'Draft note', at: NOW - 60_000, draft: true },
  ],
  ...over,
})

function setup(view: GoalsView, outcome: GoalOutcome = { ok: true, value: 'g-new' }, over: Partial<GoalsProps> = {}) {
  const run = vi.fn(async (): Promise<GoalOutcome> => outcome)
  const reload = vi.fn()
  const openProject = vi.fn()
  const loadActivity = vi.fn(async () => [
    { id: 'a1', actorId: 'atlas', text: 'Updated key result', at: NOW - 120_000, pending: false },
  ])
  const utils = render(
    <Goals
      t={t}
      useView={sel => sel(view)}
      useAux={sel => sel(defaultAux)}
      run={run}
      reload={reload}
      nameOf={id => id.toUpperCase()}
      now={() => NOW}
      viewerId="yuki"
      openProject={openProject}
      loadActivity={loadActivity}
      {...over}
    />,
  )
  return { run, reload, openProject, loadActivity, ...utils }
}

const ready = (...goals: GoalRow[]): GoalsView => ({ status: 'ready', goals })

describe('overview layout, stage tabs, hero card, and bottom sections', () => {
  it('keeps archived goals accessible without a redundant filter reset', () => {
    setup(ready(goal({ archived: true })))
    expect(screen.getByText(en['tab.now.empty'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.clearFilter })).toBeNull()
    expect(screen.getAllByRole('button', { name: new RegExp(en.newGoal) })).toHaveLength(1)
  })

  it('shows loading, error with retry, and empty state with create dialog', () => {
    const loading = setup({ status: 'loading' })
    expect(screen.getAllByLabelText(en.loading).length).toBeGreaterThan(0)
    loading.unmount()

    const failed = setup({ status: 'error' })
    fireEvent.click(screen.getByText(en.retry))
    expect(failed.reload).toHaveBeenCalledOnce()
    failed.unmount()

    setup(ready())
    expect(screen.getByRole('heading', { name: en.empty })).toBeTruthy()
    expect(screen.getByText(en.emptyDesc)).toBeTruthy()
    const newGoalButtons = screen.getAllByRole('button', { name: new RegExp(en.newGoal) })
    expect(newGoalButtons).toHaveLength(2)
    fireEvent.click(newGoalButtons[1]!)
    expect(screen.getByLabelText(en.goalTitle)).toBeTruthy()
  })

  it('renders period bar, Now/Next/Finished tabs with counts, Hero goal first by need, secondary cards, and Archived disclosure', () => {
    const behindHero = goal({
      id: 'g-hero',
      title: 'Keep enterprise customers past month three',
      confidence: 'risk',
      progress: 0.25,
      krs: [{ id: 'kh', name: '90-day retention', unit: '%', start: 20, current: 25, target: 40, progress: 0.25, updatedAt: NOW - 2 * DAY, updatedBy: 'yuki' }],
      checkins: [{ id: 'ci-h', who: 'yuki', health: 'risk', text: 'Onboarding drop-off at step three.', at: NOW - DAY }],
    })
    const onPlanCard = goal({
      id: 'g-card',
      title: 'Cut median response time under 180 ms',
      confidence: 'on',
      progress: 0.72,
      krs: [
        { id: 'kc1', name: 'p50 API response', unit: 'ms', start: 340, current: 198, target: 180, progress: 142 / 160, updatedAt: NOW - DAY },
        { id: 'kc2', name: 'Cold query cache hit', unit: '%', start: 40, current: 71, target: 85, progress: 31 / 45, updatedAt: NOW - DAY },
      ],
      checkins: [],
    })
    const nextGoal = goal({
      id: 'g-next', title: 'Self-serve team billing', startsAt: NOW + 30 * DAY, endsAt: NOW + 120 * DAY,
      confidence: 'on', krs: [], checkins: [],
    })
    const doneGoal = goal({
      id: 'g-done', title: 'Settle pricing', state: 'achieved', confidence: 'on', krs: [], checkins: [],
    })
    const archivedGoal = goal({ id: 'g-arch', title: 'Old goal', archived: true, krs: [], checkins: [] })
    const trashedGoal = goal({ id: 'g-trash', title: 'Trashed', trashedAt: NOW })

    setup(ready(onPlanCard, behindHero, nextGoal, doneGoal, archivedGoal, trashedGoal))

    expect(screen.getByText(en['period.q4'])).toBeTruthy()
    expect(screen.getByText(t('subtitle', { active: 3, done: 1 }))).toBeTruthy()
    expect(screen.queryByText('Trashed')).toBeNull()

    // Uniform 5-fact Overview cards order by need and show each goal's single next-step line without long text or multi-KR dumps
    const options = screen.getAllByRole('option')
    expect(options[0]?.getAttribute('aria-label')).toContain('Keep enterprise customers past month three')
    expect(options[1]?.getAttribute('aria-label')).toContain('Cut median response time under 180 ms')
    expect(screen.queryByText('Onboarding drop-off at step three.')).toBeNull()
    expect(options[1]?.parentElement?.textContent).toContain('Cold query cache hit')
    expect(options[1]?.parentElement?.textContent).not.toContain('p50 API response')

    // Switch to Next tab and Finished tab
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en['tab.next']) }))
    expect(screen.getByRole('option', { name: /Self-serve team billing/ })).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en['tab.finished']) }))
    expect(screen.getByRole('option', { name: /Settle pricing/ })).toBeTruthy()

    // Archived disclosure
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['group.archived']) }))
    expect(screen.getByRole('option', { name: /Old goal/ })).toBeTruthy()
  })

  it('saves Quick Check-in stepper + note in place and toggles Moved this week / All changes', async () => {
    const g = goal({
      krs: [{
        id: 'k1', name: 'Signups', unit: '', start: 0, current: 5, target: 10, progress: 0.5,
        updatedAt: NOW - 2 * DAY, updatedBy: 'yuki',
        history: [
          { at: NOW - 12 * DAY, value: 2, note: 'Early launch', by: 'yuki' },
          { at: NOW - 2 * DAY, value: 5, note: 'Referral loop live', by: 'yuki' },
        ],
      }],
    })
    const { run } = setup(ready(g))

    // Moved this week shows this week's delta (+3); All changes reveals older delta (+2)
    expect(screen.getAllByText('Referral loop live').length).toBeGreaterThan(0)
    expect(screen.getByText('+3')).toBeTruthy()
    expect(screen.queryByText('Early launch')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['moved.allChanges'] }))
    expect(screen.getByText('Early launch')).toBeTruthy()

    // Quick Check-in stepper increments value and saves note in place
    fireEvent.click(screen.getByRole('button', { name: t('quickCheckIn.increase', { name: 'Signups' }) }))
    fireEvent.change(screen.getByPlaceholderText(en['quickCheckIn.placeholder']), {
      target: { value: 'Enterprise batch closed' },
    })
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('updateKeyResult', {
        goal: 'g1',
        kr: 'k1',
        patch: { current: 6, note: 'Enterprise batch closed' },
      })
    })
  })

  it('puts a state dot on the approval actor only, and none on people or listed agents', () => {
    setup(ready(goal()))
    expect(document.querySelectorAll('[data-k="agent"] > i[data-act]')).toHaveLength(1)
    expect(document.querySelectorAll('[data-status]')).toHaveLength(0)
  })

  it('filters by period, search, health, mine, sort, exports CSV, and archives finished goals', async () => {
    const { run } = setup(ready(
      goal(),
      goal({ id: 'g2', title: 'Lift activation', owner: 'sam', confidence: 'on', krs: [], checkins: [] }),
      goal({ id: 'g3', title: 'Done goal', state: 'achieved', krs: [], checkins: [] }),
    ))

    fireEvent.click(screen.getByRole('button', { name: en.search }))
    const search = screen.getByLabelText(en.search)
    fireEvent.change(search, { target: { value: 'activation' } })
    expect(screen.getByRole('option', { name: /Lift activation/ })).toBeTruthy()
    expect(screen.queryByRole('option', { name: /Ship Orsus 2\.0/ })).toBeNull()
    fireEvent.change(search, { target: { value: '' } })

    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['filter.label']) }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: new RegExp(en['filter.off']) }))
    expect(screen.getByText(en.emptyFiltered)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.clearFilter }))
    expect(screen.getByRole('option', { name: /Ship Orsus 2\.0/ })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['filter.label']) }))
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: en['filter.mine'] }))
    expect(screen.queryByRole('option', { name: /Lift activation/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: en.more }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en.exportCsv }))
    expect(await screen.findByText(t('exportedCsv', { count: 3 }))).toBeTruthy()

    // Switch to Finished tab (after clearing Mine filter) and Archive all
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['filter.label']) }))
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: en['filter.mine'] }))
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en['tab.finished']) }))
    fireEvent.click(screen.getByRole('button', { name: en.archiveAll }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('archiveGoal', { id: 'g3' }) })
  })
})

describe('sorting goals', () => {
  it('puts the goal with the least progress first when sorted by progress', async () => {
    const kr = (progress: number) => [{ id: 'k', name: 'Users', unit: '', start: 0, current: progress, target: 1, progress, updatedAt: NOW }]
    setup(ready(
      goal({ id: 'g1', title: 'Nearly there', krs: kr(0.9) }),
      goal({ id: 'g2', title: 'Just started', krs: kr(0.1) }),
    ))
    const order = (): boolean => {
      const a = screen.getByRole('option', { name: /Just started/ })
      const b = screen.getByRole('option', { name: /Nearly there/ })
      return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    }
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['filter.label']) }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: en['sort.progress'] }))
    expect(order()).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['filter.label']) }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: en['sort.title'] }))
    expect(order()).toBe(true)
  })
})

describe('goal detail page, KR history, check-ins, and mutations', () => {
  it('displays the agent author of a tool check-in and keeps chart notes off the idle plot', async () => {
    setup(ready(goal({ checkins: [{ id: 'c1', who: 'yuki', agentAuthored: true, health: 'on', text: 'Agent update', at: NOW }] })))
    fireEvent.click(screen.getByRole('option', { name: /Ship Orsus 2\.0/ }))
    const detail = await screen.findByRole('article', { name: en['peek.label'] })
    const update = within(detail).getByText('Agent update')
    expect(update.parentElement?.parentElement?.textContent).toContain(en.agent)
    const plot = within(detail).getByRole('img', { name: /Ship Orsus 2\.0/ })
    expect(plot.textContent).not.toContain('Invite wave shipped')
    fireEvent.keyDown(plot, { key: 'Home' })
    fireEvent.keyDown(plot, { key: 'ArrowRight' })
    fireEvent.keyDown(plot, { key: 'ArrowRight' })
    fireEvent.keyDown(plot, { key: 'ArrowRight' })
    expect(plot.textContent).toContain('Invite wave shipped')
    fireEvent.pointerLeave(plot)
    expect(plot.textContent).not.toContain('Invite wave shipped')
  })

  it('names the changed field in the outcome notice and shows 3-point pace forecast + KR history + linked tasks', async () => {
    const { run } = setup(ready(goal()))
    fireEvent.click(screen.getByRole('option', { name: /Ship Orsus 2\.0/ }))
    const detail = await screen.findByRole('article', { name: en['peek.label'] })

    // 3 history points produce the "At this pace: ..." forecast note; linked tasks appear under "What moves it"
    expect(within(detail).getByText(/At this pace:/)).toBeTruthy()
    expect(within(detail).getByText('Finalize billing webhook')).toBeTruthy()
    expect(within(detail).getByText('Audit SSO flow')).toBeTruthy()
    expect(within(detail).getByText(en['tasks.blocked'])).toBeTruthy()

    // Expand KR history and record a new value + note from the Goal page KR row
    const noteBefore = within(detail).queryAllByText(/Beta waitlist opened/).length
    fireEvent.click(within(detail).getByRole('button', { name: t('result.history', { count: 3 }) }))
    expect(within(detail).getAllByText(/Beta waitlist opened/)).toHaveLength(noteBefore + 1)

    fireEvent.click(within(detail).getByRole('button', { name: en['result.updateValue'] }))
    fireEvent.change(within(detail).getByLabelText(t('quickCheckIn.valueLabel', { name: 'Signups' })), { target: { value: '8' } })
    fireEvent.change(within(detail).getByPlaceholderText(en['result.notePlaceholder']), { target: { value: 'Partner campaign' } })
    fireEvent.click(within(detail).getByRole('button', { name: en.save }))
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('updateKeyResult', {
        goal: 'g1', kr: 'k1', patch: { current: 8, note: 'Partner campaign' },
      })
    })

    // Inline edits for title, KR name, KR current, KR target
    const edit = (label: string, value: string) => {
      const field = within(detail).getAllByLabelText(label)[0]!
      field.textContent = value
      fireEvent.blur(field)
    }
    edit(en.goalTitle, 'Ship it')
    expect(await screen.findByText(t('done.renamed', { title: 'Ship it' }))).toBeTruthy()
    edit(en['result.name'], 'Accounts')
    expect(await screen.findByText(t('done.krRenamed', { name: 'Accounts' }))).toBeTruthy()
    edit(en['result.current'], '7')
    expect(await screen.findByText(t('done.krCurrent', { name: 'Signups', value: 7 }))).toBeTruthy()
    edit(en['result.targetValue'], '12')
    expect(await screen.findByText(t('done.krTarget', { name: 'Signups', value: 12 }))).toBeTruthy()
  })

  it('omits the forecast note on the Goal page when fewer than 3 recorded points exist', async () => {
    const twoPointGoal = goal({
      krs: [{
        id: 'k1', name: 'Signups', unit: '', start: 0, current: 4, target: 10, progress: 0.4,
        updatedAt: NOW - DAY,
        history: [
          { at: NOW - 10 * DAY, value: 2 },
          { at: NOW - DAY, value: 4 },
        ],
      }],
    })
    setup(ready(twoPointGoal))
    fireEvent.click(screen.getByRole('option', { name: /Ship Orsus 2\.0/ }))
    const detail = await screen.findByRole('article', { name: en['peek.label'] })
    expect(within(detail).queryByText(/At this pace:/)).toBeNull()
  })

  it('keeps a key result name when it is cleared or typed back unchanged', async () => {
    const { run } = setup(ready(goal()))
    fireEvent.click(screen.getByRole('option', { name: /Ship Orsus 2\.0/ }))
    const detail = await screen.findByRole('article', { name: en['peek.label'] })
    for (const typed of ['   ', ' Signups ']) {
      const field = within(detail).getAllByLabelText(en['result.name'])[0]!
      field.textContent = typed
      fireEvent.blur(field)
      expect(within(detail).getAllByLabelText(en['result.name'])[0]!.textContent).toBe('Signups')
    }
    expect(run).not.toHaveBeenCalled()
  })

  it('shows empty participants as Add people and disables editing in viewer/offline modes', async () => {
    const emptyPeople = setup(ready(goal({ people: [] })))
    fireEvent.click(screen.getByRole('option', { name: /Ship Orsus 2\.0/ }))
    const detail = await screen.findByRole('article', { name: en['peek.label'] })
    expect(within(detail).getByText(en['participants.none'])).toBeTruthy()
    emptyPeople.unmount()

    const { reload } = setup(ready(goal()), undefined, { useAux: sel => sel({ ...defaultAux, viewerOnly: true, offline: true }) })
    expect(screen.queryByRole('button', { name: new RegExp(en.newGoal) })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: /Ship Orsus 2\.0/ }))
    expect(screen.getByText(en['readonly.banner'])).toBeTruthy()
    expect(screen.getByText(en['offline.banner'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['offline.retry'] }))
    expect(reload).toHaveBeenCalled()
  })

  it('validates and creates a goal with an optional first key result', async () => {
    const { run } = setup(ready(goal()))
    fireEvent.keyDown(window, { key: 'n' })
    expect(screen.getByLabelText(en.goalTitle)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.create) }))
    expect(screen.getByRole('alert').textContent).toBe(en['new.errTitle'])

    fireEvent.change(screen.getByLabelText(en.goalTitle), { target: { value: 'Double WAU' } })
    fireEvent.change(screen.getByLabelText(en['result.name']), { target: { value: 'Active users' } })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.create) }))
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('createGoal', expect.objectContaining({
        title: 'Double WAU', owner: 'yuki', keyResults: [{ name: 'Active users', start: 0, target: 100, unit: '' }],
      }))
    })
    expect(run).not.toHaveBeenCalledWith('createKeyResult', expect.anything())
  })

  it.each([
    ['an entity record', { id: 'g-record' }],
    ['a record without an id', { name: 'no id' }],
    ['no value', null],
  ])('closes the dialog when the new goal is answered by %s', async (_label, value) => {
    const { run } = setup(ready(goal()), { ok: true, value })
    fireEvent.keyDown(window, { key: 'n' })
    fireEvent.change(screen.getByLabelText(en.goalTitle), { target: { value: 'Double WAU' } })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.create) }))
    await waitFor(() => { expect(screen.queryByLabelText(en.goalTitle)).toBeNull() })
    expect(run).toHaveBeenCalledWith('createGoal', expect.not.objectContaining({ keyResults: expect.anything() as object }))
  })

  it('runs KR CRUD/reorder, project link/unlink, check-in post/publish, Mark achieved, Duplicate, Delete, and Undo', async () => {
    const undo = vi.fn(async (): Promise<GoalOutcome> => ({ ok: true }))
    const { run, openProject } = setup(ready(goal()), { ok: true, value: 'p-new', undo })

    fireEvent.click(screen.getByRole('option', { name: /Ship Orsus 2\.0/ }))
    const detail = await screen.findByRole('article', { name: en['peek.label'] })
    expect(await screen.findByText('Updated key result')).toBeTruthy()

    // Add KR
    fireEvent.click(within(detail).getByRole('button', { name: en['result.addShort'] }))
    fireEvent.change(screen.getByPlaceholderText(en['result.namePlaceholder']), { target: { value: 'NPS' } })
    fireEvent.change(screen.getByPlaceholderText(en['result.target']), { target: { value: '60' } })
    fireEvent.click(screen.getByRole('button', { name: en['result.add'] }))
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('createKeyResult', { goal: 'g1', name: 'NPS', start: 0, target: 60, unit: '' })
    })

    // Reorder and delete KR (via ConfirmDialog)
    fireEvent.click(screen.getAllByRole('button', { name: en['result.moveDown'] })[0]!)
    await waitFor(() => { expect(run).toHaveBeenCalledWith('moveKeyResult', { goal: 'g1', kr: 'k1', by: 1 }) })
    fireEvent.click(screen.getAllByRole('button', { name: en['result.moveUp'] })[1]!)
    await waitFor(() => { expect(run).toHaveBeenCalledWith('moveKeyResult', { goal: 'g1', kr: 'k2', by: -1 }) })
    fireEvent.click(screen.getByRole('button', { name: t('result.delete', { name: 'Signups' }) }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: en['checkIn.delete'] }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('deleteKeyResult', { goal: 'g1', kr: 'k1' }) })

    // Open and unlink project, then link existing project
    fireEvent.click(screen.getByRole('button', { name: /^Orsus 2\.0/ }))
    expect(openProject).toHaveBeenCalledWith('launch')
    fireEvent.click(screen.getByRole('button', { name: t('projects.unlink', { name: 'Orsus 2.0' }) }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('linkProject', { goal: 'g1', project: 'launch', unlink: true }) })

    fireEvent.click(screen.getByRole('button', { name: en['projects.link'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Onboarding' }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('linkProject', { goal: 'g1', project: 'onboard' }) })

    // Post check-in and publish draft from What happened feed
    fireEvent.change(screen.getByLabelText(en['checkIn.write']), { target: { value: 'Steady progress' } })
    fireEvent.click(screen.getByRole('button', { name: en['checkIn.post'] }))
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('checkIn', { goal: 'g1', health: 'risk', text: 'Steady progress', draft: false })
    })
    fireEvent.click(screen.getByRole('button', { name: en['checkIn.publish'] }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('publishCheckIn', { goal: 'g1', checkin: 'c2' }) })

    // Mark achieved via ⋯ menu
    fireEvent.click(screen.getByRole('button', { name: en.moreActions }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en.markAchieved }))
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('updateGoal', { id: 'g1', patch: { done: true } })
    })

    // Duplicate & delete goal via ⋯ menu
    fireEvent.click(screen.getByRole('button', { name: en.moreActions }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en.duplicate }))
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('createGoal', expect.objectContaining({ title: `Ship Orsus 2.0${en['duplicate.suffix']}` }))
    })
    await waitFor(() => { expect(screen.queryByRole('article', { name: en['peek.label'] })).toBeNull() })
    fireEvent.click(screen.getByRole('option', { name: /Ship Orsus 2\.0/ }))
    fireEvent.click(await screen.findByRole('button', { name: en.moreActions }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en.deleteEllipsis }))
    fireEvent.click(await screen.findByRole('button', { name: en.delete }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('deleteGoal', { id: 'g1' }) })
    fireEvent.click(await screen.findByRole('button', { name: en.undo }))
    await waitFor(() => { expect(undo).toHaveBeenCalled() })
  })

  it('supports J/K keyboard navigation on overview and detail page, Escape back to overview, and hides write controls in readOnly mode', async () => {
    setup(ready(goal(), goal({ id: 'g2', title: 'Second goal', endsAt: NOW + 60 * DAY })), { ok: true }, { readOnly: true })
    expect(screen.queryByRole('button', { name: new RegExp(en.newGoal) })).toBeNull()
    expect(document.querySelector(modalSelector)).toBeNull()
    const list = screen.getByRole('listbox', { name: en.panel })
    const rows = [...list.querySelectorAll<HTMLButtonElement>('[data-goal-row]')]
    rows[0]!.focus()
    fireEvent.keyDown(rows[0]!, { key: 'j' })
    expect(document.activeElement).toBe(rows[1])
    fireEvent.keyDown(rows[1]!, { key: 'k' })
    expect(document.activeElement).toBe(rows[0])
    fireEvent.click(rows[0]!)
    const detail = await screen.findByRole('article', { name: en['peek.label'] })
    expect(within(detail).getByText(en['readonly.banner'])).toBeTruthy()
    fireEvent.keyDown(window, { key: 'j' })
    expect(within(screen.getByRole('article', { name: en['peek.label'] })).getAllByText('Second goal').length).toBeGreaterThan(0)
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('article', { name: en['peek.label'] })).toBeNull() })
  })

  it('clamps KR current edits within [min(start, target), max(start, target)] and uses reactive aux.viewerId', async () => {
    const auxWithViewer: GoalsAux = { ...defaultAux, viewerId: 'sam' }
    const { run } = setup(
      ready(goal({ id: 'g1', owner: 'yuki' }), goal({ id: 'g2', title: 'Sam goal', owner: 'sam' })),
      { ok: true },
      { viewerId: undefined, useAux: sel => sel(auxWithViewer) },
    )

    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['filter.label']) }))
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: en['filter.mine'] }))
    expect(screen.getByRole('option', { name: /Sam goal/ })).toBeTruthy()
    expect(screen.queryByRole('option', { name: /Ship Orsus 2\.0/ })).toBeNull()

    fireEvent.click(screen.getByRole('option', { name: /Sam goal/ }))
    const detail = await screen.findByRole('article', { name: en['peek.label'] })
    const currentField = within(detail).getAllByLabelText(en['result.current'])[0]!
    currentField.textContent = '999'
    fireEvent.blur(currentField)
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('updateKeyResult', { goal: 'g2', kr: 'k1', patch: { current: 10 } })
    })

    const ownerPicker = within(detail).getAllByRole('button', { name: /Sam Park/ }).find(b => b.getAttribute('aria-haspopup') === 'listbox')!
    fireEvent.click(ownerPicker)
    fireEvent.click(await screen.findByRole('option', { name: en['owner.none'] }))
    await waitFor(() => {
      const ownerCleared: unknown = expect.objectContaining({ owner: null })
      expect(run).toHaveBeenCalledWith('updateGoal', expect.objectContaining({ id: 'g2', patch: ownerCleared }))
    })
  })

  it('offers New goal once in the header, launches bound agent sessions, and renders EntityRichText + force delete', async () => {
    const emptyView = setup({ status: 'ready', goals: [] })
    expect(within(document.querySelector('header')!).getAllByRole('button', { name: new RegExp(en.newGoal) })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: new RegExp(en.newGoal) })).toHaveLength(2)
    emptyView.unmount()

    const openGoalSession = vi.fn(async () => 'ses-goal-1')
    const agView = setup(
      ready(goal({ id: 'g-ag', title: 'Grow activation', owner: 'atlas' })),
      { ok: true },
      { openGoalSession },
    )
    fireEvent.click(screen.getByRole('option', { name: /Grow activation/ }))
    const detail = await screen.findByRole('article', { name: en['peek.label'] })
    fireEvent.click(within(detail).getByRole('button', { name: en.moreActions }))
    fireEvent.click(screen.getByRole('menuitem', { name: en['agentSession.advance'] }))
    await waitFor(() => {
      expect(openGoalSession).toHaveBeenCalledWith(expect.objectContaining({
        goalId: 'g-ag', title: 'Grow activation', agent: 'atlas',
      }))
    })
    fireEvent.click(within(detail).getByRole('button', { name: en.moreActions }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en['agentSession.open'] }))
    await waitFor(() => {
      expect(openGoalSession).toHaveBeenLastCalledWith(expect.objectContaining({
        goalId: 'g-ag', sessionId: 'ses-goal-1',
      }))
    })
    agView.unmount()

    const richGoal = goal({
      id: 'g-rich',
      title: 'Unified Goals',
      desc: 'Tracks [Orsus 2.0](orsus://project/launch) delivery',
      owner: 'atlas',
      people: ['atlas', 'sam'],
      projects: ['launch'],
      krs: [
        { id: 'kr-rate', name: 'Launch task rate', unit: '%', start: 0, current: 0.75, target: 1, progress: 0.75, auto: true, updatedAt: NOW },
      ],
      checkins: [
        { id: 'c-rich', who: 'atlas', health: 'on', text: 'Synced [Orsus 2.0](orsus://project/launch) today', at: NOW - 1000 },
      ],
    })
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: false, key: 'reason.in-use', bindings: ['Orsus 2.0'] })
      .mockResolvedValueOnce({ ok: true })
    const loadActivity = vi.fn(async () => [
      { id: 'act-1', actorId: 'atlas', text: 'Linked [Orsus 2.0](orsus://project/launch)', at: NOW - 500, pending: false },
    ])
    setup(ready(richGoal), { ok: true }, { run, loadActivity })

    expect(screen.getAllByText('75%').length).toBeGreaterThan(0)
    expect(screen.queryByText(/0\.75\s*\/\s*1%/)).toBeNull()
    expect(document.body.textContent).not.toContain('orsus://project/launch')

    fireEvent.click(screen.getByRole('option', { name: /Unified Goals/ }))
    const richDetail = await screen.findByRole('article', { name: en['peek.label'] })
    await waitFor(() => { expect(loadActivity).toHaveBeenCalled() })
    expect(richDetail.textContent).not.toContain('orsus://project/launch')
    expect(richDetail.textContent).toContain('Orsus 2.0')

    fireEvent.click(within(richDetail).getByRole('button', { name: en.moreActions }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en.deleteEllipsis }))
    fireEvent.click(await screen.findByRole('button', { name: en.delete }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('deleteGoal', { id: 'g-rich' }) })
    expect(await screen.findByText(t('delete.inUseTitle', { title: 'Unified Goals' }))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['delete.forceConfirm'] }))
    await waitFor(() => { expect(run).toHaveBeenLastCalledWith('deleteGoal', { id: 'g-rich' }, { force: true }) })
    expect(await screen.findByText(en['done.stoppedDeleted'])).toBeTruthy()
  })

  it('shows 0% for a goal with linked projects and no key results and portals New Goal into toolbarHost when embedded', () => {
    const zero = setup(ready(goal({ id: 'g-proj-only', title: 'Project backed goal', projects: ['launch', 'onboard'], krs: [] })))
    expect(screen.getAllByText('0%').length).toBeGreaterThan(0)
    zero.unmount()

    const host = document.createElement('div')
    document.body.append(host)
    try {
      setup(ready(goal({ id: 'g-embed', title: 'Embedded Goal' })), { ok: true, value: 'g-new' }, {
        embedded: true, toolbarHost: host,
      })
      expect(host.textContent).toContain(en.newGoal)
      expect(document.querySelector('header h1')).toBeNull()
    } finally {
      host.remove()
    }
  })

  it('edits side rail properties (description, health, owner, participants, due date) and returns via Goals breadcrumb', async () => {
    setup(ready(goal(), goal({ id: 'g2', title: 'Second goal' })), { ok: true })
    fireEvent.click(screen.getByRole('option', { name: /Ship Orsus 2\.0/ }))
    const detail = await screen.findByRole('article', { name: en['peek.label'] })

    fireEvent.click(within(detail).getByRole('button', { name: en.goalDesc }))
    const desc = within(detail).getByLabelText(en.goalDesc)
    fireEvent.change(desc, { target: { value: 'New direction' } })
    fireEvent.click(within(detail).getByRole('button', { name: en.save }))
    expect(await screen.findByText(en['done.desc'])).toBeTruthy()

    const healthValue = within(detail).getAllByRole('button', { name: new RegExp(en['health.risk']) }).find(button => button.hasAttribute('aria-haspopup'))
    fireEvent.click(healthValue as HTMLElement)
    fireEvent.click(await screen.findByRole('option', { name: new RegExp(en['health.off']) }))
    expect(await screen.findByText(t('done.health', { health: en['health.off'] }))).toBeTruthy()

    const picker = (name: RegExp) => within(detail).getAllByRole('button', { name }).find(button => button.getAttribute('aria-haspopup') === 'listbox') as HTMLElement
    fireEvent.click(picker(/Yuki Lin/))
    fireEvent.click(await screen.findByRole('option', { name: /Sam Park/ }))
    expect(await screen.findByText(t('done.owner', { name: 'Sam Park' }))).toBeTruthy()

    fireEvent.click(picker(/Atlas/))
    fireEvent.click(await screen.findByRole('option', { name: /Atlas/ }))
    expect(await screen.findByText(en['done.people'])).toBeTruthy()

    fireEvent.click(within(detail).getByRole('button', { name: / left/ }))
    const days = await screen.findAllByRole('gridcell')
    fireEvent.click(days[20] as HTMLElement)
    expect(await screen.findByText(/due/i, { selector: '[role="alert"] *, [role="alert"]' })).toBeTruthy()

    fireEvent.click(within(detail).getByRole('button', { name: en.backToGoals }))
    await waitFor(() => { expect(screen.queryByRole('article', { name: en['peek.label'] })).toBeNull() })
  })

  it('keeps 2,000-char Markdown off Overview cards, folds Goal detail description to 3 lines with Show more/less, and renders for <member> authorship', async () => {
    const header = '# Architecture Rollout\n\nLinked spec: [Orsus 2.0](orsus://project/launch) with **strict** checks and `p95` budget.\n\n- First milestone verified\n- Second milestone verified\n\n'
    const filler = 'Detailed rollout paragraph keeping background prose on the Goal detail page rather than cluttering Overview cards.\n\n'
    let md2000 = header
    while (md2000.length + filler.length <= 1990) md2000 += filler
    md2000 += 'Z'.repeat(2000 - md2000.length)
    expect(md2000).toHaveLength(2000)

    const longGoal = goal({
      id: 'g-2000',
      title: 'Long Markdown Goal',
      desc: md2000,
      by: 'atlas',
      agentAuthored: true,
      forMember: 'yuki',
      checkins: [{ id: 'ci-ag', who: 'atlas', agentAuthored: true, forMember: 'yuki', health: 'on', text: 'Reviewed orsus://project/launch', at: NOW - 1000 }],
    })
    setup(ready(longGoal))

    // Overview card shows 5 facts only — never the 2,000-char Markdown body
    const card = screen.getByRole('option', { name: /Long Markdown Goal/ })
    const cardArticle = card.parentElement as HTMLElement
    expect(cardArticle.textContent).not.toContain('Detailed rollout paragraph')
    expect(cardArticle.textContent).toContain('53%')

    // Detail page shows matching 53%, folded Markdown with EntityChip, Show more / Show less, and "for Yuki Lin"
    fireEvent.click(card)
    const detail = await screen.findByRole('article', { name: en['peek.label'] })
    expect(within(detail).getAllByText('53%').length).toBeGreaterThan(0)
    expect(detail.textContent).not.toContain('orsus://project/launch')
    expect(detail.querySelector('[data-folded="true"]')).not.toBeNull()

    fireEvent.click(within(detail).getByRole('button', { name: en['desc.showMore'] }))
    expect(detail.querySelector('[data-folded="true"]')).toBeNull()
    fireEvent.click(within(detail).getByRole('button', { name: en['desc.showLess'] }))
    expect(detail.querySelector('[data-folded="true"]')).not.toBeNull()

    expect(detail.textContent).toContain(t('forMember', { name: 'Yuki Lin' }))
  })
})

describe('goal address, access, duplication, CSV export, project picker, mention picker, and Chinese locale', () => {
  it('gives an opened goal its own address, so that a reload shows it again', async () => {
    window.location.hash = '#/projects/goals'
    setup(ready(goal()))
    fireEvent.click(screen.getByRole('option', { name: /Ship Orsus 2\.0/ }))
    const detail = await screen.findByRole('article', { name: en['peek.label'] })
    expect(window.location.hash).toBe(`#/projects/goals/${goal().id}`)
    fireEvent.click(within(detail).getByRole('button', { name: en.backToGoals }))
    expect(window.location.hash).toBe('#/projects/goals')
    window.location.hash = ''
  })

  it('opens the goal named by the address and follows later address changes', () => {
    window.location.hash = '#/projects/goals/g%201'
    setup(ready(goal({ id: 'g 1' }), goal({ id: 'g2', title: 'Second goal', desc: 'The second description.' })))
    expect(screen.getByText('Ship stable 2.0 by year end.')).toBeTruthy()
    window.location.hash = '#/projects/goals/g2'
    fireEvent(window, new HashChangeEvent('hashchange'))
    expect(screen.getByText('The second description.')).toBeTruthy()
    window.location.hash = ''
  })

  it('restores an archived goal and keeps only Open agent session in the menu once viewer mode activates', async () => {
    const restored = setup(ready(goal(), goal({ id: 'g-old', title: 'Past goal', archived: true })))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['group.archived']) }))
    fireEvent.click(screen.getByRole('option', { name: /Past goal/ }))
    const detail = await screen.findByRole('article', { name: en['peek.label'] })
    fireEvent.click(within(detail).getByRole('button', { name: en.moreActions }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.restore }))
    await waitFor(() => { expect(restored.run).toHaveBeenCalledWith('archiveGoal', expect.objectContaining({ id: 'g-old' })) })
    restored.unmount()

    let aux = defaultAux
    const shown = ready(goal())
    const props: GoalsProps = {
      t, useView: sel => sel(shown), useAux: sel => sel(aux), run: vi.fn(async () => ({ ok: true as const, value: 'x' })), reload: vi.fn(),
      nameOf: id => id, now: () => NOW, viewerId: 'yuki', openProject: vi.fn(), loadActivity: vi.fn(async () => []),
      openGoalSession: vi.fn(async () => 'ses-1'),
    }
    const view = render(<Goals {...props} />)
    fireEvent.click(screen.getByRole('option', { name: /Ship Orsus 2\.0/ }))
    const detail2 = await screen.findByRole('article', { name: en['peek.label'] })
    fireEvent.click(within(detail2).getByRole('button', { name: en.moreActions }))
    fireEvent.click(screen.getByRole('menuitem', { name: en['agentSession.advance'] }))
    await waitFor(() => { expect(props.openGoalSession).toHaveBeenCalledOnce() })
    aux = { ...defaultAux, viewerOnly: true }
    view.rerender(<Goals {...props} />)
    fireEvent.click(within(detail2).getByRole('button', { name: en.moreActions }))
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([en['agentSession.open']])
  })

  it('sends duplicated key results without current values, guards formula titles in CSV export, and handles Undo withdrawal', async () => {
    const measured = { current: 5, progress: 0.5, updatedAt: NOW - DAY }
    const dup = setup(ready(goal({
      krs: [
        { id: 'k1', name: 'Signups', unit: '', start: 0, target: 10, weight: 3, ...measured },
        { id: 'k2', name: 'Uptime', unit: '%', start: 1, target: 9, ...measured },
      ],
    })))
    fireEvent.click(screen.getByRole('option', { name: /Ship Orsus 2\.0/ }))
    fireEvent.click(screen.getByRole('button', { name: en.moreActions }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en.duplicate }))
    await waitFor(() => { expect(dup.run).toHaveBeenCalledOnce() })
    expect(dup.run).toHaveBeenCalledWith('createGoal', expect.objectContaining({
      keyResults: [
        { name: 'Signups', unit: '', start: 0, target: 10, weight: 3 },
        { name: 'Uptime', unit: '%', start: 1, target: 9 },
      ],
    }))
    dup.unmount()

    const written: Blob[] = []
    const original = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: (blob: Blob) => { written.push(blob); return 'blob:goals' } })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    try {
      setup(ready(goal({ title: '=1+1' })))
      fireEvent.click(screen.getByRole('button', { name: en.more }))
      fireEvent.click(await screen.findByRole('menuitem', { name: en.exportCsv }))
      const text = await new Promise((resolve) => {
        const reader = new FileReader()
        reader.onload = () => { resolve(reader.result) }
        reader.readAsText(written[0] as Blob)
      })
      expect(text).toContain('"\'=1+1"')
    } finally {
      if (original === undefined) Reflect.deleteProperty(URL, 'createObjectURL')
      else Object.defineProperty(URL, 'createObjectURL', original)
      click.mockRestore()
    }
  })

  it('creates and links a project from keyboard search and handles check-in @ mention picker keys', async () => {
    const { run } = setup(ready(goal()))
    fireEvent.click(screen.getByRole('option', { name: /Ship Orsus 2\.0/ }))
    const detail = await screen.findByRole('article', { name: en['peek.label'] })
    fireEvent.click(within(detail).getByRole('button', { name: en['projects.link'] }))
    const search = await screen.findByLabelText(en['projects.search'])

    fireEvent.change(search, { target: { value: '  Launchpad ' } })
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    expect(run).not.toHaveBeenCalled()
    fireEvent.keyDown(search, { key: 'Enter' })
    await waitFor(() => { expect(run).toHaveBeenCalledWith('linkProject', { goal: 'g1', project: 'g-new' }) })
    expect(run).toHaveBeenCalledWith('createProject', { name: 'Launchpad', lead: 'yuki' })

    const box = within(detail).getByLabelText<HTMLTextAreaElement>(en['checkIn.write'], { selector: 'textarea' })
    fireEvent.change(box, { target: { value: '@' } })
    fireEvent.keyDown(box, { key: 'ArrowDown' })
    fireEvent.keyDown(box, { key: 'Tab' })
    expect(box.value).toBe('[Sam Park](orsus://person/sam) ')
  })

  it('renders cleanly in Chinese (zh) across Overview and Goal detail page', async () => {
    setup(ready(goal(), goal({ id: 'g2', title: '提升留存率', confidence: 'on' })), { ok: true }, { t: tZh })
    expect(screen.getByText(zh['period.q4'])).toBeTruthy()
    expect(screen.getByRole('tab', { name: new RegExp(zh['tab.now']) })).toBeTruthy()
    expect(screen.getByText(zh['moved.title'])).toBeTruthy()
    expect(screen.getByText(zh['quickCheckIn.title'])).toBeTruthy()

    fireEvent.click(screen.getByRole('option', { name: /Ship Orsus 2\.0/ }))
    const detail = await screen.findByRole('article', { name: zh['peek.label'] })
    expect(within(detail).getByText(zh.results)).toBeTruthy()
    expect(within(detail).getByText(zh.whatHappened)).toBeTruthy()
    expect(within(detail).getByText(zh['projects.whatMoves'])).toBeTruthy()
  })

  it('keeps unassessed goals out of On track badges/filters/CSV, hides unrecorded Created by, and labels automatic KR readings Auto', async () => {
    const unassessed = goal({
      id: 'g-unassessed',
      title: 'Unassessed Goal',
      owner: 'yuki',
      confidence: undefined as never,
      by: undefined as never,
      checkins: [],
      krs: [{
        id: 'kr-auto',
        name: 'Automated tasks',
        unit: '%',
        start: 0,
        current: 50,
        target: 100,
        progress: 0.5,
        auto: true,
        updatedAt: NOW - 1000,
        updatedBy: 'yuki',
        history: [{ at: NOW - 1000, value: 50 }],
      }],
    })
    const assessedOn = goal({
      id: 'g-assessed',
      title: 'Assessed On Track',
      owner: 'sam',
      confidence: 'on',
      by: 'sam',
      checkins: [],
      krs: [],
    })
    delete (unassessed as { confidence?: unknown }).confidence
    delete (unassessed as { by?: unknown }).by

    const written: Blob[] = []
    const original = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: (blob: Blob) => { written.push(blob); return 'blob:goals' } })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    try {
      setup(ready(unassessed, assessedOn), { ok: true }, { loadActivity: vi.fn(async () => []) })

      // Overview "On track" filter counts only the 1 explicitly assessed goal and excludes the unassessed goal.
      fireEvent.click(screen.getByRole('button', { name: new RegExp(en['filter.label']) }))
      const onTrackOption = await screen.findByRole('menuitemradio', { name: new RegExp(en['filter.on']) })
      expect(onTrackOption.textContent).toContain('1')
      fireEvent.click(onTrackOption)
      expect(screen.getByRole('option', { name: /Assessed On Track/ })).toBeTruthy()
      expect(screen.queryByRole('option', { name: /Unassessed Goal/ })).toBeNull()

      // Clear filter, export CSV, and verify unassessed goal exports empty health instead of "on".
      fireEvent.click(screen.getByRole('button', { name: new RegExp(en['filter.label']) }))
      fireEvent.click(await screen.findByRole('menuitemradio', { name: new RegExp(en['filter.all']) }))
      fireEvent.click(screen.getByRole('button', { name: en.more }))
      fireEvent.click(await screen.findByRole('menuitem', { name: en.exportCsv }))
      const csvText = String(await new Promise((resolve) => {
        const reader = new FileReader()
        reader.onload = () => { resolve(reader.result) }
        reader.readAsText(written[0] as Blob)
      }))
      const unassessedLine = csvText.split('\n').find(line => line.includes('"Unassessed Goal"'))
      expect(unassessedLine).toBeDefined()
      expect(unassessedLine).toContain(',"","1"')
      expect(unassessedLine).not.toContain(',"on",')

      // Open unassessed goal detail: shows Unassessed badge, hides Created by, and attributes auto KR point to Auto.
      fireEvent.click(screen.getByRole('option', { name: /Unassessed Goal/ }))
      const detail = await screen.findByRole('article', { name: en['peek.label'] })
      const rail = within(detail).getByRole('complementary')
      expect(within(rail).getByText(en['health.unassessed'])).toBeTruthy()
      expect(within(rail).queryByText(en['health.on'])).toBeNull()
      expect(within(rail).queryByText(en.createdBy)).toBeNull()

      const feed = within(detail).getByText(en.whatHappened).closest('section') as HTMLElement
      expect(within(feed).getByText(en['result.auto'])).toBeTruthy()
      expect(within(feed).queryByText('Yuki Lin')).toBeNull()
    } finally {
      if (original === undefined) Reflect.deleteProperty(URL, 'createObjectURL')
      else Object.defineProperty(URL, 'createObjectURL', original)
      click.mockRestore()
    }
  })

  it('ignores Chinese IME composition keys on global shortcuts and re-shows dismissed key result validation errors', async () => {
    setup(ready(goal({ id: 'g1', title: 'Ship Orsus 2.0' })))
    fireEvent.keyDown(window, { key: 'n', keyCode: 229 })
    expect(screen.queryByLabelText(en.goalTitle)).toBeNull()

    fireEvent.click(screen.getByRole('option', { name: /Ship Orsus 2.0/ }))
    const detail = await screen.findByRole('article', { name: en['peek.label'] })
    fireEvent.keyDown(window, { key: 'Escape', keyCode: 229 })
    expect(screen.getByRole('article', { name: en['peek.label'] })).toBeTruthy()

    fireEvent.click(within(detail).getByRole('button', { name: en['result.addShort'] }))
    fireEvent.click(within(detail).getByRole('button', { name: en['result.add'] }))
    expect(within(detail).getByRole('alert')).toBeTruthy()
    fireEvent.click(within(detail).getByRole('button', { name: kit.en.dismissError }))
    expect(within(detail).queryByRole('alert')).toBeNull()
    fireEvent.click(within(detail).getByRole('button', { name: en['result.add'] }))
    expect(within(detail).getByRole('alert')).toBeTruthy()
  })
})
