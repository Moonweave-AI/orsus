/**
 * Optional Space membership and Session-starter checks for Session Controller operations.
 * Active only when `spaceRegistry` or `spaceRoot` is mounted on the Host Context.
 * @module @moonweaveai/orsus-api-session-controller/space-rights
 */

import type { Context } from '@moonweaveai/cordis'
import type { SessionId } from '@moonweaveai/orsus-session'
import { RemoteError, peerUnaryRestriction, type RemoteInvocation } from '@moonweaveai/orsus-typert-protocol'
import type { WorkspaceId } from '@moonweaveai/orsus-workspace'

interface SpaceRootLike {
  spaceOfSession?(sessionId: string): string | undefined
  starterOfSession?(sessionId: string): string | undefined
  noteSessionStarter?(spaceId: string, sessionId: string, principalId: string): Promise<void>
  locatePath?(absPath: string): { readonly spaceId: string } | undefined
}

interface SpaceMemberLike {
  readonly principalId: string
  readonly role: string
  readonly status?: string
}

interface SpaceRecordLike {
  readonly id: string
  readonly createdAt?: string
  readonly archived?: boolean
  readonly deleted?: boolean
  readonly lifecycle?: string
}

type AccountScopeLike =
  | { readonly mode: 'unrestricted' }
  | { readonly mode: 'local-owner' }
  | { readonly mode: 'account'; readonly principalId: string }
  | { readonly mode: 'signed-out' }

interface AccountIdentityLike {
  readonly userId: string
  readonly name: string
  readonly email?: string | undefined
}

interface SpaceRegistryLike {
  getSpace?(spaceId: string): SpaceRecordLike | undefined
  listSpaces?(): readonly SpaceRecordLike[]
  visibleSpaces?(actorId: string | null, includeArchived?: boolean): readonly SpaceRecordLike[]
  listMembers?(spaceId: string): readonly SpaceMemberLike[]
  hasLeftSpace?(spaceId: string, principalId: string): boolean
  isLocalOwnerPrincipal?(principalId: string): boolean
  getAccountScope?(): AccountScopeLike
  ensureAccountOwnerSpace?(identity: AccountIdentityLike): Promise<{ readonly space: SpaceRecordLike; readonly principalId: string }>
  ensureCleanPersonalSpace?(displayName: string, title?: string): Promise<{ readonly space: SpaceRecordLike; readonly principalId: string }>
  hasAccessGrant?(spaceId: string, kind: string, targetId: string, principalId: string): boolean
  getSessionWorkSet?(sessionId: string): { readonly spaceId: string; readonly authorizedBy: string | null } | undefined
  getSessionRun?(sessionId: string): { readonly spaceId: string } | undefined
}

interface LocalOrganizationSpaceLike {
  readOwner?(): VerifiedMemberLike | undefined
  setActiveSpace?(spaceId: string): Promise<VerifiedMemberLike | undefined>
}

interface OrsusAccountIdentityHostLike {
  getActiveIdentity?(): Promise<AccountIdentityLike | null>
}

interface VerifiedMemberLike {
  readonly spaceId: string
  readonly principalId: string
}

interface SpaceChatLike {
  groupHoldsSession?(sessionId: string, member: { readonly kind: 'human'; readonly principal: string }): boolean
}

interface ResidentBindingsLike {
  boundResidentId?(sessionId: string): string | undefined
}

/** Caller identity resolved from a Remote invocation and optional Space account scope. */
export type ResolvedSpaceCaller =
  | { readonly kind: 'unmounted' }
  | { readonly kind: 'host' }
  | { readonly kind: 'person'; readonly principalId: string; readonly spaceId?: string }
  | { readonly kind: 'unverified' }

function optionalService(ctx: Context, key: string): unknown {
  const raw = (ctx as { get?(name: string): unknown }).get?.(key)
  return raw === null ? undefined : raw
}

/**
 * Read the optional `spaceRoot` service from `ctx`.
 * @param ctx - Host Context.
 * @returns the structural `spaceRoot` port when mounted.
 */
export function readSpaceRoot(ctx: Context): SpaceRootLike | undefined {
  return (optionalService(ctx, 'spaceRoot') as SpaceRootLike | undefined)
}

/**
 * Read the optional `spaceRegistry` service from `ctx`.
 * @param ctx - Host Context.
 * @returns the structural `spaceRegistry` port when mounted.
 */
