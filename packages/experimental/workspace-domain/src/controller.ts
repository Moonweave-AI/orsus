/**
 * Host RPC namespace `workspace`: the one Remote contract for entity queries, actions, undo, activity, and the change
 * stream. Every call takes its actor from the authenticated transport Peer; no request field names who acts.
 * @module @moonweaveai/orsus-experimental-workspace-domain/controller
 */

import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-space'
import { Remote, RemoteError, TypertRemoteService } from '@moonweaveai/orsus-typert-protocol'
import type { VerifiedSpaceMember } from '@moonweaveai/orsus-experimental-space-peer-auth'
import { WorkspaceKindUnknown } from './errors.ts'
import type {
  ActivityFilter, ActivityPage, ActResult, BacklinkEntry, EntityPatch, EntityPage, WorkspaceActor, WorkspaceActRequest,
  WorkspaceBacklinksRequest, WorkspaceChange, WorkspaceEntity, WorkspaceGetRequest, WorkspaceQueryRequest, WorkspaceUndoRequest,
} from './types.ts'

/** Host services the controller reads. */
export const workspaceControllerInject = ['workspaceDomain', 'verifiedSpaceMember'] as const

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Remote controller of the `workspace` namespace; the key is the wire namespace. */
    workspace: WorkspaceController
  }
}

declare module '@moonweaveai/orsus-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The call lacked a verified Space member Peer. */
    'workspace/unauthenticated': {
      readonly reason: string
    }
    /** The request named an entity kind that no owner registered. */
    'workspace/unknown-kind': {
      readonly kind: string
    }
  }
}

function unauthenticated(reason: string): RemoteError<'workspace/unauthenticated'> {
  return new RemoteError('workspace/unauthenticated', `Space peer authentication required: ${reason}`, { reason })
}

function unknownKind(kind: string): RemoteError<'workspace/unknown-kind'> {
  return new RemoteError('workspace/unknown-kind', `No owner serves the workspace kind '${kind}'.`, { kind })
}

/** How long an idle change stream stays quiet before a beat; the confirmation tells the Client. */
const WATCH_HEARTBEAT_MS = 10_000

/** Controller of the `workspace` namespace. */
export class WorkspaceController extends TypertRemoteService {
  static readonly inject = workspaceControllerInject

  /** @param ctx - Host context carrying the services in {@link workspaceControllerInject}. */
  constructor(ctx: Context) {
    super(ctx, 'workspace')
  }

  /* oxlint-disable typescript/require-await -- async turns synchronous authorization failures into rejections */
  /**
   * List the entities of one kind that the caller may read.
   * @param request - kind and optional filter.
   * @param signal - cancels the call.
   * @returns one page.
   */
  @Remote('query')
  async query(request: WorkspaceQueryRequest, signal: AbortSignal): Promise<EntityPage> {
    signal.throwIfAborted()
    return this.read(request.kind, domain => domain.query(request.kind, request.filter ?? {}, this.actor().actor))
  }

  /**
   * Read one entity.
   * @param request - kind and id.
   * @param signal - cancels the call.
   * @returns the entity, or null when it does not exist or the caller may not read it.
   */
  @Remote('get')
  async get(request: WorkspaceGetRequest, signal: AbortSignal): Promise<WorkspaceEntity | null> {
    signal.throwIfAborted()
    return this.read(request.kind, domain => domain.get(request.kind, request.id, this.actor().actor) ?? null)
  }

  /**
   * Run one action as the caller.
   * @param request - action name, input, and `force`.
   * @param signal - cancels the call before the action starts.
   * @returns the result; its `patches` also arrive on the stream.
   */
  @Remote('act')
  async act(request: WorkspaceActRequest, signal: AbortSignal): Promise<ActResult> {
    signal.throwIfAborted()
    const { actor } = this.actor()
    return this.ctx.workspaceDomain.act(request.name, request.input, actor, { force: request.force === true })
  }

  /**
   * Undo one activity entry as the caller.
   * @param request - the entry returned in an `undo` handle.
   * @param signal - cancels the call before the undo starts.
   * @returns the result; `undo.changed-since` when a touched entity moved on.
   */
  @Remote('undo')
  async undo(request: WorkspaceUndoRequest, signal: AbortSignal): Promise<ActResult<null>> {
    signal.throwIfAborted()
    const { actor } = this.actor()
    return this.ctx.workspaceDomain.undo(request.activityId, actor, request.requestId)
  }

  /**
   * Read the Space's workspace activity, newest first.
   * @param request - selection and page.
   * @param signal - cancels the call.
   * @returns one page.
   */
  @Remote('activity')
  async activity(request: ActivityFilter, signal: AbortSignal): Promise<ActivityPage> {
    signal.throwIfAborted()
    return this.ctx.workspaceDomain.activity(request, this.actor().actor)
  }

