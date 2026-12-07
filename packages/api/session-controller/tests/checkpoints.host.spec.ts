/** Restore points, the approval-gated restore, and the artifact index as the Session Controller serves them. */

import { Context } from '@moonweaveai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@moonweaveai/cantilune-agent-loop-testkit'
import { SessionId } from '@moonweaveai/cantilune-session'
import { SessionQueryError } from '@moonweaveai/cantilune-session-query'
import type {} from '@moonweaveai/cantilune-tool-present/types'
import { ToolCallId } from '@moonweaveai/cantilune-llm'
import { RemoteError, type PeerId, type Principal, type RemoteInvocation } from '@moonweaveai/cantilune-typert-protocol'
import TypertRegistry from '@moonweaveai/cantilune-typert-registry'
import type { WorkspaceChanges, WorkspaceChangesSummary, WorkspaceRestoreResult } from '@moonweaveai/cantilune-workspace-changes/types'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import type SessionController from '../src/index.ts'
import { createSessionTestController } from './test-remote.ts'

const OWNER: Principal = { kind: 'owner' }
const SHARED = SessionId('checkpoint-session')
const signal = new AbortController().signal

const owned = new Set<Context>()
afterEach(async () => {
  await Promise.all([...owned].map(ctx => ctx.fiber.dispose()))
  owned.clear()
})

/** A Workspace Changes double whose restore and listing results each test sets. */
function changesDouble(): WorkspaceChanges & {
  restore: Mock<WorkspaceChanges['restore']>
  restorePoints: Mock<WorkspaceChanges['restorePoints']>
  summary: Mock<WorkspaceChanges['summary']>
} {
  return {
    summary: vi.fn<WorkspaceChanges['summary']>(), diff: vi.fn<WorkspaceChanges['diff']>(),
    restorePoints: vi.fn<WorkspaceChanges['restorePoints']>(), restore: vi.fn<WorkspaceChanges['restore']>(),
  }
}

async function harness(options: { workspaceChanges?: boolean } = { workspaceChanges: true }) {
  const ctx = new Context()
  owned.add(ctx)
  await ctx.plugin(TypertRegistry)
  await mountAgentLoopTestDependencies(ctx)
  const loop = await mountAgentLoopTestHarness(ctx)
  const agent = await loop.create(SHARED)
  const controller: SessionController = createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
  const changes = changesDouble()
  if (options.workspaceChanges === true) ctx.provide('workspaceChanges', changes)
  const asOwner = (method: string): Context => {
    const invocation: RemoteInvocation = {
      request: { namespace: 'session', method, args: {} },
      service: 'sessionController',
      peer: { id: 'owner-peer' as PeerId, ctx, principal: OWNER, interactions: 'answer', signal: new AbortController().signal, dispose: async () => {} },
      signal: new AbortController().signal,
      uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
    }
    return ctx.extend({ invocation })
  }
  return { ctx, controller, session: agent.session, changes, asOwner }
}

