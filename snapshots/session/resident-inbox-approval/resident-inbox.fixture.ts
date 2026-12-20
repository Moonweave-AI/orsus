/** Exercise human decisions on a production resident thread in the replay Host. */

import type { Context } from '@moonweaveai/cordis'
import type { Agent } from '@moonweaveai/orsus-agent'
import { loadFixtureModule } from '../load-fixture-module.mjs'
import type { InboxDecision, HumanInboxItem } from '../../../packages/experimental/human-inbox/src/index.ts'
import type { ApprovalRef } from '../../../packages/experimental/resident/src/index.ts'

const { default: AgentPresets } = await loadFixtureModule('packages/preset/agent-preset-registry/src/index.ts') as typeof import('@moonweaveai/orsus-agent-preset-registry')
const { createUserMessage } = await loadFixtureModule('packages/llm/llm/src/index.ts') as typeof import('@moonweaveai/orsus-llm')
const { setApprovalPolicy } = await loadFixtureModule('packages/interaction/user-approval/src/index.ts') as typeof import('@moonweaveai/orsus-user-approval')
const humanInbox = await loadFixtureModule('packages/experimental/human-inbox/src/index.ts') as typeof import('../../../packages/experimental/human-inbox/src/index.ts')
const resident = await loadFixtureModule('packages/experimental/resident/src/index.ts') as typeof import('../../../packages/experimental/resident/src/index.ts')
const { directoryResolver } = await import('../../../packages/experimental/resident/tests/charter-fixtures.ts') as typeof import('../../../packages/experimental/resident/tests/charter-fixtures.ts')
const presetId = 'inbox-fixture'
const recipient = { kind: 'human', principal: 'fixture-owner' } as const
const approver: ApprovalRef = {
  ...recipient, at: new Date('2026-11-08T08:00:00Z'), requestId: 'inbox-fixture-owner',
}

/** Services supplied by the shipped headless profile. */
export const inject = ['approval']

async function decide(
  ctx: Context, agent: Agent, toolName: string, decision: InboxDecision, signal: AbortSignal,
): Promise<void> {
  const inbox = ctx.get('humanInbox')!
  const bindings = ctx.get('residentBindings')!
  const posted = Promise.withResolvers<HumanInboxItem>()
  const stop = inbox.onChange((change) => {
    if (change.type === 'posted' && change.item.kind === 'approval') posted.resolve(change.item)
  })
  try {
    const pending = ctx.approval.request({ agent, toolName, signal })
    const item = await Promise.race([
      posted.promise,
      pending.then((outcome) => { throw new Error(`Approval ended before posting: ${outcome}`) }),
    ])
    const owner = bindings.boundResidentId(agent.id)
    if (item.from.kind !== 'agent' || item.from.resident !== owner || item.to.join(',') !== approver.principal) {
      throw new Error(`Approval for '${toolName}' did not use the resident's charter escalation.`)
    }
    await inbox.decide(item.id, decision, recipient)
    const expected = decision === 'approved' ? 'allowed-once' : 'rejected'
    if (await pending !== expected) throw new Error(`Approval for '${toolName}' did not resolve '${expected}'.`)
  } finally {
    stop()
  }
}

/**
 * Create and run one resident Agent after the headless request has consumed its replay script.
 * @param ctx - scenario Host.
 */
export function apply(ctx: Context): void {
  let started = false
  let work: Agent | undefined
  let completed = false
  ctx.on('agent/turn-stopping', async ({ agent, signal }) => {
    if (started) {
      if (agent !== work) return
      await decide(ctx, agent, 'send_report', 'approved', signal)
      await decide(ctx, agent, 'delete_report', 'rejected', signal)
      completed = true
      return
    }
    started = true
    if (ctx.get('agentPresets') === undefined) await ctx.plugin(AgentPresets, { default: presetId })
    await ctx.get('agentPresets')!.register({ id: presetId, plugins: [] })
    await ctx.plugin(resident, resident.Config({}))
    await ctx.plugin(humanInbox, humanInbox.Config({}))
    const residents = ctx.get('residents')!
    residents.registerCharterResolver(directoryResolver({
      presets: [presetId], humans: [approver.principal], approvers: { [approver.principal]: 'accepted' },
    }))
    const { id } = await residents.provision({
      name: 'Ada',
      charter: {
        role: { title: 'Research analyst' }, purpose: 'Prepare reports for human review.', domains: [], accountabilities: [],
        duties: [], autonomy: {
          read: 3, 'write-domain': 2, task: 2, 'message-agent': 2, 'message-human': 1,
          'external-send': 2, 'merge-deploy': 0, spend: 0, workforce: 0,
        },
        budget: {}, scopes: [], escalation: [recipient], quietHours: [],
        presetId, personaPage: { spaceId: 'research', pageId: 'persona-ada' }, kpis: [],
      },
    }, approver)
    work = await residents.openThread(id, resident.TopicKey('inbox-fixture'))
    const bindings = ctx.get('residentBindings')!
    if (bindings.boundResidentId(work.id) !== id) throw new Error('The resident thread has no durable binding.')
    setApprovalPolicy(work.session, 'ask')
    work.followup(createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'Prepare the report for human approval.' }],
    }))
    await work.whenIdle()
    if (!completed) throw new Error('The resident did not complete its inbox approvals.')
    await ctx.get('residentControls')!.freezeThread({ sessionId: work.id, residentId: id, reason: 'fixture-freeze' })
    work.inject(createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'Keep this input while the thread is frozen.' }],
    }))
    await work.runMaintenance(async () => {})
  })
}
