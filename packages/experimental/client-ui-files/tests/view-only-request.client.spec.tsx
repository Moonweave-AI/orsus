// @vitest-environment jsdom
/** A viewer asks to edit one open file; an approved file becomes editable. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Files } from '../src/client/Files.tsx'
import { bindRuntime, FilesProvider } from '../src/client/runtime.tsx'
import { requestOpenEntity, resetFsState } from '../src/client/store.ts'
import { bench, file, stubDomGlobals, t } from './harness.client.ts'

let unbind: (() => void) | undefined
beforeEach(() => { stubDomGlobals() })
afterEach(() => { cleanup(); unbind?.(); resetFsState(); localStorage.clear(); vi.restoreAllMocks() })
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

it('requests the open file once, shows it as waiting, and lets the viewer edit it once approved', async () => {
  const b = bench({ file: [file('note', { name: 'a.md', kind: 'md', body: 'x' })], file_access: [{ id: 'me', rev: 1, role: 'viewer' }] })
  const requestEditAccess = vi.fn(async () => true)
  const unbindBench = b.unbind
  const rebound = bindRuntime({ ...b.runtime, requestEditAccess })
  unbind = () => { rebound(); unbindBench() }
  render(<FilesProvider t={t}><Files /></FilesProvider>)
  await settle()
  // Without an open file there is nothing to ask for.
  expect(screen.queryByRole('button', { name: t('requestEditAccess') })).toBeNull()
  act(() => { requestOpenEntity('file', 'note') })
  await settle()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: t('requestEditAccess') })) })
  expect(requestEditAccess).toHaveBeenCalledWith('note')
  expect(screen.getByRole<HTMLButtonElement>('button', { name: t('editAccessRequested') }).disabled).toBe(true)
  act(() => { b.set('file_access', [{ id: 'me', rev: 2, role: 'viewer', writable: ['note'] }]) })
  await settle()
  expect(screen.queryByText(t('youAreAViewerIn'))).toBeNull()
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').readOnly).toBe(false)
})
