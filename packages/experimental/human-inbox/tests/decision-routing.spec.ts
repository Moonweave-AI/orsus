/** Open decisions follow Space ownership, using the real Space registry and human inbox. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/orsus-space'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { systemClock } from '@moonweaveai/orsus-util-time'
import type { HumanInboxProvider } from '../src/service.ts'
import {
  Config, InboxDecisionForbidden, createHumanInboxPlugin, organizationApprovers, sessionOwner, type InboxChange, type NewInboxItem,
} from '../src/index.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

const RESIDENT = ResidentId('res-analyst')
let charterHumans: string[] = []

/** Boot over shared media. `routed: false` omits the Space registry, so nothing is routed. */
async function boot(media: MemoryStorageMedia, persona: () => string, routed = true, config: Parameters<typeof Config>[0] = {}) {
  const ctx = new Context()
  roots.push(ctx)
  await mountMemoryStorageDomain(ctx, { media })
  if (routed) await ctx.plugin(SpaceRegistry)
  ctx.provide('residents', {
    get: (id: string) => id === RESIDENT ? { name: 'Analyst', charter: {
      personaPage: { spaceId: persona() }, escalation: charterHumans.map(principal => ({ kind: 'human', principal })),
    } } : undefined,
    registerCharterResolver: () => () => undefined,
  } as never)
  ctx.provide('residentBindings', { boundResidentId: () => undefined } as never)
  await ctx.plugin(createHumanInboxPlugin({ clock: systemClock }), Config(config))
  return ctx
}

async function fixture() {
  let persona = ''
  const ctx = await boot(new MemoryStorageMedia(), () => persona)
  const space = ctx.spaceRegistry
  const work = await space.createSpace('Work')
  const lab = await space.createSpace('Lab')
  const member = async (spaceId: string, name: string, role: 'owner' | 'member') => {
    const id = (await space.inviteMember(spaceId, 'owner', name, 'member', 'password')).principalId
    if (role === 'owner') await space.setMember(spaceId, id, 'owner')
    return id
  }
  persona = work.id
  const draft = (to: string, patch: Partial<NewInboxItem> = {}): NewInboxItem => ({
    kind: 'draft', to: [to], from: { kind: 'agent', resident: RESIDENT }, title: 'Act', body: 'Body', ...patch,
  })
  const recipients = (id: Parameters<typeof ctx.humanInbox.get>[0]) => ctx.humanInbox.get(id)?.to
  return { ctx, space, work, lab, member, draft, recipients, setPersona: (id: string) => { persona = id } }
}

it('adds the persona Space owner when the named recipient is not an owner', async () => {
  const h = await fixture()
  const alice = await h.member(h.work.id, 'Alice', 'owner')
  const named = await h.member(h.work.id, 'Noah', 'member')
  const item = await h.ctx.humanInbox.post(h.draft(named))
  expect(item.to).toEqual([named, alice])
})

it('reroutes an open draft after ownership transfer and keeps the demoted recipient', async () => {
  const h = await fixture()
  const alice = await h.member(h.work.id, 'Alice', 'owner')
  const bob = await h.member(h.work.id, 'Bob', 'member')
  const item = await h.ctx.humanInbox.post(h.draft(alice))
  const changes: InboxChange[] = []
  h.ctx.humanInbox.onChange((change) => { changes.push(change) })
  await h.space.setMember(h.work.id, bob, 'owner')
  await h.space.setMember(h.work.id, alice, 'member')
  await vi.waitFor(() => { expect(h.recipients(item.id)).toEqual([alice, bob]) })
  expect(changes).toMatchObject([{ type: 'rerouted', added: [bob] }])
  expect(h.ctx.humanInbox.audit(item.id).map(entry => entry.action)).toEqual(['posted'])
})

it('leaves settled decisions, acknowledgements, and other human-authored decisions unrouted', async () => {
  const h = await fixture()
  const alice = await h.member(h.work.id, 'Alice', 'owner')
  const bob = await h.member(h.work.id, 'Bob', 'member')
  const settled = await h.ctx.humanInbox.post(h.draft(alice))
  await h.ctx.humanInbox.decide(settled.id, 'approved', { kind: 'human', principal: alice })
  const mention = await h.ctx.humanInbox.post(h.draft(alice, { kind: 'mention' }))
  const own = await h.ctx.humanInbox.post(h.draft(alice, { from: { kind: 'human', principal: alice } }))
  const open = await h.ctx.humanInbox.post(h.draft(alice))
  await h.space.setMember(h.work.id, bob, 'owner')
  await vi.waitFor(() => { expect(h.recipients(open.id)).toEqual([alice, bob]) })
  for (const item of [settled, mention, own]) expect(h.recipients(item.id)).toEqual([alice])
})

