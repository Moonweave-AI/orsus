/** Resource addresses select one Host query, keep its refusals, and stop with their reader. */
import { afterEach, expect, it, vi } from 'vitest'
import type { ProjectGraphResult } from '@moonweaveai/cantilune-project-graph/types'
import { RemoteError } from '@moonweaveai/cantilune-typert-protocol'
import type { RemoteResult } from '@moonweaveai/cantilune-typert-protocol'
import { projectGraphAddress, projectGraphResourceProvider } from '../src/client/project-graph-resource.ts'
import { teamAddress, teamResourceProvider } from '../src/client/team-resource.ts'

afterEach(() => { vi.useRealTimers() })

type TeamRemote = Parameters<typeof teamResourceProvider>[0]
const refusal = { ok: false as const, error: new RemoteError('gateway/bad-request', 'Refused by the Host', {}) }
const methods = ['referenceSources', 'taskOutputHistory', 'taskRunMetrics', 'nativeReviewState', 'verificationTargets',
  'verificationHistory', 'nativeProjectState', 'overview', 'task', 'history', 'tasks', 'activity'] as const

function teamRemote(answer: () => Promise<object>) {
  const calls = Object.fromEntries(methods.map(name => [name, vi.fn<(request: object,
    signal?: AbortSignal) => Promise<object>>(answer)])) as
    Record<typeof methods[number], ReturnType<typeof vi.fn<(request: object, signal?: AbortSignal) => Promise<object>>>>
  return { calls, remote: calls as object as TeamRemote }
}

async function first(remote: TeamRemote, address: string) {
  const abort = new AbortController()
  const stream = teamResourceProvider(remote, () => () => {}, () => 'owner')
    .open(address, { signal: abort.signal })[Symbol.asyncIterator]()
  const item = await stream.next()
  abort.abort()
  await stream.return?.()
  const value: unknown = item.value
  return value
}

it('sends each Teams address to its query with the named filters and passes a Host refusal through', async () => {
  const cases: readonly [Parameters<typeof teamAddress>[2], Record<string, string>, typeof methods[number], object][] = [
    ['reference-sources', { pageId: 'page' }, 'referenceSources', { pageId: 'page', actorId: 'owner', history: true }],
    ['task-output-history', { taskId: 'task', cursor: 'next' }, 'taskOutputHistory', { taskId: 'task', actorId: 'owner', cursor: 'next' }],
    ['task-run-metrics', { taskId: 'task', runId: 'run' }, 'taskRunMetrics', { taskId: 'task', runId: 'run', actorId: 'owner' }],
    ['review', { taskId: 'task' }, 'nativeReviewState', { taskId: 'task' }],
    ['verification-targets', { projectId: 'project' }, 'verificationTargets', { projectId: 'project', actorId: 'owner' }],
    ['verification-history', { targetId: 'target' }, 'verificationHistory', { targetId: 'target', actorId: 'owner' }],
    ['verification-history', { targetId: 'target', cursor: 'next' }, 'verificationHistory', { targetId: 'target',
      actorId: 'owner', cursor: 'next' }],
    ['project-execution', { projectId: 'project' }, 'nativeProjectState', { projectId: 'project' }],
    ['overview', {}, 'overview', { spaceId: 'space', actorId: 'owner' }],
    ['task', { pageId: 'page' }, 'task', { spaceId: 'space', actorId: 'owner', pageId: 'page' }],
    ['history', {}, 'history', { spaceId: 'space', actorId: 'owner', cursor: null, query: '' }],
    ['history', { memberId: 'member', query: 'source' }, 'history', { spaceId: 'space', actorId: 'owner', memberId: 'member',
      cursor: null, query: 'source' }],
    ['tasks', { group: 'inProgress', memberId: 'member' }, 'tasks', { spaceId: 'space', actorId: 'owner', group: 'inProgress',
      memberId: 'member', cursor: null, query: '' }],
    ['activity', { memberId: 'member' }, 'activity', { spaceId: 'space', actorId: 'owner', memberId: 'member', cursor: null }],
  ]
  for (const [kind, options, method, request] of cases) {
    const accepted = teamRemote(async () => ({ ok: true, value: { task: null, marker: kind } }))
    expect(await first(accepted.remote, teamAddress('space', 'owner', kind, options))).toMatchObject({ ok: true })
    expect(accepted.calls[method].mock.calls[0]?.[0]).toEqual(request)
    const refused = teamRemote(async () => refusal)
    expect(await first(refused.remote, teamAddress('space', 'owner', kind, options))).toBe(refusal)
  }
})

