/**
 * The `message` kind and its actions. A message entity is one chat message of a group or direct message as the
 * viewing member reads it; space-chat owns the rows, the order, and the delivery to agents.
 * @module @moonweaveai/orsus-experimental-workspace-comms/messages
 */

import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import { CHAT_REF_KINDS, ChannelId, ChatMessageId, SpaceChat, type ChatDelivery, type ChatMessage, type ChatRef } from '@moonweaveai/orsus-experimental-space-chat'
import {
  EntityId, type ActorRef, type CollabCoordinatorService, type CollabDispatchRequest, type CollabHumanVerdict,
  type EntityFilter, type EntityPage, type EntitySummary, type SemanticField, type WorkspaceActor,
  type WorkspaceDomainService, type WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain'
import { lookupCollabCoordinator, type CollabCoordinatorHandle } from './mission-scheduler.ts'
import {
  entityHref, entityOf, guard, humanTitle, idOf, isRetired, looksLikeOpaqueId, nameOf, pageOf, plain, putPatch,
  refOf, refuse, whereText, type CommsContext,
} from './core.ts'
import { addressesEveryone, isStopCommand, maskQuotedAndCode } from './floor-controller.ts'
import { GROUP_KIND } from './groups.ts'
import { matchNamedRosterAgents } from './mission-scheduler.ts'
import { roomAgentProfilesOf } from './turn-router.ts'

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

function messageEntity(c: CommsContext, message: ChatMessage): WorkspaceEntity {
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
    text: message.deleted === undefined ? message.content : '',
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
    refs: plain(message.refs.map(ref => ({ kind: ref.kind, id: ref.id }))),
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
  readonly refs?: readonly ChatRef[] | undefined
  readonly referenceUrls?: readonly string[] | undefined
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

/**
 * Register the `message` kind and its actions.
 * @param c - communication context.
 * @param workspace - the domain to register with.
 * @returns one disposer that removes every registration.
 */
export function registerMessages(c: CommsContext, workspace: WorkspaceDomainService): () => void {
  const send = (actor: WorkspaceActor, conv: string, text: string, extra: SendExtra) => ({
    target: target('new', excerpt(text)),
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
      const route = combined.length > 0 ? combined : undefined
      const refs: ChatRef[] = [...(extra.refs ?? [])]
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
        const wave = isCollabHandle(collab)
          ? await collab.dispatch(dispatchReq, { sourceMessageId: posted.message.id })
          : await collab.dispatch(dispatchReq)
        const deliveries = isCollabHandle(collab) ? collab.deliveriesForWave(wave.waveId) : posted.deliveries
        const id = posted.message.id
        return {
          value: { id, deliveries: countDeliveries(c, deliveries) },
          patches: [putPatch(c, MESSAGE_KIND, id), putPatch(c, GROUP_KIND, conv)],
        }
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
          await collab.resumeHumanStep({
            waveId: activeWave.waveId,
            stepId: waitingStep.stepId,
            actor: { kind: 'human', id: actor.id, spaceId: actor.spaceId },
            verdict: classifyHumanReplyVerdict(text),
            note: text,
          })
          const id = posted.message.id
          return {
            value: { id, deliveries: countDeliveries(c, posted.deliveries) },
            patches: [putPatch(c, MESSAGE_KIND, id), putPatch(c, GROUP_KIND, conv)],
          }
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
          await c.floorController?.stopChannel(ChannelId(conv), humanRef)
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
          const id = posted.message.id
          return {
            value: { id, deliveries: countDeliveries(c, posted.deliveries) },
            patches: [putPatch(c, MESSAGE_KIND, id), putPatch(c, GROUP_KIND, conv)],
          }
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
        // otherwise single named roster agent -> sticky lastAddressedAgent -> Group Lead.
        let targetAgents: string[] = []
        if (addressesEveryone(text)) {
          const lead = channel.group?.lead
          targetAgents = lead !== undefined && activeAgentIds.includes(lead)
            ? [lead, ...activeAgentIds.filter(id => id !== lead)]
            : [...activeAgentIds]
        } else if (combined.length > 0) {
          targetAgents = combined
        } else {
          const namedRosterIds = matchNamedRosterAgents(text, rosterAgents).map(hit => hit.id)
          const sticky = c.floorController?.lastAddressedAgent(conv)
          const stickyId = sticky === undefined ? undefined : ResidentId(sticky)
          const lead = channel.group?.lead
          const firstNamed = namedRosterIds[0]
          if (firstNamed !== undefined) {
            targetAgents = [firstNamed]
          } else if (stickyId !== undefined && activeAgentIds.includes(stickyId)) {
            targetAgents = [stickyId]
          } else {
            const recentMsgs = c.chat.messages(ChannelId(conv), humanRef)
            let lastSpokenAgent: ResidentId | undefined
            for (let idx = recentMsgs.length - 1; idx >= 0; idx -= 1) {
              const msg = recentMsgs[idx]
              if (msg === undefined || msg.deleted !== undefined) continue
              if (msg.author.kind === 'agent' && activeAgentIds.includes(msg.author.resident)) {
                lastSpokenAgent = msg.author.resident
                break
              }
            }
            if (lastSpokenAgent !== undefined) {
              targetAgents = [lastSpokenAgent]
            } else if (lead !== undefined && activeAgentIds.includes(lead)) {
              targetAgents = [lead]
            } else if (activeAgentIds[0] !== undefined) {
              targetAgents = [activeAgentIds[0]]
            }
          }
        }

        // Multi-agent explicit addressing (@A @B or @everyone): run 1-at-a-time through the floor controller.
        if (c.floorController !== undefined && targetAgents.length >= 2) {
          const posted = await postChat({
            routed: true,
            deferDelivery: true,
            routeOverride: targetAgents,
          })
          await guard(() => c.chat.markRead(ChannelId(conv), posted.message.id, humanRef))
          const deliveries = await c.floorController.enqueueSequence({
            channelId: ChannelId(conv),
            messageId: posted.message.id,
            residents: targetAgents.map(id => ResidentId(id)),
            sponsorHuman: humanRef,
            humanNames: humanNamesMap(c, channel.members),
            allowPass: true,
            beforeDeliver: (resident) => { c.syncChatPermissions?.(conv, [resident]) },
          })
          const id = posted.message.id
          return {
            value: { id, deliveries: countDeliveries(c, deliveries) },
            patches: [putPatch(c, MESSAGE_KIND, id), putPatch(c, GROUP_KIND, conv)],
          }
        }

        // Single-agent direct path (or fallback when floorController is not mounted).
        c.floorController?.recordHumanTurn(conv, targetAgents.length === 1 ? targetAgents[0] : undefined)
        const posted = await postChat({
          routed: true,
          deferDelivery: false,
          routeOverride: targetAgents,
        })
        await guard(() => c.chat.markRead(ChannelId(conv), posted.message.id, humanRef))
        notifyDelivered(posted.deliveries)
        const id = posted.message.id
        return {
          value: { id, deliveries: countDeliveries(c, posted.deliveries) },
          patches: [putPatch(c, MESSAGE_KIND, id), putPatch(c, GROUP_KIND, conv)],
        }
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

      // 4. Direct fast path (DMs and plain agent-authored posts).
      const posted = await postChat({ routed: true, deferDelivery: false })
      if (actorRef.kind === 'human') {
        await guard(() => c.chat.markRead(ChannelId(conv), posted.message.id, actorRef))
      } else if (collab !== undefined && isCollabHandle(collab)) {
        collab.observeAgentMessage(conv, actor.id, text)
      }
      notifyDelivered(posted.deliveries)
      const id = posted.message.id
      return {
        value: { id, deliveries: countDeliveries(c, posted.deliveries) },
        patches: [putPatch(c, MESSAGE_KIND, id), putPatch(c, GROUP_KIND, conv)],
      }
    },
  })
  const disposeKind = workspace.registerKind(MESSAGE_KIND, {
    descriptor: {
      summary: 'Chat message in a group channel or direct message.',
      searchableFields: ['text'],
      summarize: entity => summarizeMessage(c, entity),
    },
    list(filter: EntityFilter, viewer: WorkspaceActor): EntityPage {
      const ref = refOf(viewer)
      const named = whereText(filter, 'conv')
      const conversations = named === undefined
        ? c.chat.channels(ref).filter(channel => channel.scope.kind === 'group' || channel.scope.kind === 'dm').map(channel => channel.id)
        : [ChannelId(named)]
      const items = conversations.flatMap(conv => c.chat.messages(conv, ref).slice(-c.limits.historyWindow))
        .map(message => messageEntity(c, message))
      return pageOf(items, filter)
    },
    get(id: EntityId, viewer: WorkspaceActor): WorkspaceEntity | undefined {
      const message = c.chat.message(ChatMessageId(id), refOf(viewer))
      return message === undefined ? undefined : messageEntity(c, message)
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
    id: sk.string({ min: 1 }),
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
  })
  const replyInput = sk.object({
    id: sk.optional(sk.entityRef(MESSAGE_KIND)),
    to: sk.optional(sk.entityRef(MESSAGE_KIND, { aliases: ['messageId', 'replyTo'] })),
    text: sk.string({ trim: true, min: 1, aliases: ['content', 'body', 'message'] }),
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

  const disposers = [
    disposeKind,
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
        return send(actor, parent.channelId, input.text, { replyTo: parent.id })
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
            return { value: null, patches: [putPatch(c, MESSAGE_KIND, message.id)] }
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
      plan(input, actor) {
        const message = messageOf(c, input.id, actor)
        return {
          target: target(message.id, excerpt(message.content)),
          text: { key: 'message.deleted', params: { excerpt: excerpt(message.content) } },
          async apply() {
            await guard(() => c.chat.deleteMessage(message.id, refOf(actor)))
            return { value: null, patches: [putPatch(c, MESSAGE_KIND, message.id)] }
          },
          inverse: () => ({ action: 'restoreMessage', input: { id: message.id } }),
        }
      },
    }),
    workspace.registerAction('restoreMessage', {
      authority: 'routine',
      area: 'comms',
      kind: MESSAGE_KIND,
      summary: 'Restore a previously deleted message.',
      input: idInput,
      plan(input, actor) {
        const message = messageOf(c, input.id, actor)
        return {
          target: target(message.id, excerpt(message.content)),
          text: { key: 'message.restored', params: { excerpt: excerpt(message.content) } },
          async apply() {
            await guard(() => c.chat.restoreMessage(message.id, refOf(actor)))
            return { value: null, patches: [putPatch(c, MESSAGE_KIND, message.id)] }
          },
          inverse: () => ({ action: 'deleteMessage', input: { id: message.id } }),
        }
      },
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
