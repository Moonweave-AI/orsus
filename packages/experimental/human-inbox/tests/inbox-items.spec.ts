/** Inbox items: scope, questions, read flags, actions, mirrors, risk, and notes. */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { TopicKey, type ResidentView } from '@moonweaveai/orsus-experimental-resident/types'
import type { McpTaskInputClaim, McpTaskInputRequest, McpTaskInputResponse } from '@moonweaveai/orsus-mcp-client'
import { scopeTarget } from '@moonweaveai/orsus-scope'
import { SessionId, SessionSeq } from '@moonweaveai/orsus-session'
import SandboxPolicy from '@moonweaveai/orsus-sandbox-policy'
import ApprovalService from '@moonweaveai/orsus-user-approval'
import UserQuestions from '@moonweaveai/orsus-user-questions'
import type { AskUserQuestionAnswer } from '@moonweaveai/orsus-user-questions/types'
import type { ApprovalOutcome } from '@moonweaveai/orsus-user-approval/types'
import { ToolCallId } from '@moonweaveai/orsus-llm/brand'
import { approval, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import {
  deliverDecisionNote, HumanInboxProvider, Config, InboxDecisionForbidden, InboxDecisionInvalid, InboxItemInvalid, InboxItemNotOpen,
  InboxQuestionClosed, createHumanInboxPlugin, inboxItemDomainSpec, sandboxRisk,
  type HumanInboxItem, type InboxAction, type MemberRef, type NewInboxItem,
} from '../src/index.ts'

const alice: MemberRef = { kind: 'human', principal: 'alice' }
const bob: MemberRef = { kind: 'human', principal: 'bob' }

async function boot(config: Parameters<typeof Config>[0] = {}) {
  const { ctx, clock } = await bootHost(await makeDisk())
  await ctx.plugin(ApprovalService)
  await ctx.plugin(createHumanInboxPlugin({ clock }), Config({ fallbackApprovers: ['alice'], ...config }))
  const resident = await ctx.residents.provision(provisionRequest(), approval)
  const author: MemberRef = { kind: 'agent', resident: resident.id }
  const post = (patch: Partial<NewInboxItem> = {}): Promise<HumanInboxItem> => ctx.humanInbox.post({
    kind: 'draft', to: ['alice', 'bob'], from: author, title: 'Reply', body: 'text', ...patch,
  })
  return { ctx, clock, resident, author, post }
}

/** Mount a minimal organization Space whose members have the given roles. */
function organization(ctx: Context, members: Record<string, 'owner' | 'admin' | 'member'>): (next: Record<string, 'owner' | 'admin' | 'member'>) => void {
  let current = members
  ctx.provide('organizationPagesSpace', 'org')
  ctx.provide('spaceRegistry', {
    listSpaces: () => [],
    getAccountScope: () => ({ mode: 'unrestricted' }),
    listMembers: () => Object.entries(current).map(([principalId, role]) => ({ principalId, role, status: 'active' })),
  } as never)
  return (next) => { current = next }
}

const question = { id: 'q1', question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }] }
const answerOf: AskUserQuestionAnswer = { answers: [{ id: 'q1', selected: ['Yes'] }] }

it('records the scope of an approval and defaults it to once', async () => {
  const { ctx, post } = await boot()
  const first = await post({ kind: 'approval', title: 'Approve send_email' })
  const decided = await ctx.humanInbox.decide(first.id, 'approved', alice, 'ok', undefined, 'hour')
  expect(decided.decision).toEqual({ verdict: 'approved', scope: 'hour', by: alice, at: decided.decision?.at })
  expect(ctx.humanInbox.audit(first.id).at(-1)).toMatchObject({ action: 'approved', scope: 'hour', note: 'ok' })
  const second = await post({ kind: 'approval', title: 'Approve send_file' })
  expect((await ctx.humanInbox.decide(second.id, 'approved', alice)).decision?.scope).toBe('once')
  const rejected = await post({ kind: 'approval', title: 'Approve rm' })
  expect((await ctx.humanInbox.decide(rejected.id, 'rejected', alice)).decision).toMatchObject({ verdict: 'rejected' })
  expect((await ctx.humanInbox.decide(rejected.id, 'rejected', alice).catch((error: unknown) => error))).toBeInstanceOf(InboxItemNotOpen)
})

it('refuses a scope on a rejection or on an item that is not an approval', async () => {
  const { ctx, post } = await boot()
  const tool = await post({ kind: 'approval', title: 'Approve send_email' })
  await expect(ctx.humanInbox.decide(tool.id, 'rejected', alice, undefined, undefined, 'always')).rejects.toBeInstanceOf(InboxDecisionInvalid)
  const proposal = await post({ kind: 'proposal', title: 'Hire' })
  await expect(ctx.humanInbox.decide(proposal.id, 'approved', alice, undefined, undefined, 'session')).rejects.toBeInstanceOf(InboxDecisionInvalid)
  expect((await ctx.humanInbox.decide(proposal.id, 'approved', alice)).decision?.scope).toBeUndefined()
})

it('stores structured payloads only on their item kinds', async () => {
  const { ctx, post } = await boot()
  const draft = await post({ draft: { to: ['vendor@example.com'], subject: 'Re: quote', body: 'Hello' } })
  expect(ctx.humanInbox.get(draft.id)?.draft).toEqual({ to: ['vendor@example.com'], subject: 'Re: quote', body: 'Hello' })
  const review = await post({ kind: 'proposal', review: { spaceId: 's1', taskId: 't1', attemptId: 'a1', sessionId: SessionId('s') } })
  expect(review.review?.taskId).toBe('t1')
  await expect(post({ kind: 'mention', draft: { to: [], body: 'x' } })).rejects.toBeInstanceOf(InboxItemInvalid)
  await expect(post({ kind: 'draft', review: { spaceId: 's', taskId: 't' } })).rejects.toBeInstanceOf(InboxItemInvalid)
  await expect(post({ kind: 'draft', actions: [] })).rejects.toBeInstanceOf(InboxItemInvalid)
  await expect(post({ kind: 'draft', risk: sandboxRisk('read-only') })).rejects.toBeInstanceOf(InboxItemInvalid)
  await expect(post({ kind: 'draft', mirrored: true })).rejects.toBeInstanceOf(InboxItemInvalid)
  await expect(post({ kind: 'draft', question: { questions: [question] } })).rejects.toBeInstanceOf(InboxItemInvalid)
  await expect(post({ kind: 'question' })).rejects.toBeInstanceOf(InboxItemInvalid)
  await expect(post({ kind: 'question', question: { questions: [question], answer: answerOf } })).rejects.toBeInstanceOf(InboxItemInvalid)
})

it('announces a snooze, a Later move, and a return, once per change', async () => {
  const { ctx, clock, post } = await boot()
  const changes: string[] = []
  ctx.humanInbox.onChange((change) => { changes.push(change.type) })
  const item = await post()
  const until = clock.now().getTime() + 60_000
  await ctx.humanInbox.snooze(item.id, until, alice)
  await ctx.humanInbox.snooze(item.id, until, alice)
  await ctx.humanInbox.setLater(item.id, true, alice)
  await ctx.humanInbox.setLater(item.id, false, alice)
  await ctx.humanInbox.setLater(item.id, false, alice)
  expect(changes).toEqual(['posted', 'deferred', 'deferred', 'restored'])
})

it('tracks read flags per principal and marks all read', async () => {
  const { ctx, post } = await boot()
  const changes: string[] = []
  ctx.humanInbox.onChange((change) => { changes.push(change.type) })
  const one = await post({ section: 'a' })
  const two = await post({ section: 'b' })
  expect(ctx.humanInbox.list('alice', undefined, { limit: 10, unread: true }).total).toBe(2)
  await ctx.humanInbox.setRead(one.id, true, alice)
  await ctx.humanInbox.setRead(one.id, true, alice)
  expect(changes.filter(type => type === 'read')).toHaveLength(1)
  expect(ctx.humanInbox.get(one.id)?.readBy).toEqual(['alice'])
  expect(ctx.humanInbox.list('bob', undefined, { limit: 10, unread: true }).total).toBe(2)
  expect(ctx.humanInbox.list('alice', undefined, { limit: 10, unread: false }).items.map(item => item.id)).toEqual([one.id])
  await ctx.humanInbox.setRead(one.id, false, alice)
  expect(ctx.humanInbox.get(one.id)?.readBy).toEqual([])
  await expect(ctx.humanInbox.setRead(one.id, true, { kind: 'human', principal: 'mallory' })).rejects.toBeInstanceOf(InboxDecisionForbidden)
  expect(await ctx.humanInbox.markAllRead('alice', 'b')).toBe(1)
  expect(ctx.humanInbox.get(two.id)?.readBy).toEqual(['alice'])
  expect(await ctx.humanInbox.markAllRead('alice')).toBe(1)
  expect(await ctx.humanInbox.markAllRead('alice')).toBe(0)
  expect(ctx.humanInbox.get(one.id)?.readBy).toEqual(['alice'])
})

it('answers a continued question through the bridge and refuses other answers', async () => {
  const { ctx, post } = await boot()
  const call = { sessionId: SessionId('asker'), callId: ToolCallId('call-1'), toolName: 'ask_user_question' }
  const item = await post({ kind: 'question', question: { questions: [question] }, toolCall: call })
  const bridge = vi.fn(() => true)
  await expect(ctx.humanInbox.decide(item.id, 'done', alice)).rejects.toBeInstanceOf(InboxDecisionInvalid)
  await expect(ctx.humanInbox.answerQuestion(item.id, { answers: [] }, alice, bridge)).rejects.toBeInstanceOf(InboxItemInvalid)
  await expect(ctx.humanInbox.answerQuestion(item.id, answerOf, { kind: 'human', principal: 'mallory' }, bridge))
    .rejects.toBeInstanceOf(InboxDecisionForbidden)
  await expect(ctx.humanInbox.answerQuestion(item.id, answerOf, alice, () => false)).rejects.toBeInstanceOf(InboxQuestionClosed)
  const answered = await ctx.humanInbox.answerQuestion(item.id, answerOf, alice, bridge)
  expect(bridge).toHaveBeenCalledWith({ sessionId: 'asker', callId: 'call-1' }, answerOf)
  expect(answered).toMatchObject({ state: 'done', question: { answer: answerOf } })
  expect(ctx.humanInbox.audit(item.id).at(-1)).toMatchObject({ action: 'answered' })
  await expect(ctx.humanInbox.answerQuestion(item.id, answerOf, alice, bridge)).rejects.toBeInstanceOf(InboxItemNotOpen)
  await expect(ctx.humanInbox.reopen(item.id, 1, alice)).rejects.toThrow()
  const plain = await post({ kind: 'draft' })
  await expect(ctx.humanInbox.answerQuestion(plain.id, answerOf, alice, bridge)).rejects.toBeInstanceOf(InboxDecisionInvalid)
  const unbridged = await post({ kind: 'question', question: { questions: [question] } })
  await expect(ctx.humanInbox.answerQuestion(unbridged.id, answerOf, alice, bridge)).rejects.toBeInstanceOf(InboxDecisionInvalid)
})

