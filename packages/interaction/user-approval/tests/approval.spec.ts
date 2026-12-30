import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent, AgentRegistry } from '@moonweaveai/orsus-agent'
import { ToolCallId } from '@moonweaveai/orsus-llm'
import { carrierKeyOf, createScope } from '@moonweaveai/orsus-scope'
import type { Scope } from '@moonweaveai/orsus-scope'
import SessionStore, { Session, SessionId } from '@moonweaveai/orsus-session'
import type { SessionEvent } from '@moonweaveai/orsus-session'
import SystemPrompt from '@moonweaveai/orsus-system-prompt'
import ApprovalService, { ApprovalOutcome, ApprovalRequest, ApprovalRequestId, setApprovalPolicy } from '@moonweaveai/orsus-user-approval'
import type { ApprovalRequestEvent } from '../src/types.ts'

let fakeSessionCounter = 0

/**
 * A minimal Agent stand-in backed by a real Session — the service reaches
 * `agent.session.append` and indexed log reads. Seeded inside an open turn by
 * default (request()'s turn-enclosure precondition); pass `'idle'` or `'closed'`
 * to stage idle/closed logs. Returns the recorded audit appends alongside the fake.
 */
function fakeAgent(turnState: 'open' | 'idle' | 'closed' = 'open'): { agent: Agent; appended: Array<{ type: string; data: Record<string, unknown> }> } {
  const real = Session.create(SessionId(`fake-approval-${++fakeSessionCounter}`))
  if (turnState !== 'idle') real.append('turn/start', { turn: 1 })
  if (turnState === 'closed') real.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const appended: Array<{ type: string; data: Record<string, unknown> }> = []
  const baseAppend = real.append.bind(real)
  const session: Partial<Session> = {
    id: real.id,
    header: real.header,
    get seq() { return real.seq },
    eventAt: seq => real.eventAt(seq),
    snapshotEvents: (fromSeq, toSeqExclusive) => real.snapshotEvents(fromSeq, toSeqExclusive),
    append: ((type: Parameters<Session['append']>[0], data: Parameters<Session['append']>[1]) => {
      const event = baseAppend(type, data)
      appended.push({ type: event.type, data: { ...event.data } })
      return event
    }),
  }
  const agent = { id: real.id, session: session as Session } as Partial<Agent> as Agent
  return { agent, appended }
}

async function mounted(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(ApprovalService)
  return ctx
}

function requestOf(agent: Agent, overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return { agent, toolName: 'echo', ...overrides }
}

