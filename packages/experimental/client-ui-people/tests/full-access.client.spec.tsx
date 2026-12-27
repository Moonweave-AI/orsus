// @vitest-environment jsdom
/* oxlint-disable typescript/unbound-method -- fake controller methods are vi.fn() spies */
/** Full access acknowledgement in the New agent dialog and the agent profile. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NewAgentDialog } from '../src/client/Dialogs.tsx'
import { raisesToFullAccess } from '../src/client/full-access.tsx'
import { AgentProfile } from '../src/client/Profile.tsx'
import type { PersonEntity } from '../src/client/types.ts'
import { controller, people, roles, t } from './support.client.tsx'

/** A button name with or without the keyboard hint the Button appends to it. */
const hinted = (label: string) => new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s*Ctrl\\+Enter|\\s*N)?$`)

afterEach(cleanup)

const relay = people.find(person => person.id === 'relay')!
const catalog = [{ id: 'p/sonnet', label: 'p/sonnet', provider: 'p' }] as const

function acknowledge(title: string, button: 'Choose Full access' | 'Cancel'): void {
  const dialog = screen.getByRole('dialog', { name: title })
  if (button === 'Choose Full access') {
    expect(within(dialog).getByRole('button', { name: button }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'I understand the risks and want to continue' }))
  }
  fireEvent.click(within(dialog).getByRole('button', { name: button }))
  expect(screen.queryByRole('dialog', { name: title })).toBeNull()
}

function profile(agent: PersonEntity, defaultAutonomy: 'ask' | 'auto' | 'full' = 'auto') {
  const commands = controller()
  render(<AgentProfile t={t} worksAlone={undefined} agent={agent} people={people} allowances={[]} commands={commands} defaultAutonomy={defaultAutonomy} initialTab="permissions" onClose={vi.fn()} onDone={vi.fn()} />)
  return commands
}

const selected = (label: string): boolean => screen.getByText(label).closest('[role="button"]')?.getAttribute('data-selected') === 'true'

describe('raisesToFullAccess', () => {
  it('compares effective modes, with null following the workspace default', () => {
    expect(raisesToFullAccess('full', ['ask', 'auto'], 'auto')).toBe(true)
    expect(raisesToFullAccess(null, ['ask'], 'full')).toBe(true)
    expect(raisesToFullAccess('full', ['ask', null], 'full')).toBe(false)
    expect(raisesToFullAccess('full', ['full'], 'ask')).toBe(false)
    expect(raisesToFullAccess('ask', ['full'], 'full')).toBe(false)
  })
})

describe('NewAgentDialog Full access', () => {
  it('keeps the previous mode on cancel and lowers without asking', async () => {
    const commands = controller()
    render(<NewAgentDialog t={t} roles={roles} modelOptions={catalog} defaultModel="p/sonnet" commands={commands} onClose={vi.fn()} onDone={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'More settings' }))
    const mode = screen.getByRole('button', { name: 'Permission mode' })
    expect(mode.textContent).toContain('Approve for me')
    fireEvent.click(mode)
    fireEvent.click(await screen.findByRole('option', { name: /Full access/ }))
    expect(screen.getByRole('dialog', { name: 'Give the new agent Full access?' }).textContent).toContain('Once created, all of this agent’s work will run without approval prompts')
    acknowledge('Give the new agent Full access?', 'Cancel')
    expect(mode.textContent).toContain('Approve for me')
    expect(screen.getByRole('dialog', { name: 'New agent' })).toBeTruthy()

    fireEvent.click(mode)
    fireEvent.click(await screen.findByRole('option', { name: /Full access/ }))
    acknowledge('Give the new agent Full access?', 'Choose Full access')
    expect(mode.textContent).toContain('Full access')
    fireEvent.click(mode)
    fireEvent.click(await screen.findByRole('option', { name: /Ask for approval/ }))
    expect(screen.queryByRole('dialog', { name: 'Give the new agent Full access?' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Echo' } })
    fireEvent.click(screen.getByRole('button', { name: hinted('Create') }))
    await waitFor(() => { expect(commands.createAgent).toHaveBeenCalledWith(expect.objectContaining({ name: 'Echo', autonomy: 'ask' })) })
  })
})

describe('AgentProfile Full access', () => {
  it('asks before Full access enters the draft and saves it once acknowledged', async () => {
    const commands = profile({ ...relay, autonomy: 'ask' })
    expect(selected('Ask for approval')).toBe(true)
    fireEvent.click(screen.getByText('Full access'))
    expect(screen.getByRole('dialog', { name: 'Give Relay Full access?' }).textContent).toContain('After you save, all of Relay’s work will run without approval prompts')
    acknowledge('Give Relay Full access?', 'Cancel')
    expect(selected('Ask for approval')).toBe(true)
    expect(screen.getByText('All changes synced')).toBeTruthy()

    fireEvent.click(screen.getByText('Full access'))
    acknowledge('Give Relay Full access?', 'Choose Full access')
    expect(selected('Full access')).toBe(true)
    expect(commands.saveAgentProfile).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: hinted('Save changes') }))
    await waitFor(() => { expect(commands.saveAgentProfile).toHaveBeenCalledWith({ id: 'relay', autonomy: 'full' }) })
  })

  it('names the agent by its recorded name while the draft name is blank', () => {
    profile({ ...relay, autonomy: 'ask' })
    const title = screen.getByRole('textbox', { name: 'Rename agent' })
    fireEvent.focus(title)
    if (title instanceof HTMLInputElement) fireEvent.change(title, { target: { value: '  ' } })
    else { title.textContent = '  '; fireEvent.input(title) }
    fireEvent.blur(title)
    fireEvent.click(screen.getByText('Full access'))
    expect(screen.getByRole('dialog', { name: 'Give Relay Full access?' })).toBeTruthy()
  })

  it('does not ask again for an agent that already has Full access', async () => {
    const commands = profile({ ...relay, autonomy: 'full' })
    fireEvent.click(screen.getByText('Ask for approval'))
    fireEvent.click(screen.getByText('Full access'))
    expect(screen.queryByRole('dialog', { name: 'Give Relay Full access?' })).toBeNull()
    expect(selected('Full access')).toBe(true)
    fireEvent.click(screen.getByText('Approve for me'))
    fireEvent.click(screen.getByRole('button', { name: hinted('Save changes') }))
    await waitFor(() => { expect(commands.saveAgentProfile).toHaveBeenCalledWith({ id: 'relay', autonomy: 'auto' }) })
  })

  it('asks before an agent follows a Full access workspace default', async () => {
    const commands = profile({ ...relay, autonomy: 'ask' }, 'full')
    fireEvent.click(screen.getByRole('button', { name: 'Use workspace default' }))
    acknowledge('Give Relay Full access?', 'Choose Full access')
    expect(screen.getByText('Following workspace default (Full access)')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: hinted('Save changes') }))
    await waitFor(() => { expect(commands.saveAgentProfile).toHaveBeenCalledWith({ id: 'relay', autonomy: null }) })
    cleanup()

    profile({ ...relay, autonomy: null }, 'full')
    fireEvent.click(screen.getByText('Full access'))
    expect(screen.queryByRole('dialog', { name: 'Give Relay Full access?' })).toBeNull()
  })
})
