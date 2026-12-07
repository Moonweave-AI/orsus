/**
 * Records, inputs, export values, and the `ctx.evidence` service interface.
 * @module @moonweaveai/cantilune-experimental-evidence/types
 */

import type { SessionId } from '@moonweaveai/cantilune-session'
import type {
  ClaimId,
  ClaimKind,
  ClaimStatus,
  ContentHash,
  EvidenceActorId,
  LinkRelation,
  RunId,
  RunTupleField,
  SourceId,
  SourceKind,
} from './ids.ts'

/** Principal that created a claim. */
export interface EvidenceActor {
  /** Principal kind. */
  readonly kind: 'human' | 'resident' | 'session' | 'system'
  /** Principal id within its kind: a resident id, a Session id, a human account id, or a component name. */
  readonly id: EvidenceActorId
}

/** One stored claim. `id` is the content address of `(kind, text)`. */
export interface ClaimRecord {
  /** Content address of `kind` and `text`. */
  readonly id: ClaimId
  /** Claim text, trimmed. */
  readonly text: string
  /** Claim kind. */
  readonly kind: ClaimKind
  /** Verification state. */
  readonly status: ClaimStatus
  /** Name of the verifier that last set `status`, when one did; {@link EvidenceService.statusHistory} keeps earlier verifiers. */
  readonly verifier?: string | undefined
  /** Confidence in `[0, 1]`. */
  readonly confidence: number
  /** Principal that first recorded the claim. */
  readonly createdBy: EvidenceActor
  /** Session whose log holds the event that produced the claim. */
  readonly session: SessionId
  /** Sequence number of that event in the Session log. */
  readonly seq: number
  /** Epoch milliseconds of the first recording. */
  readonly createdAt: number
}

/** One stored source. `id` is the content address of its identity fields. */
export interface SourceRecord {
  /** Content address; excludes `retrievedAt`. */
  readonly id: SourceId
  /** Source kind. */
  readonly kind: SourceKind
  /** URL, DOI, arXiv id, file path, Session event reference, {@link RunId}, or dataset reference, by `kind`. */
  readonly locator: string
  /** SHA-256 of the cited content. */
  readonly contentHash: ContentHash
  /** Epoch milliseconds when the content was retrieved. */
  readonly retrievedAt: number
  /** Quoted passage that supports the claim. */
  readonly excerpt?: string | undefined
  /** One-based page of the passage. */
  readonly page?: number | undefined
  /** Section of the passage. */
  readonly section?: string | undefined
  /** Figure or table label of the passage. */
  readonly figure?: string | undefined
}

/**
 * One stored experiment run. Fields arrive as the run progresses; a run backs a `result` claim
 * only when {@link missingRunFields} reports none.
 */
export interface EvidenceRunRecord {
  /** Minted run id. */
  readonly id: RunId
  /** Code commit the run executed. */
  readonly commit?: string | undefined
  /** Hash of uncommitted changes applied on top of `commit`; optional even for complete runs. */
  readonly patchHash?: ContentHash | undefined
  /** Digest of the environment image, as `sha256:<hex>`. */
  readonly imageDigest?: string | undefined
  /** Hash of the dependency lockfile. */
  readonly lockfileHash?: ContentHash | undefined
  /** Random seed, as text. */
  readonly seed?: string | undefined
  /** Command line that produced the metrics, with credential-like values replaced by `[REDACTED]` before storage. */
  readonly command?: string | undefined
  /** Hash of the input dataset. */
  readonly datasetHash?: ContentHash | undefined
  /** Hash of the metrics artifact. */
  readonly metricsHash?: ContentHash | undefined
  /** Epoch milliseconds when the run started. */
  readonly startedAt?: number | undefined
  /** Epoch milliseconds when the run ended. */
  readonly endedAt?: number | undefined
}

/** A run with every tuple field present. */
export type Run = EvidenceRunRecord & { readonly [K in RunTupleField]-?: NonNullable<EvidenceRunRecord[K]> }

/** One claim-source link. */
export interface ClaimSourceRecord {
  /** Linked claim. */
  readonly claimId: ClaimId
  /** Linked source. */
  readonly sourceId: SourceId
  /** Whether the source supports or contradicts the claim. */
  readonly relation: LinkRelation
  /** Epoch milliseconds when the link was recorded. */
  readonly linkedAt: number
  /** Principal that recorded the link. A repeated link keeps the first recorder. */
  readonly linkedBy: EvidenceActor
}

