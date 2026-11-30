// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, createEvent, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { EditorGroup, type Bench } from '../src/client/Group.tsx'
import { FilesDialogs, FilesExplorer } from '../src/client/Explorer.tsx'
import { Files } from '../src/client/Files.tsx'
import { FilesToasts } from '../src/client/FilesToasts.tsx'
import { FilesProvider } from '../src/client/runtime.tsx'
import { EMPTY_WB, getFs, openRight, openTab, resetFsState, setDraft, setFsState, tabOf, useWb, type WB } from '../src/client/store.ts'
import { applied, bench, failure, file, makeDataTransfer, stubBox, stubDomGlobals, t } from './harness.client.ts'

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

const baseFiles = [
  file('src', { name: 'src', kind: 'folder' }),
  file('sub', { name: 'sub', kind: 'folder', parent: 'src' }),
  file('sub2', { name: 'sub2', kind: 'folder', parent: 'src' }),
  file('login', { name: 'login.ts', kind: 'text', parent: 'src' }),
  file('readme', { name: 'README.md', kind: 'md', parent: 'src' }),
  file('pic', { name: 'logo.png', kind: 'image' }),
  file('big', { name: 'big.txt', kind: 'text', size: 10_000_000 }),
]

describe('EditorGroup', () => {
  const makeBench = (wb = EMPTY_WB, overrides: Partial<Bench> = {}) => {
    const spies = {
      focus: vi.fn(),
      activate: vi.fn(),
      close: vi.fn(),
      commit: vi.fn(),
      pin: vi.fn(),
      openFile: vi.fn(),
      openDir: vi.fn(),
      replaceDir: vi.fn(),
      split: vi.fn(),
      previewSide: vi.fn(),
      reveal: vi.fn(),
      copyPath: vi.fn(),
      drop: vi.fn(),
      setCursor: vi.fn(),
      compare: vi.fn(),
      review: vi.fn(),
      upload: vi.fn(),
      stopAgent: vi.fn(),
      retry: vi.fn(),
    }
    const b: Bench = { wb, s: getFs(), phase: 'ok', leaving: new Set<string>(), ...spies, ...overrides }
    return { b, spies }
  }

  it('handles tabs, context menus, breadcrumbs, drag/drop and body states', () => {
    setup({ file: baseFiles })
    setDraft('readme', 'edited')
    const baseState = getFs()
    const loadedState = {
      ...baseState,
      fs: baseState.fs.map(({ body: _b, ...f }) => (f.id === 'big' ? f : { ...f, body: `body of ${f.id}` })),
      loaded: new Set(['login', 'readme', 'pic', 'big']),
      agent: { id: 'ag1', name: 'Scout', file: 'login' },
      disk: { readme: 'disk version' },
      diskBy: { readme: { id: 'ag2', name: 'Other' } },
      offline: true,
    }
    const wb = openTab(openTab(openTab(EMPTY_WB, { ...tabOf('file', 'readme'), tmp: true }), tabOf('file', 'login')), tabOf('dir', 'src'))
    const g = { ...wb.groups[0]!, active: 'f:readme' }
    const { b, spies } = makeBench({ ...wb, groups: [g] }, { s: loadedState, leaving: new Set(['g1:f:login']) })

    const { container, rerender } = render(
      <FilesProvider t={t}><EditorGroup g={g} b={b} focused isNew /></FilesProvider>,
    )

    // Tab strip interactions
    const tablist = screen.getByRole('tablist')
    fireEvent.wheel(tablist, { deltaY: 30, deltaX: 0 })
    fireEvent.wheel(tablist, { deltaY: 0, deltaX: 10 })
    const tabs = screen.getAllByRole('tab')
    fireEvent.click(tabs[0]!)
    fireEvent.doubleClick(tabs[0]!)
    fireEvent.mouseDown(tabs[0]!, { button: 0 })
    fireEvent.mouseDown(tabs[0]!, { button: 1 })
    fireEvent(tabs[0]!, new MouseEvent('auxclick', { bubbles: true, button: 0 }))
    fireEvent(tabs[0]!, new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    fireEvent.keyDown(tabs[0]!, { key: 'a' })
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowLeft' })
    fireEvent.keyDown(tabs[0]!, { key: 'Enter' })
    fireEvent.keyDown(tabs[0]!, { key: ' ' })
    fireEvent.keyDown(tabs[0]!, { key: 'ArrowRight' })
    fireEvent.keyDown(tabs[1]!, { key: 'ArrowLeft' })
    const loginTab = container.querySelector<HTMLElement>('[role=tab][data-key="f:login"]')!
    fireEvent(tabs[0]!, new Event('webkitAnimationEnd', { bubbles: true }))
    fireEvent(loginTab.firstElementChild!, new Event('webkitAnimationEnd', { bubbles: true }))
    fireEvent(loginTab, new Event('webkitAnimationEnd', { bubbles: true }))
    expect(spies.commit).toHaveBeenCalledWith('g1', 'f:login')

    // Trigger FLIP animate in TabStrip layout effect
    Element.prototype.animate = vi.fn()
    Object.defineProperty(loginTab, 'offsetLeft', { value: 120, configurable: true })
    rerender(<FilesProvider t={t}><EditorGroup g={{ ...g, tabs: [...g.tabs, tabOf('dir', '')] }} b={b} focused isNew={false} /></FilesProvider>)
    rerender(<FilesProvider t={t}><EditorGroup g={g} b={b} focused isNew={false} /></FilesProvider>)
    const tabDt = makeDataTransfer()
    fireEvent.dragStart(tabs[0]!, { dataTransfer: tabDt })
    expect(tabDt.getData('application/x-fl-tab')).toContain('f:readme')

    // Tab close button & strip action buttons
    fireEvent.click(screen.getByRole('button', { name: t('unsavedClose') + 'README.md' }))
    fireEvent.click(screen.getByRole('button', { name: t('openPreviewToTheSide') }))
    fireEvent.click(screen.getByRole('button', { name: t('splitRight') }))
    expect(spies.previewSide).toHaveBeenCalledWith('g1', 'readme')
    expect(spies.split).toHaveBeenCalledWith('g1', 'f:readme')

    // Context menu on tab and on empty strip
    fireEvent.contextMenu(tablist)
    fireEvent.contextMenu(tabs[0]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('closeOthers') }))
    fireEvent.contextMenu(tabs[0]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('closeToTheRight') }))
    fireEvent.contextMenu(tabs[0]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('closeSaved') }))
    fireEvent.contextMenu(tabs[0]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('pin') }))
    fireEvent.contextMenu(tabs[0]!)
    fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(t('splitRight')) }))
    fireEvent.contextMenu(tabs[0]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('revealInSidebar') }))
    fireEvent.contextMenu(tabs[0]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('copyPath') }))
    fireEvent.contextMenu(tabs[0]!)
    fireEvent.click(screen.getAllByRole('menuitem', { name: new RegExp(`^${t('close')}`) })[0]!)

    // Breadcrumb sibling picker
    const bcBtn = screen.getByRole('button', { name: 'README.md' })
    fireEvent.click(bcBtn)
    fireEvent.click(screen.getByRole('option', { name: 'sub' }))
    expect(spies.openDir).toHaveBeenCalledWith('sub', 'g1')
    fireEvent.click(bcBtn)
    fireEvent.click(screen.getByRole('option', { name: 'login.ts' }))
    expect(spies.openFile).toHaveBeenCalledWith('login', false, 'g1')

    // Notes in Body: disk conflict (with diskBy) + offline + CodeEditor change back to original body
    fireEvent.click(screen.getByRole('button', { name: t('compare2') }))
    fireEvent.click(screen.getByRole('button', { name: t('keepMine') }))
    fireEvent.click(screen.getByRole('button', { name: t('reload') }))
    const ta = screen.getByLabelText(t('edit') + 'README.md')
    fireEvent.change(ta, { target: { value: 'new text' } })
    fireEvent.change(ta, { target: { value: 'body of readme' } })

    // Drag & drop onto EditorGroup (here & split)
    const section = container.querySelector('section')!
    stubBox(section)
    const dispatchDrag = (type: 'dragOver' | 'drop', dt: unknown, clientX: number) => {
      const ev = createEvent[type](section)
      Object.defineProperty(ev, 'dataTransfer', { value: dt })
      Object.defineProperty(ev, 'clientX', { value: clientX })
      fireEvent(section, ev)
    }
    fireEvent.mouseDown(section)
    const dtFile = makeDataTransfer({ 'application/x-fl-file': 'login' })
    dispatchDrag('dragOver', dtFile, 20)
    dispatchDrag('dragOver', dtFile, 20)
    dispatchDrag('dragOver', dtFile, 90)
    dispatchDrag('drop', dtFile, 90)
    expect(spies.drop).toHaveBeenCalledWith('g1', 'split', { file: 'login' })
    const dtTab = makeDataTransfer({ 'application/x-fl-tab': JSON.stringify({ g: 'g2', key: 'f:login' }) })
    dispatchDrag('dragOver', dtTab, 10)
    fireEvent(section, new MouseEvent('dragleave', { bubbles: true, relatedTarget: section }))
    fireEvent(section, new MouseEvent('dragleave', { bubbles: true, relatedTarget: document.body }))
    dispatchDrag('drop', dtTab, 10)
    expect(spies.drop).toHaveBeenCalledWith('g1', 'here', { tab: { g: 'g2', key: 'f:login' } })
    dispatchDrag('dragOver', makeDataTransfer({}, [], ['text/plain']), 10)
    dispatchDrag('drop', makeDataTransfer({}, [], ['text/plain']), 10)

    // Agent note, AgentReviewBar, viewer note
    const gAgent = { ...g, active: 'f:login' }
    rerender(<FilesProvider t={t}><EditorGroup g={gAgent} b={{ ...b, s: { ...loadedState, role: 'viewer', review: { id: 'ag1', name: 'Scout', file: 'login', lines: 1 } } }} focused isNew={false} /></FilesProvider>)
    fireEvent.click(screen.getByRole('button', { name: t('review') }))
    expect(spies.review).toHaveBeenCalledWith('login')
    fireEvent.click(screen.getByRole('button', { name: t('stop') }))
    fireEvent.click(screen.getByRole('button', { name: t('copyPath') }))
    expect(spies.stopAgent).toHaveBeenCalledOnce()

    // Dir tab (root & nested) + breadcrumbs + FolderView callbacks
    const gDirRoot = { id: 'g1', tabs: [tabOf('dir', ''), tabOf('dir', 'sub')], active: 'd:root', w: 1 }
    rerender(<FilesProvider t={t}><EditorGroup g={gDirRoot} b={b} focused isNew={false} /></FilesProvider>)
    fireEvent.click(screen.getByRole('button', { name: t('upload2') }))
    const rootItems = screen.getAllByRole('listitem')
    fireEvent.doubleClick(rootItems[0]!)
    fireEvent.doubleClick(rootItems[1]!)
    expect(spies.replaceDir).toHaveBeenCalled()
    expect(spies.openFile).toHaveBeenCalled()
    rerender(<FilesProvider t={t}><EditorGroup g={{ ...gDirRoot, active: 'd:sub' }} b={b} focused isNew={false} /></FilesProvider>)
    fireEvent.click(screen.getByRole('button', { name: t('files') }))
    fireEvent.click(screen.getByRole('button', { name: 'src' }))

    // Preview tab (loading, ready, missing), error phase, image, tooLarge, missing file, null active
    const gPv = { id: 'g1', tabs: [tabOf('pv', 'readme'), tabOf('pv', 'gone'), tabOf('file', 'pic'), tabOf('file', 'big'), tabOf('file', 'gone')], active: 'p:readme', w: 1 }
    rerender(<FilesProvider t={t}><EditorGroup g={gPv} b={{ ...b, phase: 'loading' }} focused isNew={false} /></FilesProvider>)
    rerender(<FilesProvider t={t}><EditorGroup g={gPv} b={b} focused isNew={false} /></FilesProvider>)
    rerender(<FilesProvider t={t}><EditorGroup g={{ ...gPv, active: 'f:pic' }} b={{ ...b, phase: 'error' }} focused isNew={false} /></FilesProvider>)
    fireEvent.click(screen.getByRole('button', { name: t('retry') }))
    rerender(<FilesProvider t={t}><EditorGroup g={{ ...gPv, active: 'f:pic' }} b={b} focused isNew={false} /></FilesProvider>)
    rerender(<FilesProvider t={t}><EditorGroup g={{ ...gPv, active: 'f:big' }} b={b} focused isNew={false} /></FilesProvider>)
    rerender(<FilesProvider t={t}><EditorGroup g={{ ...gPv, active: 'f:gone' }} b={b} focused isNew={false} /></FilesProvider>)
    rerender(<FilesProvider t={t}><EditorGroup g={{ ...gPv, active: null }} b={b} focused isNew={false} /></FilesProvider>)
  })
})

