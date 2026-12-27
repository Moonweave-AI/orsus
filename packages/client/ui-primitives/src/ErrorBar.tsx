/** The one error bar: a tinted line that says what failed, with a close button at its right end. */
import { isValidElement, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import { Button } from './Button.tsx'
import { IconCloseOutlineRegular, IconInfoOutlineRegular, IconWarningTriangleOutlineRegular } from './icons/index.tsx'
import { useLabCopy } from './kit/shared/copy.ts'
import css from './ErrorBar.module.css'

/** Props of {@link ErrorBar}. */
export interface ErrorBarProps {
  /** What went wrong, already localized and free of internal ids. */
  readonly children: ReactNode
  /** Called when the close button is pressed, so the owner can drop the failure it holds. */
  readonly onDismiss?: (() => void) | undefined
  /** One way out, such as Retry. */
  readonly action?: { readonly label: string; readonly onClick: () => void } | undefined
  /** `danger` for a failed operation (default), `warning` and `info` for a standing condition. */
  readonly tone?: 'danger' | 'warning' | 'info' | undefined
  /** Identity of the report; a new value shows a closed bar again. Defaults to the text of the children. */
  readonly resetKey?: string | number | undefined
  readonly className?: string | undefined
  /** Extra data attributes for the owner's selectors. */
  readonly [data: `data-${string}`]: string | boolean | undefined
}

/** The words a report shows, so a different report under the same owner is a new one. */
function reportText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(reportText).join(' ')
  return isValidElement<{ children?: ReactNode }>(node) ? reportText(node.props.children) : ''
}

/**
 * Show one failure until the person closes it. A closed bar stays closed until the report changes or the owner
 * mounts it again, which is what happens when the same operation fails again after being cleared.
 * @param props - message, optional action and dismissal.
 * @returns the bar, or nothing once closed.
 */
export function ErrorBar({ children, onDismiss, action, tone = 'danger', resetKey, className, ...rest }: ErrorBarProps): ReactNode {
  const copy = useLabCopy()
  const key = resetKey ?? reportText(children)
  const [closed, setClosed] = useState<string | number>()
  if (closed === key) return null
  const Icon = tone === 'info' ? IconInfoOutlineRegular : IconWarningTriangleOutlineRegular
  return (
    <div {...rest} className={clsx(css.bar, className)} data-tone={tone} role={tone === 'info' ? 'status' : 'alert'}>
      <Icon size={16} className={css.icon} aria-hidden="true" />
      <div className={css.text}>{children}</div>
      {action !== undefined && <Button size="xs" variant="ghost" className={css.action} onClick={action.onClick}>{action.label}</Button>}
      <button
        type="button" className={css.close} aria-label={copy.dismissError} title={copy.dismissError}
        onClick={() => { setClosed(key); onDismiss?.() }}
      >
        <IconCloseOutlineRegular size={16} />
      </button>
    </div>
  )
}
