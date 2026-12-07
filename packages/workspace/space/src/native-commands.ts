/** Durable result receipts for explicitly authorized native application commands. @module dsh-space/native-commands */

import { createHash } from 'node:crypto'
import { snapshotJsonValue, type JsonValue } from '@moonweaveai/cantilune-util-values'
import type { KvTable } from '@moonweaveai/cantilune-storage-domain'

export type { NativeCommandRequest, NativeCommandRecord } from './native-command-spec.ts'
import type { NativeCommandRequest, NativeCommandRecord } from './native-command-spec.ts'

/** Stable command refusal or uncertainty; a pending command requires inspection before another mutation. */
export class NativeCommandError extends Error {
  override readonly name = 'NativeCommandError'
  /**
   * @param code - machine-readable refusal or unknown outcome.
   * @param requestId - durable command request identity.
   * @param message - the caller's safe next action.
   * @param cause - original execution or receipt persistence failure, when one occurred.
   */
  constructor(readonly code: 'command/request-conflict' | 'command/outcome-unknown', readonly requestId: string,
    message: string, cause?: unknown) { super(message, { cause }) }
}

function canonical(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([key, item]) => [key, canonical(item)]))
  return value
}

function commandKey(input: Pick<NativeCommandRequest, 'spaceId' | 'actorId' | 'requestId'>): string {
  return createHash('sha256').update(JSON.stringify([input.spaceId, input.actorId, input.requestId])).digest('hex')
}

/**
 * Read one exact command receipt without reserving or replaying its mutation.
 * @param table - command receipts belonging to the Space domain.
 * @param input - trusted space, actor, and request identity.
 * @returns detached retained receipt, or undefined when the command has no reservation.
 */
export function readNativeCommand(table: KvTable<string, NativeCommandRecord>,
  input: Pick<NativeCommandRequest, 'spaceId' | 'actorId' | 'requestId'>): NativeCommandRecord | undefined {
  const record = table.get(commandKey(input))
  return record === undefined ? undefined : structuredClone(record)
}

/**
 * Commit a pending marker before execution, then save the exact detached result.
 * Authorization runs before every lookup and replay. A failed pending-marker write executes nothing;
 * every later failure retains a pending marker and prohibits automatic repetition.
 * @param table - command receipts belonging to the Space domain.
 * @param input - trusted identity, operation, and lossless JSON arguments.
 * @param authorize - current authority, including access to any supplied cached result; must perform no mutations or revision checks.
 * @param execute - one mutation; it must not recursively invoke this same command.
 * @param exclusive - owning registry's per-request serialization.
 * @param precondition - optional first-attempt validation before the pending marker; omitted on committed replay.
 * @returns the exact committed JSON result, including on retries after restart.
 */
export async function runNativeCommand(table: KvTable<string, NativeCommandRecord>, input: NativeCommandRequest,
  authorize: (cachedResult?: JsonValue) => void, execute: () => Promise<JsonValue>,
  exclusive: <T>(key: string, operation: () => Promise<T>) => Promise<T>, precondition?: () => void | Promise<void>): Promise<JsonValue> {
  const key = commandKey(input)
  return exclusive(`native-command:${key}`, async () => {
    authorize()
    if (input.requestId.trim() === '' || input.operation.trim() === '') throw new NativeCommandError('command/request-conflict',
      input.requestId, 'the command needs an operation and a nonempty request id')
    const payload = snapshotJsonValue(input.input)
    if (payload === undefined) throw new NativeCommandError('command/request-conflict', input.requestId, 'command arguments must be lossless JSON')
    const digest = createHash('sha256').update(JSON.stringify([input.operation, canonical(payload)])).digest('hex')
    const existing = table.get(key)
    if (existing !== undefined) {
      if (existing.digest !== digest) throw new NativeCommandError('command/request-conflict', input.requestId,
        'the request id already identifies different command arguments')
      if (existing.state === 'pending') throw new NativeCommandError('command/outcome-unknown', input.requestId,
        'the earlier command may have changed state; inspect its target before issuing another mutation')
      authorize(existing.result)
      return snapshotJsonValue(existing.result) ?? null
    }
    await precondition?.()
    const pending: NativeCommandRecord = { spaceId: input.spaceId, actorId: input.actorId, operation: input.operation,
      requestId: input.requestId, digest, state: 'pending', result: null, createdAt: new Date().toISOString(), committedAt: null }
    await table.put(key, pending)
    try {
      const result = snapshotJsonValue(await execute())
      if (result === undefined) throw new Error('the command returned a value that cannot be retained as lossless JSON')
      await table.put(key, { ...pending, state: 'committed', result, committedAt: new Date().toISOString() })
      return snapshotJsonValue(result) ?? null
    } catch (error) {
      throw new NativeCommandError('command/outcome-unknown', input.requestId,
        'the command may have changed state; inspect its target before issuing another mutation', error)
    }
  })
}
