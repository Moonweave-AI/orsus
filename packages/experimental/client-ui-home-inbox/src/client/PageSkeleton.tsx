import type { ReactNode } from 'react'
import css from './PageSkeleton.module.css'

/**
 * Decorative placeholders for the daily-work views. The enclosing status names the active request.
 * @param props - the layout shown after loading.
 * @returns quiet placeholders that follow the page's content columns.
 */
export function PageSkeleton({ variant }: { readonly variant: 'reading' | 'split' | 'calendar' }): ReactNode {
  return (
    <div className={css.skeleton} data-variant={variant} aria-hidden="true">
      <div className={css.preview}>
        <span /><span /><span /><span />
      </div>
      {variant !== 'reading' && <div className={css.detail}><span /><span /><span /></div>}
    </div>
  )
}
