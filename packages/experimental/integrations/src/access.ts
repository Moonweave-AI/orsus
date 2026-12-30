/**
 * Who a caller acts for and what that member may use. A member acts for themself. An agent acts for the member who
 * started its Session; a resident without such a record acts for the one owner of its Space. When neither is known,
 * nothing is offered: an account is never chosen by guessing.
 * @module @moonweaveai/orsus-experimental-integrations/access
 */

import type { Context } from '@moonweaveai/cordis'
import { brandString } from '@moonweaveai/orsus-brand'
import type { ResidentId } from '@moonweaveai/orsus-experimental-resident'
import type {} from '@moonweaveai/orsus-experimental-space-peer-auth'
import type { WorkspaceActor } from '@moonweaveai/orsus-experimental-workspace-domain'
import type {} from '@moonweaveai/orsus-space'
import type { ConnectionRow, ReceiptRow } from './internal.ts'
import type { SelectionTarget } from './types.ts'

const LOCAL_SPACE = '$local'

/** Facts about Spaces, Sessions, and residents. The plugin binds them to the Host services. */
export interface Directory {
  /** @returns the active members of a Space who are people, with their role. */
  people(spaceId: string): readonly { readonly id: string; readonly role: 'owner' | 'admin' | 'member' | 'guest' }[]
  /**
   * @returns the member recorded as having started or authorized a Session or one of its parents; `owner` stands for
   * the owner of this Host.
   */
  starter(sessionId: string): string | undefined
  /** @returns the Space of a stored, active resident. */
  residentSpace(residentId: string): string | undefined
  /** @returns the owner the local organization is bound to, when it is bound to this Space. */
  boundOwner(spaceId: string): string | undefined
  /** @returns the Host's own member in a Space: the single local owner or the signed-in account. */
  hostMember?(spaceId: string): string | undefined
  /** @returns the currently signed-in account principal id when account-scoped mode is active. */
  activeAccount?(): string | undefined
  /** @returns the Space a Session belongs to, when it is recorded. */
  sessionSpace(sessionId: string): string | undefined
  /** @returns the immediate parent Session id of a delegated child Session, when recorded. */
  parentSession?(sessionId: string): string | undefined
}

/**
 * Bind Space, Session, and resident lookups to the services mounted on a Host context.
 * @param ctx - Host context.
 * @returns directory reading directly from the mounted Host services.
 */
export function hostDirectory(ctx: Context): Directory {
  const host: { get(key: 'resolveLocalSpaceOwner'): ((spaceId?: string) => { readonly principalId: string } | undefined) | undefined } = ctx
  return {
    hostMember: spaceId => host.get('resolveLocalSpaceOwner')?.(spaceId)?.principalId,
    activeAccount: () => {
      const registry: { getAccountScope?(): { readonly mode: string; readonly principalId?: string } } | undefined =
        ctx.get('spaceRegistry')
      const scope = registry?.getAccountScope?.()
      return scope?.mode === 'account' ? scope.principalId : undefined
    },
    boundOwner: (spaceId) => {
      const bound = ctx.get('localOrganizationSpace')?.readOwner()
      return bound?.spaceId === spaceId ? bound.principalId : undefined
    },
    people: spaceId => (ctx.get('spaceRegistry')?.listMembers(spaceId) ?? []).flatMap((member) => {
      const kind = ctx.get('spaceRegistry')?.getPrincipal(member.principalId)?.kind
      return member.status === 'active' && (kind === 'local-user' || kind === 'account')
        ? [{ id: member.principalId, role: member.role }]
        : []
    }),
    starter: sessionId =>
      ctx.get('spaceRoot')?.starterOfSession(sessionId)
      ?? ctx.get('spaceRegistry')?.getSessionWorkSet(sessionId)?.authorizedBy
      ?? undefined,
    sessionSpace: sessionId =>
      ctx.get('spaceRoot')?.spaceOfSession(sessionId)
      ?? ctx.get('spaceRegistry')?.getSessionWorkSet(sessionId)?.spaceId,
    residentSpace: (residentId) => {
      const resident = ctx.get('residents')?.get(brandString<ResidentId>(residentId))
      if (resident === undefined || resident.state === 'archived') return undefined
      const space = resident.charter.personaPage.spaceId
      return space === LOCAL_SPACE ? ctx.get('localOrganizationSpace')?.readOwner()?.spaceId : space
    },
  }
}