describe('ApprovalService.request', () => {
  it('says "for this job" only in a Session in which a machine started a job', async () => {
    const ctx = await mounted()
    const seen: Array<boolean | undefined> = []
    ctx.on('approval/request', (request) => {
      seen.push(request.jobScoped)
      return Promise.resolve('allowed-once')
    })
    await ctx.approval.request(requestOf(fakeAgent().agent))
    const job = fakeAgent()
    job.agent.session.append('session/grants-ended', {}, { ignorable: true })
    await ctx.approval.request(requestOf(job.agent))
    expect(seen).toEqual([undefined, true])
  })

  it('passes what is similar to the answerer and to a replayed request', async () => {
    const ctx = await mounted()
    const { agent } = fakeAgent()
    const similar = { en: 'docker commands', zh: 'docker 命令' }
    const seen: unknown[] = []
    const answered = Promise.withResolvers<'allowed-once'>()
    ctx.on('approval/request', (request) => {
      seen.push(request.similar)
      return answered.promise
    })
    const outcome = ctx.approval.request(requestOf(agent, { similar }))
    await vi.waitFor(() => { expect(seen).toHaveLength(1) })
    expect(ctx.approval.replayPending(agent.session.id)).toBe(1)
    await vi.waitFor(() => { expect(seen).toHaveLength(2) })
    expect(seen).toEqual([similar, similar])
    answered.resolve('allowed-once')
    await expect(outcome).resolves.toBe('allowed-once')
  })

  it('throws before appending anything when no turn has ever opened (idle ask)', async () => {
    const ctx = await mounted()
    const { agent, appended } = fakeAgent('idle')

    await expect(ctx.approval.request(requestOf(agent))).rejects.toThrow(/outside an open turn/)
    expect(appended).toHaveLength(0)
  })

  it('throws between turns — a closed turn does not satisfy the enclosure precondition', async () => {
    const ctx = await mounted()
    const { agent, appended } = fakeAgent('closed')

    await expect(ctx.approval.request(requestOf(agent))).rejects.toThrow(/outside an open turn/)
    expect(appended).toHaveLength(0)
  })

  it('fails closed to unavailable when nobody listens, auditing the asked/decided pair', async () => {
    const ctx = await mounted()
    const { agent, appended } = fakeAgent()

    const outcome = await ctx.approval.request(requestOf(agent, { callId: ToolCallId('call-1'), reason: 'hook says ask' }))

    expect(outcome).toBe('unavailable')
    expect(appended.map(e => e.type)).toEqual(['approval/asked', 'approval/decided'])
    const [asked, decided] = appended
    expect(asked?.data).toMatchObject({ toolName: 'echo', callId: 'call-1', reason: 'hook says ask' })
    expect(decided?.data).toMatchObject({ outcome: 'unavailable' })
    expect(decided?.data['id']).toBe(asked?.data['id'])
  })

  it('omits absent optional fields from the asked audit event', async () => {
    const ctx = await mounted()
    const { agent, appended } = fakeAgent()

    await ctx.approval.request(requestOf(agent))

    expect(Object.keys(appended[0]?.data ?? {}).sort()).toEqual(['id', 'toolName'])
  })

  it('dispatches the fields of the request with its issued id, scoped to the asking agent, and audits it', async () => {
    const ctx = await mounted()
    const { agent, appended } = fakeAgent()
    let scope!: Scope
    const scopeFiber = await ctx.plugin(Object.assign((inner: Context) => {
      scope = createScope(inner, agent)
    }, { inject: ['approval'] }))
    let received: ApprovalRequest | undefined
    let carrier: unknown
    scope.ctx.on('approval/request', function (req) {
      received = req
      carrier = carrierKeyOf(this)
      return Promise.resolve<ApprovalOutcome>('allowed-once')
    })
    const request = requestOf(agent, {
      toolName: 'scoped-tool',
      callId: ToolCallId('scoped-call'),
      reason: 'scoped reason',
    })

    await expect(ctx.approval.request(request)).resolves.toBe('allowed-once')
    expect(carrier).toBe(agent)
    expect(received).toEqual({
      ...request,
      requestId: appended[0]?.data['id'],
      signal: expect.any(AbortSignal) as AbortSignal,
    })
    expect(received?.agent).toBe(agent)
    expect(request).not.toHaveProperty('requestId')
    expect(appended).toHaveLength(2)
    expect(appended[0]?.data).toMatchObject({
      toolName: 'scoped-tool',
      callId: 'scoped-call',
      reason: 'scoped reason',
    })
    expect(appended[1]?.data).toMatchObject({ outcome: 'allowed-once' })
    expect(appended[1]?.data['id']).toBe(appended[0]?.data['id'])
    await scopeFiber.dispose()
  })

  it('contains an approval/asked observer throw after append and still completes the pair', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(ApprovalService)
    const session = ctx.sessions.create(SessionId('asked-observer-throw'))
    session.append('turn/start', { turn: 1 })
    const agent = { id: session.id, session } as Partial<Agent> as Agent
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    ctx.on('session/event', (_session, event) => {
      if (event.type === 'approval/asked') throw new Error('observer failed after asked append')
    })
    ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-once'))

    await expect(ctx.approval.request(requestOf(agent))).resolves.toBe('allowed-once')

    const audit = session.snapshotEvents().filter(event => event.type.startsWith('approval/'))
    const asked = session.snapshotEvents().find((event): event is SessionEvent<'approval/asked'> => event.type === 'approval/asked')
    const decided = session.snapshotEvents().find((event): event is SessionEvent<'approval/decided'> => event.type === 'approval/decided')
    expect(audit.map(event => event.type)).toEqual(['approval/asked', 'approval/decided'])
    expect(decided?.data.id).toBe(asked?.data.id)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('session/event listener threw: Error: observer failed after asked append'))
  })

  it('contains an approval/decided observer throw after append and still resolves', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(ApprovalService)
    const session = ctx.sessions.create(SessionId('decided-observer-throw'))
    session.append('turn/start', { turn: 1 })
    const agent = { id: session.id, session } as Partial<Agent> as Agent
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    ctx.on('session/event', (_session, event) => {
      if (event.type === 'approval/decided') throw new Error('observer failed after decided append')
    })
    ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('rejected'))

    await expect(ctx.approval.request(requestOf(agent))).resolves.toBe('rejected')

    const audit = session.snapshotEvents().filter(event => event.type.startsWith('approval/'))
    const asked = session.snapshotEvents().find((event): event is SessionEvent<'approval/asked'> => event.type === 'approval/asked')
    const decided = session.snapshotEvents().find((event): event is SessionEvent<'approval/decided'> => event.type === 'approval/decided')
    expect(audit.map(event => event.type)).toEqual(['approval/asked', 'approval/decided'])
    expect(decided?.data).toMatchObject({ id: asked?.data.id, outcome: 'rejected' })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('session/event listener threw: Error: observer failed after decided append'))
  })

  it('propagates an append failure that prevented audit log growth', async () => {
    const ctx = await mounted()
    const failure = new Error('append failed before log growth')
    const log = Session.create(SessionId('append-failure'))
    log.append('turn/start', { turn: 1 })
    const failingSession: Partial<Session> = {
      id: log.id,
      header: log.header,
      get seq() { return log.seq },
      eventAt: seq => log.eventAt(seq),
      snapshotEvents: (fromSeq, toSeqExclusive) => log.snapshotEvents(fromSeq, toSeqExclusive),
      append: () => { throw failure },
    }
    const agent = { id: log.id, session: failingSession as Session } as Partial<Agent> as Agent

    await expect(ctx.approval.request(requestOf(agent))).rejects.toBe(failure)
  })

  it('returns the first answering listener outcome (single decision slot)', async () => {
    const ctx = await mounted()
    const { agent } = fakeAgent()
    let secondRan = false
    ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-once'))
    ctx.on('approval/request', () => {
      secondRan = true
      return Promise.resolve<ApprovalOutcome>('rejected')
    })

    await expect(ctx.approval.request(requestOf(agent))).resolves.toBe('allowed-once')
    expect(secondRan).toBe(false)
  })

  it('lets a non-owning listener delegate via next() down to the fail-closed default', async () => {
    const ctx = await mounted()
    const { agent } = fakeAgent()
    ctx.on('approval/request', (_req, next) => next())

    await expect(ctx.approval.request(requestOf(agent))).resolves.toBe('unavailable')
  })

  it('dispatches to global and matching agent-scoped listeners, never a foreign scope', async () => {
    const ctx = await mounted()
    const { agent: agentA } = fakeAgent()
    const { agent: agentB } = fakeAgent()
    let scopeA!: Scope
    let scopeB!: Scope
    const scopesFiber = await ctx.plugin(Object.assign((inner: Context) => {
      scopeA = createScope(inner, agentA)
      scopeB = createScope(inner, agentB)
    }, { inject: ['approval'] }))
    const heard: string[] = []
    ctx.on('approval/request', (req, next) => {
      heard.push(req.agent === agentA ? 'global:A' : 'global:B')
      return next()
    })
    scopeA.ctx.on('approval/request', (_req, next) => {
      heard.push('scoped:A')
      return next()
    })
    scopeB.ctx.on('approval/request', (_req, next) => {
      heard.push('scoped:B')
      return next()
    })

    await expect(ctx.approval.request(requestOf(agentA))).resolves.toBe('unavailable')
    await expect(ctx.approval.request(requestOf(agentB))).resolves.toBe('unavailable')

    expect(heard).toEqual(['global:A', 'scoped:A', 'global:B', 'scoped:B'])
    await scopesFiber.dispose()
  })

  it('keys the scoped dispatch carrier to the exact request agent', async () => {
    const ctx = await mounted()
    const { agent } = fakeAgent()
    let scope!: Scope
    const scopeFiber = await ctx.plugin(Object.assign((inner: Context) => {
      scope = createScope(inner, agent)
    }, { inject: ['approval'] }))
    let seenKey: object | undefined
    scope.ctx.on('approval/request', function (req, next) {
      seenKey = carrierKeyOf(this)
      expect(req.agent).toBe(agent)
      return next()
    })

    await expect(ctx.approval.request(requestOf(agent))).resolves.toBe('unavailable')

    expect(seenKey).toBe(agent)
    await scopeFiber.dispose()
  })

  it('contains a throwing answerer as unavailable', async () => {
    const ctx = await mounted()
    const { agent, appended } = fakeAgent()
    ctx.on('approval/request', () => Promise.reject(new Error('transport died')))

    await expect(ctx.approval.request(requestOf(agent))).resolves.toBe('unavailable')
    expect(appended[1]?.data).toMatchObject({ outcome: 'unavailable' })
  })

  it('normalizes a rogue non-vocabulary answer to unavailable', async () => {
    const ctx = await mounted()
    const { agent } = fakeAgent()
    // A JS answerer can return anything; the seam must not leak it into
    // callers' closed-union switches.
    ctx.on('approval/request', () => Promise.resolve('yolo' as ApprovalOutcome))

    await expect(ctx.approval.request(requestOf(agent))).resolves.toBe('unavailable')
  })

  it('settles cancelled immediately on an already-aborted signal without asking anyone', async () => {
    const ctx = await mounted()
    const { agent, appended } = fakeAgent()
    let asked = false
    ctx.on('approval/request', () => {
      asked = true
      return Promise.resolve<ApprovalOutcome>('allowed-once')
    })

    const outcome = await ctx.approval.request(requestOf(agent, { signal: AbortSignal.abort() }))

    expect(outcome).toBe('cancelled')
    expect(asked).toBe(false)
    expect(appended.map(e => e.type)).toEqual(['approval/asked', 'approval/decided'])
    expect(appended[1]?.data).toMatchObject({ outcome: 'cancelled' })
  })

  it('resolves cancelled when the signal aborts mid-question and discards the late answer', async () => {
    const ctx = await mounted()
    const { agent, appended } = fakeAgent()
    let settleLate: ((outcome: ApprovalOutcome) => void) | undefined
    ctx.on('approval/request', () => new Promise<ApprovalOutcome>((resolve) => { settleLate = resolve }))
    const controller = new AbortController()

    const pending = ctx.approval.request(requestOf(agent, { signal: controller.signal }))
    controller.abort()
    await expect(pending).resolves.toBe('cancelled')

    // The answerer settles after the fact: no second decided event appears.
    settleLate?.('allowed-once')
    await Promise.resolve()
    expect(appended.filter(e => e.type === 'approval/decided')).toHaveLength(1)
    expect(appended[1]?.data).toMatchObject({ outcome: 'cancelled' })
  })

  it('discards a late REJECTION after abort without an unhandled rejection', async () => {
    const ctx = await mounted()
    const { agent } = fakeAgent()
    let rejectLate: ((error: Error) => void) | undefined
    ctx.on('approval/request', () => new Promise<ApprovalOutcome>((_resolve, reject) => { rejectLate = reject }))
    const controller = new AbortController()

    const pending = ctx.approval.request(requestOf(agent, { signal: controller.signal }))
    controller.abort()
    await expect(pending).resolves.toBe('cancelled')

    rejectLate?.(new Error('answered too late'))
    // Drain microtasks: the contained rejection must not escape the seam.
    await new Promise((resolve) => { setTimeout(resolve, 0) })
  })

  it('resolves the answer when the signal never aborts', async () => {
    const ctx = await mounted()
    const { agent } = fakeAgent()
    ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('rejected'))
    const controller = new AbortController()

    await expect(ctx.approval.request(requestOf(agent, { signal: controller.signal }))).resolves.toBe('rejected')
  })

  it('issues a fresh id per request', async () => {
    const ctx = await mounted()
    const { agent, appended } = fakeAgent()

    await ctx.approval.request(requestOf(agent))
    await ctx.approval.request(requestOf(agent))

    const ids = appended.filter(e => e.type === 'approval/asked').map(e => e.data['id'])
    expect(ids).toHaveLength(2)
    expect(ids[0]).not.toBe(ids[1])
  })

  it('drops a disposed plugin listener from the chain (HMR safety)', async () => {
    const ctx = await mounted()
    const { agent } = fakeAgent()
    const fiber = await ctx.plugin((inner: Context) => {
      inner.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-once'))
    })
    await expect(ctx.approval.request(requestOf(agent))).resolves.toBe('allowed-once')

    await fiber.dispose()
    await expect(ctx.approval.request(requestOf(agent))).resolves.toBe('unavailable')
  })
})

