/** Team state projected incrementally from committed Session events, with a durable-only client view. */

import { z } from 'zod'
import { brandString } from '@moonweaveai/dsh-brand'
import type { ContentBlock } from '@moonweaveai/dsh-llm'
import type { SessionEvent, SessionEventMap, SessionId } from '@moonweaveai/dsh-session'
import type { ProjectionDefinition } from '@moonweaveai/dsh-session-projection'
import type {
  OrgMemberIdentity,
  SwarmContextPacket,
  SwarmHandoffSnapshot,
  SwarmInsightSnapshot,
  SwarmSpanSnapshot,
  SwarmStateTransitionSnapshot,
  SwarmWaveSnapshot,
  TeamId,
  TeamMemberProjection,
  TeamMemberSnapshot,
  TeamMessageId,
  TeamMessageSnapshot,
  TeamProjection,
  TeamTaskSnapshot,
  TeamTaskView,
} from './types.ts'
import {
  TeamHandoffId as toTeamHandoffId,
  TeamId as toTeamId,
  TeamInsightId as toTeamInsightId,
  TeamMessageId as toTeamMessageId,
  TeamSpanId as toTeamSpanId,
  TeamTaskId as toTeamTaskId,
  TeamWaveId as toTeamWaveId,
} from './types.ts'
import { assertTaskGraphCandidate } from './task-graph.ts'
import { projectTaskView } from './task-view.ts'

const nonNegativeSafeInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const positiveSafeInteger = nonNegativeSafeInteger.min(1)
const sessionIdSchema = z.string().min(1).transform(value => brandString<SessionId>(value))
const teamIdSchema = z.string().min(1).transform(value => toTeamId(value))
const numericTaskIdPattern = /^task-(\d+)$/u
const teamTaskIdSchema = z.string().min(1).refine((value) => {
  const match = numericTaskIdPattern.exec(value)
  return match === null || Number.isSafeInteger(Number(match[1]))
}, { message: 'numeric task id suffix must be a safe integer' }).transform(value => toTeamTaskId(value))
const teamMessageIdSchema = z.string().min(1).transform(value => toTeamMessageId(value))
const teamWaveIdSchema = z.string().min(1).transform(value => toTeamWaveId(value))
const teamSpanIdSchema = z.string().min(1).transform(value => toTeamSpanId(value))
const teamHandoffIdSchema = z.string().min(1).transform(value => toTeamHandoffId(value))
const teamInsightIdSchema = z.string().min(1).transform(value => toTeamInsightId(value))

const coreContentBlockTypes = new Set(['text', 'reasoning', 'image', 'tool-call', 'tool-result'])
const imageAttachmentSchema = z.object({
  attachmentId: z.string().min(1),
  mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  bytes: nonNegativeSafeInteger,
  width: positiveSafeInteger,
  height: positiveSafeInteger,
  name: z.string().optional(),
}).strict()

// Validate the listed variants; retired tool-result tags cannot enter the
// merge-extensible fallback for JSON-decoded plugin content.
const contentBlockSchema: z.ZodType<ContentBlock> = z.lazy(() => z.union([
  z.object({ type: z.literal('text'), text: z.string() }).strict(),
  z.object({ type: z.literal('reasoning'), text: z.string() }).strict(),
  z.object({ type: z.literal('image'), attachment: imageAttachmentSchema }).strict(),
  z.object({
    type: z.literal('tool-call'),
    id: z.string().min(1),
    name: z.string(),
    arguments: z.string(),
  }).strict(),
  // Keep unknown JSON objects by reference; loose-object parsing drops their own __proto__ keys.
  z.custom<ContentBlock>((value) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
    const type = (value as { type?: unknown }).type
    return typeof type === 'string' && type.length > 0 && !coreContentBlockTypes.has(type)
  }),
])) as z.ZodType<ContentBlock>

