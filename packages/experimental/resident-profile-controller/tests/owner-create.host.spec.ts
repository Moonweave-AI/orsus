/**
 * Agent creation by model tool calls, reached from a Space conversation through the Space agent directory. The calling
 * Session decides the authority: a resident's own, or the accountable owner's with the owner deciding the approval.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ResidentId, pluginPermission } from '@moonweaveai/cantilune-experimental-resident'
import { InboxItemId } from '@moonweaveai/cantilune-experimental-human-inbox'
import { makeDisk } from '../../resident/tests/threads-fixtures.ts'
import type { CreateAgentResult } from '../src/types.ts'
import { boot, TODO } from './lifecycle-harness.ts'

vi.setConfig({ testTimeout: 30_000 })
afterEach(() => { vi.restoreAllMocks() })

const request = (overrides: Record<string, unknown> = {}) => ({
  requestId: 'owner-1', name: 'Scout', model: 'mock/mock', systemPrompt: 'Watch the backlog.', permissionPreset: 'balanced', ...overrides,
})

type Host = Awaited<ReturnType<typeof boot>>

interface Refusal { readonly code: string; readonly details: { readonly itemId: string } }

/** View the typed refusal a call failed with. */
const refusalOf = (error: unknown): Refusal => error as Refusal

/** Run a tool call inside a Session that no resident is bound to: the member's own conversation. */
const inMemberSession = <T>(host: Host, work: () => Promise<T>): Promise<T> =>
  host.ctx.agents.withInitiator({ id: 'member-session', session: { id: 'member-session', header: { id: 'member-session' } } } as never, work)

/** Run a tool call inside a Session that is bound to a resident. */
function inResidentSession<T>(host: Host, residentId: string, work: () => Promise<T>): Promise<T> {
  vi.spyOn(host.ctx.residentBindings, 'boundResidentId').mockImplementation(id => id === 'resident-session' ? ResidentId(residentId) : undefined)
  return host.ctx.agents.withInitiator(
    { id: 'resident-session', session: { id: 'resident-session', header: { id: 'resident-session' } } } as never, work)
}

/** Call as the member's Session, let the owner decide the Inbox request the call posted, and call again. */
async function createByMember(host: Host, input: ReturnType<typeof request>) {
  const first = await inMemberSession(host, () => host.ctx.agentLifecycle.createForOwner(host.identity.spaceId, input)).then(
    created => ({ created }), (error: unknown) => ({ error }))
  if ('created' in first) return first.created
  const itemId = refusalOf(first.error).details.itemId
  const owner = { kind: 'human' as const, principal: host.identity.owner.principalId }
  await host.ctx.humanInbox.decide(InboxItemId(itemId), 'approved', owner)
  return await inMemberSession(host, () => host.ctx.agentLifecycle.createForOwner(host.identity.spaceId, input))
}

