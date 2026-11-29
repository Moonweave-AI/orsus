/** A recipient who lost the required role or page access cannot decide, using the real Space registry and human inbox. */
import { afterEach, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/dsh-space'
import {
  Config as HumanInboxConfig, createHumanInboxPlugin, type HumanInboxItem, type NewInboxItem,
} from '@moonweaveai/dsh-experimental-human-inbox'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { systemClock } from '@moonweaveai/dsh-util-time'
import { Config } from '../src/home/controller.ts'
import { InboxController } from '../src/inbox/controller.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

const RESIDENT = ResidentId('res-analyst')

async function fixture() {
  const ctx = new Context()
  roots.push(ctx)
  await mountMemoryStorageDomain(ctx)
  await ctx.plugin(SpaceRegistry)
  const space = ctx.spaceRegistry
  const root = await space.createSpace('Work')
  const other = await space.createSpace('Elsewhere')
  const page = await space.createPage({
    spaceId: root.id, title: 'Rules', kind: 'content', bodyKind: 'prose', mediaType: 'text/plain', text: '', actorId: 'owner',
  })
  const alice = (await space.inviteMember(root.id, 'owner', 'Alice', 'member', 'password')).principalId
  await space.setMember(root.id, alice, 'owner')
  let personaSpace: string = root.id
  ctx.provide('residents', {
    get: (id: string) => id === RESIDENT ? { name: 'Analyst', charter: { personaPage: { spaceId: personaSpace } } } : undefined,
    registerCharterResolver: () => () => undefined,
  } as never)
  ctx.provide('residentBindings', { boundResidentId: () => undefined } as never)
  ctx.provide('organizationPagesSpace', root.id)
  await ctx.plugin(createHumanInboxPlugin({ clock: systemClock }), HumanInboxConfig({}))
  ctx.provide('verifiedSpaceMember', (() => ({ kind: 'space-member', spaceId: root.id, principalId: alice })) as never)
  ctx.root.accessor('invocation', { get: () => ({ peer: {} }) })
  const controller = new InboxController(ctx, Config({}))
  const post = (patch: Partial<NewInboxItem> = {}): Promise<HumanInboxItem> => ctx.humanInbox.post({
    kind: 'draft', to: [alice], from: { kind: 'agent', resident: RESIDENT }, title: 'Act', body: 'Body', ...patch,
  })
  const decide = (id: string, decision: 'approved' | 'rejected' | 'done' = 'approved') =>
    controller.decide({ ids: [id], decision }, new AbortController().signal)
  const rows = async () => (await controller.list(new AbortController().signal)).items
  return {
    ctx, space, root, other, page, alice, post, decide, rows,
    movePersona: () => { personaSpace = other.id },
  }
}

const refused = (id: string) => ({ settled: [], failed: [{ id, code: 'role-required' }] })

it.each(['draft', 'proposal', 'requisition'] as const)(
  'refuses an older %s after its recipient is demoted, and accepts it again once restored', async (kind) => {
    const h = await fixture()
    const item = await h.post({ kind })
    await h.space.setMember(h.root.id, h.alice, 'member')
    for (const decision of ['approved', 'rejected'] as const) expect(await h.decide(item.id, decision)).toEqual(refused(item.id))
    expect(h.ctx.humanInbox.get(item.id)?.state).toBe('open')
    expect(h.ctx.humanInbox.audit(item.id).map(entry => entry.action)).toEqual(['posted'])
    await h.space.setMember(h.root.id, h.alice, 'owner')
    expect(await h.decide(item.id)).toEqual({ settled: [item.id], failed: [] })
  })

it('refuses a resident tool approval after demotion and keeps the tool call waiting', async () => {
  const h = await fixture()
  const item = await h.post({ kind: 'approval' })
  const outcome = h.ctx.humanInbox.get(item.id)
  await h.space.setMember(h.root.id, h.alice, 'admin')
  expect(await h.decide(item.id)).toEqual(refused(item.id))
  expect(h.ctx.humanInbox.get(item.id)).toEqual(outcome)
})

it('checks the role that is current when the queued decision reaches its transaction', async () => {
  const h = await fixture()
  const item = await h.post({ kind: 'approval' })
  const demoted = h.space.setMember(h.root.id, h.alice, 'member')
  const decided = h.decide(item.id)
  await demoted
  expect(await decided).toEqual(refused(item.id))
})

it('refuses an Agent request whose persona page is in another Space or whose Agent is unknown', async () => {
  const h = await fixture()
  const unknown = await h.post({ from: { kind: 'agent', resident: ResidentId('res-gone') } })
  expect(await h.decide(unknown.id)).toEqual(refused(unknown.id))
  const moved = await h.post()
  h.movePersona()
  expect(await h.decide(moved.id)).toEqual(refused(moved.id))
})

it('still lets a demoted member acknowledge, and keeps foreign items indistinguishable from absent ones', async () => {
  const h = await fixture()
  const mention = await h.post({ kind: 'mention' })
  // A human's own draft is not routed to Space owners, so it stays foreign to this member.
  const foreign = await h.post({ to: ['someone-else'], from: { kind: 'human', principal: 'someone-else' } })
  await h.space.setMember(h.root.id, h.alice, 'member')
  expect(await h.decide(mention.id, 'done')).toEqual({ settled: [mention.id], failed: [] })
  expect(await h.decide(foreign.id)).toEqual({ settled: [], failed: [{ id: foreign.id, code: 'not-found' }] })
  expect(await h.decide('absent')).toEqual({ settled: [], failed: [{ id: 'absent', code: 'not-found' }] })
})

it('lets an automation authorizer approve only while it can write the rule page, and owners only reject', async () => {
  const h = await fixture()
  const bob = (await h.space.inviteMember(h.root.id, 'owner', 'Bob', 'member', 'password')).principalId
  const from = { kind: 'human', principal: bob } as const
  const item = await h.post({ kind: 'approval', from })
  // Without the automation record nobody can approve, because a later automation would run an approved action.
  expect(await h.decide(item.id)).toEqual(refused(item.id))
  let authorizer = bob
  h.ctx.provide('automations', {
    approvalAuthority: (id: string) => id.length > 0 ? { authorizer, scopePage: h.page.page.id } : undefined,
  } as never)
  await h.space.setMember(h.root.id, bob, 'guest')
  expect(await h.decide(item.id)).toEqual(refused(item.id))
  expect((await h.rows())[0]?.authority).toEqual({ canApprove: false, canReject: true, limit: 'authorizer' })
  expect(await h.decide(item.id, 'rejected')).toEqual({ settled: [item.id], failed: [] })

  const second = await h.post({ kind: 'approval', from })
  await h.space.setMember(h.root.id, h.alice, 'admin')
  // Neither the authorizer nor an owner: both decisions are refused.
  expect((await h.rows()).find(row => row.id === second.id)?.authority).toEqual({ canApprove: false, canReject: false, limit: 'authorizer' })
  expect(await h.decide(second.id, 'rejected')).toEqual(refused(second.id))
  authorizer = h.alice
  expect((await h.rows()).find(row => row.id === second.id)?.authority).toEqual({ canApprove: true, canReject: true })
  expect(await h.decide(second.id)).toEqual({ settled: [second.id], failed: [] })
})

it('lets the new owner decide an open draft after an ownership transfer, and projects each member authority', async () => {
  const h = await fixture()
  const bob = (await h.space.inviteMember(h.root.id, 'owner', 'Bob', 'member', 'password')).principalId
  const item = await h.post({ to: [bob] })
  expect(item.to).toEqual([bob, h.alice])
  expect((await h.rows())[0]?.authority).toEqual({ canApprove: true, canReject: true })
  await h.space.setMember(h.root.id, h.alice, 'member')
  expect((await h.rows())[0]?.authority).toEqual({ canApprove: false, canReject: false, limit: 'owner' })
  expect(await h.decide(item.id)).toEqual(refused(item.id))
})
