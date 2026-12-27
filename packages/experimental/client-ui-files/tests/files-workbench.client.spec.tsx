// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, createEvent, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { Files } from '../src/client/Files.tsx'
import { FilesToasts } from '../src/client/FilesToasts.tsx'
import { FilesProvider } from '../src/client/runtime.tsx'
import { EMPTY_WB, keepMine, openRight, openTab, resetFsState, setDraft, setFsState, tabOf, useWb, type WB } from '../src/client/store.ts'
import { bench, failure, file, makeDataTransfer, stubBox, stubDomGlobals, t } from './harness.client.ts'

let unbind: (() => void) | undefined
const setWbState = (wb: WB) => {
  const { result, unmount } = renderHook(() => useWb())
  act(() => { result.current[1](wb) })
  unmount()
}
beforeEach(() => { stubDomGlobals(); setWbState(EMPTY_WB) })
afterEach(() => { cleanup(); unbind?.(); resetFsState(); localStorage.clear(); vi.useRealTimers(); vi.restoreAllMocks() })
const setup = (...args: Parameters<typeof bench>) => { const b = bench(...args); unbind = b.unbind; return b }
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

const files = [
  file('src', { name: 'src', kind: 'folder' }),
  file('sub', { name: 'sub', kind: 'folder', parent: 'src' }),
  file('login', { name: 'login.ts', kind: 'text', parent: 'src' }),
  file('readme', { name: 'README.md', kind: 'md', parent: 'src' }),
  file('page', { name: 'index.html', kind: 'html', parent: 'src' }),
]

