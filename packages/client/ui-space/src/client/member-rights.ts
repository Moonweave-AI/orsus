/** Which membership actions a viewer is offered; the Space registry on the Host authorizes each request. */

/** Space membership roles, strongest first. */
export const spaceMemberRoles = ['owner', 'admin', 'member', 'guest'] as const

/** One Space membership role. */
export type SpaceMemberRole = typeof spaceMemberRoles[number]

/** Actions offered on one member. */
export interface SpaceMemberRights {
  /** Change the Space role. */
  readonly setRole: boolean
  /** Change the display name. */
  readonly rename: boolean
  /** Edit the role description. */
  readonly describe: boolean
  /** Replace the password. */
  readonly resetPassword: boolean
  /** Remove the member from the Space. */
  readonly remove: boolean
}

/** The person viewing the member list. */
export interface SpaceMemberViewer {
  /** Space role, absent when the viewer is not an active member. */
  readonly role: SpaceMemberRole | undefined
  /** Signed-in principal id; `null` when the viewer has not signed in. */
  readonly id: string | null
}

/**
 * Whether the viewer is offered the invitation form.
 * @param viewer - signed-in viewer.
 * @returns true for owners and admins.
 */
export function canInviteMembers(viewer: SpaceMemberViewer): boolean {
  return viewer.role === 'owner' || viewer.role === 'admin'
}

/**
 * Roles the viewer may assign through an invitation.
 * @param viewer - signed-in viewer.
 * @returns every role for an owner, otherwise member and guest.
 */
export function invitableRoles(viewer: SpaceMemberViewer): readonly SpaceMemberRole[] {
  return viewer.role === 'owner' ? spaceMemberRoles : spaceMemberRoles.filter(role => role === 'member' || role === 'guest')
}

/**
 * Actions the viewer is offered on one active member.
 * @param viewer - signed-in viewer.
 * @param member - member being acted on.
 * @param facts - Space-wide facts the decision depends on.
 * @returns the offered actions.
 */
export function spaceMemberRights(
  viewer: SpaceMemberViewer,
  member: { readonly principalId: string; readonly role: SpaceMemberRole; readonly human: boolean },
  facts: { readonly hasOtherOwner: boolean; readonly hasCredential: boolean; readonly canSaveDescription: boolean },
): SpaceMemberRights {
  const lastOwner = member.role === 'owner' && !facts.hasOtherOwner
  const self = member.principalId === viewer.id
  const remove = viewer.role === 'owner' && !lastOwner
    || viewer.role === 'admin' && (member.role === 'member' || member.role === 'guest')
  return {
    setRole: viewer.role === 'owner' && !lastOwner,
    rename: viewer.role === 'owner' || self || remove,
    describe: facts.canSaveDescription && member.human && (canInviteMembers(viewer) || viewer.role === 'member' && self),
    resetPassword: facts.hasCredential && (self || viewer.role === 'owner'),
    remove,
  }
}
