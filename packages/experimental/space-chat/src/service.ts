/**
 * Space-chat provider: channels, messages, resident delivery, bus projection, and card actions.
 * @module @moonweaveai/dsh-experimental-space-chat/service
 */

import type { Agent } from '@moonweaveai/dsh-agent'
import type { AgentBusService, BusEnvelope } from '@moonweaveai/dsh-experimental-agent-bus/types'
import { memberKey } from '@moonweaveai/dsh-experimental-agent-bus'
import { TriggerEventId } from '@moonweaveai/dsh-experimental-duty/types'
import type { DutyService } from '@moonweaveai/dsh-experimental-duty/types'
import type { ResidentService } from '@moonweaveai/dsh-experimental-resident'
import { ResidentId, TopicKey, type DutySpec, type MemberRef } from '@moonweaveai/dsh-experimental-resident/types'
import { createUserMessage } from '@moonweaveai/dsh-llm'
import type { Domain } from '@moonweaveai/dsh-storage-domain'
import type { Clock } from '@moonweaveai/dsh-util-time'
import { SpaceChatError } from './errors.ts'
import { chatSource, frameChatMessage } from './frame.ts'
import type { chatChannelDomainSpec, chatMessageDomainSpec } from './schema.ts'
import {
  ChannelId, ChatMessageId,
  type ChatChannel, type ChatDelivery, type ChatMessage, type ChatRef, type ChatTaskStore,
  type ConvertToTaskResult, type CreateChannelRequest, type PostedChat, type PostMessageRequest,
  type ReassignResult, type SpaceChatService, type TriggerEvent,
} from './types.ts'
import type { BusThread, SendReceipt } from '@moonweaveai/dsh-experimental-agent-bus/types'

type ChannelDomain = Domain<typeof chatChannelDomainSpec>
type MessageDomain = Domain<typeof chatMessageDomainSpec>

const MENTION = /@(agent|human):(\S+)/g

/**
 * Stored space chat. Card actions call `ctx.agentBus` with the human actor.
 */
export class SpaceChat implements SpaceChatService {
  private stopped = false

  /**
   * @param channelDomain - open `chat_channel` domain.
   * @param messageDomain - open `chat_message` domain.
   * @param residents - resident threads that receive chat deliveries.
   * @param bus - agent bus for projection and card actions.
   * @param clock - clock for timestamps.
   * @param createId - id source. The service prefixes channel and message ids.
   * @param taskStore - Space task create and owner change, when mounted.
   * @param duties - optional duty admission. Chat deliveries use source kind `chat` from this package.
   */
  constructor(
    private readonly channelDomain: ChannelDomain,
    private readonly messageDomain: MessageDomain,
    private readonly residents: ResidentService,
    private readonly bus: AgentBusService,
    private readonly clock: Clock,
    private readonly createId: () => string,
    private readonly taskStore: ChatTaskStore | undefined,
    private readonly duties: DutyService | undefined,
  ) {}

  /**
   * Stop accepting calls.
   */
  stop(): void {
    this.stopped = true
  }

  async createChannel(request: CreateChannelRequest): Promise<ChatChannel> {
    this.assertRunning()
    requireText(request.scope.ref, 'scope-invalid', 'A channel scope ref must not be empty.')
    if (request.members.length === 0) {
      throw new SpaceChatError('members-invalid', 'A channel must have at least one member.')
    }
    const members = dedupe(request.members)
    const channel: ChatChannel = {
      id: ChannelId(`channel-${this.createId()}`),
      scope: request.scope,
      members,
      ...(request.projectionOf === undefined ? {} : { projectionOf: request.projectionOf }),
    }
    await this.channelDomain.table('channel').put(channel.id, channel)
    return channel
  }

  channel(channelId: ChannelId): ChatChannel | undefined {
    this.assertRunning()
    return this.channelDomain.table('channel').get(channelId)
  }

  channels(): readonly ChatChannel[] {
    this.assertRunning()
    return [...this.channelDomain.table('channel').entries()]
      .map(([, channel]) => channel)
      .sort((left, right) => left.id.localeCompare(right.id))
  }

