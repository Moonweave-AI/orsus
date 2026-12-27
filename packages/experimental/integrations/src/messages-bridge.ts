/**
 * Bidirectional bridge between connected chat integrations (`family: 'messages'`) and `ctx.spaceChat` (`#/messages`).
 *
 * - Inbound `message.received` integration events open or reuse a Space chat channel (`scope.ref = integration:<conn>:<chat>`)
 *   so external messages from QQ, WeChat, Feishu, WeCom, Slack, and other chat apps appear live in Messages and wake
 *   eligible Space residents.
 * - Outbound messages posted in that Messages channel by a permitted Space member (or by an agent when the connection's
 *   send operation rule is `allow`) are delivered to the connected chat server and recorded as integration receipts.
 *
 * @module @moonweaveai/orsus-experimental-integrations/messages-bridge
 */

import type { Context } from '@moonweaveai/cordis'
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { mayUse, principalOf, type Directory } from './access.ts'
import type { IntegrationsServiceImpl } from './service.ts'
import type { AppDefinition, ConnectionId, IntegrationEvent } from './types.ts'

const BRIDGE_REF_PREFIX = 'integration:'
const MAX_TRACKED_MESSAGES = 2000

type BridgeMemberRef =
  | { readonly kind: 'human'; readonly principal: string }
  | { readonly kind: 'agent'; readonly resident: string }

interface SpaceChatChannelView {
  readonly id: string
  readonly scope: { readonly kind: string; readonly ref: string }
  readonly topic?: string | undefined
  readonly members: readonly BridgeMemberRef[]
  readonly deletedAt?: number | undefined
}

interface SpaceChatMessageView {
  readonly id: string
  readonly channelId: string
  readonly author: BridgeMemberRef
  readonly content: string
  readonly notice?: unknown
  readonly deleted?: unknown
}

interface SpaceChatFace {
  channels(actor: BridgeMemberRef): readonly SpaceChatChannelView[]
  channel(channelId: string, actor: BridgeMemberRef): SpaceChatChannelView | undefined
  createChannel(request: {
    readonly scope: { readonly kind: 'group'; readonly ref: string }
    readonly topic?: string
    readonly members: readonly BridgeMemberRef[]
  }): Promise<SpaceChatChannelView>
  postMessage(
    author: BridgeMemberRef,
    request: {
      readonly channelId: string
      readonly content: string
      readonly route?: readonly string[]
      readonly deliver?: boolean
    },
  ): Promise<{ readonly message: SpaceChatMessageView }>
}

interface ResidentsFace {
  list(): readonly {
    readonly id: string
    readonly name: string
    readonly state: string
  }[]
}

interface DomainChangePayload {
  readonly domain?: unknown
  readonly table?: unknown
  readonly operation?: unknown
  readonly value?: unknown
}

interface LastInboundMeta {
  readonly messageId: string
  readonly isGroup: boolean
}

function getSpaceChat(ctx: Context): SpaceChatFace | undefined {
  const candidate: unknown = (ctx as Context & { get(key: string): unknown }).get('spaceChat')
  if (
    typeof candidate === 'object'
    && candidate !== null
    && 'channels' in candidate && typeof candidate.channels === 'function'
    && 'channel' in candidate && typeof candidate.channel === 'function'
    && 'createChannel' in candidate && typeof candidate.createChannel === 'function'
    && 'postMessage' in candidate && typeof candidate.postMessage === 'function'
  ) {
    return candidate as SpaceChatFace
  }
  return undefined
}

function getResidents(ctx: Context): ResidentsFace | undefined {
  const candidate: unknown = ctx.get('residents')
  if (typeof candidate === 'object' && candidate !== null && 'list' in candidate && typeof candidate.list === 'function') {
    return candidate as ResidentsFace
  }
  return undefined
}

function rememberBounded(set: Set<string>, value: string): void {
  set.add(value)
  if (set.size > MAX_TRACKED_MESSAGES) {
    const oldest = set.values().next().value
    if (oldest !== undefined) set.delete(oldest)
  }
}

function parseBridgeRef(ref: string): { readonly connectionId: ConnectionId; readonly chatId: string } | undefined {
  if (!ref.startsWith(BRIDGE_REF_PREFIX)) return undefined
  const rest = ref.slice(BRIDGE_REF_PREFIX.length)
  const sep = rest.indexOf(':')
  if (sep <= 0 || sep >= rest.length - 1) return undefined
  return {
    connectionId: rest.slice(0, sep) as ConnectionId,
    chatId: rest.slice(sep + 1),
  }
}

