// @vitest-environment jsdom
/** Task previews and Work paths name records only for the Space and viewer that can read them. */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/dsh-client-store'
import type { ProjectObjectiveId, ProjectTeamId } from '@moonweaveai/dsh-space/types'
import type { SpaceScreen, TeamWorkbenchSelection } from '../src/client/store-types.ts'
import { readSpaceTaskPeekId, spaceTask, spaceTaskCrumbs, spaceTaskPeekId } from '../src/client/task-peek.ts'
import { workBreadcrumbs } from '../src/client/work-breadcrumbs.ts'
import { createProjectLinkReader } from '../src/client/project-links.ts'
import { SpaceProjectLinks, useProjectLinks } from '../src/client/SpaceProjectLinks.tsx'
import { SpaceTaskPeekBody, type SpaceTaskPeekBodyProps } from '../src/client/SpaceTaskPeekBody.tsx'
import { projectForceOption } from '../src/client/project-force-graph.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

afterEach(cleanup)

const target = { spaceId: 's1', actorId: 'p1', taskId: 'task', tab: 'overview' as const }
const t = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])

function screenOf(patch: Partial<SpaceScreen> = {}, selection?: Partial<TeamWorkbenchSelection>): SpaceScreen {
  return {
    spaceId: 's1', actorId: 'p1', error: null, status: 'ready',
    ...(selection === undefined ? {} : { teamWorkbenches: { [JSON.stringify(['s1', 'p1'])]: selection } }),
    snapshot: {
      space: { id: 's1' },
      pages: [{ id: 'task', kind: 'task', lifecycle: 'active', title: 'Check totals' }],
      projects: [{ projectId: 'other', title: 'Other', taskIds: ['task'] }, { projectId: 'main', title: 'Main', taskIds: ['task'] }],
      taskRelations: [{ taskPageId: 'task', primaryProjectId: 'main' }],
    },
    ...patch,
  } as unknown as SpaceScreen
}

describe('task preview identity', () => {
  it('round-trips the Space, viewer, task and opening view', () => {
    expect(readSpaceTaskPeekId(spaceTaskPeekId(target))).toEqual(target)
    expect(readSpaceTaskPeekId(spaceTaskPeekId({ ...target, actorId: null, tab: 'execution' })))
      .toMatchObject({ actorId: null, tab: 'execution' })
  })

  it('withholds a task after its access, Space, viewer or lifecycle changes', () => {
    expect(spaceTask(screenOf(), target)?.page.title).toBe('Check totals')
    for (const patch of [{ accessStale: true }, { spaceId: 's2' }, { actorId: 'p2' }, { snapshot: null }] as Partial<SpaceScreen>[]) {
      expect(spaceTask(screenOf(patch), target)).toBeUndefined()
    }
    expect(spaceTask(screenOf(), { ...target, taskId: 'missing' })).toBeUndefined()
  })

  it('names the primary project in a stable heading and empties it when access ends', () => {
    const source = createSnapshotStore(screenOf())
    const crumbs = spaceTaskCrumbs(source, spaceTaskPeekId(target), t)
    const first = crumbs.getSnapshot()
    expect(first.map(crumb => crumb.label)).toEqual(['Team features', 'Projects & tasks', 'Main', 'Check totals'])
    source.set(screenOf())
    expect(crumbs.getSnapshot()).toBe(first)
    source.set(screenOf({ accessStale: true }))
    expect(crumbs.getSnapshot()).toEqual([])
  })
})

describe('Work breadcrumbs', () => {
  it('derives each level from the retained selection and climbs back through it', () => {
    const source = createSnapshotStore(screenOf({}, { mode: 'projects', projectId: 'main', taskId: 'task' }))
    const select = vi.fn<(changes: Partial<TeamWorkbenchSelection>) => void>()
    const path = workBreadcrumbs({ screen: source, t, subscribeLocale: () => () => {}, select })
    const labels = () => path.source.getSnapshot().map(crumb => crumb.label)
    expect(labels()).toEqual(['Team features', 'Projects & tasks', 'Projects', 'Main', 'Check totals'])
    for (const crumb of path.source.getSnapshot()) void crumb.select?.()
    expect(select.mock.calls.map(([changes]) => changes)).toEqual([
      { projectId: null, taskId: null, trash: false }, { mode: 'projects', projectId: null, taskId: null }, { taskId: null },
    ])
    source.set(screenOf({}, { mode: 'tasks', trash: true, taskId: null }))
    expect(labels()).toEqual(['Team features', 'Projects & tasks', 'Trash'])
    source.set(screenOf({ accessStale: true }, { mode: 'projects', projectId: 'main', taskId: 'task' }))
    expect(labels()).toEqual(['Team features', 'Projects & tasks', 'Projects'])
    source.set(screenOf({ spaceId: null }))
    expect(labels()).toEqual([])
    path.dispose()
  })
})

