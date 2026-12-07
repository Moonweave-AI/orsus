// @vitest-environment jsdom
import { useContext } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { lab } from '@moonweaveai/cantilune-client-ui-primitives'
import {
  activate, closeTabs, closeStoreTab, createNode, deleteNode, discardDraft, dismissNotice, duplicateNode, EMPTY_WB, focusGroup,
  freeCopyName, getFs, isDirty, keepMine, moveNode, moveTab, nameProblem, openFileOp, openRight, openStoreTab, openTab, pinTab, previewSide,
  prune, purgeNode, reloadFromDisk, renameNode, reorderTab, resizeGroups, restoreNode, saveFile, setDraft, setFsState, splitRight, tabOf,
  textOf, undoDelete, useFs, useSidebarOpen, useTrash, writeNode, type WB,
} from '../src/client/store.ts'
import { resetFsState } from '../src/client/store.ts'
import type { FNode } from '../src/client/data.ts'
import { applied, bench, failure, file, t } from './harness.client.ts'
import { FilesProvider, pushToast, runtime, useT, useToastStack } from '../src/client/runtime.tsx'

let unbind: (() => void) | undefined
afterEach(() => { cleanup(); unbind?.(); resetFsState(); vi.restoreAllMocks() })
const setup = (...args: Parameters<typeof bench>) => { const b = bench(...args); unbind = b.unbind; return b }
const toasts = () => renderHook(() => useToastStack()).result.current.map(x => x.title)

describe('file actions', () => {
  it('maps each action to its workspace action with the Host names', async () => {
    const b = setup({}, { createFile: () => applied({ id: 'n1' }) })
    expect(await createNode('folder', 'docs', null)).toBe('n1')
    await createNode('file', 'a.md', 'docs', 'hello')
    await renameNode('f', 'g'); await moveNode('f', null); await restoreNode('f'); await purgeNode('f'); await writeNode('f', 'x')
    await openStoreTab('f'); await closeStoreTab('f'); await dismissNotice('n')
    expect(b.calls.map(c => c.name)).toEqual(['createFile', 'createFile', 'renameFile', 'moveFile', 'restoreFile', 'purgeFile', 'writeFile', 'openTab', 'closeTab', 'dismissNotice'])
    expect(b.calls[0]!.input).toEqual({ name: 'docs', parent: null, folder: true })
    expect(b.calls[1]!.input).toEqual({ name: 'a.md', parent: 'docs', folder: false, body: 'hello' })
  })

  it('reports a refusal, an Inbox hand-off and an unavailable Host as toasts, but not an in-use delete', async () => {
    const b = setup({}, {})
    b.ws.act.mockResolvedValueOnce(failure('pending')).mockResolvedValueOnce(failure('unavailable')).mockResolvedValueOnce(failure('refused')).mockResolvedValueOnce(failure('in-use', { bindings: [] }))
    expect(await createNode('file', 'a', null)).toBeNull()
    await renameNode('a', 'b'); await moveNode('a', null)
    const before = toasts().length
    await deleteNode('a')
    expect(toasts()).toHaveLength(before)
    expect(toasts().length).toBeGreaterThanOrEqual(3)
  })

  it('forces a delete on request and undoes the latest delete once', async () => {
    const undo = vi.fn(() => Promise.resolve(null))
    const b = setup({}, { deleteFile: () => applied(null, undo) })
    await deleteNode('a', true)
    expect(b.calls[0]!.options).toEqual({ force: true })
    undoDelete(); undoDelete()
    expect(undo).toHaveBeenCalledOnce()
  })

  it('validates names against siblings', () => {
    const fs = [file('a', { name: 'A.md' }), file('b', { name: 'b.md', parent: 'a' })] as never as FNode[]
    expect(nameProblem(fs, null, ' ')).toBe('empty')
    expect(nameProblem(fs, null, 'a/b')).toBe('invalid')
    expect(nameProblem(fs, null, '..')).toBe('invalid')
    expect(nameProblem(fs, null, 'x'.repeat(121))).toBe('long')
    expect(nameProblem(fs, null, 'a.MD')).toBe('dup')
    expect(nameProblem(fs, null, 'a.md', 'a')).toBeNull()
    expect(freeCopyName(fs, null, 'A.md')).toBe('A copy.md')
  })
})

