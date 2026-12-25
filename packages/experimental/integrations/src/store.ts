/**
 * Durable state: storage domain `integration`, version 1, with the tables of {@link IntegrationStore} and the
 * fallback slot of the settings. No row holds a sign-in value.
 * @module @moonweaveai/orsus-experimental-integrations/store
 */

import { defineDomain, domainTable, type Domain, type DomainFacility } from '@moonweaveai/orsus-storage-domain'
import { z } from 'zod'
import type { ConnectionRow, CursorRow, DeliveryRow, IntegrationStore, ReceiptRow, SelectionRow, Table } from './internal.ts'
import type { OverrideStore } from './settings.ts'
import type { AppId, ConnectionId, IntegrationEvent } from './types.ts'

const text = z.string().min(1)
const time = z.number().int().nonnegative()
const connectionId = z.custom<ConnectionId>(value => typeof value === 'string' && value !== '')
const access = z.enum(['member', 'space'])
const effect = z.enum(['read', 'write', 'send', 'delete'])
const problem = z.enum(['signed-out', 'forbidden', 'not-found', 'rate-limited', 'unreachable', 'server-error', 'rejected', 'bad-answer'])

const connection = z.object({
  id: connectionId,
  app: text,
  label: text,
  account: z.string(),
  baseUrl: z.string(),
  spaceId: text,
  ownerId: text,
  access,
  method: text,
  status: z.enum(['ready', 'signed-out', 'unreachable']),
  problem: problem.optional(),
  checkedAt: time.optional(),
  version: z.string().optional(),
  rules: z.record(z.string(), z.enum(['allow', 'ask', 'block'])),
  scope: z.array(z.string()).optional(),
  watch: z.boolean(),
  createdAt: time,
  principalScope: text.optional(),
})

const receipt = z.object({
  id: text,
  connection: connectionId,
  operation: text,
  effect,
  preview: z.string(),
  status: z.enum(['running', 'done', 'failed', 'unknown']),
  url: z.string().optional(),
  by: z.object({ kind: z.enum(['member', 'agent', 'automation']), id: z.string() }),
  sessionId: z.string().optional(),
  approvedBy: z.string().optional(),
  at: time,
  spaceId: text,
  ownerId: text,
  access,
  digest: text,
})

const cursor = z.object({ connection: connectionId, cursor: z.string(), at: time })

const event = z.object({
  id: text,
  trigger: text,
  title: z.string(),
  subject: z.string(),
  url: z.string().optional(),
  at: z.number(),
  actor: z.string().optional(),
  data: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  app: z.custom<AppId>(value => typeof value === 'string' && value !== ''),
  connection: connectionId,
  spaceId: text,
}) as z.ZodType<IntegrationEvent>

const delivery = z.object({
  id: text,
  connection: connectionId,
  event: event.optional(),
  status: z.enum(['pending', 'done', 'failed']),
  attempts: z.number().int().nonnegative(),
  at: time,
})

const selection = z.object({
  id: text,
  connections: z.array(connectionId),
  by: text,
  at: time,
})

const overrides = z.object({
  freeOnly: z.boolean().optional(),
  pollSeconds: z.number().int().positive().optional(),
  receiptDays: z.number().int().positive().optional(),
})

/** Storage domain specification of `integration`, version 1. */
export const integrationDomainSpec = defineDomain({
  name: 'integration',
  version: 1,
  global: { schema: overrides, initial: {} },
  tables: {
    connections: domainTable<string, ConnectionRow>(connection as z.ZodType<ConnectionRow>),
    receipts: domainTable<string, ReceiptRow>(receipt as z.ZodType<ReceiptRow>),
    cursors: domainTable<string, CursorRow>(cursor as z.ZodType<CursorRow>),
    deliveries: domainTable<string, DeliveryRow>(delivery as z.ZodType<DeliveryRow>),
    selections: domainTable<string, SelectionRow>(selection as z.ZodType<SelectionRow>),
  },
})

/** The opened store with its fallback settings slot. */
export interface OpenStore extends IntegrationStore {
  /** Changed settings of a Host without a profile writer. */
  readonly overrides: OverrideStore
  /** Close the domain after the last write. */
  close(): Promise<void>
}

type IntegrationDomain = Domain<typeof integrationDomainSpec>
type TableName = keyof typeof integrationDomainSpec.tables

function tableOf<Row>(domain: IntegrationDomain, name: TableName, keyOf: (row: Row) => string): Table<Row> {
  // Each table name is bound to its row type by the callers below.
  const read = (): { get(key: string): Row | undefined; entries(): IterableIterator<[string, Row]> } =>
    domain.table(name) as never
  return {
    get: id => read().get(id),
    all: () => [...read().entries()].map(([, row]) => row),
    put: row => (domain.table(name) as { put(key: string, value: Row): Promise<void> }).put(keyOf(row), row),
    claim: row => domain.transaction((tx) => {
      const rows = tx.table(name) as { get(key: string): Row | undefined; put(key: string, value: Row): void }
      if (rows.get(keyOf(row)) !== undefined) return false
      rows.put(keyOf(row), row)
      return true
    }),
    async drop(ids) {
      if (ids.length === 0) return
      await domain.transaction((tx) => {
        const rows = tx.table(name)
        for (const id of ids) rows.delete(id)
      })
    },
  }
}

/**
 * Open the domain.
 * @param facility - mounted storage domain facility.
 * @returns the store.
 * @throws DomainError when the backend cannot write a transaction for this layout.
 */
export async function openIntegrationStore(facility: DomainFacility): Promise<OpenStore> {
  const domain = await facility.open(integrationDomainSpec)
  try {
    // `claim` depends on transactions; a backend without them fails here and not at the first write.
    await domain.transaction(() => undefined)
  } catch (error) {
    await domain.close()
    throw error
  }
  return {
    connections: tableOf<ConnectionRow>(domain, 'connections', row => row.id),
    receipts: tableOf<ReceiptRow>(domain, 'receipts', row => row.id),
    cursors: tableOf<CursorRow>(domain, 'cursors', row => row.connection),
    deliveries: tableOf<DeliveryRow>(domain, 'deliveries', row => row.id),
    selections: tableOf<SelectionRow>(domain, 'selections', row => row.id),
    overrides: {
      // Unknown keys are dropped by the schema; absent keys stay absent.
      get: () => domain.global.get(),
      set: value => domain.global.set(value),
    },
    close: () => domain.close(),
  }
}
