/**
 * Shared ports and helpers of the communication kinds: the services they read, the person-id convention, entity
 * construction, paging, and the mapping from owner-service errors to `invalid` results.
 * @module @moonweaveai/orsus-experimental-workspace-comms/core
 */

import type { Context } from '@moonweaveai/cordis'
import type { AutonomyAllowanceService } from '@moonweaveai/orsus-experimental-autonomy'
import { AutonomyError } from '@moonweaveai/orsus-experimental-autonomy'
import { HumanInboxError, type HumanInboxService, type MemberRef } from '@moonweaveai/orsus-experimental-human-inbox'
import type { ResidentService } from '@moonweaveai/orsus-experimental-resident'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { ChannelId, SpaceChatError, type BusEnvelope, type EnvelopeId, type SpaceChatService } from '@moonweaveai/orsus-experimental-space-chat'
import type { ToolCallId } from '@moonweaveai/orsus-llm/brand'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { AskUserQuestionAnswer } from '@moonweaveai/orsus-user-questions/types'
import type SpaceRegistry from '@moonweaveai/orsus-space'
import type { Domain } from '@moonweaveai/orsus-storage-domain'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import {
  EntityId, WorkspaceActionInvalid, type EntityFilter, type EntityPage, type EntityPatch, type EntityRefResolution,
  resolveEntityRefAmong, type EntitySummary, type WorkspaceActor, type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import type { FloorController } from './floor-controller.ts'
import type { MissionScheduler } from './mission-scheduler.ts'
import type { RevisionBook } from './revisions.ts'
import type { workspaceCommsSpec } from './schema.ts'
import type { SwarmHistoryService } from './swarm-history.ts'
import type { GroupActiveWave, GroupFloorQueue, GroupLiveActivity } from './types.ts'

/** Deployment settings the kinds read. */
export interface CommsLimits {
  /** Most recent messages of each conversation that `query` lists. */
  readonly historyWindow: number
  /** Maximum combined user and assistant text characters shared in one session excerpt. */
  readonly sessionExcerptChars: number
  /** Most Inbox items `query` lists for a member. */
  readonly inboxWindow: number
  /** Most Agents of one conversation that work at the same time. */
  readonly agentsAtOnce: number
  /** Time a turn may log and stream nothing, while it waits for nobody, before it is cancelled. */
  readonly turnSilenceMs: number
  /** The same limit while one of the turn's tool calls is running. */
  readonly toolSilenceMs: number
}

/** Services and settings the communication kinds are built on. */
export interface CommsContext {
  readonly chat: SpaceChatService
  readonly inbox: HumanInboxService
  readonly allowances: AutonomyAllowanceService
  readonly residents: Pick<ResidentService, 'get' | 'list'> & Partial<Pick<ResidentService, 'onChange' | 'threads'>>
  readonly registry: Pick<SpaceRegistry, 'listMembers' | 'listSpaces' | 'getPrincipal'>
    & Partial<Pick<SpaceRegistry, 'hasLeftSpace' | 'isLocalOwnerPrincipal' | 'getAccountScope'>>
  readonly domain: Domain<typeof workspaceCommsSpec>
  readonly revs: RevisionBook
  readonly workspace: WorkspaceDomainService
  /** Delivers an answer to the Session that asked a question; false when no continued question matches. */
  readonly deliverAnswer: (call: { readonly sessionId: SessionId; readonly callId: ToolCallId }, answer: AskUserQuestionAnswer) => boolean
  /** Looks up the bus envelope a projected message mirrors, when the agent bus is mounted. */
  readonly envelope?: (envelopeId: EnvelopeId, author: MemberRef) => BusEnvelope | undefined
  /** Residents currently generating a reply in a conversation. */
  readonly typingAgents?: (channelId: string) => readonly string[]
  /** Live execution activity of Residents active in a conversation. */
  readonly liveActivities?: (channelId: string) => readonly GroupLiveActivity[]
  /** Active collaboration wave running in a conversation, when any. */
  readonly activeWave?: (channelId: string) => GroupActiveWave | undefined
  /** Active sequential floor queue in a conversation, when one or more agents are speaking or queued. */
  readonly floorQueue?: (channelId: string) => GroupFloorQueue | undefined
  /** Per-channel sequential floor controller, when mounted. */
  readonly floorController?: FloorController | undefined
  /** Cybernetic blackboard mission scheduler, when mounted. */
  readonly missionScheduler?: MissionScheduler | undefined
  /** Durable Space-partitioned Swarm history index, when mounted. */
  readonly swarmHistory?: SwarmHistoryService | undefined
  /** Wait for an in-flight assistant message write on `sessionId` to commit to SpaceChat before advancing turns. */
  readonly awaitPendingReply?: (sessionId: string) => Promise<void> | undefined
  /** Sync Resident autonomy presets onto any open `chat:<channelId>` sessions before delivering a turn. */
  readonly syncChatPermissions?: (channelId: string, residentIds: readonly string[]) => void
  /** Notifies the reply bridge when a message is delivered to a Resident chat session. */
  readonly onDelivered?: (channelId: ChannelId, resident: ResidentId, sessionId: string) => void
  /** Notifies the reply bridge when a human posts in a channel, resetting peer handoff hop budgets. */
  readonly onHumanMessage?: (channelId: string) => void
  /** Optional Host Cordis context for coordinator LLM routing and dynamic planning. */
  readonly ctx?: Context | undefined
  /** Whether a product Session currently has an active agent handle. */
  readonly isSessionActive?: (sessionId: string) => boolean
  /** Bind a product Session to a Resident charter on the live Host Agent when available. */
  readonly bindSessionResident?: (sessionId: SessionId, residentId: ResidentId) => Promise<void> | void
  /** Create or resolve a product Session id when a work session specifies a workspace cwd. */
  readonly ensureProductSession?: (request: {
    readonly sessionId?: string
    readonly agent: ResidentId
    readonly cwd?: string
  }) => Promise<string | undefined>
  readonly now: () => number
  readonly limits: CommsLimits
}

/**
 * Member reference of an actor.
 * @param actor - acting or viewing member or agent.
 * @returns the reference the owner services take.
 */
export function refOf(actor: WorkspaceActor): MemberRef {
  return actor.kind === 'human' ? { kind: 'human', principal: actor.id } : { kind: 'agent', resident: ResidentId(actor.id) }
}

/**
 * Person id of a member reference: the principal id of a human or the resident id of an agent.
 * @param member - member reference.
 * @returns the id the entities carry.
 */
export function idOf(member: MemberRef): string {
  return member.kind === 'human' ? member.principal : member.resident
}

/**
 * Member reference of a person id.
 * @param c - communication context.
 * @param id - principal id or resident id.
 * @returns an agent reference when a resident has the id, otherwise a human reference.
 */
export function personRef(c: CommsContext, id: string): MemberRef {
  return c.residents.get(ResidentId(id)) === undefined ? { kind: 'human', principal: id } : { kind: 'agent', resident: ResidentId(id) }
}

/**
 * Display name of a person.
 * @param c - communication context.
 * @param id - principal id or resident id.
 * @returns the resident name, the principal's display name, or the id when neither is known.
 */
export function nameOf(c: CommsContext, id: string): string {
  return c.residents.get(ResidentId(id))?.name ?? c.registry.getPrincipal(id)?.displayName ?? id
}

/**
 * Whether the person is an agent that no longer acts.
 * @param c - communication context.
 * @param id - person id.
 * @returns true for an archived resident.
 */
export function isRetired(c: CommsContext, id: string): boolean {
  return c.residents.get(ResidentId(id))?.state === 'archived'
}

/**
 * Whether an active person has the id.
 * @param c - communication context.
 * @param id - person id.
 * @returns true for an active resident or a human that some Space lists as an active member.
 */
export function isActivePerson(c: CommsContext, id: string): boolean {
  const resident = c.residents.get(ResidentId(id))
  if (resident !== undefined) return resident.state === 'active'
  return c.registry.listSpaces().some(space => !space.deleted && c.registry.listMembers(space.id).some(member => member.principalId === id && member.status === 'active'))
}

/**
 * Spaces whose members observe a change of an entity that concerns these people.
 * @param c - communication context.
 * @param members - people the entity concerns.
 * @returns Space ids, without duplicates.
 */
export function spacesOf(c: CommsContext, members: readonly MemberRef[]): string[] {
  const spaces = new Set<string>()
  for (const member of members) {
    if (member.kind === 'agent') {
      const space = c.residents.get(member.resident)?.charter.personaPage.spaceId
      if (space !== undefined) spaces.add(space)
      continue
    }
    for (const space of c.registry.listSpaces()) {
      if (!space.deleted && c.registry.listMembers(space.id).some(row => row.principalId === member.principal)) spaces.add(space.id)
    }
  }
  return [...spaces]
}

/**
 * Whether a human member is an active participant of a shared group conversation backed by `sessionId`.
 * @param c - communication context.
 * @param sessionId - product Session id.
 * @param memberId - human principal id.
 * @returns true when an active group channel containing `memberId` links or runs `sessionId`.
 */
export function isSharedGroupSession(c: CommsContext, sessionId: string, memberId: string): boolean {
  return c.chat.groupHoldsSession(sessionId, { kind: 'human', principal: memberId })
}

/**
 * Whether a human member owns a product Session as its recorded starter or, when unrecorded, as the person at the Host.
 * @param c - communication context.
 * @param spaceId - Space in which the caller acts.
 * @param sessionId - product Session id.
 * @param memberId - human principal id.
 * @returns true when `memberId` owns `sessionId` in `spaceId`.
 */
export function mayMemberOwnProductSession(
  c: CommsContext,
  spaceId: string,
  sessionId: string,
  memberId: string,
): boolean {
  if (c.registry.hasLeftSpace?.(spaceId, memberId) === true) return false
  const members = c.registry.listMembers(spaceId).filter(member => member.status === 'active')
  const role = members.find(member => member.principalId === memberId)?.role
  const memberIsLocalOwner = memberId === 'owner' || c.registry.isLocalOwnerPrincipal?.(memberId) === true
  if (!memberIsLocalOwner && role !== 'owner' && role !== 'admin' && role !== 'member') return false
  const starter = c.ctx?.get('spaceRoot')?.starterOfSession(sessionId)
  if (starter !== undefined) {
    if (starter === memberId) return true
    const starterIsLocalOwner = starter === 'owner' || c.registry.isLocalOwnerPrincipal?.(starter) === true
    return starterIsLocalOwner && memberIsLocalOwner
  }
  const account = c.registry.getAccountScope?.()
  if (account?.mode === 'signed-out') return false
  if (account?.mode === 'account') {
    if (memberId === account.principalId) return true
    if (memberId === 'owner') {
      return members.some(member => member.principalId === account.principalId && member.role === 'owner')
    }
    return false
  }
  if (memberIsLocalOwner) return true
  if (members.length === 0) return true
  if (members.some(member => c.registry.isLocalOwnerPrincipal?.(member.principalId) === true)) return false
  const owners = members.filter(member => member.role === 'owner')
  return owners.length === 1 && owners[0]?.principalId === memberId
}

/**
 * Throw the `invalid` result of a request problem.
 * @param key - dictionary key of the reason.
 * @param params - values the entry interpolates.
 * @throws WorkspaceActionInvalid always.
 */
export function refuse(key: string, params?: Readonly<Record<string, string | number | boolean>>): never {
  throw new WorkspaceActionInvalid(params === undefined ? { key } : { key, params })
}

/**
 * Run an owner-service call and turn its typed failure into an `invalid` result with the owner's code as the key.
 * A failure the owner did not intend to report stays a thrown error.
 * @param call - the owner-service call.
 * @returns the call's value.
 * @throws WorkspaceActionInvalid for a chat, Inbox, or autonomy failure.
 */
export async function guard<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    if (error instanceof SpaceChatError) refuse(`chat.${error.code}`, { detail: error.message })
    if (error instanceof HumanInboxError) refuse(`inbox.${error.code}`, { detail: error.message })
    if (error instanceof AutonomyError) refuse(`autonomy.${error.code}`, { detail: error.message })
    throw error
  }
}

