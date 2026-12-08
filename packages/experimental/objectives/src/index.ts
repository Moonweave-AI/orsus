/**
 * Objective tree: objectives, their owners, participants, linked projects, and key results whose values follow bound records.
 * Provided as `ctx.objectives`.
 * @module @moonweaveai/orsus-experimental-objectives
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import { MAX_CLOCK_DELAY_MS, systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import type {} from '@moonweaveai/orsus-storage-domain'
import { ObjectivesClosed, ObjectivesNoResolver } from './errors.ts'
import { objectiveDomainSpec } from './schema.ts'
import { ObjectivesEngine } from './service.ts'
import type { Objective, ObjectiveId, ObjectivesService } from './types.ts'

export * from './types.ts'
export * from './errors.ts'
export * from './schema.ts'
export * from './progress.ts'
export { ObjectivesEngine } from './service.ts'
export type { ObjectiveDomain, ObjectivesEngineOptions } from './service.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Objective tree and key results whose values follow bound records. */
    objectives: ObjectivesService
  }
}

/** Cordis plugin name. */
export const name = 'objectives'

/** Cordis injected services. */
export const inject = ['storageDomain']

/** Configuration of the objective service. */
export interface Config {
  /** Minutes between refreshes of every bound key result. */
  refreshMinutes: number
  /** Most bound key results resolved at the same time. */
  refreshConcurrency: number
  /** Seconds a resolver may take before its read is aborted. */
  resolveTimeoutSeconds: number
  /** Most levels of the objective tree. */
  maxDepth: number
  /** Most objectives the workspace may hold. */
  maxObjectives: number
  /** Most key results one objective may hold. */
  maxKeyResultsPerObjective: number
  /** Most history points kept per key result. */
  maxHistory: number
  /** Most check-ins one objective may hold, drafts included. */
  maxCheckInsPerObjective: number
  /** Most participants one objective may list. */
  maxParticipantsPerObjective: number
  /** Most linked projects one objective may list. */
  maxProjectsPerObjective: number
}

/** Config input as written in cordis.yml. Every field has a default. */
export type ConfigInput = Partial<Config>

/** Loader config validator. */
export const Config: z<ConfigInput, Config> = z.object({
  refreshMinutes: z.number().step(1).min(1).max(Math.floor(MAX_CLOCK_DELAY_MS / 60_000)).default(15),
  refreshConcurrency: z.number().step(1).min(1).max(32).default(4),
  resolveTimeoutSeconds: z.number().step(1).min(1).max(3600).default(30),
  maxDepth: z.number().step(1).min(1).max(32).default(6),
  maxObjectives: z.number().step(1).min(1).max(10_000).default(500),
  maxKeyResultsPerObjective: z.number().step(1).min(1).max(200).default(20),
  maxHistory: z.number().step(1).min(1).max(2000).default(200),
  maxCheckInsPerObjective: z.number().step(1).min(1).max(1000).default(200),
  maxParticipantsPerObjective: z.number().step(1).min(1).max(500).default(50),
  maxProjectsPerObjective: z.number().step(1).min(1).max(200).default(20),
})

/** Same-process dependencies for creating an objectives plugin with a custom clock or id source. */
export interface ObjectivesPluginOptions {
  /** Clock source for timestamps, the refresh interval, and resolver time limits. */
  readonly clock: Clock
  /** Mints raw id text. Omit it to use random UUID text. */
  readonly ids?: () => string
}

/** Cordis plugin structure for the objective service. */
export interface ObjectivesPlugin {
  readonly name: typeof name
  readonly inject: typeof inject
  readonly Config: typeof Config
  apply(ctx: Context, config: Config): Promise<void>
}

/* jscpd:ignore-start -- each package declares its own Cordis plugin exports; sharing them would need a new cross-package dependency. */
/**
 * Build an objectives plugin over an explicit clock. The module itself is the plugin over `systemClock`.
 * @param options - clock and optional id source.
 * @returns Cordis plugin object.
 */
export function createObjectivesPlugin(options: ObjectivesPluginOptions): ObjectivesPlugin {
  return {
    name,
    inject,
    Config,
    apply: async (ctx, config) => {
      await start(ctx, config, options)
    },
  }
}

/**
 * Start the objectives plugin with the system clock and random ids.
 * @param ctx - host context.
 * @param config - validated plugin config.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  await start(ctx, config, { clock: systemClock })
}
/* jscpd:ignore-end */

interface WorkspaceChangedPatch {
  readonly kind?: string
  readonly id?: string
  readonly rev?: number
  readonly op?: 'put' | 'drop'
}

interface WorkspaceChangedPayload {
  readonly spaceId?: string
  readonly patches?: readonly WorkspaceChangedPatch[]
}

interface OptionalWorkspaceDomainPort {
  announce?(
    spaceId: string,
    patches: readonly { readonly kind: string; readonly id: string; readonly rev: number; readonly op: 'put' | 'drop' }[],
  ): void
}

interface WorkspaceChangedEventBus {
  on(event: 'workspace/changed', listener: (change: WorkspaceChangedPayload) => void): () => void
}