export function readSpaceRegistry(ctx: Context): SpaceRegistryLike | undefined {
  return (optionalService(ctx, 'spaceRegistry') as SpaceRegistryLike | undefined)
}

/**
 * Resolve the earliest active Space id when Spaces exist on this Host.
 * @param registry - Space registry port.
 * @returns earliest active Space id, or undefined.
 */
export function earliestActiveSpaceId(registry: SpaceRegistryLike | undefined): string | undefined {
  const spaces = (registry?.listSpaces?.() ?? [])
    .filter(space => !space.deleted && !space.archived && (space.lifecycle === undefined || space.lifecycle === 'active'))
    .toSorted((left, right) => (left.createdAt ?? '').localeCompare(right.createdAt ?? '') || left.id.localeCompare(right.id))
  return spaces[0]?.id
}

function readLocalOrganizationOwner(ctx: Context): VerifiedMemberLike | undefined {
  const orgSpace = optionalService(ctx, 'localOrganizationSpace') as LocalOrganizationSpaceLike | undefined
  const bound = orgSpace?.readOwner?.()
  if (bound !== undefined) return bound
  const resolveLocal = optionalService(ctx, 'resolveLocalSpaceOwner') as ((spaceId?: string) => VerifiedMemberLike | undefined) | undefined
  return resolveLocal?.()
}

/**
 * Resolve the caller's default active Space id in priority order:
 * (1) `localOrganizationSpace.readOwner()` when the caller is an active member (or Host),
 * (2) `registry.visibleSpaces(caller.principalId)[0]` (sorted by creation time),
 * (3) `earliestActiveSpaceId(registry)` fallback for legacy Hosts without `visibleSpaces`.
 * @param ctx - Host Context.
 * @param caller - resolved caller classification.
 * @returns active Space id, or undefined when none exists yet.
 */
export function resolveCallerDefaultSpaceId(ctx: Context, caller: ResolvedSpaceCaller): string | undefined {
  const registry = readSpaceRegistry(ctx)
  if (caller.kind === 'person' && caller.spaceId !== undefined) {
    const space = registry?.getSpace?.(caller.spaceId)
    if (space === undefined || (!space.deleted && !space.archived && (space.lifecycle === undefined || space.lifecycle === 'active'))) {
      return caller.spaceId
    }
  }
  const bound = readLocalOrganizationOwner(ctx)
  if (bound !== undefined) {
    if (caller.kind === 'host' || caller.kind === 'unmounted') return bound.spaceId
    if (caller.kind === 'person') {
      const isActiveMember = (registry?.listMembers?.(bound.spaceId) ?? [])
        .some(member => member.principalId === caller.principalId && member.status !== 'removed')
      if (isActiveMember || bound.principalId === caller.principalId) return bound.spaceId
    }
  }
  const actorId = caller.kind === 'person' ? caller.principalId : null
  const visible = registry?.visibleSpaces?.(actorId)
  if (visible !== undefined && visible.length > 0) {
    const sorted = visible
      .filter(space => !space.deleted && !space.archived && (space.lifecycle === undefined || space.lifecycle === 'active'))
      .toSorted((left, right) => (left.createdAt ?? '').localeCompare(right.createdAt ?? '') || left.id.localeCompare(right.id))
    if (sorted[0] !== undefined) return sorted[0].id
  }
  return earliestActiveSpaceId(registry)
}

/**
 * Auto-provision or ensure an active personal Space for a signed-in account or local owner when none is bound yet.
 * Used before `session/forWork` (including CUA `forWork({ kind: 'computer', ref: 'this-computer' })`) so local and
 * account owners are never rejected for lacking a bound Space.
 * @param ctx - Host Context.
 * @param invocation - optional current Remote invocation.
 * @returns ensured Space id when provisioning ran or an active Space already existed, otherwise undefined.
 */
