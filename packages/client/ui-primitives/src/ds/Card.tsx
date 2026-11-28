/** Bordered surface with an optional header row; no shadow, because shadows belong to floating layers. */
import type { ElementType, ReactNode } from 'react'
import clsx from 'clsx'
import css from './Card.module.css'

/** Props for {@link Card}. */
export interface CardProps {
  /** Caller-localized heading; rendered as an `h3` and used as the section's accessible name. */
  title?: string | undefined
  /** Controls aligned to the end of the header row. */
  actions?: ReactNode
  /** Content padding: `md` 16px (default), `sm` 12px, or `none` for edge-to-edge lists. */
  padding?: 'md' | 'sm' | 'none'
  /** Element to render: `div` (default), `section`, or `article`. */
  as?: Extract<ElementType, 'div' | 'section' | 'article'>
  /** Extra class on the root. */
  className?: string | undefined
  /** Card content. */
  children?: ReactNode
}

/**
 * Render a bordered card. With a `title` the root is labelled by its heading.
 * @param props - Heading, header actions, padding, element, class name, and content.
 * @returns The card.
 */
export function Card({ title, actions, padding = 'md', as: Tag = 'div', className, children }: CardProps) {
  const hasHeader = title !== undefined || actions !== undefined
  return (
    <Tag className={clsx(css.root, css[padding], className)}>
      {hasHeader && (
        <div className={css.header}>
          {title !== undefined && <h3 className={css.title}>{title}</h3>}
          {actions !== undefined && <div className={css.actions}>{actions}</div>}
        </div>
      )}
      {children}
    </Tag>
  )
}
