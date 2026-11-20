/** Tabs (wraps SegmentedTabs) and Segmented (wraps SegmentedControl). */
import { useId, type ReactNode } from 'react'
import { SegmentedTabs, type SegmentedTab } from '@prim/SegmentedTabs.tsx'
import { SegmentedControl } from '@prim/SegmentedControl.tsx'
import { cx } from './cx.ts'
import { useDsLabels } from './labels.tsx'
import css from './Tabs.module.css'

/** One tab. `count` renders a tabular badge after the label. */
export interface TabItem<V extends string = string> { value: V; label: string; icon?: ReactNode; count?: number }

/**
 * Tabs. `underline` is page-level (2px accent bar); `pill` is the in-card equal-width segmented tray.
 * Panels stay caller-owned: each tab controls `<id>-<value>-panel` via the `panelId(value)` convention below.
 * @param props.label - accessible name of the tablist; defaults to the shared "Tabs" copy.
 * @param props.id - base id for tab/panel ids (generated when omitted).
 */
export function Tabs<V extends string>({ items, value, onChange, appearance = 'underline', label, id, className }: {
  items: readonly TabItem<V>[]
  value: V
  onChange: (value: V) => void
  appearance?: 'underline' | 'pill'
  label?: string
  id?: string
  className?: string
}) {
  const auto = useId()
  const base = id ?? auto
  const labels = useDsLabels()
  const mapped = items.map(item => ({
    value: item.value,
    id: `${base}-${item.value}`,
    panelId: `${base}-${item.value}-panel`,
    label: <span className={css.inner}>{item.icon !== undefined && <span className={css.icon}>{item.icon}</span>}<span>{item.label}</span>{item.count !== undefined && <span className={css.count}>{item.count}</span>}</span>,
  })) as [SegmentedTab<V>, ...SegmentedTab<V>[]]
  return <SegmentedTabs items={mapped} value={value} onChange={onChange} label={label ?? labels.tabs} appearance={appearance === 'underline' ? 'line' : 'segmented'} className={cx(css.tabs, className)} />
}

/** Compact mode switch (list / board / timeline). `id` and `label` are required by the real primitive; label defaults to shared copy. */
export function Segmented<V extends string>({ options, value, onChange, label, id, disabled, className }: {
  options: readonly { value: V; label: string; disabled?: boolean; title?: string }[]
  value: V
  onChange: (value: V) => void
  label?: string
  id?: string
  disabled?: boolean
  className?: string
}) {
  const auto = useId()
  const labels = useDsLabels()
  return <SegmentedControl id={id ?? auto} value={value} options={options} onChange={onChange} label={label ?? labels.view} {...(disabled !== undefined && { disabled })} {...(className !== undefined && { className })} />
}
