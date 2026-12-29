// @vitest-environment jsdom
/** Interactive Client UI tests for the redesigned production Memory Workspace. */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { brandString } from '@moonweaveai/orsus-brand'
import type {
  KnowledgeAnswer,
  MemoryExplorerBatchRequest,
  MemoryExplorerExportRequest,
  MemoryExplorerFactRequest,
  MemoryExplorerListRequest,
  MemoryExplorerSetClientAclRequest,
  MemoryExplorerSnapshot,
  MemoryExplorerUpdateEngineSettingsRequest,
  MemoryExplorerUpdateEntityRequest,
} from '../src/types.ts'
import { MemoryExplorer } from '../src/client/MemoryExplorer.tsx'
import {
  extractFactReference,
  formatCleanMemoryText,
  projectMemoryModel,
  sanitizeFactForDisplay,
} from '../src/client/memory/state/model.ts'
import { en, type KnowledgeKey } from '../src/client/locales.ts'
import type { KnowledgePort } from '../src/client/port.ts'
import type { KnowledgeTranslate } from '../src/client/QuestionMode.tsx'
import { DEFAULT_STUB_ENGINE_STATUS, makeStubKnowledgePort } from './support/make-knowledge-port.client.ts'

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
  return makeStubKnowledgePort({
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
  }, { snapshot: sampleSnapshot })
}

