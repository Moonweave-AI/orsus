import type { Context } from '@moonweaveai/cordis'
import { assembleContextFor } from '@moonweaveai/orsus-agent'
import { SessionId } from '@moonweaveai/orsus-session'
import { afterEach, describe, expect, it } from 'vitest'
import { declare, harness, plugin } from './harness.ts'

const contexts: Context[] = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })

const row = (tool: string) => ({ id: tool, name: plugin('contribute'), config: { tool } })

describe('a selection of preset rows', () => {
  it('keeps the compaction group when the selection does not name its modules', async () => {
    const ctx = await harness()
    contexts.push(ctx)
    await declare(ctx, {
      id: 'standard',
      plugins: [
        { id: 'compaction', name: 'cordis:group', group: true, isolate: { compaction: true }, config: [row('compact')] },
        row('unselected'),
      ],
    })
    const { agent } = await ctx.agents.create({
      sessionId: SessionId('selected'),
      setup: async (agentCtx: Context) => { await ctx.agentPresets.mountSelection(agentCtx, 'standard', []) },
    })
    const prompt = await ctx.systemPrompt.assemble(assembleContextFor(agent))
    const sections = prompt.sections.map(section => section.name)

    expect(sections).toContain('preset:compact')
    expect(sections).not.toContain('preset:unselected')
  })
})
