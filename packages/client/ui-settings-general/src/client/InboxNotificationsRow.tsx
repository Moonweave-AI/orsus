/** In-app Inbox notification preference when the Inbox capability is mounted. */
import { useRef, useState } from 'react'
import { Switch } from '@moonweaveai/cantilune-client-ui-primitives'
import type { ConfigFormSnapshot } from '@moonweaveai/cantilune-client-ui-settings/client'
import type { HostObservable, InjectFace, PropsLocale } from '@moonweaveai/cantilune-client-ui-slots'
import css from './GeneralSection.module.css'

type InboxNotifications = { inboxNotificationsEnabled?: boolean }
type InboxNotificationsFace = {
  hooks: { inboxNotifications: HostObservable<ConfigFormSnapshot<InboxNotifications>> }
  saveInboxNotifications: (enabled: boolean) => Promise<boolean>
}

/**
 * Show notification behavior for the running profile and save changes through its shared settings form.
 * @param props - Accepted profile preference, save operation, and locale.
 * @returns A switch when the Host projects the preference.
 */
export function InboxNotificationsRow({ t, useInboxNotifications, saveInboxNotifications }:
  PropsLocale<'settings'> & InjectFace<InboxNotificationsFace>) {
  const state = useInboxNotifications(value => value)
  const writing = useRef(false)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const enabled = state.value?.inboxNotificationsEnabled
  if (typeof enabled !== 'boolean') return null
  const save = async (next: boolean) => {
    if (!state.writable || writing.current) return
    writing.current = true
    setPending(true)
    setFailed(false)
    try { setFailed(!await saveInboxNotifications(next)) }
    catch { setFailed(true) }
    finally { writing.current = false; setPending(false) }
  }
  return <div className={css.preferenceRow}>
    <div className={css.preferenceCopy}>
      <span>{t('autonomy.notifications')}</span>
      <p className={css.preferenceDescription}>{t('autonomy.notificationsDescription')}</p>
      {failed && <p role="alert" className={css.saveError}>{t('autonomy.notificationsSaveFailed')}</p>}
    </div>
    <Switch checked={enabled} disabled={pending || !state.writable} label={t('autonomy.notifications')}
      onChange={(value) => { void save(value) }} />
  </div>
}
