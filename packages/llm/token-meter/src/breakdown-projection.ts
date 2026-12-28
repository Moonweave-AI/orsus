/**
 * Heuristic composition of the current retained surface, independent of route
 * image pricing and provider usage. The state keeps the surviving system
 * prompts in surface order and one running surface total; every other node is
 * priced only as a delta, so state size follows the system prompts, not the
 * message count.
 */

import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { canonicalHeader, deriveEventMessage, isSurfaceEvent, SessionSeq } from '@moonweaveai/orsus-session'
import type { SurfaceEvent } from '@moonweaveai/orsus-session'
import type { ProjectionDefinition } from '@moonweaveai/orsus-session-projection'
// Type-only: the `compaction/*` SessionEventMap merges (shadow-price events).
import type {} from '@moonweaveai/orsus-compaction'
import { attributeMessage, attributeTools } from './context-sources.ts'
import { estimateMessage, estimateToolsTokens } from './estimate.ts'
// Import for the `contextBreakdown` SessionProjectionStateMap key merge.
import type {} from './projection.ts'

declare module '@moonweaveai/orsus-session-projection/types' {
  interface SessionProjectionStateMap {
    contextBreakdown: ContextBreakdownState
  }
}

const tokenCount = z.number().int().nonnegative()
const sessionSeq = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).transform(SessionSeq)

const entrySchema = z.object({ name: z.string(), tokens: tokenCount }).strict()

const detailSchema = z.object({
  mcpTools: z.array(entrySchema),
  deferredMcpTools: z.array(entrySchema),
  deferredSystemTokens: tokenCount,
  skills: z.array(entrySchema),
  memory: z.array(entrySchema),
  skillsTokens: tokenCount,
  memoryTokens: tokenCount,
  compactedAt: z.number().nullable(),
  compactAt: z.number().int().positive().nullable(),
}).strict()

/** One surviving skill or instruction-file message and what it names. */
const sourceNodeSchema = z.object({
  seq: sessionSeq,
  kind: z.enum(['skills', 'memory']),
  tokens: tokenCount,
  entries: z.array(entrySchema),
}).strict()
type SourceNode = z.infer<typeof sourceNodeSchema>

const breakdownSchema = z.object({
  systemTokens: tokenCount,
  toolsTokens: tokenCount,
  messageTokens: tokenCount,
  filesTokens: tokenCount,
  /** Absent while nothing has been attributed, compacted, or chosen. */
  detail: detailSchema.optional(),
}).strict()

/** One surviving `system/message` node and its heuristic price. */
const systemNodeSchema = z.object({
  seq: sessionSeq,
  tokens: tokenCount,
}).strict()

/**
 * Shadow price armed by the `compaction/summary` or `compaction/prune` event
 * immediately before a replacement: the replaced range, its heuristic price,
 * and the surviving system prompts inside it.
 */
const claimSchema = z.object({
  start: sessionSeq,
  end: sessionSeq,
  tokens: tokenCount,
  systemSeqs: z.array(sessionSeq),
  sourceSeqs: z.array(sessionSeq),
}).strict()

/** Plain-JSON checkpoint: surviving system prompts in surface order, the surface total, and an armed claim. */
const contextBreakdownStateSchema = z.object({
  systems: z.array(systemNodeSchema),
  surfaceTokens: tokenCount,
  fileTokens: tokenCount,
  claim: claimSchema.optional(),
  sources: z.array(sourceNodeSchema),
  breakdown: breakdownSchema,
}).strict()
type ContextBreakdownState = z.infer<typeof contextBreakdownStateSchema>
type SystemNode = ContextBreakdownState['systems'][number]
type BreakdownClaim = z.infer<typeof claimSchema>

/** The system prompts and surface total after one surface event. */
interface SurfaceTotals {
  readonly systems: SystemNode[]
  readonly surfaceTokens: number
  readonly fileTokens: number
}

/**
 * Place one surface event's priced node.
 * @param state - state before the event, without its armed claim.
 * @param claim - shadow price armed by the immediately preceding event, if any.
 * @param event - the surface event.
 * @param tokens - the event message's heuristic price.
 * @returns the system prompts and surface total after the event.
 * @throws when a metered replacement names another range than its claim, or
 *   puts a system message in place of a metered range.
 */
