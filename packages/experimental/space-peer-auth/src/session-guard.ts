/**
 * Host admission for Session actions. In a Session that belongs to a Space, only an owner, admin, or member may send,
 * stop, or answer, and only a manager may restore another member's Session. A Session outside every Space is shown in the
 * earliest one, so a guest of that Space may only read it; for everyone else it is not restricted.
 * @module @moonweaveai/orsus-experimental-space-peer-auth/session-guard
 */

import { hostname } from 'node:os'
import type { Context } from '@moonweaveai/cordis'
import { mayActInSession, mayRestoreSession } from '@moonweaveai/orsus-space'
import type { MemberRole } from '@moonweaveai/orsus-space/types'
import type { RemoteCallAdmission, RemoteCallVerdict } from '@moonweaveai/orsus-typert-protocol'

/**
 * Who is calling. `host` is the person at this computer without a signed-in account; `person` is a signed-in account or
 * member, `local` when they are at this computer.
 */
export type SessionCaller =
  /** The person at this computer without an account; `principalId` is the one human owner of the selected Space. */
  | { readonly kind: 'host'; readonly principalId?: string }
  | { readonly kind: 'person'; readonly principalId: string; readonly local: boolean }
  | { readonly kind: 'unknown' }

interface MountedProjectSessions {
  authorize(
    call: RemoteCallAdmission, project: { readonly spaceId: string; readonly mountId: string | null },
    workspace: { readonly id: string; readonly path: string },
  ): { verify(): void; bind(sessionId: string): Promise<void> }
}

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Resolve a mounted project's writer and bind a fresh Session to the authorized Space. */
    mountedProjectSessions: MountedProjectSessions
  }
}

function mountedSessions(ctx: Context): MountedProjectSessions {
  return {
    authorize(call, project, workspace) {
      const { spaceId, mountId } = project
      const root = ctx.get('spaceRoot')
      const denied = () => new Error('The project is unavailable or no longer writable in this Space.')
      if (!root) throw denied()
      const check = (): { actor: string; mount: string } => {
        const member = ctx.verifiedSpaceMember(call.peer)
        if (member === undefined || member.spaceId !== spaceId) throw denied()
        const actor = member.principalId
        const mount = ctx.spaceRegistry.authorizeProject(spaceId, mountId, actor)
        ctx.spaceRegistry.assertMountWriter(mount.id, hostname())
        const owningSpace = root.locatePath(workspace.path)?.spaceId
        if (mount.directoryWorkspaceId !== workspace.id || (owningSpace !== undefined && owningSpace !== spaceId)) throw denied()
        return { actor, mount: mount.id }
      }
      const approved = check()
      const verify = (sessionId?: string): void => {
        const current = check()
        const bound = sessionId === undefined ? undefined : root.spaceOfSession(sessionId)
        if (current.actor !== approved.actor || current.mount !== approved.mount) throw denied()
        if (bound !== undefined && bound !== spaceId) throw denied()
      }
      return {
        verify,
        async bind(sessionId) {
          verify(sessionId)
          await root.noteSessionStarter(spaceId, sessionId, approved.actor)
          verify(sessionId)
        },
      }
    },
  }
}

/** Remote endpoints that send to, stop, approve, or widen access in the Session their arguments name. */
const SESSION_ACTIONS: ReadonlySet<string> = new Set([
  'session/prompt', 'session/updateQueue', 'session/sideChat', 'session/cancel', 'session/restore', 'session/fork', 'session/allowFolder', 'session/repair',
  'commands/execute', 'subagents/prompt', 'subagents/interruptByParent', 'job/kill',
  'goals/create', 'goals/edit', 'goals/pause', 'goals/resume', 'goals/complete', 'goals/clear',
  'schedule/createFromForm', 'schedule/update', 'schedule/runNow', 'schedule/setPaused',
  'environmentView/startTakeover', 'environmentView/setTakeoverBrowsing', 'environmentView/setPaused', 'mcpApps/callTool',
  'terminal/create', 'terminal/attach', 'terminal/close',
  'permissionPresets/resolvePendingApproval', 'userQuestions/answer',
  'event:approval/request', 'event:user-questions/request',
])

