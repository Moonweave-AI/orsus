/** Removing, renaming, searching and showing SSH hosts again in the management dialog. */
// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { SshProfileModal } from '../src/client/SshProfileModal.tsx'
import { en } from '../src/client/locales.ts'
import { SshNameError, type SshProfileItem, type SshProfilesRemote } from '../src/client/ssh-profiles.ts'

const item = (name: string, extra: Partial<SshProfileItem> = {}): SshProfileItem =>
  ({ id: `id-${name}`, name, host: `${name}.example`, port: 22, username: 'ann', ...extra })

function open(profiles: SshProfileItem[], configHosts: string[] = [], extra: Partial<SshProfilesRemote> = {}) {
  const remote = {
    list: vi.fn(async () => profiles),
    configHosts: vi.fn(async () => configHosts),
    save: vi.fn(async () => item('new')),
    remove: vi.fn(async () => {}),
    rename: vi.fn(async () => {}),
    restore: vi.fn(async () => {}),
    test: async () => ({ ok: true }),
    testDraft: async () => ({ ok: true }),
    importConfig: async () => ({ imported: 0 }),
    ...extra,
  }
  onTestFinished(cleanup)
  return { remote, view: render(<SshProfileModal open onClose={() => {}} sshProfiles={remote} t={makeTranslate(en)} />) }
}

describe('the SSH host list', () => {
  it('removes a host only after a confirmation', async () => {
    const { remote, view } = open([item('box')])
    fireEvent.click(await view.findByRole('button', { name: en['ssh.delete'] }))
    expect(remote.remove).not.toHaveBeenCalled()
    fireEvent.click(view.getByRole('button', { name: en['ssh.removeYes'] }))
    await waitFor(() => { expect(remote.remove).toHaveBeenCalledWith('id-box') })
  })

  it('lists config file hosts that are not saved and says the file stays as it is', async () => {
    const { remote, view } = open([], ['prod'])
    expect(await view.findByText(en['ssh.fromConfig'])).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: en['ssh.delete'] }))
    expect(view.getByRole('alert').textContent).toContain('not changed')
    fireEvent.click(view.getByRole('button', { name: en['ssh.removeYes'] }))
    await waitFor(() => { expect(remote.remove).toHaveBeenCalledWith('prod') })
  })

  it('renames a host and shows a removed one again', async () => {
    const { remote, view } = open([item('box', { label: 'Build box' }), item('old', { hidden: true })])
    expect(await view.findByText('Build box')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: en['ssh.rename'] }))
    const field = view.getByDisplayValue('Build box')
    fireEvent.change(field, { target: { value: 'GPU' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => { expect(remote.rename).toHaveBeenCalledWith('id-box', 'GPU') })
    fireEvent.click(await view.findByRole('button', { name: en['ssh.showAgain'] }))
    await waitFor(() => { expect(remote.restore).toHaveBeenCalledWith('id-old') })
  })

  it('searches a long list', async () => {
    const { view } = open(Array.from({ length: 9 }, (_value, index) => item(`box-${index}`)))
    fireEvent.change(await view.findByRole('searchbox'), { target: { value: 'box-7' } })
    expect(view.getByText('box-7')).toBeTruthy()
    expect(view.queryByText('box-3')).toBeNull()
  })

  it('says which entry already reaches the server', async () => {
    const { view } = open([], [], { save: async () => { throw new SshNameError('saved', 'same-host', 'prod') } })
    fireEvent.click(await view.findByRole('button', { name: en['ssh.addNew'] }))
    fireEvent.change(view.getByLabelText(en['ssh.field.host']), { target: { value: 'ann@192.0.2.1' } })
    fireEvent.click(view.getByRole('button', { name: en['ssh.save'] }))
    expect(await view.findByText(en['ssh.sameHost'].replace('{name}', 'prod'))).toBeTruthy()
  })
})
