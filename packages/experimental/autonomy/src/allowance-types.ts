/**
 * Service Definition of `ctx.autonomyAllowances`: stored, revocable approvals that cover later calls of one tool
 * for one resident, and the vocabulary of the decision scope a human picks when approving.
 * @module @moonweaveai/orsus-experimental-autonomy/allowance-types
 */

import type { Branded } from '@moonweaveai/orsus-brand'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type { ActionClass, PrincipalId, ResidentId } from '@moonweaveai/orsus-experimental-resident/types'

/** Lifetimes of a stored allowance: one call, the rest of one Session, one hour, or always. */
export const ALLOWANCE_SCOPES = ['once', 'session', 'hour', 'always'] as const

/** Lifetime of a stored allowance. `once` covers one call, `session` one Session, `hour` one hour, `always` indefinitely until revoked. */
export type AllowanceScope = (typeof ALLOWANCE_SCOPES)[number]

/** What a human chooses when approving: one of the four allowance lifetimes (`always` may also update charter permission). */
export type ApprovalScope = AllowanceScope

/** Length of an `hour` allowance, in milliseconds. Part of the scope's definition, not a deployment setting. */
export const HOUR_ALLOWANCE_MS = 3_600_000

/** Lifetime of a consumable `once` allowance credit (10 minutes), in milliseconds. */
export const ONCE_ALLOWANCE_MS = 600_000

/** Lifetime of a persistent `always` allowance (100 years), in milliseconds. */
export const ALWAYS_ALLOWANCE_MS = 100 * 365 * 86_400_000

/** Id of one stored allowance. */
export type AllowanceId = Branded<'AutonomyAllowanceId'>

/**
 * Brand an allowance id.
 * @param value - id string minted by the allowance store.
 * @returns the same string with its compile-time brand.
 */
export function AllowanceId(value: string): AllowanceId {
  return value as AllowanceId
}

/** Which calls of the allowance's tool it covers. */
export type AllowanceMatcher =
  /** Every call of the tool. */
  | { readonly kind: 'any' }
  /** Only calls whose arguments serialize to text with this SHA-256 (lowercase hex). */
  | { readonly kind: 'arguments'; readonly sha256: string }
  /** Calls whose top-level string argument `field` equals `value`, for tools that take an `operation` argument. */
  | { readonly kind: 'operation'; readonly field: string; readonly value: string }
  /** Calls similar to the approved one, of any tool: each key of the call must be covered (see `similarScopeOf`). */
  | { readonly kind: 'similar'; readonly keys: readonly string[] }

/** Why an allowance stopped covering calls, in the order the store checks them. */
export type AllowanceStatus = 'active' | 'revoked' | 'used' | 'expired'

/** One stored allowance. */
export interface AllowanceRecord {
  /** Store-minted id. */
  readonly id: AllowanceId
  /** Lifetime the grantor chose. */
  readonly scope: AllowanceScope
  /** Resident the allowance covers. */
  readonly residentId: ResidentId
  /** Session the allowance is bound to; present for `session`, and for a `once` approval of a call that named one. */
  readonly sessionId?: SessionId | undefined
  /** Tool the allowance covers, as the model names it. */
  readonly toolName: string
  /** Which calls of the tool it covers. */
  readonly matcher: AllowanceMatcher
  /** Epoch milliseconds when the allowance was stored. */
  readonly createdAt: number
  /** Epoch milliseconds after which the allowance covers nothing. */
  readonly expiresAt: number
  /** Calls the allowance still covers; absent for an unlimited allowance. */
  readonly usesLeft?: number | undefined
  /** Human who granted it; absent when no member could be named. */
  readonly grantedBy?: PrincipalId | undefined
  /** Id of the decision that created it, normally the inbox item id. */
  readonly approvalRef: string
  /** Calls it has covered. */
  readonly uses: number
  /** Epoch milliseconds of the latest covered call. */
  readonly lastUsedAt?: number | undefined
  /** Epoch milliseconds when a member revoked it. */
  readonly revokedAt?: number | undefined
  /** Member who revoked it, or `system` when an agent's retirement revoked it. */
  readonly revokedBy?: PrincipalId | undefined
  /** Epoch milliseconds when the expiry sweep recorded the expiry. */
  readonly expiredAt?: number | undefined
}

