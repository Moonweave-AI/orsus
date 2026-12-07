/** Week-start preference saved to the active Host profile. */
import { useEffect, useId, useRef, useState } from 'react'
import { SegmentedControl } from '@moonweaveai/cantilune-client-ui-primitives'
import type { SettingsMirrorSnapshot } from '@moonweaveai/cantilune-client-ui-settings/client'
import type { HostObservable, InjectFace, PropsLocale } from '@moonweaveai/cantilune-client-ui-slots'
import { PRIVACY_NAMESPACE } from './PrivacySection.tsx'
import css from './GeneralSection.module.css'

type WeekStart = 'monday' | 'sunday'

/** Preference and revision-aware save operations supplied by Settings. */
export interface WeekStartRowFace {
  readonly hooks: { readonly weekStartSettings: HostObservable<SettingsMirrorSnapshot> }
  /** @returns after the shared Host settings mirror is ready or has failed. */
  readonly ensureSettings: () => Promise<void>
  /** @param value - first day of the week. @param revision - displayed Host revision. */
  readonly saveWeekStart: (value: WeekStart, revision: number) => Promise<void>
}

/**
 * Choose the first day of the week using the last confirmed profile value.
 * @param props - locale copy and the Host settings projection.
 * @returns the preference row when the profile serves it.
 */
export function WeekStartRow({ t, useWeekStartSettings, ensureSettings, saveWeekStart }:
  PropsLocale<'settings'> & InjectFace<WeekStartRowFace>) {
  const id = useId()
  const view = useWeekStartSettings(state => state.view)
  const namespace = view?.namespaces.find(entry => entry.ns === PRIVACY_NAMESPACE)
  const value = namespace?.value
  const day = typeof value === 'object' && value !== null && !Array.isArray(value) ? value.weekStartsOn : undefined
  const writing = useRef(false)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => { void ensureSettings() }, [ensureSettings])
  if (namespace === undefined || (day !== 'monday' && day !== 'sunday')) return null
  const save = async (next: WeekStart): Promise<void> => {
    if (!view?.writable || writing.current) return
    writing.current = true
    setPending(true)
    setFailed(false)
    try { await saveWeekStart(next, namespace.revision) }
    catch { setFailed(true) }
    finally { writing.current = false; setPending(false) }
  }
  return <div className={css.preferenceRow}>
    <div>
      <span>{t('general.weekStart')}</span>
      {failed && <p role="alert" className={css.saveError}>{t('general.weekSaveFailed')}</p>}
    </div>
    <SegmentedControl id={id} value={day} label={t('general.weekStart')}
      options={[{ value: 'monday', label: t('general.weekMonday') }, { value: 'sunday', label: t('general.weekSunday') }]}
      disabled={pending || !view?.writable} onChange={(next) => { void save(next) }} />
  </div>
}
