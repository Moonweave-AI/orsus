// @vitest-environment jsdom
/** Moving through the Memory workspace: between the list, the detail panel and the map, from search and from an answer. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { brandString } from '@moonweaveai/orsus-brand'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MemoryExplorerFact, MemoryExplorerListRequest, MemoryExplorerSnapshot } from '../src/types.ts'
import { en, type KnowledgeKey } from '../src/client/locales.ts'
import { MemoryExplorer } from '../src/client/MemoryExplorer.tsx'
import type { KnowledgePort } from '../src/client/port.ts'
import type { KnowledgeTranslate } from '../src/client/QuestionMode.tsx'
import { makeStubKnowledgePort } from './support/make-knowledge-port.client.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const t: KnowledgeTranslate = (key, params) => Object.entries(params ?? {}).reduce(
  (text, [name, value]) => text.replace(`{${name}}`, String(value)),
  en[key as KnowledgeKey] ?? key,
)

const fact = (id: string, statement: string, patch: Partial<MemoryExplorerFact> = {}): MemoryExplorerFact => ({
  id, statement, entities: ['Atlas', 'Postgres'], entity: 'Atlas', predicate: 'database', scopeLayer: 'space', scopeId: 's1', kind: 'fact',
  trust: 'verified', pinned: false, accessCount: 0, validFrom: '2026-10-01T00:00:00Z', sourceSessionId: 'session-1', sourceSeq: 1, ...patch,
})
const edge = (id: string, relation: string, targetEntity: string, invalidatedAt?: string) => ({
  id, scopeLayer: 'space' as const, scopeId: 's1', sourceEntity: 'Atlas', relation, targetEntity, factId: 'f1', weight: 1,
  validFrom: '2026-10-01T00:00:00Z', recordedAt: '2026-10-01T00:00:00Z', ...(invalidatedAt === undefined ? {} : { invalidatedAt }),
})
const snapshot: MemoryExplorerSnapshot = {
  spaceId: brandString<MemoryExplorerSnapshot['spaceId']>('s1'),
  facts: [
    fact('f1', 'Atlas runs on Postgres.'),
    fact('f3', 'Zephyr ships monthly.', { entities: ['Zephyr'], entity: 'Zephyr', validFrom: '2026-12-01T00:00:00Z' }),
  ],
  episodes: [],
  procedures: [],
  edges: [edge('e1', 'runs_on', 'Postgres'), edge('e2', 'was_on', 'Mysql', '2026-11-01T00:00:00Z')],
  contradictions: [],
  consolidationRuns: [],
  communities: [{ id: 'c1', label: 'Platform', summary: 'Core services.', colorIndex: 0, memberEntities: ['Atlas', 'Postgres'], factCount: 1, activeEdgeCount: 1 }],
}

function makePort(overrides: Partial<KnowledgePort> = {}, shown: MemoryExplorerSnapshot = snapshot): KnowledgePort {
  return makeStubKnowledgePort(overrides, { snapshot: shown })
}

async function open(port: KnowledgePort = makePort()) {
  render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
  await screen.findByText('Atlas runs on Postgres.')
  await act(async () => {})
}
const detail = () => screen.getByLabelText(en['memory.aria.detail'])
const circle = (id: string) => document.querySelector(`[data-map-node="${id}"]`)
const mapDetail = () => document.querySelector<HTMLElement>('[data-map-detail]')
const openMap = async () => {
  fireEvent.click(screen.getByRole('tab', { name: en['memory.tab.map'] }))
  await waitFor(() => { expect(circle('ent:atlas')).not.toBeNull() })
}
const palette = async () => {
  fireEvent.keyDown(window, { key: 'k', metaKey: true })
  return await screen.findByRole('dialog')
}
const jump = async (name: RegExp) => {
  const dialog = await palette()
  const hit = await waitFor(() => within(dialog).getAllByRole('button', { name }).at(-1)!)
  await act(async () => { fireEvent.click(hit) })
}

describe('what a selection opens in the detail panel of the list', () => {
  it('walks from a topic to its members, from a name to its relation and the memory behind it, and back to the overview', async () => {
    await open()
    await jump(/Platform/)
    expect(within(detail()).getByText('Core services.')).toBeTruthy()
    fireEvent.click(within(detail()).getByRole('button', { name: en['memory.inspector.focusCommunity'] }))
    expect(document.querySelector('[data-memory-nav="comm:c1"]')?.getAttribute('aria-current')).toBe('page')
    fireEvent.click(within(detail()).getAllByRole('button', { name: /^Atlas/ })[0]!)
    expect(within(detail()).getByRole('heading', { name: 'Atlas' })).toBeTruthy()
    fireEvent.click(within(detail()).getAllByRole('button', { name: /runs.on/i })[0]!)
    expect(within(detail()).getByText(en['memory.graph.activeBadge'])).toBeTruthy()
    fireEvent.click(within(detail()).getByRole('button', { name: /Atlas runs on Postgres/ }))
    expect(detail().textContent).toContain('Atlas runs on Postgres.')
    fireEvent.click(within(detail()).getByRole('button', { name: en['memory.detail.close'] }))
    expect(screen.queryByRole('heading', { name: 'Atlas' })).toBeNull()
  })

  it('shows what is around a name on the map, with the name selected', async () => {
    await open()
    await jump(/Platform/)
    fireEvent.click(within(detail()).getAllByRole('button', { name: /^Atlas/ })[0]!)
    fireEvent.click(within(detail()).getByRole('button', { name: en['memory.inspector.openGraph'] }))
    await waitFor(() => { expect(mapDetail()?.getAttribute('aria-label')).toBe('Atlas') })
  })
})

describe('the detail panel of the map', () => {
  it('shows an ended relation as earlier, and offers no way to end it at its time', async () => {
    await open()
    await openMap()
    fireEvent.click(circle('ent:atlas')!)
    expect(within(mapDetail()!).getByRole('heading', { name: en['memory.map.earlier'] })).toBeTruthy()
    expect(mapDetail()!.textContent).toContain('was on')
    fireEvent.change(screen.getByRole('slider', { name: en['memory.map.timeScrubber'] }), { target: { value: '0' } })
    fireEvent.click(document.querySelector('[data-map-link="e2"] path:last-of-type')!)
    expect(mapDetail()!.getAttribute('aria-label')).toBe('was on')
    expect(within(mapDetail()!).queryByRole('button', { name: en['memory.map.endRelation'] })).toBeNull()
  })

  it('opens a name and a memory in the list', async () => {
    await open()
    await openMap()
    fireEvent.click(circle('ent:atlas')!)
    fireEvent.click(within(mapDetail()!).getByRole('button', { name: en['memory.map.edit'] }))
    expect(within(detail()).getByRole('heading', { name: 'Atlas' })).toBeTruthy()
    await openMap()
    fireEvent.click(circle('ent:zephyr')!)
    await waitFor(() => { expect(circle('f3')).not.toBeNull() })
    fireEvent.click(circle('f3')!)
    fireEvent.click(within(mapDetail()!).getByRole('button', { name: en['memory.map.details'] }))
    expect(detail().textContent).toContain('Zephyr ships monthly.')
  })
})

describe('jumping from search and from an answer', () => {
  it('opens a name on the map', async () => {
    await open()
    await jump(/Postgres$/)
    await waitFor(() => { expect(mapDetail()?.getAttribute('aria-label')).toBe('Postgres') })
  })

  it('opens a memory in the list, also when the map is in front', async () => {
    await open()
    await openMap()
    await jump(/Atlas runs on Postgres/)
    expect(document.querySelector('[data-memory-map]')).toBeNull()
    expect(detail().textContent).toContain('Atlas runs on Postgres.')
  })

  it('opens the evidence of an answer, shows the answer on the map, or clears it', async () => {
    const trace = {
      query: 'q', answer: 'It runs on Postgres.', scopesSearched: [], seedEntities: ['Atlas'], pprHops: 1,
      pprPaths: [], candidatesEvaluated: 1,
      scoreBreakdown: [{
        factId: 'f1', statement: 'Atlas runs on Postgres.', scopeLayer: 'space' as const, scopeId: 's1', trust: 'verified' as const, ppr: 0.4,
        fts: 0.9, vector: 0.8, recency: 0.9, entityBonus: 1, trustWeight: 1, total: 1.9, packed: true,
      }], contradictions: [], tokenBudgetUsed: 1, tokenBudgetMax: 10, layerTokenUsage: {}, durationMs: 1, compiledFactsCount: 1,
      compiledEpisodesCount: 0, compiledProceduresCount: 0, recentConsolidations: [],
    }
    await open(makePort({ traceRecall: async () => ({ ok: true, value: trace }) }))
    const ask = async () => {
      const dialog = await palette()
      fireEvent.click(within(dialog).getByRole('tab', { name: en['memory.palette.tabAsk'] }))
      const input = within(dialog).getByRole('textbox')
      fireEvent.change(input, { target: { value: 'database?' } })
      await act(async () => { fireEvent.submit(input.closest('form')!) })
      return dialog
    }
    const first = await ask()
    fireEvent.click(within(first).getByRole('button', { name: en['memory.ask.clear'] }))
    expect(within(first).queryByText('It runs on Postgres.')).toBeNull()
    await act(async () => { fireEvent.submit(within(first).getByRole('textbox').closest('form')!) })
    fireEvent.click(within(first).getByRole('button', { name: /Atlas runs on Postgres/ }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(detail().textContent).toContain('Atlas runs on Postgres.')
    fireEvent.click(within(await ask()).getByRole('button', { name: en['memory.palette.illuminateGraph'] }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => { expect(document.querySelector('[data-map-answer]')).not.toBeNull() })
    expect(circle('ent:atlas')!.hasAttribute('data-dim')).toBe(false)
    expect(circle('ent:zephyr')!.hasAttribute('data-dim')).toBe(true)
    fireEvent.click(within(document.querySelector<HTMLElement>('[data-map-answer]')!).getByRole('button', { name: en['memory.map.showAll'] }))
    expect(document.querySelector('[data-map-answer]')).toBeNull()
    expect(circle('ent:zephyr')!.hasAttribute('data-dim')).toBe(false)
  })

  it('highlights the search result under the pointer', async () => {
    await open()
    const dialog = await palette()
    const last = (await waitFor(() => within(dialog).getAllByRole('button', { name: /Postgres/ }))).at(-1)!
    fireEvent.mouseEnter(last)
    expect(last.getAttribute('data-active')).toBe('true')
    // Enter that an input method reports only as code 229 does not open the highlighted result.
    fireEvent.keyDown(within(dialog).getByRole('textbox'), { key: 'Enter', keyCode: 229 })
    expect(screen.getByRole('dialog')).toBe(dialog)
    fireEvent.keyDown(within(dialog).getByRole('textbox'), { key: 'Enter' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('the list and its sidebar', () => {
  it('keeps a disputed memory out of the list, shows an error with retry, and hides unverified counts when the detailed read fails', async () => {
    let failDetails = true
    const detailedSnapshot = {
      ...snapshot,
      facts: [...snapshot.facts, fact('f2', 'Atlas may move.', { epistemicStatus: 'disputed' })],
      governanceQueue: [{
        id: 'gov-1',
        kind: 'disputed-fact' as const,
        status: 'pending' as const,
        existingStatement: 'Atlas runs on Postgres.',
        candidateStatement: 'Atlas may move.',
        factIds: ['f2'],
        createdAt: '2026-11-01T00:00:00Z',
      }],
    }
    const liteSnapshot = { ...detailedSnapshot, governanceQueue: undefined, edges: [], episodes: [] }
    const listMemories = vi.fn<KnowledgePort['listMemories']>(async (request: MemoryExplorerListRequest) => {
      if (request.lite !== true) {
        if (failDetails) throw new Error('no details')
        return { ok: true, value: detailedSnapshot }
      }
      return { ok: true, value: liteSnapshot }
    })
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
    render(<MemoryExplorer port={makePort({ listMemories })} lease={new AbortController().signal} t={t} />)
    expect(await screen.findByText('Atlas runs on Postgres.')).toBeTruthy()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(en['memory.loadError'])
    expect(screen.queryByText('Atlas may move.')).toBeNull()
    expect(document.querySelector('[data-memory-nav="entities"]')?.textContent).toBe(en['memory.nav.entities'])
    expect(document.querySelector('[data-memory-nav="review"]')?.textContent).toBe(en['memory.nav.review'])

    failDetails = false
    fireEvent.click(within(alert).getByRole('button', { name: en.retry }))
    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull()
      expect(document.querySelector('[data-memory-nav="review"]')?.textContent).toContain('1')
    })
  })

  it('lists a disputed memory once the detailed read shows no review holds it', async () => {
    const shown = { ...snapshot, facts: [...snapshot.facts, fact('f2', 'Atlas may move.', { epistemicStatus: 'disputed' })] }
    render(<MemoryExplorer port={makePort({}, shown)} lease={new AbortController().signal} t={t} />)
    expect(await screen.findByText('Atlas may move.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['memory.nav.collapse'] }))
    expect(screen.getByRole('button', { name: en['memory.nav.expand'] })).toBeTruthy()
  })

  it('collapses the sidebar on a narrow screen and ignores choosing the open section again', async () => {
    const removed = vi.fn()
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: removed }))
    const view = render(<MemoryExplorer port={makePort()} lease={new AbortController().signal} t={t} />)
    await screen.findByText('Atlas runs on Postgres.')
    expect(screen.queryByRole('button', { name: en['memory.nav.collapse'] })).toBeNull()
    fireEvent.click(screen.getByText('Atlas runs on Postgres.'))
    expect(screen.getByRole('button', { name: en['memory.detail.close'] })).toBeTruthy()
    fireEvent.click(document.querySelector('[data-memory-nav="all"]')!)
    expect(screen.getByRole('button', { name: en['memory.detail.close'] })).toBeTruthy()
    view.unmount()
    expect(removed).toHaveBeenCalled()
  })

  it('removes the notice of a change after it has been read', async () => {
    await open(makePort({ pinMemory: async () => ({ ok: true, value: { ok: true, factId: 'f1' } }) }))
    fireEvent.click(screen.getByText('Atlas runs on Postgres.'))
    vi.useFakeTimers()
    try {
      await act(async () => { fireEvent.click(within(detail()).getByRole('button', { name: en['memory.fact.pin'] })) })
      expect(screen.getByText(en['memory.toast.pinned'])).toBeTruthy()
      await act(async () => { vi.advanceTimersByTime(10_000) })
      expect(screen.queryByText(en['memory.toast.pinned'])).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