/** Input of {@link AutonomyAllowanceService.grant}. */
export interface GrantAllowanceRequest {
  /** Lifetime. */
  readonly scope: AllowanceScope
  /** Resident to cover. */
  readonly residentId: ResidentId
  /** Session to bind; required for `session`, refused for `hour` and `always`. A `once` without it covers one call in any Session. */
  readonly sessionId?: SessionId | undefined
  /** Tool to cover. */
  readonly toolName: string
  /** Calls to cover; every call of the tool when absent. A caller that records an approval passes the operation or arguments approved. */
  readonly matcher?: AllowanceMatcher | undefined
  /**
   * Class of the approved call. A `session` or `hour` allowance for a sensitive call is refused; see
   * {@link isSensitiveCall}. Absent only for a grant that no approval of a tool call stands behind.
   */
  readonly actionClass?: ActionClass | undefined
  /** Human who decided, absent when no member can be named. An agent can never be the grantor. */
  readonly grantedBy?: PrincipalId | undefined
  /** Id of the decision that authorizes the grant. */
  readonly approvalRef: string
}

/** One call an allowance may cover. */
export interface AllowanceCall {
  /** Resident making the call. */
  readonly residentId: ResidentId
  /** Calling Session. */
  readonly sessionId: SessionId
  /** Tool name. */
  readonly toolName: string
  /** Parsed model arguments. */
  readonly arguments: unknown
  /**
   * True for a high-risk call: only a `once` allowance bound to these exact arguments covers it. Saved `session`,
   * `hour`, and `always` allowances stay stored and do not apply.
   */
  readonly oneTimeOnly?: boolean | undefined
}

/** One call that allowances for similar calls may cover. */
export interface SimilarCall {
  /** Resident making the call. */
  readonly residentId: ResidentId
  /** Calling Session. */
  readonly sessionId: SessionId
  /** Keys of the call, from `similarScopeOf`; the resident's allowances must cover each of them. */
  readonly keys: readonly string[]
}

/** Selection of {@link AutonomyAllowanceService.list}. */
export interface AllowanceFilter {
  /** Only this resident's allowances. */
  readonly residentId?: ResidentId | undefined
  /** Also list allowances that no longer cover calls. */
  readonly includeEnded?: boolean | undefined
}

/** A change the allowance store committed, delivered to `autonomy/allowance-changed` listeners. */
export interface AllowanceChange {
  /** `granted`, `used` (one covered call), `revoked`, or `expired`. */
  readonly kind: 'granted' | 'used' | 'revoked' | 'expired'
  /** The record after the change. */
  readonly allowance: AllowanceRecord
}

/**
 * Stored approvals that cover later calls. An allowance never exceeds the resident's autonomy: it replaces only the
 * human approval of a call that reached the approval step, so levels 0 and 1, scope violations, plugin
 * permissions that refuse the call, and persistent caps still apply.
 */
export interface AutonomyAllowanceService {
  /**
   * Store an allowance.
   * @param request - lifetime, resident, tool, and the human decision that authorizes it.
   * @returns the stored record.
   * @throws AllowanceInvalid when the scope and session binding disagree, the resident is missing or archived, the
   *   session is not bound to that resident, or a `session` or `hour` allowance is asked for a sensitive call.
   * @throws AllowanceClosed when the autonomy plugin unloads.
   */
  grant(request: GrantAllowanceRequest): Promise<AllowanceRecord>

  /**
   * Cover one call with the earliest matching active allowance, and record the use.
   * @param call - resident, Session, tool, and arguments of the call.
   * @returns the allowance that covered the call; undefined when none matches.
   * @throws AllowanceClosed when the autonomy plugin unloads.
   */
  use(call: AllowanceCall): Promise<AllowanceRecord | undefined>

