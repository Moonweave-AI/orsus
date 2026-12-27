/**
 * Durable, Space-partitioned full-lifecycle Swarm history index backed by `storage-domain` SQLite
 * and a scalable LOD time-window + cursor-paginated timeline query API (`querySwarmTimeline`).
 * @module @moonweaveai/orsus-experimental-workspace-comms/swarm-history
 */

import type { SessionEvent } from '@moonweaveai/orsus-session/types'
import { z } from 'zod'
import { defineDomain, domainTable, scopedTable, scopedTxTable, type Domain } from '@moonweaveai/orsus-storage-domain'
import type { BusEnvelope } from '@moonweaveai/orsus-experimental-agent-bus'
import {
  EntityId,
  schemaKit,
  type ActionDefinition,
  type CollabWaveSnapshot,
  type InferObject,
  type WorkspaceDomainService,
  type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { plain, refuse } from './core.ts'
import { stepStateFields } from './wave-planner.ts'
import type { SwarmTimelineBucket, SwarmTimelinePage } from './types.ts'

export type { SwarmTimelineBucket } from './types.ts'

const MAX_HISTOGRAM_BUCKETS = 500
const DEFAULT_HISTOGRAM_BUCKETS = 120
const DEFAULT_PAGE_LIMIT = 200
const MAX_PAGE_LIMIT = 2000

const actorRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), principal: z.string().min(1) }),
  z.object({ kind: z.literal('agent'), resident: z.string().min(1) }),
])

const collabHumanDecisionSchema = z.object({
  verdict: z.enum(['confirm', 'revise', 'abort']),
  by: z.string().min(1),
  at: z.number().int().nonnegative(),
  note: z.string().optional(),
})

const workNodeStatusSchema = z.enum(['todo', 'running', 'input-required', 'verifying', 'done', 'stopped', 'failed'])
const collabThreadKindSchema = z.enum(['group', 'dm', 'session', 'task', 'goal'])
const collabWaveModeSchema = z.enum(['direct-single', 'parallel-split', 'mixed-human-agent-dag'])
const collabSynthesisModeSchema = z.enum(['per-member', 'coordinator-synthesis'])

const collabStepSchema = z.object({
  stepId: z.string().min(1),
  title: z.string(),
  assignee: actorRefSchema,
  assigneeName: z.string().optional(),
  objective: z.string(),
  dependsOn: z.array(z.string()),
  writeScopes: z.array(z.string()).optional(),
  humanPrompt: z.string().optional(),
  expectedArtifact: z.string().optional(),
  status: workNodeStatusSchema,
  startedAt: z.number().nonnegative().optional(),
  endedAt: z.number().nonnegative().optional(),
  sessionId: z.string().optional(),
  humanDecision: collabHumanDecisionSchema.optional(),
  resultSummary: z.string().optional(),
})

const collabSnapshotSchema = z.object({
  waveId: z.string().min(1),
  spaceId: z.string().min(1),
  threadId: z.string().min(1),
  sourceKind: collabThreadKindSchema,
  sourceId: z.string().min(1),
  sourceLabel: z.string(),
  mode: collabWaveModeSchema,
  coordinatorAgentId: z.string(),
  summary: z.string(),
  synthesisMode: collabSynthesisModeSchema,
  status: workNodeStatusSchema,
  steps: z.array(collabStepSchema),
  createdAt: z.number().nonnegative(),
  updatedAt: z.number().nonnegative(),
})

/** Durable Space-scoped wave record covering collaboration waves, Agent Teams waves, and Harness fan-out groups. */
export const swarmWaveRecordSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  source: z.enum(['collab', 'team', 'harness']),
  label: z.string(),
  status: z.string().min(1),
  startedAt: z.number().nonnegative(),
  endedAt: z.number().nonnegative().optional(),
  updatedAt: z.number().nonnegative(),
  sessionId: z.string().optional(),
  teamId: z.string().optional(),
  threadId: z.string().optional(),
  sourceKind: collabThreadKindSchema.optional(),
  sourceId: z.string().optional(),
  sourceLabel: z.string().optional(),
  mode: z.string().optional(),
  coordinatorAgentId: z.string().optional(),
  summary: z.string().optional(),
  taskIds: z.array(z.string()).optional(),
  memberNames: z.array(z.string()).optional(),
  collabSnapshot: collabSnapshotSchema.optional(),
})

/** Stored value of {@link swarmWaveRecordSchema}. */
export type SwarmWaveRecord = z.infer<typeof swarmWaveRecordSchema>

/** Durable Space-scoped execution span record across collab steps, team traces, bus envelopes, work runs, and harness runs. */
export const swarmSpanRecordSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  source: z.enum(['collab', 'team', 'bus', 'work-run', 'harness']),
  waveId: z.string().optional(),
  parentSpanId: z.string().optional(),
  sessionId: z.string().optional(),
  teamId: z.string().optional(),
  agentId: z.string(),
  agentName: z.string(),
  kind: z.enum(['orchestrator', 'worker', 'tool', 'handoff', 'synthesis', 'human', 'bus', 'run', 'insight']),
  label: z.string(),
  startMs: z.number().nonnegative(),
  endMs: z.number().nonnegative().optional(),
  durationMs: z.number().nonnegative().optional(),
  tokenIn: z.number().nonnegative(),
  tokenOut: z.number().nonnegative(),
  status: z.enum(['running', 'ok', 'error', 'waiting', 'stopped']),
  depth: z.number().int().nonnegative(),
})

/** Stored value of {@link swarmSpanRecordSchema}. */
export type SwarmSpanRecord = z.infer<typeof swarmSpanRecordSchema>

/** Durable Space-scoped handoff record between agents or humans. */
export const swarmHandoffRecordSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  source: z.enum(['team', 'bus', 'collab']),
  sessionId: z.string().optional(),
  teamId: z.string().optional(),
  fromAgent: z.string(),
  toAgent: z.string(),
  timestamp: z.number().nonnegative(),
  objective: z.string(),
  taskId: z.string().optional(),
  threadId: z.string().optional(),
  hop: z.number().int().nonnegative().optional(),
  tokenBudget: z.number().nonnegative().optional(),
  compressionRatio: z.number().nonnegative().optional(),
  artifactPaths: z.array(z.string()).optional(),
})

/** Stored value of {@link swarmHandoffRecordSchema}. */
export type SwarmHandoffRecord = z.infer<typeof swarmHandoffRecordSchema>

/** Durable Space-scoped agent state-machine transition record. */
export const swarmStateTransitionRecordSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  source: z.enum(['team', 'collab', 'harness']),
  sessionId: z.string().optional(),
  teamId: z.string().optional(),
  agentName: z.string(),
  from: z.string(),
  to: z.string(),
  timestamp: z.number().nonnegative(),
  reason: z.string().optional(),
})

/** Stored value of {@link swarmStateTransitionRecordSchema}. */
export type SwarmStateTransitionRecord = z.infer<typeof swarmStateTransitionRecordSchema>

/** Durable Space-scoped task lifecycle snapshot recorded from `team/task` events. */
export const swarmTaskEventRecordSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  source: z.enum(['team', 'work']),
  sessionId: z.string().optional(),
  teamId: z.string().optional(),
  taskId: z.string().min(1),
  revision: z.number().int().nonnegative(),
  subject: z.string(),
  status: z.string().min(1),
  ownerId: z.string().optional(),
  blockedBy: z.array(z.string()).optional(),
  writeScopes: z.array(z.string()).optional(),
  timestamp: z.number().nonnegative(),
})

/** Stored value of {@link swarmTaskEventRecordSchema}. */
export type SwarmTaskEventRecord = z.infer<typeof swarmTaskEventRecordSchema>

/** Space-partitioned storage-domain specification for durable full-lifecycle Swarm telemetry history. */
export const swarmHistoryDomainSpec = defineDomain({
  name: 'swarm_history',
  version: 1,
  tables: {
    wave: domainTable(swarmWaveRecordSchema),
    span: domainTable(swarmSpanRecordSchema),
    handoff: domainTable(swarmHandoffRecordSchema),
    state_transition: domainTable(swarmStateTransitionRecordSchema),
    task_event: domainTable(swarmTaskEventRecordSchema),
  },
})

/** Supported `agent-team` session event discriminants ingested into {@link SwarmHistoryStore}. */
export type SwarmTeamEventType = 'team/wave' | 'team/span' | 'team/handoff' | 'team/state' | 'team/task' | 'team/insight'

/** Field of a team session event that holds the recorded entity. */
const TEAM_EVENT_FIELD: Readonly<Record<SwarmTeamEventType, string>> = {
  'team/wave': 'wave',
  'team/span': 'span',
  'team/handoff': 'handoff',
  'team/state': 'transition',
  'team/task': 'task',
  'team/insight': 'insight',
}

/** Structured `agent-team` event payload pushed into {@link SwarmHistoryService.recordTeamEvent}. */
export interface SwarmTeamEventInput {
  readonly spaceId: string
  readonly sessionId: string
  readonly teamId?: string | undefined
  readonly type: SwarmTeamEventType
  readonly data: unknown
  readonly timestamp?: number | undefined
}

/** Structural Harness fleet run snapshot ingested into {@link SwarmHistoryService.recordHarnessRun}. */
export interface SwarmHarnessRunInput {
  readonly runId: string
  readonly fanOutId?: string | undefined
  readonly harnessId: string
  readonly family?: string | undefined
  readonly label: string
  readonly prompt?: string | undefined
  readonly status: string
  readonly createdAt: number
  readonly startedAt?: number | undefined
  readonly endedAt?: number | undefined
  readonly cwd?: string | undefined
  readonly sessionId?: string | undefined
  readonly teamId?: string | undefined
  readonly telemetry?: {
    readonly inputTokens?: number | undefined
    readonly outputTokens?: number | undefined
    readonly totalTokens?: number | undefined
    readonly durationMs?: number | undefined
  } | undefined
}

/** One persisted `workspace_comms` session row fed into {@link SwarmHistoryStore.backfillFromRecords}. */
export interface SwarmBackfillCommsSession {
  readonly id: string
  readonly spaceId: string
  readonly title: string
  readonly agent: string
  readonly sessionId?: string | undefined
  readonly created: number
  readonly closedAt?: number | undefined
  readonly teamId?: string | undefined
}

/** One persisted `chat_message` row carrying agent execution runs or trace steps for startup backfill. */
export interface SwarmBackfillChatMessage {
  readonly id: string
  readonly channelId: string
  readonly spaceId?: string | undefined
  readonly authorId?: string | undefined
  readonly authorKind?: 'human' | 'agent' | undefined
  readonly content: string
  readonly createdAt: number
  readonly runs?: readonly { readonly resident: string; readonly sessionId: string; readonly via?: string }[] | undefined
  readonly traceSteps?: readonly {
    readonly tool: string
    readonly summary?: string | undefined
    readonly durationMs?: number | undefined
    readonly workSessionId?: string | undefined
    readonly status?: 'done' | 'error' | undefined
  }[] | undefined
}

/** One persisted `session_projcache` session checkpoint row fed into {@link SwarmHistoryStore.backfillFromRecords}. */
export interface SwarmBackfillProjCacheSession {
  readonly sessionId: string
  readonly spaceId?: string | undefined
  readonly cwd?: string | undefined
  readonly createdAt?: number | undefined
  readonly title?: string | undefined
  readonly agentTeam?: unknown
  readonly subagents?: unknown
}

/** Structural view of a delivered agent-bus envelope ingested into Swarm history. */
export interface SwarmBusEnvelopeInput {
  readonly id: string
  readonly threadId: string
  readonly from: { readonly kind: 'agent'; readonly resident: string } | { readonly kind: 'human'; readonly principal: string }
  readonly to:
    | { readonly kind: 'agent'; readonly resident: string }
    | { readonly kind: 'human'; readonly principal: string }
    | { readonly kind: 'circle'; readonly id: string }
  readonly act: string
  readonly content: string
  readonly hop: number
  readonly createdAt: number
  readonly delivery: {
    readonly receipts: readonly { readonly state: string }[]
    readonly charges: readonly { readonly tokens: number }[]
  }
}

