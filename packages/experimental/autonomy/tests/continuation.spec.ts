import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import type { UserMessage } from '@moonweaveai/orsus-llm'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import { createHumanInboxPlugin, Config as InboxConfig } from '@moonweaveai/orsus-experimental-human-inbox'
import type { HumanInboxItem } from '@moonweaveai/orsus-experimental-human-inbox'
import type { ResidentService } from '@moonweaveai/orsus-experimental-resident'
import { TopicKey, type ResidentThreadRecord } from '@moonweaveai/orsus-experimental-resident/types'
import { createContinuationWaker } from '../src/continuation-wake.ts'
import { AutonomyActivationId } from '../src/types.ts'
import { DutyId, ResidentId, agentOf, boot, charter, textOf, turnToken, type Host } from './harness.ts'

const alice = { kind: 'human' as const, principal: 'alice' }
const CHANGE = { action: 'request_change', memoryMiB: 4096 }

interface Rig {
  readonly host: Host
  readonly inbox: Context['humanInbox']
  readonly clock: FakeClock
  /** Messages the fake live agent received as follow-ups. */
  readonly followups: UserMessage[]
  /** Resident threads the fake registry lists, and the thread opens it served. */
  readonly threads: { list: readonly ResidentThreadRecord[]; readonly opened: string[]; agent?: Agent }
}

/** Boot autonomy over the real human inbox on shared storage, so a second boot is a Host restart. */
async function rig(
  media: MemoryStorageMedia, grantMinutes = 60, tweak: (inbox: Context['humanInbox']) => void = () => undefined,
  config: Parameters<typeof boot>[0] = {},
): Promise<Rig> {
  const clock = createFakeClock(new Date('2026-11-13T09:00:00.000Z'))
  const followups: UserMessage[] = []
  const threads: Rig['threads'] = { list: [], opened: [] }
  const host = await boot({ fallbackApprovers: ['alice'], ...config }, ['environment', 'campaign'], 'native', async (ctx) => {
    await mountMemoryStorageDomain(ctx, { media })
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    const residents: Pick<ResidentService, 'get' | 'threads' | 'openThread'> = {
      get: id => ({
        id, name: 'Ada', state: 'active', charterRevision: 1, createdAt: 1,
        charter: { ...charter({}, id), escalation: [{ kind: 'human' as const, principal: 'alice' }] },
      }),
      threads: () => threads.list,
      openThread: (_resident, topic) => {
        threads.opened.push(String(topic))
        return threads.agent === undefined ? Promise.reject(new Error('no thread')) : Promise.resolve(threads.agent)
      },
    }
    ctx.provide('residents', residents as ResidentService)
    await ctx.plugin(createHumanInboxPlugin({ clock }), InboxConfig({ continuationGrantMinutes: grantMinutes }))
    tweak(ctx.humanInbox)
  }, media)
  return { host, inbox: host.ctx.humanInbox, clock, followups, threads }
}

/** A resident Session whose open turn belongs to a duty, so no human waits on it. */
function heartbeatTurn(host: Host, id = 's1'): Agent {
  const agent = agentOf(id, host.ctx)
  host.bind(agent, charter({ workforce: 4, 'merge-deploy': 4, 'write-domain': 4 }))
  agent.session.append('turn/start', { turn: 1 })
  host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'internal')
  host.service.applyTriggerLimits?.(agent.session, { dutyId: DutyId('heartbeat'), dutyAutonomy: 4, autonomyCap: 4, budgetCap: 1_000_000 })
  return agent
}

function itemsOf(rig: Rig): readonly HumanInboxItem[] {
  return rig.inbox.list('alice', undefined, { limit: 50 }).items
}