/** Endpoints that put a prompt into a Session and therefore must respect per-member work Session ownership. */
const WORK_PROMPT_ACTIONS: ReadonlySet<string> = new Set([
  'session/prompt', 'session/updateQueue', 'subagents/prompt',
])

/** Calls that answer an approval in the conversation. */
const APPROVAL_ANSWERS: ReadonlySet<string> = new Set(['permissionPresets/resolvePendingApproval', 'event:approval/request'])

/** Argument names that address a Session, at the top level or inside `request`. */
const SESSION_KEYS = ['sessionId', 'agentId', 'childSessionId', 'parentSessionId'] as const

/** Argument names that say who acts. */
const ACTOR_KEYS = ['actorId', 'authorId'] as const

/** What the guard reads from the Host. */
export interface SessionGuardPorts {
  /** @returns who the calling Peer is. */
  readonly caller: (call: RemoteCallAdmission) => SessionCaller
  /** @returns whether the signed-in account may see the Session. */
  readonly ownsSession: (sessionId: string) => Promise<boolean>
}

/** The pending approvals of the approval service, read without depending on its package. */
interface ApprovalLookup {
  listPending(): readonly { readonly requestId: string; readonly sessionId: string }[]
  noteAnsweringPerson(requestId: string, by: string): boolean
}

/** Title reads of the Session services, without depending on their packages. */
interface LiveSessionTitles {
  get(sessionId: string): unknown
}
interface SessionTitleReader {
  get(session: unknown): { readonly title: string } | undefined
}
interface SessionProjectionReader {
  projections(
    request: { readonly sessionId: string }, signal: AbortSignal,
  ): Promise<{ readonly values: Readonly<Record<string, unknown>> } | null>
}

/** How long a stored Session's title may take to read before the request goes on without it. */
const TITLE_READ_TIMEOUT_MS = 5_000

/** Services the guard uses when the profile mounts them. */
interface OptionalServices {
  readonly approval: ApprovalLookup
  readonly sessionController: SessionProjectionReader
  readonly sessions: LiveSessionTitles
  readonly sessionTitle: SessionTitleReader
}

function optional<K extends keyof OptionalServices>(ctx: Context, key: K): OptionalServices[K] | undefined {
  return (ctx as Context & { get(key: string): unknown }).get(key) as OptionalServices[K] | undefined
}

function approvals(ctx: Context): ApprovalLookup | undefined {
  return optional(ctx, 'approval')
}

/**
 * Titles of the Sessions that edit requests name. The Space registry asks synchronously, so a title that only storage
 * holds is read before the call that needs it.
 */
function sessionTitles(ctx: Context) {
  const stored = new Map<string, string>()
  const known = new Set<string>()
  return {
    /** @returns whether the id names a Session this Host holds or has read. */
    exists: (sessionId: string): boolean => known.has(sessionId) || optional(ctx, 'sessions')?.get(sessionId) !== undefined,
    async load(sessionId: string): Promise<void> {
      const reader = optional(ctx, 'sessionController')
      if (reader === undefined) return
      try {
        const answer = await reader.projections({ sessionId }, AbortSignal.timeout(TITLE_READ_TIMEOUT_MS))
        if (answer !== null) known.add(sessionId)
        const title = answer?.values['title']
        if (typeof title === 'string') stored.set(sessionId, title)
      } catch (error) {
        // The request is still filed and decidable; it shows the Session as one without a title.
        ctx.logger.warn('the title of a requested Session could not be read: %o', error)
      }
    },
    /** @returns the title, empty when the Session has none: each reader words that in its language, and never shows an id. */
    of(sessionId: string): string {
      const session = optional(ctx, 'sessions')?.get(sessionId)
      const live = session === undefined ? undefined : optional(ctx, 'sessionTitle')?.get(session)?.title
      return (live ?? stored.get(sessionId) ?? '').trim()
    },
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** @returns the Sessions one call addresses. */
function addressedSessions(ctx: Context, call: RemoteCallAdmission): readonly string[] {
  const records = isRecord(call.args['request']) ? [call.args, call.args['request']] : [call.args]
  const ids = records.flatMap(record => SESSION_KEYS.flatMap((key) => {
    const value = record[key]
    return typeof value === 'string' && value !== '' ? [value] : []
  }))
  if (call.endpoint === 'permissionPresets/resolvePendingApproval') {
    const pending = approvals(ctx)?.listPending().find(entry => entry.requestId === call.args['requestId'])
    if (pending !== undefined) ids.push(pending.sessionId)
  }
  return ids
}

function roleIn(ctx: Context, spaceId: string, principalId: string): MemberRole | undefined {
  return ctx.spaceRegistry.listMembers(spaceId)
    .find(member => member.principalId === principalId && member.status === 'active')?.role
}

/** @returns the earliest active Space, whose pages also show the Sessions outside every Space. */
function earliestSpace(ctx: Context): string | undefined {
  return ctx.spaceRegistry.listSpaces()
    .filter(space => !space.archived && space.lifecycle === 'active')
    .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))[0]?.id
}

