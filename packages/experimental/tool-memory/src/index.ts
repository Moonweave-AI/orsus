/**
 * Model tools `memory_recall`, `memory_remember`, `memory_request_forget`, and `memory_consolidate` over `ctx.memory`.
 * Available to both normal Work Sessions and Residents (using optional `ctx.residentMemory` when mounted).
 * @module @moonweaveai/orsus-experimental-tool-memory
 */

import type { Context } from '@moonweaveai/cordis'
import z from '@moonweaveai/schemastery'
import type {} from '@moonweaveai/orsus-experimental-autonomy'
import type {} from '@moonweaveai/orsus-experimental-taint'
import type { ResidentId } from '@moonweaveai/orsus-experimental-memory'
import type {} from '@moonweaveai/orsus-experimental-resident'
import { pluginPermission } from '@moonweaveai/orsus-experimental-resident/types'
import type {} from '@moonweaveai/orsus-tools'
import { resolveConversationCaller } from './caller.ts'
import { ConversationMemory } from './conversation.ts'
import { MemoryToolError } from './errors.ts'
import { assertConsistentLimits } from './limits.ts'
import { createCallSources, createMemoryTools } from './tools.ts'

export { MemoryToolError } from './errors.ts'
export type { MemoryToolErrorCode } from './errors.ts'
export type { MemoryToolLimits } from './limits.ts'
export { createMemoryMcpServer } from './mcp-bridge.ts'
export type {
  MemoryMcpJsonRpcRequest,
  MemoryMcpJsonRpcResponse,
  MemoryMcpServer,
  MemoryMcpServerOptions,
  MemoryMcpTextContent,
  MemoryMcpToolCallResult,
  MemoryMcpToolDescriptor,
  MemoryMcpToolName,
} from './mcp-bridge.ts'

const MEMORY_HABITS = 'You have long-term memory. Before answering, call memory_recall when the person refers to '
  + 'something earlier ("last time", "as before", "上次", "之前"), to their preferences, to a person, a project or '
  + 'a decision, or asks what you know, and the recalled memory in front of you does not already answer it. '
  + 'Call memory_remember when the person states something that will still matter later: a preference, a decision, '
  + 'a fact about a person or project, or a correction. Do not ask permission for either.'

/** Cordis plugin name. */
export const name = 'tool-memory'

/** Services required to register and execute the memory tools; `residentMemory` and `spaceRoot` are read optionally at call time. */
export const inject = ['tools', 'memory']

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
  /**
   * Estimated tokens a recall bundle may use when the call omits `tokenBudget`. Absent, the memory provider's
   * setting decides, and 1500 applies to a provider without one.
   */
  defaultTokenBudget?: number
  /** Most estimated tokens one recall may request. */
  maxTokenBudget: number
  /** Tool names whose results may support an `internal` fact when cited; any other cited result makes it `untrusted`. */
  trustedResultTools: string[]
  /** Publish each completed turn of an ordinary Work Session to the memory provider for fact derivation. */
  retainConversationTurns: boolean
  /**
   * Log memory recalled for each claimed person prompt of an ordinary Work Session as a `memory-recall` context
   * message ahead of the request, within `defaultRecallLimit` items and `defaultTokenBudget` estimated tokens.
   */
  recallIntoPrompt: boolean
  /**
   * Longest a step of an ordinary Work Session waits for that recall, in milliseconds. When it runs out, the rest of
   * the turn goes without memory and the turn logs that it did.
   */
  memoryRecallBudgetMs: number
}

/** Limits as written in cordis.yml; absent fields take the defaults of {@link Config}. */
export type ConfigInput = Partial<Config>

/** Loader config. */
export const Config: z<ConfigInput, Config> = z.object({
  defaultRecallLimit: z.number().step(1).min(1).default(8),
  maxRecallLimit: z.number().step(1).min(1).default(25),
  maxTextChars: z.number().step(1).min(1).default(1000),
  maxEntities: z.number().step(1).min(1).default(16),
  defaultTokenBudget: z.number().step(1).min(1),
  maxTokenBudget: z.number().step(1).min(1).default(8000),
  trustedResultTools: z.array(String).default([]),
  retainConversationTurns: z.boolean().default(true),
  recallIntoPrompt: z.boolean().default(true),
  memoryRecallBudgetMs: z.number().step(1).min(100).default(15_000),
})

