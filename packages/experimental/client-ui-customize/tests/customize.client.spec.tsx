// @vitest-environment jsdom
/* oxlint-disable @stylistic/max-len -- one-line fixtures */
/** The Plugins page: the Apps, Plugins, and Skills tabs, curated MCP templates, full detail pages, and Automations. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { CustomizeController, CustomizeModel, Outcome } from '../src/client/controller.ts'
import { Customize } from '../src/client/Customize.tsx'
import { AppsSettings } from '../src/client/directory/AppsSettings.tsx'
import { PluginPage } from '../src/client/PluginPage.tsx'
import { en } from '../src/client/locales.ts'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { CustomizeNavTarget, MarketClient, PluginEntity, SkillEntity } from '../src/client/types.ts'

/** A button name with or without the keyboard hint the Button appends to it. */
const hinted = (label: string) => new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s*Ctrl\\+Enter|\\s*N)?$`)

beforeEach(() => { window.history.replaceState(null, '', '#/plugins/plugins') })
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
    setSkillOn: vi.fn(async () => ok), assignSkill: vi.fn(async () => ok), readSkillFile: vi.fn(async () => ({ ok: true, value: 'Companion content' })),
    saveSkill: vi.fn(async () => ok), deleteSkill: vi.fn(async () => ok), restoreSkill: vi.fn(async () => ok),
    setAutomationActive: vi.fn(async () => ok), runNow: vi.fn(async () => ok), saveAutomation: vi.fn(async () => ok), deleteAutomationItem: vi.fn(async () => ok), duplicateAutomationItem: vi.fn(async () => ok),
    testAutomation: vi.fn(async () => ok),
    ...overrides,
  }
  render(<Customize t={t} useModel={select => select(value)} commands={commands as never} />)
  return commands
}
const openTab = (name: string) => { fireEvent.click(screen.getByRole('tab', { name })) }
const addMenu = (item: string) => {
  fireEvent.click(screen.getByRole('button', { name: en.addAction }))
  fireEvent.click(screen.getByRole('menuitem', { name: item }))
}
const rowMenu = (name: string, item: string) => {
  fireEvent.click(screen.getByRole('button', { name: t('dir.moreFor', { name }) }))
  fireEvent.click(screen.getByRole('menuitem', { name: item }))
}
/** Open the filter menu and pick one entry, through its submenu when given. */
const pickFilter = (...path: readonly string[]) => {
  fireEvent.click(screen.getByRole('button', { name: en.filters }))
  path.forEach((name, index) => {
    const role = path.length === 1 ? 'menuitemcheckbox' : index === path.length - 1 ? 'menuitemradio' : 'menuitem'
    fireEvent.click(screen.getByRole(role, { name }))
  })
}
const installButton = (name: string) => screen.getByRole('button', { name: t('dir.installName', { name }) })

describe('Customize states', () => {
  it('leaves the create button out of the empty skills tab for a viewer', () => {
    window.history.replaceState(null, '', '#/plugins/skills')
    mount(model({ skills: [], viewer: true }))
    expect(screen.getByText(en.noSkillsYet)).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.newSkill })).toBeNull()
  })

  it('lists only the installed plugin’s bundled skills and switches and closes their instructions', () => {
    mount(model({
      plugins: [plugin({ pkg: '@test/web', rows: [{ rowId: 'tools', moduleName: '@test/tools' }] })],
      skills: [
        skill({ scope: 'plugin', providerModule: '@test/web' }),
        skill({ id: 'two', scope: 'plugin', providerModule: '@test/tools', name: ['校验', 'audit'], body: 'Second instructions' }),
        skill({ id: 'three', scope: 'plugin', providerModule: '@test/tools', name: ['检查', 'check'], body: '' }),
        skill({ id: 'other', scope: 'plugin', providerModule: '@other/web', from: 'Web search' }),
        skill({ id: 'private', scope: 'personal', providerModule: '@test/web' }),
      ],
    }))
    fireEvent.click(screen.getByRole('button', { name: 'Web search' }))
    const tab = screen.getByRole('tab', { name: /Skills/ })
    expect(tab.textContent).toContain('3')
    fireEvent.click(tab)
    fireEvent.click(screen.getByRole('button', { name: 'release-notes' }))
    expect(screen.getByText('Step one')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'audit' }))
    expect(screen.queryByText('Step one')).toBeNull()
    expect(screen.getByText('Second instructions')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'check' }))
    expect(screen.queryByText('Second instructions')).toBeNull()
    expect(screen.getByText(en.skillBodyUnavailable)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.close }))
    expect(screen.queryByText(en.skillBodyUnavailable)).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'check' }))
  })

  it('says on the tool and agent tabs of a plugin what will be listed there', () => {
    mount(model({ plugins: [plugin({ agents: [] })], agents: [] }))
    fireEvent.click(screen.getByRole('button', { name: 'Web search' }))
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en.tools) }))
    expect(screen.getByRole('heading', { name: en.pluginToolsEmpty })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en.agents) }))
    expect(screen.getByRole('heading', { name: en.pluginAgentsEmpty })).toBeTruthy()
  })

  it.each([
    ['skills', 'dir.tab.skills', '#/plugins/skills'],
    ['connectors', 'dir.tab.apps', '#/plugins'],
    ['plugins', 'dir.tab.plugins', '#/plugins/plugins'],
  ] as const)('leads the old %s address to its tab', (tab, key, address) => {
    window.history.replaceState(null, '', `#/customize/${tab}`)
    mount(model())
    expect(screen.getByRole('tab', { name: en[key], selected: true })).toBeTruthy()
    expect(window.location.hash).toBe(address)
  })

  it('follows an address change and ignores unknown addresses', () => {
    window.history.replaceState(null, '', '#/plugins')
    mount(model())
    act(() => { window.history.replaceState(null, '', '#/customize/nowhere'); window.dispatchEvent(new HashChangeEvent('hashchange')) })
    expect(window.location.hash).toBe('#/customize/nowhere')
    act(() => { window.history.replaceState(null, '', '#/customize/marketplace'); window.dispatchEvent(new HashChangeEvent('hashchange')) })
    expect(screen.getByRole('tab', { name: en['dir.tab.plugins'], selected: true })).toBeTruthy()
    expect(window.location.hash).toBe('#/plugins/plugins')
  })

  it('shows loading and an error with retry', () => {
    mount(model({ status: 'loading' }))
    expect(screen.getByLabelText(en.loading)).toBeTruthy()
    cleanup()
    const commands = mount(model({ status: 'error', online: false }))
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(commands.reload).toHaveBeenCalled()
  })
})

