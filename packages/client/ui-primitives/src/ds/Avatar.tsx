/** Avatar and AvatarStack. Humans are circles; agents are rounded squares with a state ring. */
import type { CSSProperties, ReactNode } from 'react'
import clsx from 'clsx'
import { Bot } from '../lab/Bot.tsx'
import css from './Avatar.module.css'

/** Supported avatar sizes in px. */
export type AvatarSize = 20 | 24 | 28 | 32 | 40 | 56 | 72

/** Optional presence or activity indicator rendered on the avatar. */
export type AvatarStatus = 'online' | 'busy' | 'away' | 'offline' | 'running' | 'needs-you'

/** Work state of an agent, drawn as a ring around its rounded-square avatar. */
export type AgentAvatarState = 'idle' | 'thinking' | 'working' | 'waiting' | 'blocked' | 'done'

/** One person or agent represented by an avatar. */
export interface AvatarPerson {
  kind: 'human' | 'agent'
  name: string
  src?: string | undefined
}

/** Props for {@link Avatar}. */
export interface AvatarProps extends AvatarPerson {
  size?: AvatarSize
  status?: AvatarStatus | undefined
  /** Agents only: state ring. `thinking` and `working` pulse; humans ignore it. */
  state?: AgentAvatarState | undefined
  /** Caller-localized name of `state`, appended to the accessible name. */
  stateLabel?: string | undefined
  /** Agents only: replaces the initials and image, so an agent's own SVG can be supplied. */
  artwork?: ReactNode
  /** Agents only: mount the animated avatar renderer when true (defaults to true for agent avatars >= 18px). */
  live?: boolean | undefined
  className?: string | undefined
}

const CJK = /[\u3400-\u9FFF\uF900-\uFAFF]/

/**
 * Compute deterministic initials for a human or agent display name.
 * @param name - Display name to abbreviate.
 * @returns Last CJK character for CJK names, or up to two leading letters.
 */
export function initialsOf(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '') return '?'
  if (CJK.test(trimmed)) return Array.from(trimmed).at(-1) ?? '?'
  const words = trimmed.split(/\s+/)
  const firstWord = words[0] ?? ''
  const lastWord = words.at(-1) ?? ''
  const letters = words.length === 1
    ? Array.from(firstWord).slice(0, 2)
    : [Array.from(firstWord)[0] ?? '', Array.from(lastWord)[0] ?? '']
  return letters.join('').toUpperCase()
}

/** The ten categorical hues in palette order; human avatars pick one by name hash. */
export const avatarHues = ['indigo', 'violet', 'sky', 'teal', 'emerald', 'amber', 'orange', 'rose', 'fuchsia', 'slate'] as const

/**
 * Compute a deterministic palette hue index (0-9) for a name.
 * @param name - Display name to hash.
 * @returns Index into {@link avatarHues}.
 */
export function hueOf(name: string): number {
  let h = 5381
  for (const ch of name) h = ((h << 5) + h + (ch.codePointAt(0) ?? 0)) | 0
  return Math.abs(h) % avatarHues.length
}

/**
 * Render an avatar for a human (circle) or agent (rounded square with a state ring).
 * @param props - Avatar identity, size, optional status dot, agent state and artwork, and class name.
 * @returns Avatar element.
 */
export function Avatar({ kind, name, src, size = 28, status, state, stateLabel, artwork, live, className }: AvatarProps) {
  const hue = avatarHues[hueOf(name)] ?? 'indigo'
  const style = {
    '--ds-avatar': `${size}px`,
    ...(kind === 'human' ? { '--ds-av-bg': `var(--dsx-avatar-${hue})`, '--ds-av-fg': `var(--dsx-avatar-${hue}-text)` } : {}),
  } as CSSProperties
  return (
    <span
      className={clsx(css.avatar, kind === 'agent' ? css.agent : css.human, className)}
      style={style}
      role="img"
      aria-label={kind === 'agent' && stateLabel !== undefined ? `${name} (${stateLabel})` : name}
      data-kind={kind}
      data-size={size}
      data-state={kind === 'agent' ? state : undefined}
    >
      {kind === 'agent' && artwork !== undefined
        ? <span className={css.artwork} aria-hidden="true">{artwork}</span>
        : src !== undefined
          ? <img className={css.img} src={src} alt="" draggable={false} />
          : kind === 'agent'
            ? <span className={css.artwork} aria-hidden="true"><Bot name={name} size={Math.round(size * 0.86)} state={state ?? 'idle'} live={live ?? (kind === 'agent' && size >= 18)} /></span>
            : <span className={css.initials} aria-hidden="true">{initialsOf(name)}</span>}
      {status !== undefined && <span className={clsx(css.status, status === 'running' && css.pulse)} data-status={status} aria-hidden="true" />}
    </span>
  )
}

/**
 * Render overlapping avatars with a "+N" overflow chip.
 * @param props - People list, max visible count, avatar size, and class name.
 * @returns Avatar stack group.
 */
export function AvatarStack({ people, max = 4, size = 24, className }: {
  people: readonly AvatarPerson[]
  max?: number
  size?: AvatarSize
  className?: string
}) {
  const shown = people.slice(0, max)
  const rest = people.length - shown.length
  return (
    <span
      className={clsx(css.stack, className)}
      role="group"
      aria-label={people.map(p => p.name).join(', ')}
      style={{ '--ds-avatar': `${size}px` } as CSSProperties}
    >
      {shown.map((p, i) => <Avatar key={`${p.name}-${i}`} {...p} size={size} className={css.stacked} />)}
      {rest > 0 && <span className={css.more} data-size={size}>+{rest}</span>}
    </span>
  )
}
