// @vitest-environment jsdom
/** The Files page of a Space without a linked folder. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Files } from '../src/client/Files.tsx'
import { bindRuntime, FilesProvider } from '../src/client/runtime.tsx'
import { resetFsState } from '../src/client/store.ts'
import { bench, stubDomGlobals, t } from './harness.client.ts'

let unbind: (() => void) | undefined
beforeEach(() => { stubDomGlobals() })
afterEach(() => { cleanup(); unbind?.(); resetFsState(); localStorage.clear(); vi.restoreAllMocks() })
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)) })

async function open(role: 'owner' | 'viewer') {
  const b = bench({ file_access: [{ id: 'me', rev: 1, role }] })
  const mountLocalFolder = vi.fn(async () => ({ id: 'ws1', title: 'Mounted', path: '/work/mounted' }))
  const rebound = bindRuntime({ ...b.runtime, mountLocalFolder, hasMounts: async () => false })
  unbind = () => { rebound(); b.unbind() }
  render(<FilesProvider t={t}><Files /></FilesProvider>)
  await settle()
  expect(screen.getByRole('heading', { name: t('file.no-directory') })).toBeTruthy()
  return mountLocalFolder
}

it('links a local folder from the empty page', async () => {
  const mountLocalFolder = await open('owner')
  fireEvent.click(screen.getByRole('button', { name: t('linkLocalFolder') }))
  await settle()
  expect(mountLocalFolder).toHaveBeenCalledOnce()
})

it('offers no link button to a viewer', async () => {
  await open('viewer')
  expect(screen.queryByRole('button', { name: t('linkLocalFolder') })).toBeNull()
})
