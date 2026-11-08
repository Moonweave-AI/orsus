/** Host-only bounded reads of durable source positions. */
import type { RustClient } from './rust-client.ts'

/** One account-owned source cursor returned by native storage. */
export interface SourceCheckpoint {
  sourceId: string
  checkpoint: string | null
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_source_checkpoint_page')
  return value as Record<string, unknown>
}

/**
 * Read durable positions for one literal prefix, following native byte-bounded pages.
 * @param client - Native Host control transport.
 * @param account - Authorized immutable account identity.
 * @param prefix - Literal source identifier prefix.
 * @param signal - Collection lifetime cancellation.
 * @returns All matching positions, with completed page cursors validated before continuing.
 */
export async function readSourceCheckpoints(
  client: Pick<RustClient, 'control'> & { readonly sourceCheckpointPaging?: boolean },
  account: string, prefix: string, signal: AbortSignal,
): Promise<SourceCheckpoint[]> {
  const result: SourceCheckpoint[] = []
  let after: string | null = null
  while (true) {
    signal.throwIfAborted()
    const paged = client.sourceCheckpointPaging === true
    const reply = object(await client.control(paged ? 'source_checkpoint_page' : 'source_checkpoints',
      paged ? { account, prefix, after, limit: 1000 } : { account }))
    if (!Array.isArray(reply.sources)) throw new Error('invalid_source_checkpoint_page')
    let last: string | null = after
    for (const value of reply.sources) {
      const row = object(value)
      if ((paged && row.accountId !== account) || typeof row.sourceId !== 'string' || (row.checkpoint !== null && typeof row.checkpoint !== 'string')) throw new Error('invalid_source_checkpoint_page')
      if (!row.sourceId.startsWith(prefix)) {
        if (paged) throw new Error('invalid_source_checkpoint_page')
        continue
      }
      if (paged && last !== null && row.sourceId <= last) throw new Error('invalid_source_checkpoint_page')
      result.push({ sourceId: row.sourceId, checkpoint: row.checkpoint })
      last = row.sourceId
    }
    if (!paged) return result
    if (reply.hasMore === false && reply.nextCursor === null) return result
    if (reply.hasMore !== true || typeof reply.nextCursor !== 'string'
      || reply.nextCursor !== last || reply.nextCursor === after || reply.sources.length === 0) throw new Error('invalid_source_checkpoint_page')
    after = reply.nextCursor
  }
}
