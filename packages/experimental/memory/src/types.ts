/** Memory requests, records, and results shared by providers, model tools, and clients. Types only. */

import type { SessionId } from '@moonweaveai/dsh-session/types'
import type { ExtractionId, FactId, ResidentId } from './ids.ts'

export type { ExtractionId, FactId, ResidentId } from './ids.ts'

/**
 * How far the origin of a fact is trusted, from most to least trusted.
 *
 * - `verified`: confirmed by a human or read from a system of record.
 * - `internal`: derived from content the harness itself produced or an owner supplied, such as the resident's own
 *   work turns.
 * - `untrusted`: derived from content the harness did not author or verify, such as fetched pages and inbound
 *   messages. Recall down-weights and marks these facts, and they cannot alone justify an action above L1.
 */
export type Trust = 'verified' | 'internal' | 'untrusted'

/** The Session event a fact was derived from; every memory write names one. */
export interface MemorySource {
  readonly session: SessionId
  /** Sequence number of the event within {@link session}. */
  readonly seq: number
}

/**
 * One fact to remember for a resident.
 *
 * `validFrom` is when the statement became true in the world, not when it was written. A provider records the write
 * time separately and never lets a write alter an existing fact's statement.
 */
export interface MemoryWrite {
  readonly resident: ResidentId
  readonly statement: string
  /** Names the statement is about; providers match entities exactly, case-insensitively. */
  readonly entities: readonly string[]
  /** Explicit subject and single-valued predicate; both are required for conflict detection. */
  readonly entity?: string
  readonly predicate?: string
  readonly validFrom: Date
  readonly source: MemorySource
  readonly trust: Trust
  /**
   * An earlier fact of the same resident that this one replaces. The provider invalidates it at {@link validFrom}
   * as part of the same write, with the system actor and job `supersession`.
   */
  readonly supersedes?: FactId
}

/** A stored fact as listed, without any query-relative score. */
export interface MemoryFact {
  readonly id: FactId
  readonly statement: string
  readonly entities: readonly string[]
  /** Explicit subject and single-valued predicate; both are required for conflict detection. */
  readonly entity?: string
  readonly predicate?: string
  /** First instant at which the fact holds. */
  readonly validFrom: Date
  /** First instant at which the fact no longer holds; absent while it has not been invalidated. */
  readonly invalidAt?: Date
  readonly source: MemorySource
  readonly trust: Trust
}

/** A fact returned by {@link MemoryService.recall} with its query-relative rank. */
export interface MemoryItem extends MemoryFact {
  /** Relevance after trust weighting; larger is more relevant. Scores are comparable only within one result. */
  readonly score: number
  /** True exactly when {@link trust} is `untrusted`; consumers must show or forward the marker with the statement. */
  readonly untrustedMarker: boolean
}

/** A recall request as callers write it; omitted fields take the defaults in {@link RecallSpec}. */
export interface RecallQuery {
  readonly resident: ResidentId
  /** Free text matched against statements. */
  readonly text: string
  /** Entities that add exact matches ahead of text matches. */
  readonly entities?: readonly string[]
  /** The instant to evaluate facts at. Defaults to the current time. */
  readonly asOf?: Date
  /** Maximum number of items returned; a positive safe integer. */
  readonly limit: number
  /** Least trusted level admitted. Defaults to `untrusted`, which admits every fact. */
  readonly minTrust?: Trust
  /**
   * Whether the provider records that the returned facts were used, which a provider may count against their
   * decay. False asks it to change no stored state. Defaults to true.
   */
  readonly recordUse?: boolean
}

/** A {@link RecallQuery} with every default applied; providers search with this value. */
export interface RecallSpec {
  readonly resident: ResidentId
  readonly text: string
  readonly entities: readonly string[]
  readonly asOf: Date
  readonly limit: number
  readonly minTrust: Trust
  readonly recordUse: boolean
}

/** Who invalidated a fact; recorded with the invalidation. */
export type MemoryActor =
  | { readonly kind: 'human'; readonly principal: string }
  | { readonly kind: 'agent'; readonly resident: ResidentId }
  | { readonly kind: 'system'; readonly job: MemorySystemJob }

/** Provider-internal jobs that invalidate facts: nightly consolidation and replacement by a superseding write. */
export type MemorySystemJob = 'consolidation' | 'supersession'

/** A commitment extracted from an episode; the resident's commitment ledger, not memory, is its system of record. */
export interface EpisodeCommitment {
  /** Counterparty as extracted, before resolution to a member. */
  readonly to: string
  readonly what: string
  readonly due?: Date
}

/** A summary of a contiguous event range of one Session. */
export interface MemoryEpisode {
  readonly resident: ResidentId
  readonly session: SessionId
  /** First summarized event sequence number, inclusive. */
  readonly fromSeq: number
  /** Last summarized event sequence number, inclusive. */
  readonly toSeq: number
  readonly summary: string
  readonly commitments: readonly EpisodeCommitment[]
}

/** The episode and all facts accepted from one validated extraction. */
export interface MemoryExtraction {
  readonly id: ExtractionId
  readonly episode: MemoryEpisode
  readonly facts: readonly (Omit<MemoryWrite, 'resident' | 'source' | 'trust'> & { readonly trust: Exclude<Trust, 'verified'> })[]
}

/** Identifies the facts durably written by an extraction, in output order. */
export interface MemoryExtractionReceipt {
  readonly facts: readonly FactId[]
}

/** The creation-time range a consolidation pass covers: from inclusive, to exclusive. */
export interface ConsolidationWindow {
  readonly from: Date
  readonly to: Date
}

/** What one consolidation pass changed. */
export interface ConsolidationReport {
  readonly resident: ResidentId
  readonly window: ConsolidationWindow
  /** Number of duplicate facts folded into a surviving fact. */
  readonly merged: number
  /** Facts invalidated because a newer fact contradicts them. */
  readonly invalidated: readonly FactId[]
  /** Number of unused facts whose recall weight was reduced. */
  readonly decayed: number
  /** The resident's regenerated self-summary; absent when the pass did not write one. */
  readonly selfSummary?: string
}

/** A forward page request over an ordered fact list. */
export interface MemoryPageRequest {
  /** Maximum number of items in the page; a positive safe integer. */
  readonly limit: number
  /** The last item of the previous page. Absent for the first page. */
  readonly after?: FactId
}

/** One page of an ordered fact list. */
export interface MemoryPage<T> {
  readonly items: readonly T[]
  /** The `after` value that continues the list; absent when this page is the last. */
  readonly next?: FactId
}
