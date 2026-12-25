/** Privacy controls backed by the active Host profile's settings document. */
import { useEffect, useRef, useState } from 'react'
import { ErrorState, Switch } from '@moonweaveai/orsus-client-ui-primitives'
import type { SettingsMirrorSnapshot } from '@moonweaveai/orsus-client-ui-settings/client'
import type { HostObservable, InjectFace, PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import css from './PrivacySection.module.css'

const SAVED_VISIBLE_MS = 1800

/** Host settings keys exposed on the Privacy page. */
export type PrivacyKey = 'diagnosticsEnabled' | 'localIndexingEnabled'

/** Shared settings projection and guarded update operation. */
export interface PrivacySectionInjected {
  readonly hooks: { readonly privacySettings: HostObservable<SettingsMirrorSnapshot> }
  /** @returns after a settings snapshot is available or has failed. */
  readonly ensureSettings: () => Promise<void>
  /** @param key - field to change. @param enabled - new value. @param revision - last observed namespace revision. */
  readonly save: (key: PrivacyKey, enabled: boolean, revision: number) => Promise<void>
}

/** Namespace registered under the settings entry's loader id. */
export const PRIVACY_NAMESPACE = 'ui-settings-general'

/**
 * Render settings using the authoritative profile revision, retaining the last settings on a failed write.
 * @param props - settings projection, Host operation and copy.
 * @returns privacy settings section.
 */
export function PrivacySection({ usePrivacySettings, ensureSettings, save, t }:
  InjectFace<PrivacySectionInjected> & PropsLocale<'settings'>) {
  const { view, error, status } = usePrivacySettings(state => state)
  const namespace = view?.namespaces.find(row => row.ns === PRIVACY_NAMESPACE)
  const writing = useRef(false)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const [saved, setSaved] = useState(false)
  useEffect(() => { void ensureSettings() }, [ensureSettings])
  useEffect(() => {
    if (!saved) return
    const timer = window.setTimeout(() => { setSaved(false) }, SAVED_VISIBLE_MS)
    return () => { window.clearTimeout(timer) }
  }, [saved])
  const value = namespace?.value
  const preferences = typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined
  const diagnostics = preferences?.diagnosticsEnabled
  const indexing = preferences?.localIndexingEnabled
  const change = async (key: PrivacyKey, enabled: boolean): Promise<void> => {
    if (namespace === undefined || writing.current || view?.writable !== true) return
    writing.current = true
    setPending(true)
    setFailed(false)
    setSaved(false)
    try { await save(key, enabled, namespace.revision); setSaved(true) }
    catch { setFailed(true) }
    finally { writing.current = false; setPending(false) }
  }

  return <section className={css.section} aria-label={t('privacy.title')} data-testid="settings-privacy-section" aria-busy={pending}>
    {(typeof diagnostics !== 'boolean' || typeof indexing !== 'boolean') ?
      status === 'ready' || (status === 'idle' && error !== null) ? <ErrorState
        compact
        illustration="locked"
        title={t('privacy.loadFailed')}
        desc={t('privacy.loadFailedBody')}
        retryLabel={t('privacy.retry')}
        {...status === 'idle' ? { onRetry: () => { void ensureSettings() } } : {}}
      /> : <p role="status" className={css.message}>{t('privacy.loading')}</p> : <>
        <div className={css.row}>
          <div><h2>{t('privacy.telemetry.title')}</h2><p>{t('privacy.telemetry.description')}</p></div>
          <Switch checked={diagnostics} label={t('privacy.telemetry.title')} disabled={pending || !view?.writable}
            onChange={(value) => { void change('diagnosticsEnabled', value) }} />
        </div>
        <div className={css.row}>
          <div><h2>{t('privacy.indexing.title')}</h2><p>{t('privacy.indexing.description')}</p></div>
          <Switch checked={indexing} label={t('privacy.indexing.title')} disabled={pending || !view?.writable}
            onChange={(value) => { void change('localIndexingEnabled', value) }} />
        </div>
        {failed && <p role="alert" className={css.message}>{t('privacy.saveFailed')}</p>}
        {saved && <p role="status" className={css.saved}>{t('privacy.saved')}</p>}
      </>}
  </section>
}