describe('MemoryExplorer', () => {
  describe('while conversations change memories', () => {
    const paris = { ...sampleSnapshot.facts[0]!, id: 'paris', statement: 'I live in Paris.' }
    const lyon = { ...paris, id: 'lyon', statement: 'I moved to Lyon.', supersedesFactId: 'paris' }
    const answer = (facts: MemoryExplorerSnapshot['facts']) => ({ ok: true as const, value: { ...sampleSnapshot, facts } })
    const check = async (): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(20_000) }) }
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

    async function open(facts: MemoryExplorerSnapshot['facts']) {
      const listMemories = vi.fn(async (_request: MemoryExplorerListRequest): ReturnType<KnowledgePort['listMemories']> => answer(facts))
      const port = makePort({ listMemories })
      const page = render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      listMemories.mockClear()
      return { listMemories, port, page }
    }

    it('shows the new memory in an open list and reads the inspected history again', async () => {
      const { listMemories, port } = await open([paris])
      await act(async () => { fireEvent.click(screen.getByText('I live in Paris.')) })
      vi.mocked(port.getFactHistory).mockClear()
      listMemories.mockImplementation(async () => answer([lyon]))
      await check()
      expect(screen.getByText('I moved to Lyon.')).toBeTruthy()
      expect(port.getFactHistory).toHaveBeenCalledWith({ factId: 'paris' }, expect.any(AbortSignal))
    })

    it('asks once per check and draws nothing again while the memories are unchanged', async () => {
      const { listMemories } = await open([paris])
      await check()
      await check()
      expect(listMemories.mock.calls.map(([request]) => request.lite)).toEqual([true, true])
    })

    it('keeps the list through a refused and a failed check', async () => {
      const { listMemories } = await open([paris])
      listMemories.mockResolvedValueOnce({ ok: false, error: { code: 'knowledge/forbidden', message: 'refused' } })
      await check()
      listMemories.mockRejectedValueOnce(new Error('connection lost'))
      await check()
      expect(screen.getByText('I live in Paris.')).toBeTruthy()
      expect(screen.queryByRole('alert')).toBeNull()
      listMemories.mockImplementation(async () => answer([lyon]))
      await check()
      expect(screen.getByText('I moved to Lyon.')).toBeTruthy()
    })

    it('keeps the list and the open details when only the full read fails', async () => {
      const { listMemories } = await open([paris])
      await act(async () => { fireEvent.click(screen.getByText('I live in Paris.')) })
      listMemories.mockImplementation(async request => request.lite === true
        ? answer([lyon])
        : { ok: false, error: { code: 'knowledge/unavailable', message: 'busy' } })
      await check()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.getByLabelText(en['memory.aria.detail']).textContent).toContain('I live in Paris.')
      listMemories.mockImplementation(async () => answer([lyon]))
      await check()
      expect(screen.getByText('I moved to Lyon.')).toBeTruthy()
    })

    it('never lists a new claim that waits for review', async () => {
      const { listMemories, page } = await open([paris])
      const claim = { ...lyon, epistemicStatus: 'disputed' as const, supersedesFactId: undefined }
      const governanceQueue = [{ ...sampleSnapshot.governanceQueue![0]!, id: 'conflict:lyon', status: 'pending' as const, candidateStatement: lyon.statement }]
      const listed: boolean[] = []
      const observer = new MutationObserver(() => { listed.push(screen.queryByText(lyon.statement) !== null) })
      observer.observe(page.container, { childList: true, subtree: true })
      onTestFinished(() => { observer.disconnect() })
      listMemories.mockImplementation(async request => ({ ok: true, value: request.lite === true
        ? { ...sampleSnapshot, facts: [claim, paris], governanceQueue: [] }
        : { ...sampleSnapshot, facts: [claim, paris], governanceQueue } }))
      await check()
      expect(listMemories).toHaveBeenCalledWith(expect.objectContaining({ lite: false }), expect.any(AbortSignal))
      expect(listed).not.toContain(true)
      expect(screen.getByText('I live in Paris.')).toBeTruthy()
    })

    it('waits while a memory is edited and goes on when its editor is gone', async () => {
      const { listMemories } = await open([paris])
      await act(async () => { fireEvent.click(screen.getByText('I live in Paris.')) })
      fireEvent.click(screen.getByRole('button', { name: en['memory.fact.edit'] }))
      listMemories.mockClear()
      listMemories.mockImplementation(async () => answer([lyon]))
      await check()
      expect(listMemories).not.toHaveBeenCalled()
      fireEvent.keyDown(window, { key: ']' })
      await check()
      expect(screen.getByText('I moved to Lyon.')).toBeTruthy()
    })

    it('lets a request for more rows finish before it checks again', async () => {
      const next = brandString<NonNullable<MemoryExplorerSnapshot['next']>>('paris')
      const listMemories = vi.fn(async (_request: MemoryExplorerListRequest): ReturnType<KnowledgePort['listMemories']> =>
        ({ ok: true, value: { ...sampleSnapshot, facts: [paris], next } }))
      render(<MemoryExplorer port={makePort({ listMemories })} lease={new AbortController().signal} t={t} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      let finish = (_value: ReturnType<typeof answer>): void => {}
      listMemories.mockClear()
      listMemories.mockImplementation(async request => request.after === undefined
        ? answer([lyon])
        : new Promise((resolve) => { finish = resolve }))
      fireEvent.click(screen.getByRole('button', { name: en['memory.loadMore'] }))
      await check()
      expect(listMemories).toHaveBeenCalledTimes(1)
      await act(async () => { finish(answer([{ ...paris, id: 'older', statement: 'An older memory.' }])) })
      expect(screen.getByText('An older memory.')).toBeTruthy()
    })

    it('does not ask while the window is hidden, with several loaded pages, or after the page closed', async () => {
      const { listMemories, page } = await open([paris])
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      await check()
      expect(listMemories).not.toHaveBeenCalled()
      visibility.mockReturnValue('visible')
      page.unmount()
      await check()
      expect(listMemories).not.toHaveBeenCalled()
      const long = await open(Array.from({ length: 151 }, (_, index) => ({ ...paris, id: `paris-${index}` })))
      await check()
      expect(long.listMemories).not.toHaveBeenCalled()
    })

    it('drops a check that answers after the page closed', async () => {
      const { listMemories, port, page } = await open([paris])
      let finish = (_value: ReturnType<typeof answer>): void => {}
      listMemories.mockReturnValue(new Promise((resolve) => { finish = resolve }))
      await check()
      page.unmount()
      vi.mocked(port.getFactHistory).mockClear()
      await act(async () => { finish(answer([lyon])) })
      expect(listMemories).toHaveBeenCalledTimes(1)
      expect(port.getFactHistory).not.toHaveBeenCalled()
    })
  })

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

  it('searches only committed input and collapses changes before the next frame', async () => {
    const queries: string[] = []
    const port = makePort({ listMemories: async (request: MemoryExplorerListRequest) => {
      if (request.search !== undefined) queries.push(request.search)
      return { ok: true, value: sampleSnapshot }
    } })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    await screen.findByText('Project Atlas deploys on PostgreSQL 16.')
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['memory.nav.search']) }))
    const input = await screen.findByRole('textbox', { name: en['memory.palette.title'] })
    fireEvent.compositionStart(input)
    fireEvent.change(input, { target: { value: 'tuandui' } })
    await new Promise(resolve => requestAnimationFrame(resolve))
    expect(queries).toEqual([])
    fireEvent.change(input, { target: { value: '团队' } })
    fireEvent.compositionEnd(input)
    fireEvent.change(input, { target: { value: '团队 A' } })
    await waitFor(() => { expect(queries).toEqual(['团队 A']) })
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

  it('reports a failed read for the map as a memory read and draws the map on retry', async () => {
    let fail = false
    const port = makePort({ listMemories: vi.fn(async (request: MemoryExplorerListRequest) => {
      if (request.lite !== true && fail) {
        fail = false
        return { ok: false as const, error: { code: 'knowledge/unavailable', message: 'unavailable', details: { stage: 'memory-search' } } }
      }
      return { ok: true as const, value: sampleSnapshot }
    }) })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    await screen.findByText('Project Atlas deploys on PostgreSQL 16.')
    // The list is followed by one read for the sidebar counts; the map read is the one that fails.
    await waitFor(() => { expect(port.listMemories).toHaveBeenCalledTimes(2) })
    fail = true
    fireEvent.click(screen.getByRole('tab', { name: en['memory.tab.map'] }))
    expect((await screen.findByRole('alert')).textContent).toContain(en['memory.loadError'])
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await waitFor(() => { expect(document.querySelector('[data-map-node="ent:atlas"]')).not.toBeNull() })
    expect(screen.queryByRole('alert')).toBeNull()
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

  it('keeps the newest list when an earlier section query answers after it', async () => {
    type Answer = { ok: true; value: MemoryExplorerSnapshot }
    let finishPinned: ((value: Answer) => void) | undefined
    let finishAll: ((value: Answer) => void) | undefined
    const only = { ...sampleSnapshot, facts: [{ ...sampleSnapshot.facts[0]!, id: 'only-pinned', statement: 'Pinned record only', pinned: true }] }
    let allReads = 0
    const port = makePort({ listMemories: vi.fn(async (request: MemoryExplorerListRequest) => {
      if (request.pinnedOnly === true) return new Promise<Answer>((resolve) => { finishPinned = resolve })
      if (allReads++ === 0) return { ok: true as const, value: sampleSnapshot }
      return new Promise<Answer>((resolve) => { finishAll = resolve })
    }) })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    await screen.findByText('Project Atlas deploys on PostgreSQL 16.')
    fireEvent.click(document.querySelector('[data-memory-nav="pinned"]')!)
    await waitFor(() => { expect(finishPinned).toBeDefined() })
    fireEvent.click(document.querySelector('[data-memory-nav="all"]')!)
    await waitFor(() => { expect(finishAll).toBeDefined() })
    await act(async () => { finishAll?.({ ok: true, value: sampleSnapshot }) })
    await act(async () => { finishPinned?.({ ok: true, value: only }) })
    expect(screen.getByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()
    expect(screen.queryByText('Pinned record only')).toBeNull()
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

  it('renders the sections, one set of page actions, readable source titles, and default-closed inspector', async () => {
    const port = makePort()
    const lease = new AbortController()
    render(<MemoryExplorer port={port} lease={lease.signal} t={t} />)

    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()
    expect(screen.getByText('Release planning')).toBeTruthy()
    expect(screen.queryByText('ses-1')).toBeNull()

    // The page has one set of actions; the list adds none of its own.
    expect(screen.getAllByRole('button', { name: en['memory.header.add'] })).toHaveLength(1)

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

  it('lets the reviewer keep the first statement, the second or both of an open conflict', async () => {
    const value = { ...sampleSnapshot, governanceQueue: [{ ...sampleSnapshot.governanceQueue![0]!, id: 'conflict:fact-1' }] }
    const port = makePort({ listMemories: vi.fn(async () => ({ ok: true as const, value })) })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()
    fireEvent.click(document.querySelector('[data-memory-nav="review"]')!)
    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 17.')).toBeTruthy()
    for (const [label, action] of [
      [en['memory.page.keepFirst'], 'keep-existing'],
      [en['memory.page.keepSecond'], 'approve'],
      [en['memory.page.keepBoth'], 'keep-both'],
    ] as const) {
      fireEvent.click(screen.getByRole('button', { name: label }))
      await waitFor(() => {
        expect(port.resolveGovernance).toHaveBeenLastCalledWith({ itemId: 'conflict:fact-1', action }, expect.any(AbortSignal))
      })
    }
  })

  it('names the conflict in the interface language and takes one answer until it is saved', async () => {
    const item = {
      ...sampleSnapshot.governanceQueue![0]!, id: 'conflict:fact-1',
      reason: 'Disputed epistemic candidate conflicting with active slot value',
    }
    const value = { ...sampleSnapshot, governanceQueue: [item] }
    let save: (() => void) | undefined
    const resolveGovernance = vi.fn<KnowledgePort['resolveGovernance']>(() => new Promise((resolve) => {
      save = () => { resolve({ ok: true, value: { ok: true, factId: 'fact-1' } }) }
    }))
    const port = makePort({ listMemories: vi.fn(async () => ({ ok: true as const, value })), resolveGovernance })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()
    fireEvent.click(document.querySelector('[data-memory-nav="review"]')!)
    expect(await screen.findByText(en['memory.page.reasonDisputed'], { exact: false })).toBeTruthy()
    expect(screen.queryByText(item.reason, { exact: false })).toBeNull()

    // A replacement being written when another answer is chosen is not sent on top of it.
    fireEvent.click(screen.getByRole('button', { name: en['memory.page.editAndReplace'] }))
    fireEvent.click(screen.getByRole('button', { name: en['memory.page.keepBoth'] }))
    fireEvent.click(screen.getByRole('button', { name: en['memory.page.saveReplacement'] }))
    for (const name of [en['memory.page.keepFirst'], en['memory.page.keepSecond'], en['memory.page.keepBoth']]) {
      const button = screen.getByRole<HTMLButtonElement>('button', { name })
      expect(button.disabled).toBe(true)
      fireEvent.click(button)
    }
    expect(resolveGovernance).toHaveBeenCalledTimes(1)
    await act(async () => { save?.() })
    await waitFor(() => {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: en['memory.page.keepFirst'] }).disabled).toBe(false)
    })
  })

  it('offers keep, edit and dismiss for a disputed fact with no current counterpart', async () => {
    const { candidateStatement: _none, ...item } = { ...sampleSnapshot.governanceQueue![0]!, id: 'conflict:fact-1' }
    const value = { ...sampleSnapshot, governanceQueue: [item] }
    const port = makePort({ listMemories: vi.fn(async () => ({ ok: true as const, value })) })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()
    fireEvent.click(document.querySelector('[data-memory-nav="review"]')!)
    expect(await screen.findByRole('button', { name: en['memory.page.keep'] })).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['memory.page.keepSecond'] })).toBeNull()
    expect(screen.queryByRole('button', { name: en['memory.page.keepBoth'] })).toBeNull()
    expect(screen.queryByText(en['memory.review.incoming'])).toBeNull()
    for (const [label, action] of [[en['memory.page.keep'], 'keep-existing'], [en['memory.page.dismiss'], 'reject']] as const) {
      fireEvent.click(screen.getByRole('button', { name: label }))
      await waitFor(() => {
        expect(port.resolveGovernance).toHaveBeenLastCalledWith({ itemId: 'conflict:fact-1', action }, expect.any(AbortSignal))
      })
    }
    fireEvent.click(screen.getByRole('button', { name: en['memory.page.editAndReplace'] }))
    fireEvent.click(screen.getByRole('button', { name: en['memory.page.cancel'] }))
    fireEvent.click(screen.getByRole('button', { name: en['memory.page.editAndReplace'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['memory.page.editReplacement'] }), { target: { value: 'PostgreSQL 18.' } })
    fireEvent.click(screen.getByRole('button', { name: en['memory.page.saveReplacement'] }))
    await waitFor(() => {
      expect(port.resolveGovernance).toHaveBeenLastCalledWith(
        { itemId: 'conflict:fact-1', action: 'approve', statement: 'PostgreSQL 18.' }, expect.any(AbortSignal))
    })
  })

  it('keeps the replacement in the list view open when saving it fails', async () => {
    const value = { ...sampleSnapshot, governanceQueue: [{ ...sampleSnapshot.governanceQueue![0]!, id: 'conflict:fact-1' }] }
    const port = makePort({
      listMemories: vi.fn(async () => ({ ok: true as const, value })),
      resolveGovernance: vi.fn(async () => ({ ok: false as const, error: { code: 'knowledge/forbidden' } })),
    })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()
    fireEvent.click(document.querySelector('[data-memory-nav="review"]')!)
    fireEvent.click(await screen.findByRole('button', { name: en['memory.page.editAndReplace'] }))
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: en['memory.page.editReplacement'] })
    fireEvent.change(box, { target: { value: 'PostgreSQL 18.' } })
    fireEvent.click(screen.getByRole('button', { name: en['memory.page.saveReplacement'] }))
    expect((await screen.findByRole('alert')).textContent).toBe(en['error.forbidden'])
    expect(box.value).toBe('PostgreSQL 18.')
  })

  it('reports a list-view replacement that fails after it was cancelled', async () => {
    let fail: () => void = () => {}
    const value = { ...sampleSnapshot, governanceQueue: [{ ...sampleSnapshot.governanceQueue![0]!, id: 'conflict:fact-1' }] }
    const port = makePort({
      listMemories: vi.fn(async () => ({ ok: true as const, value })),
      resolveGovernance: vi.fn(() => new Promise<{ ok: false; error: { code: string } }>((resolve) => {
        fail = () => { resolve({ ok: false, error: { code: 'knowledge/forbidden' } }) }
      })),
    })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()
    fireEvent.click(document.querySelector('[data-memory-nav="review"]')!)
    fireEvent.click(await screen.findByRole('button', { name: en['memory.page.editAndReplace'] }))
    fireEvent.click(screen.getByRole('button', { name: en['memory.page.saveReplacement'] }))
    fireEvent.click(screen.getByRole('button', { name: en['memory.page.cancel'] }))
    await act(async () => { fail() })
    expect(screen.getByRole('alert').textContent).toContain(en['error.forbidden'])
  })

  it('supports Review queue resolution, Sources stream, the map, Ask Memory, Create dialog, and Settings ACLs', async () => {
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

    // Back to All, then to the map: names are circles and the stored relation is a line
    fireEvent.click(document.querySelector('[data-memory-nav="all"]')!)
    fireEvent.click(screen.getByRole('tab', { name: en['memory.tab.map'] }))
    await waitFor(() => { expect(document.querySelector('[data-map-node="ent:atlas"]')).not.toBeNull() })
    expect(document.querySelector('[data-map-node="ent:postgresql 16"]')).not.toBeNull()
    expect(document.querySelectorAll('[data-map-link]:not([data-mention])').length).toBe(1)
    fireEvent.click(screen.getByRole('tab', { name: en['memory.tab.all'] }))

    // Create memory dialog
    fireEvent.click(screen.getByRole('button', { name: en['memory.header.add'] }))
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

  it('handles structured entity URIs and strips opaque UUIDs across multilingual inputs', () => {
    const structuredStatement = '[T-5 独立评审层报告](orsus://task/794612b8-7edb-4cd6-9e80-bbe64ef5eaea) is currently in backlog (taskId=a1b2c3d4-e5f6-4789-abcd-ef0123456789).'
    const snapshotWithStructuredRef: MemoryExplorerSnapshot = {
      ...sampleSnapshot,
      facts: [
        {
          ...sampleSnapshot.facts[0]!,
          id: 'fact-structured-ref',
          statement: structuredStatement,
          entities: ['794612b8-7edb-4cd6-9e80-bbe64ef5eaea', 'T-5 独立评审层报告', 'session-a1b2c3d4'],
          entity: '794612b8-7edb-4cd6-9e80-bbe64ef5eaea',
          sourceSessionId: 'session-plain-1',
        },
      ],
      governanceQueue: [
        {
          id: 'gov-raw-uuid',
          kind: 'contradiction',
          status: 'pending',
          entity: '794612b8-7edb-4cd6-9e80-bbe64ef5eaea',
          predicate: 'status',
          existingStatement: structuredStatement,
          candidateStatement: '[T-5 独立评审层报告](orsus://task/794612b8-7edb-4cd6-9e80-bbe64ef5eaea) is now completed.',
          reason: 'Synced from orsus://project/12345678-1234-4123-8123-1234567890ab',
          createdAt: '2026-12-09T08:00:00.000Z',
        },
      ],
    }

    const projected = projectMemoryModel(snapshotWithStructuredRef)
    const fact = projected.factById.get('fact-structured-ref')
    expect(fact).toBeDefined()
    expect(fact?.statement).toBe('T-5 独立评审层报告 is currently in backlog.')
    expect(fact?.statement).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/iu)
    expect(fact?.entities).toEqual(['T-5 独立评审层报告'])
    expect(fact?.entity).toBeUndefined()

    const ref = extractFactReference(fact!)
    expect(ref).toEqual({
      kind: 'task',
      label: 'T-5 独立评审层报告',
      clickableSession: false,
    })

    const gov = projected.governanceQueue[0]
    expect(gov?.existingStatement).toBe('T-5 独立评审层报告 is currently in backlog.')
    expect(gov?.candidateStatement).toBe('T-5 独立评审层报告 is now completed.')
    expect(gov?.entity).toBeUndefined()
    expect(gov?.reason).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/iu)

    const sanitizedDirect = sanitizeFactForDisplay(snapshotWithStructuredRef.facts[0]!)
    expect(sanitizedDirect.statement).toBe('T-5 独立评审层报告 is currently in backlog.')
    // Preserves structured orsus:// links when requested for rich-text renderers, while stripping raw IDs elsewhere.
    expect(formatCleanMemoryText(structuredStatement, { preserveEntityLinks: true }))
      .toBe('[T-5 独立评审层报告](orsus://task/794612b8-7edb-4cd6-9e80-bbe64ef5eaea) is currently in backlog.')
    // Strips UUIDs cleanly across Japanese, Chinese, English, and code without language-specific keyword lists.
    expect(formatCleanMemoryText('プロジェクト 794612b8-7edb-4cd6-9e80-bbe64ef5eaea の検証が完了 (pageId=deadbeef)。'))
      .toBe('プロジェクト の検証が完了。')
    expect(formatCleanMemoryText('See [Release Note](legacy://doc/794612b8-7edb-4cd6-9e80-bbe64ef5eaea) in session_a1b2c3d4-e5f6-4789-abcd-ef0123456789'))
      .toBe('See Release Note in')
  })

  it('surfaces bitemporal validity vs recording intervals, disputed conflicts, procedural skill contracts, MemR3 unresolved gaps, D_closure deletion feedback, and zero-API-key Orsus Memory Settings', async () => {
    const richSnapshot: MemoryExplorerSnapshot = {
      ...sampleSnapshot,
      facts: [
        {
          ...sampleSnapshot.facts[0]!,
          validFrom: '2026-11-01T08:00:00.000Z',
          validTo: '2026-12-01T08:00:00.000Z',
          recordedFrom: '2026-11-01T08:05:00.000Z',
          epistemicStatus: 'supported',
          revision: 2,
        },
        sampleSnapshot.facts[1]!,
      ],
      governanceQueue: [
        {
          id: 'conflict:fact-disputed-1',
          kind: 'disputed-fact',
          status: 'pending',
          entity: 'Atlas',
          predicate: 'region',
          existingStatement: 'Atlas primary region is us-east-1.',
          candidateStatement: 'Atlas primary region is eu-central-1.',
          sourceCitations: [
            { ref: 'infra-notes', excerpt: 'Ops confirmed migration to eu-central-1.' },
          ],
          createdAt: '2026-12-05T10:00:00.000Z',
        },
        {
          id: 'skill:proc-release-1',
          kind: 'skill-contract',
          status: 'pending',
          entity: 'Release rollback',
          skillContract: {
            procedureId: 'proc-release-1',
            goalType: 'Rollback failed deployment safely',
            preconditions: ['Release tag verified'],
            steps: ['Pause canary traffic', 'Restore prior artifact'],
            postconditions: ['Error rate below 0.1%'],
            validationStatus: 'sandbox_validated',
          },
          sourceCitations: [
            { ref: 'runbook', excerpt: 'Validated in staging drill #42.' },
          ],
          createdAt: '2026-12-06T10:00:00.000Z',
        },
      ],
    }

    const engineStatus = {
      storageMode: 'embedded' as const,
      embeddedPath: 'memory/orsus-memory.sqlite',
      postgresConfigured: false,
      migration: {
        migratedFromLegacy: true,
        migratedFactsCount: 14,
      },
      llm: {
        configured: true,
        defaultProvider: 'gemini',
        defaultModel: 'gemini-3.5-flash',
        availableModels: [
          { provider: 'gemini', model: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash' },
          { provider: 'gemini', model: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite' },
        ],
        roleOverrides: {},
        offlineFallbackActive: false,
      },
      localModel: {
        tier: 'tier0_bm25' as const,
        packId: 'orsus-compact-embed-q4',
        packName: 'Orsus Compact Retrieval Pack (Q4)',
        diskMb: 0,
        ramMb: 0,
        maxRecommendedDiskMb: 600,
        maxRecommendedRamMb: 1024,
        hostRamGb: 6,
        lowRamProtected: true,
        state: 'not_downloaded' as const,
      },
      doctor: {
        status: 'ready' as const,
        checkedAt: '2026-12-09T12:00:00.000Z',
        database: { ready: true, detail: 'Embedded SQLite WAL ready' },
        models: { ready: true, degraded: false, detail: 'Tier 0 BM25 ready' },
        indexes: { ready: true, detail: 'FTS5 ready' },
      },
      experimental: {
        fsrsAffectRanking: false,
        graphPprEnabled: true,
        bitemporalViewEnabled: true,
      },
    }

    const getEngineStatus = vi.fn(async () => ({ ok: true as const, value: engineStatus }))
    const updateEngineSettings = vi.fn(async (patch: { experimental?: { fsrsAffectRanking?: boolean } }) => ({
      ok: true as const,
      value: {
        ...engineStatus,
        experimental: {
          ...engineStatus.experimental,
          ...(patch.experimental ?? {}),
        },
      },
    }))
    const testPostgresConnection = vi.fn(async () => ({
      ok: true as const,
      value: { ok: true, latencyMs: 12, detail: 'Connected' },
    }))
    const manageLocalModel = vi.fn(async () => ({
      ok: true as const,
      value: {
        ...engineStatus,
        localModel: {
          ...engineStatus.localModel,
          tier: 'tier1_local_pack' as const,
          state: 'ready' as const,
          diskMb: 395,
          ramMb: 512,
        },
      },
    }))
    const runEngineDoctor = vi.fn(async () => ({ ok: true as const, value: engineStatus.doctor }))
    const forgetMemory = vi.fn(async () => ({
      ok: true as const,
      value: {
        ok: true as const,
        factId: 'fact-1',
        deletionReceipt: {
          purgedFactsCount: 2,
          purgedEpisodesCount: 0,
          purgedChunksCount: 3,
          purgedEdgesCount: 1,
          purgedObservationsCount: 1,
          revalidatedSurvivorsCount: 4,
          purgedProjections: ['facts', 'bm25', 'graph'],
        },
      },
    }))
    const forgetSource = vi.fn(async () => ({
      ok: true as const,
      value: {
        ok: true as const,
        operation: 'DELETE' as const,
        deletionReceipt: {
          purgedFactsCount: 3,
          purgedEpisodesCount: 1,
          purgedChunksCount: 2,
          purgedEdgesCount: 2,
          purgedObservationsCount: 5,
          revalidatedSurvivorsCount: 1,
          purgedProjections: ['episodes', 'facts', 'bm25'],
        },
      },
    }))

    const getFactHistory = vi.fn(async (_req: MemoryExplorerFactRequest, _signal: AbortSignal) => ({
      ok: true as const,
      value: {
        factId: 'fact-1',
        versions: _req.validAt === undefined ? [richSnapshot.facts[0]!, sampleSnapshot.facts[2]!]
          : _req.validAt === new Date('2026-11-15T10:00').toISOString() ? [sampleSnapshot.facts[2]!] : [],
        sourceObservations: [
          {
            observationId: 'obs-1',
            sessionId: 'ses-1',
            speakerRole: 'user',
            content: 'Atlas moved to PostgreSQL 16 in November.',
            receivedAt: '2026-11-01T08:05:00.000Z',
          },
        ],
      },
    }))

    const port = makePort({
      listMemories: vi.fn(async () => ({ ok: true as const, value: richSnapshot })),
      getFactHistory,
      traceRecall: vi.fn(async () => ({
        ok: true as const,
        value: {
          query: 'What database and staging owner does Atlas have?',
          answer: 'Project Atlas deploys on PostgreSQL 16.',
          scopesSearched: [{ layer: 'project' as const, id: 'space-1' }],
          seedEntities: ['Atlas'],
          pprHops: 1,
          pprPaths: [{ entities: ['Atlas', 'PostgreSQL 16'], hops: 1, score: 0.5 }],
          candidatesEvaluated: 1,
          scoreBreakdown: [
            {
              factId: 'fact-1',
              statement: 'Project Atlas deploys on PostgreSQL 16.',
              scopeLayer: 'project' as const,
              scopeId: 'space-1',
              trust: 'internal' as const,
              ppr: 0.5,
              fts: 0.9,
              vector: 0.8,
              recency: 0.9,
              entityBonus: 1,
              trustWeight: 1,
              total: 1.9,
              packed: true,
            },
          ],
          contradictions: [],
          tokenBudgetUsed: 20,
          tokenBudgetMax: 1200,
          layerTokenUsage: { project: 20 },
          durationMs: 4.5,
          compiledFactsCount: 1,
          compiledEpisodesCount: 0,
          compiledProceduresCount: 0,
          recentConsolidations: [],
          verifiedEvidenceCount: 1,
          unresolvedGaps: ['Staging owner for Atlas is not recorded in memory.'],
          sourceEvidence: [{
            ref: 'e1', memoryVersionId: 'L0:source:v1', observationId: 'obs-test-source',
            scope: { layer: 'project', id: 'atlas' }, text: 'I measured 12 mm.',
            start: 0, end: 17, offsetUnit: 'unicode_code_point', sourceContentHash: 'source-hash',
            renderedStart: 60, renderedEnd: 77, excerptHash: 'excerpt-hash',
            eventTime: '2026-01-05T00:00:00.000Z', speakerId: 'Rin',
          }],
        },
      })),
      forgetMemory,
      forgetSource,
      getEngineStatus,
      updateEngineSettings,
      testPostgresConnection,
      manageLocalModel,
      runEngineDoctor,
    })

    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()

    // 1. Bitemporal Inspector: reality validity vs knowledge recording time + source observation + As-Of query
    fireEvent.click(screen.getByText('Project Atlas deploys on PostgreSQL 16.'))
    const inspector = await screen.findByLabelText(en['memory.aria.detail'])
    expect(inspector.textContent).toContain(en['memory.inspector.realityWindow'])
    expect(inspector.textContent).toContain(en['memory.inspector.recordedWindow'])
    expect(await screen.findByText('Atlas moved to PostgreSQL 16 in November.')).toBeTruthy()
    const asOfInput = screen.getByLabelText(en['memory.inspector.asOfLabel'])
    fireEvent.change(asOfInput, { target: { value: '2026-11-15T10:00' } })
    await waitFor(() => {
      const historyCall = getFactHistory.mock.calls.find(
        ([req]) => req.factId === 'fact-1' && typeof req.validAt === 'string' && typeof req.recordedAt === 'string',
      )
      const instant = new Date('2026-11-15T10:00').toISOString()
      expect(historyCall?.[0]).toEqual({ factId: 'fact-1', validAt: instant, recordedAt: instant })
      expect(inspector.textContent).toContain('Project Atlas deploys on MySQL 8.')
    })
    expect(asOfInput).toHaveProperty('value', '2026-11-15T10:00')
    fireEvent.change(asOfInput, { target: { value: '2020-01-01T12:34' } })
    expect(await screen.findByText(en['memory.inspector.asOfEmpty'])).toBeTruthy()
    expect(inspector.textContent).not.toContain('Project Atlas deploys on MySQL 8.')
    fireEvent.click(screen.getByRole('button', { name: en['memory.inspector.asOfReset'] }))
    await waitFor(() => { expect(asOfInput).toHaveProperty('value', '') })

    // 2. Deletion closure feedback on forgetting a fact
    fireEvent.click(screen.getByRole('button', { name: en['memory.fact.delete'] }))
    expect(screen.getByRole('dialog', { name: en['memory.forget.one'] }).textContent).toContain(en['memory.forget.forGood'])
    expect(forgetMemory).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: en['memory.map.confirmForget'] }))
    await waitFor(() => { expect(forgetMemory).toHaveBeenCalled() })
    expect(await screen.findByText(/Deleted memories: 2/)).toBeTruthy()

    // 3. Conflict & Skill Review Queue with evidence citations
    fireEvent.click(document.querySelector('[data-memory-nav="review"]')!)
    expect(await screen.findByText('Ops confirmed migration to eu-central-1.')).toBeTruthy()
    expect(screen.getByText('Rollback failed deployment safely')).toBeTruthy()
    expect(screen.getByText('Validated in staging drill #42.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['memory.review.approveSkill'] }))
    await waitFor(() => {
      expect(port.resolveGovernance).toHaveBeenCalledWith(
        { itemId: 'skill:proc-release-1', action: 'approve' },
        expect.any(AbortSignal),
      )
    })

    // 4. Sources stream: forget source with D_closure feedback
    fireEvent.click(document.querySelector('[data-memory-nav="sources"]')!)
    const forgetSourceBtns = await screen.findAllByRole('button', { name: en['memory.sources.forgetSource'] })
    fireEvent.click(forgetSourceBtns[0]!)
    expect(forgetSource).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: en['memory.map.confirmForget'] }))
    await waitFor(() => { expect(forgetSource).toHaveBeenCalledWith({ episodeId: 'ep-doc' }, expect.any(AbortSignal)) })

    // 5. Ask Memory: MemR3 Verified Evidence vs Unresolved Knowledge Gaps
    fireEvent.click(screen.getByRole('button', { name: new RegExp(en['memory.nav.search']) }))
    fireEvent.click(await screen.findByRole('tab', { name: en['memory.palette.tabAsk'] }))
    const askInput = screen.getByRole('textbox', { name: en['memory.ask.title'] })
    fireEvent.change(askInput, { target: { value: 'What database and staging owner does Atlas have?' } })
    fireEvent.click(screen.getByRole('button', { name: en['memory.ask.submit'] }))
    expect(await screen.findByText('Staging owner for Atlas is not recorded in memory.')).toBeTruthy()
    expect(document.querySelector('[data-unresolved-gaps]')).toBeTruthy()
    expect(document.querySelector('[data-verified-evidence]')).toBeTruthy()
    expect(screen.getByRole('button', { name: en['memory.palette.openLimit'] })).toBeTruthy()
    const sourceEvidence = document.querySelector('[data-source-evidence]')
    expect(sourceEvidence?.textContent).toContain('I measured 12 mm.')
    expect(sourceEvidence?.textContent).toMatch(/e1 · Jan \d(, 2026)? · Rin/)
    fireEvent.keyDown(window, { key: 'Escape' })

    // 6. Orsus Memory Settings (Zero API keys, v4 role labels, Storage selector, Compact Local Pack + Doctor)
    fireEvent.click(screen.getByRole('button', { name: en['memory.nav.settings'] }))
    expect(await screen.findByText(en['memory.settings.llmNoKeysNote'])).toBeTruthy()
    expect(screen.getByLabelText(en['memory.settings.llmRoleWriter'])).toBeTruthy()
    expect(screen.getByLabelText(en['memory.settings.llmRoleResolver'])).toBeTruthy()
    expect(screen.getAllByText(/gemini \/ gemini-3.5-flash/i).length).toBeGreaterThan(0)
    expect(screen.queryByPlaceholderText(/api key/i)).toBeNull()
    expect(screen.getByText(/Your earlier memories were moved over/i)).toBeTruthy()
    expect(screen.getByText(/memory search is kept light/i)).toBeTruthy()
    expect(document.querySelector('[data-settings-section="experimental"]')).toBeNull()
    expect(document.querySelector('[data-settings-section="extraction"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.downloadPack'] }))
    await waitFor(() => {
      expect(manageLocalModel).toHaveBeenCalledWith({ action: 'download' }, expect.any(AbortSignal))
    })
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.doctorRun'] }))
    await waitFor(() => {
      expect(runEngineDoctor).toHaveBeenCalledWith({}, expect.any(AbortSignal))
    })
    fireEvent.click(screen.getByLabelText(en['memory.settings.storagePostgres']))
    const pgUrlInput = screen.getByLabelText(en['memory.settings.storagePostgresUrl'])
    fireEvent.change(pgUrlInput, { target: { value: 'postgresql://orsus:test@localhost:5439/orsus_memory' } })
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.testConnection'] }))
    await waitFor(() => {
      expect(testPostgresConnection).toHaveBeenCalledWith(
        { connectionString: 'postgresql://orsus:test@localhost:5439/orsus_memory' },
        expect.any(AbortSignal),
      )
    })
    expect(await screen.findByText(/12ms/i)).toBeTruthy()
  })

  it('supports unified Memory Settings (LLM_NOT_CONFIGURED CTA, token usage, 3-tier runtime, doctor repair, backup/restore) and 5-kind Summaries view', async () => {
    const initialEngineStatus = {
      storageMode: 'embedded' as const,
      embeddedPath: '/Users/demo/.orsus/agent-memory.sqlite',
      postgresConfigured: false,
      tokenUsage: {
        totalCalls: 12,
        totalPromptTokens: 8400,
        totalCompletionTokens: 1600,
        estimatedCostUsd: 0.0085,
      },
      llm: {
        configured: false,
        availableModels: [],
        roleOverrides: {},
        offlineFallbackActive: false,
      },
      localModel: {
        tier: 'tier0_bm25' as const,
        resolvedHardwareTier: 'tier0_zero_download' as const,
        state: 'not_downloaded' as const,
        diskMb: 0,
        ramMb: 0,
        maxRecommendedDiskMb: 420,
        maxRecommendedRamMb: 600,
        lowRamProtected: false,
        lowDiskProtected: true,
        hostRamGb: 16,
        runtimeSource: 'missing' as const,
        platformSupported: true,
        tiers: [
          { tier: 'tier0_zero_download' as const, diskMb: 0, ramMb: 0, eligible: true, recommended: false, installed: true },
          { tier: 'tier1_eco' as const, diskMb: 420, ramMb: 550, eligible: true, recommended: true, installed: false },
          { tier: 'tier1_balanced' as const, diskMb: 1100, ramMb: 1800, eligible: true, recommended: false, installed: false },
        ],
      },
      doctor: {
        status: 'degraded' as const,
        database: { ready: true, detail: 'Embedded SQLite ready' },
        models: { ready: false, degraded: true, detail: 'LLM_NOT_CONFIGURED' },
        indexes: { ready: false, detail: 'FTS index needs rebuild' },
        remediationAction: 'reindex_storage' as const,
        checkedAt: '2026-12-10T00:00:00.000Z',
      },
    }

    const mentalModelList = [
      {
        modelId: 'mm-profile-1',
        modelKey: 'scope_profile',
        modelKind: 'profile' as const,
        title: 'Atlas Space Profile',
        content: 'Atlas runs embedded SQLite by default and uses Orsus configured models for reflection.',
        scopeLayer: 'space' as const,
        scopeId: 'space-1',
        sourceFactCount: 6,
        sourceObservationCount: 14,
        version: 2,
        dirty: false,
        updatedAt: '2026-12-10T10:00:00.000Z',
      },
      {
        modelId: 'mm-timeline-1',
        modelKey: 'scope_timeline',
        modelKind: 'timeline' as const,
        title: 'Space Chronological Timeline',
        content: '[2026-12-10] Switched default storage to embedded SQLite.',
        scopeLayer: 'space' as const,
        scopeId: 'space-1',
        sourceFactCount: 4,
        sourceObservationCount: 7,
        version: 3,
        dirty: false,
        updatedAt: '2026-12-10T10:05:00.000Z',
      },
      {
        modelId: 'mm-topic-1',
        modelKey: 'topic:storage',
        modelKind: 'topic' as const,
        title: 'Local-First Storage MemScene',
        content: 'Prefers embedded SQLite with FTS5; avoids Docker prerequisites on desktop.',
        scopeLayer: 'space' as const,
        scopeId: 'space-1',
        sourceFactCount: 5,
        sourceObservationCount: 9,
        version: 2,
        dirty: false,
        clusterCount: 4,
        updatedAt: '2026-12-10T10:06:00.000Z',
      },
      {
        modelId: 'mm-env-1',
        modelKey: 'env:orsus-desktop',
        modelKind: 'environment' as const,
        title: 'Orsus Desktop UI Playbook',
        content: 'Click Settings -> Models to bind a provider; run Doctor to verify FTS5 indexes.',
        scopeLayer: 'space' as const,
        scopeId: 'space-1',
        sourceFactCount: 2,
        sourceObservationCount: 3,
        version: 1,
        dirty: false,
        updatedAt: '2026-12-10T10:07:00.000Z',
      },
    ]

    const onOpenOrsusModelSettings = vi.fn()
    const updateEngineSettings = vi.fn(async (_patch: MemoryExplorerUpdateEngineSettingsRequest) => ({
      ok: true as const,
      value: initialEngineStatus,
    }))
    const manageLocalModel = vi.fn(async () => ({
      ok: true as const,
      value: {
        ...initialEngineStatus,
        localModel: {
          ...initialEngineStatus.localModel,
          tier: 'tier1_local_pack' as const,
          resolvedHardwareTier: 'tier1_eco' as const,
          state: 'ready' as const,
          runtimeSource: 'provisioned' as const,
          runtimeReleaseTag: 'b5000',
        },
      },
    }))
    const repairEngine = vi.fn(async () => ({
      ok: true as const,
      value: {
        ...initialEngineStatus,
        doctor: {
          ...initialEngineStatus.doctor,
          status: 'ready' as const,
          indexes: { ready: true, detail: 'FTS rebuilt' },
          remediationAction: undefined,
        },
      },
    }))
    const createBackup = vi.fn(async () => ({
      ok: true as const,
      value: {
        ok: true,
        backupPath: '/tmp/orsus-backup-v3.sqlite',
        bytes: 24576,
        tombstonesCount: 4,
        createdAt: '2026-12-10T02:00:00.000Z',
        detail: 'Snapshot saved.',
      },
    }))
    const restoreBackup = vi.fn(async () => ({
      ok: true as const,
      value: {
        ok: true,
        restoredFromPath: '/tmp/orsus-backup-v3.sqlite',
        factsPurgedByTombstones: 3,
        readBarrierLifted: true,
        restoredAt: '2026-12-10T02:01:00.000Z',
        detail: 'Restored cleanly; 3 deleted facts stayed purged.',
      },
    }))
    const listMentalModels = vi.fn(async () => ({ ok: true as const, value: { models: mentalModelList } }))
    const triggerReflect = vi.fn(async () => ({ ok: true as const, value: { updatedModels: mentalModelList } }))

    const port = makePort({
      getEngineStatus: vi.fn(async () => ({ ok: true as const, value: initialEngineStatus })),
      updateEngineSettings,
      manageLocalModel,
      repairEngine,
      createBackup,
      restoreBackup,
      listMentalModels,
      triggerReflect,
    })

    render(
      <MemoryExplorer
        port={port}
        lease={new AbortController().signal}
        t={t}
        onOpenOrsusModelSettings={onOpenOrsusModelSettings}
      />,
    )
    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()

    // 1. Summaries view (all 5 Mental Model kinds + plain filter pills + clusterCount badge)
    fireEvent.click(document.querySelector('[data-memory-nav="models"]')!)
    expect(await screen.findByText('Atlas Space Profile')).toBeTruthy()
    for (const [kind, label] of [
      ['profile', en['memory.models.kind.profile']],
      ['timeline', en['memory.models.kind.timeline']],
      ['topic', en['memory.models.kind.topic']],
      ['entity', en['memory.models.kind.entity']],
      ['environment', en['memory.models.kind.environment']],
    ] as const) {
      expect(document.querySelector(`[data-filter-kind="${kind}"]`)?.textContent).toContain(label)
    }
    expect(screen.getByText('Space Chronological Timeline')).toBeTruthy()
    expect(screen.getByText('Local-First Storage MemScene')).toBeTruthy()
    expect(screen.getByText('Orsus Desktop UI Playbook')).toBeTruthy()
    // A card says how many memories it stands for; how the engine grouped its sources is not shown.
    expect(document.querySelector('[data-topic-card]')!.parentElement!.textContent).toContain('6 memories')
    expect(document.querySelector('[data-models-llm-required]')).toBeTruthy()
    // Filter by Topic -> shows only topic card; filter by Entity (0 items) -> shows filtered empty state
    fireEvent.click(document.querySelector('[data-filter-kind="topic"]')!)
    expect(screen.getByText('Local-First Storage MemScene')).toBeTruthy()
    expect(screen.queryByText('Space Chronological Timeline')).toBeNull()
    fireEvent.click(document.querySelector('[data-filter-kind="entity"]')!)
    expect(document.querySelector('[data-mental-models-empty-filtered]')).toBeTruthy()
    fireEvent.click(document.querySelector('[data-filter-kind="all"]')!)
    expect(screen.getByText('Orsus Desktop UI Playbook')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['memory.models.refresh'] }))
    await waitFor(() => {
      expect(triggerReflect).toHaveBeenCalledWith({ force: true }, expect.any(AbortSignal))
    })

    // 2. Open Settings -> Engine tab: verify LLM_NOT_CONFIGURED banner + zero extractionMode/experimental toggles
    fireEvent.click(screen.getByRole('button', { name: en['memory.nav.settings'] }))
    expect(await screen.findByText(en['memory.settings.usageHeading'])).toBeTruthy()
    expect(document.querySelector('[data-llm-not-configured]')).toBeTruthy()
    expect(document.querySelector('[data-settings-section="extraction"]')).toBeNull()
    expect(document.querySelector('[data-settings-section="experimental"]')).toBeNull()
    expect(screen.getByText(en['memory.settings.lowDiskWarning'])).toBeTruthy()

    // No redundant fallback Download compact pack button when 3-tier cards are rendered
    expect(screen.queryByRole('button', { name: en['memory.settings.downloadPack'] })).toBeNull()

    // Trigger 3-tier Tier 1-Eco download (auto-provisions managed llama-server runtime)
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.downloadTierEco'] }))
    await waitFor(() => {
      expect(manageLocalModel).toHaveBeenCalledWith(
        { action: 'download', tier: 'tier1_eco', provisionRuntimeIfMissing: true },
        expect.any(AbortSignal),
      )
    })

    // Trigger Self-Healing Doctor Auto-Fix
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.doctorRepair'] }))
    await waitFor(() => {
      expect(repairEngine).toHaveBeenCalledWith({ action: 'reindex_storage' }, expect.any(AbortSignal))
    })

    // Switch to Sync & Maintenance tab -> Create Backup -> Restore Backup with Tombstone Replay
    fireEvent.click(screen.getByRole('tab', { name: en['memory.settings.tabEngine'] }))
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.createBackup'] }))
    await waitFor(() => { expect(createBackup).toHaveBeenCalledWith({}, expect.any(AbortSignal)) })
    expect(await screen.findByText('/tmp/orsus-backup-v3.sqlite')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['memory.settings.restoreAction'] }))
    await waitFor(() => {
      expect(restoreBackup).toHaveBeenCalledWith(
        { backupPath: '/tmp/orsus-backup-v3.sqlite', replayTombstones: true },
        expect.any(AbortSignal),
      )
    })
    expect((await screen.findAllByText(t('memory.toast.backupRestored', { purged: 3 }))).length).toBeGreaterThan(0)
    expect(screen.queryByText('Restored cleanly; 3 deleted facts stayed purged.')).toBeNull()

    // Switch back to Engine & Models tab and click direct Orsus Model Settings CTA inside LLM_NOT_CONFIGURED banner
    fireEvent.click(screen.getByRole('tab', { name: en['memory.settings.tabRuntime'] }))
    const dialogCta = document.querySelector('[data-llm-not-configured] button') as HTMLButtonElement
    fireEvent.click(dialogCta)
    expect(onOpenOrsusModelSettings).toHaveBeenCalledTimes(1)
  })

  it('keeps sidebar All, Scope, and Cluster counts strictly aligned with active visible facts after superseding and deletion', async () => {
    const activeFactA = {
      ...sampleSnapshot.facts[0]!,
      id: 'fact-active-a',
      scopeLayer: 'space' as const,
      statement: 'Orsus defaults to embedded SQLite.',
      entities: ['Orsus', 'Embedded SQLite'],
      invalidAt: undefined,
      archivedAt: undefined,
    }
    const activeFactB = {
      ...sampleSnapshot.facts[0]!,
      id: 'fact-active-b',
      scopeLayer: 'space' as const,
      statement: 'Orsus supports optional ParadeDB PG17.',
      entities: ['Orsus', 'ParadeDB PG17'],
      invalidAt: undefined,
      archivedAt: undefined,
    }
    const supersededFact = {
      ...sampleSnapshot.facts[0]!,
      id: 'fact-superseded',
      scopeLayer: 'space' as const,
      statement: 'Legacy PostgreSQL 15 requirement.',
      entities: ['Orsus'],
      invalidAt: '2026-11-01T00:00:00.000Z',
    }
    let currentFacts = [activeFactA, activeFactB, supersededFact]
    const buildSnap = (): MemoryExplorerSnapshot => ({
      ...sampleSnapshot,
      facts: currentFacts,
      communities: [{
        id: 'comm-orsus',
        label: 'Orsus · Embedded SQLite',
        summary: 'Core storage cluster',
        colorIndex: 0,
        memberEntities: ['Orsus', 'Embedded SQLite', 'ParadeDB PG17'],
        factCount: 99, // Deliberately stale server count — UI must recompute from active visible facts
        activeEdgeCount: 2,
      }],
    })
    const port = makePort({
      listMemories: vi.fn(async () => ({ ok: true as const, value: buildSnap() })),
      forgetMemory: vi.fn(async ({ factId }: { factId: string }) => {
        currentFacts = currentFacts.filter(f => f.id !== factId)
        return { ok: true as const, value: { ok: true as const } }
      }),
    })

    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    await screen.findByText('Orsus defaults to embedded SQLite.')

    // Superseded fact is excluded: header + All Memories + Space + Cluster must all show 2 (never 3 or 99)
    expect(document.querySelector('[data-memory-nav="all"]')?.textContent).toContain('2')
    expect(document.querySelector('[data-memory-nav="layer:space"]')?.textContent).toContain('2')
    expect(document.querySelector('[data-memory-nav="comm:comm-orsus"]')?.textContent).toContain('2')
    expect(document.querySelectorAll('[data-memory-card]')).toHaveLength(2)

    // Delete one active fact and confirm all counts drop strictly in lockstep to 1
    fireEvent.click(screen.getByText('Orsus supports optional ParadeDB PG17.'))
    const inspector = await screen.findByLabelText(en['memory.aria.detail'])
    fireEvent.click(within(inspector).getByRole('button', { name: en['memory.fact.delete'] }))
    fireEvent.click(screen.getByRole('button', { name: en['memory.map.confirmForget'] }))
    await waitFor(() => { expect(document.querySelectorAll('[data-memory-card]')).toHaveLength(1) })
    expect(document.querySelector('[data-memory-nav="all"]')?.textContent).toContain('1')
    expect(document.querySelector('[data-memory-nav="layer:space"]')?.textContent).toContain('1')
    expect(document.querySelector('[data-memory-nav="comm:comm-orsus"]')?.textContent).toContain('1')
  })

  it('uses calm flat canvas tokens, container queries, dsw-enter, and a quiet doctor footer that opens settings', async () => {
    const cssText = readFileSync(
      resolve(process.cwd(), 'packages/experimental/client-ui-knowledge/src/client/memory/components/MemoryWorkspace.module.css'),
      'utf8',
    )
    expect(cssText).not.toContain('var(--dsw-bg-surface)')
    expect(cssText).not.toContain('color-mix(')
    expect(cssText).not.toContain('@keyframes memEnter')
    expect(cssText).not.toContain('@media (max-width:')
    expect(cssText).toContain('animation: dsw-enter')
    // Docked beside a 1300px window's workspace (about 1000px), so the navigation stays usable with details open.
    expect(cssText).toContain('@container memory-workspace (max-width: 900px) {\n  .inspectorBackdrop')
    expect(cssText).toContain('container-name: memory-workspace;')
    expect(cssText).toContain('container-name: memory-settings;')
    expect(cssText).toContain('--dsw-focus-ring-color')

    const healthyPort = makePort()
    const { unmount } = render(<MemoryExplorer port={healthyPort} lease={new AbortController().signal} t={t} />)
    await screen.findByText(sampleSnapshot.facts[0]!.statement)
    expect(document.querySelector('[data-memory-explorer]')?.getAttribute('data-memory-calm')).toBe('true')
    const healthLine = await waitFor(() => {
      const el = document.querySelector('[data-memory-health-line]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })
    expect(healthLine.getAttribute('data-health-status')).toBe('ready')
    expect(healthLine.textContent).toContain(en['memory.page.ready'])
    // A ready engine is reported after the last row, inside the scrolled list.
    expect(healthLine.previousElementSibling).not.toBeNull()
    expect(healthLine.parentElement?.textContent).toContain(sampleSnapshot.facts[0]!.statement)
    unmount()

    const degradedPort = makePort({
      getEngineStatus: vi.fn(async () => ({
        ok: true as const,
        value: {
          ...DEFAULT_STUB_ENGINE_STATUS,
          doctor: { ...DEFAULT_STUB_ENGINE_STATUS.doctor, status: 'degraded' as const },
        },
      })),
    })
    render(<MemoryExplorer port={degradedPort} lease={new AbortController().signal} t={t} />)
    await screen.findByText(sampleSnapshot.facts[0]!.statement)
    const degradedLine = await waitFor(() => {
      const el = document.querySelector('[data-memory-health-line]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })
    expect(degradedLine.getAttribute('data-health-status')).toBe('degraded')
    // A failed check is raised above the list, outside the scrolled rows.
    expect(degradedLine.parentElement?.textContent).not.toContain(sampleSnapshot.facts[0]!.statement)
    fireEvent.click(within(degradedLine).getByRole('button', { name: en['memory.page.healthDetails'] }))
    expect(await screen.findByRole('tab', { name: en['memory.settings.tabRuntime'] })).toBeTruthy()
  })

  it('lets the person close the degraded line until the reported state changes', async () => {
    localStorage.clear()
    const portFor = (doctor: Partial<(typeof DEFAULT_STUB_ENGINE_STATUS)['doctor']>) => makePort({
      getEngineStatus: vi.fn(async () => ({
        ok: true as const,
        value: { ...DEFAULT_STUB_ENGINE_STATUS, doctor: { ...DEFAULT_STUB_ENGINE_STATUS.doctor, ...doctor } },
      })),
    })
    const open = async (port: ReturnType<typeof makePort>) => {
      const view = render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
      await screen.findByText(sampleSnapshot.facts[0]!.statement)
      await waitFor(() => { expect(port.getEngineStatus).toHaveBeenCalled() })
      await act(async () => { await Promise.resolve() })
      return view
    }
    const line = () => document.querySelector<HTMLElement>('[data-memory-health-line]')
    const first = await open(portFor({ status: 'degraded' }))
    await waitFor(() => { expect(line()).not.toBeNull() })
    fireEvent.click(within(line()!).getByRole('button', { name: en['memory.page.closeNotice'] }))
    expect(line()).toBeNull()
    first.unmount()

    const same = await open(portFor({ status: 'degraded', checkedAt: '2030-01-01T00:00:00.000Z' }))
    expect(line()).toBeNull()
    same.unmount()

    const changed = await open(portFor({ status: 'degraded', database: { ready: false, detail: 'closed' } }))
    await waitFor(() => { expect(line()).not.toBeNull() })
    changed.unmount()

    // Recovery forgets the closed state, so the same problem is reported again.
    const recovered = await open(portFor({ status: 'ready' }))
    await waitFor(() => { expect(line()?.getAttribute('data-health-status')).toBe('ready') })
    expect(within(line()!).queryByRole('button', { name: en['memory.page.closeNotice'] })).toBeNull()
    recovered.unmount()
    await open(portFor({ status: 'degraded' }))
    await waitFor(() => { expect(line()).not.toBeNull() })
  })
})

describe('the recall limit in the Ask palette', () => {
  it('names the setting that holds the limit and opens it', async () => {
    render(<MemoryExplorer port={makePort()} lease={new AbortController().signal} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(en['memory.nav.search']) }))
    fireEvent.click(await screen.findByRole('tab', { name: en['memory.palette.tabAsk'] }))
    fireEvent.change(screen.getByRole('textbox', { name: en['memory.ask.title'] }), { target: { value: 'Atlas?' } })
    fireEvent.click(screen.getByRole('button', { name: en['memory.ask.submit'] }))
    fireEvent.click(await screen.findByRole('button', { name: en['memory.palette.openLimit'] }))
    expect(await screen.findByRole('tab', { name: en['memory.settings.tabRuntime'], selected: true })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: en['memory.ask.title'] })).toBeNull()
  })
})

