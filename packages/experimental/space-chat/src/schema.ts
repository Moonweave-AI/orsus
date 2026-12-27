/**
 * Durable schemas for chat channels, messages, and member read positions.
 * @module @moonweaveai/orsus-experimental-space-chat/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable, type DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { memberRefSchema } from '@moonweaveai/orsus-experimental-agent-bus'
import { CircleId, EnvelopeId } from '@moonweaveai/orsus-experimental-agent-bus/types'
import { ResidentId } from '@moonweaveai/orsus-experimental-resident/types'
import {
  CHANNEL_SCOPE_KINDS, CHAT_REF_KINDS, CHAT_REPLY_MODES, ChannelId, ChatAttachmentId, ChatMessageId,
} from './types.ts'
import type { ChatChannel, ChatMessage, ChatPreference, ChatRef, ChatSessionLink, ChatTraceStep } from './types.ts'

const epochMs = z.number().int().nonnegative()
const channelId = z.string().min(1).transform(value => ChannelId(value))
const messageId = z.string().min(1).transform(value => ChatMessageId(value))
const circleId = z.string().min(1).transform(value => CircleId(value))
const envelopeId = z.string().min(1).transform(value => EnvelopeId(value))
const residentId = z.string().min(1).transform(value => ResidentId(value))

const chatRefSchema: z.ZodType<ChatRef> = z.object({
  kind: z.enum(CHAT_REF_KINDS),
  excerpt: z.string().optional(),
  excerptRoleOffsets: z.array(z.number().int().nonnegative()).optional(),
  id: z.string().min(1),
}).refine(({ kind, excerpt, excerptRoleOffsets }) => {
  if (excerptRoleOffsets === undefined) return true
  if (kind !== 'session' || excerpt === undefined) return false
  let end = 0
  for (const offset of excerptRoleOffsets) {
    if (offset < end || (offset !== 0 && (offset < 3 || !excerpt.startsWith('\n\n', offset - 2)))) return false
    const marker = excerpt.startsWith('user\n', offset) ? 'user\n' : 'assistant\n'
    if (!excerpt.startsWith(marker, offset) || offset + marker.length >= excerpt.length) return false
    end = offset + marker.length + 3
  }
  return true
}, { path: ['excerptRoleOffsets'], message: 'Invalid session excerpt role positions.' })

const chatTraceStepSchema: z.ZodType<ChatTraceStep> = z.object({
  tool: z.string().min(1),
  summary: z.string().optional(),
  entityUris: z.array(z.string().min(1)).optional(),
  durationMs: z.number().nonnegative().optional(),
  collaboratingResidents: z.array(z.string().min(1)).optional(),
  workSessionId: z.string().min(1).optional(),
  turnSeq: z.number().int().nonnegative().optional(),
  status: z.enum(['done', 'error']).optional(),
})

const tombstone = z.object({ by: memberRefSchema, at: epochMs })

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
  group: z.object({
    name: z.string().trim().min(1).max(80),
    outcome: z.string().trim().min(1).max(280),
    lead: residentId,
    replyMode: z.enum(CHAT_REPLY_MODES).optional(),
    maxHops: z.number().int().min(1).optional(),
    createdBy: memberRefSchema.optional(),
    humanLead: z.object({ kind: z.literal('human'), principal: z.string().min(1) }).optional(),
  }).optional(),
  left: z.array(z.object({ member: memberRefSchema, at: epochMs })).optional(),
  deletedAt: epochMs.optional(),
  handoffGrants: z.array(z.object({
    threadId: z.string().min(1),
    hops: z.number().int().min(1),
    by: z.object({ kind: z.literal('human'), principal: z.string().min(1) }),
    at: epochMs,
  })).optional(),
})

const chatAttachmentSchema = z.object({
  id: z.string().min(1).transform(value => ChatAttachmentId(value)),
  fileName: z.string().min(1), mediaType: z.string().min(1), data: z.string(),
})

/** Durable-row schema of one `chat_message` record. Timestamps are epoch milliseconds. */
export const chatMessageSchema: z.ZodType<ChatMessage> = z.object({
  id: messageId,
  channelId,
  author: memberRefSchema,
  content: z.string(),
  notice: z.object({
    verb: z.enum(['waveGate', 'waveReview', 'waveRequest']),
    actor: z.string().min(1),
    title: z.string().min(1),
    slices: z.array(z.object({ who: z.string(), summary: z.string(), state: z.enum(['failed', 'stopped']).optional() })).optional(),
  }).optional(),
  forwardedFrom: messageId.optional(),
  originalDeleted: z.boolean().optional(),
  withheld: z.object({
    content: z.string(),
    attachments: z.array(chatAttachmentSchema).optional(),
  }).optional(),
  refs: z.array(chatRefSchema),
  referenceUrls: z.array(z.string().min(1)).optional(),
  attachments: z.array(chatAttachmentSchema).optional(),
  runs: z.array(z.object({ resident: residentId, sessionId: z.string().min(1), via: z.enum(['direct', 'duty']) })).optional(),
  traceSteps: z.array(chatTraceStepSchema).optional(),
  envelopeId: envelopeId.optional(),
  createdAt: epochMs,
  editedAt: epochMs.optional(),
  edits: z.array(z.object({ content: z.string(), at: epochMs })).optional(),
  route: z.array(residentId).optional(),
  reactions: z.array(z.object({ emoji: z.string().min(1), by: memberRefSchema })).optional(),
  pinned: tombstone.optional(),
  deleted: tombstone.optional(),
}).refine(value => value.originalDeleted === true || value.content.length > 0 || (value.attachments?.length ?? 0) > 0 ||
  (value.referenceUrls?.length ?? 0) > 0,
'a chat message needs text, an attachment, or a content reference')

