import { expect, it, vi } from 'vitest'
import { TopicKey } from '@moonweaveai/dsh-experimental-resident/types'
import { SessionId } from '@moonweaveai/dsh-session'
import ApprovalService from '@moonweaveai/dsh-user-approval'
import type { ApprovalOutcome } from '@moonweaveai/dsh-user-approval/types'
import { approval, provisionRequest } from '../../resident/tests/harness.ts'
import { bootHost, makeDisk } from '../../resident/tests/threads-fixtures.ts'
import { Config, createHumanInboxPlugin, type HumanInboxService, type HumanInboxItem } from '../src/index.ts'

async function bootApprovalHost() {
  const { ctx, clock } = await bootHost(await makeDisk())
  await ctx.plugin(ApprovalService)
  const generic = vi.fn(() => Promise.resolve<ApprovalOutcome>('allowed-once'))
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

it('uses the terminal inbox answerer for an exact resident binding and delegates ordinary Agents', async () => {
  const { ctx, resident, agent, generic } = await bootApprovalHost()
  expect(ctx.residentBindings.boundResidentId(agent.id)).toBe(resident.id)
  agent.session.append('turn/start', { turn: 1 })
  const posted = nextApproval(ctx.humanInbox)
  const pending = ctx.approval.request({ agent, toolName: 'send_email' })
  const item = await posted
  expect(generic).not.toHaveBeenCalled()
  await ctx.humanInbox.decide(item.id, 'approved', approval)
  await expect(pending).resolves.toBe('allowed-once')
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  const ordinary = await ctx.agentLoop.create(SessionId('ordinary-approval'), { provider: 'mock', model: 'mock' })
  expect(ctx.residentBindings.boundResidentId(ordinary.id)).toBeUndefined()
  ordinary.session.append('turn/start', { turn: 1 })
  await expect(ctx.approval.request({ agent: ordinary, toolName: 'send_email' })).resolves.toBe('allowed-once')
  ordinary.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect(generic).toHaveBeenCalledTimes(1)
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
  expect(generic).not.toHaveBeenCalled()
})
