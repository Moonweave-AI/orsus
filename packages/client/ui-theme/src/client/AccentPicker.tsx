/** Accent presets over the theme default: one swatch per preset and a reset to the active theme's own accent. */
import type { CSSProperties } from 'react'
import { IconCheckOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import { accentSwatch, PICKED_ACCENTS } from '../appearance-tokens.ts'
import { DEFAULT_ACCENT, type ThemeAccent } from '../theme-settings.ts'
import css from './AccentPicker.module.css'

/** Props of {@link AccentPicker}. */
export interface AccentPickerProps {
  /** Localized text. */
  t: TranslateNS<'settings.theme'>
  /** Stored accent. */
  accent: ThemeAccent
  /** Whether the Host refuses writes. */
  disabled: boolean
  /** Save a preset, or the theme default. */
  onChange: (accent: ThemeAccent) => void
}

/**
 * Render the accent choice.
 * @param props - stored accent and its writer.
 * @returns the swatch group, then the default marker or the reset.
 */
export function AccentPicker({ t, accent, disabled, onChange }: AccentPickerProps) {
  const isDefault = accent === DEFAULT_ACCENT
  return (
    <div className={css.controls}>
      <div className={css.swatches} role="group" aria-label={t('accent.title')}>
        {PICKED_ACCENTS.map(preset => (
          <button key={preset} type="button" className={css.swatch} style={{ '--swatch-fill': accentSwatch(preset) } as CSSProperties}
            aria-label={t(`accent.${preset}`)} title={t(`accent.${preset}`)} aria-pressed={accent === preset}
            disabled={disabled} onClick={() => { onChange(preset) }}>
            {accent === preset && <IconCheckOutlineRegular size={12} aria-hidden="true" />}
          </button>
        ))}
      </div>
      {isDefault
        ? <span className={css.current}>{t('accent.default')}</span>
        : <button type="button" className={css.reset} disabled={disabled}
          onClick={() => { onChange(DEFAULT_ACCENT) }}>{t('accent.reset')}</button>}
    </div>
  )
}
