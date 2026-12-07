/**
 * Durable, Space-partitioned full-lifecycle Swarm history index backed by `storage-domain` SQLite
 * and a scalable LOD time-window + cursor-paginated timeline query API (`querySwarmTimeline`).
 * @module @moonweaveai/orsus-experimental-workspace-comms/swarm-history
 */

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

/** Durable Space-scoped wave record covering both collaboration waves and Agent Teams waves. */
export const swarmWaveRecordSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  source: z.enum(['collab', 'team']),
  label: z.string(),
  status: z.string().min(1),
  startedAt: z.number().nonnegative(),
  endedAt: z.number().nonnegative().optional(),
  updatedAt: z.number().nonnegative(),
  sessionId: z.string().optional(),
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

/** Durable Space-scoped execution span record across collab steps, team traces, bus envelopes, and work runs. */
export const swarmSpanRecordSchema = z.object({
  id: z.string().min(1),
  spaceId: z.string().min(1),
  source: z.enum(['collab', 'team', 'bus', 'work-run']),
  waveId: z.string().optional(),
  parentSpanId: z.string().optional(),
  sessionId: z.string().optional(),
  agentId: z.string(),
  agentName: z.string(),
  kind: z.enum(['orchestrator', 'worker', 'tool', 'handoff', 'synthesis', 'human', 'bus', 'run']),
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
  source: z.enum(['team', 'collab']),
  sessionId: z.string().optional(),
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
export type SwarmTeamEventType = 'team/wave' | 'team/span' | 'team/handoff' | 'team/state' | 'team/task'

/** Structured `agent-team` event payload pushed into {@link SwarmHistoryService.recordTeamEvent}. */
export interface SwarmTeamEventInput {
  readonly spaceId: string
  readonly sessionId: string
  readonly type: SwarmTeamEventType
  readonly data: unknown
  readonly timestamp?: number | undefined
}

/** Input query for {@link SwarmHistoryService.querySwarmTimeline} and the `querySwarmTimeline` workspace action. */
export interface SwarmTimelineQuery {
  readonly spaceId: string
  readonly fromMs?: number | undefined
  readonly toMs?: number | undefined
  readonly bucketMs?: number | undefined
  readonly limit?: number | undefined
  readonly cursor?: string | undefined
}

/** One downsampled time-bucket entry in the Swarm timeline activity histogram. */
export interface SwarmTimelineBucket {
  readonly startMs: number
  readonly endMs: number
  readonly activeAgents: number
  readonly spanCount: number
  readonly tokenCount: number
  readonly errorCount: number
}

/** Result returned by {@link SwarmHistoryService.querySwarmTimeline}. */
export interface SwarmTimelineResult {
  readonly spaceId: string
  readonly earliestMs: number | null
  readonly latestMs: number | null
  readonly totalWaves: number
  readonly totalSpans: number
  readonly totalHandoffs: number
  readonly totalStateTransitions: number
  readonly totalTaskEvents: number
  readonly windowFromMs: number | null
  readonly windowToMs: number | null
  readonly bucketMs: number
  readonly buckets: readonly SwarmTimelineBucket[]
  readonly waves: readonly SwarmWaveRecord[]
  readonly spans: readonly SwarmSpanRecord[]
  readonly handoffs: readonly SwarmHandoffRecord[]
  readonly stateTransitions: readonly SwarmStateTransitionRecord[]
  readonly taskEvents: readonly SwarmTaskEventRecord[]
  readonly nextCursor: string | null
}

/** Service interface provided on `ctx.swarmHistory` for durable Swarm telemetry indexing and LOD queries. */
export interface SwarmHistoryService {
  /**
   * Durably record or update a mixed human-agent collaboration wave and its step spans/handoffs.
   * Completed waves are retained permanently in durable history.
   * @param wave - collaboration wave snapshot.
   */
  recordCollabWave(wave: CollabWaveSnapshot): void
  /**
   * Durably record one `agent-team` session event (`team/wave`, `team/span`, `team/handoff`, `team/state`, `team/task`).
   * @param input - space-scoped team event envelope.
   */
  recordTeamEvent(input: SwarmTeamEventInput): void
  /**
   * Durably record one `agent-bus` envelope as a handoff and bus span.
   * @param spaceId - owning Space id.
   * @param envelope - delivered bus envelope.
   * @param resolveName - optional person name resolver.
   */
  recordBusEnvelope(spaceId: string, envelope: BusEnvelope, resolveName?: (id: string) => string): void
  /**
   * Durably record one workspace `run` entity as a work-run span.
   * @param spaceId - owning Space id.
   * @param entity - projected `run` entity from `workspaceDomain`.
   */
  recordWorkRun(spaceId: string, entity: WorkspaceEntity): void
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
      return kind
    default:
      return 'worker'
  }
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

function encodeCursor(ms: number, id: string): string {
  return `${ms}:${id}`
}

function decodeCursor(cursor: string | undefined): { readonly ms: number; readonly id: string } | undefined {
  if (cursor === undefined || cursor.trim() === '') return undefined
  const idx = cursor.indexOf(':')
  if (idx <= 0) return undefined
  const ms = Number(cursor.slice(0, idx))
  const id = cursor.slice(idx + 1)
  if (!Number.isFinite(ms) || ms < 0 || id === '') return undefined
  return { ms, id }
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
      stepId: step.stepId,
      title: step.title,
      assignee: step.assignee.kind === 'human'
        ? { kind: 'human', principal: step.assignee.principal }
        : { kind: 'agent', resident: step.assignee.resident },
      ...(step.assigneeName === undefined ? {} : { assigneeName: step.assigneeName }),
      objective: step.objective,
      dependsOn: [...step.dependsOn],
      ...(step.writeScopes === undefined ? {} : { writeScopes: [...step.writeScopes] }),
      ...(step.humanPrompt === undefined ? {} : { humanPrompt: step.humanPrompt }),
      ...(step.expectedArtifact === undefined ? {} : { expectedArtifact: step.expectedArtifact }),
      status: step.status,
      ...(step.startedAt === undefined ? {} : { startedAt: step.startedAt }),
      ...(step.endedAt === undefined ? {} : { endedAt: step.endedAt }),
      ...(step.sessionId === undefined ? {} : { sessionId: step.sessionId }),
      ...(step.humanDecision === undefined ? {} : { humanDecision: { ...step.humanDecision } }),
      ...(step.resultSummary === undefined ? {} : { resultSummary: step.resultSummary }),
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
      ...(isTerminalWaveStatus(cloned.status) ? { endedAt: cloned.updatedAt } : {}),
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
      const startMs = step.startedAt ?? cloned.createdAt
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
   * Durably record one `agent-team` session event (`team/wave`, `team/span`, `team/handoff`, `team/state`, `team/task`).
   * @param input - space-scoped team event envelope.
   */
  recordTeamEvent(input: SwarmTeamEventInput): void {
    if (this.closed || input.spaceId.trim() === '' || !isObjectRecord(input.data)) return
    const data = input.data
    const fallbackNow = input.timestamp ?? Date.now()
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
          taskId,
          revision,
          subject: readOptionalString(data, 'subject') ?? taskId,
          status: readString(data, 'status') ?? 'pending',
          ...(ownerId === undefined ? {} : { ownerId }),
          ...(blockedBy === undefined ? {} : { blockedBy }),
          ...(writeScopes === undefined ? {} : { writeScopes }),
          timestamp: fallbackNow,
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
  recordBusEnvelope(spaceId: string, envelope: BusEnvelope, resolveName?: (id: string) => string): void {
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
  recordWorkRun(spaceId: string, entity: WorkspaceEntity): void {
    if (this.closed || spaceId.trim() === '') return
    const rawId = String(entity.id)
    const startMs = typeof entity['startedAt'] === 'number'
      ? entity['startedAt']
      : typeof entity['created'] === 'number'
        ? entity['created']
        : Date.now()
    const endMs = typeof entity['endedAt'] === 'number' ? entity['endedAt'] : undefined
    const statusRaw = typeof entity['status'] === 'string' ? entity['status'] : 'running'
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
    const sessionId = typeof entity['sessionId'] === 'string' ? entity['sessionId'] : undefined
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
      status: mapStepStatusToSpanStatus(statusRaw),
      depth: 0,
    })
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
   * Query historical bounds, downsampled time-bucket activity histogram, and cursor-paginated
   * Swarm waves/spans/handoffs/transitions inside `[fromMs, toMs]` for one Space.
   * @param query - Space-scoped timeline query options.
   * @returns downsampled histogram + paginated timeline slices.
   */
  querySwarmTimeline(query: SwarmTimelineQuery): SwarmTimelineResult {
    const partition = this.partitions.get(query.spaceId)
    const rawLimit = query.limit ?? DEFAULT_PAGE_LIMIT
    const limit = Math.max(1, Math.min(MAX_PAGE_LIMIT, Math.floor(rawLimit)))

    if (partition === undefined || partition.earliestMs === null || partition.latestMs === null) {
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

    const sorted = this.ensureSorted(partition)
    const windowFromMs = query.fromMs ?? partition.earliestMs
    const windowToMs = Math.max(windowFromMs, query.toMs ?? partition.latestMs)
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

    const parsedCursor = decodeCursor(query.cursor)
    const spanSearchStart = lowerBound(
      sorted.spans,
      Math.max(0, windowFromMs - partition.maxSpanDurationMs),
      item => item.startMs,
    )

    const pageSpans: SwarmSpanRecord[] = []
    let hasMoreSpans = false

    for (let i = spanSearchStart; i < sorted.spans.length; i += 1) {
      const span = sorted.spans[i]
      if (span === undefined) continue
      if (span.startMs > windowToMs) break
      const spanEndMs = span.endMs ?? (span.durationMs !== undefined ? span.startMs + span.durationMs : span.startMs)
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

      if (parsedCursor !== undefined && compareByTimeAndId(span.startMs, span.id, parsedCursor.ms, parsedCursor.id) <= 0) {
        continue
      }
      if (pageSpans.length < limit) {
        pageSpans.push(span)
      } else {
        hasMoreSpans = true
      }
    }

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

    // Collect overlapping waves in the window (always ensuring waves referenced by pageSpans are included).
    const waveMap = new Map<string, SwarmWaveRecord>()
    const waveSearchStart = lowerBound(
      sorted.waves,
      Math.max(0, windowFromMs - partition.maxWaveDurationMs),
      item => item.startedAt,
    )
    for (let i = waveSearchStart; i < sorted.waves.length && waveMap.size < limit; i += 1) {
      const wave = sorted.waves[i]
      if (wave === undefined) continue
      if (wave.startedAt > windowToMs) break
      const waveEnd = wave.endedAt ?? wave.updatedAt
      if (waveEnd < windowFromMs) continue
      if (parsedCursor !== undefined && compareByTimeAndId(wave.startedAt, wave.id, parsedCursor.ms, parsedCursor.id) <= 0) {
        continue
      }
      waveMap.set(wave.id, wave)
    }
    for (const span of pageSpans) {
      if (span.waveId !== undefined && !waveMap.has(span.waveId)) {
        const wave = partition.waves.get(span.waveId)
        if (wave !== undefined) waveMap.set(wave.id, wave)
      }
    }
    const pageWaves = [...waveMap.values()].sort((a, b) => compareByTimeAndId(a.startedAt, a.id, b.startedAt, b.id))

    const pageHandoffs: SwarmHandoffRecord[] = []
    const handoffStart = lowerBound(sorted.handoffs, windowFromMs, item => item.timestamp)
    for (let i = handoffStart; i < sorted.handoffs.length && pageHandoffs.length < limit; i += 1) {
      const item = sorted.handoffs[i]
      if (item === undefined) continue
      if (item.timestamp > windowToMs) break
      if (parsedCursor !== undefined && compareByTimeAndId(item.timestamp, item.id, parsedCursor.ms, parsedCursor.id) <= 0) continue
      pageHandoffs.push(item)
    }

    const pageTransitions: SwarmStateTransitionRecord[] = []
    const transitionStart = lowerBound(sorted.transitions, windowFromMs, item => item.timestamp)
    for (let i = transitionStart; i < sorted.transitions.length && pageTransitions.length < limit; i += 1) {
      const item = sorted.transitions[i]
      if (item === undefined) continue
      if (item.timestamp > windowToMs) break
      if (parsedCursor !== undefined && compareByTimeAndId(item.timestamp, item.id, parsedCursor.ms, parsedCursor.id) <= 0) continue
      pageTransitions.push(item)
    }

    const pageTasks: SwarmTaskEventRecord[] = []
    const taskStart = lowerBound(sorted.tasks, windowFromMs, item => item.timestamp)
    for (let i = taskStart; i < sorted.tasks.length && pageTasks.length < limit; i += 1) {
      const item = sorted.tasks[i]
      if (item === undefined) continue
      if (item.timestamp > windowToMs) break
      if (parsedCursor !== undefined && compareByTimeAndId(item.timestamp, item.id, parsedCursor.ms, parsedCursor.id) <= 0) continue
      pageTasks.push(item)
    }

    const lastSpan = pageSpans.at(-1)
    const nextCursor = hasMoreSpans && lastSpan !== undefined
      ? encodeCursor(lastSpan.startMs, lastSpan.id)
      : null

    return {
      spaceId: query.spaceId,
      earliestMs: partition.earliestMs,
      latestMs: partition.latestMs,
      totalWaves: partition.waves.size,
      totalSpans: partition.spans.size,
      totalHandoffs: partition.handoffs.size,
      totalStateTransitions: partition.stateTransitions.size,
      totalTaskEvents: partition.taskEvents.size,
      windowFromMs,
      windowToMs,
      bucketMs,
      buckets,
      waves: pageWaves,
      spans: pageSpans,
      handoffs: pageHandoffs,
      stateTransitions: pageTransitions,
      taskEvents: pageTasks,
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
  fromMs: schemaKit.optional(schemaKit.number({ min: 0, description: 'Inclusive start of the queried timeline window in epoch ms.' })),
  toMs: schemaKit.optional(schemaKit.number({ min: 0, description: 'Inclusive end of the queried timeline window in epoch ms.' })),
  bucketMs: schemaKit.optional(schemaKit.number({ min: 1, int: true, description: 'Optional histogram bucket size in milliseconds.' })),
  limit: schemaKit.optional(schemaKit.number({ min: 1, max: MAX_PAGE_LIMIT, int: true, description: 'Maximum spans returned per page.' })),
  cursor: schemaKit.optional(schemaKit.string({ min: 1, description: 'Pagination cursor returned by the prior query.' })),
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
        target: { kind: 'swarm_history', id: EntityId(spaceId), label: spaceId },
        text: { key: 'swarm.timeline.queried', params: { spaceId } },
        apply() {
          const result = store.querySwarmTimeline({
            spaceId,
            ...(input.fromMs === undefined ? {} : { fromMs: input.fromMs }),
            ...(input.toMs === undefined ? {} : { toMs: input.toMs }),
            ...(input.bucketMs === undefined ? {} : { bucketMs: input.bucketMs }),
            ...(input.limit === undefined ? {} : { limit: input.limit }),
            ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
          })
          return Promise.resolve({ value: plain(result), patches: [] })
        },
      }
    },
  } satisfies ActionDefinition<QuerySwarmTimelineInput>)
}
