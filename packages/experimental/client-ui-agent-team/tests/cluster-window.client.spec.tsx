// @vitest-environment jsdom
/** A team of 300 agents with 500 open items draws only the lanes and rows near the window. */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en as commonEn } from '@moonweaveai/orsus-client-locale/src/locales/en.ts'
import { en } from '../src/client/locales.ts'
import { ClusterLiveView } from '../src/client/ClusterLiveView.tsx'
import { ClusterQueueView } from '../src/client/ClusterQueueView.tsx'
import type { ClusterDerivedView } from '../src/client/cluster-model.ts'
import type { ClusterAgentItem, ClusterPageActions, ClusterQueueItem } from '../src/client/cluster-types.ts'

afterEach(cleanup)

const t = makeTranslate(en, commonEn)
const actions = {} as ClusterPageActions

const agents = Array.from({ length: 300 }, (_, i) => ({
  id: `a${i}`, avatarSeed: `a${i}`, name: `Agent ${i}`, subtitle: '', state: 'free', paused: false, segments: [],
}) as Partial<ClusterAgentItem> as ClusterAgentItem)
const queue = Array.from({ length: 500 }, (_, i) => ({
  id: `q${i}`, title: `Job ${i}`, stage: 'waiting', priority: 0, canReorder: true, writableTask: false, waitReason: 'Waiting',
}) as Partial<ClusterQueueItem> as ClusterQueueItem)
const derived = {
  missions: [], freeAgents: agents, allAgents: agents, finishedToday: [], unassigned: [], rulerTicks: [], queueItems: queue,
  windowStartMs: 0, windowEndMs: 1, nowMs: 0, selectedAgent: undefined,
} as Partial<ClusterDerivedView> as ClusterDerivedView

describe('large team', () => {
  it('draws part of the lanes and tells each its place', () => {
    const { container } = render(
      <ClusterLiveView derived={derived} statusFilter="all" showAllFinished={false} readOnly actions={actions} t={t} />,
    )
    const lanes = container.querySelectorAll('[data-lane-agent]')
    expect(lanes.length).toBeGreaterThan(5)
    expect(lanes.length).toBeLessThan(40)
    expect(lanes[0]?.getAttribute('aria-setsize')).toBe('300')
    expect(lanes[0]?.getAttribute('role')).toBe('listitem')
    expect(screen.getByText('300')).toBeTruthy()
  })

  it('draws part of the queue and counts all of it', () => {
    const { container } = render(<ClusterQueueView derived={derived} readOnly actions={actions} t={t} />)
    const rows = container.querySelectorAll('[data-queue-item]')
    expect(rows.length).toBeGreaterThan(10)
    expect(rows.length).toBeLessThan(60)
    expect(rows[0]?.getAttribute('aria-setsize')).toBe('500')
    expect(screen.getByText('500')).toBeTruthy()
  })
})
