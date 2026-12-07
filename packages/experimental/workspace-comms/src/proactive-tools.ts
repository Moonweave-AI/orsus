/**
 * Proactive chat model tools (`chat_list_channels` and `chat_send`) allowing agents in Work Sessions,
 * background jobs, or scheduled runs to inspect workspace chat channels and post updates directly to groups or DMs.
 * @module @moonweaveai/cantilune-experimental-workspace-comms/proactive-tools
 */

import type { Context } from '@moonweaveai/cordis'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import { SpaceChat, type ChatChannel, type ChatRef } from '@moonweaveai/cantilune-experimental-space-chat'
import { SessionId } from '@moonweaveai/cantilune-session/types'
import { defineTool, type ToolDefinition } from '@moonweaveai/cantilune-tools'
import { bumpPatch, nameOf, spacesOf, type CommsContext } from './core.ts'
import { GROUP_KIND } from './groups.ts'
import { MESSAGE_KIND } from './messages.ts'

/** Registered tool name for listing visible workspace chat groups and direct channels. */
export const CHAT_LIST_CHANNELS_TOOL = 'chat_list_channels'

/** Registered tool name for proactively posting an agent update to a workspace chat group or DM. */
export const CHAT_SEND_TOOL = 'chat_send'

/** All proactive chat tool names registered by `workspace-comms`. */
export const PROACTIVE_CHAT_TOOL_NAMES = [CHAT_LIST_CHANNELS_TOOL, CHAT_SEND_TOOL] as const

interface ChannelSummary {
  readonly channelId: string
  readonly kind: 'group' | 'dm'
  readonly name: string
  readonly topic?: string
  readonly members: readonly { readonly kind: 'human' | 'agent'; readonly id: string; readonly name: string }[]
}

function resolveCallingResident(
  ctx: Context,
  c: CommsContext,
  resolveResidentForSession: (sessionId: string) => ResidentId | undefined,
  sessionId: string | undefined,
): ResidentId | undefined {
  if (sessionId === undefined) return undefined
  const direct = resolveResidentForSession(sessionId)
  if (direct !== undefined) return direct
  const bound = ctx.get('residentBindings')?.boundResidentId(SessionId(sessionId))
  if (bound !== undefined) return bound
  if (typeof c.residents.threads === 'function') {
    for (const resident of c.residents.list()) {
      if (resident.state !== 'active') continue
      if (c.residents.threads(resident.id).some(thread => thread.sessionId === sessionId)) {
        return resident.id
      }
    }
  }
  return undefined
}

function activeHumanPrincipals(c: CommsContext): readonly string[] {
  const seen = new Set<string>()
  for (const space of c.registry.listSpaces()) {
    for (const member of c.registry.listMembers(space.id)) {
      if (member.status === 'active') seen.add(member.principalId)
    }
  }
  return [...seen]
}

function discoverChannels(c: CommsContext, callerResidentId: ResidentId | undefined): readonly ChatChannel[] {
  const byId = new Map<string, ChatChannel>()
  const add = (channels: readonly ChatChannel[]): void => {
    for (const channel of channels) {
      if (channel.deletedAt === undefined && !byId.has(channel.id)) {
        byId.set(channel.id, channel)
      }
    }
  }
  if (callerResidentId !== undefined) {
    add(c.chat.channels({ kind: 'agent', resident: callerResidentId }))
  }
  for (const principal of activeHumanPrincipals(c)) {
    add(c.chat.channels({ kind: 'human', principal }))
  }
  for (const resident of c.residents.list()) {
    if (resident.state !== 'active') continue
    add(c.chat.channels({ kind: 'agent', resident: resident.id }))
  }
  return [...byId.values()].sort((left, right) => {
    const leftRank = left.group !== undefined ? 0 : 1
    const rightRank = right.group !== undefined ? 0 : 1
    if (leftRank !== rightRank) return leftRank - rightRank
    const leftName = left.group?.name ?? left.id
    const rightName = right.group?.name ?? right.id
    return leftName.localeCompare(rightName)
  })
}

function summarizeChannel(c: CommsContext, channel: ChatChannel): ChannelSummary {
  const members = channel.members.map(member => member.kind === 'agent'
    ? { kind: 'agent' as const, id: member.resident, name: nameOf(c, member.resident) }
    : { kind: 'human' as const, id: member.principal, name: member.principal })
  const label = channel.group?.name
    ?? members.map(member => member.name).join(' / ')
  return {
    channelId: channel.id,
    kind: channel.group !== undefined ? 'group' : 'dm',
    name: label,
    ...(channel.topic === undefined ? {} : { topic: channel.topic }),
    members,
  }
}

function resolveSenderForChannel(
  c: CommsContext,
  channel: ChatChannel,
  callerResidentId: ResidentId | undefined,
): ResidentId {
  const isActive = (id: ResidentId): boolean => c.residents.get(id)?.state === 'active'
  if (callerResidentId !== undefined && isActive(callerResidentId)) {
    const inChannel = channel.members.some(member => member.kind === 'agent' && member.resident === callerResidentId)
    if (inChannel) return callerResidentId
  }
  if (channel.group !== undefined && isActive(channel.group.lead)) {
    return channel.group.lead
  }
  const agentMember = channel.members.find(member => member.kind === 'agent' && isActive(member.resident))
  if (agentMember !== undefined && agentMember.kind === 'agent') return agentMember.resident
  throw new Error(`Channel "${channel.id}" has no active agent member able to post proactive messages.`)
}