describe('approval policy (the approval/policy fold)', () => {
  const NEVER_SENTENCE = 'Approval prompts are disabled in this session: actions that require approval are rejected automatically — do not request sandbox escalation (do not set `sandbox_permissions`).'
  const ASK_SENTENCE = 'Approval policy: ask. Operations that require approval may ask through the configured answerers; without an available answerer, the request fails closed.'
  const AUTO_SENTENCE = 'Approval policy: auto. Routine low-risk workspace operations are approved automatically; risky, destructive, out-of-workspace, or ambiguous operations ask through the configured answerers and fail closed without an available answerer.'

  /**
   * An agent stand-in over a REAL Session — gate and context fold real events;
   * the opened turn satisfies request()'s enclosure precondition.
   */
  function sessionAgent(id: string): { agent: Agent; session: Session } {
    const session = Session.create(SessionId(id))
    session.append('turn/start', { turn: 1 })
    const agent = { id: session.id, session } as Partial<Agent> as Agent
    return { agent, session }
  }

  it('folds to the last event, or undefined without one', () => {
    const service = new ApprovalService(new Context(), {})
    const { session } = sessionAgent('sess-fold')
    expect(service.overrideOf(session)).toBeUndefined()
    setApprovalPolicy(session, 'never')
    setApprovalPolicy(session, 'ask')
    expect(service.overrideOf(session)).toBe('ask')
    expect(session.snapshotEvents().at(-1)).toMatchObject({ type: 'approval/policy', data: { policy: 'ask' } })
  })

  it('rejects a policy outside the closed vocabulary before appending', () => {
    const append = vi.fn()
    const session: Partial<Session> = { append: append as Session['append'] }

    expect(() => { setApprovalPolicy(session as Session, 'sometimes' as Parameters<typeof setApprovalPolicy>[1]) })
      .toThrow('approval policy must be one of "ask", "auto", or "never"')
    expect(append).not.toHaveBeenCalled()
  })

  it('defaults a schema-less construction to ask (the ?? narrows the optional TYPE)', async () => {
    // Direct construction bypasses the plugin schema (the SystemPrompt-test
    // precedent for covering a defaulted Config field's type-narrowing ??).
    const ctx = new Context()
    const service = new ApprovalService(ctx, {})
    const { agent } = sessionAgent('sess-bare-config')
    ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-once'))
    await expect(service.request({ agent, toolName: 'echo' })).resolves.toBe('allowed-once')
  })

  it('contains an answerer that throws SYNCHRONOUSLY as unavailable', async () => {
    const ctx = new Context()
    await ctx.plugin(ApprovalService)
    const { agent } = sessionAgent('sess-syncthrow')
    ctx.on('approval/request', () => { throw new Error('sync bug') })
    await expect(ctx.approval.request({ agent, toolName: 'echo' })).resolves.toBe('unavailable')
  })

  it('a never config rejects deterministically without consulting any answerer', async () => {
    const ctx = new Context()
    await ctx.plugin(ApprovalService, { policy: 'never' })
    const consulted = vi.fn()
    ctx.on('approval/request', (_req, next) => { consulted(); return next() })
    const { agent, session } = sessionAgent('sess-gate-1')
    await expect(ctx.approval.request({ agent, toolName: 'bash' })).resolves.toBe('rejected')
    expect(consulted).not.toHaveBeenCalled()
    // The audit pair still lands on the session log.
    expect(session.snapshotEvents().filter(e => e.type === 'approval/asked')).toHaveLength(1)
    expect(session.snapshotEvents().filter(e => e.type === 'approval/decided')).toHaveLength(1)
  })

  it('the gate decides FIRST even against an answerer registered before the service (prepend)', async () => {
    const ctx = new Context()
    ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-once'))
    await ctx.plugin(ApprovalService, { policy: 'never' })
    const { agent } = sessionAgent('sess-gate-2')
    await expect(ctx.approval.request({ agent, toolName: 'bash' })).resolves.toBe('rejected')
  })

  it('never is unbypassable even by an answerer PREPENDED after the service mounts', async () => {
    // Cordis prepend unshifts ahead of every existing listener, including any gate LISTENER the
    // service could register — which is exactly why the 'never' decision lives inside request()
    // instead. This eager grant would bypass a listener-based gate and therefore must never run.
    const ctx = new Context()
    await ctx.plugin(ApprovalService, { policy: 'never' })
    const consulted = vi.fn()
    ctx.on('approval/request', () => { consulted(); return Promise.resolve<ApprovalOutcome>('allowed-once') }, { prepend: true })
    const { agent, appended } = fakeAgent()
    await expect(ctx.approval.request(requestOf(agent))).resolves.toBe('rejected')
    expect(consulted).not.toHaveBeenCalled()
    expect(appended.map(e => e.type)).toEqual(['approval/asked', 'approval/decided'])
  })

  it('a session override outranks the configured default, in both directions', async () => {
    const ctx = new Context()
    await ctx.plugin(ApprovalService, { policy: 'never' })
    ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-once'))
    const { agent, session } = sessionAgent('sess-gate-3')
    expect(ctx.approval.overrideOf(session)).toBeUndefined()
    setApprovalPolicy(session, 'ask')
    expect(ctx.approval.overrideOf(session)).toBe('ask')
    await expect(ctx.approval.request({ agent, toolName: 'bash' })).resolves.toBe('allowed-once')
    setApprovalPolicy(session, 'never')
    await expect(ctx.approval.request({ agent, toolName: 'bash' })).resolves.toBe('rejected')
  })

  it('queues a live policy switch for the next model step', async () => {
    const ctx = new Context()
    await ctx.plugin(ApprovalService)
    const { agent, session } = sessionAgent('sess-policy-notice')
    const inject = vi.fn<Agent['inject']>()
    const liveAgent = { ...agent, inject } as Agent

    ctx.approval.setPolicy(liveAgent, 'never')
    ctx.approval.setPolicy(liveAgent, 'never')

    expect(ctx.approval.overrideOf(session)).toBe('never')
    expect(inject).toHaveBeenCalledOnce()
    expect(inject.mock.calls[0]?.[0]).toMatchObject({
      content: [{
        type: 'text',
        text: 'The approval policy changed from "ask" to "never" (changed by the user).',
      }],
      source: { kind: 'user-approval' },
    })
  })

  it('contributes the complete current ask, auto, or never policy as cache-safe context', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ApprovalService)
    const askAgent = sessionAgent('sess-sect-ask').agent
    const { agent: autoAgent, session: autoSession } = sessionAgent('sess-sect-auto')
    setApprovalPolicy(autoSession, 'auto')
    const { agent: neverAgent, session } = sessionAgent('sess-sect-never')
    setApprovalPolicy(session, 'never')
    const contextFor = async (context: object) =>
      (await ctx.systemPrompt.assemble(context)).contexts.find(entry => entry.name === 'approval:policy')?.text
    expect(await contextFor({ agent: askAgent })).toBe(ASK_SENTENCE)
    expect(await contextFor({ agent: autoAgent })).toBe(AUTO_SENTENCE)
    expect(await contextFor({ agent: neverAgent })).toBe(NEVER_SENTENCE)
    // A bare assemble (no agent) has no session to state.
    expect(await contextFor({})).toBe('')
  })

  it('delegates escalated requests to answerers under the auto policy and records auto-policy/auto-review sources', async () => {
    const ctx = new Context()
    await ctx.plugin(ApprovalService, { policy: 'auto' })
    const { agent, appended } = fakeAgent()
    ctx.on('approval/request', (req) => {
      ctx.approval.noteDecision(req, { source: 'auto-review' })
      return Promise.resolve<ApprovalOutcome>('allowed-once')
    })

    await expect(ctx.approval.request(requestOf(agent, {
      toolName: 'bash',
      riskLevel: 'high',
      riskReason: 'Destructive recursive deletion detected',
      impactScope: 'destructive-shell',
    }))).resolves.toBe('allowed-once')
    expect(appended[1]?.data).toMatchObject({ outcome: 'allowed-once', source: 'auto-review' })

    ctx.approval.record(agent, {
      toolName: 'bash',
      reason: 'Tier 1 dev command auto-approved',
      origin: { source: 'auto-policy' },
    })
    expect(appended.at(-1)?.data).toMatchObject({ outcome: 'allowed-once', source: 'auto-policy' })
  })

  it('reflects the latest durable switch in cache-safe context and stays byte-stable while unchanged', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ApprovalService)
    const { agent, session } = sessionAgent('sess-context-switch')
    const contextFor = async () =>
      (await ctx.systemPrompt.assemble({ agent })).contexts.find(entry => entry.name === 'approval:policy')?.text
    expect(await contextFor()).toBe(ASK_SENTENCE)
    expect(await contextFor()).toBe(ASK_SENTENCE)
    setApprovalPolicy(session, 'never')
    setApprovalPolicy(session, 'ask')
    setApprovalPolicy(session, 'never')
    expect(await contextFor()).toBe(NEVER_SENTENCE)
    expect(await contextFor()).toBe(NEVER_SENTENCE)
  })

  it('disposes the runtime-context contribution with the service', async () => {
    const ctx = new Context()
    await ctx.plugin(SystemPrompt)
    const fiber = await ctx.plugin(ApprovalService)
    const { agent } = sessionAgent('sess-hmr-service-live')
    const contextFor = async () =>
      (await ctx.systemPrompt.assemble({ agent })).contexts.find(context => context.name === 'approval:policy')
    expect(await contextFor()).toBeDefined()
    await fiber.dispose()
    expect(await contextFor()).toBeUndefined()
  })
})

