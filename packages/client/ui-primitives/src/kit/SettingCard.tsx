/** Grouped settings primitives: section header, bordered card container, and horizontal setting item row. */
import type { ReactNode } from 'react'
import { cx } from './cx.ts'
import css from './kit.module.css'

/** Props of {@link SettingSection}. */
export interface SettingSectionProps {
  /** Localized section heading. */
  title: ReactNode
  /** Optional muted description below the heading. */
  description?: ReactNode | undefined
  /** Optional right-aligned header action. */
  action?: ReactNode | undefined
  /** Section body, typically a {@link SettingCard}. */
  children: ReactNode
  /** Optional extra class name on the section element. */
  className?: string | undefined
}

/**
 * Render a titled settings section with optional description and header action.
 * @param props - Heading, optional description and action, and section content.
 * @returns The section element.
 */
export function SettingSection(props: SettingSectionProps) {
  const { title, description, action, children, className } = props
  return (
    <section className={cx(css.setSec, className)}>
      <div className={css.setSecH}>
        <div className={css.setSecText}>
          <h3 className={css.setSecTitle}>{title}</h3>
          {description !== undefined && <p className={css.setSecDesc}>{description}</p>}
        </div>
        {action !== undefined && <div className={css.setSecAct}>{action}</div>}
      </div>
      {children}
    </section>
  )
}

/** Props of {@link SettingCard}. */
export interface SettingCardProps {
  /** Grouped setting items separated by 1px internal dividers. */
  children: ReactNode
  /** Optional extra class name on the card element. */
  className?: string | undefined
}

/**
 * Render a rounded 12px bordered container that separates child rows with 1px horizontal dividers.
 * @param props - Child rows and optional class name.
 * @returns The card container element.
 */
export function SettingCard(props: SettingCardProps) {
  const { children, className } = props
  return <div className={cx(css.setCard, className)}>{children}</div>
}

/** Props of {@link SettingItem}. */
export interface SettingItemProps {
  /** Optional picture before the text, such as a member's avatar; the label and description share the edge after it. */
  lead?: ReactNode | undefined
  /** Localized primary label on the left. */
  label: ReactNode
  /** Optional muted description below the label. */
  description?: ReactNode | undefined
  /** Optional secondary hint below the description. */
  hint?: ReactNode | undefined
  /** Trailing control aligned on the right without wrapping. */
  control?: ReactNode | undefined
  /** Optional extra class name on the row element. */
  className?: string | undefined
}

/**
 * Render one horizontal setting row with label/description on the left and a non-wrapping control on the right.
 * @param props - Label, optional description and hint, trailing control, and optional class name.
 * @returns The setting row element.
 */
export function SettingItem(props: SettingItemProps) {
  const { lead, label, description, hint, control, className } = props
  return (
    <div className={cx(css.setItem, className)}>
      {lead !== undefined && <div className={css.setItemLead} data-setting-lead="">{lead}</div>}
      <div className={css.setItemL}>
        <span className={css.setItemLabel}>{label}</span>
        {description !== undefined && <span className={css.setItemDesc}>{description}</span>}
        {hint !== undefined && <span className={css.setItemHint}>{hint}</span>}
      </div>
      {control !== undefined && <div className={css.setItemC}>{control}</div>}
    </div>
  )
}
