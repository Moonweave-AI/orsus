/**
 * A scripted `workspace` Remote: host-side entity lists answer `query` and `get`, every `watch` generation is a source
 * the spec pushes batches into, and the stream supervisor reopens a generation after a scripted carrier drop.
 */
import { RemoteError, type RemoteFailure, type RemoteResult } from '@moonweaveai/orsus-typert-protocol'
import type {
  ActivityFilter, ActivityPage, ActResult, EntityPage, WorkspaceActRequest, WorkspaceChange, WorkspaceEntity, WorkspaceGetRequest,
  WorkspaceQueryRequest, WorkspaceUndoRequest,
} from '@moonweaveai/orsus-experimental-workspace-domain/types'
import { EntityId } from '@moonweaveai/orsus-experimental-workspace-domain/types'
import type { LabelEntity, SupervisedStream, SupervisedStreamOptions, WorkspaceNamespace, WorkspaceRemote } from '../src/client/types.ts'

/** The carrier dropped; the supervisor opens a replacement generation. */
export class CarrierDrop extends Error {}

/** One scripted `watch` generation. */
export class Generation implements AsyncIterable<WorkspaceChange> {
  private readonly queue: Array<{ kind: 'value'; value: WorkspaceChange } | { kind: 'end' } | { kind: 'fail'; error: unknown }> = []
  private wake: (() => void) | undefined

  constructor(readonly signal: AbortSignal) {
    signal.addEventListener('abort', () => { this.wake?.() }, { once: true })
  }

  push(value: WorkspaceChange): void {
    this.queue.push({ kind: 'value', value })
    this.wake?.()
  }

  end(): void {
    this.queue.push({ kind: 'end' })
    this.wake?.()
  }

  fail(error: unknown): void {
    this.queue.push({ kind: 'fail', error })
    this.wake?.()
  }

  async *[Symbol.asyncIterator](): AsyncIterator<WorkspaceChange> {
    while (!this.signal.aborted) {
      const next = this.queue.shift()
      if (next === undefined) {
        await new Promise<void>((resolve) => { this.wake = resolve })
        this.wake = undefined
        continue
      }
      if (next.kind === 'value') yield next.value
      else if (next.kind === 'end') return
      else throw next.error
    }
  }
}

/** A failed Remote call. */
export function failure(code: 'gateway/internal' | 'gateway/cancelled' = 'gateway/internal'): { ok: false; error: RemoteFailure } {
  return { ok: false, error: code === 'gateway/internal' ? new RemoteError('gateway/internal', 'scripted', {}) : new RemoteError('gateway/cancelled', 'scripted', {}) }
}

/** Scripted Remote. Specs read the call logs and replace the handlers. */
export class FakeRemote implements WorkspaceRemote {
  readonly lists = new Map<string, WorkspaceEntity[]>()
  readonly queries: Array<{ kind: string; cursor: string | undefined }> = []
  readonly gets: Array<{ kind: string; id: string }> = []
  readonly acts: WorkspaceActRequest[] = []
  readonly undos: WorkspaceUndoRequest[] = []
  readonly generations: Generation[] = []
  /** Restarts the store asked of its supervised stream. */
  restarts = 0
  readonly accepted: number[] = []
  readonly options: SupervisedStreamOptions<WorkspaceChange>[] = []
  /** Confirm each subscription immediately unless the spec controls when the Host is ready. */
  autoReady = true
  /** Entities per page; `query` follows `nextCursor` until the list ends. */
  pageSize = Number.POSITIVE_INFINITY
  query: (request: WorkspaceQueryRequest) => RemoteResult<EntityPage> | Promise<RemoteResult<EntityPage>> = request => this.page(request)
  get: (request: WorkspaceGetRequest) => RemoteResult<WorkspaceEntity | null> | Promise<RemoteResult<WorkspaceEntity | null>> = request =>
    ({ ok: true, value: this.lists.get(request.kind)?.find(entity => entity.id === request.id) ?? null })
  act: (request: WorkspaceActRequest) => RemoteResult<ActResult> | Promise<RemoteResult<ActResult>> = () => failure()
  undo: (request: WorkspaceUndoRequest) => RemoteResult<ActResult<null>> | Promise<RemoteResult<ActResult<null>>> = () => failure()
  activity: (request: ActivityFilter) => RemoteResult<ActivityPage> = () => ({ ok: true, value: { items: [], nextCursor: null } })
  /** Throw instead of returning a result: an assembly fault. */
  getFault: Error | undefined