it('closes a question unanswered for its recipient only', async () => {
  const { ctx, post } = await boot()
  const item = await post({ kind: 'question', question: { questions: [question] } })
  await expect(ctx.humanInbox.closeQuestion(item.id, { kind: 'human', principal: 'mallory' })).rejects.toBeInstanceOf(InboxDecisionForbidden)
  expect(await ctx.humanInbox.closeQuestion(item.id, alice)).toMatchObject({ state: 'done', readBy: ['alice'], decision: { verdict: 'done' } })
  await expect(ctx.humanInbox.closeQuestion(item.id, alice)).rejects.toBeInstanceOf(InboxItemNotOpen)
  const call = { sessionId: SessionId('asker'), callId: ToolCallId('call-1'), toolName: 'ask_user_question' }
  const waiting = await post({ kind: 'question', question: { questions: [question] }, toolCall: call })
  await expect(ctx.humanInbox.closeQuestion(waiting.id, alice)).rejects.toBeInstanceOf(InboxDecisionInvalid)
})

it('performs and audits alert actions, recording a failed attempt', async () => {
  const { ctx } = await boot()
  const actions: InboxAction[] = [
    { kind: 'retry', target: { kind: 'schedule', scheduleId: 'sch-1' } },
    { kind: 'reauth', provider: 'github' },
  ]
  const { item } = await ctx.humanInbox.postSystemAlert({ source: 'schedule', incidentId: 'run-1', to: ['alice'], title: 'Run failed', body: 'x', actions })
  const perform = vi.fn(() => Promise.resolve())
  const acted = await ctx.humanInbox.performAction(item.id, 0, alice, perform)
  expect(perform).toHaveBeenCalledWith(actions[0])
  expect(acted.state).toBe('open')
  expect(ctx.humanInbox.audit(item.id).at(-1)).toMatchObject({ action: 'acted', note: 'retry schedule started' })
  await expect(ctx.humanInbox.performAction(item.id, 1, alice, () => Promise.reject(new Error('denied')))).rejects.toThrow('denied')
  expect(ctx.humanInbox.audit(item.id).at(-1)).toMatchObject({ action: 'acted', note: 'reauth github failed: denied' })
  await expect(ctx.humanInbox.performAction(item.id, 5, alice, perform)).rejects.toBeInstanceOf(InboxItemInvalid)
  await expect(ctx.humanInbox.performAction(item.id, 0, bob, perform, () => false)).rejects.toBeInstanceOf(InboxDecisionForbidden)
  await ctx.humanInbox.decide(item.id, 'done', alice)
  await ctx.humanInbox.setRead(item.id, false, alice)
  expect(ctx.humanInbox.list('alice', undefined, { limit: 10, unread: true }).total).toBe(0)
  expect(ctx.humanInbox.list('alice', undefined, { limit: 10, unread: false }).items.map(row => row.id)).toEqual([item.id])
  expect(await ctx.humanInbox.markAllRead('alice')).toBe(0)
  await expect(ctx.humanInbox.performAction(item.id, 0, alice, perform)).rejects.toBeInstanceOf(InboxItemNotOpen)
  const plain = await ctx.humanInbox.post({ kind: 'mention', to: ['alice'], from: { kind: 'human', principal: 'bob' }, title: 't', body: 'b' })
  await expect(ctx.humanInbox.performAction(plain.id, 0, alice, perform)).rejects.toBeInstanceOf(InboxDecisionInvalid)
})

it('derives the risk of a tool approval from the sandbox mode', async () => {
  const levels = (['read-only', 'workspace-write', 'danger-full-access'] as const).map(mode => sandboxRisk(mode).level)
  expect(levels).toEqual(['low', 'medium', 'high'])
  expect(() => sandboxRisk('nonsense' as never)).toThrow('unreachable')
  const { ctx, resident } = await boot()
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write' })
  const agent = await ctx.residents.openThread(resident.id, TopicKey('main'))
  agent.session.append('turn/start', { turn: 1 })
  const posted = new Promise<HumanInboxItem>((resolve) => {
    const stop = ctx.humanInbox.onChange((change) => { if (change.type === 'posted') { stop(); resolve(change.item) } })
  })
  const pending = ctx.approval.request({ agent, toolName: 'bash' })
  const item = await posted
  expect(item.risk).toMatchObject({ level: 'medium', sandboxMode: 'workspace-write' })
  await ctx.humanInbox.decide(item.id, 'rejected', { kind: 'human', principal: approval.principal })
  await expect(pending).resolves.toBe('rejected')
})

it('asks again for a call that demands its own approval, and stores no allowance from its decision', async () => {
  const { ctx } = await boot()
  organization(ctx, { alice: 'owner' })
  ctx.on('approval/request', () => new Promise<ApprovalOutcome>(() => {}))
  const agent = await ctx.agentLoop.create(SessionId('fresh-approval'), { provider: 'mock', model: 'mock' })
  agent.session.append('turn/start', { turn: 1 })
  const nextPosted = () => new Promise<HumanInboxItem>((resolve) => {
    const stop = ctx.humanInbox.onChange((change) => { if (change.type === 'posted') { stop(); resolve(change.item) } })
  })
  // A standing grant for `web_fetch` exists.
  const standing = nextPosted()
  const first = ctx.approval.request({ agent, toolName: 'web_fetch', callId: ToolCallId('f1'), reason: 'fetch' })
  await ctx.humanInbox.decide((await standing).id, 'approved', alice, undefined, undefined, 'always')
  await expect(first).resolves.toBe('allowed-once')

  // The same tool asks again because the call described itself as needing its own decision.
  expect((ctx.humanInbox as HumanInboxProvider).requiresFreshApproval(agent.session.id, undefined)).toBe(false)
  const claim = ctx.humanInbox.describeToolApproval({
    sessionId: agent.session.id, callId: ToolCallId('f2'), toolName: 'web_fetch', arguments: '{"url":"https://example.test"}', freshApproval: true,
  })
  expect((ctx.humanInbox as HumanInboxProvider).requiresFreshApproval(agent.session.id, ToolCallId('f2'))).toBe(true)
  const posted = nextPosted()
  const second = ctx.approval.request({ agent, toolName: 'web_fetch', callId: ToolCallId('f2'), reason: 'tainted' })
  const item = await posted
  expect(item.toolCall).toMatchObject({ toolName: 'web_fetch', arguments: '{"url":"https://example.test"}', freshApproval: true })
  await expect(ctx.humanInbox.decide(item.id, 'approved', alice, undefined, undefined, 'always')).rejects.toThrow(InboxDecisionInvalid)
  await expect(ctx.humanInbox.decide(item.id, 'approved', alice, undefined, undefined, 'session')).rejects.toThrow(InboxDecisionInvalid)
  await expect(ctx.humanInbox.decide(item.id, 'approved', alice, undefined, undefined, 'hour')).rejects.toThrow(InboxDecisionInvalid)
  await ctx.humanInbox.decide(item.id, 'approved', alice, undefined, undefined, 'once')
  await expect(second).resolves.toBe('allowed-once')
  claim.release()
  expect((ctx.humanInbox as HumanInboxProvider).requiresFreshApproval(agent.session.id, ToolCallId('f2'))).toBe(false)

  // The decision of a fresh approval accepts only 'once' and stores no allowance.
  const freshClaim = ctx.humanInbox.describeToolApproval({
    sessionId: agent.session.id, callId: ToolCallId('f3'), toolName: 'write_file', arguments: '{}', freshApproval: true,
  })
  const freshPosted = nextPosted()
  const third = ctx.approval.request({ agent, toolName: 'write_file', callId: ToolCallId('f3'), reason: 'tainted' })
  const freshItem = await freshPosted
  await expect(ctx.humanInbox.decide(freshItem.id, 'approved', alice, undefined, undefined, 'always')).rejects.toThrow(InboxDecisionInvalid)
  await ctx.humanInbox.decide(freshItem.id, 'approved', alice, undefined, undefined, 'once')
  await expect(third).resolves.toBe('allowed-once')
  freshClaim.release()
  const plainPosted = nextPosted()
  const fourth = ctx.approval.request({ agent, toolName: 'write_file', callId: ToolCallId('f4'), reason: 'plain' })
  await ctx.humanInbox.decide((await plainPosted).id, 'rejected', alice)
  await expect(fourth).resolves.toBe('rejected')
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
})

it('stores an allowance from a decision made while the item is posted, or after its mirror ended, only for a call that did not demand its own approval', async () => {
  const { ctx, author } = await boot()
  organization(ctx, { alice: 'owner' })
  ctx.on('approval/request', () => new Promise<ApprovalOutcome>(() => {}))
  const agent = await ctx.agentLoop.create(SessionId('late-approval'), { provider: 'mock', model: 'mock' })
  agent.session.append('turn/start', { turn: 1 })
  const posts = (toolName: string, callId: string) => ctx.humanInbox.post({
    kind: 'approval', to: ['alice'], from: author, title: `Approve ${toolName}`, body: 'late', mirrored: true,
    toolCall: { sessionId: agent.session.id, toolName, callId: ToolCallId(callId) },
  })
  const covered = async (toolName: string, callId: string) => {
    const seen: string[] = []
    const stop = ctx.humanInbox.onChange((change) => { if (change.type === 'posted') seen.push(change.item.id) })
    const outcome = ctx.approval.request({ agent, toolName, callId: ToolCallId(callId), reason: 'again' })
    const answered = await Promise.race([outcome, new Promise<string>(resolve => setTimeout(() => { resolve('asked') }, 20))])
    stop()
    return answered
  }
  // An item without a live mirror: its approval stands in for the next call of the tool.
  const plain = await posts('web_fetch', 'l1')
  await ctx.humanInbox.decide(plain.id, 'approved', alice, undefined, undefined, 'always')
  expect(await covered('web_fetch', 'l2')).toBe('allowed-once')
  // The same decision on a call that demanded its own approval rejects wider scopes and stores nothing on 'once'.
  const claim = ctx.humanInbox.describeToolApproval({ sessionId: agent.session.id, callId: ToolCallId('l3'), toolName: 'send_mail', arguments: '{}', freshApproval: true })
  const fresh = await posts('send_mail', 'l3')
  await expect(ctx.humanInbox.decide(fresh.id, 'approved', alice, undefined, undefined, 'always')).rejects.toThrow(InboxDecisionInvalid)
  await ctx.humanInbox.decide(fresh.id, 'approved', alice, undefined, undefined, 'once')
  claim.release()
  expect(await covered('send_mail', 'l4')).toBe('asked')
  // A mirrored approval from an earlier job, or a once credit left unspent before a new job, cannot cover the new job.
  const earlierJob = await posts('edit_file', 'l5')
  const unspentOnce = await posts('read_secret', 'l6')
  await ctx.humanInbox.decide(unspentOnce.id, 'approved', alice, undefined, undefined, 'once')
  await new Promise(resolve => setTimeout(resolve, 5))
  agent.session.append('session/grants-ended', {}, { ignorable: true })
  await ctx.humanInbox.decide(earlierJob.id, 'approved', alice, undefined, undefined, 'session')
  expect(await covered('edit_file', 'l7')).toBe('asked')
  expect(await covered('read_secret', 'l8')).toBe('asked')
})

