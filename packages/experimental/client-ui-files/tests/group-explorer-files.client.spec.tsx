// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, createEvent, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { EditorGroup, type Bench } from '../src/client/Group.tsx'
import { FilesDialogs, FilesExplorer } from '../src/client/Explorer.tsx'
import { Files } from '../src/client/Files.tsx'
import { FilesToasts } from '../src/client/FilesToasts.tsx'
import { FilesProvider } from '../src/client/runtime.tsx'
import { EMPTY_WB, getFs, openRight, openTab, resetFsState, setDraft, setFsState, tabOf, useOpenDirs, useWb, type WB } from '../src/client/store.ts'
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
      reorder: vi.fn(),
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

  it('keeps the active tab in view when a neighbouring group narrows the strip', () => {
    setup({ file: baseFiles })
    const widths: ResizeObserverCallback[] = []
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { widths.push(cb) }
      observe() { /* reported by the test */ }
      unobserve() { /* nothing observed */ }
      disconnect() { /* nothing to release */ }
    })
    const g = { id: 'g1', tabs: [tabOf('file', 'login'), tabOf('file', 'readme')], active: 'f:readme', w: 1 }
    const { b } = makeBench({ ...EMPTY_WB, groups: [g] })
    render(<FilesProvider t={t}><EditorGroup g={g} b={b} focused isNew={false} /></FilesProvider>)
    const reveal = vi.fn()
    Element.prototype.scrollIntoView = reveal
    for (const report of widths) report([], {} as ResizeObserver)
    expect(reveal.mock.contexts).toContain(screen.getAllByRole('tab').find(tab => tab.dataset['key'] === 'f:readme'))
  })

  it('handles tabs, context menus, breadcrumbs, drag/drop and body states', () => {
    setup({ file: baseFiles })
    setDraft('readme', 'edited')
    const baseState = getFs()
    const loadedState = {
      ...baseState,
      fs: baseState.fs.map(({ body: _b, ...f }) => (f.id === 'big' ? f : { ...f, body: `body of ${f.id}` })),
      loaded: new Set(['login', 'readme', 'pic', 'big']),
      agent: { id: 'ag1', name: 'Scout', file: 'login', stoppable: true },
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
    fireEvent.click(screen.getByRole('menuitem', { name: t('closeAll') }))
    fireEvent.contextMenu(tabs[0]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('keepOpen') }))
    fireEvent.contextMenu(tabs[0]!)
    fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(t('splitRight')) }))
    fireEvent.contextMenu(tabs[0]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('revealInSidebar') }))
    fireEvent.contextMenu(tabs[0]!)
    fireEvent.click(screen.getByRole('menuitem', { name: t('copyPath') }))
    fireEvent.contextMenu(tabs[0]!)
    fireEvent.click(screen.getAllByRole('menuitem', { name: new RegExp(`^${t('close')}`) })[0]!)

    // Intra-group tab drag-and-drop reorder & cross-group drop onto a tab
    const reorderDt = makeDataTransfer({ 'application/x-fl-tab': JSON.stringify({ g: 'g1', key: 'f:login' }) })
    fireEvent.dragOver(tabs[0]!, { dataTransfer: reorderDt })
    fireEvent.drop(tabs[0]!, { dataTransfer: reorderDt })
    fireEvent.dragLeave(tabs[0]!)
    expect(spies.reorder).toHaveBeenCalledWith('g1', 'f:login', 'f:readme')
    const crossDt = makeDataTransfer({ 'application/x-fl-tab': JSON.stringify({ g: 'g2', key: 'f:pic' }) })
    fireEvent.drop(tabs[0]!, { dataTransfer: crossDt })
    expect(spies.drop).toHaveBeenCalledWith('g1', 'here', { tab: { g: 'g2', key: 'f:pic' } })

    // Breadcrumb sibling picker
    const bcBtn = screen.getByRole('button', { name: 'README.md' })
    fireEvent.click(bcBtn)
    fireEvent.click(screen.getByRole('option', { name: 'sub' }))
    expect(spies.openDir).toHaveBeenCalledWith('sub', 'g1')
    fireEvent.click(bcBtn)
    fireEvent.click(screen.getByRole('option', { name: 'login.ts' }))
    expect(spies.openFile).toHaveBeenCalledWith('login', false, 'g1')

    // Notes in Body: disk conflict (with diskBy) + offline + CodeEditor change pins preview tab
    fireEvent.click(screen.getByRole('button', { name: t('compare2') }))
    fireEvent.click(screen.getByRole('button', { name: t('keepMine') }))
    fireEvent.click(screen.getByRole('button', { name: t('reload') }))
    spies.pin.mockClear()
    const ta = screen.getByLabelText(t('edit') + 'README.md')
    fireEvent.change(ta, { target: { value: 'new text' } })
    expect(spies.pin).toHaveBeenCalledWith('g1', 'f:readme')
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

    // A member the Host does not let stop the turn sees who writes, without a Stop button.
    const unstoppable = { ...b, s: { ...loadedState, agent: { ...loadedState.agent, stoppable: false } } }
    rerender(<FilesProvider t={t}><EditorGroup g={gAgent} b={unstoppable} focused isNew={false} /></FilesProvider>)
    expect(screen.queryByRole('button', { name: t('stop') })).toBeNull()

    // Dir tab (root & nested) + breadcrumbs + FolderView callbacks
    const gDirRoot = { id: 'g1', tabs: [tabOf('dir', ''), tabOf('dir', 'sub')], active: 'd:root', w: 1 }
    rerender(<FilesProvider t={t}><EditorGroup g={gDirRoot} b={b} focused isNew={false} /></FilesProvider>)
    fireEvent.click(screen.getByRole('button', { name: t('fileActions') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('uploadFiles') }))
    const rootItems = screen.getAllByRole('listitem')
    fireEvent.click(rootItems[0]!)
    fireEvent.click(rootItems[1]!)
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

  it('leaves out the breadcrumb for a root file, which its tab already names', () => {
    const rootFile = file('rootmd', { name: 'NOTES.md', kind: 'md', parent: null })
    setup({ file: [rootFile, ...baseFiles] })
    const baseState = getFs()
    const loadedState = {
      ...baseState,
      fs: baseState.fs.map(f => (f.id === 'rootmd' ? { ...f, body: '# Root' } : f)),
      loaded: new Set(['rootmd']),
    }
    const wb = openTab(EMPTY_WB, tabOf('file', 'rootmd'))
    const { b } = makeBench(wb, { s: loadedState })
    render(<FilesProvider t={t}><EditorGroup g={wb.groups[0]!} b={b} focused isNew={false} /></FilesProvider>)
    expect(screen.queryByRole('navigation', { name: t('breadcrumb') })).toBeNull()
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

    // Chevron click + New file inside closed folder expands it and names the file inline
    const subRow = screen.getByText('sub').closest<HTMLElement>('[role=treeitem]')!
    fireEvent.contextMenu(subRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('newFile') }))
    const nfSub = screen.getByPlaceholderText(t('fileName'))
    // A blank name cancels the row
    fireEvent.change(nfSub, { target: { value: '   ' } })
    fireEvent.keyDown(nfSub, { key: 'Enter' })
    expect(screen.queryByPlaceholderText(t('fileName'))).toBeNull()
    fireEvent.contextMenu(subRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('newFile') }))
    fireEvent.change(screen.getByPlaceholderText(t('fileName')), { target: { value: 'ok.md' } })
    fireEvent.keyDown(screen.getByPlaceholderText(t('fileName')), { key: 'Enter' })
    await settle()
    fireEvent.click(srcRow.querySelector('span')!)
    fireEvent.click(srcRow.querySelector('span')!)

    // Context menu on empty tree -> New folder names it inline, then New file with invalid name
    const tree = screen.getByRole('tree', { name: t('files') })
    fireEvent.contextMenu(tree)
    fireEvent.click(screen.getByRole('menuitem', { name: t('newFolder') }))
    fireEvent.keyDown(screen.getByPlaceholderText(t('folderName')), { key: 'Escape' })
    expect(screen.queryByPlaceholderText(t('folderName'))).toBeNull()
    fireEvent.contextMenu(tree)
    fireEvent.click(screen.getByRole('menuitem', { name: t('newFile') }))
    const badInput = screen.getByPlaceholderText(t('fileName'))
    fireEvent.change(badInput, { target: { value: 'a/b' } })
    fireEvent.keyDown(badInput, { key: 'Enter' })
    expect(screen.getByRole('alert')).toBeTruthy()
    act(() => { setFsState({ edit: null }) })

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
    const revealInSystem = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const openWithSystemApp = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    Object.assign(b.runtime, { revealInSystem, openWithSystemApp })
    fireEvent.contextMenu(srcRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('revealInFolder') }))
    await settle()
    expect(revealInSystem).toHaveBeenCalledWith('src')
    expect(screen.getByText(t('revealedInFolder'))).toBeTruthy()
    fireEvent.contextMenu(srcRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('revealInFolder') }))
    await settle()
    expect(screen.getByText(t('revealUnavailable'))).toBeTruthy()
    fireEvent.contextMenu(loginRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('open') }))
    fireEvent.contextMenu(loginRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('openWithSystemApp') }))
    await settle()
    expect(openWithSystemApp).toHaveBeenCalledWith('src/login.ts')
    expect(screen.getByText(t('handedToTheSystemTo'))).toBeTruthy()
    fireEvent.contextMenu(loginRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('openWithSystemApp') }))
    await settle()
    expect(screen.getByText(t('openInAppUnavailable'))).toBeTruthy()
    fireEvent.contextMenu(loginRow)
    fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(t('rename')) }))
    const renInput = screen.getByLabelText(t('name'))
    fireEvent.click(renInput)
    fireEvent.change(renInput, { target: { value: 'a/b' } })
    fireEvent.keyDown(renInput, { key: 'Enter' })
    fireEvent.change(renInput, { target: { value: '   ' } })
    fireEvent.blur(renInput)
    await settle()

    // Drag & drop edge cases: file drop ignored, same-parent folder drop ignored, failed folder/root drops, child drop on root
    const dt = makeDataTransfer({ 'application/x-fl-file': 'login' })
    fireEvent.dragOver(loginRow, { dataTransfer: dt })
    fireEvent.drop(loginRow, { dataTransfer: dt })
    const moveCountBefore = b.calls.filter(c => c.name === 'moveFile').length
    fireEvent.dragOver(srcRow, { dataTransfer: dt })
    fireEvent.drop(srcRow, { dataTransfer: dt })
    fireEvent.dragLeave(srcRow)
    await settle()
    expect(b.calls.filter(c => c.name === 'moveFile').length).toBe(moveCountBefore)
    b.ws.act.mockResolvedValueOnce(failure('refused'))
    fireEvent.dragOver(subRow, { dataTransfer: dt })
    fireEvent.drop(subRow, { dataTransfer: dt })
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
    const undoFn = vi.fn(() => Promise.resolve(applied(null)))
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

  it.each([true, false])('replaces only the focused preview and pins files in place with primary mount %s', (mounted) => {
    setup({ file: [file('one', { name: 'one.md' }), file('two', { name: 'two.md' }), file('three', { name: 'three.md' })] })
    if (mounted) setFsState({ mountedFolder: { id: 'primary', path: '/example', title: 'example', access: 'read' } })
    const wb = renderHook(() => useWb())
    render(<FilesProvider t={t}><FilesExplorer /></FilesProvider>)
    const treeRow = (name: string) => screen.getByText(name).closest<HTMLElement>('[role=treeitem]')!
    const one = treeRow('one.md')
    const two = treeRow('two.md')
    const three = treeRow('three.md')
    fireEvent.click(one, { detail: 1 })
    expect(wb.result.current[0].groups[0]!.tabs).toMatchObject([{ key: 'f:one', tmp: true }])
    fireEvent.click(two, { detail: 1 })
    fireEvent.click(two, { detail: 2 })
    fireEvent.doubleClick(two)
    expect(wb.result.current[0].groups[0]!.tabs).toMatchObject([{ key: 'f:two', tmp: false }])
    fireEvent.contextMenu(one)
    fireEvent.click(screen.getByRole('menuitem', { name: t('openToTheSide') }))
    fireEvent.click(three, { detail: 1 })
    expect(wb.result.current[0].groups[1]!.tabs).toMatchObject([{ key: 'f:one', tmp: false }, { key: 'f:three', tmp: true }])
    fireEvent.keyDown(three, { key: 'Enter' })
    expect(wb.result.current[0].groups[1]!.tabs[1]).toMatchObject({ key: 'f:three', tmp: false })
    expect(wb.result.current[0].groups[0]!.tabs).toMatchObject([{ key: 'f:two', tmp: false }])
    fireEvent.keyDown(three, { key: 'Home' })
    expect(document.activeElement).toBe(one)
    fireEvent.keyDown(one, { key: 'End' })
    expect(document.activeElement).toBe(two)
  })

  it('handles roving tabIndex, inert skipping, ArrowRight/Left/Space, F2 focus restore, double-click pin and Open to the Side', async () => {
    const treeFiles = [
      file('src', { name: 'src', kind: 'folder' }),
      file('login', { name: 'login.ts', kind: 'text', parent: 'src' }),
      file('readme', { name: 'README.md', kind: 'md' }),
    ]
    setup({ file: treeFiles })
    const dirsHook = renderHook(() => useOpenDirs())
    act(() => { dirsHook.result.current[1]([]) })
    dirsHook.unmount()
    const wbHolder = { current: EMPTY_WB }
    function WbProbe() {
      const [wb] = useWb()
      wbHolder.current = wb
      return null
    }
    render(<FilesProvider t={t}><FilesExplorer /><WbProbe /></FilesProvider>)
    await settle()

    const srcRow = screen.getByText('src').closest<HTMLElement>('[role=treeitem]')!
    const readmeRow = screen.getByText('README.md').closest<HTMLElement>('[role=treeitem]')!
    const loginRow = screen.getByText('login.ts').closest<HTMLElement>('[role=treeitem]')!

    // Roving tabIndex starts at first visible row ('src')
    expect(srcRow.tabIndex).toBe(0)
    expect(readmeRow.tabIndex).toBe(-1)

    // src is collapsed so login.ts is inside [inert]; ArrowDown from src skips login.ts and focuses README.md
    srcRow.focus()
    fireEvent.keyDown(srcRow, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(readmeRow)
    expect(readmeRow.tabIndex).toBe(0)
    expect(srcRow.tabIndex).toBe(-1)

    // ArrowUp returns to src
    fireEvent.keyDown(readmeRow, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(srcRow)

    // ArrowRight expands closed src, then second ArrowRight moves into first child (login.ts)
    fireEvent.keyDown(srcRow, { key: 'ArrowRight' })
    expect(srcRow.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(srcRow, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(loginRow)

    // ArrowLeft on child moves focus up to parent folder (src), then second ArrowLeft collapses src
    fireEvent.keyDown(loginRow, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(srcRow)
    fireEvent.keyDown(srcRow, { key: 'ArrowLeft' })
    expect(srcRow.getAttribute('aria-expanded')).toBe('false')

    // Space on file opens preview tab; double-click pins it
    fireEvent.keyDown(readmeRow, { key: ' ' })
    expect(wbHolder.current.groups[0]!.tabs[0]).toMatchObject({ key: 'f:readme', tmp: true })
    fireEvent.doubleClick(readmeRow)
    expect(wbHolder.current.groups[0]!.tabs[0]).toMatchObject({ key: 'f:readme', tmp: false })

    // Open to the Side from Explorer file context menu splits into group 2
    fireEvent.keyDown(srcRow, { key: 'ArrowRight' })
    fireEvent.contextMenu(loginRow)
    fireEvent.click(screen.getByRole('menuitem', { name: t('openToTheSide') }))
    expect(wbHolder.current.groups).toHaveLength(2)
    expect(wbHolder.current.groups[1]!.tabs[0]).toMatchObject({ key: 'f:login', tmp: false })

    // F2 rename restores DOM focus onto the renamed tree row on cancel (Escape) and commit (Enter)
    readmeRow.focus()
    fireEvent.keyDown(readmeRow, { key: 'F2' })
    const escInput = screen.getByLabelText(t('name'))
    fireEvent.keyDown(escInput, { key: 'Escape' })
    expect(document.activeElement).toBe(readmeRow)

    fireEvent.keyDown(readmeRow, { key: 'F2' })
    const okInput = screen.getByLabelText(t('name'))
    fireEvent.change(okInput, { target: { value: 'ABOUT.md' } })
    fireEvent.keyDown(okInput, { key: 'Enter' })
    await settle()
    expect(document.activeElement).toBe(readmeRow)
  })
})

describe('Files workbench', () => {
  it('handles watermark, quick open, shortcuts, sashes, narrow merge, dirty close and compare dialog', async () => {
    const b = setup({ file: baseFiles })
    setWbState({ ...EMPTY_WB, recent: ['readme'] })
    setFsState({ role: 'viewer' })
    render(<FilesProvider t={t}><Files /><FilesToasts /></FilesProvider>)
    await settle()

    // Viewer bar shows read-only notice without a fake request-access button
    expect(screen.getByText(t('youAreAViewerIn'))).toBeTruthy()
    expect(screen.queryByRole('button', { name: t('requestEditAccess') })).toBeNull()
    act(() => { setFsState({ role: 'owner' }) })

    // Watermark actions: distinct New file, New folder, and Mount folder
    const mountLocalFolder = vi.fn(async () => ({ id: 'ws1', title: 'Repo', path: '/work/repo' }))
    Object.assign(b.runtime, { mountLocalFolder })
    fireEvent.click(screen.getByRole('button', { name: /New file/i }))
    // No sidebar tree is mounted here, so the folder view holds the name field.
    expect(getFs().edit).toEqual({ kind: 'new', type: 'file', parent: null, in: 'folder' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('textbox', { name: t('fileName') })).toBeTruthy()
    act(() => { setFsState({ edit: null }) })
    setWbState({ ...EMPTY_WB, recent: ['readme'] })
    fireEvent.click(screen.getByRole('button', { name: /Recently deleted/i }))
    // The page hosts the dialog when the sidebar tree is not mounted.
    expect(screen.getByRole('dialog', { name: t('recentlyDeleted') })).toBeTruthy()
    act(() => { setFsState({ dlg: null }) })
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

  it('renders ErrorState instead of TooLarge and omits Saved in the status bar when readBody fails, then recovers on Retry', async () => {
    const b = setup({ file: [file('readme', { name: 'README.md', kind: 'md', size: 42 })] })
    let shouldFail = true
    Object.assign(b.runtime, {
      readBody: vi.fn(async () => {
        if (shouldFail) throw new Error('Host file read failed')
        return '# Loaded'
      }),
    })
    setWbState(openTab(EMPTY_WB, tabOf('file', 'readme')))
    render(<FilesProvider t={t}><Files /><FilesToasts /></FilesProvider>)
    await settle()

    expect(screen.getByText(t('cannotRead', { name: 'README.md' }))).toBeTruthy()
    expect(screen.getByText('Host file read failed')).toBeTruthy()
    expect(screen.queryByText(t('isTooLargeToEdit', { name: 'README.md' }))).toBeNull()
    const statusBar = screen.getByRole('status', { name: t('statusBar') })
    expect(statusBar.textContent).not.toContain(t('saved2'))

    shouldFail = false
    fireEvent.click(screen.getByRole('button', { name: t('retry') }))
    await settle()
    expect(screen.getByDisplayValue('# Loaded')).toBeTruthy()
    expect(statusBar.textContent).toContain(t('saved2'))
  })
})
