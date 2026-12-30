/**
 * One work session per piece of work. Every starter (task, goal, automation, computer job, side chat, CLI worker)
 * asks here for the session of its item, so running the same item again continues the same session.
 * @module @moonweaveai/orsus-api-session-controller/work-session
 */
import { createHash } from 'node:crypto'
import type { Context } from '@moonweaveai/cordis'
import type { Session, SessionId } from '@moonweaveai/orsus-session'
import { brandString } from '@moonweaveai/orsus-brand'
import type { ProjectionDefinition } from '@moonweaveai/orsus-session-projection'
import { RemoteError } from '@moonweaveai/orsus-typert-protocol'
import { z } from 'zod'
import type { SessionCommandController } from './commands.ts'
import {
  assertCallerMayCreateInSpace,
  mayCallerContinueWorkSession,
  readSpaceRoot,
  resolveForWorkSpaceId,
  resolveSpaceCaller,
  type ResolvedSpaceCaller,
} from './space-rights.ts'
import type { SessionForWorkRequest, SessionForWorkValue, SessionWork, SessionWorkKind } from './types.ts'

const KINDS = ['chat', 'message', 'task', 'project', 'goal', 'automation', 'computer', 'side-chat', 'worker'] as const satisfies readonly SessionWorkKind[]

const workSchema: z.ZodType<SessionWork | null> = z.object({
  kind: z.enum(KINDS),
  ref: z.string().min(1),
}).nullable()

/** Folded from `session/work`; listed for cold Sessions so clients can tell the kinds apart. */
export const sessionWorkProjectionDefinition = {
  key: 'sessionWork',
  stateSchema: workSchema,
  init: (): SessionWork | null => null,
  apply: (state, event) => event.type === 'session/work' ? { kind: event.data.kind, ref: event.data.ref } : state,
  wire: { viewSchema: workSchema, view: state => state },
  stateVersion: 1,
} satisfies ProjectionDefinition<'sessionWork', SessionWork | null>

/**
 * The stable identity of one item's work session. A deleted session is succeeded by the next generation.
 * @param kind - what sort of work the item is.
 * @param ref - the item's own identity (task id, goal id, automation id, `<parent session>#<n>`, …).
 * @param generation - how many earlier sessions of this item were deleted.
 * @returns a UUID-shaped Session id derived only from the arguments.
 */