it('lets the owners of the Space a human request names decide it, and nobody else', async () => {
  const h = await fixture()
  const owner = await h.member(h.work.id, 'Wren', 'owner')
  const member = await h.member(h.work.id, 'Mia', 'member')
  const labOwner = await h.member(h.lab.id, 'Lee', 'owner')
  const request = (principal: typeof owner, spaceId?: string) => h.ctx.humanInbox.post({
    kind: 'approval', to: [principal], from: { kind: 'human', principal }, title: 'Open an issue', body: 'Body',
    ...spaceId === undefined ? {} : { spaceId },
  })
  const decide = async (principal: typeof owner, spaceId?: string) => {
    const { id } = await request(principal, spaceId)
    return (await h.ctx.humanInbox.decide(id, 'approved', { kind: 'human', principal })).state
  }
  await expect(decide(owner, h.work.id)).resolves.toBe('approved')
  await expect(decide(owner)).rejects.toThrow(InboxDecisionForbidden)
  await expect(decide(member, h.work.id)).rejects.toThrow(InboxDecisionForbidden)
  await expect(decide(labOwner, h.work.id)).rejects.toThrow(InboxDecisionForbidden)
})

it('lets only the person a service names approve its request, and the Space owner reject it', async () => {
  const h = await fixture()
  const owner = await h.member(h.work.id, 'Wren', 'owner')
  const member = await h.member(h.work.id, 'Mia', 'member')
  const other = await h.member(h.work.id, 'Noah', 'member')
  const post = () => h.ctx.humanInbox.post({
    kind: 'approval', to: [member, owner, other], from: { kind: 'human', principal: member }, title: 'Open an issue', body: 'Body', spaceId: h.work.id,
  })
  const release = h.ctx.humanInbox.registerApprovalOwner(item => item.title === 'Open an issue' ? member : undefined)
  const { id } = await post()
  await expect(h.ctx.humanInbox.decide(id, 'approved', { kind: 'human', principal: owner })).rejects.toThrow(InboxDecisionForbidden)
  await expect(h.ctx.humanInbox.decide(id, 'rejected', { kind: 'human', principal: other })).rejects.toThrow(InboxDecisionForbidden)
  expect((await h.ctx.humanInbox.decide(id, 'approved', { kind: 'human', principal: member })).state).toBe('approved')
  const second = await post()
  expect((await h.ctx.humanInbox.decide(second.id, 'rejected', { kind: 'human', principal: owner })).state).toBe('rejected')
  release()
  const third = await post()
  await expect(h.ctx.humanInbox.decide(third.id, 'approved', { kind: 'human', principal: member })).rejects.toThrow(InboxDecisionForbidden)
})

it('sends an organization escalation to the owners of the deciding Space', async () => {
  const h = await fixture()
  const configured = await h.member(h.work.id, 'Configured', 'member')
  const workOwner = await h.member(h.work.id, 'Wren', 'owner')
  const labOwner = await h.member(h.lab.id, 'Lee', 'owner')
  const escalation = (from: NewInboxItem['from']) => h.draft(configured, {
    kind: 'proposal', from, basis: { trigger: 'org-decision:d1' },
  })
  // A configured principal who is not an owner still reaches the owner of their Space.
  const fromHuman = await h.ctx.humanInbox.post(escalation({ kind: 'human', principal: labOwner }))
  expect(fromHuman.to).toContain(workOwner)
  expect(fromHuman.to).not.toContain(labOwner)
  // An Agent sender is decided in its persona Space, whoever the configured principal is.
  h.setPersona(h.lab.id)
  const fromAgent = await h.ctx.humanInbox.post(escalation({ kind: 'agent', resident: RESIDENT }))
  expect(fromAgent.to).toContain(labOwner)
  expect(fromAgent.to).not.toContain(workOwner)
})

