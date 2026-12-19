import type { ReactNode } from 'react'
import { Avatar } from '@moonweaveai/orsus-client-ui-primitives'
import type { SpaceMemberRef } from '@moonweaveai/orsus-space/types'

/** Props of a member avatar. */
export interface MemberAvatarProps {
  /** Kind of the member; humans draw a circle and agents a rounded square. */
  readonly kind: SpaceMemberRef['kind']
  /** Display name; forwarded to the canonical {@link Avatar} primitive. */
  readonly name: string
  /** Optional stable member or agent id used for rename-stable seeds and persisted look lookup. */
  readonly agentId?: string | undefined
  /** Optional persisted avatar spec (`"<shape>:<color>"`) or `v1:` asset ref for agents. */
  readonly avatar?: string | undefined
}

/**
 * Draw a member avatar by delegating to the canonical `ds/Avatar` primitive at `24px` (`live = false`).
 * @param props - member kind, display name, optional stable id, and optional persisted avatar ref.
 * @returns the canonical avatar element.
 */
export function MemberAvatar({ kind, name, agentId, avatar }: MemberAvatarProps): ReactNode {
  return (
    <Avatar
      kind={kind}
      name={name}
      size={24}
      live={false}
      {...(agentId === undefined ? {} : { agentId })}
      {...(avatar === undefined ? {} : { avatar })}
    />
  )
}