  /**
   * Read inbound backlinks pointing at one target entity in the caller's Space.
   * @param request - target entity kind and id.
   * @param signal - cancels the call.
   * @returns inbound backlink entries visible to the caller.
   */
  @Remote('backlinks')
  async backlinks(request: WorkspaceBacklinksRequest, signal: AbortSignal): Promise<readonly BacklinkEntry[]> {
    signal.throwIfAborted()
    return this.ctx.workspaceDomain.backlinksOf({ kind: request.kind, id: request.id }, this.actor().actor)
  }
  /* oxlint-enable typescript/require-await */

  /**
   * Stream the Space's changes while the call stays open. The first frame has `seq: 0` and confirms that the Host is
   * subscribed. A `beat` frame follows whenever `heartbeatMs` passed without a frame, so a Client notices a connection that
   * died without an error. A `put` carries the entity as this caller may read it. A patch for an unreadable entity is left out, unless
   * the change also changed who may read it: then the caller receives a `drop`.
   * @param signal - ends the stream.
   * @returns the subscription confirmation followed by batches in commit order.
   */
  @Remote({ mode: 'stream' })
  async *watch(signal: AbortSignal): AsyncIterable<WorkspaceChange> {
    signal.throwIfAborted()
    const { member, peer } = this.actor()
    const queue: WorkspaceChange[] = []
    let wake: (() => void) | undefined
    let streamEpoch = ''
    let streamSeq = 0
    const onAbort = (): void => { wake?.() }
    const stop = this.ctx.workspaceDomain.watch((change) => {
      if (change.spaceId !== member.spaceId) return
      queue.push(change)
      wake?.()
    })
    const stopSpace = this.ctx.on('space/changed', ({ reason }) => {
      if (reason === 'local-organization-bound') wake?.()
    })
    signal.addEventListener('abort', onAbort, { once: true })
    // Restarted by each frame sent, never by a change that yields none, so such changes cannot put off a beat.
    const beat: { due: boolean; timer?: ReturnType<typeof setTimeout> } = { due: false }
    const restartBeat = (): void => {
      clearTimeout(beat.timer)
      beat.due = false
      beat.timer = setTimeout(() => {
        beat.due = true
        wake?.()
      }, WATCH_HEARTBEAT_MS)
    }
    try {
      restartBeat()
      yield { spaceId: member.spaceId, epoch: '', seq: 0, patches: [], heartbeatMs: WATCH_HEARTBEAT_MS }
      while (!signal.aborted) {
        const current = this.ctx.verifiedSpaceMember(peer)
        if (current?.spaceId !== member.spaceId || current.principalId !== member.principalId) return
        if (beat.due) {
          restartBeat()
          yield { spaceId: member.spaceId, epoch: streamEpoch, seq: streamSeq, patches: [], beat: true }
          continue
        }
        const next = queue.shift()
        if (next === undefined) {
          await new Promise<void>((resolve) => { wake = resolve })
          wake = undefined
          continue
        }
        const patches = this.hydrate(next.patches, { kind: 'human', id: member.principalId, spaceId: member.spaceId })
        if (patches.length > 0) {
          if (next.epoch !== streamEpoch) {
            streamEpoch = next.epoch
            streamSeq = 0
          }
          restartBeat()
          yield { ...next, seq: ++streamSeq, patches }
        }
      }
    } finally {
      clearTimeout(beat.timer)
      signal.removeEventListener('abort', onAbort)
      stopSpace()
      stop()
    }
  }

  private hydrate(patches: readonly EntityPatch[], actor: WorkspaceActor): EntityPatch[] {
    return patches.flatMap((patch): EntityPatch[] => {
      if (patch.op === 'drop') return [patch]
      try {
        const { access, ...ref } = patch
        const value = this.ctx.workspaceDomain.get(patch.kind, patch.id, actor)
        if (value !== undefined) return [{ ...ref, value }]
        return access === true ? [{ ...ref, op: 'drop' }] : []
      } catch (error) {
        if (error instanceof WorkspaceKindUnknown) return []
        throw error
      }
    })
  }

  private read<T>(kind: string, run: (domain: Context['workspaceDomain']) => T): T {
    try {
      return run(this.ctx.workspaceDomain)
    } catch (error) {
      if (error instanceof WorkspaceKindUnknown) throw unknownKind(kind)
      throw error
    }
  }

  private actor(): { readonly actor: WorkspaceActor; readonly member: VerifiedSpaceMember; readonly peer: NonNullable<Context['invocation']>['peer'] } {
    const invocation = this.ctx.invocation
    if (invocation === undefined) throw unauthenticated('invocation context is missing')
    const member = this.ctx.verifiedSpaceMember(invocation.peer)
    if (member === undefined) throw unauthenticated('authenticated Space member peer is required')
    return { actor: { kind: 'human', id: member.principalId, spaceId: member.spaceId }, member, peer: invocation.peer }
  }
}
