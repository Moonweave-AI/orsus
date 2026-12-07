/**
 * The `ctx.channels` implementation: adapter registry, sender and thread records, admission of inbound messages
 * into duty, and the owner-routine or approval-gated outbound path.
 * @module @moonweaveai/orsus-experimental-channels/service
 */

import type { CloudEventParser, DutyService, TriggerEvent } from '@moonweaveai/orsus-experimental-duty'
import type ApprovalService from '@moonweaveai/orsus-user-approval'
import type { ApprovalOutcome } from '@moonweaveai/orsus-user-approval/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { CloudEventError } from '@moonweaveai/orsus-experimental-duty'
import { ChannelError } from './errors.ts'
import {
  ADAPTER_ID_PATTERN,
  channelThreadIdOf,
  externalPrincipalIdOf,
  type ChannelThreadId,
  type ExternalPrincipalId,
  type PrincipalRole,
} from './ids.ts'
import type { ChannelIdentityDomain, ChannelThreadDomain } from './schema.ts'
import type {
  AssignableRole,
  ChannelAdapter,
  ChannelIdentityRecord,
  ChannelIngestResult,
  ChannelInterruptGate,
  ChannelProactiveEventSink,
  ChannelSendRequest,
  ChannelSendResult,
  ChannelService,
  ChannelThreadRecord,
  InboundChannelMessage,
} from './types.ts'

/** Tool name under which a non-owner send appears in `approval/asked` audit events. */
export const CHANNEL_SEND_TOOL = 'channel_send'

/** Standing a configuration seeds for one sender. */
export interface PrincipalSeed {
  /** Platform sender id. */
  readonly externalId: string
  /** Standing to store. */
  readonly role: PrincipalRole
}

/** Dependencies of {@link ChannelServiceImpl}. */
export interface ChannelServiceOptions {
  /** Opened `channel_identity` domain; the service closes nothing it did not open. */
  readonly identityDomain: ChannelIdentityDomain
  /** Opened `channel_thread` domain. */
  readonly threadDomain: ChannelThreadDomain
  /** Duty admission. */
  readonly duties: Pick<DutyService, 'deliver'>
  /** Approval dispatch for non-owner sends. */
  readonly approval: Pick<ApprovalService, 'request'>
  /** Shared CloudEvents parser; its `maxDataBytes` bounds one message. */
  readonly parser: CloudEventParser
  /** Time source for record timestamps. */
  readonly clock: Clock
  /** Optional lazy reader of `ctx.heartbeat` for emitting structured proactive events on inbound messages. */
  readonly proactiveEvents?: (() => ChannelProactiveEventSink | undefined) | undefined
  /** Optional lazy reader of `ctx.intervention` for gating unsolicited proactive outbound notifications. */
  readonly interruptGate?: (() => ChannelInterruptGate | undefined) | undefined
  /** Optional warning sink for contained soft-integration failures. */
  readonly warn?: ((message: string, error?: unknown) => void) | undefined
}

/** Implementation of {@link ChannelService}. */
export class ChannelServiceImpl implements ChannelService {
  private readonly adapters = new Map<string, ChannelAdapter>()
  private readonly inflight = new Set<Promise<unknown>>()
  private readonly lifetime = new AbortController()
  private closed = false

  /**
   * @param options - opened domains, duty admission, approval dispatch, parser, and clock.
   */
  constructor(private readonly options: ChannelServiceOptions) {}

  registerAdapter(adapter: ChannelAdapter): () => void {
    this.assertOpen()
    if (!ADAPTER_ID_PATTERN.test(adapter.id)) {
      throw new ChannelError('channel adapter id must be lowercase letters, digits, and hyphens, starting with a letter', 'CHANNEL_ADAPTER_INVALID')
    }
    if (this.adapters.has(adapter.id)) {
      throw new ChannelError(`channel adapter '${adapter.id}' is already registered`, 'CHANNEL_ADAPTER_DUPLICATE')
    }
    this.adapters.set(adapter.id, adapter)
    return () => {
      if (this.adapters.get(adapter.id) === adapter) this.adapters.delete(adapter.id)
    }
  }

