/**
 * The workspace entity cache. It loads each requested kind with `workspace.query`, keeps it current from the `watch`
 * stream, and runs actions and undo through the Remote. Nothing here touches React: containers read it through
 * {@link Source} values that the renderer binds to hooks.
 */

import { createSnapshotStore, type SnapshotStore } from '@moonweaveai/orsus-client-store'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type {
  ActivityFilter, ActivityId, ActivityPage, ActResult, EntityId, EntityPatch, UndoHandle, WorkspaceChange, WorkspaceEntity,
} from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { JsonValue } from '@moonweaveai/orsus-util-values'
import { deriveSource, sameElements } from './select.ts'
import type {
  ActOptions, EntityBase, EntityOf, KindName, KindView, LinkStatus, OptimisticEdit, ReadResult, Source, StoreFailure, StoreResult,
  StoreUndo, SupervisedStream, Unavailable, WorkspaceRemote, WorkspaceState,
} from './types.ts'

const IDLE: KindView = Object.freeze({ status: 'idle', refreshing: false, items: [], byId: new Map() })
const PERSON_KIND = 'person'

/** How long an opening change stream may stay silent before it counts as dead. */
const OPEN_LIMIT_MS = 30_000
/** Beats the Host may miss before an open stream counts as dead. */
const MISSED_BEATS = 3
/** Longest multiple of a silence limit after repeated dead streams. */
const SILENCE_GROWTH = 8
/** First and longest pause before a change stream that failed is opened again. */
const REOPEN_FIRST_MS = 1000
const REOPEN_LIMIT_MS = 30_000
/** Time the Host has to answer the read that tells a failed call apart from a lost connection. */
const PROBE_LIMIT_MS = 5000
/** Pause before an action that did not reach the Host is sent again, while the loss is not yet shown. */
const ACT_RETRY_MS = 1000
/** Times a returning member is looked up again when the Host was not reached, before the cache is given up. */
const MEMBER_READS = 5

/** Options for {@link createWorkspaceStore}. */
export interface WorkspaceStoreOptions {
  /** Entity kinds requested automatically whenever a member lease attaches. */
  readonly preloadKinds?: readonly string[]
  /**
   * Replace the connection to the Host, when a call found it unreachable, or its change stream went silent and either
   * the Host does not answer a read or a restarted stream stays silent too.
   */
  readonly reconnect?: (() => void) | undefined
  /**
   * How long a lost connection stays unannounced: `link` reads `live` that long, an action waits while no member lease
   * is held, and one carrying a `requestId` that did not reach the Host is sent again. Default 0, which reports every
   * loss at once.
   */
  readonly lossNoticeMs?: number | undefined
}

function extractAgentLook(entity: EntityBase): { readonly id: string; readonly avatar?: string | undefined } | undefined {
  const kind = 'kind' in entity && typeof entity.kind === 'string' ? entity.kind : undefined
  if (kind === 'human') return undefined
  const rawAvatar = 'avatar' in entity && typeof entity.avatar === 'string' ? entity.avatar.trim() : ''
  const avatar = rawAvatar === '' ? undefined : rawAvatar
  if (kind !== 'agent' && avatar === undefined) return undefined
  return { id: entity.id, avatar }
}

/** One kind load in progress. `touched` holds entities that a patch changed after the load started. */
interface Flight {
  readonly controller: AbortController
  readonly touched: Set<string>
  promise: Promise<void>
}

/** The change stream of one attached member lease. */
interface Session {
  readonly controller: AbortController
  /** Aborts when the lease ends or the session is detached. */
  readonly signal: AbortSignal
  stream: SupervisedStream<WorkspaceChange>
  pump: Promise<void>
}

/**
 * Reduce a thrown value or a Remote error to data a view can render.
 * @param error - a Remote failure or any thrown value.
 * @returns code and message.
 */
function failureOf(error: unknown): StoreFailure {
  if (error instanceof Error) {
    const code = 'code' in error && typeof error.code === 'string' ? error.code : 'workspace/stream-failed'
    return { code, message: error.message }
  }
  return { code: 'workspace/stream-failed', message: String(error) }
}

function unavailable(error: StoreFailure): Unavailable {
  return { ok: false, status: 'unavailable', reason: { key: 'workspace.unavailable', params: { code: error.code } }, error }
}

const CLOSED: Unavailable = unavailable({ code: 'workspace/store-closed', message: 'The workspace store is closed.' })
const OFFLINE: Unavailable = unavailable({ code: 'workspace/offline', message: 'The connection to the workspace is lost.' })

/** Whether an action failed because the Host was not reached, as opposed to an answer or an error of the Host. */
function unreached(result: StoreResult): boolean {
  return !result.ok && result.status === 'unavailable' && result.reason.params?.['hostError'] === undefined
    && (result.error.code === 'gateway/internal' || result.error.code === OFFLINE.error.code)
}

