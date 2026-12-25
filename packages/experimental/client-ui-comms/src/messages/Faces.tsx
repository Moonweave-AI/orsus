import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { Directory } from './model.ts'
import { dmPeer } from './model.ts'
import type { GroupEntity } from './entities.ts'
import css from './Messages.module.css'

/** Props of {@link PersonAvatar}. */
export interface PersonAvatarProps {
  readonly dir: Directory
  /** Person id. */
  readonly id: string
  readonly size?: number
  /** Agent ring state. */
  readonly state?: kit.AvState | undefined
  /** Reported agent activity, such as `'paused'`. */
  readonly activity?: kit.Activity | undefined
  /** Whether the agent avatar animates live; defaults to `false` so historical messages stay static. */
  readonly live?: boolean | undefined
  /** Whether an agent shows its presence dot; defaults to `true` only when a reported state or activity is supplied. */
  readonly presence?: boolean | undefined
}

function activityFromState(state: kit.AvState | undefined): kit.Activity | undefined {
  switch (state) {
    case 'waiting': return 'approval'
    case 'working': return 'tool'
    case 'thinking': return 'thinking'
    case 'blocked': return 'blocked'
    case 'idle': return 'idle'
    default: return undefined
  }
}

/**
 * Avatar of one person or agent, named from the directory.
 * @param props - directory, person id, size, ring state, and live animation toggle.
 * @returns the avatar.
 */
export function PersonAvatar({
  dir, id, size = 24, state, activity: explicitActivity, live = false,
  presence = (state !== undefined && state !== 'none') || explicitActivity !== undefined,
}: PersonAvatarProps) {
  if (dir.human(id)) {
    return <kit.Avatar kind="human" name={dir.name(id)} size={size} state={state} />
  }
  const activity = explicitActivity ?? activityFromState(state)
  return (
    <kit.AgentAvatar
      agentId={id}
      name={dir.name(id)}
      size={size}
      live={live}
      presence={presence}
      online={state === 'online'}
      {...(activity === undefined ? {} : { activity })}
    />
  )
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
  const typing = new Set(group.typingAgents ?? [])
  const state = (id: string): kit.AvState | undefined => {
    if (id === waiting) return 'waiting'
    if (typing.has(id)) return 'thinking'
    return undefined
  }
  if (group.kind === 'dm') {
    const peer = dmPeer(group, self) ?? self
    const peerActive = peer === waiting || typing.has(peer)
    const paused = !peerActive && !dir.human(peer) && dir.person(peer)?.paused === true
    return (
      <PersonAvatar
        dir={dir}
        id={peer}
        size={large === true ? 30 : 32}
        state={state(peer)}
        activity={paused ? 'paused' : undefined}
        live={large === true && peerActive}
      />
    )
  }
  const others = group.members.filter(id => id !== self)
  const first = others[0] ?? self
  const second = others[1] ?? first
  return (
    <span className={css.gt}>
      <PersonAvatar dir={dir} id={first} size={large === true ? 20 : 22} live={false} />
      <PersonAvatar dir={dir} id={second} size={large === true ? 20 : 22} live={false} />
    </span>
  )
}
