/**
 * Data of the `codeReview` Remote namespace: plain JSON for the Code review page. Everything that names a person, a
 * branch, or a text came from a code server or a repository and is untrusted content.
 * @module @moonweaveai/orsus-experimental-code-review/views
 */

import type { WorkspaceFileDiff } from '@moonweaveai/orsus-workspace-changes/types'
import type { LocalText } from '@moonweaveai/orsus-experimental-integrations/types'

export type { LocalText, WorkspaceFileDiff }

/** Where one review lives. The page route is `#/review/<provider>/<repository>/<number>`, each part URL-encoded. */
export interface ReviewKey {
  /** `local`, or the id of a connection to a code server. */
  readonly provider: string
  /** `owner/name` on a code server, a workspace id for local branches. */
  readonly repository: string
  /** Pull request number, or the branch name for local branches. */
  readonly number: string
}

/** Product behind a provider. */
export type ReviewProviderKind = 'local' | 'forgejo' | 'gitea' | 'gitlab' | 'github'

/** State of a review. */
export type ReviewState = 'open' | 'draft' | 'merged' | 'closed'

/** Group of the list. */
export type ReviewGroup = 'needs-you' | 'yours' | 'team'

/** One verdict a member or agent can give. */
export type Verdict = 'approve' | 'request-changes' | 'comment'

/** One way to merge. */
export type MergeMethod = 'merge' | 'squash' | 'rebase'

/** Result of one check or of all of them; `none` means no check reported. */
export type CheckState = 'passed' | 'failed' | 'running' | 'skipped' | 'none'

/** Totals of the checks of one head commit. */
export interface ChecksSummary {
  /** Overall state: failed before running before passed. */
  readonly state: CheckState
  /** Checks that passed. */
  readonly passed: number
  /** Checks that failed. */
  readonly failed: number
  /** Checks still running or waiting. */
  readonly running: number
  /** All checks. */
  readonly total: number
}

/** Size of a review; a value is absent when the server does not say it in a list. */
export interface ReviewCounts {
  /** Added lines. */
  readonly additions?: number
  /** Removed lines. */
  readonly deletions?: number
  /** Changed files. */
  readonly files?: number
  /** Comments. */
  readonly comments?: number
}

/** One row of the list. */
export interface ReviewItem {
  /** Address of the review. */
  readonly key: ReviewKey
  /** Product. */
  readonly kind: ReviewProviderKind
  /** Server or workspace name shown beside the repository. */
  readonly source: string
  /** Repository name for people. */
  readonly repository: string
  /** `#41`, `!7`, or the branch name. */
  readonly reference: string
  /** Title. */
  readonly title: string
  /** Author name. */
  readonly author: string
  /** State. */
  readonly state: ReviewState
  /** Branch with the changes. */
  readonly from: string
  /** Branch that receives them. */
  readonly into: string
  /** Head commit; empty when the list of the server does not say it. */
  readonly head: string
  /** Last change in Unix milliseconds. */
  readonly updatedAt: number
  /** Size. */
  readonly counts: ReviewCounts
  /** Checks; absent when the list does not say them. */
  readonly checks?: ChecksSummary
  /** The viewer's account is the author. */
  readonly mine: boolean
  /** The viewer is asked to review it and has not. */
  readonly needsMe: boolean
  /** Group the list shows it under. */
  readonly group: ReviewGroup
  /** Page on the code server. */
  readonly url?: string
}

/** One list query that failed independently of the other groups. */
export interface ReviewNoticeDetail {
  /** Which lookup could not finish. */
  readonly step: 'requested' | 'authored' | 'involved' | 'repositories' | 'pulls' | 'search'
  /** Affected repository for a single-repository lookup. */
  readonly repository?: string
  /** Stable failure reason. */
  readonly problem: string
  /** Localized explanation without upstream response text. */
  readonly message: LocalText
}

/** A source or part of its list could not be loaded. */
export interface ReviewNotice {
  /** Provider that failed. */
  readonly provider: string
  /** Its name. */
  readonly source: string
  /** Stable reason: an `IntegrationProblem` or `failed`. */
  readonly problem: string
  /** Independent failures, in query order. Absent for a whole-source failure. */
  readonly details?: readonly ReviewNoticeDetail[]
  /** What happened and what to do. */
  readonly message: LocalText
}

