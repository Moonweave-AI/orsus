/** Current Space's member directory and membership commands, for surfaces that manage people. */

import { formatUiPrimitiveText } from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceMemberRights, SpaceMemberRole, SpaceMemberViewer } from './member-rights.ts'
import { canInviteMembers, invitableRoles, spaceMemberRights } from './member-rights.ts'
import type { SpaceLocalOwnerBinding } from './member-peer.ts'
import type { SaveMemberDescription } from './SpaceMembers.tsx'
import type { SpaceScreen } from './store-types.ts'
import type { SpaceScreenStore } from './store.ts'

/** Minimal Host local-owner lookup used to resolve an unsigned-in Space viewer's principal and role. */
export interface SpaceViewerOwnerSource {
  getPrincipalId?(spaceId: string): string | undefined
  getSnapshot?(spaceId: string): AbortSignal | undefined
  isAttached?(): boolean
}

/**
 * Resolve the effective viewer principal and active Space role for a {@link SpaceScreen}.
 * An explicit Space sign-in (`screen.actorId`) takes precedence; otherwise an attached Host
 * local-owner or platform-account binding determines the principal (or `null` when unbound),
 * and their role is read from `snapshot.members`.
 * @param screen - current Space screen snapshot.
 * @param localOwner - optional Host local-owner binding when not already projected onto `screen`.
 * @returns the resolved principal id (`null` when unbound) and active membership role.
 */
export function resolveSpaceViewer(
  screen: Pick<SpaceScreen, 'actorId' | 'spaceId' | 'snapshot' | 'localOwnerAttached' | 'localOwnerPrincipalId'>,
  localOwner?: SpaceViewerOwnerSource,
): SpaceMemberViewer {
  const snapshot = screen.spaceId !== null && screen.snapshot?.space.id === screen.spaceId ? screen.snapshot : null
  const active = snapshot?.members.filter(member => member.status === 'active') ?? []
  if (screen.actorId !== null) {
    return {
      id: screen.actorId,
      role: active.find(member => member.principalId === screen.actorId)?.role,
    }
  }
  const explicitAttached = localOwner !== undefined && (localOwner.isAttached?.() ?? true)
  if (explicitAttached) {
    if (typeof localOwner.getPrincipalId === 'function') {
      const principalId = screen.spaceId === null ? undefined : localOwner.getPrincipalId(screen.spaceId)
      if (principalId === undefined) return { id: null, role: undefined }
      return {
        id: principalId,
        role: active.find(member => member.principalId === principalId)?.role,
      }
    }
    const live = screen.spaceId !== null && localOwner.getSnapshot?.(screen.spaceId)?.aborted === false
    if (!live) return { id: null, role: undefined }
    return {
      id: 'owner',
      role: active.find(member => member.principalId === 'owner')?.role ?? 'owner',
    }
  }
  if (screen.localOwnerAttached === true) {
    const principalId = screen.localOwnerPrincipalId ?? null
    if (principalId === null) return { id: null, role: undefined }
    return {
      id: principalId,
      role: active.find(member => member.principalId === principalId)?.role
        ?? (principalId === 'owner' ? 'owner' : undefined),
    }
  }
  const ownerMember = active.find(member => member.principalId === 'owner')
  if (ownerMember !== undefined) return { id: 'owner', role: ownerMember.role }
  const hasProvisionedPrincipal = active.some(
    member => member.principalId.startsWith('local-owner-') || member.principalId.startsWith('account-owner:'),
  )
  if (hasProvisionedPrincipal) return { id: null, role: undefined }
  return { id: 'owner', role: 'owner' }
}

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
  /** Why no Space can be opened: there is `none`, or all are `archived`. False while the list loads or when it could not be read. */
  readonly noSpace: false | 'none' | 'archived'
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
   * Attach a Workspace directory to the active Space, optionally promote it as primary,
   * and refresh the Space snapshot so `uiWorkspace.spaceScope` admits it immediately.
   * @param directoryWorkspaceId - Workspace identifier to mount.
   * @param label - Optional display label for the mount.
   * @param makePrimary - When `true`, promotes the mounted folder to the Space's primary mount.
   * @returns whether the mount is active in the refreshed Space snapshot.
   */
  mountWorkspace?(directoryWorkspaceId: string, label: string | null, makePrimary?: boolean): Promise<boolean>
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
  /** Ask the Host again who this window acts as, read the Space again, and ask for a member if there is still none. */
  retry(): void
  /**
   * Take over member management: Space member destinations open `open` instead of the Space member page.
   * @param open - shows the adopting member page; `invite` also asks for its invitation form.
   * @returns restores the Space member page.
   */
  adoptPage(open: (invite: boolean) => void): () => void
}

