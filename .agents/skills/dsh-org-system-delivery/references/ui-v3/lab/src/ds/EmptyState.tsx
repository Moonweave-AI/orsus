/** EmptyState: composed illustration (or icon tile), title, one-line body, primary and secondary actions. Copy arrives via props. */
import type { ReactNode } from 'react'
import { cx } from './cx.ts'
import { Illustration, type IllustrationVariant } from './Illustration.tsx'
import css from './EmptyState.module.css'

/**
 * Render a centered empty state.
 * @param props.icon - 20px glyph shown in the tile (used when no illustration is given).
 * @param props.illustration - a domain scene variant; renders a 120-160px composed SVG above the title.
 * @param props.primary - primary action node (usually a Button).
 * @param props.secondary - quieter action node.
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
    <div className={cx(css.root, compact && css.compact, className)}>
      {illustration !== undefined
        ? <Illustration variant={illustration} size={compact ? 104 : 144} className={css.art} />
        : icon !== undefined && <span className={css.tile} aria-hidden="true">{icon}</span>}
      <h3 className={css.title}>{title}</h3>
      {body !== undefined && <p className={css.body}>{body}</p>}
      {(primary !== undefined || secondary !== undefined) && <div className={css.actions}>{primary}{secondary}</div>}
    </div>
  )
}
