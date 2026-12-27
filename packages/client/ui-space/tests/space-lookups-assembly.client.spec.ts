// @vitest-environment jsdom
/** Space setup lookups and Teams reads through the assembled Client. */
import { expect, onTestFinished, vi } from 'vitest'
import type { ModelCatalog } from '@moonweaveai/orsus-api-remotes/client'
import type {} from '@moonweaveai/orsus-client-resources/client'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type { WorkspaceView } from '@moonweaveai/orsus-api-workspace-controller/client'
import type { PermissionCatalog } from '@moonweaveai/orsus-permission-presets/client'
import { RemoteError, usePinnedBrowserLanguages } from '@moonweaveai/orsus-client-test-runtime'
import { createClientTest, webApp } from '@moonweaveai/orsus-client-test-runtime/src/assembly/index.ts'
import { en } from '../src/client/locales.ts'
import { teamAddress } from '../src/client/team-resource.ts'
import { api } from './space-api.ts'
import type { SpaceInjected } from '../src/client/index.ts'
import { injectedFunction } from './space-injection.client.ts'

usePinnedBrowserLanguages('en-US')

const test = createClientTest({ roster: webApp.closure(['@moonweaveai/orsus-client-ui-space']) })

function ok<T>(value: T) { return { ok: true as const, value } }

function refusal(message: string) {
  return { ok: false as const, error: new RemoteError('gateway/internal', message, {}) }
}

test('loads setup choices and distinguishes cancellation from a saved directory', async ({ mock, start }) => {
  const chosen: WorkspaceView = {
    workspaceId: 'adopted-workspace' as WorkspaceView['workspaceId'],
    title: 'Selected directory', path: '/work/selected', sessionIds: [],
    createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z',
  }
  const catalog: PermissionCatalog = {
    defaultPreset: 'read-only',
    options: [{ value: 'read-only', name: 'read-only' }, { value: 'audit-policy', name: 'audit-policy' }],
    defaultOptions: [{ value: 'read-only', name: 'read-only' }],
  }
  const models: ModelCatalog = {
    default: { provider: 'fixture-provider', model: 'fixture-model' }, routableProviders: ['fixture-provider'],
    groups: [{ id: 'fixture-provider', name: 'Fixture Provider', models: [{ id: 'fixture-model', name: 'Fixture Model' }] }],
    failures: [],
  }
  const permissions = vi.fn().mockResolvedValue(ok(catalog))
  const modelCatalog = vi.fn().mockResolvedValue(ok(models))
  const pick = vi.fn().mockResolvedValueOnce(ok(null)).mockResolvedValueOnce(ok(chosen.path))
  const create = vi.fn().mockResolvedValue(ok({ workspace: chosen, created: true }))
  mock.stream('workspace/follow', () => {})
  mock.load({ unary: {
    'permissionPresets/catalog': permissions, 'session/modelCatalog': modelCatalog,
    'directoryPicker/pick': pick, 'workspace/create': create,
  } })
  const client = await start()
  const panel = client.ctx.slots.entries('main').find(entry => entry.options.key === 'spaces')?.inject?.()
  const loadDirectories = injectedFunction<SpaceInjected, 'loadDirectories'>(panel, 'loadDirectories')
  const pickDirectory = injectedFunction<SpaceInjected, 'pickDirectory'>(panel, 'pickDirectory')
  const loadPermissionPresets = injectedFunction<SpaceInjected, 'loadPermissionPresets'>(panel, 'loadPermissionPresets')
  const loadModels = injectedFunction<SpaceInjected, 'loadModels'>(panel, 'loadModels')

  await expect(loadDirectories()).rejects.toThrow(en['mount.unavailable'])
  await expect.poll(() => mock.log.streams('workspace/follow').length, { timeout: 5000 }).toBeGreaterThan(0)
  mock.streams.push('workspace/follow', { type: 'baseline', value: {
    items: [], archivedSessionIds: [], pinnedSessionIds: [],
  } })
  await expect.poll(async () => loadDirectories().catch(() => null), { timeout: 5000 }).toEqual([])
  await expect(pickDirectory()).resolves.toBeNull()
  expect(create).not.toHaveBeenCalled()
  const picked = { id: chosen.workspaceId, title: chosen.title, path: chosen.path }
  await expect(pickDirectory()).resolves.toEqual(picked)
  expect(create).toHaveBeenCalledExactlyOnceWith({ path: chosen.path })
  await expect(loadDirectories()).resolves.toEqual([picked])

  permissions.mockResolvedValueOnce(refusal('Permission catalog unavailable'))
  await expect(loadPermissionPresets()).rejects.toThrow('Permission catalog unavailable')
  await expect(loadPermissionPresets()).resolves.toEqual({
    defaultPreset: 'read-only',
    options: [{ value: 'read-only', name: 'Ask for approval' }, { value: 'audit-policy', name: 'Audit Policy' }],
    defaultOptions: [{ value: 'read-only', name: 'Ask for approval' }],
  })
  modelCatalog.mockResolvedValueOnce(refusal('Model catalog unavailable'))
  await expect(loadModels()).rejects.toThrow('Model catalog unavailable')
  await expect(loadModels()).resolves.toEqual(models)
}, 60_000)