function placeSurfaceEvent(
  state: ContextBreakdownState,
  claim: BreakdownClaim | undefined,
  event: SurfaceEvent,
  tokens: number,
): SurfaceTotals {
  const op = event.surfaceOp
  const node: SystemNode = { seq: event.seq, tokens }
  const isSystem = event.type === 'system/message'
  if (op === 'append') {
    const isFileRead = event.type === 'tool/result' && event.data.effectKind === 'read'
    return {
      systems: isSystem ? [...state.systems, node] : state.systems,
      surfaceTokens: state.surfaceTokens + tokens,
      fileTokens: state.fileTokens + (isFileRead ? tokens : 0),
    }
  }
  if (claim !== undefined) {
    if (claim.start !== op.startSeq || claim.end !== op.endSeq) {
      throw new Error(
        `context breakdown: replace at seq ${event.seq} over range ${op.startSeq}-${op.endSeq} has no adjacent shadow price`
        + ` (armed claim covers ${claim.start}-${claim.end})`,
      )
    }
    if (isSystem) {
      throw new Error(
        `context breakdown: replace at seq ${event.seq} puts a system message in place of a metered range;`
        + ' its order among the surviving system prompts is unknown',
      )
    }
    const shadowed = new Set<number>(claim.systemSeqs)
    // The shadow price does not split by kind, so the replaced range takes its share of file tokens pro rata.
    const replacedShare = Math.min(1, claim.tokens / Math.max(1, state.surfaceTokens))
    return {
      systems: state.systems.filter(system => !shadowed.has(system.seq)),
      surfaceTokens: state.surfaceTokens + tokens - claim.tokens,
      fileTokens: state.fileTokens - Math.round(state.fileTokens * replacedShare),
    }
  }
  const index = op.startSeq === op.endSeq ? state.systems.findIndex(system => system.seq === op.startSeq) : -1
  const replaced = state.systems[index]
  if (replaced === undefined) {
    // Bounded state cannot price an unmetered non-system range, so it folds at
    // zero delta; current producers meter every such replacement.
    return { systems: state.systems, surfaceTokens: state.surfaceTokens, fileTokens: state.fileTokens }
  }
  return {
    systems: isSystem ? state.systems.with(index, node) : state.systems.toSpliced(index, 1),
    surfaceTokens: state.surfaceTokens + tokens - replaced.tokens,
    fileTokens: state.fileTokens,
  }
}

type Detail = z.infer<typeof detailSchema>

const NO_DETAIL: Detail = {
  mcpTools: [], deferredMcpTools: [], deferredSystemTokens: 0, skills: [], memory: [],
  skillsTokens: 0, memoryTokens: 0, compactedAt: null, compactAt: null,
}

/** Replace some detail figures, keeping the other figures. */
function withDetail(
  breakdown: ContextBreakdownState['breakdown'],
  changed: Partial<Detail>,
): ContextBreakdownState['breakdown'] {
  const { detail: previous = NO_DETAIL, ...totals } = breakdown
  const detail = { ...previous, ...changed }
  return isDeepStrictEqual(detail, NO_DETAIL) ? totals : { ...totals, detail }
}

/** Drop the source messages one surface event replaced, then add its own. */
function placeSource(
  sources: SourceNode[],
  claim: BreakdownClaim | undefined,
  event: SurfaceEvent,
  node: SourceNode | undefined,
): SourceNode[] {
  const op = event.surfaceOp
  const removed = new Set<number>(op === 'append' ? [] : claim?.sourceSeqs ?? [op.startSeq])
  const kept = sources.some(source => removed.has(source.seq))
    ? sources.filter(source => !removed.has(source.seq))
    : sources
  return node === undefined ? kept : [...kept, node]
}

/** Publish the per-source shares of the surviving source messages. */
function withSources(state: ContextBreakdownState, sources: SourceNode[]): ContextBreakdownState {
  if (sources === state.sources) return state
  const share = (kind: SourceNode['kind']): { tokens: number; entries: SourceNode['entries'] } => {
    const byName = new Map<string, number>()
    let tokens = 0
    for (const source of sources) {
      if (source.kind !== kind) continue
      tokens += source.tokens
      for (const entry of source.entries) byName.set(entry.name, (byName.get(entry.name) ?? 0) + entry.tokens)
    }
    return { tokens, entries: [...byName].map(([name, entryTokens]) => ({ name, tokens: entryTokens })) }
  }
  const skills = share('skills')
  const memory = share('memory')
  return {
    ...state,
    sources,
    breakdown: withDetail(state.breakdown, {
      skills: skills.entries, skillsTokens: skills.tokens, memory: memory.entries, memoryTokens: memory.tokens,
    }),
  }
}

