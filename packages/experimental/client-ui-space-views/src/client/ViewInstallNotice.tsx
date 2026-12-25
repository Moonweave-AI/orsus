import type { ReactNode } from 'react'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from './locales.ts'
import { Button, EmptyState } from '@moonweaveai/orsus-client-ui-primitives'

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
    <div role="status">
      <EmptyState
        compact
        illustration="apps"
        title={t('notice.title')}
        body={t('notice.body')}
        action={<Button variant="primary" size="md" onClick={() => { window.location.hash = '#/plugins' }}>{t('notice.open')}</Button>}
      />
    </div>
  )
}