describe('MemoryExplorer history', () => {
  it('opens the dated history view from the overflow menu and leaves it through the sidebar', async () => {
    render(<MemoryExplorer port={makeStubKnowledgePort()} lease={new AbortController().signal} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: en['memory.toolbar.more'] }))
    fireEvent.click(screen.getByRole('menuitem', { name: en['memory.tab.history'] }))
    expect(await screen.findByRole('group', { name: en['memory.page.quickDates'] })).toBeTruthy()
  })
})

describe('MemoryExplorer detail shortcut', () => {
  it('toggles the detail panel with "]" and leaves typing and browser shortcuts alone', async () => {
    render(
      <>
        <div contentEditable="true" suppressContentEditableWarning tabIndex={0} data-testid="draft" />
        <div contentEditable="plaintext-only" suppressContentEditableWarning tabIndex={0} data-testid="inline" />
        <MemoryExplorer port={makeStubKnowledgePort()} lease={new AbortController().signal} t={t} />
      </>,
    )
    await screen.findByRole('button', { name: en['memory.toolbar.more'] })
    const open = (): boolean => screen.queryByLabelText(en['memory.aria.detail']) !== null
    expect(open()).toBe(false)
    const draft = screen.getByTestId('draft')
    draft.focus()
    // `fireEvent` answers false when a listener cancelled the key.
    expect(fireEvent.keyDown(draft, { key: ']' })).toBe(true)
    expect(open()).toBe(false)
    const inline = screen.getByTestId('inline')
    inline.focus()
    expect(fireEvent.keyDown(inline, { key: ']' })).toBe(true)
    expect(open()).toBe(false)
    inline.blur()
    expect(fireEvent.keyDown(document.body, { key: ']', metaKey: true })).toBe(true)
    expect(open()).toBe(false)
    expect(fireEvent.keyDown(document.body, { key: ']', ctrlKey: true, altKey: true })).toBe(false)
    expect(open()).toBe(true)
    // An input method that reports its key only as code 229 keeps it.
    expect(fireEvent.keyDown(document.body, { key: ']', keyCode: 229 })).toBe(true)
    expect(open()).toBe(true)
    fireEvent.keyDown(document.body, { key: ']' })
    await waitFor(() => { expect(open()).toBe(false) })
  })
})

