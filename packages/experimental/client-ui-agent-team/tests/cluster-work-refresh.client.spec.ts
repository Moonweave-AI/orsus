/** The page's reading of the Host's work set: an unfolded running item stays current while the set does not change. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import { createClusterPageController } from '../src/client/cluster-store.ts'
import { EMPTY_ORG_SNAPSHOT, EMPTY_SWARM_SPACE_SCOPE } from '../src/client/org-swarm-store.ts'
import { EMPTY_SWARM_TIMELINE_STATE } from '../src/client/swarm-timeline-store.ts'

afterEach(() => { vi.useRealTimers() })

describe('unfolded traces', () => {
  it('reads the trace of a running item again although the set is the same', async () => {
    vi.useFakeTimers()
    const items = [{ id: 'session:a', state: 'running', updatedAt: 1, runs: [] }]
    let nodes = 1
    const act = vi.fn(async (action: string) => ({
      ok: true,
      value: action === 'querySwarmWork'
        ? { spaceId: 's', items, truncated: false, pending: false, refreshMs: 4_000 }
        : { itemId: 'session:a', truncated: false, nodes: Array.from({ length: nodes }, (_, index) => ({ id: String(index) })) },
    }))
    const workspace = {
      getSnapshot: () => ({ link: 'live', kinds: {} }), subscribe: () => () => {}, load: async () => {}, act,
    }
    const ctx = { get: (name: string) => name === 'workspaceStore' ? workspace : undefined, effect: (run: () => unknown) => run() }
    const controller = createClusterPageController(ctx as never, {
      orgStore: createSnapshotStore(EMPTY_ORG_SNAPSHOT),
      spaceScopeStore: createSnapshotStore(EMPTY_SWARM_SPACE_SCOPE),
      timeline: { store: createSnapshotStore(EMPTY_SWARM_TIMELINE_STATE), setActive: () => {} },
    } as never)

    controller.actions.setPageVisible(true)
    await vi.advanceTimersByTimeAsync(4_000)
    controller.actions.loadTrace('session:a')
    await vi.advanceTimersByTimeAsync(0)
    expect(controller.store.getSnapshot().traces['session:a']?.nodes).toHaveLength(1)

    nodes = 2
    await vi.advanceTimersByTimeAsync(4_000)
    expect(controller.store.getSnapshot().traces['session:a']?.nodes).toHaveLength(2)
    controller.actions.setPageVisible(false)
  })
})

describe('the work set', () => {
  function page(answer: (read: number) => unknown) {
    let reads = 0
    const act = vi.fn(async () => answer(reads++))
    const orgStore = createSnapshotStore(EMPTY_ORG_SNAPSHOT)
    const workspace = { getSnapshot: () => ({ link: 'live', kinds: {} }), subscribe: () => () => {}, load: async () => {}, act }
    const ctx = { get: (name: string) => name === 'workspaceStore' ? workspace : undefined, effect: (run: () => unknown) => run() }
    const controller = createClusterPageController(ctx as never, {
      orgStore, spaceScopeStore: createSnapshotStore(EMPTY_SWARM_SPACE_SCOPE),
      timeline: { store: createSnapshotStore(EMPTY_SWARM_TIMELINE_STATE), setActive: () => {} },
    } as never)
    controller.actions.setPageVisible(true)
    return { act, orgStore, controller }
  }
  const set = (pending: boolean) => ({ ok: true, value: { spaceId: 's', items: [], truncated: false, pending, refreshMs: 4_000 } })

  it('asks again at once while older logs are unread, then only on an event', async () => {
    vi.useFakeTimers()
    const { act, orgStore, controller } = page(read => set(read === 0))
    await vi.advanceTimersByTimeAsync(200)
    expect(act).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(act).toHaveBeenCalledTimes(2)
    orgStore.set({ ...EMPTY_ORG_SNAPSHOT })
    await vi.advanceTimersByTimeAsync(600)
    expect(act).toHaveBeenCalledTimes(3)
    controller.actions.setPageVisible(false)
  })

  it('says that no answer came instead of showing other numbers', async () => {
    vi.useFakeTimers()
    const { controller } = page(() => ({ ok: false }))
    await vi.advanceTimersByTimeAsync(0)
    expect(controller.store.getSnapshot()).toMatchObject({ work: null, workFailed: true })
    controller.actions.setPageVisible(false)
  })
})
