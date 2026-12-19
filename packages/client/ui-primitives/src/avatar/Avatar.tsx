/** Lab avatars: hue-derived human initials, agent faces, presence dots and stacks. */
import type { CSSProperties } from 'react'
import { Bot } from './Bot.tsx'
import { AgentAvatar, useAgentLook, type Activity } from './Agent.tsx'
import { cx } from '../kit/cx.ts'
import css from '../kit/kit.module.css'

/** Presence and activity shown as the avatar's corner dot. */
export type AvState = 'idle' | 'thinking' | 'working' | 'waiting' | 'blocked' | 'done' | 'online' | 'none'

const HUES = [300, 250, 172, 25, 330, 85, 200, 280] as const

/**
 * Pick a stable hue for a seed string.
 * @param seed - name or id.
 * @returns an OKLCH hue angle in degrees.
 */
export function hueOf(seed: string): number {
  let h = 0
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return HUES[h % HUES.length] as number
}

/**
 * Initials of a name: the first CJK character, otherwise up to two word initials.
 * @param name - display name.
 * @returns the uppercase initials.
 */
export function initials(name: string): string {
  return /[一-龥]/.test(name) ? name.slice(0, 1) : name.split(/\s+/).map(word => word[0]).join('').slice(0, 2).toUpperCase()
}

/** Props of {@link Avatar}. */
export interface AvatarProps {
  kind?: 'human' | 'agent' | undefined
  /** Optional agent identifier for looking up persisted custom avatar looks. */
  agentId?: string | undefined
  /** Optional persisted avatar specification (`"<shape>:<color>"`) for agents. */
  avatar?: string | undefined
  /** Display name; also the hue seed. */
  name: string
  /** Edge in px. */
  size?: number | undefined
  /** Corner dot state. */
  state?: AvState | undefined
  /** Color of the ring that separates the dot from the surface behind. */
  ring?: string | undefined
  /** Mount the animated agent face (use for one focused avatar). */
  live?: boolean | undefined
  /** Caller-localized word for the state, appended to the accessible name. */
  stateLabel?: string | undefined
}

/**
 * Render a human or agent avatar.
 * @param props - kind, name, size, presence state and live mode.
 * @returns the avatar element with an image role and accessible name.
 */
export function Avatar({ kind = 'human', agentId, avatar, name, size = 24, state = 'none', ring, live, stateLabel }: AvatarProps) {
  const storedAvatar = useAgentLook(kind === 'agent' && avatar === undefined ? (agentId ?? '') : '')
  const effectiveAvatar = avatar !== undefined ? (avatar.trim() === '' ? undefined : avatar) : storedAvatar
  const hue = hueOf(name)
  const style = {
    '--s': `${size}px`,
    '--bg': `oklch(var(--av-l, 0.31) var(--av-c, 0.055) ${hue})`,
    '--fg': `oklch(var(--av-f, 0.86) 0.09 ${hue})`,
    flexShrink: 0,
    ...(ring === undefined ? {} : { '--ring': ring }),
  } as CSSProperties
  return (
    <span className={css.av} data-k={kind} data-st={state} style={style} role="img" aria-label={state !== 'none' && stateLabel !== undefined ? `${name} (${stateLabel})` : name}>
      <span className={css.avBody}>
        {kind === 'agent'
          ? <Bot name={name} avatar={effectiveAvatar} size={Math.round(size * 0.86)} state={state === 'online' || state === 'none' ? 'idle' : state} {...(live === undefined ? {} : { live })} />
          : initials(name)}
      </span>
      {kind === 'agent' && state === 'working' && size >= 28 && <span className={css.avRing} aria-hidden="true" />}
      {state !== 'none' && <span className={css.avDot} data-st={state} />}
    </span>
  )
}