it('stores no allowance from a decision made after the description of a fresh call was released, because the item records that it needed its own decision', async () => {
  const { ctx, author } = await boot()
  organization(ctx, { alice: 'owner' })
  ctx.on('approval/request', () => new Promise<ApprovalOutcome>(() => {}))
  const agent = await ctx.agentLoop.create(SessionId('late-fresh'), { provider: 'mock', model: 'mock' })
  agent.session.append('turn/start', { turn: 1 })
  const claim = ctx.humanInbox.describeToolApproval({ sessionId: agent.session.id, callId: ToolCallId('x1'), toolName: 'send_mail', arguments: '{}', freshApproval: true })
  const posted = new Promise<HumanInboxItem>((resolve) => {
    const stop = ctx.humanInbox.onChange((change) => { if (change.type === 'posted') { stop(); resolve(change.item) } })
  })
  void ctx.approval.request({ agent, toolName: 'send_mail', callId: ToolCallId('x1'), reason: 'tainted' })
  const item = await posted
  expect(item.toolCall).toMatchObject({ toolName: 'send_mail', freshApproval: true })
  // The call ended and its description is gone before the person decides.
  claim.release()
  expect((ctx.humanInbox as HumanInboxProvider).requiresFreshApproval(agent.session.id, ToolCallId('x1'))).toBe(false)
  await expect(ctx.humanInbox.decide(item.id, 'approved', alice, undefined, undefined, 'always')).rejects.toThrow(InboxDecisionInvalid)
  await ctx.humanInbox.decide(item.id, 'approved', alice, undefined, undefined, 'once')
  const again = ctx.humanInbox.post({
    kind: 'approval', to: ['alice'], from: author, title: 'Approve send_mail', body: 'next', mirrored: true,
    toolCall: { sessionId: agent.session.id, toolName: 'send_mail', callId: ToolCallId('x2') },
  })
  await again
  const seen: string[] = []
  const stop = ctx.humanInbox.onChange((change) => { if (change.type === 'posted') seen.push(change.item.id) })
  const outcome = ctx.approval.request({ agent, toolName: 'send_mail', callId: ToolCallId('x3'), reason: 'again' })
  const answered = await Promise.race([outcome, new Promise<string>(resolve => setTimeout(() => { resolve('asked') }, 20))])
  stop()
  expect(answered).toBe('asked')
})

it('honors a decision made while the approval is being posted, and stores an allowance for it only when the call did not demand its own approval', async () => {
  const { ctx } = await boot()
  organization(ctx, { alice: 'owner' })
  ctx.on('approval/request', () => new Promise<ApprovalOutcome>(() => {}))
  const agent = await ctx.agentLoop.create(SessionId('sync-approval'), { provider: 'mock', model: 'mock' })
  agent.session.append('turn/start', { turn: 1 })
  // The person's decision lands while the mirror is still waiting for the post to settle.
  const inbox = ctx.humanInbox as HumanInboxProvider
  const post = inbox.postToolApproval.bind(inbox)
  inbox.postToolApproval = async (item, call) => {
    const stored = await post(item, call)
    await new Promise(resolve => setTimeout(resolve, 20))
    return stored
  }
  const postedFor: string[] = []
  ctx.humanInbox.onChange((change) => {
    if (change.type === 'posted' && change.item.mirrored === true) postedFor.push(change.item.toolCall?.toolName ?? '')
    if (change.type === 'posted' && change.item.mirrored === true) {
      const scope = change.item.toolCall?.toolName === 'rm'
        ? undefined
        : change.item.toolCall?.freshApproval === true
          ? 'once'
          : 'always'
      void ctx.humanInbox.decide(change.item.id, change.item.toolCall?.toolName === 'rm' ? 'rejected' : 'approved', alice, undefined, undefined, scope)
    }
  })
  await expect(ctx.approval.request({ agent, toolName: 'web_fetch', callId: ToolCallId('s1'), reason: 'one' })).resolves.toBe('allowed-once')
  const claim = ctx.humanInbox.describeToolApproval({ sessionId: agent.session.id, callId: ToolCallId('s2'), toolName: 'send_mail', arguments: '{}', freshApproval: true })
  await expect(ctx.approval.request({ agent, toolName: 'send_mail', callId: ToolCallId('s2'), reason: 'two' })).resolves.toBe('allowed-once')
  claim.release()
  expect(postedFor.filter(name => name === 'send_mail')).toHaveLength(1)
  await expect(ctx.approval.request({ agent, toolName: 'send_mail', callId: ToolCallId('s3'), reason: 'three' })).resolves.toBe('allowed-once')
  expect(postedFor.filter(name => name === 'send_mail')).toHaveLength(2)
  await expect(ctx.approval.request({ agent, toolName: 'rm', callId: ToolCallId('s5'), reason: 'five' })).resolves.toBe('rejected')
  await expect(ctx.approval.request({ agent, toolName: 'web_fetch', callId: ToolCallId('s4'), reason: 'four' })).resolves.toBe('allowed-once')
  expect(postedFor.filter(name => name === 'web_fetch')).toHaveLength(1)
})

it('skips freshApproval items in approveOpenMatching when permissions widen', async () => {
  const { ctx, author } = await boot()
  const sessionId = SessionId('widen-fresh')
  const plain = await ctx.humanInbox.post({
    kind: 'approval', to: ['alice'], from: author, title: 'Approve plain', body: 'normal call',
    toolCall: { sessionId, toolName: 'save', callId: ToolCallId('p1') },
  })
  const freshStored = await ctx.humanInbox.post({
    kind: 'approval', to: ['alice'], from: author, title: 'Approve tainted', body: 'tainted sink',
    toolCall: { sessionId, toolName: 'save', callId: ToolCallId('p2'), freshApproval: true },
  })
  const claim = ctx.humanInbox.describeToolApproval({
    sessionId, callId: ToolCallId('p3'), toolName: 'save', arguments: '{}', freshApproval: true,
  })
  const freshLive = await ctx.humanInbox.post({
    kind: 'approval', to: ['alice'], from: author, title: 'Approve live fresh', body: 'tainted live',
    toolCall: { sessionId, toolName: 'save', callId: ToolCallId('p3') },
  })

  const settled = await (ctx.humanInbox as HumanInboxProvider).approveOpenMatching(
    item => item.toolCall?.sessionId === sessionId,
    'permissions widened',
  )
  expect(settled).toBe(1)
  expect(ctx.humanInbox.get(plain.id)?.state).toBe('approved')
  expect(ctx.humanInbox.get(freshStored.id)?.state).toBe('open')
  expect(ctx.humanInbox.get(freshLive.id)?.state).toBe('open')
  claim.release()
})

it('answers an open request of an agent only when an amendment gives the missing right', async () => {
  const { ctx, author, resident } = await boot()
  const ask = (callId: string): Promise<HumanInboxItem> => ctx.humanInbox.post({
    kind: 'approval', to: ['alice'], from: author, title: 'Run the tests', body: 'pnpm test',
    toolCall: { sessionId: SessionId('amended'), toolName: 'bash', callId: ToolCallId(callId) },
  })
  const amend = async (patch: Parameters<typeof ctx.residents.amendCharter>[1]): Promise<void> => {
    const current = ctx.residents.get(resident.id)
    if (current === undefined) throw new Error('the resident is gone')
    await ctx.residents.amendCharter(resident.id, patch, current.charterRevision, approval)
    await new Promise((resolve) => { setTimeout(resolve, 20) })
  }
  const { autonomy } = resident.charter
  const waiting = await ask('before')
  await amend({ purpose: 'Another purpose' })
  expect(ctx.humanInbox.get(waiting.id)?.state).toBe('open')
  await amend({ autonomy: { ...autonomy, 'write-domain': 4, 'message-human': 4, workforce: 3 } })
  expect(ctx.humanInbox.get(waiting.id)?.state).toBe('approved')

  // The agent has the right already, so a change of something else answers nothing.
  const later = await ask('after')
  await amend({ purpose: 'A third purpose' })
  expect(ctx.humanInbox.get(later.id)?.state).toBe('open')
})

it('refuses a lasting choice on a tool draft that no allowance could hold', async () => {
  const { ctx, post } = await boot()
  const sessionless = await post({ title: 'Draft: mail' })
  await expect(ctx.humanInbox.decide(sessionless.id, 'approved', alice, undefined, undefined, 'session'))
    .rejects.toBeInstanceOf(InboxDecisionInvalid)
  expect(ctx.humanInbox.get(sessionless.id)?.state).toBe('open')
  expect((await ctx.humanInbox.decide(sessionless.id, 'approved', alice, undefined, undefined, 'hour')).decision?.scope).toBe('hour')
  const drafted = await post({ title: 'Draft: mail', basis: { trigger: 'session s1' } })
  expect((await ctx.humanInbox.decide(drafted.id, 'approved', alice, undefined, undefined, 'session')).decision?.scope).toBe('session')
  const byPerson = await post({ title: 'Draft: mail', from: bob, to: ['alice'] })
  await expect(ctx.humanInbox.decide(byPerson.id, 'approved', alice, undefined, undefined, 'always'))
    .rejects.toBeInstanceOf(InboxDecisionInvalid)
  expect((await ctx.humanInbox.decide(byPerson.id, 'approved', alice, undefined, undefined, 'once')).decision?.scope).toBe('once')
})

