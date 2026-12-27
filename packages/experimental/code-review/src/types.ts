/**
 * Contract of code review: what a provider of reviews offers and what `ctx.codeReview` does with it. View data lives in
 * `views.ts`; this module adds the Host side.
 * @module @moonweaveai/orsus-experimental-code-review/types
 */

import type { Branded } from '@moonweaveai/orsus-brand'
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import type {
  CommentRequest, MergeRequest, MergeResult, ReplyRequest, ResolveRequest, ReviewDetail, ReviewFiles, ReviewItem, ReviewKey,
  ReviewList, ReviewListRequest, ReviewNotice, ReviewProviderKind, SubmitRequest,
} from './views.ts'

export type * from './views.ts'

/** Id of a registered provider, such as `local` or `forge`. */
export type ReviewProviderId = Branded<'ReviewProviderId'>

/** Who asks a provider. */
export interface ReviewActor extends WorkspaceActor {
  /** Directory of the Session of a tool call; a tool call reaches local branches of the workspace that holds it only. */
  readonly directory?: string
  /** Session of a tool call, so the accounts chosen for its window apply. */
  readonly sessionId?: string
}

/** A review without its provider id. */
export type ReviewRef = Pick<ReviewKey, 'repository' | 'number'>

/** A row as a source returns it; the service sets `group`. */
export type SourceItem = Omit<ReviewItem, 'group'>

/** One page a source returns. */
export interface SourcePage {
  /** Rows. */
  readonly items: readonly SourceItem[]
  /** An independent query failed. The rows remain usable but must be refreshed on the next read. */
  readonly notice?: ReviewNotice
  /** True when the source has more than it returned. */
  readonly more: boolean
}

/** What a source is asked for in a list. */
export interface SourceQuery {
  /** State; `open` includes drafts. */
  readonly state: 'open' | 'merged' | 'closed'
  /** Most rows to return. */
  readonly limit: number
}

/**
 * One account or repository set that holds reviews, such as one connection to a code server. It exists for one actor.
 * A write is only called after consent: a member's click, or an approval of the exact content.
 */
export interface ReviewSource {
  /** Repositories an agent is limited to; absent when all may be used. */
  readonly parts?: readonly string[]
  /** Value of {@link ReviewKey.provider}. */
  readonly id: string
  /** Product. */
  readonly kind: ReviewProviderKind
  /** Name for people. */
  readonly source: string
  /** Account on the server; empty for local branches. */
  readonly account: string
  /** @returns the rows. */
  list(query: SourceQuery, signal: AbortSignal): Promise<SourcePage>
  /** @returns one review with what the actor can do. */
  detail(ref: ReviewRef, signal: AbortSignal): Promise<ReviewDetail>
  /** @returns differences and line threads. */
  files(ref: ReviewRef, signal: AbortSignal): Promise<ReviewFiles>
  /** Add a comment. */
  comment(input: CommentRequest, signal: AbortSignal): Promise<void>
  /** Answer a thread. */
  reply(input: ReplyRequest, signal: AbortSignal): Promise<void>
  /** Resolve or reopen a thread. */
  resolve(input: ResolveRequest, signal: AbortSignal): Promise<void>
  /** Give a verdict. */
  submit(input: SubmitRequest, signal: AbortSignal): Promise<void>
  /** Merge the head commit the actor saw. */
  merge(input: MergeRequest, signal: AbortSignal): Promise<MergeResult>
  /** Replace the labels. */
  setLabels(ref: ReviewRef, labels: readonly string[], signal: AbortSignal): Promise<void>
  /** Replace the requested reviewers. */
  setReviewers(ref: ReviewRef, reviewers: readonly string[], signal: AbortSignal): Promise<void>
  /**
   * Read a pasted address.
   * @returns the review when the address belongs to this source.
   */
  parseLink(url: URL): ReviewRef | undefined
  /**
   * The operation of the connected app that stands for a change, so the member's rule for it applies to agents.
   * @returns the operation id, or `undefined` when the source has no connection.
   */
  operation(change: 'comment' | 'submit' | 'merge'): string | undefined
}

