/**
 * What one code server product implements for the forge provider.
 * @module
 */

import type { AppHttp } from '@moonweaveai/orsus-experimental-integrations/types'
import type { ReviewRef, SourceItem, SourceQuery } from './types.ts'
import type {
  Abilities, CommentRequest, MergeRequest, MergeResult, ReplyRequest, ResolveRequest, ReviewDetail, ReviewFiles, ReviewNoticeDetail,
  ReviewProviderKind, SubmitRequest,
} from './views.ts'

/** One connection for the length of one call. */
export interface ForgeScope {
  /** Requests to the server. */
  readonly http: AppHttp
  /** Repository choices applied to agent reads. */
  readonly parts?: readonly string[]
  /** Account name on the server. */
  readonly account: string
  /** Server address. */
  readonly baseUrl: string
  /** Most lines of one file difference. */
  readonly maxDiffLines: number
  /** Most files of one review. */
  readonly maxFiles: number
  /** Most recently changed repositories read for the team group, on products without a search over all of them. */
  readonly teamRepositories: number
}

/** A row before the connection's facts are added. */
export type ForgeRow = Omit<SourceItem, 'key' | 'kind' | 'source' | 'mine' | 'needsMe' | 'reference'> & {
  /** Pull request number. */
  readonly number: string
  /** The account is asked to review and has not. */
  readonly asked: boolean
}

/** A review before the service adds what it knows. */
export type ForgeReview = Omit<ReviewDetail, 'item' | 'abilities'> & {
  /** Row facts. */
  readonly item: ForgeRow
  /** Abilities of the account. */
  readonly abilities: Omit<Abilities, 'askAgent'>
}

/** One product. Every write is called after consent. */
export interface ForgeProduct {
  /** Product and app id. */
  readonly kind: Exclude<ReviewProviderKind, 'local'>
  /** Sign before the number, such as `#`. */
  readonly sign: string
  /** Operations of the connected app that stand for the changes. */
  readonly operations: Readonly<Record<'comment' | 'submit' | 'merge', string>>
  /** @returns the review a web address points at, when it is on this server. */
  parseLink(url: URL, baseUrl: string): ReviewRef | undefined
  /** @returns rows of the account: asked for review, authored, and the rest of the team. */
  list(
    scope: ForgeScope, query: SourceQuery,
    read: <T>(
      work: Promise<T>, empty: T, step: ReviewNoticeDetail['step'], repository?: string, forbidden?: T,
    ) => Promise<T>,
  ): Promise<{ readonly items: readonly ForgeRow[]; readonly more: boolean }>
  /** @returns one review. */
  detail(scope: ForgeScope, ref: ReviewRef): Promise<ForgeReview>
  /** @returns differences and line threads. */
  files(scope: ForgeScope, ref: ReviewRef): Promise<ReviewFiles>
  /** Add a comment. */
  comment(scope: ForgeScope, input: CommentRequest): Promise<void>
  /** Answer a thread. */
  reply(scope: ForgeScope, input: ReplyRequest): Promise<void>
  /** Resolve or reopen a thread. */
  resolve(scope: ForgeScope, input: ResolveRequest): Promise<void>
  /** Give a verdict. */
  submit(scope: ForgeScope, input: SubmitRequest): Promise<void>
  /** Merge. */
  merge(scope: ForgeScope, input: MergeRequest): Promise<MergeResult>
  /** Replace the labels. */
  setLabels(scope: ForgeScope, ref: ReviewRef, labels: readonly string[]): Promise<void>
  /** Replace the requested reviewers. */
  setReviewers(scope: ForgeScope, ref: ReviewRef, reviewers: readonly string[]): Promise<void>
}
