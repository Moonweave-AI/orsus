/** Turn changes show as one link with the recorded line counts; the files and diffs open in the review tab. */
import {
  IconFolderGitOutlineMedium, Button,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { ChangesSummary } from '../changes.ts'
import type { NS } from './locales.ts'
import css from './ChangedFiles.module.css'

const GROUPED = new Intl.NumberFormat('en-US')

/**
 * Render the link to one turn's review with the Host's line totals.
 * @param props - the recorded totals, the review opener, and localized copy.
 * @returns the link.
 */
export function ChangedFiles({ changes, openReview, t }: {
  changes: Pick<ChangesSummary, 'added' | 'deleted'>
  /** Open the turn's review on its first file. */
  openReview: () => void
} & PropsLocale<typeof NS>) {
  return <Button size="sm" className={css.link} data-changed-files onClick={openReview} icon={<IconFolderGitOutlineMedium size={14} />}>
    <span>{t('changes.reviewLink')}</span>
    <span className={css.added}>{t('changes.added', { count: GROUPED.format(changes.added) })}</span>
    <span>{t('changes.deleted', { count: GROUPED.format(changes.deleted) })}</span>
  </Button>
}
