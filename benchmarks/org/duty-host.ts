/**
 * Duty host shared by the admission and heartbeat workers: the production `duty` plugin over an in-memory
 * storage domain, a fake clock, and stubbed resident and triage services. Model calls cannot happen: the
 * triage service only counts the requests that would open a model turn.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@moonweaveai/cordis'
import { createFakeClock, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import type { Agent } from '@moonweaveai/cantilune-agent'
import { Config as DutyConfig, createDutyPlugin } from '@moonweaveai/cantilune-experimental-duty'
import { DutyId, ResidentId, TopicKey } from '@moonweaveai/cantilune-experimental-resident/types'
import type { Charter, CronWindow, DutySpec, ResidentView } from '@moonweaveai/cantilune-experimental-resident/types'
import type { ResidentService } from '@moonweaveai/cantilune-experimental-resident'
import SessionStore, { SessionId } from '@moonweaveai/cantilune-session'
import * as JsonlSessionPersistence from '@moonweaveai/cantilune-session-persistence-jsonl'
import { stub } from './stub.ts'

/** Fixed start of every simulated run. */
export const HOST_EPOCH = new Date('2026-11-10T10:00:00.000Z')

/** Counters of the work a resident or triage request would cost. */
export interface HostCounters {
  /** Requests to open a triage turn, each of which would call a model. */
  triageTurns: number
  /** Resident work threads opened by an admitted trigger. */
  threadOpens: number
  /** Messages delivered to resident threads. */
  followups: number
}

/** Resident charter inputs for {@link createResidents}. */
export interface ResidentPlan {
  /** Resident ids in registry order. */
  readonly ids: readonly string[]
  /** Trigger kinds each resident's single watch duty accepts. */
  readonly triggerKinds: readonly string[]
  /** Quiet-hours windows by resident id; absent residents have none. */
  readonly quietHours?: ReadonlyMap<string, readonly CronWindow[]>
}

/** Running duty host. */
export interface DutyHost {
  readonly ctx: Context
  readonly clock: FakeClock
  readonly counters: HostCounters
  /** Release the Context and the private Session root. */
  dispose(): Promise<void>
}

const AUTONOMY = {
  read: 4, 'write-domain': 3, task: 3, 'message-agent': 3, 'message-human': 2,
  'external-send': 1, 'merge-deploy': 1, spend: 1, workforce: 0,
} as const

/**
 * Build resident views. Activation caps are set far above the workload so only the measured stages decide.
 * @param plan - resident ids, trigger kinds, and quiet hours.
 * @returns one active view per id.
 */
export function createResidents(plan: ResidentPlan): readonly ResidentView[] {
  return plan.ids.map((id): ResidentView => {
    const duty: DutySpec = {
      id: DutyId(`${id}-watch`),
      kind: 'watch',
      triggers: plan.triggerKinds.map(kind => ({ kind, config: {} })),
      procedure: 'skill-watch',
      output: 'report-page',
      autonomy: 2,
      topicKey: { template: 'duty:{dutyId}:{topicHint}' },
      cooldownMs: 1000,
      maxActivationsPerDay: 1_000_000,
    }
    const charter: Charter = {
      residentId: ResidentId(id),
      revision: 1,
      role: { title: 'Benchmark resident' },
      purpose: 'Exercise duty admission',
      domains: [],
      accountabilities: ['Handle benchmark triggers'],
      duties: [duty],
      autonomy: AUTONOMY,
      budget: { dailyTokenLimit: 1_000_000_000 },
      scopes: [],
      escalation: [],
      quietHours: plan.quietHours?.get(id) ?? [],
      presetId: 'default',
      personaPage: { spaceId: 'bench-space', pageId: 'bench-page' },
      kpis: [],
    }
    return { id: ResidentId(id), name: id, state: 'active', charterRevision: 1, createdAt: HOST_EPOCH.getTime() - 86_400_000 * 30, charter }
  })
}

/**
 * Mount the duty plugin with the given residents.
 * @param residents - resident views the stub registry serves.
 * @param duty - duty plugin settings that differ from the defaults.
 * @returns the running host; call `dispose` when finished.
 */
export async function mountDutyHost(
  residents: readonly ResidentView[],
  duty: Partial<DutyConfig> = {},
): Promise<DutyHost> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-org-bench-'))
  const ctx = new Context()
  const clock = createFakeClock(HOST_EPOCH)
  const counters: HostCounters = { triageTurns: 0, threadOpens: 0, followups: 0 }
  await mountMemoryStorageDomain(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  ctx.provide('residentTriage', {
    resolveModel: ({ provider = 'fixture', model }) => Promise.resolve({ provider, model }),
    openThread: () => {
      counters.triageTurns += 1
      return Promise.reject(new Error('The benchmark never opens a triage model turn.'))
    },
  })
  const byId = new Map(residents.map(view => [view.id, view]))
  const service: Partial<ResidentService> = {
    onChange: () => () => {},
    get: id => byId.get(id),
    list: () => [...byId.values()],
    threads: () => [],
    openThread: (id: ResidentId, topic: TopicKey) => {
      counters.threadOpens += 1
      return Promise.resolve(stub<Agent>({
        id: SessionId(`bench-${id}-${topic}`),
        status: 'idle',
        inject: () => {},
        followup: () => { counters.followups += 1 },
      }))
    },
  }
  ctx.provide('residents', service as ResidentService)
  await ctx.plugin(createDutyPlugin({ clock }), DutyConfig({ triageModel: 'fixture/bench', ...duty }))
  return {
    ctx,
    clock,
    counters,
    dispose: async () => {
      try {
        await ctx.fiber.dispose()
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    },
  }
}
