/** Resident change announcements, charter backfill failures, and runtime plugin discovery fallbacks. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain'
import { backfillLegacyResidentPermissions } from '../src/charterAutonomy.ts'
import { approverPrincipalFor, configuredResidentPresetId } from '../src/support.ts'
import { setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.ctx.fiber.dispose()
})
async function fixture(options: Parameters<typeof setup>[0] = {}) {
  const host = await setup(options)
  hosts.push(host)
  return host
}

/** Storage transactions that a test can hold or fail, installed before the plugin opens its domain. */
function interceptTransactions(ctx: Context) {
  const control: { hold?: Promise<void>; failWith?: Error } = {}
  const open = ctx.storageDomain.open.bind(ctx.storageDomain)
  vi.spyOn(ctx.storageDomain, 'open').mockImplementation(async (spec) => {
    const domain = await open(spec)
    const transaction = domain.transaction.bind(domain)
    vi.spyOn(domain, 'transaction').mockImplementation(async (work) => {
      if (control.hold !== undefined) {
        await control.hold
        if (control.failWith !== undefined) throw control.failWith
        return undefined
      }
      if (control.failWith !== undefined) throw control.failWith
      return transaction(work)
    })
    return domain
  })
  return control
}

const settle = () => new Promise(resolve => setTimeout(resolve, 10))

describe('resident change announcements', () => {
  it('warns and keeps running when announcing a resident update fails', async () => {
    let control!: ReturnType<typeof interceptTransactions>
    const { ctx, residents, emitResidentChange, changes } = await fixture({
      beforePlugin: (host) => { control = interceptTransactions(host) },
    })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    const before = changes.length
    control.failWith = new Error('storage down')
    emitResidentChange('activated', residents.get('ask')!)
    await settle()
    expect(warn).toHaveBeenCalledWith('Failed to announce resident person update', { residentId: 'ask', error: control.failWith })
    expect(changes).toHaveLength(before)
  })

  it.each([
    ['the write completes', undefined],
    ['the write fails', new Error('domain closed')],
  ])('announces and warns of nothing when the plugin stops before %s', async (_label, failure) => {
    let control!: ReturnType<typeof interceptTransactions>
    const { ctx, residents, emitResidentChange, changes } = await fixture({
      beforePlugin: (host) => { control = interceptTransactions(host) },
    })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    const before = changes.length
    let release!: () => void
    control.hold = new Promise<void>((resolve) => { release = resolve })
    if (failure !== undefined) control.failWith = failure
    emitResidentChange('activated', residents.get('ask')!)
    await ctx.fiber.dispose()
    release()
    await settle()
    expect(changes).toHaveLength(before)
    expect(warn).not.toHaveBeenCalled()
  })

  it('runs without a resident change feed', async () => {
    const { domain, human, owner } = await fixture({ residentChangeFeed: false })
    expect(domain.get('person', EntityId('ask'), human(owner))).toMatchObject({ kind: 'agent', status: 'active' })
  })
})

describe('legacy resident permission backfill', () => {
  it('logs the refusal and continues when a charter amendment fails', async () => {
    const { ctx, resident, amendCharter, inbox, owner } = await fixture()
    const legacy = resident('legacy', 'Legacy')
    legacy.charter.capabilities = { model: 'mock/mock', systemPrompt: '', skills: [], mcpServers: [], plugins: [], pluginPermissions: {} }
    // First pass posts the digest-bound approval draft; approve it before verifying refusal logging.
    await expect(backfillLegacyResidentPermissions(ctx)).resolves.toBe(0)
    const draft = inbox.list(owner, 'resident-lifecycle', {}).items
      .find(entry => entry.basis.trigger?.startsWith(`resident:update:legacy:${legacy.charterRevision}:`))
    expect(draft?.basis.trigger).toMatch(/^resident:update:legacy:\d+:[0-9a-f]{64}$/)
    await inbox.decide(draft!.id, 'approved', { kind: 'human', principal: owner })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    const refusal = new Error('revision conflict')
    amendCharter.mockRejectedValueOnce(refusal)
    await expect(backfillLegacyResidentPermissions(ctx)).resolves.toBe(0)
    expect(warn).toHaveBeenCalledWith('Failed to backfill legacy resident permissions', { residentId: 'legacy', error: refusal })
  })
})