/**
 * Resolve the active Space for a caller: (1) localOrganizationSpace owner when the caller is an active member,
 * (2) caller's visible active Spaces, (3) earliest active Space fallback for legacy/unrestricted Hosts.
 */
function resolveCallerSpace(ctx: Context, caller: SessionCaller): string | undefined {
  const bound = (getOptional(ctx, 'localOrganizationSpace') as { readOwner?(): { readonly spaceId: string; readonly principalId: string } | undefined } | undefined)?.readOwner?.()
  if (bound !== undefined) {
    if (caller.kind === 'host') return bound.spaceId
    if (caller.kind === 'person' && roleIn(ctx, bound.spaceId, caller.principalId) !== undefined) {
      return bound.spaceId
    }
  }
  const visible = (ctx.spaceRegistry as {
    visibleSpaces?(actorId: string | null, includeArchived?: boolean): readonly {
      readonly id: string
      readonly createdAt: string
      readonly archived: boolean
      readonly lifecycle: string
    }[]
  }).visibleSpaces?.(caller.kind === 'person' ? caller.principalId : null)
  if (visible !== undefined && visible.length > 0) {
    const active = visible
      .filter(space => !space.archived && space.lifecycle === 'active')
      .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
    if (active[0] !== undefined) return active[0].id
  }
  return earliestSpace(ctx)
}

/** Name the person who answers an approval in the conversation: what follows the answer has to know who allowed it. */
function noteAnsweringPerson(ctx: Context, call: RemoteCallAdmission, caller: SessionCaller): void {
  const requestId = call.args['requestId']
  if (!APPROVAL_ANSWERS.has(call.endpoint) || typeof requestId !== 'string') return
  if (caller.kind === 'unknown' || caller.principalId === undefined) return
  approvals(ctx)?.noteAnsweringPerson(requestId, caller.principalId)
}

interface SpaceChatLookup {
  groupHoldsSession?(sessionId: string, member: { readonly kind: 'human'; readonly principal: string }): boolean
}

interface ResidentBindingLookup {
  boundResidentId?(sessionId: string): string | undefined
}

interface ProjectionLookup {
  stateOf?(session: unknown, key: string): unknown
}

function getOptional(ctx: Context, key: string): unknown {
  return (ctx as Context & { get(name: string): unknown }).get(key)
}

function isSharedGroupSession(ctx: Context, sessionId: string, principalId: string): boolean {
  const chat = (getOptional(ctx, 'spaceChat') as SpaceChatLookup | undefined)
  return chat?.groupHoldsSession?.(sessionId, { kind: 'human', principal: principalId }) === true
}

