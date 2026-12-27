// @vitest-environment jsdom
/** The Files page of a Space without a linked folder. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { FilesToasts } from '../src/client/FilesToasts.tsx'
import { OriginalFolder } from '../src/client/LinkedFiles.tsx'
import { FilesSidebar } from '../src/client/FilesSidebar.tsx'
import { Files } from '../src/client/Files.tsx'
import { bindRuntime, FilesProvider } from '../src/client/runtime.tsx'
import { requestOpenEntity, resetFsState } from '../src/client/store.ts'
import { bench, stubDomGlobals, t } from './harness.client.ts'

let unbind: (() => void) | undefined
beforeEach(() => { stubDomGlobals() })
afterEach(() => { cleanup(); unbind?.(); resetFsState(); localStorage.clear(); vi.restoreAllMocks() })
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

async function open(role: 'owner' | 'viewer') {
  const b = bench({ file_access: [{ id: 'me', rev: 1, role }] })
  const mountLocalFolder = vi.fn(async () => ({ id: 'ws1', title: 'Mounted', path: '/work/mounted' }))
  const rebound = bindRuntime({ ...b.runtime, mountLocalFolder, hasMounts: async () => false })
  unbind = () => { rebound(); b.unbind() }
  render(<FilesProvider t={t}><Files /></FilesProvider>)
  await settle()
  expect(screen.getByRole('heading', { name: t('file.no-directory') })).toBeTruthy()
  return mountLocalFolder
}

it('links a local folder from the empty page', async () => {
  const mountLocalFolder = await open('owner')
  fireEvent.click(screen.getByRole('button', { name: t('linkLocalFolder') }))
  await settle()
  expect(mountLocalFolder).toHaveBeenCalledOnce()
  expect(screen.getByRole('tab').getAttribute('data-key')).toBe('d:root')
})

it('offers no link button to a viewer', async () => {
  await open('viewer')
  expect(screen.queryByRole('button', { name: t('linkLocalFolder') })).toBeNull()
})

it('opens the exact secondary mount while the main workbench retains its current root', async () => {
  const b = bench({ file_access: [{ id: 'me', rev: 1, role: 'owner' }] })
  const startFolderSession = vi.fn(async () => {})
  const browseLinked = vi.fn(async () => ({
    entries: [{ name: 'Flowers.md', relativePath: 'Flowers.md', kind: 'file' }], truncated: false,
  }))
  const readLinked = vi.fn(async () => ({
    digest: 'garden-v1', writable: false, desktopAvailable: false, body: { kind: 'text' as const, text: 'Roses' },
  }))
  let linked = false
  const rebound = bindRuntime({
    ...b.runtime, browseLinked, readLinked, startFolderSession, memberScope: () => 'member',
    getMountedFolder: async () => ({ id: 'primary', title: 'Home', path: '/Home', access: 'write' }),
    linkedDirectories: async () => linked ? [{ id: 'other-mount', workspaceId: 'other-workspace', name: 'Garden' }] : [],
    mountLocalFolder: async () => {
      linked = true
      return { id: 'other-workspace', mountId: 'other-mount', secondary: true, title: 'Garden', path: '/Garden' }
    },
  })
  unbind = () => { rebound(); b.unbind() }
  requestOpenEntity('folder', '')
  const sidebar = within(render(<FilesSidebar t={t} />).container)
  render(<FilesProvider t={t}><Files /></FilesProvider>)
  const root = await screen.findByRole('tab')
  expect(root.getAttribute('data-key')).toBe('d:root')
  fireEvent.click(sidebar.getByRole('button', { name: t('addMenu') }))
  fireEvent.click(screen.getByRole('menuitem', { name: t('linkFolder') }))
  const garden = await sidebar.findByRole('button', { name: 'Garden' })
  expect(garden.getAttribute('aria-expanded')).toBe('true')
  expect(garden.title).toContain(t('originalUnknown'))
  expect(sidebar.queryByText(t('originalUnknown'))).toBeNull()
  expect(sidebar.queryByText(t('folderSession'))).toBeNull()
  expect(root.getAttribute('aria-selected')).toBe('true')
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(await sidebar.findByRole('button', { name: 'Flowers.md' }))
  expect(browseLinked).toHaveBeenCalledWith('other-mount', '')
  expect((await screen.findByRole('tab', { name: /Flowers\.md/u })).getAttribute('aria-selected')).toBe('true')
  expect(await screen.findByLabelText(t('editor.contents'))).toBeTruthy()
  expect(readLinked).toHaveBeenCalledWith('other-mount', 'Flowers.md')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(root.isConnected).toBe(true)
  expect(sidebar.getByText('Home')).toBeTruthy()
  fireEvent.contextMenu(garden)
  fireEvent.click(screen.getByRole('menuitem', { name: t('folderSession') }))
  await settle()
  expect(startFolderSession).toHaveBeenCalledWith('other-workspace')
})

it.each([
  ['session/project-forbidden', 'folderSessionForbidden'],
  ['workspace/not-found', 'folderSessionMissing'],
  ['session/workspace-attach-failed', 'folderSessionNotOpened'],
  ['gateway/internal', 'folderSessionFailed'],
] as const)('reports %s without exposing Host paths', async (code, key) => {
  const b = bench({ file_access: [{ id: 'me', rev: 1, role: 'owner' }] })
  const privatePath = '/private/example/customer-a'
  const startFolderSession = vi.fn().mockRejectedValue(Object.assign(new Error(privatePath), { rpcError: { code, message: privatePath } }))
  const rebound = bindRuntime({ ...b.runtime, startFolderSession })
  unbind = () => { rebound(); b.unbind() }
  render(<FilesProvider t={t}>
    <OriginalFolder folder={{ id: 'ws', path: '/Garden', title: 'Garden' }} readOnly={false} />
    <FilesToasts />
  </FilesProvider>)
  const garden = screen.getByRole('button', { name: 'Garden' })
  fireEvent.contextMenu(garden)
  fireEvent.click(screen.getByRole('menuitem', { name: t('folderSession') }))
  await settle()
  expect(screen.getByText(t(key))).toBeTruthy()
  expect(document.body.textContent).not.toContain(privatePath)
  fireEvent.contextMenu(garden)
  expect(screen.getByRole('menuitem', { name: t('folderSession') }).hasAttribute('disabled')).toBe(false)
})
