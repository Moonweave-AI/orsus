/**
 * Messages between the Host thread and the thread that owns the SQLite handle: one request at a time,
 * answered by one result, with synchronous callbacks for the functions a storage call was given.
 * @module @moonweaveai/orsus-experimental-memory-embedded/src/worker-protocol
 */

import type { MessagePort } from 'node:worker_threads'
import type { EmbeddedMemoryStorageOptions } from './storage.ts'
import { EmbeddedMemoryError, type EmbeddedMemoryErrorCode } from './errors.ts'

/** Where a function sat in a call's arguments: the argument, and the property when it was a field of it. */
export interface FunctionSlot {
  readonly argument: number
  readonly property?: string | undefined
}

/** One storage operation. `$migrate` and `$close` are the two that are not storage methods. */
export interface StorageRequest {
  readonly id: number
  readonly method: string
  readonly args: readonly unknown[]
  readonly functions: readonly FunctionSlot[]
}

/** A failure in a form the structured clone algorithm can carry. */
export interface SerializedFailure {
  readonly name: string
  readonly message: string
  readonly code?: string | undefined
  readonly details?: Readonly<Record<string, unknown>> | undefined
  /** Set when a callback of the call threw; the Host rethrows the value it caught. */
  readonly callback?: boolean | undefined
}

/** Everything the storage thread sends to the Host. */
export type StorageThreadMessage =
  | { readonly type: 'opened' }
  | { readonly type: 'open-failed'; readonly error: SerializedFailure }
  | { readonly type: 'result'; readonly id: number; readonly value: unknown }
  | { readonly type: 'failure'; readonly id: number; readonly error: SerializedFailure }
  | { readonly type: 'callback'; readonly slot: number; readonly args: readonly unknown[] }

/** The Host's answer to a `callback` message. */
export type CallbackReply = { readonly ok: true; readonly value: unknown } | { readonly ok: false }

/** What the storage thread is started with. */
export interface StorageThreadData {
  readonly options: EmbeddedMemoryStorageOptions
  /** Carries the answers to callbacks, read while the thread waits on `flag`. */
  readonly replies: MessagePort
  /** One 32-bit word the Host sets after it has posted a callback answer. */
  readonly flag: SharedArrayBuffer
}

/**
 * Take a failure apart, because a class instance does not survive the message between threads.
 * @param error - value thrown by a storage operation.
 * @returns the parts of it the Host needs to rebuild the failure.
 */
export function serializeFailure(error: unknown): SerializedFailure {
  if (error instanceof EmbeddedMemoryError) {
    return { name: error.name, message: error.message, code: error.code, details: error.details }
  }
  if (!(error instanceof Error)) return { name: 'Error', message: String(error) }
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined
  return { name: error.name, message: error.message, ...(code === undefined ? {} : { code }) }
}

const EMBEDDED_CODES: Readonly<Record<EmbeddedMemoryErrorCode, true>> = {
  IDEMPOTENCY_CONTENT_CONFLICT: true,
  SOURCE_REVOKED: true,
  SLOT_CONFLICT: true,
  VERSION_CONFLICT: true,
  STALE_LEASE: true,
  EMBEDDING_SPACE_ERROR: true,
  READ_BARRIER_ACTIVE: true,
  VALIDATION_FAILED: true,
  FORBIDDEN: true,
  NOT_FOUND: true,
  STORAGE_UNAVAILABLE: true,
}

function isEmbeddedCode(code: string): code is EmbeddedMemoryErrorCode {
  return Object.hasOwn(EMBEDDED_CODES, code)
}

/**
 * Rebuild a failure that the storage thread reported.
 * @param failure - failure reported by the storage thread.
 * @returns an error of the class callers test for.
 */
export function deserializeFailure(failure: SerializedFailure): Error {
  if (failure.name === 'EmbeddedMemoryError' && failure.code !== undefined && isEmbeddedCode(failure.code)) {
    return new EmbeddedMemoryError(failure.code, failure.message, failure.details)
  }
  const error = Object.assign(new Error(failure.message), failure.code === undefined ? {} : { code: failure.code })
  error.name = failure.name
  return error
}
