/** Shared dashboard-document cases for the ledger parser and the client-plugin copy. */
import { expect, vi } from 'vitest'

interface Limits {
  readonly maxCards: number
  readonly maxTitleLength: number
  readonly maxSummaryLength: number
  readonly maxSources: number
}

/** The two parser modules expose the same functions. */
export interface DashboardParserModule {
  readonly DASHBOARD_MEDIA_TYPE: string
  readonly DASHBOARD_TASK_STATUSES: readonly string[]
  readonly DEFAULT_DASHBOARD_LIMITS: Limits
  parseDashboardDocument(text: string, limits?: Limits): { readonly cards: readonly { readonly id: string; readonly kind: string }[] }
  serializeDashboardDocument(document: { readonly cards: readonly object[] }, limits?: Limits): string
  DashboardDocumentError: new (reason: 'json' | 'schema' | 'duplicate') => Error & { readonly reason: string }
}

const at = '2026-01-02T03:04:05.006Z'
const tight: Limits = { maxCards: 1, maxTitleLength: 1, maxSummaryLength: 1, maxSources: 0 }

function document(cards: readonly object[]): string {
  return JSON.stringify({ cards })
}

function reason(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'reason' in error && typeof error.reason === 'string' ? error.reason : undefined
}

/**
 * Exercise every parser branch.
 * @param api - ledger parser or the experimental copy.
 */
export function exerciseDashboardDocument(api: DashboardParserModule): void {
  const summary = {
    kind: 'agent-summary', id: 's', title: 'S', body: 'hello', authorId: 'a', generatedAt: at, sources: ['p'],
  }
  const cards = [
    { kind: 'metric', id: 'm', title: 'M', source: { kind: 'tasks', status: 'done' } },
    { kind: 'metric', id: 'all', title: 'All', source: { kind: 'tasks' } },
    { kind: 'metric', id: 'obj', title: 'Obj', source: { kind: 'objective', objectiveId: 'o' } },
    { kind: 'line', id: 'l', title: 'L', source: 'task-status' },
    { kind: 'bar', id: 'b', title: 'B', source: 'objectives' },
    { kind: 'pie', id: 'p', title: 'P', source: 'task-status' },
    { kind: 'task-list', id: 't', title: 'T' },
    { kind: 'burndown', id: 'u', title: 'U' },
    { kind: 'workload', id: 'w', title: 'W' },
    summary,
    { kind: 'embedded-page', id: 'e', title: 'E', pageId: 'page' },
  ]
  expect(api.DASHBOARD_MEDIA_TYPE).toBe('application/vnd.cantilune.dashboard+json')
  expect(api.DASHBOARD_TASK_STATUSES).toHaveLength(10)
  expect(api.parseDashboardDocument(document(cards)).cards).toHaveLength(cards.length)
  expect(api.parseDashboardDocument(document([])).cards).toEqual([])
  const stored = api.serializeDashboardDocument({ cards })
  expect(api.parseDashboardDocument(stored)).toEqual(api.parseDashboardDocument(document(cards)))
  expect(api.serializeDashboardDocument({ cards: [] })).toBe(document([]))

  // Revision text stored while the `signal-radar` kind existed: reads leave the card out, writes refuse it.
  const radar = { kind: 'signal-radar', id: 'r', title: 'R' }
  expect(api.parseDashboardDocument(document([radar, summary])).cards).toEqual([summary])
  expect(api.parseDashboardDocument(document([radar])).cards).toEqual([])
  expect(reason(catchError(() => api.serializeDashboardDocument({ cards: [radar] })))).toBe('schema')
  expect(reason(catchError(() => api.parseDashboardDocument(document([{ ...radar, extra: true }]))))).toBe('schema')
  expect(reason(catchError(() => api.parseDashboardDocument(document([{ ...radar, id: summary.id }, summary]))))).toBe('duplicate')
  const staff = { kind: 'workforce', id: 'f', title: 'F' }
  expect(api.parseDashboardDocument(document([staff, summary])).cards).toEqual([summary])
  expect(reason(catchError(() => api.serializeDashboardDocument({ cards: [staff] })))).toBe('schema')
  expect(api.parseDashboardDocument(document([{ kind: 'metric', id: 'm', title: 'M', source: { kind: 'tasks' } }])).cards[0])
    .toEqual({ kind: 'metric', id: 'm', title: 'M', source: { kind: 'tasks' } })

  expect(reason(catchError(() => api.parseDashboardDocument('{')))).toBe('json')
  expect(reason(catchError(() => api.parseDashboardDocument('null')))).toBe('schema')
  expect(reason(catchError(() => api.parseDashboardDocument(document([{ id: 'a', title: 'A' }]))))).toBe('schema')
  expect(reason(catchError(() => api.parseDashboardDocument(document([
    { kind: 'metric', id: 'm', title: 'M', source: { kind: 'tasks', status: 'nope' } },
  ]))))).toBe('schema')
  expect(reason(catchError(() => api.parseDashboardDocument(document([
    { kind: 'metric', id: 'm', title: 'M', source: { kind: 'tasks' }, extra: true },
  ]))))).toBe('schema')
  expect(reason(catchError(() => api.parseDashboardDocument('[')))).toBe('json')
  expect(reason(catchError(() => api.parseDashboardDocument(
    document([summary, { ...summary }]), api.DEFAULT_DASHBOARD_LIMITS,
  )))).toBe('duplicate')
  expect(reason(catchError(() => api.serializeDashboardDocument({ cards: [summary, { ...summary }] })))).toBe('duplicate')
  expect(reason(catchError(() => api.parseDashboardDocument(document([
    { kind: 'metric', id: 'ab', title: 'a', source: { kind: 'tasks' } },
  ]), tight)))).toBe('schema')
  expect(reason(catchError(() => api.parseDashboardDocument(document([
    { ...summary, body: 'ab', id: 'a', title: 'a', authorId: 'a', sources: [] },
  ]), tight)))).toBe('schema')
  expect(reason(catchError(() => api.parseDashboardDocument(document([
    { ...summary, id: 'a', title: 'a', authorId: 'a', body: 'a', sources: ['b'] },
  ]), tight)))).toBe('schema')
  expect(reason(catchError(() => api.parseDashboardDocument(document([summary, summary]), tight)))).toBe('schema')
  expect(reason(catchError(() => api.parseDashboardDocument(document([
    { ...summary, generatedAt: '2026-01-02T03:04:05Z' },
  ]))))).toBe('schema')
  const title = 'x'.repeat(api.DEFAULT_DASHBOARD_LIMITS.maxTitleLength + 1)
  expect(reason(catchError(() => api.parseDashboardDocument(document([
    { kind: 'task-list', id: 'a', title },
  ]))))).toBe('schema')
  expect(api.parseDashboardDocument(document([{ kind: 'task-list', id: 'a', title: 'a' }]), tight).cards).toHaveLength(1)

  const parse = vi.spyOn(JSON, 'parse').mockImplementation(() => { throw new TypeError('boom') })
  try {
    expect(() => api.parseDashboardDocument('1')).toThrow(TypeError)
  } finally {
    parse.mockRestore()
  }
}

function catchError(run: () => unknown): unknown {
  try {
    run()
    return undefined
  } catch (error: unknown) {
    return error
  }
}