it('records who granted the stored allowance that approved an item, on the item, both audits, and the Session', async () => {
  const { ctx, resident } = await boot()
  const provider = ctx.humanInbox as HumanInboxProvider
  const agent = await ctx.residents.openThread(resident.id, TopicKey('stored'))
  agent.session.append('turn/start', { turn: 1 })
  const posted = new Promise<HumanInboxItem>((resolve) => {
    const stop = ctx.humanInbox.onChange((change) => { if (change.type === 'posted') { stop(); resolve(change.item) } })
  })
  const outcome = ctx.approval.request({ agent, toolName: 'web_fetch', callId: ToolCallId('stored-1'), reason: 'fetch' })
  const item = await posted

  await expect(provider.approveOpenMatching(open => open.id === item.id, 'covered', { grantedBy: 'bob' })).resolves.toBe(1)

  await expect(outcome).resolves.toBe('allowed-once')
  expect(ctx.humanInbox.get(item.id)?.decision).toMatchObject({ by: bob, storedAllowance: true })
  expect(ctx.humanInbox.audit(item.id).at(-1)).toMatchObject({ action: 'approved', actor: bob, storedAllowance: true })
  expect(provider.auditStream.read({ subject: item.id }).at(-1)).toMatchObject({ actor: bob, detail: { storedAllowance: true } })
  const decided = [...Array(agent.session.seq).keys()]
    .map(seq => agent.session.eventAt(SessionSeq(seq)))
    .find(event => event?.type === 'approval/decided')
  expect(decided?.data).toMatchObject({ by: 'bob', source: 'allowance' })
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
})

it('approves no item past its expiry from a stored allowance, also before the sweep has run', async () => {
  const { ctx, clock, post } = await boot()
  const provider = ctx.humanInbox as HumanInboxProvider
  const expiresAt = clock.now().getTime() + 1_000
  const stale = await post({ kind: 'approval', title: 'Approve save', expiresAt })
  vi.spyOn(clock, 'now').mockReturnValue(new Date(expiresAt))
  await expect(provider.approveOpenMatching(open => open.id === stale.id, 'covered', { grantedBy: 'bob' })).resolves.toBe(0)
  expect(ctx.humanInbox.get(stale.id)?.state).toBe('open')
})

it('counts no item that settled first or could not be stored as approved by an allowance', async () => {
  const { ctx, post } = await boot()
  const provider = ctx.humanInbox as HumanInboxProvider
  const raced = await post({ kind: 'approval', title: 'Approve save' })
  const first = ctx.humanInbox.decide(raced.id, 'rejected', alice)
  await expect(provider.approveOpenMatching(open => open.id === raced.id, 'covered', { grantedBy: 'bob' })).resolves.toBe(0)
  await first
  const failing = await post({ kind: 'approval', title: 'Approve save', from: bob, to: ['alice'] })
  const warn = vi.spyOn(ctx.logger, 'warn')
  vi.spyOn(provider, 'settleToolApproval').mockRejectedValueOnce(new Error('disk full'))
  await expect(provider.approveOpenMatching(open => open.id === failing.id, 'covered', { grantedBy: 'bob' })).resolves.toBe(0)
  expect(warn.mock.calls.flat().join(' ')).toContain('disk full')
  await expect(provider.approveOpenMatching(open => open.id === failing.id, 'covered', { grantedBy: 'bob' })).resolves.toBe(1)
})

it('persists freshApproval when the resident approval answerer receives freshApproval directly on the request', async () => {
  const { ctx, resident } = await boot()
  const agent = await ctx.residents.openThread(resident.id, TopicKey('fresh-req'))
  agent.session.append('turn/start', { turn: 1 })
  const posted = new Promise<HumanInboxItem>((resolve) => {
    const stop = ctx.humanInbox.onChange((change) => { if (change.type === 'posted') { stop(); resolve(change.item) } })
  })
  const outcome = ctx.approval.request({
    agent, toolName: 'mcp__crm__send_email', callId: ToolCallId('ans-fresh-1'), reason: 'tainted', freshApproval: true,
  })
  const item = await posted
  expect(item.toolCall?.freshApproval).toBe(true)
  await ctx.humanInbox.decide(item.id, 'approved', { kind: 'human', principal: item.to[0]! }, undefined, undefined, 'once')
  await expect(outcome).resolves.toBe('allowed-once')
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
})

it('allows the call of an item that is already approved when the mirror looks, without an allowance when no person decided it', async () => {
  const { ctx, author } = await boot()
  organization(ctx, { alice: 'owner' })
  ctx.on('approval/request', () => new Promise<ApprovalOutcome>(() => {}))
  const agent = await ctx.agentLoop.create(SessionId('settled-approval'), { provider: 'mock', model: 'mock' })
  agent.session.append('turn/start', { turn: 1 })
  const get = ctx.humanInbox.get.bind(ctx.humanInbox)
  for (const [callId, decision] of [['a1', undefined], ['a2', { verdict: 'approved', scope: 'always', by: author, at: 0 }]] as const) {
    ctx.humanInbox.get = (id) => {
      const item = get(id)
      return item === undefined ? undefined : { ...item, state: 'approved', ...decision === undefined ? {} : { decision } }
    }
    await expect(ctx.approval.request({ agent, toolName: 'web_fetch', callId: ToolCallId(callId), reason: 'settled' })).resolves.toBe('allowed-once')
  }
})

it('delivers a decision note to the authoring resident through agent.inject', async () => {
  const { ctx, resident, post } = await boot()
  const agent = await ctx.residents.openThread(resident.id, TopicKey('inbox-decisions'))
  const inject = vi.spyOn(agent, 'inject')
  const item = await post({ kind: 'proposal' })
  await ctx.humanInbox.decide(item.id, 'rejected', alice, 'Too expensive')
  await vi.waitFor(() => { expect(inject).toHaveBeenCalledTimes(1) })
  const message = inject.mock.calls[0]?.[0]
  expect(message?.source).toEqual({ kind: 'inbox_decision', itemId: item.id, verdict: 'rejected' })
  expect(JSON.stringify(message?.content)).toContain('Too expensive')
  const silent = await post({ kind: 'proposal' })
  await ctx.humanInbox.decide(silent.id, 'approved', alice, '  ')
  const acknowledged = await post({ kind: 'mention' })
  await ctx.humanInbox.decide(acknowledged.id, 'done', alice, 'seen')
  expect(inject).toHaveBeenCalledTimes(1)
})

it('logs a failed note delivery without undoing the decision', async () => {
  const { ctx, resident, post } = await boot()
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  vi.spyOn(ctx.residents, 'openThread').mockRejectedValueOnce(new Error('thread unavailable'))
  const item = await post({ kind: 'proposal' })
  expect((await ctx.humanInbox.decide(item.id, 'approved', alice, 'go')).state).toBe('approved')
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('decision note')) })
  expect(resident.id).toBeDefined()
})

it('mirrors an ordinary Session approval and resolves bi-directionally between Session and Inbox', async () => {
  const { ctx } = await boot()
  organization(ctx, { alice: 'owner', bob: 'admin' })
  let release: ((outcome: ApprovalOutcome) => void) | undefined
  ctx.on('approval/request', () => new Promise<ApprovalOutcome>((resolve) => { release = resolve }))
  const agent = await ctx.agentLoop.create(SessionId('ordinary'), { provider: 'mock', model: 'mock' })
  agent.session.append('turn/start', { turn: 1 })
  const posted = new Promise<HumanInboxItem>((resolve) => {
    const stop = ctx.humanInbox.onChange((change) => { if (change.type === 'posted') { stop(); resolve(change.item) } })
  })
  const pending = ctx.approval.request({ agent, toolName: 'bash', callId: ToolCallId('c1'), reason: 'run tests', riskTier: 2 })
  const item = await posted
  expect(item).toMatchObject({
    kind: 'approval', mirrored: true, to: ['alice'], toolCall: { sessionId: 'ordinary', callId: 'c1', toolName: 'bash' },
    basis: { trigger: 'session-approval:c1' },
  })
  expect(ctx.humanInbox.list('bob', undefined, { limit: 5 }).total).toBe(0)
  // Session-side decision settles the mirrored Inbox item.
  await vi.waitFor(() => { expect(release).toBeDefined() })
  release!('allowed-once')
  await expect(pending).resolves.toBe('allowed-once')
  await vi.waitFor(() => { expect(ctx.humanInbox.get(item.id)?.state).toBe('approved') })
  expect(ctx.humanInbox.audit(item.id).at(-1)).toMatchObject({ action: 'approved', actor: { kind: 'system', source: 'session' } })

  // Inbox-side decision resolves the waiting Session approval cleanly (no InboxDecisionInvalid) and records session allowance.
  const posted2 = new Promise<HumanInboxItem>((resolve) => {
    const stop = ctx.humanInbox.onChange((change) => { if (change.type === 'posted') { stop(); resolve(change.item) } })
  })
  const pending2 = ctx.approval.request({ agent, toolName: 'bash', callId: ToolCallId('c2'), reason: 'run lint' })
  const item2 = await posted2
  const decided = await ctx.humanInbox.decide(item2.id, 'approved', alice, undefined, undefined, 'session')
  expect(decided.state).toBe('approved')
  await expect(pending2).resolves.toBe('allowed-once')

  // Subsequent bash call in the same ordinary session is auto-allowed by the recorded session allowance without re-asking.
  const third = await ctx.approval.request({ agent, toolName: 'bash', callId: ToolCallId('c3'), reason: 'run build' })
  expect(third).toBe('allowed-once')

  // Inbox-side 'always' approval covers another ordinary session too.
  const postedAlways = new Promise<HumanInboxItem>((resolve) => {
    const stop = ctx.humanInbox.onChange((change) => { if (change.type === 'posted') { stop(); resolve(change.item) } })
  })
  const pendingAlways = ctx.approval.request({ agent, toolName: 'web_fetch', callId: ToolCallId('c3b'), reason: 'fetch docs' })
  const itemAlways = await postedAlways
  await ctx.humanInbox.decide(itemAlways.id, 'approved', alice, undefined, undefined, 'always')
  await expect(pendingAlways).resolves.toBe('allowed-once')
  const otherAgent = await ctx.agentLoop.create(SessionId('ordinary-other'), { provider: 'mock', model: 'mock' })
  otherAgent.session.append('turn/start', { turn: 1 })
  await expect(ctx.approval.request({ agent: otherAgent, toolName: 'web_fetch', callId: ToolCallId('c3c'), reason: 'fetch again' }))
    .resolves.toBe('allowed-once')
  otherAgent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  // Inbox-side rejection resolves the waiting Session approval as rejected.
  const posted4 = new Promise<HumanInboxItem>((resolve) => {
    const stop = ctx.humanInbox.onChange((change) => { if (change.type === 'posted') { stop(); resolve(change.item) } })
  })
  const pending4 = ctx.approval.request({ agent, toolName: 'write_file', callId: ToolCallId('c4'), reason: 'overwrite config' })
  const item4 = await posted4
  await ctx.humanInbox.decide(item4.id, 'rejected', alice)
  await expect(pending4).resolves.toBe('rejected')
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
})

