// @vitest-environment jsdom
/** Connectors tab, plugin configuration section, and their pure helpers. */
import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { McpServerView } from '@moonweaveai/orsus-api-remotes/client'
import { MCP_OAUTH_CALLBACK_PATH, MCP_OAUTH_CHANNEL } from '../../../api/settings-controller/src/mcp-oauth-callback.ts'
import { createSnapshotStore } from '@moonweaveai/orsus-client-store'
import {
  BLANK_DRAFT, HOST_OAUTH_CALLBACK_PATH, HOST_OAUTH_CHANNEL, draftConfig, fill, draftIssue,
  hostCallbackUrl, parseOAuthCallback, returnsToHost,
} from '../src/client/connectors-draft.ts'
import { ConnectorsController, type ConnectorsState } from '../src/client/connectors-store.ts'
import { ConfigPageController } from '../src/client/config-store.ts'
import { configFields, parseField, valueText } from '../src/client/config-form.ts'
import { ConnectorsSection } from '../src/client/ConnectorsSection.tsx'
import { PluginConfigSection } from '../src/client/PluginConfigSection.tsx'
import { en } from '../src/client/connectors-locales.ts'

afterEach(cleanup)
// jsdom has no CSS.escape, which the shared SelectMenu's listbox calls.
if (typeof CSS === 'undefined') vi.stubGlobal('CSS', { escape: (value: string) => value })

const ok = (value: unknown): Promise<never> => Promise.resolve({ ok: true, value }) as Promise<never>
const fail = (message: string, code = 'mcp/rejected'): Promise<never> => Promise.resolve({ ok: false, error: { code, message } }) as Promise<never>
const t = (key: keyof typeof en): string => en[key]

describe('connector drafts', () => {
  it('fills known placeholders and leaves unknown ones', () => {
    expect(fill('{a} {b} {c}', { a: 1, b: 'x' })).toBe('1 x {c}')
  })

  it('finds the first issue and builds the plugin configuration', () => {
    expect(draftIssue(BLANK_DRAFT)).toBe('name')
    const stdio = { ...BLANK_DRAFT, serverName: 'local' }
    expect(draftIssue(stdio)).toBe('command')
    expect(draftConfig({ ...stdio, command: ' node ', args: 'a.js\n\n b ' })).toEqual({ transport: 'stdio', serverName: 'local', command: 'node', args: ['a.js', 'b'] })
    expect(draftConfig({ ...stdio, command: 'node' })).toEqual({ transport: 'stdio', serverName: 'local', command: 'node' })
    const http = { ...stdio, transport: 'streamable-http' as const }
    expect(draftIssue(http)).toBe('url')
    expect(draftIssue({ ...http, url: 'not a url' })).toBe('url')
    expect(draftIssue({ ...http, url: 'ftp://x.example' })).toBe('url')
    const ready = { ...http, url: 'https://x.example/mcp' }
    expect(draftIssue(ready)).toBeUndefined()
    expect(draftIssue({ ...ready, oauth: true })).toBe('redirect')
    const oauth = { ...ready, oauth: true, redirectUrl: 'https://cb.example/cb', scope: ' read write ' }
    expect(draftIssue(oauth)).toBeUndefined()
    expect(draftConfig(oauth)).toEqual({
      transport: 'streamable-http', serverName: 'local', url: 'https://x.example/mcp', oauth: { redirectUrl: 'https://cb.example/cb', scope: 'read write' },
    })
    expect(draftConfig({ ...oauth, scope: '' })).toMatchObject({ oauth: { redirectUrl: 'https://cb.example/cb' } })
    expect(draftConfig(ready)).toEqual({ transport: 'streamable-http', serverName: 'local', url: 'https://x.example/mcp' })
  })

  it('reads an authorization callback from a full address or a bare query', () => {
    expect(parseOAuthCallback('https://cb.example/cb?code=c1&state=s1&iss=https%3A%2F%2Fi.example#frag'))
      .toEqual({ code: 'c1', state: 's1', iss: 'https://i.example' })
    expect(parseOAuthCallback('code=c&state=s')).toEqual({ code: 'c', state: 's' })
    expect(parseOAuthCallback('code=&state=s')).toBeUndefined()
    expect(parseOAuthCallback('code=c&state=')).toBeUndefined()
    expect(parseOAuthCallback('nothing')).toBeUndefined()
    expect(parseOAuthCallback('code=c&state=s&iss=')).toEqual({ code: 'c', state: 's' })
  })
})

const SERVER: McpServerView = {
  name: 'alpha', oauth: true, entryId: 'mcp-alpha', removable: true,
  connection: { status: 'failed', toolCount: 2, failedAttempts: 3, maxAttempts: 5, lastError: 'boom' },
}

function mcpFace(overrides: Record<string, unknown> = {}) {
  return {
    list: vi.fn(() => ok([SERVER, { name: 'beta', oauth: false, removable: false }, { name: 'gamma', oauth: false, entryId: 'g', removable: false }])),
    oauthStatus: vi.fn(() => ok({ signedIn: true, scope: 'read', expiresAt: 1_000, refreshable: true })),
    reconnect: vi.fn(() => ok(undefined)),
    oauthBegin: vi.fn(() => ok({ status: 'redirect', authorizationUrl: 'https://auth.example/a' })),
    oauthComplete: vi.fn(() => ok(undefined)),
    oauthRevoke: vi.fn(() => ok({ revoked: true })),
    removeServer: vi.fn(() => ok(undefined)),
    test: vi.fn(() => ok({ ok: true, tools: [{ name: 't' }], protocolEra: 'modern', durationMs: 4 })),
    addServer: vi.fn(() => ok(SERVER)),
    ...overrides,
  }
}

