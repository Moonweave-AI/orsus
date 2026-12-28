/** Compact Space icon and accent controls shared by creation and settings. */
import { useId, useState, type ReactNode } from 'react'
import { IconCheckOutlineRegular, IconFolderOpenOutlineRegular, Menu } from '@moonweaveai/orsus-client-ui-primitives'
import { SpaceIconPicker, SpaceIconValue } from './SpaceIconPicker.tsx'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceCreationWizard.module.css'
import settingsCss from './SpacePage.module.css'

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
  const [open, setOpen] = useState(false)
  return <>
    <div className={css.iconRow}>
      <span id={`${id}-icon`}>{t('page.icon')}</span>
      <Menu compact dense portal open={open} onClose={() => { setOpen(false) }}
        anchor={<button type="button" className={css.iconTile} aria-label={t('icon.choose')} aria-describedby={`${id}-icon`}
          aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => { setOpen(value => !value) }}>
          {icon === null ? <IconFolderOpenOutlineRegular size={20} /> : <SpaceIconValue value={icon} size={20} />}
        </button>}>
        <SpaceIconPicker value={icon} t={t} onChange={(value) => { setIcon(value); setOpen(false) }} />
      </Menu>
    </div>
    <fieldset className={settingsCss.spaceAccentPicker} disabled={disabled} aria-describedby={`${id}-accent-help`}>
      <legend>{t('space.accent')}</legend>
      {accents.map(choice => <label key={choice} className={settingsCss.spaceAccentChoice} data-accent={choice}
        data-checked={accent === choice || undefined} data-disabled={disabled || undefined}>
        <input type="radio" name={`${id}-accent`} aria-label={t(`space.accent.${choice}`)} checked={accent === choice}
          onChange={() => { setAccent(choice) }} />
        <span aria-hidden="true">{accent === choice && <IconCheckOutlineRegular size={16} />}</span>
      </label>)}
    </fieldset>
    <p className={css.hint} id={`${id}-accent-help`}>{t('space.accentHelp')}</p>
  </>
}