describe('approval decision origin', () => {
  it('logs the origin an answerer reported for the request', async () => {
    const ctx = await mounted()
    const { agent, appended } = fakeAgent()
    ctx.on('approval/request', (req) => {
      ctx.approval.noteDecision(req, { by: 'chika', source: 'inbox' })
      return Promise.resolve<ApprovalOutcome>('allowed-once')
    })

    await expect(ctx.approval.request(requestOf(agent))).resolves.toBe('allowed-once')

    expect(appended[1]?.data).toMatchObject({ outcome: 'allowed-once', by: 'chika', source: 'inbox' })
  })

  it('logs the person who answers in the conversation, and reports a request that is no longer pending', async () => {
    const ctx = await mounted()
    const { agent, appended } = fakeAgent()
    ctx.on('approval/request', () => new Promise<ApprovalOutcome>(() => {}))
    const answer = ctx.approval.request(requestOf(agent))
    const [pending] = ctx.approval.listPending()
    if (pending === undefined) throw new Error('expected a pending request')

    expect(ctx.approval.noteAnsweringPerson(pending.requestId, 'chika')).toBe(true)
    expect(ctx.approval.resolvePending(pending.requestId, 'allowed-once')).toBe(true)
    await expect(answer).resolves.toBe('allowed-once')

    expect(appended[1]?.data).toMatchObject({ outcome: 'allowed-once', by: 'chika', source: 'inline' })
    expect(ctx.approval.noteAnsweringPerson(pending.requestId, 'chika')).toBe(false)
  })

  it('reads back the reported origin, and nothing for a request no answerer annotated', async () => {
    const ctx = await mounted()
    const { agent } = fakeAgent()
    const stop = ctx.on('approval/request', (req) => {
      ctx.approval.noteDecision(req, { by: 'chika', source: 'inbox' })
      return Promise.resolve<ApprovalOutcome>('allowed-once')
    })
    const annotated = requestOf(agent)
    await ctx.approval.request(annotated)
    stop()
    const silent = requestOf(agent)
    await ctx.approval.request(silent)

    expect(ctx.approval.originOf(annotated)).toEqual({ by: 'chika', source: 'inbox' })
    expect(ctx.approval.originOf(silent)).toBeUndefined()
  })

  it('logs a reported source without a decider', async () => {
    const ctx = await mounted()
    const { agent, appended } = fakeAgent()
    ctx.on('approval/request', (req) => {
      ctx.approval.noteDecision(req, { source: 'autonomy-level' })
      return Promise.resolve<ApprovalOutcome>('allowed-once')
    })

    await ctx.approval.request(requestOf(agent))

    expect(appended[1]?.data).toEqual({ id: appended[0]?.data['id'], outcome: 'allowed-once', source: 'autonomy-level' })
  })

  it('omits the origin when no answerer reported one', async () => {
    const ctx = await mounted()
    const { agent, appended } = fakeAgent()
    ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('rejected'))

    await ctx.approval.request(requestOf(agent))

    expect(Object.keys(appended[1]?.data ?? {}).sort()).toEqual(['id', 'outcome'])
  })

  it('attributes a policy rejection to the policy', async () => {
    const ctx = new Context()
    await ctx.plugin(ApprovalService, { policy: 'never' })
    const { agent, appended } = fakeAgent()

    await ctx.approval.request(requestOf(agent))

    expect(appended[1]?.data).toMatchObject({ outcome: 'rejected', source: 'policy' })
  })

  it('records a pre-resolved approval as a turn-enclosed pair', async () => {
    const ctx = await mounted()
    const { agent, appended } = fakeAgent()

    ctx.approval.record(agent, {
      toolName: 'bash', callId: ToolCallId('call-9'), reason: 'allowance a1', origin: { by: 'chika', source: 'allowance' },
    })

    expect(appended.map(e => e.type)).toEqual(['approval/asked', 'approval/decided'])
    expect(appended[0]?.data).toMatchObject({ toolName: 'bash', callId: 'call-9', reason: 'allowance a1' })
    expect(appended[1]?.data).toMatchObject({ outcome: 'allowed-once', by: 'chika', source: 'allowance', id: appended[0]?.data['id'] })
  })

  it('records without optional fields and refuses outside an open turn', async () => {
    const ctx = await mounted()
    const open = fakeAgent()
    ctx.approval.record(open.agent, { toolName: 'bash', origin: { source: 'allowance' } })
    expect(Object.keys(open.appended[0]?.data ?? {}).sort()).toEqual(['id', 'toolName'])
    expect(Object.keys(open.appended[1]?.data ?? {}).sort()).toEqual(['id', 'outcome', 'source'])

    const idle = fakeAgent('idle')
    expect(() => { ctx.approval.record(idle.agent, { toolName: 'bash', origin: { source: 'allowance' } }) }).toThrow(/outside an open turn/)
    expect(idle.appended).toHaveLength(0)
  })
})

