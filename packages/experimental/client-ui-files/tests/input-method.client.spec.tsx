// @vitest-environment jsdom
/** The keys that confirm or cancel an input-method candidate do not act in the Files fields and dialogs. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { FNode } from '../src/client/data.ts'
import { ImageView } from '../src/client/Editor.tsx'
import { SearchFiles } from '../src/client/Extra.tsx'
import { Files } from '../src/client/Files.tsx'
import { FilesSidebar } from '../src/client/FilesSidebar.tsx'
import { FolderView } from '../src/client/FolderView.tsx'
import { FilesProvider } from '../src/client/runtime.tsx'
import { getFs, resetFsState, setFsState } from '../src/client/store.ts'
import { bench, file, stubDomGlobals, t } from './harness.client.ts'

let unbind: (() => void) | undefined
beforeEach(() => { stubDomGlobals() })
afterEach(() => { cleanup(); unbind?.(); resetFsState(); localStorage.clear(); vi.restoreAllMocks() })
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

it.each(['Enter', 'Escape'])('keeps the new-file field open on a composing %s', async (key) => {
  const b = bench({ file: [] })
  unbind = b.unbind
  render(<FilesSidebar t={t} />)
  await settle()
  act(() => { setFsState({ edit: { kind: 'new', type: 'file', parent: null } }) })
  const field = screen.getByRole('textbox', { name: t('name') })
  fireEvent.change(field, { target: { value: 'ri' } })
  fireEvent.keyDown(field, { key, keyCode: 229 })
  await settle()
  expect(screen.getByRole('textbox', { name: t('name') })).toBe(field)
  expect(b.runtime.ws).toBeDefined()
})

const composing = [{ isComposing: true }, { keyCode: 229 }]

it('keeps the new-file field open on an ordinary letter and closes it on Escape', async () => {
  unbind = bench({ file: [] }).unbind
  render(<FilesSidebar t={t} />)
  await settle()
  act(() => { setFsState({ edit: { kind: 'new', type: 'file', parent: null } }) })
  const field = screen.getByRole('textbox', { name: t('name') })
  fireEvent.keyDown(field, { key: 'a' })
  expect(screen.getByRole('textbox', { name: t('name') })).toBe(field)
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(screen.queryByRole('textbox', { name: t('name') })).toBeNull()
})

it('creates the typed file on Enter', async () => {
  const b = bench({ file: [] })
  unbind = b.unbind
  render(<FilesSidebar t={t} />)
  await settle()
  act(() => { setFsState({ edit: { kind: 'new', type: 'file', parent: null } }) })
  const field = screen.getByRole('textbox', { name: t('name') })
  fireEvent.change(field, { target: { value: 'notes.md' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  await settle()
  expect(b.calls.map(call => call.input['name'])).toContain('notes.md')
})

it('keeps the image lightbox open on a composing Escape or another key', () => {
  unbind = bench().unbind
  const image = file('c', { name: 'c.png', kind: 'image' }) as never as FNode
  render(<FilesProvider t={t}><ImageView file={image} src="data:image/png;base64,iVBORw0KGgo=" /></FilesProvider>)
  fireEvent.click(screen.getByRole('img', { name: 'c.png' }))
  for (const ime of composing) fireEvent.keyDown(window, { key: 'Escape', ...ime })
  fireEvent.keyDown(window, { key: 'a' })
  expect(screen.getByRole('dialog', { name: 'c.png' })).toBeTruthy()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.queryByRole('dialog', { name: 'c.png' })).toBeNull()
})

it('neither closes search in files nor opens a match while a candidate is composed', async () => {
  const b = bench({ file: [file('a', { name: 'a.md', kind: 'md' })] })
  unbind = b.unbind
  b.bodies.set('a', 'alpha')
  const onClose = vi.fn()
  const onOpen = vi.fn()
  render(<FilesSidebar t={t} />)
  await settle()
  cleanup()
  render(<FilesProvider t={t}><SearchFiles s={getFs()} onClose={onClose} onOpen={onOpen} q0="alpha" /></FilesProvider>)
  await settle()
  const dialog = screen.getByRole('dialog', { name: t('searchInFiles') })
  for (const ime of composing) {
    fireEvent.keyDown(dialog, { key: 'Enter', ...ime })
    fireEvent.keyDown(dialog, { key: 'Escape', ...ime })
  }
  expect(onOpen).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
  fireEvent.keyDown(dialog, { key: 'Enter' })
  expect(onOpen).toHaveBeenCalledWith('a', 1)
  fireEvent.keyDown(dialog, { key: 'Escape' })
  expect(onClose).toHaveBeenCalledOnce()
})

it('keeps quick open showing while a candidate is composed, then moves and picks with ordinary keys', async () => {
  unbind = bench({ file: [file('a', { name: 'a.md', kind: 'md' }), file('b', { name: 'b.md', kind: 'md' })] }).unbind
  render(<FilesProvider t={t}><Files /></FilesProvider>)
  await settle()
  fireEvent.keyDown(window, { key: 'p', metaKey: true })
  const dialog = screen.getByRole('dialog', { name: t('quickOpen') })
  for (const ime of composing) {
    fireEvent.keyDown(dialog, { key: 'Enter', ...ime })
    fireEvent.keyDown(dialog, { key: 'Escape', ...ime })
  }
  expect(screen.getByRole('dialog', { name: t('quickOpen') })).toBe(dialog)
  const selected = () => screen.getByRole('option', { selected: true }).textContent
  fireEvent.keyDown(dialog, { key: 'ArrowDown' })
  expect(selected()).toContain('b.md')
  fireEvent.keyDown(dialog, { key: 'ArrowUp' })
  expect(selected()).toContain('a.md')
  fireEvent.keyDown(dialog, { key: 'a' })
  fireEvent.keyDown(dialog, { key: 'Escape' })
  expect(screen.queryByRole('dialog', { name: t('quickOpen') })).toBeNull()

  fireEvent.keyDown(window, { key: 'p', metaKey: true })
  fireEvent.keyDown(screen.getByRole('dialog', { name: t('quickOpen') }), { key: 'Enter' })
  expect(screen.queryByRole('dialog', { name: t('quickOpen') })).toBeNull()
})

it('keeps the rename field of the folder view open while a candidate is composed', async () => {
  const b = bench({ file: [file('a', { name: 'a.md', kind: 'md' })] })
  unbind = b.unbind
  render(<FilesSidebar t={t} />)
  await settle()
  cleanup()
  render(<FilesProvider t={t}><FolderView s={getFs()} dir={null} phase="ok" onOpenFile={vi.fn()} onEnter={vi.fn()} onRetry={vi.fn()} /></FilesProvider>)
  fireEvent.click(screen.getByRole('button', { name: t('more2') }))
  fireEvent.click(screen.getByRole('menuitem', { name: t('rename') }))
  const field = screen.getByRole('textbox', { name: t('newName') })
  fireEvent.change(field, { target: { value: 'b.md' } })
  for (const ime of composing) {
    fireEvent.keyDown(field, { key: 'Enter', ...ime })
    fireEvent.keyDown(field, { key: 'Escape', ...ime })
  }
  await settle()
  expect(screen.getByRole('textbox', { name: t('newName') })).toBe(field)
  expect(b.calls.filter(call => call.name.startsWith('rename'))).toEqual([])
  fireEvent.keyDown(field, { key: 'a' })
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(screen.queryByRole('textbox', { name: t('newName') })).toBeNull()

  const reopen = () => {
    fireEvent.click(screen.getByRole('button', { name: t('more2') }))
    fireEvent.click(screen.getByRole('menuitem', { name: t('rename') }))
    return screen.getByRole('textbox', { name: t('newName') })
  }
  const left = reopen()
  fireEvent.click(left)
  expect(screen.getByRole('textbox', { name: t('newName') })).toBe(left)
  fireEvent.blur(left)
  expect(screen.queryByRole('textbox', { name: t('newName') })).toBeNull()
  const invalid = reopen()
  fireEvent.change(invalid, { target: { value: 'x/y' } })
  fireEvent.keyDown(invalid, { key: 'Enter' })
  expect(screen.getByRole('alert')).toBeTruthy()
  fireEvent.change(invalid, { target: { value: ' ' } })
  fireEvent.keyDown(invalid, { key: 'Enter' })
  expect(screen.queryByRole('textbox', { name: t('newName') })).toBeNull()
  const valid = reopen()
  fireEvent.change(valid, { target: { value: 'b.md' } })
  fireEvent.keyDown(valid, { key: 'Enter' })
  await settle()
  expect(b.calls.map(call => call.input['name'])).toContain('b.md')
})