describe('Unified Installed hub & direct full detail pages (no empty side-peek)', () => {
  it('shows plugins, apps, and skills on their tabs, filters by the menu and search, and toggles items', async () => {
    const commands = mount(model())
    expect(screen.getByText(en.alwaysOn)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Web search' })).toBeTruthy()
    openTab(en['dir.tab.apps'])
    expect(screen.getByRole('button', { name: 'GitHub' })).toBeTruthy()
    openTab(en['dir.tab.skills'])
    expect(screen.getByRole('button', { name: 'release-notes' })).toBeTruthy()
    openTab(en['dir.tab.plugins'])

    fireEvent.click(screen.getByRole('switch', { name: 'Enable Web search' }))
    await waitFor(() => { expect(commands.setEnabled).toHaveBeenCalledWith('web', false) })
    await screen.findByText(en.disabled)

    pickFilter(en.enabled)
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
    expect(screen.getByText(en.noPluginsInThisView)).toBeTruthy()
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
    window.history.replaceState(null, '', '#/plugins')
    const commands = mount(model())
    rowMenu('Slack', en['dir.signInAgain'])
    rowMenu('Postgres', en.retry)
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
    fireEvent.click(within(dialog).getByRole('button', { name: hinted(en.connect) }))
    await waitFor(() => {
      expect(commands.install).toHaveBeenCalledWith('mcp:linear', { auth: 'oauth', transport: 'streamable-http', target: 'https://mcp.linear.app/mcp' })
    })
  })
})

describe('Marketplace results and templates', () => {
  it('lists bundles under Available and templates among apps, filters by source, hides installed, and opens full detail directly', async () => {
    const commands = mount(model())
    expect(screen.getByRole('region', { name: en['dir.group.available'] })).toBeTruthy()
    openTab(en['dir.tab.apps'])
    expect(screen.getByRole('button', { name: 'Linear' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Cloudflare' })).toBeTruthy()
    openTab(en['dir.tab.plugins'])

    // Click arXiv bundle -> opens full PluginPage directly, install works.
    fireEvent.click(screen.getByRole('button', { name: 'arXiv' }))
    expect(screen.getByRole('heading', { name: 'arXiv' })).toBeTruthy()
    expect(screen.getByText(en.notInstalled)).toBeTruthy()
    expect(screen.getByText(en.toolsAfterInstall)).toBeTruthy()
    expect(screen.getByText('scholar')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: hinted(en.install) }))
    await waitFor(() => { expect(commands.install).toHaveBeenCalledWith('arxiv') })
    fireEvent.click(screen.getByRole('button', { name: en.backToCustomize }))

    // Source filtering & hide installed.
    pickFilter(en['dir.filter.source'], en.community)
    expect(screen.queryByRole('button', { name: 'Web search' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Release helper' })).toBeTruthy()
    pickFilter(en['dir.filter.source'], en.official)
    pickFilter(en.hideInstalled)
    expect(screen.queryByRole('button', { name: 'Web search' })).toBeNull()
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'zzz' } })
    expect(screen.getByText('No plugins match “zzz”')).toBeTruthy()
  })
})

describe('Skills shelf & full SkillDetailPage', () => {
  it('shows the skill folders of the Host above the skills', () => {
    const renderSlot = vi.fn((name: string) => name === 'skills.folders' ? <p>Skill folders</p> : null)
    render(<Customize t={t} useModel={select => select(model())} commands={{} as never} renderSlot={renderSlot as never} />)
    expect(screen.queryByText('Skill folders')).toBeNull()
    openTab(en['dir.tab.skills'])
    expect(screen.getByText('Skill folders')).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Enable release-notes' })).toBeTruthy()
  })

  it('lists skills by scope, toggles, creates with validation, and opens full SkillDetailPage directly', async () => {
    const commands = mount(model({
      skills: [
        skill({ by: 'a1', agents: ['ghost-agent'] }),
        skill({ id: 's2', name: ['拉取', 'pr-review'], scope: 'plugin', from: '@moonweaveai/orsus-experimental-git-profile', draft: true, agents: [] }),
        skill({ id: 's3', name: ['个', 'mine'], scope: 'personal', on: false, agents: [] }),
      ],
    }))
    openTab(en['dir.tab.skills'])
    fireEvent.click(screen.getByRole('switch', { name: 'Enable release-notes' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Enable release-notes' }))
    await waitFor(() => { expect(commands.setSkillOn).toHaveBeenCalledWith('s1', false) })
    expect(commands.setSkillOn).toHaveBeenCalledTimes(1)

    // Open full SkillDetailPage for release-notes: author tag, 3 prompts, delete flow.
    fireEvent.click(screen.getByRole('button', { name: 'release-notes' }))
    expect(screen.getByRole('heading', { name: 'release-notes' })).toBeTruthy()
    expect(screen.getByText('Created by Atlas')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: en.tryAsking })).getAllByRole('button')).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: en.delete }))
    expect(within(screen.getByRole('dialog')).getByText(/ghost-agent/)).toBeTruthy()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: en.delete }))
    await waitFor(() => { expect(commands.deleteSkill).toHaveBeenCalledWith('s1') })

    // Plugin-scoped skill is read-only (no dead Edit button), humanizes `@moonweaveai/orsus-*` source, renders Markdown, and toggles per-agent assignment.
    fireEvent.click(screen.getByRole('button', { name: 'pr-review' }))
    expect(screen.queryByRole('button', { name: en.edit })).toBeNull()
    expect(document.body.textContent).not.toContain('@moonweaveai/orsus-')
    expect(screen.getAllByText('Git').length).toBeGreaterThan(0)
    fireEvent.click(within(screen.getByRole('region', { name: en['skill.agentAccess'] })).getByRole('switch', { name: 'Enable Atlas' }))
    await waitFor(() => { expect(commands.assignSkill).toHaveBeenCalledWith('s2', 'a1', true) })
    fireEvent.click(screen.getByRole('button', { name: en.backToCustomize }))

    // Create new skill via + Add menu.
    fireEvent.click(screen.getByRole('button', { name: en.addAction }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.addSkillAction }))
    const dialog = screen.getByRole('dialog')
    const save = within(dialog).getByRole('button', { name: hinted(en.create) }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    const name = within(dialog).getByLabelText(en.name)
    fireEvent.change(name, { target: { value: 'Bad Name' } })
    expect(within(dialog).getByText(en.lowercaseLettersDigitsAndHyphens)).toBeTruthy()
    fireEvent.change(name, { target: { value: 'ship-it' } })
    fireEvent.change(within(dialog).getByLabelText(en.description), { target: { value: 'Ship it' } })
    fireEvent.change(within(dialog).getByLabelText('SKILL.md'), { target: { value: 'Do it' } })
    fireEvent.click(save)
    await waitFor(() => { expect(commands.saveSkill).toHaveBeenCalledWith({ name: 'ship-it', desc: 'Ship it', body: 'Do it', scope: 'space', agents: [] }, undefined) })

    // The empty skills tab offers the next step in its own view.
    cleanup()
    mount(model({ skills: [] }))
    openTab(en['dir.tab.skills'])
    expect(screen.getByText(en.noSkillsYet)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.newSkill }))
    expect(screen.getByRole('dialog')).toBeTruthy()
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
  it('ignores clicks on a switch while its change is running and takes the earlier Undo away with the next change', async () => {
    const answers: ((outcome: Outcome) => void)[] = []
    const setEnabled = vi.fn(() => new Promise<Outcome>((resolve) => { answers.push(resolve) }))
    mount(model(), { setEnabled })
    const toggle = screen.getByRole('switch', { name: 'Enable Web search' })
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(setEnabled).toHaveBeenCalledTimes(1)
    await act(async () => { answers[0]?.({ ok: true, value: 'x', undo: vi.fn(async () => ok) }) })
    expect(screen.getByText(en.undo)).toBeTruthy()
    fireEvent.click(toggle)
    expect(setEnabled).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(en.undo)).toBeNull()
    await act(async () => { answers[1]?.(ok) })
    expect(screen.getByText(en.disabled)).toBeTruthy()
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
    render(<PluginPage onHookSecret={vi.fn()} t={t} model={model()} item={undefined} backLabel={en.backToCustomize} onBack={onBack} onEnable={vi.fn()} onInstall={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByText(en.pluginNotFound)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.backToCustomize }))
    expect(onBack).toHaveBeenCalled()
  })
  it('handles an uninstalled connector with unknown or missing agents', () => {
    const onInstall = vi.fn()
    render(<PluginPage onHookSecret={vi.fn()} t={t} model={model()} item={plugin({ id: 'mcp:new', kind: 'connector', installed: false, on: false, agents: ['ghost-agent'] })} backLabel={en.backToCustomize} onBack={vi.fn()} onEnable={vi.fn()} onInstall={onInstall} onRemove={vi.fn()} />)
    expect(screen.getByText(en.notConnected)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: hinted(en.connect) }))
    expect(onInstall).toHaveBeenCalledWith('mcp:new')
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en.agents) }))
    expect(screen.getAllByText('ghost-agent').length).toBeGreaterThan(0)
    cleanup()
    render(<PluginPage onHookSecret={vi.fn()} t={t} model={model()} item={plugin({ id: 'no-ag', agents: [] })} backLabel={en.backToCustomize} onBack={vi.fn()} onEnable={vi.fn()} onInstall={vi.fn()} onRemove={vi.fn()} />)
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en.agents) }))
    expect(screen.getAllByText(en.noAgentUsesItYet).length).toBeGreaterThan(0)
  })
})

