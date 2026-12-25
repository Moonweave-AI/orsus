// @vitest-environment jsdom
/**
 * Regression tests for S2 client-ui-work fixes:
 * openTaskSession guards, ChangeNotice layout, @ mentions, blocked badges, and nextMonday math.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Context } from '@moonweaveai/cordis'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { apply, PROJECTS_PANEL } from '../src/client/index.ts'
import { fieldSpec } from '../src/client/projects/cells.tsx'
import { ChangeNotice, TaskComments, TaskRunCard } from '../src/client/projects/PeekParts.tsx'
import { WorkProvider } from '../src/client/projects/model.tsx'
import { stateOf, t, task } from './support.client.ts'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('S2 client-ui-work fixes', () => {
  it('enforces createIfMissing: false P0 guard, resolves Comms group/conv fallback, and forwards turnSeq + highlightText', async () => {
    const ctx = new Context()
    let projectsInjected: { openTaskSession: (req: Record<string, unknown>) => Promise<void> } | undefined
    ctx.provide('slots', {
      inject: (_name: string, cb: () => unknown) => cb(),
      register: (slot: { readonly key?: string; readonly inject?: () => unknown }) => {
        if (slot.key === PROJECTS_PANEL && slot.inject !== undefined) {
          projectsInjected = slot.inject() as typeof projectsInjected
        }
        return () => {}
      },
    } as never)
    ctx.provide('locale', { register: () => () => {}, bind: () => t, getLocale: () => ({ active: 'en' }), subscribe: () => () => {} } as never)
    ctx.provide('breadcrumbs', { register: () => () => {} } as never)
    ctx.provide('layout', { selectPanel: vi.fn() } as never)
    const openSession = vi.fn()
    ctx.provide('uiWorkspace', { openSession } as never)
    const openChannel = vi.fn()
    ctx.provide('uiCommsOpenChannel', openChannel as never)
    const openPrompt = vi.fn()
    ctx.provide('uiSessionLauncher', { openSessionWithPrompt: openPrompt } as never)
    ctx.provide('uiSpaceMemberAccess', { getSnapshot: () => ({ status: 'member', principalId: 'me' }), subscribe: () => () => {} } as never)
    ctx.provide('sidePeek', { register: () => () => {}, open: vi.fn(), close: vi.fn() } as never)

    const wsState = stateOf({
      task: {
        status: 'ready',
        items: [task({ id: 'CAN-5' as never, title: 'Fix sync', project: 'p1', status: 'done' })],
      },
    })
    ;(wsState.kinds as Record<string, unknown>)['group'] = {
      status: 'ready',
      items: [{ id: 'grp-1', threadId: 'thr-99' }],
    }
    ;(wsState.kinds as Record<string, unknown>)['message'] = {
      status: 'ready',
      items: [{ id: 'msg-5', conv: 'grp-1', text: 'Working on [Fix sync](orsus://task/CAN-5)' }],
    }
    const store = createSnapshotStore(wsState)
    ctx.provide('workspaceStore', {
      ...store,
      load: vi.fn(),
      act: vi.fn(),
      activity: vi.fn(async () => ({ ok: true, value: { items: [], nextCursor: null } })),
      undo: vi.fn(),
      refetch: vi.fn(),
      view: () => ({ status: 'ready', items: [], byId: new Map() }),
    } as never)

    apply(ctx)
    expect(projectsInjected).toBeDefined()

    // 1. P0 guard: createIfMissing: false with no matching session/comms NEVER spawns a new session
    await projectsInjected!.openTaskSession({ task: 'CAN-999', project: 'p1', title: 'Legacy', createIfMissing: false })
    expect(openPrompt).not.toHaveBeenCalled()
    expect(openSession).not.toHaveBeenCalled()

    // 2. Comms group/conv fallback locates message referencing orsus://task/CAN-5
    await projectsInjected!.openTaskSession({ task: 'CAN-5', project: 'p1', title: 'Fix sync', createIfMissing: false })
    expect(openChannel).toHaveBeenCalledWith('grp-1', { messageId: 'msg-5' })

    // 3. Direct session forwards turnSeq and highlightText
    await projectsInjected!.openTaskSession({ task: 'CAN-5', project: 'p1', title: 'Fix sync', sessionId: 'ses-42', turnSeq: 7, createIfMissing: false })
    expect(openSession).toHaveBeenCalledWith('ses-42', { turnSeq: 7, highlightText: 'CAN-5' })
  })

  it('keeps the change notice and says why when its Undo is refused, and closes it once the change is taken back', async () => {
    const push = vi.fn(); const onSeen = vi.fn()
    const undo = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 'refused', reason: { key: 'undo.blocked', params: { message: 'The file changed on disk' } } })
      .mockResolvedValueOnce({ ok: true, value: null, id: 'u-1', patches: [] })
    const work = {
      t, locale: 'en', actor: 'human-1', selfActors: new Set(['human-1']), undo, projects: [], labels: [], runs: [], blocks: [], milestones: [], comments: [],
      people: [{ id: 'bot-1', name: ['Scout', 'Scout'] as const, kind: 'agent' as const }],
      activity: vi.fn(async () => ({
        ok: true,
        value: { items: [{ id: 'act-1', result: 'applied', op: 'task.update', undoable: true, at: 0, target: { kind: 'task', id: 't1' }, actor: { kind: 'agent', id: 'bot-1' }, text: { key: 'task.updated', params: { title: 'Task' } } }] },
      })),
      now: () => 0,
    }
    render(
      <kit.LabToastContext.Provider value={push}>
        <WorkProvider model={work as never}>
          <ChangeNotice task={{ id: 't1', rev: 2, lastBy: 'bot-1', title: 'Task' } as never} seen={1} onSeen={onSeen} />
        </WorkProvider>
      </kit.LabToastContext.Provider>,
    )
    const button = await screen.findByRole('button', { name: t('undoChange') })
    fireEvent.click(button)
    await waitFor(() => { expect(push).toHaveBeenCalledWith({ v: 'error', title: 'The file changed on disk' }) })
    expect(screen.queryByRole('status')).not.toBeNull()
    expect(onSeen).not.toHaveBeenCalled()
    fireEvent.click(button)
    await waitFor(() => { expect(onSeen).toHaveBeenCalledOnce() })
    expect(push).toHaveBeenCalledWith({ v: 'success', title: t('undone2') })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('wraps ChangeNotice text in .pj-noticeBody, suppresses multi-principal self edits, and inserts canonical @ mentions', async () => {
    const onAddComment = vi.fn()
    const workVal = {
      t,
      locale: 'en',
      actor: 'human-1',
      selfActors: new Set(['human-1', 'human-alt']),
      people: [
        { id: 'human-1', name: ['Ada', 'Ada'] as const, kind: 'human' as const },
        { id: 'bot-1', name: ['Scout', 'Scout'] as const, kind: 'agent' as const },
      ],
      projects: [],
      labels: [],
      runs: [],
      blocks: [],
      milestones: [],
      comments: [],
      commsTaskRefs: new Set<string>(),
      openTaskSession: vi.fn(),
      activity: vi.fn(async () => ({
        ok: true,
        value: {
          items: [
            { id: 'act-1', result: 'applied', op: 'task.update', actor: { kind: 'agent', id: 'bot-1' }, text: { key: 'task.updated', params: { title: 'Task' } }, at: Date.now(), undoable: false },
          ],
        },
      })),
      onAddComment,
      now: () => Date.now(),
    }

    const baseTask = { id: 't1', rev: 1, title: 'Task', project: 'p1', status: 'todo' as const, prio: 2, labels: [], blocked: false, blockedBy: [], subs: [], created: 1 }

    // Self edit from alternate self principal at rev: 2 > seen: 1 is suppressed
    const { rerender } = render(
      <WorkProvider model={workVal as never}>
        <ChangeNotice task={{ ...baseTask, rev: 2, lastBy: 'human-alt' } as never} seen={1} onSeen={vi.fn()} />
      </WorkProvider>,
    )
    expect(screen.queryByRole('status')).toBeNull()

    // Agent edit at rev: 3 > seen: 1 renders inside .pj-noticeBody wrapper so avatar never stretches
    rerender(
      <WorkProvider model={workVal as never}>
        <ChangeNotice task={{ ...baseTask, rev: 3, lastBy: 'bot-1' } as never} seen={1} onSeen={vi.fn()} />
      </WorkProvider>,
    )
    const status = await screen.findByRole('status')
    expect(status.querySelector('[class*="pj-noticeBody"]')).toBeTruthy()

    // TaskRunCard hides "Open session" without genuine link and hides "Hand to agent" on done task
    rerender(
      <WorkProvider model={workVal as never}>
        <TaskRunCard
          task={{ id: 't1', title: 'Done task', project: 'p1', status: 'done', prio: 2, labels: [], blocked: false, blockedBy: [], subs: [], created: 1, assignee: 'bot-1' } as never}
        />
      </WorkProvider>,
    )
    expect(screen.queryByRole('button', { name: /Open session|打开会话/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Hand to agent|Run|交给智能体/i })).toBeNull()

    // TaskComments @ mention picker inserts canonical [Scout](orsus://person/bot-1)
    rerender(
      <WorkProvider model={workVal as never}>
        <TaskComments
          task={{ id: 't1', title: 'Task', project: 'p1', status: 'todo', prio: 2, labels: [], blocked: false, blockedBy: [], subs: [], created: 1 } as never}
        />
      </WorkProvider>,
    )
    const composer = screen.getByRole('textbox')
    fireEvent.change(composer, { target: { value: 'Ping @Sc', selectionStart: 8 } })
    const option = screen.getByRole('option', { name: /Scout/ })
    fireEvent.mouseDown(option)
    expect((composer as HTMLTextAreaElement).value).toContain('[Scout](orsus://person/bot-1)')
  })

  it('computes Next Monday using real calendar weekday arithmetic instead of hardcoded +5 days', () => {
    const patches: Partial<{ due: number | null }>[] = []
    const spec = fieldSpec('due', undefined, (p) => { patches.push(p) }, {
      t,
      fmt: offset => String(offset),
      people: [],
      projects: [],
      name: p => p?.name[0] ?? '',
    })
    const nextMon = spec.options.find(opt => opt.id === 'd5')
    expect(nextMon).toBeDefined()
    spec.set('d5')
    const expectedDays = (8 - new Date().getDay()) % 7 || 7
    expect(patches[0]?.due).toBe(expectedDays)
  })
})