  listAdapters(): readonly string[] {
    return [...this.adapters.keys()]
  }

  ingest(adapter: string, message: InboundChannelMessage): Promise<ChannelIngestResult> {
    return this.track(() => this.admit(adapter, message))
  }

  send(request: ChannelSendRequest): Promise<ChannelSendResult> {
    return this.track(() => this.dispatch(request))
  }

  async assignRole(adapter: string, externalId: string, role: AssignableRole): Promise<ChannelIdentityRecord> {
    this.assertOpen()
    this.requireAdapter(adapter)
    const id = externalPrincipalIdOf(adapter, externalId)
    const now = this.options.clock.now().getTime()
    return this.options.identityDomain.transaction((tx) => {
      const table = tx.table('identities')
      const current = table.get(id)
      if (current?.role === 'owner') {
        throw new ChannelError('the owner standing comes from configuration and cannot be reassigned', 'CHANNEL_ROLE_FORBIDDEN')
      }
      const next: ChannelIdentityRecord = current === undefined
        ? { id, adapter, externalId, role, createdAt: now, updatedAt: now }
        : { ...current, role, updatedAt: now }
      table.put(id, next)
      return next
    })
  }

  identity(id: ExternalPrincipalId): ChannelIdentityRecord | undefined {
    return this.options.identityDomain.table('identities').get(id)
  }

  identities(adapter?: string): readonly ChannelIdentityRecord[] {
    const all = [...this.options.identityDomain.table('identities').entries()].map(([, record]) => record)
    return adapter === undefined ? all : all.filter(record => record.adapter === adapter)
  }

  thread(id: ChannelThreadId): ChannelThreadRecord | undefined {
    return this.options.threadDomain.table('threads').get(id)
  }

  threads(adapter?: string): readonly ChannelThreadRecord[] {
    const all = [...this.options.threadDomain.table('threads').entries()].map(([, record]) => record)
    return adapter === undefined ? all : all.filter(record => record.adapter === adapter)
  }

  /**
   * Make the stored standings of one adapter match its configuration: listed senders take the listed role, and a
   * stored owner that the configuration no longer lists becomes `unknown`.
   * @param adapter - adapter instance the seeds belong to.
   * @param seeds - configured standings.
   * @returns resolution once the transaction is durable.
   */
  async syncPrincipals(adapter: string, seeds: readonly PrincipalSeed[]): Promise<void> {
    this.assertOpen()
    const now = this.options.clock.now().getTime()
    const listed = new Map(seeds.map(seed => [externalPrincipalIdOf(adapter, seed.externalId), seed]))
    await this.options.identityDomain.transaction((tx) => {
      const table = tx.table('identities')
      for (const [id, current] of table.entries()) {
        if (current.adapter === adapter && current.role === 'owner' && !listed.has(id)) {
          table.put(id, { ...current, role: 'unknown', updatedAt: now })
        }
      }
      for (const [id, seed] of listed) {
        const current = table.get(id)
        if (current?.role === seed.role) continue
        table.put(id, current === undefined
          ? { id, adapter, externalId: seed.externalId, role: seed.role, createdAt: now, updatedAt: now }
          : { ...current, role: seed.role, updatedAt: now })
      }
    })
  }

  /**
   * Refuse new work, abort pending approvals and sends, and wait for operations already running.
   * @returns resolution once no operation is running.
   */
  async dispose(): Promise<void> {
    this.closed = true
    this.lifetime.abort()
    await Promise.allSettled([...this.inflight])
  }

  private assertOpen(): void {
    if (this.closed) throw new ChannelError('the channels service is closed', 'CHANNEL_CLOSED')
  }

  private requireAdapter(id: string): ChannelAdapter {
    const adapter = this.adapters.get(id)
    if (adapter === undefined) throw new ChannelError(`no channel adapter is registered as '${id}'`, 'CHANNEL_ADAPTER_UNKNOWN')
    return adapter
  }

  private async track<T>(operation: () => Promise<T>): Promise<T> {
    this.assertOpen()
    const running = operation()
    this.inflight.add(running)
    try {
      return await running
    } finally {
      this.inflight.delete(running)
    }
  }

