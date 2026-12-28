// @vitest-environment jsdom
/** The Memory page tabs: route helpers, Summary, Map and the dated history. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { brandString, type Branded } from '@moonweaveai/orsus-brand'
import type {
  MemoryExplorerEngineStatus, MemoryExplorerFact, MemoryExplorerListRequest, MemoryExplorerSnapshot,
} from '../src/types.ts'
import { en, type KnowledgeKey } from '../src/client/locales.ts'
import {
  contestedFactIds, formatMemoryDate, parseMemoryRoute, pendingClaimIds, scopeLabel, shortDate, shortDateTime,
  versionChains, versionNumber, type MemoryRoute,
} from '../src/client/memory/page/data.ts'
import { groupFactsForList } from '../src/client/memory/components/MemoryList.tsx'
import { MemoryExplorer } from '../src/client/MemoryExplorer.tsx'
import type { KnowledgePort } from '../src/client/port.ts'
import type { KnowledgeTranslate } from '../src/client/QuestionMode.tsx'
import { latelyEntries } from '../src/client/memory/page/Lately.tsx'
import { DEFAULT_STUB_ENGINE_STATUS, makeStubKnowledgePort } from './support/make-knowledge-port.client.ts'

afterEach(cleanup)

const t: KnowledgeTranslate = (key, params) => Object.entries(params ?? {}).reduce(
  (text, [name, value]) => text.replace(`{${name}}`, String(value)),
  en[key as KnowledgeKey] ?? key,
)

const fact = (id: string, patch: Partial<MemoryExplorerFact> = {}): MemoryExplorerFact => ({
  id,
  statement: `statement ${id}`,
  entities: [],
  scopeLayer: 'space',
  scopeId: 's1',
  kind: 'fact',
  trust: 'verified',
  pinned: false,
  accessCount: 0,
  validFrom: '2026-10-01T00:00:00Z',
  sourceSessionId: 'session-1',
  sourceSeq: 1,
  ...patch,
})

const snapshot: MemoryExplorerSnapshot = {
  spaceId: brandString<Branded<'SpaceId'>>('s1'),
  facts: [fact('new', { revision: 2, supersedesFactId: 'old' }), fact('old', { invalidAt: '2026-11-01T00:00:00Z' })],
  episodes: [],
  procedures: [],
  edges: [],
  contradictions: [],
  consolidationRuns: [],
  governanceQueue: [{
    id: 'conflict:new',
    kind: 'disputed-fact',
    status: 'pending',
    existingStatement: 'before',
    candidateStatement: 'after',
    createdAt: '2026-11-01T00:00:00Z',
  }],
}

function show(hash: string, overrides: Partial<KnowledgePort> = {}) {
  const port = makeStubKnowledgePort({
    listMemories: vi.fn(async () => ({ ok: true as const, value: snapshot })),
    listMentalModels: vi.fn(async () => ({ ok: true as const, value: { models: [] } })),
    resolveGovernance: vi.fn(async () => ({ ok: true as const, value: { ok: true as const } })),
    ...overrides,
  })
  const route = parseMemoryRoute(hash) as MemoryRoute
  render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} route={route} />)
  return port
}

describe('parseMemoryRoute', () => {
  it('leaves the workspace route alone and reads each view', () => {
    expect(parseMemoryRoute('#/memory')).toBeNull()
    expect(parseMemoryRoute('#/settings/memory')).toBeNull()
    expect(parseMemoryRoute('#/memory/history')?.tab).toBe('history')
    expect(parseMemoryRoute('#/memory/remembered/graph')?.graph).toBe(true)
    expect(parseMemoryRoute('#/memory/fact/f1/forgotten')).toMatchObject({ factId: 'f1', forgotten: true })
  })

  it('chains a fact to the version it replaced', () => {
    expect(versionChains(snapshot.facts)(snapshot.facts[1]!).map(item => item.id)).toEqual(['new', 'old'])
  })
})

describe('scopes, claims and versions', () => {
  it('names the Space and its agents, and other scopes by layer', () => {
    const names = { 'space:s1': 'Acme', 'agent:r1': 'Ledger' }
    expect(scopeLabel(t, names, 'space', 's1')).toBe('Acme Space')
    expect(scopeLabel(t, names, 'agent', 'r1')).toBe('Ledger')
    expect(scopeLabel(t, names, 'global', 'u1')).toBe(en['memory.page.everyone'])
    expect(scopeLabel(t, undefined, 'project', 'p1')).toBe(en['memory.layer.project'])
  })

  it('separates an unaccepted claim from the fact it disagrees with', () => {
    const items = [{ ...snapshot.governanceQueue![0]!, factIds: ['new', 'held'] }]
    expect([...pendingClaimIds(items)]).toEqual(['new'])
    expect([...contestedFactIds(items)]).toEqual(['held'])
  })

  it('numbers versions by their place in the chain', () => {
    const chain = [fact('c'), fact('b', { revision: 2, invalidAt: '2026-11-01T00:00:00Z' }), fact('a', { revision: 2, invalidAt: '2026-10-01T00:00:00Z' })]
    expect(chain.map(item => versionNumber(chain, item))).toEqual([3, 2, 1])
  })
})

describe('route, date and chain helpers', () => {
  it('reads the views a link can name and ignores a query string', () => {
    expect(parseMemoryRoute('#/memory/review/conflict%20one?from=inbox')).toMatchObject({ tab: 'review', factId: 'conflict one' })
    expect(parseMemoryRoute('#/memory/review')).toEqual({ tab: 'review', unifiedTab: 'summary', section: 'review', graph: false, forgotten: false, health: false })
    expect(parseMemoryRoute('#/memory/remembered')?.graph).toBe(false)
    expect(parseMemoryRoute('#/memory/health/degraded')?.health).toBe(true)
    expect(parseMemoryRoute('#/memory/health')?.health).toBe(false)
    expect(parseMemoryRoute('#/memory/fact')).toBeNull()
    expect(parseMemoryRoute('#/memory/unknown')).toBeNull()
  })

  it('writes a day and minute, and leaves text that is not a date as written', () => {
    expect(shortDateTime(t, new Date(2026, 10, 28, 6, 4).toISOString())).toBe('Nov 28, 06:04')
    expect(shortDateTime(t, 'last week')).toBe('last week')
    expect(shortDate(t, 'last week')).toBe('last week')
  })

  it('names a scope with no layer as nothing, and a record the list does not hold as version one', () => {
    expect(scopeLabel(t, undefined, undefined, undefined)).toBe('')
    expect(versionNumber([], fact('alone', { invalidAt: '2026-11-01T00:00:00Z' }))).toBe(1)
    expect([...pendingClaimIds(undefined)]).toEqual([])
    expect([...contestedFactIds(undefined)]).toEqual([])
    expect([...contestedFactIds([{ ...snapshot.governanceQueue![0]!, status: 'approved', factIds: ['x'] }])]).toEqual([])
  })

  it('keeps one chain when the replaced record is missing or two records replace each other', () => {
    const orphan = [fact('b', { supersedesFactId: 'gone', validFrom: '2026-10-02T00:00:00Z' }), fact('c', { supersedesFactId: 'gone' })]
    expect(versionChains(orphan)(orphan[0]!).map(item => item.id)).toEqual(['b', 'c'])
    const loop = [fact('x', { supersedesFactId: 'y' }), fact('y', { supersedesFactId: 'x' })]
    expect(versionChains(loop)(loop[0]!).length).toBeGreaterThan(0)
    expect(versionChains([])(fact('elsewhere')).map(item => item.id)).toEqual(['elsewhere'])
    const sameDay = [fact('first'), fact('second', { supersedesFactId: 'first', revision: 2 })]
    expect(versionChains(sameDay)(sameDay[0]!).map(item => item.id)).toEqual(['second', 'first'])
  })
})

const listing = (value: MemoryExplorerSnapshot) => vi.fn(async () => ({ ok: true as const, value }))
const button = (name: string | RegExp) => screen.getByRole('button', { name })

describe('history', () => {
  const lyon = fact('v2', {
    statement: 'Office is in Lyon', supersedesFactId: 'v1', validFrom: '2026-09-02T12:00:00Z', sourceTitle: 'Move chat',
    recordedFrom: '2026-09-02T12:00:00Z',
  })
  const paris = fact('v1', {
    statement: 'Office is in Paris', validFrom: '2026-08-02T12:00:00Z', invalidAt: '2026-09-02T12:00:00Z', sourceTitle: 'Lease',
    sourceSessionId: 'session-2',
  })
  const single = fact('solo', { statement: 'Payday is Friday', scopeLayer: 'agent', scopeId: 'r1', validFrom: '2026-07-02T12:00:00Z' })
  const value: MemoryExplorerSnapshot = {
    ...snapshot, facts: [single, lyon, paris], governanceQueue: [], scopeNames: { 'agent:r1': 'Ledger' },
  }
  const row = (text: string) => screen.getByRole('button', { name: new RegExp(text), expanded: false })

  it('expands the fact with versions, shows their sources and opens the newest one', async () => {
    const getFactHistory = vi.fn(async () => ({ ok: true as const, value: {
      factId: 'v1',
      versions: [paris, lyon],
      sourceObservations: [
        { observationId: 'o', sessionId: 'session-1', speakerRole: 'user', content: 'We moved', receivedAt: '2026-09-02T00:00:00Z' },
      ],
    } }))
    show('#/memory/history/v1', { listMemories: listing(value), getFactHistory })
    expect(await screen.findByText('“We moved” · Move chat')).toBeTruthy()
    expect(screen.getByText('Lease')).toBeTruthy()
    expect(screen.getByText(en['memory.page.shownInSnapshot'])).toBeTruthy()
    expect(screen.getByText(en['memory.page.replacedLater'])).toBeTruthy()
    fireEvent.click(button(new RegExp('Payday is Friday')))
    expect(screen.queryByText('Lease')).toBeNull()
    fireEvent.click(button(new RegExp('Payday is Friday')))
    expect(screen.queryByRole('button', { name: new RegExp(en['memory.page.openDetails']) })).toBeNull()
    fireEvent.click(row('Office is in Paris'))
    await press(en['memory.page.openDetails'])
    expect((await screen.findByRole('complementary', { name: en['memory.aria.detail'] })).textContent).toContain('Office is in Lyon')
  })

  it('dates a replaced version by its first record, never by the revision that ended it', async () => {
    const ended = { ...paris, revision: 2, recordedFrom: '2026-09-02T12:00:00Z' }
    const first = vi.fn(async () => ({ ok: true as const, value: {
      factId: 'v1', versions: [{ ...ended, firstRecordedFrom: '2026-08-02T12:00:00Z' }, lyon], sourceObservations: [],
    } }))
    const recorded = () => screen.queryAllByText(new RegExp(`^${en['memory.page.recorded']} `)).map(item => item.textContent)
    const rows = { ...value, facts: [single, lyon, ended] }
    show('#/memory/history/v1', { listMemories: listing(rows), getFactHistory: first })
    await waitFor(() => { expect(recorded()).toEqual([expect.stringContaining('Sep 2'), expect.stringContaining('Aug 2')]) })
    cleanup()
    show('#/memory/history/v1', { listMemories: listing(rows), getFactHistory: vi.fn(async () => { throw new Error('gone') }) })
    expect(await screen.findByText('Lease')).toBeTruthy()
    expect(recorded()).toEqual([expect.stringContaining('Sep 2')])
  })

  it('opens the first fact with versions, keeping the loaded chain when the excerpts cannot be read', async () => {
    show('#/memory/history', { listMemories: listing(value), getFactHistory: vi.fn(async () => { throw new Error('gone') }) })
    expect(await screen.findByText('Move chat')).toBeTruthy()
    expect(screen.getAllByText('Office is in Paris').length).toBeGreaterThan(1)
    const picker = screen.getByRole('group', { name: en['memory.page.quickDates'] })
    expect(within(picker).getAllByRole('button')).toHaveLength(4)
  })

  it('asks what was known on a day and lets the recording day differ', async () => {
    const listMemories = listing(value)
    show('#/memory/history', { listMemories })
    const date = await screen.findByLabelText(en['memory.page.asOfDate'])
    expect(date.getAttribute('min')).toBe('2026-07-02')
    fireEvent.change(date, { target: { value: '' } })
    fireEvent.click(within(screen.getByRole('group', { name: en['memory.page.quickDates'] })).getByRole('button', { name: 'Aug 2' }))
    expect((date as HTMLInputElement).value).toBe('2026-08-02')
    fireEvent.click(screen.getByRole('switch', { name: en['memory.page.knewThen'] }))
    const recorded = screen.getByLabelText(en['memory.page.recordedBy']) as HTMLInputElement
    expect(recorded.value).toBe('2026-08-02')
    fireEvent.click(within(screen.getByRole('group', { name: en['memory.page.quickDates'] })).getByRole('button', { name: 'Sep 2' }))
    expect(recorded.value).toBe('2026-09-02')
    fireEvent.change(recorded, { target: { value: '2026-09-10' } })
    expect(await screen.findByText(/true on 2026-09-02 based only on what was recorded by 2026-09-10/)).toBeTruthy()
    expect(listMemories).toHaveBeenCalledWith(expect.objectContaining({
      asOf: new Date('2026-09-02T23:59:59.999').toISOString(),
      recordedBy: new Date('2026-09-10T23:59:59.999').toISOString(),
    }), expect.anything())
    fireEvent.click(screen.getByRole('switch', { name: en['memory.page.knewThen'] }))
    expect(screen.queryByLabelText(en['memory.page.recordedBy'])).toBeNull()
  })

  it('shows only the chosen scope and says when a day holds nothing', async () => {
    show('#/memory/history', { listMemories: vi.fn(async (request: { asOf?: string }) => ({
      ok: true as const, value: request.asOf?.startsWith('2026-01') === true ? { ...value, facts: [] } : value,
    })) })
    await screen.findByText(/^Showing 3 facts/)
    fireEvent.click(button(en['memory.page.chooseScope']))
    fireEvent.click(screen.getByRole('menuitem', { name: /Ledger/ }))
    expect(screen.getByText(/^Showing 1 facts/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en['memory.page.asOfDate']), { target: { value: '2026-01-05' } })
    expect(await screen.findByText(en['memory.page.noneOnDate'])).toBeTruthy()
    fireEvent.click(button(en['memory.page.showToday']))
    expect(await screen.findByText(/^Showing 1 facts/)).toBeTruthy()
  })

  it('quotes a source that has no title, and offers no earliest date when nothing is older than today', async () => {
    const now = new Date().toISOString()
    show('#/memory/history', {
      listMemories: listing({ ...value, facts: [fact('today', { validFrom: now })] }),
      getFactHistory: vi.fn(async () => ({ ok: true as const, value: {
        factId: 'today', versions: [fact('today', { validFrom: now })],
        sourceObservations: [
          { observationId: 'o', sessionId: 'session-1', speakerRole: 'user', content: 'Just said', receivedAt: now },
        ],
      } })),
    })
    expect(await screen.findByText('“Just said”')).toBeTruthy()
    expect(screen.getByLabelText(en['memory.page.asOfDate']).hasAttribute('min')).toBe(false)
  })

  it('does not report the failure of a day that was left before its read ended', async () => {
    let fail: () => void = () => {}
    show('#/memory/history', { listMemories: vi.fn(async (request: { asOf?: string }) => {
      if (request.asOf?.startsWith('2026-01') !== true) return { ok: true as const, value }
      return new Promise<never>((_resolve, reject) => { fail = () => { reject(new Error('late')) } })
    }) })
    const date = await screen.findByLabelText(en['memory.page.asOfDate'])
    fireEvent.change(date, { target: { value: '2026-01-05' } })
    fireEvent.change(date, { target: { value: '2026-10-05' } })
    await act(async () => { fail() })
    expect(await screen.findByText(/^Showing 3 facts/)).toBeTruthy()
    expect(screen.queryByText(en['memory.page.errorTitle'])).toBeNull()
  })

  it('offers a retry when a day cannot be read, whether the service refuses or fails', async () => {
    let reads = 0
    show('#/memory/history', { listMemories: vi.fn(async (request: { asOf?: string }) => {
      if (request.asOf === undefined) return { ok: true as const, value }
      reads += 1
      if (reads === 1) return { ok: false as const, error: { code: 'remote/unavailable' } as never }
      if (reads === 2) throw new Error('gone')
      return { ok: true as const, value }
    }) })
    await press(en['memory.page.retry'])
    await waitFor(() => { expect(reads).toBe(2) })
    await press(en['memory.page.retry'])
    expect(await screen.findByText(/^Showing 3 facts/)).toBeTruthy()
  })
})

const summaryModel = {
  modelId: 'mm1', modelKey: 'topic', modelKind: 'topic' as const, title: 'v2.0 launch', content: 'The launch is on 20 December.',
  scopeLayer: 'space' as const, scopeId: 's1', sourceFactCount: 1, sourceFactIds: ['new'], sourceObservationCount: 0, version: 1,
  dirty: false, updatedAt: '2026-12-01T00:00:00Z',
}
const ok = <T,>(value: T) => ({ ok: true as const, value })
const press = async (name: string) => { fireEvent.click(await screen.findByRole('button', { name })) }

describe('Summary', () => {
  it('reads the first page and its details only, and says that older memories exist', async () => {
    const reads: (boolean | undefined)[] = []
    const listMemories: KnowledgePort['listMemories'] = async (request: MemoryExplorerListRequest) => {
      reads.push(request.lite)
      const index = Number(request.after ?? 0)
      return ok({
        ...snapshot,
        governanceQueue: [],
        facts: [fact(String(index), { entities: [`page-${index}`] })],
        next: index < 3 ? brandString<NonNullable<MemoryExplorerSnapshot['next']>>(String(index + 1)) : undefined,
      })
    }
    await act(async () => { show('#/memory/summary', { listMemories }) })
    expect(screen.getByText('page-0')).toBeTruthy()
    expect(screen.getByText(en['memory.summary.newestOnly'].replace('{count}', '1'), { exact: false })).toBeTruthy()
    expect(reads).toEqual([true, false])
  })

  it('keeps the search available while topics load', async () => {
    const topics = Promise.withResolvers<Awaited<ReturnType<KnowledgePort['listMentalModels']>>>()
    show('#/memory/summary', { listMentalModels: () => topics.promise })
    expect(await screen.findByRole('searchbox')).toBeTruthy()
    await act(async () => { topics.resolve(ok({ models: [summaryModel] })) })
    expect(await screen.findByText(summaryModel.title)).toBeTruthy()
  })

  it('expands and collapses long, unspaced topic text in the keyboard-scrollable All section', async () => {
    const content = '无刷电机调速。' + '测试记录显示转速稳定，电压为12.5V。'.repeat(50) + '已完成测试。'
    show('#/memory/all', { listMentalModels: async () => ok({
      models: [{ ...summaryModel, title: 'community:chronological-1', content }],
    }) })
    fireEvent.click(document.querySelector('[data-memory-nav="models"]')!)
    const region = await screen.findByRole('region', { name: en['memory.summary.byTopic'] })
    expect(region.tabIndex).toBe(0)
    expect(within(region).getByRole('heading', { name: '无刷电机调速' })).toBeTruthy()
    expect(region.textContent).not.toContain('已完成测试')
    fireEvent.click(within(region).getByText(en['memory.models.expand']))
    const card = region.querySelector('[data-topic-card="mm1"]')!
    expect(card.querySelectorAll('p').length).toBeGreaterThan(2)
    expect(card.textContent).toContain(content)
    fireEvent.click(within(region).getByText(en['memory.models.collapse']))
    expect(region.textContent).not.toContain('已完成测试')
  })

  it('lists one deletion once however many facts it removed', () => {
    const receipt = (deletionReceiptId: string | undefined) => ({
      deletionReceiptId, purgedFactsCount: 3, purgedEpisodesCount: 0, purgedChunksCount: 0, purgedEdgesCount: 0,
      purgedObservationsCount: 0, revalidatedSurvivorsCount: 0, purgedProjections: [],
    })
    const row = (factId: string, deletionReceiptId: string | undefined) => ({
      factId, at: '2026-12-01T00:00:00Z', receipt: receipt(deletionReceiptId),
    })
    const entries = latelyEntries(t, [], [row('a', 'r1'), row('b', 'r1'), row('c', 'r1'), row('d', undefined), row('e', undefined)])
    expect(entries.map(entry => entry.id)).toEqual(['forgot:a', 'forgot:d', 'forgot:e'])
  })

  it('shows what needs a check, the topics with their sources and the latest changes', async () => {
    const port = show('#/memory/summary', { listMentalModels: vi.fn(async () => ok({ models: [summaryModel] })) })
    expect(await screen.findByText('v2.0 launch')).toBeTruthy()
    expect(screen.getByRole('region', { name: en['memory.summary.lately'] }).textContent).toContain(en['memory.summary.latelyChanged'])
    await press(en['memory.summary.yesKeep'])
    await waitFor(() => { expect(port.resolveGovernance).toHaveBeenCalled() })
  })

  it('asks the memory engine from the search field and reports a refused question', async () => {
    const port = show('#/memory/summary', {
      traceRecall: vi.fn(async () => ({ ok: false as const, error: { code: 'knowledge/unavailable' as const, message: 'no' } })),
    })
    const input = await screen.findByRole('searchbox', { name: en['memory.summary.searchPlaceholder'] })
    fireEvent.change(input, { target: { value: 'When do we launch?' } })
    fireEvent.submit(input.closest('form')!)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(port.traceRecall).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'When do we launch?', layer: 'all' }), expect.any(AbortSignal))
  })

  it('stores a change typed into the field', async () => {
    const port = show('#/memory/summary', { createMemory: vi.fn(async () => ok({ ok: true as const, factId: 'made' })) })
    const input = await screen.findByPlaceholderText(en['memory.summary.changePlaceholder'])
    fireEvent.change(input, { target: { value: 'Deploys freeze at 18:00' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => {
      expect(port.createMemory).toHaveBeenCalledWith(
        expect.objectContaining({ statement: 'Deploys freeze at 18:00', layer: 'space' }), expect.any(AbortSignal))
    })
  })

  it('offers a memory that names the same word, and replaces it only when the person chooses it', async () => {
    const value = { ...snapshot, facts: [fact('a', { statement: 'Ann runs design', entity: 'Ann' })], governanceQueue: [] }
    const port = show('#/memory/summary', {
      listMemories: listing(value),
      createMemory: vi.fn(async () => ok({ ok: true as const, factId: 'made' })),
      updateMemory: vi.fn(async () => ok({ ok: true as const, factId: 'fixed' })),
    })
    const input = await screen.findByPlaceholderText(en['memory.summary.changePlaceholder'])
    const suggestion = () => screen.queryByRole('button', { name: /^Replace instead/ })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'The annual review moved' } })
    expect(suggestion()).toBeNull()
    fireEvent.change(input, { target: { value: 'Ann now runs research' } })
    expect(suggestion()?.textContent).toContain('Ann runs design')
    expect(button(en['memory.summary.changeSaveNew'])).toBeTruthy()
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => { expect(port.createMemory).toHaveBeenCalled() })
    expect(port.updateMemory).not.toHaveBeenCalled()

    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: "Ann's team now runs research" } })
    fireEvent.click(suggestion()!)
    expect(button(en['memory.summary.changeCorrect'])).toBeTruthy()
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => {
      expect(port.updateMemory).toHaveBeenCalledWith(expect.objectContaining({ factId: 'a' }), expect.any(AbortSignal))
    })
  })

  it('finds a Chinese name inside unspaced text', async () => {
    const value = { ...snapshot, facts: [fact('a', { statement: '设计团队在上海', entity: '设计团队' })], governanceQueue: [] }
    show('#/memory/summary', { listMemories: listing(value) })
    const input = await screen.findByPlaceholderText(en['memory.summary.changePlaceholder'])
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '现在设计团队搬到北京' } })
    expect(screen.getByRole('button', { name: /^Replace instead/ })).toBeTruthy()
  })

  it('invites a first memory when nothing is stored', async () => {
    show('#/memory/summary', { listMemories: vi.fn(async () => ok({ ...snapshot, facts: [], governanceQueue: [] })) })
    expect(await screen.findByRole('heading', { name: en['memory.fact.emptyTitle'] })).toBeTruthy()
    expect(screen.queryByRole('region', { name: en['memory.summary.lately'] })).toBeNull()
    expect(screen.queryByPlaceholderText(en['memory.summary.changePlaceholder'])).toBeNull()
    expect(screen.queryByRole('button', { name: en['memory.summary.changeSaveNew'] })).toBeNull()
    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'no match' } })
    expect(screen.getByRole('heading', { name: en['memory.page.noMatch'] })).toBeTruthy()
    fireEvent.click(button(en['memory.page.clearFilter']))
    expect(search).toHaveProperty('value', '')
    expect(screen.getByRole('heading', { name: en['memory.fact.emptyTitle'] })).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: en['memory.header.add'] }).at(-1)!)
    expect(await screen.findByLabelText(en['memory.create.statement'])).toBeTruthy()
  })

  it('renders synthesized topic cards without positional sentence footnotes, Manual fallbacks, or clamped 1-memory counts', async () => {
    const f1 = fact('f1', { statement: 'Atlas ships on Friday.', entities: ['Atlas'], sourceTitle: 'Release doc' })
    const f2 = fact('f2', { statement: 'Atlas uses Postgres.', entities: ['Atlas'] })
    const offPageModel = {
      modelId: 'mm-offpage',
      modelKey: 'atlas',
      modelKind: 'topic' as const,
      title: 'Atlas architecture',
      content: 'First synthesized sentence. Second synthesized sentence.',
      scopeLayer: 'space' as const,
      scopeId: 's1',
      sourceFactCount: 0,
      sourceFactIds: [],
      sourceObservationCount: 2,
      version: 1,
      dirty: false,
      updatedAt: '2026-12-01T00:00:00Z',
    }
    const citedModel = {
      ...offPageModel,
      modelId: 'mm-cited',
      title: 'Release plan',
      sourceFactCount: 1,
      sourceFactIds: ['f1'],
    }
    show('#/memory/summary', {
      listMemories: vi.fn(async () => ok({ ...snapshot, facts: [f1, f2], governanceQueue: [] })),
      listMentalModels: vi.fn(async () => ok({ models: [offPageModel, citedModel] })),
    })
    expect(await screen.findByText('Atlas architecture')).toBeTruthy()
    const zeroCard = document.querySelector('[data-topic-card="mm-offpage"]')!
    expect(zeroCard.textContent).not.toContain('0 memories')
    expect(zeroCard.textContent).not.toContain(en['memory.sourceChip.manual'])
    expect(zeroCard.querySelector('[data-source-number]')).toBeNull()

    const oneCard = document.querySelector('[data-topic-card="mm-cited"]')!
    expect(oneCard.textContent).toContain('1 memory')
    // Sources stay folded until asked for, one row per cited memory.
    expect(oneCard.querySelector('[data-topic-fact]')).toBeNull()
    fireEvent.click(within(oneCard as HTMLElement).getByRole('button', { name: en['memory.models.expand'] }))
    expect(oneCard.querySelectorAll('[data-topic-fact]')).toHaveLength(1)
  })

  it('renders recorded Summary StatRow figures with weekly Sparks and omits unrecorded zero answer-uses', async () => {
    const f1 = fact('f1', { statement: 'Atlas deploys on Fridays.', validFrom: '2026-12-02T10:00:00Z', accessCount: 0 })
    const f2 = fact('f2', { statement: 'Use embedded SQLite first.', validFrom: '2026-12-18T10:00:00Z', accessCount: 0 })
    const episodes = [
      { id: 'ep-1', sessionId: 'session-1', summary: 'Sprint kickoff', fromSeq: 1, toSeq: 5, recordedAt: '2026-12-18T09:00:00Z' },
    ]
    show('#/memory/summary', {
      listMemories: vi.fn(async () => ok({ ...snapshot, facts: [f1, f2], episodes })),
      listMentalModels: vi.fn(async () => ok({
        models: [{ ...summaryModel, sourceFactIds: ['f1'], updatedAt: '2026-12-18T12:00:00Z' }],
      })),
    })
    expect(await screen.findByText('v2.0 launch')).toBeTruthy()
    const figures = document.querySelector('[data-summary-figures]')!
    expect(figures).toBeTruthy()
    expect(figures.textContent).toContain(en['memory.figure.kept'])
    expect(figures.textContent).toContain(en['memory.figure.sources'])
    expect(figures.textContent).toContain(en['memory.figure.waiting'])
    expect(figures.textContent).not.toContain(en['memory.figure.used'])
    expect(figures.querySelectorAll('svg').length).toBeGreaterThanOrEqual(2)

    // When recorded answer uses exist, Summary shows Used in answers and topic cards include the usage count.
    cleanup()
    const usedFact = fact('f-used', { statement: 'Atlas deploys on Fridays.', validFrom: '2026-12-18T10:00:00Z', accessCount: 3 })
    show('#/memory/summary', {
      listMemories: vi.fn(async () => ok({ ...snapshot, facts: [usedFact], episodes, governanceQueue: [] })),
      listMentalModels: vi.fn(async () => ok({
        models: [{ ...summaryModel, sourceFactIds: ['f-used'], updatedAt: '2026-12-19T12:00:00Z' }],
      })),
    })
    expect(await screen.findByText('v2.0 launch')).toBeTruthy()
    const figuresWithUses = document.querySelector('[data-summary-figures]')!
    expect(figuresWithUses.textContent).toContain(en['memory.figure.used'])
    expect(figuresWithUses.textContent).toContain('3 uses recorded')
    expect(document.querySelector('[data-topic-card="mm1"]')!.textContent).toContain('3 uses recorded')
  })
})

describe('All tab dates, month grouping, and plain action labels', () => {
  it('groups facts by calendar month when multiple months exist and formats uniform dates', async () => {
    const oct = fact('oct', {
      statement: 'October architecture note',
      kind: 'fact',
      scopeLayer: 'space',
      validFrom: '2026-10-14T15:30:00Z',
    })
    const nov = fact('nov', {
      statement: 'November rollout plan',
      kind: 'fact',
      scopeLayer: 'space',
      validFrom: '2026-11-18T10:00:00Z',
    })
    const dec = fact('dec', {
      statement: 'December release freeze',
      kind: 'preference',
      scopeLayer: 'global',
      validFrom: '2026-12-20T09:15:00Z',
    })
    const groups = groupFactsForList([dec, nov, oct], 'date', t, new Date('2026-12-24T12:00:00Z').getTime())
    expect(groups.map(g => g.key)).toEqual(['week', 'month:2026-11', 'month:2026-10'])

    show('#/memory/all', {
      listMemories: vi.fn(async () => ok({ ...snapshot, facts: [dec, nov, oct], governanceQueue: [] })),
    })
    expect(await screen.findByText('December release freeze')).toBeTruthy()
    expect(screen.getByRole('button', { name: en['memory.header.add'] }).textContent).toBe('Add memory')

    const times = Array.from(document.querySelectorAll('[data-memory-card] time'))
    expect(times).toHaveLength(3)
    expect(times[0]!.textContent).toBe(formatMemoryDate(t, dec.validFrom, Date.now()))
    expect(times[2]!.textContent).toBe(formatMemoryDate(t, oct.validFrom, Date.now()))
    expect(times[0]!.textContent).not.toMatch(/ago$/u)
    expect(times[0]!.getAttribute('title')).toMatch(/^2026-/u)
  })
})

describe('Map', () => {
  const circle = (id: string): HTMLElement | null => document.querySelector(`[data-map-node="${id}"]`)
  const detail = (): HTMLElement | null => document.querySelector('[data-map-detail]')
  const open = async (overrides: Partial<KnowledgePort> = {}) => {
    const port = show('#/memory/map', overrides)
    await waitFor(() => { expect(circle('new')).toBeTruthy() })
    fireEvent.click(circle('new')!)
    return port
  }
  const team: MemoryExplorerSnapshot = {
    ...snapshot,
    facts: [
      fact('owns', { statement: 'Alice owns the release.', entities: ['Release', 'Alice'], recordedFrom: '2026-10-05T10:00:00Z' }),
      fact('runs', { statement: 'Staging runs Postgres 16.', entities: ['Postgres'], recordedFrom: '2026-12-15T10:00:00Z' }),
    ],
    edges: [
      { id: 'e1', scopeLayer: 'space', scopeId: 's1', sourceEntity: 'Release', relation: 'owned_by', targetEntity: 'Alice', factId: 'owns', weight: 1, validFrom: '2026-10-05T10:00:00Z', recordedAt: '2026-10-05T10:00:00Z' },
      { id: 'e2', scopeLayer: 'space', scopeId: 's1', sourceEntity: 'Alice', relation: 'uses', targetEntity: 'Figma', weight: 1, validFrom: '2026-10-05T10:00:00Z', recordedAt: '2026-10-05T10:00:00Z' },
    ],
    governanceQueue: [],
  }
  const openTeam = async (overrides: Partial<KnowledgePort> = {}) => {
    const port = show('#/memory/map', { listMemories: vi.fn(async () => ok(team)), ...overrides })
    await waitFor(() => { expect(circle('ent:release')).toBeTruthy() })
    return port
  }

  it('corrects the selected memory and keeps its panel open when the service refuses', async () => {
    const port = await open({
      updateMemory: vi.fn(async () => ({ ok: false as const, error: { code: 'knowledge/unavailable' as const, message: 'no' } })),
    })
    expect(detail()!.textContent).toContain('statement old')
    await press(en['memory.map.correct'])
    fireEvent.change(screen.getByRole('textbox', { name: en['memory.map.correct'] }), { target: { value: 'corrected' } })
    await press(en['memory.map.save'])
    await waitFor(() => {
      expect(port.updateMemory).toHaveBeenCalledWith(expect.objectContaining({ factId: 'new', statement: 'corrected' }), expect.any(AbortSignal))
    })
    expect(detail()).toBeTruthy()
  })

  it('forgets only after confirmation, and asks about a memory', async () => {
    const port = await open()
    await press(en['memory.map.forget'])
    expect(port.forgetMemory).not.toHaveBeenCalled()
    await press(en['memory.map.confirmForget'])
    await waitFor(() => { expect(port.forgetMemory).toHaveBeenCalledWith({ factId: 'new' }, expect.any(AbortSignal)) })
    fireEvent.click(circle('new')!)
    await press(en['memory.map.askAboutIt'])
    await waitFor(() => { expect(port.traceRecall).toHaveBeenCalled() })
  })

  it('draws names, memories, and only stored relations', async () => {
    await openTeam()
    expect([...document.querySelectorAll('[data-map-node]')].map(node => node.getAttribute('data-map-node')).sort())
      .toEqual(['ent:alice', 'ent:figma', 'ent:postgres', 'ent:release', 'owns', 'runs'])
    expect([...document.querySelectorAll('[data-map-link]')].map(link => link.getAttribute('data-map-link')).sort())
      .toEqual(['e1', 'e2', 'mention:owns:ent:release', 'mention:runs:ent:postgres'])
    expect(screen.getByText(/4 names, 2 memories and 4 links/u)).toBeTruthy()
  })

  it('lights up the neighbours of a chosen name and lists its relations and memories', async () => {
    await openTeam()
    fireEvent.click(circle('ent:alice')!)
    expect(circle('ent:release')!.hasAttribute('data-dim')).toBe(false)
    expect(circle('ent:postgres')!.hasAttribute('data-dim')).toBe(true)
    expect(detail()!.textContent).toMatch(/← owned byRelease.*usesFigma/u)
    fireEvent.click(within(detail()!).getByRole('button', { name: /Figma/u }))
    expect(within(detail()!).getByRole('heading', { name: 'Figma' })).toBeTruthy()
  })

  it('shows only the surroundings of a name, reaches one link further, and returns', async () => {
    await openTeam()
    // The first click may move the circle, so the second one lands beside it.
    fireEvent.click(circle('ent:release')!, { detail: 1 })
    fireEvent.click(document.querySelector('[data-map-stage]')!, { detail: 2 })
    expect(circle('ent:figma')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: en['memory.map.twoSteps'] }))
    expect(circle('ent:figma')).toBeTruthy()
    expect(circle('ent:postgres')).toBeNull()
    await press(en['memory.map.showAll'])
    expect(circle('ent:postgres')).toBeTruthy()
  })

  it('ends a stored relation after confirmation', async () => {
    const port = await openTeam()
    fireEvent.click(document.querySelector('[data-map-link="e1"] path:last-of-type')!)
    expect(within(detail()!).getByRole('heading', { name: 'owned by' })).toBeTruthy()
    expect(detail()!.textContent).toContain('Alice owns the release')
    await press(en['memory.map.endRelation'])
    expect(port.invalidateEdge).not.toHaveBeenCalled()
    await press(en['memory.map.confirmEnd'])
    await waitFor(() => { expect(port.invalidateEdge).toHaveBeenCalledWith({ edgeId: 'e1' }, expect.any(AbortSignal)) })
  })

  it('hides kinds, highlights a relation, finds by search and lists everything', async () => {
    const port = await openTeam()
    const kinds = screen.getByRole('group', { name: en['memory.map.filters'] })
    const memories = within(kinds).getByRole('button', { name: /Memories/u })
    fireEvent.click(memories)
    expect(memories.getAttribute('aria-pressed')).toBe('false')
    expect(circle('owns')).toBeNull()
    fireEvent.click(memories)
    fireEvent.click(within(document.querySelector<HTMLElement>('[data-map-overview]')!).getByRole('button', { name: 'uses1' }))
    expect(document.querySelector('[data-map-link="e2"]')!.hasAttribute('data-lit')).toBe(true)
    expect(document.querySelector('[data-map-link="e1"]')!.hasAttribute('data-dim')).toBe(true)
    const search = screen.getByRole('searchbox', { name: en['memory.map.searchPlaceholder'] })
    fireEvent.change(search, { target: { value: 'postgres' } })
    expect(circle('ent:postgres')!.hasAttribute('data-dim')).toBe(false)
    expect(circle('ent:alice')!.hasAttribute('data-dim')).toBe(true)
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(within(detail()!).getByRole('heading', { name: 'Postgres' })).toBeTruthy()
    fireEvent.change(search, { target: { value: 'who signs off' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    await waitFor(() => { expect(port.traceRecall).toHaveBeenCalledWith(expect.objectContaining({ query: 'who signs off' }), expect.any(AbortSignal)) })
    fireEvent.change(search, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: en['memory.map.listView'] }))
    expect(screen.getByRole('button', { name: 'Staging runs Postgres 16.' })).toBeTruthy()
  })

  it('shows the map at an earlier time without moving the circles that stay', async () => {
    await openTeam()
    const before = circle('ent:alice')!.style.transform
    fireEvent.change(screen.getByRole('slider', { name: en['memory.map.timeScrubber'] }), { target: { value: '0' } })
    expect(circle('runs')).toBeNull()
    expect(circle('ent:alice')!.style.transform).toBe(before)
    fireEvent.click(screen.getByRole('button', { name: en['memory.map.play'] }))
    expect(screen.getByRole('button', { name: en['memory.map.pausePlay'] })).toBeTruthy()
  })

  it('moves between circles with the arrow keys, closes with Escape and opens the search', async () => {
    await openTeam()
    const stage = screen.getByRole('application', { name: en['memory.map.canvasView'] })
    fireEvent.keyDown(stage, { key: 'ArrowRight' })
    expect(detail()).toBeTruthy()
    fireEvent.keyDown(stage, { key: 'Escape' })
    expect(detail()).toBeNull()
    fireEvent.keyDown(stage, { key: '/' })
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: en['memory.map.searchPlaceholder'] }))
  })
})

describe('Engine and settings panels', () => {
  it('formats model calls, tokens, two-decimal USD costs, and latency with explicit units', async () => {
    show('#/memory/summary', {
      getEngineStatus: vi.fn(async () => ok({
        storageMode: 'embedded' as const,
        embeddedPath: '/tmp/memory.sqlite',
        postgresConfigured: false,
        tokenUsage: {
          totalCalls: 12,
          totalPromptTokens: 8400,
          totalCompletionTokens: 1600,
          estimatedCostUsd: 0.0085,
        },
        llm: {
          configured: true,
          defaultProvider: 'openai',
          defaultModel: 'gpt-5',
          availableModels: [],
          roleOverrides: {},
          offlineFallbackActive: false,
        },
        localModel: {
          tier: 'tier0_bm25' as const,
          resolvedHardwareTier: 'tier0_zero_download' as const,
          state: 'ready' as const,
          diskMb: 0,
          ramMb: 0,
          maxRecommendedDiskMb: 420,
          maxRecommendedRamMb: 600,
          lowRamProtected: false,
        },
        doctor: {
          status: 'ready' as const,
          database: { ready: true, latencyMs: 3.4 },
          models: { ready: true },
          indexes: { ready: true },
          checkedAt: '2026-12-20T00:00:00Z',
        },
      })),
    })
    await press(en['memory.toolbar.settings'])
    const usage = await waitFor(() => {
      const el = document.querySelector('[data-settings-section="token-usage"]')
      expect(el).toBeTruthy()
      return el!
    })
    expect(usage.textContent).toContain('12 calls')
    expect(usage.textContent).toContain('10,000 tokens')
    expect(usage.textContent).toContain('$0.01')
    expect(usage.textContent).not.toContain('0.0085')
    expect(document.querySelector('[data-settings-section="doctor"]')?.textContent).toContain('3 ms')

  })
})

describe('conversations memory saved but did not organise', () => {
  const stuck = (doctor: Partial<MemoryExplorerEngineStatus['doctor']>): MemoryExplorerEngineStatus => ({
    ...DEFAULT_STUB_ENGINE_STATUS, doctor: { ...DEFAULT_STUB_ENGINE_STATUS.doctor, ...doctor },
  })
  const answer = (value: MemoryExplorerEngineStatus) => vi.fn(async () => ({ ok: true as const, value }))

  async function open(status: MemoryExplorerEngineStatus, overrides: Partial<KnowledgePort> = {}) {
    const port = makeStubKnowledgePort({ getEngineStatus: answer(status), ...overrides })
    render(<MemoryExplorer port={port} lease={new AbortController().signal} t={t} />)
    const banner = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-memory-backlog]')
      expect(found).not.toBeNull()
      return found!
    })
    return { port, banner }
  }

  it('says how many, keeps saying so when the retry is rejected again, and clears once they are organised', async () => {
    const repairEngine = answer(stuck({ rejectedPieces: 2 }))
    const { banner } = await open(stuck({ rejectedPieces: 2 }), { repairEngine })
    expect(banner.textContent).toContain(t('memory.page.rejectedPieces', { count: 2 }))

    fireEvent.click(within(banner).getByRole('button', { name: en['memory.page.retryPieces'] }))
    await waitFor(() => { expect(screen.getByText(en['memory.page.retryPiecesFailed'])).toBeTruthy() })
    expect(repairEngine).toHaveBeenCalledWith({ action: 'retry_rejected_pieces' }, expect.any(AbortSignal))

    repairEngine.mockImplementation(async () => ({ ok: true as const, value: DEFAULT_STUB_ENGINE_STATUS }))
    fireEvent.click(screen.getByRole('button', { name: en['memory.page.retryPieces'] }))
    await waitFor(() => { expect(document.querySelector('[data-memory-backlog]')).toBeNull() })
  })

  it('says when organising continues while the hourly model limit is used up, and can be closed for that state', async () => {
    localStorage.clear()
    const first = await open(stuck({ modelLimitResumesInMs: 90_000 }))
    expect(first.banner.textContent).toContain(t('memory.page.modelLimit', { minutes: 2 }))
    expect(within(first.banner).getByRole('button', { name: t('memory.page.changeLimit') })).toBeTruthy()
    fireEvent.click(within(first.banner).getByRole('button', { name: t('memory.page.closeNotice') }))
    expect(document.querySelector('[data-memory-backlog]')).toBeNull()
  })
})
