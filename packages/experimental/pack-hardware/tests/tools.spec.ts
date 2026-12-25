import { readFileSync } from 'node:fs'
import { Context } from '@moonweaveai/cordis'
import type { ToolDefinition } from '@moonweaveai/orsus-tools'
import { describe, expect, it, onTestFinished } from 'vitest'
import * as PackHardware from '../src/index.ts'

describe('the hardware model tools', () => {
  it('check each KiCad artifact and extract a datasheet with an optional header', async () => {
    const tools: ToolDefinition[] = []
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('tools', { register: (tool: ToolDefinition) => { tools.push(tool); return () => {} }, attestEffect: () => () => {} } as never)
    await ctx.plugin(PackHardware, PackHardware.Config({}))
    const run = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const tool = tools.find(candidate => candidate.name.includes(name))!
      return JSON.stringify(await tool.execute(args, { signal: new AbortController().signal } as never))
    }
    const report = JSON.stringify({ sheets: [], violations: [], unconnected_items: [], schematic_parity: [] })
    expect(await run('kicad', { kind: 'erc', content: report })).toContain('json')
    expect(await run('kicad', { kind: 'drc', content: report })).toContain('json')
    expect(await run('kicad', { kind: 'bom', content: 'Reference,Value,Footprint,Qty\nR1,10k,R_0402,1' })).toContain('R1')
    const markdown = readFileSync(new URL('../eval/fixtures/sensor-datasheet.md', import.meta.url), 'utf8')
    const datasheet = { markdown, sourceFile: 'part.md' }
    expect(await run('datasheet', datasheet)).not.toContain('header')
    expect(await run('datasheet', { ...datasheet, emitHeader: true })).toContain('#ifndef')
  })
})
