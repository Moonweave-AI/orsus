import { Context } from '@moonweaveai/cordis'
import { createFakeClock, MemoryStorageMedia, mountMemoryStorageDomain, type FakeClock } from '@moonweaveai/cantilune-agent-loop-testkit'
import { ResidentId, type MemberRef } from '@moonweaveai/cantilune-experimental-resident/types'
import { vi } from 'vitest'
import {
  Config, createObjectivesPlugin, KeyResultId, ObjectiveId, objectiveDomainSpec, ObjectivesEngine,
  type ConfigInput, type KeyResultView, type NewKeyResult, type Objective, type ObjectiveDomain, type ObjectivesEngineOptions,
  type ObjectivesService,
} from '../src/index.ts'

/** Monday 08:00 UTC. */
export const START = new Date('2026-11-09T08:00:00.000Z')
export const MINUTE = 60_000
export const PERIOD = { startsAt: START.getTime(), endsAt: START.getTime() + 90 * 24 * 60 * MINUTE }

export const ada: MemberRef = { kind: 'human', principal: 'ada' }
export const alice = { kind: 'agent', resident: ResidentId('alice') } as const satisfies MemberRef

export interface Harness {
  readonly ctx: Context
  readonly clock: FakeClock
  readonly media: MemoryStorageMedia
  readonly objectives: ObjectivesService
  readonly reported: unknown[]
}

export const contexts: Context[] = []

export async function boot(options: {
  readonly media?: MemoryStorageMedia
  readonly config?: ConfigInput
  readonly prefix?: string
  readonly ids?: () => string
} = {}): Promise<Harness> {
  const ctx = new Context()
  contexts.push(ctx)
  const clock = createFakeClock(START)
  const media = options.media ?? new MemoryStorageMedia()
  await mountMemoryStorageDomain(ctx, { media })
  const reported: unknown[] = []
  vi.spyOn(ctx.logger, 'error').mockImplementation((error: unknown) => { reported.push(error) })
  let n = 0
  const prefix = options.prefix ?? 'id'
  await ctx.plugin(createObjectivesPlugin({ clock, ids: options.ids ?? (() => `${prefix}-${n++}`) }), Config(options.config ?? {}))
  return { ctx, clock, media, objectives: ctx.objectives, reported }
}

/** An engine over a domain the test can write to directly, for stored data the service itself would refuse. */
export async function rawEngine(options: Partial<ObjectivesEngineOptions> = {}): Promise<{
  readonly engine: ObjectivesEngine
  readonly domain: ObjectiveDomain
  readonly clock: FakeClock
  readonly reported: unknown[]
}> {
  const ctx = new Context()
  contexts.push(ctx)
  const clock = createFakeClock(START)
  await mountMemoryStorageDomain(ctx, { media: new MemoryStorageMedia() })
  const domain = await ctx.storageDomain.open(objectiveDomainSpec)
  const reported: unknown[] = []
  let n = 0
  const engine = new ObjectivesEngine(domain, {
    clock, ids: () => `raw-${n++}`, refreshMinutes: 15, refreshConcurrency: 4, resolveTimeoutSeconds: 30, maxDepth: 6,
    maxObjectives: 500, maxKeyResultsPerObjective: 20, maxHistory: 200, maxCheckInsPerObjective: 200,
    maxParticipantsPerObjective: 50, maxProjectsPerObjective: 20,
    report: (error) => { reported.push(error) }, ...options,
  })
  return { engine, domain, clock, reported }
}

export function objective(h: Harness, title = 'Grow', parent?: ObjectiveId): Promise<Objective> {
  return h.objectives.createObjective({ title, parent, owner: ada, period: PERIOD })
}

export function keyResult(
  h: Harness,
  objectiveId: ObjectiveId,
  input: Partial<NewKeyResult> = {},
  actor: MemberRef = ada,
): Promise<KeyResultView> {
  return h.objectives.createKeyResult({
    objectiveId, title: 'Revenue', target: { kind: 'number', start: 0, goal: 100 }, ...input,
  }, actor)
}

export function ids(): { objective: ObjectiveId; keyResult: KeyResultId } {
  return { objective: ObjectiveId('missing'), keyResult: KeyResultId('missing') }
}