function viewOf(items: readonly EntityBase[]): Pick<KindView, 'items' | 'byId'> {
  return { items, byId: new Map(items.map(entity => [entity.id, entity])) }
}

/** A `put` that reaches the cache carries its entity: the Remote hydrates it, and one without a value is fetched first. */
function carriesEntity(patch: EntityPatch): patch is EntityPatch & { readonly value: WorkspaceEntity } {
  return patch.op === 'put'
}

function withoutError(view: KindView): KindView {
  const { error, ...rest } = view
  void error
  return rest
}

function upsert(view: KindView, entity: EntityBase): KindView {
  const items = view.byId.has(entity.id) ? view.items.map(item => item.id === entity.id ? entity : item) : [...view.items, entity]
  return { ...view, ...viewOf(items) }
}

function remove(view: KindView, id: string): KindView {
  return view.byId.has(id) ? { ...view, ...viewOf(view.items.filter(item => item.id !== id)) } : view
}

/** Entity cache and action runner of the workspace Remote. Create it with {@link createWorkspaceStore}. */
export class WorkspaceStore implements Source<WorkspaceState> {
  private readonly state: SnapshotStore<WorkspaceState> = createSnapshotStore<WorkspaceState>({ link: 'idle', kinds: {} })
  private readonly lifetime = new AbortController()
  private readonly seen = new Map<string, Map<string, number>>()
  private readonly wanted = new Set<string>()
  private readonly syncedAgentIds = new Set<string>()
  private readonly loads = new Map<string, Flight>()
  private readonly overlays = new Map<object, readonly OptimisticEdit[]>()
  private readonly undos = new Map<string, Promise<StoreResult<null>>>()
  private readonly requests = new Map<string, string>()
  private kinds: Record<string, KindView> = {}
  private link: LinkStatus = 'idle'
  /** The link readers were last told. */
  private shownLink: LinkStatus = 'idle'
  private lossTimer: ReturnType<typeof setTimeout> | undefined
  private readonly lossNoticeMs: number
  private linkError: StoreFailure | undefined
  private version = 0
  private session: Session | undefined
  private queue: Promise<void> = Promise.resolve()
  private resyncing: Promise<void> | undefined
  private again = false
  /** Last position in this stream generation, including the subscription confirmation at sequence 0. */
  private position: { readonly epoch: string; readonly seq: number } | undefined
  private disposed = false
  /** The connection was lost: the cache is shown, unchanged, until a member lease returns. */
  private held = false
  /** The lease of the latest {@link attach} or {@link hold} call. */
  private requested: AbortSignal | undefined
  private readonly reconnect: (() => void) | undefined
  /** Fires when the current stream generation has been silent for too long. */
  private watchdog: ReturnType<typeof setTimeout> | undefined
  /** Silence the Host's beats allow; absent for a Host that sends none. */
  private beatLimit: number | undefined
  private silences = 0
  /** Frames received, to tell whether one arrived while the Host was probed. */
  private frames = 0
  /** The stream was restarted for silence and its replacement has sent nothing yet. */
  private restarted = false
  private reopening: ReturnType<typeof setTimeout> | undefined
  private reopens = 0

  /**
   * @param remote - the Client Remote carrying the `workspace` namespace.
   * @param newRequestId - mints the retry identity of one undo.
   * @param options - optional store initialization settings such as preloaded kinds.
   */
  constructor(
    private readonly remote: WorkspaceRemote,
    private readonly newRequestId: () => string,
    options?: WorkspaceStoreOptions,
  ) {
    for (const kind of options?.preloadKinds ?? []) this.wanted.add(kind)
    this.reconnect = options?.reconnect
    this.lossNoticeMs = options?.lossNoticeMs ?? 0
  }

  /**
   * Read the state for an external-store consumer.
   * @returns the current state; the same object until something changes.
   */
  getSnapshot(): WorkspaceState {
    return this.state.getSnapshot()
  }

  /**
   * Read the state, as the design lab's store does.
   * @returns the current state; the same object until something changes.
   */
  getState(): WorkspaceState {
    return this.state.getSnapshot()
  }

  /**
   * Read the change counter that the lab's `useSyncExternalStore` hooks compare.
   * @returns a counter that grows with every published change.
   */
  getVersion(): number {
    return this.version
  }

  /**
   * Observe state changes.
   * @param listener - called after each published change.
   * @returns unsubscribe.
   */
  subscribe(listener: () => void): () => void {
    return this.state.subscribe(listener)
  }

