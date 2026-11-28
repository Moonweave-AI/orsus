// @vitest-environment jsdom
/** The Files panel and new-file dialog against the production Space controller and real linked files. */
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import WorkspaceRegistry from '@moonweaveai/dsh-workspace'
import * as DataFiles from '@moonweaveai/dsh-data-files'
import * as Persistence from '@moonweaveai/dsh-session-persistence-jsonl'
import { SpaceFilesPage, type SpaceFilesPageProps } from '../src/client/SpaceFilesPage.tsx'
import { SpaceScreenStore } from '../src/client/store.ts'
import { createSpaceActions } from '../src/client/space-actions.ts'
import { projectScope, projectTabKey } from '../src/client/project.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'
import { api } from './space-api.ts'

// The syntax editor has independent editing suites; this fixture exercises the panel around it.
vi.mock('../src/client/SpaceSourceEditor.tsx', () => ({ SpaceSourceEditor: () => null }))

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { cleanup(); for (const run of cleanups.splice(0).reverse()) await run() })

const translate = (key: SpaceKey, values?: Record<string, string | number>): string =>
  Object.entries(values ?? {}).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), en[key])

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'cantilune-files-page-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'project')
  await mkdir(directory)
  await writeFile(join(directory, 'first.txt'), 'First source')
  const host = await api()
  cleanups.push(() => host.dispose())
  await host.ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
  await host.ctx.plugin(WorkspaceRegistry)
  await host.ctx.plugin(DataFiles, new DataFiles.Config())
  const workspace = await host.ctx.workspaceRegistry.create(directory, 'Linked source')
  const store = new SpaceScreenStore(host.api)
  await store.createSpace('Files')
  const spaceId = store.getSnapshot().spaceId!
  const attached = await host.api.attachMount({ spaceId, directoryWorkspaceId: workspace.id, label: 'Linked source' })
  if (!attached.ok) throw new Error(attached.error.message)
  await store.refresh()
  const mountId = attached.value.mount.id
  const actions = createSpaceActions(store)
  const opened: [string | null, string][] = []
  const managed = vi.fn()
  function Page() {
    const current = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
    const useSpace: SpaceFilesPageProps['useSpace'] = select => select(current)
    return <SpaceFilesPage useSpace={useSpace} actions={actions} t={translate} renderFactorySlot={() => null}
      openContentReference={async () => {}} loadContentReferences={async () => ({ candidates: [], truncated: false })}
      manageFolders={managed} openInSession={(mount, path) => { opened.push([mount, path]) }} />
  }
  const view = render(<Page />)
  const state = () => store.getSnapshot().projectWorkspaces?.[projectScope(spaceId, 'owner')]
  return { directory, store, mountId, spaceId, state, opened, view, managed, host, root, actions }
}

function submitNewFile(path: string): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: en['files.new'] }))
  const dialog = screen.getByRole('dialog', { name: en['files.new'] })
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: path } })
  fireEvent.click(within(dialog).getByRole('button', { name: en['files.newCreate'] }))
  return dialog
}

it('creates a real file, opens it, and explains refusals without changing the disk', async () => {
  const f = await fixture()
  submitNewFile('notes.md')
  const key = projectTabKey(f.mountId, 'notes.md')
  await waitFor(() => { expect(f.state()?.selected).toBe(key) })
  expect(await readFile(join(f.directory, 'notes.md'), 'utf8')).toBe('# notes\n')
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })

  const dialog = submitNewFile('first.txt')
  expect((await within(dialog).findByRole('alert')).textContent).toBe(en['files.create.exists'])
  expect(await readFile(join(f.directory, 'first.txt'), 'utf8')).toBe('First source')
  fireEvent.click(within(dialog).getByRole('button', { name: en['files.newOpenExisting'] }))
  await waitFor(() => { expect(f.state()?.selected).toBe(projectTabKey(f.mountId, 'first.txt')) })

  const missing = submitNewFile('absent/new.txt')
  expect((await within(missing).findByRole('alert')).textContent).toBe(en['files.create.missing-parent'])
})

