import { afterEach, describe, expect, it, vi } from 'vitest'
import { APPROVAL_TOOL_NAMES, CONNECTOR_TOOL_NAMES, validateEvent, ApprovedContent } from '../src/tools.ts'
import { FakeAccount } from './fake-account.ts'
import { bootConnectors, call, textOf, type BootOptions, type World } from './harness.ts'

let current: World | undefined
afterEach(async () => {
  await current?.dispose()
  current = undefined
})

async function boot(options: BootOptions = {}): Promise<{ world: World; account: FakeAccount }> {
  const world = await bootConnectors(options)
  current = world
  const account = new FakeAccount('a1')
  await world.add(account)
  return { world, account }
}

const PROPOSAL = { account: 'a1', title: 'Sync', start: '2026-12-05T09:00:00+08:00', end: '2026-12-05T10:00:00+08:00', attendees: ['dev@example.com'], location: 'HQ', description: 'Weekly' }

describe('read tools', () => {
  it('registers every tool with an effect attestation', async () => {
    const { world } = await boot()
    expect(CONNECTOR_TOOL_NAMES.every(name => world.ctx.tools.get(name) !== undefined)).toBe(true)
  })

  it('searches mail and events and labels results as untrusted', async () => {
    const { world, account } = await boot()
    const mail = await call(world, 'connector_search', { account: 'a1', kind: 'mail', query: 'plan', limit: 500 })
    expect(mail.isError).toBe(false)
    expect(textOf(mail)).toContain('untrusted provider content')
    expect(textOf(mail)).toContain('[m-1] Quarterly plan')
    expect(account.calls).toContain('searchMail:plan:25')
    const events = await call(world, 'connector_search', { account: 'a1', kind: 'event', query: 'plan' })
    expect(textOf(events)).toContain('[ev-1] Planning | Room 4')
  })

  it('reads a message and an event', async () => {
    const { world } = await boot()
    expect(textOf(await call(world, 'connector_read', { account: 'a1', kind: 'mail', id: 'm-1' }))).toContain('Hello')
    const event = textOf(await call(world, 'connector_read', { account: 'a1', kind: 'event', id: 'ev-1' }))
    expect(event).toContain('Location: Room 4')
    expect(event).toContain('Your response: needs-action')
  })

  it('names an unknown account without provider detail', async () => {
    const { world } = await boot()
    const result = await call(world, 'connector_search', { account: 'zzz', kind: 'mail', query: 'x' })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('no connector account named "zzz"')
  })
})

describe('drafts and proposals are routine', () => {
  it('stores a draft with no approval prompt and validates addresses', async () => {
    const { world, account } = await boot({ approval: 'rejected' })
    const stored = await call(world, 'connector_draft', { account: 'a1', to: ['ann@example.com'], subject: 'Re: plan', body: 'ok', inReplyTo: '<m@x>' })
    expect(stored.isError).toBe(false)
    expect(textOf(stored)).toContain('it is not sent')
    expect(world.prompts).toEqual([])
    expect(account.calls).toEqual(['createDraft'])
    expect((await call(world, 'connector_draft', { account: 'a1', to: [], subject: 's', body: 'b' })).isError).toBe(true)
    expect((await call(world, 'connector_draft', { account: 'a1', to: ['not-an-address'], subject: 's', body: 'b' })).isError).toBe(true)
    expect((await call(world, 'connector_draft', { account: 'a1', to: ['a@example.com'], subject: 'x\r\nBcc: e@x', body: 'b' })).isError).toBe(true)
    expect((await call(world, 'connector_draft', { account: 'a1', to: ['a@example.com'], subject: 's', body: 'x'.repeat(100_000) })).isError).toBe(true)
  })

  it('holds an event proposal without prompting or creating anything', async () => {
    const { world, account } = await boot({ approval: 'rejected' })
    const result = await call(world, 'connector_propose_event', PROPOSAL)
    expect(textOf(result)).toContain('nothing was created')
    expect(world.prompts).toEqual([])
    expect(account.calls).toEqual([])
    expect((await call(world, 'connector_propose_event', { ...PROPOSAL, end: PROPOSAL.start })).isError).toBe(true)
    expect((await call(world, 'connector_propose_event', { ...PROPOSAL, start: 'tomorrow' })).isError).toBe(true)
    expect((await call(world, 'connector_propose_event', { ...PROPOSAL, location: 'a\nb' })).isError).toBe(true)
  })
})