  /**
   * Read the cache of one kind.
   * @param kind - entity kind.
   * @returns its view; an idle, empty view when the kind was never requested.
   */
  view<K extends KindName>(kind: K): KindView<EntityOf<K>> {
    return viewIn(this.getSnapshot(), kind)
  }

  /**
   * Find one entity.
   * @param kind - entity kind.
   * @param id - entity id.
   * @returns the entity, or undefined when it is not cached.
   */
  find<K extends KindName>(kind: K, id: string): EntityOf<K> | undefined {
    return this.view(kind).byId.get(id)
  }

  /**
   * List the cached entities of a kind.
   * @param kind - entity kind.
   * @returns the entities; the same array until the kind changes.
   */
  all<K extends KindName>(kind: K): readonly EntityOf<K>[] {
    return this.view(kind).items
  }

  /**
   * Derive a value from the state.
   * @param selector - pure function of the state.
   * @param equals - decides whether two results are the same; defaults to `Object.is`.
   * @returns a source for a `hooks` compartment.
   */
  select<S>(selector: (state: WorkspaceState) => S, equals?: (a: S, b: S) => boolean): Source<S> {
    return deriveSource<WorkspaceState, S>(this, selector, equals)
  }

  /**
   * Source of one kind's view, with its loading and error state.
   * @param kind - entity kind.
   * @returns the source.
   */
  selectKind<K extends KindName>(kind: K): Source<KindView<EntityOf<K>>> {
    return this.select(state => viewIn(state, kind))
  }

  /**
   * Source of one entity.
   * @param kind - entity kind.
   * @param id - entity id.
   * @returns the source; its value is undefined while the entity is not cached.
   */
  selectEntity<K extends KindName>(kind: K, id: string): Source<EntityOf<K> | undefined> {
    return this.select(state => viewIn(state, kind).byId.get(id))
  }

  /**
   * Source of the entities of a kind that match a predicate.
   * @param kind - entity kind.
   * @param predicate - pure filter.
   * @returns the source; its array keeps its reference while the matches are the same entities.
   */
  selectList<K extends KindName>(kind: K, predicate: (entity: EntityOf<K>) => boolean): Source<readonly EntityOf<K>[]> {
    return this.select(state => viewIn(state, kind).items.filter(predicate), sameElements)
  }

  /**
   * Source of a per-entity projection, for example an Inbox row with this member's read mark and snooze. Entities
   * arrive as the signed-in member may see them, and the cache is cleared when the member changes, so a projection
   * never shows another member's flags. Each entity is projected once per revision.
   * @param kind - entity kind.
   * @param project - pure function of one entity.
   * @returns the source; unchanged entities keep their projected value.
   */
  project<K extends KindName, V>(kind: K, project: (entity: EntityOf<K>) => V): Source<readonly V[]> {
    const memo = new WeakMap<EntityBase, { readonly value: V }>()
    const projected = (entity: EntityOf<K>): V => {
      const hit = memo.get(entity)
      if (hit !== undefined) return hit.value
      const made = { value: project(entity) }
      memo.set(entity, made)
      return made.value
    }
    return this.select(state => viewIn(state, kind).items.map(projected), sameElements)
  }

  /**
   * Make sure a kind is cached. A kind that is already loaded stays as it is: the stream keeps it current.
   * @param kind - entity kind.
   * @returns after the load settled; a failure is on the kind's view. Resolves at once while no member is attached, and
   * the kind loads when one attaches.
   */
  load(kind: KindName): Promise<void> {
    this.wanted.add(kind)
    const flight = this.loads.get(kind)
    if (flight !== undefined) return flight.promise
    if (this.kinds[kind]?.status === 'ready') return Promise.resolve()
    return this.runLoad(kind)
  }

  /**
   * Reload kinds from the Host.
   * @param kind - the kind to reload; omit it to reload every requested kind.
   * @returns after the reload settled.
   */
  async refetch(kind?: KindName): Promise<void> {
    if (kind === undefined) {
      await this.resync()
      return
    }
    this.wanted.add(kind)
    await this.runLoad(kind)
  }

  /**
   * Read again the kinds among these that were already requested, keeping their entities while the read runs.
   * @param kinds - entity kinds whose Host answer may have changed.
   * @returns after the reads settled; a failure is on the kind's view.
   */
  async reread(kinds: readonly string[]): Promise<void> {
    await Promise.all(kinds.filter(kind => this.wanted.has(kind)).map(kind => this.runLoad(kind)))
  }

