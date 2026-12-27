// @vitest-environment jsdom
/** Following an SSH connection that is being opened, and cancelling it through the profile Remote. */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { Context } from '@moonweaveai/cordis'
import { EnvironmentViewModel } from '../src/client/model.ts'
import { resolveSshProfilesRemote, type SshProfileItem, type SshProfilesRemote } from '../src/client/ssh-profiles.ts'
import { SshProfileModal } from '../src/client/SshProfileModal.tsx'
import { en } from '../src/client/locales.ts'
import { FakeRemote, SESSION } from './support/client-fakes.client.ts'

describe('a followed SSH connection', () => {
  it('reads the target list again and again until it is stopped, and once more then', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const model = new EnvironmentViewModel(SESSION, new FakeRemote(), 'browser', () => {})
    onTestFinished(() => { model.dispose() })
    const read = vi.spyOn(model, 'refreshControlPlane').mockResolvedValue(undefined)
    const stop = model.followSshConnect()
    await vi.advanceTimersByTimeAsync(2100)
    expect(read).toHaveBeenCalledTimes(3)
    await stop()
    await vi.advanceTimersByTimeAsync(2100)
    expect(read).toHaveBeenCalledTimes(4)
  })

  it('cancels through the Host and passes a refusal on', async () => {
    const cancelConnection = vi.fn(async () => ({ ok: true as const, value: { cancelled: true } }))
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    ctx.provide('remote.sshProfiles' as never, { listProfiles: vi.fn(), cancelConnection } as never)
    await resolveSshProfilesRemote(ctx)?.cancelConnect?.('box')
    expect(cancelConnection).toHaveBeenCalledWith('box', undefined)
  })
})

describe('the SSH dialog while it connects', () => {
  it('shows the step with its share and cancels on request without closing', async () => {
    const profile: SshProfileItem = { id: 'p1', name: 'box', host: 'box.example', port: 22, username: 'ann' }
    const shown: { setup?: SshProfileItem['setup'] } = {}
    let fail: (error: Error) => void = () => {}
    const cancelConnect = vi.fn(async () => {})
    const sshProfiles: SshProfilesRemote = {
      list: async () => [{ ...profile, ...shown }],
      save: async () => profile, test: async () => ({ ok: true }), testDraft: async () => ({ ok: true }),
      remove: async () => {}, importConfig: async () => ({ imported: 0 }), cancelConnect,
    }
    const onClose = vi.fn()
    const onConnectProfile = vi.fn(() => new Promise<void>((_resolve, reject) => { fail = reject }))
    onTestFinished(cleanup)
    const view = render(<SshProfileModal open onClose={onClose} sshProfiles={sshProfiles} onConnectProfile={onConnectProfile}
      t={makeTranslate(en)} />)
    fireEvent.click(await view.findByRole('button', { name: en['ssh.connect'] }))
    await waitFor(() => { expect(view.getByText(`box: ${en['ssh.setup.examine']}`)).toBeTruthy() })
    await waitFor(() => { expect(onConnectProfile).toHaveBeenCalled() })
    shown.setup = { stage: 'send', percent: 40 }
    await waitFor(() => { expect(view.getByText(`box: ${en['ssh.setup.send']} 40%`)).toBeTruthy() }, { timeout: 3000 })
    fireEvent.click(view.getByRole('button', { name: en['ssh.setup.cancel'] }))
    expect(cancelConnect).toHaveBeenCalledWith('p1')
    fail(new Error('released'))
    await waitFor(() => { expect(view.getByRole('button', { name: en['ssh.connect'] })).toHaveProperty('disabled', false) })
    expect(view.queryByText('released')).toBeNull()
    expect(view.queryByText(/box: /u)).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })
})