/** Publish totals, keeping the previous breakdown object when its figures are unchanged. */
function withTotals(state: ContextBreakdownState, totals: SurfaceTotals): ContextBreakdownState {
  const surfaceTokens = Math.max(0, totals.surfaceTokens)
  const systemTokens = totals.systems.findLast(system => system.tokens > 0)?.tokens ?? 0
  const messageTokens = Math.max(0, surfaceTokens - systemTokens)
  const filesTokens = Math.min(totals.fileTokens, messageTokens)
  const breakdown = systemTokens === state.breakdown.systemTokens && messageTokens === state.breakdown.messageTokens
    && filesTokens === state.breakdown.filesTokens
    ? state.breakdown
    : { ...state.breakdown, systemTokens, messageTokens, filesTokens }
  return { ...state, systems: totals.systems, surfaceTokens, fileTokens: totals.fileTokens, breakdown }
}

/** Drop an armed claim; the state is returned unchanged when none is armed. */
function withoutClaim(state: ContextBreakdownState): ContextBreakdownState {
  if (state.claim === undefined) return state
  const { claim: _expired, ...unclaimed } = state
  return unclaimed
}

/**
 * Context composition with the last nonempty surviving system in surface
 * order classified as system tokens; all other visible prices are messages.
 * Results of tool calls attested `read` also count as file tokens, a subset of
 * the message tokens; a compaction removes its pro-rata share of them.
 * Appends add their price; a replacement subtracts the shadow price of the
 * adjacent `compaction/summary` or `compaction/prune` event, whose
 * `shadowedSeqs` also name the system prompts it removes, and a system-prompt
 * rewrite subtracts the retained price of the system node it replaces. Tools
 * are priced from the latest request header. No route pricing applies.
 */
export const contextBreakdownProjectionDefinition = {
  key: 'contextBreakdown',
  stateVersion: 9,
  stateSchema: contextBreakdownStateSchema,
  init: (): ContextBreakdownState => ({
    systems: [],
    surfaceTokens: 0,
    fileTokens: 0,
    sources: [],
    breakdown: { systemTokens: 0, toolsTokens: 0, messageTokens: 0, filesTokens: 0 },
  }),
  apply: (state, event) => {
    if (event.type === 'compaction/summary' || event.type === 'compaction/prune') {
      const shadowed = new Set<number>(event.data.shadowedSeqs)
      return {
        ...state,
        ...event.type === 'compaction/summary'
          ? { breakdown: withDetail(state.breakdown, { compactedAt: event.time }) }
          : {},
        claim: {
          start: SessionSeq(event.data.shadowedRange.start),
          end: SessionSeq(event.data.shadowedRange.end),
          tokens: event.data.shadowedTokenCount,
          systemSeqs: state.systems.filter(system => shadowed.has(system.seq)).map(system => system.seq),
          sourceSeqs: state.sources.filter(source => shadowed.has(source.seq)).map(source => source.seq),
        },
      }
    }
    // A claim prices only the event immediately after its metering event.
    const unclaimed = withoutClaim(state)
    if (event.type === 'compaction/threshold') {
      return { ...unclaimed, breakdown: withDetail(unclaimed.breakdown, { compactAt: event.data.tokens }) }
    }
    if (event.type === 'request/header') {
      const header = canonicalHeader(event.data.header)
      const toolsTokens = estimateToolsTokens(header)
      const tools = attributeTools(header)
      const detail = unclaimed.breakdown.detail ?? NO_DETAIL
      const unchanged = toolsTokens === unclaimed.breakdown.toolsTokens
        && isDeepStrictEqual(tools, {
          mcpTools: detail.mcpTools,
          deferredMcpTools: detail.deferredMcpTools,
          deferredSystemTokens: detail.deferredSystemTokens,
        })
      return unchanged
        ? unclaimed
        : { ...unclaimed, breakdown: { ...withDetail(unclaimed.breakdown, tools), toolsTokens } }
    }
    if (!isSurfaceEvent(event)) return unclaimed
    const message = deriveEventMessage(event)
    const tokens = message === null ? 0 : estimateMessage(message)
    const placed = withTotals(unclaimed, placeSurfaceEvent(unclaimed, state.claim, event, tokens))
    const attributed = message === null ? undefined : attributeMessage(message)
    return withSources(placed, placeSource(
      placed.sources, state.claim, event,
      attributed === undefined ? undefined : { seq: event.seq, ...attributed, tokens: Math.min(tokens, attributed.tokens ?? tokens) },
    ))
  },
  wire: {
    viewSchema: breakdownSchema,
    view: state => state.breakdown,
  },
} satisfies ProjectionDefinition<'contextBreakdown', ContextBreakdownState>
