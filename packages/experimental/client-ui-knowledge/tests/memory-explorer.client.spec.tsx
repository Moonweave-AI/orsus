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
  })
})