describe('duplicating', () => {
  it('copies a folder with its children and reads bodies from the Host', async () => {
    const b = setup({ file: [file('d', { kind: 'folder' }), file('x', { parent: 'd', name: 'x.md', kind: 'md' }), file('img', { parent: 'd', kind: 'image', name: 'i.png' })] })
    let n = 0
    b.ws.act.mockImplementation((name: string, input: Record<string, unknown>) => { b.calls.push({ name, input }); return Promise.resolve(applied({ id: `c${++n}` })) })
    expect(await duplicateNode('d')).toBe('c1')
    expect(b.calls.map(c => c.input['name'])).toEqual(['d copy', 'x.md', 'i.png'])
    expect(b.calls[1]!.input['body']).toBe('text of x')
    expect(b.calls[2]!.input['body']).toBeUndefined()
    expect(await duplicateNode('missing')).toBeNull()
  })

  it('stops when a copy is refused', async () => {
    const b = setup({ file: [file('a', { name: 'a.md' })] })
    b.ws.act.mockResolvedValue(failure('refused'))
    expect(await duplicateNode('a')).toBeNull()
  })
})

describe('drafts', () => {
  it('tracks dirty drafts, saves them and keeps a refused draft', async () => {
    const b = setup({ file: [file('a', { name: 'a.md', kind: 'md' })] })
    const { result } = renderHook(() => useFs(['a']))
    await act(async () => { await Promise.resolve() })
    expect(result.current.fs[0]!.body).toBe('text of a')
    expect(await saveFile('a')).toBe(false)
    act(() => { setDraft('a', 'new') })
    expect(isDirty(result.current, 'a')).toBe(true)
    expect(textOf(result.current, 'a')).toBe('new')
    b.ws.act.mockResolvedValueOnce(failure('refused'))
    expect(await saveFile('a')).toBe(false)
    expect(getFs().drafts['a']).toBe('new')
    await act(async () => { expect(await saveFile('a')).toBe(true) })
    expect(getFs().drafts['a']).toBeUndefined()
    act(() => { setDraft('a', 'again'); reloadFromDisk('a'); setDraft('a', 'k'); keepMine('a'); discardDraft('a') })
    expect(getFs().drafts).toEqual({})
  })

  it('shows another writer as a disk conflict while a draft exists', async () => {
    const b = setup({ file: [file('a', { name: 'a.md', kind: 'md', by: 'scout' })] })
    const { result } = renderHook(() => useFs(['a']))
    await act(async () => { await Promise.resolve() })
    act(() => { setDraft('a', 'mine') })
    b.bodies.set('a', 'theirs')
    act(() => { b.set('file', [file('a', { name: 'a.md', kind: 'md', by: 'scout', rev: 2 })]) })
    await act(async () => { await Promise.resolve() })
    expect(result.current.disk['a']).toBe('theirs')
    expect(result.current.diskBy['a']).toEqual({ id: 'scout', name: 'scout' })
  })

  it('marks a reconnecting link offline', () => {
    setup({}, {}, 'reconnecting')
    expect(getFs().offline).toBe(true)
  })
})