describe('runtime plugin discovery', () => {
  const toolRegistry = (extra: object) => ({
    schemas: () => [
      { name: 'terminal_ping', description: 'Ping the terminal' },
      { name: 'terminal.silent' },
      { name: 'unregistered' },
      { name: 'unattested' },
      { name: 'intrinsic_tool' },
      { name: 'orphan' },
      { description: 'nameless' },
      null,
    ],
    ...extra,
  })
  const defs: Record<string, object | undefined> = {
    terminal_ping: { id: 1 }, 'terminal.silent': { id: 2 }, unattested: { id: 3 }, intrinsic_tool: { id: 4 }, orphan: { id: 5 },
  }
  const attestations: Record<number, unknown> = {
    1: { plugin: 'terminal', effect: 'read' },
    2: { plugin: 'terminal', effect: 'bogus' },
    3: undefined,
    4: { plugin: 'terminal', intrinsic: true },
    5: {},
  }
  const toolNames = (host: Host): string[] => {
    const row = host.domain.get('plugin', EntityId('terminal'), host.human(host.owner))!
    return (row['tools'] as { name: string }[]).map(tool => tool.name)
  }

  it('attributes registry tools to their plugin through the registry lookups', async () => {
    const host = await fixture({
      beforePlugin: (ctx) => {
        ctx.provide('tools' as never, toolRegistry({
          get: (name: string) => defs[name],
          attestedEffect: (def: { id: number }) => attestations[def.id],
        }) as never)
      },
    })
    const row = host.domain.get('plugin', EntityId('terminal'), host.human(host.owner))!
    expect(row['tools']).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'terminal_ping' }),
      expect.objectContaining({ name: 'terminal.silent' }),
    ]))
    expect(toolNames(host)).not.toContain('intrinsic_tool')
    expect(toolNames(host)).not.toContain('orphan')
  })

  it('falls back to schema names when the registry cannot attest tools', async () => {
    const host = await fixture({ beforePlugin: (ctx) => { ctx.provide('tools' as never, toolRegistry({}) as never) } })
    expect(toolNames(host)).toEqual(expect.arrayContaining(['terminal_ping', 'terminal.silent']))
  })

  it('reads the legacy plugin inventory when no plugin manager is mounted', async () => {
    const host = await fixture({
      bundles: [{ name: 'pkg-live', installed: true, enabled: true, rows: [{ rowId: 'e-live', moduleName: 'live-module' }] }],
      runtimePlugins: [{ entryId: 'e-live' as never, moduleName: 'live-module', enabled: true, fiberPhase: null as never, readOnlyReason: 'management-required' }],
    })
    expect(host.domain.get('plugin', EntityId('pkg-live'), host.human(host.owner))).toMatchObject({
      rows: [{ rowId: 'e-live', moduleName: 'live-module', entryId: 'e-live', enabled: true, readOnly: true }],
    })
    const row = host.domain.get('plugin', EntityId('pkg-live'), host.human(host.owner))!
    expect((row['rows'] as object[])[0]).not.toHaveProperty('fiberPhase')
  })

  it('lists inventory entries the plugin manager does not serve and skips malformed ones', async () => {
    const host = await fixture({
      beforePlugin: (ctx) => {
        ctx.provide('pluginInventory' as never, {
          list: () => Promise.resolve({
            entries: [
              null,
              { moduleName: 'no-entry-id' },
              { entryId: 'no-module' },
              { entryId: 'e-bare', moduleName: 'bare-module' },
              { entryId: 'e-meta', moduleName: 'meta-module', enabled: false, fiberPhase: 'active', meta: { title: 'Meta' } },
            ],
          }),
        } as never)
      },
    })
    expect(host.domain.query('plugin', {}, host.human(host.owner)).items.map(row => row.id)).not.toContain('e-bare')
  })

  it('reports the sign-in callback of the bound web server, or the loopback default when it is not listening', async () => {
    const callbackOf = async (webServer: object | undefined): Promise<unknown> => {
      const entries: object[] = []
      const addEntry = vi.fn((row: { id: string; name: string; config?: Record<string, unknown> }) => {
        entries.push({ options: { id: row.id, name: row.name, config: row.config } })
        return Promise.resolve()
      })
      const configEditor = { entries: () => entries, addEntry, removeEntry: vi.fn(), describe: () => ({ profileOwned: true }) }
      const host = await fixture({
        servers: [],
        beforePlugin: (ctx) => {
          ctx.provide('configEditor' as never, configEditor as never)
          if (webServer !== undefined) ctx.provide('webServer' as never, webServer as never)
        },
      })
      const result = await host.act('installPlugin', { id: 'mcp:linear', auth: 'oauth', target: 'https://mcp.linear.app' }, host.human(host.owner))
      expect(result).toMatchObject({ ok: true })
      return (addEntry.mock.lastCall?.[0].config as { oauth: { redirectUrl: string } }).oauth.redirectUrl
    }
    await expect(callbackOf({ getOrigin: () => 'http://localhost:4000' })).resolves.toBe('http://localhost:4000/api/mcp.oauth-callback')
    await expect(callbackOf({ getOrigin: () => { throw new Error('not listening') } })).resolves.toBe('http://127.0.0.1:3080/api/mcp.oauth-callback')
    await expect(callbackOf({ getOrigin: 'not a function' })).resolves.toBe('http://127.0.0.1:3080/api/mcp.oauth-callback')
  })
})