describe('Space task preview body', () => {
  function mount(patch: Partial<SpaceScreen>) {
    const state = screenOf(patch)
    const reportTaskPeek = vi.fn(() => () => {})
    const props = { id: spaceTaskPeekId(target), t, closePeek: vi.fn(), reportTaskPeek,
      useSpace: <T,>(select: (value: SpaceScreen) => T): T => select(state) }
    const view = render(<SpaceTaskPeekBody {...props as object as SpaceTaskPeekBodyProps} />)
    return { view, reportTaskPeek }
  }

  it('stays pending while access is unconfirmed and shows nothing from the task to another viewer', () => {
    const pending = mount({ accessStale: true })
    expect(pending.view.container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(pending.reportTaskPeek).toHaveBeenCalledOnce()
    pending.view.unmount()
    mount({ actorId: 'p2' })
    expect(screen.getByRole('status').textContent).toBe(en['work.task.unavailable'])
    expect(screen.queryByText('Check totals')).toBeNull()
  })
})

describe('project links', () => {
  const ok = <T,>(value: T) => ({ ok: true as const, value })

  it('reports absent, refused and readable providers independently', async () => {
    const signal = new AbortController().signal
    await expect(createProjectLinkReader(() => undefined, () => undefined)(signal))
      .resolves.toEqual({ teams: { state: 'absent' }, objectives: { state: 'absent' } })
    const chart = { getChart: async () => ok({ circles: [{ id: 'c1', name: 'Research' }, { id: 'c2', name: 'Old', archivedAt: 1 }] }) }
    const goals = { getTree: async () => ok({ roots: [{ id: 'o1', title: 'Grow', children: [{ id: 'o2', title: 'Hire', children: [] }] }] }) }
    await expect(createProjectLinkReader(() => chart, () => goals)(signal)).resolves.toEqual({
      teams: { state: 'ready', items: [{ id: 'c1', label: 'Research' }] },
      objectives: { state: 'ready', items: [{ id: 'o1', label: 'Grow' }, { id: 'o2', label: 'Hire' }] },
    })
    const refused = { getChart: async () => ({ ok: false as const, error: { code: 'x/forbidden', message: 'Refused', details: {} } }) }
    const broken = { getTree: async () => { throw new Error('Offline') } }
    await expect(createProjectLinkReader(() => refused, () => broken)(signal)).resolves.toEqual({
      teams: { state: 'failed', message: 'Refused' }, objectives: { state: 'failed', message: 'Offline' },
    })
  })

  it('withdraws choices as soon as the viewer identity changes', async () => {
    const load = vi.fn(async () => ({ teams: { state: 'absent' as const }, objectives: { state: 'absent' as const } }))
    const hook = renderHook(({ identity }) => useProjectLinks(load, identity), { initialProps: { identity: 'a' } })
    await waitFor(() => { expect(hook.result.current.links).toBeDefined() })
    hook.rerender({ identity: 'b' })
    expect(hook.result.current.links).toBeUndefined()
    await waitFor(() => { expect(hook.result.current.links).toBeDefined() })
    act(() => { hook.result.current.retry() })
    await waitFor(() => { expect(load).toHaveBeenCalledTimes(3) })
  })

  it('keeps unreadable stored links removable and offers a retry for refused providers', () => {
    const onChange = vi.fn()
    const retry = vi.fn()
    render(<SpaceProjectLinks t={t} retry={retry} disabled={false} onChange={onChange}
      teamId={'gone' as ProjectTeamId} objectiveIds={['old' as ProjectObjectiveId]}
      links={{ teams: { state: 'ready', items: [{ id: 'c1' as ProjectTeamId, label: 'Research' }] },
        objectives: { state: 'failed', message: 'Refused' } }} />)
    const team = screen.getByRole('combobox')
    expect(screen.getByRole('option', { name: 'Unavailable (gone)' })).toBeTruthy()
    fireEvent.change(team, { target: { value: 'c1' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Unavailable (old)' }))
    expect(onChange.mock.calls).toEqual([[{ teamId: 'c1' }], [{ objectiveIds: [] }]])
    fireEvent.click(screen.getByRole('button', { name: en['editor.retry'] }))
    expect(retry).toHaveBeenCalledOnce()
  })
})

describe('force network edge labels', () => {
  it('draws relationship names only after they are requested', () => {
    const model = { nodes: [], edges: [{ id: 'e', source: 'a', target: 'b', kind: 'DEPENDS_ON', label: 'Depends on' }] }
    const palette = { foreground: '#000', secondary: '#111', background: '#fff', border: '#222', accent: '#333', warning: '#444',
      phases: ['#555'], fontFamily: 'sans-serif' }
    const labels = (shown: boolean) => projectForceOption(model, palette, true, t, new Set(), shown).series[0]?.edgeLabel
    expect(labels(false)?.show).toBe(false)
    const formatter = labels(true)?.formatter
    const text: unknown = typeof formatter === 'function' ? formatter({ dataIndex: 0 } as Parameters<typeof formatter>[0]) : formatter
    expect(text).toBe('Depends on')
  })
})