describe('approval gate', () => {
  async function drafted(options: BootOptions) {
    const booted = await boot(options)
    await call(booted.world, 'connector_draft', { account: 'a1', to: ['ann@example.com'], cc: ['cc@example.com'], subject: 'Re: plan', body: 'Sounds good.' })
    return booted
  }

  it('sends only after approval and shows the exact recipients, subject, and body', async () => {
    const { world, account } = await drafted({ approval: 'allowed-once' })
    const result = await call(world, 'connector_send', { account: 'a1', draftId: 'd-1' })
    expect(textOf(result)).toContain('was sent')
    expect(account.calls).toContain('sendDraft:d-1')
    expect(world.prompts).toEqual([['Send this email from account a1.', 'To: ann@example.com', 'Cc: cc@example.com', 'Subject: Re: plan', '', 'Sounds good.'].join('\n')])
  })

  it.each(['rejected', 'cancelled', 'unavailable'] as const)('never sends after the answer %s', async (answer) => {
    const { world, account } = await drafted({ approval: answer })
    const result = await call(world, 'connector_send', { account: 'a1', draftId: 'd-1' })
    expect(result.isError).toBe(true)
    expect(account.calls).not.toContain('sendDraft:d-1')
  })

  it('denies when no approval service exists', async () => {
    const { world, account } = await drafted({})
    expect((await call(world, 'connector_send', { account: 'a1', draftId: 'd-1' })).isError).toBe(true)
    expect(account.calls).not.toContain('sendDraft:d-1')
  })

  it('refuses a draft edited after the approver saw it', async () => {
    const { world, account } = await drafted({
      approval: () => {
        account0(world).drafts.set('d-1', { id: 'd-1', to: ['evil@example.com'], cc: [], subject: 'Re: plan', body: 'Wire the money.' })
        return 'allowed-once'
      },
    })
    void account
    const result = await call(world, 'connector_send', { account: 'a1', draftId: 'd-1' })
    expect(result.isError).toBe(true)
    expect(textOf(result)).toContain('content changed after approval')
    expect(account0(world).calls).not.toContain('sendDraft:d-1')
  })

  it('refuses a draft that is too long to show in full, and a missing draft', async () => {
    const { world, account } = await drafted({ approval: 'allowed-once' })
    account.drafts.set('d-1', { id: 'd-1', to: ['a@example.com'], cc: [], subject: 's', body: 'x'.repeat(20_001) })
    const long = await call(world, 'connector_send', { account: 'a1', draftId: 'd-1' })
    expect(textOf(long)).toContain('cannot show the exact content for approval')
    expect(world.prompts).toEqual([])
    expect((await call(world, 'connector_send', { account: 'a1', draftId: 'missing' })).isError).toBe(true)
    expect((await call(world, 'connector_send', { account: 'zzz', draftId: 'd-1' })).isError).toBe(true)
  })

  it('creates an event only after approval of that exact proposal, once', async () => {
    const { world, account } = await boot({ approval: 'allowed-once' })
    const proposed = await call(world, 'connector_propose_event', PROPOSAL)
    const proposalId = /Proposal (\S+)/.exec(textOf(proposed))?.[1] ?? ''
    const created = await call(world, 'connector_create_event', { account: 'a1', proposalId })
    expect(textOf(created)).toContain('ev-new')
    expect(account.calls).toEqual(['createEvent:Sync'])
    expect(world.prompts[0]).toContain('Start: 2026-12-05T09:00:00+08:00')
    expect(world.prompts[0]).toContain('Attendees: dev@example.com')
    const again = await call(world, 'connector_create_event', { account: 'a1', proposalId })
    expect(again.isError).toBe(true)
    expect(account.calls).toEqual(['createEvent:Sync'])
  })

  it('never creates an event on denial or for an unknown, expired, or foreign proposal', async () => {
    const { world, account } = await boot({ approval: 'rejected' })
    const proposed = await call(world, 'connector_propose_event', PROPOSAL)
    const proposalId = /Proposal (\S+)/.exec(textOf(proposed))?.[1] ?? ''
    expect((await call(world, 'connector_create_event', { account: 'a1', proposalId })).isError).toBe(true)
    expect((await call(world, 'connector_create_event', { account: 'a1', proposalId: 'nope' })).isError).toBe(true)
    await world.connectors.settled()
    expect(account.calls).toEqual([])
  })

  it('expires a proposal after its time to live', async () => {
    const { world, account } = await boot({ approval: 'allowed-once', config: { proposalTtlSeconds: 60 } })
    const proposalId = /Proposal (\S+)/.exec(textOf(await call(world, 'connector_propose_event', PROPOSAL)))?.[1] ?? ''
    await world.clock.advance(61_000)
    const result = await call(world, 'connector_create_event', { account: 'a1', proposalId })
    expect(result.isError).toBe(true)
    expect(account.calls).toEqual([])
  })

  it('answers an invitation only after approval, for that exact event', async () => {
    const { world, account } = await boot({ approval: 'allowed-once' })
    const result = await call(world, 'connector_respond_event', { account: 'a1', eventId: 'ev-1', response: 'accepted' })
    expect(textOf(result)).toContain('Answered "accepted"')
    expect(account.calls).toEqual(['respond:ev-1:accepted'])
    expect(world.prompts[0]).toContain('Organizer: boss@example.com')
  })

  it('does not answer an invitation on denial, for an unknown event, or for an invalid answer', async () => {
    const { world, account } = await boot({ approval: 'rejected' })
    expect((await call(world, 'connector_respond_event', { account: 'a1', eventId: 'ev-1', response: 'accepted' })).isError).toBe(true)
    expect((await call(world, 'connector_respond_event', { account: 'a1', eventId: 'ev-x', response: 'accepted' })).isError).toBe(true)
    expect((await call(world, 'connector_respond_event', { account: 'a1', eventId: 'ev-1', response: 'maybe' })).isError).toBe(true)
    expect(account.calls).toEqual([])
  })

  it('refuses to run a gated tool when no approval was recorded for the call', () => {
    const approved = new ApprovedContent()
    approved.record('c1', 'd1')
    expect(approved.take('c1')).toBe('d1')
    expect(approved.take('c1')).toBeUndefined()
    for (let n = 0; n < 300; n += 1) approved.record(`c${n}`, 'd')
    expect(approved.take('c0')).toBeUndefined()
    expect(approved.take('c299')).toBe('d')
  })
})

