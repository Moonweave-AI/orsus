/** The one corner notice: icon, sentence, optional actions and a close button at the right end. */
import { Fragment, type CSSProperties, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  IconCheckCircleOutlineRegular, IconCloseOutlineRegular, IconInfoOutlineRegular, IconWarningOutlineRegular,
  IconWarningTriangleOutlineRegular,
} from './icons/index.tsx'
import { useLabCopy } from './kit/shared/copy.ts'
import { Spin } from './kit/Spin.tsx'
import css from './NoticeCard.module.css'

/** What a notice reports, which picks its glyph. */
export type NoticeVariant = 'info' | 'success' | 'error' | 'warning' | 'loading'

/** Props of {@link NoticeCard}. */
export interface NoticeCardProps {
  readonly title: string
  readonly desc?: string | undefined
  /** Without a variant the caller's `icon` is shown with the warning tint, or nothing. */
  readonly variant?: NoticeVariant | undefined
  readonly icon?: ReactNode
  /** Text buttons after the sentence; `prefix` is a connective such as "or". */
  readonly actions?: readonly { readonly label: string; readonly prefix?: string; readonly onClick: () => void }[] | undefined
  readonly onClose: () => void
  readonly role?: 'alert' | 'status' | undefined
  readonly className?: string | undefined
  readonly style?: CSSProperties | undefined
}

function VariantIcon({ variant }: { readonly variant: NoticeVariant }): ReactNode {
  switch (variant) {
    case 'loading': return <Spin />
    case 'success': return <IconCheckCircleOutlineRegular size={16} />
    case 'error': return <IconWarningOutlineRegular size={16} />
    case 'warning': return <IconWarningTriangleOutlineRegular size={16} />
    case 'info': return <IconInfoOutlineRegular size={16} />
  }
}

/**
 * Render a notice card. Its placement and lifetime belong to the owning host.
 * @param props - sentence, glyph, actions and dismissal.
 * @returns the card.
 */
export function NoticeCard({ title, desc, variant, icon, actions, onClose, role = 'status', className, style }: NoticeCardProps): ReactNode {
  const copy = useLabCopy()
  const glyph = variant === undefined ? icon : <VariantIcon variant={variant} />
  return (
    <div className={clsx(css.card, className)} data-variant={variant} role={role} style={style}>
      {glyph !== undefined && <span className={css.icon} aria-hidden="true">{glyph}</span>}
      <span className={css.body}>
        <span className={css.title}>
          {title}
          {actions?.map(action => (
            <Fragment key={action.label}>
              {action.prefix}
              <button type="button" className={css.action} data-bare={action.prefix === undefined || undefined} onClick={action.onClick}>
                {action.label}
              </button>
            </Fragment>
          ))}
        </span>
        {desc !== undefined && <span className={css.desc}>{desc}</span>}
      </span>
      <button type="button" className={css.close} aria-label={copy.dismissToast} onClick={onClose}>
        <IconCloseOutlineRegular size={16} />
      </button>
    </div>
  )
}
