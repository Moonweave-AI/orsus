/** Canonical Avatar, PersonAvatar, and AvatarStack implementation shared by ds and kit surfaces. */
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import clsx from 'clsx'
import { AgentAvatar, useAgentLook, type Activity } from '../avatar/Agent.tsx'
import { Bot } from '../avatar/Bot.tsx'
import { hueAngleOf } from '../avatar/hue.ts'
import css from './Avatar.module.css'

export { hueAngleOf } from '../avatar/hue.ts'

/**
 * Determine whether a persisted avatar string is a safe image URL (`http:`, `https:`, or `data:image/`).
 * @param value - candidate avatar string.
 * @returns `true` when `value` can be rendered as an `<img>` source.
 */
export function isImageAvatarUrl(value: string | undefined): value is string {
  if (value === undefined) return false
  const trimmed = value.trim()
  return /^https?:\/\//iu.test(trimmed) || /^data:image\//iu.test(trimmed)
}

/** Supported avatar sizes in px. */
export type AvatarSize = 20 | 24 | 28 | 32 | 40 | 56 | 72

/** Optional presence or activity indicator rendered on the avatar. */
export type AvatarStatus = 'online' | 'busy' | 'away' | 'offline' | 'running' | 'needs-you'

/** Work state of an agent, drawn as a ring around its rounded-square avatar. */
export type AgentAvatarState = 'idle' | 'thinking' | 'working' | 'waiting' | 'blocked' | 'done'

/** Presence and activity shown as the kit avatar's corner dot. */
export type AvState = AgentAvatarState | 'online' | 'none'

/** One person or agent represented by an avatar. */
export interface AvatarPerson {
  id?: string | undefined
  kind: 'human' | 'agent'
  name: string
  avatar?: string | undefined
  src?: string | undefined
}

/** Props for {@link Avatar}. */
export interface AvatarProps {
  kind?: 'human' | 'agent' | undefined
  /** Optional stable agent identifier used for lookStore lookup and rename-stable fallback identity. */
  agentId?: string | undefined
  /** Optional persisted avatar spec (`"<shape>:<color>"`) or `v1:` asset ref for agents. */
  avatar?: string | undefined
  name: string
  src?: string | undefined
  size?: number | undefined
  status?: AvatarStatus | undefined
  /** Corner dot / ring state (accepts both ds and kit state values). */
  state?: AvState | undefined
  /** Agents only: caller-localized name of `state`, appended to the accessible name. */
  stateLabel?: string | undefined
  /** Color of the ring that separates the presence dot from the surface behind. */
  ring?: string | undefined
  /** Agents only: replaces the initials and image, so an agent's own SVG can be supplied. */
  artwork?: ReactNode
  /** Agents only: mount the animated avatar renderer when true (defaults to false for dense lists). */
  live?: boolean | undefined
  className?: string | undefined
}

const CJK = /[\u3400-\u9FFF\uF900-\uFAFF]/

/**
 * Compute deterministic initials for a human or agent display name.
 * @param name - Display name to abbreviate.
 * @returns First CJK character, the uppercase first letters of the first and last word, or `'?'` when blank.
 */
export function initialsOf(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '') return '?'
  if (CJK.test(trimmed)) return Array.from(trimmed)[0] ?? '?'
  const words = trimmed.split(/\s+/)
  const last = words.length === 1 ? '' : Array.from(words.at(-1) as string)[0]
  return `${Array.from(words[0] as string)[0]}${last}`.toUpperCase()
}

/**
 * Alias of {@link initialsOf} retained for kit callers.
 * @param name - Display name to abbreviate.
 * @returns Unified uppercase initials.
 */
export const initials = initialsOf

/**
 * Render an avatar for a human (circle) or agent (rounded square with state ring).
 * Defaults to `live = false` so dense lists render static frames without claiming heavy renderer slots.
 * @param props - Avatar identity, optional persisted avatar ref, size, status/state, and class name.
 * @returns Avatar element.
 */
export function Avatar({ kind = 'human', agentId, avatar, name, src, size = 28, status, state, stateLabel, ring, artwork, live = false, className }: AvatarProps) {
  const storedAvatar = useAgentLook(kind === 'agent' && avatar === undefined ? (agentId ?? '') : '')
  const effectiveAvatar = avatar !== undefined ? (avatar.trim() === '' ? undefined : avatar) : storedAvatar
  const effectiveSrc = src ?? (kind === 'human' && isImageAvatarUrl(effectiveAvatar) ? effectiveAvatar.trim() : undefined)
  const [imgFailed, setImgFailed] = useState(false)
  useEffect(() => { setImgFailed(false) }, [effectiveSrc])
  const dot = status ?? (kind === 'human' && state === 'online' ? 'online' : undefined)
  const botState = state === undefined || state === 'online' || state === 'none' ? 'idle' : state
  const style: CSSProperties & Record<`--dsw-${string}`, string | number> = {
    '--dsw-avatar': `${size}px`,
    ...(kind === 'human' ? { '--dsw-av-hue': hueAngleOf(name) } : {}),
    ...(ring === undefined ? {} : { '--dsw-av-ring': ring }),
  }
  return (
    <span
      className={clsx(css.avatar, kind === 'agent' ? css.agent : css.human, className)}
      style={style}
      role="img"
      aria-label={kind === 'agent' && state !== undefined && state !== 'none' && stateLabel !== undefined ? `${name} (${stateLabel})` : name}
      data-kind={kind}
      data-k={kind}
      data-size={size}
      data-state={kind === 'agent' ? (state === 'online' || state === 'none' ? undefined : state) : undefined}
      data-st={state}
    >
      {kind === 'agent' && artwork !== undefined
        ? <span className={css.artwork} aria-hidden="true">{artwork}</span>
        : effectiveSrc !== undefined && !imgFailed
          ? <img className={css.img} src={effectiveSrc} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => { setImgFailed(true) }} />
          : kind === 'agent'
            ? <span className={css.artwork} aria-hidden="true"><Bot name={name} seedId={agentId} avatar={effectiveAvatar} size={Math.round(size * 0.86)} state={botState} live={live} /></span>
            : <span className={css.initials} aria-hidden="true">{initialsOf(name)}</span>}
      {dot !== undefined && <span className={clsx(css.status, dot === 'running' && css.pulse)} data-status={dot} aria-hidden="true" />}
    </span>
  )
}

