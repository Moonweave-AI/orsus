/**
 * Wire-safe approval identifiers and outcome vocabulary, free of
 * cordis/service imports so browser type chains can
 * consume them without loading this package's Context augmentation.
 * @module @moonweaveai/orsus-user-approval/types
 */

import type { Branded } from '@moonweaveai/orsus-brand'
import type { Scoped } from '@moonweaveai/orsus-scope'
import type { Agent } from '@moonweaveai/orsus-agent/types'
import type { ToolCallId } from '@moonweaveai/orsus-llm/brand'
import type { SessionId } from '@moonweaveai/orsus-session/types'

/**
 * Pairs one `approval/asked` audit event with its `approval/decided`.
 * Service-issued (one fresh id per {@link ApprovalService.request} call).
 */
export type ApprovalRequestId = Branded<'ApprovalRequestId'>

/**
 * Brand a string as an {@link ApprovalRequestId}.
 * @param id - the raw id string to brand.
 * @returns the same string carrying the brand.
 */
export function ApprovalRequestId(id: string): ApprovalRequestId {
  return id as ApprovalRequestId
}

/**
 * Closed approval outcomes: a one-shot grant, explicit rejection, withdrawn
 * request, or unavailable answerer. Callers fail closed on `unavailable`.
 */
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

/** Every {@link ApprovalDecisionSource}, for validation of untrusted source strings. */
export const APPROVAL_DECISION_SOURCES = ['inbox', 'inline', 'allowance', 'autonomy-level', 'policy', 'auto-policy', 'auto-review'] as const

/**
 * What produced an approval decision: a human deciding an inbox item, an inline conversation UI approval,
 * a stored allowance, the agent's autonomy level, the session approval policy, the deterministic smart
 * auto-approval policy, or contextual auto-review.
 */
export type ApprovalDecisionSource = (typeof APPROVAL_DECISION_SOURCES)[number]

/** Risk severity level attached when smart auto-approval escalates an action for human confirmation. */
export type ApprovalRiskLevel = 'low' | 'medium' | 'high' | 'critical'

/** Four-tier risk ladder level attached when smart auto-approval escalates an action for human confirmation. */
export type ApprovalRiskTier = 0 | 1 | 2 | 3

/**
 * Whether the risk classification of a request is high: tier 3 of the risk ladder, or a `high` or `critical` severity.
 * A high-risk request is approved one time only; no standing scope is offered or accepted for it.
 * @param request - the risk fields of a request.
 * @param request.riskTier - four-tier classification, when the asker rated the call.
 * @param request.riskLevel - severity, when the asker rated the call.
 * @returns true for a high-risk request.
 */
export function isHighRiskApproval(request: {
  readonly riskTier?: ApprovalRiskTier | undefined
  readonly riskLevel?: ApprovalRiskLevel | undefined
}): boolean {
  return request.riskTier === 3 || request.riskLevel === 'high' || request.riskLevel === 'critical'
}

/** Every {@link ApprovalDecisionScope}, for validation of untrusted scope strings. */
export const APPROVAL_DECISION_SCOPES = ['once', 'session', 'always'] as const

/** Optional remembered grant scope submitted atomically alongside an interactive approval decision. */
export type ApprovalDecisionScope = (typeof APPROVAL_DECISION_SCOPES)[number]

/** Structured interactive approval reply carrying the closed outcome and optional grant scope. */
export interface ApprovalDecisionReply {
  /** Interactive decision chosen by the human. */
  readonly outcome: 'allowed-once' | 'rejected'
  /** Optional grant scope (`'once'`, `'session'`, or `'always'`); defaults to `'once'`. */
  readonly scope?: ApprovalDecisionScope | undefined
}

/** Who or what decided an approval; logged on `approval/decided` when the answerer reports it. */
export interface ApprovalDecisionOrigin {
  /** Principal id of the deciding human, or of the human who granted the allowance used. */
  readonly by?: string | undefined
  /** What produced the decision. */
  readonly source: ApprovalDecisionSource
  /** Optional grant scope chosen by the deciding human. */
  readonly scope?: ApprovalDecisionScope | undefined
}

