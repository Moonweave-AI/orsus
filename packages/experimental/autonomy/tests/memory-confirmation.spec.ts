/** Turn trust for memory writes, the human confirmation seam, and archived-resident tool-attempt reporting. */

import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createFakeClock, mountMemoryStorageDomain } from '@moonweaveai/orsus-agent-loop-testkit'
import { createUserMessage, ToolCallId, type MessageSource } from '@moonweaveai/orsus-llm'
import { SessionId } from '@moonweaveai/orsus-session'
import {
  createHumanInboxPlugin, Config as InboxConfig, InboxItemId,
  type HumanInboxItem, type HumanInboxService, type NewInboxItem,
} from '@moonweaveai/orsus-experimental-human-inbox'
import type { ResidentService } from '@moonweaveai/orsus-experimental-resident'
import {
  AutonomyMemoryConfirmationConflict, AutonomyMemoryConfirmationUnavailable, AutonomyMemoryConfirmationUnhandled,
  AutonomyNoRecipient, AutonomyServiceImpl,
  createHumanInboxPort, DEFAULT_MERGE_DEPLOY_PATTERNS, MEMORY_CONFIRMATION_SECTION,
  type ConfirmableFactId, type MemoryConfirmation, type MemoryConfirmationRequest,
} from '../src/index.ts'
import { agentOf, boot, charter, ResidentId, WORKTREE } from './harness.ts'

const ITEM_OPTIONS = { now: () => 0, ttlMs: 60_000 }

const FACT = 'fact-1' as ConfirmableFactId
const DECIDED_AT = new Date('2026-11-10T09:05:00.000Z')
const request: MemoryConfirmationRequest = { residentId: ResidentId('ada'), fact: FACT, statement: 'Acme pays on net 30', session: SessionId('s1') }

function say(agent: ReturnType<typeof agentOf>, source: MessageSource, text = 'run'): void {
  agent.session.append('user/message', createUserMessage({ source, content: [{ type: 'text', text }] }), { surfaceOp: 'append' })
}

describe('promptedByOwner', () => {
  it('holds for a turn on own prompts only, and ends with the turn', () => {
    const service = new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true)
    const { session } = agentOf('s-prompter')
    const own = { kind: 'user', rpcId: 'r1', ownerEntry: true } as MessageSource
    const append = (source: MessageSource): void => {
      service.observeSessionEvent(session, session.append('user/message',
        createUserMessage({ source, content: [{ type: 'text', text: 'run' }] }), { surfaceOp: 'append' }))
    }
    expect(service.promptedByOwner(session)).toBe(false)
    service.observeSessionEvent(session, session.append('turn/start', { turn: 1 }))
    expect(service.promptedByOwner(session)).toBe(false)
    append(own)
    expect(service.promptedByOwner(session)).toBe(true)
    append({ kind: 'schedule' })
    expect(service.promptedByOwner(session)).toBe(false)
    append(own)
    expect(service.promptedByOwner(session)).toBe(false)
    service.observeSessionEvent(session, session.append('turn/end', { turn: 1, reason: { kind: 'completed' } }))
    service.observeSessionEvent(session, session.append('turn/start', { turn: 2 }))
    append(own)
    expect(service.promptedByOwner(session)).toBe(true)
  })
})

