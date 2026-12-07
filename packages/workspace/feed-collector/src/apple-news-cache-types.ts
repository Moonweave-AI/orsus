/** Browser-safe local News cache authorization and failure identities. */
import type { Branded } from '@moonweaveai/cantilune-brand'
import type { AppleNewsNativeConnection } from './apple-news-local-types.ts'

/** Durable consent revision for the OS user's separately authorized cache purpose. */
export type AppleNewsCacheAccountKey = Branded<'AppleNewsCacheAccountKey'>

/** Purpose-specific connection failures, including an unresolvable cached configuration selection. */
export type AppleNewsCacheFailureConnection = Exclude<AppleNewsNativeConnection, 'connected' | 'disconnected'> | 'ambiguous-cache'

/** Explicit editorial-cache consent; ambiguous cached configurations require refreshing News itself. */
export type AppleNewsEditorialCacheConnection = AppleNewsNativeConnection | 'ambiguous-cache'

/** A cache operation failed without publishing another feed or partial metadata. */
export class AppleNewsCacheError extends Error {
  constructor(readonly code: Exclude<AppleNewsNativeConnection, 'connected' | 'disconnected'> | 'empty' | 'scope-changed' | 'storage' | 'busy' | 'ambiguous-cache', options?: ErrorOptions) {
    super(`Apple News cached channel: ${code}`, options)
    this.name = 'AppleNewsCacheError'
  }
}

/** Preserve typed cache failures and translate OS permission and missing-file failures.
 * @param error - Native filesystem, parser or transport failure.
 * @returns Structured cache failure; no partial collection is published.
 */
export function appleNewsCacheFailure(error: unknown): AppleNewsCacheError {
  if (error instanceof AppleNewsCacheError) return error
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return new AppleNewsCacheError(code === 'EACCES' || code === 'EPERM' ? 'permission-required' : code === 'ENOENT' ? 'missing' : 'failed', { cause: error })
}
