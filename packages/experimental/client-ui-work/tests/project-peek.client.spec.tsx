// @vitest-environment jsdom
/**
 * ProjectPeek detail drawer, bi-directional Goal linking on ProjectCards & ProjectPeek,
 * active-task counts via isActiveWorkTask, PersonPicker / AvatarStack, and Goals -> ProjectPeek deep-link routing.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import { lab } from '@moonweaveai/orsus-client-ui-primitives'
import { ProjectsContainer } from '../src/client/containers.tsx'
import { apply, inject, PROJECTS_PANEL } from '../src/client/index.ts'
import { containerProps, milestone, project, stateOf, t, task, TODAY } from './support.client.ts'

afterEach(() => { cleanup(); localStorage.clear() })

const ready = <T,>(items: readonly T[]) => ({ items, status: 'ready' as const })
const applied = (value: unknown = null) => ({ ok: true, value, id: 'a1', patches: [] })
const id = (value: string): never => value as never

describe('ProjectPeek, bi-directional Goals, active task counts, and deep links (P1-12, P1-14, P1-16)', () => {
  function mountProjects() {
    let focusProjectListener: ((projectId: string) => void) | undefined
    const props = containerProps({
      project: ready([
        project({
          id: id('launch'),
          name: 'Launch Q2',
          lead: 'atlas',
          members: ['alice', 'atlas'],
          description: 'See [Release Plan](orsus://doc/doc-5) for launch criteria',
        }),
        project({
          id: id('kb'),
          name: 'Knowledge Base',
          lead: 'alice',
          members: ['alice'],
          goalId: 'g-docs',
        }),
      ]),
      task: ready([
        task({ id: id('CAN-1'), title: 'Ship landing page', status: 'done', project: 'launch', assignee: 'alice' }),
        task({ id: id('CAN-2'), title: 'Polish docs', status: 'progress', project: 'launch', assignee: 'atlas' }),
        task({ id: id('CAN-3'), title: 'Dropped scope', status: 'canceled', project: 'launch', assignee: 'alice' }),
        task({ id: id('CAN-4'), title: 'Archived task', status: 'todo', archived: true, project: 'launch', assignee: 'alice' }),
        task({ id: id('CAN-5'), title: 'Trashed task', status: 'todo', trashed: true, project: 'launch', assignee: 'alice' }),
      ]),
      goal: ready([
        { id: 'g-q2', rev: 1, title: 'Q2 Growth Target', projects: ['launch'] },
        { id: 'g-docs', rev: 1, title: 'Self-Serve Docs', projects: [] },
      ]) as never,
      label: ready([]),
      view: ready([]),
      milestone: ready([milestone({ id: id('m1'), project: 'launch', title: 'GA Cut', at: TODAY + 5 })]),
      person: ready([
        { id: 'alice', rev: 1, kind: 'human', name: 'Alice', status: 'active', self: true, online: true },
        { id: 'atlas', rev: 1, kind: 'agent', name: 'Atlas', status: 'active', avatar: 'orb:#2563eb' },
      ]),
    } as never)
    props.act.mockResolvedValue(applied())
    render(
      <lab.LabToastContext.Provider value={() => undefined}>
        <ProjectsContainer
          {...props}
          onFocusProject={(listener) => {
            focusProjectListener = listener
            return () => { focusProjectListener = undefined }
          }}
        />
      </lab.LabToastContext.Provider>,
    )
    return { props, triggerFocusProject: (pid: string) => { focusProjectListener?.(pid) } }
  }

  it('displays bi-directional linked Goal badges and active-only task counts on ProjectCards, and opens ProjectPeek on card click', async () => {
    const { props } = mountProjects()
    fireEvent.click(screen.getByRole('tab', { name: /Projects/ }))

    // Launch Q2 reverse-matches goal g-q2 (goal.projects includes 'launch'); Knowledge Base matches project.goalId 'g-docs'.
    expect(screen.getByText('Q2 Growth Target')).toBeTruthy()
    expect(screen.getByText('Self-Serve Docs')).toBeTruthy()
    expect(screen.queryByText('No goal linked')).toBeNull()

    // Launch Q2 has 1 done + 1 progress = 2 active tasks (canceled, archived, trashed MUST be excluded!).
    expect(screen.getByText('1 of 2 done')).toBeTruthy()
    expect(screen.getByText('1 active')).toBeTruthy()

    // Clicking the Launch Q2 card opens ProjectPeek detail drawer (NOT switching immediately to Tasks tab).
    fireEvent.click(screen.getByRole('button', { name: 'Launch Q2' }))
    const drawer = await screen.findByRole('complementary', { name: 'Project details' })
    const body = within(drawer)

    // Description renders orsus:// via EntityRichText (no raw orsus:// text).
    expect(body.getByText('Release Plan')).toBeTruthy()
    expect(drawer.textContent).not.toContain('orsus://doc/')

    // Active task preview list shows only active tasks (CAN-1, CAN-2), excluding CAN-3 (canceled), CAN-4 (archived), CAN-5 (trashed).
    expect(body.getByText('CAN-1')).toBeTruthy()
    expect(body.getByText('CAN-2')).toBeTruthy()
    expect(body.queryByText('CAN-3')).toBeNull()
    expect(body.queryByText('CAN-4')).toBeNull()
    expect(body.queryByText('CAN-5')).toBeNull()

    // Linked goal selector updates project goalId bi-directionally.
    fireEvent.click(body.getByRole('button', { name: /Q2 Growth Target/ }))
    fireEvent.click(screen.getByRole('option', { name: 'Self-Serve Docs' }))
    await waitFor(() => {
      expect(props.act).toHaveBeenCalledWith('updateProject', { id: 'launch', patch: { goalId: 'g-docs' } }, undefined)
    })

    // Lead PersonPicker updates project lead.
    fireEvent.click(body.getByRole('button', { name: /Atlas/ }))
    fireEvent.click(screen.getByRole('option', { name: /Alice/ }))
    await waitFor(() => {
      expect(props.act).toHaveBeenCalledWith('updateProject', { id: 'launch', patch: { lead: 'alice' } }, undefined)
    })

    // "View project tasks" jumps to the Tasks tab filtered to this project.
    fireEvent.click(body.getByRole('button', { name: 'View project tasks' }))
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Tasks/ }).getAttribute('aria-selected')).toBe('true')
    })
  })

  it('opens exact ProjectPeek via onFocusProject and opens a task from ProjectPeek preview list', async () => {
    const { triggerFocusProject } = mountProjects()
    triggerFocusProject('kb')
    const drawer = await screen.findByRole('complementary', { name: 'Project details' })
    expect(within(drawer).getByText('Knowledge Base')).toBeTruthy()
    expect(within(drawer).getByText('No active tasks in this project yet.')).toBeTruthy()

    // Switch to Launch Q2 via onFocusProject and click a task in preview to open Task Peek.
    triggerFocusProject('launch')
    const launchDrawer = await screen.findByRole('complementary', { name: 'Project details' })
    fireEvent.click(within(launchDrawer).getByText('Polish docs'))
    const taskDrawer = await screen.findByRole('complementary', { name: 'Task details' })
    expect(within(taskDrawer).getByText('CAN-2')).toBeTruthy()
  })

  it('exposes uiWorkOpenProject and handles dsh:open-project custom events in client entry', async () => {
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
      activity: vi.fn(async () => ({ ok: true, items: [] })), undo: vi.fn(async () => ({ ok: true })),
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

    window.dispatchEvent(new CustomEvent('dsh:open-project', { detail: { projectId: 'kb' } }))
    expect(opened).toEqual(['launch', 'kb'])
    unsub()
    await ctx.fiber.dispose()
  })
})