describe('turnUntrusted and turnInputTrust', () => {
  it('distinguishes verified, internal, and untrusted turns while keeping the L1 cap on internal turns', () => {
    const service = new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true)
    const agent = agentOf('s-turn')
    service.registerWriteScope(() => [WORKTREE])
    expect(service.turnUntrusted(agent.session)).toBe(true)
    expect(service.turnInputTrust(agent.session)).toBe('untrusted')

    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
    const token = service.turnToken(agent.session)
    if (token === undefined) throw new Error('no turn token')
    expect(service.turnUntrusted(agent.session)).toBe(true)
    expect(service.turnInputTrust(agent.session)).toBe('untrusted')

    // Internal input allows `internal` memory storage without globally clamping routine writes.
    service.noteInput(agent.session, token, 'internal')
    expect(service.turnUntrusted(agent.session)).toBe(true)
    expect(service.turnInputTrust(agent.session)).toBe('internal')
    expect(service.evaluate(agent, 'write', { file_path: 'a' }, charter({ 'write-domain': 4 })).effectiveLevel).toBe(4)

    // Untrusted input taints the turn; a later internal input cannot untaint it.
    service.noteInput(agent.session, token, 'untrusted')
    expect(service.turnInputTrust(agent.session)).toBe('untrusted')
    service.noteInput(agent.session, token, 'internal')
    expect(service.turnInputTrust(agent.session)).toBe('untrusted')

    // Explicit verified input lifts both turnUntrusted and turnInputTrust.
    service.noteInput(agent.session, token, 'verified')
    expect(service.turnUntrusted(agent.session)).toBe(false)
    expect(service.turnInputTrust(agent.session)).toBe('verified')

    // bindTurn resets internal and verified trust.
    service.bindTurn(agent.session, token, undefined)
    expect(service.turnInputTrust(agent.session)).toBe('untrusted')
  })

  it('observes internal heartbeat duty triggers without lifting the L1 cap and ignores host context', () => {
    const service = new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true)
    const agent = agentOf('s-heartbeat')
    const push = (source: MessageSource) => {
      const event = agent.session.append('user/message', createUserMessage({ source, content: [{ type: 'text', text: 'tick' }] }), { surfaceOp: 'append' })
      service.observeSessionEvent(agent.session, event)
    }
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
    push({ kind: 'runtime-context' })
    expect(service.turnInputTrust(agent.session)).toBe('untrusted')

    push({ kind: 'duty-trigger', dutyId: 'hb', eventId: 'e1', source: 'heartbeat', trust: 'internal' })
    expect(service.turnInputTrust(agent.session)).toBe('internal')
    expect(service.turnUntrusted(agent.session)).toBe(true)

    push({ kind: 'duty-trigger', dutyId: 'hb', eventId: 'e2', source: 'web:acme.example', trust: 'untrusted' })
    expect(service.turnInputTrust(agent.session)).toBe('untrusted')
  })

  it('treats a verified duty trigger as at least internal when verifyHumanPrompts is off', () => {
    const service = new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true)
    const agent = agentOf('s-duty-verified')
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
    const event = agent.session.append(
      'user/message',
      createUserMessage({
        source: { kind: 'duty-trigger', dutyId: 'd', eventId: 'e1', source: 'schedule', trust: 'verified' },
        content: [{ type: 'text', text: 'run' }],
      }),
      { surfaceOp: 'append' },
    )
    service.observeSessionEvent(agent.session, event)
    expect(service.turnUntrusted(agent.session)).toBe(true)
    expect(service.turnInputTrust(agent.session)).toBe('internal')
  })

  it('marks the turn untrusted after a recalled untrusted fact without globally clamping routine writes to L1', () => {
    const service = new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true)
    const agent = agentOf('s-cap')
    service.registerWriteScope(() => [WORKTREE])
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
    const token = service.turnToken(agent.session)
    if (token === undefined) throw new Error('no turn token')
    service.noteInput(agent.session, token, 'verified')
    const evaluate = () => service.evaluate(agent, 'write', { file_path: 'a' }, charter({ 'write-domain': 4 }))
    expect(evaluate()).toMatchObject({ untrusted: false, effectiveLevel: 4 })
    service.noteInput(agent.session, token, 'untrusted')
    expect(evaluate()).toMatchObject({ untrusted: true, effectiveLevel: 4 })
    expect(service.turnUntrusted(agent.session)).toBe(true)
    expect(service.turnInputTrust(agent.session)).toBe('untrusted')
  })
})

