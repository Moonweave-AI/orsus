/**
 * Entries, sources, snapshots, and the service interface of the capability catalog.
 * @module @moonweaveai/dsh-experimental-capability-catalog/types
 */

import type { CapabilityEntryId } from './ids.ts'
import type { CapabilitySourceFailureCode } from './errors.ts'

/** Kinds of entries the catalog indexes. */
export const CAPABILITY_KINDS = ['plugin', 'mcp-server', 'skill', 'environment-image', 'pack'] as const

/** What an entry installs or enables. */
export type CapabilityKind = (typeof CAPABILITY_KINDS)[number]

/** Publisher trust levels, from most to least trusted; each carries a configured weight. */
export const TRUST_LEVELS = ['official', 'verified', 'listed', 'unknown'] as const

/** Trust a deployment places in a publisher. */
export type TrustLevel = (typeof TRUST_LEVELS)[number]

/** Latest bench verdict of a pack, copied from the stored run; absent for kinds that bench does not evaluate. */
export interface CapabilityEvaluator {
  /** Suite id the verdict comes from. */
  readonly suite: string
  /** Stored run the verdict is computed from. */
  readonly runId: string
  /** Pack version the run measured. */
  readonly packVersion: string
  /** Whether every threshold of the pack held. */
  readonly passed: boolean
  /** Pass rate of the run, between 0 and 1. */
  readonly passRate: number
  /** One sentence per violated threshold; empty when `passed`. */
  readonly failures: readonly string[]
}

/** One installable or enableable capability. */
export interface CapabilityEntry {
  /** Stable id, `<kind>:<name>@<version>`. */
  readonly id: CapabilityEntryId
  /** What the entry is. */
  readonly kind: CapabilityKind
  /** Name inside the kind: package name, registry server name, skill name, image name, or pack name. */
  readonly name: string
  /** One-line description for search and display; empty when the source gives none. */
  readonly description: string
  /** Who publishes it, as the source names the publisher. */
  readonly publisher: string
  /** Version label as the source gives it. */
  readonly version: string
  /** Content pin such as `sha256:<hex>` or `git:<commit>`; `undefined` when the source does not pin the content. */
  readonly digest: string | undefined
  /** Declared permission tags such as `effect:write`, `secrets`, `tool:Bash`, `runs-in-environment`, or `unverified`. */
  readonly permissions: readonly string[]
  /** Host names the entry contacts, as declared. */
  readonly network: readonly string[]
  /** Names of the credentials the entry needs; never values. */
  readonly credentials: readonly string[]
  /** Cost remarks the source declares; empty when none. */
  readonly costNotes: string
  /** Latest bench verdict, when the entry has one. */
  readonly evaluator?: CapabilityEvaluator
}

/** An item a source could not turn into an entry, with the reason. */
export interface RejectedItem {
  /** How the source names the item; never a Host path or a credential. */
  readonly item: string
  /** The violated rule, without the offending value. */
  readonly reason: string
}

/** What one source read produced. */
export interface SourceReading {
  /** Valid entries. */
  readonly entries: readonly CapabilityEntry[]
  /** Items the source rejected one by one. */
  readonly rejected: readonly RejectedItem[]
}

/** A provider of entries: one kind of origin the catalog indexes. */
export interface CapabilitySource {
  /** Unique source name, used in reports and as the registration key. */
  readonly name: string
  /**
   * Read every entry the source currently holds.
   * @param signal - aborted by the timeout of the source or by catalog disposal; the source stops its work when it fires.
   * @returns the entries and the rejected items.
   * @throws CapabilityError with a `CAPABILITY_SOURCE_*` code when the source as a whole cannot be read.
   */
  read(signal: AbortSignal): Promise<SourceReading>
}

/** A message in both languages the product ships. */
export interface LocalizedMessage {
  /** English text. */
  readonly en: string
  /** Chinese text. */
  readonly zh: string
}

/** Why a source could not be read. */
export interface SourceFailure {
  /** Machine-routable code. */
  readonly code: CapabilitySourceFailureCode
  /** Report naming the source, what stays usable, and the next step. */
  readonly message: LocalizedMessage
}

