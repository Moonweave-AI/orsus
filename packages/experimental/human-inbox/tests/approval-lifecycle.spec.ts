import { expect, it, vi } from 'vitest'
import SpaceRegistry from '@moonweaveai/orsus-space'
import { TopicKey } from '@moonweaveai/orsus-experimental-resident/types'
import { SessionId } from '@moonweaveai/orsus-session'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import type { ApprovalOutcome } from '@moonweaveai/orsus-user-approval/types'
import UserQuestions from '@moonweaveai/orsus-user-questions'
import type { AskUserQuestionAnswer } from '@moonweaveai/orsus-user-questions/types'
import { approval, charterDraft, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import { Config, createHumanInboxPlugin, type HumanInboxService, type HumanInboxItem } from '../src/index.ts'

async function bootApprovalHost(
  inlineHandler: () => Promise<ApprovalOutcome> = () => new Promise<ApprovalOutcome>(() => {}),
) {
  const { ctx, clock } = await bootHost(await makeDisk())
  await ctx.plugin(ApprovalService)
  const generic = vi.fn(inlineHandler)
  ctx.on('approval/request', generic)
  await ctx.plugin(createHumanInboxPlugin({ clock }), Config({}))
  const resident = await ctx.residents.provision(provisionRequest(), approval)
  const agent = await ctx.residents.openThread(resident.id, TopicKey('main'))
  return { ctx, resident, agent, generic }
}

function nextApproval(inbox: HumanInboxService): Promise<HumanInboxItem> {
  return new Promise((resolve) => {
    const stop = inbox.onChange((change) => {
      if (change.type !== 'posted' || change.item.kind !== 'approval') return
      stop()
      resolve(change.item)
    })
  })
}

it('races inline approval and human inbox for a resident binding and delegates ordinary Agents', async () => {
  let resolveInline: ((outcome: ApprovalOutcome) => void) | undefined
  const { ctx, resident, agent, generic } = await bootApprovalHost(() => new Promise<ApprovalOutcome>((resolve) => {
    resolveInline = resolve
  }))
  expect(ctx.residentBindings.boundResidentId(agent.id)).toBe(resident.id)
  agent.session.append('turn/start', { turn: 1 })
  const posted = nextApproval(ctx.humanInbox)
  const pending = ctx.approval.request({ agent, toolName: 'send_email' })
  const item = await posted
  await vi.waitFor(() => { expect(generic).toHaveBeenCalledTimes(1) })
  await ctx.humanInbox.decide(item.id, 'approved', approval)
  await expect(pending).resolves.toBe('allowed-once')
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  // When the inline Conversation UI settles first, the mirrored Inbox item settles cleanly too.
  agent.session.append('turn/start', { turn: 2 })
  const postedInline = nextApproval(ctx.humanInbox)
  const pendingInline = ctx.approval.request({ agent, toolName: 'send_email' })
  const inlineItem = await postedInline
  await vi.waitFor(() => { expect(generic).toHaveBeenCalledTimes(2) })
  resolveInline?.('allowed-once')
  await expect(pendingInline).resolves.toBe('allowed-once')
  expect(ctx.humanInbox.get(inlineItem.id)?.state).toBe('approved')
  agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })

  const ordinary = await ctx.agentLoop.create(SessionId('ordinary-approval'), { provider: 'mock', model: 'mock' })
  expect(ctx.residentBindings.boundResidentId(ordinary.id)).toBeUndefined()
  ordinary.session.append('turn/start', { turn: 1 })
  const ordinaryPending = ctx.approval.request({ agent: ordinary, toolName: 'send_email' })
  await vi.waitFor(() => { expect(generic).toHaveBeenCalledTimes(3) })
  resolveInline?.('allowed-once')
  await expect(ordinaryPending).resolves.toBe('allowed-once')
  ordinary.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(generic).toHaveBeenCalledTimes(3)
})

