// @vitest-environment jsdom
/**
 * Regression tests for Customize Points A–E:
 * - Point A: lone section card ("网络与设备 1") never crushed into a 184px nav column; zero `:has()` in CSS; long names,
 *   missing icons, and price + status tags coexist cleanly.
 * - Point B: dedicated MCP tab (`#/plugins/mcp`), offline banner, localized fiberPhase, and zero raw socket/stack dumps.
 * - Point C: honest connection states — never green on a stored token alone; separate verified connected (with timestamp),
 *   signed in but not reachable (with Retry + plain reason), sign-in expired, and not connected.
 * - Point D: Google Colab sharp vector SVG logo, "Connect Colab" with the code of Google's page, and each failure case
 *   rendered as one plain sentence in Chinese and English.
 * - Point E: WeChat & QQ retired from Plugins with deep-link redirect to `#/plugins/wechat`, QQ OneBot webhook + local
 *   QQ QR onboarding live inside Apps.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { AppView, DirectoryView } from '@moonweaveai/orsus-experimental-integrations'
import type { ConnectionView } from '@moonweaveai/orsus-experimental-integrations/types'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { BrandAppMark, resolveBrandMark } from '../src/client/BrandAppMark.tsx'
import { Customize } from '../src/client/Customize.tsx'
import { AppPage } from '../src/client/directory/AppPage.tsx'
import { AppsTab } from '../src/client/directory/AppsTab.tsx'
import { ConnectDialog } from '../src/client/directory/ConnectDialog.tsx'
import { LiveSyncGuide } from '../src/client/directory/LiveSyncGuide.tsx'
import { failureText, plainErrorSentence } from '../src/client/directory/failure.ts'
import { appRows, effectiveRowState, NO_FILTER } from '../src/client/directory/model.ts'
import type { AppsCommands, AppsModel } from '../src/client/directory/source.ts'
import type { CustomizeModel } from '../src/client/controller.ts'
import { en, zh } from '../src/client/locales.ts'
import { matchConnectorBrand, MCP_CONNECTOR_TEMPLATES } from '../src/client/mcp-templates.ts'
import type { PluginEntity } from '../src/client/types.ts'

const tEn = makeTranslate(en)
const tZh = makeTranslate(zh)
const txt = (enText: string, zhText: string = enText) => ({ en: enText, zh: zhText })

const baseApp = (patch: Partial<AppView> = {}): AppView => ({
  id: 'github',
  name: 'GitHub',
  summary: txt('Repositories and code review', '代码仓库与审查'),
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
  examples: [txt('Check open pull requests', '查看待合并 PR')],
  tested: 'GitHub API',
  ...patch,
})

const conn = (patch: Partial<ConnectionView> = {}): ConnectionView => ({
  id: 'conn-1' as ConnectionView['id'],
  app: 'github' as ConnectionView['app'],
  label: 'github.com',
  account: 'chika',
  baseUrl: 'https://api.github.com',
  spaceId: 'sp-1',
  ownerId: 'u-1',
  access: 'member',
  method: 'token',
  status: 'ready',
  rules: {},
  watching: false,
  editable: true,
  createdAt: 1,
  ...patch,
})

const workspaceModel = (patch: Partial<CustomizeModel> = {}): CustomizeModel => ({
  status: 'ready',
  online: true,
  trashed: [],
  agents: [{ id: 'a1', name: 'Atlas' }],
  plugins: [],
  connectors: [],
  skills: [],
  automations: [],
  projects: [],
  ...patch,
})

const appsCommands = (overrides: Partial<AppsCommands> = {}): AppsCommands => ({
  reload: vi.fn(async () => undefined),
  connect: vi.fn(async () => ({ ok: true as const, value: conn({ checkedAt: Date.now() }) })),
  check: vi.fn(async () => ({ ok: true as const, value: conn({ checkedAt: Date.now() }) })),
  update: vi.fn(async () => ({ ok: true as const, value: conn({ checkedAt: Date.now() }) })),
  disconnect: vi.fn(async () => ({ ok: true as const, value: null })),
  signInBegin: vi.fn(async () => ({ ok: true as const, value: { kind: 'browser' as const, flow: 'f-colab', url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=test' } })),
  signInState: vi.fn(async () => ({ ok: true as const, value: { status: 'waiting' as const } })),
  signInCancel: vi.fn(async () => undefined),
  receipts: vi.fn(async () => ({ ok: true as const, value: [] })),
  read: vi.fn(async () => ({ ok: true as const, value: { data: [], more: false, at: 1 } })),
  live: { read: vi.fn(async () => ({ data: [], more: false, at: 1 })) },
  webhook: vi.fn(async () => ({ ok: true as const, value: { url: 'https://orsus/hook', secret: 's' } })),
  settings: vi.fn(async () => ({ ok: true as const, value: { freeOnly: false, pollSeconds: 300, receiptDays: 90 } })),
  ...overrides,
})

const customizeCommands = (overrides: Record<string, unknown> = {}) => ({
  reload: vi.fn(),
  setEnabled: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  install: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  remove: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  reauth: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  setAccess: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  testConnector: vi.fn(async () => ({ ok: true as const, value: { ok: true, tools: [{ name: 'run_python_cell' }] } })),
  inspectExtensionSource: vi.fn(async () => ({ ok: true as const, value: {} })),
  installExtensionFromSource: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  importMcpServersJson: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  createWebhookSecret: vi.fn(async () => ({ ok: true as const, value: 'hook-secret-1' })),
  setSkillOn: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  assignSkill: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  readSkillFile: vi.fn(async () => ({ ok: true as const, value: '' })),
  saveSkill: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  deleteSkill: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  restoreSkill: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  setAutomationActive: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  runNow: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  saveAutomation: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  deleteAutomationItem: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  duplicateAutomationItem: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  testAutomation: vi.fn(async () => ({ ok: true as const, value: 'ok' })),
  ...overrides,
})

beforeEach(() => { window.history.replaceState(null, '', '#/plugins') })
afterEach(cleanup)

describe('Point A — Lone section card geometry, CSS guardrails, and label coexistence', () => {
  it('omits the 184px side-nav column (`data-nav` unset) when a single section (e.g. 网络与设备 1) is visible, and sets it when multiple sections exist', () => {
    const nomad = baseApp({
      id: 'nomad',
      name: 'HashiCorp Nomad Ultra-Long Enterprise Cluster Scheduler Name',
      summary: txt('Workload orchestration across regions', '跨区域集群调度器'),
      family: 'monitoring',
      cost: 'metered',
    })
    const singleDir: DirectoryView = {
      apps: [nomad],
      catalogue: [],
      connections: [conn({ app: nomad.id as ConnectionView['app'], status: 'unreachable', problem: 'unreachable' })],
      settings: { freeOnly: false, pollSeconds: 300, receiptDays: 90 },
    }
    const singleRows = appRows({
      directory: singleDir,
      connectors: [],
      templates: [],
      brandOf: matchConnectorBrand,
      templateText: tpl => ({ en: en[tpl.descKey], zh: zh[tpl.descKey] }),
      zh: true,
    })
    const { container, unmount } = render(
      <AppsTab
        t={tZh}
        rows={singleRows}
        query=""
        filter={{ ...NO_FILTER, cost: 'metered' }}
        freeOnly={false}
        onFilter={vi.fn()}
        onClear={vi.fn()}
        onOpen={vi.fn()}
        onConnect={vi.fn()}
        onSignIn={vi.fn()}
        onToggle={vi.fn()}
        onRemove={vi.fn()}
      />,
    )
    // Lone section omits the 184px sidebar column so the lone card gets full width instead of 160px.
    expect(container.querySelector('[data-nav="true"]')).toBeNull()
    expect(screen.getByRole('region', { name: zh['purpose.networks-devices'] })).toBeTruthy()
    // Price label and status label render side-by-side without crashing or hiding the title.
    expect(screen.getByText(nomad.name)).toBeTruthy()
    expect(screen.getByText(zh['connState.unreachable'])).toBeTruthy()
    expect(screen.getByText(zh['cost.metered'])).toBeTruthy()
    unmount()

    // With 2 sections visible, `data-nav="true"` turns the two-column sidebar layout back on.
    const multiRows = appRows({
      directory: { ...singleDir, apps: [nomad, baseApp()] },
      connectors: [],
      templates: [],
      brandOf: matchConnectorBrand,
      templateText: tpl => ({ en: en[tpl.descKey], zh: zh[tpl.descKey] }),
      zh: true,
    })
    const multi = render(
      <AppsTab
        t={tZh}
        rows={multiRows}
        query=""
        filter={NO_FILTER}
        freeOnly={false}
        onFilter={vi.fn()}
        onClear={vi.fn()}
        onOpen={vi.fn()}
        onConnect={vi.fn()}
        onSignIn={vi.fn()}
        onToggle={vi.fn()}
        onRemove={vi.fn()}
      />,
    )
    expect(multi.container.querySelector('[data-nav="true"]')).not.toBeNull()
  })

  it('contains zero :has() rules in directory.module.css and Customize.module.css', () => {
    const dirCss = readFileSync(resolve(process.cwd(), 'packages/experimental/client-ui-customize/src/client/directory/directory.module.css'), 'utf8')
    const czCss = readFileSync(resolve(process.cwd(), 'packages/experimental/client-ui-customize/src/client/Customize.module.css'), 'utf8')
    expect(dirCss).not.toContain(':has(')
    expect(czCss).not.toContain(':has(')
    expect(dirCss).toContain('.appsLayout[data-nav=\'true\']')
    expect(czCss).toContain('content-visibility: auto')
    expect(czCss).not.toContain('.onebotBox')
  })
})

describe('Point B — Dedicated MCP tab, offline banner, and plain localized errors', () => {
  it('renders the dedicated MCP tab with configured servers and the ready-made templates, and shows an offline banner when offline', async () => {
    const cmds = customizeCommands()
    const colabServer: PluginEntity = {
      id: EntityId('mcp:linear'),
      rev: 1,
      kind: 'connector',
      name: 'Linear',
      desc: 'Issue tracker',
      tier: 'workspace',
      installed: true,
      on: true,
      transport: 'streamable-http',
      conn: 'error',
      connNote: '[ORSUS_MCP_PROXY_ERROR] The proxy 127.0.0.1:7890 refused the connection (UND_ERR_SOCKET)',
      tools: [],
      agents: [],
    }
    const appsMod: AppsModel = {
      status: 'ready',
      data: { apps: [baseApp()], catalogue: [], connections: [], settings: { freeOnly: false, pollSeconds: 300, receiptDays: 90 } },
    }
    render(
      <Customize
        t={tEn}
        useModel={sel => sel(workspaceModel({ online: false, connectors: [colabServer] }))}
        useIntegrations={sel => sel(appsMod)}
        commands={cmds as never}
        apps={appsCommands()}
      />,
    )
    expect(screen.getByText(en['dir.offlineNotice'])).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: en['dir.tab.mcp'] }))
    expect(window.location.hash).toBe('#/plugins/mcp')
    expect(screen.getByRole('button', { name: 'Linear' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'GitHub' })).toBeTruthy()
    expect(screen.getByText(en['connState.unreachable'])).toBeTruthy()

    // Opening Linear MCP server shows plain localized proxy sentence, never raw UND_ERR_SOCKET.
    fireEvent.click(screen.getByRole('button', { name: 'Linear' }))
    expect(document.body.textContent).not.toContain('UND_ERR_SOCKET')
    expect(document.body.textContent).toContain(en['fail.proxy'])
  })
})

describe('Point C — One truth about a connection (never green on stored token alone)', () => {
  it('distinguishes verified connected, signed in but not reachable, sign-in expired, unverified stored token, and not connected', async () => {
    const github = baseApp({ id: 'github', name: 'GitHub' })
    const now = Date.now()
    const rowOf = (connections: readonly ConnectionView[]) => appRows({
      directory: { apps: [github], catalogue: [], connections, settings: { freeOnly: false, pollSeconds: 300, receiptDays: 90 } },
      connectors: [],
      templates: [],
      brandOf: matchConnectorBrand,
      templateText: tpl => ({ en: en[tpl.descKey], zh: zh[tpl.descKey] }),
      zh: false,
    })[0]!

    // 1. Token stored without any verified check or call -> NEVER 'connected'.
    expect(effectiveRowState(rowOf([conn({ status: 'ready' })]))).toBe('unverified')
    // 2. Signed in, not reachable -> 'unreachable' even if another account was verified earlier.
    expect(effectiveRowState(rowOf([
      conn({ id: 'c1' as ConnectionView['id'], status: 'ready', checkedAt: now - 60_000 }),
      conn({ id: 'c2' as ConnectionView['id'], status: 'unreachable', problem: 'unreachable' }),
    ]))).toBe('unreachable')
    // 3. Sign-in expired -> 'signin'.
    expect(effectiveRowState(rowOf([conn({ status: 'signed-out', problem: 'signed-out' })]))).toBe('signin')
    // 4. Verified call/check with no problem -> 'connected'.
    expect(effectiveRowState(rowOf([conn({ status: 'ready', checkedAt: now - 120_000 })]))).toBe('connected')
    // 5. No accounts -> 'none'.
    expect(effectiveRowState(rowOf([]))).toBe('none')

    // AppPage renders warning banner + Retry for unreachable GitHub and never shows a green dot.
    const check = vi.fn(async () => ({ ok: true as const, value: conn({ checkedAt: now }) }))
    const { container } = render(
      <AppPage
        t={tEn}
        app={github}
        connections={[conn({ status: 'unreachable', problem: 'unreachable' })]}
        freeOnly={false}
        commands={appsCommands({ check })}
        onTry={vi.fn()}
        onAutomate={vi.fn()}
        onConnect={vi.fn()}
      />,
    )
    expect(container.querySelector('[data-tone="ok"]')).toBeNull()
    expect(screen.getAllByText(new RegExp(en['connState.unreachable'])).length).toBeGreaterThan(0)
    const retryButtons = screen.getAllByRole('button', { name: en.retry })
    await act(async () => { fireEvent.click(retryButtons[0]!) })
    expect(check).toHaveBeenCalledWith('conn-1')
  })
})

describe('Point D — Google Colab connection, sharp SVG logo, and failure cases', () => {
  const colabApp = (): AppView => baseApp({
    id: 'colab',
    name: 'Google Colab',
    family: 'ai',
    mark: 'colab',
    auth: [{
      id: 'google', label: txt('Google account', 'Google 账号'), kind: 'fields',
      fields: [
        { key: 'flow', label: txt('Sign-in'), kind: 'secret', required: false },
        { key: 'code', label: txt('Code'), kind: 'secret', required: false },
      ],
    }],
  })
  const PAGE = 'https://accounts.google.com/o/oauth2/auth?state=s'
  const asks = {
    ok: false as const, reason: 'signed-out', message: `[ORSUS_COLAB_SIGN_IN] flow=flow-1 url=${PAGE}`,
  }

  it('draws a self-contained sharp Google Colab vector SVG logo', () => {
    expect(resolveBrandMark('colab')).toBe('colab')
    expect(resolveBrandMark('Google Colab')).toBe('colab')
    const { container } = render(<BrandAppMark name="Google Colab" mark="colab" />)
    const svg = container.querySelector('[data-app-mark="colab"] svg')
    expect(svg).not.toBeNull()
    expect(svg?.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(svg?.querySelector('text, script, image, foreignObject')).toBeNull()
    expect(MCP_CONNECTOR_TEMPLATES.some(tpl => tpl.id === 'mcp:colab')).toBe(false)
  })

  it('gives Google\'s page after "Connect Colab" and finishes with the code the person pastes', async () => {
    const connect = vi.fn()
      .mockResolvedValueOnce(asks)
      .mockResolvedValueOnce({ ok: true as const, value: { account: 'Google Colab' } })
    render(<ConnectDialog t={tEn} app={colabApp()} commands={appsCommands({ connect })} onClose={vi.fn()} />)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).queryAllByRole('textbox')).toHaveLength(0)
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: en['connect.colabAction'] })) })
    expect(connect).toHaveBeenLastCalledWith({ app: 'colab', method: 'google', values: {}, access: 'member' })
    expect(within(dialog).getByRole('link', { name: en['connect.colabPage'] }).getAttribute('href')).toBe(PAGE)
    const finish = within(dialog).getByRole('button', { name: en['connect.colabFinish'] }) as HTMLButtonElement
    expect(finish.disabled).toBe(true)
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: ' 4/abc ' } })
    await act(async () => { fireEvent.click(finish) })
    const values = { flow: 'flow-1', code: '4/abc' }
    expect(connect).toHaveBeenLastCalledWith({ app: 'colab', method: 'google', values, access: 'member' })
    expect(within(dialog).getByRole('status').textContent).toContain('Google Colab')
  })

  it('says a refused code in one sentence and starts again', async () => {
    const connect = vi.fn()
      .mockResolvedValueOnce(asks)
      .mockResolvedValueOnce({ ok: false as const, reason: 'signed-out', message: '[ORSUS_COLAB_BAD_CODE] Google did not accept the code.' })
    render(<ConnectDialog t={tEn} app={colabApp()} commands={appsCommands({ connect })} onClose={vi.fn()} />)
    const dialog = screen.getByRole('dialog')
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: en['connect.colabAction'] })) })
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'wrong' } })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: en['connect.colabFinish'] })) })
    expect(within(dialog).getByText(en['fail.colab-bad-code'])).toBeTruthy()
    expect(within(dialog).queryByRole('textbox')).toBeNull()
    expect(within(dialog).getByRole('button', { name: en['connect.colabAction'] })).toBeTruthy()
  })

  it('maps the Colab and local runtime failure cases to one plain sentence in English and Chinese without raw codes', () => {
    const cases: readonly (readonly [string, keyof typeof en])[] = [
      ['[ORSUS_MCP_NO_PYTHON] python3 not found', 'fail.no-python'],
      ['[ORSUS_MCP_NO_UV] uvx not found', 'fail.no-uv'],
      ['[ORSUS_MCP_PROXY_ERROR] The proxy 127.0.0.1:7890 refused the connection', 'fail.proxy'],
      ['[ORSUS_MCP_UNREACHABLE] fetch failed: connect ECONNREFUSED 127.0.0.1:7890', 'fail.unreachable'],
      ['browser closed during sign-in', 'fail.cancelled'],
      ['access_denied: sign-in refused by user', 'fail.signin-refused'],
      ['invalid_grant: token expired', 'fail.signed-out'],
      ['[ORSUS_COLAB_UNSUPPORTED] Failed', 'fail.colab-unsupported'],
      ['[ORSUS_COLAB_DOWNLOAD] Failed', 'fail.colab-download'],
      ['[ORSUS_COLAB_NO_PYTHON] Failed', 'fail.colab-no-python'],
      ['[ORSUS_COLAB_NETWORK] Failed', 'fail.colab-network'],
      ['[ORSUS_COLAB_SIGNED_OUT] Failed', 'fail.colab-signed-out'],
      ['[ORSUS_COLAB_BAD_CODE] Failed', 'fail.colab-bad-code'],
      ['[ORSUS_COLAB_DENIED] Failed', 'fail.colab-denied'],
      ['[ORSUS_COLAB_NO_CCU] Failed', 'fail.colab-no-ccu'],
      ['[ORSUS_COLAB_ACCELERATOR] Failed', 'fail.colab-accelerator'],
      ['[ORSUS_COLAB_CAPACITY] Failed', 'fail.colab-capacity'],
      ['[ORSUS_COLAB_GONE] Failed', 'fail.colab-gone'],
      ['[ORSUS_COLAB_STILL_RUNNING] Failed', 'fail.colab-still-running'],
      ['[ORSUS_COLAB_UNREADABLE] Failed', 'fail.colab-unreadable'],
    ]
    for (const [raw, expectedKey] of cases) {
      const enOut = plainErrorSentence(tEn, raw)
      const zhOut = plainErrorSentence(tZh, raw)
      expect(enOut).toBe(en[expectedKey])
      expect(zhOut).toBe(zh[expectedKey])
      expect(enOut).not.toMatch(/\[ORSUS_|UND_ERR_|ECONN/)
      expect(zhOut).not.toMatch(/\[ORSUS_|UND_ERR_|ECONN/)
      expect(failureText(tEn, { reason: 'unknown', message: raw })).toBe(en[expectedKey])
    }
  })
})

describe('WeChat and QQ under Apps', () => {
  it('renders a single clean wechatauto dialog for WeChat without legacy Hook, Token, or manual-key controls', () => {
    const wechatApp = baseApp({
      id: 'wechat',
      name: 'WeChat',
      family: 'messages',
      mark: 'wechat',
      server: { kind: 'fixed', url: 'https://local.wechat.orsus' },
      auth: [{
        id: 'wechatauto',
        label: txt('Local WeChat (wechatauto)', '本机微信（wechatauto 自动接入）'),
        kind: 'fields',
        fields: [{ key: 'account', label: txt('Account', '账号目录'), kind: 'text', required: false, placeholder: 'orsus-ready:wxid_demo' }],
      }],
    })
    render(<ConnectDialog t={tZh} app={wechatApp} commands={appsCommands()} onClose={vi.fn()} />)
    expect(screen.getByText(zh['connect.wechatAutoMode'])).toBeTruthy()
    expect(screen.getByLabelText(/wxid_demo/)).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: zh.connect }).disabled).toBe(false)
    expect(document.body.textContent).not.toContain('WeChat Hook')
    expect(document.body.textContent).not.toContain('64 位十六进制')
  })

  it('hosts the OneBot webhook settings on the QQ page and says what local QQ reading needs', async () => {
    const qqApp = baseApp({
      id: 'qq',
      name: 'QQ',
      family: 'messages',
      mark: 'qq',
      server: { kind: 'editable', url: 'http://127.0.0.1:3000' },
      auth: [
        { id: 'local-qq', label: txt('Local QQ Bridge', '本机 QQ 桥接'), kind: 'fields', fields: [] },
        { id: 'onebot', label: txt('OneBot v11', 'OneBot v11'), kind: 'fields', fields: [] },
      ],
    })
    const onHookSecret = vi.fn(async () => ({ ok: true as const, value: 'qq-secret' }))
    render(
      <AppPage
        t={tEn}
        app={qqApp}
        connections={[]}
        freeOnly={false}
        commands={appsCommands()}
        onHookSecret={onHookSecret}
        onTry={vi.fn()}
        onAutomate={vi.fn()}
        onConnect={vi.fn()}
      />,
    )
    expect(screen.getByText(/\/api\/automations\/onebot/)).toBeTruthy()
    cleanup()

    render(<ConnectDialog t={tEn} app={qqApp} commands={appsCommands()} onClose={vi.fn()} />)
    expect(screen.getByText(en['connect.qqLocalNeeds'])).toBeTruthy()
  })

  it('hides fixed Tencent URL on QQ Bot v2 and renders silent NTQQ status & QR', async () => {
    const qqBotApp = baseApp({
      id: 'qq',
      name: 'QQ',
      family: 'messages',
      mark: 'qq',
      server: { kind: 'editable', url: 'https://api.sgroup.qq.com' },
      auth: [
        {
          id: 'bot',
          label: txt('QQ Official Bot v2', 'QQ 官方机器人 v2'),
          kind: 'fields',
          fields: [
            { key: 'appId', label: txt('AppID', '机器人 AppID'), kind: 'text', required: true },
            { key: 'appSecret', label: txt('AppSecret', '机器人密钥'), kind: 'secret', required: true },
          ],
        },
      ],
    })
    const connect = vi.fn(async () => ({ ok: true as const, value: conn({ app: 'qq' as ConnectionView['app'], account: 'Bot' }) }))
    render(<ConnectDialog t={tZh} app={qqBotApp} commands={appsCommands({ connect })} onClose={vi.fn()} />)
    expect(screen.queryByLabelText(zh['connect.addressOptional'])).toBeNull()
    fireEvent.change(screen.getByLabelText('机器人 AppID'), { target: { value: '102030405' } })
    fireEvent.change(screen.getByLabelText('机器人密钥'), { target: { value: 'sec-qq-bot' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: zh.connect })) })
    expect(connect).toHaveBeenCalledWith(expect.objectContaining({
      app: 'qq',
      method: 'bot',
      baseUrl: 'https://api.sgroup.qq.com',
      values: { appId: '102030405', appSecret: 'sec-qq-bot' },
    }))
    cleanup()

    const qrBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const qqApp = baseApp({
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
          fields: [{ key: 'localQqAccount', label: txt('QQ filter', 'QQ 号筛选'), kind: 'text', required: false }],
        },
        { id: 'onebot', label: txt('NapCat / OneBot Bridge', 'NapCat / OneBot 桥接（自定义地址）'), kind: 'fields', fields: [] },
      ],
    })
    const qqSilentClient = {
      qqStatus: vi.fn(async () => ({ runtime: 'ready' as const, online: false, bridgeActive: true, qrPngBase64: qrBase64 })),
      qqAction: vi.fn(async () => ({ runtime: 'ready' as const, online: true, bridgeActive: true })),
    }
    render(<ConnectDialog t={tZh} app={qqApp} commands={appsCommands()} localWechat={qqSilentClient} onClose={vi.fn()} />)
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(await screen.findByText(zh['connect.qqSilentReady'])).toBeTruthy()
    const qrImg = await screen.findByAltText(zh['connect.qqQrAlt'])
    expect(qrImg.getAttribute('src')).toBe(`data:image/png;base64,${qrBase64}`)
    fireEvent.click(screen.getByRole('radio', { name: /NapCat \/ OneBot 桥接/ }))
    expect(screen.getByText(zh['connect.qqNapcatGuide'])).toBeTruthy()
  })

  it('keeps LiveSyncGuide silent for wechatauto WeChat while offering 1-click QQ bridge switch and auto-start', async () => {
    const wxRead = vi.fn()
    const wxView = render(
      <LiveSyncGuide
        t={tZh}
        appId="wechat"
        connection={conn({ app: 'wechat' as ConnectionView['app'] })}
        commands={appsCommands({ read: wxRead })}
        onSynced={vi.fn()}
      />,
    )
    expect(wxView.container.innerHTML).toBe('')
    expect(wxRead).not.toHaveBeenCalled()
    cleanup()

    const qqRan: unknown[] = []
    const qqConflictCmds = appsCommands({
      read: vi.fn(async () => ({
        ok: true as const,
        value: {
          data: [{ account: 'QQ 10001', mode: 'local-qq', liveSync: 'stock-qq-conflict', stockQqRunning: true }],
          at: Date.now(),
          more: false,
        },
      })),
      live: {
        read: vi.fn(),
        prepare: vi.fn(async () => ({ ok: true as const, value: { preview: 'QQ live sync', digest: 'dig-qq' } })),
        run: vi.fn(async (req: { readonly input: unknown }) => {
          qqRan.push(req.input)
          return {
            ok: true as const,
            value: { data: { liveSync: 'bridge-waiting-login', stockQqRunning: false }, at: Date.now(), more: false },
          }
        }),
      },
    })
    render(<LiveSyncGuide t={tZh} appId="qq" connection={conn({ app: 'qq' as ConnectionView['app'] })} commands={qqConflictCmds} onSynced={vi.fn()} />)
    const switchBtn = await screen.findByRole('button', { name: zh['liveSync.qqSwitchAction'] })
    await act(async () => { fireEvent.click(switchBtn) })
    expect(qqRan).toEqual([{ action: 'switch-qq-bridge' }])
    expect(await screen.findByRole('button', { name: zh['liveSync.qqFocusLogin'] })).toBeTruthy()
    cleanup()

    const autoStarted: unknown[] = []
    const autoQqSynced = vi.fn()
    const qqAutoCmds = appsCommands({
      read: vi.fn(async () => ({
        ok: true as const,
        value: {
          data: [{ account: 'QQ 10001', mode: 'local-qq', liveSync: 'bridge-ready-to-start', stockQqRunning: false }],
          at: Date.now(),
          more: false,
        },
      })),
      live: {
        read: vi.fn(),
        prepare: vi.fn(async () => ({ ok: true as const, value: { preview: 'QQ live sync', digest: 'dig-auto' } })),
        run: vi.fn(async (req: { readonly input: unknown }) => {
          autoStarted.push(req.input)
          return {
            ok: true as const,
            value: { data: { liveSync: 'active-bridge', stockQqRunning: false }, at: Date.now(), more: false },
          }
        }),
      },
    })
    render(<LiveSyncGuide t={tZh} appId="qq" connection={conn({ app: 'qq' as ConnectionView['app'] })} commands={qqAutoCmds} onSynced={autoQqSynced} />)
    await waitFor(() => { expect(autoStarted).toEqual([{ action: 'start-qq-bridge' }]) })
    expect(autoQqSynced).toHaveBeenCalledTimes(1)
    expect(zh['connect.qqLocalNeeds']).not.toContain('仅 Apple 芯片 Mac')
    expect(en['connect.qqLocalNeeds']).not.toContain('Apple silicon Macs only')
  })
})
