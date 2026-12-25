import { Context } from '@moonweaveai/cordis'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createAiResearchPackPlugin } from '../src/index.ts'

describe('the AI research model tools', () => {
  it('plan an ablation and check a manuscript once the plugin is mounted', async () => {
    const tools: ToolDefinition[] = []
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('tools', { register: (tool: ToolDefinition) => { tools.push(tool); return () => {} }, attestEffect: () => () => {} } as never)
    await ctx.plugin(createAiResearchPackPlugin({}), {})
    const run = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const tool = tools.find(candidate => candidate.name.includes(name))!
      return JSON.stringify(await tool.execute(args, { signal: new AbortController().signal } as never))
    }
    const study = {
      name: 'lr', baseline: { lr: 0.1 }, factors: { lr: [0.01] }, commandTemplate: 'train --lr {lr} --seed {seed}', estimatedCostPerRunUsd: 1,
    }
    expect(await run('ablation', study)).toContain('train --lr 0.01')
    expect(await run('ablation', { ...study, strategy: 'full-factorial', seeds: [7] })).toContain('--seed 7')
    const manuscript = { manuscriptText: '\\section{Results}', compileLogText: 'Output written on main.pdf (1 page).' }
    expect(await run('manuscript', manuscript)).toContain('json')
    expect(await run('manuscript', {
      ...manuscript,
      macroText: '\\newcommand{\\acc}{0.9}',
      macroClaims: { acc: 'claim-1' },
      claimStatuses: { 'claim-1': 'supported' },
      requiredStyleFiles: ['neurips.sty'],
    })).toContain('neurips')
  })
})
