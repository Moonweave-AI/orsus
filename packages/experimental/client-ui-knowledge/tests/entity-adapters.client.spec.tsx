// @vitest-environment jsdom
/** Polymorphic Tier 1/2/3 entity adapter tests for memory, evidence, and knowledge in client-ui-knowledge. */
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import type {
  EntityAdapter,
  EntitySearchCandidate,
  EntitySnapshot,
} from '@moonweaveai/orsus-client-ui-entity-surface/client'
import { EntitySurfaceContext, type EntitySurfaceHost, type EntitySurfaceRef } from '@moonweaveai/orsus-client-ui-primitives'
import type { PaletteMode } from '@moonweaveai/orsus-experimental-client-ui-command-palette/client'
import type { KnowledgeAnswer } from '../src/types.ts'
import { registerKnowledgeEntityAdapters } from '../src/client/entity-adapters.tsx'
import { apply } from '../src/client/index.ts'
import { en, type KnowledgeKey } from '../src/client/locales.ts'
import type { KnowledgePort } from '../src/client/port.ts'
import type { KnowledgeTranslate } from '../src/client/QuestionMode.tsx'
import { QuestionThread } from '../src/client/question-thread.ts'

vi.mock('@moonweaveai/orsus-experimental-client-ui-knowledge/remote', () => ({ default: {} }))

afterEach(cleanup)

const t = ((key: KnowledgeKey, params?: Record<string, string | number>) => {
  const template = en[key]
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? ''))
}) as KnowledgeTranslate

function createTestRegistry() {
  const adapters = new Map<string, EntityAdapter>()
  const unsubs = new Map<string, () => void>()
  let version = 0
  return {
    register(adapter: EntityAdapter): () => void {
      const kind = adapter.kind.trim().toLowerCase()
      unsubs.get(kind)?.()
      adapters.set(kind, adapter)
      if (adapter.subscribe !== undefined) {
        unsubs.set(kind, adapter.subscribe(() => { version += 1 }))
      }
      version += 1
      return () => {
        if (adapters.get(kind) === adapter) {
          adapters.delete(kind)
          unsubs.get(kind)?.()
          unsubs.delete(kind)
          version += 1
        }
      }
    },
    getAdapter: (kind: string): EntityAdapter | undefined => adapters.get(kind.trim().toLowerCase()),
    listKinds: (): readonly string[] => [...adapters.keys()].sort(),
    getVersion: (): number => version,
    readSnapshot(ref: EntitySurfaceRef): EntitySnapshot {
      const kind = ref.kind.trim().toLowerCase()
      const hot = adapters.get(kind)?.peek?.(ref.id, ref.spaceId)
      return hot ?? { status: 'missing', kind, id: ref.id, title: ref.label ?? `${kind}:${ref.id}`, icon: kind }
    },
    async search(query: string, limit = 24): Promise<readonly EntitySearchCandidate[]> {
      const perKind = Math.max(4, Math.ceil(limit / Math.max(1, adapters.size)))
      const lists = await Promise.all([...adapters.values()].map(a => Promise.resolve(a.search?.(query, perKind) ?? [])))
      return lists.flat().slice(0, limit)
    },
    open(ref: EntitySurfaceRef, mode: 'peek' | 'main' = 'peek'): void {
      adapters.get(ref.kind.trim().toLowerCase())?.open?.(ref, mode)
    },
  }
}

const sampleAnswer: KnowledgeAnswer = {
  threadId: 'thread-42',
  spaceId: brandString<KnowledgeAnswer['spaceId']>('space-1'),
  question: 'Who approves expenses above $200?',
  answer: 'Finance approves expenses above $200 after team lead review.',
  citations: [
    { kind: 'page', pageId: 'page-fin', revisionId: 'rev-3', title: 'Expense policy', excerpt: 'Expenses above $200 require finance approval.' },
    { kind: 'session', sessionId: 'ses-9', seq: 12, excerpt: 'Confirmed by CFO during budget sync.' },
    { kind: 'fact', factId: 'fact-7', excerpt: 'Finance approves spend over $200 within 24 hours.' },
  ],
}

function makePort(answer: KnowledgeAnswer = sampleAnswer): KnowledgePort {
  const emptySnapshot = {
    spaceId: answer.spaceId,
    facts: [],
    episodes: [],
    procedures: [],
    edges: [],
    contradictions: [],
    consolidationRuns: [],
  }
  return {
    ask: vi.fn(async () => ({ ok: true as const, value: answer })),
    saveAsPage: vi.fn(async () => ({ ok: true as const, value: { pageId: 'page-saved' } })),
    makeTask: vi.fn(async () => ({ ok: true as const, value: { pageId: 'page-task' } })),
    listMemories: vi.fn(async () => ({ ok: true as const, value: emptySnapshot })),
    createMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-new' } })),
    updateMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-updated' } })),
    verifyMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-verified' } })),
    pinMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    forgetMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    restoreMemory: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-restored' } })),
    resolveContradiction: vi.fn(async () => ({ ok: true as const, value: { ok: true as const, factId: 'fact-1' } })),
    consolidateMemories: vi.fn(async () => ({
      ok: true as const,
      value: { promoted: 0, merged: 0, invalidatedCount: 0, decayed: 0, contradictions: [], summary: 'ok' },
    })),
  }
}