  private async admit(adapterId: string, message: InboundChannelMessage): Promise<ChannelIngestResult> {
    this.requireAdapter(adapterId)
    if (message.messageId === '' || message.conversationId === '' || message.sender.externalId === ''
      || message.text.trim() === '' || !Number.isFinite(message.sentAt)) {
      throw new ChannelError('inbound message needs a message id, conversation id, sender id, text, and send time', 'CHANNEL_MESSAGE_INVALID')
    }
    const now = this.options.clock.now().getTime()
    const principalId = externalPrincipalIdOf(adapterId, message.sender.externalId)
    const threadId = channelThreadIdOf(adapterId, message.conversationId)
    const identity = await this.recordSender(principalId, adapterId, message, now)
    await this.recordThread(threadId, principalId, adapterId, message, now)
    const content: JsonValue = {
      principal: identity.role,
      sender: {
        id: principalId,
        ...message.sender.displayName === undefined ? {} : { name: message.sender.displayName },
      },
      thread: threadId,
      text: message.text,
      ...message.topic === undefined ? {} : { topic: message.topic },
    }
    const trigger = this.normalize(adapterId, message, threadId, content)
    const decision = await this.options.duties.deliver(trigger)
    await this.forwardProactiveEvent(adapterId, threadId, principalId, identity.role, message)
    return { threadId, principal: identity.role, decision }
  }

  private async forwardProactiveEvent(
    adapterId: string,
    threadId: ChannelThreadId,
    principalId: ExternalPrincipalId,
    role: PrincipalRole,
    message: InboundChannelMessage,
  ): Promise<void> {
    const sink = this.options.proactiveEvents?.()
    if (sink === undefined) return
    const excerpt = message.text.replace(/\s+/gu, ' ').trim().slice(0, 140)
    const sender = message.sender.displayName ?? message.sender.externalId
    try {
      await sink.enqueueEvent({
        source: 'message',
        sourceName: adapterId,
        kind: 'channel-inbound',
        summary: `${sender}: ${excerpt}`,
        priority: role === 'owner' ? 'high' : 'normal',
        dedupeKey: `${adapterId}:${message.messageId}`,
        payload: {
          adapter: adapterId,
          threadId,
          principalId,
          role,
          messageId: message.messageId,
          ...(message.topic === undefined ? {} : { topic: message.topic }),
        },
        occurredAt: message.sentAt,
      })
    } catch (error: unknown) {
      this.options.warn?.(`channels: proactive event forwarding failed for adapter '${adapterId}'.`, error)
    }
  }

  private normalize(adapterId: string, message: InboundChannelMessage, threadId: ChannelThreadId, content: JsonValue): TriggerEvent {
    try {
      return this.options.parser.channel({
        source: adapterId,
        messageId: message.messageId,
        conversationId: threadId,
        content,
        sentAt: message.sentAt,
      }).trigger
    } catch (error: unknown) {
      if (error instanceof CloudEventError) {
        throw new ChannelError(`the message was refused as a CloudEvent: ${error.code}`, 'CHANNEL_MESSAGE_REJECTED', { cause: error })
      }
      throw error
    }
  }

  private recordSender(
    id: ExternalPrincipalId,
    adapter: string,
    message: InboundChannelMessage,
    now: number,
  ): Promise<ChannelIdentityRecord> {
    const displayName = message.sender.displayName
    return this.options.identityDomain.transaction((tx) => {
      const table = tx.table('identities')
      const current = table.get(id)
      if (current === undefined) {
        const created: ChannelIdentityRecord = {
          id,
          adapter,
          externalId: message.sender.externalId,
          role: 'unknown',
          ...displayName === undefined ? {} : { displayName },
          createdAt: now,
          updatedAt: now,
        }
        table.put(id, created)
        return created
      }
      if (displayName === undefined || displayName === current.displayName) return current
      const renamed: ChannelIdentityRecord = { ...current, displayName, updatedAt: now }
      table.put(id, renamed)
      return renamed
    })
  }