it('keeps a draft through a conflict and overwrites only after confirmation', async () => {
  const f = await fixture()
  const key = projectTabKey(f.mountId, 'first.txt')
  await f.store.projects.openProjectFile(f.mountId, 'first.txt')
  f.store.projects.editProjectFile(key, 'My draft')
  await writeFile(join(f.directory, 'first.txt'), 'Their edit')
  fireEvent.keyDown(window, { key: 's', ctrlKey: true })
  await screen.findByText(en['files.save.conflict'])
  expect(f.state()?.tabs[key]?.draft).toBe('My draft')
  fireEvent.click(screen.getByRole('button', { name: en['files.overwrite'] }))
  expect(await readFile(join(f.directory, 'first.txt'), 'utf8')).toBe('Their edit')
  fireEvent.click(screen.getByRole('button', { name: en['files.overwriteConfirm'] }))
  await waitFor(() => { expect(f.state()?.tabs[key]?.draft).toBeNull() })
  expect(await readFile(join(f.directory, 'first.txt'), 'utf8')).toBe('My draft')
})

it('shows one tab bar per pane, moves the file across, and passes the file to a work session with its draft intact', async () => {
  const f = await fixture()
  const key = projectTabKey(f.mountId, 'first.txt')
  await f.store.projects.openProjectFile(f.mountId, 'first.txt')
  f.store.projects.editProjectFile(key, 'My draft')
  await screen.findByRole('button', { name: en['files.openSession'] })
  fireEvent.click(screen.getByRole('button', { name: en['files.openSession'] }))
  expect(f.opened).toEqual([[f.mountId, 'first.txt']])
  fireEvent.click(screen.getByRole('button', { name: en['files.movePane'] }))
  expect(screen.getAllByRole('tablist', { name: /pane: open files/u })).toHaveLength(2)
  expect(within(screen.getByRole('group', { name: en['files.paneEnd'] })).getByRole('tab', { name: /first\.txt/u })).toBeTruthy()
  expect(f.state()?.tabs[key]?.draft).toBe('My draft')
  f.view.unmount()
  expect(f.state()?.tabs[key]?.draft).toBe('My draft')
})

it('offers every linked folder for a new file and keeps the dialog while the Host is creating it', async () => {
  const f = await fixture()
  const second = join(f.root, 'second')
  await mkdir(second)
  const workspace = await f.host.ctx.workspaceRegistry.create(second, 'Second source')
  const attached = await f.host.api.attachMount({ spaceId: f.spaceId, directoryWorkspaceId: workspace.id, label: 'Second source' })
  if (!attached.ok) throw new Error(attached.error.message)
  await act(() => f.store.refresh())

  fireEvent.click(screen.getByRole('button', { name: en['files.manageFolders'] }))
  expect(f.managed).toHaveBeenCalledTimes(1)
  const explorer = screen.getByRole('button', { name: en['files.explorerToggle'] })
  expect(explorer.getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(explorer)
  expect(screen.queryByRole('tree')).toBeNull()
  fireEvent.click(explorer)
  expect(screen.getByRole('tree')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en['files.split'] }))
  await waitFor(() => { expect(f.state()?.split).toBeTruthy() })
  expect(screen.getByRole('button', { name: en['files.split'] }).getAttribute('aria-pressed')).toBe('true')

  fireEvent.click(screen.getByRole('button', { name: en['files.new'] }))
  let dialog = screen.getByRole('dialog', { name: en['files.new'] })
  fireEvent.click(within(dialog).getAllByRole('button', { name: en['confirm.cancel'] }).at(-1)!)
  expect(screen.queryByRole('dialog')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: en['files.new'] }))
  dialog = screen.getByRole('dialog', { name: en['files.new'] })
  const form = within(dialog).getByRole('textbox').closest('form')!
  fireEvent.submit(form)
  expect(within(dialog).queryByRole('alert')).toBeNull()
  const folder = within(dialog).getByRole<HTMLSelectElement>('combobox', { name: en['files.newFolder'] })
  expect(Array.from(folder.options, option => option.textContent)).toEqual(['Linked source', 'Second source'])
  fireEvent.change(folder, { target: { value: attached.value.mount.id } })
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: ' plain.txt ' } })
  const gate = Promise.withResolvers<undefined>()
  const create = f.actions.createProjectFile.bind(f.actions)
  const spy = vi.spyOn(f.actions, 'createProjectFile').mockImplementation(async (...args) => { await gate.promise; return create(...args) })
  fireEvent.submit(form)
  expect(within(dialog).getByRole('button', { name: en['files.newCreating'] })).toBeTruthy()
  fireEvent.submit(form)
  fireEvent.keyDown(dialog, { key: 'Escape' })
  expect(screen.getByRole('dialog', { name: en['files.new'] })).toBeTruthy()
  gate.resolve(undefined)
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(spy).toHaveBeenCalledExactlyOnceWith(attached.value.mount.id, 'plain.txt', '')
  expect(await readFile(join(second, 'plain.txt'), 'utf8')).toBe('')

  await waitFor(() => { expect(f.state()?.selected).toBe(projectTabKey(attached.value.mount.id, 'plain.txt')) })
  fireEvent.click(screen.getByRole('button', { name: en['files.new'] }))
  dialog = screen.getByRole('dialog', { name: en['files.new'] })
  expect(within(dialog).getByRole<HTMLSelectElement>('combobox').value).toBe(attached.value.mount.id)
  fireEvent.keyDown(dialog, { key: 'Escape' })
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
})