/** One entry of a claim's status history; every status change appends one and none is rewritten. */
export interface StatusChangeRecord {
  /** Claim whose status changed. */
  readonly claimId: ClaimId
  /** Zero-based position in the claim's history; index 0 is the initial status. */
  readonly index: number
  /** Status after the change. */
  readonly status: ClaimStatus
  /** Status before the change; absent for the initial entry. */
  readonly previousStatus?: ClaimStatus | undefined
  /** Verifier that decided this change, when one did. */
  readonly verifier?: string | undefined
  /** Confidence after the change, in `[0, 1]`. */
  readonly confidence: number
  /** Principal that made the change. */
  readonly changedBy: EvidenceActor
  /** Epoch milliseconds of the change. */
  readonly changedAt: number
  /** Short reason, such as the retraction reason or a verification summary. */
  readonly note?: string | undefined
}

/** Input of {@link EvidenceService.addSource}. */
export interface SourceInput {
  /** Source kind. */
  readonly kind: SourceKind
  /** Locator; for `experiment-run` the id of a recorded run. */
  readonly locator: string
  /** SHA-256 of the cited content. */
  readonly contentHash: ContentHash
  /** Epoch milliseconds of retrieval; defaults to the service clock. */
  readonly retrievedAt?: number | undefined
  /** Quoted passage. */
  readonly excerpt?: string | undefined
  /** One-based page. */
  readonly page?: number | undefined
  /** Section name. */
  readonly section?: string | undefined
  /** Figure or table label. */
  readonly figure?: string | undefined
}

/** Input of {@link EvidenceService.recordRun} and {@link EvidenceService.updateRun}: any tuple fields known so far. */
export type RunInput = Omit<EvidenceRunRecord, 'id'>

/** One source cited by a new claim. */
export interface ClaimSourceInput {
  /** Source to cite. */
  readonly sourceId: SourceId
  /** Defaults to `supports`. */
  readonly relation?: LinkRelation | undefined
}

/** Input of {@link EvidenceService.addClaim}. */
export interface ClaimInput {
  /** Claim text; trimmed before addressing. */
  readonly text: string
  /** Claim kind. */
  readonly kind: ClaimKind
  /** Confidence in `[0, 1]`. */
  readonly confidence: number
  /** Principal recording the claim. */
  readonly createdBy: EvidenceActor
  /** Session whose log holds the producing event. */
  readonly session: SessionId
  /** Sequence number of the producing event. */
  readonly seq: number
  /** Initial status; defaults to `unverified`. */
  readonly status?: ClaimStatus | undefined
  /** Verifier that set the initial status. */
  readonly verifier?: string | undefined
  /** Sources cited at creation; a `result` claim needs a supporting run source here. */
  readonly sources?: readonly ClaimSourceInput[] | undefined
}

/** Fields {@link EvidenceService.setStatus} records along with the status. */
export interface StatusUpdate {
  /** Principal making the change. */
  readonly actor: EvidenceActor
  /** Verifier that decided the new status. */
  readonly verifier?: string | undefined
  /** New confidence in `[0, 1]`. */
  readonly confidence?: number | undefined
  /** Short reason kept in the status history. */
  readonly note?: string | undefined
  /**
   * When `true`, atomically refuse the write with `EVIDENCE_VERIFY_RETRACTED` if the claim's current stored
   * status is `retracted`, preventing an in-flight verification from overwriting a concurrent retraction.
   */
  readonly refuseRetracted?: boolean | undefined
}

/** Input of {@link EvidenceService.linkSource}. */
export interface LinkInput {
  /** Claim to extend. */
  readonly claimId: ClaimId
  /** Source to cite. */
  readonly sourceId: SourceId
  /** Defaults to `supports`. */
  readonly relation?: LinkRelation | undefined
  /** Principal recording the link. */
  readonly actor: EvidenceActor
}

/** Filter of {@link EvidenceService.listClaims}; every present field must match. */
export interface ClaimFilter {
  /** Claim kind. */
  readonly kind?: ClaimKind | undefined
  /** Claim status. */
  readonly status?: ClaimStatus | undefined
  /** Producing Session. */
  readonly session?: SessionId | undefined
}

