// @vitest-environment jsdom
/** Opening the Memory page: how many reads it takes, what a second opening shows, and what a slow or dead engine shows. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { brandString, type Branded } from '@moonweaveai/orsus-brand'
import type { MemoryExplorerFact, MemoryExplorerListRequest, MemoryExplorerMentalModel, MemoryExplorerSnapshot } from '../src/types.ts'
import { en, type KnowledgeKey } from '../src/client/locales.ts'
import { MemoryExplorer } from '../src/client/MemoryExplorer.tsx'
import { createMemoryPageKeep, type MemoryPageKeep } from '../src/client/memory/state/page-keep.ts'
import type { KnowledgePort } from '../src/client/port.ts'
import type { KnowledgeTranslate } from '../src/client/QuestionMode.tsx'
import { makeStubKnowledgePort } from './support/make-knowledge-port.client.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const t: KnowledgeTranslate = (key, params) => Object.entries(params ?? {}).reduce(
  (text, [name, value]) => text.replace(`{${name}}`, String(value)),
  en[key as KnowledgeKey] ?? key,
)

const fact = (id: string, patch: Partial<MemoryExplorerFact> = {}): MemoryExplorerFact => ({
  id, statement: `statement ${id}`, entities: [], scopeLayer: 'space', scopeId: 's1', kind: 'fact', trust: 'verified',
  pinned: false, accessCount: 0, validFrom: '2026-10-01T00:00:00Z', sourceSessionId: 'session-1', sourceSeq: 1,
  sourceTitle: 'Release chat', ...patch,
})

const content = `The release ships on Friday. ${'Every build is checked twice. '.repeat(30)}The last sentence.`
const summary: MemoryExplorerMentalModel = {
  modelId: 'mm1', modelKey: 'topic', modelKind: 'topic', title: 'Release plan', content, scopeLayer: 'space', scopeId: 's1',
  sourceFactCount: 1, sourceFactIds: ['a'], sourceObservationCount: 0, version: 1, dirty: false, updatedAt: '2026-10-02T00:00:00Z',
}

const snapshot: MemoryExplorerSnapshot = {
  spaceId: brandString<Branded<'SpaceId'>>('s1'),
  facts: [fact('a', { pinned: true }), fact('b')],
  episodes: [], procedures: [], edges: [], contradictions: [], consolidationRuns: [],
  mentalModels: [summary],
}

const ok = <T,>(value: T) => ({ ok: true as const, value })
const reads = (value: MemoryExplorerSnapshot = snapshot) =>
  vi.fn<KnowledgePort['listMemories']>(async () => ok(value))

async function open(port: KnowledgePort, kept?: MemoryPageKeep, lease = new AbortController().signal, initialTab: 'summary' | 'all' = 'summary') {
  const view = render(<MemoryExplorer port={port} lease={lease} t={t} kept={kept} initialTab={initialTab} />)
  await act(async () => {})
  return view
}

describe('opening the Memory page', () => {
  it('draws the summary from one read and fills in the details with one more', async () => {
    const listMemories = reads()
    const listMentalModels = vi.fn<KnowledgePort['listMentalModels']>(async () => ok({ models: [] }))
    await open(makeStubKnowledgePort({ listMemories, listMentalModels }))
    expect(screen.getByText('Release plan')).toBeTruthy()
    expect(listMemories.mock.calls.map(([request]: [MemoryExplorerListRequest, ...unknown[]]) => request.lite)).toEqual([true, false])
    expect(listMentalModels).not.toHaveBeenCalled()
  })

  it('shows the kept page at once on a second opening and checks it behind', async () => {
    const kept = createMemoryPageKeep()
    const lease = new AbortController().signal
    const listMemories = reads()
    const port = makeStubKnowledgePort({ listMemories })
    const first = await open(port, kept, lease)
    first.unmount()
    listMemories.mockClear()
    listMemories.mockImplementation(() => new Promise(() => {}))
    render(<MemoryExplorer port={port} lease={lease} t={t} kept={kept} initialTab="summary" />)
    expect(screen.getByText('Release plan')).toBeTruthy()
    expect(screen.queryByRole('status', { name: en['memory.loading'] })).toBeNull()
    await act(async () => {})
    expect(listMemories).toHaveBeenCalledTimes(1)
  })

  it('keeps nothing across members', async () => {
    const kept = createMemoryPageKeep()
    const port = makeStubKnowledgePort({ listMemories: reads() })
    ;(await open(port, kept)).unmount()
    vi.mocked(port.listMemories).mockImplementation(() => new Promise(() => {}))
    await open(port, kept)
    expect(screen.queryByText('Release plan')).toBeNull()
  })

  it('says that a slow engine has not answered and offers to read again', async () => {
    vi.useFakeTimers()
    const listMemories = vi.fn<KnowledgePort['listMemories']>(() => new Promise(() => {}))
    await open(makeStubKnowledgePort({ listMemories }))
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
    expect(screen.getByText(en['memory.slow.title'])).toBeTruthy()
    listMemories.mockImplementation(async () => ok(snapshot))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.retry })) })
    expect(screen.getByText('Release plan')).toBeTruthy()
  })

  it('reports a dead engine with a button that reads again', async () => {
    const listMemories = vi.fn<KnowledgePort['listMemories']>(async () => { throw new Error('down') })
    await open(makeStubKnowledgePort({ listMemories }))
    expect(screen.getByText(en['memory.page.errorTitle'])).toBeTruthy()
    listMemories.mockImplementation(async () => ok(snapshot))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.retry })) })
    expect(screen.getByText('Release plan')).toBeTruthy()
  })

  it('shows one sentence of a long summary and unfolds the rest with its facts and sources', async () => {
    await open(makeStubKnowledgePort({ listMemories: reads() }))
    const card = document.querySelector('[data-topic-card="mm1"]')!
    expect(card.textContent).toContain('The release ships on Friday.')
    expect(card.textContent).not.toContain('The last sentence.')
    fireEvent.click(screen.getAllByRole('button', { name: en['memory.models.expand'] })[0]!)
    expect(card.textContent).toContain('The last sentence.')
    const row = card.querySelector('[data-topic-fact="a"]')!
    expect(row.textContent).toContain('Release chat')
    expect(row.querySelector('time')!.getAttribute('datetime')).toBe('2026-10-01T00:00:00Z')
  })

  it('keeps the sidebar counts while the list is filtered, and marks counts of a partial read', async () => {
    const listMemories = vi.fn<KnowledgePort['listMemories']>(async (request: MemoryExplorerListRequest) => ok(request.pinnedOnly === true
      ? { ...snapshot, facts: [fact('a', { pinned: true })] }
      : { ...snapshot, next: brandString<NonNullable<MemoryExplorerSnapshot['next']>>('b') }))
    await open(makeStubKnowledgePort({ listMemories }), undefined, undefined, 'all')
    const count = () => document.querySelector('[data-memory-nav="all"]')!.textContent
    expect(count()).toContain('2+')
    await act(async () => { fireEvent.click(document.querySelector('[data-memory-nav="pinned"]')!) })
    expect(count()).toContain('2+')
    expect(listMemories.mock.calls.every(([request]: [MemoryExplorerListRequest, ...unknown[]]) => request.after === undefined)).toBe(true)
  })

  it('says so again when the read after a retry stays unanswered too', async () => {
    vi.useFakeTimers()
    await open(makeStubKnowledgePort({ listMemories: vi.fn<KnowledgePort['listMemories']>(() => new Promise(() => {})) }))
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.retry })) })
    expect(screen.queryByText(en['memory.slow.title'])).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
    expect(screen.getByText(en['memory.slow.title'])).toBeTruthy()
  })

  it('says that the map is still waiting when only the full read stays unanswered', async () => {
    vi.useFakeTimers()
    const listMemories = vi.fn<KnowledgePort['listMemories']>((request: MemoryExplorerListRequest) => request.lite === true
      ? Promise.resolve(ok(snapshot))
      : new Promise(() => {}))
    await open(makeStubKnowledgePort({ listMemories }))
    await act(async () => { fireEvent.click(screen.getByRole('tab', { name: en['memory.tab.map'] })) })
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
    expect(screen.getByText(en['memory.slow.title'])).toBeTruthy()
  })

  it('stops the grey bars when summaries read on their own stay unanswered', async () => {
    vi.useFakeTimers()
    const { mentalModels: _omitted, ...bare } = snapshot
    await open(makeStubKnowledgePort({
      listMemories: reads(bare),
      listMentalModels: vi.fn<KnowledgePort['listMentalModels']>(() => new Promise(() => {})),
    }))
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
    expect(screen.queryByRole('status', { name: en['memory.loading'] })).toBeNull()
    expect(screen.getByText('statement b')).toBeTruthy()
  })

  it('never shows a session id as the source of a fact', async () => {
    const id = 'session-0f8fad5b-d9cb-469f-a165-70867728950e'
    await open(makeStubKnowledgePort({ listMemories: reads({ ...snapshot, facts: [fact('a', { sourceTitle: id })] }) }))
    fireEvent.click(screen.getByRole('button', { name: en['memory.models.expand'] }))
    expect(document.querySelector('[data-topic-fact="a"]')!.textContent).not.toContain(id)
  })

  it('drops the kept page when a memory changes while the list is filtered', async () => {
    const kept = createMemoryPageKeep()
    const lease = new AbortController().signal
    const port = makeStubKnowledgePort({ listMemories: reads() })
    await open(port, kept, lease, 'all')
    expect(kept.get(port, lease)).toBeDefined()
    await act(async () => { fireEvent.click(document.querySelector('[data-memory-nav="pinned"]')!) })
    fireEvent.click(document.querySelector('[data-memory-menu="a"]')!)
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: en['memory.fact.unpin'] })) })
    expect(kept.get(port, lease)).toBeUndefined()
  })

  it('marks the toolbar count of a partial read like the sidebar count', async () => {
    const next = brandString<NonNullable<MemoryExplorerSnapshot['next']>>('b')
    await open(makeStubKnowledgePort({ listMemories: reads({ ...snapshot, next }) }), undefined, undefined, 'all')
    await act(async () => { fireEvent.click(document.querySelector('[data-memory-nav="pinned"]')!) })
    expect(document.querySelector('h1')!.parentElement!.textContent).toContain('+')
  })
})

describe('an answer on the summary', () => {
  it('stays when the details of the same memories arrive', async () => {
    let finish: (() => void) | undefined
    const listMemories = vi.fn<KnowledgePort['listMemories']>((request: MemoryExplorerListRequest) => request.lite === true
      ? Promise.resolve(ok(snapshot))
      : new Promise((resolve) => { finish = () => { resolve(ok({ ...snapshot, governanceQueue: [] })) } }))
    const traceRecall = vi.fn<KnowledgePort['traceRecall']>(() => new Promise(() => {}))
    await open(makeStubKnowledgePort({ listMemories, traceRecall }))
    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'release' } })
    fireEvent.submit(search.closest('form')!)
    await act(async () => { finish!() })
    expect(screen.getByText(en['memory.page.asking'])).toBeTruthy()
    expect(traceRecall.mock.calls[0]![1].aborted).toBe(false)
  })
})
