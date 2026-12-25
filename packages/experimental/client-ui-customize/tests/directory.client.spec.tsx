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
import type { CustomizeModel } from '../src/client/controller.ts'
import { Customize } from '../src/client/Customize.tsx'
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

function mount(model: AppsModel, apps = commands()) {
  const openSession = vi.fn()
  const openAutomationEditor = vi.fn()
  render(<Customize t={t} useModel={select => select(workspace)} useIntegrations={select => select(model)} commands={{} as never} apps={apps} openSession={openSession} openAutomationEditor={openAutomationEditor} />)
  return { apps, openSession, openAutomationEditor }
}
const ready = (patch: Partial<DirectoryView> = {}): AppsModel => ({ status: 'ready', data: directory(patch) })
const press = (name: string | RegExp, role = 'button') => { fireEvent.click(screen.getByRole(role, { name })) }

beforeEach(() => { window.history.replaceState(null, '', '#/plugins') })
afterEach(cleanup)

describe('Apps tab', () => {
  it('groups apps by how they are paid for and refuses a metered one while only free apps are allowed', () => {
    mount(ready())
    expect(within(screen.getByRole('region', { name: en['dir.group.free'] })).getByRole('button', { name: 'Forgejo' })).toBeTruthy()
    expect(screen.getByRole('button', { name: t('dir.paidRefused', { name: 'Cloud Notes' }) })).toHaveProperty('disabled', true)
    expect(screen.queryByText('Gitea Mirror')).toBeNull()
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
    expect(within(live).getByRole('button', { name: en.connect })).toBeTruthy()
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
