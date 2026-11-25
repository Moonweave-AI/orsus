/**
 * Durable schemas for chat channels, messages, and member read positions.
 * @module @moonweaveai/dsh-experimental-space-chat/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable, type DomainFacility } from '@moonweaveai/dsh-storage-domain'
import { CircleId, EnvelopeId } from '@moonweaveai/dsh-experimental-agent-bus/types'
import { ResidentId } from '@moonweaveai/dsh-experimental-resident/types'
import {
  CHANNEL_SCOPE_KINDS, CHAT_REF_KINDS, ChannelId, ChatAttachmentId, ChatMessageId,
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
  topic: z.string().trim().max(200).optional(),
  projectionOf: circleId.optional(),
})

/** Durable-row schema of one `chat_message` record. Timestamps are epoch milliseconds. */
export const chatMessageSchema: z.ZodType<ChatMessage> = z.object({
  id: messageId,
  channelId,
  author: memberRefSchema,
  content: z.string(),
  refs: z.array(chatRefSchema),
  referenceUrls: z.array(z.string().min(1)).optional(),
  attachments: z.array(z.object({
    id: z.string().min(1).transform(value => ChatAttachmentId(value)),
    fileName: z.string().min(1), mediaType: z.string().min(1), data: z.string(),
  })).optional(),
  runs: z.array(z.object({ resident: residentId, sessionId: z.string().min(1), via: z.enum(['direct', 'duty']) })).optional(),
  envelopeId: envelopeId.optional(),
  createdAt: epochMs,
  editedAt: epochMs.optional(),
}).refine(value => value.content.length > 0 || (value.attachments?.length ?? 0) > 0 || (value.referenceUrls?.length ?? 0) > 0,
  'a chat message needs text, an attachment, or a content reference')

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
  version: 2,
  tables: {
    message: domainTable<ChatMessageId, ChatMessage>(chatMessageSchema),
  },
})

/** Version 2 accepts selected files and references alongside or in place of text. Version 1 rows remain valid. */
export const chatMessageMigration = {
  fromVersion: 1,
  prepare: () => [],
} satisfies NonNullable<Parameters<DomainFacility['open']>[1]>

/** Independent per-member read positions over the existing channel timeline order. */
export const chatReadDomainSpec = defineDomain({
  name: 'chat_read',
  version: 1,
  tables: {
    cursor: domainTable<string, ChatMessageId>(messageId),
  },
})
