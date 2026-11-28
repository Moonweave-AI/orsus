/** EmptyState: one icon, one line, one action. Legacy body, secondary, and illustration props still render. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Illustration, type IllustrationVariant } from './Illustration.tsx'
import css from './EmptyState.module.css'

/**
 * Render a centered empty state with caller-localized copy. The unified form is `icon`,
 * `title`, and `action`; every empty surface offers its way forward as that one action.
 * @param props - Icon, one-line title, action, optional legacy slots, compact mode, and class name.
 * @returns Empty state container.
 */
export function EmptyState({ icon, illustration, title, body, action, primary, secondary, compact = false, className }: {
  /** Glyph in a neutral tile above the title. */
  icon?: ReactNode
  /** Legacy decorative illustration; prefer `icon`. */
  illustration?: IllustrationVariant
  /** One line saying what is empty or what to do. */
  title: string
  /** Legacy supporting sentence; the unified form omits it. */
  body?: string | undefined
  /** The single next step, such as a primary button. */
  action?: ReactNode
  /** Legacy alias of `action`; `action` wins when both are set. */
  primary?: ReactNode
  /** Legacy second action; the unified form omits it. */
  secondary?: ReactNode
  compact?: boolean
  className?: string
}) {
  const main = action ?? primary
  return (
    <div className={clsx(css.root, compact && css.compact, className)}>
      {illustration !== undefined
        ? <Illustration variant={illustration} size={compact ? 104 : 144} className={css.art} />
        : icon !== undefined && <span className={css.tile} aria-hidden="true">{icon}</span>}
      <h3 className={css.title}>{title}</h3>
      {body !== undefined && <p className={css.body}>{body}</p>}
      {(main !== undefined || secondary !== undefined) && <div className={css.actions}>{main}{secondary}</div>}
    </div>
  )
}
