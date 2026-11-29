/**
 * Dialog that reorders and hides the Home sections of one member.
 * @module @moonweaveai/dsh-experimental-client-ui-home-inbox/home/CustomizeHome
 */

import { useState, type ReactElement } from 'react'
import {
  Button, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, SettingRow, SettingsDialog,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { HomeTranslate } from './model.ts'
import { HOME_SECTIONS, type HomeSectionId, type HomeSectionLayout, type HomeSectionsRequest } from './types.ts'

/** Props of {@link CustomizeHome}. */
export interface CustomizeHomeProps {
  /** The layout the page shows now. */
  readonly layout: HomeSectionLayout
  /** Translate in the Home namespace. */
  readonly t: HomeTranslate
  /**
   * Store a layout.
   * @param request - ids in display order and the hidden ids.
   * @returns whether the Host stored it.
   */
  readonly save: (request: HomeSectionsRequest) => Promise<boolean>
  /** Close the dialog. */
  readonly onClose: () => void
}

/**
 * Show every section with move and hide controls. Each change is stored at once; a failed write leaves the shown layout
 * unchanged and says so.
 * @param props - the layout, translator, and save and close actions.
 * @returns the dialog.
 */
export function CustomizeHome({ layout, t, save, onClose }: CustomizeHomeProps): ReactElement {
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  async function commit(order: readonly HomeSectionId[], hidden: readonly HomeSectionId[]): Promise<void> {
    setSaving(true)
    setFailed(false)
    try {
      if (!await save({ order, hidden })) setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }
  // The first row's up button and the last row's down button are disabled, so a move always stays inside the list.
  const move = (id: HomeSectionId, step: -1 | 1): void => {
    const order = [...layout.order]
    const from = order.indexOf(id)
    order.splice(from, 1)
    order.splice(from + step, 0, id)
    void commit(order, layout.hidden)
  }
  const toggle = (id: HomeSectionId): void => {
    void commit(layout.order, layout.hidden.includes(id) ? layout.hidden.filter(other => other !== id) : [...layout.hidden, id])
  }
  return (
    <SettingsDialog
      title={t('customize.title')} description={t('customize.description')} size="md"
      closeLabel={t('customize.close')} onClose={onClose}
      footer={<>
        <Button variant="ghost" disabled={saving} onClick={() => { void commit(HOME_SECTIONS, []) }}>{t('customize.reset')}</Button>
        <Button variant="accent" onClick={onClose}>{t('customize.done')}</Button>
      </>}>
      {layout.order.map((id, index) => {
        const hidden = layout.hidden.includes(id)
        const name = t(`section.${id}`)
        return (
          <SettingRow key={id} label={name} dimmed={hidden} control={<>
            <Button size="sm" variant="ghost" aria-label={t('customize.up', { section: name })} disabled={saving || index === 0}
              onClick={() => { move(id, -1) }}><IconChevronUpOutlineRegular size={14} /></Button>
            <Button size="sm" variant="ghost" aria-label={t('customize.down', { section: name })}
              disabled={saving || index === layout.order.length - 1}
              onClick={() => { move(id, 1) }}><IconChevronDownOutlineRegular size={14} /></Button>
            <Button size="sm" variant="ghost" aria-pressed={!hidden} disabled={saving}
              aria-label={t(hidden ? 'customize.show' : 'customize.hide', { section: name })}
              onClick={() => { toggle(id) }}>{t(hidden ? 'customize.stateHidden' : 'customize.stateShown')}</Button>
          </>} />
        )
      })}
      {failed && <p role="alert">{t('customize.failed')}</p>}
    </SettingsDialog>
  )
}
