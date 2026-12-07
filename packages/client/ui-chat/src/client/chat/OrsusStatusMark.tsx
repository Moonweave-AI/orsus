/** Orsus mark shown while a Chat turn is running. */
import { OrsusMark } from '@moonweaveai/orsus-client-ui-primitives'
import css from './ChatView.module.css'

/**
 * Render the decorative running mark.
 * @returns the Orsus symbol sized to the status row.
 */
export function OrsusStatusMark() {
  return (
    <span className={css.runningIcon} aria-hidden="true">
      <OrsusMark className={css.statusMark} size={14} />
    </span>
  )
}
