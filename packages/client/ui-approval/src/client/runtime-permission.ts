/**
 * Shared runtime-permission classifier and scope rules used across inline approval bars and Inbox.
 * Zero value imports so every browser consumer shares one definition through `@moonweaveai/orsus-client-ui-approval/client`.
 * @module @moonweaveai/orsus-client-ui-approval/client/runtime-permission
 */

/** Reach of an allow decision. `always` changes the agent's charter. */
export type AllowScope = 'once' | 'session' | 'hour' | 'always'

/** Minimal fields required to identify a runtime tool or permission request. */
export interface RuntimePermissionCandidate {
  /** Inbox item kind. */
  readonly kind: string
  /** Item title as posted. */
  readonly title: string
  /** Optional evidence line describing the request origin. */
  readonly basis?: string | undefined
  /** Optional attached tool call payload. */
  readonly toolCall?: { readonly freshApproval?: boolean | undefined } | undefined
}

/** Minimal fields required to list offered allow scopes for an approval item. */
export interface ApprovalScopeCandidate {
  /** Whether the approval may be allowed for a session or an hour. */
  readonly repeatable: boolean
  /** The Host accepts only `once`. */
  readonly onceOnly?: boolean | undefined
  /** The item names no Session, so the Host refuses `session`. */
  readonly sessionless?: boolean | undefined
  /** Optional attached tool call payload. */
  readonly toolCall?: {
    readonly freshApproval?: boolean | undefined
    /** What a standing answer also allows; present only when the asker stores such an answer. */
    readonly similar?: { readonly en: string; readonly [locale: string]: string } | undefined
  } | undefined
}

/**
 * Whether an Inbox entity represents a runtime tool/permission approval or tool-call draft.
 * Runtime permission prompts belong strictly in the active conversation window rather than Inbox.
 * @param item - Inbox fields needed to classify runtime permission requests.
 * @returns true when the item is a runtime tool or permission request.
 */
export function isRuntimePermissionItem(item: RuntimePermissionCandidate): boolean {
  return item.kind === 'approval'
    || item.toolCall !== undefined
    || (item.kind === 'decision' && item.title.startsWith('Draft: '))
    || item.basis?.startsWith('session-approval:') === true
    || item.basis?.startsWith('autonomy:') === true
    || item.basis?.startsWith('workspace-action:') === true
}

/**
 * Allow scopes an approval offers. Repeatable tool approvals offer once, session, one hour, and always;
 * fresh-approval sink calls and items the Host accepts only once offer only once; other one-off approvals offer once
 * and always. A call that says what is similar offers once, session, and always, since its asker stores no one-hour
 * answer. An item that names no Session offers no `session`.
 * @param item - approval fields determining allowed scopes.
 * @returns the scopes in display order.
 */
export function scopesOf(item: ApprovalScopeCandidate): readonly AllowScope[] {
  if (item.onceOnly === true || item.toolCall?.freshApproval === true) return ['once']
  const scopes: readonly AllowScope[] = item.toolCall?.similar !== undefined
    ? ['once', 'session', 'always']
    : item.repeatable ? ['once', 'session', 'hour', 'always'] : ['once', 'always']
  return item.sessionless === true ? scopes.filter(scope => scope !== 'session') : scopes
}