describe('memory confirmation', () => {
  const make = () => new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true)

  it('fails when no inbox provider can post it', async () => {
    const service = make()
    await expect(service.requestMemoryConfirmation(request)).rejects.toBeInstanceOf(AutonomyMemoryConfirmationUnavailable)
    service.registerInbox({ postDraft: vi.fn(), postReport: vi.fn(), describeApproval: vi.fn() })
    await expect(service.requestMemoryConfirmation(request)).rejects.toMatchObject({ code: 'memory-confirmation-unavailable' })
  })

  it('refuses to post while no handler could apply an approval', async () => {
    const service = make()
    const post = vi.fn(() => Promise.resolve(InboxItemId('item-9')))
    service.registerInbox({ postDraft: vi.fn(), postReport: vi.fn(), describeApproval: vi.fn(), postMemoryConfirmation: post })
    await expect(service.requestMemoryConfirmation(request)).rejects.toBeInstanceOf(AutonomyMemoryConfirmationUnavailable)
    expect(post).not.toHaveBeenCalled()
  })

  it('posts through the registered inbox port', async () => {
    const service = make()
    service.registerMemoryConfirmation(() => Promise.resolve())
    service.registerInbox({
      postDraft: vi.fn(), postReport: vi.fn(), describeApproval: vi.fn(),
      postMemoryConfirmation: () => Promise.resolve(InboxItemId('item-9')),
    })
    expect(await service.requestMemoryConfirmation(request)).toBe('item-9')
  })

  it('keeps one handler and applies a confirmation to it until it is disposed', async () => {
    const service = make()
    const handler = vi.fn(() => Promise.resolve())
    const dispose = service.registerMemoryConfirmation(handler)
    expect(() => service.registerMemoryConfirmation(handler)).toThrow(AutonomyMemoryConfirmationConflict)
    const confirmation: MemoryConfirmation = {
      residentId: request.residentId, fact: FACT, principal: 'owner', itemId: InboxItemId('item-1'), at: DECIDED_AT,
    }
    await service.applyMemoryConfirmation(confirmation)
    expect(handler).toHaveBeenCalledWith(confirmation)
    dispose()
    await expect(service.applyMemoryConfirmation(confirmation)).rejects.toBeInstanceOf(AutonomyMemoryConfirmationUnhandled)
    expect(handler).toHaveBeenCalledOnce()
  })
})

describe('memory confirmation handler ownership', () => {
  it('keeps a newer handler when a stale registration is disposed again', async () => {
    const service = new AutonomyServiceImpl(DEFAULT_MERGE_DEPLOY_PATTERNS, () => true)
    const stale = service.registerMemoryConfirmation(() => Promise.resolve())
    stale()
    const current = vi.fn(() => Promise.resolve())
    service.registerMemoryConfirmation(current)
    stale()
    const confirmation: MemoryConfirmation = {
      residentId: request.residentId, fact: FACT, principal: 'owner', itemId: InboxItemId('item-2'), at: DECIDED_AT,
    }
    await service.applyMemoryConfirmation(confirmation)
    expect(current).toHaveBeenCalledWith(confirmation)
  })
})

describe('approved inbox decisions as input', () => {
  const make = (verifies: boolean) => new AutonomyServiceImpl(
    DEFAULT_MERGE_DEPLOY_PATTERNS, () => true, () => undefined, () => verifies, () => false,
  )
  const approval = (verdict: string): MessageSource => ({ kind: 'inbox_decision', verdict } as MessageSource)

  it('verifies a turn that has no other input when the human approved', () => {
    const service = make(true)
    const agent = agentOf('s-approved')
    service.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
    const user = agent.session.append('user/message', createUserMessage({
      source: approval('approved'), content: [{ type: 'text', text: 'approved' }],
    }), { surfaceOp: 'append' })
    service.observeSessionEvent(agent.session, user)
    expect(service.turnInputTrust(agent.session)).toBe('verified')
  })

  it('leaves the turn unverified for a rejected decision or a Session that does not verify', () => {
    const verifying = make(true)
    const rejected = agentOf('s-rejected')
    verifying.observeSessionEvent(rejected.session, rejected.session.append('turn/start', { turn: 1 }))
    verifying.observeSessionEvent(rejected.session, rejected.session.append('user/message', createUserMessage({
      source: approval('rejected'), content: [{ type: 'text', text: 'no' }],
    }), { surfaceOp: 'append' }))
    expect(verifying.turnInputTrust(rejected.session)).not.toBe('verified')

    const closed = make(false)
    const agent = agentOf('s-not-verified')
    closed.observeSessionEvent(agent.session, agent.session.append('turn/start', { turn: 1 }))
    closed.observeSessionEvent(agent.session, agent.session.append('user/message', createUserMessage({
      source: approval('approved'), content: [{ type: 'text', text: 'yes' }],
    }), { surfaceOp: 'append' }))
    expect(closed.turnInputTrust(agent.session)).not.toBe('verified')
  })
})