const orgMemberIdentityShape = {
  residentId: z.string().optional(),
  displayName: z.string().optional(),
  roleTitle: z.string().optional(),
  teamId: z.string().optional(),
  teamName: z.string().optional(),
  ownerId: z.string().optional(),
  avatarSeed: z.string().optional(),
}

const teamMemberSnapshotSchema = z.object({
  id: sessionIdSchema,
  name: z.string(),
  description: z.string(),
  provider: z.string(),
  context: z.enum(['fresh', 'fork']),
  phase: z.enum(['provisioning', 'active', 'failed']),
  model: z.string().optional(),
  error: z.string().optional(),
  ...orgMemberIdentityShape,
}).strict() as z.ZodType<TeamMemberSnapshot>

const teamTaskSnapshotSchema = z.object({
  id: teamTaskIdSchema,
  revision: positiveSafeInteger,
  subject: z.string(),
  description: z.string(),
  status: z.enum(['pending', 'in_progress', 'completed', 'deleted']),
  ownerId: sessionIdSchema.optional(),
  blockedBy: z.array(teamTaskIdSchema),
  writeScopes: z.array(z.string()),
}).strict() as z.ZodType<TeamTaskSnapshot>

const teamMessageSnapshotSchema = z.object({
  id: teamMessageIdSchema,
  senderId: sessionIdSchema,
  senderName: z.string(),
  targetId: sessionIdSchema,
  content: z.array(contentBlockSchema),
}).strict() as z.ZodType<TeamMessageSnapshot>

const swarmWaveSnapshotSchema = z.object({
  id: teamWaveIdSchema,
  label: z.string(),
  status: z.enum(['queued', 'running', 'completed', 'failed']),
  taskIds: z.array(teamTaskIdSchema),
  memberNames: z.array(z.string()),
  parentAgent: z.string(),
  startedAt: nonNegativeSafeInteger,
  endedAt: nonNegativeSafeInteger.optional(),
  summary: z.string().optional(),
}).strict() as z.ZodType<SwarmWaveSnapshot>

const swarmSpanSnapshotSchema = z.object({
  id: teamSpanIdSchema,
  parentSpanId: teamSpanIdSchema.optional(),
  agentId: z.string(),
  agentName: z.string(),
  kind: z.enum(['orchestrator', 'worker', 'tool', 'handoff', 'synthesis']),
  label: z.string(),
  startMs: nonNegativeSafeInteger,
  endMs: nonNegativeSafeInteger.optional(),
  durationMs: nonNegativeSafeInteger.optional(),
  tokenIn: nonNegativeSafeInteger,
  tokenOut: nonNegativeSafeInteger,
  status: z.enum(['running', 'ok', 'error']),
  depth: nonNegativeSafeInteger,
}).strict() as z.ZodType<SwarmSpanSnapshot>

const swarmContextPacketSchema = z.object({
  objective: z.string(),
  constraints: z.array(z.string()),
  keyFacts: z.array(z.string()),
  artifactPaths: z.array(z.string()),
  openQuestions: z.array(z.string()).optional(),
  tokenBudget: positiveSafeInteger,
  compressionRatio: z.number().finite().min(0).max(1),
  droppedNoiseSummary: z.string().optional(),
}).strict() as z.ZodType<SwarmContextPacket>

const swarmHandoffSnapshotSchema = z.object({
  id: teamHandoffIdSchema,
  fromAgent: z.string(),
  toAgent: z.string(),
  timestamp: nonNegativeSafeInteger,
  packet: swarmContextPacketSchema,
  taskId: teamTaskIdSchema.optional(),
}).strict() as z.ZodType<SwarmHandoffSnapshot>

const swarmInsightSnapshotSchema = z.object({
  id: teamInsightIdSchema,
  key: z.string().min(1),
  kind: z.enum(['fact', 'decision', 'artifact', 'risk']),
  summary: z.string(),
  authorAgent: z.string(),
  confidence: z.number().finite().min(0).max(1),
  tags: z.array(z.string()),
  linksTo: z.array(z.string()),
  timestamp: nonNegativeSafeInteger,
  revision: positiveSafeInteger,
}).strict() as z.ZodType<SwarmInsightSnapshot>

