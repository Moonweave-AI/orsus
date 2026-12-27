/**
 * Common REST schemas, pull-request readers, detail builders, and review mutations shared by GitHub, Forgejo, and
 * Gitea code-review providers.
 * @module
 */

import { z } from 'zod'
import { CodeReviewError, headMoved } from './errors.ts'
import type { ForgeProduct, ForgeRow, ForgeScope } from './forge-types.ts'
import { able, FINISHED, linkedIssues, OWN_REVIEW, reviewers, summarize, time, type GivenVerdict } from './shared.ts'
import type { ReviewRef } from './types.ts'
import type { Ability, MergeMethod, ReviewActivity, ReviewCheck, ReviewState, Verdict } from './views.ts'

/** Forge user login object. */
export const ForgePerson = z.object({ login: z.string() })

/** Forge label name and optional hex color. */
export const ForgePullLabel = z.object({ name: z.string(), color: z.string().nullish() })

/** Common pull-request fields returned by GitHub and Gitea-family REST endpoints. */
export const ForgePullBase = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string().nullish(),
  state: z.string(),
  html_url: z.string(),
  draft: z.boolean().nullish(),
  merged: z.boolean().nullish(),
  mergeable: z.boolean().nullish(),
  user: ForgePerson.nullish(),
  labels: z.array(ForgePullLabel).nullish(),
  requested_reviewers: z.array(ForgePerson).nullish(),
  head: z.object({ ref: z.string(), sha: z.string() }),
  base: z.object({ ref: z.string() }),
  comments: z.number().nullish(),
  additions: z.number().nullish(),
  deletions: z.number().nullish(),
  changed_files: z.number().nullish(),
  updated_at: z.string(),
})

/** Common review submission fields returned by GitHub and Gitea-family REST endpoints. */
export const ForgeReviewBase = z.object({
  id: z.number(),
  user: ForgePerson.nullish(),
  body: z.string().nullish(),
  state: z.string(),
  commit_id: z.string().nullish(),
  submitted_at: z.string().nullish(),
  html_url: z.string().nullish(),
})

/** Common issue or review comment fields returned by GitHub and Gitea-family REST endpoints. */
export const ForgeComment = z.object({
  id: z.number(),
  body: z.string().nullish(),
  user: ForgePerson.nullish(),
  created_at: z.string(),
  html_url: z.string().nullish(),
})

/** Common commit summary fields returned by GitHub and Gitea-family pull-request commit endpoints. */
export const ForgeCommit = z.object({
  sha: z.string(),
  html_url: z.string().nullish(),
  author: ForgePerson.nullish(),
  commit: z.object({
    message: z.string(),
    author: z.object({ name: z.string(), date: z.string() }).nullish(),
  }),
})

/** Common commit status context fields returned by GitHub and Gitea-family status endpoints. */
export const ForgeStatusContext = z.object({
  context: z.string(),
  description: z.string().nullish(),
  target_url: z.string().nullish(),
})

/**
 * Split a review reference into `{ owner, repo, number }` REST path parameters.
 * @param ref - repository and pull-request number reference.
 * @returns path parameter record.
 */
export function forgeParams(ref: ReviewRef): { readonly owner: string; readonly repo: string; readonly number: string } {
  const [owner = '', repo = ''] = ref.repository.split('/')
  return { owner, repo, number: ref.number }
}

/**
 * Derive the normalized review state from raw open/closed state, merge flag, and draft flag.
 * @param value - provider state string (`open` or `closed`).
 * @param merged - whether the pull request has been merged.
 * @param draft - whether the pull request is marked as a draft.
 * @returns normalized review state.
 */
export function forgeReviewState(value: string, merged: boolean, draft?: boolean | null): ReviewState {
  if (merged) return 'merged'
  if (value === 'closed') return 'closed'
  return draft === true ? 'draft' : 'open'
}

/** Pull-request object with optional GitHub-specific merge timestamp and review-comment count fields. */
export type ForgePullLike = z.infer<typeof ForgePullBase> & {
  readonly merged_at?: string | null | undefined
  readonly review_comments?: number | null | undefined
}

