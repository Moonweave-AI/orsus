/* oxlint-disable @stylistic/max-len -- one-line fixtures */
// @vitest-environment jsdom
/* oxlint-disable typescript/unbound-method -- fake controller methods are vi.fn() spies */
/** Side peek of a person, an agent, and a vacant role, with the agent profile it opens. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PersonPeek } from '../src/client/Peek.tsx'
import { applied, controller, model, t, useModelOf } from './support.client.tsx'

afterEach(cleanup)

const peek = (id: string, commands = controller(), value = model) => render(<PersonPeek t={t} id={id} commands={commands} useModel={useModelOf(value)} />)

describe('PersonPeek', () => {
  it('shows a notice when the entity is gone', () => {
    peek('missing')
    expect(screen.getByText('This item no longer exists.')).toBeTruthy()
  })

  it('shows a member with email, owned teams, and role title', () => {
    peek('yuki')
    expect(screen.getByText('yuki@acme.co')).toBeTruthy()
    expect(screen.getByText('Product, Growth')).toBeTruthy()
    expect(screen.getByText('Founder')).toBeTruthy()
    cleanup()
    peek('ming')
    expect(screen.getByText('Designer')).toBeTruthy()
    cleanup()
    peek('jo')
    expect(screen.getByText('Invited, pending')).toBeTruthy()
    expect(screen.getByText('Not active')).toBeTruthy()
  })

  it('shows an agent with its profile, duties, and autonomy source', async () => {
    peek('scout')
    expect(screen.getByText('p/sonnet')).toBeTruthy()
    expect(screen.getByText('Checks prices')).toBeTruthy()
    expect(screen.getByText('Weekly brief')).toBeTruthy()
    expect(screen.getByText('Full autonomy')).toBeTruthy()
    cleanup()
    peek('relay')
    expect(screen.getByText('workspace default', { exact: false })).toBeTruthy()
    expect(screen.getByText('No duties yet.')).toBeTruthy()
    expect(screen.getByText('No role yet')).toBeTruthy()
  })

  it('assigns a vacant role and offers undo on the toast', async () => {
    const undo = vi.fn(async () => applied)
    const commands = controller({ assign: vi.fn(async () => ({ ok: true, value: null, undo })) })
    peek('role:r-release', commands)
    expect(screen.getByText('Nobody holds this role, so its work is not assigned.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Holder' }))
    fireEvent.click(await screen.findByRole('option', { name: /Jo/ }))
    await waitFor(() => { expect(commands.assign).toHaveBeenCalledWith('r-release', 'jo') })
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => { expect(undo).toHaveBeenCalled() })
    expect(await screen.findByText('Undone')).toBeTruthy()
  })

  it('shows a vacant role with nobody to assign and no purpose', () => {
    peek('role:r-release', controller(), { ...model, people: [], roles: [{ ...model.roles[2]!, desc: '' }] })
    expect(screen.getByText('Not set')).toBeTruthy()
  })

  it('shows a refusal as a notice', async () => {
    const commands = controller({ assign: vi.fn(async () => ({ ok: false, key: 'reason.generic' })) })
    peek('role:r-release', commands)
    fireEvent.click(screen.getByRole('button', { name: 'Holder' }))
    fireEvent.click(await screen.findByRole('option', { name: /Jo/ }))
    expect(await screen.findByText('The action did not complete. Try again.')).toBeTruthy()
  })

  it('opens Retire from the agent menu and reports the retirement', async () => {
    const commands = controller()
    peek('scout', commands)
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Retire…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Retire' }))
    expect(await screen.findByText('Scout retired')).toBeTruthy()
    expect(commands.retire).toHaveBeenCalled()
  })

  it('restores and deletes a retired agent from its menu', async () => {
    const commands = controller()
    peek('pixel', commands)
    expect(screen.queryByRole('button', { name: 'Configure' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Restore…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }))
    expect(await screen.findByText('Pixel restored (configuration only)')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete permanently…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete permanently' }))
    expect(await screen.findByText('Pixel deleted')).toBeTruthy()
  })

  it('opens the agent profile and saves each tab in place', async () => {
    const commands = controller()
    peek('scout', commands)
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    const about = await screen.findByLabelText('About', { exact: false })
    fireEvent.change(about, { target: { value: 'New about' } })
    fireEvent.blur(about)
    await waitFor(() => { expect(commands.updateAgent).toHaveBeenCalledWith('scout', { about: 'New about' }) })
    fireEvent.change(screen.getByLabelText('Model (provider/model)'), { target: { value: 'p/opus' } })
    fireEvent.blur(screen.getByLabelText('Model (provider/model)'))
    await waitFor(() => { expect(commands.updateAgent).toHaveBeenCalledWith('scout', { model: 'p/opus' }) })
    fireEvent.blur(about)
    fireEvent.click(screen.getByRole('tab', { name: 'Access' }))
    fireEvent.click(screen.getByRole('button', { name: 'shell' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Read' }))
    await waitFor(() => { expect(commands.setAccess).toHaveBeenCalledWith('scout', 'shell', 'read') })
    fireEvent.click(screen.getByRole('tab', { name: 'Autonomy' }))
    fireEvent.click(screen.getByText('Ask for sensitive actions'))
    await waitFor(() => { expect(commands.setAutonomy).toHaveBeenCalledWith('scout', 'ask') })
    fireEvent.click(screen.getByText('Workspace default'))
    await waitFor(() => { expect(commands.setAutonomy).toHaveBeenLastCalledWith('scout', null) })
    fireEvent.click(screen.getByRole('tab', { name: 'Allowances' }))
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }))
    await waitFor(() => { expect(commands.revokeAllowance).toHaveBeenCalledWith('al1') })
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
    await waitFor(() => { expect(commands.activity).toHaveBeenCalledWith('scout', undefined) })
  })

  it('edits duties, and shows empty access and allowances', async () => {
    const commands = controller()
    peek('scout', commands)
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Duties' }))
    fireEvent.click(screen.getByRole('switch', { name: 'On' }))
    await waitFor(() => { expect(commands.updateAgent).toHaveBeenCalledWith('scout', { duties: [{ id: 'd1', text: 'Weekly brief', cadence: 'weekly', on: false }] }) })
    fireEvent.change(screen.getByPlaceholderText('What this duty does'), { target: { value: 'Daily scan' } })
    fireEvent.click(screen.getByRole('button', { name: 'Duties' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Monthly' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add duty' }))
    await waitFor(() => { expect(commands.updateAgent).toHaveBeenCalledTimes(2) })
    fireEvent.click(screen.getByRole('button', { name: 'Remove duty' }))
    await waitFor(() => { expect(commands.updateAgent).toHaveBeenLastCalledWith('scout', { duties: [] }) })
    cleanup()
    peek('relay', commands)
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Duties' }))
    expect(screen.getAllByText('No duties yet.')).toHaveLength(2)
    fireEvent.click(screen.getByRole('tab', { name: 'Access' }))
    expect(screen.getByText('This agent holds no plugin access yet.')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Allowances' }))
    expect(screen.getByText(/No active allowances/)).toBeTruthy()
  })
})
