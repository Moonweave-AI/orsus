import { CliMark, kit } from '@moonweaveai/orsus-client-ui-primitives'
import type { Directory } from './model.ts'
import { dmPeer } from './model.ts'
import type { GroupEntity } from './entities.ts'
import css from './Messages.module.css'

const HARNESS_PROMPT_RE = /^\[orsus:harness=([a-z0-9][a-z0-9_-]{0,47})\]/iu

function cliHarnessOf(dir: Directory, id: string): string | undefined {
  const person = dir.person(id) as ({ readonly harnessId?: unknown; readonly prompt?: unknown } | undefined)
  if (person !== undefined) {
    const direct = typeof person.harnessId === 'string' ? person.harnessId.trim().toLowerCase() : ''
    if (direct !== '' && direct !== 'orsus') return direct
    const prompt = typeof person.prompt === 'string' ? person.prompt : ''
    const matched = HARNESS_PROMPT_RE.exec(prompt)?.[1]?.toLowerCase() ?? ''
    if (matched !== '' && matched !== 'orsus') return matched
    return undefined
  }
  const cli = dir.cli.find(row => row.id === id)
  return cli !== undefined && cli.id !== 'orsus' ? cli.id : undefined
}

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
    const human = dir.person(id) as ({ readonly avatar?: string | undefined } | undefined)
    return <kit.Avatar kind="human" name={dir.name(id)} {...(human?.avatar === undefined ? {} : { avatar: human.avatar })} size={size} state={state} />
  }
  const harnessId = cliHarnessOf(dir, id)
  if (harnessId !== undefined) {
    return (
      <span className={css.cliFace} style={{ width: size, height: size }}>
        <CliMark id={harnessId} size={Math.max(14, Math.round(size * 0.82))} />
      </span>
    )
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

/** A direct conversation's face: the state dot shows only while the agent is doing or needs something. */
function PeerFace({ dir, id }: { readonly dir: Directory; readonly id: string }) {
  const { activity } = kit.useAgentActivity(dir.human(id) ? '' : id)
  return <PersonAvatar dir={dir} id={id} size={32} presence={activity !== 'idle'} />
}

/** Props of {@link ConvFace}. */
export interface ConvFaceProps {
  readonly group: GroupEntity
  readonly dir: Directory
  readonly self: string
  /** Thread header face, without the list’s live activity indicators. */
  readonly large?: boolean
}

/**
 * Face of a conversation: the peer's avatar for a direct message, two overlapped member avatars for a group.
 * @param props - conversation, directory, viewer and size.
 * @returns the face.
 */
export function ConvFace({ group, dir, self, large }: ConvFaceProps) {
  if (group.kind === 'dm') {
    const peer = dmPeer(group, self) ?? self
    if (large === true) return <PersonAvatar dir={dir} id={peer} size={30} />
    return <PeerFace dir={dir} id={peer} />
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