/**
 * Build one entity. Fields that are undefined are left out, because entities are plain JSON.
 * @param c - communication context.
 * @param kind - entity kind.
 * @param id - entity id.
 * @param fields - the kind's fields.
 * @returns the entity with its current revision.
 */
export function entityOf(
  c: CommsContext, kind: string, id: string, fields: Readonly<Record<string, JsonValue | undefined>>,
): WorkspaceEntity {
  const clean: Record<string, JsonValue> = {}
  for (const [name, value] of Object.entries(fields)) if (value !== undefined) clean[name] = value
  return { ...clean, id: EntityId(id), rev: c.revs.current(kind, id) }
}

/**
 * Patch of a changed entity, with the revision it has now.
 * @param c - communication context.
 * @param kind - entity kind.
 * @param id - entity id.
 * @returns a `put` patch.
 */
export function putPatch(c: CommsContext, kind: string, id: string): EntityPatch {
  return { kind, id: EntityId(id), rev: c.revs.current(kind, id), op: 'put' }
}

/**
 * Cut one page out of an ordered list. The cursor is the offset of the next item.
 * @param items - every matching entity in listing order.
 * @param filter - page selection.
 * @returns the page.
 */
export function pageOf(items: readonly WorkspaceEntity[], filter: EntityFilter): EntityPage {
  const start = filter.cursor === undefined ? 0 : Number(filter.cursor)
  const end = filter.limit === undefined ? items.length : start + filter.limit
  return { items: items.slice(start, end), nextCursor: end < items.length ? String(end) : null }
}

