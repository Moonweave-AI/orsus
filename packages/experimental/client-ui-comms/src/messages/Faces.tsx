import { Avatar, type AgentAvatarState, type AvatarSize } from '@moonweaveai/dsh-client-ui-primitives'
import type { Directory } from './model.ts'
import { dmPeer } from './model.ts'
import type { GroupEntity } from './entities.ts'
import css from './Messages.module.css'

/** Props of {@link PersonAvatar}. */
export interface PersonAvatarProps {
  readonly dir: Directory
  /** Person id. */
  readonly id: string
  readonly size?: AvatarSize
  /** Agent ring state. */
  readonly state?: AgentAvatarState | undefined
}

/**
 * Avatar of one person or agent, named from the directory.
 * @param props - directory, person id, size and ring state.
 * @returns the avatar.
 */
export function PersonAvatar({ dir, id, size = 24, state }: PersonAvatarProps) {
  return <Avatar kind={dir.human(id) ? 'human' : 'agent'} name={dir.name(id)} size={size} state={state} />
}

/** Props of {@link ConvFace}. */
export interface ConvFaceProps {
  readonly group: GroupEntity
  readonly dir: Directory
  readonly self: string
  /** Larger face used in the thread header. */
  readonly large?: boolean
}

/**
 * Face of a conversation: the peer's avatar for a direct message, two overlapped member avatars for a group.
 * @param props - conversation, directory, viewer and size.
 * @returns the face.
 */
export function ConvFace({ group, dir, self, large }: ConvFaceProps) {
  const waiting = group.needs ? group.attn : undefined
  const state = (id: string): AgentAvatarState | undefined => (id === waiting ? 'waiting' : undefined)
  if (group.kind === 'dm') {
    const peer = dmPeer(group, self) ?? self
    return <PersonAvatar dir={dir} id={peer} size={large === true ? 40 : 32} state={state(peer)} />
  }
  const first = group.members[0] ?? self
  const second = group.members[1] ?? first
  return (
    <span className={large === true ? `${css.gt} ${css.gtLg}` : css.gt}>
      <PersonAvatar dir={dir} id={first} size={large === true ? 28 : 24} />
      <PersonAvatar dir={dir} id={second} size={large === true ? 28 : 24} />
    </span>
  )
}