it('reports thrown query failures and an unknown task group as resource failures', async () => {
  const typed = teamRemote(async () => { throw new RemoteError('space/forbidden', 'No access', {}) })
  expect(await first(typed.remote, teamAddress('space', 'owner', 'overview'))).toMatchObject({ ok: false,
    error: { code: 'space/forbidden' } })
  for (const thrown of [new Error('Socket closed'), 'Socket closed']) {
    const broken = teamRemote(async () => { throw thrown })
    expect(await first(broken.remote, teamAddress('space', 'owner', 'overview')))
      .toMatchObject({ ok: false, error: { code: 'gateway/bad-request', message: 'Socket closed' } })
  }
  const grouped = teamRemote(async () => refusal)
  expect(await first(grouped.remote, teamAddress('space', 'owner', 'tasks')))
    .toMatchObject({ ok: false, error: { message: 'Invalid task group' } })
  expect(grouped.calls.tasks).not.toHaveBeenCalled()
  const unaddressed = teamRemote(async () => refusal)
  expect(await first(unaddressed.remote, 'dsh-resource://team/overview?actorId=owner')).toBe(refusal)
  expect(await first(unaddressed.remote, 'dsh-resource://team/overview')).toBeUndefined()
})

it('polls live run metrics until released', async () => {
  vi.useFakeTimers()
  const { calls, remote } = teamRemote(async () => ({ ok: true, value: null }))
  const abort = new AbortController()
  const stop = vi.fn()
  const stream = teamResourceProvider(remote, () => stop, () => 'owner').open(
    teamAddress('space', 'owner', 'task-run-metrics', { taskId: 'task', runId: 'run', live: '1' }),
    { signal: abort.signal })[Symbol.asyncIterator]()
  await stream.next()
  const next = stream.next()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(await next).toMatchObject({ done: false })
  expect(calls.taskRunMetrics).toHaveBeenCalledTimes(2)
  const last = stream.next()
  abort.abort()
  expect(await last).toMatchObject({ done: true })
  await vi.advanceTimersByTimeAsync(4_000)
  expect(calls.taskRunMetrics).toHaveBeenCalledTimes(2)
  expect(stop).toHaveBeenCalledOnce()
})

async function graphFirst(address: string, answer: () => Promise<RemoteResult<ProjectGraphResult>>) {
  const remote = { graphOverview: vi.fn<(request: object) => Promise<RemoteResult<ProjectGraphResult>>>(answer),
    graphExpand: vi.fn(answer) }
  const abort = new AbortController()
  const stream = projectGraphResourceProvider(remote, () => () => {}, () => 'owner')
    .open(address, { signal: abort.signal })[Symbol.asyncIterator]()
  const item = await stream.next()
  abort.abort()
  await stream.return?.()
  const value: unknown = item.value
  return { value, remote }
}

it('refuses unknown graph filters before querying and reports thrown graph failures', async () => {
  for (const options of [{ nodeKind: 'unknown' }, { edgeKind: 'unknown' }]) {
    const refused = await graphFirst(projectGraphAddress('space', 'owner', 'project', options), async () => refusal)
    expect(refused.value).toMatchObject({ ok: false, error: { message: 'Unknown project graph filter' } })
    expect(refused.remote.graphOverview).not.toHaveBeenCalled()
  }
  for (const thrown of [new Error('Index offline'), 'Index offline', new RemoteError('space/forbidden', 'Index offline', {})]) {
    const broken = await graphFirst(projectGraphAddress('space', 'owner', 'project'), async () => { throw thrown })
    expect(broken.value).toMatchObject({ ok: false, error: { message: 'Index offline' } })
  }
  const bare = await graphFirst('dsh-resource://project-graph/query?actorId=owner&cursor=', async () => refusal)
  expect(bare.remote.graphOverview).toHaveBeenCalledWith({ spaceId: '', projectId: '', cursor: '' })
  expect((await graphFirst('dsh-resource://project-graph/query', async () => refusal)).value).toBeUndefined()
})

it('drops a graph failure which arrives after its reader leaves', async () => {
  const pending = Promise.withResolvers<RemoteResult<ProjectGraphResult>>()
  const abort = new AbortController()
  const stream = projectGraphResourceProvider({ graphOverview: () => pending.promise, graphExpand: () => pending.promise },
    () => () => {}, () => 'owner').open(projectGraphAddress('space', 'owner', 'project'), { signal: abort.signal })[Symbol.asyncIterator]()
  const first = stream.next()
  abort.abort()
  pending.reject(new Error('Late failure'))
  expect(await first).toMatchObject({ done: true })
})