  readonly workspace: WorkspaceNamespace = {
    query: async (request) => {
      this.queries.push({ kind: request.kind, cursor: request.filter?.cursor })
      return this.query(request)
    },
    get: async (request) => {
      this.gets.push({ kind: request.kind, id: request.id })
      if (this.getFault !== undefined) throw this.getFault
      return this.get(request)
    },
    act: async (request) => { this.acts.push(request); return this.act(request) },
    undo: async (request) => { this.undos.push(request); return this.undo(request) },
    activity: async request => this.activity(request),
    watch: (signal) => {
      const generation = new Generation(signal)
      this.generations.push(generation)
      if (this.autoReady) generation.push(batch(0, [], ''))
      return generation
    },
  }

  private page(request: WorkspaceQueryRequest): RemoteResult<EntityPage> {
    const list = this.lists.get(request.kind)
    if (list === undefined) return { ok: false, error: new RemoteError('gateway/bad-request', `No owner serves '${request.kind}'`, {}) }
    const start = request.filter?.cursor === undefined ? 0 : list.findIndex(entity => entity.id === request.filter?.cursor) + 1
    const items = list.slice(start, start + this.pageSize)
    const last = items.at(-1)
    return { ok: true, value: { items, nextCursor: last !== undefined && start + items.length < list.length ? last.id : null } }
  }

  private readonly spaceListeners = new Set<(change: { readonly reason: string }) => void>()

  /** Listen for the Host's Space notices. */
  $on(_event: 'space/changed', listener: (change: { readonly reason: string }) => void): () => void {
    this.spaceListeners.add(listener)
    return () => { this.spaceListeners.delete(listener) }
  }

  /** Deliver one `space/changed` notice. */
  spaceChanged(reason: string): void {
    for (const listener of this.spaceListeners) listener({ reason })
  }

  $stream<Item>(options: SupervisedStreamOptions<Item>): SupervisedStream<Item> {
    this.options.push(options as SupervisedStreamOptions<WorkspaceChange>)
    const lifetime = new AbortController()
    const accepted = this.accepted
    let restarted = new AbortController()
    const iterator = (async function* (): AsyncGenerator<{ value: Item; accept(): void }> {
      while (!lifetime.signal.aborted) {
        const current = restarted = new AbortController()
        try {
          const signal = AbortSignal.any([lifetime.signal, current.signal])
          for await (const value of options.open(signal)) yield { value, accept: () => { accepted.push(accepted.length) } }
          if (lifetime.signal.aborted) return
          if (current.signal.aborted) continue
          throw options.ended(true)
        } catch (error) {
          if (lifetime.signal.aborted) return
          if (!(error instanceof CarrierDrop)) throw error
          options.carrierFailed?.(error)
        }
      }
    })()
    return {
      [Symbol.asyncIterator]: () => iterator,
      restart: () => { this.restarts++; restarted.abort() },
      dispose: async () => {
        lifetime.abort()
        await iterator.return(undefined)
      },
    }
  }
}

/** A `label` entity as the store holds it. */
export const entity = (id: string, rev: number, name = id): LabelEntity => ({ id: EntityId(id), rev, name })

/** A `label` entity as the Host serves it. */
export const label = (id: string, rev: number, name = id): WorkspaceEntity => ({ id: id as WorkspaceEntity['id'], rev, name })

/** One change batch. */
export const batch = (seq: number, patches: WorkspaceChange['patches'], epoch = 'e1'): WorkspaceChange => ({ spaceId: 's', epoch, seq, patches })