describe('MemoryExplorer list controls', () => {
  const open = async (port: KnowledgePort = makePort()) => {
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()
    return port
  }
  const cards = () => document.querySelectorAll('[data-memory-card]').length

  it('narrows the list by type, scope and trust from the filter popover, and clears the choice', async () => {
    await open()
    const all = cards()
    fireEvent.click(screen.getByRole('button', { name: en['memory.toolbar.filter'] }))
    const popover = screen.getByRole('dialog', { name: en['memory.filter.title'] })
    const row = (label: string) => within(popover).getByRole('button', { name: new RegExp(`^${label}\\d+$`) })
    for (const label of [en['memory.kind.preference'], en['memory.layer.agent']]) {
      fireEvent.click(row(label))
      await waitFor(() => { expect(cards()).toBeLessThan(all) })
      fireEvent.click(within(popover).getByRole('button', { name: en['memory.filter.clear'] }))
      await waitFor(() => { expect(cards()).toBe(all) })
    }
    fireEvent.click(within(popover).getByRole('button', { name: en['memory.filter.trust'] }))
    fireEvent.click(screen.getByRole('option', { name: en['memory.trust.untrusted'] }))
    await waitFor(() => { expect(cards()).toBeLessThan(all) })
    // An input method that reports Escape only as code 229 keeps it.
    fireEvent.keyDown(window, { key: 'Escape', keyCode: 229 })
    expect(screen.getByRole('dialog', { name: en['memory.filter.title'] })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: en['memory.filter.title'] })).toBeNull()
  })

  it('keeps the known statement or rejects the incoming one, citing a source that has no reference', async () => {
    const { candidateStatement: _none, ...held } = sampleSnapshot.governanceQueue![0]!
    const item = { ...held, sourceCitations: [{ ref: '', excerpt: 'Said in passing.' }, { ref: 'chat 4', excerpt: 'Agreed.' }] }
    const value = { ...sampleSnapshot, governanceQueue: [item] }
    const port = await open(makePort({ listMemories: vi.fn(async () => ({ ok: true as const, value })) }))
    fireEvent.click(document.querySelector('[data-memory-nav="review"]')!)
    expect(await screen.findByText('Said in passing.')).toBeTruthy()
    expect(screen.getByText('chat 4')).toBeTruthy()
    for (const [label, action] of [[en['memory.review.keepExisting'], 'keep-existing'], [en['memory.review.reject'], 'reject']] as const) {
      fireEvent.click(screen.getByRole('button', { name: label }))
      await waitFor(() => {
        expect(port.resolveGovernance).toHaveBeenLastCalledWith({ itemId: 'gov-1', action }, expect.any(AbortSignal))
      })
    }
  })

  it('exports from the engine settings in either format', async () => {
    const port = await open()
    fireEvent.click(screen.getByRole('button', { name: en['memory.nav.settings'] }))
    fireEvent.click(await screen.findByRole('tab', { name: en['memory.settings.tabEngine'] }))
    for (const [label, format] of [[en['memory.toolbar.exportMarkdown'], 'markdown'], [en['memory.toolbar.exportJson'], 'json']] as const) {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: label })) })
      expect(port.exportMemories).toHaveBeenLastCalledWith(expect.objectContaining({ format }), expect.any(AbortSignal))
    }
  })

  it('shows when a replaced memory stopped being true', async () => {
    const ended = { ...sampleSnapshot.facts[0]!, invalidAt: '2026-11-01T08:00:00.000Z' }
    const value = { ...sampleSnapshot, facts: [ended] }
    render(<MemoryExplorer port={makePort({ listMemories: vi.fn(async () => ({ ok: true as const, value })) })}
      lease={new AbortController().signal} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: en['memory.toolbar.filter'] }))
    fireEvent.click(screen.getByRole('button', { name: en['memory.filter.status.archived'] }))
    fireEvent.click(await screen.findByText('Project Atlas deploys on PostgreSQL 16.'))
    const detail = screen.getByLabelText(en['memory.aria.detail'])
    expect(within(detail).getByText(en['memory.inspector.prop.invalidAt'])).toBeTruthy()
    expect(within(detail).getByText(en['memory.inspector.status.archived'])).toBeTruthy()
  })

  it('ignores Windows AltGr+K and Chinese IME keyCode 229 on the palette shortcut, and retries detailsErrorBanner', async () => {
    let failDetails = true
    const port = makePort({
      listMemories: vi.fn(async (request: MemoryExplorerListRequest) => {
        if (request.lite === false && failDetails) {
          return { ok: false as const, error: { code: 'knowledge/unavailable', message: 'busy' } }
        }
        return { ok: true as const, value: sampleSnapshot }
      }),
    })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()

    // Windows AltGr+K (ctrlKey + altKey) and Chinese IME composition (keyCode 229) must not open the palette.
    expect(fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true, altKey: true })).toBe(true)
    expect(screen.queryByRole('textbox', { name: en['memory.palette.title'] })).toBeNull()
    expect(fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true, keyCode: 229 })).toBe(true)
    expect(screen.queryByRole('textbox', { name: en['memory.palette.title'] })).toBeNull()

    // Plain Ctrl+K opens and closes the palette on Windows/Linux.
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })
    expect(await screen.findByRole('textbox', { name: en['memory.palette.title'] })).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })
    await waitFor(() => {
      expect(screen.queryByRole('textbox', { name: en['memory.palette.title'] })).toBeNull()
    })

    // Background details read failure renders detailsErrorBanner with working Retry action.
    const alert = await screen.findByRole('alert')
    expect(alert.hasAttribute('data-details-error')).toBe(true)
    failDetails = false
    fireEvent.click(within(alert).getByRole('button', { name: en.retry }))
    await waitFor(() => {
      expect(document.querySelector('[data-details-error]')).toBeNull()
    })
  })
})