/** One connected source of reviews. */
export interface ReviewProviderView {
  /** Provider id as used in {@link ReviewKey.provider}. */
  readonly id: string
  /** Product. */
  readonly kind: ReviewProviderKind
  /** Server or `Local branches`. */
  readonly source: string
  /** Account name on the server; empty for local branches. */
  readonly account: string
}

/** What the list asks for. */
export interface ReviewListRequest {
  /** Words matched against title, repository, author, and number. */
  readonly query?: string
  /** `open` includes drafts and is the default. */
  readonly state?: 'open' | 'merged' | 'closed'
  /** Only one provider. */
  readonly provider?: string
  /** Position returned by the previous page. */
  readonly cursor?: string
  /** Read the servers again instead of using the short cache. */
  readonly refresh?: boolean
}

/** One page of the list. */
export interface ReviewList {
  /** Rows, newest change first within each group, groups in the order needs-you, yours, team. */
  readonly items: readonly ReviewItem[]
  /** Totals per group over all pages. */
  readonly totals: Readonly<Record<ReviewGroup, number>>
  /** Position of the next page; absent on the last. */
  readonly cursor?: string
  /** Sources that were asked. */
  readonly providers: readonly ReviewProviderView[]
  /** Sources with failed or incomplete reads. */
  readonly notices: readonly ReviewNotice[]
  /** True when at least one code server is connected. */
  readonly hasServer: boolean
}

/** Whether the viewer can do one thing, and why not. */
export interface Ability {
  /** The action is available. */
  readonly able: boolean
  /** Why it is off; present exactly when `able` is false. */
  readonly reason?: LocalText
}

/** Everything the viewer can do with one review. */
export interface Abilities {
  /** Submit inline findings together with one review when supported. */
  readonly reviewComments?: Ability
  /** Comment on the whole review. */
  readonly comment: Ability
  /** Comment on a line. */
  readonly lineComment: Ability
  /** Comment on a range of lines. */
  readonly rangeComment: Ability
  /** Answer a thread. */
  readonly reply: Ability
  /** Resolve or reopen a thread. */
  readonly resolve: Ability
  /** Approve. */
  readonly approve: Ability
  /** Request changes. */
  readonly requestChanges: Ability
  /** Merge. */
  readonly merge: Ability
  /** Change labels. */
  readonly labels: Ability
  /** Change reviewers. */
  readonly reviewers: Ability
  /** Start a Session for a review or a fix. */
  readonly askAgent: Ability
  /** Merge methods, the server's default first. */
  readonly methods: readonly MergeMethod[]
}

/** One person asked to review, or who did. */
export interface Reviewer {
  /** Account name on the server, or member name for local branches. */
  readonly name: string
  /** Latest verdict; `requested` while none exists. */
  readonly verdict: 'approved' | 'changes-requested' | 'commented' | 'requested'
  /** Time of the verdict. */
  readonly at?: number
  /** The verdict was given for an older head commit. */
  readonly stale?: boolean
  /** On the review's list of requested reviewers, which `setReviewers` replaces; others only gave a verdict. */
  readonly asked?: boolean
}

/** One label. */
export interface ReviewLabel {
  /** Name. */
  readonly name: string
  /** `#rrggbb`, when the server has one. */
  readonly color?: string
}

/** One check of the head commit. */
export interface ReviewCheck {
  /** Name. */
  readonly name: string
  /** Outcome. */
  readonly state: Exclude<CheckState, 'none'>
  /** Short detail. */
  readonly detail?: string
  /** Page with the log. */
  readonly url?: string
  /** Run time. */
  readonly durationMs?: number
}

/** A task, issue, or Session connected to a review. */
export interface ReviewLink {
  /** What it is. */
  readonly kind: 'issue' | 'task' | 'session'
  /** Entity id, Session id, or issue number. */
  readonly id: string
  /** Text for people. */
  readonly label: string
  /** Page on the code server. */
  readonly url?: string
}

