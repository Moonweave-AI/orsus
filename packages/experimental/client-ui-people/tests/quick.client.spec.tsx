// @vitest-environment jsdom
/* oxlint-disable typescript/unbound-method -- fake controller methods are vi.fn() spies */
/** New role, New team, and Invite dialogs, and the waiting state of agents on the chart. */
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InviteDialog, QuickDialog } from '../src/client/Dialogs.tsx'
import { Org } from '../src/client/Org.tsx'
import type { OrgModel } from '../src/client/controller.ts'
import { applied, controller, model, people, roles, t, teams, detailText, useModelOf, useSwitchOfferedOf } from './support.client.tsx'

afterEach(() => {
  cleanup()
  kit.clearAgentActivity('scout')
  kit.clearAgentActivity('relay')
})
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { clearTimeout(id) })
  Object.defineProperty(Element.prototype, 'setPointerCapture', { value: () => undefined, configurable: true })
})

const active = people.filter(person => person.status === 'active')

describe('QuickDialog', () => {
  it('names the signed-in person as coordinator once the people load behind the open dialog', async () => {
    const commands = controller()
    const self = { ...active[0]!, self: true }
    const dialog = (known: typeof active) => (
      <QuickDialog t={t} kind="team" teams={teams} roles={roles} people={known} commands={commands} onClose={vi.fn()} onDone={vi.fn()} />
    )
    render(dialog([])).rerender(dialog([self]))
    fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'Care' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create team/ }))
    await waitFor(() => { expect(commands.createTeam).toHaveBeenCalledWith({ name: 'Care', owner: self.id }) })
  })

  it('creates a role in the chosen team and closes after a success', async () => {
    const commands = controller()
    const onClose = vi.fn()
    const onDone = vi.fn()
    render(<QuickDialog t={t} kind="role" teams={teams} roles={roles} people={active} defaultTeam="growth" commands={commands} onClose={onClose} onDone={onDone} />)
    const nameInput = screen.getByLabelText('Role name')
    fireEvent.keyDown(nameInput, { key: 'a' })
    fireEvent.keyDown(nameInput, { key: 'Enter', metaKey: true })
    fireEvent.keyDown(nameInput, { key: 'Enter', ctrlKey: true })
    expect(commands.createRole).not.toHaveBeenCalled()
    fireEvent.change(nameInput, { target: { value: ' Scribe ' } })
    fireEvent.change(screen.getByLabelText('Role description', { exact: false }), { target: { value: 'Writes' } })
    fireEvent.keyDown(nameInput, { key: 'Enter', metaKey: true })
    await waitFor(() => { expect(onClose).toHaveBeenCalled() })
    expect(commands.createRole).toHaveBeenCalledWith({ name: 'Scribe', team: 'growth', desc: 'Writes' })
    expect(onDone).toHaveBeenCalledWith(applied, 'Scribe')
  })

  it('rejects an empty or duplicate role name before asking the Host', () => {
    const commands = controller()
    render(<QuickDialog t={t} kind="role" teams={teams} roles={roles} people={active} commands={commands} onClose={vi.fn()} onDone={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /^Create role/ }))
    expect(screen.getByText('Required')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Role name'), { target: { value: 'designer' } })
    expect(screen.getByText('This team already has a role with that name')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Create role/ }))
    expect(commands.createRole).not.toHaveBeenCalled()
  })

  it('creates the new team first when the role names one', async () => {
    const commands = controller({ createTeam: vi.fn(async () => ({ ok: true as const, value: 'care' })) })
    render(<QuickDialog t={t} kind="role" teams={teams} roles={roles} people={active} commands={commands} onClose={vi.fn()} onDone={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Role name'), { target: { value: 'Scribe' } })
    fireEvent.click(screen.getByRole('button', { name: 'Team' }))
    fireEvent.click(await screen.findByRole('option', { name: '+ Create team…' }))
    fireEvent.change(screen.getByLabelText('New team name'), { target: { value: ' Care ' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create role/ }))
    await waitFor(() => { expect(commands.createRole).toHaveBeenCalledWith({ name: 'Scribe', team: 'care' }) })
    expect(commands.createTeam).toHaveBeenCalledWith({ name: 'Care' })
  })

  it('keeps the typed team name when Enter confirms an input-method candidate, then creates on a plain Enter', async () => {
    const commands = controller()
    const onClose = vi.fn()
    render(<QuickDialog t={t} kind="team" teams={teams} roles={roles} people={active} commands={commands} onClose={onClose} onDone={vi.fn()} />)
    const nameInput = screen.getByLabelText<HTMLInputElement>('Team name')
    fireEvent.change(nameInput, { target: { value: 'Care' } })
    fireEvent.keyDown(nameInput, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(nameInput, { key: 'Enter', keyCode: 229 })
    expect(commands.createTeam).not.toHaveBeenCalled()
    expect(nameInput.value).toBe('Care')
    fireEvent.keyDown(nameInput, { key: 'Enter' })
    await waitFor(() => { expect(onClose).toHaveBeenCalled() })
    expect(commands.createTeam).toHaveBeenCalledWith(expect.objectContaining({ name: 'Care' }))
  })

  it('creates a team with and without a coordinator and stays open on a refusal', async () => {
    const refuse = vi.fn(async () => ({ ok: false as const, key: 'reason.team.name-taken' as const }))
    const commands = controller({ createTeam: refuse })
    const onClose = vi.fn()
    const onDone = vi.fn()
    render(<QuickDialog t={t} kind="team" teams={teams} roles={roles} people={active} commands={commands} onClose={onClose} onDone={onDone} />)
    fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'Care' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create team/ }))
    await waitFor(() => { expect(onDone).toHaveBeenCalled() })
    expect(refuse).toHaveBeenCalledWith(active.some(person => person.self === true) ? { name: 'Care', owner: active.find(person => person.self === true)!.id } : { name: 'Care' })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'product' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create team/ }))
    expect(screen.getByText('A team with that name already exists')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'Care' } })
    fireEvent.click(screen.getByRole('button', { name: 'Coordinator' }))
    fireEvent.click(await screen.findByRole('option', { name: /Yuki Lin/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Create team/ }))
    await waitFor(() => { expect(refuse).toHaveBeenLastCalledWith({ name: 'Care', owner: 'yuki' }) })
  })

  it('allows creating a role immediately even when no teams exist yet (auto-assigned to Default team)', async () => {
    const commands = controller()
    const onClose = vi.fn()
    const onDone = vi.fn()
    render(<QuickDialog t={t} kind="role" teams={[]} roles={[]} people={active} commands={commands} onClose={onClose} onDone={onDone} />)
    expect(screen.getByText('Default')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Role name'), { target: { value: 'Scribe' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create role/ }))
    await waitFor(() => { expect(onClose).toHaveBeenCalled() })
    expect(commands.createRole).toHaveBeenCalledWith({ name: 'Scribe' })
    expect(onDone).toHaveBeenCalledWith(applied, 'Scribe')
  })

  it('auto-selects the isDefault team when opening New role without an explicit defaultTeam', async () => {
    const commands = controller()
    const onClose = vi.fn()
    const teamsWithDefault = [
      { ...teams[0]!, id: teams[0]!.id, isDefault: false },
      { ...teams[1]!, id: teams[1]!.id, isDefault: true },
    ]
    render(<QuickDialog t={t} kind="role" teams={teamsWithDefault} roles={roles} people={active} commands={commands} onClose={onClose} onDone={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Role name'), { target: { value: 'Analyst' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create role/ }))
    await waitFor(() => { expect(onClose).toHaveBeenCalled() })
    expect(commands.createRole).toHaveBeenCalledWith({ name: 'Analyst', team: 'growth' })
  })
})

describe('InviteDialog', () => {
  it('validates the addresses, invites each one or an open link with the chosen Space role, and shows the invite links', async () => {
    const commands = controller()
    const onDone = vi.fn()
    const onClose = vi.fn()
    const view = render(<InviteDialog t={t} known={new Set(['yuki@acme.co'])} commands={commands} onClose={onClose} onDone={onDone} />)
    fireEvent.change(screen.getByLabelText('Email (optional)'), { target: { value: 'nope' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create invite link/ }))
    expect(screen.getByText('Not a valid email: nope')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Email (optional)'), { target: { value: 'Yuki@acme.co' } })
    expect(screen.getByText('Already invited: Yuki@acme.co')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Email (optional)'), { target: { value: 'a@b.co, A@b.co' } })
    expect(screen.getByText('Already invited: A@b.co')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Email (optional)'), { target: { value: 'a@b.co, c@d.co' } })
    fireEvent.click(screen.getByRole('button', { name: 'Space role' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Guest' }))
    fireEvent.click(screen.getByRole('button', { name: /^Create invite link/ }))
    expect(await screen.findAllByText(/\/#\/join\/tok-1/)).toHaveLength(2)
    expect(commands.invite).toHaveBeenNthCalledWith(1, 'a@b.co', 'guest')
    expect(commands.invite).toHaveBeenNthCalledWith(2, 'c@d.co', 'guest')
    expect(screen.getAllByText(/@/).length).toBeGreaterThan(1)
    expect(onDone).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getAllByRole('button', { name: 'Done' })[0]!)
    expect(onClose).toHaveBeenCalled()

    // Blank email generates a single-use open invite link.
    view.unmount()
    const openCommands = controller()
    render(<InviteDialog t={t} known={new Set()} commands={openCommands} onClose={vi.fn()} onDone={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /^Create invite link/ }))
    expect(await screen.findByText('One-time invite link')).toBeTruthy()
    expect(openCommands.invite).toHaveBeenCalledWith(undefined, 'member')
  })

  it('reports a refusal, keeps the dialog on the form, and keeps invites made before it', async () => {
    const invite = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: { id: 'x', inviteToken: 'tok-x' } })
      .mockResolvedValueOnce({ ok: false, key: 'reason.pending' })
    const onDone = vi.fn()
    render(<InviteDialog t={t} known={new Set()} commands={controller({ invite })} onClose={vi.fn()} onDone={onDone} />)
    fireEvent.change(screen.getByLabelText('Email (optional)'), { target: { value: 'a@b.co c@d.co' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create invite link/ }))
    await waitFor(() => { expect(onDone).toHaveBeenCalledTimes(2) })
    expect(onDone.mock.calls[0]![0]).toEqual({ ok: false, key: 'reason.pending' })
    expect(screen.getAllByRole('button', { name: 'Done' }).length).toBeGreaterThan(0)
  })

  it('shows the form again when the first invitation is refused', async () => {
    const invite = vi.fn(async () => ({ ok: false as const, key: 'reason.generic' as const }))
    const onDone = vi.fn()
    render(<InviteDialog t={t} known={new Set()} commands={controller({ invite })} onClose={vi.fn()} onDone={onDone} />)
    fireEvent.change(screen.getByLabelText('Email (optional)'), { target: { value: 'a@b.co' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create invite link/ }))
    await waitFor(() => { expect(onDone).toHaveBeenCalledTimes(1) })
    expect(screen.getByRole('button', { name: /^Create invite link/ })).toBeTruthy()
  })
})

describe('Org waiting state and New menu', () => {
  const waiting: OrgModel = {
    ...model,
    people: model.people.map(person => person.id === 'scout' ? { ...person, waiting: [{ id: 'i1', title: 'Deploy the site', at: Date.now() - 5 * 60000 }, { id: 'i2', title: 'Old question', at: Date.now() - 3 * 3600000 }] } : person.id === 'relay' ? { ...person, waiting: [{ id: 'i3', title: 'Which inbox?', at: Date.now() - 2 * 86400000 }] } : person),
  }
  const page = (commands = controller()) => ({ commands, ...render(<Org
    t={t} useSwitchOffered={useSwitchOfferedOf()} useModel={useModelOf(waiting)} commands={commands} />) })

  it('labels agents that wait on a human and lists each waiting item without assigning unassigned agents to unrelated coordinators', () => {
    page()
    act(() => {
      kit.setAgentActivity('scout', 'approval')
      kit.setAgentActivity('relay', 'approval')
    })
    expect(screen.getAllByText('Waiting on you').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('2 waiting')).toBeTruthy()
    expect(screen.queryByText('3 waiting')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /3 waiting on owners/ }))
    const row = screen.getByText('Scout → Yuki Lin: Deploy the site').closest('button')!
    expect(within(row).getByText('5 min ago')).toBeTruthy()
    expect(screen.getByText('3 h ago')).toBeTruthy()
    expect(screen.getByText('Relay: Which inbox?')).toBeTruthy()
    expect(screen.queryByText(/Relay → Yuki Lin/)).toBeNull()
    expect(screen.getByText('2 d ago')).toBeTruthy()
    fireEvent.click(row)
    expect(detailText()).toContain('Scout')
  })

  it('omits the banner when nothing waits', () => {
    render(<Org
      t={t} useSwitchOffered={useSwitchOfferedOf()} useModel={useModelOf(model)} commands={controller()} />)
    expect(screen.queryByText(/waiting on owners/)).toBeNull()
    expect(screen.getAllByText('Idle').length).toBeGreaterThan(0)
  })

  it('opens the role, team, and invite dialogs from New and reports what was created', async () => {
    const commands = controller()
    page(commands)
    const open = async (entry: string): Promise<void> => {
      fireEvent.click(screen.getByRole('button', { name: 'New' }))
      fireEvent.click(await screen.findByRole('menuitem', { name: entry }))
    }
    await open('Role')
    fireEvent.change(screen.getByLabelText('Role name'), { target: { value: 'Scribe' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create role/ }))
    expect(await screen.findByText('Created role Scribe')).toBeTruthy()
    await open('Team')
    fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'Care' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create team/ }))
    expect(await screen.findByText('Created team Care')).toBeTruthy()
    await open('Invite people')
    fireEvent.change(screen.getByLabelText('Email (optional)'), { target: { value: 'a@b.co' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create invite link/ }))
    expect(await screen.findByText('Invites created')).toBeTruthy()
    expect(commands.invite).toHaveBeenCalledWith('a@b.co', 'member')
    expect(commands.createRole).toHaveBeenCalledWith({ name: 'Scribe', team: 'product' })
  })

  it('starts the role dialog in the filtered team', async () => {
    const commands = controller()
    page(commands)
    fireEvent.click(screen.getByRole('button', { name: 'All teams' }))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Growth' }))
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Role' }))
    fireEvent.change(screen.getByLabelText('Role name'), { target: { value: 'Scribe' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create role/ }))
    await waitFor(() => { expect(commands.createRole).toHaveBeenCalledWith({ name: 'Scribe', team: 'growth' }) })
  })
})

