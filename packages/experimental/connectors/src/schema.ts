/**
 * Durable schema and storage domain of the `connector_cursor` domain (table `cursors`, version 1) and the cursor
 * store over it.
 * @module @moonweaveai/cantilune-experimental-connectors/schema
 */

import type { Branded } from '@moonweaveai/cantilune-brand'
import { defineDomain, domainTable, type Domain, type DomainFacility } from '@moonweaveai/cantilune-storage-domain'
import type { Clock } from '@moonweaveai/cantilune-util-time'
import { z } from 'zod'
import type { ConnectorCursorRecord, ConnectorScope, CursorStore } from './types.ts'

/** Key of one cursor row: `<instance>/<scope>`. */
export type ConnectorCursorKey = Branded<'ConnectorCursorKey'>

/**
 * Derive the row key of an account scope.
 * @param instance - account instance.
 * @param scope - resource family.
 * @returns `<instance>/<scope>` with the instance percent-encoded.
 */
export function connectorCursorKey(instance: string, scope: ConnectorScope): ConnectorCursorKey {
  return `${encodeURIComponent(instance)}/${scope}` as ConnectorCursorKey
}

const text = z.string().min(1)
const epochMs = z.number().int().nonnegative()

/** Durable schema of one `cursors` row. */
export const connectorCursorRecordSchema: z.ZodType<ConnectorCursorRecord> = z.object({
  instance: text,
  scope: z.enum(['mail', 'calendar']),
  cursor: text.optional(),
  watchId: text.optional(),
  watchResource: text.optional(),
  watchExpiresAt: epochMs.optional(),
  resyncs: z.number().int().nonnegative(),
  lastResyncAt: epochMs.optional(),
  lastResyncReason: text.optional(),
  updatedAt: epochMs,
})

/** Storage domain specification for `connector_cursor`. Version 1. */
export const connectorCursorDomainSpec = defineDomain({
  name: 'connector_cursor',
  version: 1,
  tables: {
    cursors: domainTable<ConnectorCursorKey, ConnectorCursorRecord>(connectorCursorRecordSchema),
  },
})

/** Opened handle of the `connector_cursor` storage domain. */
export type ConnectorCursorDomain = Domain<typeof connectorCursorDomainSpec>

/**
 * Open the `connector_cursor` storage domain.
 * @param facility - mounted storage domain facility (`ctx.storageDomain`).
 * @returns the opened typed domain handle.
 */
export function openConnectorCursorDomain(facility: DomainFacility): Promise<ConnectorCursorDomain> {
  return facility.open(connectorCursorDomainSpec)
}

/**
 * Build the cursor store over an opened domain.
 * @param domain - the opened `connector_cursor` domain.
 * @param clock - source of `updatedAt` and `lastResyncAt`.
 * @returns the store accounts use.
 */
export function createCursorStore(domain: ConnectorCursorDomain, clock: Clock): CursorStore {
  const table = domain.table('cursors')
  const write = (
    instance: string,
    scope: ConnectorScope,
    patch: Partial<Omit<ConnectorCursorRecord, 'instance' | 'scope' | 'updatedAt'>>,
  ): Promise<ConnectorCursorRecord> => domain.transaction((tx) => {
    const key = connectorCursorKey(instance, scope)
    const rows = tx.table('cursors')
    const current = rows.get(key) ?? { instance, scope, resyncs: 0, updatedAt: 0 }
    const next: ConnectorCursorRecord = { ...current, ...patch, updatedAt: clock.now().getTime() }
    rows.put(key, next)
    return next
  })
  return {
    get: (instance, scope) => table.get(connectorCursorKey(instance, scope)),
    update: write,
    async recordResync(instance, scope, reason, cursor) {
      const current = table.get(connectorCursorKey(instance, scope))
      return write(instance, scope, {
        cursor,
        resyncs: (current?.resyncs ?? 0) + 1,
        lastResyncAt: clock.now().getTime(),
        lastResyncReason: reason,
      })
    },
  }
}
