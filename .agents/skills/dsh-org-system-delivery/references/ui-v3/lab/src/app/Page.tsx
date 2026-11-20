/** Page scaffold for screens: ds PageHeader + width-capped, padded body. Content max width 720 (content) / 1120 (wide). */
import type { ReactNode } from 'react'
import { PageHeader, cx, type Crumb } from '../ds/index.ts'
import css from './Page.module.css'

export interface PageProps {
  title: string
  subtitle?: ReactNode
  breadcrumb?: readonly Crumb[]
  actions?: ReactNode
  tabs?: ReactNode
  width?: 'content' | 'wide' | 'full'
  children?: ReactNode
  className?: string
}

export function Page({ title, subtitle, breadcrumb, actions, tabs, width = 'wide', children, className }: PageProps) {
  return (
    <div className={cx(css.page, css[width], className)}>
      <PageHeader title={title} className={cx(css.header)} {...(subtitle !== undefined ? { subtitle } : {})} {...(breadcrumb ? { breadcrumb } : {})} {...(actions !== undefined ? { actions } : {})} {...(tabs !== undefined ? { tabs } : {})} />
      <div className={css.body}>{children}</div>
    </div>
  )
}
