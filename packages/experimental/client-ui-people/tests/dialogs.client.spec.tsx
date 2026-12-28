// @vitest-environment jsdom
/* oxlint-disable typescript/unbound-method -- fake controller methods are vi.fn() spies */
/** New agent, Retire, Restore, and Delete permanently dialogs. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { NewAgentDialog, PurgeDialog, RestoreDialog, RetireDialog, RoleDialog, TeamEditDialog, TeamsDialog, QuickDialog } from '../src/client/Dialogs.tsx'
import { applied, controller, people, roles, t, teams } from './support.client.tsx'

/** A button name with or without the keyboard hint the Button appends to it. */
const hinted = (label: string) => new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s*Ctrl\\+Enter|\\s*N)?$`)

afterEach(cleanup)

const scout = people.find(person => person.id === 'scout')!
const relay = people.find(person => person.id === 'relay')!
const pixel = people.find(person => person.id === 'pixel')!

describe('NewAgentDialog', () => {
  const catalog = [
    { id: 'p/sonnet', label: 'p/sonnet', provider: 'p' },
    { id: 'p/opus', label: 'p/opus', provider: 'p' },
  ] as const

  it('requires a name before asking the Host and disables submit when no models are configured', () => {
    const commands = controller()
    const openModelSettings = vi.fn()
    const onClose = vi.fn()
    render(
      <NewAgentDialog
        t={t}
        roles={roles}
        modelOptions={[]}
        openModelSettings={openModelSettings}
        commands={commands}
        onClose={onClose}
        onDone={vi.fn()}
      />,
    )
    expect(screen.queryByText(/Execution engine/i)).toBeNull()
    const createBtn = screen.getByRole('button', { name: hinted('Create') }) as HTMLButtonElement
    expect(createBtn.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Configure Model Provider…' }))
    expect(onClose).toHaveBeenCalled()
    expect(openModelSettings).toHaveBeenCalled()
    cleanup()
    render(<NewAgentDialog t={t} roles={roles} modelOptions={catalog} defaultModel="p/sonnet" commands={commands} onClose={vi.fn()} onDone={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: hinted('Create') }))
    expect(commands.createAgent).not.toHaveBeenCalled()
    expect(screen.getByText('Required')).toBeTruthy()
  })

  it('opens with focus on the name field below the avatar picker and returns focus to its opener', async () => {
    const opener = document.createElement('button')
    opener.textContent = 'New'
    document.body.append(opener)
    opener.focus()
    const view = render(<NewAgentDialog t={t} roles={roles} modelOptions={catalog} defaultModel="p/sonnet" commands={controller()} onClose={vi.fn()} onDone={vi.fn()} />)
    const name = screen.getByRole('textbox', { name: 'Name' })
    await waitFor(() => { expect(document.activeElement).toBe(name) })
    const picker = document.querySelector('[data-avatar-tab]')
    expect(picker).not.toBeNull()
    expect(name.compareDocumentPosition(picker!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
    view.unmount()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  it('creates an agent with its fields and previewed automatic look, then closes after a success', async () => {
    const commands = controller()
    const onDone = vi.fn()
    const onClose = vi.fn()
    render(<NewAgentDialog t={t} roles={roles} modelOptions={catalog} defaultModel="p/sonnet" commands={commands} onClose={onClose} onDone={onDone} />)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  Echo ' } })
    fireEvent.change(screen.getByLabelText('About', { exact: false }), { target: { value: 'Listens' } })
    fireEvent.click(screen.getByRole('button', { name: 'More settings' }))
    fireEvent.click(screen.getByRole('button', { name: 'Role' }))
    fireEvent.click(await screen.findByRole('option', { name: /Release captain/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Permission mode' }))
    fireEvent.click(await screen.findByRole('option', { name: /Full access/ }))
    const confirmation = screen.getByRole('dialog', { name: 'Give the new agent Full access?' })
    fireEvent.click(within(confirmation).getByRole('checkbox', { name: 'I understand the risks and want to continue' }))
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Choose Full access' }))
    fireEvent.click(screen.getByRole('button', { name: hinted('Create') }))
    await waitFor(() => { expect(onClose).toHaveBeenCalled() })
    const autoLook = kit.botLook('Echo', 'dark')
    expect(commands.createAgent).toHaveBeenCalledWith({
      name: 'Echo', model: 'p/sonnet', about: 'Listens', avatar: kit.encodeBotAvatar(autoLook.shapeId, autoLook.colorId), roleId: 'r-release', autonomy: 'full',
    })
    expect(onDone).toHaveBeenCalledWith(applied, 'Echo')
  })

  it('stays open with an inline danger error banner when the Host refuses', async () => {
    const commands = controller({
      createAgent: vi.fn()
        .mockResolvedValueOnce({ ok: false, key: 'reason.error.resident-profile/invalid-agent', message: 'Plugin not grantable on this Host' })
        .mockResolvedValueOnce({ ok: false, key: 'reason.error.resident-profile/agent-limit' }),
    })
    const onClose = vi.fn()
    const onDone = vi.fn()
    render(<NewAgentDialog t={t} roles={[]} modelOptions={catalog} defaultModel="p/sonnet" commands={commands} onClose={onClose} onDone={onDone} />)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } })
    fireEvent.click(screen.getByRole('button', { name: hinted('Create') }))
    await waitFor(() => { expect(onDone).toHaveBeenCalledTimes(1) })
    expect(screen.getByRole('alert').textContent).toContain('Plugin not grantable on this Host')
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: hinted('Create') }))
    await waitFor(() => { expect(onDone).toHaveBeenCalledTimes(2) })
    expect(screen.getByRole('alert').textContent).toBe(t('reason.error.resident-profile/agent-limit'))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('calls refreshModels whenever NewAgentDialog mounts', () => {
    const refreshModels = vi.fn(async () => {})
    const commands = controller({ refreshModels })
    render(<NewAgentDialog t={t} roles={roles} modelOptions={catalog} defaultModel="p/sonnet" commands={commands} onClose={vi.fn()} onDone={vi.fn()} />)
    expect(refreshModels).toHaveBeenCalledOnce()
  })

  it('passes custom bot silhouette, color, and persona instructions when chosen', async () => {
    const commands = controller()
    const onClose = vi.fn()
    render(<NewAgentDialog t={t} roles={roles} modelOptions={catalog} defaultModel="p/sonnet" commands={commands} onClose={onClose} onDone={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Comet' } })
    fireEvent.click(screen.getByRole('tab', { name: 'Classic (10)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Crown' }))
    fireEvent.click(screen.getByRole('button', { name: 'Coral' }))
    fireEvent.click(screen.getByRole('button', { name: 'More settings' }))
    fireEvent.change(screen.getByLabelText('Persona', { exact: false }), { target: { value: 'Respond concisely.' } })
    fireEvent.click(screen.getByRole('button', { name: hinted('Create') }))
    await waitFor(() => { expect(onClose).toHaveBeenCalled() })
    expect(commands.createAgent).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Comet',
      avatar: 'crown:coral',
      prompt: 'Respond concisely.',
    }))
  })

  it('discards unsaved avatar changes on cancel and syncs persisted avatar across remounts and renames', async () => {
    const commands = controller()
    const onClose = vi.fn()
    render(<NewAgentDialog t={t} roles={roles} modelOptions={catalog} defaultModel="p/sonnet" commands={commands} onClose={onClose} onDone={vi.fn()} />)
    fireEvent.click(screen.getByRole('tab', { name: 'Classic (10)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Crown' }))
    fireEvent.click(screen.getByRole('button', { name: 'Coral' }))
    fireEvent.click(screen.getByRole('button', { name: 'State preview' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Thinking' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(commands.createAgent).not.toHaveBeenCalled()
    cleanup()

    const { container, unmount } = render(<kit.PersonAvatar kind="agent" id="comet-persist" name="Comet" size={32} />)
    expect(container.querySelector('[data-tinted="true"]')).toBeNull()
    unmount()

    await act(async () => {
      kit.syncAgentLooks([{ id: 'comet-persist', avatar: 'crown:coral' }])
      await Promise.resolve()
    })
    const remounted = render(<kit.PersonAvatar kind="agent" id="comet-persist" name="Comet Renamed" size={32} />)
    expect(remounted.container.querySelector('[data-tinted="true"]')).not.toBeNull()
    kit.setAgentLook('comet-persist', undefined)
  })
})

describe('RetireDialog', () => {
  it('retires with the chosen receiver', async () => {
    const commands = controller()
    const onDone = vi.fn()
    const onClose = vi.fn()
    render(<RetireDialog t={t} agent={scout} receivers={people.filter(person => person.kind === 'human')} commands={commands} onClose={onClose} onDone={onDone} />)
    expect(screen.getByText('Retire Scout?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Hand over to' }))
    fireEvent.click(await screen.findByRole('option', { name: /Ming/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Retire' }))
    await waitFor(() => { expect(onClose).toHaveBeenCalled() })
    expect(commands.retire).toHaveBeenCalledWith('scout', 'ming', false)
    expect(onDone).toHaveBeenCalledWith(applied, 'Scout')
  })

  it('lists what the agent still holds and retries with force', async () => {
    const retire = vi.fn()
      .mockResolvedValueOnce({ ok: false, key: 'reason.in-use', bindings: ['Role Researcher', 'Goal Q4'] })
      .mockResolvedValueOnce(applied)
    const onClose = vi.fn()
    render(<RetireDialog t={t} agent={scout} receivers={[]} commands={controller({ retire })} onClose={onClose} onDone={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Retire' }))
    expect(await screen.findByText('Goal Q4')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop and retire' }))
    await waitFor(() => { expect(onClose).toHaveBeenCalled() })
    expect(retire).toHaveBeenLastCalledWith('scout', null, true)
  })
})

describe('RestoreDialog and PurgeDialog', () => {
  it('states what returns and restores', async () => {
    const commands = controller()
    const onClose = vi.fn()
    render(<RestoreDialog t={t} agent={{ ...scout, status: 'retired' }} commands={commands} onClose={onClose} onDone={vi.fn()} />)
    expect(screen.getByText(/Full access; plugins: 1 writable, 1 read-only/)).toBeTruthy()
    expect(screen.getByText(/Persona, model and what it does on its own/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await waitFor(() => { expect(commands.restore).toHaveBeenCalledWith('scout') })
    cleanup()
    render(<RestoreDialog t={t} agent={relay} commands={commands} onClose={onClose} onDone={vi.fn()} />)
    expect(screen.getByText(/Approve for me; plugins: 0 writable/)).toBeTruthy()
  })

  it('deletes a retired or active agent permanently in one confirmed step with force: true', async () => {
    const commands = controller()
    const onDone = vi.fn()
    render(<PurgeDialog t={t} agent={pixel} commands={commands} onClose={vi.fn()} onDone={onDone} />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }))
    await waitFor(() => { expect(commands.purge).toHaveBeenCalledWith('pixel', true) })
    expect(onDone).toHaveBeenCalledWith(applied, 'Pixel')
  })

  it('shows workspace defaultAutonomy in RestoreDialog instead of hardcoded Approve for me', () => {
    render(<RestoreDialog t={t} agent={relay} defaultAutonomy="ask" commands={controller()} onClose={vi.fn()} onDone={vi.fn()} />)
    expect(screen.getByText(/Ask for approval; plugins: 0 writable/)).toBeTruthy()
  })
})

describe('RoleDialog and TeamsDialog', () => {
  const defaultTeam = { ...teams[0]!, name: '默认', isDefault: true, nameKey: 'team.default' } as const

  it('selects a role team by its localized label and saves the team id', async () => {
    const commands = controller()
    const role = roles[1]!
    render(<RoleDialog t={t} role={role} roles={roles} people={people} teams={[defaultTeam, teams[1]!]}
      commands={commands} onClose={vi.fn()} onDone={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Team' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Default' }))
    fireEvent.click(screen.getByRole('button', { name: hinted('Save role') }))
    await waitFor(() => {
      expect(commands.updateRole).toHaveBeenCalledWith(role.id, { name: role.name, desc: role.desc, team: defaultTeam.id })
    })
    expect(commands.assign).not.toHaveBeenCalled()
  })

  it('assigns the chosen holder and empties the role', async () => {
    const commands = controller()
    const role = roles[1]!
    render(
      <RoleDialog t={t} role={role} roles={roles} people={people} teams={teams} commands={commands} onClose={vi.fn()} onDone={vi.fn()} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Holder' }))
    fireEvent.click(await screen.findByRole('option', { name: role.holder === undefined ? 'Yuki Lin' : 'Vacant' }))
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    await waitFor(() => { expect(commands.assign).toHaveBeenCalledWith(role.id, role.holder === undefined ? 'yuki' : null) })
    expect(commands.updateRole).not.toHaveBeenCalled()
  })

  it('deletes a role only after the confirmation, and cancelling returns to the editor', async () => {
    const commands = controller()
    const onClose = vi.fn()
    render(
      <RoleDialog
        t={t} role={roles[1]!} roles={roles} people={people} teams={teams} commands={commands} onClose={onClose} onDone={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Delete…' }))
    expect(screen.getByRole('dialog', { name: 'Delete this role?' })).toBeTruthy()
    expect(commands.deleteRole).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete this role?' })).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog', { name: 'Delete this role?' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Delete…' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete role' })) })
    expect(commands.deleteRole).toHaveBeenCalledWith(roles[1]!.id)
    expect(onClose).toHaveBeenCalled()
  })

  it('saves a renamed role with a new holder, names the role the holder leaves, and keeps the holder when the edit is refused', async () => {
    const commands = controller({ updateRole: vi.fn(async () => ({ ok: false, key: 'reason.generic' })) })
    const onClose = vi.fn()
    const onDone = vi.fn()
    const role = { rev: 1, id: roles[2]!.id, team: 'product', name: 'Release captain', desc: '' }
    render(
      <RoleDialog t={t} role={role} roles={roles} people={people} teams={teams} commands={commands} onClose={onClose} onDone={onDone} />,
    )
    // Nothing changed yet, so the save shortcut does nothing.
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true })
    fireEvent.keyDown(window, { key: 'a', ctrlKey: true })
    expect(commands.updateRole).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Delete…' }))
    expect(screen.getAllByText('This role is vacant.').length).toBeGreaterThan(0)
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete this role?' })).getByRole('button', { name: 'Cancel' }))

    fireEvent.click(screen.getByRole('button', { name: 'Holder' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Ming' }))
    expect(screen.getByText(/Ming.*Designer/)).toBeTruthy()
    const title = screen.getByRole('textbox', { name: 'Role name' })
    const rename = (value: string): void => {
      fireEvent.focus(title)
      if (title instanceof HTMLInputElement || title instanceof HTMLTextAreaElement) fireEvent.change(title, { target: { value } })
      else { title.textContent = value; fireEvent.input(title) }
      fireEvent.blur(title)
    }
    rename(' ')
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    expect(screen.getByRole('alert')).toBeTruthy()
    rename('Designer')
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    expect(screen.getByRole('alert').textContent).toContain('already')
    rename('Release lead')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: hinted('Save role') })) })
    expect(commands.updateRole).toHaveBeenCalledWith(role.id, { name: 'Release lead', desc: '', team: 'product' })
    expect(commands.assign).not.toHaveBeenCalled()
    expect(onDone).toHaveBeenCalledOnce()
    expect(onClose).not.toHaveBeenCalled()
    cleanup()

    const moving = controller()
    render(<RoleDialog t={t} role={role} roles={roles} people={people} teams={teams} commands={moving} onClose={onClose} onDone={onDone} />)
    fireEvent.click(screen.getByRole('button', { name: 'Holder' }))
    fireEvent.click(await screen.findByRole('option', { name: 'Ming' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: hinted('Save role') })) })
    expect(moving.assign).toHaveBeenCalledWith(role.id, 'ming')
    expect(moving.updateRole).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('creates the new team first, then the role inside it, and stops when the team is refused', async () => {
    const onClose = vi.fn()
    const create = async (commands: ReturnType<typeof controller>): Promise<void> => {
      render(<QuickDialog t={t} kind="role" teams={teams} roles={roles} people={people} commands={commands} onClose={onClose} onDone={vi.fn()} />)
      fireEvent.change(screen.getByLabelText('Role name'), { target: { value: 'Analyst' } })
      fireEvent.click(screen.getByRole('button', { name: 'Team' }))
      fireEvent.click(await screen.findByRole('option', { name: 'Growth' }))
      fireEvent.click(screen.getByRole('button', { name: 'Team' }))
      fireEvent.click(await screen.findByRole('option', { name: /Create team/ }))
      fireEvent.change(screen.getByLabelText('New team name'), { target: { value: 'Ops' } })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: hinted('Create role') })) })
      cleanup()
    }
    const refused = controller({ createTeam: vi.fn(async () => ({ ok: false, key: 'reason.generic' })) })
    await create(refused)
    expect(refused.createRole).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    const made = controller({ createTeam: vi.fn(async () => ({ ok: true, value: 'ops' })) })
    await create(made)
    expect(made.createRole).toHaveBeenCalledWith({ name: 'Analyst', team: 'ops' })
    // A success that names no team id leaves the role in the picked team.
    const unnamed = controller()
    await create(unnamed)
    expect(unnamed.createRole).toHaveBeenCalledWith({ name: 'Analyst', team: 'growth' })
  })

  it('keeps the localized default name on no-op edits and uses it in team action reports', async () => {
    const commands = controller()
    const onDone = vi.fn()
    render(<TeamsDialog t={t} teams={[defaultTeam]} people={people} commands={commands}
      onClose={vi.fn()} onDone={onDone} />)
    const dialog = screen.getByRole('dialog', { name: 'Manage teams' })
    const name = within(dialog).getByRole('textbox', { name: 'Team name' })
    expect(name.textContent).toBe('Default')
    for (const next of ['   ', '默认', 'Default ']) {
      fireEvent.focus(name)
      name.textContent = next
      fireEvent.blur(name)
    }
    expect(commands.renameTeam).not.toHaveBeenCalled()
    fireEvent.focus(name)
    name.textContent = ' Platform '
    fireEvent.blur(name)
    await waitFor(() => { expect(onDone).toHaveBeenCalledWith(applied, 'Updated team Platform') })
    expect(commands.renameTeam).toHaveBeenCalledExactlyOnceWith(defaultTeam.id, 'Platform')

    fireEvent.click(within(dialog).getByRole('button', { name: 'Coordinator' }))
    fireEvent.click(await screen.findByRole('option', { name: /Ming/ }))
    await waitFor(() => { expect(onDone).toHaveBeenCalledWith(applied, 'Updated team Default') })
    expect(commands.setTeamOwner).toHaveBeenCalledWith(defaultTeam.id, 'ming')

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete team' }))
    await waitFor(() => { expect(onDone).toHaveBeenCalledWith(applied, 'Deleted team Default') })
    expect(commands.deleteTeam).toHaveBeenCalledWith(defaultTeam.id)
  })
})

describe('TeamEditDialog', () => {
  it('renames a team, picks coordinator via PersonPicker, and deletes with merge target', async () => {
    const commands = controller()
    const onClose = vi.fn()
    const onDone = vi.fn()
    render(
      <TeamEditDialog
        t={t}
        team={teams[0]!}
        teams={teams}
        roles={roles}
        people={people.filter(p => p.status === 'active')}
        commands={commands}
        onClose={onClose}
        onDone={onDone}
      />,
    )
    fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'Platform' } })
    fireEvent.click(screen.getByRole('button', { name: 'Coordinator' }))
    fireEvent.click(await screen.findByRole('option', { name: /Ming/ }))
    fireEvent.click(screen.getByRole('button', { name: hinted('Save team') }))
    await waitFor(() => { expect(onClose).toHaveBeenCalled() })
    expect(commands.renameTeam).toHaveBeenCalledWith('product', 'Platform')
    expect(commands.setTeamOwner).toHaveBeenCalledWith('product', 'ming')

    cleanup()
    const onDeleteClose = vi.fn()
    render(
      <TeamEditDialog
        t={t}
        team={teams[0]!}
        teams={teams}
        roles={roles}
        people={people.filter(p => p.status === 'active')}
        commands={commands}
        onClose={onDeleteClose}
        onDone={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Delete team' }))
    expect(await screen.findByText('Delete team “Product”?')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete team' }).at(-1)!)
    await waitFor(() => { expect(commands.deleteTeam).toHaveBeenCalledWith('product', 'growth') })
    expect(onDeleteClose).toHaveBeenCalled()
  })
})
