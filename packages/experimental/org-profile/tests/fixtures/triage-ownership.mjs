/** Exercise Resident triage ownership in the organization loader without a model provider. */

import { writeFileSync } from 'node:fs'
import { LlmAdapter } from '@moonweaveai/cantilune-llm'

export const name = 'org-profile-triage-fixture'
export const inject = ['agents', 'llm', 'residents', 'residentTriage', 'sessions']

/** Drive the installed Resident owner from a scripted headless turn. */
export function apply(ctx) {
  ctx.llm.registerAdapter(['cantilune-official'], new class extends LlmAdapter {
    async * stream(options) {
      const [resident] = ctx.residents.list()
      const triage = await ctx.residentTriage.openThread(resident.id, '2026-11-08', {
        model: {}, signal: options.signal, setup: () => undefined,
      })
      const protectedId = triage.agent.id
      await ctx.sessions.flush(triage.agent.session)
      await triage.dispose()
      const ordinaryId = 'triage-ownership-ordinary'
      const ordinary = await ctx.agents.create({ sessionId: ordinaryId, meta: { cwd: process.cwd() } })
      await ctx.sessions.flush(ordinary.agent.session)
      await ordinary.dispose()

      let owned
      try {
        const unexpected = await ctx.agents.resume({ resumeSessionId: protectedId })
        await unexpected.dispose()
      } catch (error) {
        owned = error
      }
      if (owned?.name !== 'SessionUseDenied' || !owned.message.includes('only through Duty')) {
        throw new Error('Organization profile did not reserve the triage Session.')
      }
      writeFileSync('triage-ownership.json', JSON.stringify({ protectedId, ordinaryId }))

      const text = 'ORG_TRIAGE_OWNERSHIP_OK'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 3 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }())
}
