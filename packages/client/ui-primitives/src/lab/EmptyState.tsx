/** Lab EmptyState and ErrorState: icon tile, title, description and one way forward. */
import type { ReactNode } from 'react'
import { IconRefreshOutlineRegular, IconWarningTriangleOutlineRegular } from '../icons/index.tsx'
import { Button } from './Button.tsx'
import { I } from './Icon.tsx'
import type { LabIcon } from './types.ts'
import css from './lab.module.css'

/**
 * Render a centered empty state.
 * @param props.icon - glyph in the tile.
 * @param props.title - caller-localized title.
 * @param props.desc - caller-localized description.
 * @param props.action - the single next step.
 * @returns the empty state element.
 */
export function EmptyState({ icon: Icon, title, desc, action }: { icon: LabIcon; title: string; desc: string; action?: ReactNode }) {
  return (
    <div className={css.empty}>
      <span className={css.emptyIcon}><I icon={Icon} size={20} /></span>
      <div className={css.emptyText}><div className={css.emptyTitle}>{title}</div><p>{desc}</p></div>
      {action}
    </div>
  )
}

/**
 * Render a centered error state with an optional retry.
 * @param props.title - caller-localized title.
 * @param props.desc - caller-localized description.
 * @param props.onRetry - retry handler; the retry button shows only when given.
 * @param props.retryLabel - caller-localized retry label.
 * @returns the alert element.
 */
export function ErrorState({ title, desc, onRetry, retryLabel }:
{ title: string; desc: string; onRetry?: () => void; retryLabel: string }) {
  return (
    <div className={css.empty} role="alert">
      <span className={css.emptyIcon} data-v="danger"><IconWarningTriangleOutlineRegular size={20} /></span>
      <div className={css.emptyText}><div className={css.emptyTitle}>{title}</div><p>{desc}</p></div>
      {onRetry !== undefined && <Button size="sm" v="secondary" icon={IconRefreshOutlineRegular} onClick={onRetry}>{retryLabel}</Button>}
    </div>
  )
}
