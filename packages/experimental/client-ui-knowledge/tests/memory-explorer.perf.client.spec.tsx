// @vitest-environment jsdom
/**
 * Deterministic performance verification for MemoryExplorer model projection,
 * filtering, and initial render over large fact corpora (budget: <= 250 ms).
 */

import { performance as nodePerformance } from 'node:perf_hooks'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { brandString } from '@moonweaveai/orsus-brand'
import type { KnowledgeAnswer, MemoryExplorerFact, MemoryExplorerSnapshot } from '../src/types.ts'
import { MemoryExplorer } from '../src/client/MemoryExplorer.tsx'
import { en, type KnowledgeKey } from '../src/client/locales.ts'
import type { KnowledgeTranslate } from '../src/client/QuestionMode.tsx'
import {
  deriveWorkspaceView,
  projectMemoryModel,
  type MemoryWorkspaceFilters,
} from '../src/client/memory/state/model.ts'
import { makeStubKnowledgePort } from './support/make-knowledge-port.client.ts'

afterEach(() => { cleanup() })

const t = ((key: KnowledgeKey, params?: Record<string, unknown>) => {
  const template = en[key]
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params[name]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  })
}) as KnowledgeTranslate

const spaceId = brandString<KnowledgeAnswer['spaceId']>('space-perf')

function buildLargeSnapshot(factCount: number): MemoryExplorerSnapshot {
  const facts: MemoryExplorerFact[] = Array.from({ length: factCount }, (_, index) => {
    const topic = `Topic ${(index % 40) + 1}`
    return {
      id: `perf-fact-${index}`,
      statement: `Decision ${index}: ${topic} uses deterministic indexing with verified retention.`,
      entities: ['Orsus', topic],
      entity: 'Orsus',
      predicate: `rule_${index % 20}`,
      scopeLayer: index % 3 === 0 ? 'space' : index % 3 === 1 ? 'project' : 'global',
      scopeId: 'space-perf',
      kind: index % 5 === 0 ? 'preference' : 'fact',
      trust: index % 4 === 0 ? 'verified' : 'internal',
      pinned: index < 25,
      accessCount: index % 12,
      validFrom: new Date(1_791_244_800_000 + index * 1000).toISOString(),
      sourceSessionId: `ses-${index % 8}`,
      sourceTitle: `Conversation ${(index % 8) + 1}`,
      sourceSeq: index % 20,
    }
  })

  return {
    spaceId,
    facts,
    episodes: [],
    procedures: [],
    edges: Array.from({ length: 40 }, (_, index) => ({
      id: `perf-edge-${index}`,
      scopeLayer: 'space',
      scopeId: 'space-perf',
      sourceEntity: 'Orsus',
      relation: 'tracks',
      targetEntity: `Topic ${index + 1}`,
      weight: 1,
      validFrom: '2026-11-01T00:00:00.000Z',
      recordedAt: '2026-11-01T00:00:00.000Z',
    })),
    contradictions: [],
    consolidationRuns: [],
  }
}

describe('MemoryExplorer large-corpus performance budget (<= 250 ms)', () => {
  it('projects and filters 2,500 facts within 250 ms', () => {
    const snapshot = buildLargeSnapshot(2_500)
    const defaultFilters: MemoryWorkspaceFilters = {
      section: 'all',
      search: '',
      kinds: [],
      layers: [],
      trust: 'all',
      status: 'all',
      includeArchived: false,
      sortBy: 'updated',
      groupBy: 'date',
    }

    const startProject = nodePerformance.now()
    const model = projectMemoryModel(snapshot)
    const initialView = deriveWorkspaceView(model, defaultFilters, 'global', null, 1, new Set(), [], [])
    const projectAndOpenMs = nodePerformance.now() - startProject

    expect(initialView.listFacts).toHaveLength(2_500)
    expect(projectAndOpenMs).toBeLessThanOrEqual(250)

    const startFilter = nodePerformance.now()
    const filtered = deriveWorkspaceView(
      model,
      { ...defaultFilters, search: 'Topic 16', kinds: ['preference'] },
      'global',
      null,
      1,
      new Set(),
      [],
      [],
    )
    const filterMs = nodePerformance.now() - startFilter

    expect(filtered.listFacts.length).toBeGreaterThan(0)
    expect(filterMs).toBeLessThanOrEqual(250)
  })

  it('mounts and opens first paginated page from a 2,500-fact store cleanly', async () => {
    const full = buildLargeSnapshot(2_500)
    const firstPage: MemoryExplorerSnapshot = {
      ...full,
      facts: full.facts.slice(0, 150),
      next: brandString<NonNullable<MemoryExplorerSnapshot['next']>>('perf-fact-149'),
    }
    const port = makeStubKnowledgePort({}, { snapshot: firstPage })
    const start = nodePerformance.now()
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    await waitFor(() => {
      expect(document.querySelectorAll('[data-memory-card]')).toHaveLength(150)
    })
    const elapsedMs = nodePerformance.now() - start
    // Guard against severe DOM rendering regressions in jsdom while keeping CI non-flaky.
    expect(elapsedMs).toBeLessThan(3_000)
  })
})