function selectSendCall(
  app: AppDefinition,
  chatId: string,
  text: string,
  lastInbound: LastInboundMeta | undefined,
): { readonly operation: string; readonly input: JsonValue } | undefined {
  if (app.operations.some(op => op.id === 'messages.send')) {
    return { operation: 'messages.send', input: { chat: chatId, text } }
  }
  const wantsGroup = lastInbound?.isGroup === true && app.operations.some(op => op.id === 'messages.group')
  if (wantsGroup || app.operations.some(op => op.id === 'messages.reply')) {
    return {
      operation: wantsGroup ? 'messages.group' : 'messages.reply',
      input: { chat: chatId, messageId: lastInbound?.messageId ?? 'inbound-1', text },
    }
  }
  if (app.operations.some(op => op.id === 'messages.send-channel')) {
    return { operation: 'messages.send-channel', input: { channel: chatId, topic: 'General', content: text } }
  }
  if (app.operations.some(op => op.id === 'posts.send')) {
    return { operation: 'posts.send', input: { channelId: chatId, message: text } }
  }
  return undefined
}

/**
 * Resolve active Space resident ids permitted to use a connection.
 * @param ctx - Host context.
 * @param directory - Space and resident lookup.
 * @param service - integrations service.
 * @param connectionId - connection id.
 * @returns active resident ids in the connection's Space that may use it.
 */
export function eligibleAgentsForConnection(
  ctx: Context,
  directory: Directory,
  service: IntegrationsServiceImpl,
  connectionId: ConnectionId,
): readonly string[] {
  const row = service.connectionRow(connectionId)
  const residents = getResidents(ctx)
  if (row === undefined || residents === undefined) return []
  const out: string[] = []
  for (const resident of residents.list()) {
    if (resident.state === 'archived') continue
    if (directory.residentSpace(resident.id) !== row.spaceId) continue
    const chosen = service.selection({ kind: 'agent', id: resident.id })
    if (chosen !== undefined && !chosen.includes(row.id)) continue
    if (row.access === 'member') {
      const principal = principalOf(directory, { kind: 'agent', id: resident.id, spaceId: row.spaceId })
      if (principal === undefined || !mayUse(row, principal)) continue
    }
    out.push(resident.id)
  }
  return out
}

/**
 * Mount the bidirectional bridge between connected chat apps and `ctx.spaceChat`.
 * @param ctx - Host context.
 * @param directory - Space and resident lookup.
 * @param service - integrations service.
 * @returns disposer detaching event listeners and aborting in-flight outbound deliveries.
 */