/**
 * Project a parsed REST pull request into a normalized {@link ForgeRow}.
 * @param pull - parsed pull-request payload.
 * @param repository - `owner/repo` identifier.
 * @param account - signed-in account login used to compute `asked`.
 * @returns normalized pull-request row.
 */
export function forgePullRow(pull: ForgePullLike, repository: string, account: string): ForgeRow {
  return {
    number: String(pull.number),
    repository,
    title: pull.title,
    author: pull.user?.login ?? '',
    state: forgeReviewState(pull.state, pull.merged === true || pull.merged_at != null, pull.draft),
    from: pull.head.ref,
    into: pull.base.ref,
    head: pull.head.sha,
    updatedAt: time(pull.updated_at),
    url: pull.html_url,
    counts: {
      ...pull.additions == null ? {} : { additions: pull.additions },
      ...pull.deletions == null ? {} : { deletions: pull.deletions },
      ...pull.changed_files == null ? {} : { files: pull.changed_files },
      ...pull.comments == null ? {} : { comments: pull.comments + (pull.review_comments ?? 0) },
    },
    asked: (pull.requested_reviewers ?? []).some(person => person.login === account),
  }
}

/**
 * Normalize REST label objects into view labels with leading `#` hex colors.
 * @param labels - parsed label array.
 * @returns normalized view labels.
 */
export function forgeLabelViews(
  labels: readonly z.infer<typeof ForgePullLabel>[] | null | undefined,
): ForgeDetailResult['labels'] {
  return (labels ?? []).map(label => ({
    name: label.name,
    ...label.color ? { color: `#${label.color.replace(/^#/u, '')}` } : {},
  }))
}

/**
 * Build the chronological activity timeline of commits, issue comments, and review verdicts.
 * @param commits - pull-request commits.
 * @param comments - general pull-request comments.
 * @param reviews - submitted pull-request reviews.
 * @param verdictOf - maps a provider review state string to a normalized verdict.
 * @returns activity items sorted ascending by timestamp.
 */
export function forgeActivity(
  commits: readonly z.infer<typeof ForgeCommit>[],
  comments: readonly z.infer<typeof ForgeComment>[],
  reviews: readonly z.infer<typeof ForgeReviewBase>[],
  verdictOf: (state: string) => Verdict | undefined,
): ReviewActivity[] {
  return [
    ...commits.map((commit): ReviewActivity => ({
      id: `commit-${commit.sha}`,
      kind: 'commit',
      author: commit.author?.login ?? commit.commit.author?.name ?? '',
      body: commit.commit.message.split('\n')[0] ?? '',
      at: time(commit.commit.author?.date),
      commit: commit.sha,
      ...commit.html_url ? { url: commit.html_url } : {},
    })),
    ...comments.map((comment): ReviewActivity => ({
      id: `comment-${comment.id}`,
      kind: 'comment',
      author: comment.user?.login ?? '',
      body: comment.body ?? '',
      at: time(comment.created_at),
      ...comment.html_url ? { url: comment.html_url } : {},
    })),
    ...reviews.flatMap((review): ReviewActivity[] => {
      const verdict = verdictOf(review.state)
      if (verdict === undefined || (verdict === 'comment' && !review.body)) return []
      return [{
        id: `review-${review.id}`,
        kind: 'review',
        author: review.user?.login ?? '',
        body: review.body ?? '',
        at: time(review.submitted_at),
        verdict,
        ...review.commit_id ? { commit: review.commit_id } : {},
        ...review.html_url ? { url: review.html_url } : {},
      }]
    }),
  ].sort((left, right) => left.at - right.at)
}

/**
 * Collect enabled repository merge strategies in `merge`, `squash`, `rebase` order.
 * @param allowMerge - repository merge-commit flag (`false` disables).
 * @param allowSquash - repository squash-merge flag (`false` disables).
 * @param allowRebase - repository rebase-merge flag (`false` disables).
 * @returns enabled merge methods.
 */
export function forgeMergeMethods(
  allowMerge: boolean | null | undefined,
  allowSquash: boolean | null | undefined,
  allowRebase: boolean | null | undefined,
): MergeMethod[] {
  return ([
    ['merge', allowMerge],
    ['squash', allowSquash],
    ['rebase', allowRebase],
  ] as const).filter(([, allowed]) => allowed !== false).map(([method]): MergeMethod => method)
}

