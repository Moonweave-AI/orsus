// @vitest-environment jsdom
/** SpacePage project folder management: directory choices, browsing, syncing and detaching through Store actions. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SpacePage } from '../src/client/SpacePage.tsx'
import { disposeFixtures, fixture, patched, t, type Props } from './space-page-fixture.tsx'

afterEach(async () => { cleanup(); await disposeFixtures() })

const mounts = [
  { id: 'm1', label: null, directoryWorkspaceId: 'd1', writerHost: 'host', status: 'active' },
  { id: 'm2', label: 'Docs', directoryWorkspaceId: 'd2', writerHost: 'host', status: 'active' },
]
const directories = [{ id: 'd1', title: 'Alpha', path: '/alpha' }, { id: 'd3', title: 'Gamma', path: '/gamma' }]

async function open(extra: Partial<Props> = {}) {
  const f = await fixture(extra)
  const props = patched(f.props, screen => screen.snapshot === null ? screen : ({ ...screen, snapshot: { ...screen.snapshot,
    mounts: mounts as never } }))
  await act(async () => { f.store.navigate('project-management') })
  const view = render(<SpacePage {...props} />)
  const dialog = within(await screen.findByRole('dialog', { name: t('project.references') }))
  return { f, view, dialog }
}

it('lists linked folders, links an existing directory, syncs and reports sync failures', async () => {
  const load = vi.fn(async () => directories)
  const { f, dialog } = await open({ loadDirectories: load })
  expect(await dialog.findByText('Alpha')).toBeTruthy()
  expect(dialog.getByText('Docs')).toBeTruthy()
  const mount = vi.spyOn(f.actions, 'mountDirectory').mockResolvedValue(true)
  fireEvent.click(dialog.getByRole('button', { name: t('mount.existing') }))
  fireEvent.click(await screen.findByRole('menuitem', { name: /Gamma/u }))
  await waitFor(() => { expect(mount).toHaveBeenCalledWith('d3', 'Gamma') })
  const sync = vi.spyOn(f.actions, 'syncMountedFolders').mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('offline'))
  for (const expected of ['space.foldersSynced', 'space.actionError', 'space.actionError'] as const) {
    fireEvent.click(dialog.getByRole('button', { name: t('space.syncFolders') }))
    await waitFor(() => { expect(dialog.getByRole('status').textContent).toBe(t(expected)) })
    await waitFor(() => { expect((dialog.getByRole<HTMLButtonElement>('button', { name: t('space.syncFolders') })).disabled).toBe(false) })
  }
  expect(sync).toHaveBeenCalledTimes(3)
})

it('mounts a typed or browsed folder and reports picker and catalog failures', async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error('catalog down')).mockRejectedValueOnce('plain catalog failure').mockResolvedValue(directories)
  const pick = vi.fn()
    .mockResolvedValueOnce({ id: 'd9', title: 'Typed' }).mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error('picker closed')).mockRejectedValueOnce('plain picker failure').mockResolvedValue({ id: 'd8', title: 'Browsed' })
  const { f, dialog } = await open({ loadDirectories: load, pickDirectory: pick })
  const mount = vi.spyOn(f.actions, 'mountDirectory').mockResolvedValueOnce(true).mockResolvedValue(false)
  expect((await dialog.findByRole('alert')).textContent).toContain(t('space.actionError'))
  fireEvent.click(dialog.getByRole('button', { name: t('editor.retry') }))
  await waitFor(() => { expect(dialog.getByRole('alert').textContent).toContain(t('space.actionError')) })
  fireEvent.click(dialog.getByRole('button', { name: t('editor.retry') }))
  await waitFor(() => { expect(dialog.queryByRole('alert')).toBeNull() })
  const path = dialog.getByRole<HTMLInputElement>('textbox', { name: t('space.folderPath') })
  fireEvent.submit(path.closest('form')!)
  expect(pick).not.toHaveBeenCalled()
  fireEvent.change(path, { target: { value: ' /work/typed ' } })
  fireEvent.submit(path.closest('form')!)
  await waitFor(() => { expect(mount).toHaveBeenCalledWith('d9', 'Typed') })
  await waitFor(() => { expect(path.value).toBe('') })
  expect(pick).toHaveBeenCalledWith('/work/typed')
  const browse = dialog.getByRole('button', { name: t('mount.browse') })
  fireEvent.click(browse)
  await waitFor(() => { expect(pick).toHaveBeenCalledTimes(2) })
  fireEvent.click(browse)
  await waitFor(() => { expect(dialog.getByRole('alert').textContent).toContain(t('space.actionError')) })
  fireEvent.click(browse)
  await waitFor(() => { expect(dialog.getByRole('alert').textContent).toContain(t('space.actionError')) })
  fireEvent.click(browse)
  await waitFor(() => { expect(mount).toHaveBeenCalledWith('d8', 'Browsed') })
  expect(path.value).toBe('')
})

it('confirms before detaching a folder and reports a failed detach', async () => {
  const { f, dialog } = await open({ loadDirectories: async () => directories })
  const unmount = vi.spyOn(f.actions, 'unmount').mockRejectedValueOnce(new Error('busy')).mockResolvedValueOnce(undefined)
  fireEvent.click(await dialog.findByRole('button', { name: `${t('mount.detach')} Docs` }))
  const confirm = within(await screen.findByRole('dialog', { name: t('space.detachConfirm', { name: 'Docs' }) }))
  fireEvent.click(confirm.getAllByRole('button', { name: t('confirm.cancel') }).at(-1)!)
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: t('space.detachConfirm', { name: 'Docs' }) })).toBeNull() })
  fireEvent.click(dialog.getByRole('button', { name: `${t('mount.detach')} Docs` }))
  const again = within(await screen.findByRole('dialog', { name: t('space.detachConfirm', { name: 'Docs' }) }))
  fireEvent.click(again.getByRole('button', { name: t('mount.detach') }))
  await waitFor(() => { expect(dialog.getByRole('alert').textContent).toContain(t('space.actionError')) })
  fireEvent.click(await dialog.findByRole('button', { name: `${t('mount.detach')} Alpha` }))
  const alpha = within(await screen.findByRole('dialog', { name: t('space.detachConfirm', { name: 'Alpha' }) }))
  fireEvent.click(alpha.getAllByRole('button', { name: t('confirm.cancel') })[0]!)
  fireEvent.click(dialog.getByRole('button', { name: `${t('mount.detach')} Alpha` }))
  fireEvent.click(within(await screen.findByRole('dialog', { name: t('space.detachConfirm', { name: 'Alpha' }) })).getByRole('button', { name: t('mount.detach') }))
  await waitFor(() => { expect(unmount).toHaveBeenCalledTimes(2) })
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: t('space.detachConfirm', { name: 'Alpha' }) })).toBeNull() })
})

it('ignores directory catalog results that arrive after the form closes', async () => {
  let resolve: (value: typeof directories) => void = () => {}
  let reject: (reason: Error) => void = () => {}
  const load = vi.fn()
    .mockImplementationOnce(() => new Promise((done) => { resolve = done }))
    .mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
  const { f, view } = await open({ loadDirectories: load })
  view.rerender(<SpacePage {...patched(f.props, screen => screen) } loadDirectories={load} />)
  view.unmount()
  await act(async () => { resolve(directories) })
  const second = await open({ loadDirectories: load })
  second.view.unmount()
  await act(async () => { reject(new Error('late')) })
  expect(load).toHaveBeenCalledTimes(2)
})

it('keeps the detach confirmation open while a detach is running', async () => {
  const { f, dialog } = await open({ loadDirectories: async () => directories })
  let finish: () => void = () => {}
  vi.spyOn(f.actions, 'unmount').mockImplementation(() => new Promise((done) => { finish = () => { done(undefined) } }))
  fireEvent.click(await dialog.findByRole('button', { name: `${t('mount.detach')} Docs` }))
  const confirm = within(await screen.findByRole('dialog', { name: t('space.detachConfirm', { name: 'Docs' }) }))
  fireEvent.click(confirm.getByRole('button', { name: t('mount.detach') }))
  fireEvent.click(confirm.getAllByRole('button', { name: t('confirm.cancel') })[0]!)
  expect(screen.getByRole('dialog', { name: t('space.detachConfirm', { name: 'Docs' }) })).toBeTruthy()
  await act(async () => { finish() })
  await waitFor(() => { expect(screen.queryByRole('dialog', { name: t('space.detachConfirm', { name: 'Docs' }) })).toBeNull() })
})

it('shows the managed folder name and dismisses a duplicate association error without refreshing', async () => {
  const path = '/home/.orsus/workspaces/ba83dec7-1000-4482-97bc-b0ed3bac6d23'
  const { dialog } = await open({
    loadDirectories: async () => [{ id: 'd1', title: 'Field notes', path }],
    pickDirectory: async () => { throw new Error("workspace 'd1' is already mounted") },
  })
  expect(await dialog.findByText(t('mount.managed'))).toBeTruthy()
  expect(dialog.queryByText(path)).toBeNull()
  fireEvent.click(dialog.getByRole('button', { name: t('mount.browse') }))
  const alert = await dialog.findByRole('alert')
  expect(alert.textContent).toContain(t('mount.taken'))
  fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss error' }))
  expect(dialog.queryByRole('alert')).toBeNull()
  expect(dialog.getByText('Field notes')).toBeTruthy()
})

it('keeps the same Space open when a failed attachment is dismissed and reports later failures', async () => {
  const f = await fixture()
  const id = 'e5baeaef-19c0-4545-b6be-7c62a7bc4d93'
  vi.spyOn(f.host.api, 'attachMount').mockRejectedValue(new Error(`workspace '${id}' is already mounted`))
  f.mount()
  for (let attempt = 0; attempt < 2; attempt++) {
    await act(async () => { await f.actions.mountDirectory(id, 'Garden') })
    const banner = screen.getByRole('alert')
    expect(banner.textContent).toBe(t('mount.taken'))
    fireEvent.click(within(banner).getByRole('button', { name: 'Dismiss error' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(f.store.getSnapshot().spaceId).toBe(f.spaceId)
  }
})

it('loads settings opened during a switch and does not restore prior settings after a refused switch', async () => {
  const f = await fixture()
  const next = await f.host.space.createSpace('Second Space')
  const pending = Promise.withResolvers<undefined>()
  const load = f.host.api.snapshot
  const snapshot = vi.spyOn(f.host.api, 'snapshot').mockImplementationOnce(async (request) => {
    await pending.promise
    return load(request)
  })
  f.mount()
  let switching: Promise<void>
  await act(async () => {
    switching = f.store.selectSpace(next.id)
    f.store.navigate('settings')
  })
  expect(screen.getByText(t('space.loading'))).toBeTruthy()
  expect(screen.queryByText(t('space.unavailableTitle'))).toBeNull()
  expect(screen.queryByLabelText(t('space.name'))).toBeNull()
  await act(async () => { pending.resolve(undefined); await switching })
  expect(screen.getByDisplayValue('Second Space')).toBeTruthy()
  snapshot.mockRejectedValueOnce(new Error('Permission denied'))
  await act(async () => { await f.store.selectSpace(f.spaceId) })
  expect(screen.getByText(t('space.unavailableTitle'))).toBeTruthy()
  expect(screen.queryByLabelText(t('space.name'))).toBeNull()
})

it('recognizes an already linked directory by its resolved workspace and keeps the path editable', async () => {
  const { f, dialog } = await open({
    loadDirectories: async () => directories,
    pickDirectory: async () => ({ id: 'd1', title: 'Alpha', path: '/alpha' }),
  })
  const mount = vi.spyOn(f.actions, 'mountDirectory')
  const path = dialog.getByRole<HTMLInputElement>('textbox', { name: t('space.folderPath') })
  fireEvent.change(path, { target: { value: '/alias/alpha' } })
  fireEvent.submit(path.closest('form')!)
  const alert = await dialog.findByRole('alert')
  expect(alert.textContent).toContain(t('mount.alreadyLinked', { name: 'Alpha' }))
  expect(mount).not.toHaveBeenCalled()
  fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss error' }))
  expect(dialog.queryByRole('alert')).toBeNull()
  expect(path.value).toBe('/alias/alpha')
})

it('keeps the Host diagnostic collapsed and lets a manual folder path be corrected', async () => {
  const { dialog } = await open({
    loadDirectories: async () => directories,
    pickDirectory: async () => { throw new Error(t('mount.invalidPath'), { cause: new Error('ENOENT') }) },
  })
  const path = dialog.getByRole<HTMLInputElement>('textbox', { name: t('space.folderPath') })
  fireEvent.change(path, { target: { value: '/missing' } })
  fireEvent.submit(path.closest('form')!)
  const alert = within(await dialog.findByRole('alert'))
  expect(alert.getByText(t('mount.invalidPath'))).toBeTruthy()
  expect(alert.getByText(t('mount.details')).closest('details')?.open).toBe(false)
  expect(alert.queryByRole('button', { name: t('editor.retry') })).toBeNull()
  expect(path.disabled).toBe(false)
  expect(path.value).toBe('/missing')
})