async function isWorkSession(ctx: Context, sessionId: string): Promise<boolean> {
  const live = optional(ctx, 'sessions')?.get(sessionId)
  if (live !== undefined && (getOptional(ctx, 'sessionProjections') as ProjectionLookup | undefined)?.stateOf?.(live, 'sessionWork') != null) {
    return true
  }
  const registry = ctx.spaceRegistry as {
    getSessionWorkSet?(id: string): unknown
    getSessionRun?(id: string): unknown
  }
  if (registry.getSessionWorkSet?.(sessionId) !== undefined || registry.getSessionRun?.(sessionId) !== undefined) {
    return true
  }
  if ((getOptional(ctx, 'workspaceComms') as ResidentBindingLookup | undefined)?.boundResidentId?.(sessionId) !== undefined) {
    return true
  }
  if ((getOptional(ctx, 'residentBindings') as ResidentBindingLookup | undefined)?.boundResidentId?.(sessionId) !== undefined) {
    return true
  }
  if (live === undefined) {
    const reader = optional(ctx, 'sessionController')
    if (reader !== undefined) {
      const projected = await reader.projections({ sessionId }, AbortSignal.timeout(TITLE_READ_TIMEOUT_MS)).catch(() => null)
      if (projected?.values['sessionWork'] != null) return true
    }
  }
  return false
}

function sameSessionOwner(ctx: Context, starter: string, principalId: string): boolean {
  if (starter === principalId) return true
  const isLocal = (id: string): boolean => id === 'owner' || ctx.spaceRegistry.isLocalOwnerPrincipal(id)
  return isLocal(starter) && isLocal(principalId)
}

function isHostOwnerOfSpace(ctx: Context, spaceId: string | undefined, principalId: string): boolean {
  if (spaceId !== undefined && ctx.spaceRegistry.hasLeftSpace(spaceId, principalId)) return false
  if (principalId === 'owner' || ctx.spaceRegistry.isLocalOwnerPrincipal(principalId)) return true
  if (spaceId === undefined) return false
  const members = ctx.spaceRegistry.listMembers(spaceId).filter(member => member.status === 'active')
  if (members.some(member => ctx.spaceRegistry.isLocalOwnerPrincipal(member.principalId))) return false
  const owners = members.filter(member => member.role === 'owner')
  return owners.length === 1 && owners[0]?.principalId === principalId
}

function forWorkRefusal(ctx: Context, call: RemoteCallAdmission, caller: SessionCaller): string | undefined {
  if (caller.kind === 'host') return undefined
  if (caller.kind === 'unknown') return 'space-not-a-member'
  const root = ctx.get('spaceRoot')
  const fields = isRecord(call.args['request']) ? call.args['request'] : call.args
  let spaceId = typeof fields['keep'] === 'string' ? root?.spaceOfSession(fields['keep']) : undefined
  if (spaceId === undefined && typeof fields['ref'] === 'string' && fields['ref'].startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(fields['ref'])
      if (Array.isArray(parsed) && typeof parsed[0] === 'string') {
        const candidate = parsed[0]
        if (ctx.spaceRegistry.listSpaces().some(space => space.id === candidate)) spaceId = candidate
      }
    } catch (_parseError: unknown) {
      // Non-JSON refs fall through to earliest Space lookup.
    }
  }
  spaceId ??= resolveCallerSpace(ctx, caller)
  if (spaceId === undefined) return undefined
  if (ctx.spaceRegistry.hasLeftSpace(spaceId, caller.principalId)) return 'space-not-a-member'
  const role = roleIn(ctx, spaceId, caller.principalId)
  if (!mayActInSession(role) && !ctx.spaceRegistry.isLocalOwnerPrincipal(caller.principalId)) {
    return role === 'guest' ? 'space-guest' : 'space-not-a-member'
  }
  return undefined
}