describe('human inbox port memory confirmation', () => {
  function inbox() {
    const posted: NewInboxItem[] = []
    const service: Pick<HumanInboxService, 'post' | 'get' | 'describeToolApproval'> = {
      post: (item) => {
        posted.push(item)
        return Promise.resolve({
          id: InboxItemId('item-1'), kind: item.kind, to: item.to, from: item.from, title: item.title, body: item.body,
          basis: item.basis ?? {}, section: item.section ?? item.kind, state: 'open', createdAt: 1,
        } as HumanInboxItem)
      },
      get: () => undefined,
      describeToolApproval: () => ({ approved: () => false, decision: () => undefined, release: () => {} }),
    }
    return { posted, service }
  }

  it('posts a proposal to the charter humans without the interrupted-session trigger prefix', async () => {
    const { posted, service } = inbox()
    const port = createHumanInboxPort(service, () => ['alice'], [], 2000, ITEM_OPTIONS)
    expect(await port.postMemoryConfirmation?.(request)).toBe('item-1')
    expect(posted[0]).toMatchObject({
      kind: 'proposal', to: ['alice'], section: MEMORY_CONFIRMATION_SECTION, from: { kind: 'agent', resident: 'ada' },
      basis: { trigger: 'memory-confirmation:s1', facts: [FACT] },
    })
    expect(posted[0]?.body).toContain('Acme pays on net 30')
  })

  it('refuses without a recipient', async () => {
    const { posted, service } = inbox()
    const port = createHumanInboxPort(service, () => [], [], 2000, ITEM_OPTIONS)
    await expect(port.postMemoryConfirmation?.(request)).rejects.toBeInstanceOf(AutonomyNoRecipient)
    expect(posted).toEqual([])
  })
})

