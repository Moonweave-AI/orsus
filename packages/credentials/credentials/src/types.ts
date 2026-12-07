/**
 * Client-safe type surface of the credential seam: the two key brands, the
 * stored-record union, the reference view crossing the Remote wire, and the
 * seam's Cordis event declarations. Types only — no runtime code, and nothing
 * here reaches a Host-only symbol, so a Client compilation face reads exactly
 * the signature the Host emits.
 *
 * @module @moonweaveai/cantilune-credentials/types
 */

import type { Branded } from '@moonweaveai/cantilune-brand'

/** Nominal reference to one credential: a POSIX-style environment-variable name. */
export type CredentialRef = Branded<'CredentialRef'>

/**
 * Nominal address of one stored credential record: `<scope>/<id>`, where
 * `scope` is the registered name of the plugin that owns the record and `id`
 * is that plugin's own addressing unit (an LLM adapter uses its provider route
 * key).
 *
 * The scope is the owner rather than the domain because a record's payload is
 * written in its owner's format: two plugins serving the same provider name
 * would otherwise read each other's payload, and a record left behind by an
 * uninstalled plugin could not be told apart from a live one. The `/` also
 * keeps this grammar disjoint from {@link CredentialRef}, so the two key
 * spaces can never collide.
 */
export type CredentialKey = Branded<'CredentialKey'>

/**
 * A credential the harness itself understands: an api key, provider
 * environment values, or both. Either field may be absent — a record carrying
 * neither states that the owner confirmed this route authenticates from its
 * own ambient discovery, which is a different fact from having no record.
 */
export interface ApiKeyRecord {
  /** Discriminant. */
  readonly kind: 'api-key'
  /** The non-empty secret value, when this credential is a key at all. */
  readonly key?: string
  /** Provider environment values such as `AWS_PROFILE`; names are POSIX identifiers. */
  readonly env?: Readonly<Record<string, string>>
}

/**
 * The product of one authorization grant, kept verbatim for its owner. The
 * seam never reads, validates, or reshapes {@link payload}: it is written in
 * the owning plugin's format and only that plugin can interpret it. The single
 * constraint is that it survives a JSON round trip.
 */
export interface GrantRecord {
  /** Discriminant. */
  readonly kind: 'grant'
  /** Owner-defined JSON value; opaque to the seam and to every other plugin. */
  readonly payload: unknown
}

/** One durable credential record, tagged by what the seam may do with it. */
export type CredentialRecord = ApiKeyRecord | GrantRecord

/**
 * Source and writability facts for one reference, safe for configuration UIs —
 * never the value. The view has no slot a value could ride in, which is what
 * lets the whole read half cross the Remote wire.
 */
export interface CredentialInfo {
  /** Whether resolving the reference would currently return a value. */
  configured: boolean
  /** Source layer currently supplying the value; absent while unconfigured. */
  source?: string
  /** Whether the active provider can write this reference. */
  writable: boolean
}

/**
 * One thing that depends on a credential, as a reporter names it. `kind` is
 * the reporter's own vocabulary (`llm-route`, `connector`, `agent`); the pair
 * `kind` and `id` is stable across calls so a surface can diff two reports.
 */
export interface CredentialConsumer {
  /** What sort of dependent this is, chosen by the reporting plugin. */
  readonly kind: string
  /** Stable id of the dependent within its kind. */
  readonly id: string
  /** Display name for impact lists. */
  readonly label: string
}

/** One credential and one dependent of it; a reference or a record key, never a value. */
export interface CredentialUsage {
  /** The reference name or `<scope>/<id>` record key the consumer depends on. */
  readonly credential: string
  /** The dependent. */
  readonly consumer: CredentialConsumer
}

/** A change to a credential that has dependents; see {@link CredentialUsageReporter.onCredentialChange}. */
export interface CredentialChange {
  /** The reference name or record key that changed. */
  readonly credential: string
  /** `rotate` replaced the value; `delete` removed the credential. */
  readonly operation: 'rotate' | 'delete'
  /** The dependents this reporter listed for the credential at the moment of the change. */
  readonly consumers: readonly CredentialConsumer[]
}

/**
 * Outcome of one rotate or delete that touched dependents. It names
 * credentials and dependents by reference only, which is what an activity log
 * may record: the value never appears on it.
 */
export interface CredentialCascadeReceipt {
  /** The reference name or record key that changed. */
  readonly credential: string
  /** The operation that committed. */
  readonly operation: 'rotate' | 'delete'
  /** Every dependent the reporters listed, as `kind` and `id` pairs. */
  readonly consumers: ReadonlyArray<Pick<CredentialConsumer, 'kind' | 'id'>>
  /** Dependents whose reporter failed while handling the change; the change itself stays committed. */
  readonly failed: ReadonlyArray<Pick<CredentialConsumer, 'kind' | 'id'>>
}

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * Committed change to a provider-managed credential source: a `set`, an
     * `unset`, or an external edit observed in storage. Ambient
     * process-environment changes are not observable and never emit. Listener
     * failures are contained and logged — a sync throw and an async rejection
     * alike — without changing the committed operation's outcome.
     * @param ref - the reference whose stored value changed.
     * @mode emit
     */
    'credentials/reference-updated'(ref: CredentialRef): void

    /**
     * Committed change to a stored credential record: a `modifyRecord` that
     * wrote, a `deleteRecord` that removed, or an external edit observed in
     * storage. Separate from `credentials/reference-updated` because the two key
     * grammars are disjoint — a listener that received both on one event could
     * not tell which space a subject belongs to. Listener failures are
     * contained on the same terms as `credentials/reference-updated`.
     * @param key - the record whose stored value changed.
     * @mode emit
     */
    'credentials/record-updated'(key: CredentialKey): void

    /**
     * A rotate or delete that had dependents committed and its reporters were
     * told. The receipt carries references only, so an activity log can record
     * it verbatim. Listener failures are contained like the update events.
     * @param receipt - the credential, the operation, and the dependents by reference.
     * @mode emit
     */
    'credentials/cascade'(receipt: CredentialCascadeReceipt): void
  }
}