const swarmAgentStateSchema = z.enum([
  'idle',
  'planning',
  'executing',
  'handoff',
  'waiting',
  'verifying',
  'done',
  'error',
])

const swarmStateTransitionSnapshotSchema = z.object({
  agentName: z.string(),
  from: swarmAgentStateSchema,
  to: swarmAgentStateSchema,
  timestamp: nonNegativeSafeInteger,
  reason: z.string().optional(),
}).strict() as z.ZodType<SwarmStateTransitionSnapshot>

const teamEventSelectorSchema = z.object({
  version: nonNegativeSafeInteger,
  teamId: teamIdSchema,
}).loose()

const teamMemberEventSchema = z.object({
  version: z.literal(2),
  teamId: teamIdSchema,
  member: teamMemberSnapshotSchema,
}).strict() as z.ZodType<SessionEventMap['team/member']>

const teamTaskEventSchema = z.object({
  version: z.literal(2),
  teamId: teamIdSchema,
  task: teamTaskSnapshotSchema,
}).strict() as z.ZodType<SessionEventMap['team/task']>

const teamMessageQueuedEventSchema = z.object({
  version: z.literal(2),
  teamId: teamIdSchema,
  message: teamMessageSnapshotSchema,
}).strict() as z.ZodType<SessionEventMap['team/message/queued']>

const teamMessageDeliveredEventSchema = z.object({
  version: z.literal(2),
  teamId: teamIdSchema,
  messageId: teamMessageIdSchema,
  targetId: sessionIdSchema,
}).strict() as z.ZodType<SessionEventMap['team/message/delivered']>

const teamWaveEventSchema = z.object({
  version: z.literal(2),
  teamId: teamIdSchema,
  wave: swarmWaveSnapshotSchema,
}).strict() as z.ZodType<SessionEventMap['team/wave']>

const teamSpanEventSchema = z.object({
  version: z.literal(2),
  teamId: teamIdSchema,
  span: swarmSpanSnapshotSchema,
}).strict() as z.ZodType<SessionEventMap['team/span']>

const teamHandoffEventSchema = z.object({
  version: z.literal(2),
  teamId: teamIdSchema,
  handoff: swarmHandoffSnapshotSchema,
}).strict() as z.ZodType<SessionEventMap['team/handoff']>

const teamInsightEventSchema = z.object({
  version: z.literal(2),
  teamId: teamIdSchema,
  insight: swarmInsightSnapshotSchema,
}).strict() as z.ZodType<SessionEventMap['team/insight']>

const teamStateEventSchema = z.object({
  version: z.literal(2),
  teamId: teamIdSchema,
  transition: swarmStateTransitionSnapshotSchema,
}).strict() as z.ZodType<SessionEventMap['team/state']>

/**
 * Current Team state selected by durable Team identity. Every applied Team
 * event produces a new state object and replaces only the collection it
 * touched; untouched collections keep their references.
 */
export interface TeamState {
  readonly id: TeamId
  readonly members: readonly TeamMemberSnapshot[]
  readonly tasks: readonly TeamTaskSnapshot[]
  readonly messages: readonly TeamMessageSnapshot[]
  readonly delivered: readonly TeamMessageId[]
  readonly waves: readonly SwarmWaveSnapshot[]
  readonly spans: readonly SwarmSpanSnapshot[]
  readonly handoffs: readonly SwarmHandoffSnapshot[]
  readonly insights: readonly SwarmInsightSnapshot[]
  readonly stateTransitions: readonly SwarmStateTransitionSnapshot[]
  readonly nextTaskNumber: number
}

/**
 * Construct empty state for one Team identity.
 * @param rootId - root Session identity.
 * @returns empty Team state.
 */
