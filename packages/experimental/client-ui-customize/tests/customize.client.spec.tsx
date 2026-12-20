// @vitest-environment jsdom
/* oxlint-disable @stylistic/max-len -- one-line fixtures */
/** The Customize hub: unified Installed/Marketplace views, category pills, curated MCP templates, direct full detail pages, and Automations. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { CustomizeController, CustomizeModel, Outcome } from '../src/client/controller.ts'
import { AutomationsPage } from '../src/client/Automations.tsx'
import { Customize } from '../src/client/Customize.tsx'
import { PluginPage } from '../src/client/PluginPage.tsx'
import { en, zh } from '../src/client/locales.ts'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { CustomizeNavTarget, MarketClient, PluginEntity, SkillEntity } from '../src/client/types.ts'

afterEach(cleanup)
const t = makeTranslate(en)

type Patch<T> = Partial<Omit<T, 'id'>> & { readonly id?: string }
const plugin = ({ id = 'web', ...patch }: Patch<PluginEntity> = {}): PluginEntity => ({ id: EntityId(id), rev: 1, kind: 'plugin', name: 'Web search', desc: 'Search the web', tier: 'official', installed: true, on: true, version: '1.0.0', agents: ['a1'], ...patch })
const skill = ({ id = 's1', ...patch }: Patch<SkillEntity> = {}): SkillEntity => ({ id: EntityId(id), rev: 1, name: ['发布说明', 'release-notes'], desc: ['说明', 'Write release notes'], body: 'Step one', scope: 'space', on: true, agents: ['a1'], updatedAt: 1, by: 'u', ...patch })
const model = (patch: Partial<CustomizeModel> = {}): CustomizeModel => ({
  status: 'ready', online: true, trashed: [], agents: [{ id: 'a1', name: 'Atlas' }, { id: 'a2', name: 'Quill' }],
  plugins: [
    plugin({ group: 'bundle', category: 'research', tags: ['research', 'search', 'web'] }),
    plugin({ id: 'loop', name: 'Agent loop', tier: 'core', group: 'capability', category: 'development', tags: ['development', 'agent'] }),
    plugin({ id: 'rel', name: 'Release helper', tier: 'workspace', group: 'bundle', category: 'development', tags: ['release', 'ci'], on: false, agents: [] }),
    plugin({ id: 'arxiv', name: 'arXiv', group: 'bundle', category: 'research', tags: ['papers', 'scholar'], installed: false, on: false }),
  ],
  connectors: [
    plugin({ id: 'mcp:gh', kind: 'connector', name: 'GitHub', conn: 'ok', transport: 'streamable-http', tools: [{ name: 'list_prs', desc: 'List pull requests', perm: 'read' }] }),
    plugin({ id: 'mcp:slack', kind: 'connector', name: 'Slack', conn: 'signin', connNote: 'Expired' }),
    plugin({ id: 'mcp:pg', kind: 'connector', name: 'Postgres', conn: 'error', agents: [] }),
    plugin({ id: 'mcp:figma', kind: 'connector', name: 'Figma', installed: false, on: false }),
    plugin({ id: 'mcp:off', kind: 'connector', name: 'Sentry', on: false }),
  ],
  skills: [skill(), skill({ id: 's2', name: ['拉取', 'pr-review'], scope: 'plugin', from: '@moonweaveai/orsus-experimental-git-profile', draft: true, agents: [] }), skill({ id: 's3', name: ['个', 'mine'], scope: 'personal', on: false })],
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
    setAccess: vi.fn(async () => ok),
    testConnector: vi.fn(async () => ({ ok: true, value: { ok: true, tools: [{ name: 'list_prs' }] } })),
    inspectExtensionSource: vi.fn(async () => ({
      ok: true,
      value: {
        track: 'mcp-server',
        source: 'npx -y @modelcontextprotocol/server-slack',
        name: 'slack',
        description: 'Slack MCP server',
        category: 'communication',
        tags: ['communication', 'slack'],
        mcpServers: [{ serverName: 'slack', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-slack'], env: { SLACK_BOT_TOKEN: '' }, auth: 'local', category: 'communication', tags: ['slack'] }],
        skills: [],
        warnings: [],
      },
    })),
    installExtensionFromSource: vi.fn(async () => ok),
    importMcpServersJson: vi.fn(async () => ok),
    setSkillOn: vi.fn(async () => ok), saveSkill: vi.fn(async () => ok), deleteSkill: vi.fn(async () => ok), restoreSkill: vi.fn(async () => ok),
    setAutomationActive: vi.fn(async () => ok), runNow: vi.fn(async () => ok), saveAutomation: vi.fn(async () => ok), deleteAutomationItem: vi.fn(async () => ok),
    testAutomation: vi.fn(async () => ok),
    ...overrides,
  }
  render(<Customize t={t} useModel={select => select(value)} commands={commands as never} />)
  return commands
}
const clickFilter = (label: string) => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${label}(?:\\s·\\s\\d+)?$`) }))
}
const switchView = (label: string) => {
  fireEvent.click(within(screen.getByRole('group', { name: en.customize })).getByRole('button', { name: label }))
}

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

describe('Unified Installed hub & direct full detail pages (no empty side-peek)', () => {
  it('shows plugins, connectors, and skills in a unified shelf, filters by pill and search, and toggles items', async () => {
    const commands = mount(model())
    expect(screen.getByText(en.alwaysOn)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Web search' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'GitHub' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'release-notes' })).toBeTruthy()

    fireEvent.click(screen.getByRole('switch', { name: 'Enable Web search' }))
    await waitFor(() => { expect(commands.setEnabled).toHaveBeenCalledWith('web', false) })
    await screen.findByText(en.disabled)

    clickFilter(en.filterPlugins)
    fireEvent.click(screen.getByRole('button', { name: en.enabled }))
    expect(screen.queryByText('Release helper')).toBeNull()
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'zzz' } })
    expect(screen.getByText('No plugins match “zzz”')).toBeTruthy()
    fireEvent.click(screen.getByLabelText(en.clearSearch))
  })

  it('opens full PluginPage directly on click (never an empty side-peek), toggles, switches sub-tabs, removes, and goes back', async () => {
    const commands = mount(model())
    fireEvent.click(screen.getByRole('button', { name: 'Web search' }))
    // Direct full detail page, zero side-peek overlay.
    expect(screen.queryByRole('complementary', { name: en.customize })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Web search' })).toBeTruthy()
    expect(screen.getByText('Search the web')).toBeTruthy()
    // 3 contextual "Try asking" prompt cards are rendered and copy on click.
    const promptRegion = screen.getByRole('region', { name: en.tryAsking })
    const promptButtons = within(promptRegion).getAllByRole('button')
    expect(promptButtons).toHaveLength(3)
    fireEvent.click(promptButtons[0]!)
    expect(within(promptRegion).getByText(en.promptCopied)).toBeTruthy()

    fireEvent.click(screen.getByRole('switch', { name: en.enabled }))
    await waitFor(() => { expect(commands.setEnabled).toHaveBeenCalledWith('web', false) })
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en.agents) }))
    expect(screen.getAllByText('Atlas').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Quill').length).toBeGreaterThan(0)
    // Per-plugin permission controls are removed; only enable/disable & uninstall remain.
    expect(screen.queryByRole('group', { name: t('accessForAgent', { name: 'Quill' }) })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.uninstall }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.removeAction }))
    await waitFor(() => { expect(commands.remove).toHaveBeenCalledWith('web') })
    expect(screen.getByRole('region', { name: en.customize })).toBeTruthy()
  })

  it('shows core plugin detail as always on without uninstall, and handles empty states', () => {
    mount(model({ plugins: [], connectors: [], skills: [] }))
    expect(screen.getByText(en.noItemsInView)).toBeTruthy()
    cleanup()
    mount(model())
    fireEvent.click(screen.getByRole('button', { name: 'Agent loop' }))
    expect(screen.getAllByText(en.alwaysOn).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: en.uninstall })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.backToCustomize }))
    expect(screen.getByRole('region', { name: en.customize })).toBeTruthy()
  })
})

describe('Connectors shelf, curated templates & Test Connection', () => {
  it('supports reauthorize, retry, connect, direct connector detail page, and test connection', async () => {
    const commands = mount(model())
    clickFilter('Connectors \\(MCP\\)')
    fireEvent.click(screen.getByRole('button', { name: en.reauthorize }))
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(commands.reauth).toHaveBeenCalledWith('mcp:slack')
    expect(commands.reauth).toHaveBeenCalledWith('mcp:pg')

    // Click GitHub connector card -> opens full PluginPage directly.
    fireEvent.click(screen.getByRole('button', { name: 'GitHub' }))
    expect(screen.getByRole('heading', { name: 'GitHub' })).toBeTruthy()
    expect(screen.getAllByText(en.connected).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: en.testConnection }))
    await waitFor(() => { expect(commands.testConnector).toHaveBeenCalledWith('mcp:gh') })
    fireEvent.click(screen.getByRole('button', { name: en.disconnect }))
    await waitFor(() => { expect(commands.setEnabled).toHaveBeenCalledWith('mcp:gh', false) })
    fireEvent.click(screen.getByRole('button', { name: en.backToCustomize }))

    // Click Postgres failing connector -> retry from detail banner.
    fireEvent.click(screen.getByRole('button', { name: 'Postgres' }))
    const pgRegion = screen.getByRole('region', { name: 'Postgres' })
    fireEvent.click(within(within(pgRegion).getByRole('alert')).getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(commands.reauth).toHaveBeenCalledWith('mcp:pg') })
  })

  it('pre-fills curated templates and validates / tests connection in AddConnectorDialog before saving', async () => {
    const commands = mount(model())
    fireEvent.click(screen.getByRole('button', { name: en.addAction }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.addMcpConnector }))
    const dialog = screen.getByRole('dialog')
    // Click Linear template chip -> pre-fills real Linear MCP URL.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Linear' }))
    expect(within(dialog).getByLabelText<HTMLInputElement>(en.name).value).toBe('linear')
    expect(within(dialog).getByLabelText<HTMLInputElement>(en.connectorUrl).value).toBe('https://mcp.linear.app/mcp')

    // Invalid URL shows inline error without calling testConnector.
    fireEvent.change(within(dialog).getByLabelText(en.connectorUrl), { target: { value: 'not-a-url' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en.testConnection }))
    expect(within(dialog).getByRole('alert').textContent).toContain(en.connectorTestInvalidUrl)
    expect(commands.testConnector).not.toHaveBeenCalled()

    // Valid URL runs real host testConnector and shows inline success banner.
    fireEvent.change(within(dialog).getByLabelText(en.connectorUrl), { target: { value: 'https://mcp.linear.app/mcp' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en.testConnection }))
    await waitFor(() => {
      expect(commands.testConnector).toHaveBeenCalledWith('mcp:linear', { auth: 'oauth', transport: 'streamable-http', target: 'https://mcp.linear.app/mcp' })
    })
    expect(await within(dialog).findByRole('status')).toHaveProperty('textContent', 'Connected (1 tools)')

    // Connect saves the connector.
    fireEvent.click(within(dialog).getByRole('button', { name: en.connect }))
    await waitFor(() => {
      expect(commands.install).toHaveBeenCalledWith('mcp:linear', { auth: 'oauth', transport: 'streamable-http', target: 'https://mcp.linear.app/mcp' })
    })
  })
})

describe('Marketplace view', () => {
  it('lists bundles and curated MCP templates, filters by source, hides installed, and opens full detail directly', async () => {
    const commands = mount(model())
    switchView(en.viewMarketplace)
    expect(screen.getAllByText(en.installed).length).toBeGreaterThan(0)
    // Curated templates such as Linear and Cloudflare appear in Marketplace.
    expect(screen.getByRole('button', { name: 'Linear' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Cloudflare' })).toBeTruthy()

    // Click arXiv bundle -> opens full PluginPage directly, install works.
    fireEvent.click(screen.getByRole('button', { name: 'arXiv' }))
    expect(screen.getByRole('heading', { name: 'arXiv' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.install }))
    await waitFor(() => { expect(commands.install).toHaveBeenCalledWith('arxiv') })
    fireEvent.click(screen.getByRole('button', { name: en.backToCustomize }))

    // Source filtering & hide installed.
    fireEvent.click(screen.getByRole('button', { name: en.community }))
    expect(screen.queryByRole('button', { name: 'Web search' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Release helper' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.official }))
    fireEvent.click(screen.getByRole('button', { name: en.hideInstalled }))
    expect(screen.queryByRole('button', { name: 'Web search' })).toBeNull()
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'zzz' } })
    expect(screen.getByText(en.noMatches)).toBeTruthy()
  })
})

describe('Skills shelf & full SkillDetailPage', () => {
  it('lists skills by scope, toggles, creates with validation, and opens full SkillDetailPage directly', async () => {
    const commands = mount(model({
      skills: [
        skill({ by: 'a1', agents: ['ghost-agent'] }),
        skill({ id: 's2', name: ['拉取', 'pr-review'], scope: 'plugin', from: '@moonweaveai/orsus-experimental-git-profile', draft: true, agents: [] }),
        skill({ id: 's3', name: ['个', 'mine'], scope: 'personal', on: false, agents: [] }),
      ],
    }))
    clickFilter(en.filterSkills)
    fireEvent.click(screen.getByRole('switch', { name: 'Enable release-notes' }))
    await waitFor(() => { expect(commands.setSkillOn).toHaveBeenCalledWith('s1', false) })

    // Open full SkillDetailPage for release-notes: author tag, 3 prompts, delete flow.
    fireEvent.click(screen.getByRole('button', { name: 'release-notes' }))
    expect(screen.getByRole('heading', { name: 'release-notes' })).toBeTruthy()
    expect(screen.getByText('Created by Atlas')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: en.tryAsking })).getAllByRole('button')).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: en.delete }))
    expect(within(screen.getByRole('dialog')).getByText(/ghost-agent/)).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }))
    await waitFor(() => { expect(commands.deleteSkill).toHaveBeenCalledWith('s1') })

    // Plugin-scoped skill is read-only and humanizes `@moonweaveai/orsus-*` source.
    fireEvent.click(screen.getByRole('button', { name: 'pr-review' }))
    expect(screen.getByRole('button', { name: en.edit })).toHaveProperty('disabled', true)
    expect(document.body.textContent).not.toContain('@moonweaveai/orsus-')
    expect(screen.getByText('Git')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.backToCustomize }))

    // Create new skill via + Add menu.
    fireEvent.click(screen.getByRole('button', { name: en.addAction }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.addSkillAction }))
    const dialog = screen.getByRole('dialog')
    const save = within(dialog).getByRole('button', { name: en.create }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    const name = within(dialog).getByLabelText(en.name)
    fireEvent.change(name, { target: { value: 'Bad Name' } })
    expect(within(dialog).getByText(en.lowercaseLettersDigitsAndHyphens)).toBeTruthy()
    fireEvent.change(name, { target: { value: 'ship-it' } })
    fireEvent.change(within(dialog).getByLabelText(en.description), { target: { value: 'Ship it' } })
    fireEvent.change(within(dialog).getByLabelText('SKILL.md'), { target: { value: 'Do it' } })
    fireEvent.click(save)
    await waitFor(() => { expect(commands.saveSkill).toHaveBeenCalledWith({ name: 'ship-it', desc: 'Ship it', body: 'Do it', scope: 'space', agents: [] }, undefined) })

    // Empty skills tab does not duplicate the primary create button alongside PageHeader's + Add.
    cleanup()
    mount(model({ skills: [] }))
    clickFilter(en.filterSkills)
    expect(screen.getByText(en.noSkillsYet)).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.newSkill })).toBeNull()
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

describe('Plugin page of a removed plugin', () => {
  it('shows the not-found state with a way back', () => {
    const onBack = vi.fn()
    render(<PluginPage t={t} model={model()} item={undefined} backLabel={en.backToCustomize} onBack={onBack} onEnable={vi.fn()} onInstall={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByText(en.pluginNotFound)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.backToCustomize }))
    expect(onBack).toHaveBeenCalled()
  })
  it('handles an uninstalled connector with unknown or missing agents', () => {
    const onInstall = vi.fn()
    render(<PluginPage t={t} model={model()} item={plugin({ id: 'mcp:new', kind: 'connector', installed: false, on: false, agents: ['ghost-agent'] })} backLabel={en.backToCustomize} onBack={vi.fn()} onEnable={vi.fn()} onInstall={onInstall} onRemove={vi.fn()} />)
    expect(screen.getByText(en.notConnected)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.connect }))
    expect(onInstall).toHaveBeenCalledWith('mcp:new')
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en.agents) }))
    expect(screen.getAllByText('ghost-agent').length).toBeGreaterThan(0)
    cleanup()
    render(<PluginPage t={t} model={model()} item={plugin({ id: 'no-ag', agents: [] })} backLabel={en.backToCustomize} onBack={vi.fn()} onEnable={vi.fn()} onInstall={vi.fn()} onRemove={vi.fn()} />)
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en.agents) }))
    expect(screen.getAllByText(en.noAgentUsesItYet).length).toBeGreaterThan(0)
  })
})

describe('Automations page', () => {
  function mountAutomations(value: CustomizeModel, overrides: Partial<Record<keyof CustomizeController, unknown>> = {}) {
    const commands = {
      reload: vi.fn(), setEnabled: vi.fn(async () => ok), install: vi.fn(async () => ok), remove: vi.fn(async () => ok), reauth: vi.fn(async () => ok),
      setSkillOn: vi.fn(async () => ok), saveSkill: vi.fn(async () => ok), deleteSkill: vi.fn(async () => ok), restoreSkill: vi.fn(async () => ok),
      setAutomationActive: vi.fn(async () => ok), runNow: vi.fn(async () => ok), saveAutomation: vi.fn(async () => ok), deleteAutomationItem: vi.fn(async () => ok),
      ...overrides,
    }
    render(<AutomationsPage t={t} useModel={select => select(value)} commands={commands as never} />)
    return commands
  }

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
      {
        kind: 'schedule', id: 'sc-3', title: 'Release checklist', owner: 'a1', cadence: 'Manual',
        on: true, overlap: 'skip', notify: true, history: [],
      },
    ],
  })

  it('lists automations, filters by trigger chip and search, toggles active state, and shows the empty view', async () => {
    const commands = mountAutomations(autoModel())
    expect(screen.getByText('Morning brief')).toBeTruthy()
    expect(screen.getByText('Triage alerts')).toBeTruthy()
    expect(screen.getAllByText(en.neverRun).length).toBeGreaterThan(0)
    expect(screen.getByText(en.succeeded)).toBeTruthy()
    expect(screen.getByText(en.failed)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.filterEvent }))
    expect(screen.queryByText('Morning brief')).toBeNull()
    expect(screen.getByText('Triage alerts')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.filterManual }))
    expect(screen.getByText('Release checklist')).toBeTruthy()
    expect(screen.queryByText('Triage alerts')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.all }))
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Morning brief' }))
    await waitFor(() => { expect(commands.setAutomationActive).toHaveBeenCalledWith('schedule', 'sc-1', false) })
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Triage alerts' }))
    await waitFor(() => { expect(commands.setAutomationActive).toHaveBeenCalledWith('automation', 'au-1', true) })
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'zzz' } })
    expect(screen.getByText(t('noAutomationsMatch', { q: 'zzz' }))).toBeTruthy()
    fireEvent.click(screen.getByLabelText(en.clearSearch))
    cleanup()
    mountAutomations(model({ automations: [] }))
    expect(screen.getByText(en.noAutomationsYet)).toBeTruthy()
    expect(screen.getByText(en.automationsEmptyHint)).toBeTruthy()
    // Only one primary "New automation" button (in PageHeader), never duplicated in EmptyState.
    expect(screen.getAllByRole('button', { name: en.newAutomation })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: en.newAutomation }))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('opens the automation peek to run, pause/resume, edit, duplicate, and delete items', async () => {
    const commands = mountAutomations(autoModel())
    fireEvent.click(screen.getByRole('cell', { name: 'Morning brief' }))
    const peek = screen.getByRole('complementary')
    expect(within(peek).getByText('Summarize overnight issues')).toBeTruthy()
    expect(within(peek).getByText(en.skipThisRun)).toBeTruthy()
    expect(within(peek).getByText(en.notifyMeInbox)).toBeTruthy()
    fireEvent.click(within(peek).getByRole('button', { name: en.runNow }))
    await waitFor(() => { expect(commands.runNow).toHaveBeenCalledWith('schedule', 'sc-1') })
    fireEvent.click(within(peek).getByRole('button', { name: en.pause }))
    await waitFor(() => { expect(commands.setAutomationActive).toHaveBeenCalledWith('schedule', 'sc-1', false) })
    fireEvent.click(within(peek).getByRole('button', { name: en.duplicate }))
    await waitFor(() => { expect(commands.saveAutomation).toHaveBeenCalledWith(expect.objectContaining({ title: 'Morning brief (copy)' }), undefined) })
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

  it('creates automations with structured Trigger & Action cards and never submits hardcoded agent owner when no agents exist', async () => {
    const commands = mountAutomations(autoModel())
    fireEvent.click(screen.getByRole('button', { name: en.newAutomation }))
    const dialog = screen.getByRole('dialog')
    fireEvent.keyDown(dialog, { key: 'Enter', metaKey: true })
    expect(commands.saveAutomation).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.newAutomation }))
    const editor = screen.getByRole('dialog')
    fireEvent.click(within(editor).getByRole('button', { name: en.autoTriggerWebhook }))
    fireEvent.click(within(editor).getByRole('button', { name: en.autoTriggerSchedule }))
    fireEvent.click(within(editor).getByRole('button', { name: en.freqCustom }))
    fireEvent.change(within(editor).getByLabelText(en.name), { target: { value: ' Weekly sync ' } })
    fireEvent.change(within(editor).getByLabelText(en.cadence), { target: { value: ' Mondays 10:00 ' } })
    fireEvent.click(within(editor).getByRole('button', { name: en.owner }))
    fireEvent.click(screen.getByRole('option', { name: /Quill/ }))
    fireEvent.click(within(editor).getByRole('button', { name: en.project }))
    fireEvent.click(screen.getByRole('option', { name: 'Launch' }))
    fireEvent.click(within(editor).getByRole('button', { name: en.queueIt }))
    fireEvent.click(within(editor).getByRole('switch', { name: en.notifyMeInbox }))
    fireEvent.change(within(editor).getByLabelText(en.instruction), { target: { value: ' Post summary ' } })
    fireEvent.click(within(editor).getByRole('button', { name: en.create }))
    await waitFor(() => {
      expect(commands.saveAutomation).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'schedule', title: 'Weekly sync', owner: 'a2', cadence: 'Mondays 10:00',
        overlap: 'queue', notify: false, project: 'proj-1', instruction: 'Post summary',
        actions: [{ kind: 'ask-resident', resident: 'a2', instruction: 'Post summary', autonomyCap: 2, budgetCap: 1 }],
      }), undefined)
    })
    cleanup()
    const commands2 = mountAutomations(model({ agents: [], projects: [], automations: [] }))
    fireEvent.click(screen.getAllByRole('button', { name: en.newAutomation })[0]!)
    const minimal = screen.getByRole('dialog')
    // Ask Agent is disabled when no agents exist and warning is shown.
    expect(within(minimal).getByRole<HTMLButtonElement>('button', { name: en.autoActAskAgent }).disabled).toBe(true)
    expect(within(minimal).getByText(en.autoNoAgentsWarning)).toBeTruthy()
    fireEvent.click(within(minimal).getByRole('button', { name: en.autoTriggerWebhook }))
    fireEvent.change(within(minimal).getByLabelText(en.name), { target: { value: 'On Deploy' } })
    fireEvent.change(within(minimal).getByLabelText(en.autoWebhookSlug), { target: { value: 'deploy' } })
    fireEvent.click(within(minimal).getByRole('button', { name: en.autoActHttp }))
    fireEvent.click(within(minimal).getByRole('button', { name: en.autoPresetFeishu }))
    fireEvent.click(within(minimal).getByRole('button', { name: en.create }))
    const feishuUrl: unknown = expect.stringContaining('open.feishu.cn')
    await waitFor(() => {
      expect(commands2.saveAutomation).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'automation',
        title: 'On Deploy',
        cadence: 'webhook:deploy',
        triggerSpec: { kind: 'webhook', hook: 'deploy' },
        actions: [expect.objectContaining({ kind: 'http', method: 'POST', url: feishuUrl })],
      }), undefined)
    })
    expect((commands2.saveAutomation as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).not.toHaveProperty('owner', 'agent')
  })

  it('renders real per-step ActionReceipts in AutomationPeek and keeps editor open on error', async () => {
    const withReceipts = model({
      automations: [{
        kind: 'automation',
        id: 'au-r',
        title: 'QQ Bot Relay',
        owner: 'a1',
        cadence: 'chat.message:qq',
        on: true,
        overlap: 'skip',
        notify: true,
        history: [{
          id: 'run-1',
          at: Date.UTC(2026, 10, 12, 9, 0),
          status: 'ok',
          outcome: 'succeeded',
          by: 'system',
          receipts: [{ index: 0, kind: 'http', status: 'done', detail: 'HTTP 200 ok', durationMs: 38 }],
        }],
      }],
    })
    mountAutomations(withReceipts, { saveAutomation: vi.fn(async () => ({ ok: false, key: 'reason.automation.invalid' })) })
    fireEvent.click(screen.getByRole('cell', { name: 'QQ Bot Relay' }))
    const peek = screen.getByRole('complementary')
    expect(within(peek).getByText('#1 http')).toBeTruthy()
    expect(within(peek).getByText('HTTP 200 ok')).toBeTruthy()
    // Keep editor open with inline alert when save fails.
    fireEvent.click(screen.getByRole('button', { name: en.newAutomation }))
    const dlg = screen.getByRole('dialog')
    fireEvent.change(within(dlg).getByLabelText(en.name), { target: { value: 'Bad rule' } })
    fireEvent.click(within(dlg).getByRole('button', { name: en.create }))
    expect(await within(dlg).findByRole('alert')).toHaveProperty('textContent', en['reason.automation.invalid'])
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('exposes separate Automations and Customize page containers and localized automation.paused-all copy', () => {
    mountAutomations(model())
    expect(document.querySelector('[data-automation-page]')).not.toBeNull()
    expect(document.querySelector('[data-auto-hintbar]')).not.toBeNull()
    expect(document.querySelector('[data-customize-page]')).toBeNull()
    cleanup()
    mount(model())
    expect(document.querySelector('[data-customize-page]')).not.toBeNull()
    expect(document.querySelector('[data-automation-page]')).toBeNull()
    expect(makeTranslate(en)('automation.paused-all', { count: 3 })).toBe('Paused 3 automation rules')
    expect(makeTranslate(zh)('automation.paused-all', { count: 3 })).toBe('已暂停 3 个自动化规则')
  })
})

describe('Structured tools, config slots, Feeds pill, Marketplace, and deep-link navigation', () => {
  it('renders structured tool objects, string tools, humanized component names (no raw @moonweaveai/orsus-*), and Settings config slots on PluginPage', () => {
    const renderSlot = vi.fn((slotName: string, owner: unknown, opts?: { readonly entryKey?: string }) => (
      <div data-testid={`${slotName}:${opts?.entryKey ?? ''}`}>{JSON.stringify(owner)}</div>
    ))
    const messagesBundle = plugin({
      id: '@moonweaveai/orsus-experimental-messages-profile',
      name: 'Messages',
      desc: 'WeChat & QQ messages',
      group: 'bundle',
      rows: [{ rowId: 'messages', moduleName: '@moonweaveai/orsus-experimental-messages', entryId: 'e-msg', enabled: true, fiberPhase: 'active' }],
      tools: [
        { name: 'read_messages', desc: 'Read synced chat history', perm: 'read' },
        'legacy_tool',
      ],
    })
    render(
      <PluginPage
        t={t}
        model={model({ plugins: [messagesBundle] })}
        item={messagesBundle}
        backLabel={en.backToCustomize}
        onBack={vi.fn()}
        onEnable={vi.fn()}
        onInstall={vi.fn()}
        onRemove={vi.fn()}
        renderSlot={renderSlot as never}
        configSlots={{ itemIds: ['feed'], bundleKeys: [], rowKeys: ['@moonweaveai/orsus-experimental-messages-profile#messages'], activationKeys: [] }}
      />,
    )
    // Zero raw @moonweaveai/orsus-* identifiers in visible UI.
    expect(document.body.textContent).not.toContain('@moonweaveai/orsus-')
    expect(screen.getByText('read_messages')).toBeTruthy()
    expect(screen.getByText('Read synced chat history')).toBeTruthy()
    expect(screen.getByText('legacy_tool')).toBeTruthy()
    // Tools sub-tab renders full tool list without per-tool permission badges.
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en.tools) }))
    expect(screen.getByText('read_messages')).toBeTruthy()
    expect(screen.queryByText(en.permRead)).toBeNull()
    // Settings sub-tab renders OneBot endpoint & mounted row config slots.
    fireEvent.click(screen.getByRole('tab', { name: en.settings }))
    expect(screen.getByText(/\/api\/automations\/onebot/)).toBeTruthy()
    const slotNode = screen.getByTestId('plugins.row.config:@moonweaveai/orsus-experimental-messages-profile#messages')
    expect(slotNode.closest('[data-plugin-config]')).not.toBeNull()
  })

  it('hides raw runtime plumbing from Plugins, mounts Feeds directly with data-plugin-config, and queries Marketplace', async () => {
    const market: MarketClient = {
      search: vi.fn(async () => [
        { id: '@org/market-plugin', name: 'Market Plugin', desc: 'From index', version: '1.2.0', spec: '@org/market-plugin@1.2.0', installed: false, official: false, indexTitle: 'Community Index' },
      ]),
    }
    const renderSlot = vi.fn((slotName: string, _owner: unknown, opts?: { readonly entryKey?: string }) => (
      <div data-testid={`${slotName}:${opts?.entryKey ?? ''}`}>Rendered Feed Center</div>
    ))
    const navTarget: CustomizeNavTarget = { seq: 1, tab: 'plugins', bundle: '@moonweaveai/orsus-experimental-messages-profile' }
    const commands = {
      reload: vi.fn(), setEnabled: vi.fn(async () => ok), install: vi.fn(async () => ok), remove: vi.fn(async () => ok), reauth: vi.fn(async () => ok),
      testConnector: vi.fn(async () => ({ ok: true, value: { ok: true, tools: [] } })),
      inspectExtensionSource: vi.fn(async () => ok),
      installExtensionFromSource: vi.fn(async () => ok),
      importMcpServersJson: vi.fn(async () => ok),
      setSkillOn: vi.fn(async () => ok), saveSkill: vi.fn(async () => ok), deleteSkill: vi.fn(async () => ok), restoreSkill: vi.fn(async () => ok),
      setAutomationActive: vi.fn(async () => ok), runNow: vi.fn(async () => ok), saveAutomation: vi.fn(async () => ok), deleteAutomationItem: vi.fn(async () => ok),
      testAutomation: vi.fn(async () => ok),
    }
    const richModel = model({
      plugins: [
        plugin({ id: 'feeds', name: 'Feeds', tier: 'core', group: 'capability', category: 'communication' }),
        plugin({ id: '@moonweaveai/orsus-experimental-messages-profile', name: 'Messages', group: 'bundle', category: 'communication', on: false }),
        plugin({ id: '@moonweaveai/orsus-tools', name: 'Core Tools Runtime', group: 'runtime', readOnly: true }),
      ],
    })
    render(
      <Customize
        t={t}
        useModel={select => select(richModel)}
        useNav={select => select(navTarget)}
        useConfigSlots={select => select({ itemIds: ['feed'], bundleKeys: [], rowKeys: [], activationKeys: [] })}
        renderSlot={renderSlot as never}
        market={market}
        commands={commands as never}
      />,
    )
    expect(screen.getByRole('heading', { name: 'Messages' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: en.settings }))
    expect(screen.getByText(/\/api\/automations\/onebot/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.backToCustomize }))
    // Raw runtime plumbing and dedicated Feeds capability are never duplicated in Plugins.
    expect(screen.queryByText('Core Tools Runtime')).toBeNull()
    expect(screen.getByText('Messages')).toBeTruthy()
    // Feeds pill mounts FeedPluginPage directly at full width with data-plugin-config and hides Customize's duplicate search box.
    expect(screen.getByPlaceholderText(en.searchCustomize)).toBeTruthy()
    clickFilter(en.filterFeeds)
    expect(screen.queryByPlaceholderText(en.searchCustomize)).toBeNull()
    const feedMount = screen.getByTestId('plugins.item:feed')
    expect(feedMount).toBeTruthy()
    expect(feedMount.closest('[data-plugin-config]')).not.toBeNull()
    // Marketplace queries remote index and never shows runtime plumbing.
    switchView(en.viewMarketplace)
    expect(screen.getByPlaceholderText(en.searchCustomize)).toBeTruthy()
    expect(screen.queryByText('Core Tools Runtime')).toBeNull()
    expect(await screen.findByText('Market Plugin')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: en.install }).at(-1)!)
    await waitFor(() => { expect(commands.install).toHaveBeenCalledWith('@org/market-plugin', { spec: '@org/market-plugin@1.2.0' }) })
    // Legacy SourceDialog is retired; + Add routes external Git URLs through AddFromInternetDialog -> installExtensionFromSource.
    fireEvent.click(screen.getByRole('button', { name: en.addAction }))
    expect(screen.queryByRole('menuitem', { name: en.installPluginAction })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: en.addFromInternetAction }))
    const internetDlg = screen.getByRole('dialog')
    fireEvent.change(within(internetDlg).getByLabelText(en.addFromInternetInputLabel), { target: { value: 'https://github.com/org/ext.git' } })
    fireEvent.click(within(internetDlg).getByRole('button', { name: en.installAndEnable }))
    await waitFor(() => { expect(commands.installExtensionFromSource).toHaveBeenCalledWith({ source: 'https://github.com/org/ext.git' }) })
  })
})

describe('Shelf cards and detail pages for uncommon item states', () => {
  it('shows plugin errors, installs from the connector shelf, and falls back to the connector label', async () => {
    const commands = mount(model({
      plugins: [
        plugin({ id: 'broken', name: 'Broken', error: 'Failed to start' }),
        plugin({ id: 'blank', name: 'Blank error', error: '' }),
      ],
      connectors: [
        plugin({ id: 'mcp:figma', kind: 'connector', name: 'Figma', installed: false, on: false, desc: '' }),
      ],
    }))
    expect(screen.getByText('Failed to start')).toBeTruthy()
    expect(screen.getAllByText(en.connector).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: en.connect }))
    await waitFor(() => { expect(commands.install).toHaveBeenCalledWith('mcp:figma') })
  })

  it('shows source and transport on plugin pages for a community plugin and a stdio connector', () => {
    mount(model({ connectors: [plugin({ id: 'mcp:local', kind: 'connector', name: 'Local', transport: 'stdio' })] }))
    fireEvent.click(screen.getByRole('button', { name: 'Release helper' }))
    expect(screen.getAllByText(en.space).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: en.backToCustomize }))
    fireEvent.click(screen.getByRole('button', { name: 'Local' }))
    expect(screen.getAllByText(en.connectorTransportStdio).length).toBeGreaterThan(0)
  })

  it('turns a skill on from its shelf card, opens a disabled skill page, and reports an empty skill search', async () => {
    const commands = mount(model())
    clickFilter(en.filterSkills)
    fireEvent.click(screen.getByRole('switch', { name: 'Enable mine' }))
    await waitFor(() => { expect(commands.setSkillOn).toHaveBeenCalledWith('s3', true) })
    fireEvent.click(screen.getByRole('button', { name: 'mine' }))
    expect(screen.getAllByText(en.disabled).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: en.backToCustomize }))
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'zzz' } })
    expect(screen.getByText('No skills match “zzz”')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.newSkill }))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('installs a remote market entry from the marketplace card, with its package spec', async () => {
    const market: MarketClient = {
      search: vi.fn(async () => [
        { id: 'remote-a', name: 'Remote A', desc: 'Remote', installed: false, official: true, spec: 'remote-a@1' },
        { id: 'remote-b', name: 'Remote B', desc: 'Remote', installed: false, official: false },
      ]),
    }
    const commands = {
      reload: vi.fn(), setEnabled: vi.fn(async () => ok), install: vi.fn(async () => ok), remove: vi.fn(async () => ok), reauth: vi.fn(async () => ok),
    }
    render(<Customize t={t} useModel={select => select(model())} commands={commands as never} market={market} />)
    switchView(en.viewMarketplace)
    const bundle = await screen.findByRole('button', { name: 'arXiv' })
    fireEvent.click(within(bundle.parentElement!).getByRole('button', { name: en.install }))
    await waitFor(() => { expect(commands.install).toHaveBeenCalledWith('arxiv') })
    const card = await screen.findByRole('button', { name: 'Remote A' })
    fireEvent.click(within(card.parentElement!).getByRole('button', { name: en.install }))
    await waitFor(() => { expect(commands.install).toHaveBeenCalledWith('remote-a', { spec: 'remote-a@1' }) })
    fireEvent.click(within(screen.getByRole('button', { name: 'Remote B' }).parentElement!).getByRole('button', { name: en.install }))
    await waitFor(() => { expect(commands.install).toHaveBeenCalledWith('remote-b') })
    fireEvent.click(screen.getByRole('button', { name: 'Remote B' }))
    expect(screen.getByRole('heading', { name: 'Remote B' })).toBeTruthy()
  })

  it('keeps filter pills anchored as the first toolbar child across Feeds switching and wraps detail back buttons', () => {
    mount(model())
    const filterGroup = screen.getByRole('group', { name: en.filters })
    const toolbar = filterGroup.parentElement!
    expect(toolbar.firstElementChild).toBe(filterGroup)
    expect(screen.getByLabelText(en.search)).toBeTruthy()

    clickFilter(en.filterFeeds)
    expect(toolbar.firstElementChild).toBe(filterGroup)
    expect(screen.queryByLabelText(en.search)).toBeNull()

    clickFilter(en.filterAll)
    fireEvent.click(screen.getByRole('button', { name: 'Web search' }))
    const pluginBack = screen.getByRole('button', { name: en.backToCustomize })
    expect(pluginBack.parentElement?.getAttribute('data-w')).toBeNull()
    expect(pluginBack.parentElement?.parentElement?.getAttribute('data-w')).toBe('wide')
    fireEvent.click(pluginBack)

    fireEvent.click(screen.getByRole('button', { name: 'release-notes' }))
    const skillBack = screen.getByRole('button', { name: en.backToCustomize })
    expect(skillBack.parentElement?.getAttribute('data-w')).toBeNull()
    expect(skillBack.parentElement?.parentElement?.getAttribute('data-w')).toBe('wide')
  })
})

describe('Semantic domain shelves, env/cwd connectors, real MCP JSON import, 64KB skills, and Add from Internet', () => {
  it('groups extensions into collapsible domain shelves, filters by domain pills with counts, and searches by tags/category', () => {
    mount(model())
    const domainBar = screen.getByRole('group', { name: en.domainFilters })
    expect(within(domainBar).getByRole('button', { name: /^Development · \d+$/ })).toBeTruthy()
    expect(within(domainBar).getByRole('button', { name: /^Research & Search · \d+$/ })).toBeTruthy()

    // Collapse the Development shelf and expand it again.
    const collapseDev = screen.getByRole('button', { name: t('collapseSection', { name: en['cat.development'] }) })
    expect(collapseDev.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(collapseDev)
    expect(screen.queryByRole('button', { name: 'GitHub' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: t('expandSection', { name: en['cat.development'] }) }))
    expect(screen.getByRole('button', { name: 'GitHub' })).toBeTruthy()

    // Filter to Research & Search domain pill -> only research items stay visible.
    fireEvent.click(within(domainBar).getByRole('button', { name: /^Research & Search · \d+$/ }))
    expect(screen.getByRole('button', { name: 'Web search' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'GitHub' })).toBeNull()

    // Reset to All domains and search by tag (`ci` on Release helper).
    fireEvent.click(within(domainBar).getByRole('button', { name: /^All · \d+$/ }))
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'ci' } })
    expect(screen.getByRole('button', { name: 'Release helper' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Web search' })).toBeNull()
  })

  it('edits Environment Variables and Working Directory in AddConnectorDialog and forwards both to testConnector and install', async () => {
    const commands = mount(model())
    fireEvent.click(screen.getByRole('button', { name: en.addAction }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.addMcpConnector }))
    const dialog = screen.getByRole('dialog')

    // Click Slack local template -> switches to local mode and pre-seeds SLACK_BOT_TOKEN & SLACK_TEAM_ID env rows.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Slack' }))
    const cwdInput = within(dialog).getByLabelText(en.workingDirLabel)
    fireEvent.change(cwdInput, { target: { value: '/workspace/bot' } })
    fireEvent.change(within(dialog).getByLabelText(`${en.envValuePlaceholder} 1`), { target: { value: 'xoxb-123' } })
    fireEvent.change(within(dialog).getByLabelText(`${en.envValuePlaceholder} 2`), { target: { value: 'T999' } })
    // Add one extra custom env variable row too.
    fireEvent.click(within(dialog).getByRole('button', { name: en.addEnvVar }))
    fireEvent.change(within(dialog).getByLabelText(`${en.envKeyPlaceholder} 3`), { target: { value: 'LOG_LEVEL' } })
    fireEvent.change(within(dialog).getByLabelText(`${en.envValuePlaceholder} 3`), { target: { value: 'debug' } })

    fireEvent.click(within(dialog).getByRole('button', { name: en.testConnection }))
    await waitFor(() => {
      expect(commands.testConnector).toHaveBeenCalledWith('mcp:slack', {
        auth: 'local',
        transport: 'stdio',
        target: 'npx -y @modelcontextprotocol/server-slack',
        env: { SLACK_BOT_TOKEN: 'xoxb-123', SLACK_TEAM_ID: 'T999', LOG_LEVEL: 'debug' },
        cwd: '/workspace/bot',
      })
    })

    fireEvent.click(within(dialog).getByRole('button', { name: en.connect }))
    await waitFor(() => {
      expect(commands.install).toHaveBeenCalledWith('mcp:slack', {
        auth: 'local',
        transport: 'stdio',
        target: 'npx -y @modelcontextprotocol/server-slack',
        env: { SLACK_BOT_TOKEN: 'xoxb-123', SLACK_TEAM_ID: 'T999', LOG_LEVEL: 'debug' },
        cwd: '/workspace/bot',
      })
    })
  })

  it('imports full { "mcpServers": ... } JSON in ExchangeDialog via importMcpServersJson instead of dropping fields', async () => {
    const commands = mount(model())
    fireEvent.click(screen.getByRole('button', { name: en.moreActions }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.importMcpJson }))
    const dialog = screen.getByRole('dialog')
    const fullPayload = JSON.stringify({
      mcpServers: {
        github: { command: 'npx', args: ['-y', '@mcp/github'], env: { GITHUB_TOKEN: 'ghp_1' } },
        linear: { url: 'https://mcp.linear.app/mcp', headers: { Authorization: 'Bearer x' } },
      },
    })
    fireEvent.change(within(dialog).getByLabelText(en.importJsonLabel), { target: { value: fullPayload } })
    expect(within(dialog).getByRole('status').textContent).toContain('github')
    expect(within(dialog).getByRole('status').textContent).toContain('linear')

    fireEvent.click(within(dialog).getByRole('button', { name: en.install }))
    await waitFor(() => {
      expect(commands.importMcpServersJson).toHaveBeenCalledWith(fullPayload)
    })
  })

  it('allows 64KB skill bodies and direct SKILL.md URL import inside SkillEditor', async () => {
    const commands = mount(model(), {
      inspectExtensionSource: vi.fn(async () => ({
        ok: true,
        value: {
          track: 'skill',
          source: 'https://raw.githubusercontent.com/acme/s/main/SKILL.md',
          name: 'imported-audit',
          description: 'Audit PRs automatically',
          category: 'development',
          tags: ['development'],
          mcpServers: [],
          skills: [{
            slug: 'imported-audit',
            name: 'imported-audit',
            description: 'Audit PRs automatically',
            body: 'Long body '.repeat(600),
            markdown: '---\nname: imported-audit\n---\n',
            category: 'development',
            tags: ['development'],
            source: 'https://raw.githubusercontent.com/acme/s/main/SKILL.md',
            version: '1.0.0',
            digest: 'abc',
          }],
          warnings: [],
        },
      })),
    })
    fireEvent.click(screen.getByRole('button', { name: en.addAction }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.addSkillAction }))
    const dialog = screen.getByRole('dialog')

    fireEvent.change(within(dialog).getByLabelText(en.importSkillUrlLabel), {
      target: { value: 'https://raw.githubusercontent.com/acme/s/main/SKILL.md' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: en.importSkillUrlAction }))

    await waitFor(() => {
      expect(within(dialog).getByLabelText<HTMLInputElement>(en.name).value).toBe('imported-audit')
    })
    expect(within(dialog).getByLabelText<HTMLTextAreaElement>('SKILL.md').value.length).toBeGreaterThan(4000)
    const createBtn = within(dialog).getByRole<HTMLButtonElement>('button', { name: en.create })
    expect(createBtn.disabled).toBe(false)
    fireEvent.click(createBtn)
    await waitFor(() => {
      expect(commands.saveSkill).toHaveBeenCalledWith(expect.objectContaining({
        name: 'imported-audit',
        desc: 'Audit PRs automatically',
        category: 'development',
      }), undefined)
    })
  })

  it('auto-detects pasted internet sources in AddFromInternetDialog and installs with env, cwd, and category', async () => {
    const commands = mount(model())
    fireEvent.click(screen.getByRole('button', { name: en.addFromInternetShort }))
    const dialog = screen.getByRole('dialog')

    fireEvent.change(within(dialog).getByLabelText(en.addFromInternetInputLabel), {
      target: { value: 'npx -y @modelcontextprotocol/server-slack' },
    })
    expect(within(dialog).getByRole('status').textContent).toContain(en['detectedTrack.mcp-server'])

    fireEvent.click(within(dialog).getByRole('button', { name: en.detectSource }))
    await waitFor(() => {
      expect(commands.inspectExtensionSource).toHaveBeenCalledWith('npx -y @modelcontextprotocol/server-slack')
    })

    fireEvent.change(within(dialog).getByLabelText(`${en.envValuePlaceholder} 1`), { target: { value: 'xoxb-live' } })
    fireEvent.change(within(dialog).getByLabelText(en.workingDirLabel), { target: { value: '/tmp/slack' } })

    fireEvent.click(within(dialog).getByRole('button', { name: en.installAndEnable }))
    await waitFor(() => {
      expect(commands.installExtensionFromSource).toHaveBeenCalledWith({
        source: 'npx -y @modelcontextprotocol/server-slack',
        name: 'slack',
        category: 'communication',
        env: { SLACK_BOT_TOKEN: 'xoxb-live' },
        cwd: '/tmp/slack',
      })
    })
  })

  it('registers external marketplace catalogs via AddMarketplaceDialog with auto-inferred branch/subpath and refreshes Marketplace', async () => {
    let added = false
    const registerCatalog = vi.fn(async () => {
      added = true
      return { ok: true as const, url: 'https://raw.githubusercontent.com/openai/plugins/main/catalog/marketplace.json', title: 'OpenAI Plugins', entriesCount: 1 }
    })
    const market: MarketClient = {
      search: vi.fn(async () => added
        ? [{ id: 'codex-helper', name: 'Codex Helper', desc: 'External catalog plugin', installed: false, official: false, indexTitle: 'OpenAI Plugins', kind: 'plugin' as const }]
        : []),
      registerCatalog,
    }
    const commands = {
      reload: vi.fn(), setEnabled: vi.fn(async () => ok), install: vi.fn(async () => ok), remove: vi.fn(async () => ok), reauth: vi.fn(async () => ok),
      inspectExtensionSource: vi.fn(async () => ok), installExtensionFromSource: vi.fn(async () => ok), importMcpServersJson: vi.fn(async () => ok),
      testConnector: vi.fn(async () => ok), setSkillOn: vi.fn(async () => ok), saveSkill: vi.fn(async () => ok), deleteSkill: vi.fn(async () => ok),
      restoreSkill: vi.fn(async () => ok), setAutomationActive: vi.fn(async () => ok), runNow: vi.fn(async () => ok), saveAutomation: vi.fn(async () => ok),
      deleteAutomationItem: vi.fn(async () => ok), testAutomation: vi.fn(async () => ok),
    }
    render(<Customize t={t} useModel={select => select(model())} commands={commands as never} market={market} />)
    fireEvent.click(screen.getByRole('button', { name: en.addAction }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.addMarketplaceAction }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.addMarketplaceInputLabel), {
      target: { value: 'https://github.com/openai/plugins/tree/main/catalog' },
    })
    expect(within(dialog).getByLabelText<HTMLInputElement>(en.addMarketplaceBranchLabel).value).toBe('main')
    expect(within(dialog).getByLabelText<HTMLInputElement>(en.addMarketplaceSubpathLabel).value).toBe('catalog')
    fireEvent.click(within(dialog).getByRole('button', { name: en.addMarketplaceSubmit }))
    await waitFor(() => {
      expect(registerCatalog).toHaveBeenCalledWith({
        source: 'https://github.com/openai/plugins/tree/main/catalog',
        branch: 'main',
        subpath: 'catalog',
      })
    })
    expect(await screen.findByText('Codex Helper')).toBeTruthy()
  })

  it('exports full round-trippable mcp.json preserving command, args, url, transport, env keys, and headers keys', async () => {
    const richConnectors = model({
      connectors: [
        plugin({
          id: 'mcp:postgres',
          kind: 'connector',
          name: 'Postgres',
          transport: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-postgres', 'postgresql://localhost/db'],
          cwd: '/tmp/db',
          envKeys: ['PGPASSWORD'],
          conn: 'ok',
        }),
        plugin({
          id: 'mcp:linear',
          kind: 'connector',
          name: 'Linear',
          transport: 'streamable-http',
          url: 'https://mcp.linear.app/mcp',
          headerKeys: ['Authorization'],
          conn: 'ok',
        }),
      ],
    })
    const commands = mount(richConnectors)
    fireEvent.click(screen.getByRole('button', { name: en.moreActions }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.exportMcpJson }))
    const exportDialog = screen.getByRole('dialog')
    const exportedJson = within(exportDialog).getByLabelText<HTMLTextAreaElement>(en.importJsonLabel).value
    const parsed = JSON.parse(exportedJson) as { mcpServers: Record<string, Record<string, unknown>> }
    expect(parsed.mcpServers['postgres']).toEqual({
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-postgres', 'postgresql://localhost/db'],
      cwd: '/tmp/db',
      env: { PGPASSWORD: '' },
    })
    expect(parsed.mcpServers['linear']).toEqual({
      transport: 'streamable-http',
      url: 'https://mcp.linear.app/mcp',
      headers: { Authorization: '' },
    })
    // Round-trip directly back into AddFromInternetDialog!
    fireEvent.click(within(exportDialog).getAllByRole('button', { name: en.close })[0]!)
    fireEvent.click(screen.getByRole('button', { name: en.addFromInternetShort }))
    const internetDlg = screen.getByRole('dialog')
    fireEvent.change(within(internetDlg).getByLabelText(en.addFromInternetInputLabel), { target: { value: exportedJson } })
    expect(within(internetDlg).getByRole('status').textContent).toContain(en['detectedTrack.mcp-server'])
    fireEvent.click(within(internetDlg).getByRole('button', { name: en.installAndEnable }))
    await waitFor(() => {
      expect(commands.installExtensionFromSource).toHaveBeenCalledWith({ source: exportedJson })
    })
  })
})

describe('Capability install recovery and zero-exec preview invariants (L10)', () => {
  function mountWithInbox(overrides: Partial<Record<keyof CustomizeController, unknown>> = {}) {
    const openInbox = vi.fn()
    const commands = {
      reload: vi.fn(), setEnabled: vi.fn(async () => ok), install: vi.fn(async () => ok), remove: vi.fn(async () => ok), reauth: vi.fn(async () => ok),
      setAccess: vi.fn(async () => ok), testConnector: vi.fn(async () => ok),
      inspectExtensionSource: vi.fn(async () => ({
        ok: true,
        value: {
          track: 'mcp-server',
          source: 'npx -y @modelcontextprotocol/server-slack',
          name: 'slack',
          description: 'Slack MCP server',
          category: 'communication',
          tags: ['slack'],
          mcpServers: [{ serverName: 'slack', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-slack'], auth: 'local', category: 'communication', tags: ['slack'] }],
          skills: [],
          warnings: [],
        },
      })),
      installExtensionFromSource: vi.fn(async () => ok),
      importMcpServersJson: vi.fn(async () => ok),
      setSkillOn: vi.fn(async () => ok), saveSkill: vi.fn(async () => ok), deleteSkill: vi.fn(async () => ok), restoreSkill: vi.fn(async () => ok),
      setAutomationActive: vi.fn(async () => ok), runNow: vi.fn(async () => ok), saveAutomation: vi.fn(async () => ok), deleteAutomationItem: vi.fn(async () => ok),
      testAutomation: vi.fn(async () => ok),
      ...overrides,
    }
    render(<Customize t={t} useModel={select => select(model())} commands={commands as never} openInbox={openInbox} />)
    return { commands, openInbox }
  }

  it('keeps Inspect preview-only without calling installExtensionFromSource, install, or setEnabled', async () => {
    const { commands } = mountWithInbox()
    fireEvent.click(screen.getByRole('button', { name: en.addFromInternetShort }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.addFromInternetInputLabel), {
      target: { value: 'npx -y @modelcontextprotocol/server-slack' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: en.detectSource }))
    await waitFor(() => {
      expect(within(dialog).getByText(en.previewZeroExecHint)).toBeTruthy()
    })
    expect(commands.inspectExtensionSource).toHaveBeenCalledTimes(1)
    expect(commands.installExtensionFromSource).not.toHaveBeenCalled()
    expect(commands.install).not.toHaveBeenCalled()
    expect(commands.setEnabled).not.toHaveBeenCalled()
  })

  it('shows pending draft link and Retry on CAPABILITY_APPROVAL_REQUIRED without calling setEnabled', async () => {
    const installExtensionFromSource = vi.fn(async () => ({
      ok: false as const, key: 'reason.CAPABILITY_APPROVAL_REQUIRED' as const, draftId: 'draft-42', retryable: true,
    }))
    const { commands, openInbox } = mountWithInbox({ installExtensionFromSource })
    fireEvent.click(screen.getByRole('button', { name: en.addFromInternetShort }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.addFromInternetInputLabel), {
      target: { value: 'https://github.com/acme/plugin' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: en.installAndEnable }))
    await waitFor(() => {
      expect(within(dialog).getByText(en['reason.CAPABILITY_APPROVAL_REQUIRED'])).toBeTruthy()
    })
    expect(within(dialog).getByText(en.pendingDraftRef.replace('{id}', 'draft-42'))).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: en.openInboxAction }))
    expect(openInbox).toHaveBeenCalledWith('draft-42')
    fireEvent.click(within(dialog).getByRole('button', { name: en.retry }))
    await waitFor(() => {
      expect(installExtensionFromSource).toHaveBeenCalledTimes(2)
    })
    expect(commands.setEnabled).not.toHaveBeenCalled()
  })

  it('shows digest-mismatch recovery with Re-inspect and never calls setEnabled', async () => {
    const { commands } = mountWithInbox({
      installExtensionFromSource: vi.fn(async () => ({
        ok: false as const, key: 'reason.CAPABILITY_DIGEST_MISMATCH' as const, retryable: true,
      })),
    })
    fireEvent.click(screen.getByRole('button', { name: en.addFromInternetShort }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.addFromInternetInputLabel), {
      target: { value: 'https://github.com/acme/plugin' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: en.installAndEnable }))
    await waitFor(() => {
      expect(within(dialog).getByText(en['reason.CAPABILITY_DIGEST_MISMATCH'])).toBeTruthy()
    })
    fireEvent.click(within(dialog).getByRole('button', { name: en.reinspectSource }))
    await waitFor(() => {
      expect(commands.inspectExtensionSource).toHaveBeenCalledWith('https://github.com/acme/plugin')
    })
    expect(commands.setEnabled).not.toHaveBeenCalled()
  })

  it('shows scope-denied recovery and invokes rollback on staged install failure without calling setEnabled', async () => {
    const rollback = vi.fn(async () => ok)
    const { commands } = mountWithInbox({
      installExtensionFromSource: vi.fn(async () => ({
        ok: false as const, key: 'reason.CAPABILITY_SCOPE_DENIED' as const, rollback,
      })),
    })
    fireEvent.click(screen.getByRole('button', { name: en.addFromInternetShort }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.addFromInternetInputLabel), {
      target: { value: 'https://github.com/acme/plugin' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: en.installAndEnable }))
    await waitFor(() => {
      expect(within(dialog).getByText(en['reason.CAPABILITY_SCOPE_DENIED'])).toBeTruthy()
    })
    fireEvent.click(within(dialog).getByRole('button', { name: en.rollbackAction }))
    await waitFor(() => {
      expect(rollback).toHaveBeenCalledTimes(1)
    })
    expect(commands.setEnabled).not.toHaveBeenCalled()
  })

  it('routes Retry back to Inspect after a failed Inspect without installing or closing (Q02-R7-INSPECT-RETRY-INSTALL)', async () => {
    const inspectExtensionSource = vi.fn()
      .mockResolvedValueOnce({ ok: false as const, key: 'reason.extension.fetch-failed' as const, retryable: true })
      .mockResolvedValueOnce({
        ok: true as const,
        value: {
          track: 'skill',
          source: 'https://github.com/acme/skills/tree/main/demo',
          name: 'demo',
          description: 'Demo skill',
          category: 'development',
          tags: ['demo'],
          mcpServers: [],
          skills: [{ slug: 'demo', name: 'demo', description: 'Demo skill', body: 'hi', markdown: '# demo', category: 'development', tags: [], source: 'https://github.com/acme/skills/tree/main/demo', version: '1.0.0', digest: 'sha256:abc' }],
          warnings: [],
        },
      })
    const { commands } = mountWithInbox({ inspectExtensionSource })
    fireEvent.click(screen.getByRole('button', { name: en.addFromInternetShort }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.addFromInternetInputLabel), {
      target: { value: 'https://github.com/acme/skills/tree/main/demo' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: en.detectSource }))
    await waitFor(() => {
      expect(within(dialog).getByText(en['reason.extension.fetch-failed'])).toBeTruthy()
    })
    fireEvent.click(within(dialog).getByRole('button', { name: en.retry }))
    await waitFor(() => {
      expect(within(dialog).getByText(en.previewZeroExecHint)).toBeTruthy()
    })
    expect(inspectExtensionSource).toHaveBeenCalledTimes(2)
    expect(commands.installExtensionFromSource).not.toHaveBeenCalled()
    expect(commands.install).not.toHaveBeenCalled()
    expect(commands.setEnabled).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('routes Retry back to Install after a failed Install without calling Inspect or setEnabled (Q02-R7-INSPECT-RETRY-INSTALL)', async () => {
    const installExtensionFromSource = vi.fn()
      .mockResolvedValueOnce({ ok: false as const, key: 'reason.extension.fetch-failed' as const, retryable: true })
      .mockResolvedValueOnce(ok)
    const { commands } = mountWithInbox({ installExtensionFromSource })
    fireEvent.click(screen.getByRole('button', { name: en.addFromInternetShort }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.addFromInternetInputLabel), {
      target: { value: 'https://github.com/acme/plugin' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: en.installAndEnable }))
    await waitFor(() => {
      expect(within(dialog).getByText(en['reason.extension.fetch-failed'])).toBeTruthy()
    })
    fireEvent.click(within(dialog).getByRole('button', { name: en.retry }))
    await waitFor(() => {
      expect(installExtensionFromSource).toHaveBeenCalledTimes(2)
    })
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(commands.inspectExtensionSource).not.toHaveBeenCalled()
    expect(commands.setEnabled).not.toHaveBeenCalled()
  })

  it('hides Retry after a failed rollback so installExtensionFromSource is never re-dispatched', async () => {
    const rollback = vi.fn<() => Promise<Outcome>>()
    rollback.mockResolvedValue({
      ok: false, key: 'reason.plugin.change-failed', retryable: true, rollback,
    })
    const installExtensionFromSource = vi.fn(async () => ({
      ok: false as const, key: 'reason.plugin.change-failed' as const, retryable: true, rollback,
    }))
    const { commands } = mountWithInbox({ installExtensionFromSource })
    fireEvent.click(screen.getByRole('button', { name: en.addFromInternetShort }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.addFromInternetInputLabel), {
      target: { value: 'https://github.com/acme/plugin' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: en.installAndEnable }))
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: en.rollbackAction })).toBeTruthy()
    })
    fireEvent.click(within(dialog).getByRole('button', { name: en.rollbackAction }))
    await waitFor(() => {
      expect(rollback).toHaveBeenCalledTimes(1)
    })
    expect(within(dialog).queryByRole('button', { name: en.retry })).toBeNull()
    expect(within(dialog).getByRole('button', { name: en.rollbackAction })).toBeTruthy()
    expect(installExtensionFromSource).toHaveBeenCalledTimes(1)
    expect(commands.setEnabled).not.toHaveBeenCalled()
  })
})