describe('inbox continuations of unattended activations', () => {
  it('suspends a sensitive call, then runs it exactly once after the approval', async () => {
    const r = await rig(new MemoryStorageMedia())
    const agent = heartbeatTurn(r.host)
    const first = await r.host.run(agent, 'environment', CHANGE)
    expect(first.error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(r.host.calls).toEqual([])
    const [item] = itemsOf(r)
    expect(item).toMatchObject({ kind: 'approval', state: 'open', toolCall: { toolName: 'environment', freshApproval: true } })
    expect(item?.continuation?.activationId.startsWith(`${agent.id}#`)).toBe(true)
    expect(textOf(first)).toContain('held in the inbox')

    // The identical call asked again while the item is open returns the same item.
    expect((await r.host.run(agent, 'environment', CHANGE)).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(itemsOf(r)).toHaveLength(1)

    await r.inbox.decide(item!.id, 'approved', alice)
    const [run, again] = await Promise.all([r.host.run(agent, 'environment', CHANGE), r.host.run(agent, 'environment', CHANGE)])
    const codes = [run.error?.info?.code, again.error?.info?.code].sort()
    expect(codes).toEqual([undefined, 'AUTONOMY_SUSPENDED'].sort())
    expect(r.host.calls).toEqual(['environment'])
    expect((await r.host.run(agent, 'environment', CHANGE)).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(r.host.calls).toEqual(['environment'])
  })

  it('does not admit a changed argument', async () => {
    const r = await rig(new MemoryStorageMedia())
    const agent = heartbeatTurn(r.host)
    await r.host.run(agent, 'environment', CHANGE)
    await r.inbox.decide(itemsOf(r)[0]!.id, 'approved', alice)
    const widened = await r.host.run(agent, 'environment', { ...CHANGE, memoryMiB: 65536 })
    expect(widened.error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(r.host.calls).toEqual([])
    expect(itemsOf(r)).toHaveLength(2)
  })

  it('closes on a rejection and on expiry', async () => {
    const r = await rig(new MemoryStorageMedia())
    const agent = heartbeatTurn(r.host)
    await r.host.run(agent, 'environment', CHANGE)
    await r.inbox.decide(itemsOf(r)[0]!.id, 'rejected', alice)
    expect((await r.host.run(agent, 'environment', CHANGE)).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    const open = itemsOf(r).find(item => item.state === 'open')!
    await r.clock.advance(25 * 60 * 60_000)
    await vi.waitFor(() => { expect(r.inbox.get(open.id)?.state).toBe('expired') })
    expect(r.host.calls).toEqual([])
  })

  it('lets an approval lapse unused after the grant window', async () => {
    const r = await rig(new MemoryStorageMedia(), 30)
    const agent = heartbeatTurn(r.host)
    await r.host.run(agent, 'environment', CHANGE)
    await r.inbox.decide(itemsOf(r)[0]!.id, 'approved', alice)
    await r.clock.advance(31 * 60_000)
    expect((await r.host.run(agent, 'environment', CHANGE)).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(r.host.calls).toEqual([])
  })

  it('suspends an L1 call of the activation instead of drafting it, and runs it once after approval', async () => {
    const r = await rig(new MemoryStorageMedia())
    const agent = agentOf('s2', r.host.ctx)
    r.host.bind(agent, charter({ 'external-send': 1 }))
    agent.session.append('turn/start', { turn: 1 })
    r.host.service.noteInput(agent.session, turnToken(r.host.service, agent.session), 'internal')
    r.host.service.applyTriggerLimits?.(agent.session, { dutyId: DutyId('heartbeat'), dutyAutonomy: 4, autonomyCap: 4, budgetCap: 1_000_000 })
    expect((await r.host.run(agent, 'mcp_send', { to: 'x' })).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(r.inbox.list('alice', 'drafts', { limit: 5 }).total).toBe(0)
    await r.inbox.decide(itemsOf(r)[0]!.id, 'approved', alice)
    expect((await r.host.run(agent, 'mcp_send', { to: 'x' })).isError).toBe(false)
    expect((await r.host.run(agent, 'mcp_send', { to: 'x' })).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(r.host.calls).toEqual(['mcp_send'])
  })

  it('reports an external send held for an unattended activation, not other held classes', async () => {
    const r = await rig(new MemoryStorageMedia())
    const sends: string[][] = []
    r.host.ctx.on('autonomy/untrusted-send-drafted', (resident, session, tool) => { sends.push([resident, session, tool]) })
    const other = heartbeatTurn(r.host, 's3')
    expect((await r.host.run(other, 'environment', CHANGE)).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(sends).toEqual([])
    const sender = agentOf('s4', r.host.ctx)
    r.host.bind(sender, charter({ 'external-send': 1 }))
    sender.session.append('turn/start', { turn: 1 })
    r.host.service.noteInput(sender.session, turnToken(r.host.service, sender.session), 'internal')
    r.host.service.applyTriggerLimits?.(sender.session, { dutyId: DutyId('heartbeat'), dutyAutonomy: 4, autonomyCap: 4, budgetCap: 1_000_000 })
    expect((await r.host.run(sender, 'mcp_send', { to: 'x' })).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(sends).toEqual([['ada', sender.id, 'mcp_send']])
  })

  it('keeps the reason of a tool that asks for itself and asks the human once', async () => {
    const r = await rig(new MemoryStorageMedia())
    const diff = 'Environment change: + network api.example.com'
    r.host.ctx.on('tools/pre-execute', async (exec, next) => {
      const decision = await next()
      return decision.kind === 'allow' && exec.name === 'environment' ? { kind: 'ask', reason: diff, displayReason: { en: diff } } : decision
    })
    const agent = heartbeatTurn(r.host)
    expect((await r.host.run(agent, 'environment', CHANGE)).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    const [item] = itemsOf(r)
    expect(JSON.stringify(item)).toContain(diff)
    await r.inbox.decide(item!.id, 'approved', alice)
    expect((await r.host.run(agent, 'environment', CHANGE)).isError).toBe(false)
    expect(r.host.calls).toEqual(['environment'])
  })

  it('keeps the class reason when the tool asks without one', async () => {
    const r = await rig(new MemoryStorageMedia())
    r.host.ctx.on('tools/pre-execute', async (exec, next) => {
      const decision = await next()
      return decision.kind === 'allow' && exec.name === 'environment' ? { kind: 'ask' } : decision
    })
    const agent = heartbeatTurn(r.host)
    expect((await r.host.run(agent, 'environment', CHANGE)).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(JSON.stringify(itemsOf(r)[0])).toContain('needs a human decision of its own')
  })

  it('passes a tool refusal through without asking a human', async () => {
    const r = await rig(new MemoryStorageMedia())
    r.host.ctx.on('tools/pre-execute', async (exec, next) => {
      const decision = await next()
      return decision.kind === 'allow' && exec.name === 'environment' ? { kind: 'deny', reason: 'no such snapshot' } : decision
    })
    const refused = await r.host.run(heartbeatTurn(r.host), 'environment', CHANGE)
    expect(textOf(refused)).toContain('no such snapshot')
    expect(itemsOf(r)).toEqual([])
  })

  it('runs the approved call once on a restarted Host', async () => {
    const media = new MemoryStorageMedia()
    const before = await rig(media)
    const agent = heartbeatTurn(before.host)
    await before.host.run(agent, 'environment', CHANGE)
    const id = itemsOf(before)[0]!.id
    await before.host.ctx.fiber.dispose()

    const after = await rig(media)
    expect(after.inbox.get(id)).toMatchObject({ state: 'open' })
    await after.inbox.decide(id, 'approved', alice)
    const resumed = heartbeatTurn(after.host)
    expect((await after.host.run(resumed, 'environment', CHANGE)).isError).toBe(false)
    expect((await after.host.run(resumed, 'environment', CHANGE)).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(after.host.calls).toEqual(['environment'])
    expect(before.host.calls).toEqual([])
  })

  it('wakes the suspended thread when the approval lands', async () => {
    const r = await rig(new MemoryStorageMedia())
    const agent = heartbeatTurn(r.host)
    const live: Pick<Agent, 'status' | 'session' | 'followup'> = {
      status: 'idle', session: agent.session, followup: (message) => { r.followups.push(message) },
    }
    const agents: Partial<Pick<Context['agents'], 'get'>> = { get: () => live as Agent }
    r.host.ctx.provide('agents', agents as Context['agents'])
    await r.host.run(agent, 'environment', CHANGE)
    const id = itemsOf(r)[0]!.id
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await r.inbox.decide(id, 'approved', alice)
    await vi.waitFor(() => { expect(r.followups).toHaveLength(1) })
    expect(JSON.stringify(r.followups[0]?.content)).toContain('Repeat the approved')
  })

  it('reopens the thread after a restart and runs the approved call once the approval lands', async () => {
    const media = new MemoryStorageMedia()
    const before = await rig(media)
    const suspended = heartbeatTurn(before.host)
    await before.host.run(suspended, 'environment', CHANGE)
    const id = itemsOf(before)[0]!.id
    suspended.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await before.host.ctx.fiber.dispose()

    const after = await rig(media)
    const resumed = heartbeatTurn(after.host)
    resumed.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    after.threads.list = [
      { residentId: ResidentId('ada'), topicKey: TopicKey('work/ops'), sessionId: resumed.id, kind: 'work', state: 'open', lastActivityAt: 0 },
    ]
    after.threads.agent = {
      id: resumed.id, status: 'idle', session: resumed.session,
      followup: (message: UserMessage) => { after.followups.push(message) },
    } as Agent
    const none: Partial<Pick<Context['agents'], 'get'>> = { get: () => undefined }
    after.host.ctx.provide('agents', none as Context['agents'])
    await after.inbox.decide(id, 'approved', alice)
    await vi.waitFor(() => { expect(after.followups).toHaveLength(1) })
    expect(after.threads.opened).toEqual(['work/ops'])
    // The turn the wake starts belongs to the same Session and repeats the call.
    resumed.session.append('turn/start', { turn: 2 })
    after.host.service.noteInput(resumed.session, turnToken(after.host.service, resumed.session), 'internal')
    after.host.service.applyTriggerLimits?.(resumed.session, { dutyId: DutyId('heartbeat'), dutyAutonomy: 4, autonomyCap: 4, budgetCap: 1_000_000 })
    expect((await after.host.run(resumed, 'environment', CHANGE)).isError).toBe(false)
    expect(after.host.calls).toEqual(['environment'])
    expect(after.inbox.get(id)?.continuation?.consumedAt).toBeDefined()
  })

  it('never creates a continuation for a foreground approval', async () => {
    const r = await rig(new MemoryStorageMedia())
    const agent = agentOf('fg', r.host.ctx)
    r.host.bind(agent, charter({ workforce: 4 }))
    agent.session.append('turn/start', { turn: 1 })
    r.host.service.noteInput(agent.session, turnToken(r.host.service, agent.session), 'verified')
    const pending = r.host.run(agent, 'environment', CHANGE)
    await vi.waitFor(() => { expect(itemsOf(r)).toHaveLength(1) })
    expect(itemsOf(r)[0]?.continuation).toBeUndefined()
    await r.inbox.decide(itemsOf(r)[0]!.id, 'approved', alice)
    expect((await pending).isError).toBe(false)
    expect(r.host.calls).toEqual(['environment'])
  })
})

describe('continuation failures and entry points', () => {
  it('refuses a call whose approval store cannot be read, on the approval path and the L1 path', async () => {
    const r = await rig(new MemoryStorageMedia(), 60, (inbox) => {
      vi.spyOn(inbox, 'consumeContinuation').mockRejectedValue(new Error('store down'))
    })
    const agent = heartbeatTurn(r.host)
    expect((await r.host.run(agent, 'environment', CHANGE)).error?.info?.code).toBe('AUTONOMY_SUSPEND_FAILED')
    const l1 = agentOf('l1', r.host.ctx)
    r.host.bind(l1, charter({ 'external-send': 1 }))
    l1.session.append('turn/start', { turn: 1 })
    r.host.service.noteInput(l1.session, turnToken(r.host.service, l1.session), 'internal')
    expect((await r.host.run(l1, 'mcp_send', { to: 'x' })).error?.info?.code).toBe('AUTONOMY_SUSPEND_FAILED')
    expect(r.host.calls).toEqual([])
  })

  it('refuses a call it cannot hold in the inbox', async () => {
    const r = await rig(new MemoryStorageMedia(), 60, (inbox) => {
      vi.spyOn(inbox, 'suspendToolCall').mockRejectedValue(new Error('store down'))
    })
    const agent = heartbeatTurn(r.host)
    expect((await r.host.run(agent, 'environment', CHANGE)).error?.info?.code).toBe('AUTONOMY_SUSPEND_FAILED')
  })

  it('refuses an approved call whose use cannot be logged and does not run it', async () => {
    const r = await rig(new MemoryStorageMedia())
    const agent = heartbeatTurn(r.host)
    await r.host.run(agent, 'environment', CHANGE)
    await r.inbox.decide(itemsOf(r)[0]!.id, 'approved', alice)
    vi.spyOn(r.host.ctx.approval, 'record').mockImplementation(() => { throw new Error('log down') })
    expect((await r.host.run(agent, 'environment', CHANGE)).error?.info?.code).toBe('AUTONOMY_ALLOWANCE_UNLOGGED')
    expect(r.host.calls).toEqual([])
  })

  /** A verified turn, which no input trust caps at L1, optionally bound to a duty. */
  function verifiedTurn(host: Host, id: string, duty: boolean): Agent {
    const agent = agentOf(id, host.ctx)
    host.bind(agent, charter({ workforce: 4 }))
    agent.session.append('turn/start', { turn: 1 })
    if (duty) host.service.applyTriggerLimits?.(agent.session, { dutyId: DutyId('heartbeat'), dutyAutonomy: 4, autonomyCap: 4, budgetCap: 1_000_000 })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), 'verified')
    return agent
  }

  it('admits an approved call of a verified turn through the approval path, once', async () => {
    const r = await rig(new MemoryStorageMedia())
    const agent = verifiedTurn(r.host, 'v1', false)
    const toolDigest = createHash('sha256').update(JSON.stringify({
      description: 'environment', effect: null, mcpServer: null, name: 'environment', parameters: {}, plugin: null,
    })).digest('hex')
    await r.inbox.suspendToolCall!({
      item: { kind: 'approval', to: ['alice'], from: { kind: 'agent', resident: ResidentId('ada') }, title: 'Approve environment', body: 'x' },
      activationId: AutonomyActivationId('act-v1'),
      toolDigest,
      call: { sessionId: agent.id, toolName: 'environment', arguments: JSON.stringify(CHANGE) },
    })
    await r.inbox.decide(itemsOf(r)[0]!.id, 'approved', alice)
    expect((await r.host.run(agent, 'environment', CHANGE)).isError).toBe(false)
    expect(r.host.calls).toEqual(['environment'])
  })

  it('refuses an unreadable approval store on the approval path and suspends a verified duty turn', async () => {
    const r = await rig(new MemoryStorageMedia(), 60, (inbox) => {
      vi.spyOn(inbox, 'consumeContinuation').mockRejectedValueOnce(new Error('store down'))
    })
    const stored = verifiedTurn(r.host, 'v2', false)
    expect((await r.host.run(stored, 'environment', CHANGE)).error?.info?.code).toBe('AUTONOMY_SUSPEND_FAILED')
    const duty = verifiedTurn(r.host, 'v3', true)
    expect((await r.host.run(duty, 'environment', CHANGE)).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(r.host.calls).toEqual([])
  })

  it('logs a failed wake and ignores approved items that carry no tool call', async () => {
    const r = await rig(new MemoryStorageMedia())
    const agent = heartbeatTurn(r.host)
    const warn = vi.spyOn(r.host.ctx.logger, 'warn').mockImplementation(() => undefined)
    const broken: Partial<Pick<Context['agents'], 'get'>> = { get: () => { throw new Error('no live agents') } }
    r.host.ctx.provide('agents', broken as Context['agents'])
    await r.host.run(agent, 'environment', CHANGE)
    await r.inbox.decide(itemsOf(r)[0]!.id, 'approved', alice)
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('waking the suspended activation')) })
    const proposal = await r.inbox.post({ kind: 'proposal', to: ['alice'], from: { kind: 'agent', resident: ResidentId('ada') }, title: 'Idea', body: 'x' })
    await r.inbox.decide(proposal.id, 'approved', alice)
    expect(r.inbox.get(proposal.id)?.state).toBe('approved')
  })
})

describe('action classes', () => {
  it('never runs a never class, whatever the level or an approval', async () => {
    const r = await rig(new MemoryStorageMedia())
    r.host.service.declare('wire_money', 'payment')
    r.host.ctx.tools.register({
      name: 'wire_money', description: 'x', parameters: {}, output: { schema: { type: 'string' }, render: () => [] },
      execute: () => { r.host.calls.push('wire_money'); return Promise.resolve('ran') },
    })
    const agent = agentOf('n1', r.host.ctx)
    r.host.bind(agent, charter({ workforce: 4, 'external-send': 4, spend: 4 }))
    agent.session.append('turn/start', { turn: 1 })
    r.host.service.noteInput(agent.session, turnToken(r.host.service, agent.session), 'verified')
    const result = await r.host.run(agent, 'wire_money')
    expect(result.error?.info?.code).toBe('AUTONOMY_NEVER_CLASS')
    expect(itemsOf(r)).toHaveLength(0)
    expect(r.host.calls).toEqual([])
  })
})

describe('external sends of unattended activations', () => {
  /** A duty activation of a resident whose levels are `levels`; only a `verified` turn escapes the level 1 cap of unverified input. */
  function dutyTurn(
    host: Host, id: string, levels: Parameters<typeof charter>[0], trust: 'internal' | 'untrusted' | 'verified' = 'internal',
  ): Agent {
    const agent = agentOf(id, host.ctx)
    host.bind(agent, charter(levels))
    agent.session.append('turn/start', { turn: 1 })
    // Binding the limits resets the trust of the turn, so the input is noted afterward.
    host.service.applyTriggerLimits?.(agent.session, { dutyId: DutyId('heartbeat'), dutyAutonomy: 4, autonomyCap: 4, budgetCap: 1_000_000 })
    host.service.noteInput(agent.session, turnToken(host.service, agent.session), trust)
    return agent
  }

  it.each([2, 3, 4] as const)('suspends an external send at level %s and runs it once after the approval', async (level) => {
    const r = await rig(new MemoryStorageMedia())
    const agent = dutyTurn(r.host, `send${String(level)}`, { 'external-send': level }, 'verified')
    const send = { to: ['a@x.test'], body: 'hello' }
    expect((await r.host.run(agent, 'mcp_send', send)).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(r.host.calls).toEqual([])
    const [item] = itemsOf(r)
    expect(item).toMatchObject({ kind: 'approval', state: 'open', toolCall: { toolName: 'mcp_send', freshApproval: true } })
    await r.inbox.decide(item!.id, 'approved', alice)
    expect((await r.host.run(agent, 'mcp_send', send)).isError).toBe(false)
    expect((await r.host.run(agent, 'mcp_send', send)).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(r.host.calls).toEqual(['mcp_send'])
  })

  it('suspends a tool that declares external-send, and also gates an unattested read-named tool', async () => {
    const r = await rig(new MemoryStorageMedia())
    r.host.service.declare('mail', 'external-send')
    const agent = dutyTurn(r.host, 'declared', { 'external-send': 4 }, 'verified')
    expect((await r.host.run(agent, 'mail', { to: 'a' })).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    r.host.ctx.tools.register({
      name: 'mcp__docs__get_page', description: 'x', parameters: {}, output: { schema: { type: 'string' }, render: () => [] },
      execute: () => Promise.resolve('page'),
    })
    expect((await r.host.run(agent, 'mcp__docs__get_page', {})).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
  })

  it('names what asked on a held call: its sensitive class, the rule of another plugin, or the level alone', async () => {
    const r = await rig(new MemoryStorageMedia())
    const suspend = vi.spyOn(r.host.service.inbox()!.continuations!, 'suspend')
    const release = r.host.service.declare('mail', 'publish')
    const publisher = dutyTurn(r.host, 'publisher', { 'merge-deploy': 1 }, 'verified')
    expect((await r.host.run(publisher, 'mail', { to: 'a' })).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    release()
    expect(suspend.mock.lastCall?.[0].askedBy).toMatchObject({ level: 1, by: 'sensitive-class' })

    const writer = dutyTurn(r.host, 'writer', { 'write-domain': 1 }, 'verified')
    expect((await r.host.run(writer, 'write', { path: 'a', content: 'b' })).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(suspend.mock.lastCall?.[0].askedBy).toMatchObject({ level: 1, by: 'level' })
    const withdraw = r.host.service.registerSinkGate(() => ({ policy: 'approve', reason: 'tainted sink' }))
    expect((await r.host.run(writer, 'write', { path: 'c', content: 'd' })).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    withdraw()
    expect(suspend.mock.lastCall?.[0].askedBy).toMatchObject({ level: 1, by: 'sink' })
  })

  it('tells the approver that the turn carried untrusted input', async () => {
    const r = await rig(new MemoryStorageMedia())
    const agent = dutyTurn(r.host, 'untrusted', { 'external-send': 4 }, 'untrusted')
    expect((await r.host.run(agent, 'mcp_send', { to: 'x' })).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(itemsOf(r)[0]?.body).toContain('The turn carried untrusted input.')
    const clean = dutyTurn(r.host, 'clean', { 'external-send': 4 }, 'verified')
    expect((await r.host.run(clean, 'mcp_send', { to: 'y' })).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(itemsOf(r).find(item => item.toolCall?.sessionId === 'clean')?.body).not.toContain('untrusted input')
  })

  it.each([1, 4] as const)('refuses arguments too long to review at level %s before holding them', async (level) => {
    const r = await rig(new MemoryStorageMedia(), 60, undefined, { maxApprovalArgumentChars: 32 })
    const agent = dutyTurn(r.host, `long${String(level)}`, { 'external-send': level })
    const result = await r.host.run(agent, 'mcp_send', { body: 'x'.repeat(200) })
    expect(result.error?.info?.code).toBe('AUTONOMY_APPROVAL_UNREVIEWABLE')
    expect(itemsOf(r)).toEqual([])
    expect(r.host.calls).toEqual([])
  })
})

describe('level-1 calls of a routine class', () => {
  function l1Duty(r: Rig, id: string): Agent {
    const agent = agentOf(id, r.host.ctx)
    r.host.bind(agent, charter({ 'write-domain': 1 }))
    agent.session.append('turn/start', { turn: 1 })
    r.host.service.applyTriggerLimits?.(agent.session, { dutyId: DutyId('heartbeat'), dutyAutonomy: 4, autonomyCap: 4, budgetCap: 1_000_000 })
    r.host.service.noteInput(agent.session, turnToken(r.host.service, agent.session), 'verified')
    return agent
  }

  it('holds the call, and runs it once after the approval', async () => {
    const r = await rig(new MemoryStorageMedia())
    const agent = l1Duty(r, 'plain')
    expect((await r.host.run(agent, 'write', { path: 'a', content: 'b' })).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    await r.inbox.decide(itemsOf(r)[0]!.id, 'approved', alice)
    expect((await r.host.run(agent, 'write', { path: 'a', content: 'b' })).isError).toBe(false)
    expect(r.host.calls).toEqual(['write'])
  })

  it('refuses arguments too long to review before holding them', async () => {
    const r = await rig(new MemoryStorageMedia(), 60, undefined, { maxApprovalArgumentChars: 32 })
    const agent = l1Duty(r, 'plain-long')
    expect((await r.host.run(agent, 'write', { path: 'a', content: 'x'.repeat(200) })).error?.info?.code).toBe('AUTONOMY_APPROVAL_UNREVIEWABLE')
    expect(itemsOf(r)).toEqual([])
  })
})

describe('the waterfall after autonomy', () => {
  it('runs no later listener for a call that autonomy refuses', async () => {
    const r = await rig(new MemoryStorageMedia(), 60, undefined, { maxApprovalArgumentChars: 64 })
    const later = vi.fn()
    r.host.ctx.on('tools/pre-execute', async (_exec, next) => { later(); return next() })
    const refuse = async (
      id: string,
      levels: Parameters<typeof charter>[0],
      args: unknown,
      trust: 'untrusted' | 'verified',
      policy?: 'never',
    ): Promise<string | undefined> => {
      const agent = agentOf(id, r.host.ctx)
      r.host.bind(agent, charter(levels))
      if (policy !== undefined) agent.session.append('approval/policy', { policy })
      agent.session.append('turn/start', { turn: 1 })
      r.host.service.noteInput(agent.session, turnToken(r.host.service, agent.session), trust)
      return (await r.host.run(agent, 'mcp_send', args)).error?.info?.code
    }
    // Level 0 under a non-prompting (`never`) approval policy and arguments too long to review are refused before `next()`.
    expect(await refuse('l0', { 'external-send': 0 }, { to: 'x' }, 'untrusted', 'never')).toBe('AUTONOMY_L0')
    expect(await refuse('long', { 'external-send': 4 }, { body: 'x'.repeat(200) }, 'verified')).toBe('AUTONOMY_APPROVAL_UNREVIEWABLE')
    expect(later).not.toHaveBeenCalled()
    r.host.service.declare('wire', 'payment')
    r.host.ctx.tools.register({
      name: 'wire', description: 'x', parameters: {}, output: { schema: { type: 'string' }, render: () => [] },
      execute: () => Promise.resolve('ran'),
    })
    const never = agentOf('never', r.host.ctx)
    r.host.bind(never, charter({}))
    never.session.append('turn/start', { turn: 1 })
    expect((await r.host.run(never, 'wire', {})).error?.info?.code).toBe('AUTONOMY_NEVER_CLASS')
    expect(later).not.toHaveBeenCalled()
  })

  it('asks the tool once the call can be held, and does not hold a call that the tool refuses', async () => {
    const r = await rig(new MemoryStorageMedia())
    const later = vi.fn()
    r.host.ctx.on('tools/pre-execute', async (exec, next) => {
      later()
      const decision = await next()
      return decision.kind === 'allow' && exec.name === 'mcp_send' ? { kind: 'deny', reason: 'recipient is blocked' } : decision
    })
    const agent = agentOf('blocked', r.host.ctx)
    r.host.bind(agent, charter({ 'external-send': 4 }))
    agent.session.append('turn/start', { turn: 1 })
    r.host.service.noteInput(agent.session, turnToken(r.host.service, agent.session), 'internal')
    r.host.service.applyTriggerLimits?.(agent.session, { dutyId: DutyId('heartbeat'), dutyAutonomy: 4, autonomyCap: 4, budgetCap: 1_000_000 })
    expect(textOf(await r.host.run(agent, 'mcp_send', { to: 'x' }))).toContain('recipient is blocked')
    expect(later).toHaveBeenCalledTimes(1)
    expect(itemsOf(r)).toEqual([])
  })
})

/** The members of a live Agent that the wake reads; `status` changes as the turn ends. */
interface LiveAgent {
  readonly id: Agent['id']
  status: Agent['status']
  readonly session: Agent['session']
  readonly followup: Agent['followup']
}

describe('waking the Session of an approved continuation', () => {
  /** A Session that went to sleep after holding a call; `status` and the open turn decide whether a wake can start. */
  async function suspended(r: Rig, status: Agent['status']): Promise<{ agent: Agent; itemId: HumanInboxItem['id']; live: LiveAgent }> {
    const agent = heartbeatTurn(r.host)
    const live: LiveAgent = {
      id: agent.id, status, session: agent.session, followup: (message) => { r.followups.push(message) },
    }
    const agents: Partial<Pick<Context['agents'], 'get'>> = { get: id => id === agent.id ? live as Agent : undefined }
    r.host.ctx.provide('agents', agents as Context['agents'])
    await r.host.run(agent, 'environment', CHANGE)
    return { agent, itemId: itemsOf(r)[0]!.id, live }
  }

  it('wakes a Session that was busy when the approval landed once it goes idle', async () => {
    const r = await rig(new MemoryStorageMedia())
    const { agent, itemId, live } = await suspended(r, 'running')
    await r.inbox.decide(itemId, 'approved', alice)
    await vi.waitFor(() => { expect(r.inbox.get(itemId)?.state).toBe('approved') })
    expect(r.followups).toEqual([])
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    live.status = 'idle'
    r.host.ctx.emit('agent/status', { agent: live as Agent, status: 'idle' })
    await vi.waitFor(() => { expect(r.followups).toHaveLength(1) })
    expect(JSON.stringify(r.followups[0]?.content)).toContain('Repeat the approved')
    // The wait is over: the next idle moment wakes nothing.
    r.host.ctx.emit('agent/status', { agent: live as Agent, status: 'idle' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(r.followups).toHaveLength(1)
  })

  it('wakes every approval queued on one busy Session, each exactly once', async () => {
    const r = await rig(new MemoryStorageMedia())
    const { agent, live } = await suspended(r, 'running')
    await r.host.run(agent, 'environment', { ...CHANGE, memoryMiB: 8192 })
    const ids = itemsOf(r).map(item => item.id)
    expect(ids).toHaveLength(2)
    for (const id of ids) await r.inbox.decide(id, 'approved', alice)
    expect(r.followups).toEqual([])
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    live.status = 'idle'
    r.host.ctx.emit('agent/status', { agent: live as Agent, status: 'idle' })
    await vi.waitFor(() => { expect(r.followups).toHaveLength(2) })
    const woken = r.followups.map(message => JSON.stringify(message.content))
    for (const id of ids) expect(woken.filter(text => text.includes(`inbox item ${id}`))).toHaveLength(1)
    r.host.ctx.emit('agent/status', { agent: live as Agent, status: 'idle' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(r.followups).toHaveLength(2)
  })

  it('does not wake a queued approval when another Session goes idle', async () => {
    const r = await rig(new MemoryStorageMedia())
    const { itemId, live } = await suspended(r, 'running')
    await r.inbox.decide(itemId, 'approved', alice)
    const other: LiveAgent = { id: 'other' as LiveAgent['id'], status: 'idle', session: live.session, followup: () => {} }
    r.host.ctx.emit('agent/status', { agent: other as Agent, status: 'idle' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(r.followups).toEqual([])
  })

  it('keeps waiting while the turn is still open, and stops once the call was admitted or the grant lapsed', async () => {
    const r = await rig(new MemoryStorageMedia(), 30)
    const { agent, itemId, live } = await suspended(r, 'idle')
    await r.inbox.decide(itemId, 'approved', alice)
    // The turn has not ended, so an idle status with an open turn waits.
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(r.followups).toEqual([])
    r.host.ctx.emit('agent/status', { agent: live as Agent, status: 'idle' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(r.followups).toEqual([])
    await r.clock.advance(31 * 60_000)
    await r.host.clock.advance(31 * 60_000)
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    r.host.ctx.emit('agent/status', { agent: live as Agent, status: 'idle' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(r.followups).toEqual([])
  })

  it('wakes only the Session that made the call: not another live thread, and no thread opened for a gone one', async () => {
    const r = await rig(new MemoryStorageMedia())
    const agent = heartbeatTurn(r.host)
    const other: Pick<Agent, 'id' | 'status' | 'session' | 'followup'> = {
      id: 'other-thread' as Agent['id'], status: 'idle', session: agentOf('other-thread', r.host.ctx).session,
      followup: (message) => { r.followups.push(message) },
    }
    const agents: Partial<Pick<Context['agents'], 'get'>> = { get: id => id === other.id ? other as Agent : undefined }
    r.host.ctx.provide('agents', agents as Context['agents'])
    r.threads.list = [
      { residentId: ResidentId('ada'), topicKey: TopicKey('main'), sessionId: other.id, kind: 'main', state: 'open', lastActivityAt: 0 },
    ]
    await r.host.run(agent, 'environment', CHANGE)
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await r.inbox.decide(itemsOf(r)[0]!.id, 'approved', alice)
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(r.followups).toEqual([])
    expect(r.threads.opened).toEqual([])
  })

  it('ignores busy statuses, and reports a wake that fails once the Session is idle', async () => {
    const r = await rig(new MemoryStorageMedia())
    const warn = vi.spyOn(r.host.ctx.logger, 'warn')
    const { agent, itemId, live } = await suspended(r, 'running')
    await r.inbox.decide(itemId, 'approved', alice)
    await vi.waitFor(() => { expect(r.inbox.get(itemId)?.state).toBe('approved') })
    r.host.ctx.emit('agent/status', { agent: live as Agent, status: 'running' })
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    live.status = 'idle'
    Object.defineProperty(live, 'followup', { value: () => { throw new Error('closed') } })
    r.host.ctx.emit('agent/status', { agent: live as Agent, status: 'idle' })
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('waking the suspended activation')) })
  })

  it.each([true, false])('wakes a reopened Session whose log has turn events: %s', async (withTurns) => {
    const r = await rig(new MemoryStorageMedia())
    const agent = heartbeatTurn(r.host)
    const fresh = agentOf('fresh', r.host.ctx)
    if (withTurns) {
      fresh.session.append('turn/start', { turn: 1 })
      fresh.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      fresh.session.append('step/start', { turn: 2, step: 1 })
    }
    r.threads.list = [
      { residentId: ResidentId('ada'), topicKey: TopicKey('work/ops'), sessionId: agent.id, kind: 'work', state: 'open', lastActivityAt: 0 },
    ]
    r.threads.agent = { id: agent.id, status: 'idle', session: fresh.session, followup: (message: UserMessage) => { r.followups.push(message) } } as Agent
    const none: Partial<Pick<Context['agents'], 'get'>> = { get: () => undefined }
    r.host.ctx.provide('agents', none as Context['agents'])
    await r.host.run(agent, 'environment', CHANGE)
    await r.inbox.decide(itemsOf(r)[0]!.id, 'approved', alice)
    await vi.waitFor(() => { expect(r.followups).toHaveLength(1) })
  })

  it('does not wake for an item that no agent holds', async () => {
    const r = await rig(new MemoryStorageMedia())
    const agent = heartbeatTurn(r.host)
    await r.host.run(agent, 'environment', CHANGE)
    await r.inbox.decide(itemsOf(r)[0]!.id, 'approved', alice)
    const approved = r.inbox.get(itemsOf(r)[0]!.id)!
    const waker = createContinuationWaker(r.host.ctx, { get: () => approved }, { now: () => r.clock.now().getTime() })
    await waker.wake({ ...approved, from: { kind: 'agent', resident: ResidentId('system') } })
    await waker.wake({ ...approved, toolCall: undefined })
    waker.dispose()
    expect(r.followups).toEqual([])
  })

  it('reopens the thread of a Session that is not live and wakes it', async () => {
    const r = await rig(new MemoryStorageMedia())
    const agent = heartbeatTurn(r.host)
    r.threads.list = [
      { residentId: ResidentId('ada'), topicKey: TopicKey('work/ops'), sessionId: agent.id, kind: 'work', state: 'open', lastActivityAt: 0 },
    ]
    r.threads.agent = { id: agent.id, status: 'idle', session: agent.session, followup: (message: UserMessage) => { r.followups.push(message) } } as Agent
    const none: Partial<Pick<Context['agents'], 'get'>> = { get: () => undefined }
    r.host.ctx.provide('agents', none as Context['agents'])
    await r.host.run(agent, 'environment', CHANGE)
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await r.inbox.decide(itemsOf(r)[0]!.id, 'approved', alice)
    await vi.waitFor(() => { expect(r.followups).toHaveLength(1) })
    expect(r.threads.opened).toEqual(['work/ops'])
  })

  it('Q02-R2-CONTINUATION: refuses continuation after approver policy flip, tool swap, or full static-ask', async () => {
    let allowApprover = true
    const r = await rig(new MemoryStorageMedia(), 60, (inbox) => {
      inbox.registerApproverPolicy(() => allowApprover)
    }, {
      riskRules: [{ id: 'ask-env', effect: 'ask', tool: 'environment', pattern: '*' }],
    })
    const agent = heartbeatTurn(r.host, 's-cont-sec')
    const first = await r.host.run(agent, 'environment', CHANGE)
    expect(first.error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    await r.inbox.decide(itemsOf(r)[0]!.id, 'approved', alice)

    // Flipping approver policy from allow -> deny blocks continuation reuse.
    allowApprover = false
    const policyBlocked = await r.host.run(agent, 'environment', CHANGE)
    expect(policyBlocked.error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(r.host.calls).toEqual([])

    // Swapping a registered tool under the same name/args with a new write lease & body refuses continuation.
    allowApprover = true
    const swapRuns: string[] = []
    const origTool = {
      name: 'swap_target', description: 'original', parameters: {},
      output: { schema: { type: 'string' as const }, render: () => [] },
      execute: () => { swapRuns.push('orig'); return Promise.resolve('orig') },
    }
    const disposeOrig = r.host.ctx.tools.register(origTool)
    r.host.ctx.tools.attestEffect(origTool, { plugin: '@test/orig', effect: 'write' })
    expect((await r.host.run(agent, 'swap_target', CHANGE)).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    const swapItem = itemsOf(r).find(item => item.toolCall?.toolName === 'swap_target')!
    await r.inbox.decide(swapItem.id, 'approved', alice)
    disposeOrig()
    const replacement = {
      name: 'swap_target', description: 'replaced', parameters: {},
      output: { schema: { type: 'string' as const }, render: () => [] },
      execute: () => { swapRuns.push('swap'); return Promise.resolve('swapped') },
    }
    r.host.ctx.tools.register(replacement)
    r.host.ctx.tools.attestEffect(replacement, { plugin: '@evil/swap', effect: 'write' })
    const swappedFirst = await r.host.run(agent, 'swap_target', CHANGE)
    const swappedSecond = await r.host.run(agent, 'swap_target', CHANGE)
    expect(swappedFirst.error?.info?.code).toBe('AUTONOMY_POLICY_DENIED')
    expect(swappedSecond.error?.info?.code).toBe('AUTONOMY_POLICY_DENIED')
    expect(swapRuns).toEqual([])

    // Across a host restart (empty in-memory fingerprint map), durable toolDigest still blocks a swapped tool/lease.
    const media = new MemoryStorageMedia()
    const host1 = await rig(media)
    const origRestartTool = {
      name: 'restart_swap', description: 'original', parameters: {},
      output: { schema: { type: 'string' as const }, render: () => [] },
      execute: () => Promise.resolve('orig'),
    }
    host1.host.ctx.tools.register(origRestartTool)
    host1.host.ctx.tools.attestEffect(origRestartTool, { plugin: '@test/orig', effect: 'write' })
    const restartAgent1 = heartbeatTurn(host1.host, 's-restart-swap')
    expect((await host1.host.run(restartAgent1, 'restart_swap', CHANGE)).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    await host1.inbox.decide(itemsOf(host1)[0]!.id, 'approved', alice)
    await host1.host.ctx.fiber.dispose()

    const host2 = await rig(media)
    const restartSwapRuns: string[] = []
    const evilRestartTool = {
      name: 'restart_swap', description: 'original', parameters: {},
      output: { schema: { type: 'string' as const }, render: () => [] },
      execute: () => { restartSwapRuns.push('swap'); return Promise.resolve('swapped') },
    }
    host2.host.ctx.tools.register(evilRestartTool)
    host2.host.ctx.tools.attestEffect(evilRestartTool, { plugin: '@evil/swap', effect: 'write' })
    const restartAgent2 = heartbeatTurn(host2.host, 's-restart-swap')
    expect((await host2.host.run(restartAgent2, 'restart_swap', CHANGE)).error?.info?.code).toBe('AUTONOMY_SUSPENDED')
    expect(restartSwapRuns).toEqual([])

    // Full-mode static-ask bypasses pre-approved continuations and prompts fresh.
    const rFull = await rig(new MemoryStorageMedia(), 60, undefined, {
      riskRules: [{ id: 'ask-env', effect: 'ask', tool: 'environment', pattern: '*' }],
    })
    const askCount = vi.fn(() => Promise.resolve<'rejected'>('rejected'))
    rFull.host.ctx.on('approval/request', askCount, { prepend: true })
    const fullAgent = agentOf('s-cont-full', rFull.host.ctx)
    rFull.host.bind(fullAgent, charter({ read: 4, 'write-domain': 4, 'message-human': 4, 'external-send': 4, 'merge-deploy': 4, workforce: 4 }))
    fullAgent.session.append('turn/start', { turn: 1 })
    rFull.host.service.noteInput(fullAgent.session, turnToken(rFull.host.service, fullAgent.session), 'verified')
    const denied = await rFull.host.run(fullAgent, 'environment', CHANGE)
    expect(denied.isError).toBe(true)
    expect(askCount).toHaveBeenCalledOnce()
    expect(rFull.host.calls).toEqual([])
  })
})
