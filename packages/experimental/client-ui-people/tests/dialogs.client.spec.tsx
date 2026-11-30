// @vitest-environment jsdom
/* oxlint-disable typescript/unbound-method -- fake controller methods are vi.fn() spies */
/** New agent, Retire, Restore, and Delete permanently dialogs. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NewAgentDialog, PurgeDialog, RestoreDialog, RetireDialog } from '../src/client/Dialogs.tsx'
import { applied, controller, people, roles, t } from './support.client.tsx'

afterEach(cleanup)

const scout = people.find(person => person.id === 'scout')!
const relay = people.find(person => person.id === 'relay')!
const pixel = people.find(person => person.id === 'pixel')!

describe('NewAgentDialog', () => {
  it('requires a name and a model before it asks the Host', () => {
    const commands = controller()
    render(<NewAgentDialog t={t} roles={roles} model="" commands={commands} onClose={vi.fn()} onDone={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    expect(commands.createAgent).not.toHaveBeenCalled()
    expect(screen.getAllByText('Required')).toHaveLength(2)
  })

  it('creates an agent with its fields and closes after a success', async () => {
    const commands = controller()
    const onDone = vi.fn()
    const onClose = vi.fn()
    render(<NewAgentDialog t={t} roles={roles} model="p/sonnet" commands={commands} onClose={onClose} onDone={onDone} />)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  Echo ' } })
    fireEvent.change(screen.getByLabelText('About', { exact: false }), { target: { value: 'Listens' } })
    fireEvent.click(screen.getByRole('button', { name: 'Role' }))
    fireEvent.click(await screen.findByRole('option', { name: /Release captain/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Autonomy' }))
    fireEvent.click(await screen.findByRole('option', { name: /Full autonomy/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => { expect(onClose).toHaveBeenCalled() })
    expect(commands.createAgent).toHaveBeenCalledWith({ name: 'Echo', model: 'p/sonnet', about: 'Listens', duties: [], roleId: 'r-release', autonomy: 'full' })
    expect(onDone).toHaveBeenCalledWith(applied, 'Echo')
  })

  it('stays open when the Host refuses', async () => {
    const commands = controller({ createAgent: vi.fn(async () => ({ ok: false, key: 'reason.generic' })) })
    const onClose = vi.fn()
    const onDone = vi.fn()
    render(<NewAgentDialog t={t} roles={[]} model="p/x" commands={commands} onClose={onClose} onDone={onDone} />)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => { expect(onDone).toHaveBeenCalled() })
    expect(onClose).not.toHaveBeenCalled()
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
    expect(screen.getByText(/Full autonomy; 1 plugin\(s\) writable, 1 read-only/)).toBeTruthy()
    expect(screen.getByText(/1 duty\(ies\)/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await waitFor(() => { expect(commands.restore).toHaveBeenCalledWith('scout') })
    cleanup()
    render(<RestoreDialog t={t} agent={relay} commands={commands} onClose={onClose} onDone={vi.fn()} />)
    expect(screen.getByText(/Ask for sensitive actions; 0 plugin/)).toBeTruthy()
  })

  it('deletes a retired agent permanently', async () => {
    const commands = controller()
    const onDone = vi.fn()
    render(<PurgeDialog t={t} agent={pixel} commands={commands} onClose={vi.fn()} onDone={onDone} />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }))
    await waitFor(() => { expect(commands.purge).toHaveBeenCalledWith('pixel') })
    expect(onDone).toHaveBeenCalledWith(applied, 'Pixel')
  })
})
