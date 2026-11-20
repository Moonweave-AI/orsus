/** Avatar and AvatarStack. Humans are circles; agents are rounded squares with a violet ring (shape + ring, never colour alone). */
import { cx } from './cx.ts'
import css from './Avatar.module.css'

export type AvatarSize = 20 | 24 | 28 | 32 | 40 | 56
export type AvatarStatus = 'online' | 'busy' | 'away' | 'offline' | 'running' | 'needs-you'

/** One person or agent. */
export interface AvatarPerson {
  kind: 'human' | 'agent'
  name: string
  src?: string | undefined
}

/** Avatar props. */
export interface AvatarProps extends AvatarPerson {
  size?: AvatarSize
  status?: AvatarStatus | undefined
  className?: string | undefined
}

const CJK = /[㐀-鿿豈-﫿]/

/** Initials: last CJK character (given name), otherwise the first letters of up to two words. */
export function initialsOf(name: string): string {
  const trimmed = name.trim()
  if (trimmed === '') return '?'
  if (CJK.test(trimmed)) return Array.from(trimmed).at(-1) as string
  const words = trimmed.split(/\s+/)
  const letters = words.length === 1 ? Array.from(words[0] as string).slice(0, 2) : [Array.from(words[0] as string)[0], Array.from(words.at(-1) as string)[0]]
  return letters.join('').toUpperCase()
}

/**
 * Render an avatar.
 * @param props.kind - human (circle) or agent (rounded square, violet ring).
 * @param props.status - optional presence/activity dot at the bottom-right.
 */
export function Avatar({ kind, name, src, size = 28, status, className }: AvatarProps) {
  return (
    <span className={cx(css.avatar, kind === 'agent' ? css.agent : css.human, className)} style={{ '--ds-avatar': `${size}px` } as React.CSSProperties}
      role="img" aria-label={name} data-kind={kind} data-size={size}>
      {src !== undefined ? <img className={css.img} src={src} alt="" draggable={false} /> : <span className={css.initials} aria-hidden="true">{initialsOf(name)}</span>}
      {status !== undefined && <span className={css.status} data-status={status} aria-hidden="true" />}
    </span>
  )
}

/**
 * Render overlapping avatars with a "+N" overflow chip.
 * @param props.people - members in display order.
 * @param props.max - avatars shown before the overflow chip (default 4).
 */
export function AvatarStack({ people, max = 4, size = 24, className }: { people: readonly AvatarPerson[]; max?: number; size?: AvatarSize; className?: string }) {
  const shown = people.slice(0, max)
  const rest = people.length - shown.length
  return (
    <span className={cx(css.stack, className)} role="group" aria-label={people.map(p => p.name).join(', ')} style={{ '--ds-avatar': `${size}px` } as React.CSSProperties}>
      {shown.map((p, i) => <Avatar key={`${p.name}-${i}`} {...p} size={size} className={css.stacked} />)}
      {rest > 0 && <span className={css.more} data-size={size}>+{rest}</span>}
    </span>
  )
}
