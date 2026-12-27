/** State and commands of the Code review page over the `codeReview` Remote namespace. */
import type { RemoteResult } from '@moonweaveai/orsus-typert-protocol'
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import type {
  AskAgentRequest, CodeReviewRemote, CommentRequest, LocalText, MergeRequest, ReplyRequest, ResolveRequest,
  ReviewDetail, ReviewDraftResult, ReviewFiles, ReviewKey, ReviewList, SubmitRequest,
} from '@moonweaveai/orsus-experimental-code-review/types'
import { NO_DRAFTS, type ReviewDrafts } from './drafts.ts'
import { issueKey, mergeList } from './list-results.ts'
import { en, zh } from './locales.ts'
import type { McpAccount } from './mcp-accounts.ts'
import { keyId } from './route.ts'

/** The Remote namespace as the browser calls it. */
export type CodeReviewApi = {
  [Method in keyof CodeReviewRemote]: (
    request: Parameters<NonNullable<CodeReviewRemote[Method]>>[0],
    signal?: AbortSignal,
  ) => Promise<RemoteResult<Awaited<ReturnType<NonNullable<CodeReviewRemote[Method]>>>>>
}

/** Failure code a merge or verdict gets when the head commit moved. */
export const HEAD_MOVED = 'code-review/head-moved'

/** One failed call. */
export interface Failure {
  /** Stable code of the Host. */
  readonly code: string
  /** Original rejected operation, never rendered as server text. */
  readonly cause?: unknown
  /** Text of the Host; localized when the Host sent both languages. */
  readonly message: string | LocalText
}

/** One value read from the Host. A reload keeps the previous value while it runs. */
export interface Loaded<T> {
  readonly loading: boolean
  readonly data?: T | undefined
  readonly failure?: Failure | undefined
}

/** Which states the list shows. */
export type ListState = 'open' | 'merged' | 'closed'

/** The private draft belongs to this member, source, pull request and reviewed commit. */
export interface AgentReviewState extends ReviewDraftResult {
  readonly failure?: Failure | undefined
  /** Another post requires checking the original request on the code server first. */
  readonly unconfirmed?: boolean
  readonly published?: boolean
  readonly editedBody?: string
}

/** Everything the page draws. */
export interface CodeReviewModel {
  readonly online: boolean
  readonly query: string
  readonly state: ListState
  readonly provider?: string | undefined
  readonly list: Loaded<ReviewList> & {
    readonly dismissed?: boolean
    /** A source-only retry invalidates the previous combined cursor. */
    readonly restartPages?: boolean
  }
  /** The pasted address that matched nothing. */
  readonly unmatched: boolean
  /** Open reviews that wait for the member. */
  readonly needs: number
  readonly selected?: ReviewKey | undefined
  readonly tab: 'summary' | 'changes'
  readonly detail: Loaded<ReviewDetail>
  readonly files: Loaded<ReviewFiles>
  /** A change is being sent. */
  readonly busy: boolean
  /** The last change failed. */
  readonly failure?: Failure | undefined
  /** Signature of each file's difference when the member marked it viewed, by review and path. */
  readonly viewed: Readonly<Record<string, string>>
  /** Unsent input by review, kept while the member looks at another tab, review, or page. */
  readonly drafts: ReadonlyMap<string, ReviewDrafts>
  readonly agentReviews: ReadonlyMap<string, AgentReviewState>
  /** Code servers connected as MCP servers, which the page cannot list without an access token. */
  readonly linked?: readonly McpAccount[] | undefined
}

/** What the controller needs from the client context. */
export interface CodeReviewControllerDeps {
  readonly api: CodeReviewApi
  /** Shows the Session an agent works in. */
  readonly openSession: (sessionId: string) => void
  /** Keeps viewed marks in browser storage under this name; omitted keeps them in memory. */
  readonly viewedStorage?: string | undefined
}

const EMPTY_LOADED = { loading: false } as const