describe('in-flight approval tracking, live unblocking, and child-to-root routing', () => {
  it('routes child approvals to the live root agent, exposes pending snapshots, and never batch-approves on mode widening', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(ApprovalService)

    const rootSession = ctx.sessions.create(SessionId('root-session'))
    rootSession.append('turn/start', { turn: 1 })
    const childSession = ctx.sessions.create(SessionId('child-session'), {
      meta: { parentSession: rootSession.id, origin: 'subagent' },
    })
    childSession.append('turn/start', { turn: 1 })

    const rootAgent = { id: rootSession.id, session: rootSession, inject: vi.fn() } as Partial<Agent> as Agent
    const childAgent = { id: childSession.id, session: childSession, inject: vi.fn() } as Partial<Agent> as Agent
    const liveAgents = new Map<SessionId, Agent>([[rootSession.id, rootAgent], [childSession.id, childAgent]])
    const agentsRegistry: Partial<AgentRegistry> = {
      get: (id: SessionId) => liveAgents.get(id),
      roots: () => [rootAgent],
    }
    ctx.provide('agents', agentsRegistry as AgentRegistry)

    const seen: Array<{
      agentId: SessionId
      sourceSessionId?: SessionId | undefined
      replayed?: boolean | undefined
      requestId?: string | undefined
    }> = []
    ctx.on('approval/request', (req) => {
      seen.push({
        agentId: req.agent.id,
        sourceSessionId: req.sourceSessionId,
        replayed: req.replayed,
        requestId: req.requestId,
      })
      return new Promise<ApprovalOutcome>(() => {})
    })

    // 1. Child approval routes to root agent and stays pending even after root switches to danger-full-access.
    const childPending = ctx.approval.request({ agent: childAgent, toolName: 'write_file', reason: 'update spec' })
    const pendingList = ctx.approval.listPending(rootSession.id)
    expect(pendingList).toHaveLength(1)
    expect(pendingList[0]).toMatchObject({
      sessionId: childSession.id,
      rootSessionId: rootSession.id,
      toolName: 'write_file',
      reason: 'update spec',
    })
    await Promise.resolve()
    expect(seen[0]).toMatchObject({ agentId: rootSession.id, sourceSessionId: childSession.id })

    // Replaying pending approvals re-dispatches to listeners with replayed: true.
    expect(ctx.approval.replayPending(rootSession.id)).toBe(1)
    await Promise.resolve()
    expect(seen[1]).toMatchObject({
      agentId: rootSession.id,
      sourceSessionId: childSession.id,
      replayed: true,
      requestId: pendingList[0]?.requestId,
    })

    rootSession.append('sandbox/mode', { mode: 'danger-full-access' })
    expect(ctx.approval.listPending(rootSession.id)).toHaveLength(1)
    expect(ctx.approval.resolvePending(pendingList[0]!.requestId, 'rejected')).toBe(true)
    await expect(childPending).resolves.toBe('rejected')
    expect(ctx.approval.listPending(rootSession.id)).toEqual([])

    // 2. Explicit resolvePending settles an in-flight approval by requestId.
    const manualPending = ctx.approval.request({ agent: rootAgent, toolName: 'bash' })
    const manualId = ctx.approval.listPending(rootSession.id)[0]?.requestId
    expect(manualId).toBeDefined()
    expect(ctx.approval.resolvePending(manualId!, 'rejected')).toBe(true)
    await expect(manualPending).resolves.toBe('rejected')

    // 3. setPolicy(rootAgent, 'never') does NOT batch-approve an already-pending request.
    const policyPending = ctx.approval.request({ agent: rootAgent, toolName: 'bash' })
    const policyId = ctx.approval.listPending(rootSession.id)[0]?.requestId
    expect(policyId).toBeDefined()
    ctx.approval.setPolicy(rootAgent, 'never')
    expect(ctx.approval.listPending(rootSession.id)).toHaveLength(1)
    expect(ctx.approval.resolvePending(policyId!, 'allowed-once')).toBe(true)
    await expect(policyPending).resolves.toBe('allowed-once')
    expect(ctx.approval.listPending(rootSession.id)).toEqual([])
  })

  it('reports no standing scope for a confirmation that can only be given once', async () => {
    const ctx = new Context()
    await ctx.plugin(ApprovalService)
    const { agent: bare } = fakeAgent()
    const agent = Object.assign(bare, { inject: vi.fn() })
    ctx.on('approval/request', () => new Promise<ApprovalOutcome>(() => {}))
    const req = requestOf(agent, { toolName: 'mcp__crm__send_email', freshApproval: true })
    const pending = ctx.approval.requestWithDecision(req)
    await Promise.resolve()
    const snapshot = ctx.approval.listPending(agent.session.id)[0]!
    expect(ctx.approval.resolvePending(snapshot.requestId, { outcome: 'allowed-once', scope: 'always' })).toBe(true)
    await expect(pending).resolves.toEqual({ outcome: 'allowed-once', scope: 'once' })
    expect(ctx.approval.decisionScopeOf(req)).toBeUndefined()
  })

  it('never unblocks freshApproval asks on sandbox widening, permission preset widening, or setPolicy(never)', async () => {
    const ctx = new Context()
    await ctx.plugin(ApprovalService)
    const { agent: bare } = fakeAgent()
    const agent = Object.assign(bare, { inject: vi.fn() })
    const { session } = agent
    const seen: ApprovalRequestEvent[] = []
    ctx.on('approval/request', (req) => {
      seen.push(req)
      return new Promise<ApprovalOutcome>(() => {})
    })

    // 1. Direct freshApproval: true on request.
    const directPending = ctx.approval.request(requestOf(agent, {
      toolName: 'mcp__crm__send_email',
      callId: ToolCallId('fresh-1'),
      freshApproval: true,
    }))
    // 2. Indirect requireFreshApproval mark for tool runtime ask calls.
    const release = ctx.approval.requireFreshApproval(session.id, ToolCallId('fresh-2'))
    // Second identical release is idempotent; nested mark keeps it active until both release.
    const releaseNested = ctx.approval.requireFreshApproval(session.id, ToolCallId('fresh-2'))
    releaseNested()
    releaseNested()
    const markedPending = ctx.approval.request(requestOf(agent, {
      toolName: 'web_fetch',
      callId: ToolCallId('fresh-2'),
    }))

    expect(ctx.approval.listPending(session.id)).toMatchObject([
      { toolName: 'mcp__crm__send_email', freshApproval: true },
      { toolName: 'web_fetch', freshApproval: true },
    ])
    await Promise.resolve()
    expect(seen.map(req => req.freshApproval)).toEqual([true, true])

    // None of the three policy-widening paths may auto-approve freshApproval entries.
    session.append('sandbox/mode', { mode: 'danger-full-access' })
    session.append('permission/preset', { preset: 'danger-full-access' })
    ctx.approval.setPolicy(agent, 'never')
    expect(ctx.approval.listPending(session.id)).toHaveLength(2)

    // Normal (non-fresh) ask under policy 'never' still rejects deterministically.
    await expect(ctx.approval.request(requestOf(agent, {
      toolName: 'bash',
      callId: ToolCallId('non-fresh-under-never'),
    }))).resolves.toBe('rejected')

    // New freshApproval ask under policy 'never' still reaches the human approver (never auto-approves).
    const freshUnderNever = ctx.approval.request(requestOf(agent, {
      toolName: 'web_fetch',
      callId: ToolCallId('fresh-3'),
      freshApproval: true,
    }))
    expect(ctx.approval.listPending(session.id)).toHaveLength(3)

    // Explicit human rejection settles all three still-pending fresh approvals cleanly.
    for (const pending of ctx.approval.listPending(session.id)) {
      expect(ctx.approval.resolvePending(pending.requestId, 'rejected')).toBe(true)
    }
    await expect(freshUnderNever).resolves.toBe('rejected')
    await expect(directPending).resolves.toBe('rejected')
    await expect(markedPending).resolves.toBe('rejected')
    release()
  })
})

