/** Spinner: a 14px ring that rotates. */
import css from './lab.module.css'

/**
 * Render the loading ring used inside loading buttons and inline pending text.
 * @returns the decorative spinner element.
 */
export function Spin() {
  return <span className={css.spinner} aria-hidden="true" />
}
