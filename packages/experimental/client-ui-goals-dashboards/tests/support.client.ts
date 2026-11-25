/** Shared dashboard views for browser tests. */
import { vi } from 'vitest'
import type { RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import type { DashboardCardView, DashboardPageSummary, DashboardView } from '../src/dashboards/types.ts'
import type { DashboardsPort } from '../src/dashboards/port.ts'

const at = '2026-01-02T03:04:05.006Z'

export function summary(id = 'dash', title = 'Operations'): DashboardPageSummary {
  return { id, title, headRevisionId: `${id}-head` }
}

export function cards(): readonly DashboardCardView[] {
  return [
    { id: 'metric', title: 'Open tasks', kind: 'metric', value: 3, status: 'ok' },
    { id: 'zero', title: 'Zero', kind: 'metric', value: 0, status: 'ok' },
    { id: 'blank', title: 'Blank metric', kind: 'metric', value: null, status: 'ok' },
    { id: 'gone', title: 'Missing metric', kind: 'metric', value: null, status: 'missing' },
    { id: 'down', title: 'Down metric', kind: 'metric', value: null, status: 'unavailable' },
    {
      id: 'line', title: 'Trend', kind: 'line', status: 'ok', truncated: false,
      points: [{ label: 'A', value: 1 }, { label: 'B', value: 2 }],
    },
    { id: 'flat', title: 'Flat', kind: 'line', status: 'ok', truncated: true, points: [{ label: 'A', value: 0 }] },
    { id: 'empty-line', title: 'Empty line', kind: 'line', status: 'ok', truncated: false, points: [] },
    { id: 'line-down', title: 'Line down', kind: 'line', status: 'unavailable', truncated: false, points: [] },
    {
      id: 'bar', title: 'Bars', kind: 'bar', status: 'ok', truncated: true,
      points: [{ label: 'Run', value: 2 }, { label: 'Wait', value: 0 }],
    },
    { id: 'bar-open', title: 'Bars open', kind: 'bar', status: 'ok', truncated: false, points: [{ label: 'Run', value: 1 }] },
    { id: 'bar-down', title: 'Bars down', kind: 'bar', status: 'unavailable', truncated: false, points: [] },
    {
      id: 'pie', title: 'Shares', kind: 'pie', status: 'ok', truncated: true,
      points: [{ label: 'Run', value: 1 }, { label: 'Wait', value: 1 }],
    },
    { id: 'pie-zero', title: 'Empty pie', kind: 'pie', status: 'ok', truncated: false, points: [{ label: 'None', value: 0 }] },
    { id: 'pie-down', title: 'Pie down', kind: 'pie', status: 'unavailable', truncated: false, points: [] },
    {
      id: 'tasks', title: 'Tasks', kind: 'task-list', truncated: true,
      tasks: [
        { id: 't1', title: 'Ship', status: 'running', assignee: 'Ada' },
        { id: 't2', title: 'Wait', status: 'custom', assignee: null },
      ],
    },
    { id: 'tasks-open', title: 'Open list', kind: 'task-list', truncated: false, tasks: [] },
    { id: 'burn', title: 'Burn', kind: 'burndown', remaining: 2, done: 1, truncated: true },
    { id: 'burn-open', title: 'Burn open', kind: 'burndown', remaining: 1, done: 0, truncated: false },
    {
      id: 'load', title: 'Load', kind: 'workload', truncated: false,
      lanes: [{ id: 'ada', name: 'Ada', open: 2 }, { id: '', name: '', open: 1, unassigned: true }],
    },
    {
      id: 'load-cap', title: 'Load cap', kind: 'workload', truncated: true,
      lanes: [{ id: 'ada', name: 'Ada', open: 1 }],
    },
    {
      id: 'staff', title: 'Staff', kind: 'workforce', status: 'ok',
      counts: [{ state: 'active', count: 2 }, { state: 'custom', count: 1 }],
    },
    { id: 'staff-down', title: 'Staff down', kind: 'workforce', status: 'unavailable', counts: [] },
    {
      id: 'radar', title: 'Radar', kind: 'signal-radar', status: 'ok', truncated: true,
      stories: [{ id: 's', title: 'Story', relevance: 1, cosine: 0.5, credibility: 0.2, novelty: 0.1, routedResidents: ['resident'] }],
    },
    { id: 'radar-open', title: 'Radar open', kind: 'signal-radar', status: 'ok', truncated: false, stories: [] },
    { id: 'radar-down', title: 'Radar down', kind: 'signal-radar', status: 'unavailable', truncated: false, stories: [] },
    {
      id: 'sum', title: 'Summary', kind: 'agent-summary', body: 'Shipped the work.', authorId: 'ada', authorName: 'Ada', generatedAt: at,
      sources: [
        { id: 'shown', access: 'visible', title: 'Shown' },
        { id: 'untitled', access: 'visible' },
        { id: 'secret', access: 'denied' },
        { id: 'absent', access: 'missing' },
      ],
    },
    { id: 'embed', title: 'Embed', kind: 'embedded-page', pageId: 'shown', access: 'visible', pageTitle: 'Shown page' },
    { id: 'embed-blank', title: 'Embed blank', kind: 'embedded-page', pageId: 'untitled', access: 'visible' },
    { id: 'embed-hide', title: 'Embed hide', kind: 'embedded-page', pageId: 'secret', access: 'denied' },
    { id: 'embed-miss', title: 'Embed miss', kind: 'embedded-page', pageId: 'absent', access: 'missing' },
  ]
}

export function view(page = summary()): DashboardView {
  return { page, cards: cards() }
}

export function port() {
  const scripted = {
    list: vi.fn<DashboardsPort['list']>(async () => ({ ok: true, value: [summary()] })),
    get: vi.fn<DashboardsPort['get']>(async () => ({ ok: true, value: view() })),
    create: vi.fn<DashboardsPort['create']>(async () => ({ ok: true, value: summary('created', 'Created') })),
  }
  return scripted
}

export function result<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}
