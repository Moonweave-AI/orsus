// @vitest-environment jsdom
/** Interactive Client UI tests for the redesigned production Memory Workspace and MemoryGraphView. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { brandString } from '@moonweaveai/orsus-brand'
import type {
  KnowledgeAnswer,
  MemoryExplorerBatchRequest,
  MemoryExplorerExportRequest,
  MemoryExplorerListRequest,
  MemoryExplorerSetClientAclRequest,
  MemoryExplorerSnapshot,
  MemoryExplorerUpdateEntityRequest,
} from '../src/types.ts'
import { MemoryExplorer } from '../src/client/MemoryExplorer.tsx'
import { MemoryGraphView } from '../src/client/MemoryGraphView.tsx'
import { en, type KnowledgeKey } from '../src/client/locales.ts'
import type { KnowledgePort } from '../src/client/port.ts'
import type { KnowledgeTranslate } from '../src/client/QuestionMode.tsx'

afterEach(() => { cleanup() })

const t = ((key: KnowledgeKey, params?: Record<string, unknown>) => {
  const template = en[key]
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params[name]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  })
}) as KnowledgeTranslate

const spaceId = brandString<KnowledgeAnswer['spaceId']>('space-1')

const sampleSnapshot: MemoryExplorerSnapshot = {
  spaceId,
  facts: [
    {
      id: 'fact-1',
      statement: 'Project Atlas deploys on PostgreSQL 16.',
      entities: ['Atlas', 'PostgreSQL 16'],
      entity: 'Atlas',
      predicate: 'database',
      scopeLayer: 'project',
      scopeId: 'space-1',
      kind: 'fact',
      trust: 'internal',
      pinned: false,
      accessCount: 4,
      validFrom: '2026-11-01T08:00:00.000Z',
      sourceSessionId: 'page:doc-arch',
      sourceSeq: 0,
    },
    {
      id: 'fact-personal',
      statement: 'User prefers concise bilingual release summaries.',
      entities: ['User'],
      scopeLayer: 'global',
      scopeId: 'default',
      kind: 'preference',
      trust: 'verified',
      pinned: true,
      accessCount: 6,
      validFrom: '2026-11-02T08:00:00.000Z',
      sourceSessionId: 'ses-1',
      sourceTitle: 'Release planning',
      sourceSeq: 2,
    },
    {
      id: 'fact-archived',
      statement: 'Project Atlas deploys on MySQL 8.',
      entities: ['Atlas', 'MySQL 8'],
      entity: 'Atlas',
      predicate: 'database',
      scopeLayer: 'project',
      scopeId: 'space-1',
      kind: 'fact',
      trust: 'internal',
      pinned: false,
      accessCount: 1,
      validFrom: '2026-10-01T08:00:00.000Z',
      invalidAt: '2026-11-01T08:00:00.000Z',
      archivedAt: '2026-11-01T08:00:00.000Z',
      sourceSessionId: 'ses-0',
      sourceSeq: 1,
    },
  ],
  archivedHistory: [
    {
      id: 'fact-archived',
      statement: 'Project Atlas deploys on MySQL 8.',
      entities: ['Atlas', 'MySQL 8'],
      entity: 'Atlas',
      predicate: 'database',
      scopeLayer: 'project',
      scopeId: 'space-1',
      kind: 'fact',
      trust: 'internal',
      pinned: false,
      accessCount: 1,
      validFrom: '2026-10-01T08:00:00.000Z',
      invalidAt: '2026-11-01T08:00:00.000Z',
      archivedAt: '2026-11-01T08:00:00.000Z',
      sourceSessionId: 'ses-0',
      sourceSeq: 1,
    },
  ],
  episodes: [
    {
      id: 'ep-doc',
      sessionId: 'page:doc-arch',
      fromSeq: 0,
      toSeq: 0,
      summary: '[文档] Atlas Architecture — Migrated transactional storage to PostgreSQL 16.',
      trust: 'internal',
      recordedAt: '2026-11-01T09:30:00.000Z',
    },
    {
      id: 'ep-session',
      sessionId: 'ses-1',
      sourceTitle: 'Release planning',
      fromSeq: 1,
      toSeq: 6,
      summary: '[会话] Discussed release summary formatting preferences.',
      trust: 'internal',
      recordedAt: '2026-11-02T09:30:00.000Z',
    },
  ],
  procedures: [],
  edges: [
    {
      id: 'edge-old',
      scopeLayer: 'project',
      scopeId: 'space-1',
      sourceEntity: 'Atlas',
      relation: 'uses_db',
      targetEntity: 'MySQL 8',
      factId: 'fact-archived',
      weight: 1,
      validFrom: '2026-10-01T00:00:00.000Z',
      recordedAt: '2026-10-01T00:00:00.000Z',
      invalidatedAt: '2026-11-01T08:00:00.000Z',
      supersededByEdgeId: 'edge-new',
    },
    {
      id: 'edge-new',
      scopeLayer: 'project',
      scopeId: 'space-1',
      sourceEntity: 'Atlas',
      relation: 'uses_db',
      targetEntity: 'PostgreSQL 16',
      factId: 'fact-1',
      weight: 1,
      validFrom: '2026-11-01T08:00:00.000Z',
      recordedAt: '2026-11-01T08:00:00.000Z',
    },
  ],
  contradictions: [],
  consolidationRuns: [],
  governanceQueue: [
    {
      id: 'gov-1',
      kind: 'protected-update',
      status: 'pending',
      entity: 'Atlas',
      predicate: 'database',
      existingStatement: 'Project Atlas deploys on PostgreSQL 16.',
      candidateStatement: 'Project Atlas deploys on PostgreSQL 17.',
      reason: 'Protected fact conflict',
      createdAt: '2026-11-03T08:00:00.000Z',
    },
  ],
  communities: [
    {
      id: 'community-1-atlas',
      label: 'Atlas · PostgreSQL 16',
      summary: '2 entities connected via uses_db.',
      colorIndex: 0,
      memberEntities: ['Atlas', 'PostgreSQL 16'],
      factCount: 1,
      activeEdgeCount: 1,
    },
  ],
  entitySummaries: [
    {
      entityName: 'Atlas',
      entityType: 'project',
      summary: 'Core workspace platform running on PostgreSQL 16.',
      mentionCount: 5,
      updatedAt: '2026-11-02T08:00:00.000Z',
    },
    {
      entityName: 'PostgreSQL 16',
      entityType: 'technology',
      summary: 'Primary transactional database for Project Atlas.',
      mentionCount: 3,
      updatedAt: '2026-11-01T08:00:00.000Z',
    },
  ],
  clientAcls: [
    {
      clientId: 'cursor',
      paused: false,
      canRead: true,
      canWrite: true,
      updatedAt: '2026-11-02T08:00:00.000Z',
    },
  ],
}

function makePort(overrides: Partial<KnowledgePort> = {}): KnowledgePort {
  return {
    ask: vi.fn(async () => ({ ok: true as const, value: { spaceId, threadId: 't1', question: '', answer: '', citations: [] } })),
    saveAsPage: vi.fn(async () => ({ ok: true as const, value: { pageId: 'p1' } })),
    makeTask: vi.fn(async () => ({ ok: true as const, value: { pageId: 'p2' } })),
    listMemories: vi.fn(async () => ({ ok: true as const, value: sampleSnapshot })),
    createMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-created' } })),
    updateMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1-v2' } })),
    verifyMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1-ver' } })),
    pinMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    pauseMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    resolveGovernance: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    forgetMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    restoreMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-restored' } })),
    resolveContradiction: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    consolidateMemories: vi.fn(async () => ({
      ok: true as const,
      value: { promoted: 0, merged: 1, invalidatedCount: 0, decayed: 0, contradictions: [], summary: 'Merged 1' },
    })),
    getFactHistory: vi.fn(async () => ({
      ok: true as const,
      value: {
        factId: 'fact-1',
        versions: [sampleSnapshot.facts[0]!, sampleSnapshot.facts[2]!],
        lifecycleEvents: [],
      },
    })),
    batchMutateMemories: vi.fn(async (req: MemoryExplorerBatchRequest) => ({
      ok: true as const,
      value: { succeeded: [...req.factIds], failed: [] },
    })),
    createEdge: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, edgeId: 'edge-new-2' } })),
    invalidateEdge: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, edgeId: 'edge-new' } })),
    updateEntityProfile: vi.fn(async (req: MemoryExplorerUpdateEntityRequest) => ({
      ok: true as const,
      value: {
        entityName: req.entityName,
        entityType: req.entityType ?? 'project',
        summary: req.summary ?? '',
        mentionCount: 5,
        updatedAt: '2026-11-05T00:00:00.000Z',
      },
    })),
    mergeEntities: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, updatedReferences: 2 } })),
    triggerBackfill: vi.fn(async () => ({
      ok: true as const,
      value: { processedSources: 4, ingestedFacts: 2, ingestedEdges: 1, ingestedEpisodes: 1, updatedEntities: 2, skippedWatermarks: 0 },
    })),
    exportMemories: vi.fn(async (req: MemoryExplorerExportRequest) => ({
      ok: true as const,
      value: { format: req.format, filename: 'export.json', content: '{}', factCount: 2, edgeCount: 1 },
    })),
    setClientAcl: vi.fn(async (req: MemoryExplorerSetClientAclRequest) => ({
      ok: true as const,
      value: {
        clientId: req.clientId,
        paused: req.paused ?? false,
        canRead: req.canRead ?? true,
        canWrite: req.canWrite ?? true,
        updatedAt: '2026-11-05T00:00:00.000Z',
      },
    })),
    traceRecall: vi.fn(async () => ({
      ok: true as const,
      value: {
        query: 'Which database does Atlas use?',
        answer: 'Project Atlas deploys on PostgreSQL 16.',
        scopesSearched: [{ layer: 'project' as const, id: 'space-1' }],
        seedEntities: ['Atlas'],
        pprHops: 1,
        pprPaths: [{ entities: ['Atlas', 'PostgreSQL 16'], hops: 1, score: 0.42 }],
        candidatesEvaluated: 2,
        scoreBreakdown: [
          {
            factId: 'fact-1',
            statement: 'Project Atlas deploys on PostgreSQL 16.',
            scopeLayer: 'project' as const,
            scopeId: 'space-1',
            trust: 'internal' as const,
            ppr: 0.42,
            fts: 0.9,
            vector: 0.85,
            recency: 0.95,
            entityBonus: 1,
            trustWeight: 1,
            total: 1.9,
            packed: true,
          },
        ],
        contradictions: [],
        tokenBudgetUsed: 16,
        tokenBudgetMax: 1200,
        layerTokenUsage: { project: 16 },
        durationMs: 2.1,
        compiledFactsCount: 1,
        compiledEpisodesCount: 0,
        compiledProceduresCount: 0,
        recentConsolidations: [],
      },
    })),
    ...overrides,
  }
}

describe('Redesigned Production MemoryExplorer & MemoryGraphView', () => {
  it('searches authorized memories beyond the first loaded page', async () => {
    const corpus = Array.from({ length: 1000 }, (_, index) => ({
      ...sampleSnapshot.facts[0]!, id: `corpus-${index}`,
      statement: index === 999 ? 'Needle older release decision.' : `Ordinary corpus statement ${index}.`,
    }))
    const port = makePort({ listMemories: vi.fn(async (request: MemoryExplorerListRequest) => ({
      ok: true as const,
      value: { ...sampleSnapshot,
        facts: request.search === undefined ? corpus.slice(0, 150) : corpus.filter(fact => fact.statement.includes(request.search!)),
        ...(request.search === undefined ? { next: brandString<NonNullable<MemoryExplorerSnapshot['next']>>('corpus-149') } : {}),
      },
    })) })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    await waitFor(() => { expect(document.querySelectorAll('[data-memory-card]')).toHaveLength(150) })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['memory.nav.search']) }))
    fireEvent.change(await screen.findByRole('textbox', { name: en['memory.palette.title'] }), { target: { value: 'Needle' } })
    expect(await screen.findByText('Needle older release decision.')).toBeTruthy()
  })

  it('paginates the entire pinned subset before ordinary facts and stops at its last page', async () => {
    const corpus = Array.from({ length: 1000 }, (_, index) => ({
      ...sampleSnapshot.facts[0]!, id: `corpus-${index}`, pinned: index < 151,
      statement: index === 150 ? 'Pinned older release decision.' : `Ordinary corpus statement ${index}.`,
    }))
    const port = makePort({ listMemories: vi.fn(async (request: MemoryExplorerListRequest) => {
      const rows = request.pinnedOnly === true ? corpus.filter(fact => fact.pinned) : corpus
      const offset = request.after === undefined ? 0 : 150
      return { ok: true as const, value: { ...sampleSnapshot, facts: rows.slice(offset, offset + 150),
        ...(offset + 150 < rows.length ? { next: brandString<NonNullable<MemoryExplorerSnapshot['next']>>(`corpus-${offset + 149}`) } : {}),
      } }
    }) })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    await waitFor(() => { expect(document.querySelectorAll('[data-memory-card]')).toHaveLength(150) })
    await act(async () => { fireEvent.click(document.querySelector('[data-memory-nav="pinned"]')!) })
    fireEvent.click(await screen.findByRole('button', { name: en['memory.loadMore'] }))
    expect(await screen.findByText('Pinned older release decision.')).toBeTruthy()
    expect(document.querySelectorAll('[data-memory-card]')).toHaveLength(151)
    expect(screen.queryByRole('button', { name: en['memory.loadMore'] })).toBeNull()
  })

  it('cancels superseded searches, retries failures, and opens a remote result outside the loaded page', async () => {
    let finishOld: ((value: { ok: true; value: MemoryExplorerSnapshot }) => void) | undefined
    let oldSignal: AbortSignal | undefined
    const old = new Promise<{ ok: true; value: MemoryExplorerSnapshot }>((resolve) => { finishOld = resolve })
    const found = { ...sampleSnapshot.facts[0]!, id: 'unloaded', statement: 'Unloaded matching memory' }
    let attempts = 0
    const port = makePort({ listMemories: vi.fn(async (request: MemoryExplorerListRequest, signal?: AbortSignal) => {
      if (request.search === 'obsolete') { oldSignal = signal; return old }
      if (request.search === 'matching') {
        attempts += 1
        if (attempts === 1) throw new Error('synthetic transport failure')
        return { ok: true as const, value: { ...sampleSnapshot, facts: [found] } }
      }
      return { ok: true as const, value: sampleSnapshot }
    }) })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    await screen.findByText('Project Atlas deploys on PostgreSQL 16.')
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['memory.nav.search']) }))
    const input = await screen.findByRole('textbox', { name: en['memory.palette.title'] })
    fireEvent.change(input, { target: { value: 'obsolete' } })
    await waitFor(() => { expect(oldSignal).toBeDefined() })
    fireEvent.change(input, { target: { value: 'matching' } })
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(oldSignal?.aborted).toBe(true)
    await act(async () => { finishOld?.({ ok: true, value: { ...sampleSnapshot, facts: [{ ...found, statement: 'Obsolete answer' }] } }) })
    expect(screen.queryByText('Obsolete answer')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    fireEvent.click(await screen.findByRole('button', { name: found.statement }))
    const inspector = await screen.findByLabelText(en['memory.aria.detail'])
    expect(inspector.textContent).toContain(found.statement)
    expect(port.getFactHistory).toHaveBeenCalledWith({ factId: found.id }, expect.any(AbortSignal))
  })

  it('reports a failed replacement filter and offers retry instead of a false empty result', async () => {
    let attempt = 0
    const port = makePort({ listMemories: vi.fn(async (request: MemoryExplorerListRequest) => {
      if (request.pinnedOnly === true && attempt++ === 0) throw new Error('synthetic filter failure')
      return { ok: true as const, value: sampleSnapshot }
    }) })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    await screen.findByText('Project Atlas deploys on PostgreSQL 16.')
    fireEvent.click(document.querySelector('[data-memory-nav="pinned"]')!)
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(await screen.findByText('User prefers concise bilingual release summaries.')).toBeTruthy()
  })

  it('releases a cancelled continuation so the replacement query can load its next page', async () => {
    const next = brandString<NonNullable<MemoryExplorerSnapshot['next']>>('next')
    let finish: ((value: { ok: true; value: MemoryExplorerSnapshot }) => void) | undefined
    let cancelled: AbortSignal | undefined
    const pending = new Promise<{ ok: true; value: MemoryExplorerSnapshot }>((resolve) => { finish = resolve })
    const port = makePort({ listMemories: vi.fn(async (request: MemoryExplorerListRequest, signal?: AbortSignal) => {
      if (request.after !== undefined && request.layer === 'all') { cancelled = signal; return pending }
      if (request.after !== undefined) return { ok: true as const, value: { ...sampleSnapshot, facts: [{ ...sampleSnapshot.facts[1]!, id: 'next-global', statement: 'Next personal page' }] } }
      return { ok: true as const, value: { ...sampleSnapshot, next } }
    }) })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: en['memory.loadMore'] }))
    await waitFor(() => { expect(cancelled).toBeDefined() })
    fireEvent.click(document.querySelector('[data-memory-nav="layer:global"]')!)
    await waitFor(() => { expect(screen.getByRole('button', { name: en['memory.loadMore'] }).hasAttribute('disabled')).toBe(false) })
    expect(cancelled?.aborted).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: en['memory.loadMore'] }))
    expect(await screen.findByText('Next personal page')).toBeTruthy()
    await act(async () => { finish?.({ ok: true, value: { ...sampleSnapshot, facts: [{ ...sampleSnapshot.facts[1]!, statement: 'Stale continuation' }] } }) })
    expect(screen.queryByText('Stale continuation')).toBeNull()
  })

  it('renders Linear sidebar, 2-view List|Graph toolbar, readable source titles, and default-closed inspector', async () => {
    const port = makePort()
    const lease = new AbortController()
    render(<MemoryExplorer port={port} lease={lease.signal} t={t} />)

    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()
    expect(screen.getByText('Release planning')).toBeTruthy()
    expect(screen.queryByText('ses-1')).toBeNull()

    // Strictly 2 top-level view tabs (List | Graph)
    expect(document.querySelectorAll('[data-memory-view-tab]').length).toBe(2)

    // Contextual Inspector is closed by default until a row is clicked
    expect(screen.queryByLabelText(en['memory.aria.detail'])).toBeNull()

    // Clicking a fact opens Inspector and loads exact bi-temporal version history
    fireEvent.click(screen.getByText('Project Atlas deploys on PostgreSQL 16.'))
    expect(await screen.findByLabelText(en['memory.aria.detail'])).toBeTruthy()
    await waitFor(() => {
      expect(port.getFactHistory).toHaveBeenCalledWith({ factId: 'fact-1' }, expect.any(AbortSignal))
    })
    expect(await screen.findByText('Project Atlas deploys on MySQL 8.')).toBeTruthy()
  })

  it('appends paginated pages via lite cursor, retains rows on retryable error, and cancels stale continuations on scope change', async () => {
    const next = brandString<NonNullable<MemoryExplorerSnapshot['next']>>('fact-personal')
    let finishPage: ((value: { ok: true; value: MemoryExplorerSnapshot }) => void) | undefined
    const pendingPage = new Promise<{ ok: true; value: MemoryExplorerSnapshot }>((resolve) => { finishPage = resolve })
    let pageCalls = 0
    const port = makePort({
      listMemories: vi.fn(async (request: MemoryExplorerListRequest) => {
        if (request.after !== undefined) {
          pageCalls += 1
          if (pageCalls === 1) {
            return { ok: false as const, error: { code: 'knowledge/unavailable', message: 'unavailable', details: { stage: 'memory-search' } } }
          }
          if (pageCalls === 2) {
            return {
              ok: true as const,
              value: {
                ...sampleSnapshot,
                facts: [{ ...sampleSnapshot.facts[0]!, id: 'fact-page-2', statement: 'Page 2 memory entry.' }],
              },
            }
          }
          return pendingPage
        }
        return {
          ok: true as const,
          value: request.layer === 'global'
            ? { ...sampleSnapshot, facts: [sampleSnapshot.facts[1]!] }
            : { ...sampleSnapshot, next },
        }
      }),
    })

    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: en['memory.loadMore'] }))

    // Failed continuation keeps existing rows visible and allows retry
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()

    // Retry succeeds and appends page 2 without dropping page 1
    fireEvent.click(screen.getByRole('button', { name: en['memory.loadMore'] }))
    expect(await screen.findByText('Page 2 memory entry.')).toBeTruthy()
    expect(screen.getByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()

    // Switching sidebar scope to Personal triggers server fetch for layer: global
    fireEvent.click(document.querySelector('[data-memory-nav="layer:global"]')!)
    await waitFor(() => {
      expect(port.listMemories).toHaveBeenCalledWith(
        expect.objectContaining({ layer: 'global' }),
        expect.any(AbortSignal),
      )
    })
    await act(async () => {
      finishPage?.({ ok: true, value: sampleSnapshot })
    })
  })

  it('supports Review queue resolution, Sources stream, Graph Global|Local view, Ask Memory, Create dialog, and Settings ACLs', async () => {
    const port = makePort()
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()

    // Review queue
    fireEvent.click(document.querySelector('[data-memory-nav="review"]')!)
    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 17.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['memory.review.approve'] }))
    await waitFor(() => {
      expect(port.resolveGovernance).toHaveBeenCalledWith({ itemId: 'gov-1', action: 'approve' }, expect.any(AbortSignal))
    })

    // Sources stream
    fireEvent.click(document.querySelector('[data-memory-nav="sources"]')!)
    expect(document.querySelector('[data-memory-sources-panel]')).toBeTruthy()
    expect(screen.getByText('Release planning')).toBeTruthy()

    // Switch back to All -> Graph view (Global | Local)
    fireEvent.click(document.querySelector('[data-memory-nav="all"]')!)
    fireEvent.click(document.querySelector('[data-memory-view-tab="graph"]')!)
    const canvas = await screen.findByRole('img', { name: en['memory.aria.graph'] })
    expect(canvas.getAttribute('data-perf-nodes')).toBe('4')
    expect(canvas.getAttribute('data-perf-edges')).toBe('1')
    expect(screen.getByRole('tab', { name: en['memory.graph.scopeGlobal'] })).toBeTruthy()
    expect(screen.getByRole('tab', { name: en['memory.graph.scopeLocal'] })).toBeTruthy()

    // Create memory dialog
    fireEvent.click(screen.getByRole('button', { name: en['memory.toolbar.new'] }))
    const stmtBox = await screen.findByLabelText(en['memory.create.statement'])
    fireEvent.change(stmtBox, { target: { value: 'Atlas uses Redis for caching.' } })
    fireEvent.click(screen.getByRole('button', { name: en['memory.create.submit'] }))
    await waitFor(() => {
      expect(port.createMemory).toHaveBeenCalledWith(
        expect.objectContaining({ statement: 'Atlas uses Redis for caching.' }),
        expect.any(AbortSignal),
      )
    })

    // Settings dialog -> Client ACLs
    fireEvent.click(screen.getByRole('button', { name: en['memory.nav.settings'] }))
    fireEvent.click(await screen.findByRole('tab', { name: en['memory.settings.tabClients'] }))
    expect(await screen.findByText('cursor')).toBeTruthy()
  })

  it('keeps orphan entities without relationships projected and aggregates parallel edges in standalone MemoryGraphView', () => {
    const repeatedEdges = Array.from({ length: 24 }, (_, idx) => ({
      ...sampleSnapshot.edges[1]!,
      id: `edge-rep-${idx}`,
      sourceEntity: 'Release',
      targetEntity: `Topic ${idx % 4}`,
      factId: `fact-${idx}`,
    }))
    render(<MemoryGraphView edges={repeatedEdges} facts={sampleSnapshot.facts} t={t} />)
    const canvas = screen.getByRole('img', { name: en['memory.aria.graph'] })
    // 5 edge entities (Release + 4 topics) + 4 fact entities (Atlas, PostgreSQL 16, User, MySQL 8) = 9 entities
    expect(Number(canvas.getAttribute('data-perf-nodes'))).toBe(9)
    // 24 parallel edges collapse cleanly into 4 aggregated triples
    expect(Number(canvas.getAttribute('data-perf-edges'))).toBe(4)
  })
})
