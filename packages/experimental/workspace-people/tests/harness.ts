/** In-memory host for the people kinds: real Space ledger, storage domain, organization registry, and workspace domain. */

import { vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain, type MemoryStorageMedia } from '@moonweaveai/orsus-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/orsus-space'
import * as memberPreferences from '@moonweaveai/orsus-member-preferences'
import { Config as OrgConfig, createOrgPlugin } from '@moonweaveai/orsus-experimental-org'
import type { HumanInboxItem, InboxApproverPolicy, InboxChangeListener, NewInboxItem } from '@moonweaveai/orsus-experimental-human-inbox/types'
import * as domainPlugin from '@moonweaveai/orsus-experimental-workspace-domain'
import type { ActResult, WorkspaceActor, WorkspaceChange } from '@moonweaveai/orsus-experimental-workspace-domain'
import type { AllowanceRecord } from '@moonweaveai/orsus-experimental-autonomy'
import type { BundleInfo, PluginInfo } from '@moonweaveai/orsus-plugin-manager'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import * as plugin from '../src/index.ts'

interface Capabilities {
  model: string
  systemPrompt: string
  skills: string[]
  mcpServers: string[]
  plugins: string[]
  pluginPermissions: Record<string, string>
}

function caps(model: string, pluginPermissions: Record<string, string>): Capabilities {
  return { model, systemPrompt: '', skills: [], mcpServers: [], plugins: Object.keys(pluginPermissions), pluginPermissions }
}

interface FakeResident {
  id: string
  name: string
  state: 'active' | 'archived'
  charterRevision: number
  charter: { personaPage: { spaceId: string; pageId: string }; autonomy: Record<string, number>; capabilities?: Capabilities }
}

