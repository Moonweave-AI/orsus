// @vitest-environment jsdom
/** Regression tests for S2 client-ui-files fixes: mounted folder path, empty folder CTA, and the inline new-file row. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Files } from '../src/client/Files.tsx'
import { stubDomGlobals } from './harness.client.ts'
import { extractTransferEntries } from '../src/client/Extra.tsx'
import { FilesSidebar } from '../src/client/FilesSidebar.tsx'
import { en, type FilesKey } from '../src/client/locales.ts'
import { bindRuntime, FilesProvider, type MountedLocalFolder, type Translate } from '../src/client/runtime.tsx'
import { resetFsState } from '../src/client/store.ts'

const t: Translate = (key: FilesKey, params) => en[key].replace(/\{(\w+)\}/g, (_m, k: string) => String(params?.[k] ?? ''))

function makeWs(items: readonly Record<string, unknown>[] = []) {
  const fileView = { status: 'ready' as const, items, byId: new Map() }
  const accessView = { status: 'ready' as const, items: [{ id: 'me', rev: 1, role: 'owner' }], byId: new Map() }
  const snapshot = { link: 'live' as const, kinds: { file: fileView, file_access: accessView } }
  return {
    all: () => items,
    getSnapshot: () => snapshot,
    view: (kind?: string) => (kind === 'file_access' ? accessView : fileView),
    subscribe: () => () => {},
    load: vi.fn(async () => undefined),
    act: vi.fn(async () => ({ ok: true, value: { id: 'created-1' } })),
    refetch: vi.fn(async () => undefined),
  }
}

let unbind: (() => void) | undefined

afterEach(() => {
  cleanup()
  unbind?.()
  unbind = undefined
  resetFsState()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('S2 client-ui-files fixes', () => {
  it('consolidates creation, import and folder linking into the single + menu with distinct icons', async () => {
    stubDomGlobals()
    vi.stubGlobal('showOpenFilePicker', undefined)
    const startFolderSession = vi.fn(async () => {})
    const openFilesPage = vi.fn()
    const mountLocalFolder = vi.fn(async () => ({ id: 'ws', title: 'Garden', path: '/Garden', access: 'write' as const }))
    unbind = bindRuntime({
      ws: makeWs([{ id: 'readme', kind: 'text', name: 'Notes', parent: null }]) as never,
      memberScope: () => 'member', readBody: async () => undefined, openFilesPage,
      mountLocalFolder, startFolderSession, locale: () => 'en', t,
    })
    render(<FilesSidebar t={t} />)
    expect(screen.getByRole('button', { name: t('localFiles') })).toBeTruthy()
    const actions = ['newFile', 'newFolder', 'uploadFiles', 'linkFolder'] as const
    for (const key of actions) expect(screen.queryByRole('button', { name: t(key) })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: t('addMenu') }))
    for (const key of actions) expect(screen.getByRole('menuitem', { name: t(key) })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: t('linkFolder') }))
    const root = await screen.findByRole('button', { name: 'Garden' })
    expect(root.title).toContain(t('originalWrite'))
    expect(screen.queryByText(t('originalWrite'))).toBeNull()
    expect(screen.queryByText(t('folderSession'))).toBeNull()
    expect(openFilesPage).toHaveBeenCalledOnce()
    fireEvent.contextMenu(root)
    fireEvent.click(screen.getByRole('menuitem', { name: t('folderSession') }))
    await waitFor(() => { expect(startFolderSession).toHaveBeenCalledWith('ws') })
  })

  it('opens the selected local handle without selecting a folder or importing data', async () => {
    const mountLocalFolder = vi.fn()
    const importBytes = vi.fn()
    stubDomGlobals()
    const data = new TextEncoder().encode('draft')
    const file = Object.assign(new File([data], 'Draft.txt'), { arrayBuffer: async () => data.buffer })
    const pick = vi.fn(async () => [{ name: 'Draft.txt', getFile: async () => file }])
    vi.stubGlobal('showOpenFilePicker', pick)
    unbind = bindRuntime({
      ws: makeWs() as never, readBody: async () => undefined, openFilesPage: vi.fn(), memberScope: () => 'member',
      mountLocalFolder, importBytes, locale: () => 'en', t,
    })
    render(<FilesProvider t={t}><Files /></FilesProvider>)
    fireEvent.click(await screen.findByRole('button', { name: t('linkFiles') }))
    const tab = await screen.findByRole('tab', { name: /Draft\.txt/u })
    expect(tab.hasAttribute('data-tmp')).toBe(false)
    expect(await screen.findByLabelText(t('editor.contents'))).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(pick).toHaveBeenCalledWith({ multiple: false })
    expect(mountLocalFolder).not.toHaveBeenCalled()
    expect(importBytes).not.toHaveBeenCalled()
  })

  it('keeps an empty folder aligned with its siblings and indents only actual children', async () => {
    const nodes = [
      { id: 'empty', kind: 'folder', name: 'Empty', parent: null },
      { id: 'dir', kind: 'folder', name: 'Docs', parent: null },
      { id: 'sibling', kind: 'text', name: 'Other', parent: null },
      { id: 'child', kind: 'text', name: 'Child', parent: 'dir' },
    ]
    unbind = bindRuntime({
      ws: makeWs(nodes) as never, readBody: async () => undefined, openFilesPage: vi.fn(), locale: () => 'en', t,
    })
    render(<FilesSidebar t={t} />)
    const row = (name: string) => screen.getByText(name).closest<HTMLElement>('[role=treeitem]')!
    fireEvent.click(row('Empty'))
    expect(row('Empty').style.paddingLeft).toBe(row('Other').style.paddingLeft)
    expect(row('Empty').style.paddingLeft).toBe(row('Docs').style.paddingLeft)
    expect(row('Empty').hasAttribute('data-has-arrow')).toBe(false)
    expect(row('Docs').getAttribute('data-has-arrow')).toBe('true')
    fireEvent.click(row('Docs'))
    await waitFor(() => { expect(row('Child').getAttribute('aria-level')).toBe('2') })
    expect(parseInt(row('Child').style.paddingLeft)).toBeGreaterThan(parseInt(row('Other').style.paddingLeft))
  })

  it('separates additional mounts from the primary tree and opens a nested original through that mount', async () => {
    stubDomGlobals()
    vi.stubGlobal('innerWidth', 600)
    const dismissDrawer = vi.fn()
    const startFolderSession = vi.fn(async () => {})
    const openLinked = vi.fn(async () => {})
    const readLinked = vi.fn(async () => ({
      digest: 'v1', writable: true, desktopAvailable: true, body: { kind: 'text' as const, text: '# Welcome' },
    }))
    const browseLinked = vi.fn(async (_id: string, path: string) => ({
      entries: path === '' ? [{ name: 'a.csv', kind: 'file', relativePath: 'a.csv' }, { name: 'Docs', kind: 'directory', relativePath: 'Docs' }]
        : [{ name: 'Intro.md', kind: 'file', relativePath: 'Docs/Intro.md' }],
      truncated: false,
    }))
    unbind = bindRuntime({
      ws: makeWs([]) as never,
      readBody: async () => undefined,
      openFilesPage: vi.fn(),
      memberScope: () => 'member',
      startFolderSession,
      linkedDirectories: async () => [{ id: 'm2', name: 'Project', workspaceId: 'secondary', access: 'write' as const }],
      browseLinked, openLinked, readLinked,
      locale: () => 'en', t,
    })
    render(<FilesSidebar t={t} dismissDrawer={dismissDrawer} />)
    render(<FilesProvider t={t}><Files /></FilesProvider>)
    const root = await screen.findByRole('button', { name: 'Project' })
    expect(root.title).toContain(t('originalWrite'))
    expect(screen.queryByText(t('originalWrite'))).toBeNull()
    expect(screen.queryByText(t('folderSession'))).toBeNull()
    fireEvent.click(root)
    const folder = await screen.findByRole('button', { name: 'Docs' })
    // Folders come first, as in the space's own files.
    expect(folder.compareDocumentPosition(screen.getByRole('button', { name: 'a.csv' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(folder)
    const row = await screen.findByRole('button', { name: 'Intro.md' })
    expect(dismissDrawer).not.toHaveBeenCalled()
    fireEvent.click(row)
    expect(dismissDrawer).toHaveBeenCalledOnce()
    const tab = await screen.findByRole('tab', { name: /Intro\.md/u })
    expect(tab.hasAttribute('data-tmp')).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.doubleClick(row)
    await waitFor(() => { expect(tab.hasAttribute('data-tmp')).toBe(false) })
    fireEvent.keyDown(row, { key: 'Enter' })
    expect(screen.getAllByRole('tab', { name: /Intro\.md/u })).toHaveLength(1)
    expect(await screen.findByLabelText(t('editor.contents'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t('preview') }))
    expect(await screen.findByRole('heading', { name: 'Welcome' })).toBeTruthy()
    expect(readLinked).toHaveBeenCalledWith('m2', 'Docs/Intro.md')
    expect(openLinked).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: t('openWithSystemApp') }))
    expect(openLinked).toHaveBeenCalledWith('m2', 'Docs/Intro.md', 'v1')
    expect(browseLinked.mock.calls).toEqual([['m2', ''], ['m2', 'Docs']])
    fireEvent.contextMenu(root)
    fireEvent.click(screen.getByRole('menuitem', { name: t('folderSession') }))
    await waitFor(() => { expect(startFolderSession).toHaveBeenCalledWith('secondary') })
  })

  it('titles the header with the mounted folder, offers the CTA when unmounted, and names a new file in the tree', async () => {
    const mountLocalFolder = vi.fn(async (): Promise<MountedLocalFolder | null> => ({
      id: 'ws-real',
      title: 'orsus',
      path: '/Users/dev/orsus',
    }))
    let currentFolder: MountedLocalFolder | null = null
    unbind = bindRuntime({
      ws: makeWs([]) as never,
      readBody: async () => undefined,
      openFilesPage: vi.fn(),
      mountLocalFolder,
      getMountedFolder: async () => currentFolder,
      locale: () => 'en',
      t,
    })

    const { rerender } = render(<FilesSidebar t={t} />)
    const addBtn = await screen.findByRole('button', { name: t('addMenu') })
    expect(addBtn).toBeTruthy()

    // Selecting Link local folder mounts the folder; the Local files header then names its path
    currentFolder = { id: 'ws-real', title: 'orsus', path: '/Users/dev/orsus' }
    fireEvent.click(addBtn)
    fireEvent.click(screen.getByRole('menuitem', { name: t('linkFolder') }))
    await waitFor(() => { expect(mountLocalFolder).toHaveBeenCalledOnce() })
    rerender(<FilesSidebar t={t} />)
    await waitFor(() => {
      const headerBtn = screen.getByRole('button', { name: `orsus · ${t('device.host')}` })
      expect(headerBtn.getAttribute('title')).toBe(`orsus · ${t('device.host')} — /Users/dev/orsus`)
    })

    fireEvent.click(screen.getByRole('button', { name: t('addMenu') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('newFile') }))
    expect(screen.queryByRole('dialog')).toBeNull()
    const input = screen.getByPlaceholderText(t('fileName'))
    expect(input.parentElement?.querySelector('svg.lucide-file-plus-2')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: t('addMenu') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('newFolder') }))
    expect(screen.getByPlaceholderText(t('folderName')).parentElement?.querySelector('svg.lucide-folder-plus')).toBeTruthy()
  })

  it('loops DirectoryReader.readEntries() across >100 items and preserves empty folders and Chinese names', async () => {
    const batch1 = Array.from({ length: 100 }, (_, i) => ({
      isFile: true,
      isDirectory: false,
      name: `资料-${i}.md`,
      file: (cb: (f: File) => void) => { cb(new File([`#${i}`], `资料-${i}.md`)) },
    }))
    const emptySub = {
      isFile: false,
      isDirectory: true,
      name: '空目录',
      createReader: () => ({
        readEntries: (cb: (list: unknown[]) => void) => { cb([]) },
      }),
    }
    const batch2 = [
      {
        isFile: true,
        isDirectory: false,
        name: '总结-101.md',
        file: (cb: (f: File) => void) => { cb(new File(['#101'], '总结-101.md')) },
      },
      emptySub,
    ]
    let calls = 0
    const rootEntry = {
      isFile: false,
      isDirectory: true,
      name: '导入包',
      createReader: () => ({
        readEntries: (cb: (list: unknown[]) => void) => {
          calls += 1
          cb(calls === 1 ? batch1 : calls === 2 ? batch2 : [])
        },
      }),
    }
    const entries = await extractTransferEntries({
      items: [{ kind: 'file', webkitGetAsEntry: () => rootEntry }],
      files: [],
    } as never)
    expect(calls).toBe(3)
    expect(entries.filter(e => e.file !== null)).toHaveLength(101)
    expect(entries.find(e => e.file === null && e.path === '导入包/空目录')).toBeTruthy()
  })

  it('shows MissingFolderNotice with Find again and Remove from Orsus confirmation when a linked folder disappears', async () => {
    stubDomGlobals()
    const relocateFolder = vi.fn(async () => ({ id: 'ws2', mountId: 'm-gone', secondary: true, title: 'Restored', path: '/Restored' }))
    const unmountFolder = vi.fn(async () => true)
    unbind = bindRuntime({
      ws: makeWs([]) as never,
      readBody: async () => undefined,
      openFilesPage: vi.fn(),
      memberScope: () => 'member',
      linkedDirectories: async () => [{ id: 'm-gone', name: 'MovedFolder', workspaceId: 'ws-gone', missing: true }],
      relocateFolder,
      unmountFolder,
      locale: () => 'en',
      t,
    })
    render(<FilesSidebar t={t} />)
    expect(await screen.findByText(t('folderMissing'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t('findAgain') }))
    await waitFor(() => { expect(relocateFolder).toHaveBeenCalledWith('m-gone') })
    fireEvent.click(screen.getByRole('button', { name: t('removeLinkShort') }))
    const dlg = await screen.findByRole('dialog')
    expect(within(dlg).getByText(t('removeLinkBody'))).toBeTruthy()
    fireEvent.click(within(dlg).getByRole('button', { name: t('removeLinkConfirm') }))
    await waitFor(() => { expect(unmountFolder).toHaveBeenCalledWith('m-gone') })
  })
})