it('settles a mirrored approval as rejected, expired on cancel, and expired when the answerer throws', async () => {
  const { ctx } = await boot()
  organization(ctx, { alice: 'owner' })
  const outcomes: (() => Promise<ApprovalOutcome>)[] = []
  ctx.on('approval/request', () => outcomes.shift()?.() ?? Promise.resolve('unavailable'))
  const agent = await ctx.agentLoop.create(SessionId('ordinary-2'), { provider: 'mock', model: 'mock' })
  agent.session.append('turn/start', { turn: 1 })
  let latest: HumanInboxItem | undefined
  ctx.humanInbox.onChange((change) => { if (change.type === 'posted') latest = change.item })
  const run = async (
    answer: () => Promise<ApprovalOutcome>, signal?: AbortSignal,
  ): Promise<[ApprovalOutcome, HumanInboxItem | undefined]> => {
    outcomes.push(answer)
    const result = await ctx.approval.request({ agent, toolName: 'bash', ...signal === undefined ? {} : { signal } })
    const id = latest!.id
    await vi.waitFor(() => { expect(ctx.humanInbox.get(id)?.state).not.toBe('open') })
    return [result, ctx.humanInbox.get(id)]
  }
  const [, rejected] = await run(() => Promise.resolve('rejected'))
  expect(rejected?.state).toBe('rejected')
  const controller = new AbortController()
  const hangUntilAborted = () => new Promise<ApprovalOutcome>(() => { queueMicrotask(() => { controller.abort() }) })
  const [cancelled, expired] = await run(hangUntilAborted, controller.signal)
  expect(cancelled).toBe('cancelled')
  expect(expired?.state).toBe('expired')
  const [thrown, failed] = await run(() => Promise.reject(new Error('boom')))
  expect(thrown).toBe('unavailable')
  expect(failed?.state).toBe('expired')
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
})

it('does not mirror without approvers and skips a pressured reason', async () => {
  const none = await boot({ fallbackApprovers: [] })
  const generic = vi.fn(() => Promise.resolve<ApprovalOutcome>('allowed-once'))
  none.ctx.on('approval/request', generic)
  const agent = await none.ctx.agentLoop.create(SessionId('quiet'), { provider: 'mock', model: 'mock' })
  agent.session.append('turn/start', { turn: 1 })
  await expect(none.ctx.approval.request({ agent, toolName: 'bash' })).resolves.toBe('allowed-once')
  expect(none.ctx.humanInbox.list('alice', undefined, { limit: 5 }).total).toBe(0)
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  const some = await boot()
  organization(some.ctx, { alice: 'owner' })
  const warn = vi.spyOn(some.ctx.logger, 'warn').mockImplementation(() => {})
  some.ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-once'))
  const other = await some.ctx.agentLoop.create(SessionId('pressured'), { provider: 'mock', model: 'mock' })
  other.session.append('turn/start', { turn: 1 })
  await expect(some.ctx.approval.request({ agent: other, toolName: 'bash', reason: 'Do it URGENT' })).resolves.toBe('allowed-once')
  expect(some.ctx.humanInbox.list('alice', undefined, { limit: 5 }).total).toBe(0)
  expect(warn).not.toHaveBeenCalled()
  other.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
})

it('mirrors a user question to its Session principal only, settles it without the answer text, and keeps a timed-out question open', async () => {
  const { ctx } = await boot()
  organization(ctx, { alice: 'owner', bob: 'admin' })
  await ctx.plugin(UserQuestions)
  const answers: (() => Promise<AskUserQuestionAnswer>)[] = []
  ctx.on('user-questions/request', () => answers.shift()?.() ?? Promise.reject(new Error('no answer')))
  const agent = await ctx.agentLoop.create(SessionId('asker'), { provider: 'mock', model: 'mock' })
  const ask = (wait?: boolean) => ctx.userQuestions.ask({
    questions: [question], agent, ...wait === true ? { wait: { callId: ToolCallId('call-9'), timed: true } } : {},
  })
  answers.push(() => Promise.resolve(answerOf))
  await expect(ask()).resolves.toEqual(answerOf)
  const [first] = ctx.humanInbox.list('alice', 'questions', { limit: 5 }).items
  await vi.waitFor(() => { expect(ctx.humanInbox.get(first!.id)?.state).toBe('done') })
  expect(ctx.humanInbox.get(first!.id)).toMatchObject({ kind: 'question', mirrored: true, title: 'Ship it?' })
  expect(ctx.humanInbox.get(first!.id)?.question?.answer).toBeUndefined()
  expect(ctx.humanInbox.list('bob', undefined, { limit: 5 }).total).toBe(0)

  answers.push(() => Promise.reject(new Error('aborted')))
  await expect(ask()).rejects.toThrow('aborted')
  await vi.waitFor(() => { expect(ctx.humanInbox.list('alice', 'questions', { limit: 5, states: ['expired'] }).total).toBe(1) })

  answers.push(() => Promise.reject(Object.assign(new Error('timeout'), { code: 'ASK_TIMED_OUT' })))
  await expect(ask(true)).rejects.toThrow('timeout')
  const open = ctx.humanInbox.list('alice', 'questions', { limit: 5, states: ['open'] }).items
  expect(open).toHaveLength(1)
  expect(open[0]).toMatchObject({ toolCall: { callId: 'call-9', toolName: 'ask_user_question' }, to: ['alice'] })
  const bridge = vi.fn(() => true)
  await expect(ctx.humanInbox.answerQuestion(open[0]!.id, answerOf, bob, bridge)).rejects.toBeInstanceOf(InboxDecisionForbidden)
  expect(bridge).not.toHaveBeenCalled()
  await ctx.humanInbox.answerQuestion(open[0]!.id, answerOf, alice, bridge)
  expect(bridge).toHaveBeenCalledTimes(1)
})

it('keeps a question no window could answer open, delivers an Inbox answer to the waiting call, and ends with it', async () => {
  const { ctx } = await boot()
  organization(ctx, { alice: 'owner' })
  await ctx.plugin(UserQuestions)
  const agent = await ctx.agentLoop.create(SessionId('closed-window'), { provider: 'mock', model: 'mock' })
  const open = () => ctx.humanInbox.list('alice', 'questions', { limit: 5, states: ['open'] }).items

  const waiting = ctx.userQuestions.ask({ questions: [question], agent, wait: { callId: ToolCallId('call-1') } })
  await vi.waitFor(() => { expect(open()).toHaveLength(1) })
  const bridge = vi.fn(() => false)
  await vi.waitFor(async () => { await ctx.humanInbox.answerQuestion(open()[0]!.id, answerOf, alice, bridge) })
  await expect(waiting).resolves.toEqual(answerOf)
  expect(bridge).not.toHaveBeenCalled()

  const controller = new AbortController()
  const cancelled = ctx.userQuestions.ask({
    questions: [question], agent, signal: controller.signal, wait: { callId: ToolCallId('call-2') },
  })
  await vi.waitFor(() => { expect(open()).toHaveLength(1) })
  controller.abort()
  await expect(cancelled).rejects.toThrow()
  await vi.waitFor(() => { expect(open()).toHaveLength(0) })

  // A window still holds the question: the Inbox answer withdraws its request.
  let shown: AbortSignal | undefined
  ctx.on('user-questions/request', (request) => {
    shown = request.signal
    return new Promise<never>((_resolve, reject) => {
      request.signal?.addEventListener('abort', () => { reject(new Error('withdrawn')) }, { once: true })
    })
  })
  const held = ctx.userQuestions.ask({ questions: [question], agent, wait: { callId: ToolCallId('call-3') } })
  await vi.waitFor(() => { expect(open()).toHaveLength(1) })
  await ctx.humanInbox.answerQuestion(open()[0]!.id, answerOf, alice, bridge)
  await expect(held).resolves.toEqual(answerOf)
  expect(shown?.aborted).toBe(true)
})

it('does not mirror an ordinary Session without exactly one active organization owner', async () => {
  const { ctx } = await boot()
  await ctx.plugin(UserQuestions)
  ctx.on('user-questions/request', () => Promise.resolve(answerOf))
  const agent = await ctx.agentLoop.create(SessionId('solo'), { provider: 'mock', model: 'mock' })
  const setMembers = organization(ctx, {})
  await ctx.userQuestions.ask({ questions: [question], agent })
  setMembers({ alice: 'owner', carol: 'owner', bob: 'admin' })
  await ctx.userQuestions.ask({ questions: [question], agent })
  expect(ctx.humanInbox.list('alice', undefined, { limit: 5 }).total).toBe(0)
  expect(ctx.humanInbox.list('carol', undefined, { limit: 5 }).total).toBe(0)
})

it('refuses an agent actor on a question and an action, and records a plan-review question intent', async () => {
  const { ctx, author, post } = await boot()
  const call = { sessionId: SessionId('asker'), callId: ToolCallId('call-2'), toolName: 'ask_user_question' }
  const plan = { ...question, detail: 'plan', header: 'Plan', multiSelect: false, intent: { kind: 'plan-review' as const, approve: 'Yes', callId: ToolCallId('p1') } }
  const item = await post({ kind: 'question', question: { questions: [plan] }, toolCall: call })
  expect(ctx.humanInbox.get(item.id)?.question?.questions[0]?.intent).toMatchObject({ kind: 'plan-review', approve: 'Yes' })
  await expect(ctx.humanInbox.answerQuestion(item.id, answerOf, author, () => true)).rejects.toBeInstanceOf(InboxDecisionForbidden)
  const alert = await post({ kind: 'alert', actions: [{ kind: 'reauth', provider: 'github', accountId: 'a' }] })
  await expect(ctx.humanInbox.performAction(alert.id, 0, author, () => Promise.resolve())).rejects.toBeInstanceOf(InboxDecisionForbidden)
  // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- exercises a rejection that is not an Error
  await expect(ctx.humanInbox.performAction(alert.id, 0, alice, () => Promise.reject(42))).rejects.toThrow('42')
  expect(ctx.humanInbox.audit(alert.id).at(-1)?.note).toBe('reauth github failed: 42')
})

