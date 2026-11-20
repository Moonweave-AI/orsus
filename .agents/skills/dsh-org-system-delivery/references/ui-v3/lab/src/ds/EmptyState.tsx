/** EmptyState: icon tile, title, one-line body, primary and secondary actions. Copy arrives via props. */
import type { ReactNode } from 'react'
import { cx } from './cx.ts'
import css from './EmptyState.module.css'

/**
 * Render a centered empty state.
 * @param props.icon - 20px glyph shown in the tile.
 * @param props.primary - primary action node (usually a Button).
 * @param props.secondary - quieter action node.
 */
export function EmptyState({ icon, title, body, primary, secondary, compact = false, className }: {
  icon?: ReactNode
  title: string
  body?: string | undefined
  primary?: ReactNode
  secondary?: ReactNode
  compact?: boolean
  className?: string
}) {
  return (
    <div className={cx(css.root, compact && css.compact, className)}>
      {icon !== undefined && <span className={css.tile} aria-hidden="true">{icon}</span>}
      <h3 className={css.title}>{title}</h3>
      {body !== undefined && <p className={css.body}>{body}</p>}
      {(primary !== undefined || secondary !== undefined) && <div className={css.actions}>{primary}{secondary}</div>}
    </div>
  )
}
