/** Keyless adapter that creates the seeded resident's main Agent during the turn and records its Session id. */

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { LlmAdapter } from '@moonweaveai/dsh-llm'

/** Cordis plugin name. */
export const name = 'org-profile-fixture'
/** Services the fixture drives. */
export const inject = ['llm', 'residents', 'memory']

/** Register the adapter on the shipped default provider route. */
export function apply(ctx) {
  ctx.llm.registerAdapter(['cantilune-official'], new class extends LlmAdapter {
    async * stream(options) {
      const [resident] = ctx.residents.list()
      const agent = await ctx.residents.openThread(resident.id, 'main')
      writeFileSync(join(process.cwd(), 'resident-agent.json'), JSON.stringify({
        resident: resident.id, session: agent.session.id, memory: ctx.memory.constructor.name,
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