describe('pending approval presentation and multi-level routing', () => {
  it('carries every presentation field into pending snapshots', async () => {
    const ctx = new Context()
    await ctx.plugin(ApprovalService)
    const { agent } = fakeAgent()
    ctx.on('approval/request', () => new Promise<ApprovalOutcome>(() => {}))

    void ctx.approval.request(requestOf(agent, {
      callId: ToolCallId('call-9'),
      reason: 'needs write access',
      displayReason: { en: 'Write a file' },
      actorName: 'Ada',
      pluginId: 'plugin-x',
      capability: 'fs.write',
      riskLevel: 'high',
      riskReason: 'Modifies protected file .git/config',
      impactScope: 'protected-path',
    }))

    expect(ctx.approval.listPending(agent.id)).toMatchObject([{
      toolName: 'echo',
      callId: 'call-9',
      reason: 'needs write access',
      displayReason: { en: 'Write a file' },
      actorName: 'Ada',
      pluginId: 'plugin-x',
      capability: 'fs.write',
      riskLevel: 'high',
      riskReason: 'Modifies protected file .git/config',
      impactScope: 'protected-path',
    }])
  })

  it.each([
    { middle: 'live non-root agent' },
    { middle: 'stored session without a live agent' },
  ])('routes a grandchild approval to the live root through a $middle', async ({ middle }) => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(ApprovalService)

    const rootSession = ctx.sessions.create(SessionId('root-s'))
    const midSession = ctx.sessions.create(SessionId('mid-s'), { meta: { parentSession: rootSession.id, origin: 'subagent' } })
    const subSession = ctx.sessions.create(SessionId('sub-s'), { meta: { parentSession: midSession.id, origin: 'subagent' } })
    const leafSession = ctx.sessions.create(SessionId('leaf-s'), { meta: { parentSession: subSession.id, origin: 'subagent' } })
    leafSession.append('turn/start', { turn: 1 })
    const agentOf = (session: Session): Agent => ({ id: session.id, session, inject: vi.fn() }) as Partial<Agent> as Agent
    const rootAgent = agentOf(rootSession)
    const midAgent = agentOf(midSession)
    const leafAgent = agentOf(leafSession)
    const live = new Map<SessionId, Agent>([[rootSession.id, rootAgent], [leafSession.id, leafAgent], [subSession.id, agentOf(subSession)]])
    if (middle === 'live non-root agent') live.set(midSession.id, midAgent)
    ctx.provide('agents', { get: (id: SessionId) => live.get(id), roots: () => [rootAgent] } as Partial<AgentRegistry> as AgentRegistry)

    const routedTo: SessionId[] = []
    ctx.on('approval/request', (req) => {
      routedTo.push(req.agent.id)
      return new Promise<ApprovalOutcome>(() => {})
    })

    void ctx.approval.request({ agent: leafAgent, toolName: 'bash' })
    await Promise.resolve()

    expect(routedTo).toEqual([rootSession.id])
    expect(ctx.approval.listPending(rootSession.id)).toMatchObject([{ sessionId: leafSession.id, rootSessionId: rootSession.id }])
    expect(ctx.approval.listPending(midSession.id)).toMatchObject([{ sessionId: leafSession.id }])
  })

  it('forwards riskTier, matchedRule, and agentId metadata and settles atomic decision scopes', async () => {
    const ctx = new Context()
    await ctx.plugin(ApprovalService)
    const { agent } = fakeAgent()
    const received: Array<{
      readonly requestId?: unknown
      readonly riskTier?: unknown
      readonly riskLevel?: unknown
      readonly riskReason?: unknown
      readonly impactScope?: unknown
      readonly matchedRule?: unknown
      readonly agentId?: unknown
    }> = []
    ctx.on('approval/request', (req) => {
      received.push({
        requestId: req.requestId,
        riskTier: req.riskTier,
        riskLevel: req.riskLevel,
        riskReason: req.riskReason,
        impactScope: req.impactScope,
        matchedRule: req.matchedRule,
        agentId: req.agentId,
      })
      return new Promise<ApprovalOutcome>(() => {})
    })

    const req = {
      agent,
      requestId: ApprovalRequestId('req-meta-1'),
      toolName: 'bash',
      riskTier: 2 as const,
      riskLevel: 'medium' as const,
      riskReason: 'Installs npm package',
      impactScope: 'package-install',
      matchedRule: 'tier2:package-install',
      agentId: 'resident-ada',
    }
    const pendingDecision = ctx.approval.requestWithDecision(req)
    await Promise.resolve()

    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({
      requestId: ApprovalRequestId('req-meta-1'),
      riskTier: 2,
      riskLevel: 'medium',
      riskReason: 'Installs npm package',
      impactScope: 'package-install',
      matchedRule: 'tier2:package-install',
      agentId: 'resident-ada',
    })
    const snapshots = ctx.approval.listPending(agent.session.id)
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]).toMatchObject({
      requestId: ApprovalRequestId('req-meta-1'),
      riskTier: 2,
      riskLevel: 'medium',
      riskReason: 'Installs npm package',
      impactScope: 'package-install',
      matchedRule: 'tier2:package-install',
      agentId: 'resident-ada',
    })

    expect(ctx.approval.resolvePending(snapshots[0]!.requestId, { outcome: 'allowed-once', scope: 'session' })).toBe(true)
    await expect(pendingDecision).resolves.toEqual({ outcome: 'allowed-once', scope: 'session' })
    expect(ctx.approval.decisionScopeOf(req)).toBe('session')

    // Backward-compatible plain outcome string defaults to scope `'once'`.
    const secondReq = { agent, toolName: 'write' }
    const second = ctx.approval.requestWithDecision(secondReq)
    await Promise.resolve()
    const secondPending = ctx.approval.listPending(agent.session.id)[0]!
    expect(ctx.approval.resolvePending(secondPending.requestId, 'allowed-once')).toBe(true)
    await expect(second).resolves.toEqual({ outcome: 'allowed-once', scope: 'once' })
  })

  it('preserves computerAct payload across approval/request, listPending, and replayPending', async () => {
    const ctx = new Context()
    await ctx.plugin(ApprovalService)
    const { agent } = fakeAgent()
    const computerAct = {
      app: { name: 'Mail', bundleId: 'com.apple.mail', processName: 'Mail' },
      targetLabel: 'Send',
      action: 'click',
      declaredIntent: 'send' as const,
      cropAttachmentId: 'att-crop-42',
      targetBounds: { x: 640, y: 400, width: 88, height: 32 },
      whatGoesOut: {
        summary: 'Agent summary: Send Q4 deck to yuki@example.invalid',
        recipients: ['yuki@example.invalid'],
        fileName: 'q4-deck.pdf',
        recipientFromUntrustedPage: false,
      },
    }

    const received: Array<{ readonly replayed: boolean | undefined; readonly computerAct: unknown }> = []
    ctx.on('approval/request', (req) => {
      received.push({ replayed: req.replayed, computerAct: req.computerAct })
      return new Promise<ApprovalOutcome>(() => {})
    })

    const pending = ctx.approval.request({
      agent,
      requestId: ApprovalRequestId('req-cua-1'),
      toolName: 'cua',
      reason: 'Send email with attachment',
      freshApproval: true,
      computerAct,
    })
    await Promise.resolve()

    expect(received).toHaveLength(1)
    expect(received[0]?.computerAct).toEqual(computerAct)
    expect(ctx.approval.listPending(agent.session.id)).toMatchObject([{
      requestId: ApprovalRequestId('req-cua-1'),
      freshApproval: true,
      computerAct,
    }])

    expect(ctx.approval.replayPending(agent.session.id)).toBe(1)
    await Promise.resolve()
    expect(received).toHaveLength(2)
    expect(received[1]).toEqual({ replayed: true, computerAct })

    expect(ctx.approval.resolvePending(ApprovalRequestId('req-cua-1'), 'allowed-once')).toBe(true)
    await expect(pending).resolves.toBe('allowed-once')
  })
})

