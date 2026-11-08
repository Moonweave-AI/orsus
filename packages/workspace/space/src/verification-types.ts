/** Browser-safe verification allocation and permission-filtered history types. */
import type { VerificationTargetId, VerificationCaseId, VerificationCaseSpec } from './verification-records.ts'

/** One authorized, idempotent allocation; report attempts retain this fixed input specification. */
export interface EnsureVerificationCase {
  readonly projectId: string
  readonly milestoneId: string | null
  readonly projectRunId: string
  readonly actorId: string
  readonly requestId: string
  readonly title: string
  readonly spec: VerificationCaseSpec
  readonly maxAttempts: number
  /** Explicit project admission may resume a known cancelled case with its remaining budget. */
  readonly resumeCancelled?: boolean
  /** Set only after independently proving the historical review's authority and procedure match this policy. */
  readonly allowLegacyReuse?: boolean
}

/** Authorized target projection; historical case bodies are fetched separately. */
export interface VerificationTargetView {
  readonly id: VerificationTargetId
  readonly projectId: string
  readonly kind: 'milestone' | 'delivery'
  readonly milestoneId: string | null
  readonly pageId: string
  readonly title: string
  readonly currentCaseId: VerificationCaseId | null
  readonly currentCase: {
    readonly id: VerificationCaseId
    readonly state: 'unverified' | 'approved' | 'blocked'
    readonly historicallyApproved: boolean
    readonly planVersion: number
    readonly decisionId: string | null
    readonly reportRefs: readonly { readonly pageId: string; readonly revisionId: string }[] } | null
}

/** A bounded page of permission-filtered case records and immutable report references. */
export interface VerificationHistory {
  readonly items: readonly {
    readonly id: VerificationCaseId
    readonly planVersion: number
    readonly taskId: string
    readonly legacy: boolean
    readonly createdAt: string
    readonly decisionId: string | null
    readonly reportRefs: readonly { readonly pageId: string; readonly revisionId: string }[] }[]
  readonly nextCursor: string | null
}

/** Proven legacy task ownership retained without changing requirements or decisions. */
export interface LegacyVerificationMapping {
  readonly projectId: string
  readonly milestoneId: string | null
  readonly projectRunId: string
  readonly taskId: string
  readonly planVersion: number
  readonly maxAttempts: number
  readonly actorId: string
  readonly state: 'active' | 'cancelled' | 'completed'
}

/** Trusted producer request sharing a case's cumulative budget. */
export interface VerificationProducerAdmission {
  readonly projectRunId: string
  readonly taskId: string
  readonly actorId: string
  readonly requestId: string
}