describe('install scripts that wait for permission', () => {
  const blocked: Outcome = { ok: false, key: 'reason.plugin.builds-pending', pendingBuilds: ['esbuild', 'sharp'] }

  it('repeats a plugin install with the allowed packages', async () => {
    const install = vi.fn<CustomizeController['install']>().mockResolvedValueOnce(blocked).mockResolvedValue(ok)
    mount(model(), { install })
    fireEvent.click(screen.getByRole('button', { name: 'arXiv' }))
    fireEvent.click(screen.getByRole('button', { name: hinted(en.install) }))
    const dialog = await screen.findByRole('dialog', { name: en.buildsTitle })
    expect(dialog.textContent).toContain('esbuild')
    expect(dialog.textContent).toContain('sharp')
    fireEvent.click(within(dialog).getByRole('button', { name: en.buildsAllowAndRetry }))
    await waitFor(() => { expect(install).toHaveBeenLastCalledWith('arxiv', { approvedBuilds: ['esbuild', 'sharp'] }) })
    expect(await screen.findByText(en.installed)).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('installs nothing when the member cancels', async () => {
    const install = vi.fn<CustomizeController['install']>().mockResolvedValue(blocked)
    mount(model(), { install })
    fireEvent.click(screen.getByRole('button', { name: 'arXiv' }))
    fireEvent.click(screen.getByRole('button', { name: hinted(en.install) }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: en.buildsTitle })).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(install).toHaveBeenCalledTimes(1)
  })
})

describe('plugin changes that wait for the next start', () => {
  it('asks for a restart beside the result', async () => {
    const waiting: Outcome = { ok: true, value: { id: 'arxiv', restart: 'host-module' } }
    mount(model(), { install: vi.fn(async () => waiting) })
    fireEvent.click(screen.getByRole('button', { name: 'arXiv' }))
    fireEvent.click(screen.getByRole('button', { name: hinted(en.install) }))
    expect(await screen.findByText(en.restartToApply.replace('{done}', en.installed))).toBeTruthy()
  })
})

describe('Structured tools, config slots, Feeds pill, Marketplace, and deep-link navigation', () => {
  it('draws contributed buttons, tags, sections and the settings of one component on a plugin page', () => {
    const bundle = plugin({
      id: '@fixture/bundle', name: 'Fixture', group: 'bundle', version: '1.2.0',
      rows: [
        { rowId: 'one', moduleName: '@fixture/one', entryId: 'e-one', enabled: true },
        { rowId: 'two', moduleName: '@fixture/two', entryId: 'e-two', enabled: false },
      ],
    })
    const renderSlot = vi.fn((slotName: string, { subject }: { readonly subject: { readonly kind: string; readonly row?: { readonly rowId: string } } }) => (
      slotName === 'plugins.detail.section' && subject.row !== undefined ? <p>{`form of ${subject.row.rowId}`}</p> : <p>{`${slotName} ${subject.kind}`}</p>
    ))
    render(<PluginPage onHookSecret={vi.fn()} t={t} model={model({ plugins: [bundle] })} item={bundle} backLabel={en.backToCustomize}
      onBack={vi.fn()} onEnable={vi.fn()} onInstall={vi.fn()} onRemove={vi.fn()} renderSlot={renderSlot as never} />)
    for (const slot of ['actions', 'badge', 'section']) expect(screen.getByText(`plugins.detail.${slot} bundle`)).toBeTruthy()
    expect(renderSlot).toHaveBeenCalledWith('plugins.detail.actions', { subject: {
      kind: 'bundle',
      pkg: {
        name: '@fixture/bundle', version: '1.2.0', installed: true, availability: 'profile', official: bundle.tier !== 'workspace', enabled: bundle.on,
        rows: [{ rowId: 'one', moduleName: '@fixture/one', enabled: true }, { rowId: 'two', moduleName: '@fixture/two', enabled: false }],
      },
    } })
    // Only a running component has settings to open.
    const [open, ...others] = screen.getAllByRole('button', { name: /^Settings of / })
    expect(others).toHaveLength(0)
    expect(open!.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(open!)
    expect(screen.getByText('form of one')).toBeTruthy()
    expect(open!.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(open!)
    expect(screen.queryByText('form of one')).toBeNull()
  })

  it('renders structured tool objects, string tools, humanized component names (no raw @moonweaveai/orsus-*), localized fiber phases, and Settings config slots on PluginPage', () => {
    const renderSlot = vi.fn((slotName: string, owner: unknown, opts?: { readonly entryKey?: string }) => slotName.startsWith('plugins.detail.') ? null : (
      <div data-testid={`${slotName}:${opts?.entryKey ?? ''}`}>{JSON.stringify(owner)}</div>
    ))
    const bundle = plugin({
      id: '@moonweaveai/orsus-experimental-git-profile',
      name: 'Git',
      desc: 'Git tools',
      group: 'bundle',
      rows: [{ rowId: 'git', moduleName: '@moonweaveai/orsus-experimental-git', entryId: 'e-git', enabled: true, fiberPhase: 'active' }],
      tools: [
        { name: 'read_messages', desc: 'Read synced chat history', perm: 'read' },
        'legacy_tool',
      ],
    })
    render(
      <PluginPage onHookSecret={vi.fn()}
        t={t}
        model={model({ plugins: [bundle] })}
        item={bundle}
        backLabel={en.backToCustomize}
        onBack={vi.fn()}
        onEnable={vi.fn()}
        onInstall={vi.fn()}
        onRemove={vi.fn()}
        renderSlot={renderSlot as never}
        configSlots={{ itemIds: ['feed'], bundleKeys: [], rowKeys: ['@moonweaveai/orsus-experimental-git-profile#git'], activationKeys: [] }}
      />,
    )
    // Zero raw @moonweaveai/orsus-* identifiers in visible UI; fiberPhase is localized.
    expect(document.body.textContent).not.toContain('@moonweaveai/orsus-')
    expect(screen.getByText(en['fiber.active'])).toBeTruthy()
    expect(screen.getByText('read_messages')).toBeTruthy()
    expect(screen.getByText('Read synced chat history')).toBeTruthy()
    expect(screen.getByText('legacy_tool')).toBeTruthy()
    // Only structured entries with an explicit permission receive a badge.
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en.tools) }))
    expect(screen.getByText('read_messages')).toBeTruthy()
    expect(screen.getByText(en.permRead)).toBeTruthy()
    // Settings sub-tab renders mounted row config slots and no retired OneBot box.
    fireEvent.click(screen.getByRole('tab', { name: en.settings }))
    expect(screen.queryByText(/\/api\/automations\/onebot/)).toBeNull()
    const slotNode = screen.getByTestId('plugins.row.config:@moonweaveai/orsus-experimental-git-profile#git')
    expect(slotNode.closest('[data-plugin-config]')).not.toBeNull()
  })

  it('shows a plugin\'s first-use guidance after its switch is turned on and opens its settings from there', async () => {
    const id = '@org/voice'
    const slots = { itemIds: [], bundleKeys: [id], rowKeys: [], activationKeys: [id] }
    const renderSlot = vi.fn((slotName: string, owner: { onDismiss?: () => void; onOpenDetails?: () => void }) => (
      slotName === 'plugins.bundle.activation'
        ? (
          <div role="dialog" aria-label="guidance">
            <button type="button" onClick={owner.onDismiss}>Later</button>
            <button type="button" onClick={owner.onOpenDetails}>Set up</button>
          </div>
        )
        : <div>Voice settings</div>
    ))
    const setEnabled = vi.fn(async () => ok)
    const view = (on: boolean) => (
      <Customize
        t={t}
        useModel={select => select(model({ plugins: [plugin({ id, name: 'Voice', on })] }))}
        useConfigSlots={select => select(slots)}
        renderSlot={renderSlot as never}
        commands={{ setEnabled } as never}
      />
    )
    const { rerender } = render(view(true))
    // A plugin that was already on brings no guidance.
    expect(screen.queryByRole('dialog', { name: 'guidance' })).toBeNull()
    rerender(view(false))
    // A switch ignores clicks until the change before it has answered.
    const toggle = () => act(async () => { fireEvent.click(screen.getByRole('switch', { name: /Voice/ })) })
    await toggle()
    expect(setEnabled).toHaveBeenCalledWith(id, true)
    // The guidance waits until the Host reports the plugin as on.
    expect(screen.queryByRole('dialog', { name: 'guidance' })).toBeNull()
    rerender(view(true))
    fireEvent.click(screen.getByRole('button', { name: 'Later' }))
    expect(screen.queryByRole('dialog', { name: 'guidance' })).toBeNull()
    await toggle()
    rerender(view(false))
    await toggle()
    rerender(view(true))
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }))
    expect(screen.queryByRole('dialog', { name: 'guidance' })).toBeNull()
    expect(screen.getByRole('tab', { name: en.settings }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText('Voice settings')).toBeTruthy()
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
    const navTarget: CustomizeNavTarget = { seq: 1, tab: 'plugins', bundle: '@moonweaveai/orsus-experimental-git-profile' }
    const commands = {
      reload: vi.fn(), setEnabled: vi.fn(async () => ok), install: vi.fn(async () => ok), remove: vi.fn(async () => ok), reauth: vi.fn(async () => ok),
      testConnector: vi.fn(async () => ({ ok: true, value: { ok: true, tools: [] } })),
      inspectExtensionSource: vi.fn(async () => ok),
      installExtensionFromSource: vi.fn(async () => ok),
      importMcpServersJson: vi.fn(async () => ok),
      setSkillOn: vi.fn(async () => ok), assignSkill: vi.fn(async () => ok), readSkillFile: vi.fn(async () => ({ ok: true, value: 'Companion content' })),
      saveSkill: vi.fn(async () => ok), deleteSkill: vi.fn(async () => ok), restoreSkill: vi.fn(async () => ok),
      setAutomationActive: vi.fn(async () => ok), runNow: vi.fn(async () => ok), saveAutomation: vi.fn(async () => ok), deleteAutomationItem: vi.fn(async () => ok), duplicateAutomationItem: vi.fn(async () => ok),
      testAutomation: vi.fn(async () => ok),
    }
    const richModel = model({
      plugins: [
        plugin({ id: 'feeds', name: 'Feeds', tier: 'core', group: 'capability', category: 'communication' }),
        plugin({ id: '@moonweaveai/orsus-experimental-git-profile', name: 'Git', group: 'bundle', category: 'development', on: false }),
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
    expect(screen.getByRole('heading', { name: 'Git' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.backToCustomize }))
    // Raw runtime plumbing, dedicated Feeds capability, and retired WeChat/QQ Messages bundle are never duplicated in Plugins.
    expect(screen.queryByText('Core Tools Runtime')).toBeNull()
    expect(screen.queryByText('Messages')).toBeNull()
    expect(screen.getByText('Git')).toBeTruthy()
    pickFilter(en['dir.filter.kind'], en['dir.tab.plugins'])
    expect(screen.getByText('Git')).toBeTruthy()
    pickFilter(en.enabled)
    expect(screen.getByRole('button', { name: en.channelsFeeds })).toBeTruthy()
    pickFilter(en.enabled)
    pickFilter(en['dir.filter.source'], en.community)
    expect(screen.queryByRole('button', { name: en.channelsFeeds })).toBeNull()
    pickFilter(en['dir.filter.source'], en.community)
    // Feeds pill mounts FeedPluginPage directly at full width with data-plugin-config and hides Customize's duplicate search box.
    expect(screen.getByPlaceholderText(en['dir.searchPlugins'])).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.channelsFeeds }))
    expect(screen.queryByPlaceholderText(en['dir.searchPlugins'])).toBeNull()
    const feedMount = screen.getByTestId('plugins.item:feed')
    expect(feedMount).toBeTruthy()
    expect(feedMount.closest('[data-plugin-config]')).not.toBeNull()
    // The list queries the remote index and never shows runtime plumbing.
    fireEvent.click(screen.getByRole('button', { name: en.backToCustomize }))
    expect(screen.getByPlaceholderText(en['dir.searchPlugins'])).toBeTruthy()
    expect(screen.queryByText('Core Tools Runtime')).toBeNull()
    expect(await screen.findByText('Market Plugin')).toBeTruthy()
    fireEvent.click(installButton('Market Plugin'))
    await waitFor(() => { expect(commands.install).toHaveBeenCalledWith('@org/market-plugin', { spec: '@org/market-plugin@1.2.0' }) })
    // Legacy SourceDialog is retired; + Add routes external Git URLs through AddFromInternetDialog -> installExtensionFromSource.
    fireEvent.click(screen.getByRole('button', { name: en.addAction }))
    expect(screen.queryByRole('menuitem', { name: en.installPluginAction })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: en.addFromInternetAction }))
    const internetDlg = screen.getByRole('dialog')
    fireEvent.change(within(internetDlg).getByLabelText(en.addFromInternetInputLabel), { target: { value: 'https://github.com/org/ext.git' } })
    fireEvent.click(within(internetDlg).getByRole('button', { name: hinted(en.installAndEnable) }))
    await waitFor(() => { expect(commands.installExtensionFromSource).toHaveBeenCalledWith({ source: 'https://github.com/org/ext.git' }) })
  })
})