describe('FilesExplorer and FilesDialogs', () => {
  it('supports keyboard navigation, context menus, drag-to-root and inline edits', async () => {
    const b = setup({ file: baseFiles })
    setDraft('pic', 'dirty')
    setWbState(openTab(EMPTY_WB, tabOf('file', 'login')))
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('no'))
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<FilesProvider t={t}><FilesExplorer /><FilesToasts /></FilesProvider>)
    await settle()

    // Tree keyboard navigation on folder & file
    const srcRow = screen.getByText('src').closest<HTMLElement>('[role=treeitem]')!
    fireEvent.keyDown(srcRow, { key: 'a' })
    fireEvent.keyDown(srcRow, { key: 'ArrowLeft' })
    fireEvent.keyDown(srcRow, { key: 'ArrowRight' })
    fireEvent.keyDown(srcRow, { key: 'ArrowDown' })
    fireEvent.keyDown(srcRow, { key: 'ArrowUp' })
    fireEvent.keyDown(srcRow, { key: 'ArrowLeft' })
    fireEvent.keyDown(srcRow, { key: 'Enter' })
    await settle()

    const loginRow = screen.getByText('login.ts').closest<HTMLElement>('[role=treeitem]')!
    fireEvent.click(loginRow)
    fireEvent.doubleClick(loginRow)
    fireEvent.keyDown(loginRow, { key: 'Enter' })
    fireEvent.keyDown(loginRow, { key: 'Backspace', metaKey: true })
    expect(getFs().dlg).toEqual({ kind: 'delete', id: 'login' })
    act(() => { setFsState({ dlg: null }) })

    // Chevron click + New file inside closed folder (expands folder) + double-fire guard on inline input + empty newRow
    const subRow = screen.getByText('sub').closest<HTMLElement>('[role=treeitem]')!
    fireEvent.contextMenu(subRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('newFile') }))
    const nfSub = screen.getByLabelText(t('name'))
    fireEvent.keyDown(nfSub, { key: 'a' })
    fireEvent.change(nfSub, { target: { value: '   ' } })
    fireEvent.keyDown(nfSub, { key: 'Enter' })
    fireEvent.contextMenu(subRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('newFile') }))
    const nfSub2 = screen.getByLabelText(t('name'))
    fireEvent.change(nfSub2, { target: { value: 'ok.md' } })
    act(() => {
      nfSub2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      nfSub2.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    await settle()
    fireEvent.click(srcRow.querySelector('span')!)
    fireEvent.click(srcRow.querySelector('span')!)

    // Context menu on empty tree -> New folder -> Escape, then Blur with invalid name
    const tree = screen.getByRole('tree', { name: t('files') })
    fireEvent.contextMenu(tree)
    fireEvent.click(screen.getByRole('menuitem', { name: t('newFolder') }))
    const nfInput = screen.getByLabelText(t('name'))
    fireEvent.keyDown(nfInput, { key: 'Escape' })
    fireEvent.contextMenu(tree)
    fireEvent.click(screen.getByRole('menuitem', { name: t('newFile') }))
    const badInput = screen.getByLabelText(t('name'))
    fireEvent.change(badInput, { target: { value: 'a/b' } })
    fireEvent.blur(badInput)

    // Context menu on folder & file (including Move to, Delete, refused Duplicate)
    fireEvent.contextMenu(srcRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('openFolderView') }))
    b.ws.act.mockResolvedValueOnce(failure('refused'))
    fireEvent.contextMenu(srcRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('duplicate') }))
    await settle()
    fireEvent.contextMenu(srcRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('duplicate') }))
    await settle()
    fireEvent.contextMenu(srcRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('moveTo') }))
    act(() => { setFsState({ dlg: null }) })
    fireEvent.contextMenu(srcRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('delete') }))
    act(() => { setFsState({ dlg: null }) })
    fireEvent.contextMenu(srcRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('copyPath') }))
    await settle()
    fireEvent.contextMenu(srcRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('copyPath') }))
    await settle()
    fireEvent.contextMenu(srcRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('revealInFinder') }))
    fireEvent.contextMenu(loginRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('open') }))
    fireEvent.contextMenu(loginRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('openWithSystemApp') }))
    fireEvent.contextMenu(loginRow)
    fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(t('rename')) }))
    const renInput = screen.getByLabelText(t('name'))
    fireEvent.click(renInput)
    fireEvent.change(renInput, { target: { value: 'a/b' } })
    fireEvent.keyDown(renInput, { key: 'Enter' })
    fireEvent.change(renInput, { target: { value: '   ' } })
    fireEvent.blur(renInput)
    await settle()

    // Drag & drop edge cases: dragOver on file (ignored), failed drop on folder, failed drop on root, child drop on root
    const dt = makeDataTransfer({ 'application/x-fl-file': 'login' })
    fireEvent.dragOver(loginRow, { dataTransfer: dt })
    fireEvent.drop(loginRow, { dataTransfer: dt })
    b.ws.act.mockResolvedValueOnce(failure('refused'))
    fireEvent.dragOver(srcRow, { dataTransfer: dt })
    fireEvent.drop(srcRow, { dataTransfer: dt })
    fireEvent.dragLeave(srcRow)
    await settle()
    b.ws.act.mockResolvedValueOnce(failure('refused'))
    fireEvent.dragOver(tree, { dataTransfer: dt })
    fireEvent.drop(tree, { dataTransfer: dt })
    await settle()
    fireEvent.drop(tree, { dataTransfer: makeDataTransfer({}, [], ['application/x-fl-file']) })
    fireEvent.drop(tree, { dataTransfer: dt })
    await settle()
    expect(b.calls.some(c => c.name === 'moveFile' && c.input['parent'] === null)).toBe(true)
  })

  it('handles delete confirmation (in-use, many, dirty, agent) and move clash (replace & keepBoth)', async () => {
    const manyFiles = [
      file('bigdir', { name: 'bigdir', kind: 'folder' }),
      file('dst', { name: 'dst', kind: 'folder' }),
      file('a1', { name: 'dup.md', parent: null }),
      file('a2', { name: 'dup.md', parent: 'dst' }),
      file('m1', { name: 'Makefile', parent: null }),
      file('m2', { name: 'Makefile', parent: 'dst' }),
      ...Array.from({ length: 51 }, (_, i) => file(`c${i}`, { name: `c${i}.md`, parent: 'bigdir' })),
    ]
    const b = setup({ file: manyFiles })
    setDraft('c0', 'dirty')
    setFsState({ agent: { id: 'ag1', name: 'Scout', file: 'c1' }, dlg: { kind: 'delete', id: 'bigdir' } })
    render(<FilesProvider t={t}><FilesDialogs /><FilesToasts /></FilesProvider>)

    // First delete returns in-use with tab + ref bindings (with and without label)
    b.ws.act.mockResolvedValueOnce(failure('in-use', {
      bindings: [
        { id: 't1', why: 'tab' },
        { id: 'p1', why: 'page' },
      ],
    }))
    fireEvent.click(screen.getByRole('button', { name: t('moveToTrash') }))
    await settle()
    expect(screen.getByRole('button', { name: t('stopAndDelete') })).toBeTruthy()
    // Cancel resets held and closes
    fireEvent.click(screen.getByRole('button', { name: t('cancel') }))
    act(() => { setFsState({ dlg: { kind: 'delete', id: 'bigdir' } }) })
    const undoFn = vi.fn(() => Promise.resolve(null))
    b.ws.act.mockResolvedValueOnce(applied(null, undoFn))
    fireEvent.click(screen.getByRole('button', { name: t('moveToTrash') }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: t('undo') }))
    expect(undoFn).toHaveBeenCalledOnce()

    // Delete refused (non in-use) closes dialog
    act(() => { setFsState({ dlg: { kind: 'delete', id: 'a1' } }) })
    b.ws.act.mockResolvedValueOnce(failure('refused'))
    fireEvent.click(screen.getByRole('button', { name: t('moveToTrash') }))
    await settle()

    // Move without clash (to folder, to root ok + undo, and failed move)
    act(() => { setFsState({ dlg: { kind: 'move', id: 'c0' } }) })
    fireEvent.click(screen.getByRole('option', { name: 'dst' }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: t('undo') }))
    await settle()
    act(() => { setFsState({ dlg: { kind: 'move', id: 'c0' } }) })
    fireEvent.click(screen.getByRole('option', { name: t('filesRoot') }))
    await settle()
    act(() => { setFsState({ dlg: { kind: 'move', id: 'c0' } }) })
    b.ws.act.mockResolvedValueOnce(failure('refused'))
    fireEvent.click(screen.getByRole('option', { name: t('filesRoot') }))
    await settle()

    // Move with clash -> Cancel clash, then Keep both on root clash with no-dot name (and refused rename) and dot name
    act(() => { setFsState({ dlg: { kind: 'move', id: 'm2' } }) })
    fireEvent.click(screen.getByRole('option', { name: t('filesRoot') }))
    fireEvent.click(screen.getByRole('button', { name: t('cancel') }))
    fireEvent.click(screen.getByRole('option', { name: t('filesRoot') }))
    b.ws.act.mockResolvedValueOnce(failure('refused'))
    fireEvent.click(screen.getByRole('button', { name: t('keepBoth') }))
    await settle()
    cleanup()
    render(<FilesProvider t={t}><FilesDialogs /><FilesToasts /></FilesProvider>)
    act(() => { setFsState({ dlg: { kind: 'move', id: 'm2' } }) })
    fireEvent.click(screen.getByRole('option', { name: t('filesRoot') }))
    fireEvent.click(screen.getByRole('button', { name: t('keepBoth') }))
    await settle()
    cleanup()
    render(<FilesProvider t={t}><FilesDialogs /><FilesToasts /></FilesProvider>)
    act(() => { setFsState({ dlg: { kind: 'move', id: 'a1' } }) })
    fireEvent.click(screen.getByRole('option', { name: 'dst' }))
    fireEvent.click(screen.getByRole('button', { name: t('keepBoth') }))
    await settle()

    // Move with clash -> Replace at root (with dup gone and refused move)
    cleanup()
    render(<FilesProvider t={t}><FilesDialogs /><FilesToasts /></FilesProvider>)
    act(() => { setFsState({ dlg: { kind: 'move', id: 'a2' } }) })
    fireEvent.click(screen.getByRole('option', { name: t('filesRoot') }))
    b.ws.act.mockResolvedValueOnce(applied(null)).mockResolvedValueOnce(failure('refused'))
    fireEvent.click(screen.getByRole('button', { name: t('replace') }))
    await settle()
    cleanup()
    render(<FilesProvider t={t}><FilesDialogs /><FilesToasts /></FilesProvider>)
    act(() => { setFsState({ dlg: { kind: 'move', id: 'a1' } }) })
    fireEvent.click(screen.getByRole('option', { name: 'dst' }))
    act(() => { b.set('file', manyFiles.filter(f => f.id !== 'a2')) })
    fireEvent.click(screen.getByRole('button', { name: t('replace') }))
    await settle()

    // Trash dialog via FilesDialogs
    act(() => { setFsState({ dlg: { kind: 'trash', id: '' } }) })
    expect(screen.getByRole('dialog', { name: t('recentlyDeleted') })).toBeTruthy()
  })
})

