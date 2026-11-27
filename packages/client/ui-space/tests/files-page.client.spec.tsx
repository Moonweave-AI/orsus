// @vitest-environment jsdom
/** The Files panel and new-file dialog against the production Space controller and real linked files. */
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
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
  function Page() {
    const current = useSyncExternalStore(listener => store.subscribe(listener), () => store.getSnapshot())
    const useSpace: SpaceFilesPageProps['useSpace'] = select => select(current)
    return <SpaceFilesPage useSpace={useSpace} actions={actions} t={translate} renderFactorySlot={() => null}
      openContentReference={async () => {}} loadContentReferences={async () => ({ candidates: [], truncated: false })}
      manageFolders={() => {}} openInSession={(mount, path) => { opened.push([mount, path]) }} />
  }
  const view = render(<Page />)
  const state = () => store.getSnapshot().projectWorkspaces?.[projectScope(spaceId, 'owner')]
  return { directory, store, mountId, state, opened, view }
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
