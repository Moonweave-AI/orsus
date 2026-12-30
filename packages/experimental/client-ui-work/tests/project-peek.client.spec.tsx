// @vitest-environment jsdom
/**
 * Projects overview (Table, Timeline, Board), full Project page (`#/projects/project/<id>`),
 * narrow drawer container reuse, client-computed task-completion progress curve, milestones,
 * Next up tasks, linked goals/automations/runs/pages, loading/empty/error/read-only states, and en/zh copy.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { ProjectsContainer } from '../src/client/containers.tsx'
import { apply, inject, PROJECTS_PANEL } from '../src/client/index.ts'
import { en, zh } from '../src/client/locales.ts'
import { ProjectPeek } from '../src/client/projects/ProjectPeek.tsx'
import { WorkProvider, buildModel } from '../src/client/projects/model.tsx'
import { computeProjectProgressCurve, projectHueOf, summarizeProject } from '../src/client/projects/project-helpers.ts'
import { containerProps, milestone, project, stateOf, t, task, TODAY } from './support.client.ts'

afterEach(() => {
  cleanup()
  localStorage.clear()
  window.history.replaceState(null, '', window.location.pathname + window.location.search)
})

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const applied = (value: unknown = null) => ({ ok: true, value, id: 'a1', patches: [] })
const id = (value: string): never => value as never
const tZh = makeTranslate(zh)

describe('Projects overview (Timeline, Table, Board) and full Project page', () => {
  function mountProjects(extraKinds: Record<string, unknown> = {}) {
    let focusProjectListener: ((projectId: string) => void) | undefined
    const props = containerProps({
      project: ready([
        project({
          id: id('launch'),
          name: 'Launch Q2',
          lead: 'atlas',
          members: ['alice', 'atlas'],
          health: 'risk',
          due: TODAY + 10,
          description: 'See [Release Plan](orsus://doc/doc-5) for launch criteria',
        }),
        project({
          id: id('kb'),
          name: 'Knowledge Base',
          lead: 'alice',
          members: ['alice'],
          health: 'on',
          due: TODAY + 20,
          goalId: 'g-docs',
        }),
        project({
          id: id('done-p'),
          name: 'Server Migration',
          lead: 'alice',
          members: ['alice'],
          health: 'on',
          due: TODAY - 2,
        }),
      ]),
      task: ready([
        task({
          id: id('CAN-1'),
          title: 'Ship landing page',
          status: 'done',
          project: 'launch',
          assignee: 'alice',
          start: TODAY - 6,
          due: TODAY - 2,
        }),
        task({
          id: id('CAN-2'),
          title: 'Polish docs',
          status: 'progress',
          project: 'launch',
          assignee: 'atlas',
          start: TODAY - 2,
          due: TODAY + 14,
          subs: [{ title: 'Outline', done: true }, { title: 'Review', done: false }],
        }),
        task({
          id: id('CAN-6'),
          title: 'Smoke test installer',
          status: 'todo',
          project: 'launch',
          assignee: 'alice',
          start: TODAY + 5,
          due: TODAY + 9,
          blocked: true,
          blockedBy: ['CAN-2'],
        }),
        task({ id: id('CAN-3'), title: 'Dropped scope', status: 'canceled', project: 'launch', assignee: 'alice' }),
        task({ id: id('CAN-4'), title: 'Archived task', status: 'todo', archived: true, project: 'launch', assignee: 'alice' }),
        task({ id: id('CAN-5'), title: 'Trashed task', status: 'todo', trashed: true, project: 'launch', assignee: 'alice' }),
        task({
          id: id('CAN-7'),
          title: 'Cut over DNS',
          status: 'done',
          project: 'done-p',
          assignee: 'alice',
          start: TODAY - 8,
          due: TODAY - 3,
        }),
      ]),
      goal: ready([
        { id: 'g-q2', rev: 1, title: 'Q2 Growth Target', projects: ['launch'] },
        { id: 'g-docs', rev: 1, title: 'Self-Serve Docs', projects: [] },
      ]) as never,
      label: ready([]),
      view: ready([]),
      milestone: ready([
        milestone({ id: id('m0'), project: 'launch', title: 'Alpha cut', at: TODAY - 3 }),
        milestone({ id: id('m1'), project: 'launch', title: 'GA Cut', at: TODAY + 5 }),
      ]),
      person: ready([
        { id: 'alice', rev: 1, kind: 'human', name: 'Alice', status: 'active', self: true, online: true },
        { id: 'atlas', rev: 1, kind: 'agent', name: 'Atlas', status: 'active', avatar: 'orb:#2563eb' },
      ]),
      run: ready([
        {
          id: 'r-done',
          rev: 1,
          agent: 'atlas',
          title: 'Landing run',
          task: 'CAN-1',
          project: 'launch',
          session: 'ses-1',
          sessionTitle: 'Landing session',
          status: 'done',
          startedAt: (TODAY - 4) * 86_400_000,
          result: { endedAt: (TODAY - 3) * 86_400_000 },
        },
        {
          id: 'r-live',
          rev: 1,
          agent: 'atlas',
          title: 'Docs run',
          task: 'CAN-2',
          project: 'launch',
          session: 'ses-2',
          sessionTitle: 'Writing release notes',
          status: 'running',
          startedAt: TODAY * 86_400_000,
        },
      ]),
      schedule: ready([
        { id: 'sc-1', rev: 1, title: 'Daily launch check', owner: 'atlas', every: 'day 09:00', project: 'launch', paused: false },
      ]) as never,
      automation: ready([
        { id: 'au-1', rev: 1, title: 'Run smoke tests on PR', owner: 'atlas', trigger: 'pull_request', project: 'launch', on: true },
      ]) as never,
      doc: ready([
        { id: 'doc-5', rev: 1, title: 'Release Plan', project: 'launch', shares: [{ person: 'atlas', role: 'view' }] },
      ]),
      ...extraKinds,
    } as never)
    props.act.mockResolvedValue(applied())
    const openDoc = vi.fn()
    const openTaskSession = vi.fn()
    const view = render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <ProjectsContainer
          {...props}
          openDoc={openDoc}
          openTaskSession={openTaskSession}
          onFocusProject={(listener) => {
            focusProjectListener = listener
            return () => { focusProjectListener = undefined }
          }}
        />
      </kit.LabToastContext.Provider>,
    )
    return { props, view, openDoc, openTaskSession, triggerFocusProject: (pid: string) => { focusProjectListener?.(pid) } }
  }

  it('renders Timeline by default with Active/Planned/Finished groups, late summary, steps, zoom, and switches to Table and Board', () => {
    mountProjects()
    fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))

    // Timeline is default and groups projects into Active (Launch Q2), Planned (Knowledge Base), Finished (Server Migration).
    expect(screen.getByRole('button', { name: 'Timeline' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('Active')).toBeTruthy()
    expect(screen.getByText('Planned')).toBeTruthy()
    expect(screen.getByText('Finished')).toBeTruthy()
    expect(screen.getByText('1 of 1 is late')).toBeTruthy()

    // First active project with dated tasks expands its steps automatically (CAN-2 50% subtask share, CAN-6 blocked).
    expect(screen.getByText('Polish docs')).toBeTruthy()
    expect(screen.getByText('50%')).toBeTruthy()
    expect(screen.getByText('Blocked')).toBeTruthy()
    // A blocked step without progress is marked blocked and draws no filled share.
    const blockedBar = screen.getByRole('button', { name: /^Smoke test installer, / })
    expect(blockedBar.getAttribute('data-blocked')).toBe('true')
    expect(blockedBar.querySelector('i')).toBeNull()

    // Toggle step expansion off and back on, and toggle Weeks/Months zoom.
    fireEvent.click(screen.getByRole('button', { name: 'Hide steps of Launch Q2' }))
    expect(screen.queryByText('Polish docs')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show steps of Launch Q2' }))
    expect(screen.getByText('Polish docs')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Months' }))
    expect(screen.getByRole('button', { name: 'Weeks' })).toBeTruthy()

    // Collapse and re-expand Active group.
    const activeToggle = screen.getByText('Active').closest('button') as HTMLElement
    fireEvent.click(activeToggle)
    expect(activeToggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(activeToggle)
    expect(activeToggle.getAttribute('aria-expanded')).toBe('true')

    // Switch to Table view: shows bi-directional linked Goals, one percent figure with 7-day change, and AvatarStack.
    fireEvent.click(screen.getByRole('button', { name: 'Table' }))
    expect(screen.getByText('Q2 Growth Target')).toBeTruthy()
    expect(screen.getByText('Self-Serve Docs')).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: 'Launch Q2' }).getAttribute('aria-valuenow')).toBe('33')
    expect(screen.getByRole('img', { name: 'Up 33% in 7 days' })).toBeTruthy()
    expect(screen.queryByText('1 of 3 done')).toBeNull()
    expect(screen.queryByText('1 task done')).toBeNull()
    expect(screen.queryByText(/Done on /)).toBeNull()

    // AvatarStack shows state dot on agents and none on people.
    const agents = [...document.querySelectorAll('[role="group"] [data-k="agent"]')]
    expect(agents.length).toBeGreaterThan(0)
    for (const agent of agents) expect(agent.querySelector(':scope > i[data-act]')).not.toBeNull()
    const people = [...document.querySelectorAll('[role="group"] [data-kind="human"]')]
    expect(people.length).toBeGreaterThan(0)
    for (const person of people) expect(person.querySelector('[data-status]')).toBeNull()

    // Switch to Board view: Active, Planned, and Finished columns with project cards.
    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    const activeCol = screen.getByRole('region', { name: 'Active' })
    expect(within(activeCol).getAllByText('33%').length).toBeGreaterThan(0)
    expect(within(activeCol).getByRole('img', { name: 'Up 33% in 7 days' })).toBeTruthy()
    expect(within(activeCol).getByText(/GA Cut/)).toBeTruthy()
    expect(within(activeCol).queryByText('1 of 3 done')).toBeNull()
    expect(screen.getByRole('region', { name: 'Planned' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Finished' })).toBeTruthy()
  })

  it('filters and searches projects with / shortcut and clears filters from the empty result', () => {
    mountProjects()
    fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))

    // Press '/' to focus project search and filter down to Knowledge Base.
    fireEvent.keyDown(window, { key: '/' })
    const search = screen.getByLabelText('Search projects')
    fireEvent.change(search, { target: { value: 'Knowledge' } })
    expect(screen.queryByRole('button', { name: 'Launch Q2' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Knowledge Base' })).toBeTruthy()

    // Non-matching search shows filtered EmptyState with Clear filters.
    fireEvent.change(search, { target: { value: 'nonexistent-xyz' } })
    expect(screen.getByText('No projects match')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(screen.getByRole('button', { name: 'Launch Q2' })).toBeTruthy()

    // Filter picker by Health -> At risk.
    fireEvent.click(screen.getByRole('button', { name: /^Filter/ }))
    fireEvent.click(screen.getByRole('option', { name: /At risk/ }))
    expect(screen.getByRole('button', { name: 'Launch Q2' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Knowledge Base' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(screen.getByRole('button', { name: 'Knowledge Base' })).toBeTruthy()
  })

  it('opens the full Project page with progress curve, milestones, Next up, automations, runs, pages, and editable fields', async () => {
    const { props, openDoc, openTaskSession } = mountProjects()
    fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))

    // Clicking Launch Q2 opens the full Project page in place (no external OverlayPanel drawer).
    fireEvent.click(screen.getByRole('button', { name: 'Launch Q2' }))
    const page = await screen.findByRole('region', { name: 'Launch Q2' })
    expect(document.querySelector('[data-peek]')).toBeNull()
    expect(within(page).getByRole('complementary', { name: 'Project details' })).toBeTruthy()
    const body = within(page)

    // Breadcrumb trail in header shows Projects > Launch Q2.
    expect(within(screen.getByRole('navigation', { name: 'Projects' })).getByText('Launch Q2')).toBeTruthy()

    // Description renders orsus:// via EntityRichText (no raw orsus:// text).
    expect(body.getAllByText('Release Plan').length).toBeGreaterThan(0)
    expect(page.textContent).not.toContain('orsus://doc/')

    // Top progress figure renders with ChangeChip, TrendChart (0%, 50%, 100% scale), SplitBar by state, and RankBars of top finishers.
    expect(body.getByRole('figure', { name: 'Progress of Launch Q2 against its plan' })).toBeTruthy()
    expect(body.getByRole('img', { name: 'Up 33% in 7 days' })).toBeTruthy()
    expect(body.getByText('0%')).toBeTruthy()
    expect(body.getByText('50%')).toBeTruthy()
    expect(body.getByText('100%')).toBeTruthy()
    const splitBar = body.getByRole('figure', { name: 'Tasks by state' })
    expect(within(splitBar).getByText('Done')).toBeTruthy()
    expect(within(splitBar).getByText('In progress')).toBeTruthy()
    expect(within(splitBar).getByText('Todo')).toBeTruthy()
    const rankBars = body.getByRole('list', { name: 'Finished most' })
    expect(within(rankBars).getByText('Alice')).toBeTruthy()

    // Milestones stepper shows Alpha cut and GA Cut.
    expect(body.getByText('Alpha cut')).toBeTruthy()
    expect(body.getByText('GA Cut')).toBeTruthy()

    // Next up lists active tasks only (CAN-1, CAN-2, CAN-6), shows "Blocks 1" on CAN-2, and excludes canceled/archived/trashed.
    expect(body.getByText('CAN-1')).toBeTruthy()
    expect(body.getByText('CAN-2')).toBeTruthy()
    expect(body.getByText('CAN-6')).toBeTruthy()
    expect(body.getByText('Blocks 1')).toBeTruthy()
    expect(body.queryByText('CAN-3')).toBeNull()
    expect(body.queryByText('CAN-4')).toBeNull()
    expect(body.queryByText('CAN-5')).toBeNull()

    // Sidebar shows Working on it (Atlas), Linked Automations (schedule + automation), Recent runs, and Pages.
    expect(body.getByText('Daily launch check')).toBeTruthy()
    expect(body.getByText('Run smoke tests on PR')).toBeTruthy()
    expect(body.getAllByText('Writing release notes').length).toBeGreaterThan(0)
    fireEvent.click(body.getByRole('button', { name: 'Release Plan' }))
    expect(openDoc).toHaveBeenCalledWith('doc-5')

    // Clicking a recent run opens its linked session without creating a replacement.
    fireEvent.click(body.getByRole('button', { name: /Landing session/ }))
    expect(openTaskSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'ses-1', createIfMissing: false }))

    // Sidebar Target date renders only the single due date, not an invented "<start> to <due>" range.
    const targetDateBtn = body.getByRole('button', { name: /Target date/ })
    expect(targetDateBtn.textContent).not.toContain(' to ')

    // Linked goal selector updates project goalId bi-directionally.
    fireEvent.click(body.getByRole('button', { name: /Linked goal · Q2 Growth Target/ }))
    fireEvent.click(screen.getByRole('option', { name: 'Self-Serve Docs' }))
    await waitFor(() => {
      expect(props.act).toHaveBeenCalledWith('updateProject', { id: 'launch', patch: { goalId: 'g-docs' } }, undefined)
    })

    // Lead PersonPicker updates project lead.
    fireEvent.click(body.getByRole('button', { name: /Lead · Atlas/ }))
    fireEvent.click(screen.getByRole('option', { name: /Alice/ }))
    await waitFor(() => {
      expect(props.act).toHaveBeenCalledWith('updateProject', { id: 'launch', patch: { lead: 'alice' } }, undefined)
    })

    // Prev / Next project stepping in the header toolbar cycles projects.
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(await screen.findByRole('region', { name: 'Knowledge Base' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
    expect(await screen.findByRole('region', { name: 'Launch Q2' })).toBeTruthy()

    // "View project tasks" jumps to the Tasks tab filtered to this project.
    fireEvent.click(within(screen.getByRole('region', { name: 'Launch Q2' })).getByRole('button', { name: 'View project tasks' }))
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Tasks/ }).getAttribute('aria-selected')).toBe('true')
    })
  })

  it('opens exact Project page via onFocusProject and opens Task Peek when clicking a project task', async () => {
    const { triggerFocusProject } = mountProjects()
    triggerFocusProject('kb')
    const kbPage = await screen.findByRole('region', { name: 'Knowledge Base' })
    expect(within(kbPage).getByText('No active tasks in this project yet.')).toBeTruthy()

    triggerFocusProject('launch')
    const launchPage = await screen.findByRole('region', { name: 'Launch Q2' })
    fireEvent.click(within(launchPage).getByText('Polish docs'))
    const taskDrawer = await screen.findByRole('complementary', { name: 'Task details' })
    expect(within(taskDrawer).getByText(/(^|· )CAN-2$/)).toBeTruthy()
  })

  it('handles loading, error with retry, empty projects, viewer read-only permissions, narrow drawer reuse, and Chinese copy', () => {
    // 1. Loading skeleton on Projects tab
    const loadingProps = containerProps({
      project: { items: [], status: 'loading' },
      task: ready([]),
      label: ready([]),
      view: ready([]),
      milestone: ready([]),
    })
    const view = render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <ProjectsContainer {...loadingProps} initialTab="projects" />
      </kit.LabToastContext.Provider>,
    )
    expect(screen.getByRole('status', { name: 'Loading' }).getAttribute('aria-busy')).toBe('true')

    // 2. Error state with Retry on Projects tab
    const errProps = containerProps({
      project: { items: [], status: 'error' },
      task: ready([]),
      label: ready([]),
      view: ready([]),
      milestone: ready([]),
    })
    view.rerender(
      <kit.LabToastContext.Provider value={() => undefined}>
        <ProjectsContainer {...errProps} initialTab="projects" />
      </kit.LabToastContext.Provider>,
    )
    expect(screen.getByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(errProps.refetch).toHaveBeenCalledTimes(1)

    // 3. Empty state on Projects tab
    const emptyProps = containerProps({
      project: ready([]),
      task: ready([]),
      label: ready([]),
      view: ready([]),
      milestone: ready([]),
    })
    view.rerender(
      <kit.LabToastContext.Provider value={() => undefined}>
        <ProjectsContainer {...emptyProps} initialTab="projects" />
      </kit.LabToastContext.Provider>,
    )
    const emptyTitle = screen.getByRole('heading', { name: 'No projects yet' })
    expect(emptyTitle).toBeTruthy()
    expect(screen.getByText(en['empty.projects.desc'])).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'New project' })).toHaveLength(2)

    // 4. Guest viewer (no edit permission) on Project page and Chinese locale rendering
    const zhProps = {
      ...containerProps({
        project: ready([project({ id: id('launch'), name: '2.0 发布', health: 'risk', lead: 'alice', members: ['alice'] })]),
        task: ready([
          task({ id: id('CAN-1'), title: '登录修复', status: 'done', project: 'launch', due: TODAY - 1 }),
          task({ id: id('CAN-2'), title: '发布说明', status: 'progress', project: 'launch', due: TODAY + 2 }),
        ]),
        label: ready([]),
        view: ready([]),
        milestone: ready([]),
        person: ready([{ id: 'alice', kind: 'human', name: 'Alice', self: true, spaceRole: 'guest' }]),
      }),
      t: tZh,
      locale: 'zh-CN',
    }
    view.rerender(
      <kit.LabToastContext.Provider value={() => undefined}>
        <ProjectsContainer {...zhProps} initialTab="projects" />
      </kit.LabToastContext.Provider>,
    )
    expect(screen.getByRole('button', { name: '时间线' })).toBeTruthy()
    expect(screen.getAllByText('进行中').length).toBeGreaterThan(0)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '新建项目' }).disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: '2.0 发布' }))
    const zhPage = screen.getByRole('region', { name: '2.0 发布' })
    expect(within(zhPage).getByText('接下来')).toBeTruthy()
    expect(within(zhPage).getByRole<HTMLButtonElement>('button', { name: /状态/ }).disabled).toBe(true)
    expect(within(zhPage).getByRole<HTMLButtonElement>('button', { name: /目标日期/ }).disabled).toBe(true)
    expect(within(zhPage).getByRole<HTMLButtonElement>('button', { name: /关联目标/ }).disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '新建任务' }).disabled).toBe(true)

    // 5. Same ProjectPeek component rendered in mode="drawer" narrow container
    cleanup()
    const model = buildModel(
      stateOf({
        project: ready([project({ id: id('launch'), name: 'Drawer Project' })]),
        task: ready([]),
        label: ready([]),
        view: ready([]),
        milestone: ready([]),
      }),
      TODAY,
      vi.fn() as never,
      t,
      'en',
      { activity: vi.fn(async () => ({ ok: true as const, value: { items: [], nextCursor: null } })), undo: vi.fn() as never },
    )
    const drawerProj = model.projects[0]
    if (drawerProj === undefined) throw new Error('expected project')
    const onClose = vi.fn()
    render(
      <kit.LabToastContext.Provider value={() => undefined}>
        <WorkProvider model={model}>
          <div style={{ width: 390 }}>
            <ProjectPeek
              mode="drawer"
              project={drawerProj}
              tasks={model.tasks}
              onClose={onClose}
              onNav={vi.fn()}
              onViewTasks={vi.fn()}
              onOpenTask={vi.fn()}
              onEdit={vi.fn()}
              onMilestones={vi.fn()}
            />
          </div>
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    expect(screen.getAllByText('Drawer Project').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: /^Close/ }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('computes deterministic progress curves from real finished task times and ensures en/zh dictionary parity', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
    const model = buildModel(
      stateOf({
        project: ready([project({ id: id('launch'), name: 'Launch', due: TODAY + 10, hue: 'var(--dsw-cat-orange)' })]),
        task: ready([
          task({ id: id('CAN-1'), status: 'done', project: 'launch', start: TODAY - 10, due: TODAY - 6 }),
          task({ id: id('CAN-2'), status: 'done', project: 'launch', start: TODAY - 5, due: TODAY + 2 }),
          task({ id: id('CAN-3'), status: 'todo', project: 'launch', start: TODAY + 1, due: TODAY + 8 }),
        ]),
        label: ready([]),
        view: ready([]),
        milestone: ready([]),
      }),
      TODAY,
      vi.fn() as never,
      t,
      'en',
      { activity: vi.fn(async () => ({ ok: true as const, value: { items: [], nextCursor: null } })), undo: vi.fn() as never },
    )
    const proj = model.projects[0]
    if (proj === undefined) throw new Error('expected project')
    expect(projectHueOf(proj)).toBe('orange')
    const summary = summarizeProject(proj, {
      tasks: model.tasks,
      milestones: [],
      runs: [],
      approvals: [],
      personOf: () => undefined,
      personName: () => '',
      fmt: d => `D${d}`,
      today: TODAY,
      t,
    })
    // Due dates and creation dates are no evidence of finished work, so without runs there is no curve.
    const unverifiedCurve = computeProjectProgressCurve(summary, [], TODAY, d => `D${d}`, t)
    expect(unverifiedCurve.points).toEqual([])
    expect(unverifiedCurve.forecast).toBeUndefined()

    // Verified run completion timestamps plot exact cumulative completion points.
    const verifiedRuns = [
      { id: 'r1', agent: 'atlas', title: ['R1', 'R1'] as [string, string], task: 'CAN-1', status: 'done' as const, startedAt: (TODAY - 7) * 86_400_000, result: { endedAt: (TODAY - 6) * 86_400_000 } },
      { id: 'r2', agent: 'atlas', title: ['R2', 'R2'] as [string, string], task: 'CAN-2', status: 'done' as const, startedAt: (TODAY - 3) * 86_400_000, result: { endedAt: (TODAY - 2) * 86_400_000 } },
    ]
    const curve = computeProjectProgressCurve(summary, verifiedRuns, TODAY, d => `D${d}`, t)
    // Start (-10: 0/3), CAN-1 (-6: 1/3), CAN-2 (-2: 2/3), Today (0: 2/3)
    expect(curve.points.map(pt => Math.round(pt.y * 100))).toEqual([0, 33, 67, 67])
    expect(curve.plan[0]?.y).toBe(0)
    expect(curve.plan[1]?.y).toBe(1)
    expect(curve.forecast).toBeDefined()

    // The stored completion time dates a task a person finished, and wins over the end of an earlier run.
    const dated = summary.activeTasks.map(item => item.id === 'CAN-1' ? { ...item, completedAt: (TODAY - 4) * 86_400_000 + 43_200_000 }
      : item.id === 'CAN-2' ? { ...item, completedAt: (TODAY - 1) * 86_400_000 + 43_200_000 } : item)
    const storedCurve = computeProjectProgressCurve({ ...summary, activeTasks: dated }, verifiedRuns.slice(0, 1), TODAY, d => `D${d}`, t)
    expect(storedCurve.points.map(pt => pt.text)).toEqual(['D-10: 0%', 'D-4: 33%', 'D-1: 67%', 'Today: 67%'])

    // Human-finished project with 2 tasks and no run timestamps reports "All 2 tasks done".
    const finishedProj = { ...proj, due: TODAY - 5 }
    const humanDoneSummary = summarizeProject(finishedProj, {
      tasks: model.tasks.slice(0, 2),
      milestones: [],
      runs: [],
      approvals: [],
      personOf: () => undefined,
      personName: () => '',
      fmt: d => `D${d}`,
      today: TODAY,
      t,
    })
    expect(humanDoneSummary.statusLine).toBe('All 2 tasks done')
  })

  it('exposes uiWorkOpenProject in client entry', async () => {
    const ctx = new Context()
    const registered: { slot: { name: string; inject?: () => Record<string, unknown> } }[] = []
    ctx.provide('slots', {
      inject: (_name: string, callback: () => unknown) => callback(),
      register: (slot: never) => { registered.push({ slot }); return () => {} },
    })
    ctx.provide('locale', { register: () => () => {}, bind: () => t, getLocale: () => ({ active: 'en' }), subscribe: () => () => {} })
    ctx.provide('breadcrumbs', { register: () => () => {} })
    const selectPanel = vi.fn()
    ctx.provide('layout', { selectPanel })
    const state = stateOf({})
    ctx.provide('workspaceStore', {
      getSnapshot: () => state, subscribe: () => () => {},
      load: vi.fn(async () => {}), refetch: vi.fn(async () => {}), act: vi.fn(async () => ({ ok: true })),
      activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })), undo: vi.fn(async () => ({ ok: true })),
    })
    await ctx.plugin({ inject, apply }).await()

    const injected = registered.find(entry => entry.slot.name === 'main')?.slot.inject?.() as {
      onFocusProject(listener: (id: string) => void): () => void
    }
    const opened: string[] = []
    const unsub = injected.onFocusProject((projectId) => { opened.push(projectId) })

    expect(ctx.uiWorkOpenProject?.('launch')).toBe(true)
    expect(selectPanel).toHaveBeenCalledWith(PROJECTS_PANEL)
    expect(opened).toEqual(['launch'])
    expect(window.location.hash).toBe('#/projects/project/launch')
    unsub()
    await ctx.fiber.dispose()
  })
})
