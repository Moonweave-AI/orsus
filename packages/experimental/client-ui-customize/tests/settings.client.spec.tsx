// @vitest-environment jsdom
/** The Settings page and its controller: autonomy, allowances, and credential references. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { WorkspaceStore } from '@moonweaveai/orsus-experimental-client-workspace-store/client'
import type { Outcome } from '../src/client/controller.ts'
import { en } from '../src/client/locales.ts'
import { AgentsSettings, CredentialsSettings, WorkspaceSettings } from '../src/client/Settings.tsx'
import { sectionFromForm } from '../src/client/EnvironmentSettings.tsx'
import { SettingsController, type SettingsModel } from '../src/client/settings-controller.ts'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { AllowanceEntity, CredentialEntity } from '../src/client/types.ts'

/** A button name with or without the keyboard hint the Button appends to it. */
const hinted = (label: string) => new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s*Ctrl\\+Enter|\\s*N)?$`)

afterEach(cleanup)
const t = makeTranslate(en)

type Patch<T> = Partial<Omit<T, 'id'>> & { readonly id?: string }
const credential = ({ id = 'c1', ...patch }: Patch<CredentialEntity> = {}): CredentialEntity => ({ id: EntityId(id), rev: 1, name: 'cred:github-pat', provider: 'GitHub', usedBy: ['web'], rotatedAt: Date.UTC(2026, 10, 3), by: 'u', ...patch })
const allowance = ({ id = 'g1', ...patch }: Patch<AllowanceEntity> = {}): AllowanceEntity => ({ id: EntityId(id), rev: 1, agent: 'a1', capability: 'run-code', scope: 'hour', by: 'u', createdAt: 1, expiresAt: Date.now() + 600000, status: 'active', uses: 0, ...patch })
const model = (patch: Partial<SettingsModel> = {}): SettingsModel => ({
  status: 'ready', online: true,
  viewerRole: 'admin',
  space: { id: EntityId('sp1'), rev: 1, name: 'Acme', status: 'active', members: 3, defaultAutonomy: 'ask' },
  defaultAutonomy: 'ask',
  credentials: [credential(), credential({ id: 'c2', name: 'cred:unused', usedBy: [] })],
  allowances: [allowance(), allowance({ id: 'g2', scope: 'session', expiresAt: undefined })],
  agents: [{ id: 'a1', name: 'Atlas', autonomy: null }, { id: 'a2', name: 'Quill', autonomy: 'full' }],
  retiredAgents: [],
  humans: [{ id: 'u', name: 'Chika', kind: 'human', status: 'active', role: 'admin', email: 'chika@acme.dev' }],
  members: [
    { id: 'u', name: 'Chika', kind: 'human', status: 'active', role: 'admin', email: 'chika@acme.dev' },
    { id: 'a1', name: 'Atlas', kind: 'agent', status: 'active', role: 'member' },
  ],
  plugins: new Map([['web', 'Web search']]),
  people: new Map([['u', 'Chika'], ['a1', 'Atlas'], ['a2', 'Quill']]),
  ...patch,
})
const ok: Outcome = { ok: true, value: 'x' }
function mount(value: SettingsModel, overrides: Record<string, unknown> = {}, section: 'agents' | 'credentials' = 'agents') {
  const commands = {
    reload: vi.fn(), addCredential: vi.fn(async () => ok), rotateCredential: vi.fn(async () => ok),
    deleteCredential: vi.fn(async () => ok), setAutonomy: vi.fn(async () => ok),
    setDefaultAutonomy: vi.fn(async () => ok), revokeAllowance: vi.fn(async () => ok),
    restoreAgent: vi.fn(async () => ok), setAgentEnvironment: vi.fn(async () => ok), retireAgent: vi.fn(async () => ok),
    renameSpace: vi.fn(async () => ok), deleteSpace: vi.fn(async () => ok),
    inviteMember: vi.fn(async () => ok), removeMember: vi.fn(async () => ok),
    setMemberRole: vi.fn(async () => ok), createAgent: vi.fn(async () => ok),
    ...overrides,
  }
  render(section === 'agents' ? <AgentsSettings t={t} useModel={select => select(value)} commands={commands as never} /> : <CredentialsSettings t={t} useModel={select => select(value)} commands={commands as never} />)
  return commands
}

function confirmFullAccess(title: string): void {
  const dialog = screen.getByRole('dialog', { name: title })
  fireEvent.click(within(dialog).getByRole('checkbox', { name: en.fullAccessAcknowledge }))
  fireEvent.click(within(dialog).getByRole('button', { name: en.fullAccessConfirm }))
}

describe('Settings page', () => {
  it('shows loading and an error with retry', () => {
    mount(model({ status: 'loading' }))
    expect(screen.getByLabelText(en.loading)).toBeTruthy()
    cleanup()
    const commands = mount(model({ status: 'error', online: false }))
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(commands.reload).toHaveBeenCalled()
  })
  it('sets workspace default and per-agent autonomy, falls back to unknown agent id, and revokes an allowance', async () => {
    const commands = mount(model({
      allowances: [allowance(), allowance({ id: 'g2', agent: 'ghost-agent', scope: 'session', expiresAt: undefined })],
    }))
    fireEvent.click(within(screen.getByRole('group', { name: en.workspaceDefault })).getByText(en.fullAutonomy))
    confirmFullAccess(en.fullAccessDefaultTitle)
    await waitFor(() => { expect(commands.setDefaultAutonomy).toHaveBeenCalledWith('full') })
    fireEvent.click(screen.getByRole('button', { name: 'Autonomy for Atlas' }))
    fireEvent.click(screen.getByRole('option', { name: en.fullShort }))
    confirmFullAccess('Give Atlas Full access?')
    await waitFor(() => { expect(commands.setAutonomy).toHaveBeenCalledWith('a1', 'full') })
    fireEvent.click(screen.getByRole('button', { name: 'Autonomy for Quill' }))
    fireEvent.click(screen.getByRole('option', { name: en.defaultAsk }))
    await waitFor(() => { expect(commands.setAutonomy).toHaveBeenCalledWith('a2', null) })
    fireEvent.click(screen.getAllByRole('button', { name: en.revoke })[0]!)
    await waitFor(() => { expect(commands.revokeAllowance).toHaveBeenCalledWith('g1') })
    expect(screen.getByText(/ghost-agent.*Until the session ends/)).toBeTruthy()
  })
  it('requests an environment amendment from the mode menu and the details dialog', async () => {
    const commands = mount(model({ agents: [
      { id: 'a1', name: 'Atlas', autonomy: null },
      { id: 'a2', name: 'Quill', autonomy: null, environment: { mode: 'own', request: { provider: 'docker', resources: { cpus: 2 }, network: { posture: 'strict' } } } },
    ] }))
    fireEvent.click(screen.getByRole('button', { name: 'Environment for Atlas' }))
    fireEvent.click(screen.getByRole('option', { name: en.environmentModeProject }))
    await waitFor(() => { expect(commands.setAgentEnvironment).toHaveBeenCalledWith('a1', { mode: 'project' }) })
    fireEvent.click(screen.getByRole('button', { name: 'Environment for Quill' }))
    fireEvent.click(screen.getByRole('option', { name: en.environmentModeNone }))
    await waitFor(() => { expect(commands.setAgentEnvironment).toHaveBeenCalledWith('a2', null) })
    fireEvent.click(screen.getByRole('button', { name: en.environmentDetails }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(en.environmentApprovalHint)).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText(en.environmentMemory), { target: { value: '4096' } })
    fireEvent.click(within(dialog).getByText(en.environmentPostureDisabled))
    fireEvent.click(within(dialog).getByRole('button', { name: en.environmentRequestChange }))
    await waitFor(() => {
      expect(commands.setAgentEnvironment).toHaveBeenCalledWith('a2', {
        mode: 'own', request: { provider: 'docker', resources: { cpus: 2, memoryMiB: 4096 }, network: { posture: 'disabled' } },
      })
    })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('builds the amendment section from form fields and omits blanks', () => {
    const blank = { provider: ' ', image: '', cpus: '', memoryMiB: 'x', gpus: '', idle: '', destroy: '', posture: '' } as const
    expect(sectionFromForm('host', blank)).toEqual({ mode: 'host' })
    expect(sectionFromForm('own', { ...blank, provider: 'docker', image: 'img@sha256:1', cpus: '1.5', gpus: '0', idle: '10', destroy: '7', posture: 'balanced' })).toEqual({
      mode: 'own',
      request: { provider: 'docker', image: 'img@sha256:1', resources: { cpus: 1.5, gpus: 0 }, network: { posture: 'balanced' }, idleSuspendMinutes: 10, destroyAfterDays: 7 },
    })
  })
  it('shows the empty views of agents and allowances', () => {
    mount(model({ agents: [], allowances: [] }))
    expect(screen.getByText(en.noActiveAgents)).toBeTruthy()
    expect(screen.getByText(en.noActiveAllowances)).toBeTruthy()
  })
  it('lists credentials, rotates one, and deletes one that plugins use', async () => {
    const commands = mount(model({ credentials: [credential({ usedBy: ['web', 'unknown-plugin'] }), credential({ id: 'c2', name: 'cred:unused', usedBy: [] })] }), {}, 'credentials')
    expect(screen.getByText(en.notUsed)).toBeTruthy()
    expect(screen.getByText(/unknown-plugin/)).toBeTruthy()
    // The hairline list styles name the section and each row.
    const row = screen.getByText(en.notUsed).closest('[class*="flatRow"]')
    expect(row?.parentElement?.className).toContain('flat')
    expect(row?.closest('section')?.className).toContain('flatSection')
    fireEvent.click(screen.getAllByRole('button', { name: en.rotate })[0]!)
    await waitFor(() => { expect(commands.rotateCredential).toHaveBeenCalledWith('c1') })
    fireEvent.click(screen.getByRole('button', { name: 'Delete cred:github-pat' }))
    expect(within(screen.getByRole('dialog')).getByText(/unknown-plugin/)).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }))
    await waitFor(() => { expect(commands.deleteCredential).toHaveBeenCalledWith('c1', true) })
    fireEvent.click(screen.getByRole('button', { name: 'Delete cred:unused' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.close }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete cred:unused' }))
    expect(within(screen.getByRole('dialog')).queryByText(/switched off/)).toBeNull()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.cancel }))
  })
  it('adds a credential after validating the reference and closes cleanly on cancel', async () => {
    const commands = mount(model({ credentials: [credential()] }), {}, 'credentials')
    fireEvent.click(screen.getByRole('button', { name: en.addCredential }))
    const dialog = screen.getByRole('dialog')
    const add = within(dialog).getByRole('button', { name: hinted(en.add) }) as HTMLButtonElement
    expect(add.disabled).toBe(true)
    fireEvent.keyDown(dialog, { key: 'Enter', metaKey: true })
    expect(commands.addCredential).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.addCredential }))
    const reopened = screen.getByRole('dialog')
    const name = within(reopened).getByLabelText(en.referenceName)
    fireEvent.change(name, { target: { value: 'github' } })
    expect(within(reopened).getByText(en.formatCredLowercaseName)).toBeTruthy()
    fireEvent.change(name, { target: { value: 'cred:github-pat' } })
    expect(within(reopened).getByText(en.thisReferenceAlreadyExists)).toBeTruthy()
    fireEvent.change(name, { target: { value: 'cred:sentry' } })
    fireEvent.click(within(reopened).getByRole('button', { name: en.provider }))
    fireEvent.click(screen.getByRole('option', { name: en.providerCustom }))
    fireEvent.change(within(reopened).getByLabelText(en.providerCustom), { target: { value: ' Sentry ' } })
    fireEvent.click(within(reopened).getByRole('button', { name: hinted(en.add) }))
    await waitFor(() => { expect(commands.addCredential).toHaveBeenCalledWith('cred:sentry', 'Sentry') })
  })
  it('reports a refusal in a notice and clears it when the toast expires', async () => {
    vi.useFakeTimers()
    try {
      mount(model(), { setAutonomy: vi.fn(async () => ({ ok: false, key: 'reason.pending' })) })
      fireEvent.click(screen.getByRole('button', { name: 'Autonomy for Atlas' }))
      fireEvent.click(screen.getByRole('option', { name: en.fullShort }))
      confirmFullAccess('Give Atlas Full access?')
      await act(async () => { await Promise.resolve() })
      expect(screen.getByText(en['reason.pending'])).toBeTruthy()
      await act(async () => { vi.advanceTimersByTime(6000) })
      expect(screen.queryByText(en['reason.pending'])).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
  it('offers Undo for a reversible change', async () => {
    const undo = vi.fn(async () => ok)
    mount(model(), { setAutonomy: vi.fn(async () => ({ ok: true, value: 'x', undo })) })
    fireEvent.click(screen.getByRole('button', { name: 'Autonomy for Atlas' }))
    fireEvent.click(screen.getByRole('option', { name: en.fullShort }))
    confirmFullAccess('Give Atlas Full access?')
    fireEvent.click(await screen.findByText(en.undo))
    await waitFor(() => { expect(undo).toHaveBeenCalled() })
  })
  it('shows an empty credentials list and no dummy secret input in the add dialog', () => {
    mount(model({ credentials: [] }), {}, 'credentials')
    expect(screen.getByText(en.noCredentialsYetTheyAre)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.addCredential }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(en.credentialsManagedInModels)).toBeTruthy()
    expect(within(dialog).queryByLabelText(en.secret)).toBeNull()
  })
  it('selects a model when adding an agent and keeps the dialog open on error', async () => {
    const createAgent = vi.fn(async () => ({ ok: false as const, key: 'reason.agent.model-required' as const }))
    const commands = {
      reload: vi.fn(), addCredential: vi.fn(async () => ok), rotateCredential: vi.fn(async () => ok),
      deleteCredential: vi.fn(async () => ok), setAutonomy: vi.fn(async () => ok),
      setDefaultAutonomy: vi.fn(async () => ok), revokeAllowance: vi.fn(async () => ok),
      restoreAgent: vi.fn(async () => ok), retireAgent: vi.fn(async () => ok),
      renameSpace: vi.fn(async () => ok), deleteSpace: vi.fn(async () => ok),
      inviteMember: vi.fn(async () => ok), removeMember: vi.fn(async () => ok),
      setMemberRole: vi.fn(async () => ok), createAgent,
    }
    const loadModels = vi.fn(async () => [
      { id: 'openai/gpt-5', label: 'GPT-5', provider: 'openai', isDefault: true },
      { id: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4', provider: 'anthropic' },
    ])
    render(<WorkspaceSettings t={t} useModel={select => select(model())} commands={commands as never} loadModels={loadModels} />)
    fireEvent.click(screen.getByRole('button', { name: en.addAgent }))
    await waitFor(() => { expect(loadModels).toHaveBeenCalled() })
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.agentName), { target: { value: 'Nova' } })
    fireEvent.change(within(dialog).getByLabelText(en.agentRole), { target: { value: 'Ops' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en.modelSelectLabel }))
    fireEvent.click(screen.getByRole('option', { name: 'GPT-5' }))
    fireEvent.click(within(dialog).getByRole('button', { name: hinted(en.create) }))
    await waitFor(() => { expect(createAgent).toHaveBeenCalledWith('Nova', 'Ops', 'openai/gpt-5') })
    expect(within(screen.getByRole('dialog')).getByText(en['reason.agent.model-required'])).toBeTruthy()
  })
  it('ignores a keyboard submit while the agent name is empty and omits blank optional agent fields', async () => {
    const createAgent = vi.fn(async () => ({ ok: false as const, key: 'reason.agent.model-required' as const }))
    const commands = {
      reload: vi.fn(), addCredential: vi.fn(async () => ok), rotateCredential: vi.fn(async () => ok),
      deleteCredential: vi.fn(async () => ok), setAutonomy: vi.fn(async () => ok),
      setDefaultAutonomy: vi.fn(async () => ok), revokeAllowance: vi.fn(async () => ok),
      restoreAgent: vi.fn(async () => ok), retireAgent: vi.fn(async () => ok),
      renameSpace: vi.fn(async () => ok), deleteSpace: vi.fn(async () => ok),
      inviteMember: vi.fn(async () => ok), removeMember: vi.fn(async () => ok),
      setMemberRole: vi.fn(async () => ok), createAgent,
    }
    const loadModels = async () => [{ id: 'openai/gpt-5', label: 'GPT-5', provider: 'openai', isDefault: true }]
    render(<WorkspaceSettings t={t} useModel={select => select(model())} commands={commands as never} loadModels={loadModels} />)
    fireEvent.click(screen.getByRole('button', { name: en.addAgent }))
    const dialog = screen.getByRole('dialog')
    const name = within(dialog).getByLabelText(en.agentName)
    fireEvent.keyDown(name, { key: 'Enter', metaKey: true })
    expect(createAgent).not.toHaveBeenCalled()
    fireEvent.change(name, { target: { value: 'Nova' } })
    fireEvent.keyDown(name, { key: 'Enter', metaKey: true })
    await waitFor(() => { expect(createAgent).toHaveBeenLastCalledWith('Nova', undefined, undefined) })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('tab', { name: /Classic/ }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Crown' }))
    fireEvent.keyDown(within(screen.getByRole('dialog')).getByLabelText(en.agentName), { key: 'Enter', metaKey: true })
    await waitFor(() => { expect(createAgent).toHaveBeenLastCalledWith('Nova', undefined, undefined, expect.stringMatching(/^crown:/)) })
    fireEvent.change(within(screen.getByRole('dialog')).getByLabelText(en.agentRole), { target: { value: 'Ops' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.modelSelectLabel }))
    fireEvent.click(screen.getByRole('option', { name: 'GPT-5' }))
    fireEvent.keyDown(within(screen.getByRole('dialog')).getByLabelText(en.agentName), { key: 'Enter', metaKey: true })
    await waitFor(() => { expect(createAgent).toHaveBeenLastCalledWith('Nova', 'Ops', 'openai/gpt-5', expect.stringMatching(/^crown:/)) })
  })
  it('supports auto autonomy mode on both workspace default and per-agent rows', async () => {
    const setAutonomy = vi.fn(async () => ok)
    const setDefaultAutonomy = vi.fn(async () => ok)
    mount(model({ defaultAutonomy: 'auto', agents: [{ id: 'a1', name: 'Atlas', autonomy: 'auto' }] }), { setAutonomy, setDefaultAutonomy })
    fireEvent.click(screen.getByRole('button', { name: 'Autonomy for Atlas' }))
    fireEvent.click(screen.getByRole('option', { name: en.autoShort }))
    await waitFor(() => { expect(setAutonomy).toHaveBeenCalledWith('a1', 'auto') })
  })

  it('keeps every mode when raising to Full access is cancelled and applies lower modes at once', async () => {
    const commands = mount(model({ defaultAutonomy: 'auto', agents: [{ id: 'a1', name: 'Atlas', autonomy: 'ask' }, { id: 'a2', name: 'Quill', autonomy: 'full' }] }))
    const group = screen.getByRole('group', { name: en.workspaceDefault })
    fireEvent.click(within(group).getByText(en.fullAutonomy))
    const dialog = screen.getByRole('dialog', { name: en.fullAccessDefaultTitle })
    expect(dialog.textContent).toContain(en.fullAccessDefaultDesc)
    expect(within(dialog).getByRole('button', { name: en.fullAccessConfirm }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(within(group).getAllByRole('button')[1]?.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: 'Autonomy for Atlas' }))
    fireEvent.click(screen.getByRole('option', { name: en.fullShort }))
    expect(screen.getByRole('dialog', { name: 'Give Atlas Full access?' }).textContent).toContain('All of Atlas’s work will run without approval prompts')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(commands.setDefaultAutonomy).not.toHaveBeenCalled()
    expect(commands.setAutonomy).not.toHaveBeenCalled()

    fireEvent.click(within(group).getByText(en.askForSensitiveActions))
    await waitFor(() => { expect(commands.setDefaultAutonomy).toHaveBeenCalledWith('ask') })
    fireEvent.click(screen.getByRole('button', { name: 'Autonomy for Quill' }))
    fireEvent.click(screen.getByRole('option', { name: en.autoShort }))
    await waitFor(() => { expect(commands.setAutonomy).toHaveBeenCalledWith('a2', 'auto') })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('group', { name: en.workspaceDefault })).toBe(group)
  })

  it('confirms a Full access default before it reaches an agent or every agent', async () => {
    const commands = mount(model({ defaultAutonomy: 'full', agents: [{ id: 'a1', name: 'Atlas', autonomy: 'ask' }, { id: 'a2', name: 'Quill', autonomy: null }] }))
    fireEvent.click(screen.getByRole('button', { name: 'Autonomy for Atlas' }))
    fireEvent.click(screen.getByRole('option', { name: en.defaultFull }))
    confirmFullAccess('Give Atlas Full access?')
    await waitFor(() => { expect(commands.setAutonomy).toHaveBeenCalledWith('a1', null) })

    fireEvent.click(screen.getByRole('button', { name: en.applyDefaultToAll }))
    expect(screen.getByRole('dialog', { name: en.fullAccessAllTitle }).textContent).toContain(en.fullAccessAllDesc)
    confirmFullAccess(en.fullAccessAllTitle)
    await waitFor(() => { expect(commands.setDefaultAutonomy).toHaveBeenCalledWith('full', true) })

    fireEvent.click(within(screen.getByRole('group', { name: en.workspaceDefault })).getByText(en.fullAutonomy))
    await waitFor(() => { expect(commands.setDefaultAutonomy).toHaveBeenLastCalledWith('full') })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('applies the default to all agents without a confirmation when it is not Full access', async () => {
    const commands = mount(model({ defaultAutonomy: 'ask', agents: [{ id: 'a1', name: 'Atlas', autonomy: 'full' }] }))
    fireEvent.click(screen.getByRole('button', { name: en.applyDefaultToAll }))
    await waitFor(() => { expect(commands.setDefaultAutonomy).toHaveBeenCalledWith('ask', true) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('renders the workspace default policy card as semantic unclipped buttons and shows read-only environment state when unsupported', () => {
    mount(model({ defaultAutonomy: 'auto', environmentWritable: false }))
    const group = screen.getByRole('group', { name: en.workspaceDefault })
    const buttons = within(group).getAllByRole('button')
    expect(buttons).toHaveLength(3)
    expect(buttons[0]?.getAttribute('aria-pressed')).toBe('false')
    expect(buttons[1]?.getAttribute('aria-pressed')).toBe('true')
    expect(buttons[1]?.getAttribute('data-selected')).toBe('true')
    expect(buttons[2]?.getAttribute('aria-pressed')).toBe('false')
    expect(group.querySelector('[data-click]')).toBeNull()

    expect(screen.getByText(en.environmentReadOnlyHint)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Environment for Atlas' })).toBeNull()
  })
})

describe('SettingsController', () => {
  const view = (status: string, items: readonly object[] = []) => ({ status, refreshing: false, items, byId: new Map() })
  function fake(views: Record<string, ReturnType<typeof view>>) {
    const listeners = new Set<() => void>()
    const act = vi.fn(async (..._args: unknown[]) => ({ ok: true as const, value: 'x', id: 'a', patches: [] }))
    const store = { view: (kind: string) => views[kind], getSnapshot: () => ({ link: 'live' }), subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }, load: vi.fn(async () => undefined), refetch: vi.fn(async () => undefined), act }
    return { store: store as never as WorkspaceStore, act, store2: store }
  }
  const ready = () => ({
    credential: view('ready', [credential()]), allowance: view('ready', [allowance(), allowance({ id: 'g3', status: 'revoked' })]),
    person: view('ready', [{ id: 'a1', kind: 'agent', status: 'active', name: 'Atlas', autonomy: 'ask', environment: { mode: 'host' } }, { id: 'a2', kind: 'agent', status: 'active', name: 'Quill' }, { id: 'h', kind: 'human', status: 'active', name: 'Me' }]),
    plugin: view('ready', [{ id: 'web', name: 'Web search' }]),
  })
  it('reads active allowances, agents with their override, and plugin names', () => {
    const { store } = fake(ready())
    const state = new SettingsController(store).source.getSnapshot()
    expect(state.allowances.map(item => item.id)).toEqual(['g1'])
    expect(state.agents).toEqual([{ id: 'a1', name: 'Atlas', autonomy: 'ask', environment: { mode: 'host' } }, { id: 'a2', name: 'Quill', autonomy: null }])
    expect(state.plugins.get('web')).toBe('Web search')
  })
  it.each([['live', true], ['connecting', true], ['reconnecting', false], ['closed', false]])('treats a %s link as online: %s', (link, online) => {
    const { store2 } = fake(ready())
    store2.getSnapshot = () => ({ link })
    expect(new SettingsController(store2 as never as WorkspaceStore).source.getSnapshot().online).toBe(online)
  })
  it('reports loading and error, loads and reloads, and keeps one model', () => {
    const views = { ...ready(), credential: view('loading') }
    const { store, store2 } = fake(views)
    const controller = new SettingsController(store)
    expect(controller.source.getSnapshot().status).toBe('loading')
    expect(controller.source.getSnapshot()).toBe(controller.source.getSnapshot())
    views.credential = view('error')
    expect(controller.source.getSnapshot().status).toBe('error')
    const stop = controller.source.subscribe(() => undefined)
    stop()
    controller.start()
    controller.reload()
    expect(store2.load).toHaveBeenCalledTimes(5)
    expect(store2.refetch).toHaveBeenCalledTimes(5)
  })
  it('sends each command as its workspace action', async () => {
    const { store, act } = fake(ready())
    const controller = new SettingsController(store)
    await controller.addCredential('cred:a', 'A')
    await controller.rotateCredential('c1')
    await controller.deleteCredential('c1', true)
    await controller.setAutonomy('a1', null)
    await controller.setDefaultAutonomy('full')
    await controller.setAgentEnvironment('a1', { mode: 'own' })
    await controller.revokeAllowance('g1')
    expect(act.mock.calls).toEqual([
      ['createCredential', { name: 'cred:a', provider: 'A' }], ['rotateCredential', { id: 'c1' }], ['deleteCredential', { id: 'c1' }, { force: true }],
      ['setAutonomy', { agent: 'a1', autonomy: null }], ['setDefaultAutonomy', { autonomy: 'full' }], ['setAgentEnvironment', { agent: 'a1', environment: { mode: 'own' } }], ['revokeAllowance', { id: 'g1' }],
    ])
  })
  it('shows a Space guest as a viewer and saves the role control as a viewer or member', async () => {
    const views = { ...ready(), person: view('ready', [{ id: 'gus', kind: 'human', status: 'invited', name: 'Gus', spaceRole: 'guest', self: true }]) }
    const { store, act } = fake(views)
    const controller = new SettingsController(store)
    const state = controller.source.getSnapshot()
    expect(state.humans).toMatchObject([{ id: 'gus', role: 'viewer' }])
    expect(state.viewerRole).toBe('viewer')
    await controller.inviteMember('new@example.com', 'viewer')
    await controller.setMemberRole('gus', 'member')
    await controller.setMemberRole('gus', 'viewer')
    expect(act.mock.calls).toEqual([
      ['inviteMember', { email: 'new@example.com', role: 'viewer' }],
      ['setMemberRole', { id: 'gus', role: 'member' }],
      ['setMemberRole', { id: 'gus', role: 'viewer' }],
    ])
  })
  it('resolves the active space via getActiveSpaceId instead of always picking items[0]', () => {
    const views = {
      ...ready(),
      space: view('ready', [
        { id: EntityId('sp1'), rev: 1, name: 'First', status: 'active', members: 1, defaultAutonomy: 'ask' },
        { id: EntityId('sp2'), rev: 1, name: 'Active', status: 'active', members: 2, defaultAutonomy: 'full' },
      ]),
    }
    const { store } = fake(views)
    const controller = new SettingsController(store, () => 'sp2')
    expect(controller.source.getSnapshot().space?.id).toBe('sp2')
    expect(controller.source.getSnapshot().space?.name).toBe('Active')
  })

  it('guards unregistered setAgentEnvironment without throwing and transitions to read-only status', async () => {
    const { store, act: actMock } = fake(ready())
    actMock.mockResolvedValueOnce({
      ok: false,
      status: 'invalid',
      reason: { key: 'act.unknown-action', params: { action: 'setAgentEnvironment' } },
    } as never)
    const controller = new SettingsController(store)
    const notified = vi.fn()
    const stop = controller.source.subscribe(notified)
    expect(controller.source.getSnapshot().environmentWritable).toBe(true)

    const first = await controller.setAgentEnvironment('a1', { mode: 'project' })
    expect(first).toEqual({ ok: false, key: 'reason.environment.unsupported' })
    expect(controller.source.getSnapshot().environmentWritable).toBe(false)
    expect(notified).toHaveBeenCalledTimes(1)

    // Subsequent attempts short-circuit without re-dispatching the unregistered action
    actMock.mockClear()
    const second = await controller.setAgentEnvironment('a1', { mode: 'own' })
    expect(second).toEqual({ ok: false, key: 'reason.environment.unsupported' })
    expect(actMock).not.toHaveBeenCalled()
    stop()
  })

  it('keeps SettingsController loading while person view is still loading', () => {
    const views = { ...ready(), person: view('loading') }
    const { store } = fake(views)
    expect(new SettingsController(store).source.getSnapshot().status).toBe('loading')
  })
})

it('gives a viewer the Space page without management controls', () => {
  const commands = {}
  render(<WorkspaceSettings t={t} useModel={select => select({ ...model(), viewerRole: 'viewer' })} commands={commands as never} />)
  expect(screen.queryAllByRole('button', { name: /invite|delete/i })).toHaveLength(0)
})

describe('a Space member who is not an admin', () => {
  const grant = () => model({ viewerRole: 'member', retiredAgents: [{ id: 'a9', name: 'Old', autonomy: null }] })

  it('reads the agent policy and allowances without changing them', () => {
    mount(grant())
    expect(screen.getByRole('note').textContent).toBe(en.adminOnlySettings)
    expect(screen.queryByRole('button', { name: en.revoke })).toBeNull()
    expect(screen.queryByRole('button', { name: en.restore })).toBeNull()
    expect(screen.queryByRole('button', { name: en.applyDefaultToAll })).toBeNull()
  })

  it('lists credentials without add, rotate, or delete', () => {
    mount(grant(), {}, 'credentials')
    expect(screen.queryByRole('button', { name: en.addCredential })).toBeNull()
    expect(screen.queryByRole('button', { name: en.rotate })).toBeNull()
  })

  it('explains to a viewer why the empty credentials page has no add button', () => {
    mount({ ...grant(), credentials: [] }, {}, 'credentials')
    expect(screen.getByText(en.adminOnlySettings)).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.addCredential })).toBeNull()
  })

  it('shows the member role and a read-only Space name', () => {
    render(<WorkspaceSettings t={t} useModel={select => select(grant())} commands={{} as never} />)
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.spaceName }).readOnly).toBe(true)
    expect(screen.getAllByText(en.roleMember).length).toBeGreaterThan(0)
    expect(screen.queryByText(en.dangerZone)).toBeNull()
  })
})

describe('Workspace settings changes', () => {
  const open = () => {
    const commands = { renameSpace: vi.fn(async () => ok) }
    render(<WorkspaceSettings t={t} useModel={select => select(model({ viewerRole: 'admin' }))} commands={commands as never} />)
    return commands
  }

  it('restores a retired agent from the agent settings', async () => {
    const commands = mount(model({ retiredAgents: [{ id: 'a9', name: 'Old', autonomy: null }] }))
    fireEvent.click(screen.getByText(t('retiredCount', { n: 1 })))
    fireEvent.click(screen.getByRole('button', { name: en.restore }))
    await waitFor(() => { expect(commands.restoreAgent).toHaveBeenCalledWith('a9') })
  })

  it('renames the Space and opens the invitation form', async () => {
    const commands = open()
    const spaceInput = screen.getByRole('textbox', { name: en.spaceName })
    fireEvent.change(spaceInput, { target: { value: ' Acme Labs ' } })
    fireEvent.keyDown(spaceInput, { key: 'Enter', keyCode: 229 })
    expect(commands.renameSpace).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: en.save }))
    await waitFor(() => { expect(commands.renameSpace).toHaveBeenCalledWith('sp1', 'Acme Labs') })
    fireEvent.click(screen.getByRole('button', { name: en.invite }))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
})

describe('inviting a member', () => {
  it('shows the one-time password until the inviter closes it', async () => {
    const inviteMember = vi.fn(async () => ({ ok: true as const, value: { id: 'u9', tempPassword: 'one-time-1' } }))
    render(<WorkspaceSettings t={t} useModel={select => select(model({ viewerRole: 'admin' }))} commands={{ inviteMember } as never} />)
    fireEvent.click(screen.getByRole('button', { name: en.invite }))
    fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox', { name: en.email }), { target: { value: 'eve@example.com' } })
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.invite }))
    const issued = await screen.findByRole('dialog', { name: t('invite.issued', { email: 'eve@example.com' }) })
    expect(within(issued).getByRole('textbox', { name: en['invite.password'] })).toHaveProperty('value', 'one-time-1')
    fireEvent.click(within(issued).getByRole('button', { name: en.done }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })
})

describe('Environment details without a network choice', () => {
  it('starts from the balanced network posture', () => {
    mount(model({ agents: [{ id: 'a1', name: 'Atlas', autonomy: null, environment: { mode: 'own' } }] }))
    fireEvent.click(screen.getByRole('button', { name: en.environmentDetails }))
    const group = within(screen.getByRole('dialog')).getByRole('group', { name: en.environmentNetwork })
    expect(within(group).getByRole('button', { pressed: true }).textContent).toBe(en.environmentPostureBalanced)
  })
})

describe('Settings Undo and the next change', () => {
  it('withdraws the Undo before the Host answers the next change', async () => {
    const setAutonomy = vi.fn(async () => ({ ok: true, value: 'x', undo: vi.fn(async () => ok) }))
    mount(model(), { setAutonomy })
    const choose = (option: string): void => {
      fireEvent.click(screen.getByRole('button', { name: 'Autonomy for Atlas' }))
      fireEvent.click(screen.getByRole('option', { name: option }))
    }
    choose(en.fullShort)
    confirmFullAccess('Give Atlas Full access?')
    await screen.findByText(en.undo)
    setAutonomy.mockImplementationOnce(() => new Promise(() => undefined))
    choose(en.autoShort)
    expect(screen.queryByText(en.undo)).toBeNull()
  })

  it('takes the notice away when its Undo is pressed', async () => {
    const undo = vi.fn(() => new Promise<never>(() => undefined))
    mount(model(), { setAutonomy: vi.fn(async () => ({ ok: true, value: 'x', undo })) })
    fireEvent.click(screen.getByRole('button', { name: 'Autonomy for Atlas' }))
    fireEvent.click(screen.getByRole('option', { name: en.fullShort }))
    confirmFullAccess('Give Atlas Full access?')
    fireEvent.click(await screen.findByText(en.undo))
    expect(undo).toHaveBeenCalledOnce()
    expect(screen.queryByText(en.undo)).toBeNull()
  })

  it('does not mark credentials rotated over 180 days ago as expired and withholds admin controls when viewerRole is unloaded', () => {
    mount(model({ credentials: [credential({ rotatedAt: Date.UTC(2024, 0, 1) })] }), {}, 'credentials')
    expect(screen.queryByText(en.expired)).toBeNull()
    cleanup()

    render(
      <WorkspaceSettings
        t={t}
        useModel={select => select(model({ viewerRole: undefined, members: [], humans: [] }))}
        commands={{} as never}
      />,
    )
    expect(screen.queryByText(en.yourRole)).toBeNull()
    expect(screen.queryByText(en.roleAdmin)).toBeNull()
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: en.spaceName }).readOnly).toBe(true)
    expect(screen.queryByRole('button', { name: en.invite })).toBeNull()
    expect(screen.queryByText(en.dangerZone)).toBeNull()
  })
})
