/** State and commands of the Code review page over the `codeReview` Remote namespace. */
import type { RemoteResult } from '@moonweaveai/orsus-typert-protocol'
import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import type {
  AskAgentRequest, CodeReviewRemote, CommentRequest, LocalText, MergeRequest, ReplyRequest, ResolveRequest,
  ReviewDetail, ReviewFiles, ReviewKey, ReviewList, SubmitRequest,
} from '@moonweaveai/orsus-experimental-code-review/types'
import { NO_DRAFTS, type ReviewDrafts } from './drafts.ts'
import { keyId } from './route.ts'

/** The Remote namespace as the browser calls it. */
export type CodeReviewApi = {
  [Method in keyof CodeReviewRemote]: (
    request: Parameters<CodeReviewRemote[Method]>[0],
    signal?: AbortSignal,
  ) => Promise<RemoteResult<Awaited<ReturnType<CodeReviewRemote[Method]>>>>
}

/** Failure code a merge or verdict gets when the head commit moved. */
export const HEAD_MOVED = 'code-review/head-moved'

/** One failed call. */
export interface Failure {
  /** Stable code of the Host. */
  readonly code: string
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

/** Everything the page draws. */
export interface CodeReviewModel {
  readonly online: boolean
  readonly query: string
  readonly state: ListState
  readonly provider?: string | undefined
  readonly list: Loaded<ReviewList>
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
  private listRead: AbortController | undefined
  private detailRead: AbortController | undefined
  private filesRead: AbortController | undefined
  private lifetime = new AbortController()

  /** @param deps - Remote face and navigation of the client context. */
  constructor(private readonly deps: CodeReviewControllerDeps) {
    this.viewedStore = createSnapshotStore<Record<string, string>>(
      {}, deps.viewedStorage === undefined ? undefined : { persist: { name: deps.viewedStorage } },
    )
    this.source = createSnapshotStore<CodeReviewModel>(this.initial(), { flush: 'sync' })
  }

  private initial(): CodeReviewModel {
    return {
      online: true, query: '', state: 'open', list: EMPTY_LOADED, unmatched: false, needs: 0, tab: 'summary',
      detail: EMPTY_LOADED, files: EMPTY_LOADED, busy: false, viewed: this.viewedStore.getSnapshot(), drafts: new Map(),
    }
  }

  private patch(change: Partial<CodeReviewModel>): void {
    this.source.set({ ...this.source.getSnapshot(), ...change })
  }

  /** Forget everything read for the previous member and cancel its reads. */
  reset(): void {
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
   * Read the first page of the list.
   * @param refresh - ask the servers again instead of using the Host's short cache.
   * @param cursor - read the page after this position and append it.
   */
  async loadList(refresh = false, cursor?: string): Promise<void> {
    const read = this.listRead = this.signalFor(this.listRead)
    const { query, state, provider, list } = this.source.getSnapshot()
    this.patch({ list: { loading: true, data: list.data } })
    const result = await this.deps.api.list({
      state,
      ...query.trim() === '' ? {} : { query: query.trim() },
      ...provider === undefined ? {} : { provider },
      ...cursor === undefined ? {} : { cursor },
      ...refresh ? { refresh } : {},
    }, read.signal)
    if (read.signal.aborted) return
    if (!result.ok) {
      this.patch({ list: { loading: false, data: list.data, failure: failureOf(result.error) } })
      return
    }
    const earlier = cursor === undefined ? [] : list.data?.items ?? []
    const value = { ...result.value, items: [...earlier, ...result.value.items] }
    const counts = state === 'open' && query.trim() === '' && provider === undefined
    this.patch({ list: { loading: false, data: value }, ...counts ? { needs: value.totals['needs-you'] } : {} })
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
    const result = await this.deps.api.resolveLink({ url: url.trim() }, this.lifetime.signal)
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
    this.patch({ selected: key, tab: 'summary', detail: EMPTY_LOADED, files: EMPTY_LOADED, failure: undefined, busy: false })
    if (key !== undefined) void this.loadDetail(key)
  }

  /**
   * Switch between the summary and the changes; the changes are read on first use.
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
    this.patch({ busy: true, failure: undefined })
    const result = await send(lifetime)
    const current = this.source.getSnapshot().selected
    if (lifetime.aborted || current === undefined || keyId(current) !== keyId(selected)) return false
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
    if (sessionId !== undefined) this.deps.openSession(sessionId)
    return done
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