/**
 * Whether `ownerId` is the pre-sign-in local owner principal of `spaceId`.
 * @param ownerId - stored connection or receipt owner principal id.
 * @param spaceId - Space identifier.
 * @returns true when `ownerId` matches `local-owner-<spaceId>`.
 */
export function isLocalOwnerForSpace(ownerId: string, spaceId: string): boolean {
  return ownerId === `local-owner-${spaceId}`
}

/**
 * Whether a connection row is visible under the active credential scope.
 * Legacy pre-sign-in rows (`principalScope === undefined`) remain accessible after sign-in when owned by
 * `local-owner-<spaceId>` or by an active member of `row.spaceId`.
 * @param row - stored connection row.
 * @param scope - active vault principal scope (`'account-<id>'`, `'signed-out'`, or `null`).
 * @param directory - Host Space member lookup.
 * @returns true when the connection belongs to the active scope.
 */
export function inActivePrincipalScope(
  row: ConnectionRow,
  scope: string | null,
  directory: Pick<Directory, 'people'>,
): boolean {
  if (scope === 'signed-out') return false
  if (row.principalScope !== undefined) return row.principalScope === scope
  if (scope === null) return true
  return isLocalOwnerForSpace(row.ownerId, row.spaceId)
    || directory.people(row.spaceId).some(person => person.id === row.ownerId)
}

/**
 * Find the active owner of a Space.
 * @param directory - Host facts.
 * @param spaceId - Space.
 * @returns the active owner matching the current authenticated account when identifiable, else the bound organization
 * owner, else the Host member owner, else the first active owner; `undefined` when no owner exists.
 */
export function ownerOf(directory: Directory, spaceId: string): string | undefined {
  const owners = directory.people(spaceId).filter(person => person.role === 'owner')
  const activeAccount = directory.activeAccount?.()
  if (activeAccount !== undefined) {
    const matchedAccount = owners.find(owner => owner.id === activeAccount)
    if (matchedAccount !== undefined) return matchedAccount.id
  }
  const bound = directory.boundOwner(spaceId)
  if (bound !== undefined) return bound
  if (owners.length === 0) return undefined
  if (owners.length === 1) return owners[0]?.id
  const hostMember = directory.hostMember?.(spaceId)
  if (hostMember !== undefined) {
    const matchedHost = owners.find(owner => owner.id === hostMember)
    if (matchedHost !== undefined) return matchedHost.id
  }
  return owners[0]?.id
}

/**
 * Find the member a Session works for. A Session without a record was started on this Host, so it works for the Host's
 * own member.
 * @param directory - Host facts.
 * @param spaceId - Space of the Session.
 * @param sessionId - Session.
 * @returns the recorded starter, else the Host's own member, else the only person of the Space; `undefined` when several
 * people could have started it.
 */
export function sessionMember(directory: Directory, spaceId: string, sessionId: string): string | undefined {
  const recorded = directory.starter(sessionId)
  if (recorded !== undefined) return recorded === 'owner' ? ownerOf(directory, spaceId) : recorded
  const people = directory.people(spaceId).filter(person => person.role !== 'guest')
  const own = directory.activeAccount?.() ?? directory.hostMember?.(spaceId)
  if (own !== undefined) return people.find(person => person.id === own)?.id
  return people.length === 1 ? people[0]?.id : undefined
}

/** A caller resolved to the member whose rights apply. */
export interface Principal {
  /** Member whose own connections the caller may use. */
  readonly member: string
  /** Space the caller acts in. */
  readonly spaceId: string
}

