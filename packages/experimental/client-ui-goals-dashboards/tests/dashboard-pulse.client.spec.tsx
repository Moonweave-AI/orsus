// @vitest-environment jsdom
/** Pulse measurements, their source records, and the refresh, failure, and withdrawal states. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import { RemoteError, type RemoteResult } from '@moonweaveai/dsh-typert-protocol'
import { Pulse, PulseRecords, type PulseMetric } from '../src/dashboards/Pulse.tsx'
import { en } from '../src/dashboards/locales.ts'
import type { DashboardsPort } from '../src/dashboards/port.ts'
import type { DashboardPulse } from '../src/dashboards/types.ts'
import { port, result } from './support.client.ts'

afterEach(cleanup)

const t = makeTranslate(en)
const fill = (key: keyof typeof en, values: Record<string, number>): string =>
  Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), en[key])

const measured = (counts: number): DashboardPulse => ({
  tasks: { completed: 1, total: 3, open: 2, rows: [{ id: 't', title: 'Ship', status: 'custom' }] },
  goals: { progress: 0.255, total: counts, missingMeasurements: 0, rows: [{ id: 'g', title: 'Grow', progress: 0.5 }] },
  automations: {
    total: 2, active: 1, finishedRuns: counts, succeededRuns: counts,
    rows: [{ id: 'on', title: 'Tag', enabled: true, outcome: null }, { id: 'off', title: 'Sweep', enabled: false, outcome: null }],
  },
  load: { agents: counts, openTasks: 5, rows: [{ id: 'a', title: 'Ada', open: 2, total: 4 }] },
})

const bare: DashboardPulse = {
  tasks: { completed: 0, total: 0, open: 0, rows: [] }, goals: null, automations: null, load: null,
}

function pulsePort(load: NonNullable<DashboardsPort['pulse']>) {
  const pulse = vi.fn(load)
  return { scripted: { ...port(), pulse } satisfies DashboardsPort, pulse }
}

const show = (scripted: DashboardsPort, extra: { accessSignal?: AbortSignal; subscribe?: (refresh: () => void) => () => void } = {}) =>
  render(<Pulse port={scripted} t={t} accessSignal={extra.accessSignal} refresh={0} openPeek={undefined} subscribe={extra.subscribe} />)

describe('pulse cards', () => {
  it.each([1, 4])('words each measurement for a count of %i', async (count) => {
    const { scripted } = pulsePort(async () => result(measured(count)))
    show(scripted)
    const suffix = count === 1 ? '.one' as const : '' as const
    expect(await screen.findByText('1 / 3')).toBeDefined()
    expect(screen.getByText(fill('pulse.percent', { percent: 26 }))).toBeDefined()
    expect(screen.getByText(fill(`pulse.goalDetail${suffix}`, { count, missing: 0 }))).toBeDefined()
    expect(screen.getByText(fill(`pulse.success${suffix}`, { percent: 100, count }))).toBeDefined()
    expect(screen.getByText(fill(`pulse.agents${suffix}`, { count }))).toBeDefined()
    expect(screen.getAllByRole<HTMLButtonElement>('button').every(card => card.disabled)).toBe(true)
  })

  it('states unavailable sources and a week without finished runs', async () => {
    const health = { total: 1, active: 0, finishedRuns: 0, succeededRuns: 0, rows: [] }
    const { scripted, pulse } = pulsePort(async () => result(bare))
    const rendered = show(scripted)
    expect(await screen.findAllByText(en['pulse.unavailable'])).toHaveLength(3)
    rendered.unmount()
    pulse.mockResolvedValue(result({
      ...bare, goals: { progress: null, total: 0, missingMeasurements: 0, rows: [] }, automations: health,
    }))
    show(scripted)
    expect(await screen.findByText(en['pulse.noRuns'])).toBeDefined()
    expect(screen.getAllByText(en['pulse.unavailable'])).toHaveLength(2)
  })

  it('rereads on a Space change and on window focus, then stops after unmount', async () => {
    const { scripted, pulse } = pulsePort(async () => result(bare))
    let changed: (() => void) | undefined
    const stop = vi.fn()
    const rendered = show(scripted, { subscribe: (refresh) => { changed = refresh; return stop } })
    await screen.findAllByText(en['pulse.unavailable'])
    await act(async () => { changed?.() })
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(pulse).toHaveBeenCalledTimes(3)
    rendered.unmount()
    expect(stop).toHaveBeenCalledOnce()
    window.dispatchEvent(new Event('focus'))
    expect(pulse).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['a refusal', async () => ({ ok: false as const, error: new RemoteError('dashboard/forbidden', 'private', { reason: 'x' }) }), en['error.forbidden']],
    ['a rejection', async () => { throw new Error('socket') }, en['error.transport']],
  ])('replaces values with %s and recovers on retry', async (_label, fail, message) => {
    const { scripted, pulse } = pulsePort(fail)
    show(scripted)
    expect((await screen.findByRole('alert')).textContent).toContain(message)
    pulse.mockResolvedValue(result(bare))
    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await screen.findAllByText(en['pulse.unavailable'])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each(['resolves', 'rejects'] as const)('withdraws values on access change and drops a read that later %s', async (outcome) => {
    let settle!: () => void
    const { scripted } = pulsePort(() => new Promise<RemoteResult<DashboardPulse>>((resolve, reject) => {
      settle = () => { if (outcome === 'resolves') resolve(result(measured(1))); else reject(new Error('late')) }
    }))
    const access = new AbortController()
    show(scripted, { accessSignal: access.signal })
    expect(screen.getByRole('status').textContent).toBe(en.loading)
    act(() => { access.abort() })
    expect(screen.getByRole('alert').textContent).toContain(en['error.unauthenticated'])
    await act(async () => { settle() })
    expect(screen.getByRole('alert').textContent).toContain(en['error.unauthenticated'])
    expect(screen.queryByText('1 / 3')).toBeNull()
  })
})

describe('pulse source records', () => {
  const records = (scripted: DashboardsPort, metric: PulseMetric) =>
    render(<PulseRecords metric={metric} port={scripted} t={t} accessSignal={undefined} subscribe={undefined} />)

  it.each([
    ['tasks', ['Shipcustom']],
    ['goals', [`Grow${fill('pulse.percent', { percent: 50 })}`]],
    ['automations', [`Tag${en['pulse.ruleOn']}`, `Sweep${en['pulse.ruleOff']}`]],
    ['load', [`Ada${fill('pulse.assigned', { open: 2, total: 4 })}`]],
  ] as const)('lists the %s records', async (metric, rows) => {
    records(pulsePort(async () => result(measured(1))).scripted, metric)
    expect((await screen.findAllByRole('listitem')).map(row => row.textContent)).toEqual(rows)
  })

  it.each(['tasks', 'goals', 'automations', 'load'] as const)('states that %s has no records', async (metric) => {
    records(pulsePort(async () => result(bare)).scripted, metric)
    expect(await screen.findByText(en['pulse.noRecords'])).toBeDefined()
  })
})
