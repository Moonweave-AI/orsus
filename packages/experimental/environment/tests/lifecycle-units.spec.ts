import { describe, expect, it } from 'vitest'
import { createFakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import {
  DestroySweeper,
  EnvironmentId,
  EnvironmentMeter,
  destroyDueAt,
  type EnvironmentRecord,
  type EnvironmentStats,
  type EnvironmentUsageSample,
} from '../src/index.ts'

const DAY = 86_400_000

function record(id: string, fields: Partial<EnvironmentRecord> = {}): EnvironmentRecord {
  return {
    id: EnvironmentId(id),
    owner: { kind: 'resident', id: 'res' },
    provider: 'docker',
    isolation: 'container',
    image: `cantilune/env-core@sha256:${'a'.repeat(64)}` as EnvironmentRecord['image'],
    volumes: [],
    network: { posture: 'balanced' },
    resources: { cpus: 1, memoryMiB: 512, gpus: 0 },
    state: 'suspended',
    revision: 1,
    createdAt: 1_000,
    idleSuspendMinutes: 30,
    destroyAfterDays: 1,
    guiIdleStopMinutes: 10,
    createdBy: { kind: 'system', id: 'test' },
    ...fields,
  }
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve()
}

describe('destroyDueAt', () => {
  it('anchors on suspension, else the last lease, else creation', () => {
    expect(destroyDueAt(record('a', { suspendedAt: 5_000, lastLeaseAt: 3_000 }))).toBe(5_000 + DAY)
    expect(destroyDueAt(record('a', { lastLeaseAt: 3_000 }))).toBe(3_000 + DAY)
    expect(destroyDueAt(record('a'))).toBe(1_000 + DAY)
  })
})

describe('DestroySweeper', () => {
  it('skips deferred records, stops after dispose, and ignores rearm once disposed', async () => {
    const clock = createFakeClock(new Date(0))
    const destroyed: string[] = []
    const records = [record('a', { createdAt: 0 }), record('b', { createdAt: 0 })]
    const gone = new Set<string>()
    const pending: Promise<unknown>[] = []
    const sweeper = new DestroySweeper({
      clock,
      retryMs: 1_000,
      suspended: () => records.filter(candidate => !gone.has(candidate.id)),
      destroy: (target) => {
        destroyed.push(target.id)
        if (target.id === 'a') return Promise.reject(new Error('busy'))
        gone.add(target.id)
        return Promise.resolve()
      },
      track: (operation) => { pending.push(operation) },
      warn: () => {},
    })
    sweeper.rearm()
    sweeper.rearm()
    expect(clock.pendingTimers).toBe(1)
    await clock.advance(DAY)
    await Promise.all(pending)
    expect(destroyed).toEqual(['a', 'b'])
    // a is deferred by the retry window and b is gone.
    await clock.advance(500)
    await settle()
    expect(destroyed).toEqual(['a', 'b'])
    sweeper.dispose()
    sweeper.rearm()
    expect(clock.pendingTimers).toBe(0)
  })

  it('stops sweeping when disposed mid-sweep', async () => {
    const clock = createFakeClock(new Date(0))
    const destroyed: string[] = []
    const pending: Promise<unknown>[] = []
    const sweeper: DestroySweeper = new DestroySweeper({
      clock,
      retryMs: 1_000,
      suspended: () => [record('a', { createdAt: 0 }), record('b', { createdAt: 0 })],
      destroy: (target) => {
        destroyed.push(target.id)
        sweeper.dispose()
        return Promise.resolve()
      },
      track: (operation) => { pending.push(operation) },
      warn: () => {},
    })
    sweeper.rearm()
    await clock.advance(DAY)
    await Promise.all(pending)
    expect(destroyed).toEqual(['a'])
    expect(clock.pendingTimers).toBe(0)
  })
})

describe('EnvironmentMeter', () => {
  function meterOf(stats: () => Promise<EnvironmentStats>) {
    const clock = createFakeClock(new Date(0))
    const samples: EnvironmentUsageSample[] = []
    const pending: Promise<unknown>[] = []
    const meter = new EnvironmentMeter({
      clock,
      intervalMs: 1_000,
      sink: { recordEnvironmentUsage: (sample) => { samples.push(sample); return Promise.resolve() } },
      stats,
      ownerOf: () => ({ kind: 'resident', id: 'res' }),
      track: (operation) => { pending.push(operation) },
      warn: () => {},
    })
    return { clock, samples, pending, meter }
  }

  it('ignores a second track, a flush of an untracked environment, and a track after dispose', async () => {
    const id = EnvironmentId('env_1')
    const { clock, samples, pending, meter } = meterOf(() => Promise.resolve({ memoryMiB: 1, cpuSeconds: 1, running: true }))
    await meter.flush(id)
    meter.track(id)
    meter.track(id)
    await Promise.all(pending)
    expect(clock.pendingTimers).toBe(1)
    meter.dispose()
    meter.track(EnvironmentId('env_2'))
    expect(clock.pendingTimers).toBe(0)
    expect(samples).toEqual([])
  })

  it('drops a sample that finishes after the environment was flushed', async () => {
    const id = EnvironmentId('env_1')
    const gate = Promise.withResolvers<EnvironmentStats>()
    let calls = 0
    const first = { memoryMiB: 1, cpuSeconds: 5, running: true }
    const { samples, meter } = meterOf(() => (calls++ === 0 ? Promise.resolve(first) : gate.promise))
    meter.track(id)
    await settle()
    const flushing = meter.flush(id)
    await settle()
    gate.resolve({ memoryMiB: 1, cpuSeconds: 9, gpuSeconds: 2, diskMiB: 3, running: true })
    await flushing
    expect(samples).toEqual([expect.objectContaining({ cpuSeconds: 4, gpuSeconds: 2, diskMiB: 3 })])
    meter.dispose()
  })

  it('skips a queued sample once the environment is no longer tracked', async () => {
    const id = EnvironmentId('env_1')
    const gate = Promise.withResolvers<EnvironmentStats>()
    let calls = 0
    const later = { memoryMiB: 1, cpuSeconds: 1, running: true }
    const { clock, samples, pending, meter } = meterOf(() => (calls++ === 0 ? gate.promise : Promise.resolve(later)))
    meter.track(id)
    await clock.advance(1_000)
    meter.dispose()
    gate.resolve({ memoryMiB: 1, cpuSeconds: 1, running: true })
    await Promise.all(pending)
    expect(samples).toEqual([])
    expect(calls).toBe(1)
  })
})
