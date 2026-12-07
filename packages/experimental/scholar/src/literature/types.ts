/**
 * Records, ports, and the `ctx.literature` service interface of the literature funnel. Types only.
 * @module @moonweaveai/cantilune-experimental-scholar/literature/types
 */

import type { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { ClaimId } from '@moonweaveai/cantilune-experimental-evidence'
import type { NotificationId, NotificationOutcome } from '@moonweaveai/cantilune-experimental-intervention'
import type { SessionId } from '@moonweaveai/cantilune-session'
import type { CampaignRef, LiteratureWatchId, PaperKey } from './ids.ts'

/** What one watch polls. */
export type WatchSpec =
  | {
    /** New submissions in arXiv categories, optionally narrowed by a query. */
    readonly kind: 'arxiv'
    /** Categories such as `cs.LG`; at least one. */
    readonly categories: readonly string[]
    /** Free-text query added to the category filter. */
    readonly query?: string | undefined
  }
  | {
    /** Notes of one OpenReview venue. */
    readonly kind: 'openreview'
    /** Venue id such as `ICLR.cc/2025/Conference`. */
    readonly venueId: string
  }
  | {
    /** New papers of a Semantic Scholar author. */
    readonly kind: 'author'
    /** Semantic Scholar author id. */
    readonly authorId: string
  }
  | {
    /** Papers that cite one Semantic Scholar paper. */
    readonly kind: 'citations'
    /** Semantic Scholar paper id. */
    readonly paperId: string
  }
  | {
    /** Hugging Face daily papers. */
    readonly kind: 'daily-papers'
  }
  | {
    /** A subscription of the feed collector, such as a blog or an X timeline. */
    readonly kind: 'feed'
    /** Catalog source id. */
    readonly source: string
    /** Flow `F1` to `F6`. */
    readonly flow: string
    /** Selected resource such as a feed URL. */
    readonly resource?: string | undefined
  }

/** A watch before the service derives its id and times. */
export interface WatchRequest {
  /** Resident that owns the watch. */
  readonly resident: ResidentId
  /** Campaign that asked for the watch; absent for a watch scored against every active campaign. */
  readonly campaign?: CampaignRef | undefined
  /** What to poll. */
  readonly spec: WatchSpec
}

/** Why the last poll of a watch failed. */
export interface WatchFailure {
  /** Stable code of the failure. */
  readonly code: string
  /** Epoch milliseconds of the failed poll. */
  readonly at: number
}

/** One row of the `watches` table. */
export interface WatchRecord {
  /** Content-derived id. */
  readonly id: LiteratureWatchId
  /** Owning resident. */
  readonly resident: ResidentId
  /** Requesting campaign, when one asked. */
  readonly campaign?: CampaignRef | undefined
  /** What the watch polls. */
  readonly spec: WatchSpec
  /** Epoch milliseconds the watch was added. */
  readonly createdAt: number
  /** Epoch milliseconds of the last successful poll. */
  readonly lastPolledAt?: number | undefined
  /** Failure of the latest poll; cleared by a successful poll. */
  readonly lastFailure?: WatchFailure | undefined
}

/** A paper as any source or feed reports it, before scoring. */
export interface Candidate {
  /** Identity inside the resident. */
  readonly key: PaperKey
  /** Source that reported the paper: a scholar source name or `feed`. */
  readonly origin: string
  /** Identifier inside `origin`. */
  readonly id: string
  /** Title. */
  readonly title: string
  /** Authors in order. */
  readonly authors: readonly string[]
  /** Abstract or feed summary. */
  readonly abstract?: string | undefined
  /** Landing page. */
  readonly url?: string | undefined
  /** Lowercase DOI. */
  readonly doi?: string | undefined
  /** arXiv identifier without a version. */
  readonly arxivId?: string | undefined
  /** PubMed identifier. */
  readonly pmid?: string | undefined
  /** PubMed Central identifier such as `PMC5523008`. */
  readonly pmcid?: string | undefined
  /** Venue name. */
  readonly venue?: string | undefined
  /** Publication date as the source gives it. */
  readonly publishedAt?: string | undefined
  /** Free full-text location the source reports. */
  readonly openAccessUrl?: string | undefined
}

/**
 * What the funnel did with a scored paper: `notified` went to the intervention service, `digest` waits for `takeDigest`,
 * `digested` was handed out by it, and `ignored` scored below the digest floor.
 */
export type TriageState = 'notified' | 'digest' | 'digested' | 'ignored'

/** Result of indexing a paper. */
export type IndexState =
  | {
    readonly state: 'indexed'
    /** Id of the Space database row. */
    readonly rowId: string
    /** Which extraction route produced the text. */
    readonly route: ExtractionRoute
    /** Ids of the claims recorded in the evidence ledger. */
    readonly claims: readonly ClaimId[]
    /** Epoch milliseconds of indexing. */
    readonly at: number
  }
  | {
    readonly state: 'failed'
    /** Stable code of the failure. */
    readonly code: string
    /** Epoch milliseconds of the failed attempt. */
    readonly at: number
  }

/** One row of the `papers` table. */
export interface PaperRecord {
  /** Paper identity. */
  readonly key: PaperKey
  /** Owning resident. */
  readonly resident: ResidentId
  /** Watch that first reported the paper. */
  readonly watch: LiteratureWatchId
  /** The reported paper. */
  readonly candidate: Candidate
  /** Relevance in `[0, 1]`. */
  readonly score: number
  /** Names of the campaigns and interests that matched, with the matched words. */
  readonly matches: readonly string[]
  /** One-paragraph takeaway stated with the reason the paper matters. */
  readonly takeaway: string
  /** How the paper was triaged. */
  readonly triage: TriageState
  /** Epoch milliseconds the paper was first seen. */
  readonly firstSeenAt: number
  /** Notification the intervention service decided, for a `notified` paper. */
  readonly notification?: { readonly id: NotificationId; readonly outcome: NotificationOutcome } | undefined
  /** Epoch milliseconds `takeDigest` handed the paper out. */
  readonly digestedAt?: number | undefined
  /** Outcome of the latest indexing attempt. */
  readonly index?: IndexState | undefined
}

/** Route that supplied a paper's full text, in the order the funnel prefers them. */
export type ExtractionRoute = 'arxiv-source' | 'unpaywall' | 'europe-pmc' | 'zotero'

/** One section of an extracted paper. */
export interface ExtractedSection {
  /** Section title. */
  readonly title: string
  /** One-based page of the section's start; absent for TeX and JATS sources, which have no pages. */
  readonly page?: number | undefined
  /** Section text with inline math left as written. */
  readonly text: string
}

/** One figure or table with its caption. */
export interface ExtractedFloat {
  /** Label such as `Figure 2` or `Table 1`. */
  readonly label: string
  /** Caption text. */
  readonly caption: string
  /** One-based page; absent when the source has none. */
  readonly page?: number | undefined
}

/** Structured full text of one paper, from any route. */
export interface ExtractedPaper {
  /** Format the text came from. */
  readonly format: 'tex' | 'jats' | 'pdf'
  /** Abstract as the full text states it. */
  readonly abstract?: string | undefined
  /** Sections in reading order. */
  readonly sections: readonly ExtractedSection[]
  /** Display equations as TeX source. */
  readonly equations: readonly string[]
  /** Figures and tables. */
  readonly floats: readonly ExtractedFloat[]
  /** SHA-256 of the fetched bytes or text. */
  readonly contentHash: string
}

/** Where a located claim comes from inside a paper. */
export interface ClaimLocator {
  /** One-based page. */
  readonly page?: number | undefined
  /** Section title. */
  readonly section?: string | undefined
  /** Figure or table label. */
  readonly figure?: string | undefined
}

/** One empirical claim with its locator. */
export interface LocatedClaim {
  /** Claim text, one sentence. */
  readonly text: string
  /** Where the sentence stands. */
  readonly locator: ClaimLocator
}

/** Fields the Space literature database stores per paper, besides title and links. */
export interface PaperAnalysis {
  /** The problem the paper addresses. */
  readonly problem: string
  /** The core idea. */
  readonly coreIdea: string
  /** Key equations as TeX. */
  readonly keyEquations: readonly string[]
  /** Datasets and benchmarks. */
  readonly datasets: readonly string[]
  /** Baselines the paper compares with. */
  readonly baselines: readonly string[]
  /** Headline numbers as sentences. */
  readonly headlineNumbers: readonly string[]
  /** Limitations the paper states. */
  readonly limitations: readonly string[]
  /** Code repository URL, when the text names one. */
  readonly codeUrl?: string | undefined
  /** Figure and table labels with captions, as attachment references. */
  readonly figures: readonly string[]
  /** Empirical claims with locators. */
  readonly claims: readonly LocatedClaim[]
}

/** Reads the structured text of a PDF; the S2-10 document parser servers back the production implementation. */
export interface PdfExtractor {
  /**
   * Fetch and parse one PDF.
   * @param request - the PDF location and the route that found it.
   * @param signal - aborts the work.
   * @returns the structured text.
   * @throws {LiteratureError} `LITERATURE_FETCH_FAILED` or `LITERATURE_EXTRACTOR_UNAVAILABLE` when the PDF cannot be read.
   */
  extract(request: { readonly url: string; readonly route: ExtractionRoute }, signal: AbortSignal): Promise<ExtractedPaper>
}

/** Derives the database fields and located claims from extracted text. */
export interface PaperAnalyzer {
  /**
   * Analyze one paper.
   * @param paper - the extracted text.
   * @param candidate - the reported paper, for its title and abstract.
   * @returns the database fields and claims.
   */
  analyze(paper: ExtractedPaper, candidate: Candidate): PaperAnalysis
}

/** An active campaign as the funnel scores against it. */
export interface CampaignInterest {
  /** Campaign id. */
  readonly id: CampaignRef
  /** Campaign title. */
  readonly title: string
  /** Search keywords of the campaign. */
  readonly keywords: readonly string[]
}

/** Lists the campaigns that currently direct a resident's work. */
export interface CampaignInterestSource {
  /** Stable source name for failure reports. */
  readonly name: string
  /**
   * List the active campaigns of a resident.
   * @param resident - resident whose campaigns are asked for.
   * @returns the active campaigns; empty when none runs.
   */
  active(resident: ResidentId): readonly CampaignInterest[] | Promise<readonly CampaignInterest[]>
}

/** Names the Session whose log the funnel's claims cite. */
export interface ClaimOriginSource {
  /**
   * Find the Session and event sequence that produced a resident's claims.
   * @param resident - resident that owns the funnel run.
   * @returns the origin, or `undefined` when the resident has no Session to cite.
   */
  origin(resident: ResidentId): { readonly session: SessionId; readonly seq: number } | undefined
}

/** Outcome of one poll of a resident's watches. */
export interface PollReport {
  /** Watches that were due and polled. */
  readonly polled: number
  /** Papers not seen before. */
  readonly fresh: number
  /** Papers above the threshold that were sent to the intervention service. */
  readonly notified: number
  /** Papers kept for the digest. */
  readonly digest: number
  /** Papers indexed during the poll. */
  readonly indexed: number
  /** Watches whose poll failed, and the stable code of each failure. */
  readonly failures: readonly { readonly watch: LiteratureWatchId; readonly code: string }[]
  /** Papers whose notification or indexing failed, the stage, and the stable code of each failure. */
  readonly paperFailures: readonly { readonly paper: PaperKey; readonly stage: 'notify' | 'index'; readonly code: string }[]
}

/** Which papers {@link LiteratureService.papers} lists. */
export interface PaperFilter {
  /** Only papers with this triage state. */
  readonly triage?: TriageState | undefined
  /** Most papers to return; defaults to 50. */
  readonly limit?: number | undefined
}

/** The `ctx.literature` service. */
export interface LiteratureService {
  /**
   * Add a watch, or return the stored one with the same content.
   * @param request - resident, optional campaign, and what to poll.
   * @returns the stored watch.
   * @throws {LiteratureError} `LITERATURE_INPUT_INVALID` for a malformed spec or a resident over the watch limit.
   */
  addWatch(request: WatchRequest): Promise<WatchRecord>
  /**
   * Remove a watch; papers it found stay.
   * @param resident - owning resident.
   * @param id - watch id.
   * @returns after the watch is gone.
   * @throws {LiteratureError} `LITERATURE_WATCH_NOT_FOUND` when no such watch exists.
   */
  removeWatch(resident: ResidentId, id: LiteratureWatchId): Promise<void>
  /**
   * List a resident's watches.
   * @param resident - owning resident.
   * @returns the watches ordered by creation time.
   */
  watches(resident: ResidentId): readonly WatchRecord[]
  /**
   * Poll the due watches, score new papers, notify above the threshold, keep the rest for the digest, and index notified papers.
   * A failing watch or paper is reported in the result and never hides the others.
   * @param resident - resident to poll for.
   * @param signal - aborts the poll.
   * @returns what the poll did.
   * @throws {LiteratureError} `LITERATURE_CLOSED` after disposal.
   */
  poll(resident: ResidentId, signal?: AbortSignal): Promise<PollReport>
  /**
   * List the papers waiting for a digest, best first.
   * @param resident - owning resident.
   * @returns papers with triage `digest`, ordered by score then recency.
   */
  digest(resident: ResidentId): readonly PaperRecord[]
  /**
   * Hand out the best waiting papers and mark them `digested`.
   * @param resident - owning resident.
   * @returns the handed-out papers, best first; empty when fewer than `digestMinPapers` wait or the digest interval has not passed.
   */
  takeDigest(resident: ResidentId): Promise<readonly PaperRecord[]>
  /**
   * List stored papers.
   * @param resident - owning resident.
   * @param filter - triage state and limit.
   * @returns papers, newest first.
   */
  papers(resident: ResidentId, filter?: PaperFilter): readonly PaperRecord[]
  /**
   * Extract one paper, write its Space database row, and record its located claims in the evidence ledger.
   * Indexing a paper again updates nothing and returns the stored result.
   * @param resident - owning resident.
   * @param key - paper key.
   * @param signal - aborts the indexing.
   * @returns the stored index state.
   * @throws {LiteratureError} `LITERATURE_PAPER_NOT_FOUND`, `LITERATURE_NO_FULL_TEXT`,
   * `LITERATURE_CLAIM_ORIGIN_UNAVAILABLE`, `LITERATURE_DATABASE_FAILED`, or `LITERATURE_CLOSED`.
   */
  index(resident: ResidentId, key: PaperKey, signal?: AbortSignal): Promise<IndexState>
  /**
   * Add a source of active campaigns. An effect: pass the disposer to `ctx.effect`.
   * @param source - the campaign source.
   * @returns a disposer that removes the source.
   */
  registerCampaigns(source: CampaignInterestSource): () => void
}
