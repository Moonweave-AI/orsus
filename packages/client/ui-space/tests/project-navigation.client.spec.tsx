// @vitest-environment jsdom
/** Sidebar project browsing uses actual directories and the production SQLite controller. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { act, cleanup } from '@testing-library/react'
import WorkspaceRegistry from '@moonweaveai/cantilune-workspace'
import * as Persistence from '@moonweaveai/cantilune-session-persistence-jsonl'
import { SpaceScreenStore } from '../src/client/store.ts'
import { projectScope, projectTabKey, projectLink, parseProjectLink } from '../src/client/project.ts'
import { projectGraphReference } from '../src/client/project-graph-presentation.ts'
import type { ProjectGraphNodeId } from '@moonweaveai/cantilune-project-graph/types'
import { api } from './space-api.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { cleanup(); for (const dispose of cleanups.splice(0).reverse()) await dispose() })

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-project-navigation-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'source')
  await mkdir(join(directory, 'docs', 'nested'), { recursive: true })
  await mkdir(join(directory, 'src'))
  await writeFile(join(directory, 'docs', 'nested', 'guide.md'), '# Original guide')
  await writeFile(join(directory, 'src', 'app.ts'), 'export const ready = true\n')
  const host = await api()
  cleanups.push(() => host.dispose())
  await host.ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
  await host.ctx.plugin(WorkspaceRegistry)
  const workspace = await host.ctx.workspaceRegistry.create(directory, 'Project source')
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Tree workspace')
  const spaceId = store.getSnapshot().spaceId!
  const attached = await host.api.attachMount({ spaceId, directoryWorkspaceId: workspace.id, label: 'Project source' })
  if (!attached.ok) throw new Error(attached.error.message)
  await store.refresh()
  const mountId = attached.value.mount.id
  const state = () => store.getSnapshot().projectWorkspaces?.[projectScope(spaceId, 'owner')]
  return { host, store, directory, spaceId, mountId, state }
}

it('opens a graph mount root in the existing directory view without creating a workspace page', async () => {
  const { host, store, spaceId, mountId, state } = await fixture()
  const pages = host.space.snapshot(spaceId).pages.length
  const destination = projectGraphReference({ id: 'source-folder' as ProjectGraphNodeId, kind: 'data-reference', entityId: mountId,
    title: 'Project source', sourceRevision: 'source-version', state: null, details: {},
    reference: { target: { sourceKind: 'files', scopeId: mountId, objectId: 'root' }, selection: { mode: 'current' } } }, spaceId)
  if (destination === null) throw new Error('The graph directory did not provide its workspace destination')
  await act(async () => {
    const resolved = await host.ctx.spaceController.resolveContentReference({ actorId: 'owner', reference: destination })
    await store.navigateReference(resolved)
  })
  expect(store.getSnapshot().contentNavigation?.destination).toBe('mounts')
  expect(state()?.directories[projectTabKey(mountId, '')]?.expanded).toBe(true)
  expect(state()?.entries.map(entry => entry.name)).toEqual(['docs', 'src'])
  expect(host.space.snapshot(spaceId).pages).toHaveLength(pages)
})

it('preserves exact file and folder targets while reading existing project links', () => {
  const path = '资料/设计 & notes/记录.md'
  for (const kind of ['file', 'directory'] as const) {
    const reference = projectLink('space', 'mount', path, kind)
    expect(parseProjectLink(reference)).toEqual({ spaceId: 'space', mountId: 'mount', path, kind })
    expect(parseProjectLink(`https://app.example/${reference}`)).toEqual({ spaceId: 'space', mountId: 'mount', path, kind })
  }
  expect(parseProjectLink(projectLink('space', null))).toEqual({ spaceId: 'space', mountId: null, path: '' })
  expect(parseProjectLink(projectLink('space', 'mount', path))).toEqual({ spaceId: 'space', mountId: 'mount', path })
  expect(parseProjectLink('#cantilune-project=space=space&kind=other')).toBeNull()
})