it('keeps an archived Session bound and denies its approval without delegating or posting', async () => {
  const { ctx, resident, agent, generic } = await bootApprovalHost()
  await ctx.residents.archive(resident.id, approval)
  expect(ctx.residentBindings.boundResidentId(agent.id)).toBe(resident.id)
  await expect(ctx.residentMemory.residentOf(agent.id)).resolves.toBeUndefined()

  agent.session.append('turn/start', { turn: 1 })
  await expect(ctx.approval.request({ agent, toolName: 'send_email' })).resolves.toBe('unavailable')
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(generic).not.toHaveBeenCalled()
  expect(ctx.humanInbox.list(approval.principal, 'approvals', { limit: 10 }).total).toBe(0)
})

it('keeps a human decision in the inbox but denies its grant after the resident is archived', async () => {
  const { ctx, resident, agent, generic } = await bootApprovalHost()
  agent.session.append('turn/start', { turn: 1 })
  const posted = nextApproval(ctx.humanInbox)
  const pending = ctx.approval.request({ agent, toolName: 'send_email' })
  const item = await posted
  await ctx.residents.archive(resident.id, approval)
  await ctx.humanInbox.decide(item.id, 'approved', approval)
  await expect(pending).resolves.toBe('unavailable')
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  const decision = agent.session.snapshotEvents().find(event => event.type === 'approval/decided')
  expect(decision?.data).toMatchObject({ outcome: 'unavailable' })
  expect(ctx.humanInbox.audit(item.id).map(entry => entry.action)).toEqual(['posted', 'approved'])
  expect(generic).toHaveBeenCalledTimes(1)
})

it('falls back to Space owners/admins and organization approvers when escalation has no human and fallbackApprovers is empty', async () => {
  const { ctx, clock } = await bootHost(await makeDisk())
  await ctx.plugin(SpaceRegistry)
  await ctx.plugin(ApprovalService)
  const inlineUi = vi.fn(() => Promise.resolve<ApprovalOutcome>('allowed-once'))
  ctx.on('approval/request', inlineUi)
  await ctx.plugin(createHumanInboxPlugin({ clock }), Config({ fallbackApprovers: [] }))

  const personaSpace = await ctx.spaceRegistry.createSpace('Specialist Space')
  const orgSpace = await ctx.spaceRegistry.createSpace('Org Pages')
  ctx.provide('organizationPagesSpace', orgSpace.id)
  const spaceOwner = (await ctx.spaceRegistry.inviteMember(personaSpace.id, 'owner', 'SpaceOwner', 'member', 'password')).principalId
  await ctx.spaceRegistry.setMember(personaSpace.id, spaceOwner, 'owner')
  const spaceAdmin = (await ctx.spaceRegistry.inviteMember(personaSpace.id, 'owner', 'SpaceAdmin', 'member', 'password')).principalId
  await ctx.spaceRegistry.setMember(personaSpace.id, spaceAdmin, 'admin')
  const regularMember = (await ctx.spaceRegistry.inviteMember(personaSpace.id, 'owner', 'Regular', 'member', 'password')).principalId
  const orgAdmin = (await ctx.spaceRegistry.inviteMember(orgSpace.id, 'owner', 'OrgAdmin', 'member', 'password')).principalId
  await ctx.spaceRegistry.setMember(orgSpace.id, orgAdmin, 'admin')

  const lead = await ctx.residents.provision(provisionRequest('Lead'), approval)
  const specialist = await ctx.residents.provision({
    name: 'Specialist',
    charter: charterDraft({
      personaPage: { spaceId: personaSpace.id, pageId: 'persona-specialist' },
      escalation: [{ kind: 'agent', resident: lead.id }],
    }),
  }, approval)

  // Externally bound Work Session (not in resident_thread).
  const workAgent = await ctx.agentLoop.create(SessionId('work-session-approval'), { provider: 'mock', model: 'mock' })
  const release = ctx.residentBindings.registerSessionBinding!(workAgent.id, specialist.id)
  try {
    workAgent.session.append('turn/start', { turn: 1 })
    const posted = nextApproval(ctx.humanInbox)
    const outcome = await ctx.approval.request({ agent: workAgent, toolName: 'canti_task_update' })
    const item = await posted
    expect(outcome).toBe('allowed-once')
    expect(inlineUi).toHaveBeenCalledTimes(1)
    expect(item.to).toContain(spaceOwner)
    expect(item.to).toContain(spaceAdmin)
    expect(item.to).toContain(orgAdmin)
    expect(item.to).not.toContain(regularMember)
    expect(ctx.humanInbox.get(item.id)?.state).toBe('approved')
    workAgent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  } finally {
    release()
  }
})