describe('restorePoints', () => {
  it('lists announced points in log order, marking those this Host can still restore', async () => {
    const { controller, session, changes } = await harness()
    const first = session.append('workspace/restore-point', { turn: 1, kind: 'turn-start', cutSeq: 0 }, { ignorable: true })
    const second = session.append('workspace/restore-point', { turn: 2, kind: 'turn-start' }, { ignorable: true })
    const third = session.append('workspace/restore-point', { turn: 2, kind: 'before-restore', cutSeq: 5 }, { ignorable: true })
    changes.restorePoints.mockReturnValue([{ seq: second.seq, turn: 2, kind: 'turn-start' }])
    await expect(controller.restorePoints({ sessionId: SHARED })).resolves.toEqual({
      points: [
        { seq: first.seq, turn: 1, kind: 'turn-start', cutSeq: 0, restorable: false },
        { seq: second.seq, turn: 2, kind: 'turn-start', restorable: true },
        { seq: third.seq, turn: 2, kind: 'before-restore', cutSeq: 5, restorable: false },
      ],
    })
  })

  it('skips records of another form and treats an unlisted Session or a missing service as having no live points', async () => {
    const { controller, session, changes } = await harness()
    session.append('workspace/restore-point', { turn: 0, kind: 'turn-start' }, { ignorable: true })
    session.append('workspace/restore-point', { turn: 1, kind: 'other' } as never, { ignorable: true })
    session.append('workspace/restore-point', { turn: 1, kind: 'turn-start', cutSeq: -1 }, { ignorable: true })
    session.append('turn/start', { turn: 1 })
    changes.restorePoints.mockReturnValue(undefined)
    const { points } = await controller.restorePoints({ sessionId: SHARED })
    expect(points).toHaveLength(1)
    expect(points[0]).toMatchObject({ turn: 1, kind: 'turn-start', restorable: false })
    expect(points[0]).not.toHaveProperty('cutSeq')

    const bare = await harness({})
    bare.session.append('workspace/restore-point', { turn: 1, kind: 'turn-start' }, { ignorable: true })
    await expect(bare.controller.restorePoints({ sessionId: SHARED })).resolves.toMatchObject({ points: [{ restorable: false }] })
  })

  it('reports a missing Session and an unreadable one with distinct codes', async () => {
    const { controller, ctx } = await harness()
    const observe = vi.spyOn(ctx.sessionQuery, 'observeSession')
    observe.mockRejectedValueOnce(new SessionQueryError('missing', 'SESSION_QUERY_SESSION_NOT_FOUND'))
    await expect(controller.restorePoints({ sessionId: SHARED })).rejects.toMatchObject({ code: 'session/not-found' })
    observe.mockRejectedValueOnce(new Error('disk gone'))
    await expect(controller.restorePoints({ sessionId: SHARED })).rejects.toMatchObject({ code: 'gateway/internal' })
  })
})

describe('restore', () => {
  const restored: WorkspaceRestoreResult = { kind: 'restored', saved: 9, seq: 10, files: 3, unrestorable: 1 }

  it('treats the owner’s own call as the approval', async () => {
    const { ctx, asOwner, changes } = await harness()
    changes.restore.mockResolvedValue(restored)
    const value = await asOwner('restore').sessionController.restore({ sessionId: SHARED, point: 4, approval: 'ignored' }, signal)
    expect(value).toEqual({ saved: 9, seq: 10, files: 3, unrestorable: 1 })
    expect(changes.restore).toHaveBeenCalledWith(SHARED, 4, { kind: 'owner' }, signal)
    expect(ctx.sessionController).toBeDefined()
  })

  it('passes any other caller’s approval request id to the service, and an empty one when it names none', async () => {
    const { controller, changes } = await harness()
    changes.restore.mockResolvedValue(restored)
    await controller.restore({ sessionId: SHARED, point: 4, approval: 'approval-1' }, signal)
    await controller.restore({ sessionId: SHARED, point: 4 }, signal)
    expect(changes.restore.mock.calls.map(call => call[2])).toEqual([{ kind: 'approval', id: 'approval-1' }, { kind: 'approval', id: '' }])
  })

  it.each(['unknown-point', 'busy', 'unapproved'] as const)('maps the service refusal %s to a typed Remote error', async (reason) => {
    const { controller, changes } = await harness()
    changes.restore.mockResolvedValue({ kind: 'refused', reason })
    await expect(controller.restore({ sessionId: SHARED, point: 4 }, signal)).rejects.toMatchObject({
      code: 'session/restore-refused', details: { sessionId: SHARED, reason },
    })
  })

  it('refuses when no workspace snapshots are composed, and when the Session is protected', async () => {
    const bare = await harness({})
    await expect(bare.controller.restore({ sessionId: SHARED, point: 4 }, signal)).rejects.toMatchObject({
      code: 'session/restore-refused', details: { reason: 'unavailable' },
    })
    const { controller, ctx, changes } = await harness()
    ctx.sessions.registerUsePolicy(({ sessionId, operation }) => sessionId === SHARED && operation === 'open' ? 'Host workflow.' : undefined)
    await expect(controller.restore({ sessionId: SHARED, point: 4 }, signal)).rejects.toMatchObject({ code: 'session/agent-busy' })
    expect(changes.restore).not.toHaveBeenCalled()
  })

  it('reports a failed restore and a cancelled one', async () => {
    const { controller, changes } = await harness()
    changes.restore.mockRejectedValueOnce(new Error('EACCES'))
    const failed = await controller.restore({ sessionId: SHARED, point: 4 }, signal).catch((error: unknown) => error)
    expect(failed).toBeInstanceOf(RemoteError)
    expect(failed).toMatchObject({ code: 'gateway/internal', message: expect.stringContaining('EACCES') as string })
    const cancelled = new AbortController()
    cancelled.abort()
    changes.restore.mockRejectedValueOnce(new Error('aborted'))
    await expect(controller.restore({ sessionId: SHARED, point: 4 }, cancelled.signal)).rejects.toMatchObject({ code: 'gateway/cancelled' })
  })
})

