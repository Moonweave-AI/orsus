/** Shared page layout for titled, scrollable product views. */
import clsx from 'clsx'
import type { ReactNode } from 'react'
import { PageHeader } from './PageHeader.tsx'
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
      <PageHeader title={title} subtitle={subtitle} breadcrumb={breadcrumb} actions={actions} tabs={tabs} />
      <div className={css.body}>{children}</div>
    </div>
  )
}
