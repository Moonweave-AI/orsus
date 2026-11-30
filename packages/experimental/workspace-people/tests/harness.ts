/** In-memory host for the people kinds: real Space ledger, storage domain, organization registry, and workspace domain. */

import { vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/dsh-space'
import * as memberPreferences from '@moonweaveai/dsh-member-preferences'
import { Config as OrgConfig, createOrgPlugin } from '@moonweaveai/dsh-experimental-org'
import type { HumanInboxItem, InboxChangeListener, NewInboxItem } from '@moonweaveai/dsh-experimental-human-inbox/types'
import * as domainPlugin from '@moonweaveai/dsh-experimental-workspace-domain'
import type { ActResult, WorkspaceActor, WorkspaceChange } from '@moonweaveai/dsh-experimental-workspace-domain'
import type { AllowanceRecord } from '@moonweaveai/dsh-experimental-autonomy'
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
    return Promise.resolve(stored)
  }
  onChange(listener: InboxChangeListener): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
}

/** Host plus the members, agents, and fake lifecycle services the people tests need. */
export async function setup(options: { defaultAgentModel?: string } = {}) {
  vi.useFakeTimers({ toFake: ['Date'] })
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx)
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
  ctx.provide('humanInbox', new FakeInbox() as never)
  // Stored residents are immutable snapshots, so readers get copies.
  const snapshot = (row: FakeResident | undefined) => row === undefined ? undefined : structuredClone(row)
  const amendCharter = vi.fn((id: string, patch: { autonomy?: FakeResident['charter']['autonomy'] }, expectedRevision: number) => {
    const row = residents.get(id)!
    if (row.charterRevision !== expectedRevision) return Promise.reject(new Error('revision conflict'))
    if (patch.autonomy !== undefined) row.charter.autonomy = patch.autonomy
    row.charterRevision += 1
    return Promise.resolve(snapshot(row))
  })
  ctx.provide('residents', {
    get: (id: string) => snapshot(residents.get(id)), list: () => [...residents.values()].map(row => snapshot(row)), amendCharter,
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
    update: vi.fn((request: { residentId: string; name?: string; model?: string; pluginPermissions?: Record<string, string> }) => {
      const row = residents.get(request.residentId)!
      if (request.name !== undefined) row.name = request.name
      if (request.model !== undefined) row.charter.capabilities = caps(request.model, { ...row.charter.capabilities?.pluginPermissions })
      if (request.pluginPermissions !== undefined) row.charter.capabilities = caps(row.charter.capabilities?.model ?? 'mock/mock', request.pluginPermissions)
      row.charterRevision += 1
      return Promise.resolve({ residentId: row.id, revision: row.charterRevision })
    }),
    archive: vi.fn((id: string) => { residents.get(id)!.state = 'archived'; return Promise.resolve({ residentId: id, status: 'archived', revoked: [] }) }),
    restore: vi.fn((id: string) => { residents.get(id)!.state = 'active'; return Promise.resolve({ residentId: id, regrant: [] }) }),
  }
  ctx.provide('agentManagement', {
    create: (_: unknown, request: Parameters<typeof lifecycle.create>[0]) => lifecycle.create(request),
    update: (_: unknown, request: Parameters<typeof lifecycle.update>[0]) => lifecycle.update(request),
    archive: (_: unknown, id: string) => lifecycle.archive(id),
    restore: (_: unknown, id: string) => lifecycle.restore(id),
  } as never)
  ctx.provide('agentLifecycle', {
    create: (_: unknown, request: Parameters<typeof lifecycle.create>[0]) => lifecycle.create(request),
    configure: (_: unknown, request: Parameters<typeof lifecycle.update>[0]) => lifecycle.update(request),
    retire: (_: unknown, id: string) => lifecycle.archive(id),
    restore: (_: unknown, id: string) => lifecycle.restore(id),
  } as never)
  await ctx.plugin(domainPlugin, domainPlugin.Config({ approvalTtlMinutes: 60, activityPageSize: 50, activityScanLimit: 200 }))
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
    ctx, registry, space, owner, allowances, admin, member, guest, residents, resident, lifecycle, amendCharter, frozen, changes,
    human, agent, act, undo, clock,
    domain: ctx.workspaceDomain,
  }
}

export type Host = Awaited<ReturnType<typeof setup>>