describe('Files workbench coverage', () => {
  it('hydrates store tabs, syncs open/close tabs, handles loading/error phases and notice dismiss', async () => {
    const b = setup({
      file: files,
      tab: [{ id: 't1', rev: 1, fileId: 'readme', owner: 'me', title: 'README.md' }],
      notice: [{ id: 'n1', rev: 1, at: 1, kind: 'file-closed', text: { key: 'file.closed', params: { name: 'x.md' } } }],
    }, {}, 'reconnecting', 'loading')
    render(<FilesProvider t={t}><Files /><FilesToasts /></FilesProvider>)
    await settle()

    // Dismiss notice without restore button
    fireEvent.click(screen.getByRole('button', { name: t('dismiss2') }))
    await settle()
    expect(b.calls.some(c => c.name === 'dismissNotice')).toBe(true)

    // Switch to error -> retry -> ready
    act(() => { b.setFileStatus('error') })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: t('retry') }))
    expect(b.ws.refetch).toHaveBeenCalledWith('file')

    act(() => { b.setFileStatus('ready') })
    await settle()
    // Open login.ts via QuickOpen (syncs openStoreTab) and close readme (syncs closeStoreTab)
    fireEvent.keyDown(window, { key: 'p', metaKey: true })
    const qoDlg = screen.getByRole('dialog', { name: t('quickOpen') })
    fireEvent.keyDown(qoDlg, { key: 'a' })
    fireEvent.click(screen.getByRole('option', { name: /login\.ts/ }))
    await settle()
    expect(b.calls.some(c => c.name === 'openTab' && c.input['fileId'] === 'login')).toBe(true)
    const rTab = document.querySelector<HTMLElement>('[role=tab][data-key="f:readme"]')!
    fireEvent.click(within(rTab).getByRole('button'))
    fireEvent(rTab, new Event('webkitAnimationEnd', { bubbles: true }))
    await settle()
    expect(b.calls.some(c => c.name === 'closeTab' && c.input['fileId'] === 'readme')).toBe(true)
  })

  it('covers watermark drop/recent/folder-view, shortcuts on empty/non-rich, and QuickOpen scrim/dirty', async () => {
    setup({ file: files })
    setWbState({ ...EMPTY_WB, recent: ['readme'] })
    setDraft('readme', 'unsaved')
    const { container } = render(<FilesProvider t={t}><Files /><FilesToasts /></FilesProvider>)
    await settle()

    // Shortcuts when no groups open & ignored modifier combos
    fireEvent.keyDown(window, { code: 'Backslash', metaKey: true, altKey: true })
    const typed = new KeyboardEvent('keydown', { code: 'KeyP', key: '¶', ctrlKey: true, altKey: true, modifierAltGraph: true, cancelable: true })
    window.dispatchEvent(typed)
    expect(typed.defaultPrevented).toBe(false)
    fireEvent.keyDown(window, { code: 'KeyP', metaKey: true, altKey: true })
    fireEvent.keyDown(window, { key: 'x', metaKey: true, altKey: true })
    fireEvent.keyDown(window, { key: 'w', metaKey: true })
    fireEvent.keyDown(window, { key: 's', metaKey: true })

    // QuickOpen: multi-match sort, empty-results Enter, scrim click + dirty dot
    fireEvent.keyDown(window, { key: 'p', metaKey: true })
    const qoDlg = screen.getByRole('dialog', { name: t('quickOpen') })
    const qoInput = screen.getByLabelText(t('openAFileByName2'))
    fireEvent.change(qoInput, { target: { value: 's' } })
    fireEvent.change(qoInput, { target: { value: 'zzzzz' } })
    fireEvent.keyDown(qoDlg, { key: 'Enter' })
    fireEvent.click(qoDlg)
    fireEvent.click(qoDlg.parentElement!)

    // Watermark dragOver/drop (non-file and file), Open folder view, Recent click
    const wm = container.querySelector('[class*="fl-wm"]')!
    // jsdom is not an Apple device, so the key hints name Ctrl.
    expect(wm.textContent).toContain('Ctrl+P')
    expect(wm.textContent).not.toContain('⌘')
    fireEvent.dragOver(wm, { dataTransfer: makeDataTransfer({}, [], ['text/plain']) })
    fireEvent.drop(wm, { dataTransfer: makeDataTransfer({}, [], ['text/plain']) })
    fireEvent.dragOver(wm, { dataTransfer: makeDataTransfer({ 'application/x-fl-file': 'login' }) })
    fireEvent.click(screen.getByRole('button', { name: /README\.md/ }))
    await settle()

    // Reset to watermark and test Open folder view + drop file
    setWbState(EMPTY_WB)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: t('openFolderView') }))
    await settle()
    setWbState(EMPTY_WB)
    await settle()
    const wm2 = container.querySelector('[class*="fl-wm"]')!
    fireEvent.drop(wm2, { dataTransfer: makeDataTransfer({ 'application/x-fl-file': 'login' }) })
    await settle()
    expect(screen.getByRole('region', { name: 'login.ts' })).toBeTruthy()
  })

  it('names the Mac keys on an Apple device in the empty editor', async () => {
    document.documentElement.dataset.platform = 'darwin'
    try {
      setup({ file: files })
      setWbState(EMPTY_WB)
      const { container } = render(<FilesProvider t={t}><Files /></FilesProvider>)
      await settle()
      expect(container.querySelector('[class*="fl-wm"]')!.textContent).toContain('⌘P')
      expect(screen.getByRole('heading', { name: t('start.title') })).toBeTruthy()
    } finally {
      delete document.documentElement.dataset.platform
    }
  })

  it('covers bench callbacks, reveal, copyPath, save, review/upload/search/compare dialogs, leaving timer and multi-dirty close', async () => {
    const b = setup({ file: files })
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('no'))
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const three = openRight(
      openRight(openTab(openTab(EMPTY_WB, tabOf('file', 'readme')), tabOf('file', 'login')), 'g1', tabOf('dir', '')),
      'g2',
      tabOf('file', 'readme'),
    )
    setWbState(three)
    const { container } = render(
      <>
        <div data-fid="readme" />
        <FilesProvider t={t}><Files /><FilesToasts /></FilesProvider>
      </>,
    )
    await settle()

    // Sash double-click with 3 groups and non-arrow key on sash
    const sashes = screen.getAllByRole('separator', { name: t('resizeEditorGroups') })
    fireEvent.keyDown(sashes[0]!, { key: 'a' })
    fireEvent.doubleClick(sashes[0]!)

    // Tab context menu: reveal (with DOM element + without), copyPath (ok + fail), pin, closeSaved (empty keys when all dirty)
    const firstTab = container.querySelector<HTMLElement>('[role=tab][data-key="f:readme"]')!
    fireEvent.doubleClick(firstTab)
    fireEvent.contextMenu(firstTab)
    fireEvent.click(screen.getByRole('menuitem', { name: t('copyPath') }))
    await settle()
    fireEvent.contextMenu(firstTab)
    fireEvent.click(screen.getByRole('menuitem', { name: t('copyPath') }))
    await settle()

    // Reveal with fake timers (element present) and absent
    vi.useFakeTimers()
    fireEvent.contextMenu(firstTab)
    fireEvent.click(screen.getByRole('menuitem', { name: t('revealInSidebar') }))
    act(() => { vi.advanceTimersByTime(1600) })
    const loginTab = container.querySelector<HTMLElement>('[role=tab][data-key="f:login"]')!
    fireEvent.contextMenu(loginTab)
    fireEvent.click(screen.getByRole('menuitem', { name: t('revealInSidebar') }))
    act(() => { vi.advanceTimersByTime(200) })

    // Clean tab close -> leaving 3000ms fallback timer commits close
    fireEvent.click(within(loginTab).getByRole('button'))
    act(() => { vi.advanceTimersByTime(3100) })
    vi.useRealTimers()
    await settle()

    // Re-add login to g1 and test narrow merge with overlapping tabs and missing focus id
    setWbState({ ...openRight(openTab(EMPTY_WB, tabOf('file', 'readme')), 'g1', tabOf('file', 'readme')), focus: 'missing' })
    await settle()
    Object.defineProperty(window, 'innerWidth', { value: 800, configurable: true })
    act(() => { window.dispatchEvent(new Event('resize')) })
    await settle()
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true })
    act(() => { window.dispatchEvent(new Event('resize')) })

    // Bench focus (mouseDown), drop (tab, file here, file split, empty), and html preview shortcut
    setWbState(openRight(openTab(openTab(EMPTY_WB, tabOf('dir', '')), tabOf('dir', 'src')), 'g1', tabOf('file', 'page')))
    await settle()
    const sections = container.querySelectorAll('section')
    fireEvent.mouseDown(sections[1]!)
    stubBox(sections[0]!)
    const dropOn = (sec: Element, dt: unknown, clientX: number) => {
      const ev = createEvent.drop(sec)
      Object.defineProperty(ev, 'dataTransfer', { value: dt })
      Object.defineProperty(ev, 'clientX', { value: clientX })
      fireEvent(sec, ev)
    }
    dropOn(sections[0]!, makeDataTransfer({ 'application/x-fl-file': 'readme' }), 10)
    dropOn(sections[0]!, makeDataTransfer({ 'application/x-fl-file': 'readme' }), 90)
    dropOn(sections[0]!, makeDataTransfer({ 'application/x-fl-tab': JSON.stringify({ g: 'g2', key: 'f:page' }) }), 10)
    dropOn(sections[0]!, makeDataTransfer({}, [], ['application/x-fl-file']), 10)
    fireEvent.keyDown(window, { code: 'KeyP', metaKey: true, altKey: true })

    // Dir tab: replaceDir with another tab in the same group (has=true and has=false) + UploadDialog
    setWbState(openRight(openTab(openTab(openTab(EMPTY_WB, tabOf('file', 'login')), tabOf('dir', '')), tabOf('dir', 'src')), 'g1', tabOf('file', 'page')))
    await settle()
    fireEvent.click(container.querySelector('[role=tab][data-key="d:root"]')!)
    fireEvent.click(screen.getByRole('button', { name: t('fileActions') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('uploadFiles') }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: t('cancel') }))
    fireEvent.doubleClick(screen.getAllByRole('listitem')[0]!)
    await settle()
    fireEvent.doubleClick(screen.getAllByRole('listitem')[0]!)
    await settle()

    // Breadcrumb openDir from file tab + SearchFiles onOpen + ReviewDialog + Agent stop + Compare reload/close + Save refused
    setWbState(openTab(openTab(EMPTY_WB, tabOf('file', 'readme')), tabOf('file', 'login')))
    await settle()
    fireEvent.click(container.querySelector('[role=tab][data-key="f:readme"]')!)
    fireEvent.click(screen.getByRole('button', { name: 'README.md' }))
    fireEvent.click(screen.getByRole('option', { name: 'sub' }))
    await settle()

    // SearchFiles onOpen
    fireEvent.keyDown(window, { key: 'f', metaKey: true, shiftKey: true })
    fireEvent.change(screen.getByLabelText(t('searchTextInAllFiles2')), { target: { value: 'text of' } })
    fireEvent.click(screen.getAllByRole('option')[0]!)
    await settle()

    // Agent editing + stop, ReviewBar -> ReviewDialog -> Done
    act(() => { setFsState({ agent: { id: 'ag1', name: 'Scout', file: 'readme', stoppable: true }, review: { id: 'ag1', name: 'Scout', file: 'readme', lines: 1 }, base: { readme: 'old' } }) })
    fireEvent.click(container.querySelector('[role=tab][data-key="f:readme"]')!)
    fireEvent.click(screen.getByRole('button', { name: t('stop') }))
    fireEvent.click(screen.getByRole('button', { name: t('review') }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: t('done') }))

    // Save refused, Save ok (with file present & with file removed mid-save), and Save blocked by disk conflict
    act(() => { setDraft('readme', 'line1\n') })
    b.ws.act.mockResolvedValueOnce(failure('refused'))
    fireEvent.keyDown(window, { key: 's', metaKey: true })
    await settle()
    fireEvent.keyDown(window, { key: 's', metaKey: true })
    await settle()
    act(() => { setDraft('readme', 'line2\n') })
    b.bodies.set('readme', 'other\n')
    act(() => { b.set('file', files.map(f => (f.id === 'readme' ? { ...f, rev: 2 } : f))) })
    await settle()
    fireEvent.keyDown(window, { key: 's', metaKey: true })
    fireEvent.click(screen.getByRole('button', { name: t('compare2') }))
    // Clear conflict externally while Compare dialog is open to cover fallback to cmp.body and ''
    act(() => { keepMine('readme') })
    await settle()
    b.bodies.set('readme', undefined)
    act(() => { b.set('file', files.map(f => (f.id === 'readme' ? { ...f, rev: 3 } : f))) })
    await settle()
    act(() => { keepMine('readme') })
    await settle()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: t('reload') }))
    act(() => { setDraft('readme', 'mine2') })
    b.bodies.set('readme', 'other2')
    act(() => { b.set('file', files.map(f => (f.id === 'readme' ? { ...f, rev: 4 } : f))) })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: t('compare2') }))
    // Header X close button triggers Dialog onClose (Files.tsx:165)
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: t('close') })[0]!)
    await act(async () => { await new Promise(r => setTimeout(r, 120)) })
    fireEvent.click(screen.getByRole('button', { name: t('compare2') }))
    fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: t('close') })[1]!)

    // Multi-file dirty close -> Cancel (closeDlg), single-file with vanished file, then multi-file Cmd+Enter save
    setWbState(openTab(openTab(openTab(EMPTY_WB, tabOf('file', 'readme')), tabOf('file', 'login')), tabOf('dir', '')))
    await settle()
    act(() => { setDraft('readme', 'd1'); setDraft('login', 'd2') })
    const rTab0 = container.querySelector<HTMLElement>('[role=tab][data-key="f:readme"]')!
    fireEvent.click(within(rTab0).getByRole('button'))
    act(() => { b.set('file', files.filter(f => f.id !== 'readme')) })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: t('cancel') }))
    act(() => { b.set('file', files) })
    setWbState(openTab(openTab(openTab(EMPTY_WB, tabOf('file', 'readme')), tabOf('file', 'login')), tabOf('dir', '')))
    await settle()
    act(() => { setDraft('readme', 'd1'); setDraft('login', 'd2') })
    const dirTab = container.querySelector<HTMLElement>('[role=tab][data-key="d:root"]')!
    fireEvent.contextMenu(dirTab)
    fireEvent.click(screen.getByRole('menuitem', { name: t('closeOthers') }))
    fireEvent.keyDown(document, { key: 'Enter', metaKey: true })
    await settle()

    // Close saved when all tabs are dirty -> keys = []
    setWbState(openTab(EMPTY_WB, tabOf('file', 'readme')))
    await settle()
    act(() => { setDraft('readme', 'd3') })
    const rTab = container.querySelector<HTMLElement>('[role=tab][data-key="f:readme"]')!
    fireEvent.contextMenu(rTab)
    fireEvent.click(screen.getByRole('menuitem', { name: t('closeSaved') }))
    // Save when file is absent from s.fs (loading phase prevents prune) -> s.fs.find(...)?.name ?? ''
    act(() => { b.setFileStatus('loading'); b.set('file', files.filter(f => f.id !== 'readme')) })
    fireEvent.keyDown(window, { key: 's', metaKey: true })
    await settle()
  })

  it('hydrates from store tabs when stale wb is pruned empty and renders ApprovalBanner for file approvals', async () => {
    const b = setup({
      file: files,
      tab: [{ id: 't1', rev: 1, fileId: 'readme', owner: 'me', title: 'README.md' }],
    })
    const snap = {
      ...b.ws.getSnapshot(),
      kinds: {
        ...b.ws.getSnapshot().kinds,
        inbox: {
          status: 'ready',
          refreshing: false,
          items: [{ id: 'apv1', rev: 1, kind: 'approval', status: 'open', agent: 'atlas', title: 'Atlas wants to delete archive', file: 'src' }],
          byId: new Map(),
        },
        person: {
          status: 'ready',
          refreshing: false,
          items: [{ id: 'atlas', rev: 1, name: 'Atlas' }],
          byId: new Map(),
        },
      },
    }
    b.ws.getSnapshot = () => snap
    // Seed a stale tab referencing a file that no longer exists
    setWbState(openTab(EMPTY_WB, tabOf('file', 'stale-other-space')))
    render(<FilesProvider t={t}><Files /><FilesToasts /></FilesProvider>)
    await settle()
    // Should hydrate from storeTabs instead of calling closeTab on 'readme'
    expect(b.calls.some(c => c.name === 'closeTab' && c.input['fileId'] === 'readme')).toBe(false)
    expect(document.querySelector('[role=tab][data-key="f:readme"]')).toBeTruthy()
    expect(screen.getByText('Atlas wants to delete archive')).toBeTruthy()
  })

  it('keeps status bar always visible, splits on Cmd/Ctrl+Alt+\\, previews in QuickOpen and jumps to matched line from SearchFiles', async () => {
    const b = setup({ file: files })
    b.bodies.set('login', 'first\nsecond\nconst targetNeedle = 42\nfourth')
    render(<FilesProvider t={t}><Files /><FilesToasts /></FilesProvider>)
    await settle()

    // Status bar is visible even on empty watermark state
    const statusBar = screen.getByRole('status', { name: t('statusBar') })
    expect(within(statusBar).getByText(t('files'))).toBeTruthy()
    expect(within(statusBar).queryByText('UTF-8')).toBeNull()

    // QuickOpen single Enter opens as preview tab (data-tmp="true")
    fireEvent.keyDown(window, { key: 'p', metaKey: true })
    const qoInput = screen.getByLabelText(t('openAFileByName2'))
    fireEvent.change(qoInput, { target: { value: 'README' } })
    fireEvent.keyDown(screen.getByRole('dialog', { name: t('quickOpen') }), { key: 'Enter' })
    await settle()
    const previewTab = document.querySelector<HTMLElement>('[role=tab][data-key="f:readme"]')!
    expect(previewTab.getAttribute('data-tmp')).toBe('true')

    // Editing the preview tab pins it automatically
    const readmeTa = screen.getByLabelText(t('edit') + 'README.md')
    fireEvent.change(readmeTa, { target: { value: 'edited readme' } })
    await settle()
    expect(document.querySelector<HTMLElement>('[role=tab][data-key="f:readme"]')!.hasAttribute('data-tmp')).toBe(false)

    // Cmd+\ and Ctrl+\ split editor right
    fireEvent.keyDown(window, { code: 'Backslash', metaKey: true, altKey: true })
    await settle()
    expect(screen.getAllByRole('tablist')).toHaveLength(2)
    fireEvent.keyDown(window, { code: 'Backslash', ctrlKey: true, altKey: true })
    await settle()
    expect(screen.getAllByRole('tablist')).toHaveLength(3)

    // SearchFiles loads unopened login.ts body and jumps CodeEditor to line 3
    fireEvent.keyDown(window, { key: 'f', metaKey: true, shiftKey: true })
    await settle()
    const searchInput = screen.getByLabelText(t('searchTextInAllFiles2'))
    fireEvent.change(searchInput, { target: { value: 'targetNeedle' } })
    const searchDlg = screen.getByRole('dialog', { name: t('searchInFiles') })
    fireEvent.keyDown(searchDlg, { key: 'Enter' })
    await settle()

    const loginTa = screen.getByLabelText<HTMLTextAreaElement>(t('edit') + 'login.ts')
    expect(loginTa.selectionStart).toBe('first\nsecond\n'.length)
    expect(within(statusBar).getByText(t('lnCol', { ln: 3, col: 1 }))).toBeTruthy()
    expect(within(statusBar).getByText(t('langTypescript'))).toBeTruthy()
  })
})