/**
 * Resolve a caller.
 * @param directory - Host facts.
 * @param actor - member or agent.
 * @param sessionId - Session the call belongs to.
 * @returns the member, or `undefined` for a guest, a stranger, an unknown or foreign resident, and an agent whose
 * member is not known.
 */
export function principalOf(directory: Directory, actor: WorkspaceActor, sessionId?: string): Principal | undefined {
  let member: string | undefined = actor.id
  if (actor.kind === 'agent') {
    if (directory.residentSpace(actor.id) !== actor.spaceId) return undefined
    const recorded = sessionId === undefined ? undefined : directory.starter(sessionId)
    member = recorded === undefined || recorded === 'owner' ? ownerOf(directory, actor.spaceId) : recorded
  }
  const person = directory.people(actor.spaceId).find(row => row.id === member)
  if (member === undefined || person === undefined || person.role === 'guest') return undefined
  return { member, spaceId: actor.spaceId }
}

/**
 * Whether a caller may use a connection.
 * @param row - connection.
 * @param principal - resolved caller.
 * @returns true for the owner's own connection, for an adopted local-owner connection in the caller's Space, and for a
 * connection of the caller's Space that serves the Space.
 */
export function mayUse(row: ConnectionRow, principal: Principal): boolean {
  return row.ownerId === principal.member
    || (row.spaceId === principal.spaceId
      && (row.access === 'space' || isLocalOwnerForSpace(row.ownerId, row.spaceId)))
}

/**
 * Whether a member may change a connection.
 * @param directory - Host facts.
 * @param row - connection.
 * @param actor - caller; an agent never changes one.
 * @returns true for the connection's owner and for a manager of its Space.
 */
export function mayEdit(directory: Directory, row: ConnectionRow, actor: WorkspaceActor): boolean {
  if (actor.kind !== 'human') return false
  const principal = principalOf(directory, actor)
  if (principal === undefined) return false
  return row.ownerId === principal.member || isManager(directory, row.spaceId, actor.id)
}

/**
 * Whether a member manages a Space.
 * @param directory - Host facts.
 * @param spaceId - Space.
 * @param member - principal id.
 * @returns true for an active owner or admin.
 */
export function isManager(directory: Directory, spaceId: string, member: string): boolean {
  const role = directory.people(spaceId).find(row => row.id === member)?.role
  return role === 'owner' || role === 'admin'
}

/**
 * Whether a caller may read a receipt. Both the access at the time of the call and the access of the connection now
 * must admit the caller, because a receipt holds the content that was sent.
 * @param receipt - stored receipt.
 * @param current - the connection while it exists.
 * @param principal - resolved caller.
 * @returns whether it is readable.
 */
export function mayReadReceipt(receipt: ReceiptRow, current: ConnectionRow | undefined, principal: Principal): boolean {
  const then = receipt.ownerId === principal.member
    || (receipt.spaceId === principal.spaceId
      && (receipt.access === 'space' || isLocalOwnerForSpace(receipt.ownerId, receipt.spaceId)))
  return then && (current === undefined || mayUse(current, principal))
}

/**
 * Whether a member may steer an agent window, and so choose its apps. A Session is steered by the member who started
 * it and by managers of its Space; a resident agent by managers of its Space.
 * @param directory - Host facts.
 * @param actor - caller; an agent never chooses.
 * @param target - Session or resident agent.
 * @returns whether the choice is theirs to make.
 */
export function maySteer(directory: Directory, actor: WorkspaceActor, target: SelectionTarget): boolean {
  if (actor.kind !== 'human') return false
  const principal = principalOf(directory, actor)
  if (principal === undefined) return false
  if (target.kind === 'agent') {
    return directory.residentSpace(target.id) === actor.spaceId
      && (isManager(directory, actor.spaceId, actor.id) || ownerOf(directory, actor.spaceId) === actor.id)
  }
  const space = directory.sessionSpace(target.id)
  if (space !== undefined && space !== actor.spaceId) return false
  return isManager(directory, actor.spaceId, actor.id) || sessionMember(directory, actor.spaceId, target.id) === actor.id
}