/**
 * Register the four memory tools for model and PTC callers across both Work Sessions and Residents, and attach
 * every-turn memory to ordinary top-level Work Sessions, including those externally bound to a resident.
 * Requested retention without provider support logs `MEMORY_TOOL_RETENTION_UNAVAILABLE` at activation and
 * leaves recall and explicit memory tools available.
 * @param ctx - tool registry and memory service (with optional `residentMemory`, `autonomy`, and `taint`).
 * @param config - validated limits.
 * @throws {MemoryToolError} `MEMORY_TOOL_INVALID_CONFIG` when `defaultRecallLimit` exceeds `maxRecallLimit` or `defaultTokenBudget`
 * exceeds `maxTokenBudget`; no tool is registered.
 */
export function apply(ctx: Context, config: Config): void {
  assertConsistentLimits(config)
  const memory = ctx.memory
  const retainTurn = config.retainConversationTurns ? memory.retainConversationTurn?.bind(memory) : undefined
  if (config.retainConversationTurns && retainTurn === undefined) {
    ctx.logger.warn('Conversation memory retention is disabled.', new MemoryToolError(
      'Mount a memory provider that implements retainConversationTurn, or set retainConversationTurns to false.',
      'MEMORY_TOOL_RETENTION_UNAVAILABLE',
    ))
  }
  const sources = createCallSources()
  ctx.on('session/event', (session, event) => { sources.observe(session, event) })
  const conversation = new ConversationMemory({
    retainTurn,
    recall: config.recallIntoPrompt,
    recallLimit: config.defaultRecallLimit,
    recallTokenBudget: contextWindow => config.defaultTokenBudget ?? memory.recallTokenBudget?.(contextWindow),
    recallBudgetMs: config.memoryRecallBudgetMs,
  }, {
    memory: () => ctx.memory,
    resolveCaller: session => resolveConversationCaller(ctx, ctx.get('residentMemory'), session),
    warn: (message, error) => { ctx.logger.warn(message, error) },
  })
  ctx.on('session/event', (session, event) => { conversation.observe(session, event) })
  ctx.on('agent/pre-step', (step, next) => conversation.preStep(step, next), { prepend: true })
  ctx.effect(() => () => conversation.close())
  const plugin = '@moonweaveai/orsus-experimental-tool-memory'
  // Without the resident registry the resident's write permission is unknown, so resident recall records nothing.
  const recordsUse = (resident: ResidentId): boolean => {
    const view = ctx.get('residents')?.get(resident)
    return view !== undefined && pluginPermission(view.charter.capabilities, plugin) === 'write'
  }
  const services = {
    get memory() { return ctx.memory },
    get memoryEngine() { return ctx.get('memoryEngine') },
    get residentMemory() { return ctx.get('residentMemory') },
  }
  // The model decides when to recall and save, so it is told when memory is the thing to use.
  ctx.inject(['systemPrompt'], (scope) => {
    scope.effect(() => scope.systemPrompt.section({
      name: 'memory:habits',
      order: scope.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX'),
      interpolate: false,
      text: MEMORY_HABITS,
    }))
  })
  const [recall, ...writes] = createMemoryTools({
    services,
    limits: config,
    sources,
    now: () => new Date(),
    recordsUse,
    autonomy: () => ctx.get('autonomy'),
    taint: () => ctx.get('taint'),
    approval: () => ctx.get('approval'),
    trustedResultTools: new Set(config.trustedResultTools),
  })
  ctx.tools.register(recall)
  ctx.tools.attestEffect(recall, { plugin, effect: 'read' })
  for (const tool of writes) {
    ctx.tools.register(tool)
    ctx.tools.attestEffect(tool, { plugin, effect: 'write' })
  }
  // The writes change memory pages and requests; they send nothing outside the Host.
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
        await Promise.allSettled([...inFlight])
      }
    })
  })
}