it('decides an organization escalation in the sender Spaces when its first addressee has no membership', async () => {
  const h = await fixture()
  const workOwner = await h.member(h.work.id, 'Wren', 'owner')
  const labOwner = await h.member(h.lab.id, 'Lee', 'owner')
  const sender = await h.member(h.lab.id, 'Sam', 'member')
  const item = await h.ctx.humanInbox.post(h.draft('nobody-here', {
    kind: 'proposal', from: { kind: 'human', principal: sender }, basis: { trigger: 'org-decision:d2' },
  }))
  expect(item.to).toContain(labOwner)
  expect(item.to).not.toContain(workOwner)
})

it('keeps stored recipients and logs when routing cannot store them', async () => {
  const h = await fixture()
  const alice = await h.member(h.work.id, 'Alice', 'owner')
  const bob = await h.member(h.work.id, 'Bob', 'member')
  const item = await h.ctx.humanInbox.post(h.draft(alice))
  const warnings: string[] = []
  vi.spyOn(Object.getPrototypeOf(h.ctx.logger) as typeof h.ctx.logger, 'warn')
    .mockImplementation((message: unknown) => { warnings.push(String(message)) })
  const failing = vi.spyOn(h.ctx.humanInbox as HumanInboxProvider, 'reroute').mockRejectedValue(new Error('disk full'))
  await h.space.setMember(h.work.id, bob, 'owner')
  await vi.waitFor(() => { expect(warnings.join(' ')).toContain('after an ownership change failed: Error: disk full') })
  // A failing router rejects the first pass over stored items, which registration reports.
  failing.mockRestore()
  const release = h.ctx.humanInbox.registerRecipientRouter(() => { throw new Error('router broke') })
  await vi.waitFor(() => {
    expect(warnings.join(' ')).toContain('adding recipients to stored open decisions failed: Error: router broke')
  })
  expect(h.recipients(item.id)).toEqual([alice])
  release()
  vi.restoreAllMocks()
})

it('routes open decisions that were stored before routing started', async () => {
  const media = new MemoryStorageMedia()
  let persona = ''
  const first = await boot(media, () => persona, false)
  const posted = await first.humanInbox.post({
    kind: 'draft', to: ['former'], from: { kind: 'agent', resident: RESIDENT }, title: 'Act', body: 'Body',
  })
  await first.fiber.dispose()
  const setup = new Context()
  roots.push(setup)
  await mountMemoryStorageDomain(setup, { media })
  await setup.plugin(SpaceRegistry)
  const work = await setup.spaceRegistry.createSpace('Work')
  const owner = (await setup.spaceRegistry.inviteMember(work.id, 'owner', 'Olive', 'member', 'password')).principalId
  await setup.spaceRegistry.setMember(work.id, owner, 'owner')
  persona = work.id
  await setup.fiber.dispose()
  const restarted = await boot(media, () => persona)
  await vi.waitFor(() => { expect(restarted.humanInbox.get(posted.id)?.to).toEqual(['former', owner]) })
})