it('ignores a mirror settlement for an item that is not an open mirror', async () => {
  const { ctx, post } = await boot()
  const provider = ctx.humanInbox as HumanInboxProvider
  const plain = await post({ kind: 'approval' })
  await provider.settleMirroredApproval(plain.id, 'allowed-once')
  await provider.settleMirroredQuestion(plain.id, false)
  expect(ctx.humanInbox.get(plain.id)?.state).toBe('open')
})

it('delivers an approved note and skips a human author', async () => {
  const openThread = vi.fn(() => Promise.resolve({ inject: vi.fn() } as never))
  const base = { id: 'i1', kind: 'proposal', to: ['alice'], title: 't', body: 'b', basis: {}, section: 's', state: 'approved', createdAt: 1 }
  await deliverDecisionNote({ openThread }, { ...base, from: bob } as never, 'x')
  expect(openThread).not.toHaveBeenCalled()
  await deliverDecisionNote({ openThread }, { ...base, from: { kind: 'agent', resident: ResidentId('r') } } as never, 'x')
  expect(openThread).toHaveBeenCalledTimes(1)
})

it('addresses a resident question to its charter humans and falls back when the resident is unknown', async () => {
  const { ctx, resident } = await boot({ fallbackApprovers: ['fallback'] })
  await ctx.plugin(UserQuestions)
  ctx.on('user-questions/request', () => Promise.resolve(answerOf))
  const agent = await ctx.residents.openThread(resident.id, TopicKey('main'))
  await ctx.userQuestions.ask({ questions: [{ ...question, header: 'Deploy' }], agent })
  const [asked] = ctx.humanInbox.list(approval.principal, 'questions', { limit: 5 }).items
  expect(asked).toMatchObject({ title: 'Deploy', to: [approval.principal, 'fallback'] })

  const get = vi.spyOn(ctx.residents, 'get')
  get.mockReturnValue(undefined)
  await ctx.userQuestions.ask({ questions: [question], agent })
  await vi.waitFor(() => { expect(ctx.humanInbox.list('fallback', 'questions', { limit: 5, states: ['done'] }).total).toBe(2) })
  get.mockReturnValue({ charter: { escalation: [{ kind: 'agent', resident: ResidentId('peer') }, { kind: 'human', principal: 'carol' }] } } as never)
  await ctx.userQuestions.ask({ questions: [question], agent })
  expect(ctx.humanInbox.list('carol', 'questions', { limit: 5 }).total).toBe(1)
  get.mockRestore()
})

it('does not mirror a question without an agent or without recipients, and survives a failing post', async () => {
  const { ctx } = await boot()
  organization(ctx, { alice: 'owner' })
  await ctx.plugin(UserQuestions)
  ctx.on('user-questions/request', () => Promise.resolve(answerOf))
  await expect(ctx.userQuestions.ask({ questions: [question] })).resolves.toEqual(answerOf)
  expect(ctx.humanInbox.list('alice', undefined, { limit: 5 }).total).toBe(0)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const agent = await ctx.agentLoop.create(SessionId('asker-2'), { provider: 'mock', model: 'mock' })
  vi.spyOn(ctx.humanInbox, 'post').mockRejectedValueOnce(new Error('disk full'))
  await expect(ctx.userQuestions.ask({ questions: [question], agent })).resolves.toEqual(answerOf)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('mirroring a question failed'))

  const none = await boot({ fallbackApprovers: [] })
  await none.ctx.plugin(UserQuestions)
  none.ctx.on('user-questions/request', () => Promise.resolve(answerOf))
  const quiet = await none.ctx.agentLoop.create(SessionId('quiet-asker'), { provider: 'mock', model: 'mock' })
  await none.ctx.userQuestions.ask({ questions: [question], agent: quiet })
  expect(none.ctx.humanInbox.list('alice', undefined, { limit: 5 }).total).toBe(0)
})

it('logs an unexpected mirror failure and a failing settlement without changing the Session answer', async () => {
  const { ctx } = await boot()
  organization(ctx, { alice: 'owner' })
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-once'))
  const agent = await ctx.agentLoop.create(SessionId('ordinary-3'), { provider: 'mock', model: 'mock' })
  agent.session.append('turn/start', { turn: 1 })
  const provider = ctx.humanInbox as HumanInboxProvider
  vi.spyOn(provider, 'postToolApproval').mockRejectedValueOnce(new Error('disk full'))
  await expect(ctx.approval.request({ agent, toolName: 'bash' })).resolves.toBe('allowed-once')
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("mirroring 'bash' failed"))
  vi.spyOn(provider, 'settleMirroredApproval').mockRejectedValueOnce(new Error('disk full'))
  await expect(ctx.approval.request({ agent, toolName: 'bash' })).resolves.toBe('allowed-once')
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('settling the mirrored approval failed')) })
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
})

it('leaves the approvals of a resident descendant Session to the resident answerer', async () => {
  const { ctx, resident } = await boot()
  const parent = await ctx.residents.openThread(resident.id, TopicKey('main'))
  const child = await ctx.agents.create({
    sessionId: SessionId('child-of-resident'), meta: { parentSession: parent.id }, agentOptions: { provider: 'mock', model: 'mock' },
  })
  child.agent.session.append('turn/start', { turn: 1 })
  const posted = new Promise<HumanInboxItem>((resolve) => {
    const stop = ctx.humanInbox.onChange((change) => { if (change.type === 'posted') { stop(); resolve(change.item) } })
  })
  const pending = ctx.approval.request({ agent: child.agent, toolName: 'bash' })
  const item = await posted
  expect(item.mirrored).toBeUndefined()
  await ctx.humanInbox.decide(item.id, 'approved', { kind: 'human', principal: approval.principal })
  await expect(pending).resolves.toBe('allowed-once')
  child.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
})

it('keeps the stored schema version while adding optional fields', () => {
  expect(inboxItemDomainSpec.version).toBe(1)
})

it('unblocks an open in-flight inbox approval when the session upgrades to danger-full-access', async () => {
  const { ctx, resident } = await boot()
  const agent = await ctx.residents.openThread(resident.id, TopicKey('main'))
  agent.session.append('turn/start', { turn: 1 })
  const posted = new Promise<HumanInboxItem>((resolve) => {
    const stop = ctx.humanInbox.onChange((change) => {
      if (change.type === 'posted' && change.item.kind === 'approval') { stop(); resolve(change.item) }
    })
  })
  const pending = ctx.approval.request({ agent, toolName: 'write_file', reason: 'write config' })
  const item = await posted
  expect(ctx.humanInbox.get(item.id)?.state).toBe('open')

  agent.session.append('sandbox/mode', { mode: 'danger-full-access' })
  await expect(pending).resolves.toBe('allowed-once')
  await vi.waitFor(() => { expect(ctx.humanInbox.get(item.id)?.state).toBe('approved') })
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
})

it('leaves an open request when a rule, not a person, switches the Session to full access', async () => {
  const { ctx, resident } = await boot()
  const agent = await ctx.residents.openThread(resident.id, TopicKey('main'))
  let byRule = true
  ctx.provide('autonomy' as never, { appliesPermission: () => byRule } as never)
  agent.session.append('turn/start', { turn: 1 })
  const posted = new Promise<HumanInboxItem>((resolve) => {
    const stop = ctx.humanInbox.onChange((change) => {
      if (change.type === 'posted' && change.item.kind === 'approval') { stop(); resolve(change.item) }
    })
  })
  const pending = ctx.approval.request({ agent, toolName: 'write_file', reason: 'write config' })
  const item = await posted
  agent.session.append('permission/preset', { preset: 'danger-full-access' })
  await new Promise(resolve => setImmediate(resolve))
  expect(ctx.humanInbox.get(item.id)?.state).toBe('open')
  byRule = false
  agent.session.append('sandbox/mode', { mode: 'danger-full-access' })
  await expect(pending).resolves.toBe('allowed-once')
})

