/** Current Space's member directory and membership commands, for surfaces that manage people. */

import type { SpaceMemberRights, SpaceMemberRole } from './member-rights.ts'
import { canInviteMembers, invitableRoles, spaceMemberRights } from './member-rights.ts'
import type { SaveMemberDescription } from './SpaceMembers.tsx'
import type { SpaceScreen } from './store-types.ts'
import type { SpaceScreenStore } from './store.ts'

/** One active Space member with the actions the current viewer is offered. */
export interface SpaceMemberEntry {
  readonly principalId: string
  readonly name: string
  readonly role: SpaceMemberRole
  readonly human: boolean
  readonly roleDescription: string
  readonly email?: string
  readonly pendingInvitation?: boolean
  /** Whether this entry is the viewer. */
  readonly self: boolean
  readonly can: SpaceMemberRights
}

/** The active Space's members as the current viewer sees them. */
export interface SpaceMemberDirectory {
  readonly status: 'loading' | 'ready' | 'unavailable'
  readonly spaceId: string | null
  readonly spaceTitle: string
  /** Changes when the Space or the signed-in member changes; unsaved member input belongs to one value. */
  readonly identity: string
  /** Name of the explicitly signed-in member, or `null` without a sign-in. */
  readonly signedInName: string | null
  /** Active members; empty unless `status` is `ready`. */
  readonly members: readonly SpaceMemberEntry[]
  readonly canInvite: boolean
  readonly invitableRoles: readonly SpaceMemberRole[]
  /** Message of the last refused Space command. */
  readonly error: string | null
}

/** Fields of an invitation. */
export interface SpaceInvitation {
  readonly name: string
  readonly email: string
  readonly password: string
  readonly role: SpaceMemberRole
}

/** Result of an invitation; `principalId` is absent when the new member cannot be identified. */
export type SpaceInvitationResult =
  | { readonly ok: true; readonly principalId?: string }
  | { readonly ok: false; readonly error: string | null }

/** Member directory service of the active Space. */
export interface UiSpaceMembers {
  /**
   * Read the current directory.
   * @returns the same object until the Space screen changes.
   */
  getSnapshot(): SpaceMemberDirectory
  /**
   * Follow directory changes.
   * @param listener - called after each change.
   * @returns removes the listener.
   */
  subscribe(listener: () => void): () => void
  /**
   * Reload the active Space.
   * @returns resolves when the reload settles.
   */
  refresh(): Promise<void>
  /**
   * Invite a person into the active Space.
   * @param invitation - name, email, temporary password and Space role.
   * @returns whether the invitation was committed.
   */
  invite(invitation: SpaceInvitation): Promise<SpaceInvitationResult>
  /**
   * Change a member's Space role.
   * @param principalId - member to change.
   * @param role - next role.
   * @returns whether the Host committed the change.
   */
  setRole(principalId: string, role: SpaceMemberRole): Promise<boolean>
  /**
   * Change a member's display name.
   * @param principalId - member to change.
   * @param name - next name.
   * @returns whether the Host committed the change.
   */
  rename(principalId: string, name: string): Promise<boolean>
  /**
   * Replace a member's password.
   * @param principalId - member to change.
   * @param password - replacement password.
   * @returns whether the Host committed the change.
   */
  resetPassword(principalId: string, password: string): Promise<boolean>
  /**
   * Remove a member from the active Space.
   * @param principalId - member to remove.
   * @returns whether the Host committed the change.
   */
  remove(principalId: string): Promise<boolean>
  /** Save a human member's role description against the loaded value. */
  readonly saveDescription: SaveMemberDescription
  /** Show the sign-in or member switch dialog for the active Space. */
  openSignIn(): void
  /**
   * Take over member management: Space member destinations open `open` instead of the Space member page.
   * @param open - shows the adopting member page.
   * @returns restores the Space member page.
   */
  adoptPage(open: () => void): () => void
}

