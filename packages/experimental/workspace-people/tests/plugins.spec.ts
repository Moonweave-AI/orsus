/** The plugin kind: bundle and connector rows, the install and removal actions, and connector authorization. */
/* oxlint-disable typescript/no-unsafe-assignment -- Vitest asymmetric matchers are typed as any. */
import { homedir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryStorageMedia } from '@moonweaveai/orsus-agent-loop-testkit'
import type { PluginInfo } from '@moonweaveai/orsus-plugin-manager'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import * as peoplePlugin from '../src/index.ts'
import { shownDetail } from '../src/plugins.ts'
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
  { name: 'ok', oauth: false, state: { status: 'connected', protocolVersion: '2025-11-25' } },
]

/** Let the queued refresh and its readings finish. */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => { setImmediate(resolve) })
}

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
    expect(byId['mcp:ok']).toMatchObject({ mcpRevision: '2025-11-25' })
    expect(byId['mcp:docs']).not.toHaveProperty('mcpRevision')
    expect(domain.query('plugin', { where: { kind: 'connector' } }, human(owner)).items).toHaveLength(4)
    expect(domain.get('plugin', EntityId('pkg-mine'), human(owner))).toMatchObject({ rev: 1 })
    expect(domain.get('plugin', EntityId('nope'), human(owner))).toBeUndefined()
  })

  it('keeps a selected bundle whose package cannot be found switchable and removable', async () => {
    const gone: FakeBundle = { name: 'pkg-gone', availability: 'missing', installed: false, enabled: true, removable: true, error: { code: 'operation-error', diagnostic: 'cannot resolve' } }
    const { domain, human, owner, act, manager } = await fixture([gone])
    expect(domain.get('plugin', EntityId('pkg-gone'), human(owner)))
      .toMatchObject({ installed: true, on: true, error: 'operation-error', errorDetail: 'cannot resolve' })
    expect(await act('setPluginEnabled', { id: 'pkg-gone', on: false }, human(owner))).toMatchObject({ ok: true })
    expect(manager.setBundleEnabled).toHaveBeenCalledWith('pkg-gone', false)
  })

  it('reads the installed bundles again only when the plugins or the registered tools changed', async () => {
    const { ctx } = await fixture(catalog(), servers())
    const manager = ctx.get('pluginManager')!
    const listBundles = vi.spyOn(manager, 'listBundles')
    await settle()
    listBundles.mockClear()

    ctx.emit('tools/change')
    await settle()
    expect(listBundles).not.toHaveBeenCalled()

    vi.spyOn(manager, 'listPluginTools').mockReturnValue([{ pluginId: 'pkg-mine', name: 'search', description: 'Search notes' }] as never)
    ctx.emit('tools/change')
    await settle()
    expect(listBundles).toHaveBeenCalledTimes(1)

    ctx.emit('tools/change')
    await settle()
    expect(listBundles).toHaveBeenCalledTimes(1)

    ctx.emit('plugin-manager/changed', { reason: 'install' })
    await settle()
    expect(listBundles).toHaveBeenCalledTimes(2)
  })

  it('reports a failed reading of the bundles and reads them on the next change', async () => {
    const { ctx } = await fixture(catalog(), servers())
    const listBundles = vi.spyOn(ctx.get('pluginManager')!, 'listBundles')
    await settle()
    listBundles.mockClear()
    listBundles.mockRejectedValueOnce(new Error('registry offline'))
    const warn = vi.spyOn(ctx.logger, 'warn')
    ctx.emit('plugin-manager/changed', { reason: 'install' })
    await settle()
    expect(warn.mock.calls.flat().join(' ')).toContain('plugin rows were not refreshed: Error: registry offline')
    ctx.emit('plugin-manager/changed', { reason: 'install' })
    await settle()
    expect(listBundles).toHaveBeenCalledTimes(2)
  })

  it('synthesizes the 9 core capabilities when neither the plugin manager nor the MCP runtime is loaded', async () => {
    const { domain, human, owner, act } = await fixture()
    expect(domain.query('plugin', {}, human(owner)).items.map(row => row.id)).toEqual([
      'content', 'feeds', 'loop', 'runtime', 'spaces', 'subagents', 'terminal', 'web', 'work',
    ])
    expect(await act('setPluginEnabled', { id: 'x', on: true }, human(owner))).toMatchObject({ ok: false, status: 'invalid' })
  })

  it('restores feature *-profile bundles (chat, agent-team, inspector) while excluding internal layers and *-app', async () => {
    const { domain, human, owner } = await fixture([
      { name: '@moonweaveai/orsus-experimental-chat-profile', official: true, availability: 'installation', enabled: false, rows: [{ rowId: 'chat', moduleName: '@moonweaveai/orsus-experimental-chat' }], meta: { title: { en: 'Chat', zh: '聊天渠道' }, description: { en: 'Team chat & webhooks', zh: '团队聊天与 Webhook' }, icon: 'data:image/svg+xml;base64,abc' } },
      { name: '@moonweaveai/orsus-experimental-agent-team-profile', official: true, availability: 'installation', enabled: false },
      { name: '@moonweaveai/orsus-experimental-inspector-profile', official: true, availability: 'installation', enabled: false },
      { name: '@moonweaveai/orsus-experimental-org-system-profile', availability: 'installation', enabled: true },
      { name: '@moonweaveai/orsus-web-app', availability: 'installation', enabled: true },
      { name: 'custom-desktop-app', availability: 'installation', enabled: true },
    ])
    const items = domain.query('plugin', {}, human(owner)).items
    const byId = Object.fromEntries(items.map(item => [item.id, item]))
    expect(byId['@moonweaveai/orsus-experimental-chat-profile']).toMatchObject({
      group: 'bundle',
      name: 'Chat',
      titleLocalized: { en: 'Chat', zh: '聊天渠道' },
      descLocalized: { en: 'Team chat & webhooks', zh: '团队聊天与 Webhook' },
      icon: 'data:image/svg+xml;base64,abc',
      rows: [{ rowId: 'chat', moduleName: '@moonweaveai/orsus-experimental-chat' }],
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
          name: '@moonweaveai/orsus-experimental-chat-profile',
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
    const { ctx, domain, human, owner, act, manager, changes } = host
    const admin = human(owner)
    // Raw internal Cordis plumbing never appears as top-level plugin items.
    expect(domain.get('plugin', EntityId('@moonweaveai/orsus-working-directory'), admin)).toBeUndefined()
    expect(domain.get('plugin', EntityId('@moonweaveai/orsus-web'), admin)).toBeUndefined()
    // Bundle carries semantic category and joined per-row inventory health/enabled flags.
    expect(domain.get('plugin', EntityId('@moonweaveai/orsus-experimental-chat-profile'), admin)).toMatchObject({
      group: 'bundle',
      category: 'communication',
      rows: [
        { rowId: 'e-web', moduleName: '@moonweaveai/orsus-web', entryId: 'e-web', enabled: true, fiberPhase: 'active' },
        { rowId: 'e-core', moduleName: '@moonweaveai/orsus-tools', entryId: 'e-core', enabled: true, fiberPhase: 'active', readOnly: true },
      ],
    })
    expect(await act('setPluginEnabled', { id: 'e-web', on: false }, admin)).toMatchObject({ ok: true })
    expect(manager.setPluginEnabled).toHaveBeenCalledWith('e-web', false)
    // Pages read a component's state from the bundle that lists it, so its switch announces that bundle.
    const bundleId = EntityId('@moonweaveai/orsus-experimental-chat-profile')
    const webRow = () => domain.get('plugin', bundleId, admin)?.['rows']
    expect(changes.at(-1)?.patches).toMatchObject([{ kind: 'plugin', op: 'put', id: bundleId }])
    expect(webRow()).toMatchObject([{ entryId: 'e-web', enabled: false }, { entryId: 'e-core', enabled: true }])
    // The real manager reports each change it applies.
    ctx.emit('plugin-manager/changed', { reason: 'plugin' })
    await settle()
    changes.length = 0
    // A switch made outside this action is announced as well.
    void manager.setPluginEnabled('e-web', true)
    ctx.emit('plugin-manager/changed', { reason: 'plugin' })
    await settle()
    expect(changes.at(-1)?.patches).toContainEqual(expect.objectContaining({ kind: 'plugin', op: 'put', id: bundleId }))
    expect(webRow()).toMatchObject([{ entryId: 'e-web', enabled: true }, { entryId: 'e-core', enabled: true }])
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
    Object.assign(ctx.get('mcpResources')!, {
      test: async () => ({ ok: false, error: 'GET https://team:s3cret@mcp.linear.app/sse?token=abc123 failed', durationMs: 3 }),
    })
    expect(await act('testConnector', { id: 'mcp:linear' }, admin)).toMatchObject({
      ok: true, value: { ok: false, error: 'GET https://team:••••••@mcp.linear.app/sse?token=•••••• failed' },
    })

    const removed = await act('removePlugin', { id: 'mcp:linear' }, admin)
    expect(removed).toMatchObject({ ok: true })
    expect(removeEntry).toHaveBeenCalledWith('mcp-linear')
    expect(domain.get('plugin', EntityId('mcp:linear'), admin)).toBeUndefined()
  })

  it('tests a connector that is not listed yet under its bare name, with no address', async () => {
    const { ctx, act, human, owner } = await fixture(undefined, servers())
    const testFn = vi.fn(async () => ({ ok: false, tools: [], durationMs: 1 }))
    Object.assign(ctx.get('mcpResources')!, { test: testFn })
    expect(await act('testConnector', { id: 'ghost' }, human(owner))).toMatchObject({ ok: true })
    expect(testFn).toHaveBeenCalledWith({
      transport: 'streamable-http', serverName: 'ghost', url: '', failOnStartupError: false,
    })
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

  it('answers why an install, a removal, or a switch waits for the next start', async () => {
    const { act, human, owner, manager } = await fixture(catalog(), servers())
    const admin = human(owner)
    const waiting = (target: string) => ({ changed: true, application: 'restart-required', restartReason: 'package-moved', stage: 'install', target }) as never
    manager.installBundle.mockResolvedValueOnce(waiting('pkg-official'))
    expect(await act('installPlugin', { id: 'pkg-official' }, admin))
      .toMatchObject({ ok: true, value: { id: 'pkg-official', restart: 'package-moved' } })
    manager.setBundleEnabled.mockResolvedValueOnce(waiting('pkg-mine'))
    expect(await act('setPluginEnabled', { id: 'pkg-mine', on: false }, admin))
      .toMatchObject({ ok: true, value: { id: 'pkg-mine', restart: 'package-moved' } })
    manager.removeBundle.mockResolvedValueOnce(waiting('pkg-mine'))
    expect(await act('removePlugin', { id: 'pkg-mine' }, admin))
      .toMatchObject({ ok: true, value: { id: 'pkg-mine', restart: 'package-moved' } })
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
    manager.installBundle.mockResolvedValueOnce({ changed: false, application: 'failed', stage: 'install', target: 'pkg-new', pendingBuilds: ['esbuild', 'sharp'] })
    expect(await act('installPlugin', { id: 'pkg-new' }, admin)).toMatchObject({ reason: { key: 'plugin.builds-pending', params: { builds: 'esbuild,sharp' } } })
    manager.installBundle.mockResolvedValueOnce({ changed: false, application: 'failed', stage: 'install', target: 'pkg-new', error: { code: 'offline' } })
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

describe('switching a runtime entry', () => {
  const solo = (entryId: string): PluginInfo[] => [{ entryId: entryId as never, moduleName: 'solo-module', enabled: true, fiberPhase: 'active', patchId: entryId }]
  const deferred = { changed: true, application: 'restart-required', stage: 'enable', target: 'x' } as never

  it('switches an entry no bundle lists and answers that it waits for the next start', async () => {
    const host = await setup({ bundles: catalog(), runtimePlugins: solo('e-solo') })
    hosts.push(host)
    await settle()
    const { act, human, owner, manager } = host
    manager.setPluginEnabled.mockResolvedValueOnce(deferred)
    expect(await act('setPluginEnabled', { id: 'e-solo', on: false }, human(owner)))
      .toMatchObject({ ok: true, value: { id: 'e-solo', restart: 'no-hmr' }, patches: [] })
    expect(manager.setPluginEnabled).toHaveBeenCalledWith('e-solo', false)
  })

  it('switches the loaded entry of an MCP connector together with its stored setting', async () => {
    const host = await setup({
      servers: servers(),
      runtimePlugins: solo('mcp-crm'),
      beforePlugin: (ctx) => {
        ctx.provide('configEditor' as never, {
          entries: () => [{ options: { id: 'mcp-crm', name: 'client', config: { serverName: 'crm' } } }],
          addEntry: vi.fn(), removeEntry: vi.fn(),
        } as never)
      },
    })
    hosts.push(host)
    await settle()
    const { act, human, owner, manager, domain } = host
    manager.setPluginEnabled.mockResolvedValueOnce(deferred)
    expect(await act('setPluginEnabled', { id: 'mcp:crm', on: false }, human(owner)))
      .toMatchObject({ ok: true, value: { id: 'mcp:crm', restart: 'no-hmr' } })
    expect(manager.setPluginEnabled).toHaveBeenCalledWith('mcp-crm', false)
    expect(domain.get('plugin', EntityId('mcp:crm'), human(owner))).toMatchObject({ on: false })
  })
})

describe('a plugin that failed to load', () => {
  it('sends the refusal code, with the report only when there is one', async () => {
    const { domain, human, owner } = await fixture([
      { name: 'pkg-broken', installed: true, enabled: true, error: { code: 'operation-error', diagnostic: 'no entry' } },
      { name: 'pkg-plain', installed: true, enabled: true, error: { code: 'not-bundle', diagnostic: '' } },
    ], [])
    const byId = Object.fromEntries(domain.query('plugin', {}, human(owner)).items.map(item => [item.id, item]))
    expect(byId['pkg-broken']).toMatchObject({ error: 'operation-error', errorDetail: 'no entry' })
    expect(byId['pkg-plain']).toMatchObject({ error: 'not-bundle' })
    expect(byId['pkg-plain']).not.toHaveProperty('errorDetail')
  })

  const leaky = (): FakeBundle[] => [{
    name: 'pkg-broken', installed: true, enabled: true,
    error: { code: 'operation-error', diagnostic: `${homedir()}/profile/x failed: //registry.example/:_authToken=abc-123 at https://ada:p-1@host.example/` },
  }]

  it('sends the report to owners and admins only, with credentials hidden and the home directory shortened', async () => {
    const { domain, human, agent, owner, admin, member, guest } = await fixture(leaky(), [])
    const mask = '••••••'
    const shown = `~/profile/x failed: //registry.example/:_authToken=${mask} at https://ada:${mask}@host.example/`
    for (const manager of [human(owner), human(admin)]) {
      expect(domain.get('plugin', EntityId('pkg-broken'), manager)).toMatchObject({ errorDetail: shown })
      expect(domain.query('plugin', {}, manager).items.find(item => item.id === 'pkg-broken')).toMatchObject({ errorDetail: shown })
    }
    for (const other of [human(member), human(guest), agent('someone')]) {
      const read = [
        domain.get('plugin', EntityId('pkg-broken'), other),
        domain.query('plugin', {}, other),
        domain.resolveEntityRef('plugin', 'pkg-broken', other),
      ]
      expect(read[0]).toMatchObject({ error: 'operation-error' })
      expect(JSON.stringify(read)).not.toContain('errorDetail')
      expect(JSON.stringify(read)).not.toContain('profile/x')
    }
  })

  it('keeps the report out of announced patches, whoever acts', async () => {
    const { ctx, act, human, owner, changes, bundles } = await fixture(leaky(), [])
    const switched = await act('setPluginEnabled', { id: 'pkg-broken', on: false }, human(owner))
    expect(switched).toMatchObject({ ok: true })
    ctx.emit('plugin-manager/changed', { reason: 'plugin' })
    await settle()
    expect(JSON.stringify([switched, changes])).not.toContain('profile/x')
    changes.length = 0
    Object.assign(bundles[0]!, { enabled: true })
    ctx.emit('plugin-manager/changed', { reason: 'plugin' })
    await settle()
    expect(changes.at(-1)?.patches).toContainEqual(expect.objectContaining({ kind: 'plugin', op: 'put', id: 'pkg-broken' }))
    expect(JSON.stringify(changes)).not.toContain('profile/x')
  })

  it('shortens a Windows home directory written with either separator', async () => {
    vi.stubEnv('HOME', 'C:\\Users\\ada')
    vi.stubEnv('USERPROFILE', 'C:\\Users\\ada')
    const { domain, human, owner } = await fixture([{
      name: 'pkg-broken', installed: true, enabled: true,
      error: { code: 'operation-error', diagnostic: 'C:\\Users\\ada\\x failed at file:///C:/Users/ada/x' },
    }], [])
    expect(domain.get('plugin', EntityId('pkg-broken'), human(owner))).toMatchObject({ errorDetail: '~\\x failed at file:///~/x' })
    vi.unstubAllEnvs()
  })

  it('leaves paths as they are when the home directory is the root', async () => {
    vi.stubEnv('HOME', '/')
    vi.stubEnv('USERPROFILE', '/')
    const { domain, human, owner } = await fixture(
      [{ name: 'pkg-broken', installed: true, enabled: true, error: { code: 'operation-error', diagnostic: '/srv/x failed' } }], [])
    expect(domain.get('plugin', EntityId('pkg-broken'), human(owner))).toMatchObject({ errorDetail: '/srv/x failed' })
    vi.unstubAllEnvs()
    expect(shownDetail('C:\\Program Files\\Orsus\\x failed', 'C:\\', 'win32')).toBe('C:\\Program Files\\Orsus\\x failed')
    expect(shownDetail(
      'c:\\users\\ada\\x failed at file:///c:/Users/Ada/x and C:\\Users\\adam\\keep',
      'C:\\Users\\ada\\',
      'win32',
    )).toBe('~\\x failed at file:///~/x and C:\\Users\\adam\\keep')
  })
})

describe('connector secrets', () => {
  const mask = '••••••'

  it('hides configured secrets in rows and tests the connection with the real command line', async () => {
    const { ctx, act, domain, human, owner } = await fixture(undefined, [
      { name: 'mail', oauth: false, state: { status: 'failed', lastError: 'refused https://ada:p-1@mail.example/' } },
    ])
    const admin = human(owner)
    ctx.provide('configEditor' as never, {
      entries: () => [{ options: {
        id: 'mcp-mail', name: '@moonweaveai/orsus-mcp-client',
        config: { transport: 'stdio', serverName: 'mail', command: 'mail-mcp', args: ['--api-key', 'k-2'] },
      } }],
      addEntry: vi.fn(async () => undefined),
      removeEntry: vi.fn(async () => undefined),
      describe: () => ({ profileOwned: true }),
    } as never)
    const testFn = vi.fn(async () => ({ ok: true, tools: [], protocolEra: '2025', durationMs: 1 }))
    Object.assign(ctx.get('mcpResources')!, { test: testFn })

    const row = domain.get('plugin', EntityId('mcp:mail'), admin)
    expect(row).toMatchObject({
      command: 'mail-mcp', args: ['--api-key', mask], desc: `mail-mcp --api-key ${mask}`,
      connNote: `refused https://ada:${mask}@mail.example/`,
    })
    expect(await act('testConnector', { id: 'mcp:mail', transport: 'stdio' }, admin)).toMatchObject({ ok: true })
    expect(testFn).toHaveBeenCalledWith(expect.objectContaining({ command: 'mail-mcp', args: ['--api-key', 'k-2'] }))
  })

  it.each([
    [
      'stdio',
      { id: 'mcp:mail', target: 'mail-mcp', args: ['--api-key', 'arg-s3cret'], env: { MAIL_TOKEN: 'env-s3cret' } },
      { command: 'mail-mcp', args: ['--api-key', 'arg-s3cret'], env: { MAIL_TOKEN: 'env-s3cret' } },
    ],
    [
      'http',
      { id: 'mcp:mail', target: 'https://ada:url-s3cret@mail.example/mcp', headers: { Authorization: 'Bearer header-s3cret' } },
      { url: 'https://ada:url-s3cret@mail.example/mcp', headers: { Authorization: 'Bearer header-s3cret' } },
    ],
  ])('keeps the secrets of a waiting %s connector test out of storage, then tests with them', async (_transport, input, config) => {
    const media = new MemoryStorageMedia()
    const host = await setup({ media, servers: [] })
    hosts.push(host)
    const { ctx, act, agent, human, owner, inbox, domain } = host
    const testFn = vi.fn(async () => ({ ok: true, tools: [], protocolEra: '2025', durationMs: 1 }))
    Object.assign(ctx.get('mcpResources')!, { test: testFn })

    expect(await act('testConnector', input, agent('ask'))).toMatchObject({ ok: false, status: 'pending' })
    expect(testFn).not.toHaveBeenCalled()
    const item = inbox.items.at(-1)!
    const stored = JSON.stringify(media.records('workspace_domain', 'pending'))
    for (const shown of [stored, item.toolCall!.arguments]) {
      expect(shown).toContain(mask)
      expect(shown).not.toContain('s3cret')
    }

    const decision = { verdict: 'approved' as const, by: { kind: 'human' as const, principal: owner }, at: 2 }
    inbox.items[inbox.items.length - 1] = { ...item, state: 'approved', decision }
    expect(await domain.settlePending(item.id, human(owner))).toMatchObject({ ok: true })
    expect(testFn).toHaveBeenCalledWith(expect.objectContaining(config))
  })

  it.each([
    ['installPlugin', { id: 'mcp:copy', target: 'mail-mcp', args: ['--api-key', mask] }],
    ['testConnector', { id: 'mcp:copy', target: `mail-mcp --api-key ${mask}` }],
    ['importMcpServersJson', { json: `{"mcpServers":{"copy":{"command":"mail-mcp","args":["--api-key","${mask}"]}}}` }],
    ['installExtensionFromSource', { source: `https://ada:${mask}@git.example/kit` }],
  ])('%s refuses a copied placeholder instead of saving it', async (action, input) => {
    const { act, human, owner } = await fixture(catalog(), servers())
    expect(await act(action, input, human(owner))).toMatchObject({ ok: false, reason: { key: 'extension.hidden-value' } })
  })
})

describe('MCP connector lifecycle reliability (M1-M4)', () => {
  it('resolves include:mcp-<server> entry ids when toggling MCP connectors (M3)', async () => {
    const host = await setup({
      servers: [{ name: 'linear', oauth: true, state: { status: 'connected' } }],
      runtimePlugins: [{
        entryId: 'include:mcp-linear' as never,
        moduleName: '@moonweaveai/orsus-mcp-client',
        enabled: true,
        fiberPhase: 'active',
        patchId: 'mcp-linear',
      }],
      beforePlugin: (ctx) => {
        ctx.provide('configEditor' as never, {
          entries: () => [{
            options: {
              id: 'mcp-linear',
              name: '@moonweaveai/orsus-mcp-client',
              config: { serverName: 'linear', transport: 'streamable-http', url: 'https://mcp.linear.app/mcp' },
            },
          }],
          addEntry: vi.fn(),
          removeEntry: vi.fn(),
        } as never)
      },
    })
    hosts.push(host)
    await settle()
    const { act, human, owner, manager, domain } = host
    expect(await act('setPluginEnabled', { id: 'mcp:linear', on: false }, human(owner))).toMatchObject({ ok: true })
    expect(manager.setPluginEnabled).toHaveBeenCalledWith('include:mcp-linear', false)
    expect(domain.get('plugin', EntityId('mcp:linear'), human(owner))).toMatchObject({ on: false })
  })

  it('updates config via editor.edit and re-enables when re-installing an existing disabled MCP connector (M1)', async () => {
    const entries: Array<{ options: { id: string; name: string; disabled?: boolean; config?: Record<string, unknown> } }> = [{
      options: {
        id: 'mcp-linear',
        name: '@moonweaveai/orsus-mcp-client',
        disabled: true,
        config: { serverName: 'linear', transport: 'streamable-http', url: 'https://old.linear.app/mcp' },
      },
    }]
    const edit = vi.fn(async (
      entry: { options: { id: string; name: string; disabled?: boolean; config?: Record<string, unknown> } },
      change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>,
    ) => {
      entry.options.config = change(entry.options.config ?? {}, {})
      entry.options.disabled = false
    })
    const host = await setup({
      servers: [],
      runtimePlugins: [{
        entryId: 'include:mcp-linear' as never,
        moduleName: '@moonweaveai/orsus-mcp-client',
        enabled: false,
        fiberPhase: null,
        patchId: 'mcp-linear',
      }],
      beforePlugin: (ctx) => {
        ctx.provide('configEditor' as never, {
          entries: () => entries,
          addEntry: vi.fn(),
          edit,
          removeEntry: vi.fn(),
          describe: () => ({ profileOwned: true }),
        } as never)
      },
    })
    hosts.push(host)
    await settle()
    const { act, human, owner, manager, domain } = host
    const reinstalled = await act('installPlugin', {
      id: 'mcp:linear',
      auth: 'apikey',
      transport: 'streamable-http',
      target: 'https://new.linear.app/mcp',
      headers: { Authorization: 'Bearer fresh-token' },
    }, human(owner))
    expect(reinstalled).toMatchObject({ ok: true, value: 'mcp:linear' })
    expect(manager.setPluginEnabled).toHaveBeenCalledWith('include:mcp-linear', true)
    expect(edit).toHaveBeenCalledOnce()
    expect(entries[0]?.options.config).toMatchObject({
      transport: 'streamable-http',
      serverName: 'linear',
      url: 'https://new.linear.app/mcp',
      headers: { Authorization: 'Bearer fresh-token' },
    })
    expect(domain.get('plugin', EntityId('mcp:linear'), human(owner))).toMatchObject({
      on: true,
      url: 'https://new.linear.app/mcp',
    })
  })

  it('reports truthful conn status for connecting, reconnecting, and inactive enabled connectors (M2)', async () => {
    const host = await setup({
      servers: [
        { name: 'booting', oauth: false, state: { status: 'connecting' } },
        { name: 'flapping', oauth: false, state: { status: 'reconnecting' } },
        { name: 'healthy', oauth: false, state: { status: 'connected' } },
      ],
    })
    hosts.push(host)
    const { act, human, owner, domain } = host
    const admin = human(owner)
    // Install a connector with no configEditor and no live tools runtime -> enabled in DB, no live runtime.
    await act('installPlugin', { id: 'mcp:unmounted', auth: 'oauth', target: 'https://dead.example/mcp' }, admin)

    expect(domain.get('plugin', EntityId('mcp:healthy'), admin)).toMatchObject({ conn: 'ok' })
    expect(domain.get('plugin', EntityId('mcp:booting'), admin)).toMatchObject({
      conn: 'error',
      connNote: expect.stringContaining('Connecting'),
    })
    expect(domain.get('plugin', EntityId('mcp:flapping'), admin)).toMatchObject({
      conn: 'error',
      connNote: expect.stringContaining('Reconnecting'),
    })
    expect(domain.get('plugin', EntityId('mcp:unmounted'), admin)).toMatchObject({
      on: true,
      conn: 'error',
      connNote: 'MCP server runtime is not active.',
    })
  })

  it('persists transport, args, cwd, category and ctx.credentials secrets across restart and removePlugin undo (M4)', async () => {
    const media = new MemoryStorageMedia()
    const records = new Map<string, { readonly kind: 'grant'; readonly payload: unknown }>()
    const fakeCredentials = {
      readRecord: vi.fn(async (key: string) => records.get(key)),
      modifyRecord: vi.fn(async (
        key: string,
        mutate: (cur: unknown) => Promise<{ readonly kind: 'grant'; readonly payload: unknown } | undefined>,
      ) => {
        const next = await mutate(records.get(key))
        if (next !== undefined) records.set(key, next)
        return next
      }),
      deleteRecord: vi.fn(async (key: string) => { records.delete(key) }),
    }
    const host1 = await setup({
      media,
      servers: [],
      beforePlugin: (ctx) => { ctx.provide('credentials' as never, fakeCredentials as never) },
    })
    hosts.push(host1)
    const admin1 = host1.human(host1.owner)
    await host1.act('installPlugin', {
      id: 'mcp:ops',
      auth: 'local',
      transport: 'stdio',
      target: 'npx',
      args: ['-y', '@acme/ops-mcp'],
      cwd: '/srv/ops',
      category: 'data-ops',
      env: { OPS_TOKEN: 'secret-ops-val' },
    }, admin1)
    expect(records.size).toBe(1)
    const [storedKey] = [...records.keys()]
    expect(storedKey).toMatch(/^mcp-connector\/[a-z][a-z0-9-]*$/)

    // Same-session removePlugin -> undo preserves transport, args, cwd, category, AND secrets.
    const removed = await host1.act('removePlugin', { id: 'mcp:ops' }, admin1)
    expect(removed).toMatchObject({ ok: true })
    expect(records.size).toBe(0)
    expect(await host1.undo(removed, admin1)).toMatchObject({ ok: true })
    expect(records.size).toBe(1)

    // Remount workspace-people cleanly from persisted SQLite + ctx.credentials to simulate Host restart.
    const peopleFiber = [...(host1.ctx.registry.get(peoplePlugin)?.fibers ?? [])][0]
    expect(peopleFiber).toBeDefined()
    await peopleFiber!.dispose()
    await host1.ctx.plugin(peoplePlugin, peoplePlugin.Config({ defaultAgentModel: 'mock/mock', defaultAutonomy: 'auto' }))

    const testFn = vi.fn(async () => ({ ok: true, tools: [], durationMs: 2 }))
    Object.assign(host1.ctx.get('mcpResources')!, { test: testFn })
    expect(host1.domain.get('plugin', EntityId('mcp:ops'), admin1)).toMatchObject({
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@acme/ops-mcp'],
      cwd: '/srv/ops',
      category: 'data-ops',
      envKeys: ['OPS_TOKEN'],
    })
    expect(await host1.act('testConnector', { id: 'mcp:ops' }, admin1)).toMatchObject({ ok: true })
    expect(testFn).toHaveBeenCalledWith(expect.objectContaining({
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@acme/ops-mcp'],
      cwd: '/srv/ops',
      env: { OPS_TOKEN: 'secret-ops-val' },
    }))
  })

  it('dynamically mounts @moonweaveai/orsus-mcp-client on ctx.root when configEditor is absent and disposes on disable/remove (M4)', async () => {
    const disposeSpy = vi.fn(async () => true)
    const host = await setup({
      servers: [],
      beforePlugin: (ctx) => {
        ctx.root.provide('tools' as never, {
          register: vi.fn(() => () => undefined),
          schemas: () => [],
          get: () => undefined,
          attestedEffect: () => undefined,
        } as never)
      },
    })
    hosts.push(host)
    const pluginSpy = vi.spyOn(host.ctx.root, 'plugin').mockResolvedValue({ dispose: disposeSpy } as never)
    const admin = host.human(host.owner)

    const installed = await host.act('installPlugin', {
      id: 'mcp:devsrv',
      auth: 'apikey',
      transport: 'streamable-http',
      target: 'https://dev.example/mcp',
    }, admin)
    expect(installed).toMatchObject({ ok: true, value: 'mcp:devsrv' })
    expect(pluginSpy).toHaveBeenCalledTimes(1)
    expect(pluginSpy.mock.calls[0]?.[1]).toMatchObject({
      transport: 'streamable-http',
      serverName: 'devsrv',
      url: 'https://dev.example/mcp',
    })
    expect(host.domain.get('plugin', EntityId('mcp:devsrv'), admin)).toMatchObject({ on: true, conn: 'ok' })

    // Disabling disposes the dynamic fiber cleanly.
    expect(await host.act('setPluginEnabled', { id: 'mcp:devsrv', on: false }, admin)).toMatchObject({ ok: true })
    expect(disposeSpy).toHaveBeenCalledTimes(1)

    // Re-enabling mounts a fresh dynamic fiber from persisted connector_config.
    expect(await host.act('setPluginEnabled', { id: 'mcp:devsrv', on: true }, admin)).toMatchObject({ ok: true })
    expect(pluginSpy).toHaveBeenCalledTimes(2)

    // Removing disposes the dynamic fiber again.
    expect(await host.act('removePlugin', { id: 'mcp:devsrv' }, admin)).toMatchObject({ ok: true })
    expect(disposeSpy).toHaveBeenCalledTimes(2)
  })
})