/** State of one source in a snapshot. */
export interface SourceReport {
  /** Source name. */
  readonly source: string
  /** `ok` after a successful read, `failed` when the latest read failed, `pending` before the first read finished. */
  readonly status: 'ok' | 'failed' | 'pending'
  /** Entries this source contributes to the snapshot. */
  readonly entries: number
  /** Items rejected in the read the snapshot uses, including entries dropped as duplicates of an earlier source. */
  readonly rejected: readonly RejectedItem[]
  /** Latest failure; present when `status` is `failed`. */
  readonly failure?: SourceFailure
  /** Whether the entries come from an earlier read than the latest attempt. */
  readonly stale: boolean
  /** Epoch milliseconds of the read the entries come from; absent while pending. */
  readonly readAt?: number
}

/** The index at one point in time; replaced as a whole, never edited. */
export interface CapabilitySnapshot {
  /** Counts snapshots of this catalog, starting at 0 for the empty one. */
  readonly generation: number
  /** Epoch milliseconds when the snapshot was built. */
  readonly builtAt: number
  /** Entries ordered by id. */
  readonly entries: readonly CapabilityEntry[]
  /** One report per registered source, in registration order. */
  readonly reports: readonly SourceReport[]
}

/** Search request over the current snapshot. */
export interface CapabilityQuery {
  /** Free text; absent or without letters or digits lists entries by evaluator and trust alone. */
  readonly text?: string
  /** Restrict to one kind. */
  readonly kind?: CapabilityKind
  /** Largest number of results; absent returns every match. */
  readonly limit?: number
}

/** One search result. */
export interface RankedCapability {
  /** The entry. */
  readonly entry: CapabilityEntry
  /** Weighted sum used for ordering, rounded to nine decimals. */
  readonly score: number
  /** Text relevance between 0 and 1. */
  readonly relevance: number
  /** Trust the deployment places in the entry's publisher. */
  readonly trust: TrustLevel
}

/** Validated ranking settings. */
export interface RankingSettings {
  /** Weights of the three score parts. */
  readonly weights: { readonly relevance: number; readonly evaluator: number; readonly trust: number }
  /** Trust level per publisher name; other publishers get `defaultLevel`. */
  readonly publishers: Readonly<Record<string, TrustLevel>>
  /** Level of a publisher that is not listed. */
  readonly defaultLevel: TrustLevel
  /** Score contribution of each level, between 0 and 1. */
  readonly levelWeights: Readonly<Record<TrustLevel, number>>
}

/** Service mounted on `ctx.capabilities`. */
export interface CapabilityCatalogService {
  /**
   * Register a source and schedule a refresh that reads it.
   * @param source - source to add.
   * @returns the disposer; it removes the source and its entries from the snapshot at once.
   * @throws CapabilityError `CAPABILITY_SOURCE_DUPLICATE` when the name is registered, `CAPABILITY_CLOSED` after disposal.
   */
  registerSource(source: CapabilitySource): () => void
  /**
   * Read the current snapshot without waiting for a refresh.
   * @returns the last good index; a refresh that is running does not change it until it finishes.
   */
  snapshot(): CapabilitySnapshot
  /**
   * Re-read every source. Calls made while a refresh runs share that run.
   * @returns the snapshot the run built. A failing source never rejects the run; see {@link SourceReport}.
   * @throws CapabilityError `CAPABILITY_CLOSED` when the catalog is disposed before or during the run.
   */
  refresh(): Promise<CapabilitySnapshot>
  /**
   * Search the current snapshot.
   * @param query - text, kind, and limit.
   * @returns matches ordered by descending score, then ascending id.
   */
  find(query: CapabilityQuery): readonly RankedCapability[]
  /**
   * Read one entry.
   * @param id - entry id.
   * @returns the entry, or `undefined`.
   */
  get(id: CapabilityEntryId): CapabilityEntry | undefined
  /**
   * Read one entry that must exist.
   * @param id - entry id.
   * @returns the entry.
   * @throws CapabilityError `CAPABILITY_NOT_FOUND`.
   */
  require(id: CapabilityEntryId): CapabilityEntry
}
