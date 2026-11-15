/** Keyless adapter that exercises a seeded resident's approvals through the shipped profile layer. */

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { LlmAdapter, ToolCallId } from '@moonweaveai/dsh-llm'

/** Cordis plugin name. */
export const name = 'org-profile-fixture'
/** Services the fixture drives. */
export const inject = ['llm', 'residents', 'memory', 'humanInbox', 'approval', 'sessionPersistence', 'autonomy', 'tools']

async function decideApproval(ctx, agent, toolName, decision, signal) {
  const posted = Promise.withResolvers()
  const stop = ctx.humanInbox.onChange((change) => {
    if (change.type === 'posted' && change.item.kind === 'approval') posted.resolve(change.item)
  })
  try {
    const pending = ctx.approval.request({ agent, toolName, signal })
    const item = await Promise.race([
      posted.promise,
      pending.then((outcome) => { throw new Error(`Approval ended before posting: ${outcome}`) }),
    ])
    await ctx.humanInbox.decide(item.id, decision, { kind: 'human', principal: 'principal-owner' })
    await pending
  } finally {
    stop()
  }
}

async function persistedApprovals(ctx, session) {
  await ctx.sessionPersistence.flush()
  const handle = await ctx.sessionPersistence.open(session, 'read')
  try {
    const { events } = await handle.read()
    return events.filter(event => event.type === 'approval/asked' || event.type === 'approval/decided')
      .map(({ type, data }) => ({ type, ...data }))
  } finally {
    await handle.close()
  }
}

/** Register the adapter on the shipped default provider route. */
export function apply(ctx) {
  ctx.llm.registerAdapter(['cantilune-official'], new class extends LlmAdapter {
    async * stream(options) {
      const [resident] = ctx.residents.list()
      const agent = await ctx.residents.openThread(resident.id, 'main')
      agent.session.append('turn/start', { turn: 1 })
      const token = ctx.autonomy.turnToken(agent.session)
      if (token === undefined || !ctx.autonomy.noteInput(agent.session, token, 'verified')) {
        throw new Error('Fixture could not authenticate the current turn')
      }
      const signal = options.signal ?? new AbortController().signal
      const call = (name, args = {}) => ctx.tools.execute({ agent, name, arguments: args, callId: ToolCallId(name), signal })
      const charter = await call('resident_charter_read')
      const proposal = await call('resident_charter_propose', {
        patch: { purpose: 'Review project plans' },
        reason: 'Update responsibilities',
      })
      const drafts = ctx.humanInbox.list('principal-owner', 'drafts', { limit: 2 })
      await decideApproval(ctx, agent, 'send_report', 'approved', options.signal)
      await decideApproval(ctx, agent, 'delete_report', 'rejected', options.signal)
      agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      writeFileSync(join(process.cwd(), 'resident-agent.json'), JSON.stringify({
        resident: resident.id, session: agent.session.id, memory: ctx.memory.constructor.name,
        charterRead: !charter.isError && charter.value.residentId === resident.id,
        proposalCode: proposal.error?.info?.code,
        draftIds: drafts.items.map(item => item.id),
        approvals: await persistedApprovals(ctx, agent.session.id),
      }))
      options.signal?.throwIfAborted()
      const text = 'ORG_PROFILE_OK'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 3 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }())
}