  /**
   * Run an action as the signed-in member.
   * @param name - registered action name.
   * @param input - the action's JSON input.
   * @param options - `force` and optimistic edits.
   * @returns the result. An applied result resolves after the changed entities are in the cache.
   */
  async act(name: string, input: JsonValue, options: ActOptions = {}): Promise<StoreResult> {
    if (this.disposed) return CLOSED
    // Only an action the Host can recognize as a repeat is sent again: the first attempt may have arrived.
    const repeatable = typeof input === 'object' && input !== null && !Array.isArray(input) && typeof input['requestId'] === 'string'
    if (this.held && this.lossNoticeMs === 0) return OFFLINE
    const resendUntil = Date.now() + this.lossNoticeMs
    const edits = options.optimistic ?? []
    const overlay = {}
    if (edits.length > 0) {
      this.overlays.set(overlay, edits)
      this.publish()
    }
    try {
      const request = { name, input, ...options.force === undefined ? {} : { force: options.force } }
      const attempt = async (): Promise<StoreResult> => {
        if (this.held) return OFFLINE
        const session = this.session
        const result = await this.remote.workspace.act(request, this.lifetime.signal)
        if (!result.ok) return this.failedCall(failureOf(result.error), session)
        return this.finish(result.value, session)
      }
      let answer = await attempt()
      // While held nothing was sent, so any action may wait.
      while ((answer === OFFLINE || (repeatable && unreached(answer))) && Date.now() + ACT_RETRY_MS <= resendUntil) {
        await new Promise<void>((resolve) => { setTimeout(resolve, ACT_RETRY_MS) })
        answer = await attempt()
      }
      return answer
    } finally {
      if (this.overlays.delete(overlay)) this.publish()
    }
  }

  /**
   * Undo one activity entry as the signed-in member. A repeated call returns the first outcome, and a retry after a
   * transport failure carries the same request id, so the Host runs the undo once.
   * @param id - activity entry of an applied action.
   * @returns the result; `refused` with `undo.changed-since` when a touched entity moved on.
   */
  undo(id: ActivityId): Promise<StoreResult<null>> {
    if (this.disposed) return Promise.resolve(CLOSED)
    if (this.held) return Promise.resolve(OFFLINE)
    const running = this.undos.get(id)
    if (running !== undefined) return running
    const requestId = this.requests.get(id) ?? this.newRequestId()
    this.requests.set(id, requestId)
    const session = this.session
    const call = (async (): Promise<StoreResult<null>> => {
      const result = await this.remote.workspace.undo({ activityId: id, requestId }, this.lifetime.signal)
      if (!result.ok) {
        if (this.session === session) this.undos.delete(id)
        return this.failedCall(failureOf(result.error), session)
      }
      return this.finish(result.value, session)
    })()
    this.undos.set(id, call)
    return call
  }

  /**
   * Read one entity from the Host without caching it. A list omits heavy fields such as a doc's body; this read returns them.
   * @param kind - entity kind.
   * @param id - entity id.
   * @returns the entity as the Host serves it now, null when it does not exist or is not visible, or why it could not be read.
   */
  async read<K extends KindName>(kind: K, id: string): Promise<ReadResult<EntityOf<K> | null>> {
    const result = await this.remote.workspace.get({ kind, id: id as EntityId }, this.lifetime.signal)
    return result.ok ? { ok: true, value: result.value as EntityOf<K> | null } : { ok: false, error: failureOf(result.error) }
  }

  /**
   * Read one page of the activity log. Activity rows are not cached.
   * @param filter - selection and page.
   * @returns the page, or why it could not be read.
   */
  async activity(filter: ActivityFilter): Promise<ReadResult<ActivityPage>> {
    const result = await this.remote.workspace.activity(filter, this.lifetime.signal)
    return result.ok ? { ok: true, value: result.value } : { ok: false, error: failureOf(result.error) }
  }

  /**
   * Follow a member lease: open the change stream and load every requested kind, or clear the cache when the lease is
   * absent or ended. A new lease replaces the previous one, so one member's entities never outlive the member.
   * @param lease - signal that aborts when the member's access ends; undefined when nobody is signed in.
   * @returns after the previous lease is detached and the new stream is started.
   */
  attach(lease: AbortSignal | undefined): Promise<void> {
    this.requested = lease
    const next = this.queue.then(() => this.follow(lease))
    this.queue = next
    return next
  }

  /**
   * Stop following a lease the lost connection ended, keeping loaded entities readable. Writes are refused while
   * held. The next {@link attach} with a lease keeps the cache only for the same member of the same Space.
   * @returns after the stream stopped.
   */
  hold(): Promise<void> {
    if (this.disposed) return this.queue
    this.held = true
    this.requested = undefined
    const next = this.queue.then(() => this.detach(true))
    this.queue = next
    return next
  }