describe('artifacts', () => {
  const summary = (turn: number, paths: string[]): WorkspaceChangesSummary => ({
    turn, cwd: '/w', total: paths.length, added: 1, deleted: 0,
    files: paths.map(path => ({ path, display: `./${path}`, added: 2, deleted: 1 })),
  })

  it('merges presented and changed files in turn order, keeping each turn’s latest change announcement', async () => {
    const { controller, session, changes } = await harness()
    const staleChanges = session.append('workspace/changes', { turn: 1 })
    const presentedOne = session.append('deliverables/presented', {
      turn: 1, callId: ToolCallId('c1'), files: [{ path: 'report.md', description: 'the report' }, { path: 'plain.txt' }],
    })
    const latestOne = session.append('workspace/changes', { turn: 1 })
    const changesTwo = session.append('workspace/changes', { turn: 2 })
    const presentedThree = session.append('deliverables/presented', { turn: 3, callId: ToolCallId('c3'), files: [{ path: 'late.md' }] })
    const expired = session.append('workspace/changes', { turn: 4 })
    changes.summary.mockImplementation((_id: SessionId, seq: number) => {
      if (seq === latestOne.seq) return summary(1, ['a.ts'])
      if (seq === changesTwo.seq) return summary(2, ['b.ts', 'c.ts'])
      return undefined
    })
    const value = await controller.artifacts({ sessionId: SHARED })
    expect(value.expiredTurns).toEqual([4])
    expect(value.artifacts.map(artifact => [artifact.turn, artifact.kind, artifact.path, artifact.seq])).toEqual([
      [1, 'presented', 'report.md', presentedOne.seq],
      [1, 'presented', 'plain.txt', presentedOne.seq],
      [1, 'changed', 'a.ts', latestOne.seq],
      [2, 'changed', 'b.ts', changesTwo.seq],
      [2, 'changed', 'c.ts', changesTwo.seq],
      [3, 'presented', 'late.md', presentedThree.seq],
    ])
    expect(value.artifacts[0]).toEqual({ kind: 'presented', seq: presentedOne.seq, turn: 1, path: 'report.md', description: 'the report' })
    expect(value.artifacts[1]).not.toHaveProperty('description')
    expect(value.artifacts[2]).toEqual({ kind: 'changed', seq: latestOne.seq, turn: 1, path: 'a.ts', display: './a.ts', added: 2, deleted: 1 })
    expect(changes.summary).not.toHaveBeenCalledWith(SHARED, staleChanges.seq)
    expect(changes.summary).toHaveBeenCalledWith(SHARED, expired.seq)
  })

  it('skips announcements of another form and lists only presented files when no service is composed', async () => {
    const { controller, session } = await harness({})
    session.append('workspace/changes', { turn: 0 })
    session.append('workspace/changes', { turn: 3 })
    session.append('workspace/changes', { turn: 2 })
    session.append('deliverables/presented', { turn: 0, callId: ToolCallId('x'), files: [{ path: 'a' }] })
    session.append('deliverables/presented', { turn: 1, callId: ToolCallId('y'), files: 'nope' as never })
    session.append('deliverables/presented', {
      turn: 1, callId: ToolCallId('z'), files: [{ path: '' }, { path: 5 as never }, { path: 'ok.md', description: 7 as never }],
    })
    const value = await controller.artifacts({ sessionId: SHARED })
    expect(value.artifacts).toEqual([expect.objectContaining({ kind: 'presented', path: 'ok.md' })])
    expect(value.artifacts[0]).not.toHaveProperty('description')
    expect(value.expiredTurns).toEqual([2, 3])
  })
})