  private async recordThread(
    id: ChannelThreadId,
    principal: ExternalPrincipalId,
    adapter: string,
    message: InboundChannelMessage,
    now: number,
  ): Promise<void> {
    await this.options.threadDomain.transaction((tx) => {
      const table = tx.table('threads')
      const current = table.get(id)
      const topic = current?.topic ?? message.topic
      table.put(id, {
        id,
        adapter,
        conversationId: message.conversationId,
        principal: current?.principal ?? principal,
        ...topic === undefined ? {} : { topic },
        lastInboundMessageId: message.messageId,
        createdAt: current?.createdAt ?? now,
        lastInboundAt: now,
        ...current?.lastOutboundAt === undefined ? {} : { lastOutboundAt: current.lastOutboundAt },
      })
    })
  }

  private async dispatch(request: ChannelSendRequest): Promise<ChannelSendResult> {
    const thread = this.thread(request.threadId)
    if (thread === undefined) throw new ChannelError(`no channel thread '${request.threadId}'`, 'CHANNEL_THREAD_NOT_FOUND')
    const adapter = this.requireAdapter(thread.adapter)
    if (request.text.trim() === '' || request.text.length > adapter.maxTextLength) {
      throw new ChannelError(`outbound text must be 1 to ${adapter.maxTextLength} characters`, 'CHANNEL_MESSAGE_INVALID')
    }
    const recipient = this.identity(thread.principal)
    if (recipient === undefined) {
      throw new ChannelError(`the sender record of channel thread '${thread.id}' is missing`, 'CHANNEL_THREAD_NOT_FOUND')
    }
    if (request.proactive === true) {
      const gate = this.options.interruptGate?.()
      if (gate !== undefined) {
        const verdict = gate.canInterruptNow(recipient.id, {
          ...(request.urgency === undefined ? {} : { urgency: request.urgency }),
        })
        if (!verdict.allowed) {
          return { status: 'deferred', reason: verdict.reason ?? 'interrupt-gate-deferred' }
        }
      }
    }
    const signal = request.signal === undefined ? this.lifetime.signal : AbortSignal.any([request.signal, this.lifetime.signal])
    let route: 'routine' | 'approved' = 'routine'
    if (recipient.role !== 'owner') {
      const outcome = await this.askApproval(request, adapter, recipient, signal)
      if (outcome !== 'allowed-once') return { status: 'denied', outcome }
      route = 'approved'
    }
    const receipt = await this.requireAdapter(thread.adapter).send({
      conversationId: thread.conversationId,
      recipient: {
        externalId: recipient.externalId,
        ...recipient.displayName === undefined ? {} : { displayName: recipient.displayName },
      },
      text: request.text,
      ...thread.topic === undefined ? {} : { topic: thread.topic },
      inReplyTo: thread.lastInboundMessageId,
    }, signal)
    const sentAt = this.options.clock.now().getTime()
    await this.options.threadDomain.table('threads').update(thread.id, current => ({ ...current, lastOutboundAt: sentAt }))
    return { status: 'sent', route, messageId: receipt.messageId }
  }

  private async askApproval(
    request: ChannelSendRequest,
    adapter: ChannelAdapter,
    recipient: ChannelIdentityRecord,
    signal: AbortSignal,
  ): Promise<ApprovalOutcome> {
    if (request.agent === undefined) {
      throw new ChannelError('a send to anyone but the verified owner needs an Agent to ask for approval', 'CHANNEL_APPROVAL_REQUIRED')
    }
    const who = `${recipient.displayName ?? recipient.externalId} (${recipient.role})`
    try {
      return await this.options.approval.request({
        agent: request.agent,
        toolName: CHANNEL_SEND_TOOL,
        reason: `External send to ${who} through ${adapter.describe()}. Exact text:\n${request.text}`,
        capability: 'external-send',
        pluginId: 'channels',
        signal,
      })
    } catch (error: unknown) {
      throw new ChannelError('the send could not ask for approval; the Agent has no open turn', 'CHANNEL_APPROVAL_REQUIRED', { cause: error })
    }
  }
}