export function emptyTeamState(rootId: SessionId): TeamProjectionState {
  return {
    id: toTeamId(rootId),
    members: [],
    tasks: [],
    messages: [],
    delivered: [],
    waves: [],
    spans: [],
    handoffs: [],
    insights: [],
    stateTransitions: [],
    nextTaskNumber: 1,
  }
}

/** Checkpoint-safe state for the Team owned by the projected Session. */
export interface TeamProjectionState extends TeamState {
  readonly failure?: string
}

declare module '@moonweaveai/dsh-session-projection/types' {
  interface SessionProjectionStateMap {
    agentTeam: TeamProjectionState
  }
}

const teamProjectionEntrySchema = z.object({
  id: teamIdSchema,
  members: z.array(teamMemberSnapshotSchema),
  tasks: z.array(teamTaskSnapshotSchema),
  messages: z.array(teamMessageSnapshotSchema),
  delivered: z.array(teamMessageIdSchema),
  waves: z.array(swarmWaveSnapshotSchema),
  spans: z.array(swarmSpanSnapshotSchema),
  handoffs: z.array(swarmHandoffSnapshotSchema),
  insights: z.array(swarmInsightSnapshotSchema),
  stateTransitions: z.array(swarmStateTransitionSnapshotSchema),
  nextTaskNumber: positiveSafeInteger,
  failure: z.string().optional(),
}).strict() as z.ZodType<TeamProjectionState>

/** Whether one event belongs to the Team domain. */
export type TeamEventType =
  | 'team/member'
  | 'team/task'
  | 'team/message/queued'
  | 'team/message/delivered'
  | 'team/wave'
  | 'team/span'
  | 'team/handoff'
  | 'team/insight'
  | 'team/state'

/** One event owned by the Team domain. */
type TeamSessionEvent = SessionEvent<TeamEventType>

/**
 * Test whether a Session event belongs to the Team domain.
 * @param event - candidate Session event.
 * @returns whether the event has a Team-owned type.
 */
export function isTeamEvent(event: SessionEvent): event is TeamSessionEvent {
  return event.type === 'team/member'
    || event.type === 'team/task'
    || event.type === 'team/message/queued'
    || event.type === 'team/message/delivered'
    || event.type === 'team/wave'
    || event.type === 'team/span'
    || event.type === 'team/handoff'
    || event.type === 'team/insight'
    || event.type === 'team/state'
}

/** Decode one persisted Team value and retain the schema failure as its cause. */
function parsePersisted<T>(type: TeamEventType, schema: z.ZodType<T>, value: unknown): T {
  try {
    return schema.parse(value)
  } catch (error: unknown) {
    throw new Error(`persisted Agent Teams ${type} payload is invalid`, { cause: error })
  }
}

/** Decode the complete current-version payload selected by one Team event type. */
function parseCurrentTeamEvent(event: TeamSessionEvent): TeamSessionEvent {
  switch (event.type) {
    case 'team/member':
      return { ...event, data: parsePersisted(event.type, teamMemberEventSchema, event.data) }
    case 'team/task':
      return { ...event, data: parsePersisted(event.type, teamTaskEventSchema, event.data) }
    case 'team/message/queued':
      return { ...event, data: parsePersisted(event.type, teamMessageQueuedEventSchema, event.data) }
    case 'team/message/delivered':
      return { ...event, data: parsePersisted(event.type, teamMessageDeliveredEventSchema, event.data) }
    case 'team/wave':
      return { ...event, data: parsePersisted(event.type, teamWaveEventSchema, event.data) }
    case 'team/span':
      return { ...event, data: parsePersisted(event.type, teamSpanEventSchema, event.data) }
    case 'team/handoff':
      return { ...event, data: parsePersisted(event.type, teamHandoffEventSchema, event.data) }
    case 'team/insight':
      return { ...event, data: parsePersisted(event.type, teamInsightEventSchema, event.data) }
    case 'team/state':
      return { ...event, data: parsePersisted(event.type, teamStateEventSchema, event.data) }
    /* v8 ignore next 2 -- TeamEventType is closed and every member is handled above. */
    default:
      return event
  }
}

