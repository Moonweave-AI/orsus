/**
 * Integration unit tests for the `computer-use-guard` Cordis plugin on `cua/before-action`:
 * routine delegation (`await next()`), never-operate refusals under Full autonomy,
 * Full-vs-Ask autonomy, taint escalation, untrusted-recipient escalation from Session prompts,
 * fail-closed missing answerer/service, `computerAct` payload with `hostScreen` target crops,
 * Human Inbox forwarding, `screenSession` review state synchronization, and clean teardown.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { createFakeClock } from '@moonweaveai/orsus-agent-loop-testkit'
import { enforceCuaBeforeAction, type CuaBeforeAction, type CuaBeforeActionResult } from '@moonweaveai/orsus-cua'
import { createHumanInboxPlugin, Config as HumanInboxConfig, type InboxItemId } from '@moonweaveai/orsus-experimental-human-inbox'
import { AUTONOMY_VECTORS, ResidentId, TopicKey } from '@moonweaveai/orsus-experimental-resident'
import {
  Config as ScreenSessionConfig,
  createScreenSessionPlugin,
  FakeDisplayProvider,
} from '@moonweaveai/orsus-experimental-screen-session'
import type { TaintService, TaintState } from '@moonweaveai/orsus-experimental-taint'
import { createUserMessage, ToolCallId } from '@moonweaveai/orsus-llm'
import SessionStore, { SessionId, SessionSeq, type Session } from '@moonweaveai/orsus-session'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import type { ApprovalOutcome, ApprovalRequestEvent, ComputerActApprovalPayload } from '@moonweaveai/orsus-user-approval/types'
import { approval, charterDraft, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import {
  Config,
  createComputerUseGuardPlugin,
  type GuardActionInput,
  type GuardAutonomyMode,
} from '../src/index.ts'

const activeContexts: Context[] = []

afterEach(async () => {
  while (activeContexts.length > 0) {
    const ctx = activeContexts.pop()
    if (ctx !== undefined) await ctx.fiber.dispose()
  }
})

function makeAgent(session: Session): Agent {
  return {
    id: session.id,
    session,
    inject: vi.fn(),
  } as Partial<Agent> as Agent
}

function makeBeforeAction(
  agent: Agent,
  overrides: Partial<CuaBeforeAction & GuardActionInput> = {},
): CuaBeforeAction {
  const controller = new AbortController()
  return {
    session: agent.id,
    agent,
    action: 'click',
    target: {
      app: { name: 'Keynote', bundleId: 'com.apple.iWork.Keynote', pid: 2222 },
      role: 'AXButton',
      title: 'Export PDF',
      bounds: { x: 200, y: 120, width: 88, height: 32 },
    },
    callId: ToolCallId('call-cua-1'),
    signal: controller.signal,
    ...overrides,
  }
}

function fakeTaint(taintedSessions: ReadonlySet<SessionId>): TaintService {
  const stateOf = (session: Session): TaintState => (
    taintedSessions.has(session.id)
      ? { level: 'untrusted', cause: { kind: 'tool-result', ref: 'cua', seq: 1 } }
      : { level: 'verified', cause: null }
  )
  return {
    stateOf,
    isTainted: session => taintedSessions.has(session.id),
    observe: () => false,
    registerSinkDescriber: () => () => {},
    labelOf: () => undefined,
    envelopeTrust: session => (taintedSessions.has(session.id) ? 'untrusted' : 'internal'),
    verdictOf: () => ({ kind: 'pass' }),
    registerSinkClassifier: () => () => undefined,
    registerResultLabeler: () => () => undefined,
  }
}

describe('computer-use-guard Cordis waterfall plugin', () => {
  it('delegates routine actions through next() and refuses never rules even under Full autonomy', async () => {
    const ctx = new Context()
    activeContexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(ApprovalService)
    await ctx.plugin(
      createComputerUseGuardPlugin({
        currentProcessPid: 99999,
        resolveAutonomyMode: () => 'full',
      }),
      Config({}),
    )

    const downstream = vi.fn(async (_action: CuaBeforeAction, next: () => Promise<CuaBeforeActionResult>) => await next())
    ctx.on('cua/before-action', downstream)

    const session = ctx.sessions.create(SessionId('guard-routine'))
    session.append('turn/start', { turn: 1 })
    const agent = makeAgent(session)

    // Routine action calls downstream next().
    await expect(enforceCuaBeforeAction(ctx, makeBeforeAction(agent))).resolves.toBeUndefined()
    expect(downstream).toHaveBeenCalledTimes(1)

    // Never rule refuses immediately without calling downstream or approval.
    const approvalListener = vi.fn(async () => 'allowed-once' as const)
    ctx.on('approval/request', approvalListener)

    await expect(enforceCuaBeforeAction(ctx, makeBeforeAction(agent, {
      target: { app: { name: '1Password', bundleId: 'com.1password.1password' }, title: 'Unlock' },
    }))).rejects.toMatchObject({
      code: 'NEVER_PASSWORD_MANAGER',
    })
    await expect(enforceCuaBeforeAction(ctx, makeBeforeAction(agent, {
      action: 'typeText',
      target: { app: { name: 'Safari' }, role: 'AXSecureTextField', title: 'Password' },
    }))).rejects.toMatchObject({
      code: 'NEVER_SECURE_FIELD',
    })
    await expect(enforceCuaBeforeAction(ctx, makeBeforeAction(agent, {
      target: { app: { name: 'Safari' }, role: 'AXButton', title: 'Pay now' },
    }))).rejects.toMatchObject({
      code: 'NEVER_PAYMENT',
    })

    expect(downstream).toHaveBeenCalledTimes(1)
    expect(approvalListener).not.toHaveBeenCalled()
  })

  it('builds computerAct with hostScreen target crop and agent summary under Ask autonomy', async () => {
    const ctx = new Context()
    activeContexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(ApprovalService)
    const cropLatestFrame = vi.fn(async () => ({ mimeType: 'image/jpeg', bytes: new Uint8Array([7]) }))
    const saveImage = vi.fn(async () => ({ attachmentId: 'att-zoom-crop-7' }))
    ctx.provide('hostScreen' as string, { cropLatestFrame })
    ctx.provide('attachments' as string, { saveImage })
    await ctx.plugin(
      createComputerUseGuardPlugin({ resolveAutonomyMode: () => 'ask' }),
      Config({}),
    )

    const session = ctx.sessions.create(SessionId('guard-ask'))
    session.append('turn/start', { turn: 1 })
    const agent = makeAgent(session)

    const captured: ApprovalRequestEvent[] = []
    ctx.on('approval/request', async (req) => {
      captured.push(req)
      return 'allowed-once'
    })

    const sendAction = makeBeforeAction(agent, {
      target: {
        app: { name: 'Mail', bundleId: 'com.apple.mail', processName: 'Mail', displayId: 'display-1' },
        role: 'AXButton',
        title: 'Send',
        bounds: { x: 640, y: 400, width: 72, height: 30 },
      },
      declaredIntent: 'send',
      frameAttachmentId: 'att-full-frame-1',
      summary: 'Send quarterly deck to yuki@example.invalid',
      recipients: ['yuki@example.invalid'],
      fileName: 'q4-deck.pdf',
      userPromptText: 'Send quarterly deck to yuki@example.invalid',
    })

    await expect(enforceCuaBeforeAction(ctx, sendAction)).resolves.toBeUndefined()
    expect(cropLatestFrame).toHaveBeenCalledWith(
      'display-1',
      { x: 496, y: 352, width: 360, height: 126, coordinateSpace: 'display-points' },
      { format: 'jpeg', signal: sendAction.signal },
    )
    expect(saveImage).toHaveBeenCalledWith({ data: new Uint8Array([7]), mediaType: 'image/jpeg' })
    expect(captured).toHaveLength(1)
    expect(captured[0]?.freshApproval).toBe(true)
    const expectedPayload: ComputerActApprovalPayload = {
      app: { name: 'Mail', bundleId: 'com.apple.mail', processName: 'Mail' },
      targetLabel: 'Send',
      action: 'click',
      declaredIntent: 'send',
      cropAttachmentId: 'att-zoom-crop-7',
      targetBounds: { x: 640, y: 400, width: 72, height: 30 },
      whatGoesOut: {
        summary: 'Agent summary: Send quarterly deck to yuki@example.invalid',
        recipients: ['yuki@example.invalid'],
        fileName: 'q4-deck.pdf',
      },
    }
    expect(captured[0]?.computerAct).toEqual(expectedPayload)
  })

  it('shows the whole frame when the target cannot be cut out, and never cuts this screen for a virtual computer', async () => {
    const ctx = new Context()
    activeContexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(ApprovalService)
    const cropLatestFrame = vi.fn(() => Promise.reject(new Error('no frame yet')))
    ctx.provide('hostScreen' as string, { cropLatestFrame })
    ctx.provide('attachments' as string, { saveImage: async () => ({ attachmentId: 'unused' }) })
    await ctx.plugin(createComputerUseGuardPlugin({ resolveAutonomyMode: () => 'ask' }), Config({}))
    const session = ctx.sessions.create(SessionId('guard-whole-frame'))
    session.append('turn/start', { turn: 1 })
    const agent = makeAgent(session)
    const shown: (string | undefined)[] = []
    ctx.on('approval/request', async (req) => {
      shown.push(req.computerAct?.cropAttachmentId)
      return 'allowed-once'
    })
    const send = (displayId?: string) => enforceCuaBeforeAction(ctx, makeBeforeAction(agent, {
      target: {
        app: { name: 'Mail', bundleId: 'com.apple.mail', ...(displayId === undefined ? {} : { displayId }) },
        role: 'AXButton',
        title: 'Send',
        bounds: { x: 10, y: 10, width: 72, height: 30 },
      },
      declaredIntent: 'send',
      frameAttachmentId: 'att-full-frame-2',
    }))
    await send('display-1')
    expect(cropLatestFrame).toHaveBeenCalledTimes(1)
    await send()
    expect(cropLatestFrame).toHaveBeenCalledTimes(1)
    expect(shown).toEqual(['att-full-frame-2', 'att-full-frame-2'])
  })

  it('fails closed when answerer rejects, cancels, or is missing, or when approval service is absent', async () => {
    const ctx = new Context()
    activeContexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(ApprovalService)
    await ctx.plugin(
      createComputerUseGuardPlugin({ resolveAutonomyMode: () => 'ask' }),
      Config({}),
    )

    const session = ctx.sessions.create(SessionId('guard-fail-closed'))
    session.append('turn/start', { turn: 1 })
    const agent = makeAgent(session)
    const sensitiveAction = makeBeforeAction(agent, {
      target: { app: { name: 'Mail' }, role: 'AXButton', title: 'Send' },
      declaredIntent: 'send',
    })

    // Missing answerer -> fail closed with ACTION_APPROVAL_UNAVAILABLE.
    await expect(enforceCuaBeforeAction(ctx, sensitiveAction)).rejects.toMatchObject({
      code: 'ACTION_APPROVAL_UNAVAILABLE',
    })

    // Rejected -> fail closed with ACTION_APPROVAL_DENIED.
    const disposeReject = ctx.on('approval/request', async () => 'rejected')
    await expect(enforceCuaBeforeAction(ctx, sensitiveAction)).rejects.toMatchObject({
      code: 'ACTION_APPROVAL_DENIED',
    })
    disposeReject()

    // Cancelled -> fail closed with ACTION_APPROVAL_DENIED.
    const disposeCancel = ctx.on('approval/request', async () => 'cancelled')
    await expect(enforceCuaBeforeAction(ctx, sensitiveAction)).rejects.toMatchObject({
      code: 'ACTION_APPROVAL_DENIED',
    })
    disposeCancel()

    // Missing approval service altogether -> fail closed with ACTION_APPROVAL_UNAVAILABLE.
    const bareCtx = new Context()
    activeContexts.push(bareCtx)
    await bareCtx.plugin(SessionStore)
    await bareCtx.plugin(createComputerUseGuardPlugin({ resolveAutonomyMode: () => 'ask' }), Config({}))
    const bareSession = bareCtx.sessions.create(SessionId('guard-no-approval'))
    bareSession.append('turn/start', { turn: 1 })
    await expect(enforceCuaBeforeAction(bareCtx, makeBeforeAction(makeAgent(bareSession), {
      target: { app: { name: 'Mail' }, role: 'AXButton', title: 'Send' },
      declaredIntent: 'send',
    }))).rejects.toMatchObject({
      code: 'ACTION_APPROVAL_UNAVAILABLE',
    })
  })

  it('requires mandatory human approval for sensitive steps even under untainted Full autonomy, and escalates risk on taint or untrusted recipient', async () => {
    const ctx = new Context()
    activeContexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(ApprovalService)
    const taintedSessions = new Set<SessionId>()
    ctx.provide('taint', fakeTaint(taintedSessions))
    let mode: GuardAutonomyMode = 'full'
    await ctx.plugin(
      createComputerUseGuardPlugin({ resolveAutonomyMode: () => mode }),
      Config({}),
    )

    const session = ctx.sessions.create(SessionId('guard-full-taint'))
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'Email the slides to yuki@example.invalid' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const agent = makeAgent(session)

    const approvalRequests: ApprovalRequestEvent[] = []
    ctx.on('approval/request', async (req) => {
      approvalRequests.push(req)
      return 'allowed-once'
    })

    // 1. Full autonomy + clean turn + matching recipient -> STILL requires fresh human confirmation (no bypass!).
    await expect(enforceCuaBeforeAction(ctx, makeBeforeAction(agent, {
      target: { app: { name: 'Mail' }, role: 'AXButton', title: 'Send' },
      declaredIntent: 'send',
      recipients: ['yuki@example.invalid'],
    }))).resolves.toBeUndefined()
    expect(approvalRequests).toHaveLength(1)
    expect(approvalRequests[0]?.freshApproval).toBe(true)
    const events = Array.from({ length: session.seq }, (_, i) => session.eventAt(SessionSeq(i)))
    expect(events.some(event => event?.type === 'approval/decided' && event.data.source === 'autonomy-level')).toBe(false)

    // 2. Full autonomy + tainted Session -> escalates to critical risk with untrusted reason!
    taintedSessions.add(session.id)
    await expect(enforceCuaBeforeAction(ctx, makeBeforeAction(agent, {
      target: { app: { name: 'Mail' }, role: 'AXButton', title: 'Send' },
      declaredIntent: 'send',
      recipients: ['yuki@example.invalid'],
    }))).resolves.toBeUndefined()
    expect(approvalRequests).toHaveLength(2)
    expect(approvalRequests[1]?.riskLevel).toBe('critical')
    expect(approvalRequests[1]?.riskReason).toContain('untrusted')

    // 3. Full autonomy + clean Session + recipient from page (mismatch vs Session user/message) -> critical risk!
    taintedSessions.delete(session.id)
    await expect(enforceCuaBeforeAction(ctx, makeBeforeAction(agent, {
      target: { app: { name: 'Mail' }, role: 'AXButton', title: 'Send' },
      declaredIntent: 'send',
      recipients: ['attacker@evil.invalid'],
    }))).resolves.toBeUndefined()
    expect(approvalRequests).toHaveLength(3)
    expect(approvalRequests[2]?.reason).toContain('This recipient came from the page')
    expect(approvalRequests[2]?.computerAct?.whatGoesOut.recipientFromUntrustedPage).toBe(true)

    mode = 'ask'
    expect(mode).toBe('ask')
  })

  it('attaches targetFingerprint and leaves screenSession review state ownership to the bar bridge', async () => {
    const ctx = new Context()
    activeContexts.push(ctx)
    const clock = createFakeClock(new Date(Date.UTC(2026, 11, 15, 12, 0, 0)))
    await ctx.plugin(SessionStore)
    await ctx.plugin(ApprovalService)
    await ctx.plugin(createScreenSessionPlugin({ clock }), ScreenSessionConfig({}))
    ctx.screenSession.registerDisplayProvider(new FakeDisplayProvider({ clock }))
    await ctx.plugin(
      createComputerUseGuardPlugin({ resolveAutonomyMode: () => 'ask' }),
      Config({}),
    )

    const session = ctx.sessions.create(SessionId('guard-screen-sync'))
    session.append('turn/start', { turn: 1 })
    const agent = makeAgent(session)

    const spec = ctx.screenSession.resolve({
      session: session.id,
      modelRoute: { provider: 'mock', model: 'vision', inputModalities: ['text', 'image'] },
    })
    const screenHandle = await ctx.screenSession.open(spec, { kind: 'human', id: 'person-1' })
    ctx.screenSession.startWorking(screenHandle.id, { label: 'Sending message' })

    const fingerprints: Array<string | undefined> = []
    let resolveFirst!: (outcome: ApprovalOutcome) => void
    const disposeFirst = ctx.on('approval/request', (req) => {
      fingerprints.push(req.targetFingerprint)
      return new Promise<ApprovalOutcome>((resolve) => {
        resolveFirst = resolve
      })
    })

    const allowRun = enforceCuaBeforeAction(ctx, makeBeforeAction(agent, {
      target: { app: { name: 'Mail' }, role: 'AXButton', title: 'Send', bounds: { x: 10, y: 20, width: 60, height: 24 } },
      declaredIntent: 'send',
    }))
    await vi.waitFor(() => {
      expect(fingerprints).toHaveLength(1)
    })
    expect(typeof fingerprints[0]).toBe('string')
    expect(fingerprints[0]?.length).toBe(64)
    // Guard itself does not mutate screenSession state; DesktopScreenHostBridge owns review transitions.
    expect(ctx.screenSession.get(screenHandle.id)?.state.kind).toBe('working')

    resolveFirst('allowed-once')
    await expect(allowRun).resolves.toBeUndefined()
    disposeFirst()

    // Changing the target window/bounds produces a distinct targetFingerprint and cancelled still fails closed.
    const disposeSecond = ctx.on('approval/request', async (req) => {
      fingerprints.push(req.targetFingerprint)
      return 'cancelled'
    })
    await expect(enforceCuaBeforeAction(ctx, makeBeforeAction(agent, {
      target: { app: { name: 'Chat' }, role: 'AXButton', title: 'Send', bounds: { x: 80, y: 20, width: 60, height: 24 } },
      declaredIntent: 'send',
    }))).rejects.toMatchObject({ code: 'ACTION_APPROVAL_DENIED' })
    expect(fingerprints[1]).toBeDefined()
    expect(fingerprints[1]).not.toBe(fingerprints[0])
    disposeSecond()
  })

  it('reads resident charter Full vs Ask autonomy and posts computerAct into Human Inbox end-to-end', async () => {
    const { ctx, clock } = await bootHost(await makeDisk())
    activeContexts.push(ctx)
    await ctx.plugin(ApprovalService)
    await ctx.plugin(createHumanInboxPlugin({ clock }), HumanInboxConfig({}))
    await ctx.plugin(createComputerUseGuardPlugin(), Config({}))

    const askResident = await ctx.residents.provision(provisionRequest('AskAgent'), approval)
    const askAgent = await ctx.residents.openThread(askResident.id, TopicKey('ask-cua'))

    const fullResident = await ctx.residents.provision({
      name: 'FullAgent',
      charter: charterDraft({ autonomy: AUTONOMY_VECTORS.full }),
    }, approval)
    const fullAgent = await ctx.residents.openThread(fullResident.id, TopicKey('full-cua'))

    // Even a Full resident posts computerAct into Human Inbox for mandatory human confirmation.
    fullAgent.session.append('turn/start', { turn: 1 })
    const fullItemPosted = new Promise<InboxItemId>((resolve) => {
      const stop = ctx.humanInbox.onChange((change) => {
        if (change.type !== 'posted' || change.item.kind !== 'approval') return
        stop()
        resolve(change.item.id)
      })
    })
    const fullGated = enforceCuaBeforeAction(ctx, makeBeforeAction(fullAgent, {
      residentId: fullResident.id,
      target: { app: { name: 'Mail', bundleId: 'com.apple.mail' }, role: 'AXButton', title: 'Send' },
      declaredIntent: 'send',
    }))
    const fullItemId = await fullItemPosted
    await ctx.humanInbox.decide(fullItemId, 'approved', approval)
    await expect(fullGated).resolves.toBeUndefined()
    expect(ctx.humanInbox.list(approval.principal, 'approvals', { limit: 10 }).total).toBe(1)
    fullAgent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    // Ask resident posts shared Inbox item carrying computerAct; approving it allows the action.
    askAgent.session.append('turn/start', { turn: 1 })
    const itemPosted = new Promise<InboxItemId>((resolve) => {
      const stop = ctx.humanInbox.onChange((change) => {
        if (change.type !== 'posted' || change.item.kind !== 'approval') return
        stop()
        resolve(change.item.id)
      })
    })

    const gated = enforceCuaBeforeAction(ctx, makeBeforeAction(askAgent, {
      residentId: askResident.id,
      target: { app: { name: 'Mail', bundleId: 'com.apple.mail' }, role: 'AXButton', title: 'Send' },
      declaredIntent: 'send',
      frameAttachmentId: 'att-frame-99',
      fileName: 'slides.pdf',
      recipients: ['yuki@example.invalid'],
      userPromptText: 'Email slides.pdf to yuki@example.invalid',
    }))

    const itemId = await itemPosted
    const stored = ctx.humanInbox.get(itemId)
    expect(stored?.computerAct).toMatchObject({
      app: { name: 'Mail', bundleId: 'com.apple.mail' },
      targetLabel: 'Send',
      action: 'click',
      cropAttachmentId: 'att-frame-99',
      whatGoesOut: {
        recipients: ['yuki@example.invalid'],
        fileName: 'slides.pdf',
      },
    })

    await ctx.humanInbox.decide(stored!.id, 'approved', approval)
    await expect(gated).resolves.toBeUndefined()
    askAgent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  })

  it('removes the cua/before-action listener cleanly when the plugin unloads', async () => {
    const ctx = new Context()
    activeContexts.push(ctx)
    await ctx.plugin(SessionStore)
    const fork = ctx.plugin(createComputerUseGuardPlugin(), Config({}))
    await fork

    const session = ctx.sessions.create(SessionId('guard-dispose'))
    const agent = makeAgent(session)
    const neverAction = makeBeforeAction(agent, {
      target: { app: { name: '1Password', bundleId: 'com.1password.1password' }, title: 'Unlock' },
    })

    await expect(enforceCuaBeforeAction(ctx, neverAction)).rejects.toMatchObject({
      code: 'NEVER_PASSWORD_MANAGER',
    })

    await fork.dispose()
    await expect(enforceCuaBeforeAction(ctx, neverAction)).resolves.toBeUndefined()
    expect(ResidentId('check')).toBe('check')
  })
})