describe('Shelf cards and detail pages for uncommon item states', () => {
  it('shows plugin errors, and opens setup for a listed but disconnected MCP template', async () => {
    const commands = mount(model({
      plugins: [
        plugin({ id: 'broken', name: 'Broken', error: 'operation-error', errorDetail: 'Failed to start' }),
        plugin({ id: 'blank', name: 'Blank error', error: '' }),
      ],
      connectors: [
        plugin({ id: 'mcp:figma', kind: 'connector', name: 'Figma', installed: false, on: false, desc: '' }),
      ],
    }))
    expect(screen.getByText(en['pluginError.operation-error'])).toBeTruthy()
    openTab(en['dir.tab.apps'])
    expect(screen.getAllByText(en['dir.mcpServer']).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: t('dir.connectName', { name: 'Figma' }) }))
    expect(screen.getByRole('dialog', { name: t('connect.title', { name: 'Figma' }) })).toBeTruthy()
    expect(screen.queryByText(en.quickTemplates)).toBeNull()
    expect(commands.install).not.toHaveBeenCalled()
  })

  it('shows source and transport on plugin pages for a community plugin and a stdio connector', () => {
    mount(model({ connectors: [plugin({ id: 'mcp:local', kind: 'connector', name: 'Local', transport: 'stdio', mcpRevision: '2025-11-25' })] }))
    fireEvent.click(screen.getByRole('button', { name: 'Release helper' }))
    expect(screen.getAllByText(en.space).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: en.backToCustomize }))
    openTab(en['dir.tab.apps'])
    fireEvent.click(screen.getByRole('button', { name: 'Local' }))
    expect(screen.getAllByText(en.connectorTransportStdio).length).toBeGreaterThan(0)
    expect(screen.getByText('2025-11-25')).toBeTruthy()
  })

  it('turns a skill on from its shelf card, opens a disabled skill page, and reports an empty skill search', async () => {
    const commands = mount(model())
    openTab(en['dir.tab.skills'])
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
    await screen.findByRole('button', { name: 'arXiv' })
    fireEvent.click(installButton('arXiv'))
    await waitFor(() => { expect(commands.install).toHaveBeenCalledWith('arxiv') })
    await screen.findByRole('button', { name: 'Remote A' })
    fireEvent.click(installButton('Remote A'))
    await waitFor(() => { expect(commands.install).toHaveBeenCalledWith('remote-a', { spec: 'remote-a@1' }) })
    fireEvent.click(installButton('Remote B'))
    await waitFor(() => { expect(commands.install).toHaveBeenCalledWith('remote-b') })
    fireEvent.click(screen.getByRole('button', { name: 'Remote B' }))
    expect(screen.getByRole('heading', { name: 'Remote B' })).toBeTruthy()
  })

  it('explains an unavailable skill body and disables copying it', () => {
    mount(model({ skills: [skill({ scope: 'plugin', body: '' })] }))
    openTab(en['dir.tab.skills'])
    fireEvent.click(screen.getByRole('button', { name: 'release-notes' }))
    const file = screen.getByRole('region', { name: en.skillFileLabel })
    expect(within(file).getByText(en.skillBodyUnavailable)).toBeTruthy()
    expect(within(file).getByRole('button', { name: en.copy })).toHaveProperty('disabled', true)
  })

  it('keeps the toolbar on the list and wraps detail back buttons', () => {
    mount(model())
    expect(screen.getByRole('tablist', { name: en.customize })).toBeTruthy()
    expect(screen.getByLabelText(en.search)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Web search' }))
    expect(screen.queryByLabelText(en.search)).toBeNull()
    const pluginBack = screen.getByRole('button', { name: en.backToCustomize })
    expect(pluginBack.parentElement?.getAttribute('data-w')).toBeNull()
    expect(pluginBack.parentElement?.parentElement?.getAttribute('data-w')).toBe('wide')
    fireEvent.click(pluginBack)

    openTab(en['dir.tab.skills'])
    fireEvent.click(screen.getByRole('button', { name: 'release-notes' }))
    const skillBack = screen.getByRole('button', { name: en.backToCustomize })
    expect(skillBack.parentElement?.getAttribute('data-w')).toBeNull()
    expect(skillBack.parentElement?.parentElement?.getAttribute('data-w')).toBe('wide')
  })
})