describe('workbench reducers', () => {
  const f = (id: string) => tabOf('file', id)
  const one = (): WB => openTab(EMPTY_WB, f('a'))

  it('opens, pins, activates and closes tabs', () => {
    let w = openTab(EMPTY_WB, { ...f('a'), tmp: true })
    w = openTab(w, { ...f('b'), tmp: true })
    expect(w.groups[0]!.tabs.map(t => t.ref)).toEqual(['b'])
    w = openTab(w, f('b'))
    expect(w.groups[0]!.tabs[0]!.tmp).toBeFalsy()
    w = openTab(w, f('c'))
    w = pinTab(w, 'g1', 'f:c')
    w = activate(w, 'g1', 'f:b')
    expect(w.groups[0]!.active).toBe('f:b')
    expect(activate(EMPTY_WB, 'none', 'x')).toBe(EMPTY_WB)
    expect(pinTab(EMPTY_WB, 'g', 'k')).toBe(EMPTY_WB)
    expect(focusGroup(w, 'g1')).toBe(w)
    expect(focusGroup(w, 'g9').focus).toBe('g9')
    expect(closeTabs(w, 'g1', ['f:b']).groups[0]!.active).toBe('f:c')
    expect(closeTabs(w, 'g1', ['f:b', 'f:c']).groups).toHaveLength(0)
    expect(closeTabs(EMPTY_WB, 'g', ['k'])).toBe(EMPTY_WB)
    expect(w.recent).toEqual(['c', 'b', 'a'])
  })

  it('splits, previews to the side and moves tabs between groups', () => {
    let w = openTab(one(), f('b'))
    w = splitRight(w, 'g1', 'f:b')
    expect(w.groups).toHaveLength(2)
    expect(splitRight(w, 'g1', 'nope')).toBe(w)
    expect(openRight(w, 'missing', f('x'))).toBe(w)
    w = previewSide(w, 'g1', 'a')
    expect(w.groups[1]!.tabs.some(t => t.kind === 'pv')).toBe(true)
    w = previewSide(openTab(w, f('z'), 'g2'), 'g2', 'z')
    w = moveTab(w, 'g1', 'f:a', 'g2')
    expect(w.groups.find(g => g.id === 'g2')!.tabs.some(t => t.ref === 'a')).toBe(true)
    expect(moveTab(w, 'g1', 'nope', 'g2')).toBe(w)
    expect(moveTab(w, 'g2', 'f:a', 'g2')).toBe(w)
    let three = openRight(openRight(one(), 'g1', f('b')), 'g2', f('c'))
    expect(three.groups).toHaveLength(3)
    expect(openRight(three, 'g3', f('d'))).toBe(three)
    expect(openRight(three, 'g1', f('d')).groups).toHaveLength(3)
    three = moveTab(three, 'g1', 'f:a', 'g3', true)
    expect(previewSide(three, 'g3', 'a').groups).toHaveLength(3)
    expect(moveTab(openTab(one(), f('b')), 'g1', 'f:b', 'g1', true).groups).toHaveLength(2)
  })

  it('resizes groups and prunes tabs of vanished files', () => {
    const w = openRight(one(), 'g1', f('b'))
    expect(resizeGroups(w, 5, 1)).toBe(w)
    expect(resizeGroups(w, 0, 10).groups[0]!.w).toBeCloseTo(1.82)
    const withDir = openTab(w, tabOf('dir', ''))
    const keep = [file('a'), file('b')] as never as FNode[]
    expect(prune(withDir, keep)).toBe(withDir)
    const pruned = prune(withDir, [file('a')] as never as FNode[])
    expect(pruned.groups.map(g => g.tabs.map(t => t.key))).toEqual([['f:a'], ['d:root']])
    expect(prune(openTab(one(), tabOf('dir', 'gone')), [file('a')] as never as FNode[]).groups[0]!.tabs.map(t => t.ref)).toEqual(['a'])
    expect(openFileOp(EMPTY_WB, 'a').groups[0]!.tabs[0]!.tmp).toBe(true)
  })

  it('guards dirty preview tabs from overwrite and reorders tabs within a group', () => {
    let w = openTab(EMPTY_WB, { ...f('a'), tmp: true })
    setFsState({ drafts: { a: 'unsaved' } })
    w = openTab(w, { ...f('b'), tmp: true })
    expect(w.groups[0]!.tabs.map(x => [x.ref, !!x.tmp])).toEqual([['a', false], ['b', true]])
    // Clean preview tab b is still replaced by c while pinned dirty a stays intact
    w = openTab(w, { ...f('c'), tmp: true })
    expect(w.groups[0]!.tabs.map(x => [x.ref, !!x.tmp])).toEqual([['a', false], ['c', true]])
    // Reorder tabs within the same group
    w = openTab(w, f('d'))
    expect(w.groups[0]!.tabs.map(x => x.key)).toEqual(['f:a', 'f:c', 'f:d'])
    const reordered = reorderTab(w, 'g1', 'f:d', 'f:a')
    expect(reordered.groups[0]!.tabs.map(x => x.key)).toEqual(['f:d', 'f:a', 'f:c'])
    expect(reorderTab(w, 'g1', 'f:a', 'f:a')).toBe(w)
    expect(reorderTab(EMPTY_WB, 'g1', 'f:a', 'f:b')).toBe(EMPTY_WB)
    expect(reorderTab(w, 'g1', 'f:missing', 'f:a')).toBe(w)
  })
})

