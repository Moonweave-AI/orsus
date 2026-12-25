/** In-memory host for knowledge tests: the real Space ledger, workspace domain, and knowledge kinds over a temporary directory. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/orsus-space'
import * as domainPlugin from '@moonweaveai/orsus-experimental-workspace-domain'
import type { ActResult, WorkspaceActor, WorkspaceChange } from '@moonweaveai/orsus-experimental-workspace-domain'
import * as plugin from '../src/index.ts'
import type { workspaceKnowledgeSpec } from '../src/schema.ts'

/** Inbox that stores posted items so approval tests can settle them. */
class FakeInbox {
  readonly items: Record<string, unknown>[] = []
  readonly listeners = new Set<(change: { type: string; item: Record<string, unknown> }) => void>()

  post(item: Record<string, unknown>): Promise<Record<string, unknown>> {
    const stored = { ...item, id: `item-${this.items.length + 1}`, state: 'open', createdAt: 1, basis: item.basis ?? {}, section: item.section ?? item.kind }
    this.items.push(stored)
    return Promise.resolve(stored)
  }

  list(principal: string, section: string, page: { limit: number }): { items: Record<string, unknown>[]; total: number } {
    const items = this.items.filter(item => item.section === section && (item.to as string[] | undefined)?.includes(principal) === true)
    return { items: items.slice(0, page.limit), total: items.length }
  }

  expireRetiredRequests(prefix: string): Promise<void> {
    this.items.forEach((item, index) => {
      const trigger = (item.basis as { trigger?: string }).trigger
      if (item.state === 'open' && trigger?.startsWith(prefix) === true) this.items[index] = { ...item, state: 'expired' }
    })
    return Promise.resolve()
  }

  onChange(listener: (change: { type: string; item: Record<string, unknown> }) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  registerApproverPolicy(): () => void {
    return () => {}
  }

  settle(index: number, state: string, principal: string): void {
    const item = { ...this.items[index]!, state, decision: { verdict: state === 'approved' ? 'approved' : 'rejected', by: { kind: 'human', principal }, at: 2 } }
    this.items[index] = item
    for (const listener of this.listeners) listener({ type: 'decided', item })
  }
}

/**
 * Host with a mounted directory and the people most tests need.
 * @param seed - writes what an earlier Host left, before the knowledge plugin mounts.
 */
export async function setup(seed?: (ctx: Context, at: { readonly spaceId: string; readonly directory: string }) => Promise<void>) {
  vi.useFakeTimers({ toFake: ['Date'] })
  const directory = await mkdtemp(join(tmpdir(), 'orsus-knowledge-'))
  const ctx = new Context()
  await mountMemoryStorageDomain(ctx)
  await ctx.plugin(SpaceRegistry)
  const registry = ctx.spaceRegistry
  const record = registry.recordActivity.bind(registry)
  vi.spyOn(registry, 'recordActivity').mockImplementation((entry) => {
    vi.advanceTimersByTime(5)
    return record(entry)
  })
  const space = await registry.createSpace('Org', 'ws-1')
  const bare = await registry.createSpace('Bare')
  const owner = (await registry.inviteMember(space.id, null, 'Ada', 'owner', 'password-ada')).principalId
  const member = (await registry.inviteMember(space.id, owner, 'Bo', 'member', 'password-bo')).principalId
  const guest = (await registry.inviteMember(space.id, owner, 'Gus', 'guest', 'password-gus')).principalId
  const bareOwner = (await registry.inviteMember(bare.id, null, 'Bea', 'owner', 'password-bea')).principalId
  const inbox = new FakeInbox()
  const residents = new Map<string, unknown>()
  residents.set('full', { state: 'active', charter: { personaPage: { spaceId: space.id }, autonomy: { 'write-domain': 3 } } })
  residents.set('ask', { state: 'active', charter: { personaPage: { spaceId: space.id }, autonomy: { 'write-domain': 2 } } })
  ctx.provide('humanInbox', inbox as never)
  ctx.provide('residents', { get: (id: string) => residents.get(id) } as never)
  ctx.provide('workspaceRegistry', { get: (id: string) => id === 'ws-1' ? { path: directory } : undefined } as never)
  await ctx.plugin(domainPlugin, domainPlugin.Config({ approvalTtlMinutes: 60, activityPageSize: 50, activityScanLimit: 200 }))
  let knowledge: Awaited<ReturnType<typeof ctx.storageDomain.open<typeof workspaceKnowledgeSpec>>> | undefined
  const open = ctx.storageDomain.open.bind(ctx.storageDomain)
  vi.spyOn(ctx.storageDomain, 'open').mockImplementation(async (spec: Parameters<typeof open>[0]) => {
    const opened = await open(spec)
    if (spec.name === 'workspace_knowledge') knowledge = opened
    return opened
  })
  await seed?.(ctx, { spaceId: space.id, directory })
  await ctx.plugin(plugin, plugin.Config({ maxInlineBytes: 64, fileScanLimit: 50, trashDirectory: '.orsus-trash' }))
  const domain = ctx.workspaceDomain
  const changes: WorkspaceChange[] = []
  domain.watch(change => changes.push(change))
  const human = (principal: string, spaceId = space.id): WorkspaceActor => ({ kind: 'human', id: principal, spaceId })
  const agent = (id: string): WorkspaceActor => ({ kind: 'agent', id, spaceId: space.id })
  return {
    knowledge: () => knowledge!, ctx, registry, space, bare, owner, member, guest, bareOwner, inbox, domain, changes, human, agent,
    directory,
    cleanup: async () => { await ctx.fiber.dispose(); await rm(directory, { recursive: true, force: true }) },
  }
}

export type Host = Awaited<ReturnType<typeof setup>>

/** Narrow an action result to success. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- The caller states the expected value type.
export function ok<T = unknown>(result: ActResult): Extract<ActResult, { ok: true }> & { value: T } {
  if (!result.ok) throw new Error(`expected ok, got ${result.status}: ${JSON.stringify(result.reason)}`)
  return result as never
}
