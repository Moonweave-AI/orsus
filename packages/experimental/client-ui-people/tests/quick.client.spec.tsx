/* oxlint-disable @stylistic/max-len -- one-line fixtures */
// @vitest-environment jsdom
/* oxlint-disable typescript/unbound-method -- fake controller methods are vi.fn() spies */
/** New role, New team, and Invite dialogs, and the waiting state of agents on the chart. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InviteDialog, QuickDialog } from '../src/client/Dialogs.tsx'
import { Org } from '../src/client/Org.tsx'
import type { OrgModel } from '../src/client/controller.ts'
import { applied, controller, model, people, roles, t, teams, useModelOf } from './support.client.tsx'

afterEach(cleanup)
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { clearTimeout(id) })
  Object.defineProperty(Element.prototype, 'setPointerCapture', { value: () => undefined, configurable: true })
})

const active = people.filter(person => person.status === 'active')

describe('QuickDialog', () => {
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
    fireEvent.keyDown(nameInput, { key: 'Enter' })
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

  it('creates a team with and without a coordinator and stays open on a refusal', async () => {
    const refuse = vi.fn(async () => ({ ok: false as const, key: 'reason.team.name-taken' as const }))
    const commands = controller({ createTeam: refuse })
    const onClose = vi.fn()
    const onDone = vi.fn()
    render(<QuickDialog t={t} kind="team" teams={teams} roles={roles} people={active} commands={commands} onClose={onClose} onDone={onDone} />)
    fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'Care' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create team/ }))
    await waitFor(() => { expect(onDone).toHaveBeenCalled() })
    expect(refuse).toHaveBeenCalledWith({ name: 'Care' })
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
  it('validates the addresses, invites each one, and shows the temporary passwords once', async () => {
    const commands = controller()
    const onDone = vi.fn()
    const onClose = vi.fn()
    render(<InviteDialog t={t} known={new Set(['yuki@acme.co'])} commands={commands} onClose={onClose} onDone={onDone} />)
    fireEvent.click(screen.getByRole('button', { name: /^Create invites/ }))
    expect(screen.getByText('Required')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'nope' } })
    expect(screen.getByText('Not a valid email: nope')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'Yuki@acme.co' } })
    expect(screen.getByText('Already invited: Yuki@acme.co')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@b.co, c@d.co' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create invites/ }))
    expect(await screen.findByText('pw-1', { selector: 'code' }, { timeout: 2000 }).catch(() => screen.getAllByText('pw-1'))).toBeTruthy()
    expect(commands.invite).toHaveBeenCalledTimes(2)
    expect(screen.getAllByText(/@/).length).toBeGreaterThan(1)
    expect(onDone).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getAllByRole('button', { name: 'Done' })[0]!)
    expect(onClose).toHaveBeenCalled()
  })

  it('reports a refusal, keeps the dialog on the form, and keeps invites made before it', async () => {
    const invite = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: { id: 'x' } })
      .mockResolvedValueOnce({ ok: false, key: 'reason.pending' })
    const onDone = vi.fn()
    render(<InviteDialog t={t} known={new Set()} commands={controller({ invite })} onClose={vi.fn()} onDone={onDone} />)
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@b.co c@d.co' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create invites/ }))
    await waitFor(() => { expect(onDone).toHaveBeenCalledTimes(2) })
    expect(onDone.mock.calls[0]![0]).toEqual({ ok: false, key: 'reason.pending' })
    expect(screen.getAllByRole('button', { name: 'Done' }).length).toBeGreaterThan(0)
  })

  it('shows the form again when the first invitation is refused', async () => {
    const invite = vi.fn(async () => ({ ok: false as const, key: 'reason.generic' as const }))
    const onDone = vi.fn()
    render(<InviteDialog t={t} known={new Set()} commands={controller({ invite })} onClose={vi.fn()} onDone={onDone} />)
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@b.co' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create invites/ }))
    await waitFor(() => { expect(onDone).toHaveBeenCalledTimes(1) })
    expect(screen.getByRole('button', { name: /^Create invites/ })).toBeTruthy()
  })
})

describe('Org waiting state and New menu', () => {
  const waiting: OrgModel = {
    ...model,
    people: model.people.map(person => person.id === 'scout' ? { ...person, waiting: [{ id: 'i1', title: 'Deploy the site', at: Date.now() - 5 * 60000 }, { id: 'i2', title: 'Old question', at: Date.now() - 3 * 3600000 }] } : person.id === 'relay' ? { ...person, waiting: [{ id: 'i3', title: 'Which inbox?', at: Date.now() - 2 * 86400000 }] } : person),
  }
  const page = (commands = controller(), openPeek = vi.fn()) => ({ commands, openPeek, ...render(<Org t={t} useModel={useModelOf(waiting)} commands={commands} openPeek={openPeek} />) })

  it('labels agents that wait on a human and lists each waiting item with its answerer', () => {
    const { openPeek } = page()
    expect(screen.getAllByText('Waiting on you').length).toBeGreaterThanOrEqual(2)
    fireEvent.click(screen.getByRole('button', { name: /3 waiting on owners/ }))
    const row = screen.getByText('Scout → Yuki Lin: Deploy the site').closest('button')!
    expect(within(row).getByText('5 min ago')).toBeTruthy()
    expect(screen.getByText('3 h ago')).toBeTruthy()
    expect(screen.getByText(/Relay.*Which inbox\?/)).toBeTruthy()
    expect(screen.getByText('2 d ago')).toBeTruthy()
    fireEvent.click(row)
    expect(openPeek).toHaveBeenCalledWith('scout')
  })

  it('omits the banner when nothing waits', () => {
    render(<Org t={t} useModel={useModelOf(model)} commands={controller()} openPeek={vi.fn()} />)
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
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@b.co' } })
    fireEvent.click(screen.getByRole('button', { name: /^Create invites/ }))
    expect(await screen.findByText('Invites created')).toBeTruthy()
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