  async postMessage(author: MemberRef, request: PostMessageRequest): Promise<PostedChat> {
    this.assertRunning()
    const channel = this.requireChannel(request.channelId)
    this.assertMember(channel, author)
    const content = requireText(request.content, 'content-invalid', 'content must not be empty.')
    const refs = this.refsOf(request.refs)
    const message: ChatMessage = {
      id: ChatMessageId(`msg-${this.createId()}`),
      channelId: channel.id,
      author,
      content,
      refs,
      createdAt: this.clock.now().getTime(),
    }
    await this.messageDomain.table('message').put(message.id, message)
    const known = new Set(this.residents.list().filter(resident => resident.state !== 'archived').map(resident => resident.id))
    const mentioned = mentionedResidents(content, known)
    const covered = respondResidents(this.residents, channel)
    const targets = uniqueResidents([...mentioned, ...covered].filter(id => author.kind !== 'agent' || author.resident !== id))
    const trigger = this.triggerFor(message, channel, targets)
    if (this.duties !== undefined) await this.duties.deliver(trigger)
    const deliveries: ChatDelivery[] = []
    for (const resident of targets) {
      deliveries.push(await this.deliverResident(message, resident))
    }
    return { message, trigger, deliveries }
  }

  messages(channelId: ChannelId): readonly ChatMessage[] {
    this.assertRunning()
    this.requireChannel(channelId)
    return [...this.messageDomain.table('message').entries()]
      .map(([, message]) => message)
      .filter(message => message.channelId === channelId)
      .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id))
  }

  async convertToTask(messageId: ChatMessageId, actor: MemberRef, spaceId: string, title?: string): Promise<ConvertToTaskResult> {
    this.assertRunning()
    this.assertHuman(actor)
    if (spaceId.trim().length === 0) throw new SpaceChatError('space-invalid', 'spaceId must not be empty.')
    const store = this.requireTaskStore()
    const message = this.requireMessage(messageId)
    const heading = title === undefined || title.trim().length === 0 ? taskTitle(message.content) : title.trim()
    const task = await store.createTask({
      title: heading,
      body: `${message.content}\n\nchat_message:${message.id}`,
      spaceId,
      actor,
      ...(message.author.kind === 'agent' ? { assignee: message.author } : {}),
    })
    const next: ChatMessage = {
      ...message,
      refs: withRef(message.refs, { kind: 'task', id: task.id }),
      editedAt: this.clock.now().getTime(),
    }
    await this.messageDomain.table('message').put(next.id, next)
    return { task, message: next }
  }

  async reassign(messageId: ChatMessageId, owner: MemberRef, actor: MemberRef): Promise<ReassignResult> {
    this.assertRunning()
    this.assertHuman(actor)
    const projected = this.requireProjected(messageId)
    const threadId = projected.envelope.threadId
    const taskId = taskIdOf(projected.message, projected.envelope)
    if (taskId !== undefined && owner.kind === 'human') {
      throw new SpaceChatError(
        'task-owner-seam',
        'Human task owner writes use ctx.spaceRegistry.saveTask(pageId, expectedRevision, { ownerPrincipalId }). This package calls ctx.spaceRegistry.updatePage(pageId, { assigneeAgentId }) for agent owners only.',
      )
    }
    const refs = taskId === undefined ? projected.envelope.refs : [{ kind: 'task' as const, id: taskId }]
    const receipt = await this.bus.send(actor, {
      to: owner,
      act: 'handoff',
      content: `Reassigned from chat ${projected.message.id}`,
      threadId,
      refs,
    })
    if (taskId !== undefined) {
      await this.requireTaskStore().assignTask(taskId, owner, actor)
    }
    return { receipt, thread: receipt.thread, taskId }
  }

  async freeze(messageId: ChatMessageId, reason: string, actor: MemberRef): Promise<BusThread> {
    this.assertRunning()
    this.assertHuman(actor)
    const projected = this.requireProjected(messageId)
    return this.bus.freeze(projected.envelope.threadId, reason, actor)
  }

  async escalate(messageId: ChatMessageId, actor: MemberRef): Promise<SendReceipt> {
    this.assertRunning()
    this.assertHuman(actor)
    const projected = this.requireProjected(messageId)
    const thread = this.bus.thread(projected.envelope.threadId)
    const extra = projected.envelope.to.kind === 'circle' ? undefined : projected.envelope.to
    const target = escalateTarget(
      thread?.participants ?? [],
      thread?.starter ?? projected.envelope.from,
      actor,
      extra,
    )
    return this.bus.send(actor, {
      to: target,
      act: 'escalate',
      content: `Escalated from chat ${projected.message.id}`,
      threadId: projected.envelope.threadId,
      refs: projected.envelope.refs,
    })
  }

  async projectEnvelope(envelope: BusEnvelope): Promise<void> {
    if (this.stopped) return
    const thread = this.bus.thread(envelope.threadId)
    if (thread === undefined) return
    for (const channel of this.channels()) {
      if (channel.projectionOf === undefined) continue
      if (!allBelong(thread.participants, channel.members)) continue
      if (this.hasEnvelope(channel.id, envelope.id)) continue
      const message: ChatMessage = {
        id: ChatMessageId(`msg-${this.createId()}`),
        channelId: channel.id,
        author: envelope.from,
        content: envelope.content,
        refs: envelope.refs.map(ref => ({ kind: ref.kind, id: ref.id })),
        envelopeId: envelope.id,
        createdAt: envelope.createdAt,
      }
      await this.messageDomain.table('message').put(message.id, message)
    }
  }

  private assertRunning(): void {
    if (this.stopped) throw new SpaceChatError('stopped', 'Space chat has stopped.')
  }

  private assertHuman(actor: MemberRef): void {
    if (actor.kind !== 'human') {
      throw new SpaceChatError('actor-not-human', 'Card actions and task conversion require a human actor.')
    }
  }

  private requireChannel(channelId: ChannelId): ChatChannel {
    const channel = this.channelDomain.table('channel').get(channelId)
    if (channel === undefined) throw new SpaceChatError('channel-not-found', `No chat channel has id ${channelId}.`)
    return channel
  }

  private requireMessage(messageId: ChatMessageId): ChatMessage {
    const message = this.messageDomain.table('message').get(messageId)
    if (message === undefined) throw new SpaceChatError('message-not-found', `No chat message has id ${messageId}.`)
    return message
  }

  private requireProjected(messageId: ChatMessageId): { message: ChatMessage; envelope: BusEnvelope } {
    const message = this.requireMessage(messageId)
    if (message.envelopeId === undefined) {
      throw new SpaceChatError('not-projection', 'Card actions require a chat message that mirrors a bus envelope.')
    }
    for (const channel of this.channels()) {
      if (channel.id !== message.channelId) continue
      for (const member of channel.members) {
        for (const thread of this.bus.threads(member)) {
          const envelope = this.bus.read(thread.id, member).envelopes.find(item => item.id === message.envelopeId)
          if (envelope !== undefined) return { message, envelope }
        }
      }
    }
    throw new SpaceChatError('not-projection', `No bus envelope has id ${message.envelopeId}.`)
  }

  private requireTaskStore(): ChatTaskStore {
    if (this.taskStore === undefined) {
      throw new SpaceChatError(
        'task-store-required',
        'Task create uses ctx.spaceRegistry.createPage({ kind: \'task\' }). Agent owner change uses ctx.spaceRegistry.updatePage(pageId, { assigneeAgentId }).',
      )
    }
    return this.taskStore
  }

  private assertMember(channel: ChatChannel, member: MemberRef): void {
    if (!channel.members.some(item => memberKey(item) === memberKey(member))) {
      throw new SpaceChatError('not-member', 'The member is not in this channel.')
    }
  }

  private refsOf(refs: readonly ChatRef[] | undefined): readonly ChatRef[] {
    const list = refs ?? []
    for (const ref of list) {
      if (ref.id.trim().length === 0) throw new SpaceChatError('refs-invalid', 'A reference id must not be empty.')
    }
    return list
  }

  private triggerFor(message: ChatMessage, channel: ChatChannel, targets: readonly ResidentId[]): TriggerEvent {
    return {
      id: TriggerEventId(`chat:${message.id}`),
      kind: 'chat',
      origin: { source: 'space-chat', ref: channel.id },
      trust: message.author.kind === 'human' ? 'verified' : 'internal',
      dedupeKey: message.id,
      occurredAt: new Date(message.createdAt),
      payload: [{ type: 'text', text: message.content }],
      ...(targets.length === 0 ? {} : { targets }),
      topicHint: channel.id,
    }
  }

  private async deliverResident(message: ChatMessage, resident: ResidentId): Promise<ChatDelivery> {
    const agent = await this.residents.openThread(resident, TopicKey(`chat:${message.channelId}`))
    const payload = createUserMessage({
      content: [{ type: 'text', text: frameChatMessage(message) }],
      source: chatSource(message),
    })
    const mode = deliverToAgent(agent, payload)
    return { resident, mode, sessionId: agent.id }
  }

  private hasEnvelope(channelId: ChannelId, envelopeId: BusEnvelope['id']): boolean {
    return [...this.messageDomain.table('message').entries()]
      .some(([, message]) => message.channelId === channelId && message.envelopeId === envelopeId)
  }
}