describe('Semantic domain shelves, env/cwd connectors, real MCP JSON import, 64KB skills, and Add from Internet', () => {
  it('filters plugins by category and searches by tags', () => {
    mount(model())
    pickFilter(en.category, en['cat.research'])
    expect(screen.getByRole('button', { name: 'Web search' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Release helper' })).toBeNull()

    // Picking the chosen category again shows all, then a tag (`ci` on Release helper) finds it.
    pickFilter(en.category, en['cat.research'])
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

    fireEvent.click(within(dialog).getByRole('button', { name: hinted(en.connect) }))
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
    fireEvent.click(screen.getByRole('button', { name: en.addAction }))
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

    fireEvent.click(within(dialog).getByRole('button', { name: hinted(en.install) }))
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
    const createBtn = within(dialog).getByRole<HTMLButtonElement>('button', { name: hinted(en.create) })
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
    addMenu(en.addFromInternetAction)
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

    fireEvent.click(within(dialog).getByRole('button', { name: hinted(en.installAndEnable) }))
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
      deleteAutomationItem: vi.fn(async () => ok), duplicateAutomationItem: vi.fn(async () => ok), testAutomation: vi.fn(async () => ok),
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
    fireEvent.click(within(dialog).getByRole('button', { name: hinted(en.addMarketplaceSubmit) }))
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
    fireEvent.click(screen.getByRole('button', { name: en.addAction }))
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
    addMenu(en.addFromInternetAction)
    const internetDlg = screen.getByRole('dialog')
    fireEvent.change(within(internetDlg).getByLabelText(en.addFromInternetInputLabel), { target: { value: exportedJson } })
    expect(within(internetDlg).getByRole('status').textContent).toContain(en['detectedTrack.mcp-server'])
    fireEvent.click(within(internetDlg).getByRole('button', { name: hinted(en.installAndEnable) }))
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
      setSkillOn: vi.fn(async () => ok), assignSkill: vi.fn(async () => ok), readSkillFile: vi.fn(async () => ({ ok: true, value: 'Companion content' })),
      saveSkill: vi.fn(async () => ok), deleteSkill: vi.fn(async () => ok), restoreSkill: vi.fn(async () => ok),
      setAutomationActive: vi.fn(async () => ok), runNow: vi.fn(async () => ok), saveAutomation: vi.fn(async () => ok), deleteAutomationItem: vi.fn(async () => ok), duplicateAutomationItem: vi.fn(async () => ok),
      testAutomation: vi.fn(async () => ok),
      ...overrides,
    }
    render(<Customize t={t} useModel={select => select(model())} commands={commands as never} openInbox={openInbox} />)
    return { commands, openInbox }
  }

  it('keeps Inspect preview-only without calling installExtensionFromSource, install, or setEnabled', async () => {
    const { commands } = mountWithInbox()
    addMenu(en.addFromInternetAction)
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
    addMenu(en.addFromInternetAction)
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.addFromInternetInputLabel), {
      target: { value: 'https://github.com/acme/plugin' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: hinted(en.installAndEnable) }))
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
    addMenu(en.addFromInternetAction)
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.addFromInternetInputLabel), {
      target: { value: 'https://github.com/acme/plugin' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: hinted(en.installAndEnable) }))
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
    addMenu(en.addFromInternetAction)
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.addFromInternetInputLabel), {
      target: { value: 'https://github.com/acme/plugin' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: hinted(en.installAndEnable) }))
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
    addMenu(en.addFromInternetAction)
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
    addMenu(en.addFromInternetAction)
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.addFromInternetInputLabel), {
      target: { value: 'https://github.com/acme/plugin' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: hinted(en.installAndEnable) }))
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
    addMenu(en.addFromInternetAction)
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.addFromInternetInputLabel), {
      target: { value: 'https://github.com/acme/plugin' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: hinted(en.installAndEnable) }))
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