/** Storage domain for chat channels. Transactions on this domain do not include messages. */
export const chatChannelDomainSpec = defineDomain({
  name: 'chat_channel',
  version: 2,
  tables: {
    channel: domainTable<ChannelId, ChatChannel>(chatChannelSchema),
  },
})

/**
 * Version 2 adds the optional `group` field. Version 1 rows have none and remain valid. Later optional fields
 * (`group.replyMode`, `group.maxHops`, `group.createdBy`, `group.humanLead`, `left`, `deletedAt`, `handoffGrants`) keep version 2:
 * absent means the earlier behavior.
 */
export const chatChannelMigration = {
  fromVersion: 1,
  prepare: () => [],
} satisfies NonNullable<Parameters<DomainFacility['open']>[1]>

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

/** Durable-row schema of one `chat_link` record. */
export const chatLinkSchema: z.ZodType<ChatSessionLink> = z.object({
  channelId,
  sessionId: z.string().min(1),
  linkedAt: z.number().int().nonnegative(),
  linkedBy: memberRefSchema,
})

/** Work Sessions started from conversations, keyed by the channel and the Session. */
export const chatLinkDomainSpec = defineDomain({
  name: 'chat_link',
  version: 1,
  tables: {
    link: domainTable<string, ChatSessionLink>(chatLinkSchema),
  },
})

/** Durable-row schema of one member's list preference for one channel. */
export const chatPreferenceSchema: z.ZodType<ChatPreference> = z.object({
  clearedThrough: z.object({ at: z.number(), id: z.string().min(1) }).optional(),
  pinned: z.boolean(), hidden: z.boolean(), muted: z.boolean().optional(),
  removed: z.array(z.string().min(1)).optional(),
})

/** Per-member pinned and hidden flags, keyed by the channel and principal as in `chat_read`. */
export const chatPreferenceDomainSpec = defineDomain({
  name: 'chat_preference',
  version: 1,
  tables: {
    preference: domainTable<string, ChatPreference>(chatPreferenceSchema),
  },
})
