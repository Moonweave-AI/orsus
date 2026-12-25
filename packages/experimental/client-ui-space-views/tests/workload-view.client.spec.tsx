// @vitest-environment jsdom
/** Workload renderer: people, agents, states, accessibility, stylesheet, and slot registration. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { LocaleRuntime } from '@moonweaveai/orsus-client-locale/client'
import { SlotTestRuntime, makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import type { SpaceViewOwnerProps } from '@moonweaveai/orsus-client-ui-space/client'
import { WorkloadView, type WorkloadViewProps } from '../src/workload/WorkloadView.tsx'
import { en, zh } from '../src/workload/locales.ts'
import { registerWorkloadView, WORKLOAD_VIEW_KIND } from '../src/workload/mount.ts'
import css from '../src/workload/WorkloadView.module.css'

const runtimes: SlotTestRuntime[] = []

afterEach(async () => {
  cleanup()
  for (const runtime of runtimes.splice(0)) await runtime.dispose()
})

type View = SpaceViewOwnerProps['view']

function makeView(config: View['config']): View {
  return {
    id: 'v1', spaceId: 's', databasePageId: 'db', name: 'Load', kind: 'workload', config,
    titleName: null, titleIcon: null, showAssignee: false, chartType: 'bar', chartPropertyId: null,
    filterPropertyId: null, filterEquals: null, sortPropertyId: null, groupPropertyId: null,
  }
}

const config = { capacity: { kind: 'fixed', hoursPerWeek: 40 }, window: 'week', members: { kind: 'all' } }

function make(patch: Partial<WorkloadViewProps> = {}): WorkloadViewProps {
  return {
    view: makeView(config),
    properties: [],
    rows: [],
    values: [],
    onOpen: () => {},
    people: [
      { id: 'p1', name: 'Mina', plannedHours: 30 },
      { id: 'p2', name: 'Noor', plannedHours: 52.5 },
    ],
    agents: [
      { id: 'a1', name: 'Scout', budgetUsed: 4.5, budgetLimit: 10, running: 2, maxConcurrency: 4, unit: ' USD' },
      { id: 'a2', name: 'Clerk', budgetUsed: 3, budgetLimit: null, running: 5, maxConcurrency: 4 },
      { id: 'a3', name: 'Free', budgetUsed: 0, budgetLimit: null, running: 0, maxConcurrency: null },
    ],
    t: makeTranslate(en),
    ...patch,
  }
}

describe('WorkloadView', () => {
  it('draws people by hours and agents by budget and concurrency with text and ProgressTrack bars', () => {
    render(<WorkloadView {...make()} />)
    const region = screen.getByRole('region', { name: 'Workload view' })
    expect(region.getAttribute('aria-busy')).toBe('false')
    expect(screen.getByRole('status').textContent).toBe('2 people, 3 agents')
    expect(screen.getByText('Per week')).toBeTruthy()
    const people = screen.getByRole('region', { name: 'People by hours' })
    const names = within(people).getAllByRole('listitem').map(item => item.querySelector('span')?.textContent)
    expect(names).toEqual(['Noor', 'Mina'])
    const noor = screen.getByRole('progressbar', { name: 'Noor: hours against capacity' })
    expect(noor.getAttribute('aria-valuenow')).toBe('100')
    expect(noor.getAttribute('aria-valuetext')).toBe('52.5 of 40 hours, Over capacity')
    expect(screen.getByText('52.5 of 40 hours')).toBeTruthy()
    expect(screen.getAllByText('Over capacity').length).toBe(2)
    const mina = screen.getByRole('progressbar', { name: 'Mina: hours against capacity' })
    expect(mina.getAttribute('aria-valuenow')).toBe('75')
    expect(mina.getAttribute('aria-valuetext')).toBe('30 of 40 hours, Within capacity')
    expect(screen.getByText('30 of 40 hours')).toBeTruthy()
    expect(screen.getByText('4.5 of 10 USD used today')).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: 'Scout: daily budget used' }).getAttribute('aria-valuenow')).toBe('45')
    expect(screen.getByRole('progressbar', { name: 'Scout: concurrency used' }).getAttribute('aria-valuenow')).toBe('50')
    expect(screen.getByText('5 of 4 running')).toBeTruthy()
    expect(screen.getByText('3 used today, no daily budget set')).toBeTruthy()
    expect(screen.getByText('0 running, no concurrency limit set')).toBeTruthy()
    expect(screen.queryByRole('progressbar', { name: 'Free: concurrency used' })).toBeNull()
    expect(screen.getAllByText('Budget').length).toBe(3)
    expect(screen.getAllByText('Concurrency').length).toBe(3)
  })

  it('shows a person without capacity as text only, and the month window', () => {
    render(<WorkloadView {...make({
      view: makeView({ capacity: { kind: 'property' }, window: 'month', members: { kind: 'humans' } }),
      people: [{ id: 'p1', name: 'Mina', plannedHours: 12 }, { id: 'p2', name: 'Noor', plannedHours: 40, capacityHours: 20 }],
      windowWeeks: 2,
    })} />)
    expect(screen.getByText('12 hours, no capacity set')).toBeTruthy()
    expect(screen.getByText('40 of 40 hours')).toBeTruthy()
    expect(screen.getByText('Per month')).toBeTruthy()
    expect(screen.queryByRole('progressbar', { name: 'Mina: hours against capacity' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Agents' })).toBeNull()
  })

  it('shows zero capacity and zero limits with real figures and an over state', () => {
    render(<WorkloadView {...make({
      view: makeView({ capacity: { kind: 'property' }, window: 'week', members: { kind: 'all' } }),
      people: [
        { id: 'p1', name: 'Mina', plannedHours: 20, capacityHours: 40 },
        { id: 'p2', name: 'Leave', plannedHours: 9, capacityHours: 0 },
        { id: 'p3', name: 'Off', plannedHours: 0, capacityHours: 0 },
      ],
      agents: [{ id: 'a1', name: 'Frozen', budgetUsed: 2, budgetLimit: 0, running: 1, maxConcurrency: 0 }],
    })} />)
    const names = within(screen.getByRole('region', { name: 'People by hours' })).getAllByRole('listitem').map(item => item.querySelector('span')?.textContent)
    expect(names).toEqual(['Leave', 'Mina', 'Off'])
    const leave = screen.getByRole('progressbar', { name: 'Leave: hours against capacity' })
    expect(leave.getAttribute('aria-valuenow')).toBe('100')
    expect(leave.getAttribute('aria-valuetext')).toBe('Over capacity')
    expect(screen.getByText('9 of 0 hours')).toBeTruthy()
    expect(screen.getAllByText('Over capacity', { selector: 'span' }).length).toBe(3)
    expect(screen.getByText('0 of 0 hours')).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: 'Off: hours against capacity' }).getAttribute('aria-valuetext')).toBe('0 of 0 hours, Within capacity')
    expect(screen.getByText('2 of 0 used today')).toBeTruthy()
    expect(screen.getByText('1 of 0 running')).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: 'Frozen: concurrency used' }).getAttribute('aria-valuetext')).toBe('Over capacity')
  })

  it('hides the people group for an agents-only view', () => {
    render(<WorkloadView {...make({ view: makeView({ ...config, members: { kind: 'agents' } }) })} />)
    expect(screen.queryByRole('region', { name: 'People by hours' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Agents' })).toBeTruthy()
  })

  it('shows each empty group', () => {
    render(<WorkloadView {...make({ people: undefined, agents: undefined })} />)
    expect(screen.getByRole('heading', { name: 'No workload figures yet' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Agents' })).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('0 people, 0 agents')
  })

  it('keeps a one-line notice in the empty half of a filled view', () => {
    render(<WorkloadView {...make({ agents: undefined })} />)
    expect(screen.getByText('No agents.')).toBeTruthy()
  })

  it('explains an unreadable configuration', () => {
    render(<WorkloadView {...make({ view: makeView(null) })} />)
    expect(screen.getByRole('status').textContent).toBe('This workload view is missing its capacity, window, or member configuration.')
    expect(screen.queryByRole('list')).toBeNull()
    expect(screen.queryByText('Per week')).toBeNull()
  })

  it('shows a loading state that hides stale figures', () => {
    render(<WorkloadView {...make({ loading: true })} />)
    expect(screen.getByRole('region', { name: 'Workload view' }).getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole('status').textContent).toBe('Loading workload')
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('shows an error with a working retry, taking precedence over loading', () => {
    const onRetry = vi.fn()
    const { rerender } = render(<WorkloadView {...make({ error: true, loading: true, onRetry })} />)
    expect(screen.getByRole('alert').textContent).toContain('The workload data could not be loaded.')
    expect(screen.getByRole('region', { name: 'Workload view' }).getAttribute('aria-busy')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('list')).toBeNull()
    rerender(<WorkloadView {...make({ error: true })} />)
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('renders Chinese copy', () => {
    render(<WorkloadView {...make({ t: makeTranslate(zh) })} />)
    expect(screen.getByRole('region', { name: '负载视图' })).toBeTruthy()
    expect(screen.getByText('52.5 / 40 小时')).toBeTruthy()
    expect(screen.getByText('今日已用 4.5 / 10 USD')).toBeTruthy()
  })

  it('keeps the stylesheet inside the view and wraps at narrow widths', () => {
    const source = readFileSync(join(process.cwd(), 'packages/experimental/client-ui-space-views/src/workload/WorkloadView.module.css'), 'utf8')
    // The view draws no hover state of its own; its buttons are the shared ones.
    expect(source).not.toContain(':hover')
    expect(source).toContain('minmax(min(100%, 200px), 1fr)')
    expect(source).not.toContain('.meter')
    expect(source).not.toContain('.fill')
    // Weights come from the theme tokens.
    expect(source).not.toMatch(/font-weight\s*:(?!\s*var\(--dsw-font-weight-)/)
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}/)
    expect(css).toBeDefined()
  })
})

describe('workload view registration', () => {
  it('registers the workload renderer under its kind with its dictionary', async () => {
    const runtime = await SlotTestRuntime.create()
    runtimes.push(runtime)
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    locale.setLocale('en')
    await runtime.declare({ 'space.view': { kind: 'keyed', scope: 'root' } })
    const handle = await runtime.mount({ inject: ['slots', 'locale'], apply: registerWorkloadView })
    const entries = () => runtime.slots.entries('space.view')
    expect(entries().find(entry => entry.options?.key === WORKLOAD_VIEW_KIND)).toMatchObject({
      component: WorkloadView,
      locale: 'space-workload',
      options: { key: WORKLOAD_VIEW_KIND },
    })
    expect(runtime.ctx.locale.bind('space-workload')('workload.label')).toBe(en['workload.label'])
    await handle.dispose()
    expect(entries().some(entry => entry.options?.key === WORKLOAD_VIEW_KIND)).toBe(false)
  })
})