function applyProjectionEvent(state: TeamProjectionState, event: SessionEvent): TeamProjectionState {
  if (state.failure !== undefined) return state
  if (!isTeamEvent(event)) return state
  try {
    const selector = parsePersisted(event.type, teamEventSelectorSchema, event.data)
    if (selector.teamId !== state.id) return state
    if (selector.version !== 2) {
      throw new Error(`unsupported Agent Teams event version ${String(selector.version)}`)
    }
    return applyCurrentTeamEvent(state, parseCurrentTeamEvent(event))
  } catch (error: unknown) {
    /* v8 ignore next -- the owned Team transition throws Error instances. */
    return { ...state, failure: error instanceof Error ? error.message : String(error) }
  }
}

function replaceAt<T>(items: readonly T[], index: number, item: T): T[] {
  const next = [...items]
  if (index < 0) next.push(item)
  else next[index] = item
  return next
}

function applyCurrentTeamEvent(state: TeamProjectionState, event: TeamSessionEvent): TeamProjectionState {
  switch (event.type) {
    case 'team/member': {
      const member = event.data.member
      const index = state.members.findIndex(candidate => candidate.id === member.id)
      const prior = state.members[index]
      const named = state.members.find(candidate => candidate.name === member.name)
      if (named !== undefined && named.id !== member.id) {
        throw new Error(`teammate name "${member.name}" is reused by another member`)
      }
      if (prior === undefined) {
        if (member.phase !== 'provisioning') throw new Error(`teammate "${member.name}" must begin provisioning`)
      } else {
        if (prior.name !== member.name || prior.provider !== member.provider || prior.context !== member.context) {
          throw new Error(`teammate "${member.id}" changed immutable identity fields`)
        }
        if (prior.phase !== 'provisioning' || member.phase === 'provisioning') {
          throw new Error(`teammate "${member.name}" has an invalid ${prior.phase} -> ${member.phase} transition`)
        }
      }
      return { ...state, members: replaceAt(state.members, index, member) }
    }
    case 'team/task': {
      const task = event.data.task
      const index = state.tasks.findIndex(candidate => candidate.id === task.id)
      const prior = state.tasks[index]
      if (prior === undefined && task.revision !== 1) {
        throw new Error(`team task "${task.id}" must begin at revision 1`)
      }
      if (prior !== undefined && task.revision !== prior.revision + 1) {
        throw new Error(`team task "${task.id}" revision is not contiguous`)
      }
      assertTaskGraphCandidate(state.tasks, task)
      let nextTaskNumber = state.nextTaskNumber
      const match = numericTaskIdPattern.exec(task.id)
      if (match !== null) {
        const number = Number(match[1])
        nextTaskNumber = Math.max(
          nextTaskNumber,
          number === Number.MAX_SAFE_INTEGER ? number : number + 1,
        )
      }
      return { ...state, tasks: replaceAt(state.tasks, index, task), nextTaskNumber }
    }
    case 'team/message/queued': {
      const message = event.data.message
      if (state.messages.some(candidate => candidate.id === message.id)) {
        throw new Error(`team message "${message.id}" was queued twice`)
      }
      return { ...state, messages: [...state.messages, message] }
    }
    case 'team/message/delivered': {
      const queued = state.messages.find(message => message.id === event.data.messageId)
      if (queued === undefined) throw new Error(`team message "${event.data.messageId}" was delivered before queueing`)
      if (queued.targetId !== event.data.targetId) throw new Error(`team message "${event.data.messageId}" target changed`)
      if (state.delivered.includes(event.data.messageId)) throw new Error(`team message "${event.data.messageId}" was delivered twice`)
      return { ...state, delivered: [...state.delivered, event.data.messageId] }
    }
    case 'team/wave': {
      const wave = event.data.wave
      const index = state.waves.findIndex(candidate => candidate.id === wave.id)
      return { ...state, waves: replaceAt(state.waves, index, wave) }
    }
    case 'team/span': {
      const span = event.data.span
      const index = state.spans.findIndex(candidate => candidate.id === span.id)
      return { ...state, spans: replaceAt(state.spans, index, span) }
    }
    case 'team/handoff': {
      const handoff = event.data.handoff
      const index = state.handoffs.findIndex(candidate => candidate.id === handoff.id)
      return { ...state, handoffs: replaceAt(state.handoffs, index, handoff) }
    }
    case 'team/insight': {
      const insight = event.data.insight
      const index = state.insights.findIndex(candidate => candidate.id === insight.id || candidate.key === insight.key)
      return { ...state, insights: replaceAt(state.insights, index, insight) }
    }
    case 'team/state': {
      return { ...state, stateTransitions: [...state.stateTransitions, event.data.transition] }
    }
    /* v8 ignore next 2 -- TeamEventType is closed and every member is handled above. */
    default:
      return state
  }
}