export function mountChatMessagesBridge(
  ctx: Context,
  directory: Directory,
  service: IntegrationsServiceImpl,
): () => void {
  const lifetime = new AbortController()
  const inboundMessageIds = new Set<string>()
  const forwardedMessageIds = new Set<string>()
  const inFlightInbound = new Map<string, number>()
  const openingChannels = new Map<string, Promise<SpaceChatChannelView>>()
  const lastInboundByRoute = new Map<string, LastInboundMeta>()

  const ensureChannel = async (
    spaceChat: SpaceChatFace,
    ownerPrincipal: string,
    connectionId: ConnectionId,
    appName: string,
    chatId: string,
    agentIds: readonly string[],
  ): Promise<SpaceChatChannelView> => {
    const scopeRef = `${BRIDGE_REF_PREFIX}${connectionId}:${chatId}`
    const ownerRef: BridgeMemberRef = { kind: 'human', principal: ownerPrincipal }
    const existing = spaceChat.channels(ownerRef).find(
      ch => ch.deletedAt === undefined && ch.scope.kind === 'group' && ch.scope.ref === scopeRef,
    )
    if (existing !== undefined) return existing
    const pending = openingChannels.get(scopeRef)
    if (pending !== undefined) return await pending
    const members: BridgeMemberRef[] = [
      ownerRef,
      ...agentIds.map((resident): BridgeMemberRef => ({ kind: 'agent', resident })),
    ]
    const creating = spaceChat.createChannel({
      scope: { kind: 'group', ref: scopeRef },
      topic: `${appName} · ${chatId}`,
      members,
    }).finally(() => {
      openingChannels.delete(scopeRef)
    })
    openingChannels.set(scopeRef, creating)
    return await creating
  }

  const stopInbound = service.onEvent(async (event: IntegrationEvent) => {
    if (lifetime.signal.aborted) return
    if (event.trigger !== 'message.received' && event.trigger !== 'post.created') return
    const row = service.connectionRow(event.connection)
    if (row === undefined) return
    const app = service.app(row.app)
    if (app === undefined || app.family !== 'messages') return
    const spaceChat = getSpaceChat(ctx)
    if (spaceChat === undefined) return

    const rawChat = event.data['chat'] ?? event.data['channelId'] ?? event.data['room'] ?? event.subject
    const chatId = typeof rawChat === 'string' && rawChat.trim() !== '' ? rawChat.trim() : event.subject
    const rawText = event.data['text'] ?? event.data['message'] ?? event.data['content'] ?? event.title
    const text = typeof rawText === 'string' ? rawText.trim() : ''
    if (chatId === '' || text === '') return
    const rawSender = event.data['author'] ?? event.actor
    const sender = typeof rawSender === 'string' && rawSender.trim() !== '' ? rawSender.trim() : app.name
    const rawMessageId = event.data['messageId']
    const inboundMsgId = typeof rawMessageId === 'string' && rawMessageId.trim() !== '' ? rawMessageId.trim() : event.id
    const isGroup = event.data['group'] === true
    lastInboundByRoute.set(`${row.id}\0${chatId}`, { messageId: inboundMsgId, isGroup })

    const eligibleAgents = eligibleAgentsForConnection(ctx, directory, service, row.id)
    const channel = await ensureChannel(spaceChat, row.ownerId, row.id, app.name, chatId, eligibleAgents)
    const formatted = `[${app.name} · ${sender}] ${text}`
    const inflightKey = `${channel.id}\0${formatted}`
    inFlightInbound.set(inflightKey, (inFlightInbound.get(inflightKey) ?? 0) + 1)
    try {
      const leadAgent = eligibleAgents[0]
      const posted = await spaceChat.postMessage(
        { kind: 'human', principal: row.ownerId },
        {
          channelId: channel.id,
          content: formatted,
          ...(leadAgent === undefined ? { deliver: false } : { route: [leadAgent] }),
        },
      )
      rememberBounded(inboundMessageIds, posted.message.id)
      rememberBounded(forwardedMessageIds, posted.message.id)
    } finally {
      const remaining = (inFlightInbound.get(inflightKey) ?? 1) - 1
      if (remaining <= 0) inFlightInbound.delete(inflightKey)
      else inFlightInbound.set(inflightKey, remaining)
    }
  })

  const forwardOutbound = async (message: SpaceChatMessageView): Promise<void> => {
    if (lifetime.signal.aborted) return
    if (message.deleted !== undefined || message.notice !== undefined) return
    const text = message.content.trim()
    if (text === '') return
    if (inboundMessageIds.has(message.id) || forwardedMessageIds.has(message.id)) return
    const inflightKey = `${message.channelId}\0${message.content}`
    if ((inFlightInbound.get(inflightKey) ?? 0) > 0) {
      rememberBounded(inboundMessageIds, message.id)
      rememberBounded(forwardedMessageIds, message.id)
      return
    }
    const spaceChat = getSpaceChat(ctx)
    if (spaceChat === undefined) return
    const channel = spaceChat.channel(message.channelId, message.author)
    if (channel === undefined || channel.scope.kind !== 'group') return
    const target = parseBridgeRef(channel.scope.ref)
    if (target === undefined) return
    rememberBounded(forwardedMessageIds, message.id)

    const row = service.connectionRow(target.connectionId)
    if (row === undefined || row.status === 'signed-out') return
    const app = service.app(row.app)
    if (app === undefined) return

    const sendSpec = selectSendCall(app, target.chatId, text, lastInboundByRoute.get(`${row.id}\0${target.chatId}`))
    if (sendSpec === undefined) return

    const actor: WorkspaceActor = message.author.kind === 'human'
      ? { kind: 'human', id: message.author.principal, spaceId: row.spaceId }
      : { kind: 'agent', id: message.author.resident, spaceId: row.spaceId }
    try {
      const prepared = service.prepare({
        actor,
        connection: row.id,
        operation: sendSpec.operation,
        input: sendSpec.input,
      })
      if (prepared.rule === 'block') return
      if (prepared.rule === 'ask' && actor.kind !== 'human') return
      await service.call({
        actor,
        connection: row.id,
        operation: sendSpec.operation,
        input: sendSpec.input,
        idempotencyKey: `chat-bridge:${message.id}`,
        ...(actor.kind === 'human' ? { approval: { digest: prepared.digest, by: actor.id } } : {}),
        signal: lifetime.signal,
      })
    } catch (error: unknown) {
      ctx.logger.warn(`integrations: outbound chat bridge delivery to ${app.id} (${row.id}) failed`, error)
    }
  }

  const stopDomain = (ctx as Context & {
    on(name: 'domain/changed', listener: (change: DomainChangePayload) => void): () => void
  }).on('domain/changed', (change: DomainChangePayload) => {
    if (change.domain !== 'chat_message' || change.table !== 'message' || change.operation !== 'put') return
    const value = change.value
    if (
      typeof value === 'object'
      && value !== null
      && 'id' in value && typeof value.id === 'string'
      && 'channelId' in value && typeof value.channelId === 'string'
      && 'content' in value && typeof value.content === 'string'
      && 'author' in value && typeof value.author === 'object' && value.author !== null
    ) {
      void forwardOutbound(value as SpaceChatMessageView)
    }
  })

  return () => {
    lifetime.abort()
    stopInbound()
    stopDomain()
  }
}
