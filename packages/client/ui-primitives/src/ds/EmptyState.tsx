/** EmptyState: composed illustration (or icon tile), title, one-line body, and actions. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Illustration, type IllustrationVariant } from './Illustration.tsx'
import css from './EmptyState.module.css'

/**
 * Render a centered empty state with caller-localized copy.
 * @param props - Illustration or icon, title, optional body, actions, compact mode, and class name.
 * @returns Empty state container.
 */
export function EmptyState({ icon, illustration, title, body, primary, secondary, compact = false, className }: {
  icon?: ReactNode
  illustration?: IllustrationVariant
  title: string
  body?: string | undefined
  primary?: ReactNode
  secondary?: ReactNode
  compact?: boolean
  className?: string
}) {
  return (
    <div className={clsx(css.root, compact && css.compact, className)}>
      {illustration !== undefined
        ? <Illustration variant={illustration} size={compact ? 104 : 144} className={css.art} />
        : icon !== undefined && <span className={css.tile} aria-hidden="true">{icon}</span>}
      <h3 className={css.title}>{title}</h3>
      {body !== undefined && <p className={css.body}>{body}</p>}
      {(primary !== undefined || secondary !== undefined) && <div className={css.actions}>{primary}{secondary}</div>}
    </div>
  )
}
