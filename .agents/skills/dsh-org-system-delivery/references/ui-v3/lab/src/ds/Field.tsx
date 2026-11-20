/** Field (label + help + error) and the inputs that join it: TextInput (real @prim/Input), TextArea, Select. */
import { createContext, forwardRef, useContext, useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'
import { Input as PrimInput } from '@prim/Input.tsx'
import { cx } from './cx.ts'
import { IconAlertCircle, IconChevronDown } from './icons.tsx'
import { useDsLabels } from './labels.tsx'
import css from './Field.module.css'

interface FieldContextValue { id: string; describedBy: string | undefined; invalid: boolean; required: boolean }
const FieldContext = createContext<FieldContextValue | null>(null)

/**
 * Label, control, help and error. Children that are TextInput, TextArea or Select inherit the id,
 * aria-describedby and aria-invalid automatically.
 * @param props.error - error message; sets aria-invalid on the control and announces politely.
 */
export function Field({ label, help, error, required = false, children, className, hideLabel = false }: {
  label: string
  help?: string | undefined
  error?: string | undefined
  required?: boolean
  hideLabel?: boolean
  children: ReactNode
  className?: string
}) {
  const id = useId()
  const labels = useDsLabels()
  const describedBy = error !== undefined ? `${id}-error` : help !== undefined ? `${id}-help` : undefined
  return (
    <FieldContext.Provider value={{ id, describedBy, invalid: error !== undefined, required }}>
      <div className={cx(css.field, className)}>
        <label className={cx(css.label, hideLabel && css.srOnly)} htmlFor={id}>
          {label}
          {required && <span className={css.required} title={labels.required} aria-hidden="true"> *</span>}
        </label>
        {children}
        {error !== undefined
          ? <p className={css.error} id={`${id}-error`} aria-live="polite"><IconAlertCircle size={14} />{error}</p>
          : help !== undefined && <p className={css.help} id={`${id}-help`}>{help}</p>}
      </div>
    </FieldContext.Provider>
  )
}

function useFieldProps(): { id?: string; 'aria-describedby'?: string; 'aria-invalid'?: true; required?: true } {
  const f = useContext(FieldContext)
  if (f === null) return {}
  return { id: f.id, ...(f.describedBy !== undefined && { 'aria-describedby': f.describedBy }), ...(f.invalid && { 'aria-invalid': true as const }), ...(f.required && { required: true as const }) }
}

/** Single-line input; wraps the real Input. `invalid` is implied inside a Field with an error. */
export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { icon?: ReactNode; invalid?: boolean; block?: boolean; trailing?: ReactNode }>(
  function TextInput({ icon, invalid, block = true, className, trailing, ...rest }, ref) {
    const f = useFieldProps()
    const isInvalid = invalid === true || f['aria-invalid'] === true
    return (
      <span className={cx(css.inputWrap, block && css.block)}>
        <PrimInput ref={ref} icon={icon} className={cx(css.input, isInvalid && css.invalid, className)} {...f} {...rest} />
        {trailing !== undefined && <span className={css.trailing}>{trailing}</span>}
      </span>
    )
  })

/** Multi-line text input with the same border behavior as TextInput. */
export const TextArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }>(
  function TextArea({ invalid, className, rows = 3, ...rest }, ref) {
    const f = useFieldProps()
    const isInvalid = invalid === true || f['aria-invalid'] === true
    return <textarea ref={ref} rows={rows} className={cx(css.textarea, isInvalid && css.invalid, className)} {...f} {...rest} />
  })

/** One Select option. */
export interface SelectOption { value: string; label: string; disabled?: boolean }

/** Native select with a drawn chevron; `onChange` receives the value. */
export function Select({ options, value, onChange, placeholder, invalid, disabled, className, ...rest }: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'onChange' | 'value'> & {
  options: readonly SelectOption[]
  value: string
  onChange: (value: string) => void
  placeholder?: string
  invalid?: boolean
}) {
  const f = useFieldProps()
  const isInvalid = invalid === true || f['aria-invalid'] === true
  return (
    <span className={cx(css.selectWrap, disabled && css.disabled, className)}>
      <select className={cx(css.select, isInvalid && css.invalid)} value={value} disabled={disabled} onChange={e => { onChange(e.target.value) }} {...f} {...rest}>
        {placeholder !== undefined && <option value="" disabled>{placeholder}</option>}
        {options.map(o => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
      </select>
      <IconChevronDown size={14} className={css.chevron} />
    </span>
  )
}