/**
 * Determine whether the signed-in account may approve or request changes on a pull request.
 * @param open - whether the pull request is currently open.
 * @param own - whether the signed-in account authored the pull request.
 * @returns ability for approve and request-changes verdicts.
 */
export function forgeVerdictAbility(open: boolean, own: boolean): Ability {
  return !open ? FINISHED : own ? OWN_REVIEW : able
}

/** Precomputed collections combined into a pull-request detail view. */
export interface ForgeDetailParts {
  readonly checks: readonly ReviewCheck[]
  readonly activity: readonly ReviewActivity[]
  readonly given: readonly GivenVerdict[]
  readonly labelChoices: readonly z.infer<typeof ForgePullLabel>[]
  readonly assignees: readonly z.infer<typeof ForgePerson>[]
}

type ForgeDetailResult = Awaited<ReturnType<ForgeProduct['detail']>>

/**
 * Assemble a complete pull-request detail response from common pull-request metadata and provider abilities.
 * @param pull - parsed pull-request payload.
 * @param row - projected pull-request summary row.
 * @param parts - checks, activity, verdicts, repository labels, and candidate assignees.
 * @param abilities - computed action abilities for this provider and account.
 * @returns complete review detail view.
 */
export function forgeReviewDetail(
  pull: ForgePullLike,
  row: ForgeRow,
  parts: ForgeDetailParts,
  abilities: ForgeDetailResult['abilities'],
): ForgeDetailResult {
  const description = pull.body ?? ''
  return {
    item: { ...row, checks: summarize(parts.checks) },
    description,
    reviewers: reviewers(parts.given, (pull.requested_reviewers ?? []).map(person => person.login)),
    labels: forgeLabelViews(pull.labels),
    labelChoices: forgeLabelViews(parts.labelChoices),
    reviewerChoices: parts.assignees.map(person => person.login).filter(name => name !== row.author),
    checks: [...parts.checks],
    linked: linkedIssues(description),
    activity: [...parts.activity],
    conflicts: [],
    abilities,
  }
}

/**
 * Construct a localized `CODE_REVIEW_CONFLICT` error when a provider refuses a merge request.
 * @param en - English conflict explanation.
 * @param zh - Chinese conflict explanation.
 * @returns structured `CODE_REVIEW_CONFLICT` error.
 */
export function mergeConflictError(en: string, zh: string): CodeReviewError {
  return new CodeReviewError('CODE_REVIEW_CONFLICT', { en, zh })
}

/**
 * Split an optional merge commit message into its first-line title and trimmed remainder body.
 * @param message - full commit message text.
 * @returns separated commit title and body lines.
 */
export function splitMergeMessage(message: string): { readonly title: string; readonly body: string } {
  return {
    title: message.split('\n')[0] ?? '',
    body: message.split('\n').slice(1).join('\n').trim(),
  }
}

/**
 * Fetch and validate one pull request from `<apiPrefix>/{owner}/{repo}/pulls/{number}`.
 * @param scope - active forge connection scope.
 * @param schema - pull-request schema for this provider.
 * @param apiPrefix - repository path prefix (`repos` or `api/v1/repos`).
 * @param ref - target pull-request reference.
 * @returns validated pull-request payload.
 */
export function readForgePull<T>(scope: ForgeScope, schema: z.ZodType<T>, apiPrefix: string, ref: ReviewRef): Promise<T> {
  return scope.http.json(schema, { path: `${apiPrefix}/{owner}/{repo}/pulls/{number}`, params: forgeParams(ref) })
}

/**
 * Verify that the pull request's current head commit SHA still matches `head`, throwing `headMoved()` when it changed.
 * @param scope - active forge connection scope.
 * @param apiPrefix - repository path prefix (`repos` or `api/v1/repos`).
 * @param ref - target pull-request reference.
 * @param head - expected head commit SHA.
 */
export async function assertSameForgeHead(scope: ForgeScope, apiPrefix: string, ref: ReviewRef, head: string): Promise<void> {
  const pull = await readForgePull(scope, ForgePullBase, apiPrefix, ref)
  if (pull.head.sha !== head) throw headMoved()
}

