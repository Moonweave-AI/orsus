/** Host startup and durable first-use Space selection for organization pages. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import { mountLocalOrganizationSpace, resolveLocalOwner, type VerifiedSpaceMember } from '@moonweaveai/dsh-experimental-space-peer-auth'
import Space from '@moonweaveai/dsh-space'
import * as Pages from '../src/index.ts'

const roots: Context[] = []
const automatic = { spaceId: '$local' }
const signal = () => new AbortController().signal
const kinds = new Map<string, { list(filter: object, actor: { kind: 'human'; id: string; spaceId: string }): { items: readonly unknown[] } }>()
const objective = {
  id: 'o1', title: 'T', owner: { kind: 'human', principal: 'p' }, state: 'active', period: { startsAt: 0, endsAt: 1 }, createdAt: 0, createdBy: 'p',
}
/** Number of goals the bound kind lists for a member of `spaceId`. */
function served(spaceId: string): number {
  const adapter = kinds.get('goal')
  if (adapter === undefined) throw new Error('Goals kind is unavailable.')
  return adapter.list({}, { kind: 'human', id: 'p', spaceId }).items.length
}
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

async function fixture(media = new MemoryStorageMedia(), settings: { allowOwner?: boolean; remote?: boolean; host?: string } = {}) {
  const ctx = new Context()
  roots.push(ctx)
  await mountMemoryStorageDomain(ctx, { media })
  await ctx.plugin(Space).await()
  let remote = settings.remote === true
  ctx.provide('connection', { get allowsRemoteAuthorities() { return remote } } as never)
  if (settings.host !== undefined) ctx.provide('webServer', { host: settings.host } as never)
  let defaultOwnerSpace: string | undefined
  const owner = (spaceId = defaultOwnerSpace): VerifiedSpaceMember | undefined => settings.allowOwner === false ? undefined
    : resolveLocalOwner(ctx.spaceRegistry, { enabled: true, bootstrap: false, ...(spaceId === undefined ? {} : { spaceId }) })
  ctx.provide('resolveLocalSpaceOwner', owner)
  let member: VerifiedSpaceMember | undefined
  ctx.root.accessor('invocation', { get: () => ({ peer: {} }) })
  ctx.provide('verifiedSpaceMember', () => member)
  kinds.clear()
  ctx.provide('workspaceDomain', {
    registerKind: (name: string, adapter: never) => { kinds.set(name, adapter); return () => { kinds.delete(name) } },
    registerAction: () => () => {},
  } as never)
  ctx.provide('objectives', {
    tree: () => [], objectives: () => [objective], keyResults: () => [], checkIns: () => [], registerResolver: () => () => {},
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
    allowRemote: () => { remote = true },
    pinOwner: (id: string) => { defaultOwnerSpace = id },
    mount: async () => {
      await ctx.inject(['connection', 'spaceRegistry', 'storageDomain'], mountLocalOrganizationSpace).await()
      const pages = ctx.plugin(Pages, automatic)
      await pages.await()
      return pages
    },
    close: async () => { await ctx.fiber.dispose(); roots.splice(roots.indexOf(ctx), 1) },
  }
}

describe('local organization pages', () => {
  it('waits for the first Space and owner, then opens the scopes through that real Space id', async () => {
    const host = await fixture()
    const ready = vi.fn<(spaceId: string, mountedSpaceId: string | undefined) => void>()
    host.ctx.on('space/changed', ({ reason, spaceId }) => {
      if (reason === 'org-pages-bound') ready(spaceId, host.ctx.get('organizationPagesSpace'))
    })
    const pages = await host.mount()
    expect(host.ctx.get('goalsDomain')).toBeUndefined()
    expect(host.ctx.get('organizationPagesSpace')).toBeUndefined()
    expect(host.ctx.get('appCenterPage')).toBeInstanceOf(Pages.AppCenterController)
    const home = await host.create('First use')
    host.as(home)
    await vi.waitFor(() => { expect(ready).toHaveBeenCalledExactlyOnceWith(home, home) })

    expect(served(home)).toBe(1)
    expect(host.ctx.get('workMetrics')).toBeInstanceOf(Pages.WorkMetricsService)
    expect(host.ctx.get('automationsPage')).toBeInstanceOf(Pages.AutomationsController)
    await pages.dispose()
    expect(host.ctx.get('organizationPagesSpace')).toBeUndefined()
  })

  it('reopens the saved id across hosts and does not migrate on archive, new Space, or restart', async () => {
    const media = new MemoryStorageMedia()
    const first = await fixture(media)
    const home = await first.create('Original')
    await first.mount()
    const foreign = await first.create('Unrelated')
    first.as(home)
    await first.ctx.spaceRegistry.setArchived(home, true)
    expect(served(home)).toBe(0)
    await first.close()

    const second = await fixture(media)
    await second.mount()
    expect(second.ctx.get('goalsDomain')).toBeUndefined()
    await second.ctx.spaceRegistry.setArchived(home, false)
    await vi.waitFor(() => { expect(second.ctx.get('goalsDomain')).toBeInstanceOf(Pages.GoalsDomain) })

    second.as(foreign)
    expect(served(foreign)).toBe(0)
    second.as(home)
    expect(served(home)).toBe(1)
  })

  it('does not choose a Space from multiple active Spaces even when each has an owner', async () => {
    const host = await fixture()
    const first = await host.create('First')
    await host.create('Second')
    host.pinOwner(first)
    await host.mount()
    expect(host.ctx.get('goalsDomain')).toBeUndefined()
    expect(host.ctx.get('automationsPage')).toBeUndefined()
    expect(host.ctx.get('workMetrics')).toBeUndefined()
  })

  it('withdraws all locally bound pages when the Host begins accepting remote authorities', async () => {
    const host = await fixture()
    const home = await host.create('Only Space')
    host.as(home)
    await host.mount()
    const automations: unknown = host.ctx.get('automationsPage')
    if (!(automations instanceof Pages.AutomationsController)) {
      throw new Error('The local page services did not mount.')
    }
    expect(served(home)).toBe(1)

    host.allowRemote()
    expect(served(home)).toBe(0)
    await expect(automations.list(signal())).rejects.toMatchObject({ code: 'automationsPage/forbidden' })
  })

  it('does not bind when the local owner policy declines', async () => {
    const host = await fixture(undefined, { allowOwner: false })
    await host.create('Not authorized')
    await host.mount()
    expect(host.ctx.get('goalsDomain')).toBeUndefined()
  })

  it.each([{ remote: true }, { host: '0.0.0.0' }])('refuses automatic binding on a remote-capable deployment (%j)', async (settings) => {
    const host = await fixture(undefined, settings)
    await host.create('Not local')
    await expect(host.mount()).rejects.toThrow(/loopback-only Host/)
    expect(host.ctx.get('goalsDomain')).toBeUndefined()
    expect(host.ctx.storageDomain.get('org_pages_space_binding')).toBeUndefined()
  })

  it.each([
    { spaceId: '$local', automations: { spaceId: 'explicit' } },
    { spaceId: 'explicit', automations: { spaceId: '$local' } },
  ])('rejects ambiguous mixed binding modes (%j)', async (config) => {
    await expect(Pages.apply(new Context(), Pages.Config(config))).rejects.toThrow(/require \$local/)
  })
})
