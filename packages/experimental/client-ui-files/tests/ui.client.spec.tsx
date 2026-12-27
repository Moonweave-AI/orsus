// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { Files } from '../src/client/Files.tsx'
import { FilesPage } from '../src/client/FilesPage.tsx'
import { FilesSidebar } from '../src/client/FilesSidebar.tsx'
import { FilesToasts } from '../src/client/FilesToasts.tsx'
import { FilesProvider, pushToast, dismissToast, reasonText } from '../src/client/runtime.tsx'
import { EMPTY_WB, resetFsState, useOpenDirs, useWb } from '../src/client/store.ts'
import { applied, bench, failure, file, t } from './harness.client.ts'

let unbind: (() => void) | undefined
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() }))
})
afterEach(() => { cleanup(); unbind?.(); resetFsState(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const setup = (...args: Parameters<typeof bench>) => { const b = bench(...args); unbind = b.unbind; return b }
const rows = [
  file('src', { kind: 'folder' }),
  file('login', { name: 'login.ts', parent: 'src' }),
  file('readme', { name: 'README.md', kind: 'md' }),
]
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

describe('sidebar tree', () => {
  it('requests the file kind and lists folders before files', async () => {
    const b = setup({ file: rows })
    render(<FilesSidebar t={t} />)
    await settle()
    expect(b.ws.load).toHaveBeenCalledWith('file')
    expect(screen.getAllByRole('treeitem').filter(x => x.getAttribute('aria-level') === '1').map(x => x.textContent)).toEqual(['src', 'README.md'])
  })

  it('renders nothing in the collapsed rail and opens the page from the header', () => {
    const b = setup({ file: rows })
    const { container, rerender } = render(<FilesSidebar t={t} wide={false} />)
    expect(container.innerHTML).toBe('')
    rerender(<FilesSidebar t={t} />)
    fireEvent.click(screen.getByRole('button', { name: t('localFiles') }))
    expect(b.runtime.openFilesPage).toHaveBeenCalled()
  })

  it('exposes the single + add menu with newFile, newFolder, uploadFiles and linkFolder', async () => {
    const b = setup({ file: rows })
    const mountLocalFolder = vi.fn(async () => null)
    Object.assign(b.runtime, { memberScope: () => 'member', mountLocalFolder })
    render(<FilesSidebar t={t} />)
    await settle()
    expect(screen.getByRole('button', { name: t('localFiles') })).toBeTruthy()
    const commands = [t('newFile'), t('newFolder'), t('uploadFiles'), t('linkFolder')]
    for (const name of commands) expect(screen.queryByRole('button', { name })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: t('addMenu') }))
    const menu = within(screen.getByRole('menu'))
    for (const name of commands) expect(menu.getByRole('menuitem', { name })).toBeTruthy()
    fireEvent.click(menu.getByRole('menuitem', { name: t('linkFolder') }))
    await settle()
    expect(mountLocalFolder).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: t('addMenu') }))
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: t('uploadFiles') }))
    expect(screen.getByRole('dialog', { name: t('uploadFiles') })).toBeTruthy()
  })

  it('starts a root folder draft from the + menu and opens trash from the tree context menu', async () => {
    setup({ file: rows })
    render(<FilesSidebar t={t} />)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: t('addMenu') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('newFolder') }))
    fireEvent.keyDown(screen.getByPlaceholderText(t('folderName')), { key: 'Escape' })
    fireEvent.contextMenu(screen.getByRole('tree', { name: t('files') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('recentlyDeleted') }))
    expect(screen.getByRole('dialog', { name: t('recentlyDeleted') })).toBeTruthy()
  })

  it('expands a folder, opens a file and switches the page', async () => {
    const b = setup({ file: rows })
    render(<FilesSidebar t={t} />)
    fireEvent.click(screen.getByText('src'))
    await settle()
    fireEvent.click(screen.getByText('login.ts'))
    expect(b.runtime.openFilesPage).toHaveBeenCalled()
  })

  it('creates a file named in the inline row and refuses a duplicate name', async () => {
    const b = setup({ file: rows }, { createFile: () => applied({ id: 'n1' }) })
    const wbHook = renderHook(() => useWb())
    act(() => { wbHook.result.current[1](EMPTY_WB) })
    wbHook.unmount()
    render(<FilesSidebar t={t} />)
    fireEvent.click(screen.getByRole('button', { name: t('addMenu') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('newFile') }))
    const input = screen.getByPlaceholderText(t('fileName'))
    fireEvent.change(input, { target: { value: 'README.md' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByRole('alert')).toBeTruthy()
    fireEvent.change(input, { target: { value: 'notes.md' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await settle()
    expect(b.calls.find(c => c.name === 'createFile')).toMatchObject({ name: 'createFile', input: { name: 'notes.md', parent: null, folder: false } })
  })

  it('renames with F2 and asks before deleting with Delete', async () => {
    const b = setup({ file: rows })
    render(<FilesSidebar t={t} />)
    const row = screen.getByText('README.md').closest('[role=treeitem]')!
    fireEvent.keyDown(row, { key: 'F2' })
    const input = screen.getByLabelText(t('name'))
    fireEvent.change(input, { target: { value: 'ABOUT.md' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await settle()
    expect(b.calls.find(c => c.name === 'renameFile')).toMatchObject({ name: 'renameFile', input: { id: 'readme', name: 'ABOUT.md' } })
    fireEvent.keyDown(screen.getByText('README.md').closest('[role=treeitem]')!, { key: 'Delete' })
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })

  it('moves a dragged file onto a folder', async () => {
    const b = setup({ file: rows })
    render(<FilesSidebar t={t} />)
    const data = new Map<string, string>()
    const dataTransfer = { setData: (k: string, v: string) => { data.set(k, v) }, getData: (k: string) => data.get(k) ?? '', types: ['application/x-fl-file'], effectAllowed: '' }
    fireEvent.dragStart(screen.getByText('README.md').closest('[role=treeitem]')!, { dataTransfer })
    const folder = screen.getByText('src').closest('[role=treeitem]')!
    fireEvent.dragOver(folder, { dataTransfer })
    fireEvent.drop(folder, { dataTransfer })
    await settle()
    expect(b.calls.find(c => c.name === 'moveFile')).toMatchObject({ name: 'moveFile', input: { id: 'readme', parent: 'src' } })
  })

  it('syncs files once on mount and keeps folder, refresh and collapse actions in the tree menu', async () => {
    const b = setup({ file: rows }, { createFile: () => applied({ id: 'created-1' }) })
    const dirsHook = renderHook(() => useOpenDirs())
    act(() => { dirsHook.result.current[1]([]) })
    dirsHook.unmount()
    const { rerender } = render(<FilesSidebar t={t} />)
    await settle()
    rerender(<FilesSidebar t={t} />)
    await settle()
    expect(b.calls.filter(c => c.name === 'syncFiles')).toHaveLength(1)

    const tree = screen.getByRole('tree', { name: t('files') })
    fireEvent.contextMenu(tree)
    fireEvent.click(screen.getByRole('menuitem', { name: t('refreshFiles') }))
    await settle()
    expect(b.calls.filter(c => c.name === 'syncFiles')).toHaveLength(2)

    const srcRow = screen.getByText('src').closest('[role=treeitem]')!
    fireEvent.click(srcRow)
    expect(srcRow.getAttribute('aria-expanded')).toBe('true')
    fireEvent.contextMenu(srcRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('newFolder') }))
    const folderInput = screen.getByPlaceholderText(t('folderName'))
    fireEvent.change(folderInput, { target: { value: 'utils' } })
    fireEvent.keyDown(folderInput, { key: 'Enter' })
    await settle()
    expect(b.calls.find(c => c.name === 'createFile')).toMatchObject({ name: 'createFile', input: { name: 'utils', parent: 'src', folder: true } })

    fireEvent.contextMenu(tree)
    fireEvent.click(screen.getByRole('menuitem', { name: t('collapseAll') }))
    expect(srcRow.getAttribute('aria-expanded')).toBe('false')
  })

  it('suppresses active file highlight when another main panel is active', async () => {
    setup({ file: rows })
    const { rerender } = render(<FilesSidebar t={t} usePanelInfo={sel => sel({ activePanelId: 'space-files' as never })} />)
    fireEvent.click(screen.getByText('src'))
    await settle()
    fireEvent.click(screen.getByText('login.ts'))
    const row = screen.getByText('login.ts').closest('[role=treeitem]')!
    expect(row.getAttribute('aria-selected')).toBe('true')
    expect(row.getAttribute('data-selected')).toBe('true')
    expect(row.getAttribute('data-active')).toBe('true')

    rerender(<FilesSidebar t={t} usePanelInfo={sel => sel({ activePanelId: 'work-projects' as never })} />)
    expect(row.getAttribute('aria-selected')).toBe('false')
    expect(row.getAttribute('data-selected')).toBe('false')
    expect(row.hasAttribute('data-active')).toBe(false)
  })
})

describe('page', () => {
  it('shows the empty page while no tab is open and loads the three kinds', async () => {
    const b = setup({ file: rows })
    render(<FilesPage t={t} />)
    await settle()
    expect(b.ws.load.mock.calls.map(c => c[0])).toEqual(expect.arrayContaining(['file', 'tab', 'notice']))
  })

  it('shows the remembered tab of the workbench in an editor group', async () => {
    const b = setup({ file: rows, tab: [{ id: 't1', rev: 1, fileId: 'readme', owner: 'me', title: 'README.md' }] })
    render(<FilesProvider t={t}><Files /></FilesProvider>)
    await settle()
    expect(screen.getByRole('region', { name: 'login.ts' })).toBeTruthy()
    expect(b.ws.load.mock.calls.map(c => c[0])).toContain('tab')
  })

  it('opens the folder view from the #/files/folder address', async () => {
    setup({ file: rows })
    window.location.hash = '#/files/folder'
    render(<FilesProvider t={t}><Files /></FilesProvider>)
    await settle()
    expect(screen.getByRole('tab', { selected: true }).textContent).toContain(t('files'))
    expect(screen.getByLabelText(t('filterFiles'))).toBeTruthy()
    window.location.hash = ''
  })

  it('offers to restore a trashed file named by a closed-tab notice and dismisses it', async () => {
    const b = setup({
      file: [...rows, file('gone', { name: 'gone.md', kind: 'md', trashed: true, trashedWith: 'gone' })],
      notice: [{ id: 'n1', rev: 1, at: 1, kind: 'file-closed', text: { key: 'file.closed', params: { name: 'gone.md' } }, target: 'gone' }],
    })
    render(<FilesPage t={t} />)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: t('restoreFile') }))
    await settle()
    expect(b.calls.map(c => c.name)).toEqual(['restoreFile', 'dismissNotice'])
  })

  it('reports an unavailable Host through the toast stack', async () => {
    setup({ file: rows }, { createFile: () => failure('unavailable') })
    render(<><FilesSidebar t={t} /><FilesToasts /></>)
    fireEvent.click(screen.getByRole('button', { name: t('addMenu') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('newFile') }))
    const input = screen.getByPlaceholderText(t('fileName'))
    fireEvent.change(input, { target: { value: 'a.md' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await settle()
    expect(within(screen.getByRole('status')).getByText(t('theFileServiceDidNot'))).toBeTruthy()
  })
})

describe('toasts and reasons', () => {
  it('shows, acts on and dismisses toasts', () => {
    setup()
    vi.useFakeTimers()
    const onAction = vi.fn()
    render(<FilesToasts />)
    expect(screen.queryByRole('status')).toBeNull()
    let id = 0
    act(() => { id = pushToast({ v: 'info', title: 'Hello', desc: 'More', action: 'Undo', onAction }) })
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(onAction).toHaveBeenCalled()
    expect(screen.queryByText('Hello')).toBeNull()
    act(() => { dismissToast(id); pushToast({ v: 'info', title: 'Timed' }) })
    act(() => { vi.advanceTimersByTime(4100) })
    expect(screen.queryByText('Timed')).toBeNull()
    vi.useRealTimers()
  })

  it('renders Host reasons through the dictionary and falls back to the key', () => {
    setup()
    expect(reasonText({ key: 'file.exists' })).not.toBe('file.exists')
    expect(reasonText({ key: 'unknown.key' })).toBe('unknown.key')
    expect(reasonText({ key: 'file.closed', params: { name: 'a.md' } })).toContain('a.md')
  })
})
