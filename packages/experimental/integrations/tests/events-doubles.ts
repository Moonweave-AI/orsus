import type { ConnectionRow, DeliveryRow, IntegrationStore, Table, Vault, VaultRecord } from '../src/internal.ts'
import type { ConnectionId } from '../src/types.ts'

/** A table in memory; `rows` survives a rebuilt hub, as stored rows survive a restart. */
export function table<Row>(rows = new Map<string, Row>(), key: (row: Row) => string): Table<Row> & { readonly rows: Map<string, Row> } {
  return {
    rows,
    get: id => rows.get(id),
    all: () => [...rows.values()],
    put: async (row) => { rows.set(key(row), row) },
    claim: async (row) => {
      if (rows.has(key(row))) return false
      rows.set(key(row), row)
      return true
    },
    drop: async (ids) => { for (const id of ids) rows.delete(id) },
  }
}

export function memoryStore(): IntegrationStore & { readonly deliveries: ReturnType<typeof table<DeliveryRow>> } {
  return {
    connections: table<ConnectionRow>(undefined, row => row.id),
    receipts: table(undefined, row => row.id),
    cursors: table(undefined, row => row.connection),
    deliveries: table<DeliveryRow>(undefined, row => row.id),
    selections: table(undefined, row => row.id),
  }
}

/** A vault whose `modify` runs one change at a time, as the credential lock does. */
export function memoryVault(initial: Record<string, VaultRecord> = {}): Vault & { readonly records: Map<string, VaultRecord> } {
  const records = new Map<string, VaultRecord>(Object.entries(initial))
  let lock: Promise<unknown> = Promise.resolve()
  return {
    records,
    read: async id => records.get(id),
    modify: (id, change) => {
      const next = lock.then(async () => {
        const record = await change(records.get(id))
        records.set(id, record)
        return record
      })
      lock = next.catch(() => undefined)
      return next
    },
    remove: async (id) => { records.delete(id) },
  }
}

export function connection(extra: Partial<ConnectionRow> = {}): ConnectionRow {
  return {
    id: 'c1' as ConnectionId, app: 'demo', label: 'Demo', account: 'orsus-bot', baseUrl: 'https://git.example', spaceId: 's1',
    ownerId: 'ada', access: 'member', method: 'oauth', status: 'ready', rules: {}, watch: false, createdAt: 1, ...extra,
  }
}
