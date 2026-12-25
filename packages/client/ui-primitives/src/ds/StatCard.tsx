/** Cards for figures: one number with its change and one picture, or a titled tray with an inset body. */
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { ChangeChip, Figure, type ChangeChipProps, type FigurePart } from './Figure.tsx'
import css from './StatCard.module.css'

/** Props for {@link StatCard}. */
export interface StatCardProps {
  /** Quiet 16 px icon in front of the label. */
  icon?: ReactNode
  /** Caller-localized name of the quantity. */
  label: string
  /** The number with its unit. */
  parts: readonly FigurePart[]
  /** Change against an earlier period; omit it when nothing was recorded then. */
  change?: ChangeChipProps | undefined
  /** Caller-localized quiet text after the change, such as "against last week", or the only text of the row. */
  note?: string | undefined
  /** One picture, usually a `Spark`; omit it when there is no history. */
  children?: ReactNode
  /** Where the picture stands: below the number, or beside it for a low row. */
  picture?: 'below' | 'beside' | undefined
  /** Caller-localized name of the page the card opens. */
  openLabel?: string | undefined
  /** Open the page with the details; the whole card then answers to a click. */
  onOpen?: (() => void) | undefined
  /** Extra class for placement. */
  className?: string | undefined
}

/**
 * Render one figure card.
 * @param props - Label, number, change, note, picture with its place, and the page it opens.
 * @returns The card.
 */
export function StatCard({ icon, label, parts, change, note, children, picture = 'below', openLabel, onOpen, className }: StatCardProps) {
  return (
    <section
      className={clsx(css.card, className)} aria-label={label}
      data-picture={children === undefined ? undefined : picture} data-open={onOpen !== undefined || undefined}
    >
      <div className={css.label}>
        {icon !== undefined && <span className={css.icon} aria-hidden="true">{icon}</span>}
        <span className={css.name}>{label}</span>
        {onOpen !== undefined && <button type="button" className={css.open} aria-label={openLabel ?? label} onClick={onOpen} />}
      </div>
      <Figure parts={parts} />
      {(change !== undefined || note !== undefined) && (
        <div className={css.change}>
          {change !== undefined && <ChangeChip {...change} />}
          {note !== undefined && <span className={css.note}>{note}</span>}
        </div>
      )}
      {children !== undefined && <div className={css.picture}>{children}</div>}
    </section>
  )
}

/**
 * Lay out figure cards side by side with equal heights. Four cards stand in one row or two by two, never three and one.
 * @param props - Caller-localized name of the group and the cards.
 * @returns The group.
 */
export function StatRow({ label, children, className }: { label: string; children: ReactNode; className?: string | undefined }) {
  return <div className={clsx(css.rowSpace, className)} role="group" aria-label={label}><div className={css.row}>{children}</div></div>
}

/** Props for {@link TrayCard}. */
export interface TrayCardProps {
  /** 16 px icon in front of the title. */
  icon?: ReactNode
  /** Caller-localized title. */
  title: ReactNode
  /** Caller-localized quiet text after the title. */
  hint?: ReactNode
  /** Controls at the end of the head. */
  actions?: ReactNode
  /** Body on the inset surface. */
  children: ReactNode
  /** Extra class for placement. */
  className?: string | undefined
}

/**
 * Render a card whose title and actions sit on the card and whose content sits on an inset body.
 * @param props - Icon, title, hint, actions, and body.
 * @returns The card.
 */
export function TrayCard({ icon, title, hint, actions, children, className }: TrayCardProps) {
  return (
    <section className={clsx(css.tray, className)}>
      <header className={css.trayHead}>
        {icon !== undefined && <span className={css.icon} aria-hidden="true">{icon}</span>}
        <h3 className={css.trayTitle}>{title}</h3>
        {hint !== undefined && <span className={css.trayHint}>{hint}</span>}
        {actions !== undefined && <div className={css.trayActions}>{actions}</div>}
      </header>
      <div className={css.trayBody}>{children}</div>
    </section>
  )
}
