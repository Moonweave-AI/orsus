/** Shared organization reads and writes are bound to the member access that started them. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@moonweaveai/dsh-typert-protocol'
import type { OrgChartPort } from '../src/chart/port.ts'
import { failureKey } from '../src/page/messages.ts'
import { createOrgData } from '../src/page/org-data.ts'
import { chart, roster } from './org.fixture.client.ts'
import { ok, refuse } from './support.client.ts'

afterEach(() => { vi.restoreAllMocks() })

function setup() {
  let access = { signal: new AbortController().signal as AbortSignal | undefined, revision: 0 }
  const listeners = new Set<() => void>()
  const setAccess = (signal: AbortSignal | undefined, revision = access.revision + 1): void => {
    access = { signal, revision }
    for (const listener of listeners) listener()
  }
  const port = {
    getChart: vi.fn<OrgChartPort['getChart']>(async () => ok(chart)),
    listAssignmentCandidates: vi.fn<OrgChartPort['listAssignmentCandidates']>(async () => ok([])),
    endAssignment: vi.fn<OrgChartPort['endAssignment']>(
      async () => ok({ roleId: 'lead', memberKind: 'human', memberId: 'ada', since: 1 })),
  }
  const data = createOrgData({
    chart: () => port as Partial<OrgChartPort> as OrgChartPort,
    roster: () => ({ listRoster: async () => ok(roster) }),
    access: {
      getSnapshot: () => access,
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
  })
  const write = () => data.write((chartPort, signal) => chartPort.endAssignment({ roleId: 'lead' }, signal))
  return { data, port, setAccess, write, listeners }
}

const forbidden = refuse(new RemoteError('org-chart/forbidden', 'no', {}))

describe('organization data', () => {
  it('reads only while a view watches, and rereads when member access changes', async () => {
    const { data, port, setAccess } = setup()
    await data.reload()
    expect(port.getChart).not.toHaveBeenCalled()
    const first = data.watch()
    const second = data.watch()
    await vi.waitFor(() => { expect(data.state.getSnapshot().roster.value).toBe(roster) })
    expect(port.getChart).toHaveBeenCalledOnce()
    // The same member publishing again keeps the loaded value.
    setAccess(new AbortController().signal, 0)
    expect(port.getChart).toHaveBeenCalledOnce()
    first()
    second()
    setAccess(new AbortController().signal)
    expect(data.state.getSnapshot()).toEqual({ chart: { loading: false }, roster: { loading: false } })
  })

  it('treats a missing or already aborted member signal as signed out', async () => {
    const { data, port, setAccess, write } = setup()
    const aborted = new AbortController()
    aborted.abort()
    setAccess(aborted.signal)
    data.watch()
    expect(data.state.getSnapshot().chart.failure?.kind).toBe('signed-out')
    await expect(write()).resolves.toEqual({ status: 'failed', key: 'error.unauthenticated' })
    await expect(data.candidates()).resolves.toEqual({ status: 'failed', key: 'error.unauthenticated' })
    expect(port.endAssignment).not.toHaveBeenCalled()
    expect(port.listAssignmentCandidates).not.toHaveBeenCalled()
  })

  it('drops a read that a newer reload superseded, and stops following access once disposed', async () => {
    const { data, port, setAccess, listeners } = setup()
    const gate = Promise.withResolvers<ReturnType<typeof ok<typeof chart>>>()
    port.getChart.mockReturnValueOnce(gate.promise)
    data.watch()
    port.getChart.mockResolvedValueOnce(ok({ canEdit: true, circles: [] }))
    await data.reload()
    gate.resolve(ok(chart))
    await gate.promise
    await Promise.resolve()
    expect(data.state.getSnapshot().chart.value).toEqual({ canEdit: true, circles: [] })
    data.dispose()
    expect(listeners.size).toBe(0)
    setAccess(undefined)
    expect(data.state.getSnapshot()).toEqual({ chart: { loading: false }, roster: { loading: false } })
  })

  it('reports each write outcome, including one without a Remote result', async () => {
    const { data, port, setAccess, write } = setup()
    data.watch()
    port.endAssignment.mockResolvedValueOnce(forbidden)
    await expect(write()).resolves.toEqual({ status: 'failed', key: 'error.forbidden' })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    port.endAssignment.mockRejectedValueOnce(new Error('closed'))
    await expect(write()).resolves.toEqual({ status: 'failed', key: 'error.unknownOutcome' })
    port.endAssignment.mockImplementationOnce(async () => {
      setAccess(new AbortController().signal)
      throw new Error('closed')
    })
    await expect(write()).resolves.toEqual({ status: 'stale' })
    expect(logged).toHaveBeenCalledTimes(2)
  })

  it('reports each candidate outcome and discards one read under earlier member access', async () => {
    const { data, port, setAccess } = setup()
    port.listAssignmentCandidates.mockResolvedValueOnce(forbidden)
    await expect(data.candidates()).resolves.toEqual({ status: 'failed', key: 'error.forbidden' })
    port.listAssignmentCandidates.mockImplementationOnce(async () => {
      setAccess(new AbortController().signal)
      return ok([])
    })
    await expect(data.candidates()).resolves.toEqual({ status: 'stale' })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    port.listAssignmentCandidates.mockRejectedValueOnce(new Error('closed'))
    await expect(data.candidates()).resolves.toEqual({ status: 'failed', key: 'error.transport' })
    port.listAssignmentCandidates.mockImplementationOnce(async () => {
      setAccess(new AbortController().signal)
      throw new Error('closed')
    })
    await expect(data.candidates()).resolves.toEqual({ status: 'stale' })
  })
})

describe('failure notices', () => {
  it.each([
    { error: new RemoteError('org-chart/unauthenticated', '', { reason: 'x' }), key: 'error.unauthenticated' },
    { error: new RemoteError('org-chart/forbidden', '', {}), key: 'error.forbidden' },
    { error: new RemoteError('org-chart/invalid-circle', '', {}), key: 'team.invalid' },
    { error: new RemoteError('org-chart/circle-change-refused', '', { reason: 'stale' }), key: 'team.refused.stale' },
    { error: new RemoteError('org-chart/invalid-role', '', {}), key: 'role.invalid' },
    { error: new RemoteError('org-chart/invalid-assignment', '', {}), key: 'role.assignmentInvalid' },
  ])('names $error.code', ({ error, key }) => {
    expect(failureKey(error)).toBe(key)
  })

  it('logs and generalizes an unmapped failure', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const error = new RemoteError('gateway/cancelled', '', {})
    expect(failureKey(error)).toBe('error.generic')
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('gateway/cancelled'), error)
  })
})
