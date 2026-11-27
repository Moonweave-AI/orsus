// @vitest-environment jsdom
/** Graph source navigation through the Space panel's Client injection and Remote connection. */
import { expect, onTestFinished, vi } from 'vitest'
import type {} from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type { SpaceProjectFileValue, SpaceResolvedContentReference } from '@moonweaveai/dsh-api-space-controller/types'
import type { DataObject, DataReference, DataResult } from '@moonweaveai/dsh-data-tree/types'
import { usePinnedBrowserLanguages } from '@moonweaveai/dsh-client-test-runtime'
import { createClientTest, type TestClient, webApp } from '@moonweaveai/dsh-client-test-runtime/src/assembly/index.ts'
import { contentReferenceLink } from '@moonweaveai/dsh-space/references'
import { en } from '../src/client/locales.ts'
import { projectScope, projectTabKey } from '../src/client/project.ts'
import { api } from './space-api.ts'

usePinnedBrowserLanguages('en-US')

const test = createClientTest({ roster: webApp.closure(['@moonweaveai/dsh-client-ui-space']) })
const source: DataReference = {
  target: { sourceKind: 'files', scopeId: 'mounted-source', objectId: 'stable-file' }, selection: { mode: 'current' },
}

function ok<T>(value: T) { return { ok: true as const, value } }

function graphPanel({ ctx }: TestClient) {
  const panel = ctx.slots.entries('main').find(entry => entry.options.key === 'spaces')?.inject?.()
  const open = panel?.openGraphDataReference
  const hooks = panel?.hooks
  if (typeof open !== 'function' || typeof hooks !== 'object' || hooks === null || !('space' in hooks)) {
    throw new Error('Space panel did not inject graph navigation and screen state')
  }
  const screen = hooks.space
  if (typeof screen !== 'object' || screen === null || !('getSnapshot' in screen) || typeof screen.getSnapshot !== 'function') {
    throw new Error('Space panel did not inject observable screen state')
  }
  const getSnapshot = screen.getSnapshot
  return { open: (reference: DataReference): Promise<void> => open(reference), screen: (): unknown => getSnapshot() }
}

test('refuses graph targets without a selected Space, a mounted file source, or a current version', async ({ start, mock }) => {
  const resolve = vi.fn()
  mock.unary('space/dataResolve', resolve)
  const { open, screen } = graphPanel(await start())
  await expect.poll(screen).toMatchObject({ status: 'ready', spaceId: null })
  await expect(open({ ...source, target: { ...source.target, sourceKind: 'space' } }))
    .rejects.toThrow(en['projectGraph.noDestination'])
  await expect(open({ ...source, selection: { mode: 'pinned', versionId: 'historical-version' } }))
    .rejects.toThrow(en['projectGraph.versionUnavailable'])
  await expect(open(source)).rejects.toThrow(en['teams.chooseSpace'])
  expect(resolve).not.toHaveBeenCalled()
}, 60_000)

test('opens the freshly resolved mounted file and discards unavailable or superseded graph destinations', async ({ start, mock }) => {
  const host = await api()
  onTestFinished(host.dispose)
  const space = await host.space.createSpace('Graph source')
  const snapshot = host.space.snapshot(space.id)
  const path = 'moved/report.md'
  const object: DataObject = {
    target: source.target, name: 'report.md', kind: 'file', path,
    version: { target: source.target, versionId: 'file-version', createdAt: 1, availability: 'readable', retention: 'source' },
  }
  const current = ok<DataResult<DataObject>>({ status: 'resolved', value: object })
  const file: SpaceProjectFileValue = {
    relativePath: path, body: { kind: 'text', text: 'Current evidence', mediaType: 'text/markdown' },
    digest: 'current-digest', byteSize: 16, mediaType: 'text/markdown', writable: false, desktopAvailable: false,
  }
  const reference = { type: 'project', spaceId: space.id, mountId: source.target.scopeId, path, kind: 'file' } as const
  const resolved: SpaceResolvedContentReference = {
    kind: 'project', pinned: false, reference, url: contentReferenceLink(reference), title: 'report.md',
    body: file.body, digest: file.digest, writable: false, selectedText: null,
  }
  const resolveData = vi.fn().mockResolvedValue(current)
  const resolveContent = vi.fn().mockResolvedValue(ok(resolved))
  const readProject = vi.fn().mockResolvedValue(ok(file))
  mock.load({ unary: {
    'space/listSpaces': ok({ spaces: [space] }), 'space/watchMount': ok({ changed: 0 }), 'space/snapshot': ok(snapshot),
    'space/dataResolve': resolveData, 'space/resolveContentReference': resolveContent, 'space/readProject': readProject,
  } })
  const client = await start()
  const { open, screen } = graphPanel(client)
  await expect.poll(screen).toMatchObject({ status: 'ready', spaceId: space.id })

  resolveData.mockResolvedValueOnce({ ok: false, error: { code: 'gateway/internal', message: 'Source offline', details: {} } })
  await expect(open(source)).rejects.toThrow(en['projectGraph.evidenceFailed'])
  resolveData.mockResolvedValueOnce(ok<DataResult<DataObject>>({ status: 'forbidden', message: 'Source access revoked' }))
  await expect(open(source)).rejects.toThrow(en['projectGraph.evidenceFailed'])
  resolveData.mockResolvedValueOnce(ok<DataResult<DataObject>>({
    status: 'resolved', value: { ...object, target: { ...object.target, objectId: 'replacement' } },
  }))
  await expect(open(source)).rejects.toThrow(en['projectGraph.noDestination'])
  expect(resolveContent).not.toHaveBeenCalled()
  expect(readProject).not.toHaveBeenCalled()

  const pending = Promise.withResolvers<typeof current>()
  resolveData.mockReturnValueOnce(pending.promise)
  const earlier = open(source)
  await expect.poll(() => resolveData.mock.calls.length).toBe(4)
  await open(source)
  pending.resolve(current)
  await earlier
  expect(resolveData).toHaveBeenNthCalledWith(5, { reference: source })
  expect(resolveContent).toHaveBeenCalledExactlyOnceWith({ actorId: 'owner', reference })
  expect(readProject).toHaveBeenCalledExactlyOnceWith({
    spaceId: space.id, actorId: 'owner', mountId: source.target.scopeId, relativePath: path,
  })
  const tab = projectTabKey(source.target.scopeId, path)
  expect(screen()).toMatchObject({
    contentNavigation: { destination: 'mounts' }, contentReference: resolved,
    projectWorkspaces: { [projectScope(space.id, 'owner')]: { selected: tab, tabs: { [tab]: { body: file.body } } } },
  })
  expect(client.ctx.layout.panelInfo.getSnapshot().activePanelId).toBe('space-files')
}, 60_000)