it('preserves ACP machine policy origin without attributing a resident approval to a human principal', async () => {
  const acpOrigin = Symbol.for('@moonweaveai/orsus-acp/approval-origin')
  const { ctx, clock } = await bootHost(await makeDisk())
  await ctx.plugin(ApprovalService)
  ctx.on('approval/request', (request) => {
    Object.defineProperty(request, acpOrigin, { value: 'acp', configurable: true })
    ctx.approval.noteDecision(request, { source: 'policy' })
    return Promise.resolve<ApprovalOutcome>('allowed-once')
  })
  await ctx.plugin(createHumanInboxPlugin({ clock }), Config({}))
  const resident = await ctx.residents.provision(provisionRequest(), approval)
  const agent = await ctx.residents.openThread(resident.id, TopicKey('acp-owned'))

  agent.session.append('turn/start', { turn: 1 })
  const posted = nextApproval(ctx.humanInbox)
  const outcome = await ctx.approval.request({ agent, toolName: 'capability_request' })
  const item = await posted
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  expect(outcome).toBe('allowed-once')
  const stored = ctx.humanInbox.get(item.id)
  expect(stored?.state).toBe('approved')
  expect(stored?.decision).toBeUndefined()
  const decided = agent.session.snapshotEvents().findLast(event => event.type === 'approval/decided')
  expect(decided?.data).toMatchObject({ outcome: 'allowed-once', source: 'policy' })
  expect(decided?.data).not.toHaveProperty('by')
})

it('forwards computerAct payload into persisted approval items while keeping existing items compatible', async () => {
  const { ctx, agent } = await bootApprovalHost()
  const computerAct = {
    app: { name: 'Mail', bundleId: 'com.apple.mail', processName: 'Mail' },
    targetLabel: 'Send',
    action: 'click',
    declaredIntent: 'send' as const,
    cropAttachmentId: 'att-crop-mail-1',
    targetBounds: { x: 648, y: 404, width: 72, height: 30 },
    whatGoesOut: {
      summary: 'Agent summary: Send quarterly report to yuki@example.invalid',
      recipients: ['yuki@example.invalid'],
      fileName: 'q4-report.pdf',
      recipientFromUntrustedPage: true,
    },
  }

  agent.session.append('turn/start', { turn: 1 })
  const posted = nextApproval(ctx.humanInbox)
  const pending = ctx.approval.request({
    agent,
    toolName: 'cua',
    reason: 'This recipient came from the page',
    freshApproval: true,
    computerAct,
  })
  const item = await posted
  expect(item.computerAct).toEqual(computerAct)
  expect(ctx.humanInbox.get(item.id)?.computerAct).toEqual(computerAct)

  await ctx.humanInbox.decide(item.id, 'approved', approval)
  await expect(pending).resolves.toBe('allowed-once')
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  // Existing approval requests without computerAct continue to store and resolve cleanly.
  agent.session.append('turn/start', { turn: 2 })
  const plainPosted = nextApproval(ctx.humanInbox)
  const plainPending = ctx.approval.request({ agent, toolName: 'send_email' })
  const plainItem = await plainPosted
  expect(plainItem.computerAct).toBeUndefined()
  await ctx.humanInbox.decide(plainItem.id, 'rejected', approval)
  await expect(plainPending).resolves.toBe('rejected')
  agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
})

