/** Approval composer and optional correlated-detail contracts. */
import type { ToolCallId } from '@moonweaveai/orsus-llm'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {
  PropsLocale, PropsRenderSlots, PropsRuntime,
} from '@moonweaveai/orsus-client-ui-slots'
import type { ApprovalKey } from '../locales.ts'
import type { ApprovalRisk, ApprovalRiskTier } from '../risk.ts'

/* jscpd:ignore-start -- Approval and Question intentionally own independent pending-settlement lifecycles. */
function settlePendingComposer(settle: () => void, failureMessage: string): Promise<void> {
  try {
    settle()
    return Promise.resolve()
  } catch (error) {
    return Promise.reject(error instanceof Error
      ? error
      : new Error(failureMessage, { cause: error }))
  }
}
/* jscpd:ignore-end */

declare module '@moonweaveai/orsus-client-ui-session/client' {
  interface SessionPendingInteractionMap {
    /** Pending approval request. */
    approval: PendingApproval
  }
}

declare module '@moonweaveai/orsus-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Approval prompt copy. */
    approval: ApprovalKey
  }

  interface SlotMap {
    /** Optional detail for the Tool call correlated with an approval request. */
    'conversation.approval.detail': {
      kind: 'single'
      scope: 'session'
      owner: ApprovalDetailOwnerProps
    }
  }
}

/** Stable identity handed to an optional approval-detail renderer. */
export interface ApprovalDetailOwnerProps {
  /** Tool call correlated with the request. */
  callId: ToolCallId
}

/** Client-visible fields of an approval request projected through Remote Events. */
export interface ApprovalPresentationRequest {
  /** Service-issued request id, when supplied by the Host. */
  readonly requestId?: string
  /** Tool requesting the decision. */
  readonly toolName: string
  /** Tool call correlated with the request. */
  readonly callId?: ToolCallId
  /** Human-readable reason supplied by the requester. */
  readonly reason?: string
  /** Localized presentation copy; the audit reason remains unchanged. */
  readonly displayReason?: { readonly en: string; readonly [locale: string]: string }
  /** Display name of the requesting Agent or Resident, when supplied. */
  readonly actorName?: string
  /** Identifier of the requesting Agent or Resident, when supplied. */
  readonly agentId?: string
  /** Plugin id governing the requested tool call, when supplied. */
  readonly pluginId?: string
  /** Capability or tool identifier requested, when supplied. */
  readonly capability?: string
  /** True when the call requires a fresh human decision and offers no standing grant. */
  readonly freshApproval?: boolean
  /** Four-tier risk classification supplied by the Host smart policy. */
  readonly riskTier?: ApprovalRiskTier
  /** Risk severity supplied by the Host smart policy. */
  readonly riskLevel?: ApprovalRisk
  /** Concise explanation of the detected risk factor supplied by the Host. */
  readonly riskReason?: string
  /** Impact scope label supplied by the Host. */
  readonly impactScope?: string
  /** Policy rule identifier supplied by the Host. */
  readonly matchedRule?: string
  /** Cancellation projected from the Host waterfall. */
  readonly signal?: AbortSignal
}

/** Decisions this interactive Client presentation can return. */
export type ApprovalDecision = 'allowed-once' | 'rejected'

/** Optional scope remembered when the user approves a pending request. */
export type ApprovalGrantScope = 'once' | 'session' | 'always'

/** Resolved interactive approval outcome paired with the chosen grant scope. */
export interface SettledApprovalDecision {
  /** Interactive outcome returned to the Host. */
  readonly outcome: ApprovalDecision
  /** Grant scope selected by the user (`'once'`, `'session'`, or `'always'`). */
  readonly scope: ApprovalGrantScope
}

let nextApprovalKey = 0

/** Domain discriminator literal carried by {@link PendingApproval.kind}. */
export type ApprovalInteractionKind = 'approval'

/** One answerable Client presentation of a pending Host waterfall. */
export class PendingApproval {
  /** Domain discriminator used by Session pending-interaction consumers. */
  readonly kind: 'approval'
  /** Opaque render identity and one-shot remount axis. */
  readonly key: string
  /** Service-issued Host request identifier, when supplied. */
  readonly requestId: string | undefined
  /** Tool requesting the decision. */
  readonly toolName: string
  /** Correlated Tool call, when supplied by the asker. */
  readonly callId: ToolCallId | undefined
  /** Human-readable reason supplied by the asker. */
  readonly reason: string | undefined
  /** Localized presentation copy, when supplied by the asker. */
  readonly displayReason: ApprovalPresentationRequest['displayReason']
  /** Display name of the requesting Agent or Resident, when supplied. */
  readonly actorName: string | undefined
  /** Identifier of the requesting Agent or Resident, when supplied. */
  readonly agentId: string | undefined
  /** Plugin id governing the requested tool call, when supplied. */
  readonly pluginId: string | undefined
  /** Capability or tool identifier requested, when supplied. */
  readonly capability: string | undefined
  /** Whether the call requires a fresh human decision with no standing grant. */
  readonly freshApproval: boolean
  /** Host-provided four-tier risk classification, when supplied. */
  readonly riskTier: ApprovalRiskTier | undefined
  /** Host-provided risk severity level, when supplied. */
  readonly riskLevel: ApprovalRisk | undefined
  /** Host-provided risk explanation, when supplied. */
  readonly riskReason: string | undefined
  /** Host-provided impact scope label, when supplied. */
  readonly impactScope: string | undefined
  /** Host-provided matched policy rule id, when supplied. */
  readonly matchedRule: string | undefined
  /** Result returned by the Remote Event listener to the Host waterfall. */
  readonly result: Promise<ApprovalDecision>

