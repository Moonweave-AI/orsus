// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClusterDetailPanel } from '../src/client/ClusterDetailPanel.tsx'
import { ClusterDetailsSheet } from '../src/client/ClusterDetailsSheet.tsx'
import { ClusterQueueView } from '../src/client/ClusterQueueView.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

const t = (key: keyof typeof en): string => en[key]
const actions = () => ({ startNewMission: vi.fn(async () => undefined), openOrgPage: vi.fn(), retry: vi.fn(async () => {}) })

const sheet = (section: string, extra: Record<string, unknown> = {}) => {
  const page = actions()
  const props = {
    section, actions: page, t, agentStates: new Map(),
    model: { spans: [], agents: [], handoffs: [], insights: [], scopeMatrix: [], orgTeams: [], owners: [] },
    fleet: { runs: [], harnesses: [], diffsByRunId: {}, loading: false, error: null },
    ...extra,
  }
  render(createElement(ClusterDetailsSheet, props as never))
  return page
}

describe('Agent cluster empty views', () => {
  it('starts a mission from the empty queue, and offers none to a viewer', () => {
    const page = actions()
    const derived = { queueItems: [], allAgents: [] }
    render(createElement(ClusterQueueView, { derived, readOnly: false, actions: page, t } as never))
    expect(screen.getByRole('heading', { name: en['cluster.queueEmptyTitle'] })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en['cluster.newMission'] }))
    expect(page.startNewMission).toHaveBeenCalledTimes(1)
    cleanup()
    render(createElement(ClusterQueueView, { derived, readOnly: true, actions: page, t } as never))
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('leaves the new mission to the main column when no agent is listed', () => {
    render(createElement(ClusterDetailPanel, { readOnly: false, actions: actions(), t, offerMission: false } as never))
    expect(screen.getByRole('heading', { name: en['cluster.inviteTitle'] })).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('opens the organization from the empty governance section', () => {
    const page = sheet('governance')
    fireEvent.click(screen.getByRole('button', { name: en['page.manageOrg'] }))
    expect(page.openOrgPage).toHaveBeenCalledTimes(1)
  })

  it('looks for tools again from the empty tools section and after a failed look', () => {
    const fleetActions = { refresh: vi.fn(async () => {}), loadRunDiff: vi.fn() }
    const page = sheet('engines', { fleetActions })
    fireEvent.click(screen.getByRole('button', { name: en['cluster.checkAgain'] }))
    expect(fleetActions.refresh).toHaveBeenCalledTimes(1)
    expect(page.retry).toHaveBeenCalledTimes(1)
    cleanup()
    sheet('engines', { fleetActions, fleet: { runs: [], harnesses: [], diffsByRunId: {}, loading: false, error: 'probe refused' } })
    expect(screen.getByRole('alert').textContent).toContain('probe refused')
    fireEvent.click(screen.getByRole('button', { name: en['cluster.retry'] }))
    expect(fleetActions.refresh).toHaveBeenCalledTimes(2)
  })

  it('reads the history again when it failed and there is nothing to show', () => {
    const timelineActions = { refresh: vi.fn(async () => {}), setPreset: vi.fn(), loadMore: vi.fn(async () => {}) }
    sheet('trace', { timeline: { error: 'history refused', preset: 'live', nextCursor: null }, timelineActions })
    expect(screen.getByRole('alert').textContent).toContain('history refused')
    fireEvent.click(screen.getByRole('button', { name: en['cluster.retry'] }))
    expect(timelineActions.refresh).toHaveBeenCalledTimes(1)
  })

  it('names an empty history and an empty handover section', () => {
    sheet('trace')
    expect(screen.getByRole('heading', { name: en['common.noSpans'] })).toBeTruthy()
    cleanup()
    sheet('context')
    expect(screen.getByRole('heading', { name: en['cluster.contextEmptyTitle'] })).toBeTruthy()
  })
})