/** Subset of the ledger an export covers. */
export interface ExportScope {
  /** Claims to export with their sources and runs; omitted exports the whole ledger. */
  readonly claimIds?: readonly ClaimId[] | undefined
}

/** JSON-LD node object. */
export interface JsonLdNode {
  readonly [key: string]: JsonLdValue
}

/** JSON value allowed in JSON-LD output. */
export type JsonLdValue = string | number | boolean | null | readonly JsonLdValue[] | JsonLdNode

/** PROV-O document in JSON-LD with an inline context. */
export interface ProvJsonLdDocument extends JsonLdNode {
  /** Inline term definitions; no remote context is referenced. */
  readonly '@context': JsonLdNode
  /** Entities, activities, and agents. */
  readonly '@graph': readonly JsonLdNode[]
}

/** Input of {@link EvidenceService.exportRoCrate}. */
export interface RoCrateOptions extends ExportScope {
  /** Name of the root dataset. */
  readonly name: string
  /** Description of the root dataset. */
  readonly description: string
  /** License of the crate. */
  readonly license: {
    /** License IRI, for example an SPDX or Creative Commons URL. */
    readonly id: string
    /** Human-readable license name. */
    readonly name: string
  }
}

/** RO-Crate 1.2 metadata document (`ro-crate-metadata.json`). */
export interface RoCrateDocument extends JsonLdNode {
  /** The RO-Crate 1.2 context URL. */
  readonly '@context': string
  /** Metadata descriptor, root dataset, and contextual entities. */
  readonly '@graph': readonly JsonLdNode[]
}

/** CSL JSON item. */
export interface CslItem {
  readonly [key: string]: string | { readonly 'date-parts': readonly (readonly number[])[] }
}

/** The `ctx.evidence` claim ledger. */
export interface EvidenceService {
  /**
   * Record a source, or return the stored one with the same content address.
   * @param input - source fields.
   * @returns the stored source.
   * @throws EvidenceError `EVIDENCE_INPUT_INVALID` for malformed fields, `EVIDENCE_RUN_NOT_FOUND` when an
   * `experiment-run` locator names no run, or `EVIDENCE_CLOSED`.
   */
  addSource(input: SourceInput): Promise<SourceRecord>

  /**
   * Record a run with the tuple fields known so far.
   * @param input - tuple fields; any may be absent.
   * @returns the stored run with its minted id.
   * @throws EvidenceError `EVIDENCE_INPUT_INVALID` or `EVIDENCE_CLOSED`.
   */
  recordRun(input: RunInput): Promise<EvidenceRunRecord>

  /**
   * Fill tuple fields that a run does not hold yet.
   * @param id - run to extend.
   * @param input - fields to set; a field already holding a different value is refused.
   * @returns the stored run.
   * @throws EvidenceError `EVIDENCE_RUN_NOT_FOUND`, `EVIDENCE_RUN_FIELD_SET`, `EVIDENCE_INPUT_INVALID`, or `EVIDENCE_CLOSED`.
   */
  updateRun(id: RunId, input: RunInput): Promise<EvidenceRunRecord>

  /**
   * Record a claim with its sources, or return the stored claim with the same kind and text after adding the new links.
   * Everything commits in one transaction.
   * @param input - claim fields and cited sources.
   * @returns the stored claim.
   * @throws EvidenceError `EVIDENCE_RUN_SOURCE_REQUIRED` when a `result` claim cites no supporting run source,
   * `EVIDENCE_RUN_TUPLE_INCOMPLETE` when any cited supporting run of a `result` claim lacks tuple fields (also
   * when the claim is already stored), `EVIDENCE_SOURCE_NOT_FOUND`, `EVIDENCE_RUN_NOT_FOUND` when a stored
   * run source names a missing run, `EVIDENCE_INPUT_INVALID` (including a blank `verifier`, creator id, or
   * `session`), or `EVIDENCE_CLOSED`.
   */
  addClaim(input: ClaimInput): Promise<ClaimRecord>

