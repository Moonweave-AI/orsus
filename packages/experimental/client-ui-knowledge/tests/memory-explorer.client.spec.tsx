// @vitest-environment jsdom
/** Interactive Client UI tests for MemoryExplorer and MemoryGraphView across all 5 views. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { brandString } from '@moonweaveai/orsus-brand'
import type { KnowledgeAnswer, MemoryExplorerSnapshot } from '../src/types.ts'
import { MemoryExplorer } from '../src/client/MemoryExplorer.tsx'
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
      sourceSessionId: 'ses-1',
      sourceSeq: 3,
    },
    {
      id: 'fact-2',
      statement: 'Project Atlas deploys on MySQL 8.',
      entities: ['Atlas', 'MySQL'],
      entity: 'Atlas',
      predicate: 'database',
      scopeLayer: 'project',
      scopeId: 'space-1',
      kind: 'fact',
      trust: 'untrusted',
      pinned: false,
      accessCount: 1,
      validFrom: '2026-11-02T08:00:00.000Z',
      sourceSessionId: 'ses-2',
      sourceSeq: 5,
    },
    {
      id: 'fact-archived',
      statement: 'Legacy SQLite 2 schema retired.',
      entities: ['Legacy'],
      scopeLayer: 'global',
      scopeId: 'default',
      kind: 'fact',
      trust: 'verified',
      pinned: false,
      accessCount: 2,
      validFrom: '2026-10-01T08:00:00.000Z',
      invalidAt: '2026-10-20T08:00:00.000Z',
      archivedAt: '2026-10-20T08:00:00.000Z',
      sourceSessionId: 'ses-0',
      sourceSeq: 1,
    },
  ],
  episodes: [
    {
      id: 'ep-1',
      sessionId: 'ses-1',
      fromSeq: 1,
      toSeq: 14,
      summary: 'Finalized database migration plan for Project Atlas.',
      trust: 'internal',
      recordedAt: '2026-11-01T09:30:00.000Z',
    },
  ],
  procedures: [
    {
      id: 'proc-1',
      name: 'Release verification',
      skill: 'release-check',
      description: 'Run full typecheck, unit tests, and migration verification.',
      trust: 'verified',
      scopeLayer: 'project',
      scopeId: 'space-1',
      successes: 9,
      failures: 1,
      lastOutcomeAt: '2026-11-03T10:00:00.000Z',
      recordedAt: '2026-10-15T10:00:00.000Z',
    },
  ],
  edges: [
    {
      id: 'edge-old',
      scopeLayer: 'project',
      scopeId: 'space-1',
      sourceEntity: 'Atlas',
      relation: 'uses_db',
      targetEntity: 'MySQL 8',
      factId: 'fact-2',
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
  contradictions: [
    {
      entity: 'Atlas',
      predicate: 'database',
      preferred: 'fact-1',
      facts: ['fact-1', 'fact-2'],
    },
  ],
  consolidationRuns: [
    {
      id: 'run-1',
      scopeKey: 'project:space-1',
      startedAt: '2026-11-04T03:00:00.000Z',
      finishedAt: '2026-11-04T03:00:02.000Z',
      promotedCount: 2,
      mergedCount: 1,
      invalidatedCount: 1,
      contradictions: [],
      summary: 'Consolidated project:space-1: promoted 2, merged 1, invalidated 1.',
    },
  ],
  vaults: [
    { layer: 'global', activeCount: 1, pausedCount: 0, protectedCount: 0, usedTokens: 12, budgetTokens: 400, isolationMode: 'inheritable' },
    { layer: 'space', activeCount: 0, pausedCount: 0, protectedCount: 0, usedTokens: 0, budgetTokens: 600, isolationMode: 'strict-space' },
    { layer: 'project', activeCount: 2, pausedCount: 0, protectedCount: 1, usedTokens: 28, budgetTokens: 800, isolationMode: 'strict-space' },
    { layer: 'agent', activeCount: 0, pausedCount: 0, protectedCount: 0, usedTokens: 0, budgetTokens: 600, isolationMode: 'strict-space' },
    { layer: 'session', activeCount: 0, pausedCount: 0, protectedCount: 0, usedTokens: 0, budgetTokens: 600, isolationMode: 'strict-space' },
  ],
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
  governanceQueue: [
    {
      id: 'gov-prop-1',
      kind: 'protected-update',
      status: 'pending',
      scopeLayer: 'project',
      scopeId: 'space-1',
      entity: 'Atlas',
      predicate: 'database',
      targetFactId: 'fact-1',
      existingStatement: 'Project Atlas deploys on PostgreSQL 16.',
      candidateStatement: 'Project Atlas deploys on PostgreSQL 17.',
      reason: 'Candidate update conflicts with protected (pinned) fact',
      createdAt: '2026-11-04T09:00:00.000Z',
    },
  ],
  lifecycleEvents: [
    {
      id: 'ev-1',
      spaceId: 'space-1',
      scopeLayer: 'project',
      scopeId: 'space-1',
      factId: 'fact-1',
      operation: 'UPDATE',
      clientId: 'mcp',
      previousStatement: 'Project Atlas deploys on MySQL 8.',
      newStatement: 'Project Atlas deploys on PostgreSQL 16.',
      reason: 'Superseded fact fact-2',
      recordedAt: '2026-11-01T08:00:00.000Z',
    },
  ],
  clientAnalytics: [
    {
      clientId: 'mcp',
      totalEvents: 3,
      adds: 1,
      updates: 1,
      deletes: 0,
      noops: 0,
      pauses: 0,
      recalls: 1,
      lastActivityAt: '2026-11-04T10:00:00.000Z',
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
    resolveGovernance: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1-approved' } })),
    forgetMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    restoreMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-restored' } })),
    resolveContradiction: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    consolidateMemories: vi.fn(async () => ({
      ok: true as const,
      value: {
        runId: 'run-2',
        promoted: 1,
        merged: 2,
        invalidatedCount: 1,
        decayed: 0,
        contradictions: [],
        summary: 'Promoted 1, merged 2, invalidated 1.',
      },
    })),
    traceRecall: vi.fn(async () => ({
      ok: true as const,
      value: {
        query: 'Atlas database',
        scopesSearched: [
          { layer: 'project' as const, id: 'space-1' },
          { layer: 'global' as const, id: 'default' },
        ],
        seedEntities: ['Atlas'],
        pprHops: 1,
        pprPaths: [
          { entities: ['Atlas', 'PostgreSQL 16'], hops: 1, score: 0.35 },
        ],
        candidatesEvaluated: 2,
        scoreBreakdown: [
          {
            factId: 'fact-1',
            statement: 'Project Atlas deploys on PostgreSQL 16.',
            scopeLayer: 'project' as const,
            scopeId: 'space-1',
            trust: 'internal' as const,
            ppr: 0.15,
            fts: 0.45,
            vector: 0.25,
            recency: 0.1,
            entityBonus: 1,
            trustWeight: 1,
            total: 0.95,
            packed: true,
          },
        ],
        contradictions: [],
        tokenBudgetUsed: 18,
        tokenBudgetMax: 1200,
        layerTokenUsage: { project: 18 },
        durationMs: 3.2,
        compiledFactsCount: 1,
        compiledEpisodesCount: 0,
        compiledProceduresCount: 0,
        recentConsolidations: sampleSnapshot.consolidationRuns,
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

describe('MemoryExplorer UI', () => {
  it('switches 5-layer scopes, edits/verifies/pins/forgets/restores facts, and creates new memories', async () => {
    const port = makePort()
    const lease = new AbortController()
    render(<MemoryExplorer port={port} lease={lease.signal} t={t} />)

    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()
    expect(port.listMemories).toHaveBeenCalledWith(
      { layer: 'all', includeArchived: false, limit: 150 },
      expect.any(AbortSignal),
    )

    // Switch scope layer to Global
    fireEvent.click(screen.getByRole('button', { name: en['memory.layer.global'] }))
    await waitFor(() => {
      expect(port.listMemories).toHaveBeenCalledWith(
        { layer: 'global', includeArchived: false, limit: 150 },
        expect.any(AbortSignal),
      )
    })

    // Inline Edit on first fact
    fireEvent.click(firstElement(screen.getAllByRole('button', { name: en['memory.fact.edit'] })))
    const statementEditor = screen.getByRole('textbox', { name: en['memory.create.statement'] })
    fireEvent.change(statementEditor, { target: { value: 'Project Atlas deploys on PostgreSQL 17.' } })
    fireEvent.click(screen.getByRole('button', { name: en['memory.fact.save'] }))
    await waitFor(() => {
      expect(port.updateMemory).toHaveBeenCalledWith(
        { factId: 'fact-1', statement: 'Project Atlas deploys on PostgreSQL 17.', entities: ['Atlas', 'PostgreSQL'] },
        expect.any(AbortSignal),
      )
    })

    // Verify, Pin, Forget, and Restore actions
    fireEvent.click(firstElement(screen.getAllByRole('button', { name: en['memory.fact.verify'] })))
    await waitFor(() => { expect(port.verifyMemory).toHaveBeenCalledWith({ factId: 'fact-1' }, expect.any(AbortSignal)) })

    fireEvent.click(firstElement(screen.getAllByRole('button', { name: en['memory.fact.pin'] })))
    await waitFor(() => { expect(port.pinMemory).toHaveBeenCalledWith({ factId: 'fact-1', pinned: true }, expect.any(AbortSignal)) })

    fireEvent.click(firstElement(screen.getAllByRole('button', { name: en['memory.fact.forget'] })))
    await waitFor(() => { expect(port.forgetMemory).toHaveBeenCalledWith({ factId: 'fact-1' }, expect.any(AbortSignal)) })

    fireEvent.click(screen.getByRole('button', { name: en['memory.fact.restore'] }))
    await waitFor(() => { expect(port.restoreMemory).toHaveBeenCalledWith({ factId: 'fact-archived' }, expect.any(AbortSignal)) })

    // Create new memory with relation triple
    fireEvent.click(screen.getByRole('button', { name: en['memory.newMemory'] }))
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

  it('renders Episodic Timeline, Procedural Playbooks, Bi-Temporal Knowledge Graph, and Consolidation views', async () => {
    const port = makePort()
    const openSession = vi.fn(async () => {})
    const close = vi.fn()
    const lease = new AbortController()
    render(<MemoryExplorer port={port} lease={lease.signal} t={t} onOpenSession={openSession} onClose={close} />)

    await screen.findByText('Project Atlas deploys on PostgreSQL 16.')

    // Episodic Timeline + Open Session
    fireEvent.click(screen.getByRole('tab', { name: /Episodic Timeline/ }))
    expect(screen.getByText('Finalized database migration plan for Project Atlas.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['memory.episode.openSession'] }))
    await waitFor(() => {
      expect(openSession).toHaveBeenCalledWith('ses-1', 1, expect.any(AbortSignal))
      expect(close).toHaveBeenCalledOnce()
    })

    // Procedural Playbooks
    fireEvent.click(screen.getByRole('tab', { name: /Procedural Playbooks/ }))
    expect(screen.getByText('Release verification')).toBeTruthy()
    expect(screen.getByText('90% reliability')).toBeTruthy()

    // Bi-Temporal Knowledge Graph SVG + active-only filter toggle
    fireEvent.click(screen.getByRole('tab', { name: /Bi-Temporal Graph/ }))
    expect(screen.getByRole('img', { name: en['memory.aria.graph'] })).toBeTruthy()
    expect(screen.getByText('Atlas — uses_db → MySQL 8')).toBeTruthy()
    expect(screen.getByText('Atlas — uses_db → PostgreSQL 16')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['memory.graph.activeOnly'] }))
    expect(screen.queryByText('Atlas — uses_db → MySQL 8')).toBeNull()
    expect(screen.getByText('Atlas — uses_db → PostgreSQL 16')).toBeTruthy()

    // Contradictions & Consolidation Log + resolve conflict + Consolidate Now
    fireEvent.click(screen.getByRole('tab', { name: /Contradictions & Consolidation/ }))
    expect(screen.getByText('Atlas · database')).toBeTruthy()
    expect(screen.getByText('Consolidated project:space-1: promoted 2, merged 1, invalidated 1.')).toBeTruthy()

    const keepButtons = screen.getAllByRole('button', { name: en['memory.conflict.keep'] })
    fireEvent.click(firstElement(keepButtons))
    await waitFor(() => {
      expect(port.resolveContradiction).toHaveBeenCalledWith(
        { winnerFactId: 'fact-1', loserFactIds: ['fact-2'] },
        expect.any(AbortSignal),
      )
    })

    const consolidateButtons = screen.getAllByRole('button', { name: en['memory.consolidateNow'] })
    fireEvent.click(firstElement(consolidateButtons))
    await waitFor(() => {
      expect(port.consolidateMemories).toHaveBeenCalledWith({}, expect.any(AbortSignal))
    })
    expect(await screen.findByText(/Consolidated: promoted 1, merged 2, invalidated 1, decayed 0/)).toBeTruthy()

    // Retrieval & Scoring Trace sandbox tab
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en['memory.view.trace']) }))
    const traceInput = screen.getByPlaceholderText(en['memory.trace.queryPlaceholder'])
    fireEvent.change(traceInput, { target: { value: 'Atlas database' } })
    fireEvent.click(screen.getByRole('button', { name: en['memory.trace.run'] }))

    await waitFor(() => {
      expect(port.traceRecall).toHaveBeenCalledWith(
        expect.objectContaining({ query: 'Atlas database' }),
        expect.any(AbortSignal),
      )
    })
    expect(await screen.findByText('Atlas → PostgreSQL 16')).toBeTruthy()
    expect(screen.getByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()
    expect(screen.getByRole('img', { name: en['memory.aria.graph'] })).toBeTruthy()
  })

  it('renders 5 Sovereign Vaults, Pause/Resume toggle, Graph zoom/time-travel/inspector, Governance Queue, and Operations & Access', async () => {
    const port = makePort()
    const lease = new AbortController()
    render(<MemoryExplorer port={port} lease={lease.signal} t={t} />)

    expect(await screen.findByText('Project Atlas deploys on PostgreSQL 16.')).toBeTruthy()

    // 5 Sovereign Vault cards + 1-click scope filter
    const vaultGrid = document.querySelector('[data-vault-grid="true"]')
    expect(vaultGrid?.querySelectorAll('[data-vault-layer]').length).toBe(5)
    fireEvent.click(screen.getByRole('button', { name: 'Project vault filter' }))
    await waitFor(() => {
      expect(port.listMemories).toHaveBeenCalledWith(
        { layer: 'project', includeArchived: false, limit: 150 },
        expect.any(AbortSignal),
      )
    })

    // 1-click Active / Paused toggle on fact-1
    fireEvent.click(firstElement(screen.getAllByRole('button', { name: en['memory.fact.pause'] })))
    await waitFor(() => {
      expect(port.pauseMemory).toHaveBeenCalledWith(
        { factId: 'fact-1', paused: true },
        expect.any(AbortSignal),
      )
    })

    // Graph zoom, community halos, asOf time-travel slider, and Node & Edge Inspector
    fireEvent.click(screen.getByRole('tab', { name: /Bi-Temporal Graph/ }))
    expect(document.querySelector('[data-community-halo="community-1-atlas"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['memory.graph.zoomIn'] }))
    expect(screen.getByText('120%')).toBeTruthy()

    const slider = document.querySelector('[data-graph-asof-slider="true"]') as HTMLInputElement
    expect(slider).toBeTruthy()
    // Scrub to T0 (2026-10-01) -> MySQL 8 active, PostgreSQL 16 not yet valid
    fireEvent.change(slider, { target: { value: '0' } })
    expect(screen.getByText('Atlas — uses_db → MySQL 8')).toBeTruthy()
    expect(screen.queryByText('Atlas — uses_db → PostgreSQL 16')).toBeNull()

    // Click edge to open Inspector Side Card with all 4 Zep/Graphiti timestamps
    fireEvent.click(screen.getByText('Atlas — uses_db → MySQL 8'))
    expect(screen.getByText(en['memory.graph.tsValidFrom'])).toBeTruthy()
    expect(screen.getByText(en['memory.graph.tsValidTo'])).toBeTruthy()
    expect(screen.getByText(en['memory.graph.tsRecordedAt'])).toBeTruthy()
    expect(screen.getByText(en['memory.graph.tsInvalidatedAt'])).toBeTruthy()

    // Dedicated Governance Queue tab + approve action
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en['memory.view.governance']) }))
    expect(screen.getByText('Project Atlas deploys on PostgreSQL 17.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['memory.governance.approve'] }))
    await waitFor(() => {
      expect(port.resolveGovernance).toHaveBeenCalledWith(
        { itemId: 'gov-prop-1', action: 'approve' },
        expect.any(AbortSignal),
      )
    })

    // Dedicated Operations & Access tab (per-client analytics + lifecycle diff log)
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(en['memory.view.operations']) }))
    expect(document.querySelector('[data-client-analytics="mcp"]')).toBeTruthy()
    expect(document.querySelector('[data-lifecycle-op="UPDATE"]')).toBeTruthy()
  })
})