export async function ensureCallerActiveSpace(
  ctx: Context,
  invocation: RemoteInvocation | undefined,
): Promise<string | undefined> {
  const registry = readSpaceRegistry(ctx)
  if (registry === undefined) return undefined
  const caller = resolveSpaceCaller(ctx, invocation)
  if (caller.kind === 'unmounted' || caller.kind === 'unverified') return undefined
  const existing = resolveCallerDefaultSpaceId(ctx, caller)
  if (existing !== undefined) {
    if (caller.kind === 'host') return existing
    const isMember = (registry.listMembers?.(existing) ?? [])
      .some(member => member.principalId === caller.principalId && member.status !== 'removed')
    if (isMember || registry.isLocalOwnerPrincipal?.(caller.principalId) === true) return existing
  }
  const account = registry.getAccountScope?.()
  if (account?.mode === 'account' && registry.ensureAccountOwnerSpace !== undefined) {
    const accountHost = optionalService(ctx, 'orsusAccount') as OrsusAccountIdentityHostLike | undefined
    const identity = await accountHost?.getActiveIdentity?.() ?? null
    if (identity !== null) {
      const { space } = await registry.ensureAccountOwnerSpace(identity)
      const orgSpace = optionalService(ctx, 'localOrganizationSpace') as LocalOrganizationSpaceLike | undefined
      await orgSpace?.setActiveSpace?.(space.id)
      return space.id
    }
  }
  if (registry.ensureCleanPersonalSpace !== undefined && (caller.kind === 'host' || account?.mode !== 'account')) {
    const { space } = await registry.ensureCleanPersonalSpace('Owner')
    const orgSpace = optionalService(ctx, 'localOrganizationSpace') as LocalOrganizationSpaceLike | undefined
    await orgSpace?.setActiveSpace?.(space.id)
    return space.id
  }
  return existing
}

/**
 * Resolve the calling person or Host authority for a Session Controller method.
 * In-process Desktop IPC / Host calls (`invocation === undefined`) and unrestricted local owner peers
 * resolve to the active account principal or local owner principal, never `{ kind: 'unverified' }`.
 * @param ctx - Host Context.
 * @param invocation - optional current Remote invocation.
 * @returns resolved caller classification.
 */
export function resolveSpaceCaller(
  ctx: Context,
  invocation: Pick<RemoteInvocation, 'peer'> | undefined,
): ResolvedSpaceCaller {
  const registry = readSpaceRegistry(ctx)
  const root = readSpaceRoot(ctx)
  if (registry === undefined && root === undefined) return { kind: 'unmounted' }
  const verify = (optionalService(ctx, 'verifiedSpaceMember') as ((peer: unknown) => VerifiedMemberLike | undefined) | undefined)
  const verified = invocation === undefined ? undefined : verify?.(invocation.peer)
  if (verified !== undefined) {
    return { kind: 'person', principalId: verified.principalId, spaceId: verified.spaceId }
  }
  if (invocation !== undefined) {
    const principal = invocation.peer.principal as { readonly kind: string; readonly principalId?: unknown }
    if (typeof principal.principalId === 'string' && principal.principalId !== '') {
      return { kind: 'person', principalId: principal.principalId }
    }
    if (principal.kind !== 'owner' || peerUnaryRestriction(invocation.peer) !== undefined) {
      return { kind: 'unverified' }
    }
  }
  const account = registry?.getAccountScope?.()
  const localOwner = readLocalOrganizationOwner(ctx)
  if (account?.mode === 'account') {
    const boundSpace = localOwner?.principalId === account.principalId ? localOwner.spaceId : undefined
    return { kind: 'person', principalId: account.principalId, ...(boundSpace === undefined ? {} : { spaceId: boundSpace }) }
  }
  if (localOwner !== undefined) {
    return { kind: 'person', principalId: localOwner.principalId, spaceId: localOwner.spaceId }
  }
  return { kind: 'host' }
}

/**
 * Determine whether `principalId` is the person at the Host for `spaceId`.
 * @param registry - optional Space registry.
 * @param spaceId - target Space id when known.
 * @param principalId - candidate human principal id.
 * @returns true when `principalId` represents the Host owner.
 */