describe('in-flight approvals after a permission change', () => {
  async function pendingApproval() {
    const { ctx, resident } = await boot()
    const agent = await ctx.residents.openThread(resident.id, TopicKey('main'))
    agent.session.append('turn/start', { turn: 1 })
    const posted = new Promise<HumanInboxItem>((resolve) => {
      const stop = ctx.humanInbox.onChange((change) => {
        if (change.type === 'posted' && change.item.kind === 'approval') { stop(); resolve(change.item) }
      })
    })
    const pending = ctx.approval.request({ agent, toolName: 'write_file', reason: 'write config' })
    return { ctx, agent, pending, item: await posted }
  }

  it.each([
    ['a full-access permission preset', 'permission/preset', { preset: 'danger-full-access' }],
    ['an approval policy that never asks', 'approval/policy', { policy: 'never' }],
  ] as const)('unblocks an open inbox approval after %s', async (_label, type, data) => {
    const { ctx, agent, pending, item } = await pendingApproval()
    agent.session.append(type, data)
    await expect(pending).resolves.toBe('allowed-once')
    await vi.waitFor(() => { expect(ctx.humanInbox.get(item.id)?.state).toBe('approved') })
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  })

  it('keeps an open inbox approval when a delegation switches the approval policy to never', async () => {
    const { ctx, agent, pending, item } = await pendingApproval()
    agent.session.append('approval/policy', { policy: 'never', source: 'delegation' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(ctx.humanInbox.get(item.id)?.state).toBe('open')
    await ctx.humanInbox.decide(item.id, 'rejected', { kind: 'human', principal: approval.principal })
    await expect(pending).resolves.toBe('rejected')
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  })
})

describe('waking after an approved resident tool approval', () => {
  it('leaves the wake to autonomy when it is mounted', async () => {
    const { ctx, resident } = await boot()
    ctx.provide('autonomy' as never, {} as never)
    const agent = await ctx.residents.openThread(resident.id, TopicKey('main'))
    const followup = vi.spyOn(agent, 'followup').mockImplementation(() => {})
    const item = await ctx.humanInbox.post({
      kind: 'approval',
      to: [approval.principal],
      from: { kind: 'agent', resident: resident.id },
      title: 'Approve deploy_release',
      body: 'Deploy v2',
      section: 'approvals',
      toolCall: { sessionId: agent.id, toolName: 'deploy_release' },
    })
    await ctx.humanInbox.decide(item.id, 'approved', { kind: 'human', principal: approval.principal })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(followup).not.toHaveBeenCalled()
  })
})

describe('waking after an approved workspace action', () => {
  const post = (ctx: Awaited<ReturnType<typeof boot>>['ctx'], resident: ResidentView, sessionId: SessionId) => ctx.humanInbox.post({
    kind: 'approval',
    to: [approval.principal],
    from: { kind: 'agent', resident: resident.id },
    title: 'Approve a workspace action',
    body: 'Run it',
    section: 'workspace-action',
    toolCall: { sessionId, toolName: 'workspace_act' },
  })

  it('leaves the wake to workspace-domain when it is mounted', async () => {
    const { ctx, resident } = await boot()
    ctx.provide('workspaceDomain' as never, {} as never)
    const agent = await ctx.residents.openThread(resident.id, TopicKey('main'))
    const followup = vi.spyOn(agent, 'followup').mockImplementation(() => {})
    const item = await post(ctx, resident, agent.id)
    await ctx.humanInbox.decide(item.id, 'approved', { kind: 'human', principal: approval.principal })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(followup).not.toHaveBeenCalled()
  })

  it('wakes the originating session itself when workspace-domain is not mounted', async () => {
    const { ctx, resident } = await boot()
    const agent = await ctx.residents.openThread(resident.id, TopicKey('main'))
    const followup = vi.spyOn(agent, 'followup').mockImplementation(() => {})
    const item = await post(ctx, resident, agent.id)
    await ctx.humanInbox.decide(item.id, 'approved', { kind: 'human', principal: approval.principal })
    await vi.waitFor(() => { expect(followup).toHaveBeenCalledTimes(1) })
  })
})

it('wakes an idle originating session via followup after post-block approval and avoids double-waking active waiters', async () => {
  const { ctx, resident } = await boot()
  const agent = await ctx.residents.openThread(resident.id, TopicKey('main'))
  const followup = vi.spyOn(agent, 'followup').mockImplementation(() => {})

  // Post an approval item whose originating session is already idle (no active waiter, no open turn).
  const item = await ctx.humanInbox.post({
    kind: 'approval',
    to: [approval.principal],
    from: { kind: 'agent', resident: resident.id },
    title: 'Approve deploy_release',
    body: 'Deploy v2',
    section: 'approvals',
    toolCall: { sessionId: agent.id, toolName: 'deploy_release' },
  })
  await ctx.humanInbox.decide(item.id, 'approved', { kind: 'human', principal: approval.principal })
  await vi.waitFor(() => { expect(followup).toHaveBeenCalledTimes(1) })
  const msg = followup.mock.calls[0]?.[0]
  const wake = msg?.content[0]
  expect(wake?.type).toBe('text')
  expect(wake !== undefined && 'text' in wake ? wake.text : '').toContain('Approve deploy_release')

  // Active in-flight waiter does NOT trigger a duplicate wake when approved.
  followup.mockClear()
  agent.session.append('turn/start', { turn: 1 })
  const posted = new Promise<HumanInboxItem>((resolve) => {
    const stop = ctx.humanInbox.onChange((change) => {
      if (change.type === 'posted' && change.item.kind === 'approval') { stop(); resolve(change.item) }
    })
  })
  const pending = ctx.approval.request({ agent, toolName: 'write_file' })
  const liveItem = await posted
  await ctx.humanInbox.decide(liveItem.id, 'approved', { kind: 'human', principal: approval.principal })
  await expect(pending).resolves.toBe('allowed-once')
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(followup).not.toHaveBeenCalled()
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
})

it('does not wake an idle resident when a memory-confirmation proposal is approved', async () => {
  const { ctx, resident } = await boot()
  const agent = await ctx.residents.openThread(resident.id, TopicKey('main'))
  const followup = vi.spyOn(agent, 'followup').mockImplementation(() => {})

  const item = await ctx.humanInbox.post({
    kind: 'proposal',
    to: [approval.principal],
    from: { kind: 'agent', resident: resident.id },
    title: 'Confirm a remembered fact as verified',
    body: 'Confirm: deploy freeze is lifted',
    basis: { trigger: `session ${agent.id}` },
    section: 'memory-confirmation',
  })
  await ctx.humanInbox.decide(item.id, 'approved', { kind: 'human', principal: approval.principal })
  await Promise.resolve()
  expect(followup).not.toHaveBeenCalled()
})

export type { Context }

/** Dispatch one unattended MCP task input request the way the MCP client does and return the claim and its recorded continuation. */
async function requestTaskInput(
  ctx: Context, agent: Awaited<ReturnType<Context['agentLoop']['create']>> | undefined, patch: Partial<McpTaskInputRequest> & { readonly expiresAt: number },
) {
  const controller = new AbortController()
  const responses: McpTaskInputResponse[] = []
  let settled = false
  const request: McpTaskInputRequest = {
    serverName: 'tasks',
    rawName: 'long_work',
    taskId: 'task-9',
    inputKey: 'target',
    message: 'Which database?',
    questions: [question],
    signal: controller.signal,
    continueWith: (response) => {
      if (settled || controller.signal.aborted) return false
      settled = true
      responses.push(response)
      return true
    },
    ...agent === undefined ? {} : { agent },
    ...patch,
  }
  const fallback = (): Promise<McpTaskInputClaim> => Promise.resolve({ kind: 'unhandled' })
  const claim = await (agent === undefined
    ? ctx.waterfall('mcp/task-input', request, fallback)
    : ctx.waterfall(scopeTarget(agent, agent), 'mcp/task-input', request, fallback))
  return { claim, controller, responses }
}

it('queues an unattended MCP task input request as a question item and resumes the task with the human answer', async () => {
  const { ctx, clock } = await boot()
  organization(ctx, { alice: 'owner', bob: 'admin' })
  const agent = await ctx.agentLoop.create(SessionId('mcp-asker'), { provider: 'mock', model: 'mock' })
  const expiresAt = clock.now().getTime() + 60_000
  const { claim, responses } = await requestTaskInput(ctx, agent, { expiresAt })
  expect(claim.kind).toBe('queued')
  const [item] = ctx.humanInbox.list('alice', 'questions', { limit: 5 }).items
  expect(claim).toEqual({ kind: 'queued', inboxItemId: item!.id })
  expect(item).toMatchObject({
    kind: 'question', mirrored: true, expiresAt, to: ['alice'], title: 'tasks: Which database?',
    basis: { trigger: 'mcp-task-input:tasks:task-9:target' }, question: { questions: [question] },
  })
  expect(ctx.humanInbox.list('bob', undefined, { limit: 5 }).total).toBe(0)

  // Changes to other items do not affect the waiting request.
  await ctx.humanInbox.post({ kind: 'mention', to: ['alice'], from: { kind: 'human', principal: 'bob' }, title: 'Hi', body: 'x' })
  expect(responses).toEqual([])

  const bridge = vi.fn(() => false)
  await expect(ctx.humanInbox.answerQuestion(item!.id, answerOf, bob, bridge)).rejects.toBeInstanceOf(InboxDecisionForbidden)
  const answered = await ctx.humanInbox.answerQuestion(item!.id, answerOf, alice, bridge)
  expect(bridge).not.toHaveBeenCalled()
  expect(answered.state).toBe('done')
  expect(responses).toEqual([{ kind: 'answered', answer: answerOf }])
  // The continuation is single-shot and detached once the item settled.
  await expect(ctx.humanInbox.answerQuestion(item!.id, answerOf, alice, bridge)).rejects.toBeInstanceOf(InboxItemNotOpen)
})

it('refuses the answer of an MCP task input item whose task no longer waits', async () => {
  const { ctx, clock } = await boot()
  organization(ctx, { alice: 'owner' })
  const agent = await ctx.agentLoop.create(SessionId('mcp-asker-closed'), { provider: 'mock', model: 'mock' })
  const { claim, controller } = await requestTaskInput(ctx, agent, { expiresAt: clock.now().getTime() + 60_000 })
  const id = (claim as { inboxItemId: string }).inboxItemId as never
  const resolved = vi.fn(() => false)
  // The task already settled elsewhere: its replacement continuation returns false.
  const provider = ctx.humanInbox as HumanInboxProvider
  const detachReplacement = provider.bindQuestionContinuation(id, resolved)
  await expect(ctx.humanInbox.answerQuestion(id, answerOf, alice, () => true)).rejects.toBeInstanceOf(InboxQuestionClosed)
  expect(resolved).toHaveBeenCalledTimes(1)
  // With no continuation left (for example after a Host restart) the item reports its task closed, not an invalid decision.
  detachReplacement()
  await expect(ctx.humanInbox.answerQuestion(id, answerOf, alice, () => true)).rejects.toBeInstanceOf(InboxQuestionClosed)
  expect(resolved).toHaveBeenCalledTimes(1)
  // Ending the original request detaches only its own continuation, not the replacement.
  controller.abort()
  await vi.waitFor(() => { expect(ctx.humanInbox.get(id)?.state).toBe('expired') })
})

it('refuses an overdue MCP task input answer before the expiry sweep', async () => {
  const { ctx, clock } = await boot({ expirySweepSeconds: 60 })
  organization(ctx, { alice: 'owner' })
  const agent = await ctx.agentLoop.create(SessionId('mcp-asker-overdue'), { provider: 'mock', model: 'mock' })
  const { claim, responses } = await requestTaskInput(ctx, agent, { expiresAt: clock.now().getTime() + 20_000 })
  expect(claim.kind).toBe('queued')
  const [item] = ctx.humanInbox.list('alice', 'questions', { limit: 5 }).items
  const id = item!.id
  await clock.advance(20_001)
  expect(ctx.humanInbox.get(id)?.state).toBe('open')
  const bridge = vi.fn(() => true)
  await expect(ctx.humanInbox.answerQuestion(id, answerOf, alice, bridge))
    .rejects.toMatchObject({ code: 'item-not-open', state: 'expired' })
  expect(responses).toEqual([])
  expect(bridge).not.toHaveBeenCalled()
  expect(ctx.humanInbox.get(id)?.state).toBe('open')
  expect(ctx.humanInbox.audit(id).map(entry => entry.action)).toEqual(['posted'])
})

it('declines an MCP task input request whose inbox item expires before an answer', async () => {
  const { ctx, clock } = await boot()
  organization(ctx, { alice: 'owner' })
  const agent = await ctx.agentLoop.create(SessionId('mcp-asker-expiry'), { provider: 'mock', model: 'mock' })
  const { claim, responses } = await requestTaskInput(ctx, agent, { expiresAt: clock.now().getTime() + 45_000 })
  expect(claim.kind).toBe('queued')
  await clock.advance(60_000)
  await vi.waitFor(() => {
    expect(responses).toEqual([{ kind: 'declined', reason: 'the inbox item expired before a human answered' }])
  })
  const [item] = ctx.humanInbox.list('alice', 'questions', { limit: 5, states: ['expired'] }).items
  expect(item).toBeDefined()
  await expect(ctx.humanInbox.answerQuestion(item!.id, answerOf, alice, () => true)).rejects.toBeInstanceOf(InboxItemNotOpen)
})

it('closes the item of an MCP task input request when the task ends first', async () => {
  const { ctx, clock } = await boot()
  organization(ctx, { alice: 'owner' })
  const agent = await ctx.agentLoop.create(SessionId('mcp-asker-abort'), { provider: 'mock', model: 'mock' })
  const { claim, controller, responses } = await requestTaskInput(ctx, agent, { expiresAt: clock.now().getTime() + 60_000 })
  controller.abort()
  await vi.waitFor(() => { expect(ctx.humanInbox.list('alice', 'questions', { limit: 5, states: ['expired'] }).total).toBe(1) })
  expect(responses).toEqual([])
  const id = (claim as { inboxItemId: string }).inboxItemId as never
  await expect(ctx.humanInbox.answerQuestion(id, answerOf, alice, () => true)).rejects.toBeInstanceOf(InboxItemNotOpen)
  const provider = ctx.humanInbox as HumanInboxProvider
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  vi.spyOn(provider, 'settleMirroredQuestion').mockRejectedValueOnce(new Error('disk full'))
  const second = await requestTaskInput(ctx, agent, { expiresAt: clock.now().getTime() + 60_000, taskId: 'task-10' })
  second.controller.abort()
  await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining("closing the item of MCP task 'task-10' failed")) })
})

