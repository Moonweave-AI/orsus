// @vitest-environment jsdom
/* oxlint-disable @stylistic/max-len -- one-line fixtures */
/* oxlint-disable typescript/unbound-method -- the doubles are plain vi.fn members */
/** Connected apps on the Plugins page: the Apps tab, an app's page, the connect dialog, Settings › Apps, and the data source. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Plug } from 'lucide-react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { ReactNode } from 'react'
import type { AppView, DirectoryView } from '@moonweaveai/orsus-experimental-integrations'
import type { ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import {
  appRows, FEATURED_APP_IDS, filterRows, matchesQuery, NO_FILTER, PURPOSE_GROUPS,
} from '../src/client/directory/model.ts'
import { matchConnectorBrand, MCP_CONNECTOR_TEMPLATES } from '../src/client/mcp-templates.ts'
import type { PluginEntity } from '../src/client/types.ts'
import type { CustomizeModel } from '../src/client/controller.ts'
import { Customize } from '../src/client/Customize.tsx'
import { BrandAppMark, resolveBrandMark } from '../src/client/BrandAppMark.tsx'
import { SquircleGlyph } from '../src/client/SquircleGlyph.tsx'
import { AppPage } from '../src/client/directory/AppPage.tsx'
import { AppsSettings } from '../src/client/directory/AppsSettings.tsx'
import { ConnectDialog, SIGN_IN_POLL_MS } from '../src/client/directory/ConnectDialog.tsx'
import { DirectoryRow } from '../src/client/directory/parts.tsx'
import { scopeChoices } from '../src/client/directory/ScopeRow.tsx'
import { IntegrationsSource, type AppsCommands, type AppsModel, type IntegrationsClientRemote } from '../src/client/directory/source.ts'
import { en, zh } from '../src/client/locales.ts'

vi.mock('../src/client/app-views/index.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/client/app-views/index.ts')>(),
  LiveViews: ({ connection, remote, end }: { readonly connection: { readonly label: string }; readonly remote: unknown; readonly end: ReactNode }) => (
    <><div data-testid="live" data-remote={remote === undefined ? 'no' : 'yes'}>live of {connection.label}</div>{end}</>
  ),
}))

const t = makeTranslate(en)
const text = (value: string) => ({ en: value, zh: value })

const app = (patch: Partial<AppView> = {}): AppView => ({
  id: 'forgejo' as AppView['id'], name: 'Forgejo', summary: text('Repositories and issues'), family: 'code', cost: 'free',
  server: { kind: 'typed', placeholder: 'https://git.example.org' },
  auth: [{ id: 'token', label: text('Access token'), kind: 'fields', fields: [{ key: 'token', label: text('Access token'), kind: 'secret' }], helpPath: 'user/settings' }],
  operations: [
    { id: 'repo.list', title: text('List repositories'), effect: 'read', input: {} },
    { id: 'issue.comment', title: text('Comment'), effect: 'send', input: {} },
  ],
  triggers: [{ id: 'issue.opened', title: text('An issue is opened'), fields: [], deliveryOnly: false }],
  polls: true,
  presentation: {
    accent: '#fb923c',
    views: [{ id: 'issues', title: text('Issues'), operation: 'issue.list', input: {}, empty: text('No issues') }],
    results: {},
    scope: { title: text('Repositories'), operation: 'repo.list', input: {}, value: 'full_name', label: 'name', parameter: 'repository' },
  },
  examples: [text('Review the open pull request')],
  tested: 'Forgejo 11',
  ...patch,
} as AppView)

const connection = (patch: Partial<ConnectionView> = {}): ConnectionView => ({
  id: 'c1' as ConnectionView['id'], app: 'forgejo' as ConnectionView['app'], label: 'git.acme.lan', account: 'chika', baseUrl: 'https://git.acme.lan',
  spaceId: 's', ownerId: 'u', access: 'member', method: 'token', status: 'ready', rules: {}, watching: false, editable: true, createdAt: 1,
  ...patch,
})

const directory = (patch: Partial<DirectoryView> = {}): DirectoryView => ({
  apps: [app(), app({ id: 'cloud', name: 'Cloud Notes', cost: 'metered', family: 'pages' })],
  catalogue: [{ id: 'A-099', name: 'Gitea Mirror', family: 'code', admission: 'open', priority: 'P2', summary: text('Mirrors'), license: 'MIT', cost: 'free', upstream: 'https://example.org/mirror' }],
  connections: [],
  settings: { freeOnly: true, pollSeconds: 300, receiptDays: 90 },
  ...patch,
})

const workspace: CustomizeModel = {
  status: 'ready', online: true, trashed: [], agents: [], plugins: [], connectors: [], skills: [], automations: [], projects: [],
}

function commands(overrides: Partial<AppsCommands> = {}): AppsCommands {
  return {
    reload: vi.fn(async () => undefined),
    connect: vi.fn(async () => ({ ok: true as const, value: connection() })),
    check: vi.fn(async () => ({ ok: true as const, value: connection() })),
    update: vi.fn(async () => ({ ok: true as const, value: connection() })),
    disconnect: vi.fn(async () => ({ ok: true as const, value: null })),
    signInBegin: vi.fn(async () => ({ ok: true as const, value: { kind: 'device' as const, flow: 'f1', url: 'https://git.acme.lan/device', code: 'AB-12' } })),
    signInState: vi.fn(async () => ({ ok: true as const, value: { status: 'failed' as const, problem: 'expired' as const, message: '' } })),
    signInCancel: vi.fn(async () => undefined),
    receipts: vi.fn(async () => ({ ok: true as const, value: [] })),
    read: vi.fn(async () => ({ ok: true as const, value: { data: [{ full_name: 'acme/web', name: 'web' }], more: false, at: 1 } })),
    live: { read: vi.fn(async () => ({ data: [], more: false, at: 1 })) },
    webhook: vi.fn(async () => ({ ok: true as const, value: { url: 'https://orsus/hook', secret: 'once' } })),
    settings: vi.fn(async () => ({ ok: true as const, value: { freeOnly: false, pollSeconds: 300, receiptDays: 90 } })),
    ...overrides,
  }
}

function mount(model: AppsModel, apps = commands(), connectors: readonly PluginEntity[] = []) {
  const openSession = vi.fn()
  const openAutomationEditor = vi.fn()
  const customizeCommands = {
    reload: vi.fn(),
    install: vi.fn(async () => ({ ok: true as const, value: 'x' })),
    testConnector: vi.fn(async () => ({ ok: true as const, value: { ok: true, tools: [{ name: 't1' }] } })),
    setEnabled: vi.fn(async () => ({ ok: true as const, value: 'x' })),
    remove: vi.fn(async () => ({ ok: true as const, value: 'x' })),
    reauth: vi.fn(async () => ({ ok: true as const, value: 'x' })),
    setAccess: vi.fn(async () => ({ ok: true as const, value: 'x' })),
  }
  render(<Customize t={t} useModel={select => select({ ...workspace, connectors })} useIntegrations={select => select(model)} commands={customizeCommands as never} apps={apps} openSession={openSession} openAutomationEditor={openAutomationEditor} />)
  return { apps, customizeCommands, openSession, openAutomationEditor }
}
const ready = (patch: Partial<DirectoryView> = {}): AppsModel => ({ status: 'ready', data: directory(patch) })
const press = (name: string | RegExp, role = 'button') => { fireEvent.click(screen.getByRole(role, { name })) }

beforeEach(() => { window.history.replaceState(null, '', '#/plugins') })
afterEach(cleanup)

const server = (id: string, name: string, patch: Partial<PluginEntity> = {}): PluginEntity => ({
  id: EntityId(id), name, rev: 1, kind: 'connector', tier: 'workspace', desc: 'Project tools', installed: true, on: true,
  transport: 'streamable-http', conn: 'ok', ...patch,
})

describe('Apps with several connection methods', () => {
  const github = app({ id: 'github', name: 'GitHub', cost: 'own-account' })
  const rows = (apps: AppView[], connectors: PluginEntity[], connections: ConnectionView[] = []) => appRows({
    directory: directory({ apps, catalogue: [], connections }), connectors,
    templates: MCP_CONNECTOR_TEMPLATES, brandOf: matchConnectorBrand, templateText: template => text(en[template.descKey]), zh: false,
  })

  it('shows one native card per product, searchable by both methods, and keeps related products separate', () => {
    const result = rows([github, app({ id: 'notion', name: 'Notion' }), app({ id: 'slack', name: 'Slack' }),
      app({ id: 'postgresql', name: 'PostgreSQL' }), app({ id: 'github-discussions', name: 'GitHub Discussions', mark: 'github' })],
    [server('mcp:github-pages', 'GitHub Pages'), server('mcp:notional', 'Notional')])
    expect(result).toHaveLength(MCP_CONNECTOR_TEMPLATES.length + 3)
    for (const [id, slug] of [['github', 'github'], ['notion', 'notion'], ['slack', 'slack'], ['postgresql', 'postgres']] as const) {
      expect(result.find(row => row.id === id)).toMatchObject({ kind: 'app', servers: [{ id: 'mcp:' + slug }] })
      expect(result.filter(row => matchesQuery(row, slug + ' mcp') && row.id === id)).toHaveLength(1)
    }
    expect(result.filter(row => row.id === 'github-discussions' || row.id === 'mcp:github-pages' || row.id === 'mcp:notional')).toHaveLength(3)
  })

  it('opens unified details and one connect dialog with both native and MCP choices for a dual-method app', () => {
    mount(ready({ apps: [github], catalogue: [] }))
    expect(screen.getByPlaceholderText(t('dir.searchApps', { n: MCP_CONNECTOR_TEMPLATES.length }))).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'github mcp' } })
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    press('GitHub')
    expect(window.location.hash).toBe('#/plugins/github')
    press(en.connect)
    const dialog = screen.getByRole('dialog', { name: t('connect.title', { name: 'GitHub' }) })
    expect(within(dialog).getByRole<HTMLInputElement>('radio', { name: 'Access token' }).checked).toBe(true)
    expect(within(dialog).getByRole('radio', { name: en['connect.mcpWay'] })).toBeTruthy()
  })

  it('keeps each server and account addressable and counts the product once across filters', () => {
    const servers = [server('mcp:gh', 'GitHub'), server('mcp:team', 'Team', { url: 'https://api.githubcopilot.com/mcp/', conn: 'signin' })]
    const accounts = [connection({ app: github.id as ConnectionView['app'] }),
      connection({ id: 'c2' as ConnectionView['id'], app: github.id as ConnectionView['app'], status: 'signed-out' })]
    const result = rows([github], servers, accounts)
    const [product] = filterRows(result, { ...NO_FILTER, state: 'connected' })
    expect(product).toBeDefined()
    expect(product!.connections).toEqual(accounts)
    expect(product!.servers?.map(item => item.id)).toEqual(['mcp:gh', 'mcp:team'])
    expect(filterRows(result, { ...NO_FILTER, state: 'attention' })).toEqual([product!])
    expect(filterRows(result, { ...NO_FILTER, state: 'none' })).not.toContain(product!)
    expect(result.filter(row => matchesQuery(row, 'github team'))).toEqual([product!])
    window.history.replaceState(null, '', '#/plugins/mcp:team')
    mount(ready({ apps: [github], connections: accounts }), commands(), servers)
    expect(screen.getByRole('heading', { name: 'GitHub' })).toBeTruthy()
  })

  it('keeps an installed server discoverable without marking native accounts connected', () => {
    const result = rows([github], [server('mcp:gh', 'GitHub')])
    expect(filterRows(result, { ...NO_FILTER, state: 'connected' })).toMatchObject([{ id: 'github', state: 'none', connections: [], servers: [{ id: 'mcp:gh' }] }])
    expect(filterRows(result, { ...NO_FILTER, state: 'none' }).some(row => row.id === 'github')).toBe(false)
    const pending = rows([github], [server('mcp:github', 'GitHub', { installed: false })])
    expect(pending.find(row => row.id === 'github')?.servers).toHaveLength(1)
  })
})

describe('Apps tab', () => {
  it('groups apps by the 14 purpose sections with a Featured showcase on top and refuses a metered app while freeOnly is on', () => {
    expect(PURPOSE_GROUPS).toHaveLength(14)
    expect(FEATURED_APP_IDS).toEqual(['qq', 'wechat', 'feishu', 'wecom', 'slack', 'notion', 'obsidian', 'netbird', 'tailscale', 'vscode', 'github'])
    mount(ready())
    expect(within(screen.getByRole('region', { name: en['purpose.code-devtools'] })).getByRole('button', { name: 'Forgejo' })).toBeTruthy()
    expect(within(screen.getByRole('region', { name: en['dir.featured'] })).getByRole('button', { name: 'GitHub' })).toBeTruthy()
    expect(screen.getByRole('button', { name: t('dir.paidRefused', { name: 'Cloud Notes' }) })).toHaveProperty('disabled', true)
    expect(screen.queryByText('Gitea Mirror')).toBeNull()
  })

  it('opens each app at the top and restores the directory scroll position, purpose filter, and search on return (G1)', () => {
    mount(ready())
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en['purpose.code-devtools']}`) }))
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'forge' } })
    const list = screen.getByRole('region', { name: en.customize })
    list.scrollTop = 450
    press('Forgejo')
    const page = screen.getByRole('region', { name: 'Forgejo' })
    expect(page.scrollTop).toBe(0)
    page.scrollTop = 90
    press(en.backToCustomize)
    expect(screen.getByRole('region', { name: en.customize }).scrollTop).toBe(450)
    expect(screen.getByLabelText<HTMLInputElement>(en.search).value).toBe('forge')
    expect(screen.getByRole('button', { name: new RegExp(`^${en['purpose.code-devtools']}`) }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByLabelText(en.clearSearch))
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${en['purpose.all']}`) }))
    press('Cloud Notes')
    expect(screen.getByRole('region', { name: 'Cloud Notes' }).scrollTop).toBe(0)
  })

  it('renders the exact same unified AppPage and ConnectDialog for MCP-only apps without fake zero counts (G2 & G3)', () => {
    const { openSession } = mount(ready())
    press('Figma')
    expect(screen.getByRole('region', { name: en['app.whatItCanDo'] })).toBeTruthy()
    expect(screen.getByRole('region', { name: en['app.events'] })).toBeTruthy()
    expect(screen.getByRole('region', { name: en['app.whoMayUse'] })).toBeTruthy()
    expect(screen.getByRole('region', { name: en['app.settings'] })).toBeTruthy()
    expect(screen.getByText(en.toolsAfterConnect)).toBeTruthy()
    expect(within(screen.getByRole('region', { name: en['app.whatItCanDo'] })).queryByText('0')).toBeNull()
    const prompts = screen.getByRole('group', { name: en['app.examples'] })
    fireEvent.click(within(prompts).getAllByRole('button')[0]!)
    expect(openSession).toHaveBeenCalledWith('Figma', en['tpl.figma.p1'])
    press(en.connect)
    const dialog = screen.getByRole('dialog', { name: t('connect.title', { name: 'Figma' }) })
    expect(within(dialog).queryByText(en.quickTemplates)).toBeNull()
    expect(within(dialog).getByText(en.connectorOauth)).toBeTruthy()
  })

  it('shows products that cannot be connected only when asked, with their project address', () => {
    mount(ready())
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: 'gitea' } })
    expect(screen.getByText(t('dir.hiddenUnconnectable', { n: 1 }))).toBeTruthy()
    press(en['dir.show'])
    expect(screen.getByRole('link', { name: 'Gitea Mirror' }).getAttribute('href')).toBe('https://example.org/mirror')
  })

  it('finds an app by the name of its family in Chinese', () => {
    mount(ready())
    fireEvent.change(screen.getByLabelText(en.search), { target: { value: zh['family.code'] } })
    expect(screen.getByRole('button', { name: 'Forgejo' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cloud Notes' })).toBeNull()
  })

  it('shows the loading state, and the failure with a way to read again', () => {
    mount({ status: 'loading' })
    expect(screen.getByLabelText(en.loading)).toBeTruthy()
    cleanup()
    const { apps } = mount({ status: 'error', failure: { ok: false, reason: 'transport', message: '' } })
    expect(screen.getByRole('alert').textContent).toContain(en['fail.transport'])
    press(en.retry)
    expect(apps.reload).toHaveBeenCalled()
  })

  it('connects from a row, clears the sign-in value, and names the account', async () => {
    const { apps } = mount(ready())
    press(t('dir.connectName', { name: 'Forgejo' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en['connect.address']), { target: { value: 'https://git.acme.lan' } })
    fireEvent.change(within(dialog).getByLabelText('Access token'), { target: { value: 'secret-1' } })
    expect(within(dialog).getByRole('link', { name: en['connect.openPage'] }).getAttribute('href')).toBe('https://git.acme.lan/user/settings')
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /^Connect/ })) })
    expect(apps.connect).toHaveBeenCalledWith({ app: 'forgejo', method: 'token', values: { token: 'secret-1' }, access: 'member', baseUrl: 'https://git.acme.lan' })
    expect(within(dialog).getByRole('status').textContent).toBe(t('connect.connectedAs', { account: 'chika' }))
    expect(dialog.textContent).not.toContain('secret-1')
  })

  it('puts a refused sign-in under the secret field and keeps what was typed', async () => {
    mount(ready(), commands({ connect: vi.fn(async () => ({ ok: false as const, reason: 'signed-out', message: '' })) }))
    press(t('dir.connectName', { name: 'Forgejo' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en['connect.address']), { target: { value: 'https://git.acme.lan' } })
    fireEvent.change(within(dialog).getByLabelText('Access token'), { target: { value: 'wrong' } })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /^Connect/ })) })
    expect(within(dialog).getByRole('alert').textContent).toBe(en['fail.signed-out'])
    expect(within(dialog).getByLabelText<HTMLInputElement>('Access token').value).toBe('wrong')
  })

  it('waits for a sign-in in the browser, says when it expired, and gives it up on close', async () => {
    vi.useFakeTimers()
    try {
      const oauth = app({ auth: [{ id: 'web', label: text('Sign in'), kind: 'oauth2', fields: [] }], server: { kind: 'fixed', url: 'https://git.acme.lan' } })
      const { apps } = mount(ready({ apps: [oauth] }))
      press(t('dir.connectName', { name: 'Forgejo' }))
      const dialog = screen.getByRole('dialog')
      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /^Connect/ })) })
      expect(within(dialog).getByText('AB-12')).toBeTruthy()
      await act(async () => { await vi.advanceTimersByTimeAsync(SIGN_IN_POLL_MS) })
      expect(within(dialog).getByRole('alert').textContent).toBe(en['fail.expired'])
      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /^Connect/ })) })
      press(en.close)
      expect(apps.signInCancel).toHaveBeenCalledWith('f1')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Page of an app', () => {
  const open = () => { window.history.replaceState(null, '', '#/plugins/forgejo') }

  it('shows what will be there, what the app can do, and the way to connect while no account is connected', async () => {
    open()
    const { openSession } = mount(ready())
    const live = screen.getByRole('region', { name: en['app.live'] })
    expect(within(live).getByText('Issues')).toBeTruthy()
    expect(screen.getByRole('button', { name: en.connect })).toBeTruthy()
    const canDo = screen.getByRole('region', { name: en['app.whatItCanDo'] })
    expect(within(canDo).getByText('List repositories')).toBeTruthy()
    expect(within(canDo).queryByRole('button', { name: /Rule for/ })).toBeNull()
    expect(within(screen.getByRole('region', { name: en['app.whoMayUse'] })).getByText(en['app.noAccountAccess'])).toBeTruthy()
    press(/Review the open pull request/)
    expect(openSession).toHaveBeenCalledWith('Forgejo', 'Review the open pull request')
  })

  it('gives the live views the chosen account and the calls they make', async () => {
    open()
    mount(ready({ connections: [connection(), connection({ id: 'c2' as ConnectionView['id'], label: 'mirror' })] }))
    await act(async () => {})
    expect(screen.getByTestId('live').textContent).toBe('live of git.acme.lan')
    press(t('app.forAccount', { name: 'git.acme.lan' }))
    press('mirror', 'menuitemradio')
    expect(screen.getByTestId('live').textContent).toBe('live of mirror')
    expect(screen.getByTestId('live').getAttribute('data-remote')).toBe('yes')
  })

  it('offers only ask and block for a mandatory confirmation even with an old allow rule', async () => {
    open()
    const operations = app().operations.map(operation => ({ ...operation, requireApproval: true }))
    const { apps } = mount(ready({
      apps: [app({ operations })],
      connections: [connection({ rules: { 'issue.comment': 'allow' } })],
    }))
    await act(async () => {})
    press(t('rule.for', { name: 'Comment', rule: en['rule.ask'] }))
    expect(screen.queryByRole('menuitemradio', { name: en['rule.allow'] })).toBeNull()
    expect(screen.getByRole('menuitemradio', { name: en['rule.ask'] })).toBeTruthy()
    await act(async () => { press(en['rule.block'], 'menuitemradio') })
    expect(apps.update).toHaveBeenCalledWith('c1', { rules: { 'issue.comment': 'block' } })
  })

  it('asks once more before agents may send without asking', async () => {
    open()
    const { apps } = mount(ready({ connections: [connection()] }))
    await act(async () => {})
    press(t('rule.for', { name: 'Comment', rule: en['rule.ask'] }))
    press(en['rule.allow'], 'menuitemradio')
    expect(apps.update).not.toHaveBeenCalled()
    await act(async () => { press(en['allow.confirm']) })
    expect(apps.update).toHaveBeenCalledWith('c1', { rules: { 'issue.comment': 'allow' } })
  })

  it('limits agents to chosen repositories in the product’s own words', async () => {
    open()
    const { apps } = mount(ready({ connections: [connection()] }))
    await act(async () => {})
    expect(apps.read).toHaveBeenCalledWith('c1', 'repo.list', {})
    press(t('scope.for', { name: 'Repositories', value: en['scope.all'] }))
    await act(async () => { press('web', 'menuitemcheckbox') })
    expect(apps.update).toHaveBeenCalledWith('c1', { scope: ['acme/web'] })
  })

  it('names what disconnecting deletes before doing it, and opens an automation with the trigger', async () => {
    open()
    const { apps, openAutomationEditor } = mount(ready({ connections: [connection()] }))
    await act(async () => {})
    press(t('app.createAutomationFor', { name: 'An issue is opened' }))
    expect(openAutomationEditor).toHaveBeenCalledWith('c1', 'issue.opened')
    press(t('dir.moreFor', { name: 'git.acme.lan' }))
    press(en.disconnect, 'menuitem')
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('chika')
    expect(apps.disconnect).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: en.disconnect })) })
    expect(apps.disconnect).toHaveBeenCalledWith('c1')
  })

  it('explains an outcome nobody knows and never offers to repeat it', async () => {
    open()
    mount(ready({ connections: [connection()] }), commands({
      receipts: vi.fn(async () => ({ ok: true as const, value: [{ id: 'r1', connection: 'c1' as ConnectionView['id'], operation: 'issue.comment', effect: 'send' as const, preview: 'Comment on #4', status: 'unknown' as const, by: { kind: 'agent' as const, id: 'atlas' }, at: 1 }] })),
    }))
    expect(await screen.findByText(t('receipt.unknownHelp', { app: 'Forgejo' }))).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.retry })).toBeNull()
  })

  it('draws recorded activity figures with daily spark columns and switches polling in settings', async () => {
    open()
    const now = Date.now()
    const { apps } = mount(ready({ connections: [connection()] }), commands({
      receipts: vi.fn(async () => ({
        ok: true as const,
        value: [
          { id: 'r1', connection: 'c1' as ConnectionView['id'], operation: 'issue.comment', effect: 'send' as const, preview: 'Comment #1', status: 'done' as const, by: { kind: 'agent' as const, id: 'atlas' }, at: now - 86_400_000 },
          { id: 'r2', connection: 'c1' as ConnectionView['id'], operation: 'issue.comment', effect: 'send' as const, preview: 'Comment #2', status: 'done' as const, by: { kind: 'member' as const, id: 'u1' }, at: now - 1_000 },
        ],
      })),
    }))
    const recent = await screen.findByRole('region', { name: en['app.recent'] })
    await waitFor(() => {
      expect(within(recent).getByRole('region', { name: en['app.fig.changes'] })).toBeTruthy()
    })
    expect(within(recent).getByRole('region', { name: en['app.fig.succeeded'] })).toBeTruthy()
    expect(within(recent).getByRole('img', { name: en['app.fig.byDay'] })).toBeTruthy()
    const day = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    expect(recent.textContent).toContain(day(now - 86_400_000))
    expect(recent.textContent).toContain(day(now - 1_000))
    const settings = screen.getByRole('region', { name: en['app.settings'] })
    await act(async () => {
      fireEvent.click(within(settings).getByRole('switch', { name: en['account.watch'] }))
    })
    expect(apps.update).toHaveBeenCalledWith('c1', { watch: true })
  })

  it('says when the address names an app that is not here', () => {
    window.history.replaceState(null, '', '#/plugins/nothing')
    mount(ready())
    expect(screen.getByText(en['app.missing'])).toBeTruthy()
    press(en.backToCustomize)
    expect(window.location.hash).toBe('#/plugins')
  })
})

describe('Settings › Apps', () => {
  it('changes the free-only rule, and says why a change was refused', async () => {
    const apps = commands({ settings: vi.fn(async () => ({ ok: false as const, reason: 'not-allowed', message: '' })) })
    render(<AppsSettings t={t} useIntegrations={select => select(ready())} apps={apps} />)
    await act(async () => { press(en['settings.freeOnly'], 'switch') })
    expect(apps.settings).toHaveBeenCalledWith({ freeOnly: false })
    expect(screen.getAllByRole('alert')[0]!.textContent).toBe(en['fail.not-allowed'])
  })
})

describe('Settings › Apps that could not be read', () => {
  it('offers to read them again', () => {
    const apps = commands()
    render(<AppsSettings t={t} useIntegrations={select => select({ status: 'error', failure: { ok: false, reason: 'not-allowed', message: '' } })} apps={apps} />)
    expect(screen.getByRole('heading', { name: en['settings.failed'] })).toBeTruthy()
    vi.mocked(apps.reload).mockClear()
    press(en.retry)
    expect(apps.reload).toHaveBeenCalled()
  })
})

describe('directory data', () => {
  const answers = (value: unknown) => vi.fn(async () => ({ ok: true as const, value }))

  it('keeps the last directory when a later read fails, and reads again after a change', async () => {
    const read = vi.fn<() => Promise<unknown>>().mockResolvedValue({ ok: true, value: directory() })
    const remote: IntegrationsClientRemote = { directory: read, disconnect: answers(null) } as never
    const source = new IntegrationsSource(remote)
    await source.reload()
    await source.disconnect('c1')
    expect(read).toHaveBeenCalledTimes(2)
    read.mockResolvedValue({ ok: false, error: { code: 'integrations/unreachable', message: 'down' } })
    await source.reload()
    expect(source.source.getSnapshot()).toMatchObject({ status: 'ready', data: { settings: { freeOnly: true } }, failure: { reason: 'unreachable', message: 'down' } })
    source.dispose()
  })

  it('answers a lost connection like a refusal', async () => {
    const remote: IntegrationsClientRemote = { directory: async () => { throw new Error('closed') } } as never
    const source = new IntegrationsSource(remote)
    await source.reload()
    expect(source.source.getSnapshot()).toMatchObject({ status: 'error', failure: { reason: 'transport', message: 'closed' } })
  })

  it('reads scope choices from a list or from the first list of an answer', () => {
    const scope = { value: 'id', label: 'meta.name' }
    expect(scopeChoices([{ id: 1, meta: { name: 'one' } }, { id: 1 }, { other: true }], scope)).toEqual([{ value: '1', label: '1' }])
    expect(scopeChoices({ total: 1, items: [{ id: 'a' }] }, scope)).toEqual([{ value: 'a', label: 'a' }])
    expect(scopeChoices('nothing', scope)).toEqual([])
  })

  it('refuses javascript: and file: URLs in AppPage receipts, ConnectDialog sign-in, and DirectoryRow', async () => {
    const oauthApp = app({
      auth: [{ id: 'oauth', label: text('OAuth'), kind: 'oauth2', fields: [] }],
      operations: [{ id: 'issue.create', title: text('Create issue'), effect: 'write', input: {} }],
    })
    const cmds = commands({
      signInBegin: vi.fn(async () => ({
        ok: true as const,
        value: { kind: 'device' as const, flow: 'f1', url: 'javascript:alert(document.domain)', code: 'ABCD' },
      })),
      signInState: vi.fn(async () => ({ ok: true as const, value: { status: 'waiting' as const } })),
      receipts: vi.fn(async () => ({
        ok: true as const,
        value: [
          {
            id: 'r1', connection: 'c1' as ConnectionView['id'], operation: 'issue.create', effect: 'write' as const,
            status: 'done' as const, preview: 'Created #1', url: 'javascript:alert(1)', at: Date.now(),
            by: { kind: 'member' as const, id: 'u' },
          },
          {
            id: 'r2', connection: 'c1' as ConnectionView['id'], operation: 'issue.create', effect: 'write' as const,
            status: 'done' as const, preview: 'Created #2', url: 'file:///etc/passwd', at: Date.now(),
            by: { kind: 'member' as const, id: 'u' },
          },
        ],
      })),
    })

    render(
      <AppPage
        t={t}
        app={oauthApp}
        entry={{
          id: 'E1', name: 'Forgejo', family: 'code', admission: 'open', priority: 'P1',
          summary: text('Code'), license: 'MIT', cost: 'free', upstream: 'javascript:alert(2)',
        }}
        connections={[connection()]}
        freeOnly
        commands={cmds}
        onTry={() => {}}
        onAutomate={() => {}}
        onConnect={() => {}}
      />,
    )
    await waitFor(() => { expect(cmds.receipts).toHaveBeenCalled() })

    render(<ConnectDialog t={t} app={oauthApp} commands={cmds} onClose={() => {}} />)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'https://127.0.0.1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await waitFor(() => { expect(cmds.signInBegin).toHaveBeenCalled() })
    await waitFor(() => { expect(document.body.textContent).toContain('ABCD') })

    render(
      <ul>
        <DirectoryRow name="Script Catalogue" summary="Summary" href="javascript:alert(3)" />
        <DirectoryRow name="File Catalogue" summary="Summary" href="file:///etc/passwd" />
      </ul>,
    )

    const allHrefs = [...document.body.querySelectorAll('a')].map(a => a.getAttribute('href') ?? '')
    expect(allHrefs.filter(href => /^(?:javascript|file):/i.test(href))).toEqual([])
  })

  it('shows real last-use timestamps and resolves receipt actors and agents to display names instead of raw IDs (G3)', async () => {
    const now = Date.now()
    const cmds = commands({
      receipts: vi.fn(async () => ({
        ok: true as const,
        value: [{
          id: 'r1',
          connection: 'c1' as ConnectionView['id'],
          operation: 'issue.comment',
          effect: 'send' as const,
          preview: 'Comment #9',
          status: 'done' as const,
          by: { kind: 'agent' as const, id: 'agent-uuid-1' },
          approvedBy: 'human-uuid-1',
          at: now - 5_000,
        }],
      })),
    })
    render(
      <AppPage
        t={t}
        app={app()}
        connections={[connection({ lastUsedAt: now - 60_000, agents: ['agent-uuid-1'] })]}
        agents={[{ id: 'agent-uuid-1', name: 'Atlas' }]}
        people={[{ id: 'human-uuid-1', name: 'Chika' }]}
        freeOnly={false}
        commands={cmds}
        onTry={() => {}}
        onAutomate={() => {}}
        onConnect={() => {}}
      />,
    )
    expect(await screen.findByText(/Agent Atlas/)).toBeTruthy()
    expect(screen.getByText(/approved by Chika/)).toBeTruthy()
    expect(screen.queryByText(/agent-uuid-1/)).toBeNull()
    expect(screen.queryByText(/human-uuid-1/)).toBeNull()
    expect(screen.getByText(/last used 1 min ago/)).toBeTruthy()
    cleanup()

    const prevLang = document.documentElement.lang
    document.documentElement.lang = ''
    try {
      const tZh = makeTranslate(zh)
      render(
        <AppPage
          t={tZh}
          app={app()}
          connections={[connection()]}
          agents={[]}
          people={[]}
          freeOnly={false}
          commands={cmds}
          onTry={() => {}}
          onAutomate={() => {}}
          onConnect={() => {}}
        />,
      )
      expect(await screen.findByText(/已删除的智能体/)).toBeTruthy()
      expect(screen.getByText(/已离开的成员/)).toBeTruthy()
    } finally {
      document.documentElement.lang = prevLang
    }
  })

  it('holds remote plugin icons in SquircleGlyph and permits only data:image sources', () => {
    const dataSvg = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg"/>'
    const view = render(
      <div>
        <SquircleGlyph icon={Plug} src="https://127.0.0.1:9/plugin-icon.png" />
        <SquircleGlyph icon={Plug} src={dataSvg} />
      </div>,
    )
    const srcs = [...view.container.querySelectorAll('img')].map(img => img.getAttribute('src') ?? '')
    expect(srcs).toEqual([dataSvg])
  })
})

describe('Messaging onboarding & auto-watch / auto-send controls', () => {
  const wechatApp = (placeholder = 'orsus-ready:wxid_demo'): AppView => app({
    id: 'wechat',
    name: 'WeChat',
    family: 'messages',
    cost: 'own-account',
    server: { kind: 'fixed', url: 'https://local.wechat.orsus' },
    auth: [
      {
        id: 'wechatauto',
        label: text('Local WeChat (wechatauto)'),
        kind: 'fields',
        fields: [{ key: 'account', label: text('WeChat account directory'), kind: 'text', required: false, placeholder }],
      },
    ],
    operations: [
      { id: 'chats.list', title: text('Conversations'), effect: 'read', input: {} },
      { id: 'messages.send', title: text('Send WeChat message'), effect: 'send', input: {} },
    ],
    polls: true,
  })

  const desktopApp = (): AppView => app({
    ...wechatApp(),
    id: 'qq',
    name: 'QQ',
    server: { kind: 'editable', url: 'https://local.qq.orsus' },
    auth: [{
      id: 'local-qq', kind: 'fields', label: text('Local'),
      fields: [
        { key: 'localQqAccount', label: text('Account'), kind: 'text', required: false },
        { key: 'desktopPreview', label: text('Notifications'), kind: 'text', required: false },
      ],
    }],
  })

  it('starts qq from the first Connect button and leaves other sign-in options available', async () => {
    window.history.replaceState(null, '', '#/plugins/qq')
    const cmds = commands({
      connect: vi.fn(async () => ({ ok: true as const, value: connection({ watching: true }) })),
      read: vi.fn(async () => ({ ok: true as const, value: { data: [{ liveSync: 'waiting-notifications' }], more: false, at: 1 } })),
    })
    const product = desktopApp()
    mount(ready({ apps: [product], catalogue: [] }), cmds)
    await act(async () => { press(/^Connect$/); press(/^Connect$/) })
    expect(cmds.connect).toHaveBeenCalledTimes(1)
    expect(cmds.connect).toHaveBeenCalledWith({
      app: 'qq', method: 'local-qq', access: 'member', baseUrl: 'https://local.qq.orsus',
      values: { localQqAccount: '', desktopPreview: 'enabled' },
    })
    expect(cmds.update).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText(en['liveSync.waitingNotifications'])).toBeTruthy()
    press(en['connect.otherWays'])
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(cmds.connect).toHaveBeenCalledTimes(1)
  })

  it('connects desktop qq in one click, without a key or auto-send, and reports an empty source', async () => {
    const cmds = commands({
      read: vi.fn(async () => ({ ok: true as const, value: { data: [{ liveSync: 'waiting-notifications' }], more: false, at: 1 } })),
      update: vi.fn(async () => ({ ok: true as const, value: connection({ watching: true }) })),
    })
    const localWechat = { qqAction: vi.fn(), qqStatus: vi.fn() }
    render(<ConnectDialog t={t} app={desktopApp()} commands={cmds} localWechat={localWechat} onClose={() => {}} />)
    expect(screen.getByText(en['connect.desktopPreview'])).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('switch', { name: en['connect.autoSend'] })).toBeNull()
    await act(async () => { press(/^Connect$/) })
    expect(cmds.connect).toHaveBeenCalledTimes(1)
    expect(cmds.connect).toHaveBeenCalledWith({
      app: 'qq', method: 'local-qq', access: 'member', baseUrl: 'https://local.qq.orsus',
      values: { localQqAccount: '', desktopPreview: 'enabled' },
    })
    expect(cmds.update).toHaveBeenCalledWith('c1', { watch: true })
    for (const action of Object.values(localWechat)) expect(action).not.toHaveBeenCalled()
    expect(screen.getByRole('status').textContent).toMatchInlineSnapshot('"Waiting for the first Windows chat notification. The full source is unavailable and no chat messages have been read."')
  })

  it('warns when the local account is saved but background updates fail', async () => {
    const cmds = commands({ update: vi.fn(async () => ({ ok: false as const, reason: 'unreachable' as const, message: '' })) })
    render(<ConnectDialog t={t} app={desktopApp()} commands={cmds} onClose={() => {}} />)
    await act(async () => { press(/^Connect$/) })
    expect(screen.getByRole('status').textContent).toBe(en['connect.watchFailed'])
    expect(cmds.read).not.toHaveBeenCalled()
  })

  it('connects WeChat via wechatauto with detected account radio, hides server URL, enables live watch, and supports opt-in auto-send', async () => {
    const cmds = commands({
      connect: vi.fn(async () => ({ ok: true as const, value: connection({ id: 'c-wx' as ConnectionView['id'], app: 'wechat' as ConnectionView['app'], account: 'wxid_demo' }) })),
    })
    render(<ConnectDialog t={t} app={wechatApp()} commands={cmds} onClose={() => {}} />)
    expect(screen.getByText(en['connect.wechatAutoMode'])).toBeTruthy()
    expect(screen.getByLabelText(/wxid_demo/)).toBeTruthy()
    expect(screen.queryByLabelText(en['connect.addressOptional'])).toBeNull()

    const autoSendSwitch = screen.getByRole('switch', { name: en['connect.autoSend'] })
    fireEvent.click(autoSendSwitch)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Connect$/ })) })
    expect(cmds.connect).toHaveBeenCalledWith(expect.objectContaining({
      app: 'wechat',
      method: 'wechatauto',
      values: { account: 'wxid_demo' },
    }))
    expect(cmds.update).toHaveBeenCalledWith('c-wx', { watch: true, rules: { 'messages.send': 'allow' } })
  })

  it('allows one-click WeChat connection even before warmup populates detected accounts', async () => {
    const cmds = commands({
      connect: vi.fn(async () => ({ ok: true as const, value: connection({ id: 'c-wx2' as ConnectionView['id'], app: 'wechat' as ConnectionView['app'], account: 'Chika (wxid_demo)' }) })),
    })
    render(<ConnectDialog t={t} app={wechatApp('wxid_... (optional)')} commands={cmds} onClose={() => {}} />)
    const connectBtn = screen.getByRole<HTMLButtonElement>('button', { name: /^Connect$/ })
    expect(connectBtn.disabled).toBe(false)
    await act(async () => { fireEvent.click(connectBtn) })
    expect(cmds.connect).toHaveBeenCalledWith(expect.objectContaining({
      app: 'wechat',
      method: 'wechatauto',
      values: { account: '' },
    }))
    expect(cmds.update).toHaveBeenCalledWith('c-wx2', { watch: true })
  })

  it('exposes the Auto-send replies toggle with confirmation in AppPage settings for messaging apps', async () => {
    const cmds = commands()
    render(
      <AppPage
        t={t}
        app={wechatApp()}
        connections={[connection({ id: 'c-wx' as ConnectionView['id'], app: 'wechat' as ConnectionView['app'], rules: {} })]}
        freeOnly={false}
        commands={cmds}
        onTry={() => {}}
        onAutomate={() => {}}
        onConnect={() => {}}
      />,
    )
    const toggle = screen.getByRole('switch', { name: en['app.autoSend'] })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    const confirmBtn = await screen.findByRole('button', { name: en['allow.confirm'] })
    await act(async () => { fireEvent.click(confirmBtn) })
    expect(cmds.update).toHaveBeenCalledWith('c-wx', { rules: { 'messages.send': 'allow' } })
  })

  it('shows the drawn logo of an app that names only a neutral symbol', async () => {
    const pairs: readonly [string, string, string, string][] = [
      ['feishu', 'Feishu', 'generic:chat', 'feishu'],
      ['wecom', 'WeCom', 'generic:chat', 'wecom'],
      ['slack', 'Slack', 'generic:chat', 'slack'],
      ['dingtalk', 'DingTalk', 'generic:chat', 'dingtalk'],
      ['teams', 'Microsoft Teams', 'generic:chat', 'teams'],
      ['netbird', 'NetBird', 'generic:network', 'netbird'],
      ['vscode', 'VS Code', 'generic:code', 'vscode'],
      ['twilio-sms', 'Twilio SMS', 'generic:chat', 'twilio'],
      ['wps-collaboration', 'WPS 365', 'generic:chat', 'wps'],
      ['tencent-meeting', 'Tencent Meeting', 'generic:video', 'tencent-meeting'],
    ]
    for (const [id, name, legacyMark, expectedSlug] of pairs) {
      expect(resolveBrandMark(id, legacyMark)).toBe(expectedSlug)
      const { container, unmount } = render(<BrandAppMark name={name} mark={legacyMark} />)
      const tile = container.querySelector(`[data-app-mark="${expectedSlug}"]`)
      expect(tile, `${id} should render brand mark ${expectedSlug}`).not.toBeNull()
      await waitFor(() => { expect(tile?.querySelector('img')?.getAttribute('src')).toContain('data:image/svg+xml,') })
      unmount()
    }
  })
})
