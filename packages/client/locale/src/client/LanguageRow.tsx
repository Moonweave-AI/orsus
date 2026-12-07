/**
 * Language preference row registered into the General section item slot
 * (figma 501:30011 'Setting-Cell'): title + selector pill opening the locale
 * menu. Registered by this package — the locale feature owns its own
 * settings surface.
 */
import { useId, useState } from 'react'
import type { PropsLocale, PropsRuntime, PropsStore } from '@moonweaveai/cantilune-client-ui-slots'
import { IconChevronDownOutlineRegular, Menu, SegmentedControl } from '@moonweaveai/cantilune-client-ui-primitives'
import type {} from '@moonweaveai/cantilune-client-ui-settings/client'
import type { createLanguageRowStore } from './settings-store.ts'
import css from './LanguageRow.module.css'

/** Injected business face: the preference write (t rides the standard locale seat). */
export interface LanguageRowInjected {
  /** Switch the active locale (a registered locale id). */
  setLocale: (id: string) => void
}

/** Full component props: runtime share + store share + locale seat + injected face. */
export type LanguageRowComponentProps =
  PropsRuntime<'settings.general.item'> & PropsStore<ReturnType<typeof createLanguageRowStore>>
  & PropsLocale<'settings.locale'> & LanguageRowInjected

/**
 * Render the Language row.
 * @param props - composed slot props.
 * @returns the row element tree.
 */
export function LanguageRow({ t, setLocale, useStore, fullPage }: LanguageRowComponentProps) {
  const active = useStore(s => s.active)
  const options = useStore(s => s.options)
  const [open, setOpen] = useState(false)
  const id = useId()
  const activeLabel = options.find(o => o.id === active)?.label ?? active
  const segmented = fullPage && options.length === 2 && options.some(option => option.id === active)

  return (
    <div className={css.row} data-full-page={fullPage || undefined}>
      <div className={css.rowText}>
        <div className={css.title}>{t('language.title')}</div>
        {fullPage && <p className={css.description}>{t('language.description')}</p>}
      </div>
      {segmented ? <SegmentedControl id={id} label={t('language.title')} value={active}
        options={options.map(option => ({ value: option.id, label: option.label }))} onChange={setLocale} /> : <Menu
        open={open}
        onClose={() => { setOpen(false) }}
        items={options.map(o => ({ id: o.id, label: o.label }))}
        selectedId={active}
        onSelect={(id) => {
          setLocale(id)
          setOpen(false)
        }}
        align="end"
        portal
        anchor={(
          <button
            type="button"
            className={css.selector}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => { setOpen(v => !v) }}
          >
            {activeLabel}
            <IconChevronDownOutlineRegular className={css.chevron} />
          </button>
        )}
      />}
    </div>
  )
}
