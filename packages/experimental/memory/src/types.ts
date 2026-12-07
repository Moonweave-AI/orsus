/** Memory requests, records, and results shared by providers, model tools, and clients. Types only. */

import type { SessionId } from '@moonweaveai/cantilune-session/types'
import type { EpisodeId, ExtractionId, FactId, NotesSnapshotId, ProcedureId, ResidentId } from './ids.ts'

export type { EpisodeId, ExtractionId, FactId, NotesSnapshotId, ProcedureId, ResidentId } from './ids.ts'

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
   * as part of the same write, with the system actor and job `supersession`. The write must be at least as trusted
   * as the replaced fact; otherwise the provider rejects it with `MEMORY_FORBIDDEN`.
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
  /**
   * Knowledge cutoff: only facts and invalidations the provider had recorded by this instant count, so a fact learned
   * after `asOf` with an earlier `validFrom` stays hidden. Defaults to the resolved `asOf`, so an as-of query never
   * sees later knowledge; pass a later instant to ask what held at `asOf` according to what is known by then.
   */
  readonly recordedBy?: Date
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
  readonly recordedBy: Date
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
  /**
   * Trust of the content the summary was derived from. Omitted means `internal`: the resident's own work turns.
   * A provider stores the level and weights `untrusted` episodes like `untrusted` facts at compile.
   */
  readonly trust?: Trust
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

/** What {@link MemoryService.compile} searches for; the instant and the budget travel in {@link CompileOptions}. */
export interface CompileQuery {
  readonly resident: ResidentId
  /** Free text matched against statements and episode summaries. */
  readonly text: string
  /** Entities that add exact fact matches ahead of text matches. */
  readonly entities?: readonly string[]
  /** Maximum number of candidate facts and, separately, candidate episodes considered; a positive safe integer. */
  readonly limit: number
  /** Least trusted level admitted. Defaults to `untrusted`, which admits every level. */
  readonly minTrust?: Trust
  /** Whether the provider records the use of the facts that fit the budget. Defaults to true. */
  readonly recordUse?: boolean
}

/** How {@link MemoryService.compile} evaluates and bounds a bundle. */
export interface CompileOptions {
  /** The instant to evaluate facts and episodes at. Defaults to the current time. */
  readonly asOf?: Date
  /** Knowledge cutoff for facts, invalidations, and episodes; defaults to the resolved `asOf`. See {@link RecallQuery.recordedBy}. */
  readonly recordedBy?: Date
  /** Estimated tokens the bundle's statements and summaries may use in total; a positive safe integer. */
  readonly tokenBudget: number
}

/** A {@link CompileQuery} with every default applied. */
export interface CompileSpec {
  readonly query: RecallSpec
  readonly tokenBudget: number
}

/** An episode summary returned by {@link MemoryService.compile} with its query-relative rank. */
export interface MemoryEpisodeItem {
  readonly id: EpisodeId
  readonly session: SessionId
  /** First summarized event sequence number, inclusive. */
  readonly fromSeq: number
  /** Last summarized event sequence number, inclusive. */
  readonly toSeq: number
  readonly summary: string
  readonly trust: Trust
  /** When the provider stored the episode; a compile never returns an episode recorded after its knowledge cutoff (`recordedBy`). */
  readonly recordedAt: Date
  /** Relevance after trust weighting; larger is more relevant. Comparable only within one bundle. */
  readonly score: number
  /** True exactly when {@link trust} is `untrusted`. */
  readonly untrustedMarker: boolean
}

/**
 * Current facts that disagree about one single-valued relationship. They stay current because the newer fact is less
 * trusted than the one it would replace, so a consumer must not treat either as settled without the other.
 */
export interface MemoryContradiction {
  /** The shared subject, as written on the {@link preferred} fact. */
  readonly entity: string
  /** The shared predicate, as written on the {@link preferred} fact. */
  readonly predicate: string
  /** The most trusted member; among equally trusted members, the one valid from the latest instant, then the smaller id. */
  readonly preferred: FactId
  /** Every member, including {@link preferred}; each is also in the bundle's `facts`. */
  readonly facts: readonly [FactId, FactId, ...FactId[]]
}

/**
 * The result of {@link MemoryService.compile}: what a resident knows about a query at one instant, within a token
 * budget. A fact in a contradiction is always included together with every other member of that contradiction.
 */
export interface MemoryBundle {
  /** Facts that fit the budget, in rank order; a contradiction's members follow its first-ranked member. */
  readonly facts: readonly MemoryItem[]
  /** Episode summaries that fit the budget after the facts, in rank order. */
  readonly episodes: readonly MemoryEpisodeItem[]
  readonly contradictions: readonly MemoryContradiction[]
  /** The least trusted level among the returned facts and episodes; `verified` for an empty bundle. */
  readonly trustFloor: Trust
  /** Estimated tokens the returned statements and summaries use; at most the budget. */
  readonly tokens: number
  /** Number of ranked facts (or whole contradictions) and episodes dropped because they did not fit the budget. */
  readonly omitted: number
}

/** The agent's notes file as snapshotted into memory. */
export interface MemoryNotes {
  readonly id: NotesSnapshotId
  readonly resident: ResidentId
  readonly content: string
  /** When the file held this content. */
  readonly takenAt: Date
  readonly trust: Trust
}

/** A notes snapshot to store. */
export interface NotesWrite {
  readonly resident: ResidentId
  /** Complete text of the notes file. */
  readonly content: string
  readonly takenAt: Date
  /** `untrusted` when the notes were written in a turn that read untrusted content. */
  readonly trust: Exclude<Trust, 'verified'>
}

/** Result of storing a notes snapshot. */
export interface NotesReceipt {
  readonly id: NotesSnapshotId
  /** False when the resident's latest snapshot already held this content and no row was added. */
  readonly changed: boolean
}

/** Whether a procedure's learned skill did its job on one use. */
export type ProcedureOutcome = 'success' | 'failure'

/** A procedure to remember: a name for a learned skill and why it exists. */
export interface ProcedureWrite {
  readonly resident: ResidentId
  /** Unique per resident; names the situation the skill handles. */
  readonly name: string
  /** The learned skill's name in the skill registry. Memory stores the link and never the skill body. */
  readonly skill: string
  readonly description: string
  readonly source: MemorySource
  readonly trust: Trust
}

/** A stored procedure with the success statistics of its skill. */
export interface MemoryProcedure {
  readonly id: ProcedureId
  readonly resident: ResidentId
  readonly name: string
  readonly skill: string
  readonly description: string
  readonly source: MemorySource
  readonly trust: Trust
  readonly successes: number
  readonly failures: number
  /** When the latest outcome was recorded; absent before the first. */
  readonly lastOutcomeAt?: Date
  readonly recordedAt: Date
}

/** Which procedures {@link MemoryService.listProcedures} returns. */
export interface ProcedureQuery {
  /** Maximum number returned; a positive safe integer. */
  readonly limit: number
  /** Only procedures that link this skill. */
  readonly skill?: string
}

/** One idle-time maintenance pass over a resident's memory. */
export interface MaintenanceRequest {
  readonly resident: ResidentId
  /** End of the consolidation window; the window starts where the resident's previous pass ended. */
  readonly at: Date
  /** The notes file as read at idle time; omitted means no snapshot this pass. */
  readonly notes?: Pick<NotesWrite, 'content' | 'trust'>
}

/** What one maintenance pass changed. */
export interface MaintenanceReport {
  readonly resident: ResidentId
  readonly consolidation: ConsolidationReport
  /** Present when the request carried notes. */
  readonly notes?: NotesReceipt
}
