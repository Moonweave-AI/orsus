// @vitest-environment jsdom
/* oxlint-disable typescript/unbound-method -- fake controller methods are vi.fn() spies */
/** New agent, Retire, Restore, and Delete permanently dialogs. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import { NewAgentDialog, PurgeDialog, RestoreDialog, RetireDialog, TeamEditDialog } from '../src/client/Dialogs.tsx'
import { applied, controller, people, roles, t, teams } from './support.client.tsx'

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
    const createBtn = screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement
    expect(createBtn.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Configure Model Provider…' }))
    expect(onClose).toHaveBeenCalled()
    expect(openModelSettings).toHaveBeenCalled()
    cleanup()
    render(<NewAgentDialog t={t} roles={roles} modelOptions={catalog} defaultModel="p/sonnet" commands={commands} onClose={vi.fn()} onDone={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    expect(commands.createAgent).not.toHaveBeenCalled()
    expect(screen.getByText('Required')).toBeTruthy()
  })

  it('creates an agent with its fields and closes after a success', async () => {
    const commands = controller()
    const onDone = vi.fn()
    const onClose = vi.fn()
    render(<NewAgentDialog t={t} roles={roles} modelOptions={catalog} defaultModel="p/sonnet" commands={commands} onClose={onClose} onDone={onDone} />)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  Echo ' } })
    fireEvent.change(screen.getByLabelText('About', { exact: false }), { target: { value: 'Listens' } })
    fireEvent.click(screen.getByRole('button', { name: 'Role' }))
    fireEvent.click(await screen.findByRole('option', { name: /Release captain/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Permission mode' }))
    fireEvent.click(await screen.findByRole('option', { name: /Full access/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => { expect(onClose).toHaveBeenCalled() })
    expect(commands.createAgent).toHaveBeenCalledWith({ name: 'Echo', model: 'p/sonnet', about: 'Listens', duties: [], roleId: 'r-release', autonomy: 'full' })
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
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => { expect(onDone).toHaveBeenCalledTimes(1) })
    expect(screen.getByRole('alert').textContent).toBe('Plugin not grantable on this Host')
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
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
    fireEvent.change(screen.getByLabelText('Persona', { exact: false }), { target: { value: 'Respond concisely.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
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
    expect(screen.getByText(/Full access; 1 plugin\(s\) writable, 1 read-only/)).toBeTruthy()
    expect(screen.getByText(/1 duty\(ies\)/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await waitFor(() => { expect(commands.restore).toHaveBeenCalledWith('scout') })
    cleanup()
    render(<RestoreDialog t={t} agent={relay} commands={commands} onClose={onClose} onDone={vi.fn()} />)
    expect(screen.getByText(/Approve for me; 0 plugin/)).toBeTruthy()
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
    expect(screen.getByText(/Ask for approval; 0 plugin/)).toBeTruthy()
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
    fireEvent.click(screen.getByRole('button', { name: 'Save team' }))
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
