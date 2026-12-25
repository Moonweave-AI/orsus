// @vitest-environment jsdom
/** Polymorphic entity adapters (`task`, `project`, `milestone`, `run`, `block`, `schedule`, `automation`) and WORK_TASK_PEEK. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import {
  EntityRegistryService,
  EntityRouterService,
} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import type { PeekId } from '@moonweaveai/orsus-client-ui-layout/client'
import { apply, CALENDAR_PANEL, inject, PROJECTS_PANEL, WORK_TASK_PEEK } from '../src/client/index.ts'
import { WorkTaskPeekContainer } from '../src/client/containers.tsx'
import { registerWorkEntityAdapters } from '../src/client/entity-adapters.tsx'
import { block, containerProps, milestone, project, stateOf, t, task, TODAY } from './support.client.ts'

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', window.location.pathname + window.location.search)
})

function createTestEntitySurface() {
  const registry = new EntityRegistryService()
  const router = new EntityRouterService(registry)
  return { registry, router }
}

describe('work polymorphic entity adapters and WORK_TASK_PEEK', () => {
  async function mountWithEntities() {
    const ctx = new Context()
    const { registry, router } = createTestEntitySurface()
    const selectPanel = vi.fn()
    const openPeek = vi.fn(() => true)
    const closePeek = vi.fn(() => true)
    const registeredPeeks = new Map<
      string,
      { crumbs(id: PeekId): { getSnapshot(): readonly { label: string }[] }; expand(id: PeekId): void }
    >()
    const registeredSlots: Array<{ readonly slot: { name: string; key?: string }; readonly component: unknown }> = []

    const state = stateOf({
      task: {
        status: 'ready',
        items: [
          task({
            id: 'CAN-42' as never,
            title: 'Ship polymorphic surface',
            status: 'progress',
            prio: 2,
            assignee: 'p-ada',
            project: 'proj-alpha',
            due: TODAY + 3,
            desc: 'Wire Tier 1/2/3 entity adapters across all work kinds.',
            subs: [
              { title: 'Task adapter', done: true },
              { title: 'Project adapter', done: false },
            ],
          }),
          task({ id: 'CAN-43' as never, title: 'Finished work', status: 'done', project: 'proj-alpha' }),
          task({ id: 'CAN-44' as never, title: 'Removed task', status: 'todo', project: 'proj-alpha', trashed: true }),
        ],
      },
      project: {
        status: 'ready',
        items: [
          project({ id: 'proj-alpha' as never, name: 'Alpha Release', health: 'risk', due: TODAY + 14 }),
        ],
      },
      milestone: {
        status: 'ready',
        items: [
          milestone({ id: 'ms-1' as never, project: 'proj-alpha', title: 'RC1 Cut', at: TODAY + 5 }),
        ],
      },
      run: {
        status: 'ready',
        items: [
          { id: 'run-1', rev: 1, agent: 'p-ada', title: 'Audit work adapters', task: 'CAN-42', session: 'ses-work-7', status: 'running', startedAt: 1_700_000_000_000 },
        ],
      },
      block: {
        status: 'ready',
        items: [
          block({ id: 'blk-1' as never, title: 'Deep work sprint', day: TODAY, from: 9.5, to: 11, kind: 'focus', state: 'running' }),
        ],
      },
      person: {
        status: 'ready',
        items: [
          { id: 'p-ada', rev: 1, kind: 'agent', name: 'Ada', status: 'active' },
        ],
      },
    } as never)

    // Attach schedule & automation kinds onto state.kinds directly (not in narrow helper type).
    const rawKinds = state.kinds as Record<string, unknown>
    rawKinds['schedule'] = {
      status: 'ready',
      refreshing: false,
      byId: new Map(),
      items: [{ id: 'sch-1', rev: 1, title: 'Weekly triage', owner: 'p-ada', every: 'Mon 09:00', paused: false, instruction: 'Review backlog' }],
    }
    rawKinds['automation'] = {
      status: 'ready',
      refreshing: false,
      byId: new Map(),
      items: [{ id: 'auto-1', rev: 1, title: 'Auto-assign PRs', owner: 'p-ada', trigger: 'pr.opened', on: true, instruction: 'Route to owner' }],
    }

    const store = {
      getSnapshot: () => state,
      subscribe: vi.fn(() => () => {}),
      load: vi.fn(async () => {}),
      refetch: vi.fn(async () => {}),
      act: vi.fn(async () => ({ ok: true })),
      activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })),
      undo: vi.fn(async () => ({ ok: true })),
    }

    ctx.provide('slots', {
      inject: (_name: string, callback: () => unknown) => callback(),
      register: (slot: never, component: unknown) => {
        registeredSlots.push({ slot, component })
        return () => {}
      },
      entries: () => [],
    })
    ctx.provide('locale', { register: () => () => {}, bind: () => t, getLocale: () => ({ active: 'en' }), subscribe: () => () => {} })
    ctx.provide('breadcrumbs', { register: () => () => {} })
    ctx.provide('layout', { selectPanel })
    ctx.provide('sidePeek', {
      open: openPeek,
      close: closePeek,
      register: (kind: string, def: { crumbs(id: PeekId): { getSnapshot(): readonly { label: string }[] }; expand(id: PeekId): void }) => {
        registeredPeeks.set(kind, def)
        return () => { registeredPeeks.delete(kind) }
      },
    })
    ctx.provide('workspaceStore', store)
    ctx.provide('entityRegistry', registry)
    ctx.provide('entityRouter', router)

    await ctx.plugin({ inject, apply }).await()
    return { ctx, registry, router, selectPanel, openPeek, closePeek, registeredPeeks, registeredSlots }
  }

  it('registers all seven work kinds with clean Tier 1/2/3 snapshots, search, and peek/main navigation', async () => {
    const { registry, router, selectPanel, openPeek, registeredPeeks } = await mountWithEntities()

    expect(registry.listKinds()).toEqual(['automation', 'block', 'milestone', 'project', 'run', 'schedule', 'task'])

    // Task Tier 1 snapshot
    const taskSnap = registry.readSnapshot({ kind: 'task', id: 'CAN-42' })
    expect(taskSnap).toMatchObject({
      status: 'ready',
      kind: 'task',
      id: 'CAN-42',
      title: 'Ship polymorphic surface',
      badge: 'CAN-42',
      statusTone: 'info',
    })
    expect(taskSnap.subtitle).toContain('In progress')
    expect(taskSnap.subtitle).toContain('Ada')

    // Trashed task reports deleted status
    expect(registry.readSnapshot({ kind: 'task', id: 'CAN-44' }).status).toBe('deleted')

    // Task Tier 2 hover & Tier 3 embed custom renderers
    const taskAdapter = registry.getAdapter('task')!
    const openSpy = vi.fn()
    const { rerender } = render(<>{taskAdapter.renderHover?.({ ref: { kind: 'task', id: 'CAN-42' }, snapshot: taskSnap, open: openSpy })}</>)
    expect(screen.getByText('Ship polymorphic surface')).toBeTruthy()
    expect(screen.getByText('High')).toBeTruthy()
    expect(screen.getByText('Ada')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Peek' }))
    expect(openSpy).toHaveBeenCalledWith('peek')

    rerender(<>{taskAdapter.renderEmbed?.({ ref: { kind: 'task', id: 'CAN-42' }, snapshot: taskSnap, open: openSpy })}</>)
    expect(screen.getByText('1/2 subtasks')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(openSpy).toHaveBeenCalledWith('main')

    // Task open in peek mode routes to WORK_TASK_PEEK; main mode routes to PROJECTS_PANEL
    router.open({ kind: 'task', id: 'CAN-42' }, 'peek')
    expect(openPeek).toHaveBeenCalledWith({ kind: WORK_TASK_PEEK, id: 'CAN-42' })
    router.open({ kind: 'task', id: 'CAN-42' }, 'main')
    expect(selectPanel).toHaveBeenCalledWith(PROJECTS_PANEL)

    // WORK_TASK_PEEK crumbs & expand
    const peekDef = registeredPeeks.get(WORK_TASK_PEEK)
    expect(peekDef).toBeDefined()
    expect(peekDef?.crumbs('CAN-42' as PeekId).getSnapshot().map(c => c.label)).toEqual([
      'Projects & tasks',
      'CAN-42 · Ship polymorphic surface',
    ])
    selectPanel.mockClear()
    peekDef?.expand('CAN-42' as PeekId)
    expect(selectPanel).toHaveBeenCalledWith(PROJECTS_PANEL)

    // Project snapshot & Tier 3 embed
    const projSnap = registry.readSnapshot({ kind: 'project', id: 'proj-alpha' })
    expect(projSnap).toMatchObject({
      status: 'ready',
      kind: 'project',
      title: 'Alpha Release',
      badge: 'At risk',
      statusTone: 'warning',
    })
    expect(projSnap.subtitle).toContain('1 of 2 done')
    const projAdapter = registry.getAdapter('project')!
    rerender(<>{projAdapter.renderEmbed?.({ ref: { kind: 'project', id: 'proj-alpha' }, snapshot: projSnap, open: openSpy })}</>)
    expect(screen.getByText('Alpha Release')).toBeTruthy()

    // Milestone, run, block, schedule, automation snapshots (all human titles)
    expect(registry.readSnapshot({ kind: 'milestone', id: 'ms-1' })).toMatchObject({ status: 'ready', title: 'RC1 Cut' })
    expect(registry.readSnapshot({ kind: 'run', id: 'run-1' })).toMatchObject({ status: 'ready', title: 'Audit work adapters', statusTone: 'info' })
    expect(registry.readSnapshot({ kind: 'block', id: 'blk-1' })).toMatchObject({ status: 'ready', title: 'Deep work sprint', badge: 'Focus' })
    expect(registry.readSnapshot({ kind: 'schedule', id: 'sch-1' })).toMatchObject({ status: 'ready', title: 'Weekly triage', statusTone: 'success' })
    expect(registry.readSnapshot({ kind: 'automation', id: 'auto-1' })).toMatchObject({ status: 'ready', title: 'Auto-assign PRs', statusTone: 'success' })

    // Missing entity falls back to localized label, never raw opaque ID
    expect(registry.readSnapshot({ kind: 'schedule', id: 'sch-unknown-uuid' }).title).toBe('Schedule')

    // Search matching CAN-* and title
    const byKey = await registry.search('CAN-42')
    expect(byKey.some(item => item.kind === 'task' && item.id === 'CAN-42')).toBe(true)
    const byProject = await registry.search('alpha')
    expect(byProject.some(item => item.kind === 'project' && item.id === 'proj-alpha')).toBe(true)

    // Block opens calendar
    selectPanel.mockClear()
    router.open({ kind: 'block', id: 'blk-1' }, 'peek')
    expect(selectPanel).toHaveBeenCalledWith(CALENDAR_PANEL)
  })

  it('renders WorkTaskPeekContainer for an existing task and shows localized empty notice when missing', () => {
    const props = containerProps({
      task: { status: 'ready', items: [task({ id: 'CAN-1' as never, title: 'Write copy' })] },
      project: { status: 'ready', items: [project()] },
      label: { status: 'ready', items: [] },
      milestone: { status: 'ready', items: [] },
      person: { status: 'ready', items: [] },
    })
    const { rerender } = render(<WorkTaskPeekContainer {...props} id={'CAN-1' as PeekId} />)
    expect(screen.getByText('Write copy')).toBeTruthy()
    // Embedded shell SidePeek omits duplicate PeekFrame header / Close / Pin / Fullscreen buttons (P1-19).
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Pin|Full screen/i })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    const labels = screen.getAllByRole('menuitem').map(item => item.textContent ?? '')
    expect(labels.some(text => text.includes('Duplicate'))).toBe(true)
    expect(labels.some(text => text.includes('Copy link'))).toBe(true)
    expect(labels.some(text => text.includes('Start agent run'))).toBe(false)
    expect(labels.some(text => text.includes('Open details'))).toBe(false)
    expect(labels.some(text => text.includes('Status'))).toBe(false)

    rerender(<WorkTaskPeekContainer {...props} id={'CAN-999' as PeekId} />)
    expect(screen.getByText('This task could not be found or was removed.')).toBeTruthy()
  })

  it('opens Projects or closes the peek from the missing-task view', () => {
    const props = containerProps({
      task: { status: 'ready', items: [] },
      project: { status: 'ready', items: [] },
      label: { status: 'ready', items: [] },
      milestone: { status: 'ready', items: [] },
      person: { status: 'ready', items: [] },
    })
    const openProjects = vi.fn()
    const closePeek = vi.fn()
    render(<WorkTaskPeekContainer {...props} openProjects={openProjects} closePeek={closePeek} id={'CAN-999' as PeekId} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open projects' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(openProjects).toHaveBeenCalledTimes(1)
    expect(closePeek).toHaveBeenCalledTimes(1)
  })

  it('offers a retry when the task could not be loaded', () => {
    const props = containerProps({ task: { status: 'error', items: [] } })
    render(<WorkTaskPeekContainer {...props} id={'CAN-1' as PeekId} />)
    expect(screen.getByRole('alert').textContent).toContain('Could not load this task')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(props.refetch).toHaveBeenCalledTimes(1)
  })

  it('steps to neighbouring tasks and applies a label from the side peek', async () => {
    const openTaskPeek = vi.fn()
    const props = containerProps({
      task: { status: 'ready', items: [task({ id: 'CAN-1' as never, labels: [] }), task({ id: 'CAN-2' as never }), task({ id: 'CAN-3' as never })] },
      project: { status: 'ready', items: [project()] },
      label: { status: 'ready', items: [{ id: 'bug', rev: 1, name: 'Bug', color: 'var(--dsw-cat-rose)' }] },
      milestone: { status: 'ready', items: [] },
      person: { status: 'ready', items: [] },
    } as never)
    props.act.mockResolvedValue({ ok: true, value: {}, id: 'a', patches: [] })
    render(<WorkTaskPeekContainer {...props} openTaskPeek={openTaskPeek} id={'CAN-1' as PeekId} />)
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(openTaskPeek.mock.calls.map((call: unknown[]) => call[0])).toEqual(['CAN-3', 'CAN-2'])
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Labels/ }))
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /Bug/ }))
    await waitFor(() => { expect(props.act).toHaveBeenCalledWith('updateTask', { id: 'CAN-1', patch: { labels: ['bug'] } }, undefined) })
  })

  it('renders orsus:// links via non-interactive EntityRichText in hover and embed excerpts and excludes canceled tasks from project totals', () => {
    const freshSnap = stateOf({
      task: {
        status: 'ready',
        items: [
          task({ id: 'CAN-42' as never, title: 'Ship polymorphic surface', status: 'progress', prio: 3, project: 'proj-alpha', desc: 'See [Spec Doc](orsus://doc/doc-9) before launch' }),
          task({ id: 'CAN-43' as never, title: 'Done work', status: 'done', project: 'proj-alpha' }),
          task({ id: 'CAN-99' as never, title: 'Canceled work', status: 'canceled', project: 'proj-alpha' }),
          task({ id: 'CAN-100' as never, title: 'Archived work', status: 'todo', archived: true, project: 'proj-alpha' }),
        ],
      },
      project: {
        status: 'ready',
        items: [
          project({ id: 'proj-alpha' as never, name: 'Alpha Release', description: 'Tracks [Roadmap](orsus://doc/doc-10)' }),
        ],
      },
      person: { status: 'ready', items: [] },
    })
    const localRegistry = new EntityRegistryService()
    registerWorkEntityAdapters({
      store: { getSnapshot: () => freshSnap, load: vi.fn(async () => undefined), subscribe: () => () => {} } as never,
      entityRegistry: localRegistry,
      t,
      getLocale: () => 'en',
      openTaskPeek: () => false,
      focusTask: () => {},
      focusProject: () => {},
      openProjects: () => {},
      openCalendar: () => {},
      openAutomations: () => {},
      openSession: () => {},
    })
    const taskSnap = localRegistry.readSnapshot({ kind: 'task', id: 'CAN-42' })
    const taskAdapter = localRegistry.getAdapter('task')!
    const { container, rerender } = render(<>{taskAdapter.renderHover?.({ ref: { kind: 'task', id: 'CAN-42' }, snapshot: taskSnap, open: vi.fn() })}</>)
    expect(container.textContent).toContain('Spec Doc')
    expect(container.textContent).not.toContain('orsus://doc/')
    expect(container.querySelector('a[href^="orsus://"]')).toBeNull()

    rerender(<>{taskAdapter.renderEmbed?.({ ref: { kind: 'task', id: 'CAN-42' }, snapshot: taskSnap, open: vi.fn() })}</>)
    expect(container.textContent).toContain('Spec Doc')
    expect(container.textContent).not.toContain('orsus://doc/')

    const projSnap = localRegistry.readSnapshot({ kind: 'project', id: 'proj-alpha' })
    expect(projSnap.subtitle).toContain('1 of 2 done')
    const projAdapter = localRegistry.getAdapter('project')!
    rerender(<>{projAdapter.renderEmbed?.({ ref: { kind: 'project', id: 'proj-alpha' }, snapshot: projSnap, open: vi.fn() })}</>)
    expect(container.textContent).toContain('Roadmap')
    expect(container.textContent).not.toContain('orsus://doc/')
  })

  it('answers a batch after loading, and calls an unknown row missing only for a loaded kind or a batch', async () => {
    const snapshot = stateOf({ task: { status: 'idle', items: [task({ id: 'CAN-1' as never, title: 'Write copy' })] } })
    const load = vi.fn(async () => undefined)
    const localRegistry = new EntityRegistryService()
    registerWorkEntityAdapters({
      store: { getSnapshot: () => snapshot, load } as never,
      entityRegistry: localRegistry,
      t,
      getLocale: () => 'en',
      openTaskPeek: () => false,
      focusTask: () => {},
      focusProject: () => {},
      openProjects: () => {},
      openCalendar: () => {},
      openAutomations: () => {},
      openSession: () => {},
    })
    const adapter = localRegistry.getAdapter('task')!
    expect(typeof adapter.subscribe).toBe('undefined')
    expect(adapter.peek!('CAN-9')).toBeUndefined()
    const batch = await adapter.fetchBatch!(['CAN-1', 'CAN-9'])
    expect(load.mock.calls).toEqual([['task'], ['project'], ['person']])
    expect(batch.get('CAN-1')).toMatchObject({ status: 'ready', title: 'Write copy' })
    expect(batch.get('CAN-9')).toMatchObject({ status: 'missing', title: t('entity.task') })
    for (const kind of ['project', 'milestone', 'run', 'block', 'automation'] as const) {
      const rows = await localRegistry.getAdapter(kind)!.fetchBatch!(['gone'])
      expect(rows.get('gone')).toMatchObject({ status: 'missing', kind, title: t(`entity.${kind}`) })
    }
  })
})
