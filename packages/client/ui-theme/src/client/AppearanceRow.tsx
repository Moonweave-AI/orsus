/**
 * Appearance preference row registered into the General section item slot
 * (figma 501:30012 'Frame 2117131228'): title + three preference cubes.
 * Registered by this package — the theme feature owns its own settings
 * surface. Selection follows the persisted preference, never the resolved
 * active theme.
 */
import clsx from 'clsx'
import type { PropsLocale, PropsRuntime, PropsStore } from '@moonweaveai/orsus-client-ui-slots'
import { THEME_DENSITIES, type ThemeAccent, type ThemeDensity, type ThemePreference } from '../theme-settings.ts'
import { AccentPicker } from './AccentPicker.tsx'
import type {} from '@moonweaveai/orsus-client-ui-settings/client'
import type { createAppearanceRowStore } from './settings-store.ts'
import css from './AppearanceRow.module.css'

/** Injected business face: the preference write (t rides the standard locale seat). */
export interface AppearanceRowInjected {
  /** Switch the theme preference. */
  setTheme: (id: ThemePreference) => void
  /** Save the personal list density. */
  setDensity: (density: ThemeDensity) => void
  /** Save the personal accent preset. */
  setAccent: (accent: ThemeAccent) => void
}

/** Full component props: runtime share + store share + locale seat + injected face. */
export type AppearanceRowComponentProps =
  PropsRuntime<'settings.general.item'> & PropsStore<ReturnType<typeof createAppearanceRowStore>>
  & PropsLocale<'settings.theme'> & AppearanceRowInjected

const THEME_CHOICES = ['light', 'dark', 'system'] as const

/**
 * Render the Appearance row.
 * @param props - composed slot props.
 * @returns the row element tree.
 */
export function AppearanceRow({ t, setTheme, setDensity, setAccent, useStore, fullPage }: AppearanceRowComponentProps) {
  const preference = useStore(s => s.preference)
  const appearance = useStore(s => s.appearance)
  return (
    <>
      <div className={css.group} data-full-page={fullPage || undefined}>
        <div className={css.rowText}>
          <div className={css.title}>{t('appearance.title')}</div>
          <div className={css.description}>{t('appearance.description')}</div>
        </div>
        <div className={clsx(css.cubeRow, fullPage && css.themeChoices)} role="group" aria-label={t('appearance.title')}>
          {THEME_CHOICES.map(id => (
            <button
              key={id}
              type="button"
              className={clsx(css.themeCube, preference === id && css.selected)}
              aria-pressed={preference === id}
              onClick={() => { setTheme(id) }}
            >
              {t(`appearance.${id}`)}
            </button>
          ))}
        </div>
      </div>
      {appearance !== undefined && <>
        <div className={css.group} data-full-page={fullPage || undefined}>
          <div className={css.rowText}>
            <div className={css.title}>{t('accent.title')}</div>
            <div className={css.description}>{t('accent.description')}</div>
          </div>
          <AccentPicker t={t} accent={appearance.accent} disabled={!appearance.writable} onChange={setAccent} />
        </div>
        <div className={css.group} data-full-page={fullPage || undefined}>
          <div className={css.rowText}>
            <div className={css.title}>{t('density.title')}</div>
            <div className={css.description}>{t('density.description')}</div>
          </div>
          <div className={clsx(css.cubeRow, fullPage && css.densityChoices)} role="group" aria-label={t('density.title')}>
            {THEME_DENSITIES.map(density => (
              <button key={density} type="button" className={clsx(css.themeCube, appearance.density === density && css.selected)}
                aria-pressed={appearance.density === density} disabled={!appearance.writable} onClick={() => { setDensity(density) }}>
                {t(`density.${density}`)}
              </button>
            ))}
          </div>
        </div>
      </>}
    </>
  )
}
