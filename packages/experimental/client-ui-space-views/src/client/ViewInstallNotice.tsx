import type { ReactNode } from 'react'
import type { TranslateNS } from '@moonweaveai/cantilune-client-ui-slots'
import type { NS } from './locales.ts'
import css from './ViewInstallNotice.module.css'

/** Props of the notice shown for a saved view that no registered renderer draws. */
export interface ViewInstallNoticeProps {
  /** Translate in the Space views namespace. */
  readonly t: TranslateNS<typeof NS>
}

/**
 * Say that the saved view is unavailable and point to the Plugins page. The saved view is not edited.
 * @param props - the translator.
 * @returns an in-place notice for the view surface.
 */
export function ViewInstallNotice({ t }: ViewInstallNoticeProps): ReactNode {
  return (
    <div className={css.notice} role="status">
      <span className={css.title}>{t('notice.title')}</span>
      <p className={css.body}>{t('notice.body')}</p>
    </div>
  )
}
