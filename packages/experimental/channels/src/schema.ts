/**
 * Durable zod schemas and storage domain specifications for the `channel_identity` domain (table `identities`)
 * and the `channel_thread` domain (tables `threads` and `cursors`).
 * @module @moonweaveai/cantilune-experimental-channels/schema
 */

import { z } from 'zod'
import { defineDomain, domainTable, type Domain, type DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import { ChannelThreadId, ExternalPrincipalId, PRINCIPAL_ROLES, type PrincipalRole } from './ids.ts'
import type { ChannelCursorRecord, ChannelIdentityRecord, ChannelThreadRecord } from './types.ts'

const epochMs = z.number().int().nonnegative()
const nonEmptyString = z.string().min(1)

const roleSchema: z.ZodType<PrincipalRole> = z.enum(PRINCIPAL_ROLES)

/** Durable schema for one row in the `identities` table. */
export const channelIdentityRecordSchema: z.ZodType<ChannelIdentityRecord> = z.object({
  id: nonEmptyString.transform(value => ExternalPrincipalId(value)),
  adapter: nonEmptyString,
  externalId: nonEmptyString,
  role: roleSchema,
  displayName: nonEmptyString.optional(),
  createdAt: epochMs,
  updatedAt: epochMs,
})

/** Durable schema for one row in the `threads` table. */
export const channelThreadRecordSchema: z.ZodType<ChannelThreadRecord> = z.object({
  id: nonEmptyString.transform(value => ChannelThreadId(value)),
  adapter: nonEmptyString,
  conversationId: nonEmptyString,
  principal: nonEmptyString.transform(value => ExternalPrincipalId(value)),
  topic: nonEmptyString.optional(),
  lastInboundMessageId: nonEmptyString,
  createdAt: epochMs,
  lastInboundAt: epochMs,
  lastOutboundAt: epochMs.optional(),
})

/** Durable schema for one row in the `cursors` table. */
export const channelCursorRecordSchema: z.ZodType<ChannelCursorRecord> = z.object({
  cursor: nonEmptyString,
  updatedAt: epochMs,
})

/** Storage domain specification for `channel_identity`. Version 1. */
export const channelIdentityDomainSpec = defineDomain({
  name: 'channel_identity',
  version: 1,
  tables: {
    identities: domainTable<ExternalPrincipalId, ChannelIdentityRecord>(channelIdentityRecordSchema),
  },
})

/** Storage domain specification for `channel_thread`. Version 1. */
export const channelThreadDomainSpec = defineDomain({
  name: 'channel_thread',
  version: 1,
  tables: {
    threads: domainTable<ChannelThreadId, ChannelThreadRecord>(channelThreadRecordSchema),
    cursors: domainTable<string, ChannelCursorRecord>(channelCursorRecordSchema),
  },
})

/** Opened handle of the `channel_identity` storage domain. */
export type ChannelIdentityDomain = Domain<typeof channelIdentityDomainSpec>

/** Opened handle of the `channel_thread` storage domain. */
export type ChannelThreadDomain = Domain<typeof channelThreadDomainSpec>

/**
 * Open the `channel_identity` storage domain.
 * @param facility - mounted storage domain facility (`ctx.storageDomain`).
 * @returns the opened typed domain handle.
 */
export function openChannelIdentityDomain(facility: DomainFacility): Promise<ChannelIdentityDomain> {
  return facility.open(channelIdentityDomainSpec)
}

/**
 * Open the `channel_thread` storage domain.
 * @param facility - mounted storage domain facility (`ctx.storageDomain`).
 * @returns the opened typed domain handle.
 */
export function openChannelThreadDomain(facility: DomainFacility): Promise<ChannelThreadDomain> {
  return facility.open(channelThreadDomainSpec)
}
