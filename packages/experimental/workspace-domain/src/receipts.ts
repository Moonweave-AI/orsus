/**
 * Durable idempotency receipt ledger (`workspace_domain_receipts`, version 1) so retried tool calls carrying
 * the same `requestId` return the first committed outcome without duplicating entities.
 * @module @moonweaveai/cantilune-experimental-workspace-domain/receipts
 */

import { createHash } from 'node:crypto'
import { z } from 'zod'
import { defineDomain, domainTable, type Domain } from '@moonweaveai/cantilune-storage-domain'
import type { ActResult } from './types.ts'

/** Stored receipt record for one idempotent action invocation. */
export const actionReceiptSchema = z.object({
  spaceId: z.string().min(1),
  requestId: z.string().min(1),
  action: z.string().min(1),
  inputDigest: z.string().min(1),
  result: z.json(),
  createdAt: z.number().int().nonnegative(),
})

/** Stored value of {@link actionReceiptSchema}. */
export type ActionReceiptRecord = z.infer<typeof actionReceiptSchema>

/** Companion storage domain (version 1) for idempotent action receipts. */
export const workspaceReceiptsSpec = defineDomain({
  name: 'workspace_domain_receipts',
  version: 1,
  tables: {
    receipts: domainTable<string, ActionReceiptRecord>(actionReceiptSchema),
  },
})

const MAX_RECEIPTS = 2000

function receiptKey(spaceId: string, requestId: string): string {
  return `${spaceId}\0${requestId}`
}

/**
 * Deterministic SHA-256 digest of a canonical action name and input payload.
 * @param action - canonical action name.
 * @param input - raw JSON input.
 * @returns hex digest string.
 */
export function digestActionInput(action: string, input: unknown): string {
  let serialized: string
  try {
    const raw: unknown = JSON.stringify(input)
    serialized = typeof raw === 'string' ? raw : 'null'
  } catch {
    serialized = String(input)
  }
  return createHash('sha256').update(`${action}\0${serialized}`).digest('hex')
}

function isActResult(value: unknown): value is ActResult {
  return typeof value === 'object' && value !== null && 'ok' in value && typeof (value as { ok?: unknown }).ok === 'boolean'
}

/**
 * Durable idempotency store backed by `workspace_domain_receipts`.
 */
export class ActionReceiptStore {
  /** @param domain - open `workspace_domain_receipts` storage domain. */
  constructor(private readonly domain: Domain<typeof workspaceReceiptsSpec>) {}

  /**
   * Look up an existing committed receipt for `(spaceId, requestId)` matching the same action and input digest.
   * @param spaceId - Space identifier.
   * @param requestId - caller-supplied idempotency key.
   * @param action - canonical action name.
   * @param inputDigest - SHA-256 digest of input.
   * @returns cached successful {@link ActResult}, or undefined when not found or digest differs.
   */
  find(spaceId: string, requestId: string, action: string, inputDigest: string): ActResult | undefined {
    const row = this.domain.table('receipts').get(receiptKey(spaceId, requestId))
    if (row === undefined) return undefined
    if (row.action !== action || row.inputDigest !== inputDigest) return undefined
    return isActResult(row.result) ? row.result : undefined
  }

  /**
   * Persist one successful action result receipt, pruning oldest entries if above {@link MAX_RECEIPTS}.
   * @param record - receipt payload to store.
   */
  async record(record: ActionReceiptRecord): Promise<void> {
    await this.domain.transaction((tx) => {
      const table = tx.table('receipts')
      table.put(receiptKey(record.spaceId, record.requestId), record)
      if (table.size > MAX_RECEIPTS) {
        const sorted = [...table.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)
        const overflow = sorted.length - MAX_RECEIPTS
        for (let i = 0; i < overflow; i += 1) {
          const entry = sorted[i]
          if (entry !== undefined) table.delete(entry[0])
        }
      }
    })
  }
}
