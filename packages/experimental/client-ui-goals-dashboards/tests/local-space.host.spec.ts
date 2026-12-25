/** Multi-Space GoalsDomain mounting and per-Space isolation across active and archived Spaces. */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { mountLocalOrganizationSpace, resolveLocalOwner, type VerifiedSpaceMember } from '@moonweaveai/orsus-experimental-space-peer-auth'
import { schemaKit } from '@moonweaveai/orsus-experimental-workspace-domain'
import Space from '@moonweaveai/orsus-space'
import * as Pages from '../src/index.ts'

const roots: Context[] = []
const automatic = { spaceId: '$local' }
const kinds = new Map<string, { list(filter: object, actor: { kind: 'human'; id: string; spaceId: string }): { items: readonly unknown[] } }>()

function makeObjective(id: string, spaceId?: string) {
  return {
    id, title: `Goal ${id}`, owner: { kind: 'human', principal: 'p' }, state: 'active',
    period: { startsAt: 0, endsAt: 1 }, createdAt: 0, updatedAt: 0, createdBy: { kind: 'human', principal: 'p' },
    ...(spaceId === undefined ? {} : { spaceId }),
  }
}

/** Number of goals the kind lists for a member of `spaceId`. */
function served(spaceId: string): number {
  const adapter = kinds.get('goal')
  if (adapter === undefined) throw new Error('Goals kind is unavailable.')
  return adapter.list({}, { kind: 'human', id: 'p', spaceId }).items.length
}
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

async function fixture(
  media = new MemoryStorageMedia(),
  objectivesList: readonly ReturnType<typeof makeObjective>[] = [makeObjective('o1')],
) {
  const ctx = new Context()
  roots.push(ctx)
  await mountMemoryStorageDomain(ctx, { media })
  await ctx.plugin(Space).await()
  ctx.provide('connection', { get allowsRemoteAuthorities() { return false } } as never)
  const owner = (spaceId?: string): VerifiedSpaceMember | undefined =>
    resolveLocalOwner(ctx.spaceRegistry, { enabled: true, bootstrap: false, ...(spaceId === undefined ? {} : { spaceId }) })
  ctx.provide('resolveLocalSpaceOwner', owner)
  let member: VerifiedSpaceMember | undefined
  ctx.root.accessor('invocation', { get: () => ({ peer: {} }) })
  ctx.provide('verifiedSpaceMember', () => member)
  kinds.clear()
  ctx.provide('workspaceDomain', {
    schemaKit,
    registerKind: (name: string, adapter: never) => { kinds.set(name, adapter); return () => { kinds.delete(name) } },
    registerAction: () => () => {},
  } as never)
  ctx.provide('objectives', {
    tree: () => [], objectives: () => objectivesList, keyResults: () => [], progress: () => 0, checkIns: () => [],
    registerResolver: () => () => {},
  } as never)
  ctx.provide('residents', { get: () => undefined, list: () => [] } as never)
  ctx.provide('humanInbox', { list: () => ({ items: [], total: 0 }) } as never)
  ctx.provide('agents', { get: () => undefined } as never)
  ctx.provide('automations', { list: () => [], get: () => undefined, runs: () => [] } as never)
  const create = async (title: string): Promise<string> => {
    const space = await ctx.spaceRegistry.createSpace(title)
    await ctx.spaceRegistry.provisionLocalOwner(space.id, title)
    return space.id
  }
  return {
    ctx, create, as: (id: string) => { member = owner(id) },
    mount: async () => {
      await ctx.inject(['connection', 'spaceRegistry', 'storageDomain'], mountLocalOrganizationSpace).await()
      const pages = ctx.plugin(Pages, automatic)
      await pages.await()
      return pages
    },
    close: async () => { await ctx.fiber.dispose(); roots.splice(roots.indexOf(ctx), 1) },
  }
}

describe('multi-space goals domain', () => {
  it('mounts immediately, serves any active Space created before or after mount, and never wildcards unscoped rows', async () => {
    const rows: ReturnType<typeof makeObjective>[] = [makeObjective('unscoped')]
    const host = await fixture(new MemoryStorageMedia(), rows)
    await host.mount()
    expect(host.ctx.get('goalsDomain')).toBeInstanceOf(Pages.GoalsDomain)
    expect(host.ctx.get('workMetrics')).toBeInstanceOf(Pages.WorkMetricsService)

    const first = await host.create('First')
    const second = await host.create('Second')
    rows.push(makeObjective('o-first', first), makeObjective('o-second', second))
    expect(served(first)).toBe(1)
    expect(served(second)).toBe(1)
    expect(served('nonexistent')).toBe(0)
  })

  it('isolates objectives strictly by actor.spaceId and hides archived Spaces', async () => {
    const rows: ReturnType<typeof makeObjective>[] = []
    const host = await fixture(new MemoryStorageMedia(), rows)
    const first = await host.create('Alpha')
    const second = await host.create('Beta')
    rows.push(makeObjective('o1', first), makeObjective('o2', second), makeObjective('o3', second))
    await host.mount()

    expect(served(first)).toBe(1)
    expect(served(second)).toBe(2)

    await host.ctx.spaceRegistry.setArchived(first, true)
    expect(served(first)).toBe(0)
    expect(served(second)).toBe(2)

    await host.ctx.spaceRegistry.setArchived(first, false)
    expect(served(first)).toBe(1)
  })

  it('mounts directly when configured with an explicit spaceId', async () => {
    const rows: ReturnType<typeof makeObjective>[] = []
    const host = await fixture(new MemoryStorageMedia(), rows)
    const home = await host.create('Explicit')
    rows.push(makeObjective('o-home', home))
    host.as(home)
    await host.ctx.plugin(Pages, { spaceId: home }).await()
    expect(served(home)).toBe(1)
  })
})