it('leaves an MCP task input request unclaimed without an asking Session, recipients, or a postable item', async () => {
  const { ctx, clock } = await boot()
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const expiresAt = clock.now().getTime() + 60_000
  const agent = await ctx.agentLoop.create(SessionId('mcp-asker-none'), { provider: 'mock', model: 'mock' })
  // Not claimed: no agent, then an ordinary Session without a sole organization owner.
  expect((await requestTaskInput(ctx, undefined, { expiresAt })).claim).toEqual({ kind: 'unhandled' })
  expect((await requestTaskInput(ctx, agent, { expiresAt })).claim).toEqual({ kind: 'unhandled' })
  organization(ctx, { alice: 'owner' })
  // An expiry in the past is refused by the inbox: logged, then delegated.
  expect((await requestTaskInput(ctx, agent, { expiresAt: clock.now().getTime() - 1 })).claim).toEqual({ kind: 'unhandled' })
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("queueing the input request of MCP task 'task-9' failed"))
  expect(ctx.humanInbox.list('alice', undefined, { limit: 5 }).total).toBe(0)
})

it('addresses a resident Session MCP task input request to its charter humans as the resident', async () => {
  const { ctx, clock, resident } = await boot({ fallbackApprovers: ['fallback'] })
  const agent = await ctx.residents.openThread(resident.id, TopicKey('main'))
  const { claim } = await requestTaskInput(ctx, agent, { expiresAt: clock.now().getTime() + 60_000 })
  expect(claim.kind).toBe('queued')
  const [asked] = ctx.humanInbox.list(approval.principal, 'questions', { limit: 5 }).items
  expect(asked).toMatchObject({ to: [approval.principal, 'fallback'], from: { kind: 'agent', resident: resident.id } })
})

describe('spaceId tagging', () => {
  it('persists explicit spaceId, falls back to review.spaceId, and keeps legacy items without spaceId loadable', async () => {
    const { ctx, post } = await boot()
    const explicit = await post({ kind: 'mention', spaceId: 'spc-alpha' })
    expect(ctx.humanInbox.get(explicit.id)?.spaceId).toBe('spc-alpha')

    const reviewed = await post({ kind: 'proposal', review: { spaceId: 'spc-review', taskId: 'task-1' } })
    expect(ctx.humanInbox.get(reviewed.id)?.spaceId).toBe('spc-review')

    const legacy = await post({ kind: 'mention' })
    expect(ctx.humanInbox.get(legacy.id)?.spaceId).toBeUndefined()
  })

  it('tags resident approvals with persona Space and normalizes $local to the first active Space', async () => {
    const { ctx, resident } = await boot()
    const agent = await ctx.residents.openThread(resident.id, TopicKey('main'))
    agent.session.append('turn/start', { turn: 1 })
    const posted = new Promise<HumanInboxItem>((resolve) => {
      const stop = ctx.humanInbox.onChange((change) => {
        if (change.type === 'posted' && change.item.kind === 'approval') { stop(); resolve(change.item) }
      })
    })
    const pending = ctx.approval.request({ agent, toolName: 'dispatch_swarm_wave' })
    const item = await posted
    expect(item.spaceId).toBe(resident.charter.personaPage.spaceId)
    await ctx.humanInbox.decide(item.id, 'approved', { kind: 'human', principal: approval.principal })
    await expect(pending).resolves.toBe('allowed-once')
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    // Normalize `$local` to the first active Space when spaceRegistry is mounted.
    ctx.provide('spaceRegistry', {
      listSpaces: () => [{ id: 'spc-active-1', lifecycle: 'active', archived: false, deleted: false }],
      listMembers: () => [],
      getAccountScope: () => ({ mode: 'unrestricted' }),
    } as never)
    const getSpy = vi.spyOn(ctx.residents, 'get').mockReturnValue({
      ...resident,
      charter: { ...resident.charter, personaPage: { ...resident.charter.personaPage, spaceId: '$local' } },
    })
    agent.session.append('turn/start', { turn: 2 })
    const localPosted = new Promise<HumanInboxItem>((resolve) => {
      const stop = ctx.humanInbox.onChange((change) => {
        if (change.type === 'posted' && change.item.kind === 'approval') { stop(); resolve(change.item) }
      })
    })
    const localPending = ctx.approval.request({ agent, toolName: 'write_file' })
    const localItem = await localPosted
    expect(localItem.spaceId).toBe('spc-active-1')
    await ctx.humanInbox.decide(localItem.id, 'approved', { kind: 'human', principal: approval.principal })
    await expect(localPending).resolves.toBe('allowed-once')
    agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    getSpy.mockRestore()
  })

  it('tags mirrored Session approvals with spaceRoot.spaceOfSession and falls back to spaceRegistry', async () => {
    const { ctx } = await boot()
    organization(ctx, { alice: 'owner' })
    ctx.provide('spaceRoot', {
      spaceOfSession: (sid: SessionId) => (sid === SessionId('ordinary-space-1') ? 'spc-from-root' : undefined),
    } as never)
    ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-once'))

    const agent1 = await ctx.agentLoop.create(SessionId('ordinary-space-1'), { provider: 'mock', model: 'mock' })
    agent1.session.append('turn/start', { turn: 1 })
    await expect(ctx.approval.request({ agent: agent1, toolName: 'bash' })).resolves.toBe('allowed-once')
    agent1.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const [mirrored1] = ctx.humanInbox.list('alice', 'approvals', { limit: 5 }).items
    expect(mirrored1?.spaceId).toBe('spc-from-root')
  })
})

it('keeps the typed notice and the policy that asked on a stored item', async () => {
  const { ctx, resident, author, post } = await boot()
  const activity = { verb: 'waveGate', actor: 'Mira', title: 'ship', slices: [{ who: 'Ada', summary: '', state: 'failed' }] } as const
  const askedBy = { actionClass: 'external-send', level: 2, mode: 'auto', by: 'level' } as const
  const noticed = await post({ kind: 'mention', activity, askedBy })
  expect(ctx.humanInbox.get(noticed.id)).toMatchObject({ activity, askedBy })
  const request = { action: 'deleteTask', text: { key: 'task.delete-ask', params: { id: 'CAN-12' } } }
  expect(ctx.humanInbox.get((await post({ kind: 'approval', request })).id)).toMatchObject({ request })
  await expect(post({ kind: 'mention', request })).rejects.toThrow('its workspace request belongs to approval items')

  const agent = await ctx.residents.openThread(resident.id, TopicKey('asked-by'))
  const claim = ctx.humanInbox.describeToolApproval({ sessionId: agent.session.id, callId: ToolCallId('ab1'), toolName: 'send_mail', arguments: '{}', askedBy })
  const described = await (ctx.humanInbox as HumanInboxProvider).postToolApproval(
    { kind: 'approval', to: ['alice'], from: author, title: 'Approve send_mail', body: 'Send' },
    { sessionId: agent.session.id, callId: ToolCallId('ab1'), toolName: 'send_mail' },
  )
  expect(described.askedBy).toEqual(askedBy)
  claim.release()
  const held = await (ctx.humanInbox as HumanInboxProvider).suspendToolCall({
    item: { kind: 'approval', to: ['alice'], from: author, title: 'Approve send_mail', body: 'Send', askedBy },
    activationId: 'activation-1' as never,
    call: { sessionId: agent.session.id, toolName: 'send_mail', arguments: '{"to":"x"}' },
  })
  expect(held.askedBy).toEqual(askedBy)
})

/** The next item the inbox posts. */
function nextPostedItem(ctx: Awaited<ReturnType<typeof boot>>['ctx']): Promise<HumanInboxItem> {
  return new Promise((resolve) => {
    const stop = ctx.humanInbox.onChange((change) => { if (change.type === 'posted') { stop(); resolve(change.item) } })
  })
}

it('keeps what is similar on the item, reports the chosen scope to the asker, and stores no rule for the whole tool', async () => {
  const { ctx } = await boot()
  organization(ctx, { alice: 'owner' })
  ctx.on('approval/request', () => new Promise<ApprovalOutcome>(() => {}))
  const agent = await ctx.agentLoop.create(SessionId('similar-approval'), { provider: 'mock', model: 'mock' })
  agent.session.append('turn/start', { turn: 1 })
  const similar = { en: 'commands that start with `docker`', zh: '以 `docker` 开头的命令' }
  for (const scope of ['always', 'session'] as const) {
    const posted = nextPostedItem(ctx)
    const answered = ctx.approval.requestWithDecision({ agent, toolName: 'bash', similar })
    const item = await posted
    expect(item.toolCall?.similar).toEqual(similar)
    await ctx.humanInbox.decide(item.id, 'approved', alice, undefined, undefined, scope)
    await expect(answered).resolves.toEqual({ outcome: 'allowed-once', scope })
  }
  // Another call of the tool is asked again: only the asker knows which calls are similar.
  const posted = nextPostedItem(ctx)
  const other = ctx.approval.request({ agent, toolName: 'bash' })
  const item = await posted
  expect(item.toolCall).not.toHaveProperty('similar')
  await ctx.humanInbox.decide(item.id, 'rejected', alice)
  await expect(other).resolves.toBe('rejected')
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
})