// Only a definite refusal makes it safe to offer another submit without checking the server.
const POST_REFUSALS = new Set([
  'gateway/bad-request', 'code-review/unauthenticated', 'code-review/unknown', 'code-review/unavailable',
  HEAD_MOVED, 'code-review/conflict', 'code-review/invalid', 'code-review/dirty',
])

function failureOf(error: unknown): Failure {
  const record = typeof error === 'object' && error !== null ? error as Record<string, unknown> : {}
  const details = typeof record['details'] === 'object' && record['details'] !== null ? record['details'] as Record<string, unknown> : {}
  const local = details['text']
  const code = typeof record['code'] === 'string' ? record['code'] : 'code-review/failed'
  if (typeof local === 'object' && local !== null && 'en' in local && 'zh' in local) return { code, message: local as LocalText }
  return { code, message: typeof record['message'] === 'string' ? record['message'] : code }
}

/** Holds the page state; every read is cancelled when a newer read replaces it or the member changes. */
export class CodeReviewController {
  /** Synchronous snapshot store holding the current page state. */
  readonly source: SnapshotStore<CodeReviewModel>
  private readonly viewedStore: SnapshotStore<Record<string, string>>
  private readonly dismissedSources = new Set<string>()
  private loadedQuery = ''
  private listRead: AbortController | undefined
  private detailRead: AbortController | undefined
  private filesRead: AbortController | undefined
  private readonly publications = new Set<string>()
  private activeWrite: symbol | undefined
  private lifetime = new AbortController()

  /** @param deps - Remote face and navigation of the client context. */
  constructor(private readonly deps: CodeReviewControllerDeps) {
    this.viewedStore = createSnapshotStore<Record<string, string>>(
      {}, deps.viewedStorage === undefined ? undefined : { persist: { name: deps.viewedStorage } },
    )
    this.source = createSnapshotStore<CodeReviewModel>(this.initial(), { flush: 'sync' })
  }

  private linked: readonly McpAccount[] | undefined

  private initial(): CodeReviewModel {
    return {
      online: true, query: '', state: 'open', list: EMPTY_LOADED, unmatched: false, needs: 0, tab: 'summary',
      detail: EMPTY_LOADED, files: EMPTY_LOADED, busy: false, viewed: this.viewedStore.getSnapshot(),
      drafts: new Map(), agentReviews: new Map(),
      ...this.linked === undefined ? {} : { linked: this.linked },
    }
  }

  private patch(change: Partial<CodeReviewModel>): void {
    this.source.set({ ...this.source.getSnapshot(), ...change })
  }

  /** Forget everything read for the previous member and cancel its reads. */
  reset(): void {
    this.dismissedSources.clear()
    this.publications.clear()
    this.activeWrite = undefined
    this.lifetime.abort()
    this.lifetime = new AbortController()
    this.listRead?.abort()
    this.detailRead?.abort()
    this.filesRead?.abort()
    this.source.set({ ...this.initial(), online: this.source.getSnapshot().online })
  }

  /**
   * Change what the member has typed into one review and not yet sent.
   * @param review - address fragment of the review.
   * @param change - maps the latest input to the new one.
   */
  updateDrafts(review: string, change: (drafts: ReviewDrafts) => ReviewDrafts): void {
    const { drafts } = this.source.getSnapshot()
    this.patch({ drafts: new Map(drafts).set(review, change(drafts.get(review) ?? NO_DRAFTS)) })
  }

  /**
   * Record the code servers that are connected as MCP servers.
   * @param accounts - connected MCP code servers.
   */
  setLinked(accounts: readonly McpAccount[]): void {
    this.linked = accounts
    if (JSON.stringify(accounts) !== JSON.stringify(this.source.getSnapshot().linked ?? [])) this.patch({ linked: accounts })
  }

