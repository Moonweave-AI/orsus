/** Compact Space icon control shared by creation and settings. */
import { useId, useState, type ReactNode } from 'react'
import { IconFolderOpenOutlineRegular, Menu } from '@moonweaveai/orsus-client-ui-primitives'
import { SpaceIconPicker, SpaceIconValue } from './SpaceIconPicker.tsx'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceCreationWizard.module.css'

/**
 * Edit the icon shown on the Space's identity tile.
 * @param props - current value and its controlled update callback.
 * @returns the icon field.
 */
export function SpaceIdentityInputs({ icon, setIcon, disabled, t }: {
  readonly icon: string | null
  readonly setIcon: (value: string | null) => void
  readonly disabled: boolean
  readonly t: SpaceTranslate
}): ReactNode {
  const id = useId()
  const [open, setOpen] = useState(false)
  return <div className={css.iconRow}>
    <span id={`${id}-icon`}>{t('page.icon')}</span>
    <Menu compact dense portal open={open} onClose={() => { setOpen(false) }}
      anchor={<button type="button" className={css.iconTile} aria-label={t('icon.choose')} aria-describedby={`${id}-icon`}
        aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => { setOpen(value => !value) }}>
        {icon === null ? <IconFolderOpenOutlineRegular size={20} /> : <SpaceIconValue value={icon} size={20} />}
      </button>}>
      <SpaceIconPicker value={icon} t={t} onChange={(value) => { setIcon(value); setOpen(false) }} />
    </Menu>
  </div>
}
