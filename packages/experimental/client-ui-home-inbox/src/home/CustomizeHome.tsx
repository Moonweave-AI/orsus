/** Customize Home: reorder the sections or hide the ones the member does not need. */
import type { ReactNode } from 'react'
import { SettingsDialog, kit, Button } from '@moonweaveai/orsus-client-ui-primitives'
import { HOME_HIDDEN_DEFAULT, HOME_SECTION_IDS, type HomeFields, type HomeLayoutInput } from './entity.ts'
import { IconEye, IconEyeOff, IconRotateCcw } from './icons.tsx'
import type { HomeTranslate } from './model.ts'

/** Props of {@link CustomizeHome}. */
export interface CustomizeHomeProps {
  readonly t: HomeTranslate
  readonly layout: HomeFields['layout']
  readonly onClose: () => void
  /** Store a layout; resolves true once stored. */
  readonly onChange: (layout: HomeLayoutInput) => Promise<boolean>
}

/**
 * Render the layout dialog.
 * @param props - copy, the stored layout, and the callbacks.
 * @returns the dialog with one row per section.
 */
export function CustomizeHome({ t, layout, onClose, onChange }: CustomizeHomeProps): ReactNode {
  const { order, hidden } = layout
  const move = (id: string, by: number): void => {
    const next = [...order]
    const from = next.indexOf(id as never)
    const to = from + by
    if (to < 0 || to >= next.length) return
    next.splice(to, 0, ...next.splice(from, 1))
    void onChange({ order: next, hidden: [...hidden] })
  }
  const toggle = (id: HomeFields['layout']['order'][number]): void => {
    void onChange({ order: [...order], hidden: hidden.includes(id) ? hidden.filter(other => other !== id) : [...hidden, id] })
  }
  return (
    <SettingsDialog title={t('customize')} description={t('customize.hint')} onClose={onClose} closeLabel={t('customize.close')} size="md"
      footer={(
        <>
          <Button size="md" icon={<IconRotateCcw size={16} />} variant="ghost" onClick={() => { void onChange({ order: [...HOME_SECTION_IDS], hidden: [...HOME_HIDDEN_DEFAULT] }) }}>{t('customize.reset')}</Button>
          <span style={{ flex: 1 }} />
          <Button size="md" variant="primary" onClick={onClose}>{t('customize.done')}</Button>
        </>
      )}>
      {order.map((id) => {
        const off = hidden.includes(id)
        return (
          <kit.SettingRow key={id} label={t(`section.${id}`)} dimmed={off} control={(
            <>
              <kit.IconButton icon={kit.IconArrowUp} label={t('customize.up')} size="xs" onClick={() => { move(id, -1) }} />
              <kit.IconButton icon={kit.IconArrowDown} label={t('customize.down')} size="xs" onClick={() => { move(id, 1) }} />
              <kit.IconButton icon={off ? IconEyeOff : IconEye} label={off ? t('customize.show') : t('customize.hide')} size="xs" pressed={!off} onClick={() => { toggle(id) }} />
            </>
          )} />
        )
      })}
    </SettingsDialog>
  )
}