  /**
   * Record whether the browser has a network; returning reads again.
   * @param online - the browser's answer.
   */
  setOnline(online: boolean): void {
    if (online === this.source.getSnapshot().online) return
    this.patch({ online })
    if (online) void this.reload()
  }

  /**
   * Read the list and the open review again.
   * @param refresh - ask the servers again instead of using the Host's short cache.
   */
  async reload(refresh = false): Promise<void> {
    const { selected, files } = this.source.getSnapshot()
    await Promise.all([
      this.loadList(refresh),
      ...selected === undefined ? [] : [this.loadDetail(selected)],
      ...selected === undefined || files.data === undefined ? [] : [this.loadFiles(selected)],
    ])
  }

  private signalFor(previous: AbortController | undefined): AbortController {
    previous?.abort()
    const next = new AbortController()
    this.lifetime.signal.addEventListener('abort', () => { next.abort() }, { once: true })
    return next
  }

  /**
   * Hide the current problems until they change, or reopen their details.
   * @param dismissed - whether only the toolbar indicator should remain.
   */
  dismissSources(dismissed: boolean): void {
    const { list } = this.source.getSnapshot()
    const data = list.data
    if (data === undefined) return
    for (const issue of data.notices) {
      const key = issueKey(data, issue)
      if (dismissed) this.dismissedSources.add(key)
      else this.dismissedSources.delete(key)
    }
    this.patch({ list: { ...list, dismissed } })
  }

  /**
   * Read the list, keeping other providers when retrying one failed source.
   * @param refresh - bypass the Host cache.
   * @param cursor - append the page after this position, or null to resume the combined list after a source retry.
   * @param source - only retry this provider.
   */
  async loadList(refresh = false, cursor?: string | null, source?: string): Promise<void> {
    const read = this.listRead = this.signalFor(this.listRead)
    const { query, state, provider, list } = this.source.getSnapshot()
    const target = provider === undefined ? source : undefined
    const requested = provider ?? target
    const prior = this.loadedQuery === query.trim() ? list.data : undefined
    this.patch({ list: { ...list, loading: true } })
    const request = {
      state,
      ...query.trim() === '' ? {} : { query: query.trim() },
      ...requested === undefined ? {} : { provider: requested },
    }
    let result = await this.deps.api.list({
      ...request,
      ...cursor === undefined || cursor === null ? {} : { cursor },
      ...refresh ? { refresh } : {},
    }, read.signal)
    const cancelled = (): boolean => read.signal.aborted
    if (cancelled()) return
    if (cursor === null && prior !== undefined) {
      // Source-only cursors never apply to a combined query. Skip pages already on screen.
      const seen = new Set(prior.items.map(item => keyId(item.key)))
      while (result.ok && result.value.cursor !== undefined && result.value.notices.length === 0
        && result.value.items.length > 0 && result.value.items.every(item => seen.delete(keyId(item.key)))) {
        result = await this.deps.api.list({ ...request, cursor: result.value.cursor }, read.signal)
        if (cancelled()) return
      }
    }
    if (!result.ok) {
      this.patch({ list: { ...this.source.getSnapshot().list, loading: false, failure: failureOf(result.error) } })
      return
    }
    if (provider !== undefined && !result.value.providers.some(row => row.id === provider)) {
      this.patch({ provider: undefined, list: EMPTY_LOADED })
      await this.loadList()
      return
    }
    this.loadedQuery = query.trim()
    const value = mergeList(prior, result.value, cursor !== undefined, target)
    const problems = new Set(value.notices.map(issue => issueKey(value, issue)))
    for (const key of this.dismissedSources) if (!problems.has(key)) this.dismissedSources.delete(key)
    const dismissed = problems.size > 0 && this.dismissedSources.size === problems.size
    const restartPages = target !== undefined && (prior?.cursor !== undefined || value.cursor !== undefined || list.restartPages === true)
    const counts = state === 'open' && query.trim() === '' && provider === undefined
    this.patch({ list: { loading: false, data: value, dismissed, restartPages }, ...counts ? { needs: value.totals['needs-you'] } : {} })
  }

