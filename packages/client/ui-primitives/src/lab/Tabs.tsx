/** Lab Tabs and Segmented: the underline tab strip and the pill segmented control. */
import { Count } from './Badge.tsx'
import { I } from './Icon.tsx'
import { useIndicator } from './motion.ts'
import type { LabIcon } from './types.ts'
import css from './lab.module.css'

/** One tab of {@link Tabs}. */
export interface LabTab {
  id: string
  /** Caller-localized label. */
  label: string
  /** Trailing quiet count. */
  count?: number
  /** Forced state. */
  s?: 'hover' | 'disabled'
}

/**
 * Render an underline tab strip. The caller renders the selected panel.
 * @param props.items - tabs in display order.
 * @param props.value - selected tab id.
 * @param props.onChange - called with the id the user selected.
 * @returns the tab list.
 */
export function Tabs({ items, value, onChange, 'aria-label': ariaLabel }: { items: readonly LabTab[]; value: string; onChange?: (id: string) => void; 'aria-label'?: string | undefined }) {
  const ref = useIndicator<HTMLDivElement>('[aria-selected="true"]', value)
  return (
    <div ref={ref} className={css.tabs} role="tablist" aria-label={ariaLabel}>
      {items.map(tab => (
        <button key={tab.id} type="button" className={css.tab} role="tab" aria-selected={value === tab.id} data-s={tab.s}
          onClick={() => { onChange?.(tab.id) }}>
          {tab.label}
          {tab.count !== undefined && <> <Count n={tab.count} quiet /></>}
        </button>
      ))}
    </div>
  )
}

/** One option of {@link Segmented}. */
export interface SegmentedItem<T extends string> {
  id: T
  /** Caller-localized label; also the accessible name. */
  label: string
  /** Leading glyph; required when the control collapses to icons. */
  icon?: LabIcon
}

/** Props of {@link Segmented}. */
export interface SegmentedProps<T extends string> {
  /** Options in display order. */
  items: readonly SegmentedItem<T>[]
  /** Selected id. */
  value: T
  /** Called with the id the user selected. */
  onChange?: (value: T) => void
  /** Hide labels (icon only) when the content panel is narrower than 760px. Items need icons. */
  collapse?: boolean
  /** `light`: no track fill, hairline outline, raised selected pill (dialogs and settings, at most three items). */
  variant?: 'light'
  /** Accessible name of the group. */
  'aria-label'?: string
}

/**
 * Render a segmented control.
 * @param props - options, selection, collapse mode, variant and accessible name.
 * @returns the button group.
 */
export function Segmented<T extends string>({ items, value, onChange, collapse, variant, 'aria-label': ariaLabel }: SegmentedProps<T>) {
  const ref = useIndicator<HTMLDivElement>('[aria-pressed="true"]', value)
  return (
    <div ref={ref} className={css.seg} role="group" aria-label={ariaLabel} data-collapse={collapse} data-v={variant}>
      {items.map(item => (
        <button key={item.id} type="button" aria-pressed={value === item.id}
          title={collapse && item.icon !== undefined ? item.label : undefined}
          aria-label={item.label}
          onClick={() => { onChange?.(item.id) }}>
          {item.icon !== undefined && <I icon={item.icon} size={14} />}
          <span className={css.segLabel} data-keep={item.icon === undefined || undefined}>{item.label}</span>
        </button>
      ))}
    </div>
  )
}
