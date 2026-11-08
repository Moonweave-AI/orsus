import type { ReactNode } from 'react'
import type { TranslateNS } from '@moonweaveai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { VIEW_KIND_PROVIDERS } from './view-providers.ts'
import css from './ViewInstallNotice.module.css'

/** Props of the notice shown for a view kind with no registered renderer. */
export interface ViewInstallNoticeProps {
  /** Stored kind of the saved view. */
  readonly kind: string
  /** Translate in the Space views namespace. */
  readonly t: TranslateNS<typeof NS>
}

/**
 * Name the plugin that provides a view kind, or say that no installed plugin shows it. The saved view is not edited.
 * @param props - the view kind and translator.
 * @returns an in-place notice for the view surface.
 */
export function ViewInstallNotice({ kind, t }: ViewInstallNoticeProps): ReactNode {
  const plugin = VIEW_KIND_PROVIDERS[kind]
  return (
    <div className={css.notice} role="status">
      <span className={css.title}>{t('notice.title')}</span>
      <p className={css.body}>
        {plugin === undefined ? t('notice.unprovided', { kind }) : t('notice.provided', { kind, plugin })}
      </p>
    </div>
  )
}
