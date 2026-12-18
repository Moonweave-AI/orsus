/** Zero-dependency Mnemosyne-OS Memory MCP Bridge unit tests. */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import {
  FactId,
  MemoryService,
  defaultScopeForResident,
  type CompileOptions,
  type CompileQuery,
  type ConsolidationOptions,
  type ConsolidationReport,
  type ConsolidationWindow,
  type MemoryBundle,
  type MemoryEpisode,
  type MemoryFact,
  type MemoryItem,
  type MemoryListQuery,
  type MemoryPage,
  type MemoryReconciliationOutcome,
  type MemoryWrite,
  type RecallQuery,
  type ResidentId,
} from '@moonweaveai/orsus-experimental-memory'
import { createMemoryMcpServer } from '../src/index.ts'

class MockMcpMemory extends MemoryService {
  readonly facts = new Map<FactId, MemoryFact>()
  readonly clientIds: string[] = []
  private seq = 0

  override async recall(query: RecallQuery): Promise<readonly MemoryItem[]> {
    this.clientIds.push(query.clientId ?? 'orsus')
    const needle = query.text.toLowerCase()
    return [...this.facts.values()]
      .filter(f => f.paused !== true && f.statement.toLowerCase().includes(needle))
      .slice(0, query.limit)
      .map(f => ({ ...f, score: 0.9, untrustedMarker: f.trust === 'untrusted' }))
  }

  override async compile(query: CompileQuery, options: CompileOptions): Promise<MemoryBundle> {
    const items = await this.recall({ ...query, limit: query.limit })
    return {
      facts: items,
      episodes: [],
      procedures: [],
      contradictions: [],
      trustFloor: 'internal',
      tokens: items.length * 10,
      omitted: 0,
      trace: {
        query: query.text,
        scopesSearched: query.scopes ?? [defaultScopeForResident(query.resident)],
        seedEntities: [],
        pprHops: 0,
        candidatesEvaluated: items.length,
        scoreBreakdown: [],
        contradictionsDetected: 0,
        tokenBudgetUsed: items.length * 10,
        tokenBudgetMax: options.tokenBudget,
        durationMs: 1,
      },
    }
  }

  override async remember(write: MemoryWrite): Promise<FactId> {
    const id = FactId(`mcp-fact-${++this.seq}`)
    this.facts.set(id, {
      id,
      statement: write.statement,
      entities: [...write.entities],
      scope: write.scope ?? defaultScopeForResident(write.resident),
      kind: write.kind ?? 'fact',
      pinned: write.pinned === true,
      paused: false,
      accessCount: 0,
      validFrom: write.validFrom,
      source: write.source,
      trust: write.trust,
    })
    return id
  }

  override async recordFact(write: MemoryWrite): Promise<MemoryReconciliationOutcome> {
    this.clientIds.push(write.clientId ?? 'orsus')
    const id = await this.remember(write)
    return { operation: 'ADD', factId: id }
  }

  override async pauseFact(_resident: ResidentId, fact: FactId, paused: boolean, clientId?: string): Promise<void> {
    this.clientIds.push(clientId ?? 'orsus')
    const existing = this.facts.get(fact)
    if (existing !== undefined) {
      this.facts.set(fact, { ...existing, paused })
    }
  }

  override async listFacts(query: MemoryListQuery): Promise<MemoryPage<MemoryFact>> {
    const items = [...this.facts.values()].filter(f => query.includePaused !== false || f.paused !== true)
    return { items: items.slice(0, query.limit) }
  }

  override async invalidate(): Promise<void> {}
  override async correctFact(): Promise<void> {}
  override async consolidate(
    resident: ResidentId,
    window: ConsolidationWindow,
    _options?: ConsolidationOptions,
  ): Promise<ConsolidationReport> {
    return { resident, window, merged: 0, invalidated: [], decayed: 0 }
  }
  override async listCurrent(): Promise<MemoryPage<MemoryFact>> { return { items: [] } }
  override async recordEpisode(_episode: MemoryEpisode): Promise<void> {}
}