/** Props of {@link PersonAvatar}. */
export interface PersonAvatarProps {
  /** Optional person or agent id; agents resolve persisted looks from `lookStore` via `useAgentLook(id)`. */
  readonly id?: string | undefined
  /** Display name (used for human initials and fallback display). */
  readonly name: string
  /** Entity kind: `'agent'` delegates to {@link AgentAvatar}, `'human'` renders an initials avatar (default `'human'`). */
  readonly kind?: 'human' | 'agent' | undefined
  /** Optional persisted agent avatar spec (`"<shape>:<color>"`) or `v1:` asset ref; honored before `lookStore`. */
  readonly avatar?: string | undefined
  /** Edge length in px (default `24`). */
  readonly size?: number | undefined
  /** Whether to show an online presence dot (default `false`). */
  readonly online?: boolean | undefined
  /** Agents only: show the state dot while idle too (default: only with `online` or `activity`). */
  readonly presence?: boolean | undefined
  /** Optional explicit agent activity state forwarded to {@link AgentAvatar}. */
  readonly activity?: Activity | undefined
  /** Mount the animated agent renderer when active (default `false` for dense lists). */
  readonly live?: boolean | undefined
  /** Agents only: the face holds its pose while idle or waiting for approval (see {@link AgentAvatar}). */
  readonly holdsAtRest?: boolean | undefined
  /** Color of the ring that separates the presence dot from the surface behind. */
  readonly ring?: string | undefined
  /** Agents only: caller-localized name of `activity`, appended to the accessible name. */
  readonly stateLabel?: string | undefined
}

/**
 * Canonical avatar primitive for humans and agents across every product surface.
 * When `kind === 'agent'`, delegates to {@link AgentAvatar}, honoring explicit `avatar` first and then `lookStore`.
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
  presence = online || activity !== undefined,
  live = false,
  ring,
  stateLabel,
  holdsAtRest,
}: PersonAvatarProps) {
  if (kind === 'agent') {
    return (
      <AgentAvatar
        agentId={id ?? ''}
        name={name}
        {...(avatar === undefined ? {} : { avatar })}
        size={size}
        live={live}
        presence={presence}
        {...(online ? { online: true } : {})}
        {...(activity === undefined ? {} : { activity })}
        {...(holdsAtRest === undefined ? {} : { holdsAtRest })}
      />
    )
  }
  return (
    <Avatar
      kind="human"
      agentId={id}
      name={name}
      {...(avatar === undefined ? {} : { avatar })}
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
  /** Optional persisted agent avatar spec or `v1:` ref. */
  readonly avatar?: string | undefined
  /** Optional image source for photo avatars. */
  readonly src?: string | undefined
  /** Optional online presence indicator. */
  readonly online?: boolean | undefined
}

/**
 * Render overlapping human and agent avatars with a "+N" overflow chip.
 * With `presence`, agents stand beside the overlapping people with their state dot in view.
 * @param props - People list, max visible count, avatar size, presence flag, and class name.
 * @returns Avatar stack group.
 */
export function AvatarStack({ people, max = 4, size = 24, presence = false, className }: {
  people: readonly AvatarStackPerson[]
  max?: number | undefined
  size?: number | undefined
  presence?: boolean | undefined
  className?: string | undefined
}) {
  const shown = people.slice(0, max)
  const rest = people.length - shown.length
  return (
    <span
      className={clsx(css.stack, className)}
      role="group"
      aria-label={people.map(p => p.name).join(', ')}
      style={{ '--dsw-avatar': `${size}px` } as CSSProperties}
    >
      {shown.map((person, index) => presence && person.kind === 'agent' ? (
        <AgentAvatar
          key={person.id ?? `${person.name}-${String(index)}`}
          agentId={person.id ?? ''}
          name={person.name}
          avatar={person.avatar}
          online={person.online}
          size={size}
        />
      ) : (
        <Avatar
          key={person.id ?? `${person.name}-${String(index)}`}
          agentId={person.id}
          kind={person.kind ?? 'human'}
          name={person.name}
          avatar={person.avatar}
          src={person.src}
          size={size}
          status={person.online === true ? 'online' : undefined}
          className={css.stacked}
        />
      ))}
      {rest > 0 && <span className={css.more} data-size={size}>+{rest}</span>}
    </span>
  )
}
