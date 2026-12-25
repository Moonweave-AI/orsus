// @vitest-environment jsdom
/** The swarm views draw and state only what was recorded. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { en } from '../src/client/locales.ts'
import { EMPTY_HARNESS_FLEET_STATE } from '../src/client/harness-fleet-store.ts'
import { deriveUnifiedSwarmModel, synthesizeCrossSurfaceSwarmData } from '../src/client/swarm-data.ts'
import type { OrgSnapshot } from '../src/client/org-swarm-store.ts'

afterEach(cleanup)

const t = makeTranslate(en)

const org: OrgSnapshot = {
  connected: true,
  people: [{ id: 'nova', kind: 'agent', name: 'Nova', status: 'active' }],
  teams: [],
  roles: [],
  workSessions: [],
}

describe('recorded figures of the swarm views', () => {

  it('makes no span for a task or a wave step without recorded times', () => {
    expect(deriveUnifiedSwarmModel({ org, t }).spans).toEqual([])
    const [entry] = synthesizeCrossSurfaceSwarmData({
      ...org,
      groups: [{ id: 'g1', name: 'Group', activeWave: { waveId: 'w1', updatedAt: 5_000, steps: [{ stepId: 's1', assigneeId: 'nova', status: 'running' }] } }],
    })
    expect(entry?.model.spans).toEqual([])
    const run = synthesizeCrossSurfaceSwarmData({
      ...org, runs: [{ id: 'r1', title: 'Run', agent: 'nova', status: 'done', task: 'T-1', startedAt: 1_000, result: { endedAt: 4_000 } }],
    }).find(item => item.runId === 'r1')
    expect(run?.model.spans[0]?.durationMs).toBe(3_000)
  })

  it('starts the harness fleet with no engines until the Host reports them', () => {
    expect(EMPTY_HARNESS_FLEET_STATE.harnesses).toEqual([])
  })
})
