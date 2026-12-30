// @vitest-environment jsdom
/**
 * Regression tests for Workstream 3B UI fixes:
 * - A4: AppPage native agent access preserves other connected apps when restricting from allow-all (`null`),
 *   normalizes back to `null` when re-enabling all apps, and toggles all installed MCP servers + hybrid native/MCP apps.
 * - P1 / M5: PluginPage interactive per-agent access controls (SelectMenu & read-only Switch) and Customize wiring.
 * - QQ embedded `qqauto`: ConnectDialog detected account list with ready badge, desktopChatRequest bypass, and
 *   LiveSyncGuide clean null render for `active` and `active-qqauto`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { AppView, DirectoryView } from '@moonweaveai/orsus-experimental-integrations'
import type { ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { CustomizeModel, Outcome } from '../src/client/controller.ts'
import { Customize } from '../src/client/Customize.tsx'
import { AppPage } from '../src/client/directory/AppPage.tsx'
import { ConnectDialog } from '../src/client/directory/ConnectDialog.tsx'
import { desktopChatRequest } from '../src/client/directory/desktop-chat.ts'
import { LiveSyncGuide } from '../src/client/directory/LiveSyncGuide.tsx'
import type { AppsCommands, AppsModel } from '../src/client/directory/source.ts'
import { en, zh } from '../src/client/locales.ts'
import { PluginPage } from '../src/client/PluginPage.tsx'
import type { PluginEntity } from '../src/client/types.ts'
import { ViewOnly } from '../src/client/view-only.ts'

const tEn = makeTranslate(en)
const tZh = makeTranslate(zh)
const txt = (enText: string, zhText: string = enText) => ({ en: enText, zh: zhText })

const makeApp = (patch: Partial<AppView> = {}): AppView => ({
  id: 'github',
  name: 'GitHub',
  summary: txt('Repositories and pull requests', '代码仓库与审查'),
  family: 'code',
  cost: 'own-account',
  server: { kind: 'fixed', url: 'https://api.github.com' },
  auth: [{
    id: 'token',
    label: txt('Access token', '访问令牌'),
    kind: 'fields',
    fields: [{ key: 'token', label: txt('Token', '令牌'), kind: 'secret' }],
  }],
  operations: [{ id: 'repo.list', title: txt('List repositories', '列出仓库'), effect: 'read', input: {} }],
  triggers: [],
  polls: true,
  examples: [txt('List open pull requests')],
  tested: 'GitHub API',
  ...patch,
})

const makeConn = (patch: Partial<ConnectionView> = {}): ConnectionView => ({
  id: 'conn-gh' as ConnectionView['id'],
  app: 'github' as ConnectionView['app'],
  label: 'github.com',
  account: 'chika',
  baseUrl: 'https://api.github.com',
  spaceId: 'sp-1',
  ownerId: 'u-1',
  access: 'space',
  method: 'token',
  status: 'ready',
  rules: {},
  watching: false,
  editable: true,
  createdAt: 1,
  checkedAt: Date.now(),
  agents: ['a1'],
  ...patch,
})

const makePlugin = (patch: Partial<PluginEntity> = {}): PluginEntity => ({
  id: EntityId('session-query'),
  rev: 1,
  kind: 'plugin',
  group: 'bundle',
  name: 'Session Query',
  desc: 'Search past sessions',
  tier: 'official',
  installed: true,
  on: true,
  grantable: true,
  grantLevels: ['read', 'ask', 'write'],
  grantTargets: ['@moonweaveai/orsus-tool-session-query'],
  agents: ['a1'],
  ...patch,
})

const makeAppsCommands = (overrides: Partial<AppsCommands> = {}): AppsCommands => ({
  reload: vi.fn(async () => undefined),
  connect: vi.fn(async () => ({ ok: true as const, value: makeConn() })),
  check: vi.fn(async () => ({ ok: true as const, value: makeConn() })),
  update: vi.fn(async () => ({ ok: true as const, value: makeConn() })),
  disconnect: vi.fn(async () => ({ ok: true as const, value: null })),
  signInBegin: vi.fn(async () => ({ ok: true as const, value: { kind: 'device' as const, flow: 'f1', url: 'https://example.org', code: '1234' } })),
  signInState: vi.fn(async () => ({ ok: true as const, value: { status: 'waiting' as const } })),
  signInCancel: vi.fn(async () => undefined),
  receipts: vi.fn(async () => ({ ok: true as const, value: [] })),
  read: vi.fn(async () => ({ ok: true as const, value: { data: [], more: false, at: 1 } })),
  live: { read: vi.fn(async () => ({ data: [], more: false, at: 1 })) },
  webhook: vi.fn(async () => ({ ok: true as const, value: { url: 'https://orsus/hook', secret: 'sec' } })),
  settings: vi.fn(async () => ({ ok: true as const, value: { freeOnly: false, pollSeconds: 300, receiptDays: 90 } })),
  selection: vi.fn(async () => ({ ok: true as const, value: null })),
  select: vi.fn(async () => ({ ok: true as const, value: null })),
  ...overrides,
})

const makeModel = (patch: Partial<CustomizeModel> = {}): CustomizeModel => ({
  status: 'ready',
  online: true,
  trashed: [],
  agents: [
    { id: 'a1', name: 'Atlas', perms: { '@moonweaveai/orsus-tool-session-query': 'read' } },
    { id: 'a2', name: 'Quill', perms: {} },
  ],
  plugins: [makePlugin()],
  connectors: [
    makePlugin({
      id: EntityId('mcp:github'),
      kind: 'connector',
      group: 'connector',
      name: 'GitHub MCP',
      tier: 'workspace',
      conn: 'ok',
      grantable: true,
      grantLevels: ['read', 'ask', 'write'],
      grantTargets: ['mcp:github'],
      agents: ['a1'],
    }),
  ],
  skills: [],
  automations: [],
  projects: [],
  ...patch,
})

const ok: Outcome = { ok: true, value: 'ok' }

beforeEach(() => { window.history.replaceState(null, '', '#/plugins') })
afterEach(cleanup)

describe('A4 — AppPage native agent access preservation and multi-MCP toggling', () => {
  it('preserves other connected apps when unchecking an app from default allow-all (null) and normalizes back to null when all apps are re-enabled', async () => {
    const ghConn = makeConn({ id: 'conn-gh' as ConnectionView['id'], app: 'github' as ConnectionView['app'], agents: ['a1'] })
    const wxConn = makeConn({ id: 'conn-wx' as ConnectionView['id'], app: 'wechat' as ConnectionView['app'], agents: ['a1'] })
    const selection = vi.fn<NonNullable<AppsCommands['selection']>>()
      .mockResolvedValueOnce({ ok: true, value: null })
      .mockResolvedValueOnce({ ok: true, value: ['conn-wx'] })
    const select = vi.fn<NonNullable<AppsCommands['select']>>(async () => ({ ok: true, value: null }))
    const cmds = makeAppsCommands({ selection, select })

    const { rerender } = render(
      <AppPage
        t={tEn}
        app={makeApp()}
        connections={[ghConn]}
        allConnections={[ghConn, wxConn]}
        agents={[{ id: 'a1', name: 'Atlas' }]}
        freeOnly={false}
        commands={cmds}
        onTry={vi.fn()}
        onAutomate={vi.fn()}
        onConnect={vi.fn()}
      />,
    )

    // Unchecking GitHub while agent selection is null preserves WeChat (`['conn-wx']`), never `[]`.
    const accessGroup = screen.getByRole('group', { name: en['app.agentAccess'] })
    await act(async () => {
      fireEvent.click(within(accessGroup).getByRole('switch', { name: tEn('enable', { name: 'Atlas' }) }))
    })
    expect(select).toHaveBeenCalledWith({ kind: 'agent', id: 'a1' }, ['conn-wx'])

    // Re-checking GitHub when every connection in `allConnections` is now included normalizes back to `null`.
    rerender(
      <AppPage
        t={tEn}
        app={makeApp()}
        connections={[makeConn({ ...ghConn, agents: [] })]}
        allConnections={[ghConn, wxConn]}
        agents={[{ id: 'a1', name: 'Atlas' }]}
        freeOnly={false}
        commands={cmds}
        onTry={vi.fn()}
        onAutomate={vi.fn()}
        onConnect={vi.fn()}
      />,
    )
    await act(async () => {
      fireEvent.click(within(screen.getByRole('group', { name: en['app.agentAccess'] })).getByRole('switch', { name: tEn('enable', { name: 'Atlas' }) }))
    })
    expect(select).toHaveBeenLastCalledWith({ kind: 'agent', id: 'a1' }, null)
  })

  it('passes allConnections from Customize to AppPage and toggles both native connections and every installed MCP server', async () => {
    const ghConn = makeConn({ id: 'conn-gh' as ConnectionView['id'], app: 'github' as ConnectionView['app'], agents: ['a1'] })
    const linearConn = makeConn({ id: 'conn-lin' as ConnectionView['id'], app: 'linear' as ConnectionView['app'], agents: ['a1'] })
    const select = vi.fn<NonNullable<AppsCommands['select']>>(async () => ({ ok: true, value: null }))
    const apps = makeAppsCommands({
      selection: vi.fn(async () => ({ ok: true as const, value: null })),
      select,
    })
    const setAccess = vi.fn(async () => ok)
    const customizeCommands = {
      reload: vi.fn(),
      install: vi.fn(async () => ok),
      testConnector: vi.fn(async () => ({ ok: true, value: { ok: true, tools: [] } })),
      setEnabled: vi.fn(async () => ok),
      remove: vi.fn(async () => ok),
      reauth: vi.fn(async () => ok),
      setAccess,
    }
    const ghMcp1 = makePlugin({ id: EntityId('mcp:github'), kind: 'connector', name: 'GitHub', agents: ['a1'] })
    const ghMcp2 = makePlugin({ id: EntityId('mcp:gh'), kind: 'connector', name: 'GitHub', agents: ['a1'] })
    const dir: DirectoryView = {
      apps: [makeApp(), makeApp({ id: 'linear', name: 'Linear' })],
      catalogue: [],
      connections: [ghConn, linearConn],
      settings: { freeOnly: false, pollSeconds: 300, receiptDays: 90 },
    }
    const appsModel: AppsModel = { status: 'ready', data: dir }
    window.history.replaceState(null, '', '#/plugins/github')
    render(
      <Customize
        t={tEn}
        useModel={sel => sel(makeModel({ connectors: [ghMcp1, ghMcp2] }))}
        useIntegrations={sel => sel(appsModel)}
        commands={customizeCommands as never}
        apps={apps}
      />,
    )

    const accessGroup = screen.getByRole('group', { name: en['app.agentAccess'] })
    await act(async () => {
      fireEvent.click(within(accessGroup).getByRole('switch', { name: tEn('enable', { name: 'Atlas' }) }))
    })
    expect(select).toHaveBeenCalledWith({ kind: 'agent', id: 'a1' }, ['conn-lin'])
    expect(setAccess).toHaveBeenCalledWith('a1', 'mcp:github', 'off')
    expect(setAccess).toHaveBeenCalledWith('a1', 'mcp:gh', 'off')
  })
})

describe('P1 / M5 — PluginPage interactive per-agent access controls', () => {
  it('lists all active agents, resolves grantTargets perms, and calls onSetAccess via SelectMenu', async () => {
    const onSetAccess = vi.fn()
    render(
      <PluginPage
        t={tEn}
        model={makeModel()}
        item={makePlugin()}
        initialTab="agents"
        backLabel={en.backToCustomize}
        onBack={vi.fn()}
        onEnable={vi.fn()}
        onInstall={vi.fn()}
        onRemove={vi.fn()}
        onSetAccess={onSetAccess}
      />,
    )

    // Atlas has 'read' resolved via grantTargets; Quill has 'off'.
    const atlasTrigger = screen.getByRole('button', { name: tEn('accessForAgent', { name: 'Atlas' }) })
    expect(atlasTrigger.textContent).toContain(en.permRead)
    const quillTrigger = screen.getByRole('button', { name: tEn('accessForAgent', { name: 'Quill' }) })
    expect(quillTrigger.textContent).toContain(en.permOff)

    fireEvent.click(quillTrigger)
    fireEvent.click(await screen.findByRole('option', { name: en.permWrite }))
    expect(onSetAccess).toHaveBeenCalledWith('a2', 'session-query', 'write')
  })

  it('renders a Switch when only a single non-off level applies and hides edit controls for ViewOnly viewers', () => {
    const onSetAccess = vi.fn()
    const readOnlyPlugin = makePlugin({ grantLevels: ['read'] })
    const { rerender } = render(
      <PluginPage
        t={tEn}
        model={makeModel()}
        item={readOnlyPlugin}
        initialTab="agents"
        backLabel={en.backToCustomize}
        onBack={vi.fn()}
        onEnable={vi.fn()}
        onInstall={vi.fn()}
        onRemove={vi.fn()}
        onSetAccess={onSetAccess}
      />,
    )

    const quillSwitch = screen.getByRole('switch', { name: tEn('accessForAgent', { name: 'Quill' }) })
    expect(quillSwitch.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(quillSwitch)
    expect(onSetAccess).toHaveBeenCalledWith('a2', 'session-query', 'read')

    rerender(
      <ViewOnly.Provider value={en['reason.act.viewer']}>
        <PluginPage
          t={tEn}
          model={makeModel()}
          item={readOnlyPlugin}
          initialTab="agents"
          backLabel={en.backToCustomize}
          onBack={vi.fn()}
          onEnable={vi.fn()}
          onInstall={vi.fn()}
          onRemove={vi.fn()}
          onSetAccess={onSetAccess}
        />
      </ViewOnly.Provider>,
    )
    expect(screen.queryByRole('switch', { name: tEn('accessForAgent', { name: 'Quill' }) })).toBeNull()
    expect(screen.getByText(en.permRead)).toBeTruthy()
  })

  it('wires Customize PluginPage onSetAccess through commands.setAccess', async () => {
    const setAccess = vi.fn(async () => ok)
    const customizeCommands = {
      reload: vi.fn(),
      install: vi.fn(async () => ok),
      testConnector: vi.fn(async () => ({ ok: true, value: { ok: true, tools: [] } })),
      setEnabled: vi.fn(async () => ok),
      remove: vi.fn(async () => ok),
      reauth: vi.fn(async () => ok),
      setAccess,
    }
    window.history.replaceState(null, '', '#/plugins/plugins/session-query')
    render(
      <Customize
        t={tEn}
        useModel={sel => sel(makeModel())}
        commands={customizeCommands as never}
      />,
    )
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en.agents) }))
    fireEvent.click(screen.getByRole('button', { name: tEn('accessForAgent', { name: 'Quill' }) }))
    fireEvent.click(await screen.findByRole('option', { name: en.permAsk }))
    await waitFor(() => {
      expect(setAccess).toHaveBeenCalledWith('a2', 'session-query', 'ask')
    })
  })
})

describe('QQ embedded qqauto — ConnectDialog, desktopChatRequest, and LiveSyncGuide', () => {
  const qqAutoApp = (placeholder = 'orsus-ready:Chika Komari (1211095767)|liveSync=active'): AppView => makeApp({
    id: 'qq',
    name: 'QQ',
    family: 'messages',
    mark: 'qq',
    server: { kind: 'editable', url: 'https://local.qq.orsus' },
    auth: [
      {
        id: 'local-qq',
        label: txt('Local QQ (Silent)', '一键连接本机 QQ（静默模式，推荐）'),
        kind: 'fields',
        fields: [{
          key: 'localQqAccount',
          label: txt('QQ account', 'QQ 账号'),
          kind: 'text',
          required: false,
          placeholder,
        }],
      },
      {
        id: 'onebot',
        label: txt('OneBot v11', 'OneBot v11'),
        kind: 'fields',
        fields: [],
      },
    ],
    operations: [
      { id: 'chats.list', title: txt('Conversations', '最近会话'), effect: 'read', input: {} },
      { id: 'messages.send', title: txt('Send QQ message', '发送 QQ 消息'), effect: 'send', input: {} },
    ],
  })

  it('bypasses read-only desktopChatRequest when desktopPreview is omitted or liveSync=active', () => {
    expect(desktopChatRequest(qqAutoApp())).toBeUndefined()
    const withDesktopField = makeApp({
      ...qqAutoApp('orsus-ready:Chika Komari (1211095767)|liveSync=active-qqauto'),
      auth: [{
        id: 'local-qq',
        label: txt('Local QQ'),
        kind: 'fields',
        fields: [
          { key: 'localQqAccount', label: txt('Account'), kind: 'text', required: false, placeholder: 'orsus-ready:Chika Komari (1211095767)|liveSync=active-qqauto' },
          { key: 'desktopPreview', label: txt('Notifications'), kind: 'text', required: false },
        ],
      }],
    })
    expect(desktopChatRequest(withDesktopField)).toBeUndefined()
  })

  it('renders detected QQ accounts with green ready badge in ConnectDialog without legacy disabled or notification notices', async () => {
    const connect = vi.fn(async () => ({
      ok: true as const,
      value: makeConn({ id: 'conn-qq' as ConnectionView['id'], app: 'qq' as ConnectionView['app'], account: 'Chika Komari (1211095767)' }),
    }))
    const update = vi.fn(async () => ({ ok: true as const, value: makeConn({ watching: true }) }))
    const qqStatus = vi.fn(async () => ({ runtime: 'disabled' as const, online: false }))
    const onEnableLocalMessages = vi.fn(async () => true)

    render(
      <ConnectDialog
        t={tZh}
        app={qqAutoApp('orsus-ready:Chika Komari (1211095767),Alt QQ (222222)|liveSync=active')}
        commands={makeAppsCommands({ connect, update })}
        localWechat={{ qqStatus }}
        onEnableLocalMessages={onEnableLocalMessages}
        onClose={vi.fn()}
      />,
    )

    expect(screen.getByText(zh['connect.qqAutoMode'])).toBeTruthy()
    expect(screen.getByText(zh['connect.qqCandidates'])).toBeTruthy()
    expect(screen.getByLabelText(/Chika Komari \(1211095767\)/)).toBeTruthy()
    expect(screen.getByLabelText(/Alt QQ \(222222\)/)).toBeTruthy()
    expect(screen.getAllByText(zh['connect.wechatAutoReady'])).toHaveLength(2)
    expect(screen.queryByText(zh['connect.qqLocalNeeds'])).toBeNull()
    expect(screen.queryByText(zh['connect.wechatEnableService'])).toBeNull()
    expect(screen.queryByText(zh['liveSync.waitingNotifications'])).toBeNull()
    expect(qqStatus).not.toHaveBeenCalled()
    expect(onEnableLocalMessages).not.toHaveBeenCalled()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: zh.connect }))
    })
    expect(connect).toHaveBeenCalledWith(expect.objectContaining({
      app: 'qq',
      method: 'local-qq',
      values: { localQqAccount: 'Chika Komari (1211095767)' },
    }))
    expect(update).toHaveBeenCalledWith('conn-qq', { watch: true })
  })

  it('returns null cleanly from LiveSyncGuide for active and active-qqauto and fires onSynced on transition to active-qqauto', async () => {
    for (const liveSync of ['active', 'active-qqauto'] as const) {
      const read = vi.fn(async () => ({
        ok: true as const,
        value: { data: [{ account: 'Chika Komari (1211095767)', mode: 'local-qq', liveSync }], at: Date.now(), more: false },
      }))
      const view = render(
        <LiveSyncGuide
          t={tZh}
          appId="qq"
          connection={makeConn({ app: 'qq' as ConnectionView['app'], method: 'local-qq' })}
          commands={makeAppsCommands({ read })}
          onSynced={vi.fn()}
        />,
      )
      await waitFor(() => { expect(read).toHaveBeenCalledTimes(1) })
      expect(view.container.innerHTML).toBe('')
      expect(screen.queryByText(zh['liveSync.qqOnebotNeededTitle'])).toBeNull()
      expect(screen.queryByText(zh['liveSync.waitingNotifications'])).toBeNull()
      cleanup()
    }

    const onSynced = vi.fn()
    const cmds = makeAppsCommands({
      read: vi.fn(async () => ({
        ok: true as const,
        value: { data: [{ liveSync: 'bridge-waiting-login' }], at: Date.now(), more: false },
      })),
      live: {
        read: vi.fn(),
        prepare: vi.fn(async () => ({ ok: true as const, value: { preview: 'Recheck', digest: 'd1' } })),
        run: vi.fn(async () => ({ ok: true as const, value: { data: { liveSync: 'active-qqauto' }, at: Date.now(), more: false } })),
      },
    })
    render(
      <LiveSyncGuide
        t={tZh}
        appId="qq"
        connection={makeConn({ app: 'qq' as ConnectionView['app'], method: 'local-qq' })}
        commands={cmds}
        onSynced={onSynced}
      />,
    )
    const recheck = await screen.findByRole('button', { name: zh['liveSync.recheck'] })
    await act(async () => { fireEvent.click(recheck) })
    expect(onSynced).toHaveBeenCalledTimes(1)
    expect(screen.getByText(zh['liveSync.nowActive'])).toBeTruthy()
  })
})
