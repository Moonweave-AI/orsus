/**
 * Wire types and error mappings for resident profile controller RPCs.
 * @module @moonweaveai/dsh-experimental-resident-profile-controller/types
 */

import type { FactId } from '@moonweaveai/dsh-experimental-memory'
import type {
  AutonomyMatrix,
  Charter,
  CharterPatch,
  CharterProposalId,
  DutySpec,
  ResidentId,
  ResidentState,
  ResidentThreadRecord,
} from '@moonweaveai/dsh-experimental-resident'

/** Request payload to read a resident's profile and active duties. */
export interface GetProfileRequest {
  /** The resident to inspect. */
  readonly residentId: ResidentId
  /** Optional actor identifier rejected when forging another identity. */
  readonly actor?: unknown
  /** Optional principal identifier rejected when forging another identity. */
  readonly principal?: unknown
}

/** Complete projection of a resident's charter, status, and active threads. */
export interface ResidentProfileView {
  /** The resident identity. */
  readonly residentId: ResidentId
  /** Human-readable resident name. */
  readonly name: string
  /** Current lifecycle state. */
  readonly state: ResidentState
  /** Currently applied charter revision number. */
  readonly revision: number
  /** Applied charter definition. */
  readonly charter: Charter
  /** Effective duty specifications. */
  readonly duties: readonly DutySpec[]
  /** Effective autonomy matrix. */
  readonly autonomy: AutonomyMatrix
  /** Current thread records for this resident. */
  readonly threads: readonly ResidentThreadRecord[]
}

/** Request payload to list valid facts for a resident. */
export interface ListFactsRequest {
  /** The resident whose facts to read. */
  readonly residentId: ResidentId
  /** Maximum number of facts to return. */
  readonly limit?: number
  /** Fact cursor to paginate after. */
  readonly after?: FactId
  /** Optional actor identifier rejected when forging another identity. */
  readonly actor?: unknown
  /** Optional principal identifier rejected when forging another identity. */
  readonly principal?: unknown
}

/** Request payload to invalidate a flawed fact. */
export interface CorrectFactRequest {
  /** The resident who owns the fact. */
  readonly residentId: ResidentId
  /** The fact to invalidate. */
  readonly factId: FactId
  /** Reason for the human correction. */
  readonly reason: string
  /** Optional actor identifier rejected when forging another identity. */
  readonly actor?: unknown
  /** Optional principal identifier rejected when forging another identity. */
  readonly principal?: unknown
}

/** Result confirming a fact invalidation. */
export interface CorrectFactResult {
  /** Invalidation confirmation marker. */
  readonly ok: true
}

/** Request payload to draft a charter proposal without applying it. */
export interface DraftCharterRequest {
  /** The resident whose charter to draft changes for. */
  readonly residentId: ResidentId
  /** Base revision the patch applies over. */
  readonly baseRevision: number
  /** Changes to the resident charter. */
  readonly patch: CharterPatch
  /** Explanation for the proposed charter revision. */
  readonly reason: string
  /** Optional actor identifier rejected when forging another identity. */
  readonly actor?: unknown
  /** Optional principal identifier rejected when forging another identity. */
  readonly principal?: unknown
}

/** Result of drafting a charter revision. */
export interface DraftCharterResult {
  /** Staged charter revision proposal identifier. */
  readonly proposalId: CharterProposalId
  /** Proposal status. */
  readonly state: 'draft'
}

declare module '@moonweaveai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The call lacked a valid Space-authenticated Peer. */
    'resident-profile/unauthenticated': {
      readonly reason: string
    }
    /** The caller lacks permission or persona Space match. */
    'resident-profile/forbidden': {
      readonly reason: string
    }
    /** The resident was not found. */
    'resident-profile/not-found': {
      readonly residentId: ResidentId
    }
    /** The fact was absent, foreign to the resident, or already inactive. */
    'resident-profile/fact-not-found': {
      readonly residentId: ResidentId
      readonly factId: FactId
    }
    /** The charter draft conflicted with the current applied revision. */
    'resident-profile/revision-conflict': {
      readonly residentId: ResidentId
      readonly expectedRevision: number
      readonly currentRevision: number
    }
  }
}
