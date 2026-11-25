import type { ReactNode } from 'react'
import { Avatar } from '@moonweaveai/dsh-client-ui-primitives'
import type { ChatMemberView } from './types.ts'
import css from './SpaceChat.module.css'

/**
 * Render a channel member’s decorative avatar.
 * @param props - the channel member.
 * @returns an initial with an agent or human avatar shape.
 */
export function ChatAvatar({ member }: { readonly member: ChatMemberView }): ReactNode {
  return <span className={css.avatar} aria-hidden="true"><Avatar kind={member.kind} name={member.name} size={24} /></span>
}

/**
 * Draw the same quiet loading placeholders for the channel list and the timeline.
 * @returns decorative message skeleton rows.
 */
export function ChatSkeleton(): ReactNode {
  return <div className={css.skeleton} aria-hidden="true"><span /><span /><span /><span /></div>
}
