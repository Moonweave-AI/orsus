// @vitest-environment jsdom
/** The Goals v7 page in its loading, error, empty, list, peek, dialog, and keyboard states. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { modalSelector } from '@moonweaveai/orsus-client-ui-primitives'
import { Goals, type GoalOutcome, type GoalRow, type GoalsAux, type GoalsProps, type GoalsView } from '../src/goals/Goals.tsx'
import { en } from '../src/goals/locales.ts'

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
  approvals: [
    { id: 'ap1', title: 'Approve goal update', goalId: 'g1', actorName: 'Atlas', actorId: 'atlas' },
  ],
}

const goal = (over: Partial<GoalRow> = {}): GoalRow => ({
  id: 'g1',
  title: 'Ship Orsus 2.0',
  desc: 'Ship stable 2.0 by year end.',
  owner: 'yuki',
  people: ['atlas', 'sam'],
  startsAt: NOW - 30 * DAY,
  endsAt: NOW + 45 * DAY,
  state: 'active',
  confidence: 'risk',
  projects: ['launch'],
  krs: [
    { id: 'k1', name: 'Signups', unit: '', start: 0, current: 5, target: 10, updatedAt: NOW - DAY, updatedBy: 'yuki' },
    { id: 'k2', name: 'Uptime', unit: '%', start: 90, current: 95, target: 99, auto: true, updatedAt: NOW - DAY },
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

describe('states and header', () => {
  it('shows loading, error with retry, and empty state with create dialog', () => {
    const loading = setup({ status: 'loading' })
    expect(screen.getAllByLabelText(en.loading).length).toBeGreaterThan(0)
    loading.unmount()

    const failed = setup({ status: 'error' })
    fireEvent.click(screen.getByText(en.retry))
    expect(failed.reload).toHaveBeenCalledOnce()
    failed.unmount()

    setup(ready())
    expect(screen.getByText(en.empty)).toBeTruthy()
    expect(screen.getByText(en['subtitle.empty'])).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: new RegExp(en.newGoal) })[0]!)
    expect(screen.getByLabelText(en.goalTitle)).toBeTruthy()
  })

  it('shows active/done subtitle, pending approval banner, flat rows, KRs, and Done/Archived groups', () => {
    setup(ready(
      goal(),
      goal({ id: 'g2', title: 'Settle pricing', state: 'achieved', confidence: 'on', krs: [], checkins: [] }),
      goal({ id: 'g3', title: 'Old goal', archived: true, krs: [], checkins: [] }),
      goal({ id: 'g4', title: 'Trashed', trashedAt: NOW }),
    ))
    expect(screen.getByText(t('subtitle', { active: 1, done: 1 }))).toBeTruthy()
    expect(screen.getByText('Approve goal update')).toBeTruthy()
    expect(screen.getByText('Ship Orsus 2.0')).toBeTruthy()
    expect(screen.queryByText('Trashed')).toBeNull()
    expect(screen.getByText('Signups')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['kr.moreOne'] }))
    expect(screen.getByText('Uptime')).toBeTruthy()
    expect(screen.queryByRole('complementary', { name: en['peek.label'] })).toBeNull()
    fireEvent.click(screen.getByText('Signups'))
    expect(screen.getByRole('complementary', { name: en['peek.label'] })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['kr.fewer'] }))

    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['group.done']) }))
    expect(screen.getByText('Settle pricing')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['group.archived']) }))
    expect(screen.getByText('Old goal')).toBeTruthy()
  })

  it('filters by search, health, mine, sort, exports CSV, and archives done goals', async () => {
    const { run } = setup(ready(
      goal(),
      goal({ id: 'g2', title: 'Lift activation', owner: 'sam', confidence: 'on', krs: [], checkins: [] }),
      goal({ id: 'g3', title: 'Done goal', state: 'achieved', krs: [], checkins: [] }),
    ))

    fireEvent.click(screen.getByRole('button', { name: en.search }))
    const search = screen.getByLabelText(en.search)
    fireEvent.change(search, { target: { value: 'activation' } })
    expect(screen.getByText('Lift activation')).toBeTruthy()
    expect(screen.queryByText('Ship Orsus 2.0')).toBeNull()
    fireEvent.change(search, { target: { value: '' } })
    fireEvent.blur(search)

    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['filter.label']) }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: new RegExp(en['filter.off']) }))
    expect(screen.getByText(en.emptyFiltered)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.clearFilter }))
    expect(screen.getByText('Ship Orsus 2.0')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['filter.label']) }))
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: en['filter.mine'] }))
    expect(screen.queryByText('Lift activation')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: en.more }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en.exportCsv }))
    expect(await screen.findByText(t('exportedCsv', { count: 3 }))).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: en.archiveAll }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('archiveGoal', { id: 'g3' }) })
  })
})

describe('create dialog and peek actions', () => {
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
      expect(run).toHaveBeenCalledWith('createGoal', expect.objectContaining({ title: 'Double WAU', owner: 'yuki' }))
      expect(run).toHaveBeenCalledWith('createKeyResult', expect.objectContaining({ goal: 'g-new', name: 'Active users', start: 0, target: 100 }))
    })
  })

  it.each([
    ['an entity record', { id: 'g-record' }, 'g-record'],
    ['a record without an id', { name: 'no id' }, undefined],
    ['no value', null, undefined],
  ])('adds the first key result to the goal identified by %s', async (_label, value, expectedGoal) => {
    const { run } = setup(ready(goal()), { ok: true, value })
    fireEvent.keyDown(window, { key: 'n' })
    fireEvent.change(screen.getByLabelText(en.goalTitle), { target: { value: 'Double WAU' } })
    fireEvent.change(screen.getByLabelText(en['result.name']), { target: { value: 'Active users' } })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en.create) }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('createGoal', expect.objectContaining({ title: 'Double WAU' })) })
    if (expectedGoal === undefined) {
      await waitFor(() => { expect(screen.queryByLabelText(en.goalTitle)).toBeNull() })
      expect(run).not.toHaveBeenCalledWith('createKeyResult', expect.anything())
    } else {
      await waitFor(() => {
        expect(run).toHaveBeenCalledWith('createKeyResult', expect.objectContaining({ goal: expectedGoal, name: 'Active users' }))
      })
    }
  })

  it('opens GoalPeek and runs KR, project, check-in, duplicate, archive, and delete actions', async () => {
    const undo = vi.fn(async (): Promise<GoalOutcome> => ({ ok: true }))
    const { run, openProject } = setup(ready(goal()), { ok: true, value: 'p-new', undo })

    fireEvent.click(screen.getByRole('button', { name: /Ship Orsus 2\.0/ }))
    expect(await screen.findByRole('complementary', { name: en['peek.label'] })).toBeTruthy()
    expect(await screen.findByText('Updated key result')).toBeTruthy()

    // Add KR
    fireEvent.click(screen.getByRole('button', { name: en['result.addShort'] }))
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

    // Open and unlink project
    fireEvent.click(screen.getByRole('button', { name: /^Orsus 2\.0/ }))
    expect(openProject).toHaveBeenCalledWith('launch')
    fireEvent.click(screen.getByRole('button', { name: t('projects.unlink', { name: 'Orsus 2.0' }) }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('linkProject', { goal: 'g1', project: 'launch', unlink: true }) })

    // Link existing project
    fireEvent.click(screen.getByRole('button', { name: en['projects.link'] }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Onboarding' }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('linkProject', { goal: 'g1', project: 'onboard' }) })

    // Post check-in, publish draft, delete check-in
    fireEvent.change(screen.getByLabelText(en['checkIn.write']), { target: { value: 'Steady progress' } })
    fireEvent.click(screen.getByRole('button', { name: en['checkIn.post'] }))
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('checkIn', { goal: 'g1', health: 'on', text: 'Steady progress', draft: false })
    })
    fireEvent.click(screen.getByRole('button', { name: t('checkIn.earlier', { count: 1 }) }))
    fireEvent.click(screen.getByRole('button', { name: en['checkIn.publish'] }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('publishCheckIn', { goal: 'g1', checkin: 'c2' }) })

    // Duplicate & delete goal via ⋯ menu
    fireEvent.click(screen.getByRole('button', { name: en.moreActions }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en.duplicate }))
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('createGoal', expect.objectContaining({ title: `Ship Orsus 2.0${en['duplicate.suffix']}` }))
    })
    fireEvent.click(screen.getByRole('button', { name: en.moreActions }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en.deleteEllipsis }))
    fireEvent.click(await screen.findByRole('button', { name: en.delete }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('deleteGoal', { id: 'g1' }) })
    fireEvent.click(await screen.findByRole('button', { name: en.undo }))
    await waitFor(() => { expect(undo).toHaveBeenCalled() })
  })

  it('supports J/K keyboard focus navigation, leaves no modal-layer match at rest, and hides write controls in readOnly mode', () => {
    setup(ready(goal(), goal({ id: 'g2', title: 'Second goal' })), { ok: true }, { readOnly: true })
    expect(screen.queryByRole('button', { name: new RegExp(en.newGoal) })).toBeNull()
    expect(document.querySelector(modalSelector)).toBeNull()
    const list = screen.getByRole('list', { name: en.panel })
    const rows = [...list.querySelectorAll<HTMLButtonElement>('[data-goal-row]')]
    rows[0]!.focus()
    fireEvent.keyDown(rows[0]!, { key: 'j' })
    expect(document.activeElement).toBe(rows[1])
    fireEvent.keyDown(rows[1]!, { key: 'k' })
    expect(document.activeElement).toBe(rows[0])
    fireEvent.click(rows[0]!)
    expect(screen.getByText(en['readonly.banner'])).toBeTruthy()
  })

  it('clamps KR current edits within [min(start, target), max(start, target)] and uses reactive aux.viewerId', async () => {
    const auxWithViewer: GoalsAux = { ...defaultAux, viewerId: 'sam' }
    const { run } = setup(
      ready(goal({ id: 'g1', owner: 'yuki' }), goal({ id: 'g2', title: 'Sam goal', owner: 'sam' })),
      { ok: true },
      { viewerId: undefined, useAux: sel => sel(auxWithViewer) },
    )

    // Mine filter uses aux.viewerId ('sam') when viewerId prop is omitted.
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['filter.label']) }))
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: en['filter.mine'] }))
    expect(screen.getByText('Sam goal')).toBeTruthy()
    expect(screen.queryByText('Ship Orsus 2.0')).toBeNull()

    // Open GoalPeek and edit KR current above target (10) -> clamped to 10.
    fireEvent.click(screen.getByRole('button', { name: /Sam goal/ }))
    const peek = await screen.findByRole('complementary', { name: en['peek.label'] })
    const currentField = within(peek).getAllByLabelText(en['result.current'])[0]!
    currentField.textContent = '999'
    fireEvent.blur(currentField)
    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('updateKeyResult', { goal: 'g2', kr: 'k1', patch: { current: 10 } })
    })

    // Clearing Owner sends owner: null (never owner: '').
    fireEvent.click(within(peek).getByRole('button', { name: /Sam Park/ }))
    fireEvent.click(await screen.findByRole('option', { name: en['owner.none'] }))
    await waitFor(() => {
      const ownerCleared: unknown = expect.objectContaining({ owner: null })
      expect(run).toHaveBeenCalledWith('updateGoal', expect.objectContaining({ id: 'g2', patch: ownerCleared }))
    })
  })

  it('shows no duplicate New goal button in empty state and launches bound agent sessions from GoalPeek', async () => {
    // 1. Empty state has only the single header New goal button
    const emptyView = setup({ status: 'ready', goals: [] })
    expect(screen.getAllByRole('button', { name: new RegExp(en.newGoal) })).toHaveLength(1)
    emptyView.unmount()

    // 2. GoalPeek launches Advance with agent -> transitions to Open agent session
    const openGoalSession = vi.fn(async () => 'ses-goal-1')
    setup(
      ready(goal({ id: 'g-ag', title: 'Grow activation', owner: 'atlas' })),
      { ok: true },
      { openGoalSession },
    )
    fireEvent.click(screen.getByRole('button', { name: /Grow activation/ }))
    const peek = await screen.findByRole('complementary', { name: en['peek.label'] })
    const advanceBtn = within(peek).getByRole('button', { name: en['agentSession.advance'] })
    fireEvent.click(advanceBtn)
    await waitFor(() => {
      expect(openGoalSession).toHaveBeenCalledWith(expect.objectContaining({
        goalId: 'g-ag',
        title: 'Grow activation',
        agent: 'atlas',
      }))
    })
    const openBtn = await within(peek).findByRole('button', { name: en['agentSession.open'] })
    fireEvent.click(openBtn)
    await waitFor(() => {
      expect(openGoalSession).toHaveBeenLastCalledWith(expect.objectContaining({
        goalId: 'g-ag',
        sessionId: 'ses-goal-1',
      }))
    })
  })

  it('places the Goal drawer ⋯ menu in PeekFrame top header bar (no Pin/Fullscreen), renders orsus:// links via EntityRichText, and handles in-use force delete', async () => {
    const richGoal = goal({
      id: 'g-rich',
      title: 'Unified Goals',
      desc: 'Tracks [Orsus 2.0](orsus://project/launch) delivery',
      owner: 'atlas',
      people: ['atlas', 'sam'],
      projects: ['launch'],
      krs: [
        { id: 'kr-rate', name: 'Launch task rate', unit: '%', start: 0, current: 0.75, target: 1, auto: true, updatedAt: NOW },
      ],
      checkins: [
        { id: 'c-rich', who: 'atlas', health: 'on', text: 'Synced [Orsus 2.0](orsus://project/launch) today', at: NOW - 1000 },
      ],
    })
    const auxWithAvatar: GoalsAux = {
      ...defaultAux,
      people: [
        { id: 'yuki', name: 'Yuki Lin', kind: 'human' },
        { id: 'sam', name: 'Sam Park', kind: 'human' },
        { id: 'atlas', name: 'Atlas', kind: 'agent', avatar: 'crown:coral' },
      ],
    }
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: false, key: 'reason.in-use', bindings: ['Orsus 2.0'] })
      .mockResolvedValueOnce({ ok: true })
    const loadActivity = vi.fn(async () => [
      { id: 'act-1', actorId: 'atlas', text: 'Linked [Orsus 2.0](orsus://project/launch)', at: NOW - 500, pending: false },
    ])
    setup(ready(richGoal), { ok: true }, { run, useAux: sel => sel(auxWithAvatar), loadActivity })

    // Task-rate KR formats cleanly as 75% (never 0.75 / 1%)
    expect(screen.getAllByText('75%').length).toBeGreaterThan(0)
    expect(screen.queryByText(/0\.75\s*\/\s*1%/)).toBeNull()
    // Footer last check-in renders EntityRichText without raw orsus:// syntax
    expect(document.body.textContent).not.toContain('orsus://project/launch')

    fireEvent.click(screen.getByRole('button', { name: /Unified Goals/ }))
    const peek = await screen.findByRole('complementary', { name: en['peek.label'] })
    await waitFor(() => { expect(loadActivity).toHaveBeenCalled() })

    // ⋯ More actions lives in the PeekFrame top header (sibling of Close), NOT inside the <h3> row
    const moreBtn = within(peek).getByRole('button', { name: en.moreActions })
    const closeBtn = within(peek).getByRole('button', { name: en.close })
    expect(moreBtn.closest('header')).toBe(closeBtn.closest('header'))
    expect(moreBtn.closest('h3')).toBeNull()
    expect(within(peek).queryByRole('button', { name: /Pin|Fullscreen/i })).toBeNull()

    // Check-in, description, and activity render via EntityRichText without raw markdown orsus:// URLs
    expect(peek.textContent).not.toContain('orsus://project/launch')
    expect(peek.textContent).toContain('Orsus 2.0')

    // Delete goal hitting in-use shows bindings and retries with { force: true }
    fireEvent.click(moreBtn)
    fireEvent.click(await screen.findByRole('menuitem', { name: en.deleteEllipsis }))
    fireEvent.click(await screen.findByRole('button', { name: en.delete }))
    await waitFor(() => { expect(run).toHaveBeenCalledWith('deleteGoal', { id: 'g-rich' }) })
    expect(await screen.findByText(t('delete.inUseTitle', { title: 'Unified Goals' }))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['delete.forceConfirm'] }))
    await waitFor(() => { expect(run).toHaveBeenLastCalledWith('deleteGoal', { id: 'g-rich' }, { force: true }) })
  })

  it('shows honest linked-project task progress rollup when a goal has projects and no manual KRs', () => {
    const projectOnlyGoal = goal({
      id: 'g-proj-only',
      title: 'Project backed goal',
      projects: ['launch', 'onboard'],
      krs: [],
    })
    setup(ready(projectOnlyGoal))
    // launch: 3/5, onboard: 2/2 -> total 5/7 = 71%
    expect(screen.getByText('71%')).toBeTruthy()
  })

  it('omits standalone PageHeader and portals New Goal into toolbarHost when embedded', () => {
    const host = document.createElement('div')
    document.body.append(host)
    try {
      setup(ready(goal({ id: 'g-embed', title: 'Embedded Goal' })), { ok: true, value: 'g-new' }, {
        embedded: true,
        toolbarHost: host,
      })
      expect(host.textContent).toContain(en.newGoal)
      expect(document.querySelector('header h1')).toBeNull()
    } finally {
      host.remove()
    }
  })
})
