/** Persistent notice for plugins whose browser code could not be loaded on this page. */
import { useState } from 'react'
import type { ClientEntryState } from '@moonweaveai/orsus-client-modules/client'
import { Button, IconButton, IconCloseOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
// Type-only: pulls ui-layout's SlotMap merge (the 'shell.overlay' entry).
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import css from './ClientSyncNotice.module.css'

/** Registrant-private face: the page's plugin state and its retry. */
export type ClientSyncNoticeInjected = {
  /** Load the failed plugins of this page again; the Host's enablement stays as it is. */
  retryClient: () => void
  hooks: {
    /** Synchronization state owned by the page's module system. */
    clientEntries: HostObservable<ClientEntryState>
  }
}

/** Overlay props: the root overlay owner share, the `settings` copy, and the injected face. */
export type ClientSyncNoticeProps =
  PropsRuntime<'shell.overlay'> & PropsLocale<'settings'> & InjectFace<ClientSyncNoticeInjected>

/**
 * Name the plugins that failed on this page and offer to load them again. A retry keeps the card in place until
 * it settles. Closing hides the card until the next synchronization reports a failure.
 * @param props - the page's plugin state, its retry, and localized copy.
 * @returns the card while a failure is known; otherwise nothing.
 */
export function ClientSyncNotice({ useClientEntries, retryClient, t }: ClientSyncNoticeProps) {
  const { syncing, failures } = useClientEntries(value => value)
  const [shown, setShown] = useState(failures)
  const [closed, setClosed] = useState<ClientEntryState['failures']>()
  // A synchronization publishes no failures while it runs, so the settled ones stay until it ends.
  if (!syncing && shown !== failures) setShown(failures)
  const rows = shown.filter(failure => failure.waiting !== true)
  if (rows.length === 0 || closed === shown) return null
  return (
    <div className={css.notice} data-client-sync-failure="" aria-busy={syncing}>
      <div className={css.head}>
        <p className={css.title} role="alert">{t('clientSync.failed')}</p>
        <IconButton size="xs" icon={IconCloseOutlineRegular} label={t('clientSync.close')} side="top" onClick={() => { setClosed(shown) }} />
      </div>
      <ul className={css.list}>
        {rows.map(failure => <li key={failure.id}>{failure.id}: {failure.message}</li>)}
      </ul>
      <Button size="sm" variant="secondary" disabled={syncing} onClick={retryClient}>
        {t('clientSync.retry')}
      </Button>
    </div>
  )
}