it.each([
  ['while the Space loads', { status: 'loading', snapshot: null }, en['files.loading'], false],
  ['without a readable Space', { status: 'ready', snapshot: null }, en['files.unavailable'], false],
  ['after a refused refresh', { status: 'error', accessStale: true,
    snapshot: { space: { id: 'space', archived: false }, mounts: [] } }, en['files.unavailable'], true],
  ['for an archived Space', { status: 'ready', snapshot: { space: { id: 'space', archived: true }, mounts: [] } },
    en['files.unavailable'], false],
])('shows no files %s', (_name, patch, text, retries) => {
  const refresh = vi.fn(async () => {})
  const current = { spaceId: 'space', actorId: null, ...patch } as object
  const props = { useSpace: (select: (value: object) => unknown) => select(current), actions: { refresh }, t: translate } as object
  render(<SpaceFilesPage {...props as SpaceFilesPageProps} />)
  expect(screen.getByRole('status').textContent).toBe(text)
  expect(screen.queryByRole('button', { name: en['files.new'] })).toBeNull()
  const retry = screen.queryByRole('button', { name: en['editor.retry'] })
  expect(retry !== null).toBe(retries)
  if (retry !== null) fireEvent.click(retry)
  expect(refresh).toHaveBeenCalledTimes(retries ? 1 : 0)
})

it('opens a file chosen in the explorer tree', async () => {
  const f = await fixture()
  fireEvent.click(screen.getByRole('treeitem', { name: 'Linked source' }))
  fireEvent.keyDown(await screen.findByRole('treeitem', { name: 'first.txt' }), { key: 'Enter' })
  await waitFor(() => { expect(f.state()?.selected).toBe(projectTabKey(f.mountId, 'first.txt')) })
})

it('names an unlabeled linked folder after its root', async () => {
  const f = await fixture()
  const screenState = f.store.getSnapshot()
  const unlabeled = { ...screenState.snapshot!, mounts: screenState.snapshot!.mounts.flatMap(mount => [{ ...mount, label: null }, { ...mount, id: 'second-mount', label: null }]) }
  const page = () => <SpaceFilesPage useSpace={select => select({ ...screenState, snapshot: unlabeled })}
    actions={f.actions} t={translate} renderFactorySlot={() => null} openContentReference={async () => {}}
    loadContentReferences={async () => ({ candidates: [], truncated: false })} manageFolders={() => {}} openInSession={() => {}} />
  cleanup()
  render(page())
  fireEvent.click(screen.getByRole('button', { name: en['files.new'] }))
  expect(within(screen.getByRole('dialog', { name: en['files.new'] })).getAllByText(en['project.root']).length).toBeGreaterThan(0)
})

it('marks a file with unsaved text in the explorer', async () => {
  const f = await fixture()
  const key = projectTabKey(f.mountId, 'first.txt')
  await act(async () => { await f.store.projects.openProjectFile(f.mountId, 'first.txt') })
  act(() => { f.store.projects.editProjectFile(key, 'Changed text') })
  const toggle = screen.getByRole('button', { name: en['files.explorerToggle'] })
  if (toggle.getAttribute('aria-pressed') !== 'true') fireEvent.click(toggle)
  fireEvent.click(await screen.findByRole('treeitem', { name: 'Linked source' }))
  const item = await screen.findByRole('treeitem', { name: `first.txt · ${en['project.unsaved']}` })
  expect(item.querySelector('[aria-hidden="true"]')).not.toBeNull()
})
