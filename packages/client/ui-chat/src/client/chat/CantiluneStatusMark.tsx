/** Cantilune mark shown while a Chat turn is running. */
import { CantiluneMark } from '@moonweaveai/cantilune-client-ui-primitives'
import css from './ChatView.module.css'

/**
 * Render the decorative running mark.
 * @returns the Cantilune symbol sized to the status row.
 */
export function CantiluneStatusMark() {
  return (
    <span className={css.runningIcon} aria-hidden="true">
      <CantiluneMark className={css.statusMark} size={14} />
    </span>
  )
}