  /**
   * Detach the lease, stop the stream, and refuse later calls. Calls in flight are cancelled.
   * @returns after the stream and every load have stopped.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return this.queue
    this.disposed = true
    this.lifetime.abort()
    return this.attach(undefined)
  }

  private async follow(lease: AbortSignal | undefined): Promise<void> {
    const held = this.held
    this.held = false
    const usable = lease !== undefined && !lease.aborted && !this.disposed
    const keep = held && usable && await this.sameMember(lease)
    if (held && this.requested !== lease) {
      // The connection dropped again during the check: the queued call decides, and the rows stay until then.
      this.held = true
      return
    }
    await this.detach(keep)
    if (lease === undefined || lease.aborted || this.disposed) return
    const controller = new AbortController()
    const stream = this.changeStream()
    const session: Session = { controller, signal: AbortSignal.any([controller.signal, lease]), stream, pump: Promise.resolve() }
    this.session = session
    // Deferred so the access notification that reports a lost connection can hold the cache first.
    lease.addEventListener('abort', () => {
      queueMicrotask(() => { if (this.requested === lease && !this.held) void this.attach(undefined) })
    }, { once: true, signal: controller.signal })
    session.pump = this.pump(session)
    this.setLink('connecting')
  }

  private changeStream(): SupervisedStream<WorkspaceChange> {
    return this.remote.$stream<WorkspaceChange>({
      name: 'workspace changes',
      open: (signal) => {
        this.opened()
        return this.remote.workspace.watch(signal)
      },
      ended: () => new Error('The workspace change stream ended.'),
      carrierFailed: () => { this.setLink('reconnecting') },
    })
  }

  /** Open a failed stream again after a pause that doubles with each failure; the confirmation reloads every kind. */
  private reopenLater(session: Session): void {
    const pause = Math.min(REOPEN_LIMIT_MS, REOPEN_FIRST_MS * 2 ** this.reopens++)
    this.reopening = setTimeout(() => {
      this.background((async () => {
        await session.stream.dispose()
        if (this.session !== session) return
        this.linkError = undefined
        session.stream = this.changeStream()
        // Before the pump: opening the stream moves the link on to `connecting`.
        this.setLink('reconnecting')
        session.pump = this.pump(session)
      })())
    }, pause)
  }

  /** (Re)start the silence watchdog; without a limit the stream is not watched. */
  private watchSilence(limit: number | undefined): void {
    clearTimeout(this.watchdog)
    this.watchdog = limit === undefined
      ? undefined
      // The replacement of a restarted stream also tests the connection, so its wait does not grow.
      : setTimeout(() => { this.silent() }, limit * Math.min(SILENCE_GROWTH, 2 ** (this.silences - Number(this.restarted))))
  }

  /** A half-open connection reports no error, so silence is the only sign of it. */
  private silent(): void {
    const session = this.session
    if (session === undefined) return
    this.setLink('reconnecting')
    this.background(this.recover(session))
  }

  /**
   * Restart only the silent stream. The whole connection is replaced when the Host does not answer a read, or when the
   * restarted stream stays silent: then the carrier of streams is dead although single calls get through.
   */
  private async recover(session: Session): Promise<void> {
    const frames = this.frames
    const answered = await this.hostAnswers()
    if (this.session !== session || this.frames !== frames) return
    const restart = this.reconnect === undefined
      || (answered && !this.restarted && session.stream.restart !== undefined)
    // A restart and the reconnect that follows it count as one silence.
    if (!this.restarted) this.silences++
    this.restarted = restart
    this.watchSilence(OPEN_LIMIT_MS)
    if (restart) session.stream.restart?.()
    else this.reconnect()
  }