/** A kind of review sources. */
export interface ReviewProvider {
  /** Unique id. */
  readonly id: ReviewProviderId
  /**
   * @param actor - who asks.
   * @returns the sources the actor may use.
   */
  sources(actor: ReviewActor): readonly ReviewSource[]
}

/** The `ctx.codeReview` service. */
export interface CodeReviewService {
  /**
   * Add a provider. An effect: pass the disposer to `ctx.effect`.
   * @param provider - the provider.
   * @returns a disposer that removes it.
   */
  registerProvider(provider: ReviewProvider): () => void
  /**
   * List the reviews of every source the actor may use.
   * @param actor - who asks.
   * @param request - filter and page.
   * @param signal - cancels the call.
   * @returns one page of the merged list; a failing source adds a notice.
   */
  list(actor: ReviewActor, request: ReviewListRequest, signal: AbortSignal): Promise<ReviewList>
  /**
   * Find a source.
   * @param actor - who asks.
   * @param provider - provider part of a review key.
   * @returns the source of a key.
   * @throws CodeReviewError `CODE_REVIEW_UNKNOWN` when the actor has no such source.
   */
  source(actor: ReviewActor, provider: string): ReviewSource
  /**
   * Find the review behind a pasted address.
   * @param actor - who asks.
   * @param url - the address.
   * @param provider - restrict matching to the account selected in the source filter.
   * @returns the review it points at, or undefined.
   */
  resolveLink(actor: ReviewActor, url: string, provider?: string): ReviewKey | undefined
  /**
   * Read one review.
   * @param actor - who asks.
   * @param key - the review.
   * @param signal - cancels the call.
   * @returns the review with what the actor can do.
   */
  detail(actor: ReviewActor, key: ReviewKey, signal: AbortSignal): Promise<ReviewDetail>
  /**
   * Read the changes of a review.
   * @param actor - who asks.
   * @param key - the review.
   * @param signal - cancels the call.
   * @returns differences and line threads.
   */
  files(actor: ReviewActor, key: ReviewKey, signal: AbortSignal): Promise<ReviewFiles>
  /**
   * Add a comment.
   * @param actor - who asks.
   * @param input - text and, for a line comment, its place.
   * @param signal - cancels the call.
   */
  comment(actor: ReviewActor, input: CommentRequest, signal: AbortSignal): Promise<void>
  /**
   * Answer a thread.
   * @param actor - who asks.
   * @param input - thread and text.
   * @param signal - cancels the call.
   */
  reply(actor: ReviewActor, input: ReplyRequest, signal: AbortSignal): Promise<void>
  /**
   * Resolve or reopen a thread.
   * @param actor - who asks.
   * @param input - thread and new state.
   * @param signal - cancels the call.
   */
  resolve(actor: ReviewActor, input: ResolveRequest, signal: AbortSignal): Promise<void>
  /**
   * Give a verdict.
   * @param actor - who asks.
   * @param input - verdict, text, and the head commit it was formed on.
   * @param signal - cancels the call.
   */
  submit(actor: ReviewActor, input: SubmitRequest, signal: AbortSignal): Promise<void>
  /**
   * Merge the change.
   * @param actor - who asks.
   * @param input - method and the head commit on screen.
   * @param signal - cancels the call.
   * @returns the merge commit.
   */
  merge(actor: ReviewActor, input: MergeRequest, signal: AbortSignal): Promise<MergeResult>
  /**
   * Replace the labels.
   * @param actor - who asks.
   * @param key - the review.
   * @param labels - every label the review has afterwards.
   * @param signal - cancels the call.
   */
  setLabels(actor: ReviewActor, key: ReviewKey, labels: readonly string[], signal: AbortSignal): Promise<void>
  /**
   * Replace the requested reviewers.
   * @param actor - who asks.
   * @param key - the review.
   * @param reviewers - every person asked afterwards.
   * @param signal - cancels the call.
   */
  setReviewers(actor: ReviewActor, key: ReviewKey, reviewers: readonly string[], signal: AbortSignal): Promise<void>
}
