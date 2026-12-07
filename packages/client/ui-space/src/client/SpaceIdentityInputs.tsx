/** Compact Space icon and accent controls shared by creation and settings. */
import { useId, type ReactNode } from 'react'
import { IconCheckOutlineRegular, Input } from '@moonweaveai/cantilune-client-ui-primitives'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceCreationWizard.module.css'
import settingsCss from './SpacePage.module.css'

const presets = ['🌙', '🪐', '🧭', '🧶', '🔭', '🌱', '⚙️', '📚', '🚀', '🎨']
const accents = ['indigo', 'violet', 'teal', 'green', 'amber', 'rose'] as const

/** Available theme accents for a Space identity. */
export type SpaceAccent = typeof accents[number]

/**
 * Edit the icon and accent shown on the Space's identity tile.
 * @param props - current values and their controlled update callbacks.
 * @returns grouped icon and accent fields.
 */
export function SpaceIdentityInputs({ icon, accent, setIcon, setAccent, disabled, t }: {
  readonly icon: string | null
  readonly accent: SpaceAccent
  readonly setIcon: (value: string | null) => void
  readonly setAccent: (value: SpaceAccent) => void
  readonly disabled: boolean
  readonly t: SpaceTranslate
}): ReactNode {
  const id = useId()
  return <>
    <fieldset className={css.iconChoices} disabled={disabled} role="radiogroup" aria-label={t('page.icon')}>
      <legend>{t('page.icon')}</legend>
      <div className={css.icons}>
        {presets.map(value => <label key={value} className={css.iconChoice}>
          <input type="radio" name={`${id}-icon`} value={value} checked={icon === value} aria-label={value}
            onChange={() => { setIcon(value) }} />
          <span aria-hidden="true">{value}</span>
        </label>)}
        <Input type="text" aria-label={t('space.customIcon')} placeholder={t('space.customIcon')}
          maxLength={24} value={icon !== null && !presets.includes(icon) ? icon : ''}
          onChange={(event) => { setIcon(event.target.value || null) }} />
      </div>
    </fieldset>
    <fieldset className={settingsCss.spaceAccentPicker} disabled={disabled} aria-describedby={`${id}-accent-help`}>
      <legend>{t('space.accent')}</legend>
      {accents.map(choice => <label key={choice} className={settingsCss.spaceAccentChoice} data-accent={choice}>
        <input type="radio" name={`${id}-accent`} aria-label={t(`space.accent.${choice}`)} checked={accent === choice}
          onChange={() => { setAccent(choice) }} />
        <span aria-hidden="true">{accent === choice && <IconCheckOutlineRegular size={16} />}</span>
      </label>)}
    </fieldset>
    <p className={css.hint} id={`${id}-accent-help`}>{t('space.accentHelp')}</p>
  </>
}
