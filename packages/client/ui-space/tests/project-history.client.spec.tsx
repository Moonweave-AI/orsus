// @vitest-environment jsdom
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WorkspaceRegistry from '@moonweaveai/dsh-workspace'
import * as Persistence from '@moonweaveai/dsh-session-persistence-jsonl'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DataObject } from '@moonweaveai/dsh-data-tree/types'
import { SpaceProjectWorkbench } from '../src/client/SpaceProjectWorkbench.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { projectScope, projectTabKey } from '../src/client/project.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { api } from './space-api.ts'

// The syntax editor has independent editing suites; this fixture exercises saved-version controls.
vi.mock('../src/client/SpaceSourceEditor.tsx', () => ({ SpaceSourceEditor: () => null }))
const hosts: Awaited<ReturnType<typeof api>>[] = []
const roots: string[] = []
afterEach(async () => {
  cleanup()
  for (const host of hosts.splice(0)) await host.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

it('labels recoverable and metadata-only history distinctly and keeps dirty buffers out of checkpoints', async () => {
  const host = await api(); hosts.push(host)
  const directory = await mkdtemp(join(tmpdir(), 'cantilune-project-history-'))
  roots.push(directory)
  await host.ctx.plugin(Persistence, { root: join(directory, 'sessions'), compression: 'none' })
  await host.ctx.plugin(WorkspaceRegistry)
  const workspace = await host.ctx.workspaceRegistry.create(directory, 'Source')
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('History')
  const spaceId = store.getSnapshot().spaceId!
  const attached = await host.api.attachMount({ spaceId, directoryWorkspaceId: workspace.id, label: 'Source' })
  if (!attached.ok) throw new Error(attached.error.message)
  await store.refresh()
  const mountId = attached.value.mount.id
  const target = { sourceKind: 'files', scopeId: mountId, objectId: 'file' }
  const object: DataObject = { target, name: 'source.txt', kind: 'file', path: 'source.txt',
    version: { target, versionId: 'current', createdAt: 10, retention: 'source', availability: 'readable' } }
  const key = projectTabKey(mountId, 'source.txt')
  const loadProjectHistory = vi.fn(async () => {})
  const checkpointProjectFile = vi.fn(async () => {})
  const tab = { mountId, relativePath: 'source.txt', dataObject: object,
    body: { kind: 'text' as const, mediaType: 'text/plain', text: 'Saved bytes' }, digest: 'digest', writable: true,
    reset: 0, editVersion: 1, draft: 'Unsaved bytes', saving: false, error: null,
    dataHistory: [
      { ...object.version, versionId: 'retained', retention: 'retained' as const },
      { ...object.version, versionId: 'observed', retention: 'observed' as const, availability: 'metadata-only' as const },
    ] }
  const project = { mountId, relativePath: '', entries: [], truncated: false, loading: false, error: null,
    selected: key, tabs: { [key]: tab }, directories: {}, closeRequest: null }
  const props = { screen: { ...store.getSnapshot(), actorId: 'owner',
    projectWorkspaces: { [projectScope(spaceId, 'owner')]: project } },
  actions: { ...createSpaceActions(store), loadProjectHistory, checkpointProjectFile },
  t: (name: SpaceKey) => en[name], renderFactorySlot: () => null,
  onOpenReference: async () => {}, loadContentReferences: async () => ({ candidates: [], truncated: false }) }
  const view = render(<SpaceProjectWorkbench {...props} />)
  expect(screen.getByText(en['project.versionRetained'])).toBeTruthy()
  expect(screen.getByText(en['project.versionMetadata'])).toBeTruthy()
  expect(screen.getByRole('button', { name: en['project.checkpoint'] }).hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: en['project.checkpoint'] }))
  expect(checkpointProjectFile).not.toHaveBeenCalled()
  view.rerender(<SpaceProjectWorkbench {...props} screen={{ ...props.screen,
    projectWorkspaces: { [projectScope(spaceId, 'owner')]: { ...project, tabs: { [key]: { ...tab, draft: null } } } } }} />)
  fireEvent.click(screen.getByRole('button', { name: en['project.checkpoint'] }))
  expect(checkpointProjectFile).toHaveBeenCalledWith(key)
})