export function isHostPersonInSpace(
  registry: SpaceRegistryLike | undefined,
  spaceId: string | undefined,
  principalId: string,
): boolean {
  if (spaceId !== undefined && registry?.hasLeftSpace?.(spaceId, principalId) === true) return false
  const account = registry?.getAccountScope?.()
  if (account?.mode === 'signed-out') return false
  if (account?.mode === 'account') {
    if (principalId === account.principalId) return true
    if (principalId === 'owner' && spaceId !== undefined) {
      return (registry?.listMembers?.(spaceId) ?? [])
        .some(member => member.principalId === account.principalId && member.role === 'owner' && member.status !== 'removed')
    }
    return false
  }
  if (principalId === 'owner' || registry?.isLocalOwnerPrincipal?.(principalId) === true) return true
  if (registry === undefined || spaceId === undefined) return false
  const members = (registry.listMembers?.(spaceId) ?? []).filter(member => member.status !== 'removed')
  if (members.some(member => registry.isLocalOwnerPrincipal?.(member.principalId) === true)) return false
  const owners = members.filter(member => member.role === 'owner')
  return owners.length === 1 && owners[0]?.principalId === principalId
}

/**
 * Whether two starter/actor principal ids represent the same Session owner (including local-owner principals across Spaces).
 * @param registry - optional Space registry.
 * @param starter - recorded Session starter.
 * @param actorId - acting human principal id.
 * @returns true when both name the same person.
 */
export function sameSessionOwner(
  registry: SpaceRegistryLike | undefined,
  starter: string,
  actorId: string,
): boolean {
  if (starter === actorId) return true
  const starterLocal = starter === 'owner' || registry?.isLocalOwnerPrincipal?.(starter) === true
  const actorLocal = actorId === 'owner' || registry?.isLocalOwnerPrincipal?.(actorId) === true
  return starterLocal && actorLocal
}

/**
 * Whether `sessionId` is a shared `spaceChat` group conversation in which `principalId` is an active member.
 * @param ctx - Host Context.
 * @param sessionId - Session id to check.
 * @param principalId - candidate human member id.
 * @returns true when `sessionId` backs a shared group channel containing `principalId`.
 */
export function isSharedGroupConversation(ctx: Context, sessionId: string, principalId: string): boolean {
  const chat = (optionalService(ctx, 'spaceChat') as SpaceChatLike | undefined)
  return chat?.groupHoldsSession?.(sessionId, { kind: 'human', principal: principalId }) === true
}

/**
 * Verify that `caller` is an active non-guest member of `spaceId` (or unrestricted Host).
 * @param ctx - Host Context.
 * @param caller - resolved caller.
 * @param spaceId - owning or fallback Space id.
 * @param action - Remote endpoint name for error reporting.
 */
export function assertCallerMayCreateInSpace(
  ctx: Context,
  caller: ResolvedSpaceCaller,
  spaceId: string | undefined,
  action: string,
): void {
  if (caller.kind === 'unmounted' || caller.kind === 'host') return
  if (caller.kind === 'unverified') {
    throw new RemoteError('remote-access/denied', 'Only an active space member may perform this action.', {
      action,
      reason: 'space-not-a-member',
    })
  }
  const registry = readSpaceRegistry(ctx)
  if (registry === undefined || spaceId === undefined) return
  if (registry.hasLeftSpace?.(spaceId, caller.principalId) === true) {
    throw new RemoteError('remote-access/denied', 'You are no longer a member of this space.', {
      action,
      reason: 'space-not-a-member',
    })
  }
  const role = (registry.listMembers?.(spaceId) ?? [])
    .find(member => member.principalId === caller.principalId && member.status !== 'removed')?.role
  if (role === 'guest') {
    throw new RemoteError('remote-access/denied', 'Guests cannot start or fork a conversation in this space.', {
      action,
      reason: 'space-guest',
    })
  }
  if (role !== 'owner' && role !== 'admin' && role !== 'member'
    && registry.isLocalOwnerPrincipal?.(caller.principalId) !== true) {
    throw new RemoteError('remote-access/denied', 'Only an active space member may perform this action.', {
      action,
      reason: 'space-not-a-member',
    })
  }
}

/**
 *Infer the target Space id for a `session/forWork` request when available.
 * @param ctx - Host Context.
 * @param request - `forWork` request fields.
 * @param callerSpaceId - verified caller's Space id, if bound.
 * @returns resolved Space id, or undefined.
 */