/**
 * Create the attested `chat_list_channels` (read) and `chat_send` (write) proactive communication tools.
 * @param ctx - Host Cordis context.
 * @param c - workspace-comms shared context.
 * @param resolveResidentForSession - lookup resolving a Session id to its bound Resident id.
 * @returns tool definitions ready for `ctx.tools.register()`.
 */
export function createProactiveChatTools(
  ctx: Context,
  c: CommsContext,
  resolveResidentForSession: (sessionId: string) => ResidentId | undefined,
): readonly { readonly tool: ToolDefinition; readonly effect: 'read' | 'write' }[] {
  const listChannelsTool = defineTool({
    name: CHAT_LIST_CHANNELS_TOOL,
    description: 'List visible workspace chat groups and direct-message channels so you can choose a channelId for proactive chat_send updates.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          json: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.json }],
    },
    execute(_args, exec) {
      exec.signal.throwIfAborted()
      const caller = resolveCallingResident(ctx, c, resolveResidentForSession, exec.agent?.id)
      const channels = discoverChannels(c, caller).map(channel => summarizeChannel(c, channel))
      return Promise.resolve({ json: JSON.stringify({ channels }) })
    },
  })

  const sendTool = defineTool({
    name: CHAT_SEND_TOOL,
    description: 'Proactively post a message to a workspace chat group (by channelId or exact group name) or direct message (by recipientId).',
    parameters: {
      channelId: {
        type: 'string',
        description: 'Target chat channelId from chat_list_channels (or exact group display name).',
      },
      recipientId: {
        type: 'string',
        description: 'Optional human principal id for a direct message when channelId is omitted.',
      },
      text: {
        type: 'string',
        required: true,
        description: 'Message body to post into the chat channel.',
      },
      pageId: {
        type: 'string',
        description: 'Optional Space page id to attach as a clickable document card reference.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          json: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: value.json }],
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const content = args.text.trim()
      if (content === '') throw new Error('chat_send requires non-empty text.')
      const caller = resolveCallingResident(ctx, c, resolveResidentForSession, exec.agent?.id)
      let targetChannel: ChatChannel | undefined
      let senderResidentId: ResidentId

      const rawTarget = args.channelId?.trim()
      if (rawTarget !== undefined && rawTarget !== '') {
        const channels = discoverChannels(c, caller)
        targetChannel = channels.find(channel => channel.id === rawTarget)
          ?? channels.find(channel => channel.group?.name.trim() === rawTarget)
        if (targetChannel === undefined) {
          const available = channels.map(ch => `${ch.id} (${ch.group?.name ?? 'dm'})`).join(', ')
          throw new Error(`Chat channel "${rawTarget}" not found. Available channels: ${available || 'none'}.`)
        }
        senderResidentId = resolveSenderForChannel(c, targetChannel, caller)
      } else {
        const candidateSender = caller ?? c.residents.list().find(resident => resident.state === 'active')?.id
        if (candidateSender === undefined) {
          throw new Error('No active agent resident is available to send a direct message.')
        }
        const humanPrincipal = args.recipientId?.trim() || activeHumanPrincipals(c)[0]
        if (humanPrincipal === undefined || humanPrincipal === '') {
          throw new Error('chat_send requires either channelId or a valid recipientId.')
        }
        senderResidentId = candidateSender
        targetChannel = await c.chat.openDirect(
          { kind: 'agent', resident: senderResidentId },
          { kind: 'human', principal: humanPrincipal },
        )
      }

      const pageId = args.pageId?.trim()
      const refs: ChatRef[] = pageId !== undefined && pageId !== '' ? [{ kind: 'page', id: pageId }] : []
      const posted = c.chat instanceof SpaceChat
        ? await c.chat.postMessage({ kind: 'agent', resident: senderResidentId }, {
          channelId: targetChannel.id,
          content,
          ...(refs.length === 0 ? {} : { refs }),
          deliver: false,
        })
        : await c.chat.postMessage({ kind: 'agent', resident: senderResidentId }, {
          channelId: targetChannel.id,
          content,
          ...(refs.length === 0 ? {} : { refs }),
        })

      const patches = [bumpPatch(c, MESSAGE_KIND, posted.message.id), bumpPatch(c, GROUP_KIND, targetChannel.id)]
      for (const space of spacesOf(c, targetChannel.members)) {
        c.workspace.announce(space, patches)
      }

      return {
        json: JSON.stringify({
          ok: true,
          channelId: targetChannel.id,
          channelName: targetChannel.group?.name ?? targetChannel.id,
          messageId: posted.message.id,
          senderResidentId,
          senderName: nameOf(c, senderResidentId),
        }),
      }
    },
  })

  return [
    { tool: listChannelsTool, effect: 'read' },
    { tool: sendTool, effect: 'write' },
  ]
}