describe('owner creation', () => {
  it('creates an agent inside the Space with the preset permissions and lists it as a Space directory agent', async () => {
    const host = await boot(await makeDisk())
    const { spaceId } = host.identity
    const created = await createByMember(host, request())
    const resident = host.ctx.residents.get(ResidentId(created.residentId))
    expect(resident?.name).toBe('Scout')
    expect(pluginPermission(resident?.charter.capabilities, TODO)).toBe('ask')
    expect(host.ctx.spaceRegistry.directoryAgents(spaceId, host.identity.owner.principalId))
      .toEqual([expect.objectContaining({ id: created.residentId, name: 'Scout', status: 'active' })])
    expect(await createByMember(host, request())).toEqual(created)
  })

  it('creates through the registered Space directory and reports its identity and anchor page', async () => {
    const host = await boot(await makeDisk())
    const created = await createByMember(host, request({ requestId: 'owner-2', name: 'Atlas' }))
    expect(host.ctx.residents.get(ResidentId(created.residentId))?.charter.personaPage.pageId).toBe(created.personaPageId)
    expect(created.revision).toBe(1)
  })

  it('posts the request to the owner and stops until the owner decides it, without deciding it itself', async () => {
    const host = await boot(await makeDisk())
    const { spaceId, owner } = host.identity
    const attempt = () => inMemberSession(host, () => host.ctx.agentLifecycle.createForOwner(spaceId, request()))
    const refused = await attempt().then(() => { throw new Error('expected a refusal') }, refusalOf)
    expect(refused).toMatchObject({ code: 'resident-profile/approval-required' })
    const item = host.ctx.humanInbox.get(InboxItemId(refused.details.itemId))
    expect(item).toMatchObject({ kind: 'draft', state: 'open', to: [owner.principalId] })
    expect(host.ctx.residents.list()).toHaveLength(0)
    await expect(attempt()).rejects.toMatchObject({ details: { itemId: refused.details.itemId } })
    expect(host.ctx.humanInbox.list(owner.principalId, 'resident-lifecycle', { limit: 20 }).total).toBe(1)
    await host.ctx.humanInbox.decide(InboxItemId(refused.details.itemId), 'approved', { kind: 'human', principal: owner.principalId })
    const created = await attempt()
    expect(host.ctx.residents.get(ResidentId(created.residentId))?.name).toBe('Scout')
    expect(await attempt()).toEqual(created)
  })

  it('finds its earlier request among many in the owner Inbox and refuses after the owner rejects it', async () => {
    const host = await boot(await makeDisk())
    const { spaceId, owner } = host.identity
    const human = { kind: 'human' as const, principal: owner.principalId }
    for (let index = 0; index < 101; index++) {
      await host.ctx.humanInbox.post({ kind: 'draft', from: human, to: [owner.principalId], title: `Other ${index}`, body: 'x',
        section: 'resident-lifecycle', basis: { trigger: `resident:create:other-${index}` } })
    }
    const attempt = () => inMemberSession(host, () => host.ctx.agentLifecycle.createForOwner(spaceId, request({ requestId: 'many' })))
    const refused = await attempt().then(() => { throw new Error('expected a refusal') }, refusalOf)
    await host.ctx.humanInbox.post({ kind: 'draft', from: human, to: [owner.principalId], title: 'Newest', body: 'x',
      section: 'resident-lifecycle', basis: { trigger: 'resident:create:newest' } })
    await expect(attempt()).rejects.toMatchObject({ details: { itemId: refused.details.itemId } })
    await host.ctx.humanInbox.decide(InboxItemId(refused.details.itemId), 'rejected', human)
    await expect(attempt()).rejects.toMatchObject({ code: 'resident-profile/forbidden' })
    expect(host.ctx.residents.list()).toHaveLength(0)
  })

  it('refuses a call that no Session makes', async () => {
    const host = await boot(await makeDisk())
    await expect(host.ctx.agentLifecycle.createForOwner(host.identity.spaceId, request()))
      .rejects.toMatchObject({ code: 'resident-profile/forbidden', message: expect.stringContaining('no calling Session') as string })
    expect(host.ctx.residents.list()).toHaveLength(0)
  })

  describe('as a resident Session', () => {
    const bootWithCreator = async (autonomy: 'full' | 'no-workforce') => {
      const host = await boot(await makeDisk(), {
        controller: autonomy === 'no-workforce'
          ? { agentDefaults: { autonomy: { read: 4, 'write-domain': 4, task: 4, 'message-agent': 4, 'message-human': 2, 'external-send': 2, 'merge-deploy': 2, spend: 0, workforce: 0 } } }
          : { agentDefaults: { autonomy } },
      })
      const parent = await host.must<CreateAgentResult>('createAgent', host.creation({ requestId: 'parent' }))
      return { host, parent: parent.residentId }
    }

    it('creates as that agent, so a brief to the owner records the creation and the owner decides nothing', async () => {
      const { host, parent } = await bootWithCreator('full')
      const created = await inResidentSession(host, parent, () =>
        host.ctx.agentLifecycle.createForOwner(host.identity.spaceId, request({ permissionPreset: 'careful' })))
      expect(host.ctx.residents.get(ResidentId(created.residentId))?.name).toBe('Scout')
      const { items } = host.ctx.humanInbox.list(host.identity.owner.principalId, 'resident-lifecycle', { limit: 20 })
      expect(items.find(item => item.basis.trigger === `resident:create:${created.residentId}`))
        .toMatchObject({ kind: 'brief', from: { kind: 'agent', resident: ResidentId(parent) }, state: 'open' })
    })

    it('creates through the Space agent directory as the agent whose Session makes the call', async () => {
      const { host, parent } = await bootWithCreator('full')
      const created = await inResidentSession(host, parent, () =>
        host.ctx.spaceRegistry.createDirectoryAgent(host.identity.spaceId, request({ requestId: 'directory-1', name: 'Atlas', permissionPreset: 'careful' })))
      expect(host.ctx.residents.get(ResidentId(created.id))?.name).toBe('Atlas')
    })

    it('resolves the creating agent through the parent Session the sessions service holds', async () => {
      const { host, parent } = await bootWithCreator('full')
      vi.spyOn(host.ctx.residentBindings, 'boundResidentId').mockImplementation(id => id === 'parent-session' ? ResidentId(parent) : undefined)
      vi.spyOn(host.ctx.sessions, 'get').mockImplementation(id =>
        (id === 'parent-session' ? { header: { id: 'parent-session' } } : undefined) as never)
      const child = { id: 'child-session', session: { id: 'child-session', header: { id: 'child-session', parentSession: 'parent-session' } } }
      const created = await host.ctx.agents.withInitiator(child as never, () =>
        host.ctx.agentLifecycle.createForOwner(host.identity.spaceId, request({ requestId: 'child-1', permissionPreset: 'careful' })))
      const { items } = host.ctx.humanInbox.list(host.identity.owner.principalId, 'resident-lifecycle', { limit: 20 })
      expect(items.find(item => item.basis.trigger === `resident:create:${created.residentId}`))
        .toMatchObject({ from: { kind: 'agent', resident: ResidentId(parent) } })
    })

    it('refuses a preset above the creating agent grants, an agent without workforce autonomy, and another Space', async () => {
      const full = await bootWithCreator('full')
      await expect(inResidentSession(full.host, full.parent, () =>
        full.host.ctx.agentLifecycle.createForOwner(full.host.identity.spaceId, request({ permissionPreset: 'hands-off' }))))
        .rejects.toMatchObject({ code: 'resident-profile/invalid-agent' })
      const other = await full.host.ctx.spaceRegistry.createSpace('Elsewhere')
      await expect(inResidentSession(full.host, full.parent, () =>
        full.host.ctx.agentLifecycle.createForOwner(other.id, request({ requestId: 'owner-9' }))))
        .rejects.toMatchObject({ code: 'resident-profile/forbidden', message: expect.stringContaining('another Space') as string })
      const none = await bootWithCreator('no-workforce')
      await expect(inResidentSession(none.host, none.parent, () =>
        none.host.ctx.agentLifecycle.createForOwner(none.host.identity.spaceId, request())))
        .rejects.toMatchObject({ code: 'resident-profile/forbidden' })
    })
  })

  it('refuses an unknown preset, unexpected fields, and a Space without an accountable owner', async () => {
    const host = await boot(await makeDisk())
    const { spaceId } = host.identity
    const call = (input: ReturnType<typeof request>, space = spaceId) =>
      inMemberSession(host, () => host.ctx.agentLifecycle.createForOwner(space, input))
    await expect(call(request({ permissionPreset: 'reckless' })))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(call(request({ roleId: 'role-1' })))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(call(request({ name: '' })))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    const empty = await host.ctx.spaceRegistry.createSpace('Ownerless')
    await expect(call(request({ requestId: 'owner-3' }), empty.id))
      .rejects.toMatchObject({ code: 'resident-profile/forbidden' })
    expect(host.ctx.residents.list()).toHaveLength(0)
  })

  it('refuses when the owner stops being an active human member before the charter is approved', async () => {
    const host = await boot(await makeDisk())
    const { spaceId, owner } = host.identity
    vi.spyOn(host.ctx.spaceRegistry, 'getPrincipal').mockReturnValue(undefined)
    await expect(inMemberSession(host, () => host.ctx.agentLifecycle.createForOwner(spaceId, request({ requestId: 'owner-4' }))))
      .rejects.toMatchObject({ code: 'resident-profile/forbidden' })
    expect(owner.principalId).toBeDefined()
  })

  it('refuses when the accountable owner changes between authorization and the recheck', async () => {
    const host = await boot(await makeDisk())
    const { spaceId, owner } = host.identity
    const readOwner = vi.fn()
      .mockReturnValueOnce({ spaceId, principalId: owner.principalId })
      .mockReturnValue({ spaceId, principalId: 'someone-else' })
    host.ctx.provide('localOrganizationSpace', { readOwner } as never)
    await expect(inMemberSession(host, () => host.ctx.agentLifecycle.createForOwner(spaceId, request({ requestId: 'owner-5' }))))
      .rejects.toMatchObject({ code: 'resident-profile/forbidden', message: expect.stringContaining('accountable owner') as string })
    expect(host.ctx.residents.list()).toHaveLength(0)
  })
})