const teamMemberProjectionSchema = z.object({
  id: sessionIdSchema,
  name: z.string(),
  role: z.enum(['lead', 'teammate']),
  phase: z.enum(['provisioning', 'active', 'failed']),
  description: z.string().optional(),
  model: z.string().optional(),
  error: z.string().optional(),
  ...orgMemberIdentityShape,
}).strict() as z.ZodType<TeamMemberProjection>

const teamTaskViewSchema = z.object({
  id: teamTaskIdSchema,
  revision: positiveSafeInteger,
  subject: z.string(),
  description: z.string(),
  status: z.enum(['pending', 'in_progress', 'completed', 'deleted']),
  blockedBy: z.array(teamTaskIdSchema),
  writeScopes: z.array(z.string()),
  ownerName: z.string().optional(),
  ready: z.boolean(),
  writeScopeWarnings: z.array(z.string()),
}).strict() as z.ZodType<TeamTaskView>

const teamProjectionSchema = z.object({
  members: z.array(teamMemberProjectionSchema),
  tasks: z.array(teamTaskViewSchema),
  waves: z.array(swarmWaveSnapshotSchema).optional(),
  spans: z.array(swarmSpanSnapshotSchema).optional(),
  handoffs: z.array(swarmHandoffSnapshotSchema).optional(),
  insights: z.array(swarmInsightSnapshotSchema).optional(),
  stateTransitions: z.array(swarmStateTransitionSnapshotSchema).optional(),
  failure: z.string().optional(),
}).strict() as z.ZodType<TeamProjection>

interface CachedProjectionEntry {
  readonly waves: readonly SwarmWaveSnapshot[]
  readonly spans: readonly SwarmSpanSnapshot[]
  readonly handoffs: readonly SwarmHandoffSnapshot[]
  readonly insights: readonly SwarmInsightSnapshot[]
  readonly stateTransitions: readonly SwarmStateTransitionSnapshot[]
  readonly view: TeamProjection
}

/** Client views keyed by the projected collections they were derived from. */
const teamProjectionViews = new WeakMap<readonly TeamMemberSnapshot[], WeakMap<readonly TeamTaskSnapshot[], CachedProjectionEntry>>()

function pickOrgFields(source: OrgMemberIdentity): OrgMemberIdentity {
  return {
    ...source.residentId === undefined ? {} : { residentId: source.residentId },
    ...source.displayName === undefined ? {} : { displayName: source.displayName },
    ...source.roleTitle === undefined ? {} : { roleTitle: source.roleTitle },
    ...source.teamId === undefined ? {} : { teamId: source.teamId },
    ...source.teamName === undefined ? {} : { teamName: source.teamName },
    ...source.ownerId === undefined ? {} : { ownerId: source.ownerId },
    ...source.avatarSeed === undefined ? {} : { avatarSeed: source.avatarSeed },
  }
}

