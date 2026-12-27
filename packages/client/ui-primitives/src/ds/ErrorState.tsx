/** ErrorState: the failed counterpart of EmptyState, announced as an alert, with an optional retry. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Button } from '../Button.tsx'
import { IconRefreshOutlineRegular } from '../icons/index.tsx'
import { Illustration, type IllustrationVariant } from './Illustration.tsx'
import css from './EmptyState.module.css'

/**
 * Render a failed page or region with an optional retry, laid out like {@link EmptyState}.
 * @param props - Caller-localized title, description, and retry label; retry handler, which alone shows the button;
 * another way out; the drawing, by default the warning sign; and compact mode for a panel, dialog, or section.
 * @returns the alert element.
 */
export function ErrorState({ title, desc, onRetry, retryLabel, secondary, illustration = 'error', compact = false, centered = false }: {
  title: string
  desc: string
  onRetry?: () => void
  retryLabel: string
  secondary?: ReactNode
  illustration?: IllustrationVariant
  compact?: boolean
  /** Center the text and the drawing, for a side panel. */
  centered?: boolean
}) {
  return (
    <div className={clsx(css.root, compact ? css.compact : css.page, centered && css.centered)} role="alert">
      <Illustration variant={illustration} size={compact ? 92 : 124} trim />
      <div className={css.text}>
        <h3 className={css.title}>{title}</h3>
        <p className={css.body}>{desc}</p>
      </div>
      {(onRetry !== undefined || secondary !== undefined) && (
        <div className={css.actions}>
          {onRetry !== undefined && (
            <Button size="md" variant="primary" icon={<IconRefreshOutlineRegular size={16} />} onClick={onRetry}>{retryLabel}</Button>
          )}
          {secondary}
        </div>
      )}
    </div>
  )
}