describe('Managing what is installed', () => {
  const form = (initial: unknown, accept: () => Promise<boolean> = async () => true) => {
    let snapshot = { value: { httpAllowedHosts: initial } }
    const listeners = new Set<() => void>()
    const set = vi.fn(async (_key: string, next: readonly string[]) => {
      const accepted = await accept()
      if (accepted) { snapshot = { value: { httpAllowedHosts: [...next] } }; for (const listener of listeners) listener() }
      return accepted
    })
    const ref = { set, getSnapshot: () => snapshot, subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } } }
    return { set, getConfigForm: (() => ref) as never }
  }

  const allowlist = (getConfigForm: never) => {
    render(<AppsSettings t={t} useIntegrations={select => select({ status: 'absent' })} apps={{ reload: async () => undefined } as never} getConfigForm={getConfigForm} />)
  }

  it('edits the outbound HTTP allowlist in Settings › Apps and reports each save', async () => {
    const { set, getConfigForm } = form(['a.example', 7])
    allowlist(getConfigForm)
    const box = screen.getByRole('region', { name: en.httpAllowlistTitle })
    const host = within(box).getByRole('textbox', { name: en.httpAllowlistTitle })
    const add = within(box).getByRole<HTMLButtonElement>('button', { name: en.httpAllowlistAdd })
    expect(add.disabled).toBe(true)
    fireEvent.change(host, { target: { value: ' b.example ' } })
    await act(async () => { fireEvent.click(add) })
    expect(set).toHaveBeenLastCalledWith('httpAllowedHosts', ['a.example', 'b.example'])
    expect(screen.getByText(en.httpAllowlistSaved)).toBeTruthy()
    fireEvent.change(host, { target: { value: 'b.example' } })
    fireEvent.click(add)
    expect(set).toHaveBeenCalledTimes(1)
    expect((host as HTMLInputElement).value).toBe('')
    const all = within(box).getByRole('switch', { name: en.httpAllowlistAllowAll })
    await act(async () => { fireEvent.click(all) })
    expect(set).toHaveBeenLastCalledWith('httpAllowedHosts', ['*', 'a.example', 'b.example'])
    await act(async () => { fireEvent.click(all) })
    expect(set).toHaveBeenLastCalledWith('httpAllowedHosts', ['a.example', 'b.example'])
    await act(async () => { fireEvent.click(within(box).getByRole('button', { name: 'a.example ×' })) })
    expect(set).toHaveBeenLastCalledWith('httpAllowedHosts', ['b.example'])
  })

  it.each([
    ['a refused write', async (): Promise<boolean> => false, en['reason.generic']],
    ['a failed write', async (): Promise<boolean> => { throw new Error('disk is full') }, 'disk is full'],
    ['a failure without a message', async (): Promise<boolean> => { throw 'closed' }, en['reason.generic']],
  ] as const)('keeps the allowlist and says why after %s', async (_name, accept, message) => {
    const { getConfigForm } = form([], accept)
    allowlist(getConfigForm)
    expect(screen.getByText(en.httpAllowlistEmpty)).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: en.httpAllowlistTitle }), { target: { value: 'c.example' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.httpAllowlistAdd })) })
    expect(screen.getByRole('alert').textContent).toBe(message)
    expect(screen.getByText(en.httpAllowlistEmpty)).toBeTruthy()
  })

  it('switches MCP servers on and off from their row menus', async () => {
    window.history.replaceState(null, '', '#/plugins')
    const commands = mount(model())
    rowMenu('GitHub', en['dir.turnOff'])
    await waitFor(() => { expect(commands.setEnabled).toHaveBeenCalledWith('mcp:gh', false) })
    rowMenu('Sentry', en['dir.turnOn'])
    await waitFor(() => { expect(commands.setEnabled).toHaveBeenCalledWith('mcp:off', true) })
  })

  it('shows a plugin the runtime does not let members switch', () => {
    mount(model({ plugins: [plugin({ id: 'fixed', name: 'Fixed', readOnly: true })] }))
    expect(screen.getByText(en.readOnlyRuntime)).toBeTruthy()
    expect(screen.queryByRole('switch', { name: 'Enable Fixed' })).toBeNull()
  })

  it('tells a viewer of the Space why nothing can be added', () => {
    mount(model({ viewer: true }))
    expect(screen.getByText(en['reason.act.viewer'])).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.addAction })).toBeNull()
    expect(installButton('arXiv')).toHaveProperty('disabled', true)
    openTab(en['dir.tab.skills'])
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'zzz' } })
    expect(screen.getByText('No skills match “zzz”')).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.newSkill })).toBeNull()
  })

  it('saves an edit of a skill opened from its page and toggles it there', async () => {
    window.history.replaceState(null, '', '#/plugins/skills')
    const commands = mount(model())
    fireEvent.click(screen.getByRole('button', { name: 'release-notes' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Enable release-notes' }))
    await waitFor(() => { expect(commands.setSkillOn).toHaveBeenCalledWith('s1', false) })
    fireEvent.click(screen.getByRole('button', { name: en.edit }))
    const editor = screen.getByRole('dialog', { name: en.editSkill })
    expect(within(editor).queryByLabelText(en.importSkillUrlLabel)).toBeNull()
    expect(within(editor).getByLabelText<HTMLInputElement>(en.name).readOnly).toBe(true)
    fireEvent.change(within(editor).getByLabelText(en.description), { target: { value: 'Draft notes' } })
    fireEvent.click(within(editor).getByRole('button', { name: hinted(en.save) }))
    await waitFor(() => { expect(commands.saveSkill).toHaveBeenCalledWith(expect.objectContaining({ desc: 'Draft notes' }), expect.objectContaining({ id: 's1' })) })
    expect(await screen.findByText(en.skillSaved)).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.backToCustomize }))
    fireEvent.click(screen.getByRole('button', { name: 'mine' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Enable mine' }))
    await waitFor(() => { expect(commands.setSkillOn).toHaveBeenLastCalledWith('s3', true) })
  })

  it('deletes a skill nobody uses only after confirmation', async () => {
    window.history.replaceState(null, '', '#/plugins/skills')
    const commands = mount(model({ skills: [skill({ agents: [] })] }))
    fireEvent.click(screen.getByRole('button', { name: 'release-notes' }))
    fireEvent.click(screen.getByRole('button', { name: en.delete }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getAllByRole('listitem').map(item => item.textContent)).toEqual([en.runningSessionsOnlyNoticeOn])
    fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(commands.deleteSkill).not.toHaveBeenCalled()
  })

  it('names an unlisted agent by its id and keeps the plugin when the removal is cancelled', () => {
    const commands = mount(model({ plugins: [plugin({ agents: ['retired'] })] }))
    fireEvent.click(screen.getByRole('button', { name: 'Web search' }))
    fireEvent.click(screen.getByRole('button', { name: en.uninstall }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(t('loseItsTools', { names: 'retired' }))).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(commands.remove).not.toHaveBeenCalled()
  })

  it('warns only about calls in flight when no agent uses the plugin', () => {
    mount(model({ plugins: [plugin({ agents: [] })] }))
    fireEvent.click(screen.getByRole('button', { name: 'Web search' }))
    fireEvent.click(screen.getByRole('button', { name: en.uninstall }))
    expect(within(screen.getByRole('dialog')).getAllByRole('listitem').map(item => item.textContent)).toEqual([en.callsInFlightFinishFirst])
  })

  it.each([
    ['every id installs', ok, ['one', 'two']],
    ['the first refusal stops the rest', { ok: false, key: 'reason.pending' }, ['one']],
  ] as const)('imports a pasted plugin set: %s', async (_name, result, calls) => {
    const install = vi.fn<CustomizeController['install']>(async () => result)
    mount(model(), { install })
    fireEvent.click(screen.getByRole('button', { name: en.addAction }))
    fireEvent.click(screen.getByRole('menuitem', { name: en.importPluginSet }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.importJsonLabel), { target: { value: '["one","two"]' } })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: hinted(en.install) })) })
    expect(install.mock.calls.map(call => call[0])).toEqual(calls)
    expect(screen.queryByRole('dialog') === null).toBe(result.ok)
  })

  it('opens the Inbox or rolls back from the notice of a refused change', async () => {
    const rollback = vi.fn(async () => ok)
    const openInbox = vi.fn()
    const setEnabled = vi.fn(async (): Promise<Outcome> => ({ ok: false, key: 'reason.pending', draftId: 'd-7', rollback }))
    render(<Customize t={t} useModel={select => select(model())} commands={{ setEnabled } as never} openInbox={openInbox} />)
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Web search' }))
    fireEvent.click(await screen.findByRole('button', { name: en.openInboxAction }))
    expect(openInbox).toHaveBeenCalledWith('d-7')
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Web search' }))
    fireEvent.click(await screen.findByRole('button', { name: en.rollbackAction }))
    expect(rollback).toHaveBeenCalledOnce()
    expect(await screen.findByText(en.rolledBack)).toBeTruthy()
  })
})