function directoryOf(screen: SpaceScreen, viewer: SpaceMemberViewer): SpaceMemberDirectory {
  const snapshot = screen.spaceId !== null && screen.snapshot?.space.id === screen.spaceId ? screen.snapshot : null
  const active = snapshot?.members.filter(member => member.status === 'active') ?? []
  const hasOtherOwner = active.filter(member => member.role === 'owner').length > 1
  return {
    status: snapshot !== null ? 'ready' : screen.status === 'loading' ? 'loading' : 'unavailable',
    spaceId: screen.spaceId,
    noSpace: screen.spaceId === null && screen.noneOpen === true && (screen.spaces.length === 0 ? 'none' : 'archived'),
    spaceTitle: screen.spaces.find(space => space.id === screen.spaceId)?.title ?? '',
    identity: JSON.stringify([screen.spaceId, viewer.id]),
    signedInName: screen.memberName,
    members: active.map((member): SpaceMemberEntry => {
      const principal = snapshot?.principals.find(person => person.id === member.principalId)
      const credential = snapshot?.credentials.find(item => item.principalId === member.principalId)
      const human = principal?.kind === 'account' || principal?.kind === 'local-user'
      return {
        principalId: member.principalId,
        name: principal?.displayName ?? formatUiPrimitiveText('unnamed.member'),
        role: member.role,
        human,
        roleDescription: member.roleDescription,
        ...(credential?.email === undefined ? {} : { email: credential.email }),
        ...(credential?.pendingInvitation === undefined ? {} : { pendingInvitation: credential.pendingInvitation }),
        self: viewer.id !== null && viewer.id === member.principalId,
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
 * @param localOwner - names the member the Host binds to a viewer without a sign-in.
 * @returns the member directory service.
 */
export function createSpaceMemberDirectory(
  store: Pick<SpaceScreenStore,
    'getSnapshot' | 'subscribe' | 'refresh' | 'invite' | 'setRole' | 'setDisplayName' | 'resetPassword' | 'removeMember' | 'adoptMemberPage'>,
  actions: {
    readonly saveDescription: SaveMemberDescription
    /** Open the sign-in of the start again if this window still has no member. */
    readonly askMember?: () => void
    readonly mountWorkspace?: (directoryWorkspaceId: string, label: string | null, makePrimary?: boolean) => Promise<boolean>
  },
  localOwner?: Pick<SpaceLocalOwnerBinding, 'getPrincipalId' | 'getSnapshot' | 'subscribe' | 'refresh'> & { readonly isAttached?: () => boolean },
): UiSpaceMembers {
  let source: SpaceScreen | undefined
  let viewerId: string | null | undefined
  let viewerRole: SpaceMemberRole | undefined
  let current: SpaceMemberDirectory | undefined
  const getSnapshot = (): SpaceMemberDirectory => {
    const screen = store.getSnapshot()
    const nextViewer = resolveSpaceViewer(screen, localOwner)
    if (screen !== source || nextViewer.id !== viewerId || nextViewer.role !== viewerRole || current === undefined) {
      source = screen
      viewerId = nextViewer.id
      viewerRole = nextViewer.role
      current = directoryOf(screen, nextViewer)
    }
    return current
  }
  const offered = (principalId: string, action: keyof SpaceMemberRights): boolean =>
    getSnapshot().members.some(member => member.principalId === principalId && member.can[action])
  return {
    getSnapshot,
    subscribe: (listener) => {
      const stops = [store.subscribe(listener), localOwner?.subscribe(listener)]
      return () => { for (const stop of stops) stop?.() }
    },
    refresh: () => store.refresh(),
    ...(actions.mountWorkspace === undefined ? {} : { mountWorkspace: actions.mountWorkspace }),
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
    retry: () => {
      localOwner?.refresh?.()
      void store.refresh()
      actions.askMember?.()
    },
    adoptPage: open => store.adoptMemberPage(open),
  }
}
