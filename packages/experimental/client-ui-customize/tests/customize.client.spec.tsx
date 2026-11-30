// @vitest-environment jsdom
/* oxlint-disable @stylistic/max-len -- one-line fixtures */
/** The Customize page: its states, tabs, filters, peeks, dialogs, and the commands each control sends. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { CustomizeController, CustomizeModel, Outcome } from '../src/client/controller.ts'
import { Customize } from '../src/client/Customize.tsx'
import { PluginPage } from '../src/client/PluginPage.tsx'
import { en } from '../src/client/locales.ts'
import { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain/types'
import type { PluginEntity, SkillEntity } from '../src/client/types.ts'

afterEach(cleanup)
const t = makeTranslate(en)

type Patch<T> = Partial<Omit<T, 'id'>> & { readonly id?: string }
const plugin = ({ id = 'web', ...patch }: Patch<PluginEntity> = {}): PluginEntity => ({ id: EntityId(id), rev: 1, kind: 'plugin', name: 'Web search', desc: 'Search the web', tier: 'official', installed: true, on: true, version: '1.0.0', agents: ['a1'], ...patch })
const skill = ({ id = 's1', ...patch }: Patch<SkillEntity> = {}): SkillEntity => ({ id: EntityId(id), rev: 1, name: ['发布说明', 'release-notes'], desc: ['说明', 'Write release notes'], body: 'Step one', scope: 'space', on: true, agents: ['a1'], updatedAt: 1, by: 'u', ...patch })
const model = (patch: Partial<CustomizeModel> = {}): CustomizeModel => ({
  status: 'ready', online: true, trashed: [], agents: [{ id: 'a1', name: 'Atlas' }, { id: 'a2', name: 'Quill' }],
  plugins: [plugin(), plugin({ id: 'loop', name: 'Agent loop', tier: 'core' }), plugin({ id: 'rel', name: 'Release helper', tier: 'workspace', on: false, agents: [] }), plugin({ id: 'arxiv', name: 'arXiv', installed: false, on: false })],
  connectors: [
    plugin({ id: 'mcp:gh', kind: 'connector', name: 'GitHub', conn: 'ok' }),
    plugin({ id: 'mcp:slack', kind: 'connector', name: 'Slack', conn: 'signin', connNote: 'Expired' }),
    plugin({ id: 'mcp:pg', kind: 'connector', name: 'Postgres', conn: 'error', agents: [] }),
    plugin({ id: 'mcp:figma', kind: 'connector', name: 'Figma', installed: false, on: false }),
    plugin({ id: 'mcp:off', kind: 'connector', name: 'Sentry', on: false }),
  ],
  skills: [skill(), skill({ id: 's2', name: ['拉取', 'pr-review'], scope: 'plugin', from: 'git', draft: true, agents: [] }), skill({ id: 's3', name: ['个', 'mine'], scope: 'personal', on: false })],
  automations: [
    { kind: 'schedule', id: 'sc-1', title: 'Morning brief', owner: 'a1', cadence: 'Daily 09:00', project: 'proj-1', on: true, overlap: 'skip', notify: true, history: [] },
  ],
  projects: [{ id: 'proj-1', name: 'Launch' }],
  ...patch,
})

const ok: Outcome = { ok: true, value: 'x' }
function mount(value: CustomizeModel, overrides: Partial<Record<keyof CustomizeController, unknown>> = {}) {
  const commands = {
    reload: vi.fn(), setEnabled: vi.fn(async () => ok), install: vi.fn(async () => ok), remove: vi.fn(async () => ok), reauth: vi.fn(async () => ok),
    setSkillOn: vi.fn(async () => ok), saveSkill: vi.fn(async () => ok), deleteSkill: vi.fn(async () => ok), restoreSkill: vi.fn(async () => ok),
    setAutomationActive: vi.fn(async () => ok), runNow: vi.fn(async () => ok), saveAutomation: vi.fn(async () => ok), deleteAutomationItem: vi.fn(async () => ok),
    ...overrides,
  }
  render(<Customize t={t} useModel={select => select(value)} commands={commands as never} />)
  return commands
}
const tab = (name: string) => { fireEvent.click(screen.getByRole('tab', { name: new RegExp(name) })) }

describe('Customize states', () => {
  it('shows loading, error with retry, and the offline notice', () => {
    mount(model({ status: 'loading' }))
    expect(screen.getByLabelText(en.loading)).toBeTruthy()
    cleanup()
    const commands = mount(model({ status: 'error', online: false }))
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(commands.reload).toHaveBeenCalled()
    expect(screen.getByText(en.youAreOfflineChangesSync)).toBeTruthy()
  })
})

describe('Plugins tab', () => {
  it('groups installed plugins, toggles one, and filters by search and state', async () => {
    const commands = mount(model())
    expect(screen.getByText(en.coreCapabilities)).toBeTruthy()
    expect(screen.getByText(en.alwaysOn)).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Web search' }))
    await waitFor(() => { expect(commands.setEnabled).toHaveBeenCalledWith('web', false) })
    await screen.findByText(en.disabled)
    fireEvent.click(screen.getAllByText(en.enabled).find(node => node.closest('button') !== null)!)
    expect(screen.queryByText('Release helper')).toBeNull()
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'zzz' } })
    expect(screen.getByText('No plugins match “zzz”')).toBeTruthy()
    fireEvent.click(screen.getByLabelText(en.clearSearch))
  })
  it('opens the peek of a plugin, removes it after confirming, and closes the peek', async () => {
    const commands = mount(model({
      plugins: [
        plugin({ id: 'ghost-p', name: 'Ghost plugin', agents: ['ghost-agent'] }),
        plugin({ id: 'no-ag', name: 'No agents plugin' }),
      ],
    }))
    fireEvent.click(screen.getByRole('button', { name: 'Ghost plugin' }))
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: en.close }))
    expect(screen.queryByRole('complementary')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Ghost plugin' }))
    fireEvent.click(screen.getByRole('button', { name: en.uninstall }))
    expect(within(screen.getByRole('dialog')).getByText(/ghost-agent/)).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.removeAction }))
    await waitFor(() => { expect(commands.remove).toHaveBeenCalledWith('ghost-p') })
    fireEvent.click(screen.getByRole('button', { name: 'No agents plugin' }))
    fireEvent.click(screen.getByRole('button', { name: en.uninstall }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.cancel }))
  })
  it('shows an empty view, a core plugin peek without actions, and an agent-less peek', () => {
    mount(model({ plugins: [] }))
    expect(screen.getByText(en.noPluginsInThisView)).toBeTruthy()
    cleanup()
    mount(model())
    fireEvent.click(screen.getByRole('button', { name: 'Agent loop' }))
    expect(screen.getByText(en.builtIn)).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.uninstall })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Agent loop' }))
  })
})

describe('Plugin and connector peeks', () => {
  it('toggles a plugin from its peek and connects an uninstalled connector', async () => {
    const commands = mount(model())
    fireEvent.click(screen.getByRole('button', { name: 'Release helper' }))
    fireEvent.click(screen.getByRole('switch', { name: en.enabled }))
    await waitFor(() => { expect(commands.setEnabled).toHaveBeenCalledWith('rel', true) })
    tab('Connectors')
    fireEvent.click(screen.getByRole('button', { name: 'Sentry' }))
    expect(screen.getByText(en.notConnected)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Figma' }))
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: en.connect }))
    await waitFor(() => { expect(commands.install).toHaveBeenCalledWith('mcp:figma') })
  })
})

describe('Discover tab', () => {
  it('lists the catalog, hides installed items, installs one, and searches', async () => {
    const commands = mount(model())
    tab(en.discover)
    expect(screen.getAllByText(en.installed).length).toBeGreaterThan(0)
    fireEvent.click(screen.getAllByRole('button', { name: en.install })[0]!)
    await waitFor(() => { expect(commands.install).toHaveBeenCalled() })
    fireEvent.click(screen.getByRole('button', { name: en.hideInstalled }))
    expect(screen.queryByText('Web search')).toBeNull()
    fireEvent.change(screen.getByLabelText(en.searchTheMarketplace), { target: { value: 'zzz' } })
    expect(screen.getByText(en.noMatches)).toBeTruthy()
  })
  it('opens a catalog entry from its name', () => {
    mount(model())
    tab(en.discover)
    fireEvent.click(screen.getByRole('button', { name: 'arXiv' }))
    expect(screen.getAllByRole('button', { name: en.install }).length).toBeGreaterThan(1)
  })
})

describe('Connectors tab', () => {
  it('groups connectors by state and runs reauthorize, retry, and connect', async () => {
    const commands = mount(model())
    tab('Connectors')
    fireEvent.click(screen.getByRole('button', { name: en.reauthorize }))
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(commands.reauth).toHaveBeenCalledWith('mcp:slack')
    expect(commands.reauth).toHaveBeenCalledWith('mcp:pg')
    const connect = screen.getAllByRole('button', { name: en.connect })
    fireEvent.click(connect[0]!)
    fireEvent.click(connect[1]!)
    await waitFor(() => { expect(commands.setEnabled).toHaveBeenCalledWith('mcp:off', true) })
    expect(commands.install).toHaveBeenCalledWith('mcp:figma')
  })
  it('filters to the connectors that need attention and shows empty states', () => {
    mount(model({
      connectors: [
        plugin({ id: 'mcp:gh', kind: 'connector', name: 'GitHub', conn: 'ok', agents: ['ghost-agent'] }),
        plugin({ id: 'mcp:slack', kind: 'connector', name: 'Slack', conn: 'signin' } as never),
        plugin({ id: 'mcp:off', kind: 'connector', name: 'Sentry', on: false }),
      ],
    }))
    tab('Connectors')
    fireEvent.click(screen.getAllByText(en.enabled).find(node => node.closest('button') !== null)!)
    expect(screen.queryByText('Sentry')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Needs attention 1/ }))
    expect(screen.queryByText('GitHub')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Slack' }))
    expect(within(screen.getByRole('alert')).getByRole('button', { name: en.reauthorize })).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'zzz' } })
    expect(screen.getByText('No connectors match “zzz”')).toBeTruthy()
    cleanup()
    mount(model({ connectors: [plugin({ id: 'mcp:off', kind: 'connector', name: 'Sentry', on: false })] }))
    tab('Connectors')
    fireEvent.click(screen.getAllByText(en.enabled).find(node => node.closest('button') !== null)!)
    expect(screen.getByText(en.noConnectorsInThisView)).toBeTruthy()
    cleanup()
    mount(model({ connectors: [] }))
    tab('Connectors')
    expect(screen.getByText(en.noConnectorsYet)).toBeTruthy()
  })
  it('disconnects from the peek and removes an installed connector', async () => {
    const commands = mount(model())
    tab('Connectors')
    fireEvent.click(screen.getByRole('button', { name: 'GitHub' }))
    fireEvent.click(screen.getByRole('button', { name: en.disconnect }))
    await waitFor(() => { expect(commands.setEnabled).toHaveBeenCalledWith('mcp:gh', false) })
    fireEvent.click(screen.getByRole('button', { name: en.removeAction }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.cancel }))
  })
  it('retries from the banner of a failing connector peek', async () => {
    const commands = mount(model())
    tab('Connectors')
    fireEvent.click(screen.getByRole('button', { name: 'Postgres' }))
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(commands.reauth).toHaveBeenCalledWith('mcp:pg') })
  })
})

describe('Skills tab', () => {
  it('lists skills by scope, toggles one, and shows the empty views', async () => {
    const commands = mount(model())
    tab('Skills')
    fireEvent.click(screen.getByRole('switch', { name: 'Enable release-notes' }))
    await waitFor(() => { expect(commands.setSkillOn).toHaveBeenCalledWith('s1', false) })
    fireEvent.click(screen.getByRole('switch', { name: 'Enable mine' }))
    await waitFor(() => { expect(commands.setSkillOn).toHaveBeenCalledWith('s3', true) })
    fireEvent.click(screen.getByRole('button', { name: en.personal }))
    expect(screen.queryByText('release-notes')).toBeNull()
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'zzz' } })
    expect(screen.getByText('No skills match “zzz”')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: en.newSkill })[0]!)
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.cancel }))
    cleanup()
    mount(model({ skills: [] }))
    tab('Skills')
    expect(screen.getByText(en.noSkillsYet)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.newSkill }))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
  it('creates a skill from the editor, with validation of the name', async () => {
    const commands = mount(model())
    tab('Skills')
    fireEvent.click(screen.getByRole('button', { name: en.newSkill }))
    const dialog = screen.getByRole('dialog')
    const save = within(dialog).getByRole('button', { name: en.create }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.keyDown(dialog, { key: 'Enter', metaKey: true })
    expect(commands.saveSkill).not.toHaveBeenCalled()
    const name = within(dialog).getByLabelText(en.name)
    fireEvent.change(name, { target: { value: 'Bad Name' } })
    expect(within(dialog).getByText(en.lowercaseLettersDigitsAndHyphens)).toBeTruthy()
    fireEvent.change(name, { target: { value: 'release-notes' } })
    expect(within(dialog).getByText(en.aSkillWithThisName)).toBeTruthy()
    fireEvent.change(name, { target: { value: 'ship-it' } })
    fireEvent.change(within(dialog).getByLabelText(en.description), { target: { value: 'Ship it' } })
    fireEvent.change(within(dialog).getByLabelText('SKILL.md'), { target: { value: 'x'.repeat(4001) } })
    expect(within(dialog).getByText('1 characters over')).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText('SKILL.md'), { target: { value: 'Do it' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en.personalOnlyMe }))
    fireEvent.click(within(dialog).getByRole('button', { name: en.spaceAllMembersAndAgents }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Atlas' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Atlas' }))
    fireEvent.click(save)
    await waitFor(() => { expect(commands.saveSkill).toHaveBeenCalledWith({ name: 'ship-it', desc: 'Ship it', body: 'Do it', scope: 'space', agents: [] }, undefined) })
  })
  it('edits, deletes, and reads the peek of a skill; a plugin skill is read-only', async () => {
    const commands = mount(model({
      skills: [
        skill({ agents: ['ghost-agent'] }),
        skill({ id: 's2', name: ['拉取', 'pr-review'], scope: 'plugin', draft: true, agents: [] } as never),
        skill({ id: 's3', name: ['个', 'mine'], scope: 'personal', on: false, agents: [] }),
      ],
    }))
    tab('Skills')
    fireEvent.click(screen.getByRole('button', { name: 'mine' }))
    fireEvent.click(screen.getByRole('button', { name: en.edit }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.save }))
    await waitFor(() => { expect(commands.saveSkill).toHaveBeenCalled() })
    fireEvent.click(screen.getByRole('button', { name: en.delete }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.cancel }))
    fireEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: en.close }))
    fireEvent.click(screen.getByRole('button', { name: 'release-notes' }))
    fireEvent.click(screen.getByRole('button', { name: en.delete }))
    expect(within(screen.getByRole('dialog')).getByText(/ghost-agent/)).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }))
    await waitFor(() => { expect(commands.deleteSkill).toHaveBeenCalledWith('s1') })
    fireEvent.click(screen.getByRole('button', { name: 'pr-review' }))
    expect(screen.getByRole('button', { name: en.edit })).toHaveProperty('disabled', true)
  })
})

describe('Outcome notices', () => {
  it('reports a refusal and offers Undo for a reversible change', async () => {
    const undo = vi.fn(async () => ok)
    const commands = mount(model(), { setEnabled: vi.fn(async () => ({ ok: true, value: 'x', undo })) })
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Web search' }))
    fireEvent.click(await screen.findByText(en.undo))
    await waitFor(() => { expect(undo).toHaveBeenCalled() })
    expect(commands.setEnabled).toHaveBeenCalled()
    cleanup()
    mount(model(), { setEnabled: vi.fn(async () => ({ ok: false, key: 'reason.pending' })) })
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Web search' }))
    expect(await screen.findByText(en['reason.pending'])).toBeTruthy()
  })
  it('clears the notice toast after its hold timer elapses', async () => {
    vi.useFakeTimers()
    try {
      mount(model())
      fireEvent.click(screen.getByRole('switch', { name: 'Enable Web search' }))
      await act(async () => { await Promise.resolve() })
      expect(screen.getByText(en.disabled)).toBeTruthy()
      await act(async () => { vi.advanceTimersByTime(6000) })
      expect(screen.queryByRole('alert')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Plugin page', () => {
  const openPage = (name: string) => {
    fireEvent.click(screen.getByRole('button', { name }))
    fireEvent.click(screen.getByRole('button', { name: en.openPage }))
  }
  it('opens from the peek, switches tabs, toggles, uninstalls, and goes back', async () => {
    const commands = mount(model())
    openPage('Web search')
    expect(screen.getByRole('heading', { name: 'Web search' })).toBeTruthy()
    expect(screen.getByText('Search the web')).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: en.enabled }))
    await waitFor(() => { expect(commands.setEnabled).toHaveBeenCalledWith('web', false) })
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en.agents) }))
    expect(screen.getByText('Atlas')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.uninstall }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.removeAction }))
    await waitFor(() => { expect(commands.remove).toHaveBeenCalledWith('web') })
    fireEvent.click(screen.getByRole('button', { name: en.plugins }))
    expect(screen.getByRole('region', { name: en.customize })).toBeTruthy()
  })
  it('shows a core plugin as always on, and an agent-less one with its empty list', () => {
    mount(model())
    openPage('Agent loop')
    expect(screen.getAllByText(en.alwaysOn).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: en.uninstall })).toBeNull()
    cleanup()
    mount(model())
    openPage('Release helper')
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en.agents) }))
    expect(screen.getByText(en.noAgentUsesItYet)).toBeTruthy()
  })
  it('installs a plugin that is not installed yet and opens connectors from the Connectors tab', async () => {
    const commands = mount(model())
    tab(en.discover)
    fireEvent.click(screen.getByRole('button', { name: 'arXiv' }))
    fireEvent.click(screen.getByRole('button', { name: en.openPage }))
    fireEvent.click(screen.getAllByRole('button', { name: en.install })[0]!)
    await waitFor(() => { expect(commands.install).toHaveBeenCalledWith('arxiv') })
    fireEvent.click(screen.getByRole('button', { name: en.discover }))
    tab(en.connectorsApps)
    fireEvent.click(screen.getByRole('button', { name: 'GitHub' }))
    fireEvent.click(screen.getByRole('button', { name: en.openPage }))
    expect(screen.getAllByText(en.connected).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: en.removeAction }))
    fireEvent.click(screen.getByRole('button', { name: en.connectorsApps }))
  })
})

describe('Skill author tag', () => {
  it('tags a skill an agent wrote and leaves a member skill untagged', () => {
    mount(model({ skills: [skill({ by: 'a1' }), skill({ id: 's9', by: 'member' })] }))
    tab(en.skills)
    fireEvent.click(screen.getAllByRole('button', { name: 'release-notes' })[0]!)
    expect(screen.getByText('Created by Atlas')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'release-notes' })[1]!)
    expect(screen.queryByText('Created by Atlas')).toBeNull()
  })
})

describe('Discover sources', () => {
  it('filters by official and community source', () => {
    mount(model())
    tab(en.discover)
    fireEvent.click(screen.getAllByText(en.community)[0]!)
    expect(screen.queryByRole('button', { name: 'Web search' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Release helper' })).toBeTruthy()
    fireEvent.click(screen.getAllByText(en.official)[0]!)
    expect(screen.getByRole('button', { name: 'Web search' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Release helper' })).toBeNull()
    fireEvent.click(screen.getByText(en.allSources))
    expect(screen.getByRole('button', { name: 'Release helper' })).toBeTruthy()
  })
})

describe('Plugin page of a removed plugin', () => {
  it('shows the not-found state with a way back', () => {
    const onBack = vi.fn()
    render(<PluginPage t={t} model={model()} item={undefined} backLabel={en.plugins} onBack={onBack} onEnable={vi.fn()} onInstall={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByText(en.pluginNotFound)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.plugins }))
    expect(onBack).toHaveBeenCalled()
  })
  it('handles an uninstalled connector with unknown or missing agents', () => {
    const onInstall = vi.fn()
    render(<PluginPage t={t} model={model()} item={plugin({ id: 'mcp:new', kind: 'connector', installed: false, on: false, agents: ['ghost-agent'] })} backLabel={en.connectorsApps} onBack={vi.fn()} onEnable={vi.fn()} onInstall={onInstall} onRemove={vi.fn()} />)
    expect(screen.getByText(en.notConnected)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.connect }))
    expect(onInstall).toHaveBeenCalledWith('mcp:new')
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en.agents) }))
    expect(screen.getByText('ghost-agent')).toBeTruthy()
    cleanup()
    render(<PluginPage t={t} model={model()} item={plugin({ id: 'no-ag' })} backLabel={en.plugins} onBack={vi.fn()} onEnable={vi.fn()} onInstall={vi.fn()} onRemove={vi.fn()} />)
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en.agents) }))
    expect(screen.getByText(en.noAgentUsesItYet)).toBeTruthy()
  })
})

describe('Automations tab', () => {
  const autoModel = () => model({
    automations: [
      {
        kind: 'schedule', id: 'sc-1', title: 'Morning brief', owner: 'a1', cadence: 'Daily 09:00', project: 'proj-1',
        on: true, overlap: 'skip', notify: true, instruction: 'Summarize overnight issues',
        history: [{ id: 'h1', at: 1700000000000, status: 'ok', by: 'a1', manual: true }, { id: 'h2', at: 1700000001000, status: 'failed', by: 'a1', manual: false }],
      },
      {
        kind: 'automation', id: 'au-1', title: 'Triage alerts', owner: 'ghost-agent', cadence: 'On alert',
        on: false, overlap: 'queue', notify: false, instruction: '', history: [],
      },
      {
        kind: 'schedule', id: 'sc-2', title: 'Nightly audit', owner: 'a2', cadence: '0 2 * * *', project: 'ghost-proj',
        on: true, overlap: 'allow', notify: true, history: [{ id: 'h3', at: 1700000002000, status: 'failed', by: 'a2' }],
      },
    ],
  })

  it('lists automations, filters by search, toggles active state, and shows the empty view', async () => {
    const commands = mount(autoModel())
    tab(en.automations)
    expect(screen.getByText('Morning brief')).toBeTruthy()
    expect(screen.getByText('Triage alerts')).toBeTruthy()
    expect(screen.getByText(en.neverRun)).toBeTruthy()
    expect(screen.getByText(en.succeeded)).toBeTruthy()
    expect(screen.getByText(en.failed)).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Morning brief' }))
    await waitFor(() => { expect(commands.setAutomationActive).toHaveBeenCalledWith('schedule', 'sc-1', false) })
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Triage alerts' }))
    await waitFor(() => { expect(commands.setAutomationActive).toHaveBeenCalledWith('automation', 'au-1', true) })
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'zzz' } })
    expect(screen.getByText(t('noAutomationsMatch', { q: 'zzz' }))).toBeTruthy()
    fireEvent.click(screen.getByLabelText(en.clearSearch))
    cleanup()
    mount(model({ automations: [] }))
    tab(en.automations)
    expect(screen.getByText(en.noAutomationsYet)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.newAutomation }))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('opens the automation peek to run, pause/resume, edit, and delete items', async () => {
    const commands = mount(autoModel())
    tab(en.automations)
    fireEvent.click(screen.getByRole('cell', { name: 'Morning brief' }))
    const peek = screen.getByRole('complementary')
    expect(within(peek).getByText('Summarize overnight issues')).toBeTruthy()
    expect(within(peek).getByText(en.skipThisRun)).toBeTruthy()
    expect(within(peek).getByText(en.notifyMeInbox)).toBeTruthy()
    fireEvent.click(within(peek).getByRole('button', { name: en.runNow }))
    await waitFor(() => { expect(commands.runNow).toHaveBeenCalledWith('schedule', 'sc-1') })
    fireEvent.click(within(peek).getByRole('button', { name: en.pause }))
    await waitFor(() => { expect(commands.setAutomationActive).toHaveBeenCalledWith('schedule', 'sc-1', false) })
    fireEvent.click(within(peek).getByRole('button', { name: en.edit }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.save }))
    await waitFor(() => { expect(commands.saveAutomation).toHaveBeenCalled() })
    fireEvent.click(within(peek).getByRole('button', { name: en.delete }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.cancel }))
    fireEvent.click(within(peek).getByRole('button', { name: en.delete }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }))
    await waitFor(() => { expect(commands.deleteAutomationItem).toHaveBeenCalledWith('schedule', 'sc-1') })
    fireEvent.click(screen.getByRole('cell', { name: 'Triage alerts' }))
    const autoPeek = screen.getByRole('complementary')
    expect(within(autoPeek).getByText(en.queueIt)).toBeTruthy()
    expect(within(autoPeek).getByText(en.doNotNotify)).toBeTruthy()
    expect(within(autoPeek).getByText(en.notRunYet)).toBeTruthy()
    fireEvent.click(within(autoPeek).getByRole('button', { name: en.resume }))
    await waitFor(() => { expect(commands.setAutomationActive).toHaveBeenCalledWith('automation', 'au-1', true) })
    fireEvent.click(within(autoPeek).getByRole('button', { name: en.close }))
    expect(screen.queryByRole('complementary')).toBeNull()
    fireEvent.click(screen.getByRole('cell', { name: 'Nightly audit' }))
    expect(within(screen.getByRole('complementary')).getByText(en.runAlongside)).toBeTruthy()
  })

  it('creates automations with full options and with empty agents/projects', async () => {
    const commands = mount(autoModel())
    tab(en.automations)
    fireEvent.click(screen.getByRole('button', { name: en.newAutomation }))
    const dialog = screen.getByRole('dialog')
    fireEvent.keyDown(dialog, { key: 'Enter', metaKey: true })
    expect(commands.saveAutomation).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.newAutomation }))
    const editor = screen.getByRole('dialog')
    fireEvent.click(within(editor).getByRole('button', { name: en.kindEvent }))
    fireEvent.click(within(editor).getByRole('button', { name: en.kindSchedule }))
    fireEvent.change(within(editor).getByLabelText(en.name), { target: { value: ' Weekly sync ' } })
    fireEvent.change(within(editor).getByLabelText(en.cadence), { target: { value: ' Mondays 10:00 ' } })
    fireEvent.click(within(editor).getByRole('button', { name: 'Quill' }))
    fireEvent.click(within(editor).getByRole('button', { name: 'Launch' }))
    fireEvent.click(within(editor).getByRole('button', { name: 'Launch' }))
    fireEvent.click(within(editor).getByRole('button', { name: 'Launch' }))
    fireEvent.click(within(editor).getByRole('button', { name: en.queueIt }))
    fireEvent.click(within(editor).getByRole('switch', { name: en.notifyMeInbox }))
    fireEvent.change(within(editor).getByLabelText(en.instruction), { target: { value: ' Post summary ' } })
    fireEvent.click(within(editor).getByRole('button', { name: en.create }))
    await waitFor(() => {
      expect(commands.saveAutomation).toHaveBeenCalledWith({
        kind: 'schedule', title: 'Weekly sync', owner: 'a2', cadence: 'Mondays 10:00',
        overlap: 'queue', notify: false, project: 'proj-1', instruction: 'Post summary',
      }, undefined)
    })
    cleanup()
    const commands2 = mount(model({ agents: [], projects: [], automations: [] }))
    tab(en.automations)
    fireEvent.click(screen.getByRole('button', { name: en.newAutomation }))
    const minimal = screen.getByRole('dialog')
    fireEvent.click(within(minimal).getByRole('button', { name: en.kindEvent }))
    fireEvent.change(within(minimal).getByLabelText(en.name), { target: { value: 'On PR' } })
    fireEvent.change(within(minimal).getByLabelText(en.trigger), { target: { value: 'pr.opened' } })
    fireEvent.click(within(minimal).getByRole('button', { name: en.create }))
    await waitFor(() => {
      expect(commands2.saveAutomation).toHaveBeenCalledWith({
        kind: 'automation', title: 'On PR', owner: 'agent', cadence: 'pr.opened',
        overlap: 'skip', notify: true,
      }, undefined)
    })
  })
})