describe('createMemoryMcpServer', () => {
  it('keeps MCP callers within the configured identity and workspace grants', async () => {
    const ctx = new Context()
    try {
      const memory = new MockMcpMemory(ctx)
      const server = createMemoryMcpServer({
        memory, defaultScope: { spaceId: 'work', principalId: 'member', layers: ['project', 'space'] },
      })
      const write = vi.spyOn(memory, 'recordFact')
      const search = vi.spyOn(memory, 'recall')
      const list = vi.spyOn(memory, 'listFacts')
      const correct = vi.spyOn(memory, 'correctFact')
      const consolidate = vi.spyOn(memory, 'consolidate')
      for (const [name, args] of [
        ['search_memory', { query: 'runbook', residentId: 'foreign' }],
        ['search_memory', { query: 'runbook', layers: ['global'] }],
        ['search_memory', { query: 'runbook', layers: ['typo'] }],
        ['list_memories', { spaceId: 'other' }],
        ['list_memories', { layer: 'global' }],
        ['add_memory', { statement: 'runbook', layer: 'project', scopeId: 'other' }],
        ['add_memory', { statement: 'runbook', layer: 'project', trust: 'verified' }],
        ['add_memory', { statement: 'runbook', layer: 'agent' }],
        ['add_memory', { statement: 'runbook', layer: 'typo' }],
        ['forget_memory', { factId: 'private', principalId: 'other' }],
        ['consolidate_memory', { layer: 'project', promoteToLayer: 'global' }],
      ] as const) {
        expect((await server.callTool(name, args)).isError, name).toBe(true)
      }
      for (const spy of [write, search, list, correct, consolidate]) expect(spy).not.toHaveBeenCalled()
    } finally { await ctx.fiber.dispose() }
  })

  it('narrows configured MCP layers, writes to bound projects and spaces, and archives with scoped access', async () => {
    const ctx = new Context()
    try {
      const memory = new MockMcpMemory(ctx)
      const server = createMemoryMcpServer({
        memory, defaultScope: {
          spaceId: 'work', projectId: 'project-1', sessionId: 'one', extraSessionIds: ['two'],
          residentId: 'alice', extraResidentIds: ['bob'], layers: ['project', 'session', 'space', 'agent'],
        },
      })
      const result = await server.callTool('search_memory', { query: 'runbook', layers: ['agent', 'session', 'global'] })
      expect(result.structuredContent?.['scopesSearched']).toEqual([
        { layer: 'session', id: 'one' }, { layer: 'session', id: 'two' },
        { layer: 'agent', id: 'alice' }, { layer: 'agent', id: 'bob' },
      ])
      const correct = vi.spyOn(memory, 'correctFact')
      for (const scope of [{ layer: 'project', id: 'project-1' }, { layer: 'space', id: 'work' }]) {
        const added = await server.callTool('add_memory', {
          statement: 'runbook', layer: scope.layer, scopeId: scope.id, spaceId: 'work', projectId: 'project-1',
        })
        expect(added.structuredContent).toMatchObject({ scope })
        const factId = added.structuredContent?.['factId']
        expect((await server.callTool('forget_memory', { factId })).isError).toBeUndefined()
        expect(correct).toHaveBeenLastCalledWith('alice', factId, expect.any(Date), expect.any(String), expect.any(Object),
          expect.arrayContaining([scope]))
      }
    } finally { await ctx.fiber.dispose() }
  })

  it('passes the resolved read scopes to fact history instead of granting access by opaque id', async () => {
    const ctx = new Context()
    try {
      const memory = new MockMcpMemory(ctx)
      const history = vi.spyOn(memory, 'getFactHistory')
      const server = createMemoryMcpServer({ memory, defaultScope: { spaceId: 'space-mcp', principalId: 'user-1' } })
      await server.callTool('get_fact_history', { factId: 'private-id' })
      expect(history).toHaveBeenCalledWith('space:space-mcp', 'private-id', expect.arrayContaining([
        { layer: 'project', id: 'space-mcp' }, { layer: 'space', id: 'space-mcp' },
      ]))
      expect(history.mock.calls[0]?.[2]?.some(scope => scope.layer === 'agent')).toBe(false)
    } finally { await ctx.fiber.dispose() }
  })

  it('uses the authorized compile receipt and source excerpts in trace while search returns facts', async () => {
    const ctx = new Context()
    try {
      const memory = new MockMcpMemory(ctx)
      const readerReceipt = {
        contextPackId: 'pack-a', queryId: 'query-a', recordedTimeCutoff: '2026-02-05T00:00:00.000Z',
        presentedIds: ['L0:passage:v1'], renderedHash: 'fixture-context-digest',
      }
      const sourceEvidence = [{
        memoryVersionId: 'L0:passage:v1', ref: 'source-1', observationId: 'obs-a',
        scope: { layer: 'project', id: 'work' }, text: 'Tool reported 12.', start: 0, end: 17,
        sourceContentHash: 'fixture-observation-digest', offsetUnit: 'unicode_code_point',
        renderedStart: 32, renderedEnd: 49, excerptHash: 'fixture-excerpt-digest',
      }] as const
      const context = '<memory_data>Tool reported 12.</memory_data>'
      const compile = vi.spyOn(memory, 'compile').mockResolvedValue({
        facts: [], episodes: [], contradictions: [], trustFloor: 'untrusted', tokens: 27, omitted: 0,
        renderedContext: context, sourceEvidence, readerReceipt,
      })
      const server = createMemoryMcpServer({ memory, defaultScope: { spaceId: 'work', principalId: 'member' } })
      const trace = await server.callTool('trace_memory', {
        query: 'reported reading', asOf: '2026-02-01T10:00:00.000Z', recordedBy: readerReceipt.recordedTimeCutoff,
      })
      expect(trace.structuredContent).toMatchObject({ context, sourceEvidence, readerReceipt })
      expect(trace.content).toEqual([{ type: 'text', text: context }])
      expect(compile.mock.calls[0]?.[1]).toMatchObject({
        asOf: new Date('2026-02-01T10:00:00.000Z'), recordedBy: new Date(readerReceipt.recordedTimeCutoff),
      })
      const facts = await server.callTool('search_memory', { query: 'reported reading' })
      expect(facts.structuredContent).toMatchObject({ count: 0, items: [] })
      expect(facts.structuredContent).not.toHaveProperty('sourceEvidence')
      const foreign = await server.callTool('trace_memory', { query: 'reported reading', projectId: 'unbound' })
      expect(foreign.isError).toBe(true)
      expect(compile).toHaveBeenCalledTimes(1)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('exposes all nine MCP tools and threads clientId=mcp across add, search, list, pause, and trace', async () => {
    const ctx = new Context()
    const memory = new MockMcpMemory(ctx)
    const server = createMemoryMcpServer({
      memory,
      defaultScope: { spaceId: 'space-mcp', principalId: 'user-1' },
      now: () => new Date('2026-12-01T00:00:00.000Z'),
    })

    expect(server.listTools().map(tool => tool.name)).toEqual([
      'search_memory',
      'add_memory',
      'list_memories',
      'pause_memory',
      'trace_memory',
      'forget_memory',
      'consolidate_memory',
      'get_entity',
      'get_fact_history',
    ])

    const init = await server.handleJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' })
    expect(init.error).toBeUndefined()
    expect(init.result).toMatchObject({ serverInfo: { name: 'orsus-memory-mcp' } })

    const listRpc = await server.handleJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    expect((listRpc.result as { tools: unknown[] }).tools).toHaveLength(9)

    const added = await server.handleJsonRpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'add_memory',
        arguments: {
          statement: 'MCP bridge persists PostgreSQL failover runbook.',
          layer: 'project',
          entities: ['PostgreSQL'],
        },
      },
    })
    const addPayload = (added.result as { structuredContent: { factId: string; operation: string; clientId: string } }).structuredContent
    expect(addPayload.operation).toBe('ADD')
    expect(addPayload.clientId).toBe('mcp')

    const searched = await server.callTool('search_memory', { query: 'PostgreSQL' })
    expect(searched.isError).toBeUndefined()
    expect(searched.structuredContent).toMatchObject({ count: 1, clientId: 'mcp' })

    const paused = await server.callTool('pause_memory', { factId: addPayload.factId, paused: true })
    expect(paused.structuredContent).toMatchObject({ ok: true, paused: true, clientId: 'mcp' })

    const afterPauseSearch = await server.callTool('search_memory', { query: 'PostgreSQL' })
    expect(afterPauseSearch.structuredContent).toMatchObject({ count: 0 })

    const listed = await server.callTool('list_memories', { includePaused: true })
    expect(listed.structuredContent).toMatchObject({ count: 1 })

    await server.callTool('pause_memory', { factId: addPayload.factId, paused: false })
    const traced = await server.callTool('trace_memory', { query: 'PostgreSQL', tokenBudget: 800 })
    expect(traced.structuredContent).toMatchObject({ compiledFactsCount: 1, clientId: 'mcp' })

    expect(memory.clientIds.every(id => id === 'mcp')).toBe(true)
    expect(memory.clientIds.length).toBeGreaterThanOrEqual(5)

    vi.restoreAllMocks()
    await ctx.fiber.dispose()
  })
})
