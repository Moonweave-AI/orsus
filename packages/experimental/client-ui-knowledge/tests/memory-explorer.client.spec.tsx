// @vitest-environment jsdom
/** Interactive Client UI tests for the clean 3-view Mem0 + Zep MemoryExplorer and MemoryGraphView. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { brandString } from '@moonweaveai/orsus-brand'
import type { KnowledgeAnswer, MemoryExplorerListRequest, MemoryExplorerSnapshot } from '../src/types.ts'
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
      entities: ['Atlas', 'PostgreSQL'],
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
      entities: ['Atlas', 'MySQL'],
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
      entities: ['Atlas', 'MySQL'],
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
  communities: [
    {
      id: 'community-1-atlas',
      label: 'Atlas · PostgreSQL 16',
      summary: '2 entities (Atlas, PostgreSQL 16) connected via uses_db (1 active edges, 1 facts).',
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
      summary: 'Core workspace platform running on PostgreSQL 16 after migrating off MySQL 8.',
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
      value: { promoted: 0, merged: 0, invalidatedCount: 0, decayed: 0, contradictions: [], summary: '' },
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

function firstElement(elements: readonly HTMLElement[]): HTMLElement {
  const head = elements[0]
  if (head === undefined) throw new Error('expected at least one matching element')
  return head
}

describe('MemoryExplorer 3-view Mem0 + Zep UI', () => {
  it('renders clean minimal header, 4 human scope pills, 3 view tabs, and zero developer debug clutter', async () => {
    const port = makePort()
    const lease = new AbortController()
    render(<MemoryExplorer port={port} lease={lease.signal} t={t} />)

    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()

    // Minimal auto-sync status pill & 4 simple human scope pills
    expect(document.querySelector('[data-auto-sync-status="true"]')?.textContent).toContain('Loaded 3 memories · 6 entities')
    expect(document.querySelectorAll('[data-scope-pill]').length).toBe(4)

    // Exactly 3 view tabs (Memories | Knowledge Graph & Entities | Sources)
    expect(document.querySelectorAll('[data-memory-view-tab]').length).toBe(3)

    // No 0/400 token vault boxes or manual consolidation dropdowns
    expect(document.querySelector('[data-vault-grid="true"]')).toBeNull()
    expect(screen.queryByText(/Consolidate Now/i)).toBeNull()

    // Scope filtering switches cleanly
    fireEvent.click(screen.getByRole('button', { name: en['memory.scope.personal'] }))
    await waitFor(() => {
      expect(port.listMemories).toHaveBeenCalledWith(
        { layer: 'global', includeArchived: false, limit: 150 },
        expect.any(AbortSignal),
      )
    })
  })

  it('shows conversation titles and appends later fact pages without losing existing rows', async () => {
    const next = brandString<NonNullable<MemoryExplorerSnapshot['next']>>('fact-archived')
    const port = makePort({ listMemories: vi.fn(async (request: MemoryExplorerListRequest) => ({
      ok: true as const,
      value: request.after === undefined ? { ...sampleSnapshot, next } : {
        ...sampleSnapshot,
        facts: [{ ...sampleSnapshot.facts[0]!, id: 'fact-next', statement: 'A memory beyond the first page.' }],
      },
    })) })
    const lease = new AbortController()
    render(<MemoryExplorer port={port} lease={lease.signal} t={t} />)
    expect(await screen.findByRole('button', { name: 'Release planning' })).toBeTruthy()
    expect(screen.queryByText('ses-1')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['memory.loadMore'] }))
    expect(await screen.findByText('A memory beyond the first page.')).toBeTruthy()
    expect(screen.getByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: en['memory.loadMore'] })).toBeNull()
    expect(port.listMemories).toHaveBeenLastCalledWith(expect.objectContaining({ after: next }), expect.any(AbortSignal))
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en['memory.view.sources']) }))
    expect(screen.getByText('Release planning')).toBeTruthy()
  })

  it('keeps loaded records visible and permits retry after a later page fails', async () => {
    const next = brandString<NonNullable<MemoryExplorerSnapshot['next']>>('fact-archived')
    const port = makePort({ listMemories: vi.fn(async (request: MemoryExplorerListRequest) => request.after === undefined
      ? { ok: true as const, value: { ...sampleSnapshot, next } }
      : { ok: false as const, error: { code: 'knowledge/unavailable', message: 'unavailable', details: { stage: 'memory-search' } } }) })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: en['memory.loadMore'] }))
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()
    expect(screen.getByRole('button', { name: en['memory.loadMore'] }).hasAttribute('disabled')).toBe(false)
  })

  it('discards an in-flight continuation after the scope changes', async () => {
    const next = brandString<NonNullable<MemoryExplorerSnapshot['next']>>('fact-archived')
    let finishPage: ((value: { ok: true; value: MemoryExplorerSnapshot }) => void) | undefined
    const laterPage = new Promise<{ ok: true; value: MemoryExplorerSnapshot }>((resolve) => { finishPage = resolve })
    const port = makePort({ listMemories: vi.fn(async (request: MemoryExplorerListRequest) => {
      if (request.after !== undefined) return laterPage
      return { ok: true as const, value: request.layer === 'global' ? {
        ...sampleSnapshot, facts: [sampleSnapshot.facts[1]!],
      } : { ...sampleSnapshot, next } }
    }) })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    fireEvent.click(await screen.findByRole('button', { name: en['memory.loadMore'] }))
    fireEvent.click(screen.getByRole('button', { name: en['memory.scope.personal'] }))
    await waitFor(() => { expect(screen.queryByText('Project Atlas deploys on PostgreSQL 16.')).toBeNull() })
    await act(async () => {
      finishPage?.({ ok: true, value: { ...sampleSnapshot, facts: [{ ...sampleSnapshot.facts[1]!, statement: 'Obsolete page result' }] } })
      await laterPage
    })
    expect(screen.queryByText('Obsolete page result')).toBeNull()
    expect(screen.getByText('User prefers concise bilingual release summaries.')).toBeTruthy()
  })

  it('keeps entities without relationships reachable in the graph', () => {
    render(<MemoryGraphView edges={[]} facts={sampleSnapshot.facts} t={t} />)
    expect(screen.getByRole('img', { name: en['memory.aria.graph'] })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'User' })).toBeTruthy()
  })

  it('aggregates repeated relationship evidence and keeps entity label cards apart', () => {
    const edges = Array.from({ length: 180 }, (_, index) => ({
      ...sampleSnapshot.edges[1]!, id: `edge-${index}`, sourceEntity: 'Release',
      targetEntity: `Research topic ${String(index % 12 + 1).padStart(2, '0')}`,
      factId: `fact-${index}`,
    }))
    const facts = edges.map((edge, index) => ({
      ...sampleSnapshot.facts[0]!, id: `fact-${index}`, statement: `Evidence ${index}`,
      entities: [edge.sourceEntity, edge.targetEntity],
    }))
    render(<MemoryGraphView edges={edges} facts={facts} t={t} />)
    const relationships = [...document.querySelectorAll('[data-edge-id]')]
    expect(relationships).toHaveLength(12)
    expect(relationships.every(edge => edge.getAttribute('data-edge-count') === '15')).toBe(true)
    const cards = [...document.querySelectorAll('[data-graph-node-card]')].map(card => ({
      x: Number(card.getAttribute('x')), y: Number(card.getAttribute('y')),
      width: Number(card.getAttribute('width')), height: Number(card.getAttribute('height')),
    }))
    expect(cards).toHaveLength(13)
    for (const [index, card] of cards.entries()) {
      for (const other of cards.slice(index + 1)) {
        const overlapX = Math.min(card.x + card.width, other.x + other.width) - Math.max(card.x, other.x)
        const overlapY = Math.min(card.y + card.height, other.y + other.height) - Math.max(card.y, other.y)
        expect(overlapX > 0 && overlapY > 0).toBe(false)
      }
    }
    fireEvent.click(relationships[0]!)
    const inspector = document.querySelector('[data-graph-inspector]')
    expect(inspector?.textContent).toContain('15 relationship records')
    expect(inspector?.querySelectorAll('li')).toHaveLength(15)
  })

  it('supports CRUD actions and opens the Bi-Temporal Detail Drawer with superseded history', async () => {
    const port = makePort()
    const lease = new AbortController()
    render(<MemoryExplorer port={port} lease={lease.signal} t={t} />)

    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()

    // Clicking a memory card opens the Bi-Temporal Slide-Over Detail Sheet
    fireEvent.click(screen.getByText('Project Atlas deploys on PostgreSQL 16.'))
    const drawer = document.querySelector('[data-memory-detail-drawer="true"]')
    expect(drawer).toBeTruthy()
    expect(drawer?.textContent).toContain('Bi-Temporal History')
    expect(drawer?.textContent).toContain('Project Atlas deploys on MySQL 8.')
    expect(drawer?.textContent).toContain('Atlas Architecture')

    // Inline Edit, Pin, Pause Recall, Delete, and Restore
    fireEvent.click(firstElement(screen.getAllByRole('button', { name: en['memory.fact.more'] })))
    fireEvent.click(screen.getByRole('menuitem', { name: en['memory.fact.edit'] }))
    const statementEditor = screen.getByRole('textbox', { name: en['memory.create.statement'] })
    fireEvent.change(statementEditor, { target: { value: 'Project Atlas deploys on PostgreSQL 17.' } })
    fireEvent.click(screen.getByRole('button', { name: en['memory.fact.save'] }))
    await waitFor(() => {
      expect(port.updateMemory).toHaveBeenCalledWith(
        { factId: 'fact-1', statement: 'Project Atlas deploys on PostgreSQL 17.', entities: ['Atlas', 'PostgreSQL'] },
        expect.any(AbortSignal),
      )
    })

    fireEvent.click(firstElement(screen.getAllByRole('button', { name: en['memory.fact.more'] })))
    fireEvent.click(screen.getByRole('menuitem', { name: en['memory.fact.pin'] }))
    await waitFor(() => { expect(port.pinMemory).toHaveBeenCalledWith({ factId: 'fact-1', pinned: true }, expect.any(AbortSignal)) })

    fireEvent.click(firstElement(screen.getAllByRole('button', { name: en['memory.fact.more'] })))
    fireEvent.click(screen.getByRole('menuitem', { name: en['memory.fact.pause'] }))
    await waitFor(() => { expect(port.pauseMemory).toHaveBeenCalledWith({ factId: 'fact-1', paused: true }, expect.any(AbortSignal)) })

    fireEvent.click(firstElement(screen.getAllByRole('button', { name: en['memory.fact.more'] })))
    fireEvent.click(screen.getByRole('menuitem', { name: en['memory.fact.delete'] }))
    await waitFor(() => { expect(port.forgetMemory).toHaveBeenCalledWith({ factId: 'fact-1' }, expect.any(AbortSignal)) })

    fireEvent.click(document.querySelector('[data-memory-menu="fact-archived"]')!)
    fireEvent.click(screen.getByRole('menuitem', { name: en['memory.fact.restore'] }))
    await waitFor(() => { expect(port.restoreMemory).toHaveBeenCalledWith({ factId: 'fact-archived' }, expect.any(AbortSignal)) })

    // Add memory inline form
    fireEvent.click(screen.getByRole('button', { name: en['memory.addMemory'] }))
    fireEvent.change(screen.getByPlaceholderText(en['memory.create.statementPlaceholder']), {
      target: { value: 'Orsus owns Atlas API.' },
    })
    fireEvent.change(screen.getByLabelText(en['memory.create.relationSource']), { target: { value: 'Orsus' } })
    fireEvent.change(screen.getByLabelText(en['memory.create.relationName']), { target: { value: 'owns' } })
    fireEvent.change(screen.getByLabelText(en['memory.create.relationTarget']), { target: { value: 'Atlas API' } })
    fireEvent.click(screen.getByRole('button', { name: en['memory.create.submit'] }))
    await waitFor(() => {
      expect(port.createMemory).toHaveBeenCalledWith(
        expect.objectContaining({
          statement: 'Orsus owns Atlas API.',
          relationSource: 'Orsus',
          relationName: 'owns',
          relationTarget: 'Atlas API',
        }),
        expect.any(AbortSignal),
      )
    })
  })

  it('renders Knowledge Graph + Entity Inspector narrative summaries + Ask Memory assistant + Sources stream', async () => {
    const port = makePort()
    const openSession = vi.fn(async () => {})
    const close = vi.fn()
    const lease = new AbortController()
    render(<MemoryExplorer port={port} lease={lease.signal} t={t} onOpenSession={openSession} onClose={close} />)

    await screen.findByText('Project Atlas deploys on PostgreSQL 16.')

    // View 2: Knowledge Graph & Entities
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en['memory.view.graph']) }))
    expect(screen.getByRole('img', { name: en['memory.aria.graph'] })).toBeTruthy()
    expect(document.querySelector('[data-community-halo="community-1-atlas"]')).toBeTruthy()

    // Zoom & subtle asOf time-travel slider
    fireEvent.click(screen.getByRole('button', { name: en['memory.graph.zoomIn'] }))
    expect(screen.getByText('120%')).toBeTruthy()
    const slider = document.querySelector('[data-graph-asof-slider="true"]') as HTMLInputElement
    expect(slider).toBeTruthy()
    fireEvent.change(slider, { target: { value: '0' } })
    expect(document.querySelector('[data-edge-id="edge-old"]')).toBeTruthy()
    expect(document.querySelector('[data-edge-id="edge-new"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en['memory.graph.jumpLive'] }))

    // Click entity in directory -> Entity Inspector shows auto-synthesized narrative summary
    fireEvent.click(document.querySelector('[data-entity-dir-item="Atlas"]')!)
    expect(screen.getByText('Core workspace platform running on PostgreSQL 16 after migrating off MySQL 8.')).toBeTruthy()

    // Built-in Ask Memory assistant runs live RRF + MMR + PPR and highlights supporting subgraph
    const askInput = document.querySelector('[data-ask-memory-input="true"]') as HTMLInputElement
    fireEvent.change(askInput, { target: { value: 'Which database does Atlas use?' } })
    fireEvent.click(document.querySelector('[data-ask-memory-submit="true"]')!)
    await waitFor(() => {
      expect(port.traceRecall).toHaveBeenCalledWith(
        expect.objectContaining({ query: 'Which database does Atlas use?' }),
        expect.any(AbortSignal),
      )
    })
    await waitFor(() => {
      const resultBox = document.querySelector('[data-ask-memory-result="true"]')
      expect(resultBox?.textContent).toContain('Project Atlas deploys on PostgreSQL 16.')
      expect(document.querySelector('[data-node-highlighted="true"]')).toBeTruthy()
    })

    // View 3: Sources (automatically ingested episodes stream + open session)
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en['memory.view.sources']) }))
    expect(screen.getByText('[文档] Atlas Architecture — Migrated transactional storage to PostgreSQL 16.')).toBeTruthy()
    expect(screen.getByText('[会话] Discussed release summary formatting preferences.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['memory.sources.openSession'] }))
    await waitFor(() => {
      expect(openSession).toHaveBeenCalledWith('ses-1', 1, expect.any(AbortSignal))
      expect(close).toHaveBeenCalledOnce()
    })
  })

  it('shows a clean retry error state instead of hanging on loading when listMemories fails', async () => {
    const port = makePort({
      listMemories: vi.fn(async () => ({
        ok: false as const,
        error: { code: 'knowledge/unavailable', message: 'unavailable', details: { stage: 'memory-search' } },
      })),
    })
    const lease = new AbortController()
    render(<MemoryExplorer port={port} lease={lease.signal} t={t} />)

    expect(await screen.findByRole('button', { name: en.retry })).toBeTruthy()
    expect(screen.queryByText(en['memory.loading'])).toBeNull()
  })
})