/** @returns why the call is refused, or undefined when it may run. */
async function sessionRefusal(
  ctx: Context, ports: SessionGuardPorts, call: RemoteCallAdmission, caller: SessionCaller,
): Promise<string | undefined> {
  if (call.endpoint === 'session/forWork') return forWorkRefusal(ctx, call, caller)
  if (!SESSION_ACTIONS.has(call.endpoint) || caller.kind === 'host') return undefined
  const sessions = addressedSessions(ctx, call)
  // An approval request this Host no longer holds resolves nothing, so it needs no role.
  if (sessions.length === 0) return call.endpoint === 'permissionPresets/resolvePendingApproval' ? undefined : 'space-session-unknown'
  const root = ctx.get('spaceRoot')
  const memberOnly = call.endpoint === 'environmentView/setTakeoverBrowsing' || call.endpoint === 'session/fork'
  for (const sessionId of sessions) {
    const spaceId = root?.spaceOfSession(sessionId)
    if (spaceId === undefined) {
      const shownIn = caller.kind === 'person' ? resolveCallerSpace(ctx, caller) : undefined
      if (caller.kind === 'person' && shownIn !== undefined && ctx.spaceRegistry.hasLeftSpace(shownIn, caller.principalId)) {
        return 'space-not-a-member'
      }
      if (memberOnly && caller.kind === 'unknown') return 'space-not-a-member'
      if (memberOnly && shownIn !== undefined && caller.kind === 'person' && !mayActInSession(roleIn(ctx, shownIn, caller.principalId))) {
        return roleIn(ctx, shownIn, caller.principalId) === 'guest' ? 'space-guest' : 'space-not-a-member'
      }
      if (shownIn !== undefined && caller.kind === 'person' && roleIn(ctx, shownIn, caller.principalId) === 'guest') {
        if (call.endpoint === 'session/restore'
          || !ctx.spaceRegistry.hasAccessGrant(shownIn, 'session', sessionId, caller.principalId)) return 'space-guest'
        continue
      }
      if (caller.kind === 'person' && WORK_PROMPT_ACTIONS.has(call.endpoint) && await isWorkSession(ctx, sessionId)) {
        if (isSharedGroupSession(ctx, sessionId, caller.principalId)) continue
        const starter = root?.starterOfSession(sessionId)
        if (starter !== undefined) {
          if (!sameSessionOwner(ctx, starter, caller.principalId)) return 'This conversation belongs to another member.'
        } else if (!isHostOwnerOfSpace(ctx, shownIn, caller.principalId)
          && !(caller.local && await ports.ownsSession(sessionId))) {
          return 'This conversation belongs to another member.'
        }
      }
      continue
    }
    if (caller.kind === 'unknown') return 'space-not-a-member'
    if (ctx.spaceRegistry.hasLeftSpace(spaceId, caller.principalId)) return 'space-not-a-member'
    const role = roleIn(ctx, spaceId, caller.principalId)
    // An approved edit request lets a viewer act in that one Session; restoring it stays with members.
    const granted = !memberOnly && role === 'guest' && call.endpoint !== 'session/restore'
      && ctx.spaceRegistry.hasAccessGrant(spaceId, 'session', sessionId, caller.principalId)
    if (!mayActInSession(role) && !granted && !ctx.spaceRegistry.isLocalOwnerPrincipal(caller.principalId)) {
      return role === 'guest' ? 'space-guest' : 'space-not-a-member'
    }
    if (WORK_PROMPT_ACTIONS.has(call.endpoint) && !granted && await isWorkSession(ctx, sessionId)) {
      if (!isSharedGroupSession(ctx, sessionId, caller.principalId)) {
        const workAuthorizer = (ctx.spaceRegistry as {
          getSessionWorkSet?(id: string): { readonly authorizedBy: string | null } | undefined
        }).getSessionWorkSet?.(sessionId)?.authorizedBy ?? undefined
        const starter = root?.starterOfSession(sessionId)
          ?? (workAuthorizer !== undefined && workAuthorizer !== 'owner' ? workAuthorizer : undefined)
        if (starter !== undefined) {
          if (!sameSessionOwner(ctx, starter, caller.principalId)) return 'This conversation belongs to another member.'
        } else if (!isHostOwnerOfSpace(ctx, spaceId, caller.principalId)
          && !(caller.local && await ports.ownsSession(sessionId))) {
          return 'This conversation belongs to another member.'
        }
      }
    }
    if (call.endpoint !== 'session/restore' || role !== 'member') continue
    const starter = root?.starterOfSession(sessionId)
      ?? (caller.local && await ports.ownsSession(sessionId) ? caller.principalId : undefined)
    if (!mayRestoreSession(role, caller.principalId, starter)) return 'space-managers-only'
  }
  return undefined
}