  /**
   * Cover one call with allowances given for similar calls, and record the use on the one that covers its first key.
   * @param call - resident, Session, and keys of the call.
   * @returns that allowance; undefined when a key is not covered.
   * @throws AllowanceClosed when the autonomy plugin unloads.
   */
  useSimilar(call: SimilarCall): Promise<AllowanceRecord | undefined>

  /**
   * Revoke one allowance. Repeating the call for a revoked allowance returns it unchanged.
   * @param id - allowance to revoke.
   * @param by - member who revokes.
   * @returns the revoked record.
   * @throws AllowanceNotFound when no allowance has that id.
   * @throws AllowanceClosed when the autonomy plugin unloads.
   */
  revoke(id: AllowanceId, by: PrincipalId): Promise<AllowanceRecord>

  /**
   * Revoke every active allowance of a resident, for example when the agent is retired.
   * @param residentId - resident whose allowances end.
   * @returns the allowances this call revoked; empty when none was active.
   * @throws AllowanceClosed when the autonomy plugin unloads.
   */
  revokeResident(residentId: ResidentId): Promise<readonly AllowanceRecord[]>

  /**
   * Read allowances, newest first.
   * @param filter - resident and ended-allowance selection.
   * @returns the matching records.
   */
  list(filter?: AllowanceFilter): readonly AllowanceRecord[]

  /**
   * Read one allowance.
   * @param id - allowance id.
   * @returns the record, or undefined when none has that id.
   */
  get(id: AllowanceId): AllowanceRecord | undefined

  /**
   * Derive the current status of a record by the store clock.
   * @param record - a stored record.
   * @returns why the allowance does or does not cover calls now.
   */
  statusOf(record: AllowanceRecord): AllowanceStatus

  /**
   * Record expiries that the clock has passed and delete ended records older than the retention period.
   * @returns the allowances this sweep newly marked expired.
   */
  sweep(): Promise<readonly AllowanceRecord[]>
}

/** One allowance as a member sees it. */
export interface AllowanceView extends AllowanceRecord {
  /** Why the allowance does or does not cover calls now. */
  readonly status: AllowanceStatus
  /** Display name of the agent. */
  readonly agentName: string
}

/** Request of `list`. */
export interface ListAllowancesRequest {
  /** Only this agent's allowances. */
  readonly residentId?: string | undefined
  /** Also list allowances that no longer cover calls. */
  readonly includeEnded?: boolean | undefined
}

/** One "from now on" answer, as the list in Settings shows it. */
export interface LastingAnswerView {
  /** Id for `withdrawAnswer`. */
  readonly id: string
  /** Whether it covers one agent or every ordinary Session in one folder. */
  readonly kind: 'agent' | 'folder'
  /** Name of the agent, or path of the folder. */
  readonly place: string
  /** Calls it covers, by language tag. */
  readonly text: Readonly<Record<string, string>>
  /** Epoch milliseconds when a person gave it. */
  readonly createdAt: number
}

/** Request of `withdrawAnswer`. */
export interface WithdrawAnswerRequest {
  /** Kind of the answer, from the list. */
  readonly kind: LastingAnswerView['kind']
  /** Id of the answer, from the list. */
  readonly id: string
}

/** Request of `revoke`. */
export interface RevokeAllowanceRequest {
  /** Allowance to revoke. */
  readonly id: string
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Stored, revocable approvals of resident tool calls. */
    autonomyAllowances: AutonomyAllowanceService
  }

  interface Events {
    /**
     * An allowance was granted, used, revoked, or expired. Observers must not block the store.
     * @param change - the change and the record after it.
     * @mode emit
     */
    'autonomy/allowance-changed'(change: AllowanceChange): void
  }
}

declare module '@moonweaveai/orsus-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The call lacked a valid Space-authenticated Peer. */
    'autonomy-allowance/unauthenticated': { readonly reason: string }
    /** The caller is not an active human owner or administrator of the agent's Space. */
    'autonomy-allowance/forbidden': { readonly reason: string }
    /** No allowance of the caller's Space has that id. */
    'autonomy-allowance/not-found': { readonly id: string }
  }
}