function directoryOf(screen: SpaceScreen): SpaceMemberDirectory {
  const snapshot = screen.spaceId !== null && screen.snapshot?.space.id === screen.spaceId ? screen.snapshot : null
  const active = snapshot?.members.filter(member => member.status === 'active') ?? []
  const viewer = {
    role: screen.actorId === null ? 'owner' as const : active.find(member => member.principalId === screen.actorId)?.role,
    id: screen.actorId,
  }
  const hasOtherOwner = active.filter(member => member.role === 'owner').length > 1
  return {
    status: snapshot !== null ? 'ready' : screen.status === 'loading' ? 'loading' : 'unavailable',
    spaceId: screen.spaceId,
    spaceTitle: screen.spaces.find(space => space.id === screen.spaceId)?.title ?? '',
    identity: JSON.stringify([screen.spaceId, screen.actorId]),
    signedInName: screen.memberName,
    members: active.map((member): SpaceMemberEntry => {
      const principal = snapshot?.principals.find(person => person.id === member.principalId)
      const credential = snapshot?.credentials.find(item => item.principalId === member.principalId)
      const human = principal?.kind === 'account' || principal?.kind === 'local-user'
      return {
        principalId: member.principalId,
        name: principal?.displayName ?? member.principalId,
        role: member.role,
        human,
        roleDescription: member.roleDescription,
        ...(credential?.email === undefined ? {} : { email: credential.email }),
        ...(credential?.pendingInvitation === undefined ? {} : { pendingInvitation: credential.pendingInvitation }),
        self: (screen.actorId ?? 'owner') === member.principalId,
        can: spaceMemberRights(viewer, { principalId: member.principalId, role: member.role, human }, {
          hasOtherOwner, hasCredential: credential !== undefined, canSaveDescription: true,
        }),
      }
    }),
    canInvite: snapshot !== null && canInviteMembers(viewer),
    invitableRoles: invitableRoles(viewer),
    error: screen.error,
  }
}

/**
 * Expose the Space screen store's membership data and commands.
 * @param store - store owning the active Space and its member commands.
 * @param actions - description saving and the sign-in dialog, owned by the plugin.
 * @returns the member directory service.
 */
export function createSpaceMemberDirectory(
  store: Pick<SpaceScreenStore,
    'getSnapshot' | 'subscribe' | 'refresh' | 'invite' | 'setRole' | 'setDisplayName' | 'resetPassword' | 'removeMember' | 'adoptMemberPage'>,
  actions: { readonly saveDescription: SaveMemberDescription; readonly openSignIn: () => void },
): UiSpaceMembers {
  let source: SpaceScreen | undefined
  let current: SpaceMemberDirectory | undefined
  const getSnapshot = (): SpaceMemberDirectory => {
    const screen = store.getSnapshot()
    if (screen !== source || current === undefined) {
      source = screen
      current = directoryOf(screen)
    }
    return current
  }
  const offered = (principalId: string, action: keyof SpaceMemberRights): boolean =>
    getSnapshot().members.some(member => member.principalId === principalId && member.can[action])
  return {
    getSnapshot,
    subscribe: listener => store.subscribe(listener),
    refresh: () => store.refresh(),
    invite: async (invitation) => {
      const before = getSnapshot()
      if (!before.canInvite || !before.invitableRoles.includes(invitation.role)) return { ok: false, error: null }
      const known = new Set(before.members.map(member => member.principalId))
      if (!await store.invite(invitation.name, invitation.password, invitation.role, invitation.email)) {
        return { ok: false, error: store.getSnapshot().error }
      }
      const after = getSnapshot()
      const added = after.identity === before.identity ? after.members.filter(member => !known.has(member.principalId)) : []
      const [only] = added
      return added.length === 1 && only !== undefined ? { ok: true, principalId: only.principalId } : { ok: true }
    },
    setRole: async (principalId, role) => offered(principalId, 'setRole') && store.setRole(principalId, role),
    rename: async (principalId, name) => offered(principalId, 'rename') && store.setDisplayName(principalId, name),
    resetPassword: async (principalId, password) => offered(principalId, 'resetPassword') && store.resetPassword(principalId, password),
    remove: async principalId => offered(principalId, 'remove') && store.removeMember(principalId),
    saveDescription: async (principalId, description, expected) => offered(principalId, 'describe')
      ? actions.saveDescription(principalId, description, expected) : { status: 'failed' },
    openSignIn: actions.openSignIn,
    adoptPage: open => store.adoptMemberPage(open),
  }
}
