// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SandboxRefusal, type SandboxRefusalProps } from '../src/client/tool/components/SandboxRefusal.tsx'
import { refusedFolder } from '../src/client/tool/models/refused-folder.ts'

afterEach(cleanup)

const marker = '\n[sandbox: file access denied under workspace-write mode]'
const t = ((key: string) => key) as SandboxRefusalProps['t']

describe('refusedFolder', () => {
  it.each([
    ['cp: ~/backup/.env: Operation not permitted', '~/backup'],
    ["touch: cannot touch '/srv/x/y': Permission denied", '/srv/x'],
    ['mkdir: /srv/new/: Read-only file system', '/srv/new'],
    ['cp: relative/file: Operation not permitted', undefined],
    ['cp: /file: Operation not permitted', undefined],
    ['cp: ~/.env: Operation not permitted', undefined],
    ['cp: /ws/a: Operation not permitted', undefined],
    ['cp: /ws/sub/a: Operation not permitted', undefined],
    ['all fine', undefined],
  ])('reads %s', (line, folder) => {
    expect(refusedFolder(line + marker, '/ws')).toBe(folder)
  })

  it('needs the denial marker', () => {
    expect(refusedFolder('cp: /srv/a: Operation not permitted', undefined)).toBeUndefined()
  })
})

function confirm() {
  fireEvent.click(screen.getByRole('button', { name: 'sandbox.request' }))
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(screen.getByRole('button', { name: 'sandbox.confirm' }))
}

describe('SandboxRefusal', () => {
  it('adds the folder only after a person confirms', async () => {
    const allow = vi.fn(() => Promise.resolve(null))
    render(<SandboxRefusal folder="~/backup" added={[]} allow={allow} t={t} />)
    // The action row is named for its layout rule.
    expect(screen.getByRole('button', { name: 'sandbox.request' }).parentElement?.className).toContain('action')
    fireEvent.click(screen.getByRole('button', { name: 'sandbox.request' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'sandbox.cancel' })[0]!)
    expect(allow).not.toHaveBeenCalled()
    confirm()
    expect(allow).toHaveBeenCalledWith('~/backup')
    expect((await screen.findByRole('status')).textContent).toBe('sandbox.added')
  })

  it('says why the Host refused and surfaces transport rejections instead of staying disabled', async () => {
    const allow = vi.fn()
      .mockResolvedValueOnce('protected')
      .mockRejectedValueOnce(new Error('rpc disconnected'))
    render(<SandboxRefusal folder="/srv/x" added={[]} allow={allow} t={t} />)
    confirm()
    expect((await screen.findByRole('alert')).textContent).toBe('sandbox.refusal.protected')
    confirm()
    expect((await screen.findByRole('alert')).textContent).toBe('sandbox.refusal.failed')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'sandbox.request' }).disabled).toBe(false)
  })

  it('matches Windows drive, backslash, case-folded, and home-relative paths in added folders', () => {
    const view = render(<SandboxRefusal folder="c:/users/alice/backup" added={['C:\\Users\\Alice\\Backup']} allow={vi.fn()} t={t} />)
    expect(screen.getByRole('status').textContent).toBe('sandbox.added')
    view.rerender(<SandboxRefusal folder={'~\\Desktop\\notes'} added={['C:\\Users\\Alice\\Desktop\\notes']} allow={vi.fn()} t={t} />)
    expect(screen.getByRole('status').textContent).toBe('sandbox.added')
    view.rerender(<SandboxRefusal folder="~/Desktop/other" added={['C:\\Users\\Alice\\Desktop\\notes']} allow={vi.fn()} t={t} />)
    expect(screen.getByRole('button', { name: 'sandbox.request' })).toBeTruthy()
  })

  it('shows an added folder as writable, and offers nothing elsewhere or without the operation', () => {
    const view = render(<SandboxRefusal folder="~/backup" added={['/home/a/backup']} allow={undefined} t={t} />)
    expect(screen.getByRole('status').textContent).toBe('sandbox.added')
    view.rerender(<SandboxRefusal folder="/srv/x" added={null} allow={vi.fn()} t={t} />)
    expect(screen.getByRole('alert').textContent).toBe('sandbox.refusal.unavailable')
    expect(screen.queryByRole('button')).toBeNull()
    // Another folder with the same ending is not the refused one.
    view.rerender(<SandboxRefusal folder="~/backup" added={['/home/a/work/backup']} allow={vi.fn()} t={t} />)
    expect(screen.getByRole('button')).toBeTruthy()
    view.rerender(<SandboxRefusal folder="/tmp/x" added={['/some/tmp/x']} allow={vi.fn()} t={t} />)
    expect(screen.getByRole('button')).toBeTruthy()
    view.rerender(<SandboxRefusal folder="/tmp/x" added={['/private/tmp/x']} allow={vi.fn()} t={t} />)
    expect(screen.getByRole('status').textContent).toBe('sandbox.added')
    view.rerender(<SandboxRefusal folder="/srv/x" added={[]} allow={undefined} t={t} />)
    expect(screen.queryByRole('button')).toBeNull()
  })
})