  /**
   * Change the search words. A pasted address is opened by {@link openLink} instead.
   * @param query - typed text.
   */
  setQuery(query: string): void {
    this.patch({ query, unmatched: false })
    if (!/^https?:\/\//i.test(query.trim())) void this.loadList()
  }

  /**
   * Show another state or source.
   * @param filter - the chosen values; `provider: undefined` means every source.
   */
  setFilter(filter: { state?: ListState; provider?: string | undefined }): void {
    this.patch({ ...filter, list: EMPTY_LOADED })
    void this.loadList()
  }

  /**
   * Open the review a pasted address points at.
   * @param url - the pasted text.
   * @returns the key when a source has it.
   */
  async openLink(url: string): Promise<ReviewKey | undefined> {
    const { provider } = this.source.getSnapshot()
    const signal = this.lifetime.signal
    const result = await this.deps.api.resolveLink({ url: url.trim(), ...provider === undefined ? {} : { provider } }, signal)
    if (signal.aborted || provider !== this.source.getSnapshot().provider) return undefined
    if (!result.ok) {
      this.patch({ failure: failureOf(result.error) })
      return undefined
    }
    if (result.value === null) {
      this.patch({ unmatched: true })
      return undefined
    }
    this.patch({ query: '', unmatched: false })
    void this.loadList()
    return result.value
  }

  /**
   * Show one review, or none.
   * @param key - the review.
   */
  select(key: ReviewKey | undefined): void {
    const { selected } = this.source.getSnapshot()
    if (key !== undefined && selected !== undefined && keyId(key) === keyId(selected)) return
    this.detailRead?.abort()
    this.filesRead?.abort()
    this.activeWrite = undefined
    this.patch({ selected: key, tab: 'summary', detail: EMPTY_LOADED, files: EMPTY_LOADED, failure: undefined, busy: false })
    if (key !== undefined) {
      void this.loadDetail(key)
      void this.loadFiles(key)
    }
  }

  /**
   * Switch between the summary and the changes. Both use the same line discussions.
   * @param tab - the view.
   */
  setTab(tab: 'summary' | 'changes'): void {
    this.patch({ tab })
    const { selected, files } = this.source.getSnapshot()
    if (tab === 'changes' && selected !== undefined && files.data === undefined && !files.loading) void this.loadFiles(selected)
  }

  /**
   * Fetch the summary and discussion of a review, cancelling any earlier detail read.
   * @param key - the review to read.
   */
  async loadDetail(key: ReviewKey): Promise<void> {
    const read = this.detailRead = this.signalFor(this.detailRead)
    const { data } = this.source.getSnapshot().detail
    this.patch({ detail: { loading: true, data } })
    const result = await this.deps.api.detail({ key }, read.signal)
    if (read.signal.aborted) return
    this.patch({
      detail: result.ok ? { loading: false, data: result.value } : { loading: false, data, failure: failureOf(result.error) },
    })
  }

  /**
   * Fetch the changed files and diffs of a review, cancelling any earlier file read.
   * @param key - the review whose differences are read.
   */
  async loadFiles(key: ReviewKey): Promise<void> {
    const read = this.filesRead = this.signalFor(this.filesRead)
    const { data } = this.source.getSnapshot().files
    this.patch({ files: { loading: true, data } })
    const result = await this.deps.api.files({ key }, read.signal)
    if (read.signal.aborted) return
    this.patch({
      files: result.ok ? { loading: false, data: result.value } : { loading: false, data, failure: failureOf(result.error) },
    })
  }

  /** Forget the last failed change. */
  dismiss(): void {
    this.patch({ failure: undefined })
  }

  /**
   * The head commit the member is looking at.
   * @returns the commit of the shown differences, else of the shown summary.
   */
  head(): string {
    const { files, detail } = this.source.getSnapshot()
    return files.data?.head || detail.data?.item.head || ''
  }

  private async change<T>(send: (signal: AbortSignal) => Promise<RemoteResult<T>>): Promise<boolean> {
    const { selected, busy, online } = this.source.getSnapshot()
    if (selected === undefined || busy || !online) return false
    const lifetime = this.lifetime.signal
    const write = this.activeWrite = Symbol()
    this.patch({ busy: true, failure: undefined })
    let result: RemoteResult<T>
    try {
      result = await send(lifetime)
    } catch (error) {
      if (!lifetime.aborted && this.activeWrite === write) {
        this.patch({ busy: false, failure: {
          code: 'code-review/unconfirmed',
          message: { en: en['action.failed'], zh: zh['action.failed'] },
          cause: error,
        } })
      }
      return false
    }
    if (lifetime.aborted || this.activeWrite !== write) return false
    this.patch({ busy: false, ...result.ok ? {} : { failure: failureOf(result.error) } })
    if (result.ok) void this.reload(true)
    return result.ok
  }

  /**
   * Comment on the review or on lines of it.
   * @param request - the comment.
   * @returns whether it was stored.
   */
  comment(request: CommentRequest): Promise<boolean> {
    return this.change(signal => this.deps.api.comment(request, signal))
  }

  /**
   * Post an answer in a review thread; returns `false` without sending when offline, busy, or no review is selected.
   * @param request - thread target and reply text.
   * @returns whether the answer was stored.
   */
  reply(request: ReplyRequest): Promise<boolean> {
    return this.change(signal => this.deps.api.reply(request, signal))
  }

  /**
   * Change a review thread's resolved state; returns `false` without sending when offline, busy, or no review is selected.
   * @param request - thread target and desired state.
   * @returns whether the thread changed.
   */
  resolve(request: ResolveRequest): Promise<boolean> {
    return this.change(signal => this.deps.api.resolve(request, signal))
  }

  /**
   * Record a review verdict; returns `false` without sending when offline, busy, or no review is selected.
   * @param request - verdict, head commit, and optional body.
   * @returns whether the verdict was recorded.
   */
  submit(request: SubmitRequest): Promise<boolean> {
    return this.change(signal => this.deps.api.submit(request, signal))
  }

  /**
   * Merge the selected review branch; returns `false` without sending when offline, busy, or no review is selected.
   * @param request - review key, head commit, and merge options.
   * @returns whether the branch was merged.
   */
  merge(request: MergeRequest): Promise<boolean> {
    return this.change(signal => this.deps.api.merge(request, signal))
  }

  /**
   * Replace a review's labels; returns `false` without sending when offline, busy, or no review is selected.
   * @param key - review to update.
   * @param labels - full list of label names to apply.
   * @returns whether the labels changed.
   */
  setLabels(key: ReviewKey, labels: readonly string[]): Promise<boolean> {
    return this.change(signal => this.deps.api.setLabels({ key, labels }, signal))
  }

  /**
   * Replace a review's requested reviewers; returns `false` without sending when offline, busy, or no review is selected.
   * @param key - review to update.
   * @param reviewers - full list of reviewer names to apply.
   * @returns whether the reviewers changed.
   */
  setReviewers(key: ReviewKey, reviewers: readonly string[]): Promise<boolean> {
    return this.change(signal => this.deps.api.setReviewers({ key, reviewers }, signal))
  }

  /**
   * Start a Session about the review and show it.
   * @param request - intent and extra words.
   * @returns whether a Session started.
   */
  async askAgent(request: AskAgentRequest): Promise<boolean> {
    let sessionId: string | undefined
    const done = await this.change(async (signal) => {
      const result = await this.deps.api.askAgent(request, signal)
      if (result.ok) sessionId = result.value.sessionId
      return result
    })
    if (done && sessionId !== undefined) this.deps.openSession(sessionId)
    return done
  }

  private putReview(key: ReviewKey, draft: AgentReviewState | undefined): void {
    const agentReviews = new Map(this.source.getSnapshot().agentReviews)
    if (draft === undefined) agentReviews.delete(keyId(key))
    else agentReviews.set(keyId(key), draft)
    this.patch({ agentReviews })
  }

  /**
   * Start one private review without navigating away from the pull request.
   * @param request - Selected review and the commit shown in the confirmation.
   * @returns Whether the first message was accepted.
   */
  async startReview(request: AskAgentRequest): Promise<boolean> {
    const { selected, detail, files, agentReviews } = this.source.getSnapshot()
    const id = keyId(request.key)
    const previous = agentReviews.get(id)
    if (previous && (previous.unconfirmed || this.publications.has(previous.sessionId))) return false
    if (!selected || keyId(selected) !== id || request.intent !== 'review' || !request.head
      || !detail.data?.abilities.askAgent.able || keyId(detail.data.item.key) !== id || detail.data.item.head !== request.head
      || detail.failure || detail.loading
      || (files.data && files.data.head !== request.head) || previous?.state === 'running') return false
    if (this.deps.api.reviewDraft === undefined) return this.askAgent(request)
    const head = request.head
    return this.change(async (signal) => {
      const result = await this.deps.api.askAgent(request, signal)
      if (result.ok && !signal.aborted) {
        this.putReview(request.key, { state: 'running', sessionId: result.value.sessionId, head })
        const current = this.source.getSnapshot().selected
        if (current && keyId(current) === id) this.setTab('summary')
      }
      return result
    })
  }

  /**
   * Follow a single visible draft. Leaving the review stops reads without cancelling the Session.
   * @param key - Selected pull request.
   * @param draft - The running draft being displayed.
   * @returns A disposer for the active read and the next refresh.
   */
  followReview(key: ReviewKey, draft: AgentReviewState): () => void {
    const read = new AbortController()
    const signal = AbortSignal.any([read.signal, this.lifetime.signal])
    let timer: ReturnType<typeof setTimeout> | undefined
    const current = (): boolean => draft.state === 'running' && !signal.aborted
      && this.source.getSnapshot().agentReviews.get(keyId(key)) === draft
    const check = async (): Promise<void> => {
      if (!current() || this.deps.api.reviewDraft === undefined) return
      try {
        const result = await this.deps.api.reviewDraft({ key, sessionId: draft.sessionId }, signal)
        if (!current()) return
        if (!result.ok) {
          this.putReview(key, { ...draft, state: 'failed', failure: failureOf(result.error) })
        } else if (result.value.head !== draft.head || result.value.sessionId !== draft.sessionId) {
          this.putReview(key, { ...draft, state: 'failed' })
        } else if (result.value.state === 'running') {
          timer = setTimeout(() => { void check() }, 2_000)
        } else {
          this.putReview(key, result.value)
        }
      } catch (error) {
        if (current()) this.putReview(key, { ...draft, state: 'failed', failure: failureOf(error) })
      }
    }
    void check()
    return () => { read.abort(); clearTimeout(timer) }
  }

  /**
   * Check the same Session again after a failed read, without sending a new prompt.
   * @param key - Review with the failed draft.
   */
  retryReview(key: ReviewKey): void {
    const draft = this.source.getSnapshot().agentReviews.get(keyId(key))
    if (draft?.state === 'failed') this.putReview(key, { ...draft, state: 'running', failure: undefined })
  }

  /**
   * Keep edits private while navigating between reviews.
   * @param key - Review whose draft was shown.
   * @param body - Edited Markdown.
   */
  editReview(key: ReviewKey, body: string): void {
    const draft = this.source.getSnapshot().agentReviews.get(keyId(key))
    if (draft?.state === 'ready' && !draft.published && !draft.unconfirmed && !this.publications.has(draft.sessionId)) {
      this.putReview(key, { ...draft, editedBody: body })
    }
  }

  /**
   * Remove only the visible private draft, leaving the Session and submitted comments alone.
   * @param key - Address of the draft to remove.
   */
  dismissReview(key: ReviewKey): void {
    const draft = this.source.getSnapshot().agentReviews.get(keyId(key))
    if (draft && !this.publications.has(draft.sessionId)) this.putReview(key, undefined)
  }

  /**
   * Restore preview only after the member checked that the previous submission is absent.
   * @param key - Pull request checked on the server.
   * @param sessionId - Draft whose submission was checked.
   */
  confirmUnpublished(key: ReviewKey, sessionId: string): void {
    const { selected, agentReviews, online, busy, failure } = this.source.getSnapshot()
    const draft = agentReviews.get(keyId(key))
    if (!selected || keyId(selected) !== keyId(key) || !online || busy || !draft?.unconfirmed || sessionId !== draft.sessionId) return
    if (failure && !POST_REFUSALS.has(failure.code)) this.dismiss()
    this.putReview(key, { ...draft, unconfirmed: false })
  }

  /**
   * Publish an explicitly confirmed comment against the commit reviewed by Orsus.
   * @param request - Final Markdown and selected line comments.
   * @returns Whether the server acknowledged this review.
   */
  async publishReview(request: SubmitRequest): Promise<boolean> {
    const { selected, detail, files, agentReviews, busy, online } = this.source.getSnapshot()
    const id = keyId(request.key)
    const draft = agentReviews.get(id)
    if (!selected || keyId(selected) !== id || !online || busy || draft?.state !== 'ready' || draft.published || draft.unconfirmed
      || this.publications.has(draft.sessionId) || !request.body?.trim() || request.verdict !== 'comment'
      || !detail.data?.abilities.comment.able || keyId(detail.data.item.key) !== id
      || detail.data.item.kind === 'local' || detail.failure || detail.loading
      || request.head !== draft.head || request.head !== detail.data.item.head
      || (files.data && files.data.head !== draft.head)
      || (request.comments?.length && (!detail.data.abilities.reviewComments?.able || !files.data))) return false
    const lifetime = this.lifetime.signal
    this.publications.add(draft.sessionId)
    try {
      return await this.change(async (signal) => {
        let result: RemoteResult<null>
        try {
          result = await this.deps.api.submit(request, signal)
        } catch (error) {
          if (!signal.aborted) this.putReview(request.key, { ...draft, unconfirmed: true })
          throw error
        }
        if (!signal.aborted && this.source.getSnapshot().agentReviews.get(id) === draft) {
          if (result.ok) this.putReview(request.key, { ...draft, published: true })
          else if (!POST_REFUSALS.has(result.error.code)) {
            this.putReview(request.key, { ...draft, unconfirmed: true })
          }
        }
        return result
      })
    } finally {
      if (!lifetime.aborted) this.publications.delete(draft.sessionId)
    }
  }

  /**
   * Show a linked Session.
   * @param sessionId - the Session.
   */
  openSession(sessionId: string): void {
    this.deps.openSession(sessionId)
  }

  /**
   * Mark a file viewed or not. A mark holds while the file's difference stays the same.
   * @param path - changed file.
   * @param signature - signature of the difference shown, or `undefined` to remove the mark.
   */
  setViewed(path: string, signature: string | undefined): void {
    const { selected } = this.source.getSnapshot()
    if (selected === undefined) return
    const id = `${keyId(selected)}\n${path}`
    const rest = Object.fromEntries(Object.entries(this.viewedStore.getSnapshot()).filter(([key]) => key !== id))
    const next = signature === undefined ? rest : { ...rest, [id]: signature }
    this.viewedStore.set(next)
    this.patch({ viewed: next })
  }

  /** Cancel every read and write. */
  dispose(): void {
    this.lifetime.abort()
  }
}
