/** The plugin kind: bundle and connector rows, the install and removal actions, and connector authorization. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain'
import { setup, type FakeBundle, type FakeServer, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})
async function fixture(bundles?: FakeBundle[], servers?: FakeServer[]) {
  const host = await setup({ ...bundles === undefined ? {} : { bundles }, ...servers === undefined ? {} : { servers } })
  hosts.push(host)
  return host
}

interface Holder { charter: { capabilities?: { plugins: string[]; pluginPermissions: Record<string, string> } } }
const grant = (agent: Holder, plugin: string, level: string): void => {
  agent.charter.capabilities!.plugins.push(plugin)
  agent.charter.capabilities!.pluginPermissions[plugin] = level
}

const catalog = (): FakeBundle[] => [
  { name: 'pkg-core', availability: 'installation', installed: false, enabled: true, version: '1.0.0', removable: false },
  { name: 'pkg-official', official: true, availability: 'missing', installTarget: { spec: 'pkg-official@2', version: '2' }, meta: { title: { en: 'Official', zh: '官方' }, description: 'About it' } },
  { name: 'pkg-mine', installed: true, enabled: true, source: 'pkg-mine@1', meta: { title: 'Mine' }, description: 'Plain' },
  { name: 'pkg-guarded', installed: true, enabled: true, readOnlyReason: 'management-required' },
]
const servers = (): FakeServer[] => [
  { name: 'crm', oauth: true },
  { name: 'wiki', oauth: false, state: { status: 'failed', lastError: 'refused' } },
  { name: 'docs', oauth: false, state: { status: 'failed' } },
  { name: 'ok', oauth: false, state: { status: 'connected' } },
]

describe('plugin kind', () => {
  it('lists bundles with their tier, installed state, and holders, and connectors with their connection', async () => {
    const { domain, human, owner, resident } = await fixture(catalog(), servers())
    grant(resident('holder', 'Holder'), 'pkg-mine', 'read')
    const page = domain.query('plugin', {}, human(owner))
    const byId = Object.fromEntries(page.items.map(item => [item.id, item]))
    expect(byId['pkg-core']).toMatchObject({ kind: 'plugin', tier: 'core', installed: true, on: true, version: '1.0.0', name: 'pkg-core', desc: '' })
    expect(byId['pkg-official']).toMatchObject({ tier: 'official', installed: false, on: false, name: 'Official', desc: 'About it' })
    expect(byId['pkg-mine']).toMatchObject({ tier: 'workspace', name: 'Mine', desc: 'Plain', agents: ['holder'] })
    expect(byId['mcp:crm']).toMatchObject({ kind: 'connector', conn: 'ok', oauth: true, installed: true })
    expect(byId['mcp:wiki']).toMatchObject({ conn: 'error', connNote: 'refused' })
    expect(byId['mcp:docs']).toMatchObject({ conn: 'error' })
    expect(byId['mcp:docs']).not.toHaveProperty('connNote')
    expect(domain.query('plugin', { where: { kind: 'connector' } }, human(owner)).items).toHaveLength(4)
    expect(domain.get('plugin', EntityId('pkg-mine'), human(owner))).toMatchObject({ rev: 1 })
    expect(domain.get('plugin', EntityId('nope'), human(owner))).toBeUndefined()
  })

  it('serves an empty kind when neither the plugin manager nor the MCP runtime is loaded', async () => {
    const { domain, human, owner, act } = await fixture()
    expect(domain.query('plugin', {}, human(owner)).items).toEqual([])
    expect(await act('setPluginEnabled', { id: 'x', on: true }, human(owner))).toMatchObject({ ok: false, status: 'invalid' })
  })

  it('refuses a plugin action without the plugin manager', async () => {
    const { act, human, owner } = await fixture(undefined, servers())
    expect(await act('setPluginEnabled', { id: 'mcp:crm', on: true }, human(owner))).toMatchObject({ reason: { key: 'plugin.is-connector' } })
  })
})

describe('installPlugin', () => {
  it('installs a package from its install target after inspecting it, and undo removes it', async () => {
    const host = await fixture(catalog(), servers())
    const { act, human, owner, manager, domain, undo, changes } = host
    host.bundles[1] = { ...host.bundles[1]!, name: 'pkg-official' }
    manager.installBundle.mockImplementationOnce(() => {
      Object.assign(host.bundles[1]!, { installed: true, enabled: true })
      return Promise.resolve({ changed: true, application: 'applied', stage: 'install', target: 'pkg-official' })
    })
    const done = await act('installPlugin', { id: 'pkg-official', approvedBuilds: ['esbuild'] }, human(owner))
    expect(done).toMatchObject({ ok: true, value: 'pkg-official' })
    expect(manager.inspect).toHaveBeenCalledWith('pkg-official@2')
    expect(manager.installBundle).toHaveBeenCalledWith('pkg-official@2', { approvedBuilds: ['esbuild'] })
    expect(domain.get('plugin', EntityId('pkg-official'), human(owner))).toMatchObject({ installed: true, on: true, rev: 2 })
    expect(changes.at(-1)?.patches.map(patch => patch.kind)).toEqual(['plugin'])
    expect(await undo(done, human(owner))).toMatchObject({ ok: true })
    expect(manager.removeBundle).toHaveBeenCalledWith('pkg-official')
  })

  it('installs by source or by name', async () => {
    const host = await fixture([{ name: 'pkg-src', source: 'github:a/b' }, { name: 'pkg-bare' }])
    const { act, human, owner, manager } = host
    expect(await act('installPlugin', { id: 'pkg-src' }, human(owner))).toMatchObject({ ok: true })
    expect(manager.installBundle).toHaveBeenCalledWith('github:a/b', undefined)
    expect(await act('installPlugin', { id: 'pkg-bare' }, human(owner))).toMatchObject({ ok: true })
    expect(manager.installBundle).toHaveBeenLastCalledWith('pkg-bare', undefined)
  })

  it('refuses an unknown, installed, connector, or inspected-away package, and a failed or build-blocked installation', async () => {
    const { act, human, owner, manager } = await fixture([...catalog(), { name: 'pkg-new' }], servers())
    const admin = human(owner)
    expect(await act('installPlugin', { id: 'zzz' }, admin)).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'plugin.not-found' } })
    expect(await act('installPlugin', { id: 'mcp:crm', spec: 'x' }, admin)).toMatchObject({ reason: { key: 'plugin.is-connector' } })
    expect(await act('installPlugin', { id: 'pkg-mine', spec: 'x' }, admin)).toMatchObject({ reason: { key: 'plugin.installed' } })
    expect(await act('installPlugin', { id: 'mcp:crm' }, admin)).toMatchObject({ reason: { key: 'plugin.is-connector' } })
    expect(await act('installPlugin', { id: 'pkg-mine' }, admin)).toMatchObject({ reason: { key: 'plugin.installed' } })
    manager.inspect.mockResolvedValueOnce({ status: 'refused', problem: 'not-bundle', reason: 'no patch' })
    expect(await act('installPlugin', { id: 'pkg-new' }, admin)).toMatchObject({ reason: { key: 'plugin.not-bundle', params: { reason: 'no patch' } } })
    manager.installBundle.mockResolvedValueOnce({ changed: false, application: 'failed', stage: 'install', target: 'pkg-new', pendingBuilds: ['esbuild', 'sharp'] } as never)
    expect(await act('installPlugin', { id: 'pkg-new' }, admin)).toMatchObject({ reason: { key: 'plugin.builds-pending', params: { builds: 'esbuild,sharp' } } })
    manager.installBundle.mockResolvedValueOnce({ changed: false, application: 'failed', stage: 'install', target: 'pkg-new', error: { code: 'offline' } } as never)
    expect(await act('installPlugin', { id: 'pkg-new' }, admin)).toMatchObject({ reason: { key: 'plugin.change-failed', params: { detail: 'offline' } } })
    manager.installBundle.mockResolvedValueOnce({ changed: false, application: 'cancelled', stage: 'install', target: 'pkg-new' })
    expect(await act('installPlugin', { id: 'pkg-new' }, admin)).toMatchObject({ reason: { key: 'plugin.change-failed', params: { detail: 'cancelled' } } })
  })

  it('asks a member before an agent installs, and refuses a member who does not manage', async () => {
    const { act, human, agent, member, owner, bundles, changes } = await fixture([{ name: 'pkg-new' }])
    expect(await act('installPlugin', { id: 'pkg-new' }, human(member))).toMatchObject({ ok: false, reason: { key: 'people.manager-only' } })
    const pending = await act('installPlugin', { id: 'pkg-new' }, agent('ask'))
    expect(pending).toMatchObject({ ok: false, status: 'pending' })
    expect(bundles[0]).not.toHaveProperty('installed', true)
    expect(changes).toHaveLength(0)
    expect(human(owner).kind).toBe('human')
  })
})

describe('removePlugin and setPluginEnabled', () => {
  it('strips the grant from every holder and removes the bundle; undo installs it again', async () => {
    const host = await fixture(catalog(), servers())
    const { act, human, owner, manager, lifecycle, resident, domain, undo, changes } = host
    grant(resident('holder', 'Holder'), 'pkg-mine', 'write')
    const done = await act('removePlugin', { id: 'pkg-mine' }, human(owner))
    expect(done).toMatchObject({ ok: true, value: 'pkg-mine' })
    expect(lifecycle.update).toHaveBeenCalledWith(expect.objectContaining({ residentId: 'holder', pluginPermissions: { todo: 'write' } }))
    expect(manager.removeBundle).toHaveBeenCalledWith('pkg-mine')
    expect(domain.get('plugin', EntityId('pkg-mine'), human(owner))).toBeUndefined()
    expect(changes.at(-1)?.patches.map(patch => `${patch.kind}:${patch.op}`).toSorted()).toEqual(['person:put', 'plugin:drop'])
    expect(await undo(done, human(owner))).toMatchObject({ ok: true })
    expect(manager.installBundle).toHaveBeenCalledWith('pkg-mine@1', undefined)
  })

  it('reinstalls a removed bundle from its install target or its name', async () => {
    const { act, human, owner, manager, undo } = await fixture([
      { name: 'pkg-target', installed: true, installTarget: { spec: 'pkg-target@3', version: '3' } }, { name: 'pkg-plain', installed: true },
    ])
    expect(await undo(await act('removePlugin', { id: 'pkg-target' }, human(owner)), human(owner))).toMatchObject({ ok: true })
    expect(manager.installBundle).toHaveBeenLastCalledWith('pkg-target@3', undefined)
    expect(await undo(await act('removePlugin', { id: 'pkg-plain' }, human(owner)), human(owner))).toMatchObject({ ok: true })
    expect(manager.installBundle).toHaveBeenLastCalledWith('pkg-plain', undefined)
  })

  it('refuses a plugin action once the plugin manager has stopped', async () => {
    const { act, human, owner, ctx } = await fixture(catalog())
    const get = ctx.get.bind(ctx) as (name: string) => unknown
    vi.spyOn(ctx, 'get').mockImplementation(((name: string) => name === 'pluginManager' ? undefined : get(name)) as never)
    expect(await act('setPluginEnabled', { id: 'pkg-mine', on: false }, human(owner))).toMatchObject({ reason: { key: 'plugin.manager-absent' } })
  })

  it('refuses to remove a shipped, protected, uninstalled, or connector row', async () => {
    const { act, human, owner } = await fixture(catalog(), servers())
    const admin = human(owner)
    expect(await act('removePlugin', { id: 'pkg-core' }, admin)).toMatchObject({ reason: { key: 'plugin.protected' } })
    expect(await act('removePlugin', { id: 'pkg-official' }, admin)).toMatchObject({ reason: { key: 'plugin.not-installed' } })
    expect(await act('removePlugin', { id: 'pkg-guarded' }, admin)).toMatchObject({ reason: { key: 'plugin.protected' } })
    expect(await act('removePlugin', { id: 'mcp:crm' }, admin)).toMatchObject({ reason: { key: 'plugin.is-connector' } })
  })

  it('switches a plugin on and off, and undo restores the prior state', async () => {
    const { act, human, owner, manager, domain, undo } = await fixture(catalog())
    const admin = human(owner)
    const off = await act('setPluginEnabled', { id: 'pkg-mine', on: false }, admin)
    expect(off).toMatchObject({ ok: true })
    expect(domain.get('plugin', EntityId('pkg-mine'), admin)).toMatchObject({ on: false })
    expect(await undo(off, admin)).toMatchObject({ ok: true })
    expect(manager.setBundleEnabled).toHaveBeenLastCalledWith('pkg-mine', true)
    expect(await act('setPluginEnabled', { id: 'pkg-official', on: true }, admin)).toMatchObject({ reason: { key: 'plugin.not-installed' } })
  })
})

describe('connector authorization', () => {
  it('marks the authorization expired, alerts the owners and admins, and reauthorization clears both', async () => {
    const host = await fixture(undefined, servers())
    const { act, human, owner, admin, domain, inbox, reconnect } = host
    const expired = await act('expireConnectorAuth', { id: 'mcp:crm', note: 'token revoked' }, human(owner))
    expect(expired).toMatchObject({ ok: true, value: 'alert-1' })
    expect(inbox.items[0]).toMatchObject({ source: 'workspace-people', to: [owner, admin] })
    expect(domain.get('plugin', EntityId('mcp:crm'), human(owner))).toMatchObject({ conn: 'signin', connNote: 'token revoked' })
    expect(await act('expireConnectorAuth', { id: 'mcp:crm' }, human(owner))).toMatchObject({ reason: { key: 'connector.already-expired' } })
    const renewed = await act('reauthConnector', { id: 'mcp:crm' }, human(admin))
    expect(renewed).toMatchObject({ ok: true, value: { status: 'authorized' } })
    expect(domain.get('plugin', EntityId('mcp:crm'), human(owner))).toMatchObject({ conn: 'ok' })
    expect((inbox.items[0] as { state: string }).state).toBe('done')
    expect(reconnect).not.toHaveBeenCalled()
  })

  it('undoes an expiry through reauthorization, and tolerates an alert a member already settled', async () => {
    const host = await fixture(undefined, servers())
    const { act, human, owner, domain, inbox, undo } = host
    const first = await act('expireConnectorAuth', { id: 'mcp:crm' }, human(owner))
    expect(domain.get('plugin', EntityId('mcp:crm'), human(owner))).not.toHaveProperty('connNote')
    ;(inbox.items[0] as { state: string }).state = 'done'
    expect(await undo(first, human(owner))).toMatchObject({ ok: true })
    expect(domain.get('plugin', EntityId('mcp:crm'), human(owner))).toMatchObject({ conn: 'ok' })
  })

  it('hands back the sign-in address when the server asks for a redirect, and keeps the expiry', async () => {
    const host = await fixture(undefined, [{ name: 'crm', oauth: true, begin: { status: 'redirect', authorizationUrl: 'https://auth.example/start' } }])
    const { act, human, owner, domain, changes } = host
    await act('expireConnectorAuth', { id: 'mcp:crm' }, human(owner))
    const seen = changes.length
    expect(await act('reauthConnector', { id: 'mcp:crm' }, human(owner))).toMatchObject({
      ok: true, value: { status: 'redirect', authorizationUrl: 'https://auth.example/start' },
    })
    expect(changes).toHaveLength(seen)
    expect(domain.get('plugin', EntityId('mcp:crm'), human(owner))).toMatchObject({ conn: 'signin' })
  })

  it('reconnects a server without sign-in that has failed', async () => {
    const { act, human, owner, reconnect, domain } = await fixture(undefined, servers())
    expect(await act('reauthConnector', { id: 'mcp:wiki' }, human(owner))).toMatchObject({ ok: true, value: { status: 'authorized' } })
    expect(reconnect).toHaveBeenCalledWith('wiki')
    expect(domain.get('plugin', EntityId('mcp:wiki'), human(owner))).toMatchObject({ conn: 'error' })
  })

  it('refuses a missing connector, a healthy one, and an agent that tries to sign in', async () => {
    const { act, human, agent, owner } = await fixture(catalog(), servers())
    const admin = human(owner)
    expect(await act('expireConnectorAuth', { id: 'pkg-mine' }, admin)).toMatchObject({ reason: { key: 'connector.not-connected' } })
    expect(await act('reauthConnector', { id: 'mcp:ok' }, admin)).toMatchObject({ reason: { key: 'connector.no-reauth' } })
    expect(await act('reauthConnector', { id: 'mcp:ok' }, agent('ask'))).toMatchObject({ ok: false, status: 'forbidden', reason: { key: 'approve.own' } })
  })
})