/** Props of {@link PersonAvatar}. */
export interface PersonAvatarProps {
  /** Optional person or agent id; agents resolve persisted looks from `lookStore` via `useAgentLook(id)`. */
  readonly id?: string | undefined
  /** Display name (used for human initials/hue and agent fallback look). */
  readonly name: string
  /** Entity kind: `'agent'` delegates to {@link AgentAvatar}, `'human'` renders an initials avatar (default `'human'`). */
  readonly kind?: 'human' | 'agent' | undefined
  /** Optional persisted agent avatar specification (`"<shape>:<color>"`); honored before `lookStore`. */
  readonly avatar?: string | undefined
  /** Edge length in px (default `24`). */
  readonly size?: number | undefined
  /** Whether to show an online presence dot (default `false`). */
  readonly online?: boolean | undefined
  /** Optional explicit agent activity state forwarded to {@link AgentAvatar}. */
  readonly activity?: Activity | undefined
  /** Mount the animated agent renderer when active (default `false` for dense lists). */
  readonly live?: boolean | undefined
  /** Color of the ring that separates the presence dot from the surface behind. */
  readonly ring?: string | undefined
  /** Caller-localized word for the human presence state, appended to the accessible name. */
  readonly stateLabel?: string | undefined
}

/**
 * Canonical avatar primitive for humans and agents across every product surface.
 * When `kind === 'agent'`, delegates to {@link AgentAvatar}, honoring explicit `avatar` first and then `lookStore` via `useAgentLook(id)`.
 * @param props - person id, display name, kind, explicit avatar override, size, and online/activity flags.
 * @returns the rendered human or agent avatar.
 */
export function PersonAvatar({
  id,
  name,
  kind = 'human',
  avatar,
  size = 24,
  online = false,
  activity,
  live = false,
  ring,
  stateLabel,
}: PersonAvatarProps) {
  if (kind === 'agent') {
    return (
      <AgentAvatar
        agentId={id ?? ''}
        name={name}
        {...(avatar === undefined ? {} : { avatar })}
        size={size}
        live={live}
        presence={online || activity !== undefined}
        {...(online ? { online: true } : {})}
        {...(activity === undefined ? {} : { activity })}
      />
    )
  }
  return (
    <Avatar
      kind="human"
      name={name}
      size={size}
      state={online ? 'online' : 'none'}
      {...(ring === undefined ? {} : { ring })}
      {...(stateLabel === undefined ? {} : { stateLabel })}
    />
  )
}

/** One person item rendered inside {@link AvatarStack}. */
export interface AvatarStackPerson {
  /** Optional stable person or agent identifier. */
  readonly id?: string | undefined
  /** Display name. */
  readonly name: string
  /** Person kind (`'human'` or `'agent'`). */
  readonly kind?: 'human' | 'agent' | undefined
  /** Optional persisted agent avatar specification (`"<shape>:<color>"`). */
  readonly avatar?: string | undefined
  /** Optional online presence indicator. */
  readonly online?: boolean | undefined
}

/**
 * Render overlapping human and agent avatars with a "+N" overflow badge.
 * @param props.people - people to show, in order.
 * @param props.max - how many avatars show before the overflow badge.
 * @param props.size - avatar edge in px.
 * @returns the stack element.
 */
export function AvatarStack({
  people,
  max = 3,
  size = 20,
}: {
  people: readonly AvatarStackPerson[]
  max?: number | undefined
  size?: number | undefined
}) {
  return (
    <span className={css.avStack}>
      {people.slice(0, max).map((person, index) => (
        <PersonAvatar
          key={person.id ?? `${person.name}-${index}`}
          id={person.id}
          name={person.name}
          size={size}
          {...(person.kind === undefined ? {} : { kind: person.kind })}
          {...(person.avatar === undefined ? {} : { avatar: person.avatar })}
          {...(person.online === undefined ? {} : { online: person.online })}
        />
      ))}
      {people.length > max && <span className={cx(css.badge)} style={{ marginLeft: 4 }}>+{people.length - max}</span>}
    </span>
  )
}
