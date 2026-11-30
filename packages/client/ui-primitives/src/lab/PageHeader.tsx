/** Lab PageHeader: page title, description and actions. */
import type { ReactNode } from 'react'
import css from './lab.module.css'

/**
 * Render a page header.
 * @param props.title - caller-localized title.
 * @param props.desc - caller-localized description.
 * @param props.actions - controls at the trailing edge.
 * @returns the header element.
 */
export function PageHeader({ title, desc, actions }: { title: string; desc?: string; actions?: ReactNode }) {
  return (
    <div className={css.ph}>
      <div className={css.phMain}>
        <h1 className={css.phTitle}>{title}</h1>
        {desc !== undefined && <p className={css.phDesc}>{desc}</p>}
      </div>
      <div className={css.phActions}>{actions}</div>
    </div>
  )
}