function goalPatchRev(engine: ObjectivesEngine, objective: Objective): number {
  const krs = engine.keyResults(objective.id)
  const checkIns = engine.checkIns(objective.id)
  return Math.max(
    1,
    objective.updatedAt,
    objective.trashedAt ?? 0,
    ...krs.map(kr => kr.updatedAt),
    ...checkIns.map(checkIn => checkIn.at),
  )
}

interface OptionalSpaceRegistryPort {
  listSpaces?(): readonly { readonly id: string; readonly archived?: boolean }[]
}

function readDefaultSpaceId(ctx: Context): string | undefined {
  const raw: unknown = ctx.get('spaceRegistry')
  if (typeof raw !== 'object' || raw === null) return undefined
  const spaces = (raw as OptionalSpaceRegistryPort).listSpaces?.()
  if (spaces === undefined) return undefined
  const firstActive = spaces.find(space => space.archived !== true)
  return typeof firstActive?.id === 'string' && firstActive.id.trim() !== '' ? firstActive.id : undefined
}

async function start(ctx: Context, config: Config, options: ObjectivesPluginOptions): Promise<void> {
  const domain = await ctx.storageDomain.open(objectiveDomainSpec)
  try {
    await domain.transaction(() => undefined)
    const defaultSpaceId = readDefaultSpaceId(ctx)
    if (defaultSpaceId !== undefined) {
      const legacy = [...domain.table('objectives').entries()].filter(([, row]) => row.spaceId === undefined)
      if (legacy.length > 0) {
        await domain.transaction((tx) => {
          const table = tx.table('objectives')
          for (const [key, row] of legacy) {
            if (row.spaceId === undefined) table.put(key, { ...row, spaceId: defaultSpaceId })
          }
        })
      }
    }
  } catch (error) {
    await domain.close()
    throw error
  }
  const engine = new ObjectivesEngine(domain, {
    refreshMinutes: config.refreshMinutes,
    refreshConcurrency: config.refreshConcurrency,
    resolveTimeoutSeconds: config.resolveTimeoutSeconds,
    maxDepth: config.maxDepth,
    maxObjectives: config.maxObjectives,
    maxKeyResultsPerObjective: config.maxKeyResultsPerObjective,
    maxHistory: config.maxHistory,
    maxCheckInsPerObjective: config.maxCheckInsPerObjective,
    maxParticipantsPerObjective: config.maxParticipantsPerObjective,
    maxProjectsPerObjective: config.maxProjectsPerObjective,
    clock: options.clock,
    ids: options.ids ?? randomUUID,
    report: (error) => { ctx.logger.error(error) },
  })
  let disposed = false
  const announcedRev = new Map<ObjectiveId, number>()
  const bus = ctx as Context & WorkspaceChangedEventBus
  ctx.effect(function* () {
    yield async () => {
      disposed = true
      await engine.close()
      await domain.close()
    }
    engine.arm()
    yield bus.on('workspace/changed', (change) => {
      if (disposed) return
      if (change.patches === undefined || !change.patches.some(patch => patch.kind === 'task' || patch.kind === 'project')) return
      const spaceId = typeof change.spaceId === 'string' && change.spaceId.trim() !== '' ? change.spaceId.trim() : undefined
      void engine.refreshTaskRates(spaceId).then((outcomes) => {
        if (disposed) return
        const changedObjectives = new Set<ObjectiveId>()
        for (const outcome of outcomes) {
          if (outcome.error !== undefined && !(outcome.error instanceof ObjectivesNoResolver)) {
            ctx.logger.error(outcome.error)
          }
          if (outcome.status === 'changed') {
            const kr = engine.keyResult(outcome.id)
            if (kr !== undefined) changedObjectives.add(kr.objectiveId)
          }
        }
        if (changedObjectives.size === 0) return
        const rawDomain: unknown = ctx.get('workspaceDomain' as string)
        const workspaceDomain = typeof rawDomain === 'object' && rawDomain !== null
          ? rawDomain as OptionalWorkspaceDomainPort
          : undefined
        if (typeof workspaceDomain?.announce !== 'function') return
        const bySpace = new Map<string, { readonly kind: string; readonly id: string; readonly rev: number; readonly op: 'put' }[]>()
        for (const objectiveId of changedObjectives) {
          const objective = engine.objective(objectiveId)
          if (objective === undefined) continue
          const targetSpaceId = objective.spaceId
          if (targetSpaceId === undefined) continue
          const baseRev = goalPatchRev(engine, objective)
          const prevRev = announcedRev.get(objective.id) ?? 0
          const nextRev = Math.max(baseRev === objective.updatedAt ? baseRev + 1 : baseRev, prevRev + 1)
          announcedRev.set(objective.id, nextRev)
          const list = bySpace.get(targetSpaceId) ?? []
          list.push({ kind: 'goal', id: objective.id, rev: nextRev, op: 'put' })
          bySpace.set(targetSpaceId, list)
        }
        for (const [targetSpaceId, patches] of bySpace) {
          workspaceDomain.announce(targetSpaceId, patches)
        }
      }).catch((error: unknown) => {
        if (!(error instanceof ObjectivesClosed)) ctx.logger.error(error)
      })
    })
    yield ctx.provide('objectives', engine)
  }, 'objectives.service')
}
