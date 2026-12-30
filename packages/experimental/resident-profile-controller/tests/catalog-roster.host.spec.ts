/** Catalog classification and roster visibility over minimal Host doubles. */

import { describe, expect, it } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import { Config } from '../src/config.ts'
import { configuredMcpServers, KNOWN_AGENT_CAPABILITY_PLUGINS, readPluginCatalog } from '../src/plugin-catalog.ts'
import { dailySpend, visibleRoles } from '../src/roster.ts'
import { KeyedSerializer } from '../src/keyed-serializer.ts'

const context = (services: Record<string, unknown>) => ({ get: (name: string) => services[name] }) as Partial<Context> as Context

describe('plugin catalog classification', () => {
  const tools: Record<string, { plugin: string; effect: 'read' | 'write' | 'varies'; intrinsic: boolean } | undefined> = {
    view: { plugin: 'preset/editor', effect: 'varies', intrinsic: false },
    search: { plugin: 'preset/search', effect: 'read', intrinsic: false },
    remote: { plugin: 'mcp:search', effect: 'write', intrinsic: false },
    own: { plugin: 'preset/own', effect: 'read', intrinsic: true },
  }
  const services = (rows: readonly { moduleName: string; enabled: boolean }[], broken?: string) => ({
    agentPresets: {
      compositionInventory: () => Promise.resolve([{ id: 'resident', rows, ...broken === undefined ? {} : { broken } }]),
      acquireScope: () => Promise.resolve({ key: Symbol('scope'), [Symbol.asyncDispose]: () => Promise.resolve() }),
    },
    tools: {
      schemas: () => ['view', 'search', 'remote', 'own', 'gone'].map(name => ({ name })),
      get: (name: string) => name === 'gone' ? undefined : { name },
      attestedEffect: (definition: { name: string }) => tools[definition.name],
    },
    loader: {
      entries: () => [
        { disabled: true, options: { name: '@moonweaveai/orsus-mcp-client', config: { serverName: 'off' } } },
        { disabled: false, options: { name: 'another', config: { serverName: 'no' } } },
        { disabled: false, options: { name: '@moonweaveai/orsus-mcp-client', config: null } },
        { disabled: false, options: { name: '@moonweaveai/orsus-mcp-client', config: { serverName: '' } } },
        { disabled: false, options: { name: '@moonweaveai/orsus-mcp-client', config: { serverName: 7 } } },
        { disabled: false, options: { name: '@moonweaveai/orsus-mcp-client', config: { serverName: 'linear' } } },
        { disabled: false, options: { name: '@moonweaveai/orsus-mcp-client', config: { serverName: 'search' } } },
      ],
    },
  })

  it('classifies preset tools and names unconnected servers and toolless modules', async () => {
    const rows = ['preset/editor', 'preset/search', 'preset/own', 'preset/support', 'preset/silent']
      .map(moduleName => ({ moduleName, enabled: true }))
    const catalog = await readPluginCatalog(
      context(services([...rows, { moduleName: 'preset/disabled', enabled: false }])), 'resident', ['preset/support'])
    expect(catalog.plugins.map(plugin => [plugin.id, plugin.kind, plugin.permissions])).toEqual([
      ['mcp:search', 'mcp', ['ask', 'write']],
      ['preset/editor', 'preset', ['read', 'ask', 'write']],
      ['preset/search', 'preset', ['read']],
    ])
    expect(catalog.unavailable).toEqual([
      { id: 'mcp:linear', kind: 'mcp', reason: 'mcp-not-connected' },
      { id: 'preset/silent', kind: 'preset', reason: 'no-attested-tools' },
    ])
  })

  it('carries the package title for a toolless module only when the host has a base URL and the package declares one', async () => {
    const rows = [{ moduleName: 'preset/silent', enabled: true }, { moduleName: 'preset/plain', enabled: true }]
    const metaOf = (module: string, base: string) => module === 'preset/silent' ? { title: { en: `Silent ${base}` } } : undefined
    const withMeta = { ...services(rows), pluginPackages: { metaOf } }
    const hosted = { get: (name: string) => (withMeta as Record<string, unknown>)[name], baseUrl: 'file:///host/' }
    const titled = await readPluginCatalog(hosted as Partial<Context> as Context, 'resident', [])
    expect(titled.unavailable.filter(item => item.kind === 'preset')).toEqual([
      { id: 'preset/plain', kind: 'preset', reason: 'no-attested-tools' },
      { id: 'preset/silent', kind: 'preset', reason: 'no-attested-tools', title: { en: 'Silent file:///host/' } },
    ])
    const untitled = await readPluginCatalog(context(withMeta), 'resident', [])
    expect(untitled.unavailable.filter(item => item.kind === 'preset').every(item => !('title' in item))).toBe(true)
  })

  it('carries the package description of an offered plugin only when the host has a base URL and the package declares one', async () => {
    const rows = ['preset/editor', 'preset/search'].map(moduleName => ({ moduleName, enabled: true }))
    const metaOf = (module: string, base: string) => module === 'preset/editor' ? { description: { en: `Edits ${base}` } } : undefined
    const withMeta = { ...services(rows), pluginPackages: { metaOf } }
    const hosted = { get: (name: string) => (withMeta as Record<string, unknown>)[name], baseUrl: 'file:///host/' }
    const catalog = await readPluginCatalog(hosted as Partial<Context> as Context, 'resident', [])
    expect(catalog.plugins.map(plugin => [plugin.id, plugin.blurb])).toEqual([
      ['mcp:search', undefined],
      ['preset/editor', { en: 'Edits file:///host/' }],
      ['preset/search', undefined],
    ])
  })

  it('is unavailable without the preset registry, the tool registry, or a usable preset', async () => {
    const refusal = { code: 'resident-profile/agent-unavailable' }
    await expect(readPluginCatalog(context({}), 'resident', [])).rejects.toMatchObject(refusal)
    await expect(readPluginCatalog(context({ agentPresets: services([]).agentPresets }), 'resident', []))
      .rejects.toMatchObject(refusal)
    await expect(readPluginCatalog(context(services([], 'bad row')), 'resident', [])).rejects.toMatchObject(refusal)
  })

  it('merges global Host tools, pluginManager domain packs, and dynamic connectors from configEditor/workspacePeopleConnectors', async () => {
    const base = services([])
    const catalog = await readPluginCatalog(context({
      ...base,
      tools: {
        schemas: (scopeKey?: unknown) => scopeKey === undefined
          ? [{ name: 'global_pack_tool' }]
          : [{ name: 'view' }],
        get: (name: string) => ({ name }),
        attestedEffect: (definition: { name: string }) => definition.name === 'global_pack_tool'
          ? { plugin: '@moonweaveai/orsus-experimental-pack-science', effect: 'write', intrinsic: false }
          : tools[definition.name],
      },
      pluginManager: {
        listPluginTools: () => [
          { name: 'finance_fetch', plugin: '@moonweaveai/orsus-experimental-pack-finance', effect: 'read' },
        ],
      },
      workspacePeopleConnectors: () => new Set(['penpot']),
    }), 'resident', [])

    expect(KNOWN_AGENT_CAPABILITY_PLUGINS.has('@moonweaveai/orsus-experimental-pack-science')).toBe(true)
    expect(KNOWN_AGENT_CAPABILITY_PLUGINS.has('@moonweaveai/orsus-experimental-pack-finance')).toBe(true)
    expect(KNOWN_AGENT_CAPABILITY_PLUGINS.has('@moonweaveai/orsus-experimental-integrations')).toBe(true)
    expect(KNOWN_AGENT_CAPABILITY_PLUGINS.has('@moonweaveai/orsus-tool-workflow')).toBe(true)
    expect(Config({}).agentDefaults.supportPlugins).toEqual([
      '@moonweaveai/orsus-skill-filesystem',
      '@moonweaveai/orsus-agent-instructions',
      '@moonweaveai/orsus-time-context',
      '@moonweaveai/orsus-tool-jobs',
      '@moonweaveai/orsus-compaction-basic',
      '@moonweaveai/orsus-compaction-tool-result-pruner',
      '@moonweaveai/orsus-workflow-ptc',
    ])
    expect(catalog.plugins.map(p => p.id)).toContain('@moonweaveai/orsus-experimental-pack-science')
    expect(catalog.plugins.map(p => p.id)).toContain('@moonweaveai/orsus-experimental-pack-finance')
    expect(configuredMcpServers(context({
      workspacePeopleConnectors: () => new Set(['penpot']),
      mcpResources: { list: () => [{ name: 'github' }] },
    }))).toEqual(new Set(['penpot', 'github']))
  })
})

