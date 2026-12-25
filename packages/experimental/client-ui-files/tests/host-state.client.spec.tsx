// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { FilesDialogs } from '../src/client/Explorer.tsx'
import { AgentReviewBar } from '../src/client/Extra.tsx'
import { FilesToasts } from '../src/client/FilesToasts.tsx'
import { FilesProvider } from '../src/client/runtime.tsx'
import { ensureBody, getFs, resetFsState, setFsState, stopWriter, useFs } from '../src/client/store.ts'
import { bench, file, stubDomGlobals, t } from './harness.client.ts'

let unbind: (() => void) | undefined
beforeEach(() => { stubDomGlobals() })
afterEach(() => { cleanup(); unbind?.(); resetFsState(); vi.restoreAllMocks() })
const setup = (...args: Parameters<typeof bench>) => { const b = bench(...args); unbind = b.unbind; return b }
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

describe('state the Host reports', () => {
  it('marks the file a running agent turn wrote and stops that turn', async () => {
    const b = setup({ file: [file('a', { writing: 'scout' })] })
    expect(getFs().agent).toEqual({ file: 'a', id: 'scout', name: 'Scout', stoppable: false })
    await stopWriter('a')
    expect(b.calls).toEqual([{ name: 'stopFileWriter', input: { id: 'a' }, options: undefined }])
  })

  it('offers Stop only when the Host lets this member stop the turn', () => {
    setup({ file: [file('a', { writing: 'scout', stoppable: true })] })
    expect(getFs().agent?.stoppable).toBe(true)
  })

  it('defaults to read-only viewer until file_access is ready and confirms owner', () => {
    const b = setup({ file_access: [{ id: 'me', rev: 1, role: 'owner' }] }, {}, 'live', 'ready', 'loading')
    expect(getFs().role).toBe('viewer')
    b.setAccessStatus('error')
    expect(getFs().role).toBe('viewer')
    b.set('file_access', [])
    b.setAccessStatus('ready')
    expect(getFs().role).toBe('viewer')
    b.set('file_access', [{ id: 'me', rev: 1, role: 'viewer' }])
    expect(getFs().role).toBe('viewer')
    b.set('file_access', [{ id: 'me', rev: 2, role: 'owner' }])
    expect(getFs().role).toBe('owner')
  })

  it('offers a finished agent write for review without claiming workspace policy approval, until dismissed', async () => {
    const b = setup({ file: [file('a', { written: { by: 'scout', before: 'one' } })] })
    b.bodies.set('a', 'one\ntwo')
    ensureBody('a', 1)
    function Bar() {
      const s = useFs()
      return <AgentReviewBar s={s} file="a" onReview={() => {}} />
    }
    render(<FilesProvider t={t}><Bar /></FilesProvider>)
    await settle()
    expect(screen.getByRole('status').textContent).toContain(t('changedLines', { name: 'Scout', lines: 1 }))
    expect(screen.getByRole('status').textContent).not.toContain('Allowed by workspace policy')
    fireEvent.click(screen.getByRole('button', { name: t('dismiss') }))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('undoes an agent write only against the revision it shows', async () => {
    const b = setup({ file: [file('a', { rev: 4, written: { by: 'scout', before: 'one' } })] })
    b.bodies.set('a', 'two')
    ensureBody('a', 4)
    function Bar() {
      const s = useFs()
      return <AgentReviewBar s={s} file="a" onReview={() => {}} />
    }
    render(<FilesProvider t={t}><Bar /><FilesToasts /></FilesProvider>)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: t('undo') }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: t('redo') }))
    await settle()
    // Both name the text they replace, so a change made outside the app refuses them too.
    expect(b.calls.map(call => call.input)).toEqual([
      { id: 'a', body: 'one', expectedRev: 4, expectedBody: 'two' },
      { id: 'a', body: 'two', expectedRev: 5, expectedBody: 'one' },
    ])
  })

  it('confirms a multi-file delete by name and trashes each file', async () => {
    const b = setup({ file: [file('a', { name: 'a.md' }), file('b', { name: 'b.csv' })] })
    render(<FilesProvider t={t}><FilesDialogs /><FilesToasts /></FilesProvider>)
    act(() => { setFsState({ dlg: { kind: 'delete', id: 'a', siblings: ['b'] } }) })
    expect(screen.getByRole('dialog').textContent).toContain(t('moveItemsToTrash', { count: 2 }))
    expect(screen.getByRole('dialog').textContent).toContain(`a.md${t('listJoin')}b.csv`)
    fireEvent.click(screen.getByRole('button', { name: t('moveToTrash') }))
    await settle()
    expect(b.calls.map(call => [call.name, call.input['id']])).toEqual([['deleteFile', 'a'], ['deleteFile', 'b']])
    fireEvent.click(screen.getByRole('button', { name: t('undo') }))
    await settle()
    expect(b.calls.filter(call => call.name === 'restoreFile')).toHaveLength(2)
  })
})