/** Wire-safe computer-action approval details shared between floating review cards and the Human Inbox. */
export interface ComputerActApprovalPayload {
  /** Target application identity displayed to the human approver. */
  readonly app: {
    /** Human-readable application name. */
    readonly name: string
    /** Platform bundle identifier when known. */
    readonly bundleId?: string
    /** Process name when known. */
    readonly processName?: string
  }
  /** Accessible label, title, or control description targeted by the action. */
  readonly targetLabel: string
  /** Input action verb about to run (for example `'click'`, `'pressKey'`, `'typeText'`). */
  readonly action: string
  /** Model-declared committing intent when supplied. */
  readonly declaredIntent?: 'send' | 'submit' | 'delete' | 'publish' | 'pay' | 'none'
  /** Attachment id of a zoomed crop around the target from the latest captured frame, when available. */
  readonly cropAttachmentId?: string
  /** Target bounding rectangle in display or window coordinates, when resolved. */
  readonly targetBounds?: {
    /** Horizontal origin coordinate. */
    readonly x: number
    /** Vertical origin coordinate. */
    readonly y: number
    /** Bounding width. */
    readonly width: number
    /** Bounding height. */
    readonly height: number
  }
  /** Agent-supplied summary of external or irreversible effects ("what goes out"), marked as agent summary in UI. */
  readonly whatGoesOut: {
    /** Concise summary of what leaves the machine or changes irreversibly. */
    readonly summary: string
    /** Target recipients or destinations when known. */
    readonly recipients?: readonly string[]
    /** File name being sent, uploaded, or removed when known. */
    readonly fileName?: string
    /** True when a recipient did not match the person's prompt or allowed contacts. */
    readonly recipientFromUntrustedPage?: boolean
  }
}

declare module '@moonweaveai/orsus-session/types' {
  interface SessionEventMap {
    /**
     * An approval question was put to the answerer chain — log-only audit
     * (like `hook/*`; NOT a surface event, carries no `surfaceOp`). `id` pairs
     * it with the `approval/decided` that always follows; `toolName` is the
     * tool the question is about, `callId` the exact tool call when the asker
     * had one, `reason` the asker's human-readable explanation (e.g. a hook's
     * permission-decision reason).
     */
    'approval/asked': {
      id: ApprovalRequestId
      toolName: string
      callId?: ToolCallId
      reason?: string
    }
    /**
     * The outcome of a prior `approval/asked` (same `id`) — log-only audit.
     * Exactly one per ask, appended when the outcome is known: a decision, a
     * cancellation, or the fail-closed `'unavailable'`. `by` and `source` are
     * optional: the answerer reports them when it knows who or what decided, so
     * records written before they existed stay valid and readers that predate
     * them ignore both fields.
     */
    'approval/decided': {
      id: ApprovalRequestId
      outcome: ApprovalOutcome
      by?: string
      source?: ApprovalDecisionSource
      scope?: ApprovalDecisionScope
    }
  }
}

