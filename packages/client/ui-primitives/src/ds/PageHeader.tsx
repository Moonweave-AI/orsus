/** Page heading block shared by every product page: one title baseline, subtitle, actions, and a tabs slot. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import css from './PageHeader.module.css'

/** Props for {@link PageHeader}. */
export interface PageHeaderProps {
  /** Caller-localized page title, rendered as the page's `h1`. */
  title: string
  /** Caller-localized supporting text under the title. */
  subtitle?: ReactNode
  /** Navigation trail rendered above the title row. */
  breadcrumb?: ReactNode
  /** Page-level controls aligned to the end of the title row. */
  actions?: ReactNode
  /** Tab strip rendered under the title row, flush with the header's bottom edge. */
  tabs?: ReactNode
  /** Extra class on the root. */
  className?: string | undefined
}

/**
 * Render the page header. The title row has a fixed minimum height and a top-aligned
 * baseline, so titles sit at the same offset on every page whether or not actions exist.
 * @param props - Title, optional subtitle, breadcrumb, actions, tabs, and class name.
 * @returns The header element.
 */
export function PageHeader({ title, subtitle, breadcrumb, actions, tabs, className }: PageHeaderProps) {
  return (
    <header className={clsx(css.root, className)}>
      {breadcrumb}
      <div className={css.titleRow}>
        <div className={css.titles}>
          <h1 className={css.title}>{title}</h1>
          {subtitle != null && <div className={css.subtitle}>{subtitle}</div>}
        </div>
        {actions != null && <div className={css.actions}>{actions}</div>}
      </div>
      {tabs != null && <div className={css.tabs}>{tabs}</div>}
    </header>
  )
}
