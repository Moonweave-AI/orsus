// @vitest-environment jsdom
/** Rename, move, delete and upload in the Files panel against the production Space controller and real linked files. */
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { useSyncExternalStore } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  const trash = join(root, 'trash')
  const host = await api({ projectTrashDirectory: trash })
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
  return { trash, directory, store, mountId, spaceId, state, opened, view, managed, host, root, actions }
}


const treeItem = (name: string): HTMLElement => screen.getByRole('treeitem', { name: new RegExp(`^${name.replace('.', '\\.')}`, 'u') })

async function openExplorer(f: Awaited<ReturnType<typeof fixture>>): Promise<void> {
  await f.store.projects.toggleProjectDirectory(f.mountId, '')
  await screen.findByRole('treeitem', { name: 'first.txt' })
}

it('renames a file from the explorer and keeps its open tab, draft and selection', async () => {
  const f = await fixture()
  await openExplorer(f)
  const key = projectTabKey(f.mountId, 'first.txt')
  await f.store.projects.openProjectFile(f.mountId, 'first.txt')
  f.store.projects.editProjectFile(key, 'My draft')
  fireEvent.click(screen.getByRole('button', { name: en['files.explorerToggle'] }))
  fireEvent.click(within(treeItem('first.txt')).getByRole('button', { name: en['files.rename'] }))
  const dialog = screen.getByRole('dialog')
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'second.txt' } })
  fireEvent.click(within(dialog).getByRole('button', { name: en['files.renameConfirm'] }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  const next = projectTabKey(f.mountId, 'second.txt')
  expect(f.state()?.selected).toBe(next)
  expect(f.state()?.tabs[next]).toMatchObject({ relativePath: 'second.txt', draft: 'My draft' })
  expect(await readFile(join(f.directory, 'second.txt'), 'utf8')).toBe('First source')
  await screen.findByRole('treeitem', { name: /^second\.txt/u })
})

it('explains a rename onto an existing name without closing the dialog', async () => {
  const f = await fixture()
  await writeFile(join(f.directory, 'other.txt'), 'x')
  await openExplorer(f)
  fireEvent.click(within(treeItem('first.txt')).getByRole('button', { name: en['files.rename'] }))
  const dialog = screen.getByRole('dialog')
  const same = within(dialog).getByRole('button', { name: en['files.renameConfirm'] })
  expect((same as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'other.txt' } })
  fireEvent.click(same)
  expect((await within(dialog).findByRole('alert')).textContent).toBe(en['files.entry.exists'])
  fireEvent.click(within(dialog).getAllByRole('button', { name: en['confirm.cancel'] }).at(-1)!)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(await readFile(join(f.directory, 'first.txt'), 'utf8')).toBe('First source')
})

it('moves a deleted file to the trash and closes its clean tab', async () => {
  const f = await fixture()
  await openExplorer(f)
  await f.store.projects.openProjectFile(f.mountId, 'first.txt')
  fireEvent.click(screen.getByRole('button', { name: en['files.explorerToggle'] }))
  fireEvent.click(within(treeItem('first.txt')).getByRole('button', { name: en['files.delete'] }))
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText(en['files.deleteFile'])).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: en['files.deleteConfirm'] }))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(f.state()?.tabs[projectTabKey(f.mountId, 'first.txt')]).toBeUndefined()
  const [name] = await readdir(f.trash)
  expect(await readFile(join(f.trash, name!), 'utf8')).toBe('First source')
  await waitFor(() => { expect(screen.queryByRole('treeitem', { name: 'first.txt' })).toBeNull() })
})

it('describes a directory deletion and reports a refused one', async () => {
  const f = await fixture()
  await mkdir(join(f.directory, 'folder'))
  await openExplorer(f)
  await screen.findByRole('treeitem', { name: 'folder' })
  await rm(join(f.directory, 'folder'), { recursive: true })
  fireEvent.click(within(treeItem('folder')).getByRole('button', { name: en['files.delete'] }))
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText(en['files.deleteDirectory'])).toBeTruthy()
  fireEvent.click(within(dialog).getByRole('button', { name: en['files.deleteConfirm'] }))
  expect((await within(dialog).findByRole('alert')).textContent).toBe(en['files.entry.missing'])
  fireEvent.click(within(dialog).getAllByRole('button', { name: en['confirm.cancel'] }).at(-1)!)
})

it('uploads files beside the open file and stops at the first refusal', async () => {
  const f = await fixture()
  const input = screen.getByLabelText(en['files.upload'], { selector: 'input' }) as HTMLInputElement
  const upload = (...files: File[]) => { fireEvent.change(input, { target: { files } }) }
  upload(new File([new Uint8Array([1, 2, 3])], 'bin.dat'), new File(['text'], 'note.txt'))
  await screen.findByText(en['files.uploaded'].replace('{count}', '2'))
  expect([...await readFile(join(f.directory, 'bin.dat'))]).toEqual([1, 2, 3])
  upload(new File(['again'], 'bin.dat'), new File(['later'], 'never.txt'))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toBe(`bin.dat: ${en['files.entry.exists']}`)
  await expect(readFile(join(f.directory, 'never.txt'), 'utf8')).rejects.toThrow()
})