/**
 * Post a top-level comment on a pull request's issue thread.
 * @param scope - active forge connection scope.
 * @param apiPrefix - repository path prefix (`repos` or `api/v1/repos`).
 * @param ref - target pull-request reference.
 * @param body - Markdown comment text.
 */
export async function postForgeIssueComment(scope: ForgeScope, apiPrefix: string, ref: ReviewRef, body: string): Promise<void> {
  await scope.http.send({
    method: 'POST',
    path: `${apiPrefix}/{owner}/{repo}/issues/{number}/comments`,
    params: forgeParams(ref),
    json: { body },
  })
}

/**
 * Verify the head commit SHA and submit a pull-request review verdict.
 * @param scope - active forge connection scope.
 * @param apiPrefix - repository path prefix (`repos` or `api/v1/repos`).
 * @param events - mapping from normalized verdicts to provider review event names.
 * @param input - review verdict, expected head SHA, and optional body.
 */
export async function submitForgeReview(
  scope: ForgeScope,
  apiPrefix: string,
  events: Readonly<Record<Verdict, string>>,
  input: Parameters<ForgeProduct['submit']>[1],
): Promise<void> {
  const github = apiPrefix === 'repos'
  if (input.comments !== undefined && (!github || input.verdict !== 'comment')) {
    throw new CodeReviewError('CODE_REVIEW_UNAVAILABLE', { en: 'Inline review comments are unavailable.', zh: '此操作不支持行内评审建议。' })
  }
  const pull = await readForgePull(scope, ForgePullBase, apiPrefix, input.key)
  if (!input.head || pull.head.sha !== input.head) throw headMoved()
  if (github) {
    const own = pull.user?.login.toLowerCase() === scope.account.toLowerCase()
    const ability = forgeVerdictAbility(pull.state === 'open', own && input.verdict !== 'comment')
    if (!ability.able && ability.reason) throw new CodeReviewError('CODE_REVIEW_UNAVAILABLE', ability.reason)
  }
  const request = {
    method: 'POST' as const,
    path: `${apiPrefix}/{owner}/{repo}/pulls/{number}/reviews`,
    params: forgeParams(input.key),
    json: {
      event: events[input.verdict], commit_id: input.head, body: input.body ?? '',
      ...input.comments === undefined ? {} : {
        comments: input.comments.map(({ path, line, body }) => ({ path, line, body, side: 'RIGHT' })),
      },
    },
  }
  if (!github) {
    await scope.http.send(request)
    return
  }
  const state = input.verdict === 'approve' ? 'APPROVED' : input.verdict === 'request-changes' ? 'CHANGES_REQUESTED' : 'COMMENTED'
  const review = await scope.http.json(ForgeReviewBase, request)
  if (review.id <= 0 || review.commit_id !== input.head || review.state !== state || !review.submitted_at) {
    throw new CodeReviewError('CODE_REVIEW_FAILED', {
      en: 'GitHub did not confirm this review on that commit. Refresh before sending again.',
      zh: 'GitHub 未确认该提交上的评审。请先刷新，再决定是否重新发送。',
    })
  }
}

/**
 * Reconcile requested reviewers on a pull request by adding newly named accounts and removing unselected ones.
 * @param scope - active forge connection scope.
 * @param apiPrefix - repository path prefix (`repos` or `api/v1/repos`).
 * @param ref - target pull-request reference.
 * @param names - desired reviewer logins.
 */
export async function setForgeReviewers(
  scope: ForgeScope,
  apiPrefix: string,
  ref: ReviewRef,
  names: readonly string[],
): Promise<void> {
  const current = ((await readForgePull(scope, ForgePullBase, apiPrefix, ref)).requested_reviewers ?? []).map(person => person.login)
  const add = names.filter(name => !current.includes(name))
  const remove = current.filter(name => !names.includes(name))
  const path = `${apiPrefix}/{owner}/{repo}/pulls/{number}/requested_reviewers`
  const params = forgeParams(ref)
  if (add.length > 0) await scope.http.send({ method: 'POST', path, params, json: { reviewers: add } })
  if (remove.length > 0) await scope.http.send({ method: 'DELETE', path, params, json: { reviewers: remove } })
}
