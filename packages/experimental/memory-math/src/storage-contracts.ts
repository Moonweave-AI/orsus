/** Selectors, commit fences and job settlements that both memory storage engines accept. */

/** Selectors of a fact listing ordered by validity start. */
export interface FactListingSelectors {
  readonly after?: { readonly valid_from: string; readonly fact_id: string } | undefined
  readonly include_archived?: boolean | undefined
  readonly pinned_only?: boolean | undefined
  readonly exclude_pinned?: boolean | undefined
  readonly source_session?: string | undefined
  readonly client_id?: string | undefined
  readonly paused?: boolean | undefined
  readonly search?: string | undefined
  readonly entity?: string | undefined
  readonly tags?: readonly string[] | undefined
  readonly kinds?: readonly string[] | undefined
  readonly trust?: string | undefined
}

/** A live model revision and its refresh state. */
export interface MentalModelRevisionMatch {
  readonly model_id: string
  readonly version: number
  readonly dirty: boolean
}

/** Expected live evidence and target for an atomic Reflect commit. */
export interface MentalModelWriteFence {
  readonly scope_epoch: number
  /** Require the authorizing scope revision for this projection. */
  readonly scope_acl_version?: number | undefined
  /** Null expects no active target model for the key. */
  readonly previous_model: MentalModelRevisionMatch | null
  readonly source_models: readonly MentalModelRevisionMatch[]
  readonly source_facts: readonly { readonly fact_id: string; readonly revision: number }[]
}

/** Result of one bounded Retain step. */
export type RetainSettlement =
  | { readonly status: 'revoked' }
  | { readonly status: 'invalid' }
  | { readonly status: 'complete'; readonly progress?: Readonly<Record<string, unknown>> }
  | { readonly status: 'continue'; readonly progress?: Readonly<Record<string, unknown>> }
  | { readonly status: 'partial'; readonly progress: Readonly<Record<string, unknown>> }
  | { readonly status: 'failed'; readonly code: string; readonly retry_delay_ms: number }
