/** Lab Field: a labelled form row with a hint or an error. */
import { useId, type ReactElement, cloneElement } from 'react'
import css from './lab.module.css'

/**
 * Render a labelled control with a hint, or an error that replaces the hint.
 * @param props.label - caller-localized label.
 * @param props.hint - quiet help text.
 * @param props.error - error text; shown instead of the hint.
 * @param props.children - one control that accepts `id` and `aria-describedby`.
 * @returns the field element.
 */
export function Field({ label, hint, error, children }: {
  label: string
  hint?: string
  error?: string
  children: ReactElement<{ id?: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }>
}) {
  const id = useId()
  const note = error ?? hint
  return (
    <div className={css.field}>
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, {
        id,
        ...(note === undefined ? {} : { 'aria-describedby': `${id}-note` }),
        ...(error === undefined ? {} : { 'aria-invalid': true }),
      })}
      {note !== undefined && <span id={`${id}-note`} className={css.hint} data-e={error !== undefined ? 'true' : undefined}>{note}</span>}
    </div>
  )
}
