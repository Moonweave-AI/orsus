/** Open decisions follow Space ownership, using the real Space registry and human inbox. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { MemoryStorageMedia, mountMemoryStorageDomain } from '@moonweaveai/dsh-agent-loop-testkit'
import SpaceRegistry from '@moonweaveai/dsh-space'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import { systemClock } from '@moonweaveai/dsh-util-time'
import { Config, createHumanInboxPlugin, type InboxChange, type NewInboxItem } from '../src/index.ts'

const roots: Context[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(ctx => ctx.fiber.dispose())) })

const RESIDENT = ResidentId('res-analyst')

/** Boot over shared media. `routed: false` omits the Space registry, so nothing is routed. */
async function boot(media: MemoryStorageMedia, persona: () => string, routed = true) {
  const ctx = new Context()
  roots.push(ctx)
  await mountMemoryStorageDomain(ctx, { media })
  if (routed) await ctx.plugin(SpaceRegistry)
  ctx.provide('residents', {
    get: (id: string) => id === RESIDENT ? { name: 'Analyst', charter: { personaPage: { spaceId: persona() } } } : undefined,
    registerCharterResolver: () => () => undefined,
  } as never)
  ctx.provide('residentBindings', { boundResidentId: () => undefined } as never)
  await ctx.plugin(createHumanInboxPlugin({ clock: systemClock }), Config({}))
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
  vi.spyOn(h.ctx.humanInbox, 'reroute').mockRejectedValue(new Error('disk full'))
  await h.space.setMember(h.work.id, bob, 'owner')
  await vi.waitFor(() => { expect(warnings.join(' ')).toContain('after an ownership change failed: Error: disk full') })
  // A failing router rejects the first pass over stored items, which registration reports.
  vi.mocked(h.ctx.humanInbox.reroute).mockRestore()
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