it('lets only approvers decide an approval: organization owners and admins, Space owners, charter humans, fallback approvers', async () => {
  charterHumans = []
  const media = new MemoryStorageMedia()
  let persona = ''
  const ctx = new Context()
  roots.push(ctx)
  await mountMemoryStorageDomain(ctx, { media })
  await ctx.plugin(SpaceRegistry)
  const space = ctx.spaceRegistry
  const org = await space.createSpace('Org')
  const work = await space.createSpace('Work')
  const invite = async (spaceId: string, name: string, role: 'owner' | 'admin' | 'member') => {
    const id = (await space.inviteMember(spaceId, 'owner', name, 'member', 'password')).principalId
    if (role !== 'member') await space.setMember(spaceId, id, role)
    return id
  }
  const orgOwner = await invite(org.id, 'Olga', 'owner')
  const orgAdmin = await invite(org.id, 'Adam', 'admin')
  const orgMember = await invite(org.id, 'Mia', 'member')
  const workOwner = await invite(work.id, 'Wren', 'owner')
  persona = work.id
  charterHumans = ['charter-human']
  ctx.provide('organizationPagesSpace', org.id)
  ctx.provide('residents', {
    get: (id: string) => id === RESIDENT ? {
      name: 'Analyst', charter: { personaPage: { spaceId: persona }, escalation: [...charterHumans.map(principal => ({ kind: 'human', principal })), { kind: 'agent', resident: 'peer' }],
      },
    } : undefined,
    registerCharterResolver: () => () => undefined,
  } as never)
  ctx.provide('residentBindings', { boundResidentId: () => undefined } as never)
  await ctx.plugin(createHumanInboxPlugin({ clock: systemClock }), Config({ fallbackApprovers: ['fallback'] }))
  const post = (from: NewInboxItem['from']) => ctx.humanInbox.post({
    kind: 'approval', to: ['charter-human', 'fallback', orgMember], from, title: 'Approve bash', body: 'run',
  })
  const agentItem = await post({ kind: 'agent', resident: RESIDENT })
  expect(agentItem.to).toEqual(['charter-human', 'fallback', orgMember, workOwner, orgOwner, orgAdmin])
  const human = (principal: string) => ({ kind: 'human', principal }) as const
  const stray = await post({ kind: 'agent', resident: ResidentId('res-unknown') })
  expect(stray.to).toEqual(['charter-human', 'fallback', orgMember, orgOwner, orgAdmin])
  await expect(ctx.humanInbox.decide(stray.id, 'approved', human('charter-human'))).rejects.toBeInstanceOf(InboxDecisionForbidden)
  expect((await ctx.humanInbox.decide(stray.id, 'approved', human('fallback'))).state).toBe('approved')
  await expect(ctx.humanInbox.decide(agentItem.id, 'approved', human(orgMember))).rejects.toBeInstanceOf(InboxDecisionForbidden)
  expect((await ctx.humanInbox.decide(agentItem.id, 'approved', human(orgAdmin))).state).toBe('approved')
  for (const principal of [orgOwner, workOwner, 'charter-human', 'fallback']) {
    const item = await post({ kind: 'agent', resident: RESIDENT })
    expect((await ctx.humanInbox.decide(item.id, 'rejected', human(principal))).decision?.by).toEqual(human(principal))
  }
  const humanItem = await post({ kind: 'human', principal: orgMember })
  expect(humanItem.to).toEqual(['charter-human', 'fallback', orgMember, orgOwner, orgAdmin])
  await expect(ctx.humanInbox.decide(humanItem.id, 'approved', human('charter-human'))).rejects.toBeInstanceOf(InboxDecisionForbidden)
  const draft = await ctx.humanInbox.post({ kind: 'draft', to: [orgMember], from: { kind: 'agent', resident: RESIDENT }, title: 'd', body: 'b' })
  expect((await ctx.humanInbox.decide(draft.id, 'approved', human(orgMember))).state).toBe('approved')
  charterHumans = []
})

it('adds no organization approvers while the organization Space is unknown', async () => {
  charterHumans = []
  const h = await fixture()
  const alice = await h.member(h.work.id, 'Alice', 'owner')
  const item = await h.ctx.humanInbox.post(h.draft(alice, { kind: 'approval' }))
  expect(item.to).toEqual([alice])
  expect(organizationApprovers(h.ctx)).toEqual([])
  h.ctx.provide('organizationPagesSpace', 'missing')
  expect(organizationApprovers(h.ctx)).toEqual([])
  const bare = new Context()
  roots.push(bare)
  bare.provide('organizationPagesSpace', 'org')
  expect(organizationApprovers(bare)).toEqual([])
})

it.each([
  ['an owner', 'ada', 'ada'],
  ['a member', 'bo', 'bo'],
  ['a guest', 'gil', undefined],
  ['a removed member', 'rem', undefined],
  ['nobody in the Space', 'zed', undefined],
])('takes the signed-in account as the owner of a Session when it is %s', (_label, principalId, owner) => {
  const ctx = new Context()
  roots.push(ctx)
  ctx.provide('organizationPagesSpace', 'org' as never)
  ctx.provide('spaceRegistry', {
    getAccountScope: () => ({ mode: 'account', principalId }),
    listMembers: () => [
      { principalId: 'ada', role: 'owner', status: 'active' },
      { principalId: 'bo', role: 'member', status: 'active' },
      { principalId: 'gil', role: 'guest', status: 'active' },
      { principalId: 'rem', role: 'member', status: 'removed' },
    ],
  } as never)
  expect(sessionOwner(ctx)).toBe(owner)
})