/** Input sources for idempotent startup backfill via {@link SwarmHistoryStore.backfillFromRecords}. */
export interface SwarmBackfillSources {
  readonly projcacheSessions?: Iterable<SwarmBackfillProjCacheSession> | undefined
  readonly commsSessions?: Iterable<SwarmBackfillCommsSession> | undefined
  readonly chatMessages?: Iterable<SwarmBackfillChatMessage> | undefined
  readonly busEnvelopes?: Iterable<{
    readonly spaceId?: string | undefined
    readonly envelope: BusEnvelope | SwarmBusEnvelopeInput
  }> | undefined
  readonly workRuns?: Iterable<{ readonly spaceId: string; readonly entity: WorkspaceEntity }> | undefined
  readonly resolveName?: ((id: string) => string) | undefined
  readonly resolveSpaceId?: ((hint: {
    readonly sessionId?: string | undefined
    readonly cwd?: string | undefined
    readonly agentId?: string | undefined
    readonly channelId?: string | undefined
  }) => string | undefined) | undefined
}

/** Minimal synchronous read-only SQLite interface compatible with Node's `DatabaseSync`. */
export interface SqliteReadOnlyFace {
  prepare(sql: string): { all(...params: readonly (string | number | null)[]): readonly Record<string, unknown>[] }
}

/** Counts of newly indexed records produced by one idempotent backfill pass. */
export interface SwarmBackfillStats {
  readonly wavesAdded: number
  readonly spansAdded: number
  readonly handoffsAdded: number
  readonly transitionsAdded: number
  readonly tasksAdded: number
}

/** Input query for {@link SwarmHistoryService.querySwarmTimeline} and the `querySwarmTimeline` workspace action. */
export interface SwarmTimelineQuery {
  readonly spaceId: string
  readonly sessionId?: string | undefined
  readonly teamId?: string | undefined
  readonly fromMs?: number | undefined
  readonly toMs?: number | undefined
  readonly bucketMs?: number | undefined
  readonly limit?: number | undefined
  readonly cursor?: string | undefined
  /** Which end of the window the first page holds, `oldest` by default. Items inside a page are always oldest first. */
  readonly order?: 'oldest' | 'newest' | undefined
}

/** Result returned by {@link SwarmHistoryService.querySwarmTimeline}. */
export type SwarmTimelineResult = SwarmTimelinePage<
  SwarmWaveRecord,
  SwarmSpanRecord,
  SwarmHandoffRecord,
  SwarmStateTransitionRecord,
  SwarmTaskEventRecord
>

/** Service interface provided on `ctx.swarmHistory` for durable Swarm telemetry indexing and LOD queries. */
export interface SwarmHistoryService {
  /**
   * Durably record or update a mixed human-agent collaboration wave and its step spans/handoffs.
   * Completed waves are retained permanently in durable history.
   * @param wave - collaboration wave snapshot.
   */
  recordCollabWave(wave: CollabWaveSnapshot): void
  /**
   * Durably record one `agent-team` session event (`team/wave`, `team/span`, `team/handoff`, `team/state`, `team/task`, `team/insight`).
   * @param input - space-scoped team event envelope.
   */
  recordTeamEvent(input: SwarmTeamEventInput): void
  /**
   * Durably record one `HarnessScheduler` fleet run (and its fan-out group wave when applicable).
   * @param spaceId - owning Space id.
   * @param run - normalized harness run snapshot.
   */
  recordHarnessRun(spaceId: string, run: SwarmHarnessRunInput): void
  /**
   * Durably record one `agent-bus` envelope as a handoff and bus span.
   * @param spaceId - owning Space id.
   * @param envelope - delivered bus envelope.
   * @param resolveName - optional person name resolver.
   */
  recordBusEnvelope(spaceId: string, envelope: BusEnvelope | SwarmBusEnvelopeInput, resolveName?: (id: string) => string): void
  /**
   * Record one workspace `run` entity as a span.
   * @param spaceId - owning Space id.
   * @param entity - the run's entity.
   * @param observedAt - time of this change, used as the end of a run that ended without recording one.
   * @returns when the run ended, only for the record that ends it.
   */
  recordWorkRun(spaceId: string, entity: WorkspaceEntity, observedAt?: number): number | undefined
  /**
   * Idempotently backfill historical records from existing session projection caches, comms sessions,
   * chat message runs, bus envelopes, and workspace work runs without duplicating already-indexed entries.
   * @param sources - structured historical records and resolvers.
   * @returns counts of newly added records per table.
   */
  backfillFromRecords(sources: SwarmBackfillSources): SwarmBackfillStats
  /**
   * List durable collaboration wave snapshots in reverse chronological order.
   * @param spaceId - optional Space filter; omits foreign Spaces when provided.
   * @returns stored collaboration wave snapshots.
   */
  listCollabWaves(spaceId?: string): CollabWaveSnapshot[]
  /**
   * Query historical bounds, downsampled LOD activity histogram buckets, and cursor-paginated
   * Swarm waves/spans/handoffs/transitions within `[fromMs, toMs]` for one Space.
   * @param query - time-window and pagination query parameters.
   * @returns bounded, downsampled, paginated timeline payload.
   */
  querySwarmTimeline(query: SwarmTimelineQuery): SwarmTimelineResult
  /**
   * Flush all pending batched durable writes to the backing storage domain.
   * @returns after every prior recorded item has been committed.
   */
  flush(): Promise<void>
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Durable full-lifecycle Swarm telemetry history store provided by `workspace-comms`. */
    swarmHistory: SwarmHistoryService
  }
}

interface SpacePartition {
  readonly waves: Map<string, SwarmWaveRecord>
  readonly spans: Map<string, SwarmSpanRecord>
  readonly handoffs: Map<string, SwarmHandoffRecord>
  readonly stateTransitions: Map<string, SwarmStateTransitionRecord>
  readonly taskEvents: Map<string, SwarmTaskEventRecord>
  readonly lastStepStatus: Map<string, string>
  sortedWaves: SwarmWaveRecord[] | null
  sortedSpans: SwarmSpanRecord[] | null
  sortedHandoffs: SwarmHandoffRecord[] | null
  sortedTransitions: SwarmStateTransitionRecord[] | null
  sortedTasks: SwarmTaskEventRecord[] | null
  earliestMs: number | null
  latestMs: number | null
  maxSpanDurationMs: number
  maxWaveDurationMs: number
}

function emptyPartition(): SpacePartition {
  return {
    waves: new Map(),
    spans: new Map(),
    handoffs: new Map(),
    stateTransitions: new Map(),
    taskEvents: new Map(),
    lastStepStatus: new Map(),
    sortedWaves: null,
    sortedSpans: null,
    sortedHandoffs: null,
    sortedTransitions: null,
    sortedTasks: null,
    earliestMs: null,
    latestMs: null,
    maxSpanDurationMs: 0,
    maxWaveDurationMs: 0,
  }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function readOptionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' ? value : undefined
}

function readFiniteNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function readStringArray(record: Record<string, unknown>, key: string): string[] | undefined {
  const value = record[key]
  if (!Array.isArray(value)) return undefined
  return value.filter((item): item is string => typeof item === 'string')
}

function isTerminalWaveStatus(status: string): boolean {
  return status === 'done' || status === 'completed' || status === 'failed' || status === 'stopped'
}

function lastStepEnd(wave: CollabWaveSnapshot): number | undefined {
  const ends = wave.steps.flatMap(step => step.endedAt === undefined ? [] : [step.endedAt])
  return ends.length === 0 ? undefined : Math.max(...ends)
}

function mapStepStatusToSpanStatus(status: string): SwarmSpanRecord['status'] {
  switch (status) {
    case 'completed':
    case 'ok':
    case 'done':
      return 'ok'
    case 'failed':
    case 'error':
      return 'error'
    case 'input-required':
    case 'waiting':
      return 'waiting'
    case 'stopped':
    case 'canceled':
    case 'cancelled':
      return 'stopped'
    default:
      return 'running'
  }
}

function mapTeamSpanKind(kind: string | undefined): SwarmSpanRecord['kind'] {
  switch (kind) {
    case 'orchestrator':
    case 'worker':
    case 'tool':
    case 'handoff':
    case 'synthesis':
    case 'human':
    case 'bus':
    case 'run':
    case 'insight':
      return kind
    default:
      return 'worker'
  }
}

interface CursorPoint {
  readonly ms: number
  readonly id: string
}

type TableCursorSlot = CursorPoint | 'done'

interface MultiTableCursor {
  readonly w?: TableCursorSlot
  readonly s?: TableCursorSlot
  readonly h?: TableCursorSlot
  readonly t?: TableCursorSlot
  readonly k?: TableCursorSlot
}

function compareByTimeAndId(aMs: number, aId: string, bMs: number, bId: string): number {
  if (aMs !== bMs) return aMs - bMs
  return aId < bId ? -1 : aId > bId ? 1 : 0
}

function lowerBound<T>(items: readonly T[], targetMs: number, timeOf: (item: T) => number): number {
  let lo = 0
  let hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const item = items[mid]
    if (item !== undefined && timeOf(item) < targetMs) lo = mid + 1
    else hi = mid
  }
  return lo
}

function isCursorPoint(value: unknown): value is CursorPoint {
  return isObjectRecord(value)
    && typeof value['ms'] === 'number'
    && Number.isFinite(value['ms'])
    && value['ms'] >= 0
    && typeof value['id'] === 'string'
    && value['id'].length > 0
}

function parseTableCursorSlot(value: unknown): TableCursorSlot | undefined {
  if (value === 'done') return 'done'
  return isCursorPoint(value) ? { ms: value.ms, id: value.id } : undefined
}

function encodeMultiCursor(cursor: MultiTableCursor): string {
  return `v2:${Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url')}`
}

function decodeMultiCursor(cursor: string | undefined): MultiTableCursor | undefined {
  if (cursor === undefined || cursor.trim() === '') return undefined
  if (cursor.startsWith('v2:')) {
    try {
      const parsed: unknown = JSON.parse(Buffer.from(cursor.slice(3), 'base64url').toString('utf8'))
      if (!isObjectRecord(parsed)) return undefined
      const w = parseTableCursorSlot(parsed['w'])
      const s = parseTableCursorSlot(parsed['s'])
      const h = parseTableCursorSlot(parsed['h'])
      const t = parseTableCursorSlot(parsed['t'])
      const k = parseTableCursorSlot(parsed['k'])
      return {
        ...(w === undefined ? {} : { w }),
        ...(s === undefined ? {} : { s }),
        ...(h === undefined ? {} : { h }),
        ...(t === undefined ? {} : { t }),
        ...(k === undefined ? {} : { k }),
      }
    } catch {
      return undefined
    }
  }
  const idx = cursor.indexOf(':')
  if (idx <= 0) return undefined
  const ms = Number(cursor.slice(0, idx))
  const id = cursor.slice(idx + 1)
  if (!Number.isFinite(ms) || ms < 0 || id === '') return undefined
  const pt: CursorPoint = { ms, id }
  return { w: pt, s: pt, h: pt, t: pt, k: pt }
}

function isPastCursor(ms: number, id: string, slot: TableCursorSlot | undefined, newestFirst: boolean): boolean {
  if (slot === undefined) return true
  if (slot === 'done') return false
  const order = compareByTimeAndId(ms, id, slot.ms, slot.id)
  return newestFirst ? order < 0 : order > 0
}

/**
 * Take one page of a time-ordered table, from the start or the end of the window.
 * @returns the page, oldest item first, and where the following page continues.
 */
