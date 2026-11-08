/** Provider-specific JSON and contribution types for Cantilune request extensions. */

/** Lossless JSON value accepted by the Cantilune request body. */
export type CantiluneLlmApiJson =
  | null
  | boolean
  | number
  | string
  | CantiluneLlmApiJson[]
  | { [key: string]: CantiluneLlmApiJson }

/**
 * Merge-extensible table of top-level Cantilune request extension fields.
 * Contributor packages declaration-merge the field they own.
 */
export interface CantiluneLlmApiExtensionMap {}

/** Exact serialized request facts visible to extension providers. */
export interface CantiluneLlmApiExtensionRequest {
  /** Base Cantilune request body before extension fields are merged. */
  readonly body: Readonly<Record<string, CantiluneLlmApiJson>>
  /** Session identity carried by the model request, when present. */
  readonly sessionId?: string
  /** Auxiliary request classification, when present. */
  readonly purpose?: 'compaction' | 'session-title'
  /** Cancellation for request preparation; providers must stop promptly after abort. */
  readonly signal: AbortSignal
}

/** One prepared field value and its optional post-2xx commit. */
export interface PreparedCantiluneLlmApiExtension<T extends CantiluneLlmApiJson> {
  /** Detached value merged under the provider's registered field. */
  readonly value: T
  /** Commit state that depends on confirmed provider acceptance. */
  accept?(): void | Promise<void>
}

/** Provider registered under one key of {@link CantiluneLlmApiExtensionMap}. */
export interface CantiluneLlmApiExtensionProvider<T extends CantiluneLlmApiJson> {
  /**
   * Prepare one field for an exact serialized request.
   * @param request - immutable base request facts.
   * @returns the prepared field, or `undefined` when this request has no value for it.
   */
  prepare(
    request: CantiluneLlmApiExtensionRequest,
  ): PreparedCantiluneLlmApiExtension<T> | undefined | Promise<PreparedCantiluneLlmApiExtension<T> | undefined>
}

/** All fields prepared for one request plus their joint acceptance transaction. */
export interface PreparedCantiluneLlmApiExtensions {
  /** Detached top-level fields to merge into the base request. */
  readonly fields: Readonly<Partial<CantiluneLlmApiExtensionMap>>
  /**
   * Commit every captured provider after HTTP 2xx. Repeated calls join the same settlement.
   * @returns fulfillment after every commit succeeds.
   */
  accept(): Promise<void>
}
