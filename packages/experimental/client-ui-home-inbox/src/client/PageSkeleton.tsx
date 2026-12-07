/** Row placeholders for the Inbox and Planner while their first read is pending. */
import type { ReactNode } from 'react'
import { Skeleton } from '@moonweaveai/cantilune-client-ui-primitives'
import css from './PageSkeleton.module.css'

/**
 * Draw the visible rows while a queue or calendar is loading.
 * @param props - Which set of rows will populate after loading.
 * @returns Decorative placeholders, named by the enclosing loading status.
 */
export function PageSkeleton({ variant }: { readonly variant: 'split' | 'calendar' }): ReactNode {
  return (
    <div className={css.skeleton} data-variant={variant} aria-hidden="true">
      {Array.from({ length: variant === 'split' ? 7 : 8 }, (_, index) => (
        <div className={css.row} key={index}>
          {variant === 'split' && <Skeleton width={28} height={28} circle />}
          <div className={css.lines}>
            <Skeleton width={`${62 - (index % 3) * 12}%`} height={12} />
            <Skeleton width={`${38 + (index % 4) * 14}%`} height={10} />
          </div>
        </div>
      ))}
    </div>
  )
}