/**
 * Read one string filter field.
 * @param filter - page selection.
 * @param name - field of `where`.
 * @returns the value when it is a string.
 */
export function whereText(filter: EntityFilter, name: string): string | undefined {
  const value = filter.where?.[name]
  return typeof value === 'string' ? value : undefined
}

/**
 * Count one change of an entity this package stores itself and describe it as a patch.
 * @param c - communication context.
 * @param kind - entity kind.
 * @param id - entity id.
 * @param op - `put` for a new or changed entity, `drop` for a removed one.
 * @returns the patch with the new revision.
 */
export function bumpPatch(
  c: CommsContext, kind: string, id: string, op: 'put' | 'drop' = 'put',
): EntityPatch {
  return { kind, id: EntityId(id), rev: c.revs.bump(kind, id), op }
}

/**
 * Drop `undefined` members so a projection is plain JSON.
 * @param value - a projected object or array.
 * @returns the same data as JSON.
 */
export function plain(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
const OPAQUE_PREFIX_RE = /^(?:ses|msg|cp|ch|grp|dm|inb|alw|res|usr|spc)[_-][0-9a-z_-]{6,}$/iu

/**
 * Format a canonical `orsus://<kind>/<id>` entity URI without extra runtime package imports.
 * @param kind - entity kind name.
 * @param id - entity identifier.
 * @returns canonical URI string.
 */
export function entityHref(kind: string, id: string): string {
  return `orsus://${kind}/${encodeURIComponent(id)}`
}

/**
 * Check whether a string looks like a bare opaque identifier (UUID or prefixed token) rather than a human title.
 * @param value - candidate display string.
 * @returns true when the value looks like an opaque system id.
 */
export function looksLikeOpaqueId(value: string): boolean {
  const trimmed = value.trim()
  return UUID_RE.test(trimmed) || OPAQUE_PREFIX_RE.test(trimmed)
}

/**
 * Pick a human-readable display title, falling back when the candidate is empty, equals the raw id, or looks opaque.
 * @param candidate - raw title or name field.
 * @param entityId - entity id to avoid echoing verbatim.
 * @param fallback - non-empty human fallback label.
 * @returns normalized display title.
 */
export function humanTitle(candidate: unknown, entityId: string, fallback: string): string {
  if (typeof candidate !== 'string') return fallback
  const trimmed = candidate.trim()
  if (trimmed === '' || trimmed === entityId || looksLikeOpaqueId(trimmed)) return fallback
  return trimmed
}

/**
 * Resolve a reference query against a list of visible entities by exact id, `orsus://` (or legacy `dsh://`) URI, extra keys, or title match.
 * @param kind - entity kind name.
 * @param entities - visible entities of that kind.
 * @param summarize - summary projector for matching entities.
 * @param query - raw user or model query string.
 * @param extraKeys - optional extra exact-match keys per entity (such as `sessionId`).
 * @returns exact match, ambiguous candidate list, or none.
 */
export function resolveFromEntities(
  kind: string,
  entities: readonly WorkspaceEntity[],
  summarize: (entity: WorkspaceEntity) => EntitySummary,
  query: string,
  extraKeys?: (entity: WorkspaceEntity) => readonly string[],
): EntityRefResolution {
  return resolveEntityRefAmong(kind, entities, summarize, query, { extraKeys })
}