describe('high-risk requests', () => {
  it('take a one-time answer only, whoever sends the standing one', async () => {
    const ctx = new Context()
    await ctx.plugin(ApprovalService)
    const { agent: bare } = fakeAgent()
    const agent = Object.assign(bare, { inject: vi.fn() })
    const seen: ApprovalRequestEvent[] = []
    ctx.on('approval/request', (req) => {
      seen.push(req)
      return new Promise<ApprovalOutcome>(() => {})
    })

    const pending = ctx.approval.request(requestOf(agent, { toolName: 'bash', callId: ToolCallId('push-1'), riskTier: 3 }))
    await Promise.resolve()
    expect(seen.map(req => req.freshApproval)).toEqual([true])
    const [waiting] = ctx.approval.listPending(agent.session.id)
    const id = waiting!.requestId
    expect(ctx.approval.resolvePending(id, 'allowed-once', undefined, 'session')).toBe(false)
    expect(ctx.approval.resolvePending(id, 'allowed-once', undefined, 'always')).toBe(false)
    expect(ctx.approval.listPending(agent.session.id)).toHaveLength(1)
    expect(ctx.approval.resolvePending(id, 'allowed-once', undefined, 'once')).toBe(true)
    await expect(pending).resolves.toBe('allowed-once')
  })

  it('treats an answerer that grants a standing scope as no answer', async () => {
    const ctx = new Context()
    await ctx.plugin(ApprovalService)
    const { agent } = fakeAgent()
    ctx.on('approval/request', () => Promise.resolve({ outcome: 'allowed-once', scope: 'always' } as never))

    await expect(ctx.approval.request(requestOf(agent, { toolName: 'bash', riskLevel: 'high' }))).resolves.toBe('unavailable')
  })

  it('aborts every never-resolving root answerer signal on resolvePending and logs approval/decided once', async () => {
    const ctx = new Context()
    await ctx.plugin(ApprovalService)
    const { agent, appended } = fakeAgent()
    let seenSignal: AbortSignal | undefined
    ctx.on('approval/request', (req) => {
      seenSignal = req.signal
      return new Promise<ApprovalOutcome>(() => {})
    })

    const pending = ctx.approval.request(requestOf(agent, { toolName: 'bash', callId: ToolCallId('root-abort-1') }))
    await vi.waitFor(() => { expect(seenSignal).toBeDefined() })
    expect(seenSignal?.aborted).toBe(false)

    const [waiting] = ctx.approval.listPending(agent.session.id)
    expect(ctx.approval.resolvePending(waiting!.requestId, 'allowed-once', { source: 'inline' }, 'session')).toBe(true)
    expect(seenSignal?.aborted).toBe(true)
    expect(seenSignal?.reason).toEqual({
      kind: 'approval-settled',
      requestId: waiting!.requestId,
      outcome: 'allowed-once',
    })
    await expect(pending).resolves.toBe('allowed-once')

    const decided = appended.filter(event => event.type === 'approval/decided')
    expect(decided).toHaveLength(1)
    expect(decided[0]?.data).toMatchObject({
      id: waiting!.requestId,
      outcome: 'allowed-once',
      source: 'inline',
      scope: 'session',
    })
  })
})