describe('hooks', () => {
  it('lists trashed subtrees and remembers the sidebar state', () => {
    setup({ file: [file('d', { kind: 'folder', trashed: true, trashedWith: 'd' }), file('x', { parent: 'd', trashed: true, trashedWith: 'd' }), file('live')] })
    const { result } = renderHook(() => useTrash())
    expect(result.current.roots.map(r => r.id)).toEqual(['d'])
    expect(result.current.inside('d')).toBe(1)
    const side = renderHook(() => useSidebarOpen())
    expect(side.result.current[0]).toBe(true)
    act(() => { side.result.current[1](false) })
    expect(side.result.current[0]).toBe(false)
  })

  it('covers store edge branches and runtime lifecycle', async () => {
    expect(() => runtime()).toThrow('The Files runtime is not bound')
    const defaultT = renderHook(() => useT()).result.current
    expect(defaultT('file.closed', { name: 'x.md' })).toContain('x.md')
    expect(defaultT('file.closed')).not.toContain('undefined')
    render(<FilesProvider t={t}><div /></FilesProvider>)
    cleanup()

    const b = setup({ file: [file('a', { name: 'a.md', kind: 'md' })] })
    b.runtime.locale = () => 'zh'
    const toastHook = renderHook(() => useToastStack())
    const pushed: lab.LabToastPush[] = []
    function PushProbe() {
      pushed.push(useContext(lab.LabToastContext))
      return null
    }
    render(<FilesProvider t={t}><PushProbe /></FilesProvider>)
    act(() => {
      pushed[0]!({ v: 'info', title: 'FromContext', sticky: true })
      pushToast({ v: 'info', title: 'Sticky', sticky: true })
    })
    expect(toastHook.result.current.map(x => x.title)).toEqual(['FromContext', 'Sticky'])

    const fsHook = renderHook(() => useFs(['a']))
    await act(async () => { await Promise.resolve() })
    act(() => {
      setDraft('a', 'v1')
      setDraft('a', 'v2')
      setDraft('unloaded', 'u1')
      keepMine('unloaded')
    })
    b.bodies.set('a', undefined)
    act(() => { b.set('file', [file('a', { name: 'a.md', kind: 'md', rev: 2 })]) })
    await act(async () => { await Promise.resolve() })
    expect(fsHook.result.current.disk['a']).toBe('')
    expect(fsHook.result.current.diskBy['a']).toBeUndefined()
    act(() => { resetFsState() })
    expect(fsHook.result.current.drafts).toEqual({})

    act(() => { b.unbind() })
    expect(toastHook.result.current).toEqual([])
  })

  it('covers remaining workbench reducer branches', () => {
    const f = (id: string) => tabOf('file', id)
    let w = openTab(openTab(EMPTY_WB, f('a')), { ...f('b'), tmp: true })
    w = openTab(w, f('b'))
    expect(w.groups[0]!.tabs.map(x => x.ref)).toEqual(['a', 'b'])
    w = openTab(openTab(openTab(EMPTY_WB, f('a')), { ...f('b'), tmp: true }), { ...f('c'), tmp: true })
    expect(w.groups[0]!.tabs.map(x => x.ref)).toEqual(['a', 'c'])
    const nullActive: WB = { groups: [{ id: 'g1', tabs: [f('a'), f('b')], active: null, w: 1 }], focus: 'g1', recent: [], n: 2 }
    expect(closeTabs(nullActive, 'g1', ['f:a']).groups[0]!.active).toBeNull()

    const three = openRight(openRight(openTab(EMPTY_WB, f('a')), 'g1', f('b')), 'g2', f('c'))
    expect(previewSide(three, 'g3', 'c').groups[1]!.tabs.some(x => x.kind === 'pv')).toBe(true)
    expect(previewSide(three, 'missing', 'c').groups).toHaveLength(3)
    expect(resizeGroups(three, 0, 0.1).groups[2]!.w).toBe(1)

    const collidingN: WB = { groups: [{ id: 'g1', tabs: [f('a')], active: 'f:a', w: 1 }], focus: 'g1', recent: [], n: 1 }
    expect(moveTab(collidingN, 'g1', 'f:a', 'g1', true).groups).toHaveLength(2)

    const two = openRight(openTab(EMPTY_WB, f('a')), 'g1', f('b'))
    const prunedFocused = prune({ ...two, focus: 'g2' }, [file('a')] as never as FNode[])
    expect(prunedFocused.focus).toBe('g1')
    const prunedAll = prune(two, [])
    expect(prunedAll.focus).toBe('')
  })
})
