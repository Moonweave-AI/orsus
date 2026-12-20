/** ErrorState: centered alert state with an optional retry button. */
import clsx from 'clsx'
import { Button } from '../Button.tsx'
import { IconRefreshOutlineRegular, IconWarningTriangleOutlineRegular } from '../icons/index.tsx'
import css from './EmptyState.module.css'

/**
 * Render a centered error state with an optional retry.
 * @param props.title - caller-localized title.
 * @param props.desc - caller-localized description.
 * @param props.onRetry - retry handler; the retry button shows only when given.
 * @param props.retryLabel - caller-localized retry label.
 * @returns the alert element.
 */
export function ErrorState({ title, desc, onRetry, retryLabel }: {
  title: string
  desc: string
  onRetry?: () => void
  retryLabel: string
}) {
  return (
    <div className={css.root} role="alert">
      <span className={clsx(css.tile, css.tileDanger)} aria-hidden="true">
        <IconWarningTriangleOutlineRegular size={20} />
      </span>
      <h3 className={css.title}>{title}</h3>
      <p className={css.body}>{desc}</p>
      {onRetry !== undefined && (
        <div className={css.actions}>
          <Button size="sm" variant="secondary" icon={<IconRefreshOutlineRegular size={16} />} onClick={onRetry}>
            {retryLabel}
          </Button>
        </div>
      )}
    </div>
  )
}
