/**
 * Appearance preference row registered into the General section item slot
 * (figma 501:30012 'Frame 2117131228'): title + three preference cubes.
 * Registered by this package — the theme feature owns its own settings
 * surface. Selection follows the persisted preference, never the resolved
 * active theme.
 */
import clsx from 'clsx'
import type { CSSProperties } from 'react'
import { IconCheckOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import type { PropsLocale, PropsRuntime, PropsStore } from '@moonweaveai/cantilune-client-ui-slots'
import { DEFAULT_ACCENT, THEME_ACCENTS, THEME_DENSITIES, type ThemeAccent, type ThemeDensity, type ThemePreference } from '../theme-settings.ts'
import { accentSwatch } from '../appearance-tokens.ts'
import type {} from '@moonweaveai/cantilune-client-ui-settings/client'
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
          <div className={css.accentControls}>
            <div className={css.swatches} role="group" aria-label={t('accent.title')}>
              {THEME_ACCENTS.map(accent => (
                <button key={accent} type="button" className={css.swatch} style={{ '--swatch-fill': accentSwatch(accent) } as CSSProperties}
                  aria-label={t(`accent.${accent}`)} title={t(`accent.${accent}`)} aria-pressed={appearance.accent === accent}
                  disabled={!appearance.writable} onClick={() => { setAccent(accent) }}>
                  {appearance.accent === accent && <IconCheckOutlineRegular size={12} aria-hidden="true" />}
                </button>
              ))}
            </div>
            {(!fullPage || appearance.accent !== DEFAULT_ACCENT) &&
              <button type="button" className={css.reset} disabled={!appearance.writable || appearance.accent === DEFAULT_ACCENT}
                onClick={() => { setAccent(DEFAULT_ACCENT) }}>{t('accent.reset')}</button>}
          </div>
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