function deliverToAgent(agent: Agent, message: ReturnType<typeof createUserMessage>): 'steer' | 'followup' {
  if (agent.status === 'running') {
    agent.steer(message)
    return 'steer'
  }
  agent.followup(message)
  return 'followup'
}

function requireText(value: string, code: 'content-invalid' | 'scope-invalid', message: string): string {
  if (value.trim().length === 0) throw new SpaceChatError(code, message)
  return value
}

function dedupe(members: readonly MemberRef[]): MemberRef[] {
  const seen = new Set<string>()
  const out: MemberRef[] = []
  for (const member of members) {
    const key = memberKey(member)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(member)
  }
  return out
}

function uniqueResidents(ids: readonly ResidentId[]): ResidentId[] {
  const seen = new Set<string>()
  const out: ResidentId[] = []
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

function allBelong(participants: readonly MemberRef[], members: readonly MemberRef[]): boolean {
  const allowed = new Set(members.map(memberKey))
  return participants.every(participant => allowed.has(memberKey(participant)))
}

function mentionedResidents(content: string, known: ReadonlySet<string>): ResidentId[] {
  const ids: ResidentId[] = []
  MENTION.lastIndex = 0
  for (const match of content.matchAll(MENTION)) {
    const id = match[2]
    if (match[1] === 'agent' && id !== undefined && known.has(id)) ids.push(ResidentId(id))
  }
  return ids
}

function respondResidents(residents: ResidentService, channel: ChatChannel): ResidentId[] {
  const ids: ResidentId[] = []
  for (const resident of residents.list()) {
    if (resident.state === 'archived') continue
    if (resident.charter.duties.some(duty => dutyCoversChannel(duty, channel))) ids.push(resident.id)
  }
  return ids
}

function dutyCoversChannel(duty: DutySpec, channel: ChatChannel): boolean {
  if (duty.kind !== 'respond') return false
  return duty.triggers.some((trigger) => {
    if (trigger.kind !== 'chat') return false
    const config = trigger.config
    const channelId = config['channelId']
    if (typeof channelId === 'string') return channelId === channel.id
    const ref = config['ref']
    if (typeof ref === 'string') return ref === channel.id
    const scopeKind = config['scopeKind']
    const scopeRef = config['scopeRef']
    if (typeof scopeKind === 'string' && typeof scopeRef === 'string') {
      return scopeKind === channel.scope.kind && scopeRef === channel.scope.ref
    }
    return channelId === undefined && ref === undefined && scopeKind === undefined && scopeRef === undefined
  })
}

function taskTitle(content: string): string {
  const trimmed = content.trim()
  const newline = trimmed.indexOf('\n')
  const line = newline === -1 ? trimmed : trimmed.slice(0, newline)
  return line.length <= 80 ? line : `${line.slice(0, 79)}…`
}

function withRef(refs: readonly ChatRef[], extra: ChatRef): readonly ChatRef[] {
  if (refs.some(ref => ref.kind === extra.kind && ref.id === extra.id)) return refs
  return [...refs, extra]
}

function taskIdOf(message: ChatMessage, envelope: BusEnvelope): string | undefined {
  const fromMessage = [...message.refs].reverse().find(ref => ref.kind === 'task')
  if (fromMessage !== undefined) return fromMessage.id
  return envelope.refs.find(ref => ref.kind === 'task')?.id
}

/**
 * Pick the escalate recipient: another participant when present, otherwise the starter.
 * @param participants - thread members.
 * @param starter - thread starter.
 * @param actor - human who commanded the escalate.
 * @param extra - envelope recipient when it is a member and not the actor.
 * @returns the bus target.
 */
export function escalateTarget(
  participants: readonly MemberRef[],
  starter: MemberRef,
  actor: MemberRef,
  extra?: MemberRef,
): MemberRef {
  const other = participants.find(member => memberKey(member) !== memberKey(actor))
  if (other !== undefined) return other
  if (extra !== undefined && memberKey(extra) !== memberKey(actor)) return extra
  return starter
}