function takePage<T extends { readonly id: string }>(items: readonly T[], request: {
  /** Index of the first item that can lie in the window. */
  readonly start: number
  readonly toMs: number
  readonly limit: number
  readonly newestFirst: boolean
  readonly slot: TableCursorSlot | undefined
  readonly timeOf: (item: T) => number
  /** Leaves out items that ended before the window. */
  readonly inWindow?: (item: T) => boolean
}): { readonly items: T[]; readonly next: TableCursorSlot } {
  const { start, toMs, limit, newestFirst, slot, timeOf, inWindow } = request
  const taken: T[] = []
  let next: TableCursorSlot = 'done'
  if (slot !== 'done') {
    const end = lowerBound(items, toMs + 1, timeOf)
    for (let i = newestFirst ? end - 1 : start; i >= start && i < end; i += newestFirst ? -1 : 1) {
      const item = items[i]
      if (item === undefined || timeOf(item) > toMs || inWindow?.(item) === false) continue
      if (!isPastCursor(timeOf(item), item.id, slot, newestFirst)) continue
      const last = taken.at(-1)
      if (taken.length === limit && last !== undefined) {
        next = { ms: timeOf(last), id: last.id }
        break
      }
      taken.push(item)
    }
  }
  return { items: newestFirst ? taken.reverse() : taken, next }
}

function mapHarnessStatusToSpanStatus(status: string): SwarmSpanRecord['status'] {
  switch (status) {
    case 'completed':
    case 'ok':
    case 'done':
      return 'ok'
    case 'failed':
    case 'error':
      return 'error'
    case 'queued':
    case 'paused':
    case 'waiting':
      return 'waiting'
    case 'cancelled':
    case 'canceled':
    case 'stopped':
      return 'stopped'
    default:
      return 'running'
  }
}

function normalizeHarnessState(status: string): string {
  switch (status) {
    case 'queued':
    case 'paused': return 'waiting'
    case 'running': return 'executing'
    case 'completed': return 'done'
    case 'failed': return 'error'
    case 'cancelled': return 'idle'
    default: return status
  }
}

