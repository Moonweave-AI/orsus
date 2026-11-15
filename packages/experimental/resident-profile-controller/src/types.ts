/**
 * Wire types and error mappings for resident profile controller RPCs.
 * @module @moonweaveai/dsh-experimental-resident-profile-controller/types
 */

import type { Branded, BrandedNumber } from '@moonweaveai/dsh-brand'
import type { Trust } from '@moonweaveai/dsh-experimental-memory'
import type {
  Charter,
  CharterPatch,
  ResidentState,
  ResidentThreadRecord,
  TriggerSpec,
} from '@moonweaveai/dsh-experimental-resident/types'

/**
 * Wire form of a domain value: branded strings and numbers become plain primitives and literal unions stay.
 * A {@link TriggerSpec} keeps its named JSON type. Typert Remote payloads cannot carry symbol-keyed brands.
 */
export type Unbranded<T> = T extends Branded<string>
  ? string
  : T extends BrandedNumber<string>
    ? number
    : T extends readonly (infer Item)[]
      ? readonly Unbranded<Item>[]
      : T extends TriggerSpec
        ? T
        : T extends object
          ? { readonly [Key in keyof T]: Unbranded<T[Key]> }
          : T

/** Request payload to read a resident's profile and active duties. */
export interface GetProfileRequest {
  /** The resident to inspect. */
  readonly residentId: string
}

/** Complete projection of a resident's charter, status, and active threads. */
export interface ResidentProfileView {
  /** The resident identity. */
  readonly residentId: string
  /** Human-readable resident name. */
  readonly name: string
  /** Current lifecycle state. */
  readonly state: ResidentState
  /** Currently applied charter revision number. */
  readonly revision: number
  /** Applied charter definition. */
  readonly charter: Unbranded<Charter>
  /** Effective duty specifications. */
  readonly duties: Unbranded<Charter['duties']>
  /** Effective autonomy matrix. */
  readonly autonomy: Unbranded<Charter['autonomy']>
  /** Current thread records for this resident. */
  readonly threads: Unbranded<readonly ResidentThreadRecord[]>
}

/** Request payload to list valid facts for a resident. */
export interface ListFactsRequest {
  /** The resident whose facts to read. */
  readonly residentId: string
  /** Maximum number of facts to return. */
  readonly limit?: number
  /** Fact cursor to paginate after. */
  readonly after?: string
}

/** One current fact of a resident with instants in epoch milliseconds. */
export interface ResidentFactView {
  /** Fact id; the cursor for the next page. */
  readonly id: string
  /** What the fact states. */
  readonly statement: string
  /** Names the statement is about. */
  readonly entities: string[]
  /** Epoch milliseconds from which the fact holds. */
  readonly validFrom: number
  /** Epoch milliseconds from which the fact no longer holds, when a future invalidation is scheduled. */
  readonly invalidAt?: number
  /** Session event the fact was derived from. */
  readonly source: { readonly session: string; readonly seq: number }
  /** Trust level of the fact. */
  readonly trust: Trust
}

/** One page of current facts. */
export interface ResidentFactPage {
  /** Facts in recall list order. */
  readonly items: ResidentFactView[]
  /** The `after` value that continues the list; absent on the last page. */
  readonly next?: string
}

/** Request payload to invalidate a flawed fact. */
export interface CorrectFactRequest {
  /** The resident who owns the fact. */
  readonly residentId: string
  /** The fact to invalidate. */
  readonly factId: string
  /** Reason for the human correction. */
  readonly reason: string
}

/** Result confirming a fact invalidation. */
export interface CorrectFactResult {
  /** Invalidation confirmation marker. */
  readonly ok: true
}

/** Request payload to draft a charter proposal without applying it. */
export interface DraftCharterRequest {
  /** The resident whose charter to draft changes for. */
  readonly residentId: string
  /** Base revision the patch applies over. */
  readonly baseRevision: number
  /** Changes to the resident charter. */
  readonly patch: Unbranded<CharterPatch>
  /** Explanation for the proposed charter revision. */
  readonly reason: string
}

/** Result of drafting a charter revision. */
export interface DraftCharterResult {
  /** Staged charter revision proposal identifier. */
  readonly proposalId: string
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
      readonly residentId: string
    }
    /** The fact was absent, foreign to the resident, or already inactive. */
    'resident-profile/fact-not-found': {
      readonly residentId: string
      readonly factId: string
    }
    /** The charter draft conflicted with the current applied revision. */
    'resident-profile/revision-conflict': {
      readonly residentId: string
      readonly expectedRevision: number
      readonly currentRevision: number
    }
  }
}