it('settles resident and mirrored inbox items with the real outcome when resolvePending aborts the waterfall', async () => {
  const { ctx, agent } = await bootApprovalHost()
  await ctx.plugin(UserQuestions)
  ctx.provide('organizationPagesSpace', 'org')
  ctx.provide('spaceRegistry', {
    listSpaces: () => [],
    getAccountScope: () => ({ mode: 'unrestricted' }),
    listMembers: () => [{ principalId: 'alice', role: 'owner', status: 'active' }],
  } as never)
  ctx.on('user-questions/request', () => new Promise<AskUserQuestionAnswer>(() => {}))

  // Resident Session settled externally via resolvePending -> inbox item becomes approved, not expired/cancelled.
  agent.session.append('turn/start', { turn: 1 })
  const residentPosted = nextApproval(ctx.humanInbox)
  const residentPending = ctx.approval.request({ agent, toolName: 'send_email' })
  const residentItem = await residentPosted
  await vi.waitFor(() => { expect(ctx.approval.listPending(agent.id)).toHaveLength(1) })
  const [residentSnap] = ctx.approval.listPending(agent.id)
  expect(ctx.approval.resolvePending(residentSnap!.requestId, 'allowed-once', { source: 'inline' })).toBe(true)
  await expect(residentPending).resolves.toBe('allowed-once')
  await vi.waitFor(() => { expect(ctx.humanInbox.get(residentItem.id)?.state).toBe('approved') })
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  // Ordinary mirrored Session approval and question settled externally via resolvePending -> approved / done, not expired.
  const ordinary = await ctx.agentLoop.create(SessionId('ordinary-resolve-pending'), { provider: 'mock', model: 'mock' })
  ordinary.session.append('turn/start', { turn: 1 })
  const mirroredPosted = nextApproval(ctx.humanInbox)
  const mirroredPending = ctx.approval.request({ agent: ordinary, toolName: 'bash' })
  const mirroredItem = await mirroredPosted
  await vi.waitFor(() => { expect(ctx.approval.listPending(ordinary.id)).toHaveLength(1) })
  const [mirroredSnap] = ctx.approval.listPending(ordinary.id)
  expect(ctx.approval.resolvePending(mirroredSnap!.requestId, 'allowed-once', { source: 'inline' })).toBe(true)
  await expect(mirroredPending).resolves.toBe('allowed-once')
  await vi.waitFor(() => { expect(ctx.humanInbox.get(mirroredItem.id)?.state).toBe('approved') })

  const questionPosted = new Promise<HumanInboxItem>((resolve) => {
    const stop = ctx.humanInbox.onChange((change) => {
      if (change.type !== 'posted' || change.item.kind !== 'question') return
      stop()
      resolve(change.item)
    })
  })
  const expectedAnswer: AskUserQuestionAnswer = { answers: [{ id: 'q1', selected: ['Yes'] }] }
  const questionPending = ctx.userQuestions.ask({
    agent: ordinary,
    questions: [{ id: 'q1', question: 'Continue?', options: [{ label: 'Yes' }, { label: 'No' }] }],
  })
  const questionItem = await questionPosted
  await vi.waitFor(() => { expect(ctx.userQuestions.listPending(ordinary.id)).toHaveLength(1) })
  const [questionSnap] = ctx.userQuestions.listPending(ordinary.id)
  expect(ctx.userQuestions.resolvePending(questionSnap!.requestId, expectedAnswer)).toBe(true)
  await expect(questionPending).resolves.toEqual(expectedAnswer)
  await vi.waitFor(() => { expect(ctx.humanInbox.get(questionItem.id)?.state).toBe('done') })
  ordinary.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
})