describe('client-ui-knowledge entity adapters', () => {
  it('hydrates memory, evidence, and knowledge snapshots, renders Tier 2/3 cards, searches, and routes open()', async () => {
    const lease = new AbortController()
    const thread = new QuestionThread(makePort(), lease.signal, () => 'en')
    const registry = createTestRegistry()
    const openPalette = vi.fn()
    const openDestination = vi.fn()

    const dispose = registerKnowledgeEntityAdapters(registry as never, {
      getThread: () => thread,
      subscribe: listener => thread.subscribe(listener),
      t,
      openPalette,
      openDestination,
    })

    expect(registry.listKinds()).toEqual(['evidence', 'knowledge', 'memory'])
    expect(registry.readSnapshot({ kind: 'memory', id: 'fact-7' }).status).toBe('missing')
    expect(registry.readSnapshot({ kind: 'evidence', id: 'thread-42' }).status).toBe('missing')

    const versionBefore = registry.getVersion()
    await thread.ask('Who approves expenses above $200?')
    expect(registry.getVersion()).toBeGreaterThan(versionBefore)

    // Memory adapter snapshot
    const factSnap = registry.readSnapshot({ kind: 'memory', id: 'fact-7' })
    expect(factSnap).toMatchObject({
      status: 'ready',
      kind: 'memory',
      id: 'fact-7',
      title: 'Finance approves spend over $200 within 24 hours.',
      subtitle: 'Who approves expenses above $200?',
      badge: en['entity.memory'],
      icon: 'entity',
      statusTone: 'info',
    })

    // Evidence adapter snapshot
    const evSnap = registry.readSnapshot({ kind: 'evidence', id: 'thread-42' })
    expect(evSnap).toMatchObject({
      status: 'ready',
      kind: 'evidence',
      id: 'thread-42',
      title: 'Who approves expenses above $200?',
      subtitle: 'Sources · 3',
      badge: en['entity.evidence'],
      icon: 'doc',
      statusTone: 'success',
    })

    // Knowledge umbrella adapter resolves both thread and fact ids
    expect(registry.readSnapshot({ kind: 'knowledge', id: 'thread-42' }).badge).toBe(en['entity.knowledge'])
    expect(registry.readSnapshot({ kind: 'knowledge', id: 'fact-7' }).badge).toBe(en['entity.memory'])
    expect(registry.readSnapshot({ kind: 'knowledge', id: 'unknown' }).status).toBe('missing')

    // Tier 2 hover & Tier 3 embed rendering
    const evidenceAdapter = registry.getAdapter('evidence')!
    const openSpy = vi.fn()
    const hoverView = render(evidenceAdapter.renderHover!({ ref: { kind: 'evidence', id: 'thread-42' }, snapshot: evSnap, open: openSpy }))
    expect(hoverView.getByText('Expense policy')).toBeTruthy()
    expect(hoverView.getByText(en['entity.open'])).toBeTruthy()
    cleanup()

    const embedView = render(evidenceAdapter.renderEmbed!({ ref: { kind: 'evidence', id: 'thread-42' }, snapshot: evSnap, open: openSpy }))
    expect(embedView.getByText('Finance approves expenses above $200 after team lead review.')).toBeTruthy()
    fireEvent.click(embedView.getByRole('button'))
    expect(openSpy).toHaveBeenCalledWith('peek')
    cleanup()

    // Search covers memory facts and evidence threads without duplicating knowledge umbrella
    const searchResults = await registry.search('Finance', 10)
    expect(searchResults.filter(item => item.kind === 'memory' && item.id === 'fact-7')).toHaveLength(1)
    expect(searchResults.filter(item => item.kind === 'evidence' && item.id === 'thread-42')).toHaveLength(1)
    expect(searchResults.filter(item => item.kind === 'knowledge')).toHaveLength(0)

    // Open routing: evidence opens first page citation; memory opens knowledge palette
    registry.open({ kind: 'evidence', id: 'thread-42' }, 'peek')
    expect(openDestination).toHaveBeenCalledWith({
      kind: 'page',
      spaceId: 'space-1',
      pageId: 'page-fin',
      revisionId: 'rev-3',
    })

    registry.open({ kind: 'memory', id: 'fact-7' }, 'peek')
    expect(openPalette).toHaveBeenCalledWith('@Who approves expenses above $200?')

    // Saved page takes priority on evidence open
    await thread.commit(1, 'page')
    registry.open({ kind: 'knowledge', id: 'thread-42' }, 'main')
    expect(openDestination).toHaveBeenLastCalledWith({
      kind: 'page',
      spaceId: 'space-1',
      pageId: 'page-saved',
    })

    // Clearing the thread invalidates the registry
    thread.clear()
    expect(registry.readSnapshot({ kind: 'evidence', id: 'thread-42' }).status).toBe('missing')

    dispose()
    expect(registry.listKinds()).toEqual([])
  })

  it('wires memory, evidence, and knowledge adapters through apply() when entityRegistry is provided', async () => {
    const ctx = new Context()
    const registry = createTestRegistry()
    const openPalette = vi.fn()
    const openPage = vi.fn(async () => {})
    const openSession = vi.fn(async () => {})
    const lease = new AbortController()
    const modes: PaletteMode[] = []
    const sessionOnlyAnswer: KnowledgeAnswer = {
      threadId: 'thread-ses',
      spaceId: brandString<KnowledgeAnswer['spaceId']>('space-1'),
      question: 'Launch status',
      answer: 'Beta is live.',
      citations: [{ kind: 'session', sessionId: 'ses-1', seq: 5, excerpt: 'Beta is live.' }],
    }
    const remote = makePort(sessionOnlyAnswer)

    ctx.provide('locale', { register: () => () => {}, bind: () => t, getLocale: () => ({ active: 'en' }) } as never)
    ctx.provide('commandPalette', {
      open: openPalette,
      registerMode: (mode: PaletteMode) => { modes.push(mode); return () => {} },
    } as never)
    ctx.provide('uiSpaceMemberAccess', {
      getSnapshot: () => ({ signal: lease.signal, revision: 1 }),
      subscribe: () => () => {},
    })
    ctx.provide('remote.knowledgePage', remote)
    ctx.provide('remote', { knowledgePage: remote, $mount: async () => async () => {} } as never)
    ctx.provide('uiSpaceOpenPage', openPage)
    ctx.provide('uiSpaceOpenSession', openSession)
    ctx.provide('entityRegistry', registry as never)

    const fiber = ctx.plugin({ name: 'knowledge-entity-wire-test', apply })
    await fiber.await()
    await vi.waitFor(() => { expect(registry.listKinds()).toEqual(['evidence', 'knowledge', 'memory']) })

    // Open fallback before any thread exists opens palette in '@' mode
    registry.open({ kind: 'memory', id: 'none' }, 'peek')
    expect(openPalette).toHaveBeenCalledWith({ query: '@' })

    await fiber.dispose()
    expect(registry.listKinds()).toEqual([])
  })

  it('renders orsus:// entity refs non-interactively in memory and evidence hover cards', async () => {
    const lease = new AbortController()
    const linkedAnswer: KnowledgeAnswer = {
      ...sampleAnswer,
      answer: 'See [Expense policy](orsus://doc/page-fin) owned by [Ana](orsus://person/ana).',
      citations: [
        { kind: 'fact', factId: 'fact-ref', excerpt: 'Policy documented in [Expense policy](orsus://doc/page-fin).' },
      ],
    }
    const thread = new QuestionThread(makePort(linkedAnswer), lease.signal, () => 'en')
    const registry = createTestRegistry()
    const dispose = registerKnowledgeEntityAdapters(registry as never, {
      getThread: () => thread,
      subscribe: listener => thread.subscribe(listener),
      t,
      openPalette: vi.fn(),
    })

    await thread.ask('Where is expense policy?')

    const host: EntitySurfaceHost = {
      renderChip: props => (
        <span data-k-chip={`${props.kind}:${props.id}`} data-interactive={String(props.interactive !== false)}>
          {props.label ?? props.id}
        </span>
      ),
      renderEmbed: () => null,
      open: vi.fn(),
    }

    const evSnap = registry.readSnapshot({ kind: 'evidence', id: 'thread-42' })
    const evAdapter = registry.getAdapter('evidence')!
    const { unmount } = render(
      <EntitySurfaceContext.Provider value={host}>
        {evAdapter.renderHover!({ ref: { kind: 'evidence', id: 'thread-42' }, snapshot: evSnap, open: vi.fn() })}
      </EntitySurfaceContext.Provider>,
    )
    const evChip = document.querySelector('[data-k-chip="doc:page-fin"]')
    expect(evChip).toBeTruthy()
    expect(evChip?.getAttribute('data-interactive')).toBe('false')
    unmount()

    const memSnap = registry.readSnapshot({ kind: 'memory', id: 'fact-ref' })
    const memAdapter = registry.getAdapter('memory')!
    render(
      <EntitySurfaceContext.Provider value={host}>
        {memAdapter.renderHover!({ ref: { kind: 'memory', id: 'fact-ref' }, snapshot: memSnap, open: vi.fn() })}
      </EntitySurfaceContext.Provider>,
    )
    const memChip = document.querySelector('[data-k-chip="doc:page-fin"]')
    expect(memChip).toBeTruthy()
    expect(memChip?.getAttribute('data-interactive')).toBe('false')

    dispose()
  })
})
