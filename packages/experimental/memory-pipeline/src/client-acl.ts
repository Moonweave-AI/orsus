/** Host-owned per-tenant permissions for memory clients, independent of the selected memory backend. */
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { Context } from '@moonweaveai/cordis'
import { MemoryError, type MemoryClientAcl, type MemoryClientAclUpdate } from '@moonweaveai/orsus-experimental-memory'
import { defineDomain, domainTable, type Domain } from '@moonweaveai/orsus-storage-domain'
import { z } from 'zod'

const layers = z.array(z.enum(['session', 'agent', 'project', 'space', 'global']))
const legacyFlag = z.union([z.literal(0), z.literal(1)]).transform(value => value === 1)
const legacyRow = z.object({
  client_id: z.string().trim().min(1),
  paused: legacyFlag,
  can_read: legacyFlag,
  can_write: legacyFlag,
  allowed_layers_json: z.string().nullable(),
  updated_at: z.iso.datetime(),
})

function legacyPolicies(path: string | undefined): readonly MemoryClientAcl[] {
  if (path === undefined || !existsSync(path)) return []
  try {
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'memory_client_acl'").get() === undefined) return []
      const rows = db.prepare('SELECT client_id, paused, can_read, can_write, allowed_layers_json, updated_at FROM memory_client_acl').all()
      return rows.map((entry) => {
        const row = legacyRow.parse(entry)
        return {
          clientId: row.client_id,
          paused: row.paused,
          canRead: row.can_read,
          canWrite: row.can_write,
          updatedAt: row.updated_at,
          ...(row.allowed_layers_json === null ? {} : { allowedLayers: layers.parse(JSON.parse(row.allowed_layers_json)) }),
        }
      })
    } finally {
      db.close()
    }
  } catch (cause: unknown) {
    throw new MemoryError('Cannot verify client permissions in the previous memory database.', 'MEMORY_FORBIDDEN', { cause })
  }
}

const policyDomain = defineDomain({
  name: 'memory_client_acl',
  version: 1,
  layout: 'single',
  tables: {
    policies: domainTable(z.object({
      tenantId: z.string().min(1),
      clientId: z.string().min(1),
      paused: z.boolean(),
      canRead: z.boolean(),
      canWrite: z.boolean(),
      allowedLayers: layers.optional(),
      updatedAt: z.iso.datetime(),
    })),
  },
})

/** The adapter opens its host policy domain lazily and closes it when admission stops. */
export class MemoryClientPolicies {
  private opening: Promise<Domain<typeof policyDomain>> | undefined

  constructor(private readonly ctx: Context, private readonly tenantId: string, private readonly legacyPath?: string) {}

  private async openWithPolicies(storage: Context['storageDomain']): Promise<Domain<typeof policyDomain>> {
    const domain = await storage.open(policyDomain)
    try {
      const previous = legacyPolicies(this.legacyPath)
      if (previous.length > 0) {
        await domain.transaction((tx) => {
          const table = tx.table('policies')
          for (const policy of previous) {
            const key = JSON.stringify([this.tenantId, policy.clientId])
            if (table.get(key) === undefined) {
              const { allowedLayers, ...fields } = policy
              table.put(key, {
                ...fields, tenantId: this.tenantId, ...(allowedLayers === undefined ? {} : { allowedLayers: [...allowedLayers] }),
              })
            }
          }
        })
      }
      return domain
    } catch (error) {
      await domain.close()
      throw error
    }
  }

  private open(): Promise<Domain<typeof policyDomain>> | undefined {
    if (this.opening !== undefined) return this.opening
    const storage = this.ctx.get('storageDomain')
    if (storage === undefined) return undefined
    this.opening = this.openWithPolicies(storage).catch((error: unknown) => {
      this.opening = undefined
      throw error
    })
    return this.opening
  }

  /**
   * Read the previous database without modifying it when Host storage is unavailable.
   * @returns Configured client policies for this tenant.
   */
  async list(): Promise<readonly MemoryClientAcl[]> {
    const domain = await this.open()
    if (domain === undefined) return legacyPolicies(this.legacyPath)
    const policies: MemoryClientAcl[] = []
    for (const [, { tenantId, ...policy }] of domain.table('policies').entries()) {
      if (tenantId === this.tenantId) policies.push(policy)
    }
    return policies
  }

  /**
   * Merge the patch against the latest committed permissions in the domain's write queue.
   * @param client - Host-assigned client identifier.
   * @param patch - Only supplied permissions change, including an explicit empty layer list.
   * @returns The durable policy for this client.
   */
  async set(client: string, patch: MemoryClientAclUpdate): Promise<MemoryClientAcl> {
    const clientId = client.trim()
    if (clientId === '') throw new MemoryError('Specify a memory client ID.', 'MEMORY_INVALID_REQUEST')
    const domain = await this.open()
    if (domain === undefined) throw new MemoryError('Mount storageDomain to save memory permissions.', 'MEMORY_INVALID_REQUEST')
    const key = JSON.stringify([this.tenantId, clientId])
    return domain.transaction((tx) => {
      const table = tx.table('policies')
      const prior = table.get(key)
      const layers = patch.allowedLayers ?? prior?.allowedLayers
      const policy = {
        clientId,
        paused: patch.paused ?? prior?.paused ?? false,
        canRead: patch.canRead ?? prior?.canRead ?? true,
        canWrite: patch.canWrite ?? prior?.canWrite ?? true,
        ...(layers === undefined ? {} : { allowedLayers: [...new Set(layers)] }),
        updatedAt: new Date().toISOString(),
      }
      table.put(key, { tenantId: this.tenantId, ...policy })
      return policy
    })
  }

  /** Drain writes before releasing the host domain. */
  async close(): Promise<void> {
    await (await this.opening)?.close()
  }
}
