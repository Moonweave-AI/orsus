/** Graph resource queries keep their cursor and release person-scoped pending results. */
import { expect, it, vi } from 'vitest'
import type { ProjectGraphResult } from '@moonweaveai/dsh-project-graph/types'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { projectGraphAddress, projectGraphResourceProvider } from '../src/client/project-graph-resource.ts'

const result = (): RemoteResult<ProjectGraphResult> => ({ ok: true, value: {
  projectId: 'project', graphRevision: 'revision' as ProjectGraphResult['graphRevision'],
  projection: { status: 'current', consistency: 'observed', observedAt: '2026-10-01', sourceWatermarks: {} },
  nodes: [], edges: [], totalNodes: 0, totalEdges: 0, nextCursor: null, truncated: false, unchanged: false, summary: {},
} })

it('routes bounded overview, neighborhood and inspection requests with stable continuation fields', async () => {
  const remote = { graphOverview: vi.fn().mockResolvedValue(result()), graphExpand: vi.fn().mockResolvedValue(result()),
    graphInspect: vi.fn().mockResolvedValue(result()) }
  const stop = vi.fn()
  const provider = projectGraphResourceProvider(remote, () => stop, () => 'owner')
  for (const options of [{ query: 'unloaded task', nodeKind: 'task', edgeKind: 'DEPENDS_ON', phaseId: 'phase', ownerId: 'person', state: 'queued' },
    { focus: 'page:task', cursor: 'continuation' }, { nodeId: 'review:one' }]) {
    const abort = new AbortController()
    const stream = provider.open(projectGraphAddress('space', 'owner', 'project', options), { signal: abort.signal })[Symbol.asyncIterator]()
    expect(await stream.next()).toMatchObject({ done: false, value: { ok: true } })
    abort.abort(); await stream.return?.()
  }
  expect(remote.graphOverview).toHaveBeenCalledWith({ spaceId: 'space', projectId: 'project', query: 'unloaded task',
    nodeKinds: ['task'], edgeKinds: ['DEPENDS_ON'], phaseId: 'phase', ownerId: 'person', state: 'queued' })
  expect(remote.graphExpand).toHaveBeenCalledWith({ spaceId: 'space', projectId: 'project', focus: 'page:task', cursor: 'continuation', depth: 1, direction: 'both' })
  expect(remote.graphInspect).toHaveBeenCalledWith({ spaceId: 'space', projectId: 'project', nodeId: 'review:one' })
  expect(stop).toHaveBeenCalledTimes(3)
})

it('suppresses an in-flight result after the active person changes and unsubscribes', async () => {
  const pending = Promise.withResolvers<RemoteResult<ProjectGraphResult>>()
  const remote = { graphOverview: vi.fn(() => pending.promise), graphExpand: vi.fn(), graphInspect: vi.fn() }
  const stop = vi.fn()
  let actor = 'owner'
  const provider = projectGraphResourceProvider(remote, () => stop, () => actor)
  const abort = new AbortController()
  const stream = provider.open(projectGraphAddress('space', actor, 'project'), { signal: abort.signal })[Symbol.asyncIterator]()
  const first = stream.next()
  actor = 'another-person'; pending.resolve(result())
  expect(await first).toEqual({ done: true, value: undefined })
  expect(stop).toHaveBeenCalledOnce()
})

it('releases a subscription immediately on abort and suppresses the later host result', async () => {
  const pending = Promise.withResolvers<RemoteResult<ProjectGraphResult>>()
  const remote = { graphOverview: vi.fn(() => pending.promise), graphExpand: vi.fn(), graphInspect: vi.fn() }
  const stop = vi.fn()
  const provider = projectGraphResourceProvider(remote, () => stop, () => 'owner')
  const abort = new AbortController()
  const stream = provider.open(projectGraphAddress('space', 'owner', 'project'), { signal: abort.signal })[Symbol.asyncIterator]()
  const first = stream.next()
  abort.abort()
  expect(stop).toHaveBeenCalledOnce()
  pending.resolve(result())
  expect(await first).toEqual({ done: true, value: undefined })
  expect(stop).toHaveBeenCalledOnce()
})
