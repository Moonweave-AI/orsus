import type { ReactNode } from 'react'
import type { SpaceMemberRef } from '@moonweaveai/cantilune-space/types'
import css from './member.module.css'

/** Props of a member avatar. */
export interface MemberAvatarProps {
  /** Kind of the member; humans draw a circle and agents a rounded square. */
  readonly kind: SpaceMemberRef['kind']
  /** Display name; its first character is the monogram. */
  readonly name: string
}

/**
 * Draw a monogram avatar whose shape tells a human from an agent.
 * @param props - member kind and display name.
 * @returns a decorative avatar element; the member name is announced by its owner.
 */
export function MemberAvatar({ kind, name }: MemberAvatarProps): ReactNode {
  return <span className={css.avatar} data-kind={kind} aria-hidden="true">{Array.from(name)[0] ?? ''}</span>
}
