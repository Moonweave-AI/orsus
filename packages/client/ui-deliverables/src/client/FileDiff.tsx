/** The turn-tail preview and Sidebar review comparison: the shared comparison with this package's copy. */
import type { ReactNode } from 'react'
import { FileDiff as SharedFileDiff } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { ChangesDiffState } from './changes-diff.ts'
import type { NS } from './locales.ts'

export { hunkRows, MAX_RENDERED_LINES, renderedHunks, splitRows } from '@moonweaveai/orsus-client-ui-primitives'
export type { DiffRow, SplitRow } from '@moonweaveai/orsus-client-ui-primitives'

/**
 * Render one turn's file comparison.
 * @param props - comparison state, layout choices, retry action, and the package translator.
 * @returns the comparison or its loading, unavailable, or error state.
 */
export function FileDiff({ state, split, wrap, retry, t }: {
  state: ChangesDiffState | undefined
  split: boolean
  wrap: boolean
  retry: () => void
} & PropsLocale<typeof NS>): ReactNode {
  return <SharedFileDiff state={state} split={split} wrap={wrap} retry={retry} labels={{
    loading: t('diff.loading'),
    missing: t('diff.missing'),
    error: t('diff.error'),
    retry: t('presented.retry'),
    binary: t('diff.binary'),
    oversized: t('diff.oversized'),
    created: t('diff.created'),
    deleted: t('diff.deleted'),
    unchanged: t('diff.unchanged'),
    coarse: t('diff.coarse'),
    truncated: count => t('diff.truncated', { count: String(count) }),
  }} />
}
