/** EmptyState: a line drawing, a title, what the place is for, an optional shortcut line, and up to two actions. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Button } from '../Button.tsx'
import { Illustration, type IllustrationVariant } from './Illustration.tsx'
import css from './EmptyState.module.css'

/** What a filter hides from an otherwise empty list, and the way to show it. */
export interface EmptyStateFiltered {
  /** Caller-localized count, shown in the stronger text role, such as "3 tasks". */
  count: string
  /** Caller-localized rest of the sentence, such as "hidden by filters". */
  text: string
  /** Caller-localized action, such as "Clear filters". */
  action: string
  /** Shows the hidden items. */
  onAction: () => void
}

/**
 * Render an empty state with caller-localized copy, as one left-aligned column in the middle of its area. A page uses
 * `illustration` and fills the height below its header; a panel, dialog, or section adds `compact`; a card uses `icon`.
 * @param props - Picture, title, body, shortcut line, actions, filter notice, compact mode, and class name.
 * @returns Empty state container.
 */
export function EmptyState({
  icon, illustration, title, body, hint, action, primary, secondary, filtered, compact = false, centered = false, className,
}: {
  /** Glyph above the title, for a card inside a page. */
  icon?: ReactNode
  /** Line drawing above the title. */
  illustration?: IllustrationVariant
  /** The name of the place, or one line saying what is empty. */
  title: string
  /** What the place is for and what a person gains from filling it. */
  body?: string | undefined
  /** A second paragraph, such as another way to do it with its `ShortcutKeys`. */
  hint?: ReactNode
  /** The next step, as a primary button. */
  action?: ReactNode
  /** Alias of `action`; `action` wins when both are set. */
  primary?: ReactNode
  /** A quieter alternative to the action, such as the documentation. */
  secondary?: ReactNode
  /** Notice that filters hide items. */
  filtered?: EmptyStateFiltered | undefined
  compact?: boolean
  /** Center the text and the drawing, for a side panel. */
  centered?: boolean
  className?: string
}) {
  const main = action ?? primary
  return (
    <div className={clsx(css.root, compact ? css.compact : illustration !== undefined && css.page, centered && css.centered, className)}>
      {illustration !== undefined
        ? <Illustration variant={illustration} size={compact ? 92 : 124} trim />
        : icon !== undefined && <span className={css.tile} aria-hidden="true">{icon}</span>}
      <div className={css.text}>
        <h2 className={css.title}>{title}</h2>
        {body !== undefined && <p className={css.body}>{body}</p>}
        {hint !== undefined && <p className={css.body}>{hint}</p>}
      </div>
      {(main !== undefined || secondary !== undefined) && <div className={css.actions}>{main}{secondary}</div>}
      {filtered !== undefined && (
        <div className={css.filtered}>
          <span><strong>{filtered.count}</strong> {filtered.text}</span>
          <Button size="xs" onClick={filtered.onAction}>{filtered.action}</Button>
        </div>
      )}
    </div>
  )
}
