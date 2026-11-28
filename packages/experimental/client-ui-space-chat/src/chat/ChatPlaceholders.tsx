import type { ReactNode } from 'react'
import { Avatar, type AgentAvatarState, type AvatarSize } from '@moonweaveai/dsh-client-ui-primitives'
import { LiveArtwork, StillArtwork } from './AgentArtwork.tsx'
import type { ChatMemberView } from './types.ts'
import css from './SpaceChat.module.css'

/**
 * Render a channel member's decorative avatar. An agent is a rounded square with open-bot-avatar artwork and a state ring;
 * the artwork is animated only when `live` is set, which the page does for the open conversation's header.
 * @param props - the member, size, agent state, label for the state, and whether the artwork animates.
 * @returns a person circle or an agent rounded square.
 */
export function ChatAvatar({ member, size = 24, state, stateLabel, live = false }: {
  readonly member: ChatMemberView
  readonly size?: AvatarSize
  readonly state?: AgentAvatarState
  readonly stateLabel?: string
  readonly live?: boolean
}): ReactNode {
  const artwork = member.kind !== 'agent' ? undefined
    : live ? <LiveArtwork residentId={member.id} state={state ?? 'idle'} /> : <StillArtwork residentId={member.id} />
  return <span className={css.avatar} aria-hidden="true">
    <Avatar kind={member.kind} name={member.name} size={size} state={state} stateLabel={stateLabel} artwork={artwork} />
  </span>
}

/**
 * Draw the same quiet loading placeholders for the channel list and the timeline.
 * @returns decorative message skeleton rows.
 */
export function ChatSkeleton(): ReactNode {
  return <div className={css.skeleton} aria-hidden="true"><span /><span /><span /><span /></div>
}
