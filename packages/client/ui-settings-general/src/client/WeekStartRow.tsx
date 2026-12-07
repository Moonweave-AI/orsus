/** Week-start preference synchronized between the Host profile and member region preferences. */
import { useEffect, useId, useRef, useState } from 'react'
import { SegmentedControl } from '@moonweaveai/orsus-client-ui-primitives'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import type { SettingsMirrorSnapshot } from '@moonweaveai/orsus-client-ui-settings/client'
import type { HostObservable, InjectFace, PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import { PRIVACY_NAMESPACE } from './PrivacySection.tsx'
import css from './GeneralSection.module.css'

/** Supported user-selectable start days of the week. */
export type WeekStartDay = 'monday' | 'sunday'

/** Member-preferences wire code for the start of the week. */
export type MemberWeekStart = 'mon' | 'sun' | 'sat'

/** Reactive week-start preference exposed to calendar views across the client. */
export interface WeekStartPreference {
  /** Current confirmed week-start day. */
  readonly value: ObservableSnapshot<WeekStartDay>
  /**
   * Read the ISO weekday index for the first column of a calendar grid.
   * @returns `1` for Monday or `7` for Sunday.
   */
  isoWeekday(): 1 | 7
  /**
   * Check whether calendar weeks start on Sunday.
   * @returns true when weeks start on Sunday.
   */
  startsOnSunday(): boolean
}

/** Live member-preferences snapshot slice consumed by {@link WeekStartRow}. */
export interface MemberWeekStartState {
  /** Member preference value when mounted and loaded. */
  readonly value?: WeekStartDay | undefined
  /** Whether the member preference store accepts writes. */
  readonly writable: boolean
}

/**
 * Convert a UI week-start setting to the `member-preferences` wire token.
 * @param day - UI week-start day.
 * @returns `'mon'` or `'sun'`.
 */
export function toMemberWeekStart(day: WeekStartDay): 'mon' | 'sun' {
  return day === 'sunday' ? 'sun' : 'mon'
}

/**
 * Convert a `member-preferences` `region.weekStart` token to the UI week-start setting.
 * @param value - stored member region weekStart token.
 * @returns `'monday'` or `'sunday'`, or `undefined` when absent or unsupported.
 */
export function fromMemberWeekStart(value: string | undefined): WeekStartDay | undefined {
  if (value === 'sun') return 'sunday'
  if (value === 'mon') return 'monday'
  return undefined
}

/**
 * Map a week-start preference to its ISO weekday number (`1` = Monday, `7` = Sunday).
 * @param day - UI week-start day.
 * @returns ISO weekday number.
 */
export function weekStartToIsoWeekday(day: WeekStartDay): 1 | 7 {
  return day === 'sunday' ? 7 : 1
}

/**
 * Extract `weekStartsOn` from a Host settings mirror snapshot when present.
 * @param snapshot - current Host settings mirror snapshot.
 * @returns confirmed profile week-start day, or `undefined` when unavailable.
 */
export function readWeekStartFromSettings(snapshot: SettingsMirrorSnapshot): WeekStartDay | undefined {
  const namespace = snapshot.view?.namespaces.find(entry => entry.ns === PRIVACY_NAMESPACE)
  const value = namespace?.value
  const raw = typeof value === 'object' && value !== null && !Array.isArray(value) ? value.weekStartsOn : undefined
  return raw === 'monday' || raw === 'sunday' ? raw : undefined
}

/** Preference and revision-aware save operations supplied by Settings. */
export interface WeekStartRowFace {
  readonly hooks: {
    readonly weekStartSettings: HostObservable<SettingsMirrorSnapshot>
    readonly memberWeekStart: HostObservable<MemberWeekStartState>
  }
  /** @returns after the shared Host settings mirror is ready or has failed. */
  readonly ensureSettings: () => Promise<void>
  /** @param value - first day of the week. @param revision - displayed Host revision when profile settings exist. */
  readonly saveWeekStart: (value: WeekStartDay, revision: number | undefined) => Promise<void>
}

/**
 * Choose the first day of the week using the synchronized member and Host profile value.
 * @param props - locale copy, Host settings projection, and synchronized member region preference.
 * @returns the preference row when either profile or member region preferences serve it.
 */
export function WeekStartRow({ t, useWeekStartSettings, useMemberWeekStart, ensureSettings, saveWeekStart }:
  PropsLocale<'settings'> & InjectFace<WeekStartRowFace>) {
  const id = useId()
  const view = useWeekStartSettings(state => state.view)
  const member = useMemberWeekStart(state => state)
  const namespace = view?.namespaces.find(entry => entry.ns === PRIVACY_NAMESPACE)
  const profileDay = readWeekStartFromSettings({ status: 'ready', error: null, view })
  const day = member.value ?? profileDay
  const writable = Boolean(view?.writable) || member.writable
  const writing = useRef(false)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => { void ensureSettings() }, [ensureSettings])
  if (day === undefined) return null
  const save = async (next: WeekStartDay): Promise<void> => {
    if (!writable || writing.current) return
    writing.current = true
    setPending(true)
    setFailed(false)
    try { await saveWeekStart(next, namespace?.revision) }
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
      disabled={pending || !writable} onChange={(next) => { void save(next) }} />
  </div>
}