describe('Installing from the marketplace', () => {
  const entries = [
    { id: 'remote-mcp', name: 'Remote MCP', desc: 'Server', installed: false, official: false, kind: 'mcp' as const },
    { id: 'tree-plugin', name: 'Tree plugin', desc: 'From a folder', installed: false, official: false, spec: 'https://github.com/o/r/tree/main/p' },
    { id: 'plain-plugin', name: 'Plain plugin', desc: 'From npm', installed: false, official: true, spec: 'plain@1' },
    { id: 'bare-plugin', name: 'Bare plugin', desc: 'By name', installed: false, official: false },
  ]
  const card = async (name: string) => (await screen.findByRole('button', { name })).closest('li')!
  const open = (overrides: Partial<Record<keyof CustomizeController, unknown>> = {}, market: Partial<MarketClient> = {}) => {
    const commands = { install: vi.fn(async () => ok), installExtensionFromSource: vi.fn(async () => ok), ...overrides }
    render(<Customize t={t} useModel={select => select(model())} commands={commands as never} market={{ search: async () => entries, ...market }} />)
    return commands
  }

  it('sends MCP servers and repository folders through the source installer and allows their build scripts on request', async () => {
    const installExtensionFromSource = vi.fn<CustomizeController['installExtensionFromSource']>()
      .mockResolvedValueOnce({ ok: false, key: 'reason.plugin.builds-pending', pendingBuilds: ['sharp'] }).mockResolvedValue(ok)
    const commands = open({ installExtensionFromSource })
    fireEvent.click(within(await card('Remote MCP')).getByRole('button', { name: t('dir.installName', { name: 'Remote MCP' }) }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: en.buildsTitle })).getByRole('button', { name: en.buildsAllowAndRetry }))
    expect(installExtensionFromSource).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'remote-mcp', name: 'remote-mcp', approvedBuilds: ['sharp'] }))
    fireEvent.click(within(await card('Tree plugin')).getByRole('button', { name: t('dir.installName', { name: 'Tree plugin' }) }))
    await waitFor(() => { expect(installExtensionFromSource).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'https://github.com/o/r/tree/main/p' })) })
    expect(commands.install).not.toHaveBeenCalled()
  })

  it.each([
    ['Plain plugin', ['plain-plugin', { spec: 'plain@1' }]],
    ['Bare plugin', ['bare-plugin']],
  ] as const)('installs %s from its detail page', async (name, args) => {
    const commands = open()
    fireEvent.click(await screen.findByRole('button', { name }))
    fireEvent.click(screen.getByRole('button', { name: hinted(en.install) }))
    await waitFor(() => { expect(commands.install).toHaveBeenCalledWith(...args) })
  })

  it('asks for the connection details when a template is connected from its detail page', () => {
    open()
    openTab(en['dir.tab.apps'])
    fireEvent.click(screen.getByRole('button', { name: 'Linear' }))
    fireEvent.click(screen.getByRole('button', { name: hinted(en.connect) }))
    const dialog = screen.getByRole('dialog', { name: t('connect.title', { name: 'Linear' }) })
    expect(within(dialog).getByLabelText<HTMLInputElement>(en.connectorUrl).value).toBe('https://mcp.linear.app/mcp')
    const methods = within(dialog).getByRole('tablist', { name: en['connect.method'] })
    expect(within(methods).getByRole('tab', { name: en.connectorOauth }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(within(methods).getByRole('tab', { name: en.connectorApiKey }))
    expect(within(methods).getByRole('tab', { name: en.connectorApiKey }).getAttribute('aria-selected')).toBe('true')
    expect(within(dialog).getByLabelText(en.connectorApiKey)).toBeTruthy()
  })

  it('narrows the marketplace to one kind', async () => {
    open()
    await card('Plain plugin')
    pickFilter(en['dir.filter.kind'], en['dir.mcpServer'])
    expect(screen.getByRole('button', { name: 'Remote MCP' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Plain plugin' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'arXiv' })).toBeNull()
  })

  const register = async () => {
    addMenu(en.addMarketplaceAction)
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.addMarketplaceInputLabel), { target: { value: 'https://example.test/catalog.json' } })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: hinted(en.addMarketplaceSubmit) })) })
    return dialog
  }

  it('says that this Space cannot add marketplaces when the index service takes none', async () => {
    open()
    expect((await register()).textContent).toContain(en.marketplaceUnavailable)
  })

  it('names an already added marketplace by its address when it has no title', async () => {
    open({}, { registerCatalog: async () => ({ ok: true, url: 'https://example.test/catalog.json', alreadyRegistered: true }) })
    await register()
    expect(screen.getByText(t('marketplaceAlreadyAdded', { name: 'https://example.test/catalog.json' }))).toBeTruthy()
  })

  it('keeps the marketplace dialog open with the reason it was refused', async () => {
    open({}, { registerCatalog: async () => ({ ok: false, message: 'Not a catalog' }) })
    expect((await register()).textContent).toContain('Not a catalog')
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
})

