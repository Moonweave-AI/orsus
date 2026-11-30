/** Projection edge cases: cross-page references, agent assignees, ledger failures, and config validation. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/dsh-space'
import { EntityId } from '@moonweaveai/dsh-experimental-workspace-domain'
import * as plugin from '../src/index.ts'
import { ok, setup, type Host } from './harness.ts'

const hosts: Host[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const host of hosts.splice(0).reverse()) await host.cleanup()
})

const mk = async () => {
  const host = await setup()
  hosts.push(host)
  return host
}

describe('doc references and projection fields', () => {
  it('collects doc and task mentions and skips targets that are gone or not documents', async () => {
    const { domain, owner, human, registry, space } = await mk()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    const b = ok<{ id: string }>(await domain.act('createDoc', { title: 'B' }, human(owner))).value.id
    const trashed = ok<{ id: string }>(await domain.act('createDoc', { title: 'T' }, human(owner))).value.id
    await domain.act('deleteDoc', { id: trashed }, human(owner))
    const task = await registry.createPage({ spaceId: space.id, title: 'Task', kind: 'task', bodyKind: 'prose', mediaType: 'text/markdown', text: '', actorId: owner })
    const other = await registry.createPage({ spaceId: space.id, title: 'Chat', kind: 'chat', bodyKind: 'prose', mediaType: 'text/markdown', text: '', actorId: owner } as never)
    const view = (toPageId: string) => ({ fromPageId: a, toPageId })
    vi.spyOn(registry, 'listReferences').mockReturnValue([view(b), view(b), view(task.page.id), view(trashed), view('missing'), view(other.page.id)] as never)
    expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ mentions: { docs: [b], tasks: [task.page.id], files: [] } })
  })

  it('shows agent grants, assignees, and creators, and tolerates a missing trash marker', async () => {
    const { domain, owner, human, registry } = await mk()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    const page = registry.getPage(a)!
    const real = registry.getPage.bind(registry)
    vi.spyOn(registry, 'getPage').mockImplementation(id => id === a ? { ...page, assigneeAgentId: 'bot', createdBy: null, lifecycle: 'trashed', trashedAt: null } : real(id))
    vi.spyOn(registry, 'grantsFor').mockReturnValue([{ granteePrincipalId: '', agentId: 'bot', level: 'edit' }] as never)
    const doc = domain.get('doc', EntityId(a), human(owner))
    expect(doc).toMatchObject({ agent: 'bot', shares: [{ who: 'bot', role: 'edit' }], trashed: true })
    expect(doc).not.toHaveProperty('by')
    expect(doc).not.toHaveProperty('trashedAt')
    expect(doc).not.toHaveProperty('trashedWith')
  })

  it('hides a doc from a Space that does not own it', async () => {
    const { domain, owner, human, bare, bareOwner } = await mk()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    expect(domain.get('doc', EntityId(a), human(bareOwner, bare.id))).toBeUndefined()
  })

  it('inverts an unshare back to the role that was removed', async () => {
    const { domain, owner, member, human } = await mk()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    for (const role of ['view', 'edit'] as const) {
      ok(await domain.act('shareDoc', { doc: a, who: member, role }, human(owner)))
      const removed = ok(await domain.act('unshareDoc', { doc: a, who: member }, human(owner)))
      ok(await domain.undo(removed.undo!.id, human(owner)))
      expect(domain.get('doc', EntityId(a), human(owner))).toMatchObject({ shares: [{ who: member, role }] })
      ok(await domain.act('unshareDoc', { doc: a, who: member }, human(owner)))
    }
  })
})

describe('ledger failures', () => {
  it('passes unexpected errors through canRead, guard, and requireAction', async () => {
    const { domain, owner, human, registry } = await mk()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    vi.spyOn(registry, 'assertPageAction').mockImplementation(() => { throw new Error('boom') })
    expect(() => domain.get('doc', EntityId(a), human(owner))).toThrow('boom')
    await expect(domain.act('writeDoc', { id: a, text: 'x' }, human(owner))).rejects.toThrow('boom')
  })

  it('passes an unexpected ledger error out of apply', async () => {
    const { domain, owner, human, registry } = await mk()
    const a = ok<{ id: string }>(await domain.act('createDoc', { title: 'A' }, human(owner))).value.id
    vi.spyOn(registry, 'updatePage').mockRejectedValue(new Error('disk'))
    await expect(domain.act('renameDoc', { id: a, title: 'B' }, human(owner))).rejects.toThrow('disk')
  })
})

describe('config', () => {
  it('rejects a trash directory that is not one hidden name', async () => {
    const ctx = new Context()
    await mountMemoryStorageDomain(ctx)
    await ctx.plugin(SpaceRegistry)
    await expect(plugin.apply(ctx, plugin.Config({ trashDirectory: 'trash/x' }))).rejects.toThrow('trashDirectory')
    await ctx.fiber.dispose()
  })
})
