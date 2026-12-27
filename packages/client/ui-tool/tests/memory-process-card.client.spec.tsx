// @vitest-environment jsdom
/** Live Memory Process Trace Card rendering across memory_recall, memory_remember, memory_request_forget, and memory_consolidate. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { useDisclosure } from '@moonweaveai/orsus-client-ui-chat/src/client/chat/use-disclosure.ts'
import type { ToolResultNode } from '@moonweaveai/orsus-client-ui-chat/client'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { en as conversationEn } from '@moonweaveai/orsus-client-ui-conversation/src/client/locales.ts'
import { PartialArguments } from '@moonweaveai/orsus-util-values'
import { memoryToolEn } from '../src/client/locales.ts'
import { memoryProcessCardModel } from '../src/client/tool/models/memory-process-model.ts'
import { MemoryRow } from '../src/client/tool/toolviews/memory-row.tsx'

afterEach(() => { cleanup() })

const t = makeTranslate(conversationEn, commonEn)
const tm = makeTranslate(memoryToolEn, commonEn)

function makeResult(name: string, args: object, meta?: object, payload?: object, isError = false): ToolResultNode {
  const argsRaw = JSON.stringify(args)
  return {
    kind: 'tool-result',
    seq: 5,
    time: 2_000,
    callId: `call-${name}`,
    name,
    args: PartialArguments.fromText(argsRaw),
    call: { name, argsRaw },
    callTime: 1_500,
    content: payload === undefined ? [] : [{ type: 'text', text: JSON.stringify(payload) }],
    isError,
    ...(meta === undefined ? {} : { meta }),
    subCalls: [],
  }
}

describe('memoryProcessCardModel', () => {
  it('returns null for errored results and extracts all four operations cleanly', () => {
    const errored = makeResult('memory_recall', { query: 'x' }, { count: 1 }, undefined, true)
    expect(memoryProcessCardModel('memory_recall', errored)).toBeNull()

    const recall = makeResult('memory_recall', { query: 'Atlas' }, {
      count: 1,
      trustFloor: 'verified',
      tokens: 48,
      omitted: 0,
      episodeCount: 1,
      procedureCount: 1,
      contradictions: [{ entity: 'Atlas', predicate: 'region', preferred: 'f1', facts: ['f1', 'f2'] }],
      retrievalTrace: {
        query: 'Atlas',
        scopesSearched: [{ layer: 'project', id: 'p1' }, { layer: 'global', id: 'default' }],
        seedEntities: ['atlas'],
        pprHops: 2,
        candidatesEvaluated: 6,
        durationMs: 4.2,
        tokenBudgetUsed: 48,
        tokenBudgetMax: 1500,
        scoreBreakdown: [{
          factId: 'f1',
          statement: 'Atlas runs in Frankfurt',
          scopeLayer: 'project',
          scopeId: 'p1',
          trust: 'verified',
          ppr: 0.85,
          fts: 0.6,
          vector: 0.42,
          recency: 0.98,
          entityBonus: 0,
          trustWeight: 1,
          total: 0.81,
        }],
      },
    })
    const model = memoryProcessCardModel('memory_recall', recall)
    expect(model?.operation).toBe('recall')
    if (model?.operation === 'recall') {
      expect(model.pprHops).toBe(2)
      expect(model.scoreBreakdown).toHaveLength(1)
      expect(model.contradictions).toHaveLength(1)
    }
  })
})

describe('MemoryRow interactive trace card', () => {
  function renderMemoryRow(toolName: string, block: ToolResultNode) {
    const props = {
      phase: 'result' as const,
      callId: block.callId,
      toolName,
      block,
      useDisclosure,
      openFile: () => undefined,
      loadImage: async () => '',
      sessionId: 's1' as never,
      useSession: (() => ({})) as never,
      useProjection: (() => undefined) as never,
      useAccess: (() => true) as never,
      useConversation: (() => undefined) as never,
      useInput: (() => undefined) as never,
      inputActions: {} as never,
      useChat: (() => undefined) as never,
      useTrajectory: (() => undefined) as never,
      revealPanel: () => false,
      reviewPanel: () => false,
      renderSlot: () => null,
      t,
      tm,
    } as never as Parameters<typeof MemoryRow>[0]
    return render(<MemoryRow {...props} />)
  }

  it('displays the remembered statements, source excerpts and gaps when the engine returns no stage scores', () => {
    const block = makeResult('memory_recall', { query: 'Atlas' }, {
      count: 1,
      sourceEvidenceCount: 2,
      unresolvedGaps: ['Which date did the owner approve?'],
      recalledFacts: [{ id: 'fact-42', statement: 'Atlas ships on Fridays.' }],
      retrievalTrace: { scoreBreakdown: [] },
    })
    const view = renderMemoryRow('memory_recall', block)
    expect(view.container.textContent).toContain('2 source excerpts')
    fireEvent.click(view.container.querySelector('[data-expandable]')!)
    const card = view.container.querySelector('[data-memory-trace="recall"]')
    expect(card?.textContent).toContain('Atlas ships on Fridays.')
    expect(card?.textContent).toContain('Which date did the owner approve?')
    expect(card?.textContent).not.toContain('No matching memories found')
  })

  it('distinguishes a source-only reply from an empty recall', () => {
    const block = makeResult('memory_recall', { query: 'Atlas' }, {
      count: 0, sourceEvidenceCount: 1, retrievalTrace: { scoreBreakdown: [] },
    })
    const view = renderMemoryRow('memory_recall', block)
    expect(view.container.textContent).toContain('1 source excerpt')
    expect(view.container.textContent).not.toContain('0 facts')
    fireEvent.click(view.container.querySelector('[data-expandable]')!)
    expect(view.container.textContent).not.toContain('No matching memories found')
    const empty = renderMemoryRow('memory_recall', makeResult('memory_recall', { query: 'none' }, { count: 0 }))
    fireEvent.click(empty.container.querySelector('[data-expandable]')!)
    expect(empty.container.textContent).toContain('No matching memories found')
  })

  it('shows an approved closure receipt without offering restoration', () => {
    const block = makeResult('memory_request_forget', { factId: 'fact-1', reason: 'retired' }, {
      status: 'forgotten',
      requestId: 'del-1',
      deletionReceipt: { deletionReceiptId: 'del-1', purgedFactsCount: 2, purgedObservationsCount: 3 },
    })
    const view = renderMemoryRow('memory_request_forget', block)
    expect(view.container.textContent).toContain('Forgotten')
    fireEvent.click(view.container.querySelector('[data-expandable]')!)
    const card = view.container.querySelector('[data-memory-trace="forget"]')
    expect(card?.textContent).not.toContain('del-1')
    expect(card?.textContent).toContain('2 facts')
    expect(card?.textContent).toContain('3 observations')
    expect(card?.textContent).not.toContain('Restorable')
    expect(card?.textContent).not.toContain('Pending review')
  })

  it('expands memory_recall into searched layers, stage scoring bars, token budget, and contradiction alerts', () => {
    const block = makeResult('memory_recall', { query: 'Atlas deployment' }, {
      count: 1,
      trustFloor: 'internal',
      tokens: 120,
      omitted: 0,
      episodeCount: 1,
      procedureCount: 1,
      contradictions: [{ entity: 'Atlas', predicate: 'region', preferred: 'f1', facts: ['f1', 'f2'] }],
      retrievalTrace: {
        query: 'Atlas deployment',
        scopesSearched: [
          { layer: 'session', id: 's1' },
          { layer: 'project', id: 'proj-1' },
          { layer: 'global', id: 'default' },
        ],
        seedEntities: ['atlas'],
        pprHops: 2,
        candidatesEvaluated: 5,
        durationMs: 7,
        tokenBudgetUsed: 120,
        tokenBudgetMax: 1500,
        scoreBreakdown: [{
          factId: 'f1',
          statement: 'Atlas deploys to Frankfurt every Tuesday',
          scopeLayer: 'project',
          scopeId: 'proj-1',
          trust: 'verified',
          ppr: 0.88,
          fts: 0.72,
          vector: 0.55,
          recency: 0.95,
          entityBonus: 1,
          trustWeight: 1,
          total: 1.79,
        }],
      },
    })
    const view = renderMemoryRow('memory_recall', block)
    expect(view.container.textContent).toContain('Recall memory')
    expect(view.container.textContent).toContain('2-hop PPR')
    expect(view.container.querySelector('[data-memory-trace="recall"]')).toBeNull()

    fireEvent.click(view.container.querySelector('[data-expandable]')!)
    const card = view.container.querySelector('[data-memory-trace="recall"]')
    expect(card).not.toBeNull()
    expect(card?.textContent).toContain('Graph PPR')
    expect(card?.textContent).toContain('Lexical FTS')
    expect(card?.textContent).toContain('Vector')
    expect(card?.textContent).toContain('120 / 1500 tokens')
    expect(card?.textContent).toContain('Atlas deploys to Frankfurt every Tuesday')
    expect(card?.querySelector('[data-memory-contradictions]')).not.toBeNull()
  })

  it('renders memory_remember written record badges and knowledge graph relation chips', () => {
    const block = makeResult('memory_remember', { statement: 'Gateway depends on AuthService', entities: ['Gateway', 'AuthService'] }, {
      id: 'fact-42',
      writtenRecords: [{
        id: 'fact-42',
        statement: 'Gateway depends on AuthService',
        entities: ['Gateway', 'AuthService'],
        trust: 'internal',
        scope: { layer: 'project', id: 'proj-1' },
        kind: 'fact',
      }],
      relations: [{ sourceEntity: 'Gateway', relation: 'depends_on', targetEntity: 'AuthService' }],
    })
    const view = renderMemoryRow('memory_remember', block)
    fireEvent.click(view.container.querySelector('[data-expandable]')!)
    const card = view.container.querySelector('[data-memory-trace="remember"]')
    expect(card?.textContent).toContain('Gateway depends on AuthService')
    expect(card?.textContent).toContain('Project')
    expect(card?.textContent).toContain('Gateway — depends_on → AuthService')
  })

  it('renders memory_request_forget soft-archive badge and memory_consolidate diff metrics', () => {
    const forgetBlock = makeResult('memory_request_forget', { factId: 'f9', reason: 'outdated' }, {
      requestId: 'archive-f9',
      factId: 'f9',
      reason: 'outdated',
      status: 'archived',
      restorable: true,
    })
    const forgetView = renderMemoryRow('memory_request_forget', forgetBlock)
    fireEvent.click(forgetView.container.querySelector('[data-expandable]')!)
    expect(forgetView.container.querySelector('[data-memory-trace="forget"]')?.textContent).toContain('Restorable')

    const consBlock = makeResult('memory_consolidate', { layer: 'session' }, {
      promoted: 3,
      merged: 2,
      invalidatedCount: 1,
      decayed: 4,
      contradictions: [],
      consolidationReport: {
        scope: { layer: 'session', id: 's1' },
        promoted: 3,
        merged: 2,
        invalidated: ['f-old'],
        decayed: 4,
        summary: 'Consolidated session:s1: promoted 3, merged 2, invalidated 1, decayed 4.',
      },
    })
    const consView = renderMemoryRow('memory_consolidate', consBlock)
    fireEvent.click(consView.container.querySelector('[data-expandable]')!)
    const consCard = consView.container.querySelector('[data-memory-trace="consolidate"]')
    expect(consCard?.textContent).toContain('+3 promoted')
    expect(consCard?.textContent).toContain('2 merged')
    expect(consCard?.textContent).toContain('1 invalidated')
  })
})