/** What a pending approval says about the operation: carried by the dispatched request and by its snapshot. */
export interface ApprovalDetails {
  /** Tool whose operation requires a decision. */
  readonly toolName: string
  /** Exact tool call being decided, when available. */
  readonly callId?: ToolCallId
  /** Human-readable reason supplied by the asker. */
  readonly reason?: string
  /** Localized presentation copy, when supplied by the asker. */
  readonly displayReason?: { readonly en: string; readonly [locale: string]: string }
  /** Display name of the requesting Agent or Resident. */
  readonly actorName?: string
  /** Plugin id governing the tool call. */
  readonly pluginId?: string
  /** Capability or tool identifier requested. */
  readonly capability?: string
  /**
   * True when the call requires a fresh human decision of this exact call; policy widening never unblocks it and UI surfaces offer no
   * standing grant. The Host also sets it on the dispatched copy of every high-risk request.
   */
  readonly freshApproval?: boolean
  /** Set by the Host: the Session is started again for other jobs, so an allowance "for this session" ends with this one. */
  readonly jobScoped?: boolean
  /** Four-tier risk classification explaining why smart auto-approval paused for confirmation. */
  readonly riskTier?: ApprovalRiskTier
  /** Structured risk severity explaining why smart auto-approval paused for confirmation. */
  readonly riskLevel?: ApprovalRiskLevel
  /** Concise human-readable explanation of the detected risk factor. */
  readonly riskReason?: string
  /** Impact scope label describing the affected surface. */
  readonly impactScope?: string
  /** What a standing answer to this request would allow as well, in one short phrase; absent when the asker stores no standing answer. */
  readonly similar?: { readonly en: string; readonly [locale: string]: string }
  /** Policy rule identifier that triggered this escalation. */
  readonly matchedRule?: string
  /** Identifier of the requesting Resident or Agent. */
  readonly agentId?: string
  /** Computer-action crop and "what goes out" metadata shared by review cards and the Human Inbox. */
  readonly computerAct?: ComputerActApprovalPayload
  /** Canonical digest binding approval to exact action name and arguments (payload-mutation invalidation). */
  readonly targetFingerprint?: string
  /** Policy revision active when this approval request was created. */
  readonly policyRevision?: number
}

/** Wire-safe snapshot of one in-flight approval request for replay or client recovery. */
export interface PendingApprovalSnapshot extends ApprovalDetails {
  /** Service-issued identifier for this pending approval. */
  readonly requestId: ApprovalRequestId
  /** Originating Session whose tool call is waiting. */
  readonly sessionId: SessionId
  /** Live root Session that owns the interactive conversation surface. */
  readonly rootSessionId: SessionId
}

/**
 * Client-safe payload declared for the approval answerer waterfall. Its details are wire-ephemeral: audit events keep
 * none of the presentation fields.
 */
export interface ApprovalRequestEvent extends ApprovalDetails {
  /** Agent identity projected to the corresponding Client Context in transit. */
  readonly agent: Agent
  /** Service-issued request identifier when dispatched by {@link ApprovalService}. */
  readonly requestId?: ApprovalRequestId
  /** Originating child Session id when routed up the `parentSession` chain to a root Agent. */
  readonly sourceSessionId?: SessionId
  /** True when re-dispatched for a re-attached client; inbox listeners delegate without re-posting. */
  readonly replayed?: boolean
  /** Cancellation lifetime of the pending request. */
  readonly signal?: AbortSignal
}

/** Abort reason stamped onto `ApprovalRequestEvent.signal` when a request settles via an answerer or `resolvePending`. */
export interface ApprovalSettledSignalReason {
  readonly kind: 'approval-settled'
  readonly requestId: ApprovalRequestId
  readonly outcome: ApprovalOutcome
}

/**
 * Extract the settled approval outcome when an `ApprovalRequestEvent.signal` aborted because the request finished.
 * Returns `undefined` when the abort came from caller cancellation rather than a decision settlement.
 * @param reason - `AbortSignal.reason` read from `ApprovalRequestEvent.signal`.
 * @returns settled closed outcome, or `undefined` for caller cancellation.
 */
export function settledApprovalOutcomeOf(reason: unknown): ApprovalOutcome | undefined {
  if (typeof reason !== 'object' || reason === null || !('kind' in reason) || reason.kind !== 'approval-settled') {
    return undefined
  }
  const outcome = 'outcome' in reason ? reason.outcome : undefined
  return outcome === 'allowed-once' || outcome === 'rejected' || outcome === 'cancelled' || outcome === 'unavailable'
    ? outcome
    : undefined
}

declare module '@moonweaveai/cordis' {
  interface Events {
    /**
     * Ask composed answerers for one decision. Return an outcome to claim the
     * request or call `next()` to delegate. Scope-filtered dispatch
     * (`@moonweaveai/orsus-scope`): agent-scoped listeners receive only that agent.
     * @param req - pending approval request.
     * @mode waterfall
     */
    'approval/request'(
      this: Scoped<Agent>,
      req: ApprovalRequestEvent,
      next: () => Promise<ApprovalOutcome>,
    ): Promise<ApprovalOutcome>
  }
}