  readonly #resolve: (outcome: ApprovalDecision) => void
  readonly #reject: (reason: unknown) => void
  readonly #signal: AbortSignal | undefined
  readonly #onAbort: (() => void) | undefined
  readonly #delegated = Symbol('pending approval delegated')
  #settled = false
  #scope: ApprovalGrantScope = 'once'

  /**
   * @param sessionId - Agent/Session identity owning the scoped request.
   * @param request - Host approval request projected through the Remote Event.
   */
  constructor(readonly sessionId: SessionId, request: ApprovalPresentationRequest) {
    this.kind = 'approval'
    nextApprovalKey += 1
    this.key = `approval:${String(nextApprovalKey)}`
    this.requestId = request.requestId
    this.toolName = request.toolName
    this.callId = request.callId
    this.reason = request.reason
    this.displayReason = request.displayReason
    this.actorName = request.actorName
    this.agentId = request.agentId
    this.pluginId = request.pluginId
    this.capability = request.capability
    this.freshApproval = request.freshApproval === true
    this.riskTier = request.riskTier
    this.riskLevel = request.riskLevel
    this.riskReason = request.riskReason
    this.impactScope = request.impactScope
    this.matchedRule = request.matchedRule
    const completion = Promise.withResolvers<ApprovalDecision>()
    this.result = completion.promise
    this.#resolve = completion.resolve
    this.#reject = completion.reject
    this.#signal = request.signal
    if (request.signal === undefined) {
      this.#onAbort = undefined
      return
    }
    const onAbort = (): void => {
      this.abort(request.signal?.reason ?? new Error('approval request was aborted'))
    }
    this.#onAbort = onAbort
    request.signal.addEventListener('abort', onAbort, { once: true })
    if (request.signal.aborted) onAbort()
  }

  /**
   * Availability of this pending request after answer or withdrawal.
   * @returns whether this request can still accept a decision.
   */
  get answerable(): boolean {
    return !this.#settled
  }

  /**
   * Grant scope submitted with the decision (`'once'` by default).
   * @returns chosen grant scope.
   */
  get scope(): ApprovalGrantScope {
    return this.#scope
  }

  /**
   * Structured outcome and grant scope derived lazily from {@link result}.
   * @returns promise resolving to the interactive outcome and chosen grant scope.
   */
  get decision(): Promise<SettledApprovalDecision> {
    return this.result.then(outcome => ({ outcome, scope: this.#scope }))
  }

  /**
   * Resolve the Host waterfall with the user's decision and optional grant scope.
   * @param outcome - supported interactive decision.
   * @param scope - optional remembered scope (`'once' | 'session' | 'always'`), defaulting to `'once'`.
   */
  answer(outcome: ApprovalDecision, scope: ApprovalGrantScope = 'once'): Promise<void> {
    return settlePendingComposer(() => {
      this.finish(() => {
        this.#scope = scope
        this.#resolve(outcome)
      })
    }, 'pending approval settlement failed')
  }

  /** Delegate an unanswered request to the next waterfall listener. */
  delegate(): void {
    if (this.#settled) return
    this.finish(() => { this.#reject(this.#delegated) })
  }

  /**
   * Test whether a rejection requests waterfall delegation.
   * @param reason - rejection received from {@link PendingApproval.result}.
   * @returns whether {@link PendingApproval.delegate} produced it.
   */
  isDelegation(reason: unknown): boolean {
    return reason === this.#delegated
  }

  /**
   * End an unanswered presentation when its transport, scope, or plugin lifetime ends.
   * @param reason - rejection exposed to the waiting Remote Event listener.
   */
  abort(reason: unknown): void {
    if (this.#settled) return
    this.finish(() => { this.#reject(reason) })
  }

  private finish(settle: () => void): void {
    if (this.#settled) throw new Error(`pending approval ${this.key} is already settled`)
    this.#settled = true
    if (this.#signal !== undefined && this.#onAbort !== undefined) {
      this.#signal.removeEventListener('abort', this.#onAbort)
    }
    settle()
  }
}

/** Locale lookup and optional scope-grant persistence supplied by the approval registration. */
export interface ApprovalInjected {
  /**
   * Resolve requester-owned copy in the current UI language.
   * @param reason - localized presentation text with an English fallback.
   * @returns text for the active UI language.
   */
  resolveReason(reason: NonNullable<ApprovalPresentationRequest['displayReason']>): string
  /**
   * Optional callback that persists a session or permanent allowance / plugin grant before resolving `'allowed-once'`.
   * @param pending - the pending approval being granted.
   * @param scope - chosen persistent scope (`'session'` or `'always'`).
   */
  applyScopeGrant?: (pending: PendingApproval, scope: Exclude<ApprovalGrantScope, 'once'>) => Promise<void>
  /**
   * Optional count of pending approvals currently queued for the same Session.
   * @param sessionId - active Session id.
   * @returns number of open approvals queued for that Session.
   */
  pendingCount?: (sessionId: SessionId) => number
}

/** Full props of the approval composer takeover. */
export type ApprovalComposerProps =
  PropsRuntime<'conversation.composer'>
  & PropsRenderSlots<'conversation.approval.detail'>
  & { matched: PendingApproval }
  & PropsLocale<'approval'>
  & ApprovalInjected
