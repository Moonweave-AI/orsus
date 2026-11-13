/**
 * Durable schemas for the `chat_channel` and `chat_message` domains.
 * @module @moonweaveai/dsh-experimental-space-chat/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable } from '@moonweaveai/dsh-storage-domain'
import { CircleId, EnvelopeId } from '@moonweaveai/dsh-experimental-agent-bus/types'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import {
  CHANNEL_SCOPE_KINDS, CHAT_REF_KINDS, ChannelId, ChatMessageId,
} from './types.ts'
import type { ChatChannel, ChatMessage, ChatRef } from './types.ts'

const epochMs = z.number().int().nonnegative()
const channelId = z.string().min(1).transform(value => ChannelId(value))
const messageId = z.string().min(1).transform(value => ChatMessageId(value))
const circleId = z.string().min(1).transform(value => CircleId(value))
const envelopeId = z.string().min(1).transform(value => EnvelopeId(value))
const residentId = z.string().min(1).transform(value => ResidentId(value))

const memberRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), principal: z.string().min(1) }),
  z.object({ kind: z.literal('agent'), resident: residentId }),
])

const chatRefSchema: z.ZodType<ChatRef> = z.object({
  kind: z.enum(CHAT_REF_KINDS),
  id: z.string().min(1),
})

/** Durable-row schema of one `chat_channel` record. */
export const chatChannelSchema: z.ZodType<ChatChannel> = z.object({
  id: channelId,
  scope: z.object({
    kind: z.enum(CHANNEL_SCOPE_KINDS),
    ref: z.string().min(1),
  }),
  members: z.array(memberRefSchema).min(1),
  projectionOf: circleId.optional(),
})

/** Durable-row schema of one `chat_message` record. Timestamps are epoch milliseconds. */
export const chatMessageSchema: z.ZodType<ChatMessage> = z.object({
  id: messageId,
  channelId,
  author: memberRefSchema,
  content: z.string().min(1),
  refs: z.array(chatRefSchema),
  envelopeId: envelopeId.optional(),
  createdAt: epochMs,
  editedAt: epochMs.optional(),
})

/** Storage domain for chat channels. Transactions on this domain do not include messages. */
export const chatChannelDomainSpec = defineDomain({
  name: 'chat_channel',
  version: 1,
  tables: {
    channel: domainTable<ChannelId, ChatChannel>(chatChannelSchema),
  },
})

/** Storage domain for chat messages. Transactions on this domain do not include channels. */
export const chatMessageDomainSpec = defineDomain({
  name: 'chat_message',
  version: 1,
  tables: {
    message: domainTable<ChatMessageId, ChatMessage>(chatMessageSchema),
  },
})