export function resolveForWorkSpaceId(
  ctx: Context,
  request: { readonly ref: string; readonly keep?: SessionId; readonly workspaceId?: WorkspaceId; readonly cwd?: string },
  callerSpaceId?: string,
): string | undefined {
  const root = readSpaceRoot(ctx)
  const registry = readSpaceRegistry(ctx)
  if (request.keep !== undefined) {
    const keptSpace = root?.spaceOfSession?.(request.keep)
    if (keptSpace !== undefined) return keptSpace
  }
  if (request.ref.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(request.ref)
      if (Array.isArray(parsed) && typeof parsed[0] === 'string' && parsed[0] !== '') {
        const first: string = parsed[0]
        if (first.startsWith('[')) {
          const inner: unknown = JSON.parse(first)
          if (Array.isArray(inner) && typeof inner[0] === 'string' && registry?.getSpace?.(inner[0]) !== undefined) {
            return inner[0]
          }
        } else if (registry?.getSpace?.(first) !== undefined) {
          return first
        }
      }
    } catch (_parseError: unknown) {
      // Non-JSON item refs are ordinary opaque strings.
    }
  }
  if (request.workspaceId !== undefined) {
    const wsPath = ctx.get('workspaceRegistry')?.get(request.workspaceId)?.path
    if (wsPath !== undefined) {
      const located = root?.locatePath?.(wsPath)?.spaceId
      if (located !== undefined) return located
    }
  }
  if (request.cwd !== undefined) {
    const located = root?.locatePath?.(request.cwd)?.spaceId
    if (located !== undefined) return located
  }
  if (callerSpaceId !== undefined) return callerSpaceId
  return resolveCallerDefaultSpaceId(ctx, resolveSpaceCaller(ctx, ctx.invocation))
}

/**
 * Determine whether `caller` may continue an existing work Session rather than opening their own Session.
 * @param ctx - Host Context.
 * @param sessionId - candidate stored work Session id.
 * @param spaceId - target Space id when known.
 * @param caller - resolved caller.
 * @returns true when `caller` owns or shares `sessionId`.
 */
export function mayCallerContinueWorkSession(
  ctx: Context,
  sessionId: string,
  spaceId: string | undefined,
  caller: ResolvedSpaceCaller,
): boolean {
  if (caller.kind === 'unmounted') return true
  if (caller.kind === 'unverified') return false
  const root = readSpaceRoot(ctx)
  const registry = readSpaceRegistry(ctx)
  const sessionSpace = root?.spaceOfSession?.(sessionId)
    ?? registry?.getSessionWorkSet?.(sessionId)?.spaceId
    ?? registry?.getSessionRun?.(sessionId)?.spaceId
  if (spaceId !== undefined && sessionSpace !== undefined && sessionSpace !== spaceId) return false
  const effectiveSpace = sessionSpace ?? spaceId
  const workSetAuthorizer = registry?.getSessionWorkSet?.(sessionId)?.authorizedBy ?? undefined
  const starter = root?.starterOfSession?.(sessionId)
    ?? (workSetAuthorizer !== undefined && workSetAuthorizer !== 'owner' ? workSetAuthorizer : undefined)
  if (caller.kind === 'host') {
    if (starter === undefined) return true
    return isHostPersonInSpace(registry, effectiveSpace, starter)
  }
  if (effectiveSpace !== undefined && registry?.hasLeftSpace?.(effectiveSpace, caller.principalId) === true) {
    return false
  }
  if (isSharedGroupConversation(ctx, sessionId, caller.principalId)) return true
  if (starter !== undefined) return sameSessionOwner(registry, starter, caller.principalId)
  return isHostPersonInSpace(registry, effectiveSpace, caller.principalId)
}

/**
 * Determine whether `sessionId` is a work Session (marked via `session/work`, Space workSet/run, or Resident binding).
 * @param ctx - Host Context.
 * @param sessionId - target Session id.
 * @param hasWorkProjection - whether the Session carries a non-null `sessionWork` projection.
 * @returns true when `sessionId` is a work Session.
 */
export function isMarkedWorkSession(ctx: Context, sessionId: string, hasWorkProjection: boolean): boolean {
  if (hasWorkProjection) return true
  const registry = readSpaceRegistry(ctx)
  if (registry?.getSessionWorkSet?.(sessionId) !== undefined || registry?.getSessionRun?.(sessionId) !== undefined) {
    return true
  }
  const comms = (optionalService(ctx, 'workspaceComms') as ResidentBindingsLike | undefined)
  if (comms?.boundResidentId?.(sessionId) !== undefined) return true
  const bindings = (optionalService(ctx, 'residentBindings') as ResidentBindingsLike | undefined)
  return bindings?.boundResidentId?.(sessionId) !== undefined
}
