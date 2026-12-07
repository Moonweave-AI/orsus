/**
 * Model tools `memory_recall` (a compiled bundle), `memory_remember`, and `memory_request_forget` over a resident's `ctx.memory`. The
 * resident package supplies the caller's identity and the forget-request ledger through `ctx.residentMemory`.
 * @module @moonweaveai/cantilune-experimental-tool-memory
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/cantilune-experimental-autonomy'
import type {} from '@moonweaveai/cantilune-experimental-taint'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-memory'
import type {} from '@moonweaveai/cantilune-experimental-resident'
import { pluginPermission } from '@moonweaveai/cantilune-experimental-resident/types'
import type {} from '@moonweaveai/cantilune-tools'
import { assertConsistentLimits } from './limits.ts'
import { createCallSources, createMemoryTools } from './tools.ts'

export { MemoryToolError } from './errors.ts'
export type { MemoryToolErrorCode } from './errors.ts'
export type { MemoryToolLimits } from './limits.ts'

/** Cordis plugin name. */
export const name = 'tool-memory'

/** Services required to register and execute the tools. */
export const inject = ['tools', 'memory', 'residentMemory']

/** Bounds on tool arguments and results. */
export interface Config {
  /** Facts a recall returns when the call omits `limit`. */
  defaultRecallLimit: number
  /** Most facts one recall may request. */
  maxRecallLimit: number
  /** Longest query, statement, reason, or entity name, in UTF-16 code units. */
  maxTextChars: number
  /** Most entities one remembered fact may name. */
  maxEntities: number
  /** Estimated tokens a recall bundle may use when the call omits `tokenBudget`. */
  defaultTokenBudget: number
  /** Most estimated tokens one recall may request. */
  maxTokenBudget: number
  /** Tool names whose results may support an `internal` fact when cited; any other cited result makes it `untrusted`. */
  trustedResultTools: string[]
}

/** Limits as written in cordis.yml; absent fields take the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Loader config. */
export const Config: z<ConfigInput, Config> = z.object({
  defaultRecallLimit: z.number().step(1).min(1).default(8),
  maxRecallLimit: z.number().step(1).min(1).default(25),
  maxTextChars: z.number().step(1).min(1).default(1000),
  maxEntities: z.number().step(1).min(1).default(16),
  defaultTokenBudget: z.number().step(1).min(1).default(1500),
  maxTokenBudget: z.number().step(1).min(1).default(8000),
  trustedResultTools: z.array(String).default([]),
})

/**
 * Register the three memory tools for model and PTC callers.
 * @param ctx - tool registry, memory service, and resident link.
 * @param config - validated limits.
 * @throws {MemoryToolError} `MEMORY_TOOL_INVALID_CONFIG` when `defaultRecallLimit` exceeds `maxRecallLimit` or `defaultTokenBudget`
 * exceeds `maxTokenBudget`; no tool is registered.
 */
export function apply(ctx: Context, config: Config): void {
  assertConsistentLimits(config)
  const sources = createCallSources()
  ctx.on('session/event', (session, event) => { sources.observe(session, event) })
  const plugin = '@moonweaveai/cantilune-experimental-tool-memory'
  // Without the resident registry the permission is unknown, so a recall records nothing.
  const recordsUse = (resident: ResidentId): boolean => {
    const view = ctx.get('residents')?.get(resident)
    return view !== undefined && pluginPermission(view.charter.capabilities, plugin) === 'write'
  }
  const [recall, ...writes] = createMemoryTools({
    services: ctx,
    limits: config,
    sources,
    now: () => new Date(),
    recordsUse,
    autonomy: () => ctx.get('autonomy'),
    taint: () => ctx.get('taint'),
    trustedResultTools: new Set(config.trustedResultTools),
  })
  ctx.tools.register(recall)
  ctx.tools.attestEffect(recall, { plugin, effect: 'read' })
  for (const tool of writes) {
    ctx.tools.register(tool)
    ctx.tools.attestEffect(tool, { plugin, effect: 'write' })
  }
  // The writes change the resident's own memory pages and requests; they send nothing outside the Host.
  ctx.inject(['autonomy'], (scope) => {
    for (const tool of writes) scope.effect(() => scope.autonomy.declare(tool.name, 'write-domain'))
    // A human approval of a confirmation item raises the named fact to `verified`.
    scope.effect(() => {
      const inFlight = new Set<Promise<unknown>>()
      const unregister = scope.autonomy.registerMemoryConfirmation(({ residentId, fact, at }) => {
        const work = ctx.memory.confirmFact(residentId, fact, at)
        inFlight.add(work)
        return work.then(() => undefined).finally(() => { inFlight.delete(work) })
      })
      return async () => {
        unregister()
        // Memory stays mounted until every confirmation that already started has settled.
        await Promise.allSettled([...inFlight])
      }
    })
  })
}