describe('lookups that people and agents rely on', () => {
  it('finds a member by the name a person types, and nothing for a stranger', async () => {
    const { domain, human, owner, member } = await fixture()
    expect(domain.resolveEntityRef('person', 'Bo', human(owner))).toMatchObject({ status: 'exact', id: member })
    expect(domain.resolveEntityRef('person', 'Nobody Here', human(owner))).toMatchObject({ status: 'none' })
  })

  it('takes the preset of new Residents from the enabled controller entry, else the built-in one', () => {
    const controller = '@moonweaveai/orsus-experimental-resident-profile-controller'
    const preset = (loader: unknown) => configuredResidentPresetId({ get: () => loader } as never)
    const entry = (config: unknown, name = controller, disabled = false) => ({ disabled, options: { name, config } })
    const configured = { agentDefaults: { presetId: ' custom ' } }
    expect(preset({ entries: () => [entry(configured)] })).toBe('custom')
    for (const loader of [undefined, null, {}, { entries: 'none' }]) expect(preset(loader)).toBe('resident')
    for (const ignored of [
      entry(configured, controller, true), entry(configured, 'another-plugin'), { disabled: false }, entry(null), entry({}),
      entry({ agentDefaults: null }), entry({ agentDefaults: {} }), entry({ agentDefaults: { presetId: 5 } }),
      entry({ agentDefaults: { presetId: '  ' } }),
    ]) {
      expect(preset({ entries: () => [ignored] })).toBe('resident')
    }
  })

  it('records an agent change under the owner, else an admin, else nobody', () => {
    const approver = (roles: readonly string[], kind: 'agent' | 'human' = 'agent') => approverPrincipalFor({ ctx: { spaceRegistry: {
      listMembers: () => roles.map(role => ({ principalId: `the-${role}`, role, status: 'active' })),
    } } } as never, { kind, id: 'actor', spaceId: 'space' })
    expect(approver(['admin', 'owner'])).toBe('the-owner')
    expect(approver(['member', 'admin'])).toBe('the-admin')
    expect(approver(['member'])).toBeUndefined()
    expect(approver(['owner'], 'human')).toBe('actor')
  })

  it('records an agent change under the member its Session works for, never the owner in their place', () => {
    const approver = (forMember: string) => approverPrincipalFor({ ctx: { spaceRegistry: {
      listMembers: () => [
        { principalId: 'the-owner', role: 'owner', status: 'active' },
        { principalId: 'the-member', role: 'member', status: 'active' },
        { principalId: 'the-guest', role: 'guest', status: 'active' },
      ],
    } } } as never, { kind: 'agent', id: 'actor', spaceId: 'space', forMember })
    expect(approver('the-owner')).toBe('the-owner')
    expect(approver('the-member')).toBe('the-member')
    expect(approver('the-guest')).toBe('the-guest')
  })

  it('lists a configured connector under its server name, else the name in its entry id, and skips one with neither', async () => {
    const mcp = (id: string, config?: Record<string, unknown>) => ({
      options: { id, name: '@moonweaveai/orsus-mcp-client', ...config === undefined ? {} : { config } },
    })
    const host = await fixture({
      servers: [],
      beforePlugin: (ctx) => {
        ctx.provide('configEditor' as never, {
          entries: () => [mcp('first', { serverName: 'alpha' }), mcp('mcp-notes', { serverName: '' }), mcp('unnamed')],
          addEntry: vi.fn(), removeEntry: vi.fn(),
        } as never)
      },
    })
    const ids = host.domain.query('plugin', {}, host.human(host.owner)).items.map(item => String(item.id))
    expect(ids.filter(id => id.startsWith('mcp:')).toSorted()).toEqual(['mcp:alpha', 'mcp:notes'])
  })
})
