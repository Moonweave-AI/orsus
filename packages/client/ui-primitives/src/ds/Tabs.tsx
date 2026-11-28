/** Page-level tabs with one line style; keyboard, focus, and ARIA behavior come from react-aria-components. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Tab, TabList, TabPanel, Tabs as AriaTabs } from 'react-aria-components'
import css from './Tabs.module.css'

/** One tab and, optionally, the panel it controls. */
export interface TabItem {
  /** Stable id; reported by `onChange` and used as the selected key. */
  id: string
  /** Caller-localized visible label. */
  label: ReactNode
  /** Leading 16px icon. */
  icon?: ReactNode
  /** Trailing count or badge, rendered in tabular numerals. */
  count?: ReactNode
  /** Whether the tab cannot be selected. */
  disabled?: boolean
  /** Content shown while this tab is selected; omit when the owner renders content elsewhere. */
  panel?: ReactNode
}

/** Props for {@link Tabs}. */
export interface TabsProps {
  /** Tabs in display order. */
  tabs: readonly TabItem[]
  /** Id of the selected tab. */
  value: string
  /** Called with the id the user selected. */
  onChange: (id: string) => void
  /** Caller-localized accessible name of the tab list. */
  ariaLabel: string
  /** Extra class on the root. */
  className?: string | undefined
}

/**
 * Render a controlled, underlined tab strip. Arrow keys, Home, and End move focus and
 * selection; panels are rendered only for tabs that supply `panel`.
 * @param props - Tabs, selected id, change callback, accessible name, and class name.
 * @returns The tab list followed by the selected panel, if any.
 */
export function Tabs({ tabs, value, onChange, ariaLabel, className }: TabsProps) {
  return (
    <AriaTabs className={clsx(css.root, className)} selectedKey={value} onSelectionChange={(key) => { onChange(String(key)) }}>
      <TabList className={clsx(css.list)} aria-label={ariaLabel}>
        {tabs.map(tab => (
          <Tab key={tab.id} id={tab.id} isDisabled={tab.disabled === true} className={clsx(css.tab)}>
            {tab.icon !== undefined && <span className={css.icon} aria-hidden="true">{tab.icon}</span>}
            <span className={css.label}>{tab.label}</span>
            {tab.count !== undefined && <span className={css.count}>{tab.count}</span>}
          </Tab>
        ))}
      </TabList>
      {tabs.map(tab => tab.panel !== undefined && (
        <TabPanel key={tab.id} id={tab.id} className={clsx(css.panel)}>{tab.panel}</TabPanel>
      ))}
    </AriaTabs>
  )
}
