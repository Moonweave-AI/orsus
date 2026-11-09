// @vitest-environment jsdom
/** Project graph resource refresh and cleanup across Client connection generations. */
import { expect, onTestFinished, vi } from 'vitest'
import type {} from '@moonweaveai/dsh-client-resources/client'
import type { ProjectGraphResult } from '@moonweaveai/dsh-project-graph/types'
import { createClientTest, webApp } from '@moonweaveai/dsh-client-test-runtime/src/assembly/index.ts'
import { projectGraphAddress } from '../src/client/project-graph-resource.ts'
import { api } from './space-api.ts'

const SPACE_CLIENT = '@moonweaveai/dsh-client-ui-space'
const EVENTS = '$events'
const test = createClientTest({ roster: webApp.closure([SPACE_CLIENT]) })

function ok<T>(value: T) { return { ok: true as const, value } }

function graph(revision: string) {
  return ok<ProjectGraphResult>({
    projectId: 'project', graphRevision: revision as ProjectGraphResult['graphRevision'],
    projection: { status: 'current', consistency: 'observed', observedAt: '2026-10-01', sourceWatermarks: {} },
    nodes: [], edges: [], totalNodes: 0, totalEdges: 0, nextCursor: null, truncated: false, unchanged: false, summary: {},
  })
}

test('refreshes a held graph on commit and reconnect, and clears it on Space plugin unload', async ({ mock, start }) => {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Graph source')
  const initial = ok(host.space.snapshot(space.id))
  const snapshot = vi.fn().mockResolvedValue(initial)
  const overview = vi.fn().mockResolvedValue(graph('initial'))
  mock.load({ unary: {
    'space/listSpaces': ok({ spaces: [space] }), 'space/watchMount': ok({ changed: 0 }), 'space/snapshot': snapshot,
    'space/graphOverview': overview,
  } })
  const client = await start()
  await expect.poll(() => snapshot.mock.calls.length).toBeGreaterThan(0)
  await client.flush()
  const address = projectGraphAddress(space.id, 'owner', 'project', { query: 'release' })
  const resource = client.ctx.resources.source(address)
  const changed = vi.fn()
  const stop = resource.subscribe(changed)
  onTestFinished(stop)
  const state = () => resource.getSnapshot()
  await expect.poll(state).toMatchObject({ status: 'live', value: { graphRevision: 'initial' } })
  expect(overview).toHaveBeenCalledExactlyOnceWith({ spaceId: space.id, projectId: 'project', query: 'release' })

  const emitSpaceCommit = async (): Promise<void> => {
    mock.streams.push(EVENTS, {
      type: 'emit', event: 'space/changed', args: [{ spaceId: space.id, reason: 'page-created' }],
    })
    await mock.streams.drained(EVENTS)
  }
  await host.space.createPage({ spaceId: space.id, title: 'Committed source', kind: 'content',
    bodyKind: 'prose', mediaType: 'text/plain', text: 'Source text' })
  const committed = ok(host.space.snapshot(space.id))
  mock.unary('space/readBody', host.api.readBody)
  const commitResponse = Promise.withResolvers<typeof committed>()
  snapshot.mockReturnValueOnce(commitResponse.promise)
  const priorSnapshots = snapshot.mock.calls.length
  overview.mockResolvedValue(graph('after-commit'))
  await emitSpaceCommit()
  await expect.poll(() => snapshot.mock.calls.length).toBe(priorSnapshots + 1)
  await client.flush()
  expect(overview).toHaveBeenCalledTimes(1)
  expect(state()).toMatchObject({ status: 'live', value: { graphRevision: 'initial' } })
  snapshot.mockResolvedValue(committed)
  commitResponse.resolve(committed)
  await expect.poll(state).toMatchObject({ status: 'live', value: { graphRevision: 'after-commit' } })
  expect(overview).toHaveBeenCalledTimes(2)

  const reconnectResponse = Promise.withResolvers<typeof committed>()
  snapshot.mockReturnValueOnce(reconnectResponse.promise)
  const beforeReconnect = snapshot.mock.calls.length
  overview.mockResolvedValue(graph('after-reconnect'))
  client.connection.reconnect()
  await mock.streams.opened(EVENTS, 2)
  await expect.poll(() => snapshot.mock.calls.length).toBe(beforeReconnect + 1)
  await expect.poll(state).toMatchObject({ status: 'live', value: { graphRevision: 'after-reconnect' } })
  expect(overview).toHaveBeenCalledTimes(3)
  reconnectResponse.resolve(committed)
  await client.flush()

  const late = Promise.withResolvers<ReturnType<typeof graph>>()
  overview.mockReturnValueOnce(late.promise)
  snapshot.mockResolvedValue(ok({ ...committed.value }))
  await emitSpaceCommit()
  await expect.poll(() => overview.mock.calls.length).toBe(4)
  await client.unload(SPACE_CLIENT)
  expect(state()).toEqual({ status: 'none', value: undefined, failure: undefined })
  const updatesAtUnload = changed.mock.calls.length
  const snapshotsAtUnload = snapshot.mock.calls.length
  late.resolve(graph('after-unload'))
  await emitSpaceCommit()
  client.connection.reconnect()
  await mock.streams.opened(EVENTS, 3)
  await expect.poll(client.connection.generation.getSnapshot).toMatchObject({ id: 3 })
  await client.flush()
  expect(overview).toHaveBeenCalledTimes(4)
  expect(snapshot).toHaveBeenCalledTimes(snapshotsAtUnload)
  expect(changed).toHaveBeenCalledTimes(updatesAtUnload)
  expect(state().status).toBe('none')
}, 60_000)

test('keeps graph neighborhood continuation and exact inspection on separate routes', async ({ mock, start }) => {
  const expand = vi.fn().mockResolvedValue(graph('neighborhood'))
  const inspect = vi.fn().mockResolvedValue(graph('inspection'))
  mock.load({ unary: { 'space/graphExpand': expand, 'space/graphInspect': inspect } })
  const client = await start()
  const hold = (options: Record<string, string>) => {
    const address = projectGraphAddress('space', 'owner', 'project', options)
    const source = client.ctx.resources.source(address)
    onTestFinished(source.subscribe(() => {}))
    return source.getSnapshot
  }
  const neighborhood = hold({ focus: 'page:task', cursor: 'next-neighborhood' })
  const inspection = hold({ nodeId: 'review:source' })
  await expect.poll(neighborhood, { timeout: 5000 }).toMatchObject({
    status: 'live', value: { graphRevision: 'neighborhood' },
  })
  await expect.poll(inspection, { timeout: 5000 }).toMatchObject({
    status: 'live', value: { graphRevision: 'inspection' },
  })
  expect(expand).toHaveBeenCalledExactlyOnceWith({
    spaceId: 'space', projectId: 'project', focus: 'page:task', cursor: 'next-neighborhood', depth: 1, direction: 'both',
  })
  expect(inspect).toHaveBeenCalledExactlyOnceWith({ spaceId: 'space', projectId: 'project', nodeId: 'review:source' })
}, 60_000)
