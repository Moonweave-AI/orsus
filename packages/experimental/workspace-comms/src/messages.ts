/**
 * The `message` kind and its actions. A message entity is one chat message of a group or direct message as the
 * viewing member reads it; space-chat owns the rows, the order, and the delivery to agents.
 * @module @moonweaveai/orsus-experimental-workspace-comms/messages
 */

import { createHmac, randomBytes } from 'node:crypto'
import { SessionId, type SessionEvent } from '@moonweaveai/orsus-session/types'
import { spaceOfProductSession } from './sessions.ts'
import { ResidentId, type MemberRef } from '@moonweaveai/orsus-experimental-resident/types'
import { CHAT_REF_KINDS, ChannelId, ChatMessageId, SpaceChat, type ChatDelivery, type ChatMessage, type ChatRef } from '@moonweaveai/orsus-experimental-space-chat'
import {
  EntityId, type ActorRef, type CollabCoordinatorService, type CollabDispatchRequest, type CollabHumanVerdict,
  type EntityFilter, type EntityPage, type EntityPatch, type EntitySummary, type SemanticField, type WorkspaceActor,
  type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { lookupCollabCoordinator, type CollabCoordinatorHandle } from './mission-scheduler.ts'
import {
  bumpPatch, entityHref, entityOf, guard, humanTitle, idOf, isRetired, isSharedGroupSession, looksLikeOpaqueId,
  mayMemberOwnProductSession, nameOf, pageOf, plain, putPatch, refOf, refuse, whereText, type CommsContext,
} from './core.ts'
import {
  addressesEveryone, isStopCommand, maskQuotedAndCode, type FloorController, type RoundTarget,
} from './floor-controller.ts'
import { MAX_FANOUT_AGENTS } from './wave-planner.ts'
import { GROUP_KIND, unaddressedRecipients } from './groups.ts'
import { matchNamedRosterAgents } from './mission-scheduler.ts'
import { roomAgentProfilesOf } from './turn-router.ts'

/** Target of a row about a message that has no id: a send that has not posted, or one recorded without the id. */
const UNPOSTED = 'new'

/** Kind name. */
export const MESSAGE_KIND = 'message'

const target = (id: string, label: string) => ({ kind: MESSAGE_KIND, id: EntityId(id), label })
const excerpt = (text: string): string => text.length > 40 ? `${text.slice(0, 40)}...` : text

/** Structured diagnostic for one failed or skipped agent delivery. */
export interface DeliveryFailureDetail {
  readonly resident: string
  readonly name: string
  readonly status: 'failed' | 'skipped'
  readonly reason: string
  readonly detail?: string
}

/** Delivery results of one sent message, counted by outcome. */
export interface DeliveryCounts {
  readonly delivered: number
  readonly skipped: number
  readonly failed: number
  readonly failures?: readonly DeliveryFailureDetail[]
}

function countDeliveries(c: CommsContext, deliveries: readonly ChatDelivery[]): DeliveryCounts {
  const count = (status: ChatDelivery['status']) => deliveries.filter(delivery => delivery.status === status).length
  const failures: DeliveryFailureDetail[] = []
  for (const delivery of deliveries) {
    if (delivery.status === 'failed') {
      failures.push({
        resident: delivery.resident,
        name: nameOf(c, delivery.resident),
        status: 'failed',
        reason: delivery.phase,
        ...(delivery.message.trim() === '' ? {} : { detail: delivery.message.trim() }),
      })
    } else if (delivery.status === 'skipped' && delivery.reason !== 'duties-unavailable') {
      failures.push({
        resident: delivery.resident,
        name: nameOf(c, delivery.resident),
        status: 'skipped',
        reason: delivery.reason,
        ...(delivery.detail !== undefined && delivery.detail.trim() !== '' ? { detail: delivery.detail.trim() } : {}),
      })
    }
  }
  return {
    delivered: count('delivered'),
    skipped: count('skipped'),
    failed: count('failed'),
    ...(failures.length === 0 ? {} : { failures }),
  }
}

/** Text and state a forwarded copy takes from the message it quotes. */
function forwardOf(c: CommsContext, message: ChatMessage): { from: string; text: string; gone: boolean } | undefined {
  const from = c.domain.table('forward').get(message.id)
  if (from === undefined) return undefined
  if (message.originalDeleted === true) return { from, text: '', gone: true }
  const source = c.chat.message(ChatMessageId(from), message.author)
  // An author who can no longer read the original keeps the text the copy was stored with.
  if (source === undefined) return { from, text: message.content, gone: false }
  return source.deleted === undefined ? { from, text: source.content, gone: false } : { from, text: '', gone: true }
}

/** Result of a sent message: how its deliveries went, and the message and its conversation to refresh. */
function postedOutcome(c: CommsContext, conv: string, id: ChatMessageId, deliveries: readonly ChatDelivery[]) {
  return {
    value: { id, deliveries: countDeliveries(c, deliveries) },
    patches: [putPatch(c, MESSAGE_KIND, id), putPatch(c, GROUP_KIND, conv)],
  }
}

/** Plan of an action that changes whether a message is shown, with the action that takes it back. */
function visibilityPlan(
  c: CommsContext, id: string, actor: WorkspaceActor,
  change: { readonly key: 'message.deleted' | 'message.restored'; readonly inverse: 'restoreMessage' | 'deleteMessage'; readonly apply: (id: ChatMessage['id']) => Promise<unknown> },
) {
  const message = messageOf(c, id, actor)
  return {
    target: target(message.id, excerpt(message.content)),
    text: { key: change.key, params: { excerpt: excerpt(message.content) } },
    async apply() {
      await guard(() => change.apply(message.id))
      return {
        value: null,
        patches: [putPatch(c, MESSAGE_KIND, message.id), ...copyPatches(c, message.id)],
      }
    },
    inverse: () => ({ action: change.inverse, input: { id: message.id } }),
  }
}

/** Patches of every forwarded copy of one message, so their projected text follows it. */
function copyPatches(c: CommsContext, id: string): EntityPatch[] {
  return [...c.domain.table('forward').entries()]
    .filter(([, from]) => from === id)
    .map(([copy]) => putPatch(c, MESSAGE_KIND, copy))
}

/** A channel may outlive a membership. Its stored excerpt is visible only in its original active Space. */
function visibleSessionExcerpt(c: CommsContext, ref: ChatRef, viewer: WorkspaceActor): boolean {
  if (ref.kind !== 'session' || ref.excerpt === undefined) return false
  const product = productId(ref.id)
  if (product !== undefined) {
    if (spaceOfProductSession(c, product) !== viewer.spaceId) return false
  } else {
    const record = c.domain.table('session').get(ref.id)
    if (record === undefined || record.spaceId !== viewer.spaceId) return false
    if (record.sessionId !== undefined && spaceOfProductSession(c, record.sessionId) !== viewer.spaceId) return false
  }
  if (viewer.kind === 'human') return c.registry.listMembers(viewer.spaceId)
    .some(member => member.principalId === viewer.id && member.status === 'active')
  const resident = c.residents.get(ResidentId(viewer.id))
  return resident?.state === 'active' && resident.charter.personaPage.spaceId === viewer.spaceId
}

function messageEntity(c: CommsContext, message: ChatMessage, viewer: WorkspaceActor): WorkspaceEntity {
  const forwarded = forwardOf(c, message)
  const rx: Record<string, string[]> = {}
  for (const reaction of message.reactions ?? []) (rx[reaction.emoji] ??= []).push(idOf(reaction.by))
  const replyTo = message.refs.find(ref => ref.kind === 'message')?.id
  const envelope = message.envelopeId === undefined ? undefined : c.envelope?.(message.envelopeId, message.author)
  const handoff = message.envelopeId === undefined ? undefined : plain({
    envelopeId: message.envelopeId,
    ...(envelope === undefined ? {} : {
      threadId: envelope.threadId,
      act: envelope.act,
      from: idOf(envelope.from),
      to: envelope.to.kind === 'circle' ? envelope.to.id : idOf(envelope.to),
    }),
  })
  return entityOf(c, MESSAGE_KIND, message.id, {
    conv: message.channelId,
    from: idOf(message.author),
    text: message.deleted === undefined ? forwarded?.text ?? message.content : '',
    notice: message.notice === undefined || message.deleted !== undefined || message.editedAt !== undefined
      ? undefined
      : plain(message.notice),
    forwardedFrom: forwarded?.from,
    originalDeleted: forwarded?.gone === true ? true : undefined,
    at: message.createdAt,
    edited: message.editedAt !== undefined,
    deleted: message.deleted !== undefined,
    rx,
    pinnedBy: message.pinned === undefined ? undefined : idOf(message.pinned.by),
    replyTo,
    files: (message.attachments ?? []).map(file => ({ name: file.fileName, mediaType: file.mediaType })),
    attachments: plain((message.attachments ?? []).map(file => ({
      id: file.id,
      name: file.fileName,
      mediaType: file.mediaType,
      size: Buffer.from(file.data, 'base64').byteLength,
    }))),
    runs: message.runs === undefined ? undefined : plain(message.runs.map(run => ({
      resident: run.resident,
      sessionId: run.sessionId,
      via: run.via,
    }))),
    traceSteps: message.traceSteps === undefined || message.traceSteps.length === 0
      ? undefined
      : plain(message.traceSteps.map(step => ({
        tool: step.tool,
        ...(step.summary === undefined ? {} : { summary: step.summary }),
        ...(step.entityUris === undefined || step.entityUris.length === 0 ? {} : { entityUris: [...step.entityUris] }),
        ...(step.durationMs === undefined ? {} : { durationMs: step.durationMs }),
        ...(step.collaboratingResidents === undefined || step.collaboratingResidents.length === 0
          ? {}
          : { collaboratingResidents: [...step.collaboratingResidents] }),
        ...(step.workSessionId === undefined ? {} : { workSessionId: step.workSessionId }),
        ...(step.turnSeq === undefined ? {} : { turnSeq: step.turnSeq }),
        ...(step.status === undefined ? {} : { status: step.status }),
      }))),
    handoff,
    refs: plain(message.refs.map(ref => ({
      kind: ref.kind, id: ref.id,
      ...(visibleSessionExcerpt(c, ref, viewer) ? {
        excerpt: ref.excerpt,
        ...ref.excerptRoleOffsets === undefined ? {} : { excerptRoleOffsets: [...ref.excerptRoleOffsets] },
      } : {}),
    }))),
    referenceUrls: message.referenceUrls === undefined ? undefined : plain([...message.referenceUrls]),
    card: message.envelopeId !== undefined,
  })
}

function messageOf(c: CommsContext, id: string, actor: WorkspaceActor): ChatMessage {
  const message = c.chat.message(ChatMessageId(id), refOf(actor))
  if (message === undefined) refuse('message.not-found')
  return message
}

function resolveAgentId(c: CommsContext, token: string, spaceId: string): string {
  if (c.residents.get(ResidentId(token)) !== undefined) return token
  const needle = token.toLowerCase()
  const matched = c.residents.list().find(resident =>
    resident.state === 'active'
    && resident.charter.personaPage.spaceId === spaceId
    && resident.name.toLowerCase() === needle)
  return matched === undefined ? token : matched.id
}

const MENTION_AT = /(?:^|(?<=[\s(（【「『,，.。!！?？:：;；]))@/gu
const TRAILING_MENTION_PUNCT = /[,，.。!！?？:：;；)）】」』]+$/u
const ABORT_REPLY_PATTERN = /^\/?(?:abort|cancel|stop|取消|中止|终止|停止)(?:[\s:：,，.。!！].*)?$/iu
const REVISE_REPLY_PATTERN = /(?:修改|调整|重做|补充|改为|换成|revise|change|adjust|redo|instead)/iu

interface CommsContextWithCollab extends CommsContext {
  readonly collabCoordinator?: CollabCoordinatorService | CollabCoordinatorHandle | undefined
}

function getCollabCoordinator(c: CommsContext): CollabCoordinatorService | CollabCoordinatorHandle | undefined {
  return (c as CommsContextWithCollab).collabCoordinator ?? lookupCollabCoordinator(c.workspace)
}

function isCollabHandle(service: CollabCoordinatorService | CollabCoordinatorHandle): service is CollabCoordinatorHandle {
  return 'deliveriesForWave' in service && typeof service.deliveriesForWave === 'function'
}

function endsOnAsciiWordBoundary(token: string, nextChar: string): boolean {
  return !(/[A-Za-z0-9._-]$/u.test(token) && /^[A-Za-z0-9._-]/u.test(nextChar))
}

function actorRefKey(ref: ActorRef): string {
  return ref.kind === 'human' ? `human:${ref.principal}` : `agent:${ref.resident}`
}

function toActorRef(actor: WorkspaceActor): ActorRef {
  return actor.kind === 'human'
    ? { kind: 'human', principal: actor.id }
    : { kind: 'agent', resident: actor.id }
}

function addEmailAliases(value: string | null | undefined, out: string[]): void {
  if (typeof value !== 'string') return
  const trimmed = value.trim()
  if (trimmed === '') return
  out.push(trimmed)
  const atIndex = trimmed.indexOf('@')
  if (atIndex > 0) {
    const localPart = trimmed.slice(0, atIndex).trim()
    if (localPart !== '') out.push(localPart)
  }
}

function humanAliasesOf(c: CommsContext, principalId: string): string[] {
  const aliases: string[] = []
  const principal = c.registry.getPrincipal(principalId)
  if (principal !== undefined) {
    addEmailAliases(principal.displayName, aliases)
    addEmailAliases(principal.accountId, aliases)
    if ('email' in principal && typeof principal.email === 'string') {
      addEmailAliases(principal.email, aliases)
    }
  }
  return aliases
}

function isHumanMemberActive(c: CommsContext, spaceId: string, principalId: string): boolean {
  try {
    const members = c.registry.listMembers(spaceId)
    const row = members.find(member => member.principalId === principalId)
    return row === undefined || row.status === 'active'
  } catch (error: unknown) {
    // When the space id is not present in the registry, rely on channel membership.
    void error
    return true
  }
}

function humanNamesMap(c: CommsContext, members: readonly ({ kind: 'human'; principal: string } | { kind: 'agent'; resident: string })[]): Record<string, string> {
  const names: Record<string, string> = {}
  for (const member of members) {
    if (member.kind !== 'human') continue
    const displayName = c.registry.getPrincipal(member.principal)?.displayName.trim()
    names[member.principal] = displayName && displayName !== '' ? displayName : member.principal
  }
  return names
}

function classifyHumanReplyVerdict(text: string): CollabHumanVerdict {
  const trimmed = text.trim()
  if (ABORT_REPLY_PATTERN.test(trimmed)) return 'abort'
  if (REVISE_REPLY_PATTERN.test(trimmed)) return 'revise'
  return 'confirm'
}

/**
 * Resolve every active human and non-retired agent `@mention` in `text` for a channel, matching
 * `@agent:<id>`, `@human:<id>`, and longest display name / email local-part / id first while
 * preserving appearance order and removing duplicates. Human authors keep explicit self-mentions
 * so they can add themselves as a confirmation gate; agent authors exclude self-mentions.
 * @param c - communication context.
 * @param conv - channel id.
 * @param actor - authoring human or agent.
 * @param text - message content to scan.
 * @returns deduplicated mentioned actors in appearance order.
 */
export function resolveMentionedActors(c: CommsContext, conv: string, actor: WorkspaceActor, text: string): ActorRef[] {
  const channel = c.chat.channel(ChannelId(conv), refOf(actor))
  if (channel === undefined) return []

  interface MentionCandidate {
    readonly actor: ActorRef
    readonly alias: string
    readonly lower: string
    readonly isDisplay: boolean
    readonly excluded: boolean
  }

  const eligibleHumans = new Map<string, Extract<ActorRef, { kind: 'human' }>>()
  const eligibleAgents = new Map<string, Extract<ActorRef, { kind: 'agent' }>>()
  const candidates: MentionCandidate[] = []

  const pushCandidate = (ref: ActorRef, rawAlias: string, isDisplay: boolean, excluded: boolean): void => {
    const alias = rawAlias.trim()
    if (alias === '') return
    candidates.push({ actor: ref, alias, lower: alias.toLowerCase(), isDisplay, excluded })
  }

  for (const member of channel.members) {
    if (member.kind === 'human') {
      if (!isHumanMemberActive(c, actor.spaceId, member.principal)) continue
      const ref: Extract<ActorRef, { kind: 'human' }> = { kind: 'human', principal: member.principal }
      eligibleHumans.set(member.principal, ref)
      for (const alias of humanAliasesOf(c, member.principal)) {
        pushCandidate(ref, alias, true, false)
      }
      pushCandidate(ref, member.principal, false, false)
      continue
    }
    if (isRetired(c, member.resident)) continue
    const isAgentSelf = actor.kind === 'agent' && member.resident === actor.id
    const ref: Extract<ActorRef, { kind: 'agent' }> = { kind: 'agent', resident: member.resident }
    if (!isAgentSelf) eligibleAgents.set(member.resident, ref)
    const displayName = c.residents.get(member.resident)?.name.trim()
    if (displayName !== undefined && displayName !== '') {
      pushCandidate(ref, displayName, true, isAgentSelf)
    }
    pushCandidate(ref, member.resident, false, isAgentSelf)
  }

  if (eligibleHumans.size === 0 && eligibleAgents.size === 0) return []

  candidates.sort((left, right) =>
    right.alias.length - left.alias.length || Number(right.isDisplay) - Number(left.isDisplay))

  const seen = new Set<string>()
  const resolved: ActorRef[] = []
  const record = (ref: ActorRef): void => {
    const key = actorRefKey(ref)
    if (seen.has(key)) return
    seen.add(key)
    resolved.push(ref)
  }

  const masked = maskQuotedAndCode(text)
  for (const match of masked.matchAll(MENTION_AT)) {
    const start = match.index + 1
    const rest = masked.slice(start)
    const typedMatch = /^(agent|human):(\S+)/u.exec(rest)
    if (typedMatch !== null) {
      const typedKind = typedMatch[1]
      const rawToken = typedMatch[2]
      if (typedKind !== undefined && rawToken !== undefined) {
        const cleanToken = rawToken.replace(TRAILING_MENTION_PUNCT, '')
        const found = typedKind === 'agent'
          ? (eligibleAgents.get(rawToken) ?? eligibleAgents.get(cleanToken))
          : (eligibleHumans.get(rawToken) ?? eligibleHumans.get(cleanToken))
        if (found !== undefined) {
          record(found)
          continue
        }
      }
      continue
    }
    const restLower = rest.toLowerCase()
    for (const candidate of candidates) {
      if (restLower.startsWith(candidate.lower) && endsOnAsciiWordBoundary(candidate.alias, rest.charAt(candidate.alias.length))) {
        if (!candidate.excluded) record(candidate.actor)
        break
      }
    }
  }

  return resolved
}

interface SendExtra {
  readonly replyTo?: string | undefined
  readonly route?: string | readonly string[] | undefined
  readonly files?: readonly { readonly name: string; readonly mediaType: string; readonly data: string }[] | undefined
  readonly attachments?: readonly {
    readonly name?: string | undefined
    readonly fileName?: string | undefined
    readonly mediaType: string
    readonly data: string
  }[] | undefined
  readonly refs?: readonly (ChatRef & { readonly preview?: string | undefined })[] | undefined
  readonly referenceUrls?: readonly string[] | undefined
  /** Original of a forwarded copy. */
  readonly forwardedFrom?: ChatMessageId | undefined
  /** The sender's id of this send, the same on a retry. */
  readonly requestId?: string | undefined
}

const routeField: SemanticField<string | string[]> = {
  meta: {
    type: 'string | array<string>',
    required: true,
    description: 'Agent id or list of agent ids to route the message to.',
  },
  parse(raw, fieldName) {
    if (typeof raw === 'string') {
      return raw.length >= 1
        ? { ok: true, value: raw }
        : { ok: false, message: `Field '${fieldName}' must be a non-empty string.` }
    }
    if (Array.isArray(raw) && raw.every((entry): entry is string => typeof entry === 'string' && entry.length >= 1)) {
      return { ok: true, value: [...raw] }
    }
    return { ok: false, message: `Field '${fieldName}' must be a non-empty string or an array of non-empty strings.` }
  },
}

function summarizeMessage(c: CommsContext, entity: WorkspaceEntity): EntitySummary {
  const deleted = entity['deleted'] === true
  const rawText = typeof entity['text'] === 'string' ? entity['text'].trim() : ''
  const title = deleted
    ? 'Deleted message'
    : humanTitle(rawText === '' ? '' : excerpt(rawText), String(entity.id), 'Message')
  const from = typeof entity['from'] === 'string' ? entity['from'] : undefined
  const sender = from === undefined ? undefined : nameOf(c, from)
  const subtitle = sender !== undefined && sender.trim() !== '' && !looksLikeOpaqueId(sender) ? sender : undefined
  return {
    title,
    ...(subtitle === undefined ? {} : { subtitle }),
    icon: 'message',
    statusTone: deleted ? 'danger' : 'neutral',
    href: entityHref(MESSAGE_KIND, String(entity.id)),
  }
}

/** Take back the copies of a forward that failed part way; rejects with every cause when a copy could not be removed. */
async function withdrawCopies(c: CommsContext, actor: WorkspaceActor, copies: readonly ChatMessageId[], cause: unknown): Promise<void> {
  const results = await Promise.allSettled(copies.map(async (id) => {
    await c.chat.withdrawMessage(id, refOf(actor))
    await c.domain.table('forward').delete(id)
    await c.workspace.indexEntityRefs(actor.spaceId, { kind: MESSAGE_KIND, id }, [])
    c.workspace.announce(actor.spaceId, [bumpPatch(c, MESSAGE_KIND, id, 'drop')])
  }))
  const causes: unknown[] = [cause]
  for (const result of results) if (result.status === 'rejected') causes.push(result.reason)
  if (causes.length > 1) throw new AggregateError(causes, 'The forward failed and some of its copies could not be removed.')
}

interface ReferenceReader {
  stat(id: SessionId): Promise<{ readonly eventCount?: number } | undefined>
  open(id: SessionId, mode: 'read'): Promise<AsyncDisposable & {
    read(offset?: number, count?: number): Promise<{ readonly events: readonly SessionEvent[] }>
  }>
}

interface ReferenceQuery {
  observeSession(id: SessionId, options: { projectionMode: 'none' }): Promise<Disposable & { readonly events: readonly SessionEvent[] }>
}

async function recentDialogueEvents(c: CommsContext, id: SessionId): Promise<{ events: readonly SessionEvent[]; earlierEvents: number }> {
  const queries: { get(name: 'sessionQuery'): ReferenceQuery | undefined } | undefined = c.ctx
  const query = queries?.get('sessionQuery')
  const limit = c.limits.historyWindow
  if (query !== undefined) {
    using observation = await query.observeSession(id, { projectionMode: 'none' })
    return { events: observation.events.slice(-limit), earlierEvents: Math.max(0, observation.events.length - limit) }
  }
  const services: { get(name: 'sessionPersistence'): ReferenceReader | undefined } | undefined = c.ctx
  const reader = services?.get('sessionPersistence')
  const count = await reader?.stat(id)
  if (reader === undefined || count === undefined) refuse('session.not-found')
  await using handle = await reader.open(id, 'read')
  if (count.eventCount === undefined) {
    const { events } = await handle.read()
    return { events: events.slice(-limit), earlierEvents: Math.max(0, events.length - limit) }
  }
  const earlierEvents = Math.max(0, count.eventCount - limit)
  return { events: (await handle.read(earlierEvents, limit)).events, earlierEvents }
}

function mayShare(c: CommsContext, actor: WorkspaceActor, session: string): boolean {
  if (actor.kind !== 'human' || spaceOfProductSession(c, session) !== actor.spaceId) return false
  return mayMemberOwnProductSession(c, actor.spaceId, session, actor.id)
    || isSharedGroupSession(c, session, actor.id)
}

function requireSender(c: CommsContext, actor: WorkspaceActor, session: string): void {
  if (!mayShare(c, actor, session)) refuse('session.not-found')
}

interface SessionDirectory {
  list(request: object, signal: AbortSignal): Promise<{ readonly items: readonly {
    readonly sessionId: string
    readonly blank: boolean
    readonly origin?: string
    readonly formatStatus?: string
    readonly projections?: { readonly values: Readonly<Record<string, unknown>> }
  }[] }>
}

const productPrefix = 'product:'
const productId = (id: string): string | undefined => id.startsWith(productPrefix) ? id.slice(productPrefix.length) : undefined

/** Include conversations started directly from Home or Chat without creating a workspace work-session record. */
async function referenceSessions(c: CommsContext, actor: WorkspaceActor) {
  const services: { get(name: 'sessionController'): SessionDirectory | undefined } | undefined = c.ctx
  const directory = services?.get('sessionController')
  const listing = await directory?.list({}, new AbortController().signal)
  const products = new Map(listing?.items.filter(item => !item.blank && item.origin !== 'subagent'
    && !item.sessionId.startsWith('resident-') && item.formatStatus !== 'migration-required'
    && mayShare(c, actor, item.sessionId)).map(item => [item.sessionId, item]))
  const rows: { id: string; title: string; agent?: string }[] = []
  for (const [, work] of c.domain.table('session').entries()) {
    if (work.spaceId !== actor.spaceId) continue
    if (work.sessionId !== undefined) {
      const eligible = listing === undefined ? mayShare(c, actor, work.sessionId) : products.delete(work.sessionId)
      if (!eligible) continue
    }
    if (work.closedAt === undefined) rows.push({ id: work.id, title: work.title, agent: work.agent })
  }
  for (const [id, item] of products) {
    rows.push({ id: productPrefix + id, title: humanTitle(item.projections?.values['title'], id, '') })
  }
  return rows
}

function recipients(c: CommsContext, actor: WorkspaceActor, conv: string): string[] {
  const channel = c.chat.channel(ChannelId(conv), refOf(actor))
  if (actor.kind !== 'human' || channel === undefined || c.workspace.get(GROUP_KIND, EntityId(conv), actor) === undefined
    || !channel.members.some(member => member.kind === 'human' && member.principal === actor.id)) refuse('group.not-found')
  const roster = c.registry.listMembers(actor.spaceId)
  for (const member of channel.members) {
    if (member.kind === 'human') {
      const role = roster.find(item => item.principalId === member.principal && item.status === 'active')?.role
      if (role === undefined || (member.principal === actor.id && role === 'guest')) refuse('group.not-found')
    } else if (c.residents.get(member.resident)?.charter.personaPage.spaceId !== actor.spaceId) refuse('group.not-found')
  }
  return channel.members.map(idOf).sort()
}

/** Share only dialogue text from a verified work session. Tool calls, hidden inputs and reasoning stay private. */
async function resolveReference(c: CommsContext, actor: WorkspaceActor, ref: ChatRef): Promise<{
  ref: ChatRef
  range?: { earlierEvents: number; textLimited: boolean }
}> {
  if (ref.kind !== 'person' && ref.kind !== 'file' && ref.kind !== 'session') return { ref }
  const product = ref.kind === 'session' ? productId(ref.id) : undefined
  const entity: Readonly<Record<string, unknown>> | undefined = product === undefined ? c.workspace.get(ref.kind, EntityId(ref.id), actor)
    : (await referenceSessions(c, actor)).find(item => item.id === ref.id)
  if (entity === undefined || entity['trashed'] === true) refuse('chat.refs-invalid')
  const session = product ?? entity['sessionId']
  if (ref.kind === 'session' && typeof session === 'string') {
    requireSender(c, actor, session)
    const { events, earlierEvents } = await recentDialogueEvents(c, SessionId(session))
    requireSender(c, actor, session)
    const dialogue: { role: string; text: string }[] = []
    let budget = c.limits.sessionExcerptChars
    let textLimited = false
    for (const event of [...events].reverse()) {
      const message = event.type === 'user/message' && event.data.source.kind === 'user' ? event.data
        : event.type === 'assistant/message' && !event.data.interrupted ? event.data.message : undefined
      if (message === undefined) continue
      const body = message.content.filter(part => part.type === 'text').map(part => part.text).join('').trim()
      if (!body) continue
      textLimited = body.length > budget
      const text = body.slice(0, budget).replace(/[\uD800-\uDBFF]$/u, '')
      if (text) dialogue.unshift({ role: message.role, text })
      if (textLimited) break
      budget -= text.length
    }
    const title = entity['title']
    let excerpt = typeof title === 'string' ? title : ''
    const excerptRoleOffsets: number[] = []
    for (const item of dialogue) {
      if (excerpt !== '') excerpt += '\n\n'
      excerptRoleOffsets.push(excerpt.length)
      excerpt += item.role + '\n' + item.text
    }
    return { ref: { kind: ref.kind, id: ref.id, excerpt, excerptRoleOffsets }, range: { earlierEvents, textLimited } }
  }
  const fields = ref.kind === 'session' ? ['title', 'agent', 'status', 'project', 'task']
    : ref.kind === 'person' ? ['name', 'kind', 'title', 'role', 'status'] : ['name', 'size', 'mediaType']
  const summary = Object.fromEntries(fields.map(key => [key, entity[key]]))
  // What the receiving agent reads: the file's text, or how to reach the member.
  if (ref.kind === 'file' && typeof entity['body'] === 'string') summary['text'] = entity['body'].slice(0, c.limits.sessionExcerptChars)
  if (ref.kind === 'file') summary['read'] = `workspace_get {"kind":"file","id":"${ref.id}"}`
  if (ref.kind === 'person') summary['reach'] = `workspace_act {"action":"createDM","input":{"with":"${ref.id}"}}, then sendMessage`
  return { ref: { kind: ref.kind, id: ref.id, excerpt: JSON.stringify(summary) } }
}

/**
 * Register the `message` kind and its actions.
 * @param c - communication context.
 * @param workspace - the domain to register with.
 * @returns one disposer that removes every registration.
 */
export function registerMessages(c: CommsContext, workspace: WorkspaceDomainService): () => void {
  // A consent token binds this host lifetime, sender, conversation, session and the members who cannot open it.
  const key = randomBytes(32)
  const previewOf = (actor: WorkspaceActor, conv: string, ref: ChatRef) => {
    const members = recipients(c, actor, conv)
    const session = productId(ref.id) ?? c.workspace.get('session', EntityId(ref.id), actor)?.['sessionId']
    // Members of the conversation who cannot open this session themselves; the sender is asked before they read it.
    const outsiders = typeof session !== 'string' ? [] : (c.chat.channel(ChannelId(conv), refOf(actor))?.members ?? [])
      .filter(member => member.kind === 'human' && member.principal !== actor.id
        && !mayShare(c, { ...actor, id: member.principal }, session))
      .map(idOf)
    const preview = createHmac('sha256', key)
      .update(JSON.stringify([actor.spaceId, actor.id, conv, outsiders, ref.id])).digest('hex')
    return {
      preview, members, outsiders, excerpt: ref.excerpt ?? '',
      ...ref.excerptRoleOffsets === undefined ? {} : { excerptRoleOffsets: ref.excerptRoleOffsets },
    }
  }
  /** Work the send does not wait for. Its failure is logged; the steps it started carry their own state. */
  const inBackground = (conv: string, work: () => Promise<unknown>): void => {
    void work().catch((error: unknown) => {
      c.ctx?.logger.warn(`workspace-comms: collaboration started from ${conv} failed: ${String(error)}`)
    })
  }
  const posting = (actor: WorkspaceActor, conv: string, text: string, extra: SendExtra) => ({
    target: target(UNPOSTED, excerpt(text)),
    text: { key: 'message.sent', params: { excerpt: excerpt(text) } },
    async apply() {
      if (actor.kind === 'human') {
        c.onHumanMessage?.(conv)
      }
      const explicitRoute = extra.route === undefined
        ? []
        : (typeof extra.route === 'string' ? [extra.route] : extra.route).map(token => resolveAgentId(c, token, actor.spaceId))
      const mentionedActors = resolveMentionedActors(c, conv, actor, text)
      const mentionedAgents = mentionedActors
        .filter((item): item is Extract<ActorRef, { kind: 'agent' }> => item.kind === 'agent')
        .map(item => item.resident)
      const mentionedHumans = mentionedActors
        .filter((item): item is Extract<ActorRef, { kind: 'human' }> => item.kind === 'human')
      const combined = [...new Set([...mentionedAgents, ...explicitRoute])]
      if (mentionedHumans.length > 0 && combined.length > MAX_FANOUT_AGENTS) {
        refuse('collab.too-many-agents', { max: MAX_FANOUT_AGENTS })
      }
      const route = combined.length > 0 ? combined : undefined
      const refs: ChatRef[] = []
      const linked = extra.refs ?? []
      if (linked.some(ref => ref.kind === 'session' || ref.kind === 'person' || ref.kind === 'file')
        && c.workspace.get(GROUP_KIND, EntityId(conv), actor) === undefined) refuse('group.not-found')
      for (const { kind, id } of linked) {
        refs.push((await resolveReference(c, actor, { kind, id })).ref)
      }
      for (const [index, ref] of refs.entries()) {
        if (ref.kind !== 'session') continue
        const consent = previewOf(actor, conv, ref)
        if (consent.outsiders.length > 0 && consent.preview !== linked[index]?.preview) refuse('chat.refs-invalid')
        const session = productId(ref.id) ?? c.workspace.get('session', EntityId(ref.id), actor)?.['sessionId']
        if (typeof session === 'string') requireSender(c, actor, session)
      }
      if (extra.replyTo !== undefined && !refs.some(ref => ref.kind === 'message' && ref.id === extra.replyTo)) {
        refs.push({ kind: 'message', id: extra.replyTo })
      }
      const attachments = [
        ...(extra.files ?? []).map(file => ({ fileName: file.name, mediaType: file.mediaType, data: file.data })),
        ...(extra.attachments ?? []).map(file => ({
          fileName: (file.fileName ?? file.name) as string,
          mediaType: file.mediaType,
          data: file.data,
        })),
      ]
      const actorRef = refOf(actor)
      const channel = c.chat.channel(ChannelId(conv), actorRef)
      const humanNames = channel === undefined ? undefined : humanNamesMap(c, channel.members)
      const groupTitle = channel?.group?.name ?? channel?.topic
      const collab = getCollabCoordinator(c)
      const postChat = async (options: {
        readonly routed: boolean
        readonly deferDelivery: boolean
        readonly routeOverride?: readonly string[] | undefined
      }) => {
        const posted = await guard(() => {
          const effectiveRoute = options.routeOverride !== undefined
            ? (options.routeOverride.length > 0 ? options.routeOverride : undefined)
            : route
          const base = {
            channelId: ChannelId(conv),
            content: text,
            ...(refs.length === 0 ? {} : { refs }),
            ...(options.routed && effectiveRoute !== undefined ? { route: effectiveRoute.map(id => ResidentId(id)) } : {}),
            ...(attachments.length === 0 ? {} : { attachments }),
            ...(extra.referenceUrls === undefined ? {} : { referenceUrls: extra.referenceUrls }),
            ...(extra.forwardedFrom === undefined ? {} : { forwardedFrom: extra.forwardedFrom }),
            ...(extra.requestId === undefined ? {} : { requestId: extra.requestId }),
          }
          return c.chat instanceof SpaceChat
            ? c.chat.postMessage(actorRef, {
              ...base,
              ...(humanNames === undefined ? {} : { humanNames }),
              ...(options.deferDelivery ? { deliver: false } : {}),
            })
            : c.chat.postMessage(actorRef, base)
        })
        await workspace.indexEntityRefs(
          actor.spaceId,
          {
            kind: MESSAGE_KIND,
            id: String(posted.message.id),
            ...(groupTitle === undefined ? {} : { title: groupTitle }),
          },
          [text],
        )
        return posted
      }

      /** Start the round for a stored message; a repeated send that already reached an Agent starts nothing. */
      const startRound = (
        rounds: FloorController,
        posted: Awaited<ReturnType<typeof postChat>>,
        sponsorHuman: Extract<MemberRef, { kind: 'human' }>,
        targets: readonly RoundTarget[],
      ): void => {
        if (posted.repeated === true && (posted.message.runs?.length ?? 0) > 0) return
        rounds.startRound({
          channelId: ChannelId(conv),
          messageId: posted.message.id,
          targets,
          sponsorHuman,
          ...(humanNames === undefined ? {} : { humanNames }),
          beforeDeliver: (resident) => { c.syncChatPermissions?.(conv, [resident]) },
        })
      }

      const notifyDelivered = (deliveries: readonly ChatDelivery[]): void => {
        for (const delivery of deliveries) {
          if (delivery.status === 'delivered') {
            c.onDelivered?.(ChannelId(conv), delivery.resident, delivery.sessionId)
          }
        }
      }

      const dispatchToCollab = async (
        targetActors: readonly ActorRef[],
        routeAgents: readonly string[],
        executionOrder?: 'sequential' | 'parallel',
      ) => {
        if (collab === undefined || channel === undefined) {
          throw new Error('CollabCoordinator is unavailable for dispatch.')
        }
        const posted = await postChat({
          routed: true,
          deferDelivery: true,
          routeOverride: routeAgents.length > 0 ? routeAgents : undefined,
        })
        if (actorRef.kind === 'human') {
          await guard(() => c.chat.markRead(ChannelId(conv), posted.message.id, actorRef))
        }
        const roomRoster: ActorRef[] = channel.members.flatMap((member): ActorRef[] => {
          if (member.kind === 'human') {
            return isHumanMemberActive(c, actor.spaceId, member.principal)
              ? [{ kind: 'human', principal: member.principal }]
              : []
          }
          return isRetired(c, member.resident) ? [] : [{ kind: 'agent', resident: member.resident }]
        })
        const dispatchReq: CollabDispatchRequest = {
          spaceId: actor.spaceId,
          threadId: conv,
          threadKind: channel.scope.kind === 'dm' ? 'dm' : 'group',
          author: toActorRef(actor),
          text,
          mentionedActors: targetActors,
          roomRoster,
          ...(channel.group?.lead === undefined ? {} : { leadAgentId: channel.group.lead }),
          sourceLabel: channel.group?.name ?? conv,
          ...(executionOrder === undefined ? {} : { executionOrder }),
        }
        // Planning and delivering call a model and every Agent's memory, so the send does not wait for them.
        if (posted.repeated !== true) {
          inBackground(conv, async () => isCollabHandle(collab)
            ? collab.dispatch(dispatchReq, { sourceMessageId: posted.message.id })
            : collab.dispatch(dispatchReq))
        }
        return postedOutcome(c, conv, posted.message.id, posted.deliveries)
      }

      // 1. Auto-resume an open human gate step when that human posts a plain reply in the channel.
      if (collab !== undefined && actor.kind === 'human') {
        const activeWave = collab.activeWaveForThread(conv)
        const waitingStep = activeWave?.steps.find(step =>
          step.status === 'input-required' && step.assignee.kind === 'human' && step.assignee.principal === actor.id)
        const startsNewMultiRequest = combined.length >= 2 || mentionedHumans.some(item => item.principal !== actor.id)
        if (activeWave !== undefined && waitingStep !== undefined && !startsNewMultiRequest && explicitRoute.length === 0) {
          const posted = await postChat({ routed: false, deferDelivery: true })
          await guard(() => c.chat.markRead(ChannelId(conv), posted.message.id, { kind: 'human', principal: actor.id }))
          if (posted.repeated !== true) {
            inBackground(conv, () => collab.resumeHumanStep({
              waveId: activeWave.waveId,
              stepId: waitingStep.stepId,
              actor: { kind: 'human', id: actor.id, spaceId: actor.spaceId },
              verdict: classifyHumanReplyVerdict(text),
              note: text,
            }))
          }
          return postedOutcome(c, conv, posted.message.id, posted.deliveries)
        }
      }

      // 2. Context-aware multi-party turn routing for human messages in group channels.
      if (actor.kind === 'human' && channel !== undefined && channel.scope.kind === 'group') {
        const activeAgentIds = channel.members
          .filter((member): member is Extract<typeof member, { kind: 'agent' }> =>
            member.kind === 'agent' && !isRetired(c, member.resident))
          .map(member => member.resident)
        const humanRef = { kind: 'human' as const, principal: actor.id }
        c.syncChatPermissions?.(conv, activeAgentIds)

        // 2a. Explicit human stop command (`stop` / `/stop` / `停止`): halt floor queue, mission, & active wave without waking agents.
        if (isStopCommand(text)) {
          const posted = await postChat({ routed: false, deferDelivery: true })
          await guard(() => c.chat.markRead(ChannelId(conv), posted.message.id, humanRef))
          c.floorController?.stopChannel(ChannelId(conv))
          if (c.missionScheduler !== undefined) {
            await c.missionScheduler.stopChannel(ChannelId(conv))
          } else if (collab !== undefined && isCollabHandle(collab)) {
            collab.abortThreadWave(conv, 'Stopped by user.')
          }
          const id = posted.message.id
          return {
            value: { id, deliveries: { delivered: 0, skipped: 0, failed: 0 } },
            patches: [putPatch(c, MESSAGE_KIND, id), putPatch(c, GROUP_KIND, conv)],
          }
        }

        const rosterAgents = roomAgentProfilesOf(c, activeAgentIds)

        // 2b. Human-only mention (explicitly names humans and no agents): post without waking agents.
        if (mentionedHumans.length > 0 && combined.length === 0 && !addressesEveryone(text)) {
          c.floorController?.recordHumanTurn(conv)
          const posted = await postChat({ routed: false, deferDelivery: true })
          await guard(() => c.chat.markRead(ChannelId(conv), posted.message.id, humanRef))
          return postedOutcome(c, conv, posted.message.id, posted.deliveries)
        }

        // 2c. Explicit mixed @Human + @Agent confirmation gates still use the human-gate coordinator.
        if (mentionedHumans.length > 0 && combined.length > 0 && collab !== undefined) {
          c.floorController?.recordHumanTurn(conv, combined.length === 1 ? combined[0] : undefined)
          const orderedActors: ActorRef[] = []
          const seenKeys = new Set<string>()
          const pushActor = (item: ActorRef): void => {
            const key = actorRefKey(item)
            if (seenKeys.has(key)) return
            seenKeys.add(key)
            orderedActors.push(item)
          }
          for (const item of mentionedActors) pushActor(item)
          for (const agentId of combined) pushActor({ kind: 'agent', resident: agentId })
          return dispatchToCollab(orderedActors, combined, 'parallel')
        }

        // 2d. Direct group routing so agents coordinate visibly in Messages via @ExactName:
        // @everyone -> all active agents (lead first); explicit @mentions -> mentioned agents in order;
        // otherwise single named roster agent -> author of the message replied to -> the group's reply rule.
        let targetAgents: string[] = []
        if (addressesEveryone(text)) {
          const lead = channel.group?.lead
          targetAgents = lead !== undefined && activeAgentIds.includes(lead)
            ? [lead, ...activeAgentIds.filter(id => id !== lead)]
            : [...activeAgentIds]
        } else if (combined.length > 0) {
          targetAgents = combined
        } else {
          const named = matchNamedRosterAgents(text, rosterAgents)[0]?.id
          const answered = refs.find(ref => ref.kind === 'message')?.id
          const author = answered === undefined ? undefined
            : c.chat.messages(ChannelId(conv), humanRef).find(message => message.id === answered)?.author
          const replied = author?.kind === 'agent' && activeAgentIds.includes(author.resident) ? author.resident : undefined
          const next = named ?? replied
          targetAgents = next === undefined ? unaddressedRecipients(c, channel, humanRef) : [next]
        }
        if (targetAgents.length === 0) {
          c.floorController?.recordHumanTurn(conv)
          const posted = await postChat({ routed: false, deferDelivery: true })
          await guard(() => c.chat.markRead(ChannelId(conv), posted.message.id, humanRef))
          return postedOutcome(c, conv, posted.message.id, posted.deliveries)
        }

        const rounds = c.floorController
        if (rounds !== undefined) {
          const posted = await postChat({ routed: true, deferDelivery: true, routeOverride: targetAgents })
          await guard(() => c.chat.markRead(ChannelId(conv), posted.message.id, humanRef))
          startRound(rounds, posted, humanRef, targetAgents.map(id => ({ resident: ResidentId(id), mentioned: true })))
          return postedOutcome(c, conv, posted.message.id, posted.deliveries)
        }

        const posted = await postChat({ routed: true, deferDelivery: false, routeOverride: targetAgents })
        await guard(() => c.chat.markRead(ChannelId(conv), posted.message.id, humanRef))
        notifyDelivered(posted.deliveries)
        return postedOutcome(c, conv, posted.message.id, posted.deliveries)
      }

      // 3. Multi-agent or mixed human-agent mentions in DMs or agent-authored sends.
      const shouldDispatchCollab = collab !== undefined
        && channel !== undefined
        && (combined.length >= 2 || mentionedHumans.length > 0)
      if (shouldDispatchCollab) {
        const combinedActors: ActorRef[] = [...mentionedActors]
        for (const resident of explicitRoute) {
          if (!combinedActors.some(item => item.kind === 'agent' && item.resident === resident)) {
            combinedActors.push({ kind: 'agent', resident })
          }
        }
        return dispatchToCollab(combinedActors, combined)
      }

      // 4. Direct messages and plain agent-authored posts.
      const rounds = c.floorController
      const posted = await postChat({ routed: true, deferDelivery: rounds !== undefined })
      if (actorRef.kind === 'human') {
        await guard(() => c.chat.markRead(ChannelId(conv), posted.message.id, actorRef))
        if (rounds !== undefined) startRound(rounds, posted, actorRef, posted.pending ?? [])
      } else {
        if (collab !== undefined && isCollabHandle(collab)) collab.observeAgentMessage(conv, actor.id, text)
        if (rounds !== undefined && posted.repeated !== true) {
          rounds.handOver({
            channelId: ChannelId(conv),
            from: actorRef.resident,
            messageId: posted.message.id,
            targets: posted.pending ?? [],
          })
        }
      }
      notifyDelivered(posted.deliveries)
      return postedOutcome(c, conv, posted.message.id, posted.deliveries)
    },
  })
  /** Posts one message; the activity row names the id it got, so the row's excerpt can follow a deletion. */
  const send = (actor: WorkspaceActor, conv: string, text: string, extra: SendExtra) => {
    const plan = posting(actor, conv, text, extra)
    return {
      ...plan,
      async apply() {
        const outcome = await plan.apply()
        return { ...outcome, target: target(outcome.value.id, excerpt(text)) }
      },
    }
  }
  const disposeKind = workspace.registerKind(MESSAGE_KIND, {
    descriptor: {
      summary: 'Chat message in a group channel or direct message.',
      searchableFields: ['text'],
      summarize: entity => summarizeMessage(c, entity),
    },
    // A viewer who cannot read the message cannot be shown to be quoting a live one, so the excerpt stays out too.
    // A row that names no message quotes only its own input and keeps it.
    withholds(id: EntityId, viewer: WorkspaceActor): boolean {
      if (id === UNPOSTED) return false
      const message = c.chat.message(ChatMessageId(id), refOf(viewer))
      return message === undefined || message.deleted !== undefined || message.originalDeleted === true
    },
    list(filter: EntityFilter, viewer: WorkspaceActor): EntityPage {
      const ref = refOf(viewer)
      const named = whereText(filter, 'conv')
      const conversations = named === undefined
        ? c.chat.channels(ref).filter(channel => channel.scope.kind === 'group' || channel.scope.kind === 'dm').map(channel => channel.id)
        : [ChannelId(named)]
      const items = conversations.flatMap(conv => c.chat.messages(conv, ref).slice(-c.limits.historyWindow))
        .map(message => messageEntity(c, message, viewer))
      return pageOf(items, filter)
    },
    get(id: EntityId, viewer: WorkspaceActor): WorkspaceEntity | undefined {
      const message = c.chat.message(ChatMessageId(id), refOf(viewer))
      return message === undefined ? undefined : messageEntity(c, message, viewer)
    },
  })
  const sk = workspace.schemaKit

  const fileField = sk.struct({
    name: sk.string({ min: 1 }),
    mediaType: sk.string({ min: 1 }),
    data: sk.string({ min: 1 }),
  })
  const attachmentStruct = sk.object({
    name: sk.optional(sk.string({ min: 1 })),
    fileName: sk.optional(sk.string({ min: 1 })),
    mediaType: sk.string({ min: 1 }),
    data: sk.string({ min: 1 }),
  }, {
    refine: value => (value['fileName'] ?? value['name']) !== undefined ? undefined : 'fileName or name is required',
  })
  const attachmentField: SemanticField<{
    readonly name?: string | undefined
    readonly fileName?: string | undefined
    readonly mediaType: string
    readonly data: string
  }> = {
    meta: { type: 'object', required: true, nestedFields: attachmentStruct.describe().fields },
    parse(raw, fieldName) {
      const parsed = attachmentStruct.safeParseDetailed(raw)
      return parsed.success
        ? { ok: true, value: parsed.data }
        : { ok: false, message: `${fieldName}: ${parsed.error.message}` }
    },
  }
  const refField = sk.struct({
    kind: sk.enum(CHAT_REF_KINDS),
    preview: sk.optional(sk.string({ min: 1 })),
    id: sk.string({ min: 1 }),
  })
  const forwardInput = sk.object({
    id: sk.entityRef(MESSAGE_KIND, { aliases: ['messageId'] }),
    targets: sk.array(sk.entityRef(GROUP_KIND), { min: 1, aliases: ['to', 'conversations'] }),
  })
  const sendInput = sk.object({
    conv: sk.entityRef(GROUP_KIND, { aliases: ['group', 'groupId', 'channel', 'channelId'] }),
    text: sk.string({ trim: true, min: 1, aliases: ['content', 'body', 'message'] }),
    replyTo: sk.optional(sk.entityRef(MESSAGE_KIND, { aliases: ['replyToId'] })),
    route: sk.optional(routeField),
    files: sk.optional(sk.array(fileField)),
    attachments: sk.optional(sk.array(attachmentField)),
    refs: sk.optional(sk.array(refField)),
    referenceUrls: sk.optional(sk.array(sk.string({ min: 1 }))),
    requestId: sk.optional(sk.string({ min: 1, max: 128 })),
  })
  const replyInput = sk.object({
    id: sk.optional(sk.entityRef(MESSAGE_KIND)),
    to: sk.optional(sk.entityRef(MESSAGE_KIND, { aliases: ['messageId', 'replyTo'] })),
    text: sk.string({ trim: true, min: 1, aliases: ['content', 'body', 'message'] }),
    requestId: sk.optional(sk.string({ min: 1, max: 128 })),
  }, {
    refine: value => (value['to'] ?? value['id']) !== undefined ? undefined : 'id or to is required',
  })
  const messageIdField = sk.entityRef(MESSAGE_KIND, { aliases: ['messageId'] })
  const editInput = sk.object({
    id: messageIdField,
    text: sk.string({ trim: true, min: 1, aliases: ['content', 'body', 'message'] }),
  })
  const idInput = sk.object({ id: messageIdField })
  const reactInput = sk.object({
    id: messageIdField,
    emoji: sk.string({ min: 1, max: 16 }),
  })
  const pinInput = sk.object({
    id: messageIdField,
    pinned: sk.optional(sk.boolean()),
  })
  const attachmentInput = sk.object({
    id: messageIdField,
    attachment: sk.string({ min: 1 }),
  })

  const disposers = [
    disposeKind,
    workspace.registerAction('readAttachment', {
      authority: 'routine',
      area: 'comms',
      kind: MESSAGE_KIND,
      summary: 'Read one file attached to a message, as base64.',
      input: attachmentInput,
      plan(input, actor) {
        // Reading the file takes the same access as reading its message.
        const message = messageOf(c, input.id, actor)
        if (message.deleted !== undefined || message.originalDeleted === true) refuse('message.gone')
        const file = message.attachments?.find(item => item.id === input.attachment)
        if (file === undefined) refuse('message.not-found')
        return {
          target: target(message.id, ''),
          text: { key: 'message.attachment-read' },
          // A read writes no activity row, and a member who may only read the Space may run it.
          silent: true,
          reads: true,
          apply: () => Promise.resolve({ value: { name: file.fileName, mediaType: file.mediaType, data: file.data }, patches: [] }),
        }
      },
    }),
    workspace.registerAction('listSessionReferences', {
      authority: 'routine',
      area: 'comms',
      kind: MESSAGE_KIND,
      summary: 'List the sender’s shareable conversations without returning their dialogue.',
      input: sk.object({ conv: sk.entityRef(GROUP_KIND) }),
      plan(input, actor) {
        recipients(c, actor, input.conv)
        return {
          target: target(UNPOSTED, ''),
          text: { key: 'message.attachment-read' },
          silent: true,
          reads: true,
          async apply() {
            const value = await referenceSessions(c, actor)
            recipients(c, actor, input.conv)
            return { value, patches: [] }
          },
        }
      },
    }),
    workspace.registerAction('previewSessionReference', {
      authority: 'routine',
      area: 'comms',
      kind: MESSAGE_KIND,
      summary: 'Preview a work session excerpt for its sender before sharing it in one conversation.',
      input: sk.object({ conv: sk.entityRef(GROUP_KIND), id: sk.string({ min: 1 }) }),
      plan(input, actor) {
        recipients(c, actor, input.conv)
        return {
          target: target(UNPOSTED, ''),
          text: { key: 'message.attachment-read' },
          silent: true,
          reads: true,
          async apply() {
            const { ref, range } = await resolveReference(c, actor, { kind: 'session', id: input.id })
            return { value: { ...previewOf(actor, input.conv, ref), range }, patches: [] }
          },
        }
      },
    }),
    workspace.registerAction('sendMessage', {
      authority: 'routine',
      area: 'comms',
      kind: MESSAGE_KIND,
      summary: 'Send a message to a group or direct message conversation.',
      input: sendInput,
      plan: (input, actor) => send(actor, input.conv, input.text, input),
    }),
    workspace.registerAction('replyMessage', {
      authority: 'routine',
      area: 'comms',
      kind: MESSAGE_KIND,
      summary: 'Reply directly to an existing message in its conversation.',
      input: replyInput,
      plan(input, actor) {
        const targetId = (input.to ?? input.id) as string
        const parent = messageOf(c, targetId, actor)
        return send(actor, parent.channelId, input.text, {
          replyTo: parent.id,
          ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
        })
      },
    }),
    workspace.registerAction('forwardMessage', {
      authority: 'routine',
      area: 'comms',
      kind: MESSAGE_KIND,
      summary: 'Forward a message to other conversations as a reference to the original.',
      input: forwardInput,
      // One forward of a person at a time, so a failed one takes back only its own copies.
      lockKeys: (_input, actor) => [`forward:${actor.id}`],
      plan(input, actor) {
        const message = messageOf(c, input.id, actor)
        const sourceId = c.domain.table('forward').get(message.id) ?? message.id
        const source = c.chat.message(ChatMessageId(sourceId), refOf(actor))
        if (message.deleted !== undefined || source === undefined || source.deleted !== undefined) refuse('message.gone')
        const targets = [...new Set(input.targets)]
        const sender = refOf(actor)
        for (const conv of targets) {
          // Reading a conversation is not enough: someone who left it can still read it but cannot post there.
          const member = c.chat.channel(ChannelId(conv), sender)?.members
            .some(item => item.kind === sender.kind && idOf(item) === idOf(sender))
          if (conv === message.channelId || member !== true) refuse('message.forward-target')
        }
        return {
          target: target(message.id, excerpt(source.content)),
          text: { key: 'message.forwarded', params: { excerpt: excerpt(source.content) } },
          async apply() {
            const patches: EntityPatch[] = []
            const made: ChatMessageId[] = []
            // A group deleted meanwhile cannot be listed; asking it would stop the other copies from being taken back.
            const copiesIn = (conv: string) => c.chat.channel(ChannelId(conv), sender) === undefined
              ? []
              : c.chat.messages(ChannelId(conv), sender)
                .filter(item => item.forwardedFrom === sourceId && idOf(item.author) === idOf(sender))
                .map(item => item.id)
            for (const conv of targets) {
              const held = new Set(copiesIn(conv))
              try {
                const sent = await send(actor, conv, source.content, {
                  forwardedFrom: ChatMessageId(sourceId),
                  attachments: (source.attachments ?? [])
                    .map(file => ({ fileName: file.fileName, mediaType: file.mediaType, data: file.data })),
                }).apply()
                made.push(sent.value.id)
                await c.domain.table('forward').put(sent.value.id, sourceId)
                patches.push(...sent.patches, putPatch(c, MESSAGE_KIND, sent.value.id))
              } catch (error) {
                // A send can fail after its copy was stored, so the failed conversation is searched too.
                const stored = copiesIn(conv).filter(id => !held.has(id))
                await withdrawCopies(c, actor, [...new Set([...made, ...stored])], error)
                throw error
              }
            }
            return { value: null, patches }
          },
        }
      },
    }),
    workspace.registerAction('editMessage', {
      authority: 'routine',
      area: 'comms',
      kind: MESSAGE_KIND,
      summary: 'Edit the text of an existing message.',
      input: editInput,
      plan(input, actor) {
        const message = messageOf(c, input.id, actor)
        return {
          target: target(message.id, excerpt(input.text)),
          text: { key: 'message.edited', params: { excerpt: excerpt(input.text) } },
          async apply() {
            await guard(() => c.chat.editMessage(message.id, input.text, refOf(actor)))
            const channel = c.chat.channel(message.channelId, refOf(actor))
            const groupTitle = channel?.group?.name ?? channel?.topic
            await workspace.indexEntityRefs(
              actor.spaceId,
              {
                kind: MESSAGE_KIND,
                id: String(message.id),
                ...(groupTitle === undefined ? {} : { title: groupTitle }),
              },
              [input.text],
            )
            return {
              value: null,
              patches: [putPatch(c, MESSAGE_KIND, message.id), ...copyPatches(c, message.id)],
            }
          },
          inverse: () => ({ action: 'editMessage', input: { id: message.id, text: message.content } }),
        }
      },
    }),
    workspace.registerAction('deleteMessage', {
      authority: 'routine',
      area: 'comms',
      kind: MESSAGE_KIND,
      summary: 'Soft-delete a message.',
      input: idInput,
      plan: (input, actor) => visibilityPlan(c, input.id, actor, {
        key: 'message.deleted', inverse: 'restoreMessage', apply: id => c.chat.deleteMessage(id, refOf(actor)),
      }),
    }),
    workspace.registerAction('removeMessages', {
      authority: 'routine',
      area: 'comms',
      kind: MESSAGE_KIND,
      summary: 'Delete messages: your own, or any in a group you own, for everybody; the others from your own view.',
      input: sk.object({ ids: sk.array(messageIdField, { min: 1 }) }),
      plan(input, actor) {
        const ref = refOf(actor)
        if (ref.kind !== 'human') refuse('group.human-creator')
        const rows = input.ids.map(id => messageOf(c, id, actor))
        const forAll = rows.filter((message) => {
          const creator = c.chat.channel(message.channelId, ref)?.group?.createdBy
          return message.deleted === undefined && message.envelopeId === undefined
            && (idOf(message.author) === actor.id || (creator !== undefined && idOf(creator) === actor.id))
        })
        const own = rows.filter(message => !forAll.includes(message))
        return {
          target: target(rows[0]?.id ?? UNPOSTED, ''),
          text: { key: 'message.deleted', params: { excerpt: '' } },
          inverse: () => ({
            action: 'restoreMessages',
            input: { ids: forAll.map(message => message.id), own: own.map(message => message.id) },
          }),
          async apply() {
            const patches: EntityPatch[] = []
            for (const message of forAll) {
              await guard(() => c.chat.deleteMessage(message.id, ref))
              patches.push(putPatch(c, MESSAGE_KIND, message.id), ...copyPatches(c, message.id))
            }
            for (const [conv, hidden] of Map.groupBy(own, message => message.channelId)) {
              const before = c.chat.preferences(ref).get(conv)?.removed ?? []
              const removed = [...new Set([...before, ...hidden.map(message => message.id)])]
              await guard(() => c.chat.setPreference(conv, { removed }, ref))
              patches.push(putPatch(c, GROUP_KIND, conv))
            }
            return { value: null, patches }
          },
        }
      },
    }),
    workspace.registerAction('restoreMessages', {
      authority: 'routine',
      area: 'comms',
      kind: MESSAGE_KIND,
      summary: 'Undo deleting messages.',
      input: sk.object({ ids: sk.array(messageIdField), own: sk.array(messageIdField) }),
      plan(input, actor) {
        const ref = refOf(actor)
        if (ref.kind !== 'human') refuse('group.human-creator')
        const own = input.own.map(id => messageOf(c, id, actor))
        return {
          target: target(UNPOSTED, ''),
          text: { key: 'message.restored', params: { excerpt: '' } },
          silent: true,
          async apply() {
            const patches: EntityPatch[] = []
            for (const id of input.ids) {
              await guard(() => c.chat.restoreMessage(ChatMessageId(id), ref))
              patches.push(putPatch(c, MESSAGE_KIND, id), ...copyPatches(c, ChatMessageId(id)))
            }
            for (const [conv, shown] of Map.groupBy(own, message => message.channelId)) {
              const ids = new Set<string>(shown.map(message => message.id))
              const removed = (c.chat.preferences(ref).get(conv)?.removed ?? []).filter(id => !ids.has(id))
              await guard(() => c.chat.setPreference(conv, { removed }, ref))
              patches.push(putPatch(c, GROUP_KIND, conv))
            }
            return { value: null, patches }
          },
        }
      },
    }),
    workspace.registerAction('restoreMessage', {
      authority: 'routine',
      area: 'comms',
      kind: MESSAGE_KIND,
      summary: 'Restore a previously deleted message.',
      input: idInput,
      plan: (input, actor) => visibilityPlan(c, input.id, actor, {
        key: 'message.restored', inverse: 'deleteMessage', apply: id => c.chat.restoreMessage(id, refOf(actor)),
      }),
    }),
    workspace.registerAction('toggleReaction', {
      authority: 'routine',
      area: 'comms',
      kind: MESSAGE_KIND,
      summary: 'Add or remove an emoji reaction on a message.',
      input: reactInput,
      plan(input, actor) {
        const message = messageOf(c, input.id, actor)
        return {
          target: target(message.id, excerpt(message.content)),
          text: { key: 'message.reacted', params: { emoji: input.emoji } },
          async apply() {
            await guard(() => c.chat.toggleReaction(message.id, input.emoji, refOf(actor)))
            return { value: null, patches: [putPatch(c, MESSAGE_KIND, message.id)] }
          },
          inverse: () => ({ action: 'toggleReaction', input }),
        }
      },
    }),
    workspace.registerAction('pinMessage', {
      authority: 'routine',
      area: 'comms',
      kind: MESSAGE_KIND,
      summary: 'Pin or unpin a message in its conversation.',
      input: pinInput,
      plan(input, actor) {
        const message = messageOf(c, input.id, actor)
        const pinned = input.pinned ?? message.pinned === undefined
        return {
          target: target(message.id, excerpt(message.content)),
          text: { key: pinned ? 'message.pinned' : 'message.unpinned', params: { excerpt: excerpt(message.content) } },
          async apply() {
            await guard(() => c.chat.setPinned(message.id, pinned, refOf(actor)))
            return { value: null, patches: [putPatch(c, MESSAGE_KIND, message.id)] }
          },
          inverse: () => ({ action: 'pinMessage', input: { id: message.id, pinned: !pinned } }),
        }
      },
    }),
  ]
  return () => { for (const dispose of disposers) dispose() }
}