/** One entry of the timeline. */
export interface ReviewActivity {
  /** Id unique inside the review. */
  readonly id: string
  /** What happened. */
  readonly kind: 'comment' | 'review' | 'commit' | 'state'
  /** Who did it. */
  readonly author: string
  /** Markdown text of a comment or review, the subject of a commit, or the new state. */
  readonly body: string
  /** Unix milliseconds. */
  readonly at: number
  /** Verdict of a review. */
  readonly verdict?: Verdict
  /** Commit of a commit entry or of a review. */
  readonly commit?: string
  /** Page on the code server. */
  readonly url?: string
}

/** One review opened. */
export interface ReviewDetail {
  /** Auxiliary reads that failed while the main content remained available. */
  readonly warnings?: readonly LocalText[]
  /** Row facts. */
  readonly item: ReviewItem
  /** Description in Markdown; untrusted. */
  readonly description: string
  /** Reviewers. */
  readonly reviewers: readonly Reviewer[]
  /** Labels on it. */
  readonly labels: readonly ReviewLabel[]
  /** Checks of the head commit. */
  readonly checks: readonly ReviewCheck[]
  /** Linked issues, tasks, and Sessions. */
  readonly linked: readonly ReviewLink[]
  /** Timeline, oldest first. */
  readonly activity: readonly ReviewActivity[]
  /** What the viewer can do. */
  readonly abilities: Abilities
  /** Labels the repository offers. */
  readonly labelChoices: readonly ReviewLabel[]
  /** Accounts that can be asked to review. */
  readonly reviewerChoices: readonly string[]
  /** Files that block the merge, when known. */
  readonly conflicts: readonly string[]
}

/** One changed file. */
export interface ReviewFile {
  /** Path after the change. */
  readonly path: string
  /** Path before a rename. */
  readonly previousPath?: string
  /** Kind of change. */
  readonly status: 'added' | 'modified' | 'deleted' | 'renamed'
  /** Added lines. */
  readonly additions: number
  /** Removed lines. */
  readonly deletions: number
  /** Generated or lock file; the page folds it. */
  readonly generated: boolean
  /** Text difference, or why none is served. */
  readonly diff: WorkspaceFileDiff
}

/** Side of a difference. */
export type DiffSide = 'old' | 'new'

/** One comment of a thread. */
export interface ReviewComment {
  /** Comment id. */
  readonly id: string
  /** Author. */
  readonly author: string
  /** Markdown; untrusted. */
  readonly body: string
  /** Unix milliseconds. */
  readonly at: number
  /** Page on the code server. */
  readonly url?: string
}

/** A conversation on a line. */
export interface ReviewThread {
  /** Thread id. */
  readonly id: string
  /** File. */
  readonly path: string
  /** Side of the line. */
  readonly side: DiffSide
  /** Last line of the range, 1-based. */
  readonly line: number
  /** First line of a range. */
  readonly startLine?: number
  /** Resolved. */
  readonly resolved: boolean
  /** The line no longer exists in the head commit. */
  readonly outdated: boolean
  /** Comments, oldest first. */
  readonly comments: readonly ReviewComment[]
}

/** Differences and line threads of one head commit. */
export interface ReviewFiles {
  /** Auxiliary reads that failed while the main content remained available. */
  readonly warnings?: readonly LocalText[]
  /** Head commit the differences show; send it with comments, verdicts, and merges. */
  readonly head: string
  /** Files in path order. */
  readonly files: readonly ReviewFile[]
  /** True when the review changes more files than were returned. */
  readonly more: boolean
  /** Line threads. */
  readonly threads: readonly ReviewThread[]
}

/** New comment; without `path` it belongs to the whole review. */
export interface CommentRequest {
  /** Review. */
  readonly key: ReviewKey
  /** Text. */
  readonly body: string
  /** File of a line comment. */
  readonly path?: string
  /** Side; defaults to `new`. */
  readonly side?: DiffSide
  /** Last line. */
  readonly line?: number
  /** First line of a range. */
  readonly startLine?: number
  /** Head commit the member saw; required for a line comment. */
  readonly head?: string
}

