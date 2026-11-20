/** PageHeader, Breadcrumb, FilterBar, BoardColumn, BoardCard. */
import type { HTMLAttributes, ReactNode } from 'react'
import { cx } from './cx.ts'
import { Avatar, AvatarStack, type AvatarPerson } from './Avatar.tsx'
import { IconChevronRight, IconSearch, IconClose } from './icons.tsx'
import { useDsLabels } from './labels.tsx'
import { Pill } from '@prim/Pill.tsx'
import { Segmented } from './Tabs.tsx'
import css from './Layout.module.css'

/** One breadcrumb crumb; the last one is the current page. */
export interface Crumb { label: string; onClick?: () => void }

/** Breadcrumb trail (nav landmark); only non-final crumbs with onClick are buttons. */
export function Breadcrumb({ items, label, className }: { items: readonly Crumb[]; label?: string; className?: string }) {
  const labels = useDsLabels()
  return (
    <nav aria-label={label ?? labels.breadcrumb} className={cx(css.crumbs, className)}>
      <ol>
        {items.map((c, i) => {
          const last = i === items.length - 1
          return (
            <li key={`${c.label}-${i}`}>
              {last || c.onClick === undefined
                ? <span className={css.crumb} aria-current={last ? 'page' : undefined}>{c.label}</span>
                : <button type="button" className={cx(css.crumb, css.crumbLink)} onClick={c.onClick}>{c.label}</button>}
              {!last && <IconChevronRight size={12} className={css.sep} />}
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

/**
 * Page title block: breadcrumb, 24/32 title, subtitle, right-aligned actions and an optional tab row beneath.
 * @param props.tabs - a Tabs element rendered under the title row.
 */
export function PageHeader({ breadcrumb, title, subtitle, actions, tabs, className }: {
  breadcrumb?: readonly Crumb[]
  title: string
  subtitle?: ReactNode
  actions?: ReactNode
  tabs?: ReactNode
  className?: string
}) {
  return (
    <header className={cx(css.header, className)}>
      {breadcrumb !== undefined && breadcrumb.length > 0 && <Breadcrumb items={breadcrumb} />}
      <div className={css.titleRow}>
        <div className={css.titles}>
          <h1 className={css.title}>{title}</h1>
          {subtitle !== undefined && <p className={css.subtitle}>{subtitle}</p>}
        </div>
        {actions !== undefined && <div className={css.actions}>{actions}</div>}
      </div>
      {tabs !== undefined && <div className={css.tabs}>{tabs}</div>}
    </header>
  )
}

/** One filter chip; `count` renders a tabular number inside the chip. */
export interface FilterChip { id: string; label: string; count?: number }

/**
 * Toolbar: filter chips (single or multi select), search field, view switch and a primary action.
 * Chips scroll horizontally on narrow screens instead of wrapping the page.
 */
export function FilterBar({ filters, value, onChange, search, views, primary, className }: {
  filters?: readonly FilterChip[]
  value?: string | readonly string[]
  onChange?: (id: string) => void
  search?: { value: string; onChange: (value: string) => void; placeholder: string; clearLabel?: string }
  views?: { options: readonly { value: string; label: string }[]; value: string; onChange: (value: string) => void; label: string }
  primary?: ReactNode
  className?: string
}) {
  const labels = useDsLabels()
  const on = (id: string) => (Array.isArray(value) ? (value as readonly string[]).includes(id) : value === id)
  return (
    <div className={cx(css.bar, className)} role="toolbar">
      {search !== undefined && (
        <label className={css.search}>
          <IconSearch size={14} />
          <input type="search" value={search.value} placeholder={search.placeholder} aria-label={search.placeholder} onChange={e => { search.onChange(e.target.value) }} />
          {search.value !== '' && <button type="button" className={css.clear} aria-label={search.clearLabel ?? labels.clear} onClick={() => { search.onChange('') }}><IconClose size={12} /></button>}
        </label>
      )}
      {filters !== undefined && (
        <div className={css.chips}>
          {filters.map(f => (
            <Pill key={f.id} active={on(f.id)} aria-pressed={on(f.id)} onClick={() => { onChange?.(f.id) }}>
              {f.label}{f.count !== undefined && <span className={css.count}>{f.count}</span>}
            </Pill>
          ))}
        </div>
      )}
      <div className={css.spacer} />
      {views !== undefined && <Segmented options={views.options} value={views.value} onChange={views.onChange} label={views.label} />}
      {primary}
    </div>
  )
}

/**
 * Board column: sunken r12 tray with title, count and optional WIP limit. A limit overrun outlines the tray in danger.
 * @param props.limit - WIP limit; when `count > limit` the column is marked.
 */
export function BoardColumn({ title, count, limit, children, footer, className, ...rest }: { title: string; count?: number; limit?: number; children?: ReactNode; footer?: ReactNode; className?: string } & Omit<HTMLAttributes<HTMLElement>, 'title'>) {
  const over = limit !== undefined && count !== undefined && count > limit
  return (
    <section className={cx(css.column, over && css.over, className)} aria-label={title} {...rest}>
      <header className={css.columnHead}>
        <h3 className={css.columnTitle}>{title}</h3>
        {count !== undefined && <span className={css.columnCount} data-over={over || undefined}>{count}{limit !== undefined && <span className={css.limit}>/{limit}</span>}</span>}
      </header>
      <div className={css.columnBody}>{children}</div>
      {footer !== undefined && <footer className={css.columnFoot}>{footer}</footer>}
    </section>
  )
}

/** Board card: title (2-line clamp), tags, assignees and due date. `selected` and `dragging` are visual states. */
export function BoardCard({ title, tags, assignees, due, meta, onClick, selected = false, dragging = false, className, ...rest }: {
  title: string
  tags?: ReactNode
  assignees?: readonly AvatarPerson[]
  due?: ReactNode
  meta?: ReactNode
  onClick?: () => void
  selected?: boolean
  dragging?: boolean
  className?: string
} & Omit<HTMLAttributes<HTMLElement>, 'title' | 'onClick'>) {
  const interactive = onClick !== undefined
  return (
    <article className={cx(css.card, interactive && css.cardClickable, selected && css.cardSelected, dragging && css.cardDragging, className)}
      role={interactive ? 'button' : undefined} tabIndex={interactive ? 0 : undefined} aria-pressed={interactive && selected ? true : undefined}
      onClick={onClick} onKeyDown={interactive ? e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onClick() } } : undefined} {...rest}>
      <h4 className={css.cardTitle}>{title}</h4>
      {tags !== undefined && <div className={css.cardTags}>{tags}</div>}
      {(assignees !== undefined || due !== undefined || meta !== undefined) && (
        <div className={css.cardFoot}>
          {assignees !== undefined && assignees.length === 1 && assignees[0] !== undefined && <Avatar {...assignees[0]} size={20} />}
          {assignees !== undefined && assignees.length > 1 && <AvatarStack people={assignees} size={20} max={3} />}
          {meta !== undefined && <span className={css.cardMeta}>{meta}</span>}
          {due !== undefined && <span className={css.due}>{due}</span>}
        </div>
      )}
    </article>
  )
}
