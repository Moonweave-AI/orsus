import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { scopeOf } from '@moonweaveai/dsh-scope'
import { Config } from '../src/index.ts'
import * as ToolMemory from '../src/index.ts'
import { setup, teardown } from './harness.ts'

afterEach(teardown)

const NAMES = ['memory_recall', 'memory_remember', 'memory_request_forget']

describe('plugin', () => {
  it('fills the documented limit defaults', () => {
    expect(Config({})).toEqual({
      defaultRecallLimit: 8, maxRecallLimit: 25, maxTextChars: 1000, maxEntities: 16, trustedResultTools: [],
    })
  })

  it('declares the services it consumes', () => {
    expect(ToolMemory.name).toBe('tool-memory')
    expect(ToolMemory.inject).toEqual(['tools', 'memory', 'residentMemory'])
  })

  it('registers the three tools with full result schemas and removes them on disposal', async () => {
    const { ctx, agent } = await setup()
    const scope = scopeOf(agent.ctx)
    const registry = ctx.tools
    const tools = NAMES.map(name => ctx.tools.get(name, scope))
    expect(tools.map(tool => tool?.name)).toEqual(NAMES)
    for (const tool of tools) {
      expect(tool?.output.schema.type).toBe('object')
      expect(tool?.output.schema.additionalProperties).toBe(false)
    }
    expect(tools[0]?.output.schema.properties?.items?.items?.properties).toHaveProperty('untrusted')
    expect(tools[0]?.parameters).toMatchObject({
      properties: { limit: { description: 'Most facts to return, from 1 to 25. Defaults to 8.' } },
    })
    expect(tools[1]?.output.schema.properties).toHaveProperty('source')
    expect(tools[2]?.output.schema.properties?.status?.enum).toEqual(['pending', 'already-pending'])
    await ctx.fiber.dispose()
    expect(NAMES.map(name => registry.get(name, scope))).toEqual([undefined, undefined, undefined])
  })

  it('states configured recall sizes in the limit description', async () => {
    const { ctx, agent } = await setup([], { defaultRecallLimit: 2, maxRecallLimit: 4 })
    expect(ctx.tools.get('memory_recall', scopeOf(agent.ctx))?.parameters).toMatchObject({
      properties: { limit: { description: 'Most facts to return, from 1 to 4. Defaults to 2.' } },
    })
  })

  it('rejects a default recall limit above the maximum and registers nothing', async () => {
    await expect(setup([], { defaultRecallLimit: 9, maxRecallLimit: 5 })).rejects.toThrow('defaultRecallLimit (9) exceeds maxRecallLimit (5)')
  })

  it('exposes the failure code of an inconsistent configuration', () => {
    const ctx = new Context()
    expect(() => {
      ToolMemory.apply(ctx, { defaultRecallLimit: 9, maxRecallLimit: 5, maxTextChars: 1, maxEntities: 1, trustedResultTools: [] })
    }).toThrow(expect.objectContaining({ code: 'MEMORY_TOOL_INVALID_CONFIG' }))
  })
})
