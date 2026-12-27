/** Catalog query states shared by the task list, the detail, and the task tab. */
import type { ReactNode } from 'react'
import { ErrorBar, Button, ErrorState } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import css from './TaskManagerPage.module.css'

/** Props of the catalog states: query state, shown content, and the retry action. */
export type CatalogFeedbackProps = PropsLocale<'schedule.manager'> & {
  /** Catalog query state; loading and a failed read each render their own state. */
  readonly status: 'loading' | 'ready' | 'error'
  /**
   * Whether catalog content is on screen: shown content keeps a compact
   * failure notice beside it, while an empty panel centers its states.
   */
  readonly populated: boolean
  /** Reload the catalog after a query failure. */
  readonly onRetry: () => Promise<void>
  /** Whether an empty panel is a tab or side panel rather than the page. */
  readonly compact?: boolean
}

/**
 * Render the catalog's loading and query-failure states.
 *
 * An empty panel shows the catalog skeleton while loading and the failed view with its
 * retry; a panel that already shows content keeps a compact notice for a failed
 * refresh, and stays silent while a refresh loads, so the retained rows remain
 * readable. Deletion outcomes are not catalog states: the app-wide toast
 * announces them.
 * @param props - query state, whether content is shown, the retry action, the compact form, and localized copy.
 * @returns the applicable states, or nothing while the catalog is ready.
 */
export function CatalogFeedback({ status, populated, onRetry, compact = false, t }: CatalogFeedbackProps): ReactNode {
  return <>
    {status === 'loading' && !populated && <div className={css.catalogSkeleton} role="status" aria-label={t('list.loading')}>
      <span /><span /><span />
    </div>}
    {status === 'error' && (populated
      ? <div className={css.notice}>
        <ErrorBar>{t('list.error')}</ErrorBar>
        <Button variant="secondary" size="sm" onClick={() => { void onRetry() }}>{t('list.retry')}</Button>
      </div>
      : <ErrorState
        compact={compact}
        title={t('list.errorTitle')}
        desc={t('list.errorBody')}
        retryLabel={t('list.retry')}
        onRetry={() => { void onRetry() }}
      />)}
  </>
}