export function workSessionId(kind: SessionWorkKind, ref: string, generation = 0): SessionId {
  const hex = createHash('sha256').update(JSON.stringify(['orsus.work', kind, ref, generation])).digest('hex')
  const variant = ((Number.parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16)
  return brandString<SessionId>(
    `session-${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`)
}

/**
 * Record what a Session works on, once. Starters that build their Agent themselves call this.
 * @param ctx - context carrying the Session projections.
 * @param session - live Session.
 * @param work - kind and item identity.
 */
export function recordSessionWork(ctx: Context, session: Session, work: SessionWork): void {
  const current = ctx.sessionProjections.stateOf(session, 'sessionWork')
  if (current?.kind === work.kind && current.ref === work.ref) return
  session.append('session/work', { kind: work.kind, ref: work.ref }, { ignorable: true })
}

/** Implements "session for <kind, id>". */
export class SessionWorkSessions {
  /** Creations in flight per item: same caller joins the promise, another caller waits for its turn. */
  private readonly pending = new Map<string, { readonly caller: string; readonly promise: Promise<SessionForWorkValue> }>()

  /**
   * @param ctx - Host context carrying Session, persistence, projection, and Workspace services.
   * @param commands - ordinary Session creation and renaming.
   * @param wake - resume a stored Session so it can be marked; `undefined` when it cannot be resumed.
   * @param visible - whether the signed-in member may read a stored Session; every Session when absent.
   */
  constructor(
    private readonly ctx: Context,
    private readonly commands: SessionCommandController,
    private readonly wake?: (sessionId: SessionId) => Promise<Session | undefined>,
    private readonly visible: (sessionId: SessionId) => Promise<boolean> = () => Promise.resolve(true),
  ) {
    ctx.sessionProjections.register(sessionWorkProjectionDefinition)
  }

  /**
   * The derived identity the item's work session has now, for Host starters that must record it before creation.
   * A `keep` link is not considered.
   * @param work - kind and item identity.
   * @returns the identity of the newest generation that was not deleted.
   */
  idFor(work: SessionWork): SessionId {
    const deleted = this.ctx.workspaceRegistry.deletedSessionIds
    let generation = 0
    let sessionId = workSessionId(work.kind, work.ref)
    while (deleted.includes(sessionId)) sessionId = workSessionId(work.kind, work.ref, ++generation)
    return sessionId
  }

  private async stored(sessionId: SessionId): Promise<boolean> {
    return this.ctx.sessions.get(sessionId) !== undefined
      || await this.ctx.get('sessionPersistence')?.stat(sessionId) !== undefined
  }

  private async continueSession(sessionId: SessionId, work: SessionWork): Promise<SessionForWorkValue> {
    const registry = this.ctx.workspaceRegistry
    if (registry.archivedSessionIds.includes(sessionId)) await registry.unarchiveSession(sessionId)
    const session = this.ctx.sessions.get(sessionId) ?? await this.wake?.(sessionId)
    // A Session that already records other work keeps it: the first item it was opened for names it.
    if (session !== undefined && this.ctx.sessionProjections.stateOf(session, 'sessionWork') === null) {
      recordSessionWork(this.ctx, session, { kind: work.kind, ref: work.ref })
    }
    return { sessionId, created: false }
  }

  /**
   * Record what a live Session works on. A Host starter reaches this through the Session Controller service, whose
   * own Context is the starter's there and lacks the projection services.
   * @param session - live Session.
   * @param work - kind and item identity.
   */
  mark(session: Session, work: SessionWork): void {
    recordSessionWork(this.ctx, session, work)
  }

  /**
   * Return the item's work session, creating it on first use. An archived session is restored, a deleted one replaced.
   * @param request - kind, item identity, and what a new session should start with.
   * @param invocation - Remote call that names the caller; the current one by default.
   * @returns the session identity and whether this call created it.
   * @throws RemoteError `gateway/bad-request` for an empty item identity, and every creation failure of `session/create`.
   */
  forWork(request: SessionForWorkRequest, invocation = this.ctx.invocation): Promise<SessionForWorkValue> {
    if (request.ref.trim() === '') {
      return Promise.reject(new RemoteError('gateway/bad-request', 'a work session needs the identity of its item', {}))
    }
    const spaceCaller = resolveSpaceCaller(this.ctx, invocation)
    const spaceId = resolveForWorkSpaceId(
      this.ctx,
      request,
      spaceCaller.kind === 'person' ? spaceCaller.spaceId : undefined,
    )
    try {
      assertCallerMayCreateInSpace(this.ctx, spaceCaller, spaceId, 'session/forWork')
    } catch (error: unknown) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
    const key = JSON.stringify([request.kind, request.ref])
    const caller = JSON.stringify([
      invocation?.peer.principal ?? null,
      spaceCaller.kind === 'person' ? spaceCaller.principalId : spaceCaller.kind,
    ])
    const running = this.pending.get(key)
    if (running !== undefined && running.caller === caller) return running.promise
    const promise = (running === undefined
      ? this.resolve(request, spaceCaller, spaceId, invocation?.peer)
      : running.promise.then(
        () => this.resolve(request, spaceCaller, spaceId, invocation?.peer),
        () => this.resolve(request, spaceCaller, spaceId, invocation?.peer),
      )
    ).finally(() => {
      if (this.pending.get(key)?.promise === promise) this.pending.delete(key)
    })
    this.pending.set(key, { caller, promise })
    return promise
  }

  private async canContinue(
    sessionId: SessionId,
    spaceCaller: ResolvedSpaceCaller,
    spaceId: string | undefined,
  ): Promise<boolean> {
    if (!await this.visible(sessionId)) return false
    return mayCallerContinueWorkSession(this.ctx, sessionId, spaceId, spaceCaller)
  }

  private async resolve(
    request: SessionForWorkRequest,
    spaceCaller: ResolvedSpaceCaller,
    spaceId: string | undefined,
    peer?: NonNullable<Context['invocation']>['peer'],
  ): Promise<SessionForWorkValue> {
    const kept = request.keep
    if (kept !== undefined && !this.ctx.workspaceRegistry.deletedSessionIds.includes(kept)
      && this.ctx.sessions.checkUse(kept, 'open') === undefined
      && await this.stored(kept)
      && await this.canContinue(kept, spaceCaller, spaceId)) {
      return this.continueSession(kept, request)
    }
    // Another member's Session of the same item is neither woken nor returned; this member gets a later generation.
    const deleted = this.ctx.workspaceRegistry.deletedSessionIds
    let sessionId: SessionId
    for (let generation = 0; ; generation++) {
      sessionId = workSessionId(request.kind, request.ref, generation)
      if (deleted.includes(sessionId)) continue
      if (!await this.stored(sessionId)) break
      if (await this.canContinue(sessionId, spaceCaller, spaceId)) return this.continueSession(sessionId, request)
    }
    const created = await this.commands.create(
      {
        sessionId,
        ...(request.workspaceId !== undefined ? { workspaceId: request.workspaceId }
          : request.cwd !== undefined ? { cwd: request.cwd } : {}),
        ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
      },
      peer,
      spaceId === undefined ? undefined : { spaceId },
    ) as { readonly sessionId?: SessionId } | undefined
    const resolvedId = created?.sessionId ?? sessionId
    const session = this.ctx.sessions.get(resolvedId)
    if (session === undefined) {
      throw new RemoteError('gateway/internal', `work session "${resolvedId}" closed while it was created`, {})
    }
    if (spaceCaller.kind === 'person' && spaceId !== undefined) {
      await readSpaceRoot(this.ctx)?.noteSessionStarter?.(spaceId, resolvedId, spaceCaller.principalId)
    }
    recordSessionWork(this.ctx, session, { kind: request.kind, ref: request.ref })
    const title = request.title?.trim()
    if (title !== undefined && title !== '') this.ctx.get('sessionTitle')?.rename(session, title)
    return { sessionId: resolvedId, created: true }
  }
}
