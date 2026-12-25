// SettingRow: label and help on the left, control on the right; the row unit of SettingsDialog.

import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import {
  IconCloseCircleFillRegular, IconWarningOutlineRegular, IconWarningTriangleOutlineRegular,
} from './icons/index.tsx'
import css from './SettingRow.module.css'

/**
 * One settings row. `inline` puts the control beside the label; inside a dialog below 520px the control moves
 * under the label. `stacked` gives the control the full row width. Rows are denser inside a dialog than on a page.
 * A row with `onClick` acts as a button, except when the click lands on a nested control.
 * @param props.label - row name; wired to `htmlFor` when given.
 * @param props.desc - muted help line.
 * @param props.layout - `inline` (default) or `stacked`.
 * @param props.control - the editable control.
 * @param props.error - inline error under the row.
 * @param props.leading - icon or avatar before the label.
 * @param props.dimmed - dim the label while keeping `reason` and the control at full strength.
 * @param props.reason - why the row is locked or limited.
 * @param props.reasonTone - tone of `reason`.
 * @param props.onClick - makes the whole row an activatable button.
 * @param props.selected - highlight a selected row; an activatable row also announces it as pressed or not.
 * @returns the row element.
 */
export function SettingRow({ label, desc, layout = 'inline', control, error, htmlFor, leading, dimmed, reason, reasonTone = 'neutral', onClick, selected }: {
  label: ReactNode
  desc?: ReactNode | undefined
  layout?: 'inline' | 'stacked' | undefined
  control?: ReactNode | undefined
  error?: string | undefined
  htmlFor?: string | undefined
  leading?: ReactNode | undefined
  dimmed?: boolean | undefined
  reason?: ReactNode | undefined
  reasonTone?: 'neutral' | 'warning' | 'danger' | undefined
  onClick?: (() => void) | undefined
  selected?: boolean | undefined
}) {
  const key = (event: KeyboardEvent<HTMLDivElement>): void => {
    if ((event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget) {
      event.preventDefault()
      onClick?.()
    }
  }
  const press = (event: MouseEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement
    if (target.closest('button,input,select,[role="switch"],[role="combobox"],a') === null) onClick?.()
  }
  const interactive = onClick === undefined ? {}
    : { role: 'button', tabIndex: 0, 'aria-pressed': selected, onClick: press, onKeyDown: key }
  return (
    <div
      className={css.row}
      data-layout={layout}
      data-dim={dimmed === true ? true : undefined}
      data-click={onClick === undefined ? undefined : true}
      data-selected={selected === true ? true : undefined}
      data-lead={leading == null ? undefined : true}
      {...interactive}
    >
      {leading != null && <span className={css.lead}>{leading}</span>}
      <div className={css.text}>
        <label htmlFor={htmlFor} className={css.label}>{label}</label>
        {desc != null && <div className={css.desc}>{desc}</div>}
        {reason != null && (
          <div className={css.reason} data-tone={reasonTone}>
            {reasonTone === 'danger' ? <IconCloseCircleFillRegular size={12} />
              : reasonTone === 'warning' ? <IconWarningTriangleOutlineRegular size={12} />
                : <IconWarningOutlineRegular size={12} />}
            {reason}
          </div>
        )}
      </div>
      {control != null && <div className={css.control}>{control}</div>}
      {error !== undefined && error !== '' && (
        <div className={css.error} role="alert"><IconCloseCircleFillRegular size={12} />{error}</div>
      )}
    </div>
  )
}