  /**
   * Link a source to a claim; repeating a link changes nothing and keeps the first recorder. A `supports` link
   * from an incomplete `experiment-run` source to a `result` claim is refused.
   * @param input - claim, source, relation, and the principal recording the link.
   * @returns the stored link.
   * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND`, `EVIDENCE_SOURCE_NOT_FOUND`, `EVIDENCE_RUN_TUPLE_INCOMPLETE`
   * for an incomplete supporting run of a `result` claim, `EVIDENCE_RUN_NOT_FOUND` when the run row is missing,
   * `EVIDENCE_INPUT_INVALID` (including a blank actor id), or `EVIDENCE_CLOSED`.
   */
  linkSource(input: LinkInput): Promise<ClaimSourceRecord>

  /**
   * Change a claim's status, for example to `contradicted` or `retracted`, and append the change to the
   * claim's status history. Retraction is a status; the claim and its links stay.
   * @param claimId - claim to update.
   * @param status - new status.
   * @param update - principal, verifier, confidence, and note recorded with the change.
   * @returns the stored claim.
   * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND`, `EVIDENCE_INPUT_INVALID` (including a blank `verifier`
   * or actor id), or `EVIDENCE_CLOSED`.
   */
  setStatus(claimId: ClaimId, status: ClaimStatus, update: StatusUpdate): Promise<ClaimRecord>

  /**
   * Read one claim.
   * @param id - claim id.
   * @returns the claim, or `undefined` when absent.
   */
  getClaim(id: ClaimId): ClaimRecord | undefined

  /**
   * Read one source.
   * @param id - source id.
   * @returns the source, or `undefined` when absent.
   */
  getSource(id: SourceId): SourceRecord | undefined

  /**
   * Read one run.
   * @param id - run id.
   * @returns the run, or `undefined` when absent.
   */
  getRun(id: RunId): EvidenceRunRecord | undefined

  /**
   * List claims in creation order.
   * @param filter - optional kind, status, and Session filter.
   * @returns matching claims.
   */
  listClaims(filter?: ClaimFilter): readonly ClaimRecord[]

  /**
   * List the links of one claim.
   * @param claimId - claim id.
   * @returns the claim's links in recording order.
   */
  linksOf(claimId: ClaimId): readonly ClaimSourceRecord[]

  /**
   * List a claim's status changes, oldest first.
   * @param claimId - claim id.
   * @returns the status history; empty for an unknown claim.
   */
  statusHistory(claimId: ClaimId): readonly StatusChangeRecord[]

  /**
   * Export claims, sources, and runs as PROV-O JSON-LD.
   * @param scope - optional claim subset.
   * @returns a JSON-LD document that carries its own context.
   * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND` when a scoped claim is absent, `EVIDENCE_SOURCE_NOT_FOUND`
   * or `EVIDENCE_RUN_NOT_FOUND` when a stored link or run source names a missing row, or `EVIDENCE_CLOSED`.
   */
  exportProvJsonLd(scope?: ExportScope): ProvJsonLdDocument

  /**
   * Export claims, sources, and runs as an RO-Crate 1.2 metadata document.
   * @param options - crate name, description, license, and optional claim subset.
   * @returns the `ro-crate-metadata.json` content, dated by the service clock.
   * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND`, `EVIDENCE_INPUT_INVALID`, `EVIDENCE_SOURCE_NOT_FOUND`
   * or `EVIDENCE_RUN_NOT_FOUND` when a stored row is missing, or `EVIDENCE_CLOSED`.
   */
  exportRoCrate(options: RoCrateOptions): RoCrateDocument

  /**
   * Export bibliographic sources (`doi`, `arxiv`, `url`, `dataset`) as BibTeX.
   * @param scope - optional claim subset.
   * @returns BibTeX text, one entry per source, in source id order.
   * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND` when a scoped claim is absent, `EVIDENCE_SOURCE_NOT_FOUND`
   * when a stored link names a missing source, or `EVIDENCE_CLOSED`.
   */
  exportBibTeX(scope?: ExportScope): string

  /**
   * Export bibliographic sources as CSL JSON items.
   * @param scope - optional claim subset.
   * @returns CSL JSON items, one per source, in source id order.
   * @throws EvidenceError `EVIDENCE_CLAIM_NOT_FOUND` when a scoped claim is absent, `EVIDENCE_SOURCE_NOT_FOUND`
   * when a stored link names a missing source, or `EVIDENCE_CLOSED`.
   */
  exportCslJson(scope?: ExportScope): readonly CslItem[]
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Claim ledger of content-addressed claims and sources, runs, and evidence exports. */
    evidence: EvidenceService
  }
}