function parseJsonObject(raw: unknown): Record<string, unknown> | undefined {
  if (isObjectRecord(raw)) return raw
  if (typeof raw !== 'string') return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    return isObjectRecord(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

function extractSpaceIdFromCwdPath(cwd: string | undefined): string | undefined {
  if (cwd === undefined || cwd.trim() === '') return undefined
  const normalized = cwd.replace(/\\/gu, '/').replace(/\/+$/u, '')
  const match = /(?:^|\/)(?:workspaces|spaces)\/([^/]+)(?:\/|$)/u.exec(normalized)
  const candidate = match?.[1]?.trim()
  if (candidate === undefined || candidate === '' || candidate === 'default') return undefined
  return candidate
}

function parseBusEnvelopeRecord(value: Record<string, unknown>): SwarmBusEnvelopeInput | undefined {
  const id = readString(value, 'id')
  const threadId = readString(value, 'threadId')
  const act = readString(value, 'act')
  const content = readOptionalString(value, 'content')
  const createdAt = readFiniteNumber(value, 'createdAt')
  const hop = readFiniteNumber(value, 'hop') ?? 0
  const rawFrom = isObjectRecord(value['from']) ? value['from'] : undefined
  const rawTo = isObjectRecord(value['to']) ? value['to'] : undefined
  const rawDelivery = isObjectRecord(value['delivery']) ? value['delivery'] : undefined
  if (
    id === undefined
    || threadId === undefined
    || act === undefined
    || content === undefined
    || createdAt === undefined
    || rawFrom === undefined
    || rawTo === undefined
    || rawDelivery === undefined
  ) {
    return undefined
  }
  let from: SwarmBusEnvelopeInput['from'] | undefined
  if (rawFrom['kind'] === 'agent') {
    const resident = readString(rawFrom, 'resident')
    if (resident !== undefined) from = { kind: 'agent', resident }
  } else if (rawFrom['kind'] === 'human') {
    const principal = readString(rawFrom, 'principal')
    if (principal !== undefined) from = { kind: 'human', principal }
  }
  let to: SwarmBusEnvelopeInput['to'] | undefined
  if (rawTo['kind'] === 'agent') {
    const resident = readString(rawTo, 'resident')
    if (resident !== undefined) to = { kind: 'agent', resident }
  } else if (rawTo['kind'] === 'human') {
    const principal = readString(rawTo, 'principal')
    if (principal !== undefined) to = { kind: 'human', principal }
  } else if (rawTo['kind'] === 'circle') {
    const circleId = readString(rawTo, 'id')
    if (circleId !== undefined) to = { kind: 'circle', id: circleId }
  }
  if (from === undefined || to === undefined) return undefined
  const rawReceipts = Array.isArray(rawDelivery['receipts']) ? rawDelivery['receipts'] : []
  const receipts = rawReceipts
    .filter(isObjectRecord)
    .map(item => ({ state: readString(item, 'state') ?? 'delivered' }))
  const rawCharges = Array.isArray(rawDelivery['charges']) ? rawDelivery['charges'] : []
  const charges = rawCharges
    .filter(isObjectRecord)
    .map(item => ({ tokens: readFiniteNumber(item, 'tokens') ?? 0 }))
  return {
    id,
    threadId,
    from,
    to,
    act,
    content,
    hop: Math.floor(hop),
    createdAt,
    delivery: { receipts, charges },
  }
}

function updatePartitionBounds(partition: SpacePartition, startMs: number, endMs?: number): void {
  if (partition.earliestMs === null || startMs < partition.earliestMs) {
    partition.earliestMs = startMs
  }
  const hi = endMs !== undefined && endMs >= startMs ? endMs : startMs
  if (partition.latestMs === null || hi > partition.latestMs) {
    partition.latestMs = hi
  }
}

function cloneCollabSnapshot(wave: CollabWaveSnapshot): z.infer<typeof collabSnapshotSchema> {
  return {
    waveId: wave.waveId,
    spaceId: wave.spaceId,
    threadId: wave.threadId,
    sourceKind: wave.sourceKind,
    sourceId: wave.sourceId,
    sourceLabel: wave.sourceLabel,
    mode: wave.mode,
    coordinatorAgentId: wave.coordinatorAgentId,
    summary: wave.summary,
    synthesisMode: wave.synthesisMode,
    status: wave.status,
    steps: wave.steps.map(step => ({
      ...stepStateFields(step),
      assignee: step.assignee.kind === 'human'
        ? { kind: 'human', principal: step.assignee.principal }
        : { kind: 'agent', resident: step.assignee.resident },
      dependsOn: [...step.dependsOn],
      writeScopes: step.writeScopes === undefined ? undefined : [...step.writeScopes],
    })),
    createdAt: wave.createdAt,
    updatedAt: wave.updatedAt,
  }
}

function normalizeCollabStepState(status: string): string {
  switch (status) {
    case 'todo':
    case 'queued': return 'waiting'
    case 'running': return 'executing'
    case 'verifying': return 'verifying'
    case 'input-required': return 'waiting'
    case 'done':
    case 'completed': return 'done'
    case 'failed': return 'error'
    case 'stopped': return 'idle'
    default: return status
  }
}

/**
 * Durable Space-partitioned Swarm history index supporting high-volume ingestion and fast
 * LOD time-window queries across waves, spans, handoffs, state transitions, and task events.
 */
export class SwarmHistoryStore implements SwarmHistoryService {
  private readonly partitions = new Map<string, SpacePartition>()
  private readonly pendingWaves = new Map<string, SwarmWaveRecord>()
  private readonly pendingSpans = new Map<string, SwarmSpanRecord>()
  private readonly pendingHandoffs = new Map<string, SwarmHandoffRecord>()
  private readonly pendingTransitions = new Map<string, SwarmStateTransitionRecord>()
  private readonly pendingTasks = new Map<string, SwarmTaskEventRecord>()
  private flushScheduled = false
  private writeChain: Promise<void> = Promise.resolve()
  private closed = false

  /**
   * Create a hydrated store over an opened `swarm_history` storage domain.
   * @param domain - opened `swarm_history` storage domain.
   * @param onWriteError - optional logger callback invoked if a background flush fails.
   */
  constructor(
    private readonly domain: Domain<typeof swarmHistoryDomainSpec>,
    private readonly onWriteError?: (error: unknown) => void,
  ) {
    this.hydrate()
  }

  private partitionOf(spaceId: string): SpacePartition {
    let partition = this.partitions.get(spaceId)
    if (partition === undefined) {
      partition = emptyPartition()
      this.partitions.set(spaceId, partition)
    }
    return partition
  }

  private hydrate(): void {
    for (const [, record] of this.domain.table('wave').entries()) {
      this.indexWave(record)
    }
    for (const [, record] of this.domain.table('span').entries()) {
      this.indexSpan(record)
    }
    for (const [, record] of this.domain.table('handoff').entries()) {
      this.indexHandoff(record)
    }
    for (const [, record] of this.domain.table('state_transition').entries()) {
      this.indexTransition(record)
    }
    for (const [, record] of this.domain.table('task_event').entries()) {
      this.indexTaskEvent(record)
    }
  }

  private indexWave(record: SwarmWaveRecord): void {
    const partition = this.partitionOf(record.spaceId)
    partition.waves.set(record.id, record)
    partition.sortedWaves = null
    const endMs = record.endedAt ?? record.updatedAt
    updatePartitionBounds(partition, record.startedAt, endMs)
    const duration = Math.max(0, endMs - record.startedAt)
    if (duration > partition.maxWaveDurationMs) partition.maxWaveDurationMs = duration
  }

  private indexSpan(record: SwarmSpanRecord): void {
    const partition = this.partitionOf(record.spaceId)
    partition.spans.set(record.id, record)
    partition.sortedSpans = null
    const endMs = record.endMs ?? (record.durationMs !== undefined ? record.startMs + record.durationMs : record.startMs)
    updatePartitionBounds(partition, record.startMs, endMs)
    const duration = Math.max(0, endMs - record.startMs)
    if (duration > partition.maxSpanDurationMs) partition.maxSpanDurationMs = duration
  }

  private indexHandoff(record: SwarmHandoffRecord): void {
    const partition = this.partitionOf(record.spaceId)
    partition.handoffs.set(record.id, record)
    partition.sortedHandoffs = null
    updatePartitionBounds(partition, record.timestamp)
  }

  private indexTransition(record: SwarmStateTransitionRecord): void {
    const partition = this.partitionOf(record.spaceId)
    partition.stateTransitions.set(record.id, record)
    partition.sortedTransitions = null
    updatePartitionBounds(partition, record.timestamp)
  }

  private indexTaskEvent(record: SwarmTaskEventRecord): void {
    const partition = this.partitionOf(record.spaceId)
    partition.taskEvents.set(record.id, record)
    partition.sortedTasks = null
    updatePartitionBounds(partition, record.timestamp)
  }

  private putWave(record: SwarmWaveRecord): void {
    this.indexWave(record)
    this.pendingWaves.set(`${record.spaceId}\0${record.id}`, record)
    this.scheduleFlush()
  }

  /**
   * Record timing and public tool names only for an agent's work session.
   * @param work - Space, session, agent and visible session title at the event.
   * @param event - Committed turn, step or tool lifecycle event.
   */
  recordSessionActivity(
    work: { spaceId: string; sessionId: string; agentId: string; agentName: string; title: string },
    event: SessionEvent<'turn/start' | 'turn/end' | 'step/start' | 'step/end' | 'tool/call' | 'tool/result'>,
  ): void {
    if (this.closed) return
    const { spaceId, sessionId, agentId, agentName } = work
    const turn = `turn:${sessionId}:${event.data.turn}`
    const step = 'step' in event.data ? `${turn}:step:${event.data.step}` : turn
    const id = event.type === 'tool/call' ? `${step}:tool:${event.data.callId}`
      : event.type === 'tool/result' ? `${step}:tool:${event.data.message.toolCallId}` : step
    const previous = this.partitions.get(spaceId)?.spans.get(id)
    if (event.type === 'turn/end' || event.type === 'step/end' || event.type === 'tool/result') {
      if (previous === undefined || previous.endMs !== undefined) return
      const status = event.type === 'turn/end'
        ? event.data.reason.kind === 'completed' ? 'ok' : event.data.reason.kind === 'aborted' ? 'stopped' : 'error'
        : event.type === 'tool/result' && event.data.message.isError ? 'error' : 'ok'
      const endMs = Math.max(previous.startMs, event.time)
      this.putSpan({ ...previous, status, endMs, durationMs: endMs - previous.startMs })
      return
    }
    if (previous !== undefined) return
    this.putSpan({
      id, spaceId, sessionId, agentId, agentName, source: 'work-run', startMs: event.time,
      tokenIn: 0, tokenOut: 0, status: 'running',
      ...(event.type === 'tool/call' ? { kind: 'tool', depth: 2, parentSpanId: step, label: event.data.name }
        : event.type === 'step/start' ? { kind: 'synthesis', depth: 1, parentSpanId: turn, label: String(event.data.step) }
          : { kind: 'run', depth: 0, label: work.title }),
    })
  }

  private putSpan(record: SwarmSpanRecord): void {
    this.indexSpan(record)
    this.pendingSpans.set(`${record.spaceId}\0${record.id}`, record)
    this.scheduleFlush()
  }

  private putHandoff(record: SwarmHandoffRecord): void {
    this.indexHandoff(record)
    this.pendingHandoffs.set(`${record.spaceId}\0${record.id}`, record)
    this.scheduleFlush()
  }

  private putTransition(record: SwarmStateTransitionRecord): void {
    this.indexTransition(record)
    this.pendingTransitions.set(`${record.spaceId}\0${record.id}`, record)
    this.scheduleFlush()
  }

  private putTaskEvent(record: SwarmTaskEventRecord): void {
    this.indexTaskEvent(record)
    this.pendingTasks.set(`${record.spaceId}\0${record.id}`, record)
    this.scheduleFlush()
  }

  private scheduleFlush(): void {
    if (this.closed || this.flushScheduled) return
    this.flushScheduled = true
    queueMicrotask(() => {
      this.flushScheduled = false
      void this.flush().catch((error: unknown) => {
        this.onWriteError?.(error)
      })
    })
  }

  private drainBatch(): Promise<void> {
    if (this.closed) return Promise.resolve()
    const waves = [...this.pendingWaves.values()]
    const spans = [...this.pendingSpans.values()]
    const handoffs = [...this.pendingHandoffs.values()]
    const transitions = [...this.pendingTransitions.values()]
    const tasks = [...this.pendingTasks.values()]
    this.pendingWaves.clear()
    this.pendingSpans.clear()
    this.pendingHandoffs.clear()
    this.pendingTransitions.clear()
    this.pendingTasks.clear()
    if (waves.length === 0 && spans.length === 0 && handoffs.length === 0 && transitions.length === 0 && tasks.length === 0) {
      return Promise.resolve()
    }
    return this.domain.transaction((tx) => {
      for (const item of waves) scopedTxTable(tx.table('wave'), item.spaceId).put(item.id, item)
      for (const item of spans) scopedTxTable(tx.table('span'), item.spaceId).put(item.id, item)
      for (const item of handoffs) scopedTxTable(tx.table('handoff'), item.spaceId).put(item.id, item)
      for (const item of transitions) scopedTxTable(tx.table('state_transition'), item.spaceId).put(item.id, item)
      for (const item of tasks) scopedTxTable(tx.table('task_event'), item.spaceId).put(item.id, item)
    })
  }

  /**
   * Flush all pending batched durable writes to SQLite.
   * @returns after every currently queued record has been committed.
   */
  flush(): Promise<void> {
    if (this.closed) return this.writeChain
    const next = this.writeChain
      .catch(() => undefined)
      .then(() => this.drainBatch())
    this.writeChain = next
    return next
  }

  /**
   * Flush pending writes and close the underlying storage domain.
   * @returns after durable writes finish and the storage domain closes.
   */
  async close(): Promise<void> {
    if (this.closed) return
    await this.flush()
    this.closed = true
    await this.domain.close()
  }

  /**
   * Durably record or update a collaboration wave snapshot together with per-step spans,
   * dependency handoffs, and state transitions.
   * @param wave - collaboration wave snapshot.
   */
  recordCollabWave(wave: CollabWaveSnapshot): void {
    if (this.closed || wave.spaceId.trim() === '' || wave.waveId.trim() === '') return
    const cloned = cloneCollabSnapshot(wave)
    const memberNames = [...new Set(
      cloned.steps
        .map(step => step.assigneeName ?? (step.assignee.kind === 'human' ? step.assignee.principal : step.assignee.resident))
        .filter(name => name.trim() !== ''),
    )]
    const waveRecord: SwarmWaveRecord = {
      id: cloned.waveId,
      spaceId: cloned.spaceId,
      source: 'collab',
      label: cloned.summary || cloned.sourceLabel || cloned.waveId,
      status: cloned.status,
      startedAt: cloned.createdAt,
      ...(isTerminalWaveStatus(cloned.status) ? { endedAt: lastStepEnd(cloned) ?? cloned.updatedAt } : {}),
      updatedAt: cloned.updatedAt,
      threadId: cloned.threadId,
      sourceKind: cloned.sourceKind,
      sourceId: cloned.sourceId,
      sourceLabel: cloned.sourceLabel,
      mode: cloned.mode,
      coordinatorAgentId: cloned.coordinatorAgentId,
      summary: cloned.summary,
      memberNames,
      collabSnapshot: cloned,
    }
    this.putWave(waveRecord)

    const partition = this.partitionOf(cloned.spaceId)
    const stepById = new Map(cloned.steps.map(step => [step.stepId, step]))
    for (const step of cloned.steps) {
      const agentId = step.assignee.kind === 'human' ? step.assignee.principal : step.assignee.resident
      const agentName = step.assigneeName ?? agentId
      // A step that never started has no span.
      const startMs = step.startedAt
      if (startMs !== undefined) {
        const endMs = step.endedAt
        const durationMs = endMs !== undefined ? Math.max(0, endMs - startMs) : undefined
        const spanRecord: SwarmSpanRecord = {
          id: `${cloned.waveId}:${step.stepId}`,
          spaceId: cloned.spaceId,
          source: 'collab',
          waveId: cloned.waveId,
          ...(step.sessionId === undefined ? {} : { sessionId: step.sessionId }),
          agentId,
          agentName,
          kind: step.assignee.kind === 'human' ? 'human' : 'worker',
          label: step.title || step.objective.slice(0, 120),
          startMs,
          ...(endMs === undefined ? {} : { endMs }),
          ...(durationMs === undefined ? {} : { durationMs }),
          tokenIn: 0,
          tokenOut: 0,
          status: mapStepStatusToSpanStatus(step.status),
          depth: step.dependsOn.length > 0 ? 1 : 0,
        }
        this.putSpan(spanRecord)
      }

      const stepKey = `${cloned.waveId}\0${step.stepId}`
      const prevStatus = partition.lastStepStatus.get(stepKey)
      if (prevStatus !== step.status) {
        partition.lastStepStatus.set(stepKey, step.status)
        const fromState = prevStatus === undefined ? 'idle' : normalizeCollabStepState(prevStatus)
        const toState = normalizeCollabStepState(step.status)
        if (fromState !== toState) {
          this.putTransition({
            id: `${cloned.waveId}:${step.stepId}:state:${fromState}->${toState}`,
            spaceId: cloned.spaceId,
            source: 'collab',
            ...(step.sessionId === undefined ? {} : { sessionId: step.sessionId }),
            agentName,
            from: fromState,
            to: toState,
            timestamp: step.endedAt ?? step.startedAt ?? cloned.updatedAt,
            reason: step.title,
          })
        }
      }

      if (step.dependsOn.length > 0 && step.status !== 'todo') {
        for (const depId of step.dependsOn) {
          const dep = stepById.get(depId)
          if (dep === undefined) continue
          const fromAgent = dep.assigneeName ?? (dep.assignee.kind === 'human' ? dep.assignee.principal : dep.assignee.resident)
          this.putHandoff({
            id: `${cloned.waveId}:handoff:${depId}->${step.stepId}`,
            spaceId: cloned.spaceId,
            source: 'collab',
            ...(step.sessionId === undefined ? {} : { sessionId: step.sessionId }),
            fromAgent,
            toAgent: agentName,
            timestamp: step.startedAt ?? cloned.updatedAt,
            objective: step.objective.slice(0, 500),
            threadId: cloned.threadId,
          })
        }
      }
    }
  }

  /**
   * Durably record one `agent-team` session event (`team/wave`, `team/span`, `team/handoff`, `team/state`, `team/task`, `team/insight`).
   * @param input - space-scoped team event envelope.
   */
  recordTeamEvent(input: SwarmTeamEventInput): void {
    if (this.closed || input.spaceId.trim() === '' || !isObjectRecord(input.data)) return
    const fallbackNow = input.timestamp ?? Date.now()
    const teamId = input.teamId ?? readString(input.data, 'teamId')
    // Session events carry `{ version, teamId, wave }`; a stored team hands over the wave itself.
    const carried = input.data[TEAM_EVENT_FIELD[input.type]]
    const data = isObjectRecord(carried) ? carried : input.data
    switch (input.type) {
      case 'team/wave': {
        const rawId = readString(data, 'id')
        if (rawId === undefined) return
        const startedAt = readFiniteNumber(data, 'startedAt') ?? fallbackNow
        const endedAt = readFiniteNumber(data, 'endedAt')
        const status = readString(data, 'status') ?? 'running'
        const summary = readOptionalString(data, 'summary')
        const taskIds = readStringArray(data, 'taskIds')
        const memberNames = readStringArray(data, 'memberNames')
        this.putWave({
          id: `team:${input.sessionId}:${rawId}`,
          spaceId: input.spaceId,
          source: 'team',
          label: readOptionalString(data, 'label') ?? rawId,
          status,
          startedAt,
          ...(endedAt === undefined ? {} : { endedAt }),
          updatedAt: endedAt ?? fallbackNow,
          sessionId: input.sessionId,
          ...(teamId === undefined ? {} : { teamId }),
          coordinatorAgentId: readOptionalString(data, 'parentAgent') ?? 'lead',
          ...(summary === undefined ? {} : { summary }),
          ...(taskIds === undefined ? {} : { taskIds }),
          ...(memberNames === undefined ? {} : { memberNames }),
        })
        return
      }
      case 'team/span': {
        const rawId = readString(data, 'id')
        if (rawId === undefined) return
        const startMs = readFiniteNumber(data, 'startMs') ?? fallbackNow
        const endMs = readFiniteNumber(data, 'endMs')
        const durationMs = readFiniteNumber(data, 'durationMs')
          ?? (endMs !== undefined ? Math.max(0, endMs - startMs) : undefined)
        const parentSpanId = readString(data, 'parentSpanId')
        this.putSpan({
          id: `team:${input.sessionId}:${rawId}`,
          spaceId: input.spaceId,
          source: 'team',
          ...(parentSpanId === undefined ? {} : { parentSpanId: `team:${input.sessionId}:${parentSpanId}` }),
          sessionId: input.sessionId,
          ...(teamId === undefined ? {} : { teamId }),
          agentId: readOptionalString(data, 'agentId') ?? input.sessionId,
          agentName: readOptionalString(data, 'agentName') ?? 'agent',
          kind: mapTeamSpanKind(readOptionalString(data, 'kind')),
          label: readOptionalString(data, 'label') ?? rawId,
          startMs,
          ...(endMs === undefined ? {} : { endMs }),
          ...(durationMs === undefined ? {} : { durationMs }),
          tokenIn: readFiniteNumber(data, 'tokenIn') ?? 0,
          tokenOut: readFiniteNumber(data, 'tokenOut') ?? 0,
          status: mapStepStatusToSpanStatus(readOptionalString(data, 'status') ?? 'running'),
          depth: Math.floor(readFiniteNumber(data, 'depth') ?? 0),
        })
        return
      }
      case 'team/handoff': {
        const rawId = readString(data, 'id')
        if (rawId === undefined) return
        const timestamp = readFiniteNumber(data, 'timestamp') ?? fallbackNow
        const packet = isObjectRecord(data['packet']) ? data['packet'] : undefined
        const objective = packet === undefined ? '' : (readOptionalString(packet, 'objective') ?? '')
        const taskId = readString(data, 'taskId')
        const tokenBudget = packet === undefined ? undefined : readFiniteNumber(packet, 'tokenBudget')
        const compressionRatio = packet === undefined ? undefined : readFiniteNumber(packet, 'compressionRatio')
        const artifactPaths = packet === undefined ? undefined : readStringArray(packet, 'artifactPaths')
        const fromAgent = readOptionalString(data, 'fromAgent') ?? 'lead'
        const toAgent = readOptionalString(data, 'toAgent') ?? 'worker'
        this.putHandoff({
          id: `team:${input.sessionId}:${rawId}`,
          spaceId: input.spaceId,
          source: 'team',
          sessionId: input.sessionId,
          ...(teamId === undefined ? {} : { teamId }),
          fromAgent,
          toAgent,
          timestamp,
          objective: objective.slice(0, 500),
          ...(taskId === undefined ? {} : { taskId }),
          ...(tokenBudget === undefined ? {} : { tokenBudget }),
          ...(compressionRatio === undefined ? {} : { compressionRatio }),
          ...(artifactPaths === undefined ? {} : { artifactPaths }),
        })
        return
      }
      case 'team/state': {
        const agentName = readString(data, 'agentName')
        const from = readString(data, 'from')
        const to = readString(data, 'to')
        if (agentName === undefined || from === undefined || to === undefined) return
        const timestamp = readFiniteNumber(data, 'timestamp') ?? fallbackNow
        const reason = readOptionalString(data, 'reason')
        this.putTransition({
          id: `team:${input.sessionId}:state:${agentName}:${timestamp}:${from}->${to}`,
          spaceId: input.spaceId,
          source: 'team',
          sessionId: input.sessionId,
          ...(teamId === undefined ? {} : { teamId }),
          agentName,
          from,
          to,
          timestamp,
          ...(reason === undefined ? {} : { reason }),
        })
        return
      }
      case 'team/task': {
        const taskId = readString(data, 'id')
        if (taskId === undefined) return
        const revision = Math.floor(readFiniteNumber(data, 'revision') ?? 1)
        const ownerId = readString(data, 'ownerId')
        const blockedBy = readStringArray(data, 'blockedBy')
        const writeScopes = readStringArray(data, 'writeScopes')
        this.putTaskEvent({
          id: `team:${input.sessionId}:task:${taskId}:r${revision}`,
          spaceId: input.spaceId,
          source: 'team',
          sessionId: input.sessionId,
          ...(teamId === undefined ? {} : { teamId }),
          taskId,
          revision,
          subject: readOptionalString(data, 'subject') ?? taskId,
          status: readString(data, 'status') ?? 'pending',
          ...(ownerId === undefined ? {} : { ownerId }),
          ...(blockedBy === undefined ? {} : { blockedBy }),
          ...(writeScopes === undefined ? {} : { writeScopes }),
          timestamp: readFiniteNumber(data, 'timestamp') ?? fallbackNow,
        })
        return
      }
      case 'team/insight': {
        const rawId = readString(data, 'id') ?? readString(data, 'key')
        if (rawId === undefined) return
        const timestamp = readFiniteNumber(data, 'timestamp') ?? fallbackNow
        const author = readString(data, 'authorAgent') ?? 'agent'
        const kind = readString(data, 'kind') ?? 'insight'
        const summary = readOptionalString(data, 'summary') ?? rawId
        this.putSpan({
          id: `team:${input.sessionId}:insight:${rawId}`,
          spaceId: input.spaceId,
          source: 'team',
          sessionId: input.sessionId,
          ...(teamId === undefined ? {} : { teamId }),
          agentId: author,
          agentName: author,
          kind: 'insight',
          label: `[${kind}] ${summary}`.slice(0, 200),
          startMs: timestamp,
          endMs: timestamp,
          durationMs: 0,
          tokenIn: 0,
          tokenOut: 0,
          status: 'ok',
          depth: 1,
        })
      }
    }
  }

  /**
   * Durably record one `HarnessScheduler` fleet run (and its fan-out group wave when applicable).
   * @param spaceId - owning Space id.
   * @param run - normalized harness run snapshot.
   */
  recordHarnessRun(spaceId: string, run: SwarmHarnessRunInput): void {
    if (this.closed || spaceId.trim() === '' || run.runId.trim() === '') return
    const startMs = run.startedAt ?? run.createdAt
    const endMs = run.endedAt
    const durationMs = run.telemetry?.durationMs
      ?? (endMs !== undefined ? Math.max(0, endMs - startMs) : undefined)
    const tokenIn = Math.max(0, run.telemetry?.inputTokens ?? 0)
    const tokenOut = Math.max(0, run.telemetry?.outputTokens ?? 0)
    const waveId = run.fanOutId !== undefined && run.fanOutId.trim() !== ''
      ? `harness-fanout:${run.fanOutId}`
      : undefined
    const status = mapHarnessStatusToSpanStatus(run.status)

    this.putSpan({
      id: `harness:${run.runId}`,
      spaceId,
      source: 'harness',
      ...(waveId === undefined ? {} : { waveId }),
      ...(run.sessionId === undefined ? {} : { sessionId: run.sessionId }),
      ...(run.teamId === undefined ? {} : { teamId: run.teamId }),
      agentId: run.harnessId,
      agentName: run.harnessId,
      kind: 'run',
      label: (run.label || run.prompt || run.runId).slice(0, 200),
      startMs,
      ...(endMs === undefined ? {} : { endMs }),
      ...(durationMs === undefined ? {} : { durationMs }),
      tokenIn,
      tokenOut,
      status,
      depth: waveId === undefined ? 0 : 1,
    })

    if (waveId !== undefined) {
      const existing = this.partitions.get(spaceId)?.waves.get(waveId)
      const memberNames = [...new Set([...(existing?.memberNames ?? []), run.harnessId])]
      const startedAt = existing === undefined ? startMs : Math.min(existing.startedAt, startMs)
      const updatedAt = Math.max(existing?.updatedAt ?? startMs, endMs ?? startMs)
      const waveStatus = isTerminalWaveStatus(run.status) || run.status === 'cancelled'
        ? (run.status === 'cancelled' ? 'stopped' : run.status)
        : 'running'
      this.putWave({
        id: waveId,
        spaceId,
        source: 'harness',
        label: existing?.label ?? (run.label || run.fanOutId || waveId),
        status: waveStatus,
        startedAt,
        ...(endMs === undefined ? {} : { endedAt: Math.max(existing?.endedAt ?? endMs, endMs) }),
        updatedAt,
        ...(run.sessionId === undefined ? {} : { sessionId: run.sessionId }),
        ...(run.teamId === undefined ? {} : { teamId: run.teamId }),
        mode: 'harness-fanout',
        coordinatorAgentId: run.harnessId,
        summary: (run.prompt ?? run.label).slice(0, 240),
        memberNames,
      })
    }

    const partition = this.partitionOf(spaceId)
    const stateKey = `harness\0${run.runId}`
    const prevStatus = partition.lastStepStatus.get(stateKey)
    if (prevStatus !== run.status) {
      partition.lastStepStatus.set(stateKey, run.status)
      const fromState = prevStatus === undefined ? 'idle' : normalizeHarnessState(prevStatus)
      const toState = normalizeHarnessState(run.status)
      if (fromState !== toState) {
        this.putTransition({
          id: `harness:${run.runId}:state:${fromState}->${toState}`,
          spaceId,
          source: 'harness',
          ...(run.sessionId === undefined ? {} : { sessionId: run.sessionId }),
          ...(run.teamId === undefined ? {} : { teamId: run.teamId }),
          agentName: run.harnessId,
          from: fromState,
          to: toState,
          timestamp: endMs ?? startMs,
          reason: run.label.slice(0, 160),
        })
      }
    }
  }

  /**
   * Durably record one `agent-bus` envelope as a Space-scoped handoff and execution span.
   * @param spaceId - owning Space id.
   * @param envelope - delivered bus envelope.
   * @param resolveName - optional person name resolver.
   */
  recordBusEnvelope(spaceId: string, envelope: BusEnvelope | SwarmBusEnvelopeInput, resolveName?: (id: string) => string): void {
    if (this.closed || spaceId.trim() === '') return
    const fromId = envelope.from.kind === 'agent' ? envelope.from.resident : envelope.from.principal
    const fromName = resolveName?.(fromId) ?? fromId
    const toId = envelope.to.kind === 'agent'
      ? envelope.to.resident
      : envelope.to.kind === 'human'
        ? envelope.to.principal
        : envelope.to.id
    const toName = envelope.to.kind === 'circle' ? `circle:${toId}` : (resolveName?.(toId) ?? toId)
    const tokenTotal = envelope.delivery.charges.reduce((sum, charge) => sum + Math.max(0, charge.tokens), 0)
    const failed = envelope.delivery.receipts.some(receipt => receipt.state === 'failed')

    this.putHandoff({
      id: `bus:${envelope.id}`,
      spaceId,
      source: 'bus',
      fromAgent: fromName,
      toAgent: toName,
      timestamp: envelope.createdAt,
      objective: envelope.content.slice(0, 500),
      threadId: envelope.threadId,
      hop: envelope.hop,
    })

    this.putSpan({
      id: `bus:${envelope.id}`,
      spaceId,
      source: 'bus',
      agentId: fromId,
      agentName: fromName,
      kind: 'bus',
      label: `${envelope.act} → ${toName}: ${envelope.content.slice(0, 120)}`,
      startMs: envelope.createdAt,
      endMs: envelope.createdAt,
      durationMs: 0,
      tokenIn: tokenTotal,
      tokenOut: 0,
      status: failed ? 'error' : 'ok',
      depth: envelope.hop,
    })
  }

  /**
   * Durably record one workspace `run` entity as a Space-scoped work-run span.
   * @param spaceId - owning Space id.
   * @param entity - projected `run` entity from `workspaceDomain`.
   */
  recordWorkRun(spaceId: string, entity: WorkspaceEntity, observedAt?: number): number | undefined {
    if (this.closed || spaceId.trim() === '') return undefined
    const rawId = String(entity.id)
    const startMs = typeof entity['startedAt'] === 'number'
      ? entity['startedAt']
      : typeof entity['created'] === 'number'
        ? entity['created']
        : Date.now()
    const statusRaw = typeof entity['status'] === 'string' ? entity['status'] : 'running'
    // A planned run has done nothing yet.
    if (statusRaw === 'planned') return undefined
    const status = mapStepStatusToSpanStatus(statusRaw)
    const open = (value: SwarmSpanRecord['status']) => value === 'running' || value === 'waiting'
    const previous = this.partitions.get(spaceId)?.spans.get(`run:${rawId}`)
    const result = isObjectRecord(entity['result']) ? entity['result'] : {}
    const endMs = readFiniteNumber(entity, 'endedAt') ?? readFiniteNumber(result, 'endedAt')
      ?? (open(status) ? undefined : previous?.endMs ?? observedAt)
    const agentId = typeof entity['agent'] === 'string'
      ? entity['agent']
      : typeof entity['by'] === 'string'
        ? entity['by']
        : 'system'
    const agentName = typeof entity['agentName'] === 'string' ? entity['agentName'] : agentId
    const label = typeof entity['title'] === 'string'
      ? entity['title']
      : typeof entity['summary'] === 'string'
        ? entity['summary']
        : rawId
    const sessionId = readString(entity, 'sessionId') ?? readString(entity, 'session')
    this.putSpan({
      id: `run:${rawId}`,
      spaceId,
      source: 'work-run',
      ...(sessionId === undefined ? {} : { sessionId }),
      agentId,
      agentName,
      kind: 'run',
      label: label.slice(0, 200),
      startMs,
      ...(endMs === undefined ? {} : { endMs, durationMs: Math.max(0, endMs - startMs) }),
      tokenIn: typeof entity['tokenIn'] === 'number' && entity['tokenIn'] >= 0 ? entity['tokenIn'] : 0,
      tokenOut: typeof entity['tokenOut'] === 'number' && entity['tokenOut'] >= 0 ? entity['tokenOut'] : 0,
      status,
      depth: 0,
    })
    return open(status) || (previous !== undefined && !open(previous.status)) ? undefined : endMs
  }

  /**
   * List durable collaboration wave snapshots in reverse chronological order.
   * @param spaceId - optional Space filter; omits other Spaces when provided.
   * @returns reconstructed collaboration wave snapshots.
   */
  listCollabWaves(spaceId?: string): CollabWaveSnapshot[] {
    const out: CollabWaveSnapshot[] = []
    if (spaceId !== undefined) {
      const partition = this.partitions.get(spaceId)
      if (partition !== undefined) {
        for (const wave of partition.waves.values()) {
          if (wave.collabSnapshot !== undefined) out.push(cloneCollabSnapshot(wave.collabSnapshot))
        }
      }
    } else {
      for (const partition of this.partitions.values()) {
        for (const wave of partition.waves.values()) {
          if (wave.collabSnapshot !== undefined) out.push(cloneCollabSnapshot(wave.collabSnapshot))
        }
      }
    }
    return out.sort((left, right) => right.createdAt - left.createdAt || right.updatedAt - left.updatedAt)
  }

  private ensureSorted(partition: SpacePartition): {
    readonly waves: readonly SwarmWaveRecord[]
    readonly spans: readonly SwarmSpanRecord[]
    readonly handoffs: readonly SwarmHandoffRecord[]
    readonly transitions: readonly SwarmStateTransitionRecord[]
    readonly tasks: readonly SwarmTaskEventRecord[]
  } {
    if (partition.sortedWaves === null) {
      partition.sortedWaves = [...partition.waves.values()].sort((a, b) => compareByTimeAndId(a.startedAt, a.id, b.startedAt, b.id))
    }
    if (partition.sortedSpans === null) {
      partition.sortedSpans = [...partition.spans.values()].sort((a, b) => compareByTimeAndId(a.startMs, a.id, b.startMs, b.id))
    }
    if (partition.sortedHandoffs === null) {
      partition.sortedHandoffs = [...partition.handoffs.values()].sort((a, b) => compareByTimeAndId(a.timestamp, a.id, b.timestamp, b.id))
    }
    if (partition.sortedTransitions === null) {
      partition.sortedTransitions = [...partition.stateTransitions.values()]
        .sort((a, b) => compareByTimeAndId(a.timestamp, a.id, b.timestamp, b.id))
    }
    if (partition.sortedTasks === null) {
      partition.sortedTasks = [...partition.taskEvents.values()].sort((a, b) => compareByTimeAndId(a.timestamp, a.id, b.timestamp, b.id))
    }
    return {
      waves: partition.sortedWaves,
      spans: partition.sortedSpans,
      handoffs: partition.sortedHandoffs,
      transitions: partition.sortedTransitions,
      tasks: partition.sortedTasks,
    }
  }

  /**
   * Idempotently backfill historical waves, spans, handoffs, state transitions, and task events
   * from existing persisted sources (`u_session_projcache_sessions`, `u_workspace_comms_session`,
   * `u_chat_message_message`, `u_bus_envelope_envelope`, `u_workspace_work_run`).
   * Deterministic IDs prevent duplication across repeated startups.
   * @param sources - structured records read from live services or SQLite tables.
   * @returns counts of newly added records per table.
   */
  backfillFromRecords(sources: SwarmBackfillSources): SwarmBackfillStats {
    if (this.closed) {
      return { wavesAdded: 0, spansAdded: 0, handoffsAdded: 0, transitionsAdded: 0, tasksAdded: 0 }
    }
    let wavesAdded = 0
    let spansAdded = 0
    let handoffsAdded = 0
    let transitionsAdded = 0
    let tasksAdded = 0

    const countBefore = (spaceId: string) => {
      const part = this.partitions.get(spaceId)
      return {
        waves: part?.waves.size ?? 0,
        spans: part?.spans.size ?? 0,
        handoffs: part?.handoffs.size ?? 0,
        transitions: part?.stateTransitions.size ?? 0,
        tasks: part?.taskEvents.size ?? 0,
      }
    }
    const touchedSpaces = new Set<string>()
    const initialTotals = new Map<string, ReturnType<typeof countBefore>>()
    const trackSpace = (spaceId: string): void => {
      if (!touchedSpaces.has(spaceId)) {
        touchedSpaces.add(spaceId)
        initialTotals.set(spaceId, countBefore(spaceId))
      }
    }

    const resolveName = (id: string): string => sources.resolveName?.(id) ?? id

    // 1. Backfill `u_workspace_comms_session` rows.
    if (sources.commsSessions !== undefined) {
      for (const row of sources.commsSessions) {
        if (row.spaceId.trim() === '' || row.id.trim() === '') continue
        trackSpace(row.spaceId)
        const spanId = `comms-session:${row.id}`
        if (this.partitions.get(row.spaceId)?.spans.has(spanId)) continue
        const endMs = row.closedAt
        const durationMs = endMs !== undefined ? Math.max(0, endMs - row.created) : undefined
        this.putSpan({
          id: spanId,
          spaceId: row.spaceId,
          source: 'work-run',
          sessionId: row.sessionId ?? row.id,
          ...(row.teamId === undefined ? {} : { teamId: row.teamId }),
          agentId: row.agent,
          agentName: resolveName(row.agent),
          kind: 'run',
          label: row.title.slice(0, 200),
          startMs: row.created,
          ...(endMs === undefined ? {} : { endMs }),
          ...(durationMs === undefined ? {} : { durationMs }),
          tokenIn: 0,
          tokenOut: 0,
          status: endMs !== undefined ? 'ok' : 'running',
          depth: 0,
        })
      }
    }

    // 2. Backfill `u_session_projcache_sessions` (`agentTeam` projections & subagent runs).
    if (sources.projcacheSessions !== undefined) {
      for (const entry of sources.projcacheSessions) {
        const spaceId = entry.spaceId
          ?? extractSpaceIdFromCwdPath(entry.cwd)
          ?? sources.resolveSpaceId?.({ sessionId: entry.sessionId, cwd: entry.cwd })
        if (spaceId === undefined || spaceId.trim() === '') continue
        trackSpace(spaceId)
        const baseTs = entry.createdAt ?? Date.now()
        const team = isObjectRecord(entry.agentTeam) ? entry.agentTeam : undefined
        if (team !== undefined) {
          const teamId = readString(team, 'teamId')
          const partition = this.partitions.get(spaceId)
          const waves = Array.isArray(team['waves']) ? team['waves'] : []
          for (const wave of waves) {
            if (!isObjectRecord(wave)) continue
            const rawId = readString(wave, 'id')
            if (rawId === undefined || partition?.waves.has(`team:${entry.sessionId}:${rawId}`)) continue
            this.recordTeamEvent({ spaceId, sessionId: entry.sessionId, teamId, type: 'team/wave', data: wave, timestamp: baseTs })
          }
          const spans = Array.isArray(team['spans']) ? team['spans'] : []
          for (const span of spans) {
            if (!isObjectRecord(span)) continue
            const rawId = readString(span, 'id')
            if (rawId === undefined || partition?.spans.has(`team:${entry.sessionId}:${rawId}`)) continue
            this.recordTeamEvent({ spaceId, sessionId: entry.sessionId, teamId, type: 'team/span', data: span, timestamp: baseTs })
          }
          const handoffs = Array.isArray(team['handoffs']) ? team['handoffs'] : []
          for (const handoff of handoffs) {
            if (!isObjectRecord(handoff)) continue
            const rawId = readString(handoff, 'id')
            if (rawId === undefined || partition?.handoffs.has(`team:${entry.sessionId}:${rawId}`)) continue
            this.recordTeamEvent({ spaceId, sessionId: entry.sessionId, teamId, type: 'team/handoff', data: handoff, timestamp: baseTs })
          }
          const transitions = Array.isArray(team['stateTransitions']) ? team['stateTransitions'] : []
          for (const tr of transitions) {
            if (!isObjectRecord(tr)) continue
            const agentName = readString(tr, 'agentName')
            const from = readString(tr, 'from')
            const to = readString(tr, 'to')
            const ts = readFiniteNumber(tr, 'timestamp') ?? baseTs
            if (agentName === undefined || from === undefined || to === undefined) continue
            const trId = `team:${entry.sessionId}:state:${agentName}:${ts}:${from}->${to}`
            if (partition?.stateTransitions.has(trId)) continue
            this.recordTeamEvent({ spaceId, sessionId: entry.sessionId, teamId, type: 'team/state', data: tr, timestamp: ts })
          }
          const tasks = Array.isArray(team['tasks']) ? team['tasks'] : []
          for (const task of tasks) {
            if (!isObjectRecord(task)) continue
            const taskId = readString(task, 'id')
            const revision = Math.floor(readFiniteNumber(task, 'revision') ?? 1)
            if (taskId === undefined || partition?.taskEvents.has(`team:${entry.sessionId}:task:${taskId}:r${revision}`)) continue
            this.recordTeamEvent({ spaceId, sessionId: entry.sessionId, teamId, type: 'team/task', data: task, timestamp: baseTs })
          }
          const insights = Array.isArray(team['insights']) ? team['insights'] : []
          for (const insight of insights) {
            if (!isObjectRecord(insight)) continue
            const rawId = readString(insight, 'id') ?? readString(insight, 'key')
            if (rawId === undefined || partition?.spans.has(`team:${entry.sessionId}:insight:${rawId}`)) continue
            this.recordTeamEvent({ spaceId, sessionId: entry.sessionId, teamId, type: 'team/insight', data: insight, timestamp: baseTs })
          }
        }
        const subList = Array.isArray(entry.subagents)
          ? entry.subagents
          : (isObjectRecord(entry.subagents) && Array.isArray(entry.subagents['runs']))
            ? entry.subagents['runs']
            : (isObjectRecord(entry.subagents) && Array.isArray(entry.subagents['children']))
              ? entry.subagents['children']
              : []
        for (const sub of subList) {
          if (!isObjectRecord(sub)) continue
          const childId = readString(sub, 'sessionId') ?? readString(sub, 'id')
          if (childId === undefined) continue
          const spanId = `subagent:${entry.sessionId}:${childId}`
          if (this.partitions.get(spaceId)?.spans.has(spanId)) continue
          const startMs = readFiniteNumber(sub, 'startedAt') ?? readFiniteNumber(sub, 'createdAt') ?? baseTs
          const endMs = readFiniteNumber(sub, 'endedAt') ?? readFiniteNumber(sub, 'completedAt')
          const durationMs = readFiniteNumber(sub, 'durationMs')
            ?? (endMs !== undefined ? Math.max(0, endMs - startMs) : undefined)
          const agentName = readString(sub, 'name') ?? readString(sub, 'agentName') ?? readString(sub, 'role') ?? childId
          this.putSpan({
            id: spanId,
            spaceId,
            source: 'team',
            sessionId: entry.sessionId,
            agentId: childId,
            agentName,
            kind: 'worker',
            label: (readOptionalString(sub, 'label') ?? readOptionalString(sub, 'task') ?? agentName).slice(0, 200),
            startMs,
            ...(endMs === undefined ? {} : { endMs }),
            ...(durationMs === undefined ? {} : { durationMs }),
            tokenIn: readFiniteNumber(sub, 'tokenIn') ?? 0,
            tokenOut: readFiniteNumber(sub, 'tokenOut') ?? 0,
            status: mapStepStatusToSpanStatus(readOptionalString(sub, 'status') ?? 'ok'),
            depth: 1,
          })
        }
      }
    }

    // 3. Backfill `u_chat_message_message` (`runs` and `traceSteps`).
    if (sources.chatMessages !== undefined) {
      for (const msg of sources.chatMessages) {
        const runs = msg.runs ?? []
        for (const run of runs) {
          const spaceId = msg.spaceId
            ?? sources.resolveSpaceId?.({ agentId: run.resident, sessionId: run.sessionId, channelId: msg.channelId })
          if (spaceId === undefined || spaceId.trim() === '') continue
          trackSpace(spaceId)
          const spanId = `chat-run:${msg.id}:${run.resident}:${run.sessionId}`
          if (this.partitions.get(spaceId)?.spans.has(spanId)) continue
          this.putSpan({
            id: spanId,
            spaceId,
            source: 'work-run',
            sessionId: run.sessionId,
            agentId: run.resident,
            agentName: resolveName(run.resident),
            kind: 'run',
            label: (msg.content.trim() || run.sessionId).slice(0, 160),
            startMs: msg.createdAt,
            endMs: msg.createdAt,
            durationMs: 0,
            tokenIn: 0,
            tokenOut: 0,
            status: 'ok',
            depth: 0,
          })
        }
        const traceSteps = msg.traceSteps ?? []
        if (traceSteps.length > 0 && msg.authorKind === 'agent' && msg.authorId !== undefined) {
          const spaceId = msg.spaceId
            ?? sources.resolveSpaceId?.({ agentId: msg.authorId, channelId: msg.channelId })
          if (spaceId !== undefined && spaceId.trim() !== '') {
            trackSpace(spaceId)
            for (let idx = 0; idx < traceSteps.length; idx += 1) {
              const step = traceSteps[idx]
              if (step === undefined) continue
              const spanId = `chat-trace:${msg.id}:${idx}`
              if (this.partitions.get(spaceId)?.spans.has(spanId)) continue
              const dur = step.durationMs ?? 0
              this.putSpan({
                id: spanId,
                spaceId,
                source: 'work-run',
                ...(step.workSessionId === undefined ? {} : { sessionId: step.workSessionId }),
                agentId: msg.authorId,
                agentName: resolveName(msg.authorId),
                kind: 'tool',
                label: (step.summary ?? step.tool).slice(0, 200),
                startMs: msg.createdAt,
                endMs: msg.createdAt + dur,
                durationMs: dur,
                tokenIn: 0,
                tokenOut: 0,
                status: step.status === 'error' ? 'error' : 'ok',
                depth: 1,
              })
            }
          }
        }
      }
    }

    // 4. Backfill `u_bus_envelope_envelope`.
    if (sources.busEnvelopes !== undefined) {
      for (const item of sources.busEnvelopes) {
        const envelope = item.envelope
        const fromAgentId = envelope.from.kind === 'agent' ? envelope.from.resident : undefined
        const toAgentId = envelope.to.kind === 'agent' ? envelope.to.resident : undefined
        const spaceId = item.spaceId
          ?? sources.resolveSpaceId?.({ agentId: fromAgentId ?? toAgentId })
        if (spaceId === undefined || spaceId.trim() === '') continue
        trackSpace(spaceId)
        if (this.partitions.get(spaceId)?.spans.has(`bus:${envelope.id}`)) continue
        this.recordBusEnvelope(spaceId, envelope, sources.resolveName)
      }
    }

    // 5. Backfill `u_workspace_work_run`.
    if (sources.workRuns !== undefined) {
      for (const item of sources.workRuns) {
        if (item.spaceId.trim() === '') continue
        trackSpace(item.spaceId)
        if (this.partitions.get(item.spaceId)?.spans.has(`run:${String(item.entity.id)}`)) continue
        this.recordWorkRun(item.spaceId, item.entity)
      }
    }

    for (const spaceId of touchedSpaces) {
      const before = initialTotals.get(spaceId)
      const after = countBefore(spaceId)
      if (before === undefined) continue
      wavesAdded += Math.max(0, after.waves - before.waves)
      spansAdded += Math.max(0, after.spans - before.spans)
      handoffsAdded += Math.max(0, after.handoffs - before.handoffs)
      transitionsAdded += Math.max(0, after.transitions - before.transitions)
      tasksAdded += Math.max(0, after.tasks - before.tasks)
    }

    return { wavesAdded, spansAdded, handoffsAdded, transitionsAdded, tasksAdded }
  }

  /**
   * Idempotently scan existing Orsus SQLite tables (`u_session_projcache_sessions`,
   * `u_workspace_comms_session`, `u_chat_message_message`, `u_bus_envelope_envelope`,
   * `u_workspace_work_run`) directly from a read-only SQLite handle and populate history.
   * Missing tables or malformed individual rows are skipped without failing startup.
   * @param db - synchronous SQLite handle (`DatabaseSync` or structural mock).
   * @param resolvers - optional Space and display-name resolvers.
   * @returns counts of newly added records per table.
   */
  backfillFromSqliteDatabase(
    db: SqliteReadOnlyFace,
    resolvers: Pick<SwarmBackfillSources, 'resolveName' | 'resolveSpaceId'> = {},
  ): SwarmBackfillStats {
    if (this.closed) {
      return { wavesAdded: 0, spansAdded: 0, handoffsAdded: 0, transitionsAdded: 0, tasksAdded: 0 }
    }
    const existingTables = new Set<string>()
    try {
      const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
      for (const row of rows) {
        if (typeof row['name'] === 'string') existingTables.add(row['name'])
      }
    } catch {
      return { wavesAdded: 0, spansAdded: 0, handoffsAdded: 0, transitionsAdded: 0, tasksAdded: 0 }
    }

    const readKvRows = (tableName: string): Array<{ readonly key: string; readonly value: Record<string, unknown> }> => {
      if (!existingTables.has(tableName)) return []
      try {
        const rows = db.prepare(`SELECT key, value FROM "${tableName}"`).all()
        const out: Array<{ readonly key: string; readonly value: Record<string, unknown> }> = []
        for (const row of rows) {
          if (typeof row['key'] !== 'string') continue
          const parsed = parseJsonObject(row['value'])
          if (parsed !== undefined) out.push({ key: row['key'], value: parsed })
        }
        return out
      } catch {
        return []
      }
    }

    const commsSessions: SwarmBackfillCommsSession[] = []
    for (const { value } of readKvRows('u_workspace_comms_session')) {
      const id = readString(value, 'id')
      const spaceId = readString(value, 'spaceId')
      const title = readString(value, 'title')
      const agent = readString(value, 'agent')
      const created = readFiniteNumber(value, 'created')
      if (id === undefined || spaceId === undefined || title === undefined || agent === undefined || created === undefined) continue
      const swarmMode = isObjectRecord(value['swarmMode']) ? value['swarmMode'] : undefined
      commsSessions.push({
        id,
        spaceId,
        title,
        agent,
        sessionId: readString(value, 'sessionId'),
        created,
        closedAt: readFiniteNumber(value, 'closedAt'),
        teamId: swarmMode === undefined ? undefined : readString(swarmMode, 'teamId'),
      })
    }

    const projcacheSessions: SwarmBackfillProjCacheSession[] = []
    for (const { key, value } of readKvRows('u_session_projcache_sessions')) {
      const identity = isObjectRecord(value['identity']) ? value['identity'] : undefined
      const rows = isObjectRecord(value['rows']) ? value['rows'] : undefined
      const agentTeamRow = rows !== undefined && isObjectRecord(rows['agentTeam']) ? rows['agentTeam']['value'] : value['agentTeam']
      const subagentsRow = rows !== undefined && isObjectRecord(rows['subagents'])
        ? rows['subagents']['value']
        : rows !== undefined && isObjectRecord(rows['subagent'])
          ? rows['subagent']['value']
          : value['subagents']
      if (agentTeamRow === undefined && subagentsRow === undefined) continue
      const createdAtIso = identity === undefined ? undefined : readString(identity, 'createdAt')
      const parsedCreated = createdAtIso !== undefined ? Date.parse(createdAtIso) : NaN
      projcacheSessions.push({
        sessionId: key,
        cwd: identity === undefined ? readString(value, 'cwd') : readString(identity, 'cwd'),
        createdAt: Number.isFinite(parsedCreated) && parsedCreated >= 0 ? parsedCreated : readFiniteNumber(value, 'createdAt'),
        agentTeam: agentTeamRow,
        subagents: subagentsRow,
      })
    }

    const chatMessages: SwarmBackfillChatMessage[] = []
    for (const { value } of readKvRows('u_chat_message_message')) {
      const id = readString(value, 'id')
      const channelId = readString(value, 'channelId')
      const createdAt = readFiniteNumber(value, 'createdAt')
      if (id === undefined || channelId === undefined || createdAt === undefined) continue
      const rawRuns = Array.isArray(value['runs']) ? value['runs'] : []
      const runs = rawRuns
        .filter(isObjectRecord)
        .map((item) => {
          const via = readString(item, 'via')
          return {
            resident: readString(item, 'resident') ?? '',
            sessionId: readString(item, 'sessionId') ?? '',
            ...(via === undefined ? {} : { via }),
          }
        })
        .filter(item => item.resident !== '' && item.sessionId !== '')
      const rawTrace = Array.isArray(value['traceSteps']) ? value['traceSteps'] : []
      const traceSteps = rawTrace
        .filter(isObjectRecord)
        .map(item => ({
          tool: readString(item, 'tool') ?? '',
          summary: readOptionalString(item, 'summary'),
          durationMs: readFiniteNumber(item, 'durationMs'),
          workSessionId: readString(item, 'workSessionId'),
          status: item['status'] === 'error' ? 'error' as const : 'done' as const,
        }))
        .filter(item => item.tool !== '')
      if (runs.length === 0 && traceSteps.length === 0) continue
      const author = isObjectRecord(value['author']) ? value['author'] : undefined
      const authorKind = author?.['kind'] === 'agent' ? 'agent' as const : author?.['kind'] === 'human' ? 'human' as const : undefined
      const authorId = author !== undefined && authorKind === 'agent'
        ? readString(author, 'resident')
        : author !== undefined && authorKind === 'human'
          ? readString(author, 'principal')
          : undefined
      chatMessages.push({
        id,
        channelId,
        authorId,
        authorKind,
        content: readOptionalString(value, 'content') ?? '',
        createdAt,
        runs,
        traceSteps,
      })
    }

    const busEnvelopes: Array<{ readonly envelope: SwarmBusEnvelopeInput }> = []
    for (const { value } of readKvRows('u_bus_envelope_envelope')) {
      const parsed = parseBusEnvelopeRecord(value)
      if (parsed !== undefined) {
        busEnvelopes.push({ envelope: parsed })
      }
    }

    const workRuns: Array<{ readonly spaceId: string; readonly entity: WorkspaceEntity }> = []
    for (const { value } of readKvRows('u_workspace_work_run')) {
      const id = readString(value, 'id')
      const spaceId = readString(value, 'spaceId')
      if (id === undefined || spaceId === undefined) continue
      const rev = readFiniteNumber(value, 'rev') ?? 1
      workRuns.push({
        spaceId,
        entity: { ...value, id: EntityId(id), rev },
      })
    }

    return this.backfillFromRecords({
      projcacheSessions,
      commsSessions,
      chatMessages,
      busEnvelopes,
      workRuns,
      resolveName: resolvers.resolveName,
      resolveSpaceId: resolvers.resolveSpaceId,
    })
  }

  /**
   * Query historical bounds, downsampled time-bucket activity histogram, and cursor-paginated
   * Swarm waves/spans/handoffs/transitions/tasks inside `[fromMs, toMs]` for one Space,
   * with optional `sessionId` and `teamId` filtering and independent per-table pagination cursors.
   * @param query - Space-scoped timeline query options.
   * @returns downsampled histogram + paginated timeline slices.
   */
  querySwarmTimeline(query: SwarmTimelineQuery): SwarmTimelineResult {
    const partition = this.partitions.get(query.spaceId)
    const rawLimit = query.limit ?? DEFAULT_PAGE_LIMIT
    const limit = Math.max(1, Math.min(MAX_PAGE_LIMIT, Math.floor(rawLimit)))

    const empty = (): SwarmTimelineResult => {
      const fallbackBucketMs = query.bucketMs !== undefined && query.bucketMs > 0 ? Math.floor(query.bucketMs) : 60_000
      return {
        spaceId: query.spaceId,
        earliestMs: null,
        latestMs: null,
        totalWaves: 0,
        totalSpans: 0,
        totalHandoffs: 0,
        totalStateTransitions: 0,
        totalTaskEvents: 0,
        windowFromMs: query.fromMs ?? null,
        windowToMs: query.toMs ?? null,
        bucketMs: fallbackBucketMs,
        buckets: [],
        waves: [],
        spans: [],
        handoffs: [],
        stateTransitions: [],
        taskEvents: [],
        nextCursor: null,
      }
    }

    if (partition === undefined || partition.earliestMs === null || partition.latestMs === null) return empty()

    const sorted = this.ensureSorted(partition)
    const sessionFilter = query.sessionId?.trim() || undefined
    const teamFilter = query.teamId?.trim() || undefined
    const hasFilter = sessionFilter !== undefined || teamFilter !== undefined

    const matchesScope = (item: { readonly sessionId?: string | undefined; readonly teamId?: string | undefined }): boolean => {
      if (sessionFilter !== undefined && item.sessionId !== sessionFilter) return false
      if (teamFilter !== undefined && item.teamId !== teamFilter) return false
      return true
    }

    const activeSpans = hasFilter ? sorted.spans.filter(matchesScope) : sorted.spans
    const activeWaveIdsFromSpans = hasFilter
      ? new Set(activeSpans.map(span => span.waveId).filter((id): id is string => id !== undefined))
      : undefined
    const activeWaves = hasFilter
      ? sorted.waves.filter(wave => matchesScope(wave) || (activeWaveIdsFromSpans?.has(wave.id) ?? false))
      : sorted.waves
    const activeHandoffs = hasFilter ? sorted.handoffs.filter(matchesScope) : sorted.handoffs
    const activeTransitions = hasFilter ? sorted.transitions.filter(matchesScope) : sorted.transitions
    const activeTasks = hasFilter ? sorted.tasks.filter(matchesScope) : sorted.tasks

    let earliestMs: number = partition.earliestMs
    let latestMs: number = partition.latestMs
    if (hasFilter) {
      const bounds: { earliestMs: number | null; latestMs: number | null } = { earliestMs: null, latestMs: null }
      const bump = (start: number, end?: number): void => {
        if (bounds.earliestMs === null || start < bounds.earliestMs) bounds.earliestMs = start
        const hi = end !== undefined && end >= start ? end : start
        if (bounds.latestMs === null || hi > bounds.latestMs) bounds.latestMs = hi
      }
      for (const w of activeWaves) bump(w.startedAt, w.endedAt ?? w.updatedAt)
      for (const s of activeSpans) bump(s.startMs, s.endMs ?? (s.durationMs !== undefined ? s.startMs + s.durationMs : s.startMs))
      for (const h of activeHandoffs) bump(h.timestamp)
      for (const tr of activeTransitions) bump(tr.timestamp)
      for (const tk of activeTasks) bump(tk.timestamp)
      if (bounds.earliestMs === null || bounds.latestMs === null) return empty()
      earliestMs = bounds.earliestMs
      latestMs = bounds.latestMs
    }

    const windowFromMs = query.fromMs ?? earliestMs
    const windowToMs = Math.max(windowFromMs, query.toMs ?? latestMs)
    const spanWidth = Math.max(1, windowToMs - windowFromMs + 1)

    let bucketMs = query.bucketMs !== undefined && Number.isFinite(query.bucketMs) && query.bucketMs >= 1
      ? Math.floor(query.bucketMs)
      : Math.max(1, Math.ceil(spanWidth / DEFAULT_HISTOGRAM_BUCKETS))
    if (Math.ceil(spanWidth / bucketMs) > MAX_HISTOGRAM_BUCKETS) {
      bucketMs = Math.max(1, Math.ceil(spanWidth / MAX_HISTOGRAM_BUCKETS))
    }
    const bucketCount = Math.max(1, Math.min(MAX_HISTOGRAM_BUCKETS, Math.ceil(spanWidth / bucketMs)))

    const bucketAgents: Array<Set<string>> = Array.from({ length: bucketCount }, () => new Set<string>())
    const bucketSpanCounts = new Uint32Array(bucketCount)
    const bucketTokenCounts = new Float64Array(bucketCount)
    const bucketErrorCounts = new Uint32Array(bucketCount)

    const parsedCursor = decodeMultiCursor(query.cursor)
    const spanSearchStart = lowerBound(
      activeSpans,
      Math.max(0, windowFromMs - partition.maxSpanDurationMs),
      item => item.startMs,
    )

    const newestFirst = query.order === 'newest'
    const endOfSpan = (span: SwarmSpanRecord): number =>
      span.endMs ?? (span.durationMs !== undefined ? span.startMs + span.durationMs : span.startMs)

    for (let i = spanSearchStart; i < activeSpans.length; i += 1) {
      const span = activeSpans[i]
      if (span === undefined) continue
      if (span.startMs > windowToMs) break
      const spanEndMs = endOfSpan(span)
      if (spanEndMs < windowFromMs) continue

      // Histogram accumulation across overlapping buckets in O(1) per covered bucket.
      const clampedStart = Math.max(windowFromMs, span.startMs)
      const clampedEnd = Math.min(windowToMs, Math.max(clampedStart, spanEndMs))
      const firstBucket = Math.max(0, Math.min(bucketCount - 1, Math.floor((clampedStart - windowFromMs) / bucketMs)))
      const lastBucket = Math.max(firstBucket, Math.min(bucketCount - 1, Math.floor((clampedEnd - windowFromMs) / bucketMs)))
      const agentKey = span.agentId !== '' ? span.agentId : span.agentName
      const totalTokens = span.tokenIn + span.tokenOut
      bucketTokenCounts[firstBucket] = (bucketTokenCounts[firstBucket] ?? 0) + totalTokens
      for (let b = firstBucket; b <= lastBucket; b += 1) {
        bucketSpanCounts[b] = (bucketSpanCounts[b] ?? 0) + 1
        if (span.status === 'error') bucketErrorCounts[b] = (bucketErrorCounts[b] ?? 0) + 1
        if (agentKey !== '') bucketAgents[b]?.add(agentKey)
      }
    }

    // Every table has its own place in the cursor, so a short table never ends the pages of a long one.
    const window = { toMs: windowToMs, limit, newestFirst }
    const spanPage = takePage(activeSpans, {
      ...window, start: spanSearchStart, slot: parsedCursor?.s, timeOf: span => span.startMs,
      inWindow: span => endOfSpan(span) >= windowFromMs,
    })

    const buckets: SwarmTimelineBucket[] = []
    for (let b = 0; b < bucketCount; b += 1) {
      const startMs = windowFromMs + b * bucketMs
      const endMs = Math.min(windowToMs + 1, startMs + bucketMs)
      buckets.push({
        startMs,
        endMs,
        activeAgents: bucketAgents[b]?.size ?? 0,
        spanCount: bucketSpanCounts[b] ?? 0,
        tokenCount: bucketTokenCounts[b] ?? 0,
        errorCount: bucketErrorCounts[b] ?? 0,
      })
    }

    const wavePage = takePage(activeWaves, {
      ...window, slot: parsedCursor?.w, timeOf: wave => wave.startedAt,
      start: lowerBound(activeWaves, Math.max(0, windowFromMs - partition.maxWaveDurationMs), item => item.startedAt),
      inWindow: wave => (wave.endedAt ?? wave.updatedAt) >= windowFromMs,
    })
    const waveMap = new Map<string, SwarmWaveRecord>(wavePage.items.map(w => [w.id, w]))
    for (const span of spanPage.items) {
      if (span.waveId !== undefined && !waveMap.has(span.waveId)) {
        const wave = partition.waves.get(span.waveId)
        if (wave !== undefined && isPastCursor(wave.startedAt, wave.id, parsedCursor?.w, newestFirst)) {
          waveMap.set(wave.id, wave)
        }
      }
    }
    const pageWaves = [...waveMap.values()].sort((a, b) => compareByTimeAndId(a.startedAt, a.id, b.startedAt, b.id))

    const timeOf = (item: { readonly timestamp: number }): number => item.timestamp
    const handoffPage = takePage(activeHandoffs, {
      ...window, start: lowerBound(activeHandoffs, windowFromMs, timeOf), slot: parsedCursor?.h, timeOf,
    })
    const transitionPage = takePage(activeTransitions, {
      ...window, start: lowerBound(activeTransitions, windowFromMs, timeOf), slot: parsedCursor?.t, timeOf,
    })
    const taskPage = takePage(activeTasks, {
      ...window, start: lowerBound(activeTasks, windowFromMs, timeOf), slot: parsedCursor?.k, timeOf,
    })

    const next = { w: wavePage.next, s: spanPage.next, h: handoffPage.next, t: transitionPage.next, k: taskPage.next }
    const nextCursor = Object.values(next).every(slot => slot === 'done') ? null : encodeMultiCursor(next)

    return {
      spaceId: query.spaceId,
      earliestMs,
      latestMs,
      totalWaves: activeWaves.length,
      totalSpans: activeSpans.length,
      totalHandoffs: activeHandoffs.length,
      totalStateTransitions: activeTransitions.length,
      totalTaskEvents: activeTasks.length,
      windowFromMs,
      windowToMs,
      bucketMs,
      buckets,
      waves: pageWaves,
      spans: spanPage.items,
      handoffs: handoffPage.items,
      stateTransitions: transitionPage.items,
      taskEvents: taskPage.items,
      nextCursor,
    }
  }

  /**
   * Read persisted wave count directly from the backing Space-scoped KV table (diagnostic/verification helper).
   * @param spaceId - Space to inspect.
   * @returns number of durably persisted wave records in `spaceId`.
   */
  persistedWaveCount(spaceId: string): number {
    return [...scopedTable(this.domain.table('wave'), spaceId).entries()].length
  }
}

const querySwarmTimelineFields = {
  spaceId: schemaKit.optional(schemaKit.string({ min: 1, description: 'Optional Space id; must match the active Space.' })),
  sessionId: schemaKit.optional(schemaKit.string({ min: 1, description: 'Optional Session id filter.' })),
  teamId: schemaKit.optional(schemaKit.string({ min: 1, description: 'Optional Team id filter.' })),
  fromMs: schemaKit.optional(schemaKit.number({ min: 0, description: 'Inclusive start of the queried timeline window in epoch ms.' })),
  toMs: schemaKit.optional(schemaKit.number({ min: 0, description: 'Inclusive end of the queried timeline window in epoch ms.' })),
  bucketMs: schemaKit.optional(schemaKit.number({ min: 1, int: true, description: 'Optional histogram bucket size in milliseconds.' })),
  limit: schemaKit.optional(schemaKit.number({ min: 1, max: MAX_PAGE_LIMIT, int: true, description: 'Maximum items returned per table per page.' })),
  cursor: schemaKit.optional(schemaKit.string({ min: 1, description: 'Pagination cursor returned by the prior query of the same order.' })),
  order: schemaKit.optional(schemaKit.enum(['oldest', 'newest'], { description: 'End of the window the first page holds; oldest by default.' })),
}

const querySwarmTimelineInput = schemaKit.object(querySwarmTimelineFields)

type QuerySwarmTimelineInput = InferObject<typeof querySwarmTimelineFields>

/**
 * Register the `querySwarmTimeline` workspace action on `workspace`, enforcing strict active-Space isolation.
 * @param workspace - workspace domain service.
 * @param store - durable Swarm history service.
 * @returns disposer unregistering the action.
 */
export function registerSwarmHistoryActions(
  workspace: WorkspaceDomainService,
  store: SwarmHistoryService,
): () => void {
  return workspace.registerAction('querySwarmTimeline', {
    authority: 'routine',
    area: 'comms',
    summary: 'Query historical Swarm timeline bounds, downsampled activity buckets, and paginated spans/waves for the active Space.',
    input: querySwarmTimelineInput,
    plan(input, actor) {
      if (input.spaceId !== undefined && input.spaceId !== actor.spaceId) {
        refuse('swarm.space-mismatch', { spaceId: input.spaceId })
      }
      const spaceId = actor.spaceId
      return {
        silent: true,
        reads: true,
        target: { kind: 'swarm_history', id: EntityId(spaceId), label: spaceId },
        text: { key: 'swarm.timeline.queried', params: { spaceId } },
        apply() {
          const result = store.querySwarmTimeline({
            spaceId,
            ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
            ...(input.teamId === undefined ? {} : { teamId: input.teamId }),
            ...(input.fromMs === undefined ? {} : { fromMs: input.fromMs }),
            ...(input.toMs === undefined ? {} : { toMs: input.toMs }),
            ...(input.bucketMs === undefined ? {} : { bucketMs: input.bucketMs }),
            ...(input.limit === undefined ? {} : { limit: input.limit }),
            ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
            ...(input.order === undefined ? {} : { order: input.order }),
          })
          return Promise.resolve({ value: plain(result), patches: [] })
        },
      }
    },
  } satisfies ActionDefinition<QuerySwarmTimelineInput>)
}
