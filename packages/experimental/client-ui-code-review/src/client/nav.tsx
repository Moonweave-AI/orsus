/** The sidebar glyph and the count of reviews that wait for the member. */
import type { ReactNode } from 'react'
import { GitPullRequest } from 'lucide-react'
import type { PropsLocale, SnapshotSelectorHook } from '@moonweaveai/orsus-client-ui-slots'
import type { CodeReviewModel } from './controller.ts'
import css from './CodeReview.module.css'

/** @returns the sidebar glyph. */
export function CodeReviewIcon({ size }: { size?: number | undefined }): ReactNode {
  return <GitPullRequest size={size ?? 16} aria-hidden="true" />
}

/** @returns the count, or nothing when no review waits. */
export function CodeReviewBadge({ useModel, t }: {
  useModel: SnapshotSelectorHook<CodeReviewModel>
} & PropsLocale<'codeReview'>): ReactNode {
  const needs = useModel(state => state.needs)
  if (needs === 0) return null
  return <span className={css.badge} aria-label={t('badge', { count: String(needs) })}>{needs > 99 ? '99+' : needs}</span>
}