describe('autonomy memory confirmation over the real human inbox', () => {
  async function bootInboxHost(state: 'active' | 'archived' = 'active') {
    const clock = createFakeClock(DECIDED_AT)
    const followup = vi.fn()
    const host = await boot({ fallbackApprovers: ['fallback'] }, [], 'native', async (ctx) => {
      await mountMemoryStorageDomain(ctx, {})
      const residents: Pick<ResidentService, 'get' | 'threads' | 'openThread'> = {
        get: id => ({
          id, name: 'Ada', state, charterRevision: 1, createdAt: 1,
          charter: { ...charter({}, id), escalation: [{ kind: 'human' as const, principal: 'alice' }] },
        }),
        threads: () => [],
        openThread: () => Promise.resolve({ status: 'idle', followup } as never),
      }
      ctx.provide('residents', residents as ResidentService)
      await ctx.plugin(createHumanInboxPlugin({ clock }), InboxConfig({}))
    })
    return { ...host, clock, followup }
  }

  it('applies human approval without waking the resident, logs handler failures, and drains in-flight work on disposal', async () => {
    const host = await bootInboxHost()
    const agent = agentOf('s-confirm', host.ctx)
    host.bind(agent, charter({}, 'ada'))
    host.ctx.provide('agents', { get: () => ({ status: 'idle', session: agent.session, followup: host.followup }) } as never)

    // 1. Successful approval applies the confirmation with decision timestamp and does NOT wake the idle agent.
    const applied: MemoryConfirmation[] = []
    let disposeHandler = host.ctx.autonomy.registerMemoryConfirmation((confirmation) => {
      applied.push(confirmation)
      return Promise.resolve()
    })
    const itemId = await host.ctx.autonomy.requestMemoryConfirmation({ ...request, session: agent.id })
    await host.ctx.humanInbox.decide(itemId, 'approved', { kind: 'human', principal: 'alice' })
    await vi.waitFor(() => { expect(applied).toHaveLength(1) })
    expect(applied[0]).toEqual({
      residentId: request.residentId, fact: FACT, principal: 'alice', itemId, at: DECIDED_AT,
    })
    expect(host.followup).not.toHaveBeenCalled()
    disposeHandler()

    // 2. Failing handler is caught and logged.
    const warn = vi.spyOn(host.ctx.logger, 'warn').mockImplementation(() => {})
    disposeHandler = host.ctx.autonomy.registerMemoryConfirmation(() => Promise.reject(new Error('storage offline')))
    const failingId = await host.ctx.autonomy.requestMemoryConfirmation({ ...request, session: agent.id })
    await host.ctx.humanInbox.decide(failingId, 'approved', { kind: 'human', principal: 'alice' })
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`applying the memory confirmation of '${failingId}' failed`))
    })
    warn.mockRestore()
    disposeHandler()

    // 3. Disposing autonomy awaits an in-flight confirmation before completing.
    let release!: () => void
    let started!: () => void
    const entered = new Promise<void>((resolve) => { started = resolve })
    const gate = new Promise<void>((resolve) => { release = resolve })
    let finished = false
    host.ctx.autonomy.registerMemoryConfirmation(async () => {
      started()
      await gate
      finished = true
    })
    const slowId = await host.ctx.autonomy.requestMemoryConfirmation({ ...request, session: agent.id })
    await host.ctx.humanInbox.decide(slowId, 'approved', { kind: 'human', principal: 'alice' })
    await entered
    let disposed = false
    const disposing = host.ctx.fiber.dispose().then(() => { disposed = true })
    await Promise.resolve()
    expect(disposed).toBe(false)
    expect(finished).toBe(false)
    release()
    await disposing
    expect(finished).toBe(true)
    expect(disposed).toBe(true)
  })

  it('emits autonomy/archived-resident-tool-attempt for stale-handle tool executions and ignores unreadable bindings', async () => {
    const host = await bootInboxHost('archived')
    onTestFinished(() => host.ctx.fiber.dispose())
    const attempts: [string, string, string][] = []
    host.ctx.on('autonomy/archived-resident-tool-attempt', (residentId, sessionId, toolName) => {
      attempts.push([residentId, sessionId, toolName])
    })
    const agent = agentOf('s-stale', host.ctx)
    host.bind(agent, charter({}, 'ada'))
    await host.ctx.tools.execute({
      signal: new AbortController().signal, callId: ToolCallId('late-1'), name: 'read', arguments: {}, agent,
    })
    expect(attempts).toEqual([['ada', 's-stale', 'read']])

    // An unreadable ancestor chain or agentless tool execution is safely ignored by the tools/result observer.
    await host.ctx.tools.execute({
      signal: new AbortController().signal, callId: ToolCallId('late-no-agent'), name: 'read', arguments: {},
    })
    const orphan = agentOf('s-orphan', host.ctx)
    const broken = vi.spyOn(host.ctx.residentBindings, 'boundResidentId').mockImplementation(() => { throw new Error('broken') })
    try {
      await host.ctx.tools.execute({
        signal: new AbortController().signal, callId: ToolCallId('late-2'), name: 'read', arguments: {}, agent: orphan,
      })
    } finally {
      broken.mockRestore()
    }
    expect(attempts).toEqual([['ada', 's-stale', 'read']])
  })
})

export { say }
