import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { scopeOf } from '@moonweaveai/orsus-scope'
import { Config } from '../src/index.ts'
import * as ToolMemory from '../src/index.ts'
import { setup, teardown } from './harness.ts'

afterEach(teardown)

const NAMES = ['memory_recall', 'memory_remember', 'memory_request_forget', 'memory_consolidate']
const CANDIDATES = 'Most candidate facts and, separately, candidate episodes to consider,'
const BUDGET = 'Estimated tokens the returned statements and summaries may use,'
const UNCOUNTED = 'Ids, dates, and other fields of each item are not counted, so the result is larger than the budget; limit bounds how many items carry them.'
const RETRY = 'When omitted is above 0 in the result, raise it and retry.'

describe('plugin', () => {
  it('fills the documented limit defaults', () => {
    expect(Config({})).toEqual({
      defaultRecallLimit: 8, maxRecallLimit: 25, maxTextChars: 1000, maxEntities: 16,
      maxTokenBudget: 8000, trustedResultTools: [], retainConversationTurns: true, recallIntoPrompt: true,
      memoryRecallBudgetMs: 15_000,
    })
  })

  it('declares the services it consumes', () => {
    expect(ToolMemory.name).toBe('tool-memory')
    expect(ToolMemory.inject).toEqual(['tools', 'memory'])
  })

  it('registers the four tools with full result schemas and removes them on disposal', async () => {
    const { ctx, agent } = await setup()
    const scope = scopeOf(agent.ctx)
    const registry = ctx.tools
    const tools = NAMES.map(name => ctx.tools.get(name, scope))
    expect(tools.map(tool => tool?.name)).toEqual(NAMES)
    for (const tool of tools) {
      expect(tool?.output.schema.type).toBe('object')
      expect(tool?.output.schema.additionalProperties).toBe(false)
    }
    expect(tools[0]?.output.schema.properties?.facts?.items?.properties).toHaveProperty('untrusted')
    expect(Object.keys(tools[0]?.output.schema.properties ?? {})).toEqual([
      'limit', 'count', 'trustFloor', 'tokens', 'omitted', 'asOf', 'context', 'unresolvedGaps', 'readerReceipt', 'sourceEvidence',
      'facts', 'episodes', 'procedures', 'contradictions', 'trace',
    ])
    expect(tools[0]?.output.schema.properties?.readerReceipt).toMatchObject({
      required: ['contextPackId', 'queryId', 'recordedTimeCutoff', 'presentedIds'],
      properties: { presentedIds: { type: 'array', items: { type: 'string' } } },
    })
    expect(tools[0]?.output.schema.properties?.sourceEvidence?.items?.properties?.sourceCoordinateSpace).toMatchObject({
      enum: ['canonical_v1', 'literal_v2'],
    })
    expect(tools[0]?.parameters).toMatchObject({
      properties: {
        limit: { description: `${CANDIDATES} from 1 to 25. Defaults to 8.` },
        tokenBudget: { description: `${BUDGET} from 1 to 8000. Defaults to the size set in memory settings. ${UNCOUNTED} ${RETRY}` },
        asOf: {
          oneOf: [
            { type: 'string' },
            {
              type: 'object',
              properties: {
                validAt: { type: 'string' },
                recordedAt: { type: 'string' },
              },
            },
          ],
        },
        withGaps: { type: 'boolean' },
      },
    })
    expect(tools[1]?.output.schema.properties).toHaveProperty('source')
    expect(tools[1]?.output.schema.properties).toHaveProperty('retainReceipt')
    expect(tools[2]?.output.schema.properties?.status?.enum).toEqual(['pending', 'already-pending', 'archived', 'forgotten'])
    expect(tools[2]?.output.schema.properties).toHaveProperty('deletionReceipt')
    expect(tools[3]?.output.schema.properties).toHaveProperty('promoted')
    await ctx.fiber.dispose()
    expect(NAMES.map(name => registry.get(name, scope))).toEqual([undefined, undefined, undefined, undefined])
  })

  it('states configured recall sizes in the limit description', async () => {
    const { ctx, agent } = await setup([], { defaultRecallLimit: 2, maxRecallLimit: 4 })
    expect(ctx.tools.get('memory_recall', scopeOf(agent.ctx))?.parameters).toMatchObject({
      properties: { limit: { description: `${CANDIDATES} from 1 to 4. Defaults to 2.` } },
    })
  })

  it('rejects a default recall limit above the maximum and registers nothing', async () => {
    await expect(setup([], { defaultRecallLimit: 9, maxRecallLimit: 5 })).rejects.toThrow('defaultRecallLimit (9) exceeds maxRecallLimit (5)')
  })

  it('rejects a default token budget above the maximum and registers nothing', async () => {
    await expect(setup([], { defaultTokenBudget: 9, maxTokenBudget: 5 })).rejects.toThrow('defaultTokenBudget (9) exceeds maxTokenBudget (5)')
  })

  it('exposes the failure code of an inconsistent configuration', () => {
    const ctx = new Context()
    expect(() => {
      ToolMemory.apply(ctx, {
        defaultRecallLimit: 9, maxRecallLimit: 5, maxTextChars: 1, maxEntities: 1,
        defaultTokenBudget: 1, maxTokenBudget: 1, trustedResultTools: [],
        retainConversationTurns: true, recallIntoPrompt: true, memoryRecallBudgetMs: 15_000,
      })
    }).toThrow(expect.objectContaining({ code: 'MEMORY_TOOL_INVALID_CONFIG' }))
  })
})
