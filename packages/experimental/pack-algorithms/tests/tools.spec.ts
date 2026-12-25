import { Context } from '@moonweaveai/cordis'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import { describe, expect, it, onTestFinished } from 'vitest'
import * as algorithmsPack from '../src/index.ts'

describe('the algorithms model tools', () => {
  it('parse solver output of each family and build a complexity plot', async () => {
    const tools: ToolDefinition[] = []
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('tools', { register: (tool: ToolDefinition) => { tools.push(tool); return () => {} }, attestEffect: () => () => {} } as never)
    await ctx.plugin(algorithmsPack, algorithmsPack.Config({}))
    const run = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const tool = tools.find(candidate => candidate.name.includes(name))!
      return JSON.stringify(await tool.execute(args, { signal: new AbortController().signal } as never))
    }
    expect(await run('solver', { kind: 'sat', output: 's SATISFIABLE\nv 1 -2 0' })).toContain('atisfiable')
    expect(await run('solver', { kind: 'smt', output: 'unsat' })).toContain('unsat')
    expect(await run('solver', { kind: 'mip', output: 'Model status : Optimal' })).toContain('ptimal')
    const series = [{ label: 'seed', points: [{ n: 10, value: 100 }, { n: 100, value: 10_000 }] }]
    expect(await run('complexity', { title: 'Scaling', metric: 'instructions', series })).toContain('vega')
    expect(await run('complexity', { title: 'Scaling', metric: 'instructions', series, scale: 'linear' })).toContain('linear')
  })
})