function buildTeamProjection(state: TeamProjectionState): TeamProjection {
  const rootId = brandString<SessionId>(state.id)
  const members: TeamMemberProjection[] = [{ id: rootId, name: 'lead', role: 'lead', phase: 'active' }]
  for (const member of state.members) {
    members.push({
      id: member.id,
      name: member.name,
      role: 'teammate',
      phase: member.phase,
      ...member.description.length > 0 ? { description: member.description } : {},
      ...pickOrgFields(member),
      ...member.model === undefined ? {} : { model: member.model },
      ...member.error === undefined ? {} : { error: member.error },
    })
  }
  return {
    members,
    tasks: state.tasks
      .filter(task => task.status !== 'deleted')
      .map(task => projectTaskView(state, task)),
    ...state.waves.length === 0 ? {} : { waves: [...state.waves] },
    ...state.spans.length === 0 ? {} : { spans: [...state.spans] },
    ...state.handoffs.length === 0 ? {} : { handoffs: [...state.handoffs] },
    ...state.insights.length === 0 ? {} : { insights: [...state.insights] },
    ...state.stateTransitions.length === 0 ? {} : { stateTransitions: [...state.stateTransitions] },
    ...state.failure === undefined ? {} : { failure: state.failure },
  }
}

/**
 * Overlay resolved Org Resident identity fields onto the Lead row of a Team projection.
 * @param view - base durable Team projection.
 * @param leadOrg - optional Org identity and configured model resolved for the Lead Session.
 * @returns original view when no Org metadata applies, otherwise a view with the enriched Lead row.
 */
export function withLeadOrgIdentity(
  view: TeamProjection,
  leadOrg: (OrgMemberIdentity & { readonly model?: string }) | undefined,
): TeamProjection {
  if (leadOrg === undefined) return view
  const fields = pickOrgFields(leadOrg)
  const hasOrg = Object.keys(fields).length > 0 || leadOrg.model !== undefined
  const lead = view.members[0]
  if (!hasOrg || lead === undefined) return view
  const enrichedLead: TeamMemberProjection = {
    ...lead,
    ...fields,
    ...leadOrg.model === undefined ? {} : { model: leadOrg.model },
  }
  return {
    ...view,
    members: [enrichedLead, ...view.members.slice(1)],
  }
}

/**
 * Durable client view of one Team state. Mailbox-only state changes reuse the
 * previous view reference, so the live drive publishes nothing for them.
 * A failure is terminal: later events retain the failed state reference and
 * do not republish its view.
 * @param state - current Team state.
 * @returns the roster, non-deleted task board, and swarm telemetry, plus any projection failure.
 */
export function teamProjectionView(state: TeamProjectionState): TeamProjection {
  if (state.failure !== undefined) return buildTeamProjection(state)
  let byTasks = teamProjectionViews.get(state.members)
  if (byTasks === undefined) {
    byTasks = new WeakMap()
    teamProjectionViews.set(state.members, byTasks)
  }
  const cached = byTasks.get(state.tasks)
  if (cached !== undefined
    && cached.waves === state.waves
    && cached.spans === state.spans
    && cached.handoffs === state.handoffs
    && cached.insights === state.insights
    && cached.stateTransitions === state.stateTransitions) {
    return cached.view
  }
  const view = buildTeamProjection(state)
  byTasks.set(state.tasks, {
    waves: state.waves,
    spans: state.spans,
    handoffs: state.handoffs,
    insights: state.insights,
    stateTransitions: state.stateTransitions,
    view,
  })
  return view
}

/** Team projection selected by the projected Session identity; the wire view carries durable roster, task, and swarm telemetry state. */
export const teamProjectionDefinition = {
  key: 'agentTeam',
  stateVersion: 5,
  stateSchema: teamProjectionEntrySchema,
  init: header => emptyTeamState(header.id),
  apply: applyProjectionEvent,
  wire: { viewSchema: teamProjectionSchema, view: teamProjectionView },
} satisfies ProjectionDefinition<'agentTeam', TeamProjectionState>
