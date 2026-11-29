// @vitest-environment jsdom
/** The agent's revocable allowance list. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import { en } from '../src/client/locales.ts'
import { Allowances } from '../src/profile/Allowances.tsx'
import { allowance, allowancePort, fail, ok, RESIDENT } from './support.client.ts'

afterEach(cleanup)

const t = makeTranslate(en)
const revokeLabel = (tool: string) => en['allowances.revokeFor'].replace('{tool}', tool)

function show(port = allowancePort()) {
  render(<Allowances residentId={RESIDENT} port={port} t={t} />)
  return port
}

describe('allowance list', () => {
  it('shows each active allowance with its lifetime, expiry, and use count', async () => {
    show(allowancePort([allowance(), allowance({ id: 'al-2', toolName: 'write', scope: 'hour', uses: 3 })]))
    await screen.findByText('bash')
    expect(screen.getByText('write')).toBeTruthy()
    expect(screen.getByText(new RegExp(en['allowances.scope.hour']))).toBeTruthy()
    expect(screen.getByText(/Used 3 times/u)).toBeTruthy()
    expect(screen.queryByText(/Used 0 times/u)).toBeNull()
  })

  it('says so when no allowance is active', async () => {
    show(allowancePort([]))
    await screen.findByText(en['allowances.none'])
  })

  it('revokes one allowance and rereads the list', async () => {
    const port = show(allowancePort([allowance(), allowance({ id: 'al-2', toolName: 'write' })]))
    fireEvent.click(await screen.findByRole('button', { name: revokeLabel('bash') }))
    await waitFor(() => { expect(port.revoke).toHaveBeenCalledWith({ id: 'al-1' }) })
    await waitFor(() => { expect(screen.queryByText('bash')).toBeNull() })
    expect(screen.getByText('write')).toBeTruthy()
    expect(port.list).toHaveBeenCalledTimes(2)
  })

  it('refuses a second revoke while one is running', async () => {
    let finish: () => void = () => {}
    const port = allowancePort([allowance(), allowance({ id: 'al-2', toolName: 'write' })])
    port.revoke.mockImplementation(() => new Promise((resolve) => { finish = () => { resolve(ok(allowance({ status: 'revoked' }))) } }))
    show(port)
    const first = await screen.findByRole('button', { name: revokeLabel('bash') })
    fireEvent.click(first)
    await screen.findByText(en['allowances.revoking'])
    const second = screen.getByRole('button', { name: revokeLabel('write') })
    expect(second).toHaveProperty('disabled', true)
    fireEvent.click(second)
    fireEvent.click(first)
    finish()
    await waitFor(() => { expect(port.revoke).toHaveBeenCalledTimes(1) })
  })

  it('ignores a second click that lands before the row re-renders as busy', async () => {
    const port = allowancePort()
    port.revoke.mockImplementation(() => new Promise(() => {}))
    show(port)
    const button = await screen.findByRole('button', { name: revokeLabel('bash') })
    act(() => { button.click(); button.click() })
    expect(port.revoke).toHaveBeenCalledTimes(1)
  })

  it('reports a refused revoke and keeps the row until the reread', async () => {
    const port = allowancePort()
    port.revoke.mockResolvedValue(fail(new RemoteError('autonomy-allowance/not-found', 'gone', { id: 'al-1' })))
    show(port)
    fireEvent.click(await screen.findByRole('button', { name: revokeLabel('bash') }))
    await screen.findByText(en['error.allowanceNotFound'])
  })

  it('reports a revoke whose outcome is unknown', async () => {
    const port = allowancePort()
    port.revoke.mockRejectedValue(new Error('network'))
    show(port)
    fireEvent.click(await screen.findByRole('button', { name: revokeLabel('bash') }))
    await screen.findByText(en['error.transport'])
  })

  it('shows a read failure with a retry that rereads', async () => {
    const port = allowancePort()
    port.list.mockResolvedValueOnce(fail(new RemoteError('autonomy-allowance/forbidden', 'no', { reason: 'member' })))
    show(port)
    await screen.findByText(en['error.forbidden'])
    expect(screen.queryByText(en['allowances.none'])).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['profile.retry'] }))
    await screen.findByText('bash')
    expect(vi.mocked(port.list)).toHaveBeenCalledTimes(2)
  })

  it('maps the sign-in failure of the allowance namespace', async () => {
    const port = allowancePort()
    port.list.mockResolvedValue(fail(new RemoteError('autonomy-allowance/unauthenticated', 'no', { reason: 'peer' })))
    show(port)
    await screen.findByText(en['error.unauthenticated'])
  })
})
