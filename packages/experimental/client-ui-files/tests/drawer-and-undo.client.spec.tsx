// @vitest-environment jsdom
/** A dialog opened from the sidebar tree closes a drawer that covers the page, and a new action withdraws the earlier Undo. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { FilesSidebar } from '../src/client/FilesSidebar.tsx'
import { dismissToast, pushToast, useToastStack } from '../src/client/runtime.tsx'
import { renameNode, resetFsState, setFsState } from '../src/client/store.ts'
import { bench, file, stubDomGlobals, t } from './harness.client.ts'

let unbind: (() => void) | undefined
beforeEach(() => { stubDomGlobals() })
afterEach(() => { cleanup(); unbind?.(); resetFsState(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

it('closes the drawer of a phone for a tree dialog and returns focus to the control that reopens it', async () => {
  vi.stubGlobal('innerWidth', 390)
  const b = bench({ file: [file('note', { name: 'a.md', kind: 'md', body: 'x' })] })
  unbind = b.unbind
  const leading = document.body.appendChild(document.createElement('div'))
  leading.setAttribute('data-shell-leading', '')
  const reopen = leading.appendChild(document.createElement('button'))
  const dismissDrawer = vi.fn()
  render(<FilesSidebar t={t} dismissDrawer={dismissDrawer} />)
  await settle()
  expect(dismissDrawer).not.toHaveBeenCalled()
  act(() => { setFsState({ dlg: { kind: 'move', id: 'note' } }) })
  await settle()
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(dismissDrawer).toHaveBeenCalledOnce()
  act(() => { setFsState({ dlg: null }) })
  await settle()
  expect(document.activeElement).toBe(reopen)
  leading.remove()
})

it('keeps a drawer beside the page open behind a tree dialog', async () => {
  vi.stubGlobal('innerWidth', 1020)
  const b = bench({ file: [file('note', { name: 'a.md', kind: 'md', body: 'x' })] })
  unbind = b.unbind
  const dismissDrawer = vi.fn()
  render(<FilesSidebar t={t} dismissDrawer={dismissDrawer} />)
  act(() => { setFsState({ dlg: { kind: 'move', id: 'note' } }) })
  await settle()
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(dismissDrawer).not.toHaveBeenCalled()
})

it('leaves a closed drawer alone', async () => {
  vi.stubGlobal('innerWidth', 390)
  const b = bench({ file: [file('note', { name: 'a.md', kind: 'md', body: 'x' })] })
  unbind = b.unbind
  const dismissDrawer = vi.fn()
  const column = document.body.appendChild(document.createElement('div'))
  column.setAttribute('inert', '')
  render(<FilesSidebar t={t} dismissDrawer={dismissDrawer} />, { container: column })
  act(() => { setFsState({ dlg: { kind: 'move', id: 'note' } }) })
  await settle()
  expect(dismissDrawer).not.toHaveBeenCalled()
  column.remove()
})

it('withdraws the earlier Undo as soon as another file action starts', () => {
  const b = bench({ file: [file('note', { name: 'a.md' })] }, { renameFile: () => new Promise(() => undefined) })
  unbind = b.unbind
  let shown: readonly { readonly title: string }[] = []
  function Stack() { shown = useToastStack(); return null }
  render(<Stack />)
  const ids: number[] = []
  act(() => { ids.push(pushToast({ v: 'success', title: 'Moved', action: 'Undo' }), pushToast({ v: 'success', title: 'Copied' })) })
  act(() => { void renameNode('note', 'b.md') })
  expect(shown.map(toast => toast.title)).toEqual(['Copied'])
  act(() => { ids.forEach(dismissToast) })
})
