/** Tabs (wraps SegmentedTabs) and Segmented (wraps SegmentedControl). */
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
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
  const wrap = useRef<HTMLDivElement>(null)
  const [ind, setInd] = useState<{ x: number; w: number } | null>(null)
  const measure = () => {
    const w = wrap.current
    const tab = w?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
    if (w === null || w === undefined || tab === null || tab === undefined) return
    const a = w.getBoundingClientRect()
    const b = tab.getBoundingClientRect()
    const next = { x: Math.round(b.left - a.left + w.scrollLeft + 12), w: Math.round(Math.max(0, b.width - 24)) }
    setInd(prev => (prev !== null && prev.x === next.x && prev.w === next.w ? prev : next))
  }
  useLayoutEffect(() => { if (appearance === 'underline') measure() })
  useEffect(() => {
    if (appearance !== 'underline' || wrap.current === null) return undefined
    const ro = new ResizeObserver(measure)
    ro.observe(wrap.current)
    return () => { ro.disconnect() }
  }, [appearance])
  if (appearance === 'pill') return <SegmentedTabs items={mapped} value={value} onChange={onChange} label={label ?? labels.tabs} appearance="segmented" className={cx(css.pillTabs, className)} />
  return (
    <div ref={wrap} className={css.wrap}>
      <SegmentedTabs items={mapped} value={value} onChange={onChange} label={label ?? labels.tabs} appearance="line" className={cx(css.tabs, className)} />
      {ind !== null && <span className={css.bar} aria-hidden="true" style={{ '--ds-x': `${ind.x}px`, '--ds-w': `${ind.w}px` } as CSSProperties} />}
    </div>
  )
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