describe('Plugin and connector page actions', () => {
  const page = (item: PluginEntity, extra: Partial<Parameters<typeof PluginPage>[0]> = {}) => {
    const actions = { onEnable: vi.fn(), onReauth: vi.fn() }
    render(<PluginPage onHookSecret={vi.fn()} t={t} model={model()} item={item} backLabel={en.backToCustomize} onBack={vi.fn()} onInstall={vi.fn()} onRemove={vi.fn()} {...actions} {...extra} />)
    return actions
  }

  it('connects an installed connector that is switched off', () => {
    const { onEnable } = page(plugin({ id: 'mcp:off', kind: 'connector', name: 'Sentry', on: false }))
    fireEvent.click(screen.getByRole('button', { name: en.connect }))
    expect(onEnable).toHaveBeenCalledWith('mcp:off', true)
  })

  it('offers to sign in again from the banner of a connector that needs it', () => {
    const { onReauth } = page(plugin({ id: 'mcp:slack', kind: 'connector', name: 'Slack', conn: 'signin' }))
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: en.reauthorize }))
    expect(onReauth).toHaveBeenCalledWith('mcp:slack')
  })

  it('switches one component of a bundle', () => {
    const { onEnable } = page(plugin({ id: 'b', group: 'bundle', name: 'Bundle', rows: [{ rowId: 'r', moduleName: '@o/part', entryId: 'e-1', enabled: true }] }))
    fireEvent.click(screen.getByRole('switch', { name: /@o\/part/ }))
    expect(onEnable).toHaveBeenCalledWith('e-1', false)
  })
})

describe('Previewing a source and an agent environment', () => {
  it('counts every server and skill found in one source', async () => {
    const server = (serverName: string) => ({ serverName, transport: 'stdio', command: 'npx', args: [], auth: 'local', category: 'development', tags: [] })
    const found = (slug: string) => ({ slug, name: slug, description: slug, body: 'b', markdown: 'm', category: 'development', tags: [], source: 's', version: '1', digest: 'd' })
    mount(model(), {
      inspectExtensionSource: vi.fn(async () => ({
        ok: true,
        value: { track: 'claude-plugin', source: 'o/r', name: 'kit', description: 'd', category: 'development', tags: [], mcpServers: [server('a'), server('b')], skills: [found('x'), found('y')], warnings: [] },
      })),
    })
    addMenu(en.addFromInternetAction)
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.addFromInternetInputLabel), { target: { value: 'https://github.com/o/r' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en.detectSource }))
    expect(await within(dialog).findByText(t('detectedSummaryMcp', { n: 2 }))).toBeTruthy()
    expect(within(dialog).getByText(t('detectedSummarySkills', { n: 2 }))).toBeTruthy()
  })
})

describe('A plugin that failed to load', () => {
  it('says what to do on its page and keeps the code and report as detail', () => {
    mount(model({ plugins: [plugin({ id: 'broken', name: 'Broken', error: 'future-code', errorDetail: 'no entry' })] }))
    fireEvent.click(screen.getByRole('button', { name: 'Broken' }))
    expect(screen.getByRole('alert').textContent).toContain(en['pluginError.unknown'])
    expect(screen.getByRole('alert').textContent).toContain(`${t('pluginErrorCode', { code: 'future-code' })} · no entry`)
  })
})

describe('Undo notice and the next change', () => {
  it('withdraws the Undo before the Host answers the next change', async () => {
    const undo = vi.fn(async () => ok)
    const setEnabled = vi.fn(async () => ({ ok: true, value: 'x', undo }))
    mount(model(), { setEnabled })
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Web search' }))
    await screen.findByText(en.undo)
    setEnabled.mockImplementationOnce(() => new Promise(() => undefined))
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Web search' }))
    expect(screen.queryByText(en.undo)).toBeNull()
  })

  it('takes the notice away when its Undo is pressed', async () => {
    const undo = vi.fn(() => new Promise<never>(() => undefined))
    mount(model(), { setEnabled: vi.fn(async () => ({ ok: true, value: 'x', undo })) })
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Web search' }))
    fireEvent.click(await screen.findByText(en.undo))
    expect(undo).toHaveBeenCalledOnce()
    expect(screen.queryByText(en.undo)).toBeNull()
  })
})

describe('Connector test results and missing plugin details', () => {
  it.each([
    ['the Host refuses the test', { ok: false, key: 'reason.pending' }, en['reason.pending']],
    ['the connector answers without a tool list', { ok: true, value: { ok: false } }, en.connectorTestFailed],
  ])('reports a failure when %s', async (_case, answer, message) => {
    window.history.replaceState(null, '', '#/plugins')
    mount(model(), { testConnector: vi.fn(async () => answer) })
    fireEvent.click(screen.getByRole('button', { name: 'GitHub' }))
    fireEvent.click(screen.getByRole('button', { name: en.testConnection }))
    expect(await screen.findByText(message)).toBeTruthy()
    expect(screen.queryByText(t('connectorTestOk', { n: 0 }))).toBeNull()
  })

  it('shows the not-found page when the open plugin leaves the catalog', () => {
    let current = model()
    const view = () => <Customize t={t} useModel={select => select(current)} commands={{ reload: vi.fn() } as never} />
    const { rerender } = render(view())
    fireEvent.click(screen.getByRole('button', { name: 'Web search' }))
    expect(screen.getByRole('heading', { name: 'Web search' })).toBeTruthy()
    current = model({ plugins: [] })
    rerender(view())
    expect(screen.getByText(en.pluginNotFound)).toBeTruthy()
  })

  it('shows only the error code when the plugin error carries no detail', () => {
    render(<PluginPage onHookSecret={vi.fn()} t={t} model={model()} item={plugin({ error: 'operation-error' })} backLabel={en.backToCustomize} onBack={vi.fn()} onEnable={vi.fn()} onInstall={vi.fn()} onRemove={vi.fn()} />)
    const alert = screen.getByRole('alert')
    expect(within(alert).getByText(t('pluginErrorCode', { code: 'operation-error' })).textContent).toBe('Code: operation-error')
    expect(alert.querySelectorAll('svg')).toHaveLength(2)
  })

  it('surfaces companion skill file read failures and ignores stale responses in SkillDetailPage', async () => {
    const first = Promise.withResolvers<Outcome>()
    const readSkillFile = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ ok: false, key: 'reason.generic' })
      .mockRejectedValueOnce(new Error('io error'))
    window.history.replaceState(null, '', '#/plugins/skills')
    mount(model({
      skills: [skill({
        files: [{ path: 'SKILL.md', size: 8 }, { path: 'guide.md', size: 40 }, { path: 'notes.md', size: 20 }],
      })],
    }), { readSkillFile })
    fireEvent.click(screen.getByRole('button', { name: 'release-notes' }))
    fireEvent.click(screen.getByRole('button', { name: /guide\.md/ }))
    fireEvent.click(screen.getByRole('button', { name: /notes\.md/ }))
    expect((await screen.findByRole('alert')).textContent).toContain(en['reason.generic'])
    expect(screen.queryByText(en.skillBodyEmpty)).toBeNull()
    await act(async () => {
      first.resolve({ ok: true, value: 'Stale guide content' })
      await first.promise
    })
    expect(screen.queryByText('Stale guide content')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }))
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /guide\.md/ }))
    expect((await screen.findByRole('alert')).textContent).toContain(en['reason.generic'])
  })
})
