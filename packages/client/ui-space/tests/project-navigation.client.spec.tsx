// @vitest-environment jsdom
/** Sidebar project browsing uses actual directories and the production SQLite controller. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { useState, useSyncExternalStore } from 'react'
import { afterEach, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import WorkspaceRegistry from '@moonweaveai/dsh-workspace'
import * as Persistence from '@moonweaveai/dsh-session-persistence-jsonl'
import { SpaceNavigation } from '../src/client/SpaceNavigation.tsx'
import type { SpaceDestination } from '../src/client/navigation.ts'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { projectScope, projectTabKey, projectLink, parseProjectLink } from '../src/client/project.ts'
import { projectGraphReference } from '../src/client/project-graph-presentation.ts'
import type { ProjectGraphNodeId } from '@moonweaveai/dsh-project-graph/types'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { api } from './space-api.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { cleanup(); for (const dispose of cleanups.splice(0).reverse()) await dispose() })

function translate(key: SpaceKey, values?: Record<string, string | number>): string {
  let text: string = en[key]
  for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}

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
  function Navigation() {
    const current = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
    const [destination, setDestination] = useState<SpaceDestination | 'page'>('page')
    const [management, setManagement] = useState(false)
    return <><SpaceNavigation screen={current} actions={createSpaceActions(store)} t={translate} destination={destination}
      onNavigate={setDestination} onManageProjects={() => { setManagement(true) }}
      onOpenPage={() => { throw new Error('Project browsing must not open a workspace page') }}
      onPageCreated={() => { throw new Error('Project browsing must not create a workspace page') }}
      onStartChat={() => { throw new Error('Project browsing must not start a conversation') }} />
    {management ? <div role="dialog" aria-label={en['project.attach']} /> : null}</>
  }
  render(<Navigation />)
  return { host, store, directory, spaceId, mountId, state }
}

it('expands nested folders in the sidebar and keeps independent open buffers when folders collapse', async () => {
  const { host, store, spaceId, mountId, state } = await fixture()
  const pages = host.space.snapshot(spaceId).pages.length
  const navigation = screen.getByRole('complementary', { name: en['nav.label'] })
  fireEvent.click(screen.getByRole('button', { name: en['nav.label'] }))
  expect(navigation.getAttribute('data-expanded')).toBe('true')
  const root = screen.getByRole('treeitem', { name: 'Project source' })
  expect(root.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(root)
  const docs = await screen.findByRole('treeitem', { name: 'docs' })
  fireEvent.click(docs.firstElementChild!)
  const nested = await screen.findByRole('treeitem', { name: 'nested' })
  fireEvent.keyDown(nested, { key: 'ArrowRight' })
  const guide = await screen.findByRole('treeitem', { name: 'guide.md' })
  fireEvent.keyDown(guide, { key: 'Enter' })
  const guideKey = projectTabKey(mountId, 'docs/nested/guide.md')
  await waitFor(() => { expect(state()?.selected).toBe(guideKey) })
  expect(state()?.tabs[guideKey]?.body).toMatchObject({ kind: 'text', text: '# Original guide' })
  expect(navigation.getAttribute('data-expanded')).toBe('false')
  expect(guide.getAttribute('aria-selected')).toBe('true')
  act(() => { store.projects.editProjectFile(guideKey, '# Retained local draft') })
  fireEvent.click(screen.getByRole('treeitem', { name: 'src' }).firstElementChild!)
  fireEvent.click((await screen.findByRole('treeitem', { name: 'app.ts' })).firstElementChild!)
  const appKey = projectTabKey(mountId, 'src/app.ts')
  await waitFor(() => { expect(state()?.selected).toBe(appKey) })
  fireEvent.click(root)
  expect(screen.queryByRole('treeitem', { name: 'guide.md' })).toBeNull()
  expect(state()?.selected).toBe(appKey)
  expect(state()?.tabs[guideKey]?.draft).toBe('# Retained local draft')
  fireEvent.click(root)
  const restored = screen.getByRole('treeitem', { name: `guide.md · ${en['project.unsaved']}` })
  expect(screen.getByRole('treeitem', { name: 'app.ts' }).getAttribute('aria-selected')).toBe('true')
  fireEvent.click(restored.firstElementChild!)
  await waitFor(() => { expect(state()?.selected).toBe(guideKey) })
  expect(state()?.tabs[guideKey]?.draft).toBe('# Retained local draft')
  expect(host.space.snapshot(spaceId).pages).toHaveLength(pages)
  act(() => { restored.focus() })
  fireEvent.keyDown(restored, { key: 'ArrowLeft' })
  expect(document.activeElement).toBe(screen.getByRole('treeitem', { name: 'nested' }))
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })
  expect(screen.queryByRole('treeitem', { name: 'guide.md' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en['project.attach'] }))
  expect(screen.getByRole('dialog', { name: en['project.attach'] })).toBeTruthy()
})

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

it('retains directory children after a real read failure and retries the same folder', async () => {
  const { directory, mountId, state } = await fixture()
  fireEvent.click(screen.getByRole('treeitem', { name: 'Project source' }).firstElementChild!)
  const docs = await screen.findByRole('treeitem', { name: 'docs' })
  fireEvent.click(docs.firstElementChild!)
  await screen.findByRole('treeitem', { name: 'nested' })
  await rm(join(directory, 'docs'), { recursive: true })
  fireEvent.click(screen.getByRole('button', { name: 'Refresh docs' }))
  await within(docs).findByRole('alert')
  expect(within(docs).getByRole('treeitem', { name: 'nested' })).toBeTruthy()
  expect(state()?.directories[projectTabKey(mountId, 'docs')]?.error).toBeTruthy()
  await mkdir(join(directory, 'docs'))
  await writeFile(join(directory, 'docs', 'recovered.md'), '# Restored source')
  fireEvent.click(within(docs).getByRole('button', { name: en['editor.retry'] }))
  await within(docs).findByRole('treeitem', { name: 'recovered.md' })
  expect(within(docs).queryByRole('alert')).toBeNull()
  expect(within(docs).queryByRole('treeitem', { name: 'nested' })).toBeNull()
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
