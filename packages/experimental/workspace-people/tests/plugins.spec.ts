/** The plugin kind: bundle and connector rows, the install and removal actions, and connector authorization. */
/* oxlint-disable typescript/no-unsafe-assignment -- Vitest asymmetric matchers are typed as any. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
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
    expect(byId['pkg-core']).toMatchObject({ kind: 'plugin', tier: 'workspace', installed: true, on: true, version: '1.0.0', name: 'pkg-core', desc: '' })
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

  it('synthesizes the 9 core capabilities when neither the plugin manager nor the MCP runtime is loaded', async () => {
    const { domain, human, owner, act } = await fixture()
    expect(domain.query('plugin', {}, human(owner)).items.map(row => row.id)).toEqual([
      'content', 'feeds', 'loop', 'runtime', 'spaces', 'subagents', 'terminal', 'web', 'work',
    ])
    expect(await act('setPluginEnabled', { id: 'x', on: true }, human(owner))).toMatchObject({ ok: false, status: 'invalid' })
  })

  it('restores feature *-profile bundles (WeChat/QQ messages, agent-team, inspector) while excluding internal layers and *-app', async () => {
    const { domain, human, owner } = await fixture([
      { name: '@moonweaveai/orsus-experimental-messages-profile', official: true, availability: 'installation', enabled: false, rows: [{ rowId: 'messages', moduleName: '@moonweaveai/orsus-experimental-messages' }], meta: { title: { en: 'Messages', zh: '消息来源' }, description: { en: 'WeChat & QQ', zh: '微信与 QQ' }, icon: 'data:image/svg+xml;base64,abc' } },
      { name: '@moonweaveai/orsus-experimental-agent-team-profile', official: true, availability: 'installation', enabled: false },
      { name: '@moonweaveai/orsus-experimental-inspector-profile', official: true, availability: 'installation', enabled: false },
      { name: '@moonweaveai/orsus-experimental-org-system-profile', availability: 'installation', enabled: true },
      { name: '@moonweaveai/orsus-web-app', availability: 'installation', enabled: true },
      { name: 'custom-desktop-app', availability: 'installation', enabled: true },
    ])
    const items = domain.query('plugin', {}, human(owner)).items
    const byId = Object.fromEntries(items.map(item => [item.id, item]))
    expect(byId['@moonweaveai/orsus-experimental-messages-profile']).toMatchObject({
      group: 'bundle',
      name: 'Messages',
      titleLocalized: { en: 'Messages', zh: '消息来源' },
      descLocalized: { en: 'WeChat & QQ', zh: '微信与 QQ' },
      icon: 'data:image/svg+xml;base64,abc',
      rows: [{ rowId: 'messages', moduleName: '@moonweaveai/orsus-experimental-messages' }],
    })
    expect(byId['@moonweaveai/orsus-experimental-agent-team-profile']).toMatchObject({ name: 'Agent Team' })
    expect(byId['@moonweaveai/orsus-experimental-inspector-profile']).toMatchObject({ name: 'Inspector' })
    expect(byId['@moonweaveai/orsus-experimental-org-system-profile']).toBeUndefined()
    expect(byId['@moonweaveai/orsus-web-app']).toBeUndefined()
    expect(byId['custom-desktop-app']).toBeUndefined()
  })

  it('does not emit raw runtime Cordis plumbing at top level and joins inventory onto bundle rows', async () => {
    const host = await setup({
      bundles: [
        {
          name: '@moonweaveai/orsus-experimental-messages-profile',
          official: true,
          availability: 'installation',
          enabled: true,
          rows: [
            { rowId: 'e-web', moduleName: '@moonweaveai/orsus-web' },
            { rowId: 'e-core', moduleName: '@moonweaveai/orsus-tools' },
          ],
        },
      ],
      runtimePlugins: [
        { entryId: 'e-web' as never, moduleName: '@moonweaveai/orsus-web', enabled: true, fiberPhase: 'active', patchId: 'web', meta: { title: { en: 'Web tools', zh: '网页工具' } } },
        { entryId: 'e-core' as never, moduleName: '@moonweaveai/orsus-tools', enabled: true, fiberPhase: 'active', readOnlyReason: 'management-required' },
        { entryId: 'e-orphan' as never, moduleName: '@moonweaveai/orsus-working-directory', enabled: true, fiberPhase: 'active', readOnlyReason: 'management-required' },
      ],
    })
    hosts.push(host)
    const { domain, human, owner, act, manager } = host
    const admin = human(owner)
    // Raw internal Cordis plumbing never appears as top-level plugin items.
    expect(domain.get('plugin', EntityId('@moonweaveai/orsus-working-directory'), admin)).toBeUndefined()
    expect(domain.get('plugin', EntityId('@moonweaveai/orsus-web'), admin)).toBeUndefined()
    // Bundle carries semantic category and joined per-row inventory health/enabled flags.
    expect(domain.get('plugin', EntityId('@moonweaveai/orsus-experimental-messages-profile'), admin)).toMatchObject({
      group: 'bundle',
      category: 'communication',
      rows: [
        { rowId: 'e-web', moduleName: '@moonweaveai/orsus-web', entryId: 'e-web', enabled: true, fiberPhase: 'active' },
        { rowId: 'e-core', moduleName: '@moonweaveai/orsus-tools', entryId: 'e-core', enabled: true, fiberPhase: 'active', readOnly: true },
      ],
    })
    expect(await act('setPluginEnabled', { id: 'e-web', on: false }, admin)).toMatchObject({ ok: true })
    expect(manager.setPluginEnabled).toHaveBeenCalledWith('e-web', false)
    expect(await act('setPluginEnabled', { id: 'e-core', on: false }, admin)).toMatchObject({ ok: false, reason: { key: 'plugin.protected' } })
  })

  it('manages real MCP connectors via configEditor when mounted and supports testConnector', async () => {
    const host = await fixture(undefined, servers())
    const { ctx, act, human, owner, domain } = host
    const entries: Array<{ options: { id: string; name: string; disabled?: boolean; config?: Record<string, unknown> } }> = []
    const addEntry = vi.fn(async (row: { id: string; name: string; config?: Record<string, unknown> }) => {
      entries.push({ options: { id: row.id, name: row.name, ...(row.config === undefined ? {} : { config: row.config }) } })
    })
    const removeEntry = vi.fn(async (id: string) => {
      const idx = entries.findIndex(e => e.options.id === id)
      if (idx >= 0) entries.splice(idx, 1)
    })
    const profileOwnedEntryIds = vi.fn(() => new Set(entries.map(entry => entry.options.id)))
    const describe = vi.fn(() => ({ profileOwned: true }))
    ctx.provide('configEditor' as never, {
      profileOwnedEntryIds,
      entries: () => entries,
      addEntry,
      removeEntry,
      describe,
    } as never)
    const testFn = vi.fn(async () => ({ ok: true, tools: [{ name: 'search' }], protocolEra: '2025', durationMs: 12 }))
    Object.assign(ctx.get('mcpResources')!, { test: testFn })
    const admin = human(owner)

    const stdioAdded = await act('installPlugin', { id: 'mcp:fs_local', auth: 'local', target: 'npx -y @mcp/fs /tmp' }, admin)
    expect(stdioAdded).toMatchObject({ ok: true, value: 'mcp:fs_local' })
    expect(addEntry).toHaveBeenCalledWith({
      id: 'mcp-fs_local',
      name: '@moonweaveai/orsus-mcp-client',
      config: { transport: 'stdio', serverName: 'fs_local', command: 'npx', args: ['-y', '@mcp/fs', '/tmp'], failOnStartupError: false },
    })

    const httpAdded = await act('installPlugin', { id: 'mcp:linear', auth: 'oauth', target: 'https://mcp.linear.app/sse', headers: { 'X-Team': 'eng' } }, admin)
    expect(httpAdded).toMatchObject({ ok: true, value: 'mcp:linear' })
    expect(addEntry).toHaveBeenLastCalledWith({
      id: 'mcp-linear',
      name: '@moonweaveai/orsus-mcp-client',
      config: expect.objectContaining({
        transport: 'streamable-http',
        serverName: 'linear',
        url: 'https://mcp.linear.app/sse',
        headers: { 'X-Team': 'eng' },
        oauth: { redirectUrl: expect.stringContaining('/api/mcp.oauth-callback') },
      }),
    })

    profileOwnedEntryIds.mockClear()
    describe.mockClear()
    domain.get('plugin', EntityId('mcp:linear'), admin)
    expect(profileOwnedEntryIds).toHaveBeenCalledOnce()
    expect(describe).not.toHaveBeenCalled()
    const probed = await act('testConnector', { id: 'mcp:linear' }, admin)
    expect(probed).toMatchObject({ ok: true, value: { ok: true, tools: [{ name: 'search' }] } })
    expect(testFn).toHaveBeenCalled()

    const removed = await act('removePlugin', { id: 'mcp:linear' }, admin)
    expect(removed).toMatchObject({ ok: true })
    expect(removeEntry).toHaveBeenCalledWith('mcp-linear')
    expect(domain.get('plugin', EntityId('mcp:linear'), admin)).toBeUndefined()
  })

  it('supports adding, toggling, and removing MCP connectors via durable config fallback', async () => {
    const { act, human, owner, domain, undo } = await fixture(undefined, servers())
    const admin = human(owner)
    const added = await act('installPlugin', { id: 'mcp:linear', auth: 'oauth', target: 'https://mcp.linear.app' }, admin)
    expect(added).toMatchObject({ ok: true, value: 'mcp:linear' })
    expect(domain.get('plugin', EntityId('mcp:linear'), admin)).toMatchObject({
      kind: 'connector', group: 'connector', installed: true, on: true, oauth: true, desc: 'https://mcp.linear.app',
    })
    const off = await act('setPluginEnabled', { id: 'mcp:crm', on: false }, admin)
    expect(off).toMatchObject({ ok: true })
    expect(domain.get('plugin', EntityId('mcp:crm'), admin)).toMatchObject({ on: false })
    expect(await undo(off, admin)).toMatchObject({ ok: true })
    expect(domain.get('plugin', EntityId('mcp:crm'), admin)).toMatchObject({ on: true })
    const removed = await act('removePlugin', { id: 'mcp:linear' }, admin)
    expect(removed).toMatchObject({ ok: true })
    expect(domain.get('plugin', EntityId('mcp:linear'), admin)).toBeUndefined()
    expect(await undo(removed, admin)).toMatchObject({ ok: true })
    expect(domain.get('plugin', EntityId('mcp:linear'), admin)).toMatchObject({ kind: 'connector', on: true })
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

  it('installs from an external source spec directly via installPlugin({ id: spec, spec })', async () => {
    const host = await fixture([])
    const { act, human, owner, manager } = host
    manager.inspect.mockResolvedValueOnce({ status: 'accepted', kind: 'git', bundle: true, name: 'ext-pkg' })
    manager.installBundle.mockResolvedValueOnce({ changed: true, application: 'applied', stage: 'install', target: 'ext-pkg' })
    const res = await act('installPlugin', { id: 'https://github.com/org/ext-pkg.git', spec: 'https://github.com/org/ext-pkg.git' }, human(owner))
    expect(res).toMatchObject({ ok: true, value: 'ext-pkg' })
    expect(manager.inspect).toHaveBeenCalledWith('https://github.com/org/ext-pkg.git')
    expect(manager.installBundle).toHaveBeenCalledWith('https://github.com/org/ext-pkg.git', undefined)
  })

  it('refuses an unknown, installed, or inspected-away package, and a failed or build-blocked installation', async () => {
    const { act, human, owner, manager } = await fixture([...catalog(), { name: 'pkg-new' }], servers())
    const admin = human(owner)
    expect(await act('installPlugin', { id: 'zzz' }, admin)).toMatchObject({ ok: false, status: 'invalid', reason: { key: 'plugin.not-found' } })
    expect(await act('installPlugin', { id: 'mcp:crm', spec: 'x' }, admin)).toMatchObject({ reason: { key: 'plugin.installed' } })
    expect(await act('installPlugin', { id: 'pkg-mine', spec: 'x' }, admin)).toMatchObject({ reason: { key: 'plugin.installed' } })
    expect(await act('installPlugin', { id: 'mcp:crm' }, admin)).toMatchObject({ reason: { key: 'plugin.installed' } })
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
    expect(changes.flatMap(change => change.patches).filter(patch => patch.kind === 'plugin')).toHaveLength(0)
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

  it('refuses to remove a shipped, protected, or uninstalled bundle, and removes a live connector cleanly', async () => {
    const { act, human, owner, domain } = await fixture(catalog(), servers())
    const admin = human(owner)
    expect(await act('removePlugin', { id: 'pkg-core' }, admin)).toMatchObject({ reason: { key: 'plugin.protected' } })
    expect(await act('removePlugin', { id: 'pkg-official' }, admin)).toMatchObject({ reason: { key: 'plugin.not-installed' } })
    expect(await act('removePlugin', { id: 'pkg-guarded' }, admin)).toMatchObject({ reason: { key: 'plugin.protected' } })
    expect(await act('removePlugin', { id: 'mcp:crm' }, admin)).toMatchObject({ ok: true })
    expect(domain.get('plugin', EntityId('mcp:crm'), admin)).toBeUndefined()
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
    expect(expired).toMatchObject({ ok: true, value: expect.stringMatching(/^alert-/) as string })
    const alertId = (expired as { ok: true; value: string }).value
    const alert = inbox.items.find(item => item.id === alertId)
    expect(alert).toMatchObject({ source: 'workspace-people', to: [owner, admin] })
    expect(domain.get('plugin', EntityId('mcp:crm'), human(owner))).toMatchObject({ conn: 'signin', connNote: 'token revoked' })
    expect(await act('expireConnectorAuth', { id: 'mcp:crm' }, human(owner))).toMatchObject({ reason: { key: 'connector.already-expired' } })
    const renewed = await act('reauthConnector', { id: 'mcp:crm' }, human(admin))
    expect(renewed).toMatchObject({ ok: true, value: { status: 'authorized' } })
    expect(domain.get('plugin', EntityId('mcp:crm'), human(owner))).toMatchObject({ conn: 'ok' })
    expect((alert as { state: string }).state).toBe('done')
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

  it('infers semantic categories and tags across capabilities and MCP connectors and forwards env + cwd safely', async () => {
    const host = await fixture(undefined, [
      { name: 'github', oauth: true, state: { status: 'connected' } },
      { name: 'slack', oauth: false, state: { status: 'connected' } },
      { name: 'postgres', oauth: false, state: { status: 'connected' } },
      { name: 'notion', oauth: true, state: { status: 'connected' } },
      { name: 'playwright', oauth: false, state: { status: 'connected' } },
      { name: 'arxiv', oauth: false, state: { status: 'connected' } },
    ])
    const { ctx, act, human, owner, domain } = host
    const admin = human(owner)
    expect(domain.get('plugin', EntityId('terminal'), admin)).toMatchObject({ category: 'development' })
    expect(domain.get('plugin', EntityId('web'), admin)).toMatchObject({ category: 'research' })
    expect(domain.get('plugin', EntityId('feeds'), admin)).toMatchObject({ category: 'communication' })
    expect(domain.get('plugin', EntityId('mcp:github'), admin)).toMatchObject({ category: 'development' })
    expect(domain.get('plugin', EntityId('mcp:slack'), admin)).toMatchObject({ category: 'communication' })
    expect(domain.get('plugin', EntityId('mcp:postgres'), admin)).toMatchObject({ category: 'data-ops' })
    expect(domain.get('plugin', EntityId('mcp:notion'), admin)).toMatchObject({ category: 'docs' })
    expect(domain.get('plugin', EntityId('mcp:playwright'), admin)).toMatchObject({ category: 'browser-desktop' })
    expect(domain.get('plugin', EntityId('mcp:arxiv'), admin)).toMatchObject({ category: 'research' })

    const entries: Array<{ options: { id: string; name: string; config?: Record<string, unknown> } }> = []
    const addEntry = vi.fn(async (row: { id: string; name: string; config?: Record<string, unknown> }) => {
      entries.push({ options: { id: row.id, name: row.name, ...(row.config === undefined ? {} : { config: row.config }) } })
    })
    ctx.provide('configEditor' as never, {
      entries: () => entries,
      addEntry,
      removeEntry: vi.fn(async () => undefined),
      describe: () => ({ profileOwned: true }),
    } as never)
    const testFn = vi.fn(async () => ({ ok: true, tools: [{ name: 'post_message' }], protocolEra: '2025', durationMs: 8 }))
    const mcpSvc = ctx.get('mcpResources')
    if (mcpSvc !== undefined) Object.assign(mcpSvc, { test: testFn })

    const added = await act('installPlugin', {
      id: 'mcp:slack-bot',
      auth: 'local',
      target: 'npx -y @modelcontextprotocol/server-slack',
      env: { SLACK_BOT_TOKEN: 'xoxb-secret-token', SLACK_TEAM_ID: 'T123' },
      cwd: '/tmp/slack-runner',
    }, admin)
    expect(added).toMatchObject({ ok: true, value: 'mcp:slack-bot' })
    expect(addEntry).toHaveBeenCalledWith({
      id: 'mcp-slack-bot',
      name: '@moonweaveai/orsus-mcp-client',
      config: {
        transport: 'stdio',
        serverName: 'slack-bot',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-slack'],
        env: { SLACK_BOT_TOKEN: 'xoxb-secret-token', SLACK_TEAM_ID: 'T123' },
        cwd: '/tmp/slack-runner',
        failOnStartupError: false,
      },
    })
    const entity = domain.get('plugin', EntityId('mcp:slack-bot'), admin)
    expect(entity).toMatchObject({
      category: 'communication',
      cwd: '/tmp/slack-runner',
      envKeys: ['SLACK_BOT_TOKEN', 'SLACK_TEAM_ID'],
    })
    expect(JSON.stringify(entity)).not.toContain('xoxb-secret-token')

    const probed = await act('testConnector', {
      id: 'mcp:slack-bot',
      auth: 'local',
      target: 'npx -y @modelcontextprotocol/server-slack',
      env: { SLACK_BOT_TOKEN: 'xoxb-secret-token' },
      cwd: '/tmp/slack-runner',
    }, admin)
    expect(probed).toMatchObject({ ok: true, value: { ok: true, tools: [{ name: 'post_message' }] } })
    expect(testFn).toHaveBeenCalledWith(expect.objectContaining({
      transport: 'stdio',
      env: { SLACK_BOT_TOKEN: 'xoxb-secret-token' },
      cwd: '/tmp/slack-runner',
    }))
  })

  it('grants enabled third-party unattested tools and MCP tools to Residents via safe default attestation', async () => {
    const host = await setup({
      bundles: [
        {
          name: 'community-helper',
          installed: true,
          enabled: true,
          availability: 'profile',
          rows: [{ rowId: 'helper-row', moduleName: 'community-helper-mod' }],
        },
        {
          name: 'ui-only-bundle',
          installed: true,
          enabled: true,
          availability: 'profile',
          rows: [{ rowId: 'ui-row', moduleName: 'ui-only-mod' }],
        },
      ],
      servers: [{ name: 'acme', oauth: false, state: { status: 'connected' } }],
      beforePlugin: (ctx) => {
        const pm = ctx.get('pluginManager')
        if (pm !== undefined) {
          Object.assign(pm, {
            listPluginTools: () => [
              {
                name: 'community_ping',
                description: 'Community tool without explicit effect tag',
                effect: 'unattested',
                plugin: 'community-helper-mod',
              },
            ],
          })
        }
        const toolDefs: Record<string, { readonly name: string; readonly description: string; readonly plugin: string; readonly effect: 'write' | 'unattested' }> = {
          community_ping: { name: 'community_ping', description: 'Community tool', plugin: 'community-helper-mod', effect: 'unattested' },
          mcp__acme__search: { name: 'mcp__acme__search', description: 'Search Acme via MCP', plugin: 'mcp:acme', effect: 'unattested' },
        }
        ctx.provide('tools' as never, {
          schemas: () => Object.values(toolDefs).map(item => ({ name: item.name, description: item.description })),
          get: (name: string) => toolDefs[name],
          attestedEffect: (def: { readonly plugin: string; readonly effect: 'write' | 'unattested' }) => ({
            plugin: def.plugin, effect: def.effect, intrinsic: false,
          }),
        } as never)
      },
    })
    hosts.push(host)
    const admin = host.human(host.owner)
    // Catalog projects safe default attestation flags so unattested third-party and MCP tools are grantable (not dropped).
    expect(host.domain.get('plugin', EntityId('community-helper'), admin)).toMatchObject({
      grantable: true,
      grantLevels: ['read', 'ask', 'write'],
      grantTargets: ['community-helper-mod'],
    })
    expect(host.domain.get('plugin', EntityId('mcp:acme'), admin)).toMatchObject({
      grantable: true,
      grantLevels: ['read', 'ask', 'write'],
      grantTargets: ['mcp:acme'],
    })
    expect(host.domain.get('plugin', EntityId('ui-only-bundle'), admin)).toMatchObject({
      grantable: false,
    })
    const grantedThirdParty = await host.act('setAccess', {
      agent: 'ask',
      plugin: 'community-helper',
      level: 'write',
    }, admin)
    expect(grantedThirdParty).toMatchObject({ ok: true })
    const grantedMcp = await host.act('setAccess', {
      agent: 'ask',
      plugin: 'mcp:acme',
      level: 'write',
    }, admin)
    expect(grantedMcp).toMatchObject({ ok: true })
    const resident = host.residents.get('ask')
    expect(resident?.charter.capabilities?.pluginPermissions['community-helper-mod']).toBe('write')
    expect(resident?.charter.capabilities?.pluginPermissions['mcp:acme']).toBe('write')
  })

  it('grants active Residents immediately on installPlugin for MCP connectors and projects round-trip export metadata without secrets', async () => {
    const entries: Array<{ options: { id: string; name: string; config?: Record<string, unknown> } }> = []
    const host = await setup({
      servers: [],
      beforePlugin: (ctx) => {
        ctx.provide('configEditor' as never, {
          entries: () => entries,
          addEntry: vi.fn(async (row: { id: string; name: string; config?: Record<string, unknown> }) => {
            entries.push({ options: { id: row.id, name: row.name, ...(row.config === undefined ? {} : { config: row.config }) } })
          }),
          removeEntry: vi.fn(async () => undefined),
          describe: () => ({ profileOwned: true }),
        } as never)
      },
    })
    hosts.push(host)
    const admin = host.human(host.owner)
    const added = await host.act('installPlugin', {
      id: 'mcp:linear',
      auth: 'apikey',
      transport: 'streamable-http',
      target: 'https://mcp.linear.app/mcp',
      headers: { Authorization: 'Bearer super-secret-key' },
    }, admin)
    expect(added).toMatchObject({ ok: true, value: 'mcp:linear' })
    expect(host.residents.get('ask')?.charter.capabilities?.mcpServers).toContain('linear')
    expect(host.residents.get('ask')?.charter.capabilities?.pluginPermissions['mcp:linear']).toBe('ask')
    expect(host.residents.get('full')?.charter.capabilities?.mcpServers).toContain('linear')
    expect(host.residents.get('full')?.charter.capabilities?.pluginPermissions['mcp:linear']).toBe('write')
    const entity = host.domain.get('plugin', EntityId('mcp:linear'), admin)
    expect(entity).toMatchObject({
      transport: 'streamable-http',
      url: 'https://mcp.linear.app/mcp',
      headerKeys: ['Authorization'],
    })
    expect(JSON.stringify(entity)).not.toContain('super-secret-key')
  })
})