  /** Whether the Host answers one read in time. */
  private async hostAnswers(): Promise<boolean> {
    const probe = await this.remote.workspace.query(
      { kind: PERSON_KIND, filter: {} }, AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(PROBE_LIMIT_MS)]),
    )
    return probe.ok || (probe.error.code !== 'gateway/internal' && probe.error.code !== 'gateway/cancelled')
  }

  /**
   * Describe a call the Host did not decide. Only an unreachable Host reads as a lost connection: a Host that answers a
   * following read ran into its own error, which the reason carries.
   */
  private async failedCall(error: StoreFailure, session: Session | undefined): Promise<Unavailable> {
    const failed = unavailable(error)
    // The call was sent and the connection it used was dropped before the answer, so the Host may have acted on it.
    if (!this.disposed && error.code === 'gateway/internal' && (this.held || this.session !== session)) {
      return { ...failed, reason: { key: 'workspace.unavailable', params: { code: error.code, resultUnknown: 'true' } } }
    }
    if (this.disposed || this.held || this.link === 'reconnecting' || error.code === 'gateway/cancelled') return failed
    if (error.code === 'gateway/internal') {
      if (!await this.hostAnswers()) {
        this.reconnect?.()
        return failed
      }
    }
    return { ...failed, reason: { key: 'workspace.unavailable', params: { code: error.code, hostError: error.message } } }
  }

  /** Whether the lease belongs to the member and Space whose entities are cached. */
  private async sameMember(lease: AbortSignal): Promise<boolean> {
    const isSelf = (entity: EntityBase): boolean => 'self' in entity && entity.self === true
    const cached = this.kinds[PERSON_KIND]?.items.find(isSelf)
    if (cached === undefined) return false
    let cursor: string | undefined
    let unanswered = 0
    for (;;) {
      const result = await this.remote.workspace.query({ kind: PERSON_KIND, filter: cursor === undefined ? {} : { cursor } }, lease)
      if (!result.ok) {
        const unreachedHost = result.error.code === 'gateway/internal' || result.error.code === 'gateway/cancelled'
        if (!unreachedHost || this.requested !== lease || lease.aborted || ++unanswered >= MEMBER_READS) return false
        await new Promise<void>((resolve) => { setTimeout(resolve, ACT_RETRY_MS) })
        continue
      }
      if (result.value.items.some(entity => entity.id === cached.id && isSelf(entity))) return true
      cursor = result.value.nextCursor ?? undefined
      if (cursor === undefined) return false
    }
  }

  private async detach(keep: boolean): Promise<void> {
    const session = this.session
    this.session = undefined
    for (const flight of this.loads.values()) flight.controller.abort()
    this.loads.clear()
    this.overlays.clear()
    this.undos.clear()
    this.requests.clear()
    this.again = false
    this.watchSilence(undefined)
    clearTimeout(this.reopening)
    this.beatLimit = undefined
    this.silences = 0
    this.restarted = false
    this.reopens = 0
    if (!keep) {
      this.kinds = {}
      this.syncPersonLooks()
    }
    this.seen.clear()
    this.position = undefined
    this.link = this.disposed ? 'closed' : keep ? 'reconnecting' : 'idle'
    this.linkError = undefined
    this.publish()
    if (session === undefined) return
    session.controller.abort()
    await session.stream.dispose()
    await session.pump
  }

  private async pump(session: Session): Promise<void> {
    try {
      for await (const item of session.stream) {
        this.changed(item.value, session)
        item.accept()
      }
    } catch (error) {
      if (this.session !== session) return
      const failure = failureOf(error)
      // The Host binds a signed-in member to single calls only, so it refuses that member's stream but answers reads.
      if (failure.code === 'workspace/unauthenticated') {
        this.watchSilence(undefined)
        this.background(this.loadWithoutStream(session))
        return
      }
      this.watchSilence(undefined)
      this.linkError = failure
      this.setLink('closed')
      this.reopenLater(session)
    }
  }

  /** Load the requested kinds with single calls. No change is pushed; a refused read stays on its kind view. */
  private async loadWithoutStream(session: Session): Promise<void> {
    await this.resync()
    if (this.session === session) this.setLink('live')
  }

  /** A stream generation began opening. The Host confirms its subscription before the initial reload. */
  private opened(): void {
    this.position = undefined
    this.watchSilence(OPEN_LIMIT_MS)
    this.setLink('connecting')
  }

  /** Load a baseline once the Host is subscribed, then apply batches in order and reload after a gap. */
  private changed(change: WorkspaceChange, session: Session): void {
    const previous = this.position
    const confirmation = change.seq === 0 && change.beat !== true
    this.frames++
    this.restarted = false
    if (confirmation) this.beatLimit = change.heartbeatMs === undefined ? undefined : change.heartbeatMs * MISSED_BEATS
    else {
      this.silences = 0
      this.reopens = 0
    }
    this.watchSilence(this.beatLimit)
    // A frame on a generation given up as silent shows that it lives after all.
    if (this.link === 'reconnecting' && this.position !== undefined) this.setLink('live')
    if (change.beat === true) return
    if (confirmation) {
      this.position = { epoch: change.epoch, seq: change.seq }
      // The Host may have restarted and counts revisions from the start again, so the reload is taken as it comes.
      this.seen.clear()
      this.background(this.resync())
      return
    }
    const sameEpoch = previous?.epoch === change.epoch
    if (previous !== undefined && sameEpoch && change.seq <= previous.seq) return
    const contiguous = previous === undefined || previous.seq === 0
      ? change.seq === 1
      : sameEpoch && change.seq === previous.seq + 1
    this.position = { epoch: change.epoch, seq: change.seq }
    this.background(this.fetchPatches(this.applyPatches(change.patches), session.signal))
    if (!contiguous) this.background(this.resync())
  }

  /** Run detached work whose failure would otherwise vanish; the Remote reports failures as results, so only assembly faults land here. */
  private background(work: Promise<void>): void {
    work.catch((error: unknown) => {
      this.linkError = failureOf(error)
      this.setLink('closed')
    })
  }

  private setLink(link: LinkStatus): void {
    if (this.link === link && link !== 'closed') return
    this.link = link
    this.publish()
  }

  private resync(): Promise<void> {
    if (this.resyncing !== undefined) {
      this.again = true
      return this.resyncing
    }
    const run = this.runResync().finally(() => { this.resyncing = undefined })
    this.resyncing = run
    return run
  }

  private async runResync(): Promise<void> {
    this.again = false
    do {
      await Promise.all([...this.wanted].map(kind => this.runLoad(kind)))
    } while (this.consumeAgain())
    if (this.link === 'connecting' && this.position !== undefined) this.setLink('live')
  }

  /** @returns whether a reload was requested while the last one ran; the request is cleared. */
  private consumeAgain(): boolean {
    const again = this.again
    this.again = false
    return again
  }

  private runLoad(kind: string): Promise<void> {
    const session = this.session
    if (session === undefined) return Promise.resolve()
    this.loads.get(kind)?.controller.abort()
    const controller = new AbortController()
    const flight: Flight = { controller, touched: new Set(), promise: Promise.resolve() }
    this.loads.set(kind, flight)
    const before = this.kindView(kind)
    this.kinds = { ...this.kinds, [kind]: { ...withoutError(before), status: before.status === 'ready' ? 'ready' : 'loading', refreshing: before.items.length > 0 } }
    this.publish()
    flight.promise = this.fetchKind(kind, flight, AbortSignal.any([controller.signal, session.signal]))
    return flight.promise
  }

  private async fetchKind(kind: string, flight: Flight, signal: AbortSignal): Promise<void> {
    const incoming: WorkspaceEntity[] = []
    let cursor: string | undefined
    let failure: StoreFailure | undefined
    do {
      const result = await this.remote.workspace.query({ kind, filter: cursor === undefined ? {} : { cursor } }, signal)
      if (!result.ok) {
        failure = failureOf(result.error)
        break
      }
      incoming.push(...result.value.items)
      cursor = result.value.nextCursor ?? undefined
    } while (cursor !== undefined)
    const current = this.loads.get(kind)
    if (current !== flight) return current?.promise
    this.loads.delete(kind)
    const before = this.kindView(kind)
    this.kinds = {
      ...this.kinds,
      [kind]: failure === undefined
        ? { status: 'ready', refreshing: false, ...viewOf(this.merge(kind, before, incoming, flight.touched)) }
        : { ...before, status: 'error', refreshing: false, error: failure },
    }
    if (kind === PERSON_KIND && failure === undefined) this.syncPersonLooks()
    this.publish()
  }

  /** Combine loaded entities with patches that arrived meanwhile: the higher revision wins, and an entity patched mid-load stays. */
  private merge(
    kind: string, before: KindView, incoming: readonly WorkspaceEntity[], touched: ReadonlySet<string>,
  ): EntityBase[] {
    const seen = this.seenOf(kind)
    const items: EntityBase[] = []
    const listed = new Set<string>()
    for (const entity of incoming) {
      listed.add(entity.id)
      if ((seen.get(entity.id) ?? -1) > entity.rev) {
        const mine = before.byId.get(entity.id)
        if (mine !== undefined) items.push(mine)
        continue
      }
      seen.set(entity.id, entity.rev)
      items.push(entity)
    }
    for (const [id, entity] of before.byId) if (!listed.has(id) && touched.has(id)) items.push(entity)
    for (const id of seen.keys()) if (!listed.has(id) && !touched.has(id)) seen.delete(id)
    return items
  }

  /**
   * Apply patches whose revision is newer than the newest seen for the entity. Kinds nobody requested are ignored.
   * @returns the `put` patches that carry no entity, which the caller fetches.
   */
  private applyPatches(patches: readonly EntityPatch[]): EntityPatch[] {
    const missing: EntityPatch[] = []
    const next = { ...this.kinds }
    let changed = false
    let personChanged = false
    for (const patch of patches) {
      const view = next[patch.kind]
      if (view === undefined) continue
      const seen = this.seenOf(patch.kind)
      if (patch.rev <= (seen.get(patch.id) ?? -1)) continue
      if (patch.op === 'put' && patch.value === undefined) {
        missing.push(patch)
        continue
      }
      seen.set(patch.id, patch.rev)
      this.loads.get(patch.kind)?.touched.add(patch.id)
      next[patch.kind] = carriesEntity(patch) ? upsert(view, patch.value) : remove(view, patch.id)
      changed = true
      if (patch.kind === PERSON_KIND) personChanged = true
    }
    if (changed) {
      this.kinds = next
      if (personChanged) this.syncPersonLooks()
      this.publish()
    }
    return missing
  }

  /** Read the entities of `put` patches that arrived without a value, and reload the kind when a read fails. */
  private async fetchPatches(patches: readonly EntityPatch[], signal: AbortSignal): Promise<void> {
    await Promise.all(patches.map(async (patch) => {
      const result = await this.remote.workspace.get({ kind: patch.kind, id: patch.id }, signal)
      if (!result.ok) {
        if (!signal.aborted) this.background(this.runLoad(patch.kind))
        return
      }
      if (signal.aborted) return
      const entity = result.value
      this.applyPatches([entity === null
        ? { ...patch, op: 'drop' }
        : { kind: patch.kind, id: patch.id, rev: entity.rev, op: 'put', value: entity }])
    }))
  }

  /** Bring an applied result's entities into the cache before the caller sees it, and bind its undo. */
  private async finish<T extends JsonValue | null>(
    result: ActResult<T>,
    session: Session | undefined,
  ): Promise<StoreResult<T>> {
    if (!result.ok) return result
    const { undo, ...applied } = result
    if (this.session !== session) return applied
    const signal = session === undefined ? this.lifetime.signal : session.signal
    await this.fetchPatches(this.applyPatches(result.patches), signal)
    return undo === undefined || this.session !== session ? applied : { ...applied, undo: this.handle(undo) }
  }

  private handle(undo: UndoHandle): StoreUndo {
    return { id: undo.id, label: undo.label, undo: () => this.undo(undo.id) }
  }

  private syncPersonLooks(): void {
    const items = this.kinds[PERSON_KIND]?.items ?? []
    const entries: Array<{ readonly id: string; readonly avatar?: string | undefined }> = []
    const seenIds = new Set<string>()
    const nextSynced = new Set<string>()
    for (const item of items) {
      const look = extractAgentLook(item)
      if (look === undefined) continue
      seenIds.add(look.id)
      entries.push(look)
      if (look.avatar !== undefined) nextSynced.add(look.id)
    }
    for (const prevId of this.syncedAgentIds) {
      if (!seenIds.has(prevId)) entries.push({ id: prevId, avatar: undefined })
    }
    this.syncedAgentIds.clear()
    for (const id of nextSynced) this.syncedAgentIds.add(id)
    if (entries.length > 0) kit.syncAgentLooks(entries)
  }

  private kindView(kind: string): KindView {
    return this.kinds[kind] ?? IDLE
  }

  private seenOf(kind: string): Map<string, number> {
    let seen = this.seen.get(kind)
    if (seen === undefined) {
      seen = new Map()
      this.seen.set(kind, seen)
    }
    return seen
  }

  /**
   * The link to tell readers: a lost one stays `live` until the loss has lasted {@link lossNoticeMs}. A closed or
   * released store is told at once.
   */
  private announcedLink(): LinkStatus {
    if (this.link === 'live' || this.link === 'closed' || this.link === 'idle') {
      clearTimeout(this.lossTimer)
      this.lossTimer = undefined
    } else if (this.link === 'reconnecting' && this.shownLink === 'live' && this.lossNoticeMs > 0) {
      this.lossTimer ??= setTimeout(() => {
        this.lossTimer = undefined
        this.shownLink = this.link
        this.publish()
      }, this.lossNoticeMs)
    }
    if (this.lossTimer === undefined) this.shownLink = this.link
    return this.shownLink
  }

  private publish(): void {
    this.version++
    this.state.set({
      link: this.announcedLink(),
      ...this.linkError === undefined ? {} : { linkError: this.linkError },
      kinds: this.overlays.size === 0 ? this.kinds : this.overlaid(),
    })
  }

  /** The cache with every pending optimistic edit applied to the kinds that are loaded. */
  private overlaid(): Record<string, KindView> {
    const out = { ...this.kinds }
    for (const edits of this.overlays.values()) {
      for (const edit of edits) {
        const view = out[edit.kind]
        if (view === undefined) continue
        out[edit.kind] = edit.value === null ? remove(view, edit.id) : upsert(view, edit.value)
      }
    }
    return out
  }
}

function viewIn<K extends KindName>(state: WorkspaceState, kind: K): KindView<EntityOf<K>> {
  return (state.kinds[kind] ?? IDLE) as KindView<EntityOf<K>>
}

/**
 * Create a store over a Client Remote.
 * @param remote - the Client Remote carrying the `workspace` namespace.
 * @param newRequestId - mints the retry identity of one undo.
 * @param options - optional store initialization settings such as preloaded kinds.
 * @returns the store; call `attach` with a member lease to start it.
 */
export function createWorkspaceStore(
  remote: WorkspaceRemote,
  newRequestId: () => string,
  options?: WorkspaceStoreOptions,
): WorkspaceStore {
  return new WorkspaceStore(remote, newRequestId, options)
}
