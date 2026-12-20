/** Canonical Avatar, PersonAvatar, and AvatarStack implementation shared by ds and kit surfaces. */
import type { CSSProperties, ReactNode } from 'react'
import clsx from 'clsx'
import { AgentAvatar, useAgentLook, type Activity } from '../avatar/Agent.tsx'
import { Bot } from '../avatar/Bot.tsx'
import css from './Avatar.module.css'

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
const OKLCH_HUES = [300, 250, 172, 25, 330, 85, 200, 280] as const

/**
 * Compute deterministic initials for a human or agent display name.
 * Unified across ds and kit: first CJK character for CJK names, or up to two leading Latin letters.
 * @param name - Display name to abbreviate.
 * @returns First CJK character, up to two uppercase Latin letters, or `'?'` when blank.
 */
export function initialsOf(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '') return '?'
  if (CJK.test(trimmed)) return Array.from(trimmed)[0] ?? '?'
  const words = trimmed.split(/\s+/)
  const firstWord = words[0] ?? ''
  const lastWord = words.at(-1) ?? ''
  const letters = words.length === 1
    ? Array.from(firstWord).slice(0, 2)
    : [Array.from(firstWord)[0] ?? '', Array.from(lastWord)[0] ?? '']
  return letters.join('').toUpperCase()
}

/**
 * Alias of {@link initialsOf} retained for kit callers.
 * @param name - Display name to abbreviate.
 * @returns Unified uppercase initials.
 */
export const initials = initialsOf

/** The ten categorical hues in palette order; human avatars pick one by stable seed hash. */
export const avatarHues = ['indigo', 'violet', 'sky', 'teal', 'emerald', 'amber', 'orange', 'rose', 'fuchsia', 'slate'] as const

function hashSeed(seed: string): number {
  let h = 0
  for (const ch of seed) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0
  return h
}

/**
 * Compute a deterministic palette hue index (0-9) for a seed string.
 * @param seed - Display name or immutable id to hash.
 * @returns Index into {@link avatarHues}.
 */
export function hueOf(seed: string): number {
  return hashSeed(seed) % avatarHues.length
}

/**
 * Compute a deterministic OKLCH hue angle in degrees for a seed string.
 * @param seed - Display name or immutable id to hash.
 * @returns OKLCH hue angle.
 */
export function hueAngleOf(seed: string): number {
  return OKLCH_HUES[hashSeed(seed) % OKLCH_HUES.length] as number
}

/**
 * Render an avatar for a human (circle) or agent (rounded square with state ring).
 * Defaults to `live = false` so dense lists render static frames without claiming heavy renderer slots.
 * @param props - Avatar identity, optional persisted avatar ref, size, status/state, and class name.
 * @returns Avatar element.
 */
export function Avatar({ kind = 'human', agentId, avatar, name, src, size = 28, status, state, stateLabel, ring, artwork, live = false, className }: AvatarProps) {
  const storedAvatar = useAgentLook(kind === 'agent' && avatar === undefined ? (agentId ?? '') : '')
  const effectiveAvatar = avatar !== undefined ? (avatar.trim() === '' ? undefined : avatar) : storedAvatar
  const seed = agentId !== undefined && agentId.trim() !== '' ? agentId : name
  const hue = avatarHues[hueOf(seed)] ?? 'indigo'
  const botState = state === undefined || state === 'online' || state === 'none' ? 'idle' : state
  const style = {
    '--dsw-avatar': `${size}px`,
    ...(kind === 'human' ? { '--dsw-av-bg': `var(--dsw-avatar-${hue})`, '--dsw-av-fg': `var(--dsw-avatar-${hue}-text)` } : {}),
    ...(ring === undefined ? {} : { '--dsw-ring': ring }),
  } as CSSProperties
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
        : src !== undefined
          ? <img className={css.img} src={src} alt="" draggable={false} />
          : kind === 'agent'
            ? <span className={css.artwork} aria-hidden="true"><Bot name={name} seedId={agentId} avatar={effectiveAvatar} size={Math.round(size * 0.86)} state={botState} live={live} /></span>
            : <span className={css.initials} aria-hidden="true">{initialsOf(name)}</span>}
      {status !== undefined && <span className={clsx(css.status, status === 'running' && css.pulse)} data-status={status} aria-hidden="true" />}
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
  /** Optional explicit agent activity state forwarded to {@link AgentAvatar}. */
  readonly activity?: Activity | undefined
  /** Mount the animated agent renderer when active (default `false` for dense lists). */
  readonly live?: boolean | undefined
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
      agentId={id}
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
  /** Optional persisted agent avatar spec or `v1:` ref. */
  readonly avatar?: string | undefined
  /** Optional image source for photo avatars. */
  readonly src?: string | undefined
  /** Optional online presence indicator. */
  readonly online?: boolean | undefined
}

/**
 * Render overlapping human and agent avatars with a "+N" overflow chip.
 * @param props - People list, max visible count, avatar size, and class name.
 * @returns Avatar stack group.
 */
export function AvatarStack({ people, max = 4, size = 24, className }: {
  people: readonly AvatarStackPerson[]
  max?: number | undefined
  size?: number | undefined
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
      {shown.map((person, index) => (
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