describe('Files workbench', () => {
  it('handles watermark, quick open, shortcuts, sashes, narrow merge, dirty close and compare dialog', async () => {
    const b = setup({ file: baseFiles })
    setWbState({ ...EMPTY_WB, recent: ['readme'] })
    setFsState({ role: 'viewer' })
    render(<FilesProvider t={t}><Files /><FilesToasts /></FilesProvider>)
    await settle()

    // Viewer bar
    fireEvent.click(screen.getByRole('button', { name: t('requestEditAccess') }))
    act(() => { setFsState({ role: 'owner' }) })

    // Watermark actions + drag & drop
    fireEvent.click(screen.getByRole('button', { name: /New file/i }))
    fireEvent.click(screen.getByRole('button', { name: /Recently deleted/i }))
    fireEvent.click(screen.getByRole('button', { name: /Search in files/i }))
    fireEvent.keyDown(screen.getByRole('dialog', { name: t('searchInFiles') }), { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: /Open file/i }))

    // QuickOpen: ArrowDown, ArrowUp, filter, no match, pick
    const qoInput = screen.getByLabelText(t('openAFileByName2'))
    const qoDlg = screen.getByRole('dialog', { name: t('quickOpen') })
    fireEvent.keyDown(qoDlg, { key: 'ArrowDown' })
    fireEvent.keyDown(qoDlg, { key: 'ArrowUp' })
    fireEvent.mouseMove(screen.getAllByRole('option')[0]!)
    fireEvent.change(qoInput, { target: { value: 'zzzzz' } })
    expect(screen.getByText(t('noFileMatches', { q: 'zzzzz' }))).toBeTruthy()
    fireEvent.change(qoInput, { target: { value: 'read' } })
    fireEvent.keyDown(qoDlg, { key: 'Enter' })
    await settle()

    // Keyboard shortcuts: Cmd+Alt+\ (split), Cmd+Alt+P (preview), Shift+Cmd+F (search), Cmd+P (quick)
    fireEvent.keyDown(window, { code: 'Backslash', metaKey: true, altKey: true })
    await settle()
    const sash = screen.getByRole('separator', { name: t('resizeEditorGroups') })
    fireEvent.keyDown(sash, { key: 'ArrowLeft' })
    fireEvent.keyDown(sash, { key: 'ArrowRight', shiftKey: true })
    fireEvent.doubleClick(sash)
    fireEvent.pointerDown(sash, { clientX: 500 })
    fireEvent.pointerMove(window, { clientX: 520 })
    fireEvent.pointerUp(window)

    fireEvent.keyDown(window, { code: 'KeyP', metaKey: true, altKey: true })
    fireEvent.keyDown(window, { key: 'f', metaKey: true, shiftKey: true })
    fireEvent.keyDown(screen.getByRole('dialog', { name: t('searchInFiles') }), { key: 'Escape' })
    fireEvent.keyDown(window, { key: 'p', metaKey: true })
    fireEvent.keyDown(screen.getByRole('dialog', { name: t('quickOpen') }), { key: 'Escape' })

    // Dirty save (Cmd+S) and disk conflict warning
    act(() => { setDraft('readme', 'unsaved') })
    fireEvent.keyDown(window, { key: 's', metaKey: true })
    await settle()

    // Disk conflict -> open Compare dialog -> Keep mine
    act(() => { setDraft('readme', 'mine') })
    b.bodies.set('readme', 'theirs')
    act(() => { b.set('file', baseFiles.map(f => (f.id === 'readme' ? { ...f, rev: 2 } : f))) })
    await settle()
    fireEvent.keyDown(window, { key: 's', metaKey: true })
    fireEvent.click(screen.getAllByRole('button', { name: t('compare2') })[0]!)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: t('keepMine') }))

    // Narrow viewport merges groups
    Object.defineProperty(window, 'innerWidth', { value: 800, configurable: true })
    act(() => { window.dispatchEvent(new Event('resize')) })
    await settle()
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true })
    act(() => { window.dispatchEvent(new Event('resize')) })

    // Close dirty tab -> Don't save
    fireEvent.click(document.querySelector('[role=tab][data-key="f:readme"]')!)
    fireEvent.keyDown(window, { key: 'w', metaKey: true })
    fireEvent.click(screen.getByRole('button', { name: t('donTSave') }))
    await settle()
  })

  it('handles watermark folder view, drop, multi-file dirty close save, and leaving timeout', async () => {
    setup({ file: baseFiles })
    setWbState(openRight(openTab(EMPTY_WB, tabOf('file', 'readme')), 'g1', tabOf('file', 'login')))
    render(<FilesProvider t={t}><Files /><FilesToasts /></FilesProvider>)
    await settle()
    act(() => { setDraft('readme', 'd1'); setDraft('login', 'd2') })

    // Close clean via timer fallback after saving
    fireEvent.keyDown(window, { key: 'w', metaKey: true })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${t('save')}`) }))
    await settle()
  })
})
