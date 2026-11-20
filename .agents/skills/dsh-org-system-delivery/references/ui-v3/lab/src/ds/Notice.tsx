/** Notice (inline banner) and ConflictNotice (edit-conflict resolution). */
import type { ReactNode } from 'react'
import { cx } from './cx.ts'
import { IconAlert, IconAlertCircle, IconCheckCircle, IconInfo } from './icons.tsx'
import { useDsLabels } from './labels.tsx'
import { Button } from './Button.tsx'
import css from './Notice.module.css'

export type NoticeTone = 'info' | 'warn' | 'danger' | 'success'

const icons = { info: IconInfo, warn: IconAlert, danger: IconAlertCircle, success: IconCheckCircle } as const

/**
 * Render an inline notice. danger and warn announce as alerts, the rest as status.
 * @param props.action - optional trailing node (a link or Button).
 */
export function Notice({ tone = 'info', title, children, action, className }: { tone?: NoticeTone; title?: string; children?: ReactNode; action?: ReactNode; className?: string }) {
  const Icon = icons[tone]
  return (
    <div className={cx(css.notice, className)} data-tone={tone} role={tone === 'danger' || tone === 'warn' ? 'alert' : 'status'}>
      <span className={css.icon}><Icon size={16} /></span>
      <div className={css.text}>
        {title !== undefined && <div className={css.title}>{title}</div>}
        {children !== undefined && <div className={css.body}>{children}</div>}
      </div>
      {action !== undefined && <div className={css.action}>{action}</div>}
    </div>
  )
}

/**
 * Notice shown when a save lost to a newer remote revision.
 * @param props.onReload - discard local edits and load the remote version.
 * @param props.onKeepMine - overwrite the remote version with local edits.
 * @param props.title - override copy; defaults come from DsLabelsProvider.
 */
export function ConflictNotice({ onReload, onKeepMine, title, body, reloadLabel, keepLabel }: { onReload: () => void; onKeepMine: () => void; title?: string; body?: string; reloadLabel?: string; keepLabel?: string }) {
  const labels = useDsLabels()
  return (
    <Notice tone="warn" title={title ?? labels.conflictTitle} action={<>
      <Button size="sm" variant="secondary" onClick={onReload}>{reloadLabel ?? labels.reload}</Button>
      <Button size="sm" variant="primary" onClick={onKeepMine}>{keepLabel ?? labels.keepMine}</Button>
    </>}>{body ?? labels.conflictBody}</Notice>
  )
}