/**
 * A signed-in account that does not own the Space a call addresses acts as itself: `owner` in its actor fields is
 * replaced by the account, and naming another person is refused.
 */
function asSignedIn(ctx: Context, call: RemoteCallAdmission, caller: SessionCaller): RemoteCallVerdict {
  if (caller.kind !== 'person' || !caller.local) return {}
  const request = isRecord(call.args['request']) ? call.args['request'] : undefined
  const fields = request ?? call.args
  const pageId = fields['pageId'] ?? fields['projectId'] ?? fields['taskPageId']
  const spaceId = typeof fields['spaceId'] === 'string'
    ? fields['spaceId']
    : typeof pageId === 'string' ? ctx.spaceRegistry.getPage(pageId)?.spaceId : undefined
  if (spaceId === undefined || roleIn(ctx, spaceId, caller.principalId) === 'owner') return {}
  const replaced: Record<string, string> = {}
  const keys = call.endpoint === 'spaceController/visitPage' ? [...ACTOR_KEYS, 'principalId'] : ACTOR_KEYS
  for (const key of keys) {
    const value = fields[key]
    if (value === 'owner') replaced[key] = caller.principalId
    else if (typeof value === 'string' && value !== caller.principalId) {
      const kind = ctx.spaceRegistry.getPrincipal(value)?.kind
      if (kind === 'local-user' || kind === 'account') return { refused: 'signed-in-as-another-person' }
    }
  }
  if (Object.keys(replaced).length === 0) return {}
  return {
    args: request === undefined ? { ...call.args, ...replaced } : { ...call.args, request: { ...request, ...replaced } },
  }
}

/**
 * Refuse Session actions the caller's Space role does not allow, and make a signed-in account act as itself.
 * @param ctx - Host context with the Space registry.
 * @param ports - reads of the caller's identity and of the account's Sessions.
 */
export function guardSessionCalls(ctx: Context, ports: SessionGuardPorts): void {
  // A viewer may ask to edit any Session the Space shows them, even before an agent page lists it.
  ctx.provide('mountedProjectSessions', mountedSessions(ctx))
  const titles = sessionTitles(ctx)
  ctx.effect(() => ctx.spaceRegistry.registerAccessTarget('session', (spaceId, sessionId) => {
    const own = ctx.get('spaceRoot')?.spaceOfSession(sessionId)
    const shown = own === undefined ? earliestSpace(ctx) === spaceId && titles.exists(sessionId) : own === spaceId
    return shown ? titles.of(sessionId) : undefined
  }), 'space-peer-auth: name Sessions for edit requests')
  // Requests filed before this Host started are named in their outcome once they are decided.
  ctx.inject(['sessionController'], () => {
    for (const space of ctx.spaceRegistry.listSpaces()) {
      for (const row of ctx.spaceRegistry.accessRequests(space.id)) {
        if (row.kind === 'session') void titles.load(row.pageId)
      }
    }
  })
  ctx.on('remote/admit-call', async (call, next) => {
    const caller = ports.caller(call)
    const refused = await sessionRefusal(ctx, ports, call, caller)
    if (refused !== undefined) return { refused }
    noteAnsweringPerson(ctx, call, caller)
    const request = isRecord(call.args['request']) ? call.args['request'] : call.args
    const target = request['pageId']
    if (request['kind'] === 'session' && typeof target === 'string' && caller.kind !== 'unknown') await titles.load(target)
    const verdict = asSignedIn(ctx, call, caller)
    return verdict.refused === undefined && verdict.args === undefined ? next() : verdict
  })
}
