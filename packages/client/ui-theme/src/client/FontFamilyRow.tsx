/**
 * Font-family preference row rendered inside the font settings group, once
 * per font role: title + role description + a text field holding the
 * comma-separated family list. Blur or Enter normalizes and commits the list;
 * an empty field restores the built-in stack. The field shows the persisted
 * list and resets whenever that list changes.
 */
import { useState } from 'react'
import { Input } from '@moonweaveai/cantilune-client-ui-primitives'
import type { PropsLocale, PropsRuntime, PropsStore } from '@moonweaveai/cantilune-client-ui-slots'
import { normalizeFontFamily, type FontRole } from '../theme-settings.ts'
import type {} from '@moonweaveai/cantilune-client-ui-settings/client'
import type { createFontRowStore } from './settings-store.ts'
import rowCss from './FontSizeRow.module.css'
import css from './FontFamilyRow.module.css'

const textFamilyPresets = [
  { label: 'font.inter', value: '' },
  { label: 'font.system', value: normalizeFontFamily('system-ui, PingFang SC, Noto Sans SC, sans-serif') },
  { label: 'font.serif', value: normalizeFontFamily('Georgia, Songti SC, Noto Serif CJK SC, serif') },
] as const

/** Injected business face: the row's font role and its write. */
export interface FontFamilyRowInjected {
  /** Font role this row edits. */
  role: FontRole
  /** Change this role's font list (normalized by the theme service). */
  setFontFamily: (value: string) => void
}

/** Full component props: runtime share + store share + locale seat + injected face. */
export type FontFamilyRowComponentProps =
  PropsRuntime<'settings.general.item'> & PropsStore<ReturnType<typeof createFontRowStore>>
  & PropsLocale<'settings.theme'> & FontFamilyRowInjected

/**
 * Render one font-family row.
 * @param props - composed slot props.
 * @returns the row element tree.
 */
export function FontFamilyRow({ t, role, setFontFamily, useStore, fullPage }: FontFamilyRowComponentProps) {
  const value = useStore(s => s.fontFamilies[role])
  const presetPicker = fullPage && role === 'text'
  const title = t(presetPicker ? 'font.title' : `fontFamily.${role}.title`)
  const [custom, setCustom] = useState(false)
  const selected = textFamilyPresets.find(preset => preset.value === value)
  const editCustom = custom || selected === undefined
  const commit = (input: HTMLInputElement): void => {
    input.value = normalizeFontFamily(input.value)
    setFontFamily(input.value)
  }
  return (
    <div className={rowCss.row} data-full-page={fullPage || undefined}>
      <div className={rowCss.rowText}>
        <div className={rowCss.title}>{title}</div>
        <div className={rowCss.desc}>{t(presetPicker ? 'font.description' : `fontFamily.${role}.description`)}</div>
      </div>
      {presetPicker && <select className={rowCss.select} value={editCustom ? 'custom' : selected.value}
        aria-label={title} onChange={(event) => {
          const next = event.target.value
          setCustom(next === 'custom')
          if (next !== 'custom') setFontFamily(next)
        }}>
        {textFamilyPresets.map(preset => <option key={preset.label} value={preset.value}>{t(preset.label)}</option>)}
        <option value="custom">{t('font.custom')}</option>
      </select>}
      {(!presetPicker || editCustom) && <Input
        key={value}
        className={css.field as string}
        defaultValue={value}
        placeholder={t('fontFamily.placeholder')}
        aria-label={presetPicker ? t('font.custom') : title}
        spellCheck={false}
        autoComplete="off"
        onBlur={(event) => { commit(event.currentTarget) }}
        maxLength={200}
        onKeyDown={(event) => {
          // oxlint-disable-next-line typescript/no-deprecated -- Some IMEs report composition only through keyCode 229.
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          if (event.key === 'Enter') event.currentTarget.blur()
        }}
      />}
    </div>
  )
}