function connectors(overrides: Record<string, unknown> = {}) {
  const mcp = mcpFace(overrides)
  const controller = new ConnectorsController({ remote: { mcp } } as never)
  return { mcp, controller, face: controller.face() }
}

const settle = async (): Promise<void> => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }) }

describe('ConnectorsController', () => {
  it('loads servers with the sign-in facts of OAuth ones, once on ensure', async () => {
    const { face, controller, mcp } = connectors()
    face.ensure()
    face.ensure()
    await settle()
    const state = controller.store.getSnapshot()
    expect(state.status).toBe('ready')
    expect(state.servers.map(server => server.name)).toEqual(['alpha', 'beta', 'gamma'])
    expect(state.oauth['alpha']).toMatchObject({ signedIn: true })
    expect(mcp.list).toHaveBeenCalledOnce()
  })

  it('keeps a failed status read out of the page and reports a failed list', async () => {
    const first = connectors({ oauthStatus: vi.fn(() => fail('no status')) })
    first.face.reload()
    await settle()
    expect(first.controller.store.getSnapshot()).toMatchObject({ status: 'ready', oauth: {} })
    const second = connectors({ list: vi.fn(() => fail('down')) })
    second.face.reload()
    await settle()
    expect(second.controller.store.getSnapshot()).toMatchObject({ status: 'error', error: 'down' })
  })

  it('lets only the latest read publish', async () => {
    const slow = Promise.withResolvers<Awaited<ReturnType<typeof ok>>>()
    const list = vi.fn()
      .mockImplementationOnce(() => slow.promise)
      .mockImplementationOnce(() => ok([{ name: 'new', oauth: false, removable: false }]))
    const { face, controller } = connectors({ list })
    face.reload()
    face.reload()
    await settle()
    slow.resolve({ ok: true, value: [{ name: 'old', oauth: false, removable: false }] } as never)
    await settle()
    expect(controller.store.getSnapshot().servers.map(server => server.name)).toEqual(['new'])
    const late = Promise.withResolvers<Awaited<ReturnType<typeof ok>>>()
    const statusList = vi.fn()
      .mockImplementationOnce(() => ok([{ name: 'a', oauth: true, removable: false }]))
      .mockImplementationOnce(() => ok([{ name: 'b', oauth: false, removable: false }]))
    const holdStatus = vi.fn(() => late.promise)
    const second = connectors({ list: statusList, oauthStatus: holdStatus })
    second.face.reload()
    await settle()
    second.face.reload()
    await settle()
    late.resolve({ ok: true, value: { signedIn: true, refreshable: false } } as never)
    await settle()
    expect(second.controller.store.getSnapshot().servers.map(server => server.name)).toEqual(['b'])
  })

  it('reconnects, revokes and removes with a result line, and reports failures', async () => {
    const { face, controller, mcp } = connectors()
    face.reconnect('alpha')
    await settle()
    expect(controller.store.getSnapshot().notices['alpha']).toEqual({ tone: 'ok', key: 'reconnected' })
    face.dismissNotice('alpha')
    expect(controller.store.getSnapshot().notices).toEqual({})
    face.revoke('alpha')
    await settle()
    expect(controller.store.getSnapshot().notices['alpha']).toEqual({ tone: 'ok', key: 'revoked' })
    mcp.oauthRevoke.mockImplementationOnce(() => ok({ revoked: false, reason: 'unsupported' }))
    face.revoke('alpha')
    await settle()
    expect(controller.store.getSnapshot().notices['alpha']).toEqual({ tone: 'ok', key: 'revokedLocal', detail: 'unsupported' })
    mcp.oauthRevoke.mockImplementationOnce(() => ok({ revoked: false }))
    face.revoke('alpha')
    await settle()
    expect(controller.store.getSnapshot().notices['alpha']).toEqual({ tone: 'ok', key: 'revokedLocal' })
    mcp.oauthRevoke.mockImplementationOnce(() => fail('nope'))
    face.revoke('alpha')
    await settle()
    expect(controller.store.getSnapshot().notices['alpha']).toEqual({ tone: 'error', key: 'actionFailed', detail: 'nope' })
    mcp.reconnect.mockImplementationOnce(() => fail('cannot'))
    face.reconnect('alpha')
    await settle()
    expect(controller.store.getSnapshot().notices['alpha']).toMatchObject({ tone: 'error', detail: 'cannot' })
    face.remove('alpha')
    await settle()
    expect(mcp.removeServer).toHaveBeenCalledWith('alpha')
    expect(controller.store.getSnapshot().notices['alpha']).toBeUndefined()
    mcp.removeServer.mockImplementationOnce(() => fail('blind'))
    face.remove('alpha')
    await settle()
    expect(controller.store.getSnapshot().notices['alpha']).toMatchObject({ detail: 'blind' })
  })

  it('starts and completes a sign-in', async () => {
    const { face, controller, mcp } = connectors()
    expect(await face.beginSignIn('alpha')).toEqual({ kind: 'redirect', url: 'https://auth.example/a' })
    mcp.oauthBegin.mockImplementationOnce(() => ok({ status: 'authorized' }))
    expect(await face.beginSignIn('alpha')).toEqual({ kind: 'authorized' })
    expect(controller.store.getSnapshot().notices['alpha']).toEqual({ tone: 'ok', key: 'authorized' })
    mcp.oauthBegin.mockImplementationOnce(() => fail('discovery'))
    expect(await face.beginSignIn('alpha')).toEqual({ kind: 'failed' })
    expect(await face.completeSignIn('alpha', 'garbage')).toBe(false)
    expect(controller.store.getSnapshot().notices['alpha']).toEqual({ tone: 'error', key: 'callbackInvalid' })
    expect(await face.completeSignIn('alpha', 'x?code=c&state=s&iss=i')).toBe(true)
    expect(mcp.oauthComplete).toHaveBeenCalledWith('alpha', 'c', 's', 'i')
    mcp.oauthComplete.mockImplementationOnce(() => fail('state mismatch'))
    expect(await face.completeSignIn('alpha', 'code=c&state=s')).toBe(false)
  })

  it('tests and adds a draft', async () => {
    const { face, mcp } = connectors()
    expect(await face.test({ serverName: 'a' })).toMatchObject({ kind: 'tested' })
    mcp.test.mockImplementationOnce(() => fail('refused'))
    expect(await face.test({ serverName: 'a' })).toEqual({ kind: 'refused', message: 'refused' })
    expect(await face.add({ serverName: 'a' })).toEqual({ kind: 'added' })
    mcp.addServer.mockImplementationOnce(() => fail('taken'))
    expect(await face.add({ serverName: 'a' })).toEqual({ kind: 'refused', message: 'taken' })
  })
})

