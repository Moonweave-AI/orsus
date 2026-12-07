/* oxlint-disable @stylistic/max-len -- one-line fixtures */
// @vitest-environment jsdom
/* oxlint-disable typescript/unbound-method -- fake controller methods are vi.fn() spies */
/** Side peek of a person, an agent, and a vacant role, with the agent profile it opens. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

  it('shows an agent with its profile, duties, and permission mode source', async () => {
    peek('scout')
    expect(screen.getByText('p/sonnet')).toBeTruthy()
    expect(screen.getByText('Checks prices')).toBeTruthy()
    expect(screen.getByText('Weekly brief')).toBeTruthy()
    expect(screen.getByText('Full access')).toBeTruthy()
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
    const dlg = await screen.findByRole('dialog')
    const about = await screen.findByLabelText('About', { exact: false })
    fireEvent.change(about, { target: { value: 'New about' } })
    fireEvent.blur(about)
    await waitFor(() => { expect(commands.updateAgent).toHaveBeenCalledWith('scout', { about: 'New about' }) })
    fireEvent.click(screen.getByRole('button', { name: 'Model' }))
    fireEvent.click(await screen.findByRole('option', { name: 'p/opus' }))
    await waitFor(() => { expect(commands.updateAgent).toHaveBeenCalledWith('scout', { model: 'p/opus' }) })
    fireEvent.blur(about)
    // Per-agent plugin matrix and allowances tabs are removed in favor of the unified 3-mode Permission mode selector.
    expect(screen.queryByRole('tab', { name: 'Access' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Allowances' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Permission mode' }))
    fireEvent.click(screen.getByText('Ask for approval'))
    await waitFor(() => { expect(commands.setAutonomy).toHaveBeenCalledWith('scout', 'ask') })
    fireEvent.click(screen.getByText('Approve for me'))
    await waitFor(() => { expect(commands.setAutonomy).toHaveBeenCalledWith('scout', 'auto') })
    fireEvent.click(screen.getAllByText('Full access').at(-1)!)
    await waitFor(() => { expect(commands.setAutonomy).toHaveBeenLastCalledWith('scout', 'full') })
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }))
    await waitFor(() => { expect(commands.activity).toHaveBeenCalledWith('scout', undefined) })
    expect(dlg).toBeTruthy()
  })

  it('edits duties and shows only the 3 unified permission mode options', async () => {
    const commands = controller()
    peek('scout', commands)
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    const dlg = await screen.findByRole('dialog')
    fireEvent.click(await screen.findByRole('tab', { name: 'Duties' }))
    fireEvent.click(screen.getAllByRole('switch', { name: 'On' }).at(-1)!)
    await waitFor(() => { expect(commands.updateAgent).toHaveBeenCalledWith('scout', { duties: [{ id: 'd1', text: 'Weekly brief', cadence: 'weekly', on: false }] }) })
    fireEvent.change(screen.getAllByPlaceholderText('What this duty does').at(-1)!, { target: { value: 'Daily scan' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Duties' }).at(-1)!)
    fireEvent.click(await screen.findByRole('option', { name: 'Monthly' }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Add duty' }).at(-1)!)
    await waitFor(() => { expect(commands.updateAgent).toHaveBeenCalledTimes(2) })
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove duty' }).at(-1)!)
    await waitFor(() => { expect(commands.updateAgent).toHaveBeenLastCalledWith('scout', { duties: [] }) })
    expect(dlg).toBeTruthy()
    cleanup()
    peek('relay', commands)
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Duties' }))
    expect(screen.getAllByText('No duties yet.')).toHaveLength(2)
    fireEvent.click(screen.getByRole('tab', { name: 'Permission mode' }))
    expect(screen.getAllByText('Ask for approval').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Approve for me').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Full access').length).toBeGreaterThan(0)
    expect(screen.queryByText('Workspace default')).toBeNull()
    expect(screen.getByText(/Customize/)).toBeTruthy()
    expect(screen.queryByRole('tab', { name: 'Allowances' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('tab', { name: 'Permission mode' })).toBeNull()
  })

  it('covers paused agents, missing team, unassigned active human, vacant role description, toast dismiss, and profile fallbacks', async () => {
    const commands = controller()
    const extraModel = {
      ...model,
      people: [
        ...model.people,
        { rev: 1, id: 'sam' as never, kind: 'human' as const, name: 'Sam', status: 'active' as const },
        { rev: 1, id: 'paused-bot' as never, kind: 'agent' as const, name: 'PausedBot', status: 'active' as const, roleId: 'r-orphan', paused: true, perms: { web: 'ask' as const }, duties: [{ id: 'd1', text: 'First', cadence: 'daily', on: true }, { id: 'd2', text: 'Second', cadence: 'weekly', on: false }] },
      ],
      roles: [
        ...model.roles.map(r => r.id === 'r-release' ? { ...r, desc: 'Ships releases' } : r),
        { rev: 1, id: 'r-orphan' as never, name: 'Orphan', team: 'no-team', desc: '', holder: 'paused-bot' },
      ],
    }
    peek('sam', commands, extraModel)
    expect(screen.getByText('Sam')).toBeTruthy()
    cleanup()
    peek('role:r-release', commands, extraModel)
    expect(screen.getByText('Ships releases')).toBeTruthy()
    cleanup()
    peek('paused-bot', commands, extraModel)
    expect(screen.getByText('Paused')).toBeTruthy()
    expect(screen.getByText('Orphan ·')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    const about = await screen.findByLabelText('About', { exact: false })
    fireEvent.blur(about)
    expect(commands.updateAgent).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('tab', { name: 'Permission mode' }))
    expect(screen.getAllByText('Approve for me').length).toBeGreaterThan(0)
    expect(screen.queryByText('Workspace default')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Duties' }))
    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getAllByRole('switch', { name: 'On' }).at(-2)!)
      await act(async () => { await Promise.resolve() })
      expect(commands.updateAgent).toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(10_000) })
    } finally {
      vi.useRealTimers()
    }
  })

  it('never renders raw @moonweaveai/cantilune-* strings and shows only the 3 unified permission modes without per-plugin toggles', async () => {
    const commands = controller()
    const rawPermsModel = {
      ...model,
      people: model.people.map(person => person.id === 'scout'
        ? {
          ...person,
          perms: {
            '@moonweaveai/cantilune-tool-fs': 'write' as const,
            '@moonweaveai/cantilune-tool-bash': 'ask' as const,
            '@moonweaveai/cantilune-tool-custom-analytics': 'read' as const,
          },
        }
        : person),
    }
    peek('scout', commands, rawPermsModel)
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Permission mode' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).not.toContain('@moonweaveai/cantilune-')
    expect(screen.queryByRole('tab', { name: 'Access' })).toBeNull()
    expect(screen.getAllByText('Ask for approval').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Approve for me').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Full access').length).toBeGreaterThan(0)
    expect(screen.queryByRole('group', { name: 'Bash' })).toBeNull()
  })

  it('commits rename on blur (never per keystroke) and edits avatar and role in AgentProfile', async () => {
    const commands = controller()
    peek('scout', commands)
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    const titleInput = await screen.findByLabelText('Rename agent')
    fireEvent.change(titleInput, { target: { value: 'Scout X' } })
    expect(commands.renameAgent).not.toHaveBeenCalled()
    fireEvent.blur(titleInput)
    await waitFor(() => { expect(commands.renameAgent).toHaveBeenCalledTimes(1) })
    expect(commands.renameAgent).toHaveBeenCalledWith('scout', 'Scout X')

    fireEvent.click(screen.getByRole('button', { name: 'Crown' }))
    await waitFor(() => {
      const crownAvatar: unknown = expect.stringMatching(/^crown:/)
      expect(commands.updateAgent).toHaveBeenCalledWith('scout', expect.objectContaining({ avatar: crownAvatar }))
    })

    fireEvent.click(screen.getByRole('button', { name: 'Role' }))
    fireEvent.click(await screen.findByRole('option', { name: /Release captain/ }))
    await waitFor(() => {
      expect(commands.updateAgent).toHaveBeenCalledWith('scout', { roleId: 'r-release' })
    })
  })

  it('offers Delete permanently in active agent More menu and Danger Zone Deactivate/Delete in AgentProfile', async () => {
    const commands = controller()
    peek('scout', commands)
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    expect(screen.getByRole('menuitem', { name: 'Delete permanently…' })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete permanently…' }))
    expect(await screen.findByText('Delete Scout permanently?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    expect(await screen.findByText('Danger zone')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Deactivate' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText('Delete Scout permanently?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }))
    await waitFor(() => { expect(commands.purge).toHaveBeenCalledWith('scout', true) })
  })
})
