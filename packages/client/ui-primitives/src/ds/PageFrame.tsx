/** Shared page layout for titled, scrollable product views. */
import clsx from 'clsx'
import type { ReactNode } from 'react'
import css from './PageFrame.module.css'

/** Localized page chrome, optional navigation and rendered page content. */
export interface PageFrameProps {
  title: string
  subtitle?: ReactNode
  breadcrumb?: ReactNode
  actions?: ReactNode
  tabs?: ReactNode
  width?: 'content' | 'wide' | 'full'
  children?: ReactNode
  className?: string
}

/**
 * Render the page title, optional actions and tabs above a width-limited content column.
 * @param props - Localized heading and the controls contributed by the owning screen.
 * @returns The page and its sticky header.
 */
export function PageFrame({ title, subtitle, breadcrumb, actions, tabs, width = 'wide', children, className }: PageFrameProps) {
  return (
    <div className={clsx(css.page, css[width], className)}>
      <header className={css.header}>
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
      <div className={css.body}>{children}</div>
    </div>
  )
}