function sectionProps(face: ReturnType<typeof connectors>['face'], state: ConnectorsState): ComponentProps<typeof ConnectorsSection> {
  const store = createSnapshotStore<ConnectorsState>(state)
  return { ...face, t, useConnectors: (select: (value: ConnectorsState) => unknown) => select(store.getSnapshot()) } as never
}

const READY: ConnectorsState = {
  status: 'ready', error: null, busy: {}, notices: { beta: { tone: 'error', key: 'actionFailed', detail: 'x' }, gamma: { tone: 'ok', key: 'reconnected' } },
  servers: [
    SERVER,
    { name: 'beta', oauth: true, removable: false },
    { name: 'gamma', oauth: false, entryId: 'g', removable: false, connection: { status: 'connected', toolCount: 1, failedAttempts: 0, maxAttempts: 5 } } as never,
  ],
  oauth: { alpha: { signedIn: true, scope: 'read', expiresAt: 1000, refreshable: true }, beta: { signedIn: false, refreshable: false } },
}

describe('ConnectorsSection', () => {
  it('shows loading, failure with retry, and the empty list', () => {
    const { face } = connectors()
    const reload = vi.fn()
    const { unmount } = render(<ConnectorsSection {...sectionProps({ ...face, reload }, { ...READY, status: 'idle', servers: [] })} />)
    expect(screen.getByRole('status').textContent).toBe(en.loading)
    unmount()
    const failed = render(<ConnectorsSection {...sectionProps({ ...face, reload }, { ...READY, status: 'error', error: 'down', servers: [] })} />)
    expect(screen.getByRole('alert').textContent).toContain('down')
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(reload).toHaveBeenCalledOnce()
    failed.unmount()
    render(<ConnectorsSection {...sectionProps(face, { ...READY, servers: [] })} />)
    expect(screen.getByText(en.empty)).toBeTruthy()
    // The toolbar's copy of the command gives way to the one in the empty view.
    fireEvent.click(screen.getByRole('button', { name: en.add }))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('covers loading with no servers, a failure without a message, and a signed-in server without a scope', () => {
    const { face } = connectors()
    const loading = render(<ConnectorsSection {...sectionProps(face, { ...READY, status: 'loading', servers: [] })} />)
    expect(screen.getByRole('status').textContent).toBe(en.loading)
    loading.unmount()
    const failed = render(<ConnectorsSection {...sectionProps(face, { ...READY, status: 'error', error: null, servers: [] })} />)
    expect(screen.getByRole('alert').textContent).toContain(fill(en.loadFailed, { error: '' }))
    failed.unmount()
    render(<ConnectorsSection {...sectionProps(face, { ...READY, oauth: { alpha: { signedIn: true, refreshable: false } } })} />)
    expect(screen.getAllByText(new RegExp(en.scopeUnset)).length).toBeGreaterThan(0)
  })

  it('renders each server with its state and acts on it', async () => {
    const reconnect = vi.fn()
    const remove = vi.fn()
    const revoke = vi.fn()
    const { face } = connectors()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const begin = vi.fn(() => Promise.resolve({ kind: 'redirect' as const, url: 'https://auth.example/a' }))
    const props = sectionProps({ ...face, reconnect, remove, revoke, beginSignIn: begin }, READY)
    render(<ConnectorsSection {...props} />)
    expect(screen.getByText('boom')).toBeTruthy()
    expect(screen.getByText(en.fromBundle)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.reconnectFor.replace('{name}', 'alpha') }))
    expect(reconnect).toHaveBeenCalledWith('alpha')
    fireEvent.click(screen.getByRole('button', { name: en.removeFor.replace('{name}', 'alpha') }))
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
    fireEvent.click(screen.getByRole('button', { name: en.removeFor.replace('{name}', 'alpha') }))
    fireEvent.click(screen.getByRole('button', { name: en.confirm }))
    expect(remove).toHaveBeenCalledWith('alpha')
    fireEvent.click(screen.getByRole('button', { name: en.signOutFor.replace('{name}', 'alpha') }))
    fireEvent.click(screen.getByRole('button', { name: en.confirm }))
    expect(revoke).toHaveBeenCalledWith('alpha')
    fireEvent.click(screen.getByRole('button', { name: en.signInFor.replace('{name}', 'beta') }))
    await settle()
    expect(open).toHaveBeenCalledWith('https://auth.example/a', '_blank', 'noopener,noreferrer')
    expect(screen.getByRole('group', { name: en.callbackTitle.replace('{name}', 'beta') })).toBeTruthy()
    open.mockRestore()
  })

  it('finishes a sign-in from the pasted address, reopens the page, and can be cancelled', async () => {
    const { face } = connectors()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const complete = vi.fn(() => Promise.resolve(false))
    const props = sectionProps({ ...face, completeSignIn: complete, beginSignIn: () => Promise.resolve({ kind: 'redirect', url: 'https://auth.example/a' }) }, READY)
    render(<ConnectorsSection {...props} />)
    fireEvent.click(screen.getByRole('button', { name: en.signInFor.replace('{name}', 'beta') }))
    await settle()
    const finish = screen.getByRole('button', { name: en.callbackFinish })
    expect((finish as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(en.callbackLabel), { target: { value: 'x?code=c&state=s' } })
    fireEvent.click(finish)
    await settle()
    expect(complete).toHaveBeenCalledWith('beta', 'x?code=c&state=s')
    expect(screen.getByRole('group', { name: en.callbackTitle.replace('{name}', 'beta') })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.openAgain }))
    expect(open).toHaveBeenCalledTimes(2)
    complete.mockImplementation(() => Promise.resolve(true))
    fireEvent.click(finish)
    await waitFor(() => { expect(screen.queryByRole('group', { name: en.callbackTitle.replace('{name}', 'beta') })).toBeNull() })
    fireEvent.click(screen.getByRole('button', { name: en.signInFor.replace('{name}', 'beta') }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('group', { name: en.callbackTitle.replace('{name}', 'beta') })).toBeNull()
    open.mockRestore()
  })

  it('does not open a page when a sign-in is already authorized', async () => {
    const { face } = connectors()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    render(<ConnectorsSection {...sectionProps({ ...face, beginSignIn: () => Promise.resolve({ kind: 'authorized' }) }, READY)} />)
    fireEvent.click(screen.getByRole('button', { name: en.signInFor.replace('{name}', 'beta') }))
    await settle()
    expect(open).not.toHaveBeenCalled()
    open.mockRestore()
  })

  it('tests and adds a local command server through the dialog', async () => {
    const test = vi.fn()
      .mockResolvedValueOnce({ kind: 'tested', result: { ok: true, tools: [{ name: 'a' }, { name: 'b' }], protocolEra: 'modern', durationMs: 9 } })
      .mockResolvedValueOnce({ kind: 'tested', result: { ok: false, error: 'spawn failed', durationMs: 1 } })
      .mockResolvedValueOnce({ kind: 'refused', message: 'no client' })
    const add = vi.fn()
      .mockResolvedValueOnce({ kind: 'refused', message: 'taken' })
      .mockResolvedValueOnce({ kind: 'added' })
    const { face } = connectors()
    render(<ConnectorsSection {...sectionProps({ ...face, test, add }, READY)} />)
    fireEvent.click(screen.getByRole('button', { name: en.add }))
    const addButton = screen.getByRole('button', { name: en.addConfirm }) as HTMLButtonElement
    expect(addButton.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(en.fieldName), { target: { value: 'bad name' } })
    expect(screen.getByText(en.issueName)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en.fieldName), { target: { value: 'local' } })
    expect(screen.getByText(en.issueCommand)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en.fieldCommand), { target: { value: 'node' } })
    fireEvent.change(screen.getByLabelText(en.fieldArgs), { target: { value: 'server.js' } })
    fireEvent.click(screen.getByRole('button', { name: en.testConnection }))
    await waitFor(() => { expect(screen.getByText(en.testPassed.replace('{count}', '2').replace('{ms}', '9'))).toBeTruthy() })
    expect(test).toHaveBeenCalledWith({ transport: 'stdio', serverName: 'local', command: 'node', args: ['server.js'] })
    fireEvent.click(screen.getByRole('button', { name: en.testConnection }))
    await waitFor(() => { expect(screen.getByText(en.testFailed.replace('{error}', 'spawn failed'))).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: en.testConnection }))
    await waitFor(() => { expect(screen.getByText(en.testRefused.replace('{error}', 'no client'))).toBeTruthy() })
    fireEvent.click(addButton)
    await waitFor(() => { expect(screen.getByText(en.addFailed.replace('{error}', 'taken'))).toBeTruthy() })
    fireEvent.click(addButton)
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })

  it('keeps the add dialog open while a connection test is running', async () => {
    let finish: (outcome: { kind: 'refused'; message: string }) => void = () => {}
    const test = vi.fn(() => new Promise<{ kind: 'refused'; message: string }>((resolve) => { finish = resolve }))
    const { face } = connectors()
    render(<ConnectorsSection {...sectionProps({ ...face, test }, READY)} />)
    fireEvent.click(screen.getByRole('button', { name: en.add }))
    fireEvent.change(screen.getByLabelText(en.fieldName), { target: { value: 'local' } })
    fireEvent.change(screen.getByLabelText(en.fieldCommand), { target: { value: 'node' } })
    fireEvent.click(screen.getByRole('button', { name: en.testConnection }))
    fireEvent.click(screen.getByRole('button', { name: en.close }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    await act(async () => { finish({ kind: 'refused', message: 'late' }) })
    fireEvent.click(screen.getByRole('button', { name: en.close }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes the add dialog and the confirmation from their close controls', () => {
    const { face } = connectors()
    render(<ConnectorsSection {...sectionProps(face, READY)} />)
    fireEvent.click(screen.getByRole('button', { name: en.add }))
    fireEvent.click(screen.getByRole('button', { name: en.close }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.removeFor.replace('{name}', 'alpha') }))
    fireEvent.click(screen.getByRole('button', { name: en.close }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('builds a remote OAuth server and closes without adding', () => {
    const { face } = connectors()
    render(<ConnectorsSection {...sectionProps(face, READY)} />)
    fireEvent.click(screen.getByRole('button', { name: en.add }))
    fireEvent.click(screen.getByRole('button', { name: en.transportHttp }))
    fireEvent.change(screen.getByLabelText(en.fieldName), { target: { value: 'remote' } })
    expect(screen.getByText(en.issueUrl)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en.fieldUrl), { target: { value: 'https://x.example/mcp' } })
    fireEvent.click(screen.getByLabelText(en.fieldOauth))
    expect(screen.getByLabelText<HTMLInputElement>(en.fieldRedirect).value).toBe(hostCallbackUrl(window.location.origin))
    fireEvent.change(screen.getByLabelText(en.fieldRedirect), { target: { value: '' } })
    expect(screen.getByText(en.issueRedirect)).toBeTruthy()
    fireEvent.click(screen.getByLabelText(en.fieldOauth))
    fireEvent.click(screen.getByLabelText(en.fieldOauth))
    expect(screen.getByLabelText<HTMLInputElement>(en.fieldRedirect).value).toBe(hostCallbackUrl(window.location.origin))
    fireEvent.change(screen.getByLabelText(en.fieldRedirect), { target: { value: 'https://cb.example/cb' } })
    fireEvent.change(screen.getByLabelText(en.fieldScope), { target: { value: 'read' } })
    expect(screen.getByRole('button', { name: en.addConfirm })).toHaveProperty('disabled', false)
    fireEvent.click(screen.getByRole('button', { name: en.transportStdio }))
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('waits for the Host callback instead of asking for a pasted address, and refreshes when it reports back', async () => {
    const { face } = connectors()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const reload = vi.fn()
    const url = `https://auth.example/a?redirect_uri=${encodeURIComponent(hostCallbackUrl(window.location.origin))}`
    const props = sectionProps({ ...face, reload, beginSignIn: () => Promise.resolve({ kind: 'redirect', url }) }, READY)
    render(<ConnectorsSection {...props} />)
    fireEvent.click(screen.getByRole('button', { name: en.signInFor.replace('{name}', 'beta') }))
    await settle()
    const group = screen.getByRole('group', { name: en.callbackTitle.replace('{name}', 'beta') })
    expect(group).toBeTruthy()
    expect(screen.queryByLabelText(en.callbackLabel)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.openAgain }))
    expect(open).toHaveBeenCalledTimes(2)
    const sender = new BroadcastChannel(HOST_OAUTH_CHANNEL)
    sender.postMessage({ server: 'beta', ok: true })
    sender.close()
    await waitFor(() => { expect(screen.queryByRole('group', { name: en.callbackTitle.replace('{name}', 'beta') })).toBeNull() })
    expect(reload).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: en.signInFor.replace('{name}', 'beta') }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('group', { name: en.callbackTitle.replace('{name}', 'beta') })).toBeNull()
    open.mockRestore()
  })

  it('keeps the paste step without BroadcastChannel', async () => {
    const original = globalThis.BroadcastChannel
    Reflect.deleteProperty(globalThis, 'BroadcastChannel')
    try {
      const { face } = connectors()
      render(<ConnectorsSection {...sectionProps(face, READY)} />)
      expect(screen.getByRole('button', { name: en.add })).toBeTruthy()
    } finally {
      globalThis.BroadcastChannel = original
    }
  })

  it('recognizes the Host callback in an authorization address', () => {
    const origin = 'http://127.0.0.1:3000'
    expect(HOST_OAUTH_CALLBACK_PATH).toBe(MCP_OAUTH_CALLBACK_PATH)
    expect(HOST_OAUTH_CHANNEL).toBe(MCP_OAUTH_CHANNEL)
    expect(returnsToHost(`https://a.example/auth?redirect_uri=${encodeURIComponent(hostCallbackUrl(origin))}`, origin)).toBe(true)
    expect(returnsToHost('https://a.example/auth?redirect_uri=https%3A%2F%2Fother.example%2Fcb', origin)).toBe(false)
    expect(returnsToHost('https://a.example/auth', origin)).toBe(false)
    expect(returnsToHost('not a url', origin)).toBe(false)
  })

  it('reads the servers when it first renders', () => {
    const ensure = vi.fn()
    const { face } = connectors()
    render(<ConnectorsSection {...sectionProps({ ...face, ensure }, READY)} />)
    expect(ensure).toHaveBeenCalled()
  })

  it('turns raw socket, proxy, and missing-Python errors into plain localized sentences', () => {
    const { face } = connectors()
    const rawState: ConnectorsState = {
      ...READY,
      servers: [
        { name: 'proxy-srv', oauth: false, removable: true, connection: { status: 'failed', toolCount: 0, failedAttempts: 1, maxAttempts: 5, lastError: '[ORSUS_MCP_PROXY_ERROR] The proxy 127.0.0.1:7890 refused the connection' } },
        { name: 'down-srv', oauth: false, removable: true, connection: { status: 'failed', toolCount: 0, failedAttempts: 1, maxAttempts: 5, lastError: 'TypeError: fetch failed (ECONNREFUSED 127.0.0.1:7890)' } },
        { name: 'py-srv', oauth: false, removable: true, connection: { status: 'failed', toolCount: 0, failedAttempts: 1, maxAttempts: 5, lastError: '[ORSUS_MCP_NO_PYTHON] python3 not found' } },
      ],
    }
    render(<ConnectorsSection {...sectionProps(face, rawState)} />)
    expect(screen.getByText(en.errProxy)).toBeTruthy()
    // The original message stays readable when the pointer rests on the sentence.
    expect(screen.getByText(en.errUnreachable).title).toContain('ECONNREFUSED')
    expect(screen.getByText(en.errNoPython)).toBeTruthy()
    expect(document.body.textContent).not.toContain('ECONNREFUSED')
    expect(document.body.textContent).not.toContain('ORSUS_MCP_NO_PYTHON')
  })

  it('wires server error dismissal and recovers the add dialog when test or add rejects', async () => {
    const dismissNotice = vi.fn()
    const test = vi.fn(() => Promise.reject(new Error('transport closed')))
    const add = vi.fn(() => Promise.reject(new Error('write rejected')))
    const { face } = connectors()
    render(<ConnectorsSection {...sectionProps({ ...face, dismissNotice, test, add }, READY)} />)
    const rowAlert = screen.getByRole('alert')
    fireEvent.click(rowAlert.querySelector('button')!)
    expect(dismissNotice).toHaveBeenCalledWith('beta')

    fireEvent.click(screen.getByRole('button', { name: en.add }))
    fireEvent.change(screen.getByLabelText(en.fieldName), { target: { value: 'local' } })
    fireEvent.change(screen.getByLabelText(en.fieldCommand), { target: { value: 'node' } })
    fireEvent.click(screen.getByRole('button', { name: en.testConnection }))
    await waitFor(() => { expect(screen.getByText(en.testRefused.replace('{error}', 'transport closed'))).toBeTruthy() })
    fireEvent.click(screen.getByRole('button', { name: en.addConfirm }))
    await waitFor(() => { expect(screen.getByText(en.addFailed.replace('{error}', 'write rejected'))).toBeTruthy() })
    // Busy cleared after rejections, so the dialog remains closable.
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('config form', () => {
  const schema = {
    uid: 1,
    refs: {
      1: { type: 'union', list: [2, 3] },
      2: { type: 'object', dict: { transport: 10, command: 11 } },
      3: { type: 'object', dict: { transport: 12, url: 11, retries: 13, on: 14, mode: 15, args: 16, extra: 17, token: 18, hidden: 19, mixed: 20, one: 21 } },
      10: { type: 'const', value: 'stdio' },
      12: { type: 'const', value: 'http' },
      11: { type: 'string', meta: { required: true, description: { '': 'Where', zh: '哪里' } } },
      13: { type: 'number', meta: { min: 0, max: 9, description: 'How many' } },
      14: { type: 'boolean' },
      15: { type: 'union', list: [22, 23] },
      22: { type: 'const', value: 'a' },
      23: { type: 'const', value: 2 },
      16: { type: 'array', inner: 11 },
      17: { type: 'array', inner: 13 },
      18: { type: 'string', meta: { role: 'secret' } },
      19: { type: 'string', meta: { hidden: true } },
      20: { type: 'union', list: [22, 11] },
      21: { type: 'const', value: true },
    },
  }

  it('lists the fields of the union branch the values match', () => {
    const http = configFields(schema, { transport: 'http' })
    expect(http.map(field => [field.key, field.kind])).toEqual([
      ['transport', 'choice'], ['url', 'text'], ['retries', 'number'], ['on', 'boolean'], ['mode', 'choice'],
      ['args', 'lines'], ['extra', 'json'], ['token', 'text'], ['mixed', 'json'], ['one', 'choice'],
    ])
    expect(http.find(field => field.key === 'url')).toMatchObject({ required: true, description: 'Where' })
    expect(http.find(field => field.key === 'retries')).toMatchObject({ min: 0, max: 9, description: 'How many' })
    expect(http.find(field => field.key === 'token')?.secret).toBe(true)
    expect(configFields(schema, { transport: 'stdio' }).map(field => field.key)).toEqual(['transport', 'command'])
    expect(configFields(undefined, {})).toEqual([])
    expect(configFields({ uid: 1, refs: { 1: { type: 'string' } } }, {})).toEqual([])
    expect(configFields({ uid: 1, refs: { 1: { type: 'object', dict: { gone: 99 } } } }, {})).toEqual([])
    expect(configFields({ uid: 1, refs: { 1: { type: 'union', list: [] } } }, {})).toEqual([])
    expect(configFields({ uid: 1, refs: { 1: { type: 'object', dict: { d: 2 } }, 2: { type: 'string', meta: { description: 5 } } } }, {})[0]).not.toHaveProperty('description')
    expect(configFields({ uid: 1, refs: { 1: { type: 'object', dict: { d: 2 } }, 2: { type: 'string', meta: { description: { '': '' } } } } }, {})[0]).not.toHaveProperty('description')
    expect(configFields({ uid: 1, refs: { 1: { type: 'object', dict: { d: 2 } }, 2: { type: 'string', meta: { description: '' } } } }, {})[0]).not.toHaveProperty('description')
    expect(configFields({ uid: 1, refs: { 1: { type: 'object' } } }, {})).toEqual([])
    expect(configFields({ uid: 1, refs: { 1: { type: 'union' } } }, {})).toEqual([])
    expect(configFields({ uid: 1, refs: { 1: { type: 'object', dict: { d: 2 } }, 2: { type: 'union', list: [3] }, 3: { type: 'const', value: {} } } }, {})[0]?.kind).toBe('json')
  })

  it('reads a localized description without a default entry, ignores non-numeric bounds and mixed unions', () => {
    const one = { uid: 1, refs: { 1: { type: 'object', dict: { d: 2, e: 3 } }, 2: { type: 'string', meta: { description: { zh: '中' }, min: 'x' } }, 3: { type: 'union', list: [4, 5] }, 4: { type: 'const', value: 'a' }, 5: { type: 'object' } } }
    const [d, e] = configFields(one, {})
    expect(d).toMatchObject({ description: '中' })
    expect(d?.min).toBeUndefined()
    expect(e?.kind).toBe('json')
    const tie = { uid: 1, refs: { 1: { type: 'union', list: [2, 3, 9] }, 2: { type: 'object', dict: { a: 4 } }, 3: { type: 'object', dict: { b: 4, c: 8 } }, 4: { type: 'string' } } }
    expect(configFields(tie, {}).map(field => field.key)).toEqual(['a'])
  })

  it('shows and parses values per field kind', () => {
    const field = (kind: string): never => ({ key: 'k', kind, required: false, secret: false, options: [1, 'a'] }) as never
    expect(valueText(field('text'), undefined)).toBe('')
    expect(valueText(field('text'), null)).toBe('')
    expect(valueText(field('text'), 'x')).toBe('x')
    expect(valueText(field('lines'), ['a', 'b'])).toBe('a\nb')
    expect(valueText(field('lines'), 'nope')).toBe('')
    expect(valueText(field('json'), { a: 1 })).toBe('{\n  "a": 1\n}')
    expect(parseField(field('text'), 'x')).toEqual({ ok: true, value: 'x' })
    expect(parseField(field('boolean'), 'true')).toEqual({ ok: true, value: true })
    expect(parseField(field('number'), '4')).toEqual({ ok: true, value: 4 })
    expect(parseField(field('number'), ' ')).toEqual({ ok: false, issue: 'number' })
    expect(parseField(field('number'), 'abc')).toEqual({ ok: false, issue: 'number' })
    expect(parseField(field('choice'), '1')).toEqual({ ok: true, value: 1 })
    expect(parseField(field('choice'), 'zzz')).toEqual({ ok: true, value: 'zzz' })
    expect(parseField(field('lines'), 'a\n\n b ')).toEqual({ ok: true, value: ['a', 'b'] })
    expect(parseField(field('json'), '{"a":1}')).toEqual({ ok: true, value: { a: 1 } })
    expect(parseField(field('json'), '{')).toEqual({ ok: false, issue: 'json' })
  })
})

describe('ConfigPageController', () => {
  const VIEW = { id: 'p', name: 'plugin', inherited: {}, override: {}, effective: {}, overriddenByHigherLayer: [], secrets: [], profileOwned: false }

  it('reads an entry once, tells missing from failed, and saves', async () => {
    const describe = vi.fn()
      .mockImplementationOnce(() => ok(VIEW))
      .mockImplementationOnce(() => fail('no entry', 'plugin-config/not-found'))
      .mockImplementationOnce(() => fail('broken', 'gateway/internal'))
    const edit = vi.fn()
      .mockImplementationOnce(() => ok({ ...VIEW, override: { a: 1 } }))
      .mockImplementationOnce(() => fail('rejected', 'plugin-config/rejected'))
    const controller = new ConfigPageController({ remote: { pluginConfig: { describe, edit } } } as never)
    const face = controller.face()
    face.ensure('p')
    face.ensure('p')
    await settle()
    expect(describe).toHaveBeenCalledOnce()
    expect(controller.store.getSnapshot().entries['p']).toMatchObject({ status: 'ready', view: VIEW })
    expect(await face.save('p', { a: 1 }, ['b'])).toBe(true)
    expect(edit).toHaveBeenCalledWith('p', { a: 1 }, ['b'])
    expect(controller.store.getSnapshot().entries['p']).toMatchObject({ saved: true, saving: false })
    expect(await face.save('p', {}, [])).toBe(false)
    expect(controller.store.getSnapshot().entries['p']).toMatchObject({ saveError: 'rejected', saving: false })
    face.reload('q')
    await settle()
    expect(controller.store.getSnapshot().entries['q']?.status).toBe('missing')
    face.reload('r')
    await settle()
    expect(controller.store.getSnapshot().entries['r']).toMatchObject({ status: 'error', error: 'broken' })
  })
})

describe('PluginConfigSection', () => {
  const schema = {
    uid: 1,
    refs: {
      1: { type: 'object', dict: { name: 2, count: 3, on: 4, mode: 5, list: 6, extra: 7, token: 8, fixed: 2 } },
      2: { type: 'string', meta: { description: 'Label' } }, 3: { type: 'number' }, 4: { type: 'boolean' },
      5: { type: 'union', list: [9, 10] }, 9: { type: 'const', value: 'a' }, 10: { type: 'const', value: 'b' },
      6: { type: 'array', inner: 2 }, 7: { type: 'object', dict: {} }, 8: { type: 'string', meta: { role: 'secret' } },
    },
  }
  const VIEW = {
    id: 'p', name: 'plugin', schema, inherited: { name: 'base' }, override: { name: 'mine', count: 2 },
    effective: { name: 'mine', count: 2, on: true, mode: 'a', list: ['x'], extra: { k: 1 }, fixed: 'forced' },
    overriddenByHigherLayer: ['fixed'], secrets: [{ path: ['token'], set: true }], profileOwned: false,
  }

  function section(entry: object | undefined, save = vi.fn(() => Promise.resolve(true)), subject: object = { kind: 'row', pkg: {}, row: { rowId: 'p' } }) {
    const ensure = vi.fn()
    const props: ComponentProps<typeof PluginConfigSection> = {
      t, subject, ensure, reload: vi.fn(), save,
      useConfig: (select: (state: unknown) => unknown) => select({ entries: entry === undefined ? {} : { p: entry } }),
    } as never
    return { ensure, save, ui: <PluginConfigSection {...props} /> }
  }

  it('renders nothing for other subjects, a missing entry, or before a read', () => {
    expect(render(section(undefined, undefined, { kind: 'item', id: 'x' }).ui).container.innerHTML).toBe('')
    cleanup()
    expect(render(section({ status: 'missing', saving: false, saved: false }).ui).container.innerHTML).toBe('')
    cleanup()
    expect(render(section(undefined).ui).container.innerHTML).toBe('')
  })

  it('shows loading and failure', () => {
    const loading = section({ status: 'loading', saving: false, saved: false })
    render(loading.ui)
    expect(screen.getByRole('status').textContent).toBe(en.configLoading)
    expect(loading.ensure).toHaveBeenCalledWith('p')
    cleanup()
    render(section({ status: 'error', error: 'bad', saving: false, saved: false }).ui)
    expect(screen.getByRole('alert').textContent).toBe(en.configFailed.replace('{error}', 'bad'))
  })

  it('shows layers, locks overridden keys, never shows secrets, and saves edits and resets', async () => {
    const built = section({ status: 'ready', view: VIEW, saving: false, saved: true, saveError: 'earlier' })
    render(built.ui)
    expect(screen.getByText(en.configOverridden)).toBeTruthy()
    expect(screen.getByLabelText('Fixed')).toHaveProperty('disabled', true)
    expect(screen.getByLabelText('Token')).toHaveProperty('value', '')
    expect(screen.getByText(`${en.configSecret} · ${en.configSecretSet}`)).toBeTruthy()
    expect(screen.getByText(en.configSaved)).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe(en.configSaveFailed.replace('{error}', 'earlier'))
    const save = screen.getByRole('button', { name: en.configSave }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Count'), { target: { value: 'x' } })
    expect(screen.getByText(en.configNumberInvalid)).toBeTruthy()
    expect(save.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Count'), { target: { value: '5' } })
    fireEvent.click(screen.getByRole('switch', { name: 'On' }))
    fireEvent.click(screen.getByRole('button', { name: /\bMode$/ }))
    fireEvent.click(screen.getByRole('option', { name: 'b' }))
    fireEvent.change(screen.getByLabelText('List'), { target: { value: 'p\nq' } })
    fireEvent.change(screen.getByLabelText('Extra'), { target: { value: '{' } })
    expect(screen.getByText(en.configJsonInvalid)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Extra'), { target: { value: '{"k":2}' } })
    fireEvent.change(screen.getByLabelText('Token'), { target: { value: 'new-secret' } })
    fireEvent.click(screen.getAllByRole('button', { name: en.configReset })[0] as HTMLElement)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'edited' } })
    fireEvent.click(save)
    await settle()
    expect(built.save).toHaveBeenCalledWith('p', {
      count: 5, on: false, mode: 'b', list: ['p', 'q'], extra: { k: 2 }, token: 'new-secret', name: 'edited',
    }, [])
  })

  it('resets a key to the inherited layer', async () => {
    const built = section({ status: 'ready', view: VIEW, saving: false, saved: false })
    render(built.ui)
    fireEvent.click(screen.getAllByRole('button', { name: en.configReset })[0] as HTMLElement)
    fireEvent.click(screen.getByRole('button', { name: en.configSave }))
    await settle()
    expect(built.save).toHaveBeenCalledWith('p', {}, ['name'])
  })

  it('keeps edits when a save fails and disables saving while it runs', async () => {
    const built = section({ status: 'ready', view: VIEW, saving: false, saved: false }, vi.fn(() => Promise.resolve(false)))
    render(built.ui)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'edited' } })
    fireEvent.click(screen.getByRole('button', { name: en.configSave }))
    await settle()
    expect(screen.getByLabelText('Name')).toHaveProperty('value', 'edited')
    cleanup()
    render(section({ status: 'ready', view: VIEW, saving: true, saved: false }).ui)
    expect(screen.getByRole('button', { name: en.configSaving })).toBeTruthy()
  })

  it('names a secret field that has no recorded state, and a failure without a message', () => {
    render(section({ status: 'ready', view: { ...VIEW, secrets: [] }, saving: false, saved: false }).ui)
    expect(screen.getByText(`${en.configSecret} · ${en.configSecretUnset}`)).toBeTruthy()
    cleanup()
    render(section({ status: 'error', saving: false, saved: false }).ui)
    expect(screen.getByRole('alert').textContent).toBe(en.configFailed.replace('{error}', ''))
  })

  it('says when a plugin has no editable fields', () => {
    render(section({ status: 'ready', view: { ...VIEW, schema: undefined }, saving: false, saved: false }).ui)
    expect(screen.getByText(en.configNoFields)).toBeTruthy()
  })
})
