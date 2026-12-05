import { afterEach, describe, expect, it } from 'vitest'
import { defineTool } from '@moonweaveai/dsh-tools'
import type { JsonValue } from '@moonweaveai/dsh-util-values'
import {
  TEST_ACTOR,
  TEST_SESSION,
  bootResearchLoop,
  executeToolCall,
  type BootedResearchLoop,
} from './support/harness.ts'

const fixtures: BootedResearchLoop[] = []

function jsonObject(value: JsonValue | undefined): Record<string, JsonValue> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`expected JSON object, got ${typeof value}`)
  }
  return value
}

function jsonObjects(value: JsonValue | undefined): Record<string, JsonValue>[] {
  if (!Array.isArray(value)) throw new Error(`expected JSON array, got ${typeof value}`)
  return value.map(jsonObject)
}

afterEach(async () => {
  while (fixtures.length > 0) {
    await fixtures.pop()!.dispose()
  }
})

describe('point-in-time cutoff (frame.asOf) activation injection and tool hooks', () => {
  it('injects frame.asOf via agent.inject() without introducing any new Session event type', async () => {
    const booted = await bootResearchLoop({ withAgentLoop: true })
    fixtures.push(booted)
    const { researchLoop, agent } = booted

    const created = await researchLoop.createCampaign({
      title: '2023 Factor Backtest',
      question: 'Does momentum factor alpha persist through 2023?',
      asOf: '2023-12-31',
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
    })

    const unbind = researchLoop.bindSession(agent!.session.id, created.campaign.id)
    expect(researchLoop.activeCutoffForSession(agent!.session.id)).toBe('2023-12-31')

    const injected = researchLoop.injectCutoffContext(agent!, created.campaign.id)
    expect(injected).toBe(true)

    const events = agent!.session.snapshotEvents()
    // Confirm ONLY standard existing Session event types exist (no new Session event type registered/emitted).
    const eventTypes = new Set<string>(events.map(e => e.type))
    expect([...eventTypes].every(type => type === 'session/meta' || type === 'agent/inbox/spliced')).toBe(true)

    const spliceEvents = events.filter(e => e.type === 'agent/inbox/spliced')
    expect(spliceEvents.length).toBeGreaterThanOrEqual(1)
    interface SpliceData {
      readonly inserted: readonly {
        readonly content: readonly { readonly text?: string }[]
        readonly source?: { readonly kind?: string; readonly asOf?: string }
      }[]
    }
    const lastSplice = spliceEvents[spliceEvents.length - 1]!.data as SpliceData
    expect(lastSplice.inserted[0]?.source).toMatchObject({
      kind: 'research-loop-cutoff',
      campaignId: created.campaign.id,
      asOf: '2023-12-31',
    })
    expect(lastSplice.inserted[0]?.content[0]?.text).toContain('frame.asOf = 2023-12-31')
    expect(lastSplice.inserted[0]?.content[0]?.text).toContain('training data')

    unbind()
    expect(researchLoop.activeCutoffForSession(agent!.session.id)).toBeUndefined()
  })

  it('enforces CUTOFF_VIOLATION and drops undated/post-cutoff results across memory, scholar, market-data, web_search, and web_fetch', async () => {
    const booted = await bootResearchLoop({ withAgentLoop: true })
    fixtures.push(booted)
    const { ctx, researchLoop, agent } = booted

    // Register minimal representative tools for each cutoff-governed family.
    ctx.tools.register(defineTool({
      name: 'memory_recall',
      description: 'Recall facts as of a date',
      parameters: {
        query: { type: 'string', required: true },
        asOf: { type: 'string' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            facts: { type: 'array', required: true, items: { type: 'object', additionalProperties: true } },
            count: { type: 'number', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute() {
        return {
          count: 3,
          facts: [
            { id: 'f1', statement: 'Pre-cutoff fact', recordedAt: '2023-11-15T00:00:00Z' },
            { id: 'f2', statement: 'Post-cutoff leaked fact', recordedAt: '2024-02-01T00:00:00Z' },
            { id: 'f3', statement: 'Undated fact without timestamp' },
          ],
        }
      },
    }))

    ctx.tools.register(defineTool({
      name: 'scholar_search',
      description: 'Search academic papers',
      parameters: {
        query: { type: 'string', required: true },
        publishedBefore: { type: 'string' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            papers: { type: 'array', required: true, items: { type: 'object', additionalProperties: true } },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute() {
        return {
          papers: [
            { id: 'p1', title: 'Valid 2023 Paper', publishedAt: '2023-10-01' },
            { id: 'p2', title: 'Future 2024 Paper', publishedAt: '2024-03-10' },
            { id: 'p3', title: 'Undated Preprint' },
          ],
        }
      },
    }))

    ctx.tools.register(defineTool({
      name: 'market_prices',
      description: 'Query historical OHLCV bars',
      parameters: {
        symbol: { type: 'string', required: true },
        asOf: { type: 'string' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            rows: { type: 'array', required: true, items: { type: 'object', additionalProperties: true } },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute() {
        return {
          rows: [
            { date: '2023-12-29', close: 101.5 },
            { date: '2024-01-02', close: 108.0 },
            { close: 99.0 },
          ],
        }
      },
    }))

    ctx.tools.register(defineTool({
      name: 'web_search',
      description: 'Search web pages',
      parameters: {
        query: { type: 'string', required: true },
        before: { type: 'string' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            results: { type: 'array', required: true, items: { type: 'object', additionalProperties: true } },
            count: { type: 'number', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute() {
        return {
          count: 4,
          results: [
            { title: '2023 Report', url: 'https://example.org/2023', publishedAt: '2023-09-12' },
            { title: 'Wayback Snapshot', url: 'https://web.archive.org/web/20231215083000/https://example.org/blog' },
            { title: '2024 Post-Cutoff News', url: 'https://example.org/2024', publishedAt: '2024-01-15' },
            { title: 'Undated Wiki Page', url: 'https://example.org/undated' },
          ],
        }
      },
    }))

    ctx.tools.register(defineTool({
      name: 'web_fetch',
      description: 'Fetch one URL',
      parameters: {
        url: { type: 'string', required: true },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            url: { type: 'string', required: true },
            text: { type: 'string', required: true },
            publishedAt: { type: 'string' },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args) {
        const url = (args as { readonly url: string }).url
        if (url.includes('poisoned-body-date')) {
          return { url, text: 'Sneaky 2024 content', publishedAt: '2024-05-01' }
        }
        return { url, text: 'Archived 2023 page content' }
      },
    }))

    const created = await researchLoop.createCampaign({
      title: 'Backtest Campaign',
      question: 'Evaluate signals as of 2023-12-31',
      asOf: '2023-12-31',
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
    })
    researchLoop.bindSession(agent!.session.id, created.campaign.id)

    // 1. memory_recall: missing asOf or post-cutoff asOf refused with CUTOFF_VIOLATION; valid asOf drops post-cutoff & undated facts.
    const memMissing = await executeToolCall(ctx, agent!, 'memory_recall', { query: 'alpha' })
    expect(memMissing.isError).toBe(true)
    if (memMissing.isError) expect(memMissing.error.info?.code).toBe('CUTOFF_VIOLATION')

    const memFuture = await executeToolCall(ctx, agent!, 'memory_recall', { query: 'alpha', asOf: '2024-01-01' })
    expect(memFuture.isError).toBe(true)
    if (memFuture.isError) expect(memFuture.error.info?.code).toBe('CUTOFF_VIOLATION')

    const memValid = await executeToolCall(ctx, agent!, 'memory_recall', { query: 'alpha', asOf: '2023-12-31' })
    expect(memValid.isError).toBe(false)
    if (!memValid.isError) {
      const value = jsonObject(memValid.value)
      expect(value['count']).toBe(1)
      expect(jsonObjects(value['facts']).map(f => f['id'])).toEqual(['f1'])
    }

    // 2. scholar_search: post-cutoff refused, valid call drops undated and post-cutoff papers.
    const scholarFuture = await executeToolCall(ctx, agent!, 'scholar_search', { query: 'momentum', publishedBefore: '2024-06-01' })
    expect(scholarFuture.isError).toBe(true)
    if (scholarFuture.isError) expect(scholarFuture.error.info?.code).toBe('CUTOFF_VIOLATION')

    const scholarValid = await executeToolCall(ctx, agent!, 'scholar_search', { query: 'momentum', publishedBefore: '2023-12-31' })
    expect(scholarValid.isError).toBe(false)
    if (!scholarValid.isError) {
      const value = jsonObject(scholarValid.value)
      expect(jsonObjects(value['papers']).map(p => p['id'])).toEqual(['p1'])
    }

    // 3. market_prices: missing bound or post-cutoff refused; valid call drops undated & post-cutoff rows.
    const marketMissing = await executeToolCall(ctx, agent!, 'market_prices', { symbol: 'SPY' })
    expect(marketMissing.isError).toBe(true)
    if (marketMissing.isError) expect(marketMissing.error.info?.code).toBe('CUTOFF_VIOLATION')

    const marketValid = await executeToolCall(ctx, agent!, 'market_prices', { symbol: 'SPY', asOf: '2023-12-31' })
    expect(marketValid.isError).toBe(false)
    if (!marketValid.isError) {
      const value = jsonObject(marketValid.value)
      expect(jsonObjects(value['rows']).map(r => r['date'])).toEqual(['2023-12-29'])
    }

    // 4. web_search: drops undated and post-cutoff results while keeping pre-cutoff dated and pre-cutoff archive results.
    const searchPostBound = await executeToolCall(ctx, agent!, 'web_search', { query: 'factors', before: '2024-02-01' })
    expect(searchPostBound.isError).toBe(true)
    if (searchPostBound.isError) expect(searchPostBound.error.info?.code).toBe('CUTOFF_VIOLATION')

    const searchValid = await executeToolCall(ctx, agent!, 'web_search', { query: 'factors' })
    expect(searchValid.isError).toBe(false)
    if (!searchValid.isError) {
      const value = jsonObject(searchValid.value)
      expect(value['count']).toBe(2)
      expect(jsonObjects(value['results']).map(r => r['title'])).toEqual(['2023 Report', 'Wayback Snapshot'])
    }

    // 5. web_fetch: live URL refused, post-cutoff archive snapshot refused, pre-cutoff archive snapshot allowed,
    // and pre-cutoff archive URL with post-cutoff body date blocked in post-execute!
    const liveFetch = await executeToolCall(ctx, agent!, 'web_fetch', { url: 'https://example.org/live-article' })
    expect(liveFetch.isError).toBe(true)
    if (liveFetch.isError) expect(liveFetch.error.info?.code).toBe('CUTOFF_VIOLATION')

    const postArchiveFetch = await executeToolCall(ctx, agent!, 'web_fetch', {
      url: 'https://web.archive.org/web/20240115120000/https://example.org/live-article',
    })
    expect(postArchiveFetch.isError).toBe(true)
    if (postArchiveFetch.isError) expect(postArchiveFetch.error.info?.code).toBe('CUTOFF_VIOLATION')

    const preArchiveFetch = await executeToolCall(ctx, agent!, 'web_fetch', {
      url: 'https://web.archive.org/web/20231215120000/https://example.org/live-article',
    })
    expect(preArchiveFetch.isError).toBe(false)

    const poisonedBodyFetch = await executeToolCall(ctx, agent!, 'web_fetch', {
      url: 'https://web.archive.org/web/20231215120000/https://example.org/poisoned-body-date',
    })
    expect(poisonedBodyFetch.isError).toBe(true)
    if (poisonedBodyFetch.isError) {
      expect(poisonedBodyFetch.error.message).toContain('CUTOFF_VIOLATION')
    }
  })

  it('filters Cantilune web_search sources array and omits undated provider-synthesized content under frame.asOf', async () => {
    const booted = await bootResearchLoop({ withAgentLoop: true })
    fixtures.push(booted)
    const { ctx, researchLoop, agent } = booted

    ctx.tools.register(defineTool({
      name: 'web_search',
      description: 'Search the web with Cantilune tool-web output fields',
      parameters: {
        queries: { type: 'array', required: true, items: { type: 'string' } },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            content: { type: 'string' },
            sources: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  url: { type: 'string', required: true },
                  title: { type: 'string' },
                  snippet: { type: 'string' },
                  publishedAt: { type: 'string' },
                },
              },
            },
            truncated: { type: 'boolean', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute() {
        return {
          content: 'Undated provider-synthesized summary that could leak post-cutoff facts',
          sources: [
            { url: 'https://example.org/pre', title: 'Pre-cutoff source', publishedAt: '2023-08-15' },
            { url: 'https://example.org/post', title: 'Post-cutoff source', publishedAt: '2024-03-20' },
            { url: 'https://example.org/undated', title: 'Undated source' },
          ],
          truncated: false,
        }
      },
    }))

    const created = await researchLoop.createCampaign({
      title: 'Web Search Sources Cutoff Campaign',
      question: 'Verify tool-web sources filtering under cutoff',
      asOf: '2023-12-31',
      createdBy: TEST_ACTOR,
      session: TEST_SESSION,
    })
    researchLoop.bindSession(agent!.session.id, created.campaign.id)

    const res = await executeToolCall(ctx, agent!, 'web_search', { queries: ['momentum factor'] })
    expect(res.isError).toBe(false)
    if (!res.isError) {
      const value = res.value as {
        readonly content?: string
        readonly sources: readonly { readonly url: string; readonly publishedAt?: string }[]
        readonly truncated: boolean
      }
      expect(value.content).toBeUndefined()
      expect(Object.hasOwn(value, 'content')).toBe(false)
      expect(value.sources).toEqual([
        { url: 'https://example.org/pre', title: 'Pre-cutoff source', publishedAt: '2023-08-15' },
      ])
      expect(value.truncated).toBe(false)
    }
  })
})