class FakeInbox {
  readonly items: HumanInboxItem[] = []
  readonly listeners = new Set<InboxChangeListener>()
  post(item: NewInboxItem): Promise<HumanInboxItem> {
    const stored = { ...item, id: `item-${this.items.length + 1}`, state: 'open', createdAt: 1, basis: item.basis ?? {}, section: item.section ?? item.kind } as HumanInboxItem
    this.items.push(stored)
    for (const listener of this.listeners)  listener({ type: 'posted', item: stored } as never)
    return Promise.resolve(stored)
  }
  postSystemAlert(alert: { source: string; incidentId: string; to: readonly string[]; title: string; body: string }) {
    const item: HumanInboxItem = { ...alert, id: `alert-${this.items.length + 1}`, state: 'open', kind: 'alert' } as never
    this.items.push(item)
    return Promise.resolve({ item, created: true })
  }
  get(id: string): HumanInboxItem | undefined {
    return this.items.find(item => item.id === id)
  }
  list(principal: string, _section: string | undefined, page: { states?: readonly string[] }) {
    const wanted = (state: string): boolean => page.states === undefined || page.states.includes(state)
    const items = this.items.filter(item => (item.to ?? []).includes(principal as never) && wanted(item.state))
    return { items, total: items.length }
  }
  readonly auditLog = new Map<string, Array<{ action: string; actor?: unknown; at: number }>>()
  decide(id: string, decision: string, actor?: unknown) {
    const item = this.get(id) as { state: string }
    item.state = decision
    const rows = this.auditLog.get(id) ?? []
    rows.push({ action: decision, ...(actor === undefined ? {} : { actor }), at: 7 })
    this.auditLog.set(id, rows)
    return Promise.resolve(item)
  }
  audit(id: string): readonly { action: string; actor?: unknown; at: number }[] {
    if (this.get(id) === undefined) return []
    return this.auditLog.get(id) ?? [{ action: 'approved', at: 7 }]
  }
  readonly policies: InboxApproverPolicy[] = []
  registerApproverPolicy(policy: InboxApproverPolicy): () => void {
    this.policies.push(policy)
    return () => { this.policies.splice(this.policies.indexOf(policy), 1) }
  }
  onChange(listener: InboxChangeListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
}

/** A bundle row of the fake plugin manager. */
export type FakeBundle = Partial<BundleInfo> & { name: string }

/** An MCP server of the fake resource runtime. */
export interface FakeServer {
  name: string
  oauth: boolean
  state?: { status: string; lastError?: string; protocolVersion?: string }
  /** What `oauth().begin()` answers. */
  begin?: { status: 'authorized' } | { status: 'redirect'; authorizationUrl: string }
}

const fullBundle = (row: FakeBundle): BundleInfo => ({
  official: false, availability: 'profile', enabled: false, installed: false, optional: false, removable: true,
  rows: [], overrides: [], profileOverrides: [], ...row,
})

/** Host plus the members, agents, and fake lifecycle services the people tests need. */
export async function setup(options: {
  defaultAgentModel?: string
  bundles?: FakeBundle[]
  runtimePlugins?: PluginInfo[]
  servers?: FakeServer[]
  skills?: boolean
  /** Writes rows into the people domain before the plugin starts. */
  seed?: (domain: Domain<typeof plugin.peopleDomainSpec>) => Promise<void>
  /** Runs after the host services are provided and before the people plugin starts. */
  beforePlugin?: (ctx: Context) => void | Promise<void>
  /** Provides the resident registry without its change feed. Defaults to a registry that emits changes. */
  residentChangeFeed?: boolean
  /** Optional shared in-memory storage media for verifying persistence across restarts. */
  media?: MemoryStorageMedia
} = {}) {
  vi.useFakeTimers({ toFake: ['Date'] })
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx, options.media === undefined ? undefined : { media: options.media })
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(memberPreferences)
  const registry = ctx.spaceRegistry
  const record = registry.recordActivity.bind(registry)
  vi.spyOn(registry, 'recordActivity').mockImplementation((entry) => {
    vi.advanceTimersByTime(5)
    return record(entry)
  })
  const space = await registry.createSpace('Org')
  const owner = (await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')).principalId
  const admin = (await registry.inviteMember(space.id, owner, 'Ann', 'owner', 'password-ann')).principalId
  await registry.setRole(space.id, owner, admin, 'admin')
  const member = (await registry.inviteMember(space.id, owner, 'Bo', 'member', 'password-bo')).principalId
  const guest = (await registry.inviteMember(space.id, owner, 'Gus', 'guest', 'password-gus')).principalId
  const residents = new Map<string, FakeResident>()
  const resident = (id: string, name: string, level = 2, state: FakeResident['state'] = 'active'): FakeResident => {
    const row: FakeResident = {
      id, name, state, charterRevision: 1,
      charter: { personaPage: { spaceId: space.id, pageId: `page-${id}` }, autonomy: { 'write-domain': level, workforce: level }, capabilities: caps('mock/mock', { todo: 'write' }) },
    }
    residents.set(id, row)
    return row
  }
  resident('ask', 'Ask')
  resident('full', 'Full', 3)
  const clock = createFakeClock(new Date('2026-11-12T12:00:00.000Z'))
  const inbox = new FakeInbox()
  ctx.provide('humanInbox', inbox as never)
  // Stored residents are immutable snapshots, so readers get copies.
  const snapshot = (row: FakeResident | undefined) => row === undefined ? undefined : structuredClone(row)
  const residentListeners = new Set<(change: { readonly kind: string; readonly resident: FakeResident }) => void | Promise<void>>()
  const emitResidentChange = (
    kind: 'provisioned' | 'activated' | 'charter-amended' | 'archived' | 'reactivated',
    row: FakeResident,
  ) => {
    const view = snapshot(row)!
    for (const listener of residentListeners) void listener({ kind, resident: view })
  }
  const amendCharter = vi.fn((
    id: string,
    patch: { autonomy?: FakeResident['charter']['autonomy']; capabilities?: Capabilities; environment?: unknown },
    expectedRevision: number,
    _approval?: { readonly kind: 'human'; readonly principal: string; readonly at: Date; readonly requestId: string },
  ) => {
    const row = residents.get(id)!
    if (row.charterRevision !== expectedRevision) return Promise.reject(new Error('revision conflict'))
    if (patch.autonomy !== undefined) row.charter.autonomy = patch.autonomy
    if (patch.capabilities !== undefined) row.charter.capabilities = patch.capabilities
    if ('environment' in patch) {
      if (patch.environment === undefined) delete (row.charter as Record<string, unknown>)['environment']
      else (row.charter as Record<string, unknown>)['environment'] = patch.environment
    }
    row.charterRevision += 1
    emitResidentChange('charter-amended', row)
    return Promise.resolve(snapshot(row))
  })
  ctx.provide('residents', {
    get: (id: string) => snapshot(residents.get(id)),
    list: () => [...residents.values()].map(row => snapshot(row)),
    amendCharter,
    ...options.residentChangeFeed === false ? {} : {
      onChange: (listener: (change: { readonly kind: string; readonly resident: FakeResident }) => void | Promise<void>) => {
        residentListeners.add(listener)
        return () => { residentListeners.delete(listener) }
      },
    },
  } as never)
  ctx.provide('autonomyCaps', { capOf: () => undefined } as never)
  ctx.provide('residentControls', { isResidentFrozen: (id: string) => id === 'ask' && frozen.value } as never)
  const frozen = { value: false }
  const allowances = new Map<string, AllowanceRecord>()
  ctx.provide('autonomyAllowances', {
    get: (id: string) => allowances.get(id),
    list: () => [...allowances.values()],
    statusOf: (record: AllowanceRecord) => record.revokedAt === undefined ? 'active' : 'revoked',
    revoke: (id: string, by: string) => {
      const next = { ...allowances.get(id)!, revokedAt: 100, revokedBy: by }
      allowances.set(id, next)
      return Promise.resolve(next)
    },
  } as never)
  await ctx.plugin(createOrgPlugin({ clock }), OrgConfig({ ownerPrincipal: owner }))
  ctx.provide('verifiedSpaceMember', ((peer: { member?: unknown }) => peer.member) as never)
  const lifecycle = {
    create: vi.fn((request: {
      name: string
      model: string
      roleId?: string
      systemPrompt: string
      pluginPermissions: Record<string, string>
    }) => {
      const id = `agent-${residents.size + 1}`
      const row = resident(id, request.name)
      row.charter.capabilities = caps(request.model, request.pluginPermissions)
      return Promise.resolve({ residentId: id, personaPageId: row.charter.personaPage.pageId, revision: 1 })
    }),
    update: vi.fn((request: {
      residentId: string
      name?: string
      model?: string
      systemPrompt?: string
      pluginPermissions?: Record<string, string>
    }) => {
      const row = residents.get(request.residentId)!
      if (request.name !== undefined) row.name = request.name
      if (request.model !== undefined || request.systemPrompt !== undefined || request.pluginPermissions !== undefined) {
        const nextCaps = caps(
          request.model ?? row.charter.capabilities?.model ?? 'mock/mock',
          request.pluginPermissions ?? { ...row.charter.capabilities?.pluginPermissions },
        )
        nextCaps.systemPrompt = request.systemPrompt ?? row.charter.capabilities?.systemPrompt ?? ''
        row.charter.capabilities = nextCaps
      }
      row.charterRevision += 1
      return Promise.resolve({ residentId: row.id, revision: row.charterRevision })
    }),
    archive: vi.fn((id: string) => { residents.get(id)!.state = 'archived'; return Promise.resolve({ residentId: id, status: 'archived', revoked: [] }) }),
    restore: vi.fn((id: string) => { residents.get(id)!.state = 'active'; return Promise.resolve({ residentId: id, regrant: [] }) }),
  }
  let directGrantSeq = 0
  ctx.provide('agentManagement', {
    create: (_: unknown, request: Parameters<typeof lifecycle.create>[0]) => lifecycle.create(request),
    update: (_: unknown, request: Parameters<typeof lifecycle.update>[0]) => lifecycle.update(request),
    amendCharter: (
      caller: { readonly spaceId: string; readonly principalId: string },
      id: string,
      expectedRevision: number,
      patch: Parameters<typeof amendCharter>[1],
    ) => {
      directGrantSeq += 1
      return amendCharter(
        id,
        patch,
        expectedRevision,
        { kind: 'human', principal: caller.principalId, at: new Date(), requestId: `direct-human:${directGrantSeq}` },
      )
    },
    archive: (_: unknown, id: string) => lifecycle.archive(id),
    restore: (_: unknown, id: string) => lifecycle.restore(id),
  } as never)
  ctx.provide('agentLifecycle', {
    create: (_: unknown, request: Parameters<typeof lifecycle.create>[0]) => lifecycle.create(request),
    configure: (_: unknown, request: Parameters<typeof lifecycle.update>[0]) => lifecycle.update(request),
    retire: (_: unknown, id: string) => lifecycle.archive(id),
    restore: (_: unknown, id: string) => lifecycle.restore(id),
  } as never)
  const bundles = options.bundles ?? []
  const runtimePlugins = options.runtimePlugins ?? []
  const change = (result: object = {}) => Promise.resolve({ changed: true, application: 'applied', stage: 'enable', target: '', ...result })
  const manager = {
    listBundles: vi.fn(() => Promise.resolve(bundles.map(fullBundle))),
    listPluginTools: vi.fn(() => []),
    listPlugins: vi.fn(() => Promise.resolve(runtimePlugins.map(entry => ({ ...entry })))),
    inspect: vi.fn((): Promise<object> => Promise.resolve({ status: 'accepted', kind: 'registry', bundle: true, registry: 'npm' })),
    installBundle: vi.fn((spec: string, _options?: object): Promise<object> => {
      const row = bundles.find(item => item.name === spec)
      if (row !== undefined) Object.assign(row, { installed: true, enabled: true })
      return change({ stage: 'install' })
    }),
    removeBundle: vi.fn((name: string) => {
      const at = bundles.findIndex(item => item.name === name)
      if (at >= 0) bundles.splice(at, 1)
      return change({ stage: 'remove' })
    }),
    setBundleEnabled: vi.fn((name: string, enabled: boolean) => {
      Object.assign(bundles.find(item => item.name === name) ?? {}, { enabled })
      return change()
    }),
    setPluginEnabled: vi.fn((entryId: string, enabled: boolean) => {
      Object.assign(runtimePlugins.find(item => item.entryId === entryId) ?? {}, { enabled })
      return change()
    }),
  }
  if (options.bundles !== undefined || options.runtimePlugins !== undefined) ctx.provide('pluginManager', manager as never)
  const servers = options.servers ?? []
  const oauthOf = vi.fn((name: string) => ({ begin: () => Promise.resolve(servers.find(item => item.name === name)?.begin ?? { status: 'authorized' }) }))
  const reconnect = vi.fn(() => Promise.resolve())
  if (options.servers !== undefined) {
    ctx.provide('mcpResources', {
      list: () => servers.map(({ name, oauth, state }) => ({ name, oauth, ...state === undefined ? {} : { state } })),
      oauth: oauthOf, reconnect,
    } as never)
  }
  const registered = new Map<string, { name: string; description: string; content: string }>()
  if (options.skills === true) {
    ctx.provide('skills', {
      register: (skill: { name: string; description: string; content: string }) => {
        registered.set(skill.name, skill)
        return () => { registered.delete(skill.name) }
      },
    } as never)
  }
  if (options.seed !== undefined) {
    const seeding = await ctx.storageDomain.open(plugin.peopleDomainSpec)
    await options.seed(seeding)
    await seeding.close()
  }
  await ctx.plugin(domainPlugin, domainPlugin.Config({ approvalTtlMinutes: 60, activityPageSize: 50, activityScanLimit: 200 }))
  await options.beforePlugin?.(ctx)
  await ctx.plugin(plugin, plugin.Config({ defaultAgentModel: options.defaultAgentModel ?? 'mock/default' }))
  const changes: WorkspaceChange[] = []
  ctx.workspaceDomain.watch(change => changes.push(change))
  const human = (principal: string, spaceId = space.id): WorkspaceActor => ({ kind: 'human', id: principal, spaceId })
  const agent = (id: string): WorkspaceActor => ({ kind: 'agent', id, spaceId: space.id })
  /** Run an action; the organization clock moves first so consecutive assignments are ordered. */
  const act = async (name: string, input: unknown, actor: WorkspaceActor, force = false): Promise<ActResult> => {
    await clock.advance(10)
    return ctx.workspaceDomain.act(name, input, actor, { force })
  }
  const undo = async (result: ActResult, actor: WorkspaceActor) => {
    await clock.advance(10)
    if (!result.ok || result.undo === undefined) throw new Error('no undo')
    return ctx.workspaceDomain.undo(result.undo.id, actor)
  }
  return {
    ctx, registry, space, owner, allowances, admin, member, guest, residents, resident, lifecycle, amendCharter,
    emitResidentChange, frozen, changes, human, agent, act, undo, clock,
    domain: ctx.workspaceDomain, manager, bundles, servers, reconnect, oauthOf, inbox, registered,
  }
}

export type Host = Awaited<ReturnType<typeof setup>>