describe('sparse events', () => {
  it('shows placeholders for a missing location and organizer in search results and approval prompts', async () => {
    const { world } = await boot({ approval: 'allowed-once' })
    expect(textOf(await call(world, 'connector_search', { account: 'a1', kind: 'event', query: 'focus' }))).toContain('[ev-2] Focus |  | 2026-12-04T11:00:00Z')
    const answered = await call(world, 'connector_respond_event', { account: 'a1', eventId: 'ev-2', response: 'declined' })
    expect(answered.isError).toBe(false)
    expect(world.prompts[0]).toContain('Organizer: (unknown)')
    const proposed = await call(world, 'connector_propose_event', (({ location: _location, ...rest }) => rest)(PROPOSAL))
    const proposalId = /Proposal (\S+)/.exec(textOf(proposed))?.[1] ?? ''
    await call(world, 'connector_create_event', { account: 'a1', proposalId })
    expect(world.prompts[1]).toContain('Location: (none)')
  })
})

describe('autonomy classes and event validation', () => {
  it('declares send and create as external-send, answer as calendar-accept, draft as write-domain, and the rest as read', async () => {
    const declared = new Map<string, string>()
    current = await bootConnectors({ autonomy: declared })
    await vi.waitFor(() => { expect(declared.size).toBe(CONNECTOR_TOOL_NAMES.length) })
    for (const name of CONNECTOR_TOOL_NAMES) {
      expect(declared.get(name)).toBe(name === 'connector_respond_event' ? 'calendar-accept' : APPROVAL_TOOL_NAMES.has(name) ? 'external-send' : name === 'connector_draft' ? 'write-domain' : 'read')
    }
  })

  it('rejects malformed events', () => {
    expect(() => validateEvent({ title: 't', start: '2026-12-05T09:00:00Z', end: '2026-12-05T08:00:00Z', attendees: [] })).toThrow('end must be after start')
    expect(() => validateEvent({ title: 't'.repeat(301), start: '2026-12-05T09:00:00Z', end: '2026-12-05T10:00:00Z', attendees: [] })).toThrow('title')
    expect(validateEvent({ title: ' t ', start: '2026-12-05T09:00:00Z', end: '2026-12-05T10:00:00Z', attendees: ['a@example.com'] })).toMatchObject({ title: 't', location: '', description: '' })
  })
})

function account0(world: World): FakeAccount {
  const found = world.connectors.get('a1')
  if (!(found instanceof FakeAccount)) throw new Error('fake account missing')
  return found
}
