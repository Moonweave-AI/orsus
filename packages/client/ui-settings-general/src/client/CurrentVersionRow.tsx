/** Installed release version in General Settings for Web and Desktop. */
import { Button } from '@moonweaveai/cantilune-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/cantilune-client-ui-slots'
import type { DesktopUpdateView } from '../types.ts'
import css from './CurrentVersionRow.module.css'

/** The native updater reports whether its General Settings action is available. */
export interface CurrentVersionRowFace {
  hooks: { currentUpdate: HostObservable<DesktopUpdateView> }
  openUpdate: () => void
}

/**
 * Render the version embedded by the client build; partial builds without metadata omit the row.
 * @param props - runtime share and localized copy.
 * @returns the current release label, or nothing when build metadata is absent.
 */
export function CurrentVersionRow({ t, useCurrentUpdate, openUpdate, fullPage }:
  PropsRuntime<'settings.general.item'> & PropsLocale<'settings'> & Partial<InjectFace<CurrentVersionRowFace>>) {
  const version = process.env.DSH_CLIENT_VERSION
  const update = useCurrentUpdate?.(state => state)
  if (version === undefined) return null
  const checkUpdate = update?.presentation !== undefined && <Button size="sm" variant="ghost"
    disabled={update.opening || ['checking', 'downloading', 'verifying', 'installing'].includes(update.presentation.phase)}
    onClick={openUpdate}>{t('general.checkUpdate')}</Button>
  if (fullPage) return <div className={css.pageRow}>
    <span>{t('general.versionTitle')}</span>
    <div className={css.versionActions}><span className={css.version}>{version}</span>{checkUpdate}</div>
  </div>
  return <div className={css.row}>
    <span>{t('general.currentVersion', { version })}</span>
    {checkUpdate}
  </div>
}