/** Answer to a thread. */
export interface ReplyRequest {
  /** Review. */
  readonly key: ReviewKey
  /** Thread. */
  readonly thread: string
  /** Text. */
  readonly body: string
}

/** Resolve or reopen a thread. */
export interface ResolveRequest {
  /** Review. */
  readonly key: ReviewKey
  /** Thread. */
  readonly thread: string
  /** New state. */
  readonly resolved: boolean
}

/** A verdict on the head commit the member saw. */
export interface SubmitRequest {
  /** Inline findings for lines on the reviewed head. */
  readonly comments?: readonly { readonly path: string; readonly line: number; readonly body: string }[]
  /** Review. */
  readonly key: ReviewKey
  /** Verdict. */
  readonly verdict: Verdict
  /** Text; required to request changes or to comment. */
  readonly body?: string
  /** Head commit. */
  readonly head: string
}

/** A merge of the head commit the member saw. */
export interface MergeRequest {
  /** Review. */
  readonly key: ReviewKey
  /** Method. */
  readonly method: MergeMethod
  /** Head commit; a moved branch is refused with `code-review/head-moved`. */
  readonly head: string
  /** Commit message; a default is written when absent. */
  readonly message?: string
}

/** Result of a merge. */
export interface MergeResult {
  /** Commit on the receiving branch, when the server says it. */
  readonly commit: string
}

/** Start a Session about a review. */
export interface AskAgentRequest {
  /** Refuse to start if the change no longer points at this commit. */
  readonly head?: string
  /** Review. */
  readonly key: ReviewKey
  /** `review` reads and reports; `fix` changes the branch. */
  readonly intent: 'review' | 'fix'
  /** Extra words of the member. */
  readonly note?: string
}

/** A private first-turn review draft for one unchanged head. */
export interface ReviewDraftResult {
  /** Only a completed first turn with a final answer can be ready. */
  readonly state: 'running' | 'ready' | 'failed'
  /** Plain assistant text in Markdown, present only when ready. */
  readonly body?: string
  /** Commit authorized when the Session started. */
  readonly head: string
  /** The review Session created for this member. */
  readonly sessionId: string
}

/**
 * Methods of the `codeReview` Remote namespace. The caller is the verified Space member of the transport, and that
 * member's click is the consent for a change. Failures arrive as `RemoteError` with the code `code-review/<reason>`.
 */
export interface CodeReviewRemote {
  /** Read a draft from a review Session started by the same member. */
  reviewDraft?(request: { readonly key: ReviewKey; readonly sessionId: string }, signal: AbortSignal): Promise<ReviewDraftResult>
  /** @returns one page of the list. */
  list(request: ReviewListRequest, signal: AbortSignal): Promise<ReviewList>
  /** @returns the address of a pasted link, or null when no connected source has it. */
  resolveLink(request: { readonly url: string; readonly provider?: string }, signal: AbortSignal): Promise<ReviewKey | null>
  /** @returns one review. */
  detail(request: { readonly key: ReviewKey }, signal: AbortSignal): Promise<ReviewDetail>
  /** @returns differences and line threads. */
  files(request: { readonly key: ReviewKey }, signal: AbortSignal): Promise<ReviewFiles>
  /** Add a comment. */
  comment(request: CommentRequest, signal: AbortSignal): Promise<null>
  /** Answer a thread. */
  reply(request: ReplyRequest, signal: AbortSignal): Promise<null>
  /** Resolve or reopen a thread. */
  resolve(request: ResolveRequest, signal: AbortSignal): Promise<null>
  /** Give a verdict. */
  submit(request: SubmitRequest, signal: AbortSignal): Promise<null>
  /** Merge. */
  merge(request: MergeRequest, signal: AbortSignal): Promise<MergeResult>
  /** Replace the labels. */
  setLabels(request: { readonly key: ReviewKey; readonly labels: readonly string[] }, signal: AbortSignal): Promise<null>
  /** Replace the requested reviewers. */
  setReviewers(request: { readonly key: ReviewKey; readonly reviewers: readonly string[] }, signal: AbortSignal): Promise<null>
  /** @returns the id of the started Session. */
  askAgent(request: AskAgentRequest, signal: AbortSignal): Promise<{ readonly sessionId: string }>
}