describe('roster reads', () => {
  const org = (owner: string) => ({
    isOwner: (principal: string) => principal === owner,
    circles: () => [{ id: 'c1', name: 'One' }],
    roles: () => [{ id: 'r1', name: 'Lead' }, { id: 'r2', name: 'Analyst' }, { id: 'r3', name: 'Past' }],
    assignments: (id: string) => id === 'r1' ? [{ member: { kind: 'human', principal: 'ana' } }]
      : id === 'r2' ? [{ member: { kind: 'agent', resident: 'bot' } }]
        : [{ member: { kind: 'agent', resident: 'bot' }, until: 1 }],
  })

  it('shows circles to the organization owner and to humans assigned in them', () => {
    const agent = { kind: 'agent' as const, resident: 'bot' as never }
    expect(visibleRoles(context({}), 'ana')(agent)).toEqual([])
    for (const viewer of ['boss', 'ana']) {
      expect(visibleRoles(context({ org: org('boss') }), viewer)(agent)).toEqual([
        { roleId: 'r2', role: 'Analyst', circleId: 'c1', circle: 'One' },
      ])
    }
    expect(visibleRoles(context({ org: org('boss') }), 'outsider')(agent)).toEqual([])
    expect(visibleRoles(context({ org: org('boss') }), 'ana')({ kind: 'human', principal: 'ana' })).toHaveLength(1)
  })

  it('reads spending and the effective daily limit from the data that exists', () => {
    const resident = (limit?: number) => ({
      id: 'bot', charter: { budget: limit === undefined ? {} : { dailyCostLimitUsd: limit } },
    }) as never
    const now = Date.now()
    const ledger = {
      accountFor: () => ({ id: 'a', daily: 2_000_000 }),
      entries: () => [
        { reason: 'model-usage', at: now - 5, costMicros: 500_000 },
        { reason: 'model-usage', at: now - 10_000_000, costMicros: 9 },
        { reason: 'model-usage', at: now + 10_000_000, costMicros: 9 },
        { reason: 'human-reset', at: now - 5, costMicros: 9 },
      ],
    }
    expect(dailySpend(context({}), resident(), 0)).toEqual({})
    expect(dailySpend(context({}), resident(3), 0)).toEqual({ dailyBudgetUsd: 3 })
    expect(dailySpend(context({ budget: ledger }), resident(), now - 1_000))
      .toEqual({ dailyBudgetUsd: 2, dailySpendUsd: 0.5 })
    expect(dailySpend(context({ budget: { accountFor: () => undefined } }), resident(), 0)).toEqual({})
  })
})

describe('keyed serialization', () => {
  it('orders one key, refuses outer work after close, and waits for admitted work', async () => {
    const queue = new KeyedSerializer()
    const gate = Promise.withResolvers<undefined>()
    const order: number[] = []
    const first = queue.run('k', async () => { await gate.promise; order.push(1) })
    const second = queue.run('k', async () => { order.push(2) })
    let closed = false
    const closing = queue.close().then(() => { closed = true })
    expect(() => { queue.assertOpen() }).toThrow()
    await Promise.resolve()
    expect(closed).toBe(false)
    gate.resolve(undefined)
    await Promise.all([first, second, closing])
    expect(order).toEqual([1, 2])
  })
})