describe('InviteDialog with a removed address', () => {
  const removed = new Map([['kai@acme.co', { id: 'p9', name: 'Kai' }]])

  it('offers to restore the person instead of inviting, then keeps the other addresses', async () => {
    const restoreMember = vi.fn(async () => ({ ok: true as const, value: 'p9' }))
    const commands = controller({ restoreMember })
    const onRestored = vi.fn()
    render(<InviteDialog t={t} known={new Set()} removed={removed} commands={commands} onClose={vi.fn()} onDone={vi.fn()}
      onRestored={onRestored} />)
    fireEvent.change(screen.getByLabelText('Email (optional)'), { target: { value: 'Kai@acme.co, new@acme.co' } })
    expect(screen.getByRole('button', { name: /^Create invite link/ }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Restore Kai' }))
    await waitFor(() => { expect(onRestored).toHaveBeenCalledWith({ ok: true, value: 'p9' }, 'Kai') })
    expect(restoreMember).toHaveBeenCalledWith('p9')
    expect(commands.invite).not.toHaveBeenCalled()
    expect(screen.getByLabelText<HTMLInputElement>('Email (optional)').value).toBe('new@acme.co')
  })

  it('says nothing about the address without the list an inviter gets', () => {
    render(<InviteDialog t={t} known={new Set()} commands={controller()} onClose={vi.fn()} onDone={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Email (optional)'), { target: { value: 'kai@acme.co' } })
    expect(screen.queryByText(/Kai/)).toBeNull()
  })
})

describe('Org invite of a removed address', () => {
  const renderOrgForRole = (spaceRole: 'owner' | 'admin' | 'member'): void => {
    const people: OrgModel['people'] = [
      ...model.people.map(person => person.id === 'yuki'
        ? { ...person, self: true, spaceRole }
        : person.id === 'ming'
          ? { ...person, spaceRole: 'member' as const }
          : person),
      { ...model.people[1]!, id: 'kai' as typeof model.people[number]['id'], name: 'Kai', status: 'removed', email: 'kai@acme.co' },
    ]
    render(<Org t={t} useSwitchOffered={useSwitchOfferedOf()} useModel={useModelOf({ ...model, people })} commands={controller()} />)
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
  }

  it('offers Invite people and restore to managers, while reserving Admin invitations and Space role changes to Space owners', async () => {
    renderOrgForRole('owner')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Invite people' }))
    fireEvent.change(screen.getByLabelText('Email (optional)'), { target: { value: 'kai@acme.co' } })
    expect(screen.getByRole('button', { name: 'Restore Kai' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Space role' }))
    expect(await screen.findByRole('option', { name: 'Admin' })).toBeTruthy()
    cleanup()

    renderOrgForRole('admin')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Invite people' }))
    fireEvent.click(screen.getByRole('button', { name: 'Space role' }))
    expect(await screen.findByRole('option', { name: 'Member' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'Admin' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Roster' }))
    expect(screen.queryByRole('button', { name: 'Space role' })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Remove' }).length).toBeGreaterThan(0)
    cleanup()

    renderOrgForRole('member')
    expect(await screen.findByRole('menuitem', { name: 'Agent' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'Invite people' })).toBeNull()
  })
})
