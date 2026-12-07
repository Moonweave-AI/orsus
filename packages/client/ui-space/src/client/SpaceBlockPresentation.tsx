/** Shared presentation controls for authored references and diagrams. */
import { useState } from 'react'
import { Menu, MenuItemButton, Tooltip, IconSlidersTwoOutlineRegular, IconCheckOutlineRegular } from '@moonweaveai/cantilune-client-ui-primitives'
import type { SpaceTranslate } from './SpacePage.tsx'
import css from './SpaceRichBlock.module.css'

/**
 * Choose the authored block's layout without moving focus into a modal.
 * @param props - current presentation, permitted widths and persisted change callback.
 * @returns an anchored compact layout menu.
 */
export function SpaceBlockPresentation({ width, display, locked, t, onWidth, onDisplay }: {
  readonly width: 'quarter' | 'third' | 'half' | 'full'
  readonly display?: 'reference' | 'card' | 'full'
  readonly locked: boolean
  readonly t: SpaceTranslate
  readonly onWidth: (width: 'quarter' | 'third' | 'half' | 'full') => void
  readonly onDisplay?: (display: 'reference' | 'card' | 'full') => void
}) {
  const [open, setOpen] = useState(false)
  if (locked) return null
  const widths = display === undefined ? ['third', 'half', 'full'] as const : ['quarter', 'third', 'half'] as const
  return <Menu portal compact dense open={open} onClose={() => { setOpen(false) }} anchor={
    <Tooltip label={t('linkedContent.layout')}><button type="button" className={css.control} aria-label={t('linkedContent.layout')}
      aria-expanded={open} onClick={() => { setOpen(value => !value) }}><IconSlidersTwoOutlineRegular size={15} /></button></Tooltip>
  }>
    {display === undefined ? null : (['reference', 'card', 'full'] as const).map(value => <MenuItemButton key={value}
      onSelect={() => { onDisplay?.(value); setOpen(false) }}>
      <span className={css.choice}>{t(`linkedContent.${value}`)}{display === value ? <IconCheckOutlineRegular size={14} /> : null}</span>
    </MenuItemButton>)}
    {display !== undefined && display !== 'card' ? null : widths.map(value => <MenuItemButton key={value}
      onSelect={() => { onWidth(value); setOpen(false) }}>
      <span className={css.choice}>{t(`linkedContent.width.${value}`)}{width === value ? <IconCheckOutlineRegular size={14} /> : null}</span>
    </MenuItemButton>)}
  </Menu>
}
