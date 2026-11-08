// @vitest-environment jsdom
/** Project calendars retain recorded dates and collapse both task rows and their dependency curves. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ProjectMap, ProjectMapNode } from '../src/client/project-map.ts'
import { SpaceProjectTimeline } from '../src/client/SpaceProjectTimeline.tsx'
import { projectTimelineAnchor, projectTimelineDates, projectTimelineDay, projectTimelineEdges, projectTimelineGroups, projectTimelineRows,
  projectTimelineWindow } from '../src/client/project-timeline.ts'
import { en, type SpaceKey } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.useRealTimers() })

function at(year: number, month: number, day: number): number { return new Date(year, month - 1, day, 12).getTime() }
function node(id: string, fields: Partial<Extract<ProjectMapNode, { kind: 'task' }>> = {}): ProjectMapNode {
  return { id, title: id, taskId: id, kind: 'task', state: 'queued', phaseId: 'research', phaseTitle: 'Research', tone: 0,
    completion: 0, stage: 0, cycle: false, attention: false, acceptance: [], acceptanceBasis: null, acceptanceRecordedAt: null,
    startedAt: null, activityAt: null, finishedAt: null, dueAt: null, ...fields }
}
function model(nodes: readonly ProjectMapNode[], edges: ProjectMap['edges'] = []): ProjectMap {
  return { nodes, edges, unavailable: 0, stages: Math.max(1, ...nodes.map(item => item.stage + 1)), dates: null }
}
function t(key: SpaceKey, values?: Record<string, string | number>): string {
  let value = en[key]
  for (const [name, replacement] of Object.entries(values ?? {})) value = value.replaceAll(`{${name}}`, String(replacement))
  return value
}

it('keeps the focused date near the left edge across leap months and year-crossing quarters', () => {
  const february = projectTimelineWindow(at(2024, 2, 15), 'month')
  expect(february.days).toHaveLength(29)
  expect(february.days[2]?.at).toBe(new Date(2024, 1, 15).getTime())
  expect(february.days.some(day => day.number === 29)).toBe(true)
  expect(february.end - february.start).toBe(29)
  const quarter = projectTimelineWindow(at(2026, 12, 20), 'quarter')
  expect(quarter.months.map(item => item.count)).toEqual([14, 31, 28, 17])
  expect(quarter.days).toHaveLength(90)
  expect(quarter.days.every((day, index) => projectTimelineDay(day.at) === quarter.start + index)).toBe(true)
  expect(quarter.days.some(day => day.weekend)).toBe(true)
  expect(new Date(quarter.days.at(-1)?.at ?? 0).getFullYear()).toBe(2027)
})

it('opens at the earliest actual activity regardless of node order, then falls back to the earliest deadline or today', () => {
  const today = at(2026, 10, 29)
  const future = node('Future deadline', { dueAt: at(2030, 2, 15) })
  const start = node('Started evidence', { startedAt: at(2026, 10, 12) })
  const completion = node('Accepted evidence', { finishedAt: at(2026, 9, 24) })
  expect(projectTimelineAnchor([future, start, completion], today)).toBe(at(2026, 9, 24))
  expect(projectTimelineAnchor([completion, future, start], today)).toBe(at(2026, 9, 24))
  expect(projectTimelineAnchor([future, node('Earlier deadline', { dueAt: at(2028, 1, 4) })], today)).toBe(at(2028, 1, 4))
  expect(projectTimelineAnchor([node('Undated')], today)).toBe(today)
  expect(projectTimelineAnchor([], today)).toBe(today)
})

it('keeps short recorded intervals at their true calendar width and moves their readable titles outside', () => {
  const short = node('Check the complete primary evidence catalogue', {
    startedAt: at(2026, 2, 2), finishedAt: at(2026, 2, 4), state: 'done', completion: 1 })
  const long = node('Complete the full evidence synthesis', {
    startedAt: at(2026, 2, 5), finishedAt: at(2026, 2, 18), state: 'done', completion: 1 })
  const point = node('Independent evidence acceptance', { finishedAt: at(2026, 2, 19) })
  render(<SpaceProjectTimeline model={model([short, long, point])} selected={null} t={t} onSelect={() => {}} />)
  const shortBar = screen.getByRole('button', { name: /^Check the complete primary evidence catalogue ·/u })
  expect(shortBar.style.width).toBe('88px')
  expect(shortBar.getAttribute('data-short')).toBe('true')
  expect(shortBar.textContent).toBe(short.title)
  expect(shortBar.querySelector('small')).toBeNull()
  expect(shortBar.getAttribute('aria-label')).toContain(en['status.done'])
  const longBar = screen.getByRole('button', { name: /^Complete the full evidence synthesis ·/u })
  expect(longBar.getAttribute('data-short')).toBe('false')
  expect(longBar.querySelector('small')?.textContent).toBe(en['status.done'])
  const pointBar = screen.getByRole('button', { name: /^Independent evidence acceptance ·/u })
  expect(pointBar.style.width).toBe('24px')
  expect(pointBar.textContent).toBe(point.title)
})

it('shows explicit links by default and only selected, nonduplicate phase links', () => {
  const edges: ProjectMap['edges'] = [
    { id: 'prerequisite', source: 'a', target: 'b', kind: 'dependency' },
    { id: 'other-prerequisite', source: 'b', target: 'c', kind: 'dependency' },
    { id: 'acceptance', source: 'c', target: 'milestone', kind: 'milestone' },
    { id: 'duplicate-phase', source: 'a', target: 'b', kind: 'phase' },
    { id: 'phase-only', source: 'a', target: 'c', kind: 'phase' },
  ]
  expect(projectTimelineEdges(edges, null).map(edge => edge.id)).toEqual(['prerequisite', 'other-prerequisite', 'acceptance'])
  expect(projectTimelineEdges(edges, 'a').map(edge => edge.id)).toEqual([
    'prerequisite', 'other-prerequisite', 'acceptance', 'phase-only',
  ])
  expect(projectTimelineEdges(edges, 'b')).toHaveLength(3)
  expect(projectTimelineEdges(edges, 'c')).toHaveLength(4)
  expect(edges).toHaveLength(5)
})

it('updates rendered phase-edge counts on selection without removing the phase groups', () => {
  const first = node('Evidence', { startedAt: at(2026, 2, 2), finishedAt: at(2026, 2, 4) })
  const second = node('Synthesis', { startedAt: at(2026, 2, 6), finishedAt: at(2026, 2, 8),
    phaseId: 'publish', phaseTitle: 'Publish', tone: 1, stage: 1 })
  const facts = model([first, second], [{ id: 'phase', source: first.id, target: second.id, kind: 'phase' }])
  const view = render(<SpaceProjectTimeline model={facts} selected={null} t={t} onSelect={() => {}} />)
  expect(view.container.querySelectorAll('path[data-kind="phase"]')).toHaveLength(0)
  expect(screen.getByRole('button', { name: /^Publish/u })).toBeTruthy()
  view.rerender(<SpaceProjectTimeline model={facts} selected={first.id} t={t} onSelect={() => {}} />)
  expect(view.container.querySelectorAll('path[data-kind="phase"]')).toHaveLength(1)
  expect(screen.getByRole('button', { name: /^Publish/u })).toBeTruthy()
})

it('keeps deadlines and in-progress starts as points rather than estimating task durations', () => {
  const started = node('Running task', { state: 'running', startedAt: at(2026, 2, 10), activityAt: at(2026, 2, 18),
    dueAt: at(2026, 2, 23), completion: 0.5 })
  expect(projectTimelineDates(started)).toEqual({ start: projectTimelineDay(at(2026, 2, 10)),
    end: projectTimelineDay(at(2026, 2, 10)), at: at(2026, 2, 10) })
  expect(projectTimelineDates(node('Deadline', { dueAt: at(2026, 2, 23) }))).toMatchObject({
    start: projectTimelineDay(at(2026, 2, 23)), end: projectTimelineDay(at(2026, 2, 23)) })
  expect(projectTimelineDates(node('Undated', { activityAt: at(2026, 2, 18) }))).toBeNull()
  expect(projectTimelineDates({ ...started, finishedAt: at(2026, 2, 13) })).toMatchObject({
    start: projectTimelineDay(at(2026, 2, 10)), end: projectTimelineDay(at(2026, 2, 13)) })
})

it('groups dated and undated tasks separately and repositions later phases when a group collapses', () => {
  const a = node('A', { startedAt: at(2026, 2, 10) }), b = node('B', { dueAt: at(2026, 2, 12) })
  const c = node('C', { phaseId: 'publish', phaseTitle: 'Publish', tone: 1, dueAt: at(2026, 2, 20), stage: 1 })
  const items = [a, b, c, node('Unscheduled', { stage: 2 })]
  const groups = projectTimelineGroups(items, true)
  const expanded = projectTimelineRows(groups, new Set())
  expect(expanded.items.map(item => [item.node.id, item.y])).toEqual([['A', 34], ['B', 70], ['C', 148]])
  const research = groups.find(group => group.title === 'Research')
  if (research === undefined) throw new Error('The research phase is missing')
  const collapsed = projectTimelineRows(groups, new Set([research.id]))
  expect(collapsed.items.map(item => [item.node.id, item.y])).toEqual([['C', 76]])
  expect(projectTimelineGroups(items, false).flatMap(group => group.nodes.map(item => item.id))).toEqual(['Unscheduled'])
})

it('collapses the real phase rows and their arrows while preserving selection and factual status text', () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(2026, 2, 18))
  const first = node('Read original sources', { startedAt: at(2026, 2, 10), finishedAt: at(2026, 2, 14), state: 'done', completion: 1 })
  const second = node('Synthesize evidence', { startedAt: at(2026, 2, 16), state: 'running', completion: 0.5,
    phaseId: 'publish', phaseTitle: 'Publish', tone: 1, stage: 1 })
  const facts = model([first, second], [{ id: 'dependency', source: first.id, target: second.id, kind: 'dependency' }])
  const select = vi.fn()
  const view = render(<SpaceProjectTimeline model={facts} selected={null} t={t} onSelect={select} />)
  expect(view.container.querySelectorAll('path[data-kind="dependency"]')).toHaveLength(1)
  const item = screen.getByRole('button', { name: /^Synthesize evidence ·/u })
  expect(item.getAttribute('aria-label')).toContain(en['status.running'])
  expect(view.container.textContent).not.toContain('50%')
  fireEvent.click(item)
  expect(select).toHaveBeenCalledWith(second.id)
  view.rerender(<SpaceProjectTimeline model={facts} selected={second.id} t={t} onSelect={select} />)
  expect(screen.getByRole('button', { name: /^Synthesize evidence ·/u }).getAttribute('aria-pressed')).toBe('true')
  const research = screen.getByRole('button', { name: /^Research/u })
  fireEvent.click(research)
  expect(research.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('button', { name: /^Read original sources ·/u })).toBeNull()
  expect(view.container.querySelectorAll('path[data-kind="dependency"]')).toHaveLength(0)
  fireEvent.click(research)
  expect(screen.getByRole('button', { name: /^Read original sources ·/u })).toBeTruthy()
  expect(view.container.querySelectorAll('path[data-kind="dependency"]')).toHaveLength(1)
})

it('navigates calendar months, Today, and quarter scale with actual daily ticks', () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(2026, 2, 18))
  const facts = model([node('Evidence', { dueAt: at(2026, 2, 20) })])
  const view = render(<SpaceProjectTimeline model={facts} selected={null} t={t} onSelect={() => {}} />)
  expect(view.container.querySelectorAll('time')).toHaveLength(28)
  expect(screen.getByRole('img', { name: 'Today' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Next period' }))
  expect(view.container.querySelectorAll('time')).toHaveLength(31)
  expect(screen.queryByRole('img', { name: 'Today' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Today' }))
  expect(view.container.querySelectorAll('time')).toHaveLength(28)
  fireEvent.change(screen.getByRole('combobox', { name: 'Timeline scale' }), { target: { value: 'quarter' } })
  expect(view.container.querySelectorAll('time')).toHaveLength(89)
  fireEvent.click(screen.getByRole('button', { name: 'Previous period' }))
  expect(view.container.querySelectorAll('time')).toHaveLength(92)
})

it('connects dated and undated task bars and removes their cross-section curve when either phase collapses', () => {
  const dated = node('Checked evidence', { startedAt: at(2026, 2, 10), finishedAt: at(2026, 2, 14) })
  const undated = node('Unscheduled synthesis', { phaseId: 'publish', phaseTitle: 'Publish', tone: 1, stage: 1 })
  const facts = model([dated, undated], [{ id: 'cross-section', source: dated.id, target: undated.id, kind: 'dependency' }])
  const view = render(<SpaceProjectTimeline model={facts} selected={null} t={t} onSelect={() => {}} />)
  expect(view.container.querySelectorAll('path[data-kind="dependency"]')).toHaveLength(1)
  const publish = screen.getByRole('button', { name: /^Publish/u })
  fireEvent.click(publish)
  expect(screen.queryByRole('button', { name: /^Unscheduled synthesis ·/u })).toBeNull()
  expect(view.container.querySelectorAll('path[data-kind="dependency"]')).toHaveLength(0)
  fireEvent.click(publish)
  fireEvent.click(screen.getByRole('button', { name: /^Research/u }))
  expect(view.container.querySelectorAll('path[data-kind="dependency"]')).toHaveLength(0)
})

it('retains out-of-range deadlines with date navigation and separates undated dependency order from the calendar', () => {
  const first = node('Current evidence', { startedAt: at(2026, 2, 10) })
  const future = node('Future deadline', { dueAt: at(2030, 2, 15), stage: 1 })
  const undated = node('Unscheduled verification', { phaseId: null, phaseTitle: null, tone: -1, stage: 2 })
  const select = vi.fn()
  const view = render(<SpaceProjectTimeline model={model([first, future, undated])} selected={null} t={t} onSelect={select} />)
  expect(screen.getByText('Outside this date range')).toBeTruthy()
  expect(screen.getByText('Dependency order')).toBeTruthy()
  const unscheduled = screen.getByRole('button', { name: /^Unscheduled verification ·/u })
  expect(unscheduled.getAttribute('data-undated')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: /^Future deadline ·/u }))
  expect(select).toHaveBeenCalledWith(future.id)
  expect(screen.queryByText('Outside this date range')).not.toBeNull()
  expect([...view.container.querySelectorAll('time')].some(element => new Date(element.dateTime).getFullYear() === 2030)).toBe(true)
  expect(screen.getByRole('button', { name: /^Future deadline ·/u }).getAttribute('data-point')).toBe('true')
  const before = view.container.querySelectorAll('button[data-undated="true"]').length
  fireEvent.click(screen.getByRole('button', { name: /^No phase/u }))
  expect(before).toBe(1)
  expect(screen.queryByRole('button', { name: /^Unscheduled verification ·/u })).toBeNull()
})

it('opens late-month activity inside the first 100 pixels instead of behind horizontal scrolling', () => {
  const item = node('Late-month research', { startedAt: at(2026, 10, 27), finishedAt: at(2026, 10, 28) })
  const view = render(<SpaceProjectTimeline model={model([item])} selected={null} t={t} onSelect={() => {}} />)
  const bar = screen.getByRole('button', { name: /^Late-month research ·/u })
  expect(Number.parseFloat(bar.style.left)).toBeLessThan(100)
  expect(view.container.querySelector('time')?.dateTime).toBe(new Date(2026, 9, 25).toISOString())
  fireEvent.click(screen.getByRole('button', { name: 'Next period' }))
  expect(screen.getByText('Outside this date range')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /^Late-month research ·/u }))
  expect(Number.parseFloat(screen.getByRole('button', { name: /^Late-month research ·/u }).style.left)).toBeLessThan(100)
})
