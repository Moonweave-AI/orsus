/** Durable file deliveries produced by the present tool. */
import type { ToolCallId } from '@moonweaveai/cantilune-llm/brand'

/** A declared filesystem file whose current contents remain at its source path. */
export interface PresentedFile {
  /** Original absolute path or path relative to the Session working directory. */
  path: string
  /** Optional description supplied by the model. */
  description?: string
}

/** One source cited by a presented claim. */
export interface PresentedClaimSource {
  /** Source kind, such as `url` or `experiment-run`. */
  kind: string
  /** Where the source is: a URL, DOI, file path, or run id. */
  locator: string
  /** Whether the source `supports` or `contradicts` the claim. */
  relation: string
  /** One-based page of the passage, when recorded. */
  page?: number
  /** Section of the passage, when recorded. */
  section?: string
  /** Figure or table label of the passage, when recorded. */
  figure?: string
}

/** One ledger claim shown with a presented report. */
export interface PresentedClaim {
  /** Claim id. */
  id: string
  /** Claim text. */
  text: string
  /** Verification status. */
  status: string
  /** Sources the claim cites, in recording order. */
  sources: PresentedClaimSource[]
}

/** Describes ledger claims for `present`; provided by the evidence ledger when it is mounted. */
export interface ClaimReports {
  /**
   * Describe claims for display with a delivery.
   * @param claimIds - ids of the claims the delivered files report.
   * @returns one entry per id, in order.
   * @throws Error when an id names no claim.
   */
  describe(claimIds: readonly string[]): readonly PresentedClaim[]
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Claim descriptions that `present` shows next to a report; absent without the evidence ledger. */
    claimReports: ClaimReports
  }
}

declare module '@moonweaveai/cantilune-session/types' {
  interface SessionEventMap {
    /** Declared filesystem files from a successful final present result, including nested calls. */
    'deliverables/presented': { turn: number; callId: ToolCallId; files: PresentedFile[] }
  }
}
