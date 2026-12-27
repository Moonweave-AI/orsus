// @vitest-environment jsdom
/** The one pushed source of live work: what writes it, and what reads it instead of asking the Host. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import type { AgentStatesFrame } from '@moonweaveai/orsus-experimental-resident-profile-controller/types'
import { followAgentStates } from '../src/client/agent-states.ts'
import { createClusterPageController } from '../src/client/cluster-store.ts'
import { EMPTY_ORG_SNAPSHOT, EMPTY_SWARM_SPACE_SCOPE } from '../src/client/org-swarm-store.ts'
import { EMPTY_SWARM_TIMELINE_STATE } from '../src/client/swarm-timeline-store.ts'

afterEach(() => {
  kit.setLiveWork(undefined)
  kit.clearAgentActivity('nova')
  vi.useRealTimers()
})

const frame = (revision: number, sessionId?: string): AgentStatesFrame => ({
  revision,
  agents: [{ agentId: 'nova', state: sessionId === undefined ? 'idle' : 'thinking', since: 0 }],
  activities: [{ residentId: 'nova', state: sessionId === undefined ? 'idle' : 'working' }],
  sessions: sessionId === undefined ? [] : [{ sessionId, agentId: 'nova', state: 'thinking', since: 5, step: revision }],
})

it('writes each pushed frame for every reader and drops it when the connection is lost', async () => {
  const waiting: ((value: AgentStatesFrame) => void)[] = []
  let lose = (): void => {}
  let ended = false
  const stream = (options: { carrierFailed: () => void }) => {
    lose = options.carrierFailed
    return {
      async* [Symbol.asyncIterator]() {
        while (!ended) {
          const value = await new Promise<AgentStatesFrame>((resolve) => { waiting.push(resolve) })
          if (ended) return
          yield { value, accept: () => {} }
        }
      },
      dispose: async () => { ended = true; waiting.shift()?.(frame(0)) },
    }
  }
  let dispose = async (): Promise<void> => {}
  const child = {
    remote: { $stream: stream, residentProfile: {} },
    effect: (run: () => () => Promise<void>) => { dispose = run() },
    logger: { debug: () => {} },
  }
  followAgentStates({ inject: (_names: unknown, apply: (scope: unknown) => void) => { apply(child) } } as never)

  await vi.waitFor(() => { expect(waiting).toHaveLength(1) })
  waiting.shift()?.(frame(7, 'a'))
  await vi.waitFor(() => { expect(kit.getLiveWork()?.revision).toBe(7) })
  expect(kit.getLiveWork()?.sessions.map(session => [session.sessionId, session.step])).toEqual([['a', 7]])

  lose()
  expect(kit.getLiveWork()).toBeUndefined()
  await dispose()
})

describe('the Swarm page', () => {
  function page(items: readonly { id: string; state: string }[]) {
    const act = vi.fn(async (_action: string) => ({
      ok: true,
      value: {
        spaceId: 's', items: items.map(item => ({ ...item, updatedAt: 1, runs: [] })),
        truncated: false, pending: false, refreshMs: 4_000,
      },
    }))
    const agentActivity = vi.fn(async () => [])
    const services: Record<string, unknown> = {
      'workspaceStore': { getSnapshot: () => ({ link: 'live', kinds: {} }), subscribe: () => () => {}, load: async () => {}, act },
      'remote.residentProfile': { listRoster: async () => ({ canManage: true, agents: [], humans: [] }), agentActivity },
    }
    const context = { get: (name: string) => services[name], effect: (run: () => unknown) => run() }
    const controller = createClusterPageController(context as never, {
      orgStore: createSnapshotStore(EMPTY_ORG_SNAPSHOT),
      spaceScopeStore: createSnapshotStore(EMPTY_SWARM_SPACE_SCOPE),
      timeline: { store: createSnapshotStore(EMPTY_SWARM_TIMELINE_STATE), setActive: () => {} },
    } as never)
    return { act, agentActivity, controller }
  }

  it('takes activities from the pushed frame without asking, and reads the work again only on a change', async () => {
    vi.useFakeTimers()
    kit.setLiveWork(frame(1, 'a'))
    const { act, agentActivity, controller } = page([{ id: 'session:a', state: 'running' }])
    controller.actions.setPageVisible(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(act).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(act).toHaveBeenCalledTimes(1)

    kit.setLiveWork(frame(2))
    expect(controller.store.getSnapshot().activities).toEqual([{ residentId: 'nova', state: 'idle' }])
    await vi.advanceTimersByTimeAsync(500)
    expect(act).toHaveBeenCalledTimes(2)
    expect(agentActivity).not.toHaveBeenCalled()
    controller.actions.setPageVisible(false)
  })

  it('keeps checking a running item that no push announces', async () => {
    vi.useFakeTimers()
    kit.setLiveWork(frame(1, 'a'))
    const { act, controller } = page([{ id: 'automation:nightly', state: 'running' }])
    controller.actions.setPageVisible(true)
    await vi.advanceTimersByTimeAsync(8_000)
    expect(act).toHaveBeenCalledTimes(3)
    controller.actions.setPageVisible(false)
  })
})