test('routes Teams reads and refuses an address owned by another person', async ({ mock, start }) => {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Resource team')
  const task = await host.space.createPage({ spaceId: space.id, title: 'Current task', kind: 'task', status: 'queued',
    bodyKind: 'prose', mediaType: 'text/plain' })
  const historic = await host.space.createPage({ spaceId: space.id, title: 'Previous task', kind: 'task', status: 'cancelled',
    bodyKind: 'prose', mediaType: 'text/plain' })
  await host.space.recordTeamActivity(space.id, 'owner', 'team-task-created', task.page.id, task.page.title)
  await host.space.writeReferences({
    fromPageId: historic.page.id, fromSpaceId: space.id, actorId: 'owner', kind: 'cite', mode: 'retain',
    references: [{ toPageId: task.page.id, toSpaceId: space.id, pin: task.revision.id, anchor: null }],
  })
  const { teamController, spaceController } = host.ctx
  const overview = vi.fn((request: Parameters<typeof teamController.overview>[0]) => ok(teamController.overview(request)))
  const tasks = vi.fn((request: Parameters<typeof teamController.tasks>[0]) => ok(teamController.tasks(request)))
  const exact = vi.fn((request: Parameters<typeof teamController.task>[0]) => ok(teamController.task(request)))
  const history = vi.fn((request: Parameters<typeof teamController.history>[0]) => ok(teamController.history(request)))
  const activity = vi.fn((request: Parameters<typeof teamController.activity>[0]) => ok(teamController.activity(request)))
  const references = vi.fn((request: Parameters<typeof spaceController.referenceSources>[0]) =>
    ok(spaceController.referenceSources(request)))
  const outputs = vi.fn((request: Parameters<typeof spaceController.taskOutputHistory>[0]) =>
    ok(spaceController.taskOutputHistory(request)))
  mock.load({ unary: {
    'space/listSpaces': ok({ spaces: [space] }), 'space/watchMount': ok({ changed: 0 }),
    'space/snapshot': host.api.snapshot,
    'space/snapshotChanges': host.api.snapshotChanges, 'space/pageRevision': host.api.pageRevision, 'space/readBody': host.api.readBody,
    'teams/overview': overview, 'teams/tasks': tasks, 'teams/task': exact, 'teams/history': history,
    'teams/activity': activity, 'space/referenceSources': references, 'space/taskOutputHistory': outputs,
  } })
  const client = await start()
  const actorId = 'owner'
  const scope = { spaceId: space.id, actorId }
  const hold = (kind: Parameters<typeof teamAddress>[2], query?: Record<string, string>, actor = actorId) => {
    const source = client.ctx.resources.source(teamAddress(space.id, actor, kind, query))
    onTestFinished(source.subscribe(() => {}))
    return () => source.getSnapshot()
  }

  const foreign = hold('overview', undefined, 'previous-person')
  await client.flush()
  expect(overview).not.toHaveBeenCalled()
  expect(foreign().value).toBeUndefined()
  const showOverview = hold('overview')
  const showTasks = hold('tasks', { group: 'notStarted', query: 'Current' })
  const showTask = hold('task', { pageId: task.page.id })
  const showHistory = hold('history', { query: 'Previous' })
  const showActivity = hold('activity')
  const showReferences = hold('reference-sources', { pageId: task.page.id })
  const showOutputs = hold('task-output-history', { taskId: task.page.id })

  await expect.poll(showOverview, { timeout: 5000 }).toMatchObject({ status: 'live', value: { kind: 'overview' } })
  await expect.poll(showTasks, { timeout: 5000 }).toMatchObject({ status: 'live', value: { kind: 'tasks', value: {
    items: [expect.objectContaining({ id: task.page.id })],
  } } })
  await expect.poll(showTask, { timeout: 5000 }).toMatchObject({ status: 'live', value: { kind: 'task', value: { id: task.page.id } } })
  await expect.poll(showHistory, { timeout: 5000 }).toMatchObject({ status: 'live', value: { kind: 'tasks', value: {
    items: [expect.objectContaining({ id: historic.page.id })],
  } } })
  await expect.poll(showActivity, { timeout: 5000 }).toMatchObject({ status: 'live', value: { kind: 'activity', value: {
    items: expect.arrayContaining([
      expect.objectContaining({ target: expect.objectContaining({ pageId: task.page.id }) as object })]) as object[],
  } } })
  await expect.poll(showReferences, { timeout: 5000 }).toMatchObject({ status: 'live', value: { kind: 'reference-sources',
    value: [expect.objectContaining({ fromPageId: historic.page.id })],
  } })
  await expect.poll(showOutputs, { timeout: 5000 }).toMatchObject({ status: 'live', value: { kind: 'task-output-history' } })

  expect(overview).toHaveBeenCalledWith(scope)
  expect(tasks).toHaveBeenCalledWith({ ...scope, group: 'notStarted', cursor: null, query: 'Current' })
  expect(exact).toHaveBeenCalledWith({ ...scope, pageId: task.page.id })
  expect(history).toHaveBeenCalledWith({ ...scope, cursor: null, query: 'Previous' })
  expect(activity).toHaveBeenCalledWith({ ...scope, cursor: null })
  expect(references).toHaveBeenCalledWith({ actorId, pageId: task.page.id, history: true })
  expect(outputs).toHaveBeenCalledWith({ actorId, taskId: task.page.id, cursor: null })
  expect(overview.mock.calls.every(([request]) => request.actorId === actorId)).toBe(true)
}, 60_000)
